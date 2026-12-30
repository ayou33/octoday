import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export type Mode = 'serial' | 'concurrency' | 'shard'
export type Strategy = 'round-robin' | 'duration'
export type ShardStatus = 'pending' | 'running' | 'passed' | 'failed' | 'cancelled' | 'timed-out' | 'error'
export type RunStatus = 'running' | 'passed' | 'failed' | 'cancelled' | 'timed-out' | 'error'

export const HARD_MAX_CONCURRENCY = 4
export const DEFAULT_CONCURRENCY = 2
export const DEFAULT_MAX_PARALLEL = 2
export const MAX_SHARDS = 32
export const EXIT_OK = 0
export const EXIT_TEST_FAILURE = 1
export const EXIT_USAGE = 2
export const EXIT_VERIFY_FAILURE = 3
export const EXIT_TIMEOUT = 124
export const EXIT_SIGINT = 130
export const EXIT_SIGTERM = 143

export const NOTIFICATION_ENV_KEYS = [
  'OCTODAY_TEST_NOTIFICATIONS',
  'OCTODAY_TEST_NOTIFICATIONS_LOG',
  'OCTODAY_DISABLE_COLLAB_NOTICES',
  'OCTODAY_TEST_DESKTOP_LOG',
  'OCTODAY_TEST_ENV_PROBE',
] as const

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

export interface MachineProfile {
  cpus: number
  availableParallelism: number
  totalMemBytes: number
}

export function readMachineProfile(): MachineProfile {
  const list = cpus()
  return {
    cpus: list.length,
    availableParallelism: availableParallelism(),
    totalMemBytes: totalmem(),
  }
}

// Conservative resource ceiling shared by every mode. Values are deliberately
// below the raw machine count because each browser test file owns a server and a browser.
export function maxConcurrencyForMachine(machine: MachineProfile): number {
  const cpu = Math.max(1, Math.floor(machine.availableParallelism || machine.cpus || 1))
  const memoryGB = machine.totalMemBytes / (1024 ** 3)
  if (cpu < 2 || memoryGB < 4) return 1
  if (cpu < 4 || memoryGB < 8) return 2
  return HARD_MAX_CONCURRENCY
}

export interface CliOptions {
  help: boolean
  mode: Mode
  dryRun: boolean
  concurrency: number
  shards: number | null
  strategy: Strategy | null
  concurrencyInShard: number | null
  maxParallel: number
  durations: string | null
  serialGroups: string | null
  out: string | null
  runId: string | null
  baseline: string | null
  diagnostic: boolean
  reporter: string
  verifyScript: string
  timeoutMs: number
}

const STRING_OPTIONS = new Set([
  'mode', 'concurrency', 'shards', 'strategy', 'concurrency-in-shard', 'max-parallel',
  'durations', 'serial-groups', 'out', 'run-id', 'baseline', 'reporter', 'verify-script', 'timeout-ms',
])
const BOOLEAN_OPTIONS = new Set(['dry-run', 'help', 'diagnostic'])

function parseIntegerOption(raw: string, flag: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) throw new UsageError(`--${flag} 需要 ${min} 到 ${max} 的整数，收到 ${JSON.stringify(raw)}`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new UsageError(`--${flag} 需要 ${min} 到 ${max} 的整数，收到 ${JSON.stringify(raw)}`)
  }
  return value
}

export function validateRunId(runId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(runId)) {
    throw new UsageError('--run-id 只能包含字母、数字、点、下划线和连字符，长度 1 到 80，且必须以字母或数字开头')
  }
  return runId
}

export function parseCli(argv: string[], machine: MachineProfile = readMachineProfile()): CliOptions {
  const values: Record<string, string | boolean> = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '-h') { values.help = true; continue }
    if (!arg.startsWith('--')) throw new UsageError(`未知参数：${arg}`)
    const equals = arg.indexOf('=')
    const key = equals >= 0 ? arg.slice(2, equals) : arg.slice(2)
    let value: string | undefined = equals >= 0 ? arg.slice(equals + 1) : undefined
    if (BOOLEAN_OPTIONS.has(key)) {
      if (value !== undefined) throw new UsageError(`参数 --${key} 不接受值`)
      values[key] = true
      continue
    }
    if (!STRING_OPTIONS.has(key)) throw new UsageError(`未知参数：--${key}`)
    if (value === undefined) {
      if (index + 1 >= argv.length) throw new UsageError(`参数 --${key} 需要值`)
      value = argv[++index]
      if (value.startsWith('--')) throw new UsageError(`参数 --${key} 需要值`)
    }
    if (value === '') throw new UsageError(`参数 --${key} 不能为空`)
    values[key] = value
  }

  const help = values.help === true
  const cap = maxConcurrencyForMachine(machine)
  const has = (key: string) => key in values
  const text = (key: string) => values[key] as string | undefined

  const rawMode = text('mode') ?? 'serial'
  if (rawMode !== 'serial' && rawMode !== 'concurrency' && rawMode !== 'shard') {
    throw new UsageError(`--mode 只接受 serial、concurrency 或 shard，收到 ${JSON.stringify(rawMode)}`)
  }
  const mode: Mode = rawMode
  const rawStrategy = text('strategy')
  if (rawStrategy !== undefined && rawStrategy !== 'round-robin' && rawStrategy !== 'duration') {
    throw new UsageError(`--strategy 只接受 round-robin 或 duration，收到 ${JSON.stringify(rawStrategy)}`)
  }
  const shardOnly = ['shards', 'strategy', 'concurrency-in-shard', 'max-parallel']
  if (mode !== 'shard') {
    for (const key of shardOnly) {
      if (has(key)) throw new UsageError(`--${key} 仅用于 --mode shard`)
    }
  }
  if (mode !== 'concurrency' && has('concurrency')) {
    throw new UsageError('--concurrency 仅用于 --mode concurrency')
  }
  if (mode !== 'shard' && has('durations')) {
    throw new UsageError('--durations 仅用于 --mode shard')
  }
  if (mode !== 'shard' && has('serial-groups')) {
    throw new UsageError('--serial-groups 仅用于 --mode shard；concurrency 模式无法约束文件组，存在共享资源竞争风险')
  }

  const concurrency = mode === 'concurrency'
    ? (has('concurrency')
      ? parseIntegerOption(text('concurrency')!, 'concurrency', 1, HARD_MAX_CONCURRENCY)
      : Math.min(DEFAULT_CONCURRENCY, cap))
    : mode === 'serial' ? 1 : 0
  if (mode === 'concurrency' && concurrency > cap) {
    throw new UsageError(`本机资源建议并发上限为 ${cap}（当前请求 ${concurrency}），请降低 --concurrency`)
  }

  if (mode === 'shard' && !has('shards')) throw new UsageError('--mode shard 需要 --shards <分片数>')
  const shards = mode === 'shard'
    ? parseIntegerOption(text('shards') ?? '', 'shards', 1, MAX_SHARDS)
    : null
  const strategy: Strategy | null = mode === 'shard' ? (rawStrategy as Strategy | undefined) ?? 'round-robin' : null
  const concurrencyInShard = mode === 'shard'
    ? (has('concurrency-in-shard')
      ? parseIntegerOption(text('concurrency-in-shard')!, 'concurrency-in-shard', 1, HARD_MAX_CONCURRENCY)
      : 1)
    : null
  if (concurrencyInShard !== null && concurrencyInShard > cap) {
    throw new UsageError(`本机资源建议并发上限为 ${cap}（当前 --concurrency-in-shard ${concurrencyInShard}）`)
  }
  let maxParallel = 1
  if (mode === 'shard') {
    maxParallel = has('max-parallel')
      ? parseIntegerOption(text('max-parallel')!, 'max-parallel', 1, HARD_MAX_CONCURRENCY)
      : Math.min(DEFAULT_MAX_PARALLEL, cap)
    if (maxParallel > cap) {
      throw new UsageError(`本机资源建议并发上限为 ${cap}（当前 --max-parallel ${maxParallel}）`)
    }
    if (maxParallel < concurrencyInShard!) {
      throw new UsageError(`--max-parallel (${maxParallel}) 不能小于 --concurrency-in-shard (${concurrencyInShard})`)
    }
  }

  const runId = text('run-id') !== undefined ? validateRunId(text('run-id')!) : null
  const timeoutMs = has('timeout-ms')
    ? parseIntegerOption(text('timeout-ms')!, 'timeout-ms', 0, 86_400_000)
    : 0
  const diagnostic = values.diagnostic === true
  const baseline = text('baseline') ?? null
  if (mode === 'concurrency' && !diagnostic) {
    throw new UsageError(
      '--mode concurrency 无法执行共享资源串行组，禁止作为正式等价验收模式（即使提供 --baseline 也拒绝）。'
      + '请改用 --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline <串行基线目录> 做正式等价验收；'
      + '如仅做受控并发放样/诊断，请显式传入 --diagnostic。',
    )
  }
  if (mode !== 'serial' && !diagnostic && baseline === null) {
    throw new UsageError(
      `--mode ${mode} 默认属于正式等价验收，必须提供 --baseline <成功串行基线运行目录>。`
      + `请先运行 pnpm test:browser:serial 生成串行基线，再以 --baseline <runDir> 重试；`
      + `如仅诊断分片/并发行为或耗时，请显式传入 --diagnostic；或改用 --mode serial。`,
    )
  }

  return {
    help,
    mode,
    dryRun: values['dry-run'] === true,
    concurrency: mode === 'shard' ? concurrencyInShard! : concurrency,
    shards,
    strategy,
    concurrencyInShard,
    maxParallel,
    durations: text('durations') ?? null,
    serialGroups: text('serial-groups') ?? null,
    out: text('out') ?? null,
    runId,
    baseline,
    diagnostic,
    reporter: text('reporter') ?? 'scripts/browser-test-reporter.ts',
    verifyScript: text('verify-script') ?? 'scripts/browser-test-verify.ts',
    timeoutMs,
  }
}

export function helpText(): string {
  return [
    'OctoDay 浏览器测试执行器',
    '',
    '用法：',
    '  # 正式串行基线（可作为后续正式等价验收的基线）',
    '  node scripts/browser-tests.ts --mode serial [--out DIR]',
    '  # 正式等价验收：必须提供独立、同输入、全部通过的串行基线（仅 shard/serial 支持）',
    '  node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline <基线运行目录> [--durations PATH]',
    '  # concurrency 不支持串行组，仅可作为诊断入口：',
    '  node scripts/browser-tests.ts --mode concurrency --concurrency 2 --diagnostic',
    '  # 诊断运行：无基线也可运行，manifest 与输出明确标记非正式等价验收',
    '  node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --diagnostic [--baseline DIR] [--durations PATH]',
    '',
    '验收语义：',
    '  formal（默认，未传 --diagnostic）',
    '    - shard/concurrency 属于正式等价验收，必须传入 --baseline <runDir>，且基线必须：',
    '      * 是完整、成功（status=passed、exitCode=0、清理通过）的 serial 运行；',
    '      * 报告逐例全部通过，无失败、跳过、待办、取消或超时；',
    '      * 与当前运行相互独立（runId 不同、目录不重叠）；',
    '      * 与当前同输入（productDigest、node/platform/arch、文件集合与哈希、浏览器等环境一致）。',
    '      基线缺失或不合格时直接失败（退出码 2），不会静默按无基线分片通过。',
    '    - 未显式指定模式且缺少有效基线时，正式入口明确失败并提示生成串行基线或显式使用 --diagnostic。',
    '    - serial 运行自身即正式基准，不要求 --baseline；如提供 --baseline 同样校验并逐例对照。',
    '    - 正式运行（含正式串行）若出现任何用例/套件/文件级的失败、跳过、待办、取消或超时，',
    '      判定为验收不合格：manifest.status=failed、exitCode 非零（1），acceptance.formalEquivalence=false、',
    '      acceptance.qualified=false、acceptance.warnings 列出未通过项，不得作为合格基线或正式通过结论；',
    '      原始结构化报告保持不变以保留跳过/待办记录。',
    '  diagnostic（显式 --diagnostic）',
    '    - 允许无基线运行，用于观察分片行为与耗时；',
    '    - manifest acceptance.mode=diagnostic、formalEquivalence=false、qualified=false，输出明确标注',
    '      “诊断模式（非正式等价验收）”，不得作为正式验收依据或合格基线；',
    '    - 允许保留跳过/待办用例警告：诊断运行结构合法且无失败/取消/超时/崩溃时可退出 0，',
    '      跳过/待办明细记录在 acceptance.warnings，终端明确提示非正式；失败或结构异常仍非零退出；',
    '    - 若同时提供 --baseline 仍会校验基线并执行对照，但结论仍仅为诊断。',
    '',
    '模式：',
    '  serial       固定排序的全部 tests/browser/*.spec.ts，单进程 --test-concurrency=1（与 pnpm test:browser 等价）',
    '  concurrency  固定文件清单，单 Node 进程受控并发 --test-concurrency=N；无法约束共享资源串行组，',
    '               禁止作为正式等价验收模式（即使提供 --baseline 也拒绝），仅允许显式 --diagnostic 用于诊断',
    '  shard        文件分片，每片独立 Node 子进程、独立报告与日志；默认片内串行（正式需 --baseline）',
    '',
    '选项：',
    '  --shards K                 分片数（--mode shard 必填，1..32 且不超过测试文件数）',
    '  --strategy S               round-robin（默认）或 duration（按历史文件耗时从长到短分到当前最轻分片）',
    '  --durations PATH           仅用于调度的历史耗时来源（JSON 文件、上一轮 manifest、或运行目录）。',
    '                             未提供时在存在基线时自动从基线 manifest/报告派生；缺失或无效仅告警并',
    '                             回退均衡分配，不影响正确性判定（正确性由基线等价校验决定）。',
    '                             显式 --durations 优先于基线耗时。',
    '  --serial-groups PATH       JSON 文件：[[文件名,...],...]（basename 相对 tests/browser）；默认读取',
    '                             scripts/browser-tests-serial-groups.json（不存在则无组）；同组文件不拆分',
    '  --concurrency N            --mode concurrency 的单进程并发（默认 2，硬上限 4，受本机资源建议上限约束）。',
    '                             concurrency 模式不执行串行分组，无法约束共享资源文件组，存在竞争风险；',
    '                             需要串行组时请使用 --mode shard（round-robin/duration 均遵守分组）',
    '  --concurrency-in-shard N   每片内 --test-concurrency（默认 1）。当加载到非空串行组时，',
    '                             片内并发 > 1 会破坏共享资源互斥，直接拒绝（退出码 2）；默认片内串行',
    '  --max-parallel N           所有分片子进程共享的全局并发上限（默认 2；片内并发 > 1 时同时运行的片数不超过 floor(N/片内并发)）',
    '  --out DIR                  指定运行目录（必须不存在或为空；默认在系统临时目录下新建 octoday-browser-tests/<runId>）',
    '  --run-id ID                指定唯一运行编号（默认自动生成）',
    '  --baseline DIR             正式等价验收的必需基线（诊断模式可选）；运行前校验并运行后调用',
    '                             scripts/browser-test-verify.ts --run <本次目录> --baseline <基线目录> 逐例对照',
    '  --diagnostic               显式标记诊断运行（非正式等价验收，允许无基线）；manifest 记录',
    '                             acceptance.mode=diagnostic、formalEquivalence=false；不得用于正式验收',
    '  --reporter PATH            结构化测试报告器路径（默认 scripts/browser-test-reporter.ts）',
    '  --verify-script PATH       独立校验脚本路径（默认 scripts/browser-test-verify.ts）',
    '  --timeout-ms N             整次运行墙钟超时（毫秒，0 表示不启用）',
    '  --dry-run                  只输出文件发现、历史耗时匹配、验收模式与分片计划（JSON），不运行测试、不写文件、不校验基线内容',
    '  --help, -h                 显示本帮助',
    '',
    '隔离与产物：',
    '  - 每个测试子进程清除继承的测试通知变量并显式设置 OCTODAY_TEST_NOTIFICATIONS=silent，',
    '    通知日志路径位于本次运行目录 logs/ 下；绝不设置 real。',
    '  - 运行目录包含 manifest.json、reports/shard-N.jsonl（自定义报告器事件）、',
    '    reports/shard-N.durations.jsonl、logs/shard-N.stdout.log、logs/shard-N.stderr.log。',
    '  - 分片编号 index 从 0 开始，与 OCTODAY_TEST_SHARD_ID 及 scripts/browser-test-verify.ts 一致。',
    '  - 测试文件由执行器扫描 tests/browser/*.spec.ts 并固定为排序清单，不使用 shell glob。',
    '  - 若 scripts/browser-test-verify.ts 存在则自动执行内部校验；传入 --baseline 时另做逐项对照。',
    '  - 正式模式缺少有效基线或校验脚本直接失败，不生成“通过”结论；诊断模式明确记录非正式等价。',
    '  - manifest 记录 acceptance（mode、formalEquivalence、qualified、baselineComparison、note、',
    '    baseline、warnings、outcomes）与 durations（调度耗时来源、错误与未知文件）。',
    '  - 正式串行生成基线时自动核对结构化报告：跳过、待办、取消、超时或失败均使 status=failed、退出码非零。',
    '',
    '退出码：',
    '  0 通过或诊断运行结构合法（诊断即使含跳过/待办也仅为非正式，manifest/输出明确标注）；',
    '  1 测试失败、正式运行存在跳过/待办/取消/超时/失败、报告缺失或清理失败；',
    '  2 参数、配置或基线校验错误；3 独立校验失败；',
    '  124 墙钟超时；130 SIGINT 取消；143 SIGTERM 取消。',
  ].join('\n')
}

export function discoverBrowserTestFiles(root: string): string[] {
  const directory = join(root, 'tests', 'browser')
  if (!existsSync(directory)) throw new UsageError(`找不到浏览器测试目录：${directory}`)
  const names = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.spec.ts'))
    .map(entry => entry.name)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  return names.map(name => `tests/browser/${name}`)
}

export function sha256Buffer(buffer: Buffer | string): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export function sha256File(filePath: string): { sha256: string; bytes: number } {
  const content = readFileSync(filePath)
  return { sha256: sha256Buffer(content), bytes: content.byteLength }
}

export interface FileDigests {
  fileHashes: Record<string, string>
  fileSizes: Record<string, number>
  fileSetSha256: string
}

export function hashFileSet(files: string[], hashes: Record<string, string>): string {
  return sha256Buffer(files.map(file => `${file}:${hashes[file] ?? ''}`).join('\n'))
}

export function collectFileDigests(root: string, files: string[]): FileDigests {
  const fileHashes: Record<string, string> = {}
  const fileSizes: Record<string, number> = {}
  for (const file of files) {
    const digest = sha256File(join(root, file))
    fileHashes[file] = digest.sha256
    fileSizes[file] = digest.bytes
  }
  return { fileHashes, fileSizes, fileSetSha256: hashFileSet(files, fileHashes) }
}

export function hashDirectory(root: string, directory: string): { exists: false } | {
  exists: true
  sha256: string
  fileCount: number
  bytes: number
} {
  const absolute = join(root, directory)
  if (!existsSync(absolute)) return { exists: false }
  const entries: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) entries.push(full)
    }
  }
  walk(absolute)
  entries.sort((left, right) => {
    const a = relative(absolute, left).replace(/\\/g, '/')
    const b = relative(absolute, right).replace(/\\/g, '/')
    return a < b ? -1 : a > b ? 1 : 0
  })
  const digest = createHash('sha256')
  let bytes = 0
  for (const file of entries) {
    const relativePath = relative(absolute, file).replace(/\\/g, '/')
    const content = readFileSync(file)
    bytes += content.byteLength
    digest.update(`${relativePath}:${content.byteLength}:`)
    digest.update(content)
    digest.update('\n')
  }
  return { exists: true, sha256: digest.digest('hex'), fileCount: entries.length, bytes }
}

export function toRepoRelative(filePath: string, root: string): string {
  const slashed = filePath.replace(/\\/g, '/')
  if (isAbsolute(filePath) || /^[A-Za-z]:\//.test(slashed)) {
    const rel = relative(root, filePath).replace(/\\/g, '/')
    if (rel && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) return rel
    return slashed
  }
  return slashed.replace(/^\.\//, '')
}

function plainNumberRecord(value: unknown): Record<string, number> {
  const result: Record<string, number> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) result[key] = raw
  }
  return result
}

function normalizeDurationEntries(entries: Record<string, number>, root: string): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [key, duration] of Object.entries(entries)) {
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) continue
    const normalized = toRepoRelative(key, root)
    result[normalized] = Math.max(result[normalized] ?? 0, duration)
  }
  return result
}

function durationEntriesFromJson(value: unknown, root: string): Record<string, number> {
  if (Array.isArray(value)) {
    const entries: Record<string, number> = {}
    for (const item of value) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const file = record.file ?? record.path ?? record.name
      const duration = record.durationMs ?? record.duration_ms ?? record.duration
      if (typeof file === 'string' && typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
        entries[file] = duration
      }
    }
    return normalizeDurationEntries(entries, root)
  }
  if (!value || typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  if (record.fileDurations && typeof record.fileDurations === 'object') {
    return normalizeDurationEntries(plainNumberRecord(record.fileDurations), root)
  }
  if (record.durations && typeof record.durations === 'object') {
    return normalizeDurationEntries(plainNumberRecord(record.durations), root)
  }
  if (Array.isArray(record.files)) {
    const entries = durationEntriesFromJson(record.files, root)
    if (Object.keys(entries).length > 0) return entries
  }
  return normalizeDurationEntries(plainNumberRecord(record), root)
}

export function parseDurationsJsonl(text: string, root: string): Record<string, number> {
  const entries: Record<string, number> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: unknown
    try { parsed = JSON.parse(line) } catch { continue }
    if (!parsed || typeof parsed !== 'object') continue
    const record = parsed as Record<string, unknown>
    const data = (record.data && typeof record.data === 'object' ? record.data : {}) as Record<string, unknown>
    const file = typeof record.file === 'string' ? record.file
      : typeof data.file === 'string' ? data.file : undefined
    const rawDuration = record.durationMs ?? record.duration_ms ?? data.durationMs ?? data.duration_ms
    const duration = typeof rawDuration === 'number' ? rawDuration : undefined
    if (file && duration !== undefined && Number.isFinite(duration) && duration >= 0) {
      const normalized = toRepoRelative(file, root)
      entries[normalized] = Math.max(entries[normalized] ?? 0, duration)
    }
  }
  return entries
}

export function loadDurations(source: string, root: string): { durations: Record<string, number>; sourceLabel: string } {
  if (!existsSync(source)) throw new UsageError(`找不到历史耗时来源：${source}`)
  const stats = statSync(source)
  if (stats.isFile()) {
    const text = readFileSync(source, 'utf8')
    if (source.endsWith('.jsonl')) {
      return { durations: parseDurationsJsonl(text, root), sourceLabel: source }
    }
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch (error) {
      throw new UsageError(`无法解析历史耗时 JSON：${source}（${(error as Error).message}）`)
    }
    const durations = durationEntriesFromJson(parsed, root)
    // A single report file passed directly may still contain JSONL events.
    if (Object.keys(durations).length === 0 && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const nested = parseDurationsJsonl(text, root)
      Object.assign(durations, nested)
    }
    return { durations, sourceLabel: source }
  }
  if (!stats.isDirectory()) throw new UsageError(`历史耗时来源不是文件或目录：${source}`)
  const durations: Record<string, number> = {}
  const manifestPath = join(source, 'manifest.json')
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      const direct = durationEntriesFromJson(manifest, root)
      Object.assign(durations, direct)
      if (Array.isArray(manifest.shards)) {
        for (const shard of manifest.shards) {
          if (!shard || typeof shard !== 'object') continue
          const record = shard as Record<string, unknown>
          const files = Array.isArray(record.files) ? record.files.filter((file): file is string => typeof file === 'string') : []
          const shardDuration = typeof record.durationMs === 'number' ? record.durationMs : undefined
          // Only a single-file shard can attribute its wall time to that file,
          // and only when no explicit per-file summary exists.
          if (shardDuration !== undefined && files.length === 1) {
            const normalized = toRepoRelative(files[0], root)
            if (durations[normalized] === undefined) durations[normalized] = shardDuration
          }
          if (typeof record.durationsFile === 'string' && existsSync(record.durationsFile)) {
            const parsed = parseDurationsJsonl(readFileSync(record.durationsFile, 'utf8'), root)
            for (const [file, value] of Object.entries(parsed)) durations[file] = Math.max(durations[file] ?? 0, value)
          }
        }
      }
    } catch (error) {
      throw new UsageError(`无法解析历史 manifest：${manifestPath}（${(error as Error).message}）`)
    }
  }
  const reportsDir = join(source, 'reports')
  if (existsSync(reportsDir) && statSync(reportsDir).isDirectory()) {
    for (const name of readdirSync(reportsDir).sort()) {
      if (!name.endsWith('.durations.jsonl')) continue
      const parsed = parseDurationsJsonl(readFileSync(join(reportsDir, name), 'utf8'), root)
      for (const [file, value] of Object.entries(parsed)) durations[file] = Math.max(durations[file] ?? 0, value)
    }
  }
  if (Object.keys(durations).length === 0) {
    const manifestJson = existsSync(join(source, 'durations.json')) ? join(source, 'durations.json') : null
    if (manifestJson) Object.assign(durations, durationEntriesFromJson(JSON.parse(readFileSync(manifestJson, 'utf8')), root))
  }
  return { durations, sourceLabel: source }
}

export function matchDurations(files: string[], raw: Record<string, number>, root: string): {
  matched: Record<string, number>
  unknown: string[]
} {
  const normalized = normalizeDurationEntries(raw, root)
  const byBasename = new Map<string, string[]>()
  for (const key of Object.keys(normalized)) {
    const name = basename(key)
    const list = byBasename.get(name) ?? []
    list.push(key)
    byBasename.set(name, list)
  }
  const matched: Record<string, number> = {}
  const unknown: string[] = []
  for (const file of files) {
    if (normalized[file] !== undefined) {
      matched[file] = normalized[file]
      continue
    }
    const candidates = byBasename.get(basename(file)) ?? []
    if (candidates.length === 1 && normalized[candidates[0]] !== undefined) {
      matched[file] = normalized[candidates[0]]
    } else {
      unknown.push(file)
    }
  }
  return { matched, unknown }
}

export function medianDuration(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export interface SerialGroupsResult {
  groups: string[][]
  ignored: string[]
  source: string | null
}

export function loadSerialGroups(source: string | null, files: string[], root: string): SerialGroupsResult {
  let resolved: string | null = null
  let explicit = false
  if (source) {
    resolved = source
    explicit = true
  } else {
    const candidate = join(root, 'scripts', 'browser-tests-serial-groups.json')
    if (existsSync(candidate)) resolved = candidate
  }
  if (!resolved) return { groups: [], ignored: [], source: null }
  if (!existsSync(resolved)) {
    if (explicit) throw new UsageError(`找不到串行分组配置：${resolved}`)
    return { groups: [], ignored: [], source: null }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(resolved, 'utf8'))
  } catch (error) {
    throw new UsageError(`无法解析串行分组配置：${resolved}（${(error as Error).message}）`)
  }
  if (!Array.isArray(parsed)) throw new UsageError('串行分组配置必须是 [[文件名,...],...] 数组')
  const byBasename = new Map<string, string>()
  for (const file of files) byBasename.set(basename(file), file)
  const claims = new Map<string, number>()
  const groups: string[][] = []
  const ignored: string[] = []
  parsed.forEach((rawGroup, groupIndex) => {
    if (!Array.isArray(rawGroup) || rawGroup.some(item => typeof item !== 'string' || item.trim().length === 0)) {
      throw new UsageError(`串行分组配置第 ${groupIndex + 1} 组必须是非空字符串数组`)
    }
    const members: string[] = []
    for (const rawName of rawGroup as string[]) {
      const name = rawName.trim()
      const file = name.startsWith('tests/browser/') ? (files.includes(name) ? name : undefined) : byBasename.get(basename(name))
      if (!file) {
        ignored.push(name)
        continue
      }
      const owner = claims.get(file)
      if (owner !== undefined) {
        throw new UsageError(`串行分组配置重复包含文件：${file}（第 ${owner + 1} 组与第 ${groupIndex + 1} 组）`)
      }
      claims.set(file, groupIndex)
      members.push(file)
    }
    if (members.length > 0) groups.push([...new Set(members)].sort())
  })
  return { groups, ignored: [...new Set(ignored)].sort(), source: resolved }
}

export interface ShardPlan {
  index: number
  files: string[]
  plannedLoadMs: number
  estimatedWeights: Record<string, number>
}

export function planShards(
  files: string[],
  shardCount: number,
  strategy: Strategy,
  matchedDurations: Record<string, number> = {},
  serialGroups: string[][] = [],
): { shards: ShardPlan[]; unknownFiles: string[]; fallbackDurationMs: number } {
  if (!Number.isInteger(shardCount) || shardCount < 1) throw new UsageError('分片数必须是正整数')
  if (shardCount > files.length) throw new UsageError(`分片数 ${shardCount} 不能超过测试文件数 ${files.length}`)
  if (shardCount > MAX_SHARDS) throw new UsageError(`分片数不能超过 ${MAX_SHARDS}`)
  const unknownFiles = files.filter(file => matchedDurations[file] === undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const knownValues = Object.values(matchedDurations).filter(value => Number.isFinite(value) && value >= 0)
  const fallbackDurationMs = medianDuration(knownValues)
  const weights: Record<string, number> = {}
  for (const file of files) weights[file] = matchedDurations[file] ?? fallbackDurationMs

  const fileSet = new Set(files)
  const assigned = new Set<string>()
  const units: Array<{ key: string; files: string[]; weight: number }> = []
  for (const group of serialGroups) {
    const members = [...new Set(group.filter(file => fileSet.has(file)))].sort()
    if (members.length === 0) continue
    for (const member of members) {
      if (assigned.has(member)) throw new UsageError(`串行分组重复包含文件：${member}`)
      assigned.add(member)
    }
    units.push({
      key: members[0],
      files: members,
      weight: members.reduce((sum, file) => sum + weights[file], 0),
    })
  }
  for (const file of files) {
    if (assigned.has(file)) continue
    assigned.add(file)
    units.push({ key: file, files: [file], weight: weights[file] })
  }
  units.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))

  const buckets: string[][] = Array.from({ length: shardCount }, () => [])
  if (strategy === 'round-robin') {
    units.forEach((unit, index) => buckets[index % shardCount].push(...unit.files))
  } else {
    const sorted = [...units].sort((left, right) => {
      const diff = right.weight - left.weight
      if (diff !== 0) return diff
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0
    })
    const loads = new Array<number>(shardCount).fill(0)
    const counts = new Array<number>(shardCount).fill(0)
    for (const unit of sorted) {
      let target = 0
      for (let index = 1; index < shardCount; index++) {
        if (loads[index] < loads[target]
          || (loads[index] === loads[target] && counts[index] < counts[target])) target = index
      }
      buckets[target].push(...unit.files)
      loads[target] += unit.weight
      counts[target] += 1
    }
  }
  const shards: ShardPlan[] = buckets.map((bucket, index) => {
    const ordered = [...bucket].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const estimatedWeights: Record<string, number> = {}
    let plannedLoadMs = 0
    for (const file of ordered) {
      estimatedWeights[file] = weights[file]
      plannedLoadMs += weights[file]
    }
    return { index, files: ordered, plannedLoadMs: Math.round(plannedLoadMs * 1000) / 1000, estimatedWeights }
  })
  return { shards, unknownFiles, fallbackDurationMs }
}

export function validatePartition(files: string[], shardFiles: string[][], label = '分片'): void {
  const baseline = new Set(files)
  const seen = new Map<string, number>()
  shardFiles.forEach((bucket, index) => {
    for (const file of bucket) {
      const previous = seen.get(file)
      if (previous !== undefined) {
        throw new UsageError(`${label}重复分配文件：${file}（分片 ${previous + 1} 与 ${index + 1}）`)
      }
      if (!baseline.has(file)) throw new UsageError(`${label}包含基准清单之外的文件：${file}`)
      seen.set(file, index)
    }
  })
  const missing = files.filter(file => !seen.has(file))
  if (missing.length > 0) throw new UsageError(`${label}遗漏文件：${missing.join(', ')}`)
}

export function buildNodeTestArgs(input: {
  files: string[]
  concurrency: number
  reporterUrl: string
  reporterFile: string
  durationsReporterUrl: string
  durationsFile: string
  specReporter?: boolean
}): string[] {
  const args = ['--test', `--test-concurrency=${input.concurrency}`]
  if (input.specReporter !== false) args.push('--test-reporter=spec', '--test-reporter-destination=stdout')
  args.push(`--test-reporter=${input.reporterUrl}`, `--test-reporter-destination=${input.reporterFile}`)
  args.push(`--test-reporter=${input.durationsReporterUrl}`, `--test-reporter-destination=${input.durationsFile}`)
  args.push(...input.files)
  return args
}

export function reporterModuleUrl(filePath: string): string {
  return pathToFileURL(filePath).href
}

export interface ChildEnvOptions {
  runDir: string
  shardIndex: number
  shardCount: number
  runId: string
  mode: Mode
  root: string
  productDigest?: string | null
}

export function buildChildEnv(baseEnv: NodeJS.ProcessEnv, options: ChildEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  for (const key of NOTIFICATION_ENV_KEYS) delete env[key]
  delete env.NODE_TEST_CONTEXT
  env.OCTODAY_TEST_NOTIFICATIONS = 'silent'
  env.OCTODAY_TEST_NOTIFICATIONS_LOG = join(options.runDir, 'logs', `shard-${options.shardIndex}.notifications.jsonl`)
  env.OCTODAY_DISABLE_COLLAB_NOTICES = '1'
  // Structured report metadata consumed by scripts/browser-test-reporter.ts.
  env.OCTODAY_TEST_RUN_ID = options.runId
  env.OCTODAY_TEST_SHARD_ID = String(options.shardIndex)
  env.OCTODAY_TEST_SHARD_COUNT = String(options.shardCount)
  env.OCTODAY_TEST_MODE = options.mode
  env.OCTODAY_TEST_ROOT = options.root
  if (options.productDigest) env.OCTODAY_TEST_PRODUCT_DIGEST = options.productDigest
  else delete env.OCTODAY_TEST_PRODUCT_DIGEST
  return env
}

export interface SourceInputs {
  directories: Record<string, { sha256: string; fileCount: number; bytes: number }>
  files: Record<string, string>
  digest: string
}

export function captureSourceInputs(root: string): SourceInputs {
  const directories: Record<string, { sha256: string; fileCount: number; bytes: number }> = {}
  for (const directory of ['server', 'shared', 'src', 'tests/browser', 'tests/fixtures']) {
    const hashed = hashDirectory(root, directory)
    if (hashed.exists) {
      directories[directory] = { sha256: hashed.sha256, fileCount: hashed.fileCount, bytes: hashed.bytes }
    }
  }
  const files: Record<string, string> = {}
  const addFile = (relativePath: string) => {
    const full = join(root, relativePath)
    if (!existsSync(full)) return
    try {
      if (statSync(full).isFile()) files[relativePath] = sha256File(full).sha256
    } catch {}
  }
  addFile('tests/support.ts')
  for (const [directory, prefix] of [['scripts', 'browser-test'], ['tests', 'browser-test']] as const) {
    const full = join(root, directory)
    if (!existsSync(full) || !statSync(full).isDirectory()) continue
    for (const entry of readdirSync(full).sort()) {
      if (!entry.endsWith('.ts') || !entry.startsWith(prefix)) continue
      addFile(`${directory}/${entry}`)
    }
  }
  const lines: string[] = []
  for (const [name, value] of Object.entries(directories).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`dir:${name}:${value.sha256}:${value.fileCount}:${value.bytes}`)
  }
  for (const [name, value] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`file:${name}:${value}`)
  }
  return { directories, files, digest: sha256Buffer(lines.join('\n')) }
}

export type AcceptanceMode = 'formal' | 'diagnostic'

export interface AcceptanceBaselineRecord {
  path: string
  runId: string | null
  mode: string | null
  status: string | null
  green: boolean
  productDigest: string | null
  validated: boolean
}

export interface AcceptanceOutcomeCounts {
  cases: number
  passed: number
  failed: number
  skipped: number
  todo: number
  cancelled: number
  timedOut: number
}

export interface AcceptanceRecord {
  mode: AcceptanceMode
  /** True only when a formal run passed every acceptance gate (case/file outcomes, cleanup and verification). */
  formalEquivalence: boolean
  /** True only when the run is a qualified formal result; diagnostics and failed runs are never qualified. */
  qualified: boolean
  baselineComparison: boolean
  note: string
  baseline: AcceptanceBaselineRecord | null
  /** Non-pass outcomes (formal failures) or preserved skip/todo warnings (diagnostic). */
  warnings: string[]
  outcomes?: AcceptanceOutcomeCounts
}

export interface DurationSourceRecord {
  source: string | null
  kind: 'explicit' | 'baseline' | 'none'
  error: string | null
  matchedFiles: number
  unknownFiles: string[]
  strategy: Strategy | null
  fallbackDurationMs: number | null
}

export interface ManifestShard {
  index: number
  total: number
  files: string[]
  plannedLoadMs: number | null
  status: ShardStatus
  exitCode: number | null
  signal: string | null
  durationMs: number | null
  startedAt: string | null
  finishedAt: string | null
  reportFile: string
  durationsFile: string
  stdoutFile: string
  stderrFile: string
  notificationLogFile: string
  command: string[] | null
  cleanupOk: boolean | null
  cleanup: { ok: boolean; errors: string[] } | null
  error: string | null
}

export interface VerifyRecord {
  ran: boolean
  skipped: boolean
  passed: boolean | null
  exitCode: number | null
  script: string
  baseline: string | null
  command: string[] | null
  logFile: string | null
  error: string | null
}

export interface CleanupRecord {
  name: string
  ok: boolean
  blocking?: boolean
  detail?: string
}

export interface ManifestCleanup {
  ok: boolean
  errors: string[]
  checkedAt: string
}

export interface BrowserTestManifest {
  schemaVersion: number
  kind: 'octoday-browser-test-manifest'
  runId: string
  root: string
  productDigest: string
  mode: Mode
  status: RunStatus
  exitCode: number
  complete: boolean
  startedAt: string
  finishedAt: string | null
  wallMs: number | null
  durationMs: number | null
  concurrency: number
  shardCount: number
  strategy: Strategy | null
  maxParallel: number
  serialGroups: string[][]
  serialGroupsSource: string | null
  files: string[]
  fileHashes: Record<string, string>
  fileSizes: Record<string, number>
  fileSetSha256: string
  durationsSource: string | null
  unknownDurationFiles: string[]
  fileDurations: Record<string, number>
  acceptance: AcceptanceRecord
  durations: DurationSourceRecord | null
  environment: Record<string, unknown>
  shards: ManifestShard[]
  verify: VerifyRecord | null
  cleanups: CleanupRecord[]
  cleanup: ManifestCleanup | null
  interruptedBy: string | null
  errors: string[]
}

export interface ManifestInit {
  runId: string
  root: string
  productDigest?: string
  mode: Mode
  concurrency: number
  shardCount: number
  strategy: Strategy | null
  maxParallel: number
  serialGroups?: string[][]
  serialGroupsSource?: string | null
  files: string[]
  fileHashes: Record<string, string>
  fileSizes: Record<string, number>
  environment: Record<string, unknown>
  shards: Array<{ index: number; files: string[]; plannedLoadMs: number | null }>
  runDir: string
  startedAt?: string
  durationsSource?: string | null
  unknownDurationFiles?: string[]
  acceptance?: AcceptanceRecord
  durations?: DurationSourceRecord | null
}

export function createManifest(init: ManifestInit): BrowserTestManifest {
  const startedAt = init.startedAt ?? new Date().toISOString()
  const total = init.shards.length
  const defaultAcceptance: AcceptanceRecord = init.acceptance ?? {
    mode: 'formal',
    formalEquivalence: init.mode === 'serial' && init.strategy === null,
    qualified: false,
    baselineComparison: false,
    note: init.mode === 'serial'
      ? '正式串行运行（运行结束后按实际结果判定验收资格）'
      : '正式运行（未记录验收语义）',
    baseline: null,
    warnings: [],
  }
  const defaultDurations: DurationSourceRecord | null = init.durations ?? (init.mode === 'shard'
    ? {
      source: init.durationsSource ?? null,
      kind: init.durationsSource ? 'explicit' : 'none',
      error: null,
      matchedFiles: init.files.length - (init.unknownDurationFiles?.length ?? 0),
      unknownFiles: [...(init.unknownDurationFiles ?? [])],
      strategy: init.strategy,
      fallbackDurationMs: null,
    }
    : null)
  return {
    schemaVersion: 1,
    kind: 'octoday-browser-test-manifest',
    runId: init.runId,
    root: init.root,
    productDigest: init.productDigest ?? '',
    mode: init.mode,
    status: 'running',
    exitCode: 0,
    complete: false,
    startedAt,
    finishedAt: null,
    wallMs: null,
    durationMs: null,
    concurrency: init.concurrency,
    shardCount: init.shardCount,
    strategy: init.strategy,
    maxParallel: init.maxParallel,
    serialGroups: (init.serialGroups ?? []).map(group => [...group]),
    serialGroupsSource: init.serialGroupsSource ?? null,
    files: [...init.files],
    fileHashes: { ...init.fileHashes },
    fileSizes: { ...init.fileSizes },
    fileSetSha256: hashFileSet(init.files, init.fileHashes),
    durationsSource: init.durationsSource ?? null,
    unknownDurationFiles: [...(init.unknownDurationFiles ?? [])],
    fileDurations: {},
    acceptance: defaultAcceptance,
    durations: defaultDurations,
    environment: init.environment,
    shards: init.shards.map(shard => ({
      index: shard.index,
      total,
      files: [...shard.files],
      plannedLoadMs: shard.plannedLoadMs,
      status: 'pending',
      exitCode: null,
      signal: null,
      durationMs: null,
      startedAt: null,
      finishedAt: null,
      reportFile: join(init.runDir, 'reports', `shard-${shard.index}.jsonl`),
      durationsFile: join(init.runDir, 'reports', `shard-${shard.index}.durations.jsonl`),
      stdoutFile: join(init.runDir, 'logs', `shard-${shard.index}.stdout.log`),
      stderrFile: join(init.runDir, 'logs', `shard-${shard.index}.stderr.log`),
      notificationLogFile: join(init.runDir, 'logs', `shard-${shard.index}.notifications.jsonl`),
      command: null,
      cleanupOk: null,
      cleanup: null,
      error: null,
    })),
    verify: null,
    cleanups: [],
    cleanup: null,
    interruptedBy: null,
    errors: [],
  }
}

export function generateRunId(now: Date = new Date(), randomHex: string = randomBytes(4).toString('hex')): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `${stamp}-${randomHex}`
}

export type ShardReportIssueKind = 'case' | 'suite' | 'file'

export interface ShardReportIssue {
  kind: ShardReportIssueKind
  outcome: string
  file: string | null
  name: string
  message: string
}

export interface ShardReportInspection {
  reportFile: string
  readable: boolean
  malformedLines: number
  runStartSeen: boolean
  runCompleteSeen: boolean
  runCompleteComplete: boolean | null
  runCompleteSuccess: boolean | null
  runSummarySuccess: boolean | null
  counts: AcceptanceOutcomeCounts & { suites: number; files: number }
  issues: ShardReportIssue[]
  structuralIssues: string[]
}

function outcomeText(outcome: string): string {
  switch (outcome) {
    case 'fail': return '失败'
    case 'skip': return '跳过'
    case 'todo': return '待办'
    case 'cancelled': return '取消'
    case 'timeout': return '超时'
    default: return outcome.length > 0 ? outcome : '异常'
  }
}

export function isSoftReportOutcome(outcome: string): boolean {
  return outcome === 'skip' || outcome === 'todo'
}

// Reads the structured JSONL report produced by scripts/browser-test-reporter.ts
// and derives the outcome facts used for acceptance (independent of the Node
// process exit code, which stays 0 for skipped/todo cases).
export function inspectShardReport(reportFile: string): ShardReportInspection {
  const counts = { cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0, suites: 0, files: 0 }
  const inspection: ShardReportInspection = {
    reportFile,
    readable: false,
    malformedLines: 0,
    runStartSeen: false,
    runCompleteSeen: false,
    runCompleteComplete: null,
    runCompleteSuccess: null,
    runSummarySuccess: null,
    counts,
    issues: [],
    structuralIssues: [],
  }
  const addStructural = (message: string) => { inspection.structuralIssues.push(message) }
  if (!existsSync(reportFile)) {
    addStructural(`缺少结构化报告文件：${reportFile}`)
    return inspection
  }
  let text: string
  try {
    text = readFileSync(reportFile, 'utf8')
  } catch (error) {
    addStructural(`无法读取结构化报告：${reportFile}（${(error as Error).message}）`)
    return inspection
  }
  inspection.readable = true
  const completedFiles = new Set<string>()
  const identities = new Set<string>()
  const fileSummaryFailures = new Set<string>()
  let recordAfterComplete = false
  let lineNumber = 0
  let runCompleteCounts: Record<string, unknown> | null = null
  const nonFiniteCountKeys = new Set<string>()

  for (const rawLine of text.split(/\r?\n/)) {
    lineNumber++
    const line = rawLine.trim()
    if (!line) continue
    if (inspection.runCompleteSeen) recordAfterComplete = true
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('不是对象')
      record = parsed as Record<string, unknown>
    } catch {
      inspection.malformedLines++
      addStructural(`报告第 ${lineNumber} 行无法解析`)
      continue
    }
    const type = typeof record.type === 'string' ? record.type : ''
    const file = typeof record.file === 'string' && record.file.trim().length > 0 ? record.file : null
    if (type === 'run_start') {
      inspection.runStartSeen = true
      continue
    }
    if (type === 'case' || type === 'suite') {
      const kind = type === 'suite' ? 'suite' : 'case'
      const name = typeof record.fullName === 'string' && record.fullName.length > 0
        ? record.fullName
        : typeof record.name === 'string' && record.name.length > 0 ? record.name : '?'
      const rawOutcome = typeof record.outcome === 'string' ? record.outcome : ''
      const outcome = rawOutcome || 'missing'
      if (kind === 'suite') {
        counts.suites++
      } else {
        counts.cases++
        if (outcome === 'pass') counts.passed++
        else if (outcome === 'fail') counts.failed++
        else if (outcome === 'skip') counts.skipped++
        else if (outcome === 'todo') counts.todo++
        else if (outcome === 'cancelled') counts.cancelled++
        else if (outcome === 'timeout') counts.timedOut++
      }
      const pathPart = Array.isArray(record.path) ? record.path.map(value => String(value)) : []
      const identity = JSON.stringify([
        kind,
        file ?? '',
        pathPart.length > 0 ? pathPart : name,
        record.line ?? null,
        record.column ?? null,
        record.occurrence ?? null,
      ])
      if (identities.has(identity)) {
        addStructural(`报告包含重复${kind === 'suite' ? '套件' : '用例'}：${file ?? '?'} :: ${name}`)
      }
      identities.add(identity)
      if (outcome === 'pass') {
        if (record.passed === false) addStructural(`报告${kind === 'suite' ? '套件' : '用例'} ${file ?? '?'} :: ${name} passed=false 与 outcome=pass 矛盾`)
        continue
      }
      const known = outcome === 'fail' || outcome === 'skip' || outcome === 'todo' || outcome === 'cancelled' || outcome === 'timeout'
      if (!known) addStructural(`报告${kind === 'suite' ? '套件' : '用例'}结局无效：${outcome}（${file ?? '?'} :: ${name}）`)
      inspection.issues.push({
        kind,
        outcome,
        file,
        name,
        message: `${kind === 'suite' ? '套件' : '用例'}${outcomeText(outcome)}：${file ?? '?'} :: ${name}`,
      })
      continue
    }
    if (type === 'file_complete') {
      if (file) completedFiles.add(file)
      const outcome = typeof record.outcome === 'string' && record.outcome.length > 0 ? record.outcome : 'missing'
      const exitCode = typeof record.exitCode === 'number' ? record.exitCode : null
      const signal = typeof record.signal === 'string' && record.signal.length > 0 ? record.signal : null
      const runtimeFailure = record.passed === false || (exitCode !== null && exitCode !== 0) || signal !== null
      const badOutcome = outcome !== 'pass' || runtimeFailure
      if (badOutcome) {
        const issueOutcome = runtimeFailure ? 'fail' : outcome
        inspection.issues.push({
          kind: 'file',
          outcome: issueOutcome,
          file,
          name: file ?? '?',
          message: `文件${outcomeText(issueOutcome)}：${file ?? '?'}（outcome=${outcome}`
            + `${exitCode !== null ? `，exitCode=${exitCode}` : ''}${signal ? `，signal=${signal}` : ''}）`,
        })
      }
      continue
    }
    if (type === 'file_summary') {
      if (record.success === false && file) fileSummaryFailures.add(file)
      continue
    }
    if (type === 'run_summary') {
      if (typeof record.success === 'boolean') inspection.runSummarySuccess = record.success
      continue
    }
    if (type === 'run_complete') {
      inspection.runCompleteSeen = true
      inspection.runCompleteComplete = typeof record.complete === 'boolean' ? record.complete : null
      inspection.runCompleteSuccess = typeof record.success === 'boolean' ? record.success : null
      if (inspection.runCompleteComplete !== true) addStructural('报告 run_complete.complete 不是 true')
      if (inspection.runCompleteSuccess === null) addStructural('报告 run_complete 缺少布尔 success')
      if (!Array.isArray(record.files)) addStructural('报告 run_complete 缺少 files 数组')
      if (record.counts && typeof record.counts === 'object' && !Array.isArray(record.counts)) {
        runCompleteCounts = record.counts as Record<string, unknown>
      } else {
        addStructural('报告 run_complete 缺少 counts')
      }
      continue
    }
  }

  inspection.counts.files = completedFiles.size
  const filesWithIssues = new Set(inspection.issues.map(issue => issue.file).filter((file): file is string => file !== null))
  for (const file of [...fileSummaryFailures].sort()) {
    if (filesWithIssues.has(file)) continue
    inspection.issues.push({
      kind: 'file',
      outcome: 'fail',
      file,
      name: file,
      message: `文件失败：${file}（file_summary.success=false）`,
    })
  }
  if (!inspection.runStartSeen) addStructural('报告缺少 run_start')
  if (!inspection.runCompleteSeen) addStructural('报告缺少 run_complete（不完整、被截断或进程异常退出）')
  if (recordAfterComplete) addStructural('报告在 run_complete 之后仍有记录')
  if (inspection.runSummarySuccess === false && inspection.issues.length === 0) {
    addStructural('run_summary.success=false 但报告中没有失败、跳过或待办记录')
  }
  if (inspection.runCompleteSuccess === false && inspection.issues.length === 0) {
    addStructural('run_complete.success=false 但报告中没有失败、跳过或待办记录')
  }
  if (runCompleteCounts) {
    const parsed: Record<string, number> = {
      cases: counts.cases,
      passed: counts.passed,
      failed: counts.failed,
      skipped: counts.skipped,
      todo: counts.todo,
      cancelled: counts.cancelled,
      timedOut: counts.timedOut,
    }
    for (const key of ['cases', 'passed', 'failed', 'skipped', 'todo', 'cancelled', 'timedOut']) {
      const value = runCompleteCounts[key]
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        if (!nonFiniteCountKeys.has(key)) {
          nonFiniteCountKeys.add(key)
          addStructural(`报告 run_complete.counts.${key} 缺失或不是有效数值`)
        }
        continue
      }
      if (value !== parsed[key]) {
        addStructural(`报告 run_complete.counts.${key}=${value} 与逐例统计 ${parsed[key]} 不一致`)
      }
    }
  }
  return inspection
}

export function resolveScriptPath(value: string, root: string): string {
  return isAbsolute(value) ? value : resolve(root, value)
}

export function resolveInputPath(value: string, cwd: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}


interface BaselineIdentity {
  node: string | null
  platform: string | null
  arch: string | null
  productDigest: string | null
  browser: string | null
  browserVersion: string | null
  depsHash: string | null
  commit: string | null
}

function identityString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function extractIdentity(environment: Record<string, unknown>, raw: Record<string, unknown>): BaselineIdentity {
  const browserObject = environment.browser
  let browser = identityString(environment.browser)
  let browserVersion = identityString(environment.browserVersion)
  if (browserObject && typeof browserObject === 'object' && !Array.isArray(browserObject)) {
    const record = browserObject as Record<string, unknown>
    const name = identityString(record.name) ?? identityString(record.id) ?? identityString(record.browser)
    const version = identityString(record.version)
    if (name && version) browser = `${name}@${version}`
    else if (name) browser = name
    else if (version) browser = version
    if (!browserVersion && version) browserVersion = version
  }
  return {
    node: identityString(environment.node) ?? identityString(raw.node),
    platform: identityString(environment.platform) ?? identityString(raw.platform),
    arch: identityString(environment.arch) ?? identityString(raw.arch),
    productDigest: identityString(environment.productDigest)
      ?? identityString(environment.buildDigest)
      ?? identityString(raw.productDigest)
      ?? identityString(raw.buildDigest),
    browser,
    browserVersion,
    depsHash: identityString(environment.depsHash)
      ?? identityString(environment.dependenciesHash)
      ?? identityString(raw.depsHash),
    commit: identityString(environment.commit) ?? identityString(raw.commit),
  }
}

function normalizeReportKey(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '')
}

function pathsOverlap(first: string, second: string): boolean {
  const normalize = (value: string) => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const a = normalize(first)
  const b = normalize(second)
  if (a === b) return true
  const rel = (from: string, to: string) => relative(from, to)
  const aToB = rel(a, b)
  const bToA = rel(b, a)
  const inside = (value: string) => value.length > 0 && !value.startsWith('..') && !isAbsolute(value)
  return inside(aToB) || inside(bToA)
}

export interface BaselineIssue {
  code: string
  message: string
}

export interface BaselineValidationResult {
  ok: boolean
  path: string
  runId: string | null
  mode: string | null
  status: string | null
  green: boolean
  productDigest: string | null
  issues: BaselineIssue[]
}

export interface BaselineValidationInput {
  baselineDir: string
  runDir: string
  runId: string
  files: string[]
  fileHashes: Record<string, string>
  environment: Record<string, unknown>
  productDigest: string
}

// Preflight validation of a candidate baseline before spending time on the run.
// It enforces a complete, green, independent, same-input serial baseline; the
// independent verifier re-checks structure and performs per-case comparison.
export function validateBaseline(input: BaselineValidationInput): BaselineValidationResult {
  const baselineDir = resolve(input.baselineDir)
  const issues: BaselineIssue[] = []
  const add = (code: string, message: string) => issues.push({ code, message })
  const result: BaselineValidationResult = {
    ok: false,
    path: baselineDir,
    runId: null,
    mode: null,
    status: null,
    green: false,
    productDigest: null,
    issues,
  }
  if (!existsSync(baselineDir) || !statSync(baselineDir).isDirectory()) {
    add('baseline_missing', `基线目录不存在或不是目录：${baselineDir}`)
    return result
  }
  if (pathsOverlap(baselineDir, resolve(input.runDir))) {
    add('baseline_dir_overlap', `基线目录与本次运行目录重叠：基线 ${baselineDir}，本次 ${resolve(input.runDir)}`)
  }
  const manifestPath = join(baselineDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    add('baseline_manifest_missing', `基线缺少 manifest.json：${manifestPath}`)
    return result
  }
  let raw: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      add('baseline_manifest_invalid', `基线 manifest.json 顶层不是对象：${manifestPath}`)
      return result
    }
    raw = parsed as Record<string, unknown>
  } catch (error) {
    add('baseline_manifest_invalid', `基线 manifest.json 无法解析：${(error as Error).message}`)
    return result
  }
  const baselineRunId = identityString(raw.runId)
  const baselineMode = identityString(raw.mode)
  const baselineStatus = identityString(raw.status)
  result.runId = baselineRunId
  result.mode = baselineMode
  result.status = baselineStatus
  if (raw.kind !== undefined && raw.kind !== 'octoday-browser-test-manifest') {
    add('baseline_manifest_invalid', `基线 manifest kind 不受支持：${String(raw.kind)}`)
  }
  if (!baselineRunId) add('baseline_manifest_invalid', '基线 manifest 缺少唯一 runId')
  else if (baselineRunId === input.runId) {
    add('baseline_same_run_id', `基线 runId 与本次运行相同（${baselineRunId}），基线必须独立`)
  }
  const acceptance = raw.acceptance && typeof raw.acceptance === 'object' && !Array.isArray(raw.acceptance)
    ? raw.acceptance as Record<string, unknown>
    : null
  if (acceptance && identityString(acceptance.mode) === 'diagnostic') {
    add('baseline_diagnostic', '基线是显式诊断运行（acceptance.mode=diagnostic），不能作为正式等价验收基线')
  } else if (acceptance && (acceptance.formalEquivalence === false || acceptance.qualified === false)) {
    add('baseline_not_qualified', '基线 acceptance 标记为非正式等价或不合格（formalEquivalence/qualified 为 false），不能作为正式等价验收基线')
  }
  if (baselineMode !== 'serial') {
    add('baseline_not_serial', `基线必须是串行运行（mode=serial），实际为 ${baselineMode ?? '缺失'}`)
  }
  if (raw.complete !== true) add('baseline_not_complete', '基线 manifest.complete 不是 true（运行未完整结束）')
  if (baselineStatus !== 'passed') add('baseline_not_passed', `基线运行状态不是 passed：${baselineStatus ?? '缺失'}`)
  if (raw.exitCode !== 0) add('baseline_not_passed', `基线 manifest.exitCode 不是 0：${String(raw.exitCode)}`)
  if (raw.interruptedBy !== undefined && raw.interruptedBy !== null) {
    add('baseline_not_passed', `基线运行被中断：${String(raw.interruptedBy)}`)
  }
  if (Array.isArray(raw.errors) && raw.errors.length > 0) {
    add('baseline_manifest_errors', `基线 manifest 记录了错误：${raw.errors.map(value => String(value)).join('; ')}`)
  }
  const cleanup = raw.cleanup && typeof raw.cleanup === 'object' ? raw.cleanup as Record<string, unknown> : null
  if (!cleanup || cleanup.ok !== true) {
    add('baseline_cleanup_failed', '基线清理未通过（manifest.cleanup.ok 不是 true）')
  }
  if (Array.isArray(raw.cleanups)) {
    const failedCleanups = raw.cleanups.filter(record => {
      if (!record || typeof record !== 'object') return false
      const entry = record as Record<string, unknown>
      return entry.blocking !== false && entry.ok !== true
    })
    if (failedCleanups.length > 0) add('baseline_cleanup_failed', '基线存在阻断性清理失败项（manifest.cleanups）')
  }
  if (raw.shardCount !== 1) add('baseline_not_serial', `基线 shardCount 必须是 1，实际为 ${String(raw.shardCount)}`)
  const shards = Array.isArray(raw.shards) ? raw.shards : null
  if (!shards || shards.length !== 1) {
    add('baseline_not_serial', `基线必须恰好包含 1 个分片，实际为 ${shards ? shards.length : '缺失'}`)
  }
  const baselineFiles: string[] = Array.isArray(raw.files)
    ? raw.files.filter((file): file is string => typeof file === 'string' && file.length > 0).map(normalizeReportKey)
    : []
  if (baselineFiles.length === 0) add('baseline_manifest_invalid', '基线 manifest 缺少文件清单 files')
  const baselineHashMap = new Map<string, string>()
  if (raw.fileHashes && typeof raw.fileHashes === 'object' && !Array.isArray(raw.fileHashes)) {
    for (const [file, hash] of Object.entries(raw.fileHashes as Record<string, unknown>)) {
      if (typeof hash === 'string' && hash.length > 0) baselineHashMap.set(normalizeReportKey(file), hash)
    }
  }
  if (baselineFiles.length > 0 && baselineHashMap.size === 0) {
    add('baseline_manifest_invalid', '基线 manifest 缺少文件哈希 fileHashes')
  }
  const currentFiles = new Set(input.files.map(normalizeReportKey))
  const baselineFileSet = new Set(baselineFiles)
  for (const file of currentFiles) {
    if (!baselineFileSet.has(file)) add('baseline_file_set_mismatch', `基线缺少当前文件：${file}`)
  }
  for (const file of baselineFileSet) {
    if (!currentFiles.has(file)) add('baseline_file_set_mismatch', `基线包含当前不存在的文件：${file}`)
  }
  for (const file of currentFiles) {
    if (!baselineFileSet.has(file)) continue
    const baselineHash = baselineHashMap.get(file) ?? null
    const currentHash = input.fileHashes[file] ?? null
    if (!baselineHash) add('baseline_file_hash_missing', `基线缺少文件哈希：${file}`)
    else if (currentHash && baselineHash !== currentHash) {
      add('baseline_file_hash_mismatch', `基线文件哈希与当前不一致：${file}`)
    }
  }
  if (baselineFiles.length > 0 && baselineHashMap.size > 0) {
    const recomputed = hashFileSet(baselineFiles, Object.fromEntries(baselineHashMap))
    const declared = identityString(raw.fileSetSha256)
    if (!declared) add('baseline_manifest_invalid', '基线 manifest 缺少 fileSetSha256')
    else if (declared !== recomputed) add('baseline_manifest_invalid', '基线 manifest 文件集合摘要与 files/fileHashes 不一致')
  }

  const baselineEnvironment = raw.environment && typeof raw.environment === 'object' && !Array.isArray(raw.environment)
    ? raw.environment as Record<string, unknown>
    : {}
  if (!raw.environment || typeof raw.environment !== 'object' || Array.isArray(raw.environment)) {
    add('baseline_manifest_invalid', '基线 manifest 缺少 environment 对象')
  }
  const baselineIdentity = extractIdentity(baselineEnvironment, raw)
  const currentIdentity = extractIdentity(input.environment, {
    node: input.environment.node,
    platform: input.environment.platform,
    arch: input.environment.arch,
    productDigest: input.productDigest,
  })
  result.productDigest = baselineIdentity.productDigest
  if (identityString(raw.productDigest) && identityString(raw.productDigest) !== input.productDigest) {
    add('baseline_product_digest_mismatch', `基线 productDigest 与当前不一致（基线 ${String(raw.productDigest)}，当前 ${input.productDigest}）`)
  }
  for (const key of ['node', 'platform', 'arch', 'productDigest'] as const) {
    const baselineValue = baselineIdentity[key]
    const currentValue = currentIdentity[key]
    if (!baselineValue) add('baseline_environment_missing', `基线 environment 缺少 ${key}`)
    else if (currentValue && baselineValue !== currentValue) {
      add('baseline_environment_mismatch', `环境字段 ${key} 与基线不一致（基线 ${baselineValue}，当前 ${currentValue}）`)
    }
  }
  for (const key of ['browser', 'browserVersion', 'depsHash', 'commit'] as const) {
    const baselineValue = baselineIdentity[key]
    const currentValue = currentIdentity[key]
    if (baselineValue === null && currentValue === null) continue
    if (baselineValue === null || currentValue === null) {
      add('baseline_environment_mismatch', `环境字段 ${key} 仅一方提供（基线 ${baselineValue ?? '缺失'}，当前 ${currentValue ?? '缺失'}）`)
      continue
    }
    if (baselineValue !== currentValue) {
      add('baseline_environment_mismatch', `环境字段 ${key} 与基线不一致（基线 ${baselineValue}，当前 ${currentValue}）`)
    }
  }

  // Inspect the serial baseline report(s) for greenness and integrity.
  let reportCases = 0
  let reportCasesPassed = 0
  let reportFailure = false
  const reportFiles = new Set<string>()
  if (shards) {
    for (const rawShard of shards) {
      if (!rawShard || typeof rawShard !== 'object') continue
      const shard = rawShard as Record<string, unknown>
      const index = typeof shard.index === 'number' ? shard.index : -1
      if (shard.status !== 'passed') add('baseline_not_green', `基线分片 ${index} 状态不是 passed：${String(shard.status)}`)
      if (shard.exitCode !== 0) add('baseline_not_green', `基线分片 ${index} 退出码不是 0：${String(shard.exitCode)}`)
      if (shard.signal !== undefined && shard.signal !== null) add('baseline_not_green', `基线分片 ${index} 被信号终止：${String(shard.signal)}`)
      if (shard.cleanupOk === false) add('baseline_cleanup_failed', `基线分片 ${index} 清理失败`)
      if (identityString(shard.error)) add('baseline_not_green', `基线分片 ${index} 记录错误：${String(shard.error)}`)
      const reportFileRaw = identityString(shard.reportFile)
      if (!reportFileRaw) {
        add('baseline_report_missing', `基线分片 ${index} 缺少 reportFile`)
        continue
      }
      const reportFile = isAbsolute(reportFileRaw) ? resolve(reportFileRaw) : resolve(baselineDir, reportFileRaw)
      if (!existsSync(reportFile) || !statSync(reportFile).isFile()) {
        add('baseline_report_missing', `基线报告文件缺失：${reportFile}`)
        continue
      }
      let text: string
      try { text = readFileSync(reportFile, 'utf8') } catch (error) {
        add('baseline_report_unreadable', `无法读取基线报告：${reportFile}（${(error as Error).message}）`)
        continue
      }
      if (text.trim().length === 0) {
        add('baseline_report_corrupt', `基线报告为空：${reportFile}`)
        continue
      }
      let runStartSeen = false
      let runCompleteSeen = false
      let recordAfterComplete = false
      const caseIdentities = new Set<string>()
      let runCompleteCounts: Record<string, unknown> | null = null
      let runCompleteSuccess: unknown = null
      let runCompleteComplete: unknown = null
      let runCompleteFiles: unknown = null
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        let record: Record<string, unknown>
        try {
          const parsed: unknown = JSON.parse(line)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
          record = parsed as Record<string, unknown>
        } catch {
          add('baseline_report_corrupt', `基线报告包含无法解析的行：${reportFile}`)
          reportFailure = true
          break
        }
        const type = identityString(record.type) ?? ''
        if (runCompleteSeen) recordAfterComplete = true
        if (type === 'run_start') {
          runStartSeen = true
          const digest = identityString(record.productDigest)
          if (digest && digest !== input.productDigest) {
            add('baseline_report_identity_mismatch', `基线报告 run_start.productDigest 与当前不一致（报告 ${digest}，当前 ${input.productDigest}）`)
          }
        } else if (type === 'case') {
          const outcome = identityString(record.outcome) ?? 'missing'
          const pathPart = Array.isArray(record.path) ? record.path.map(value => String(value)) : []
          const identity = JSON.stringify([
            normalizeReportKey(String(record.file ?? '')),
            pathPart.length > 0 ? pathPart : String(record.fullName ?? record.name ?? ''),
            record.line ?? null,
            record.column ?? null,
            record.occurrence ?? null,
          ])
          if (caseIdentities.has(identity)) {
            add('baseline_report_corrupt', `基线报告包含重复用例：${String(record.fullName ?? record.name ?? '?')}（${String(record.file ?? '?')}）`)
          }
          caseIdentities.add(identity)
          if (outcome === 'pass') reportCasesPassed++
          else {
            reportFailure = true
            if (outcome === 'fail') add('baseline_failed_case', `基线包含失败用例：${String(record.fullName ?? record.name ?? '?')}（${String(record.file ?? '?')}）`)
            else if (outcome === 'skip') add('baseline_skipped_case', `基线包含跳过用例：${String(record.fullName ?? record.name ?? '?')}（${String(record.file ?? '?')}）`)
            else if (outcome === 'todo') add('baseline_todo_case', `基线包含待办用例：${String(record.fullName ?? record.name ?? '?')}（${String(record.file ?? '?')}）`)
            else if (outcome === 'cancelled') add('baseline_cancelled_case', `基线包含取消用例：${String(record.fullName ?? record.name ?? '?')}（${String(record.file ?? '?')}）`)
            else if (outcome === 'timeout') add('baseline_timeout_case', `基线包含超时用例：${String(record.fullName ?? record.name ?? '?')}（${String(record.file ?? '?')}）`)
            else add('baseline_report_corrupt', `基线用例结局无效：${outcome}（${reportFile}）`)
          }
          if (record.passed === false && outcome === 'pass') {
            add('baseline_report_corrupt', `基线用例 passed=false 与 outcome=pass 矛盾：${String(record.fullName ?? record.name ?? '?')}`)
          }
          reportCases++
        } else if (type === 'suite') {
          const outcome = identityString(record.outcome) ?? 'missing'
          if (outcome !== 'pass') {
            reportFailure = true
            add('baseline_not_green', `基线套件结局不是 pass：${String(record.fullName ?? record.name ?? '?')}（outcome=${outcome}）`)
          }
        } else if (type === 'file_complete') {
          const file = identityString(record.file)
          if (file) reportFiles.add(normalizeReportKey(file))
          const outcome = identityString(record.outcome) ?? 'missing'
          if (outcome !== 'pass' || record.passed === false) {
            reportFailure = true
            add('baseline_not_green', `基线文件结局不是通过：${file ?? '?'}（outcome=${outcome}）`)
          }
          if (typeof record.exitCode === 'number' && record.exitCode !== 0) {
            reportFailure = true
            add('baseline_not_green', `基线文件执行退出码非 0：${file ?? '?'}（${record.exitCode}）`)
          }
          if (record.signal !== undefined && record.signal !== null) {
            reportFailure = true
            add('baseline_not_green', `基线文件被信号终止：${file ?? '?'}（${String(record.signal)}）`)
          }
        } else if (type === 'file_summary') {
          if (record.success === false) {
            reportFailure = true
            add('baseline_not_green', `基线文件汇总 success=false：${String(record.file ?? '?')}`)
          }
          const counts = record.counts && typeof record.counts === 'object' ? record.counts as Record<string, unknown> : null
          if (counts) {
            for (const key of ['failed', 'skipped', 'todo', 'cancelled']) {
              const value = counts[key]
              if (typeof value === 'number' && value > 0) {
                reportFailure = true
                add('baseline_not_green', `基线文件汇总 ${String(record.file ?? '?')} 的 ${key}=${value}，基线必须全部通过`)
              }
            }
          }
        } else if (type === 'run_complete') {
          runCompleteSeen = true
          runCompleteComplete = record.complete
          runCompleteSuccess = record.success
          runCompleteFiles = record.files
          runCompleteCounts = record.counts && typeof record.counts === 'object' && !Array.isArray(record.counts)
            ? record.counts as Record<string, unknown>
            : null
          if (record.complete !== true) {
            reportFailure = true
            add('baseline_report_incomplete', `基线报告 run_complete.complete 不是 true：${reportFile}`)
          }
          if (record.success !== true) {
            reportFailure = true
            add('baseline_not_green', `基线报告 run_complete.success 不是 true：${reportFile}`)
          }
        }
      }
      if (!runStartSeen) add('baseline_report_corrupt', `基线报告缺少 run_start：${reportFile}`)
      if (!runCompleteSeen) add('baseline_report_incomplete', `基线报告缺少 run_complete（不完整或截断）：${reportFile}`)
      if (recordAfterComplete) add('baseline_report_corrupt', `基线报告在 run_complete 之后仍有记录：${reportFile}`)
      if (runCompleteComplete !== true || runCompleteSuccess !== true) reportFailure = true
      if (!runCompleteCounts) {
        add('baseline_report_corrupt', `基线报告 run_complete 缺少 counts：${reportFile}`)
      } else {
        for (const key of ['failed', 'skipped', 'todo', 'cancelled', 'timedOut']) {
          const value = runCompleteCounts[key]
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            add('baseline_report_corrupt', `基线报告 run_complete.counts 缺少有效 ${key}：${reportFile}`)
            continue
          }
          if (value !== 0) {
            reportFailure = true
            add('baseline_not_green', `基线报告 run_complete.counts.${key}=${value}，基线必须全部通过且无跳过/取消/超时`)
          }
        }
        if (typeof runCompleteCounts.cases === 'number' && runCompleteCounts.cases !== reportCases) {
          add('baseline_report_corrupt', `基线报告 run_complete.counts.cases=${runCompleteCounts.cases} 与实际用例数 ${reportCases} 不一致：${reportFile}`)
        }
        if (typeof runCompleteCounts.passed === 'number' && runCompleteCounts.passed !== reportCasesPassed) {
          add('baseline_report_corrupt', `基线报告 run_complete.counts.passed=${runCompleteCounts.passed} 与实际通过数 ${reportCasesPassed} 不一致：${reportFile}`)
        }
      }
      if (Array.isArray(runCompleteFiles)) {
        const declared = new Set(runCompleteFiles
          .filter((file): file is string => typeof file === 'string' && file.length > 0)
          .map(normalizeReportKey))
        for (const file of baselineFileSet) {
          if (!declared.has(file)) add('baseline_report_incomplete', `基线报告 run_complete.files 缺少文件：${file}`)
        }
        for (const file of declared) {
          if (!baselineFileSet.has(file)) add('baseline_report_corrupt', `基线报告 run_complete.files 含未登记文件：${file}`)
        }
      } else if (runCompleteSeen) {
        add('baseline_report_corrupt', `基线报告 run_complete 缺少 files 数组：${reportFile}`)
      }
    }
  }
  if (reportCases === 0) add('baseline_report_incomplete', '基线报告没有任何用例记录')
  if (baselineFiles.length > 0 && reportFiles.size !== baselineFiles.length) {
    const missing = [...baselineFileSet].filter(file => !reportFiles.has(file))
    if (missing.length > 0) add('baseline_report_incomplete', `基线报告缺少文件完成事件：${missing.join(', ')}`)
  }
  result.green = !reportFailure && reportCases > 0 && issues.every(issue => !issue.code.startsWith('baseline_not_green') && issue.code !== 'baseline_failed_case')
  result.ok = issues.length === 0
  return result
}
