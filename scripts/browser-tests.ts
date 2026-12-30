import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, arch, cpus, freemem, platform, release, tmpdir, totalmem, type as osType } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EXIT_OK, EXIT_SIGINT, EXIT_SIGTERM, EXIT_TEST_FAILURE, EXIT_TIMEOUT, EXIT_USAGE, EXIT_VERIFY_FAILURE,
  UsageError, buildChildEnv, buildNodeTestArgs, captureSourceInputs, collectFileDigests, createManifest,
  discoverBrowserTestFiles, generateRunId, hashDirectory, helpText, inspectShardReport, isSoftReportOutcome,
  loadDurations, loadSerialGroups, matchDurations, parseCli, parseDurationsJsonl, planShards, reporterModuleUrl,
  resolveInputPath, resolveScriptPath, sha256Buffer, sha256File, validateBaseline, validatePartition, validateRunId,
} from './browser-tests-core.ts'
import type {
  AcceptanceOutcomeCounts, AcceptanceRecord, BaselineValidationResult, BrowserTestManifest, CliOptions,
  DurationSourceRecord, ManifestShard, ShardPlan, VerifyRecord, CleanupRecord,
} from './browser-tests-core.ts'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const scriptDir = dirname(fileURLToPath(import.meta.url))

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

function writeManifest(runDir: string, manifest: BrowserTestManifest): void {
  const target = join(runDir, 'manifest.json')
  const temporary = join(runDir, `.manifest.${process.pid}.tmp`)
  const content = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(temporary, content)
  try {
    renameSync(temporary, target)
  } catch {
    writeFileSync(target, content)
    try { unlinkSync(temporary) } catch {}
  }
}

function safeWriteManifest(runDir: string, manifest: BrowserTestManifest): void {
  try { writeManifest(runDir, manifest) } catch (error) {
    console.error(`无法写入 manifest：${(error as Error).message}`)
  }
}

function prepareRunDir(runDir: string): void {
  if (existsSync(runDir)) {
    if (!statSync(runDir).isDirectory()) throw new UsageError(`运行目录路径已存在且不是目录：${runDir}`)
    if (readdirSync(runDir).length > 0) {
      throw new UsageError(`运行目录非空，拒绝混入旧报告：${runDir}（请更换 --out 或 --run-id）`)
    }
  } else {
    mkdirSync(runDir, { recursive: true })
  }
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  mkdirSync(join(runDir, 'logs'), { recursive: true })
}

function commandOutput(command: string, args: string[], cwd: string, shell = false): { ok: boolean; stdout: string } {
  try {
    const result = shell
      ? spawnSync([command, ...args].join(' '), { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true, shell: true })
      : spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true })
    if (result.error) return { ok: false, stdout: '' }
    return { ok: result.status === 0, stdout: result.stdout ?? '' }
  } catch {
    return { ok: false, stdout: '' }
  }
}

function browserName(filePath: string | null): string | null {
  if (!filePath) return null
  const lower = filePath.toLowerCase()
  if (lower.includes('msedge') || lower.includes('edge')) return 'msedge'
  if (lower.includes('chrome')) return 'chrome'
  if (lower.includes('chromium')) return 'chromium'
  return filePath.replace(/\\/g, '/').split('/').pop() ?? null
}

function detectBrowser(): { name: string | null; path: string | null; exists: boolean; version: string | null; source: string | null } {
  const envPath = process.env.OCTODAY_BROWSER || process.env.FRONT_DAY_BROWSER || null
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  const found = envPath ?? candidates.find(candidate => existsSync(candidate)) ?? null
  const versionMatch = found?.match(/(?:^|[\\/])(\d+\.\d+\.\d+(?:\.\d+)?)(?:[\\/]|$)/)
  return {
    name: browserName(found),
    path: found,
    exists: found ? existsSync(found) : false,
    version: versionMatch?.[1] ?? null,
    source: envPath ? 'env' : found ? 'detected' : null,
  }
}

function captureEnvironment(): { environment: Record<string, unknown>; productDigest: string } {
  let packageJsonSha256: string | null = null
  let pnpmLockSha256: string | null = null
  let playwrightCore: string | null = null
  try { packageJsonSha256 = sha256File(join(root, 'package.json')).sha256 } catch {}
  try { pnpmLockSha256 = sha256File(join(root, 'pnpm-lock.yaml')).sha256 } catch {}
  try {
    const value = JSON.parse(readFileSync(join(root, 'node_modules', 'playwright-core', 'package.json'), 'utf8')) as { version?: string }
    playwrightCore = typeof value.version === 'string' ? value.version : null
  } catch {}
  const pnpmResult = commandOutput('pnpm', ['--version'], root, process.platform === 'win32')
  const pnpmVersion = pnpmResult.ok ? pnpmResult.stdout.trim().split(/\r?\n/).at(-1) ?? null : null

  const head = commandOutput('git', ['rev-parse', 'HEAD'], root)
  const branch = commandOutput('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)
  const status = commandOutput('git', ['status', '--porcelain=v1'], root)
  const statusLines = status.ok ? status.stdout.split(/\r?\n/).filter(line => line.length > 0) : []
  const git = {
    available: head.ok || branch.ok || status.ok,
    head: head.ok ? head.stdout.trim() : null,
    branch: branch.ok ? branch.stdout.trim() : null,
    dirty: status.ok ? statusLines.length > 0 : null,
    changedFiles: status.ok ? statusLines.length : null,
    untrackedFiles: status.ok ? statusLines.filter(line => line.startsWith('??')).length : null,
    statusSha256: status.ok ? sha256Buffer(status.stdout) : null,
  }
  const dist = hashDirectory(root, 'dist')
  const browser = detectBrowser()
  const sourceInputs = captureSourceInputs(root)
  const productDigest = sha256Buffer(JSON.stringify({
    node: process.version,
    packageJsonSha256,
    pnpmLockSha256,
    playwrightCore,
    dist: dist.exists ? { sha256: dist.sha256, fileCount: dist.fileCount, bytes: dist.bytes } : null,
    sources: sourceInputs.digest,
  }))
  const cpuList = cpus()
  const environment = {
    capturedAt: new Date().toISOString(),
    node: process.version,
    sourceInputs,
    nodeRuntime: {
      platform: process.platform,
      arch: process.arch,
      modules: process.versions.modules,
      v8: process.versions.v8,
    },
    platform: process.platform,
    arch: process.arch,
    pnpm: pnpmVersion,
    playwrightCore,
    productDigest,
    depsHash: pnpmLockSha256 ?? packageJsonSha256,
    commit: git.head,
    browser,
    browserVersion: browser.version,
    os: {
      platform: process.platform,
      type: osType(),
      release: release(),
      arch: arch(),
      cpuCount: cpuList.length,
      availableParallelism: availableParallelism(),
      cpuModel: cpuList[0]?.model?.trim() ?? null,
      totalMemoryBytes: totalmem(),
      freeMemoryBytes: freemem(),
    },
    package: { packageJsonSha256, pnpmLockSha256 },
    dist: dist.exists ? dist : null,
    git,
  }
  return { environment, productDigest }
}

function killProcessTree(child: ChildProcess, force: boolean): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 })
    } catch {}
    return
  }
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  try {
    process.kill(-child.pid, signal)
  } catch {
    try { child.kill(signal) } catch {}
  }
}

interface OrphanScanResult {
  ok: boolean
  leftovers: Array<{ pid: number; name: string }>
  detail: string
}

// Read-only scan for server/browser processes created by this run that outlived
// their test shard. It never kills anything and only reports matching leftovers.
function scanOrphanProcesses(runId: string, sinceIso: string): OrphanScanResult {
  if (process.platform === 'win32') {
    const script = [
      '$since = [datetime]::Parse($env:OCTODAY_ORPHAN_SINCE, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToLocalTime();',
      '$all = @(Get-CimInstance Win32_Process);',
      '$byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }',
      '$all | Where-Object {',
      '  $_.CreationDate -ge $since -and (',
      "    ($_.Name -match '^node(\\.exe)?$' -and $_.CommandLine -match 'server[\\\\/]index\\.ts') -or",
      "    ($_.Name -match '^(chrome|msedge|chromium|headless_shell)(\\.exe)?$' -and $_.CommandLine -match 'playwright' -and $_.CommandLine -match '--headless')",
      '  )',
      '} | Where-Object {',
      '  $parentId = [int]$_.ParentProcessId;',
      '  $parentId -gt 0 -and -not $byId.ContainsKey($parentId)',
      '} | ForEach-Object { "$($_.ProcessId)`t$($_.Name)" }',
    ].join('\n')
    try {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, OCTODAY_ORPHAN_SINCE: sinceIso },
      })
      if (result.error || result.status !== 0) {
        return { ok: false, leftovers: [], detail: result.error?.message ?? (result.stderr || `powershell 退出码 ${result.status}`) }
      }
      const leftovers = (result.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
        const [pidText, ...nameParts] = line.split('\t')
        const pid = Number(pidText)
        return Number.isInteger(pid) && pid > 0 ? { pid, name: nameParts.join('\t').trim() || 'unknown' } : null
      }).filter((entry): entry is { pid: number; name: string } => entry !== null)
      return {
        ok: true,
        leftovers,
        detail: leftovers.length === 0 ? 'none' : leftovers.map(entry => `${entry.pid}:${entry.name}`).join(', '),
      }
    } catch (error) {
      return { ok: false, leftovers: [], detail: (error as Error).message }
    }
  }
  try {
    const result = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024 })
    if (result.error || result.status !== 0) {
      return { ok: false, leftovers: [], detail: result.error?.message ?? (result.stderr || `ps 退出码 ${result.status}`) }
    }
    const marker = `OCTODAY_TEST_RUN_ID=${runId}`
    const leftovers: Array<{ pid: number; name: string }> = []
    for (const line of (result.stdout ?? '').split(/\r?\n/)) {
      const match = line.trim().match(/^(\d+)\s+(.+)$/)
      if (!match) continue
      const pid = Number(match[1])
      const args = match[2]
      const looksServer = /server[\\/]index\.ts/.test(args)
      const looksBrowser = /--headless/.test(args) && /playwright/i.test(args)
      if (!looksServer && !looksBrowser) continue
      if (pid === process.pid) continue
      try {
        const environ = readFileSync(`/proc/${pid}/environ`).toString('utf8')
        if (!environ.split('\0').includes(marker)) continue
      } catch {
        continue
      }
      leftovers.push({ pid, name: looksServer ? 'node-server' : 'browser' })
    }
    return {
      ok: true,
      leftovers,
      detail: leftovers.length === 0 ? 'none' : leftovers.map(entry => `${entry.pid}:${entry.name}`).join(', '),
    }
  } catch (error) {
    return { ok: false, leftovers: [], detail: (error as Error).message }
  }
}

function describeAcceptance(record: AcceptanceRecord, baselinePath: string | null): string {
  const where = baselinePath ? `基线 ${baselinePath}` : '无基线'
  if (record.mode === 'diagnostic') {
    return record.baselineComparison
      ? `诊断模式（非正式等价验收；已与基线对照仅供诊断，${where}）`
      : '诊断模式（非正式等价验收，未做基线对照）'
  }
  if (record.formalEquivalence && record.baselineComparison) {
    return `正式等价验收（已校验独立、同输入、全部通过的串行基线：${where}）`
  }
  if (record.formalEquivalence) {
    return '正式串行运行（全部用例通过且无跳过/待办/取消/超时后可后续作为等价验收基线）'
  }
  return `正式运行（${where}）`
}

function summarizeReportProblems(messages: string[], prefix: string): string {
  const preview = messages.slice(0, 5).join('；')
  const more = messages.length > 5 ? `；等共 ${messages.length} 项` : ''
  return `${prefix}（${messages.length} 项）：${preview}${more}`
}

async function main(): Promise<number> {
  let options: CliOptions
  try {
    options = parseCli(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`错误：${error.message}`)
      console.error('使用 --help 查看用法')
      return EXIT_USAGE
    }
    throw error
  }
  if (options.help) {
    process.stdout.write(`${helpText()}\n`)
    return EXIT_OK
  }

  let files: string[]
  try {
    files = discoverBrowserTestFiles(root)
  } catch (error) {
    console.error(`错误：${(error as Error).message}`)
    return EXIT_USAGE
  }
  if (files.length === 0) {
    console.error('错误：tests/browser 中没有 *.spec.ts 文件')
    return EXIT_USAGE
  }

  const baselinePath = options.baseline ? resolveInputPath(options.baseline, process.cwd()) : null

  // Historical durations are only a scheduling hint. Missing or unreadable
  // sources warn and fall back to balanced/round-robin assignment; they never
  // influence equivalence verification (which is decided by the baseline check).
  let matchedDurations: Record<string, number> = {}
  let unknownDurationFiles: string[] = [...files]
  let durationsSource: string | null = null
  let durationsKind: DurationSourceRecord['kind'] = 'none'
  let durationsError: string | null = null
  const loadSchedulingDurations = (source: string, kind: 'explicit' | 'baseline'): void => {
    try {
      const loaded = loadDurations(source, root)
      durationsSource = loaded.sourceLabel
      durationsKind = kind
      const matched = matchDurations(files, loaded.durations, root)
      matchedDurations = matched.matched
      unknownDurationFiles = matched.unknown
      if (Object.keys(matched.matched).length === 0) {
        console.error(`[调度] 提示：耗时来源 ${source} 未匹配到任何文件，仅用于调度，已回退均衡分配`)
      }
    } catch (error) {
      durationsError = (error as Error).message
      durationsSource = kind === 'explicit' ? source : null
      durationsKind = kind
      matchedDurations = {}
      unknownDurationFiles = [...files]
      console.error(`[调度] 提示：历史耗时来源不可用（仅影响分片调度，不影响等价校验）：${durationsError}`)
    }
  }
  if (options.mode === 'shard') {
    if (options.durations) {
      loadSchedulingDurations(resolveInputPath(options.durations, process.cwd()), 'explicit')
    } else if (baselinePath) {
      loadSchedulingDurations(baselinePath, 'baseline')
    }
  }

  let serialGroupsInfo: ReturnType<typeof loadSerialGroups> = { groups: [], ignored: [], source: null }
  let shardsPlan: ShardPlan[]
  let fallbackDurationMs: number | null = null
  try {
    if (options.mode === 'shard') {
      const groupsPath = options.serialGroups ? resolveInputPath(options.serialGroups, process.cwd()) : null
      serialGroupsInfo = loadSerialGroups(groupsPath, files, root)
      if (options.concurrencyInShard! > 1 && serialGroupsInfo.groups.length > 0) {
        throw new UsageError(
          `--concurrency-in-shard ${options.concurrencyInShard} 与共享资源串行组冲突：`
          + `已加载 ${serialGroupsInfo.groups.length} 个串行组，片内并发 > 1 无法保证同组文件互斥。`
          + '请使用默认的 --concurrency-in-shard 1（片内串行）；确需片内并发时请显式提供空的 --serial-groups。',
        )
      }
      const planned = planShards(files, options.shards!, options.strategy!, matchedDurations, serialGroupsInfo.groups)
      shardsPlan = planned.shards
      unknownDurationFiles = planned.unknownFiles
      fallbackDurationMs = planned.fallbackDurationMs
      validatePartition(files, shardsPlan.map(shard => shard.files))
    } else {
      shardsPlan = [{ index: 0, files: [...files], plannedLoadMs: 0, estimatedWeights: {} }]
      validatePartition(files, [files])
    }
  } catch (error) {
    console.error(`错误：${(error as Error).message}`)
    return EXIT_USAGE
  }

  if (options.dryRun) {
    const plan = {
      runId: options.runId,
      mode: options.mode,
      concurrency: options.mode === 'shard' ? options.concurrencyInShard : options.concurrency,
      maxParallel: options.maxParallel,
      shardCount: shardsPlan.length,
      strategy: options.mode === 'shard' ? options.strategy : null,
      fileCount: files.length,
      files,
      matchedDurationFiles: Object.keys(matchedDurations).sort(),
      unknownDurationFiles: [...unknownDurationFiles].sort(),
      durationsSource,
      durationsKind,
      durationsError,
      durationsFallback: options.mode === 'shard' && Object.keys(matchedDurations).length === 0,
      diagnostic: options.diagnostic,
      acceptanceMode: options.diagnostic ? 'diagnostic' : 'formal',
      baseline: baselinePath,
      baselineValidated: false,
      serialGroups: serialGroupsInfo.groups,
      ignoredSerialGroups: serialGroupsInfo.ignored,
      serialGroupsSource: serialGroupsInfo.source,
      serialGroupsSupported: options.mode === 'shard',
      shards: shardsPlan.map(shard => ({
        index: shard.index,
        fileCount: shard.files.length,
        files: shard.files,
        plannedLoadMs: shard.plannedLoadMs,
      })),
    }
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`)
    return EXIT_OK
  }

  const reporterPath = resolveScriptPath(options.reporter, root)
  if (!existsSync(reporterPath) || !statSync(reporterPath).isFile()) {
    console.error(`错误：缺少结构化测试报告器：${reporterPath}`)
    console.error('请由 T01-C 提供 scripts/browser-test-reporter.ts，或用 --reporter 指定兼容报告器。')
    return EXIT_USAGE
  }
  const durationsReporterPath = join(scriptDir, 'browser-tests-durations.ts')
  if (!existsSync(durationsReporterPath)) {
    console.error(`错误：缺少内置耗时报告器：${durationsReporterPath}`)
    return EXIT_USAGE
  }
  const verifyScriptPath = resolveScriptPath(options.verifyScript, root)
  const verifyAvailable = existsSync(verifyScriptPath) && statSync(verifyScriptPath).isFile()
  if (!verifyAvailable && (!options.diagnostic || baselinePath)) {
    console.error(`错误：缺少独立校验脚本：${verifyScriptPath}`)
    console.error(
      options.diagnostic
        ? '诊断运行提供 --baseline 时必须存在校验脚本以执行对照；请用 --verify-script 指定，或移除 --baseline 进行无基线诊断。'
        : '正式验收必须执行独立校验（含基线等价对照）；请由 T01-C 提供 scripts/browser-test-verify.ts，或用 --verify-script 指定；'
          + '如仅做诊断运行请显式传入 --diagnostic。',
    )
    return EXIT_USAGE
  }

  let runId: string
  try {
    runId = options.runId ? validateRunId(options.runId) : generateRunId(new Date(), randomBytes(4).toString('hex'))
  } catch (error) {
    console.error(`错误：${(error as Error).message}`)
    return EXIT_USAGE
  }
  let runDir: string
  try {
    if (options.out) {
      runDir = resolveInputPath(options.out, process.cwd())
    } else {
      let tempBase = tmpdir()
      try { tempBase = realpathSync(tempBase) } catch {}
      runDir = join(tempBase, 'octoday-browser-tests', runId)
    }
  } catch (error) {
    console.error(`错误：${(error as Error).message}`)
    return EXIT_USAGE
  }
  if (!options.diagnostic && options.mode === 'concurrency') {
    console.error('错误：--mode concurrency 无法执行共享资源串行组，禁止作为正式等价验收模式；仅允许 --diagnostic 诊断或改用 --mode shard --baseline。')
    return EXIT_USAGE
  }
  if (!options.diagnostic && options.mode !== 'serial' && !baselinePath) {
    console.error(`错误：--mode ${options.mode} 正式等价验收需要 --baseline <成功串行基线运行目录>；仅诊断请显式传入 --diagnostic。`)
    return EXIT_USAGE
  }

  let manifest: BrowserTestManifest
  let productDigest = ''
  let baselineValidation: BaselineValidationResult | null = null
  let acceptanceRecord: AcceptanceRecord
  try {
    const captured = captureEnvironment()
    productDigest = captured.productDigest
    const digests = collectFileDigests(root, files)
    if (baselinePath) {
      baselineValidation = validateBaseline({
        baselineDir: baselinePath,
        runDir,
        runId,
        files,
        fileHashes: digests.fileHashes,
        environment: captured.environment,
        productDigest,
      })
      if (!baselineValidation.ok) {
        console.error(`错误：基线校验未通过，拒绝运行（${baselinePath}）：`)
        for (const issue of baselineValidation.issues) {
          console.error(`  - [${issue.code}] ${issue.message}`)
        }
        console.error('正式等价验收需要独立、完整、同输入且全部通过的串行基线（无失败/跳过/取消/超时）。')
        console.error('请先运行 pnpm test:browser:serial 生成新的串行基线并记录其 runDir，再以 --baseline <runDir> 重试；')
        console.error('如仅做分片/并发诊断（非正式等价验收），请显式传入 --diagnostic。')
        return EXIT_USAGE
      }
      console.log(`[browser-tests] 基线校验通过：${baselinePath}（runId=${baselineValidation.runId}，mode=serial，全部通过，同输入且独立）`)
    }
    prepareRunDir(runDir)
    const baselineRecord = baselinePath && baselineValidation
      ? {
        path: baselinePath,
        runId: baselineValidation.runId,
        mode: baselineValidation.mode,
        status: baselineValidation.status,
        green: baselineValidation.green,
        productDigest: baselineValidation.productDigest,
        validated: baselineValidation.ok,
      }
      : null
    if (options.diagnostic) {
      acceptanceRecord = {
        mode: 'diagnostic',
        formalEquivalence: false,
        qualified: false,
        baselineComparison: Boolean(baselinePath),
        note: baselinePath
          ? '诊断运行：非正式等价验收；已与基线对照，结果仅用于诊断'
          : '诊断运行：非正式等价验收，未做基线对照',
        baseline: baselineRecord,
        warnings: [],
      }
    } else if (options.mode === 'serial') {
      acceptanceRecord = {
        mode: 'formal',
        formalEquivalence: true,
        qualified: false,
        baselineComparison: Boolean(baselinePath),
        note: baselinePath
          ? '正式串行运行：已校验基线，结束后按实际用例结局与逐例对照判定验收资格'
          : '正式串行运行：串行基准，结束后按实际用例结局判定验收资格',
        baseline: baselineRecord,
        warnings: [],
      }
    } else {
      acceptanceRecord = {
        mode: 'formal',
        formalEquivalence: true,
        qualified: false,
        baselineComparison: true,
        note: '正式等价验收：已校验独立、同输入、全部通过的串行基线，结束后按实际用例结局与逐例对照判定验收资格',
        baseline: baselineRecord,
        warnings: [],
      }
    }
    const durationsRecord: DurationSourceRecord | null = options.mode === 'shard'
      ? {
        source: durationsKind === 'none' ? null : (durationsKind === 'explicit' ? durationsSource : baselinePath),
        kind: durationsKind,
        error: durationsError,
        matchedFiles: Object.keys(matchedDurations).length,
        unknownFiles: [...unknownDurationFiles].sort(),
        strategy: options.strategy,
        fallbackDurationMs,
      }
      : null
    const acceptanceDetail = describeAcceptance(acceptanceRecord, baselinePath)
    console.log(`[browser-tests] 验收模式：${acceptanceDetail}`)
    if (options.mode === 'shard') {
      const sourceLabel = durationsKind === 'none'
        ? 'none（无历史耗时，按均衡/轮转分配）'
        : `${durationsKind}（${durationsKind === 'explicit' ? durationsSource : baselinePath}）`
      console.log(
        `[调度] 分片=${shardsPlan.length} 策略=${options.strategy} 片内并发=${options.concurrencyInShard} 全局并发上限=${options.maxParallel}；`
        + `耗时权重来源=${sourceLabel}，匹配 ${Object.keys(matchedDurations).length}/${files.length}，未知 ${unknownDurationFiles.length}`
        + `${durationsError ? `（来源错误，已回退均衡分配：${durationsError}）` : ''}；耗时仅用于调度，正确性由基线等价校验决定`,
      )
    }
    manifest = createManifest({
      runId,
      root,
      productDigest,
      mode: options.mode,
      concurrency: options.mode === 'serial' ? 1 : options.mode === 'concurrency' ? options.concurrency : options.concurrencyInShard!,
      shardCount: shardsPlan.length,
      strategy: options.mode === 'shard' ? options.strategy : null,
      maxParallel: options.maxParallel,
      serialGroups: serialGroupsInfo.groups,
      serialGroupsSource: serialGroupsInfo.source,
      files,
      fileHashes: digests.fileHashes,
      fileSizes: digests.fileSizes,
      environment: captured.environment,
      shards: shardsPlan.map(shard => ({ index: shard.index, files: shard.files, plannedLoadMs: shard.plannedLoadMs })),
      runDir,
      durationsSource,
      unknownDurationFiles,
      acceptance: acceptanceRecord,
      durations: durationsRecord,
    })
    writeManifest(runDir, manifest)
  } catch (error) {
    console.error(`错误：初始化运行失败：${(error as Error).message}`)
    return EXIT_USAGE
  }

  const startPerf = performance.now()
  const outcomeTotals: AcceptanceOutcomeCounts = {
    cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0,
  }
  const formalFailures: string[] = []
  const diagnosticWarnings: string[] = []
  const state = {
    aborted: null as null | { reason: 'SIGINT' | 'SIGTERM' | 'timeout'; code: number },
    active: new Map<number, ChildProcess>(),
    killTimers: new Map<number, NodeJS.Timeout>(),
    safetyTimer: null as NodeJS.Timeout | null,
    timeoutTimer: null as NodeJS.Timeout | null,
  }
  let orphanScan: OrphanScanResult | null = null
  const reporterUrl = reporterModuleUrl(reporterPath)
  const durationsReporterUrl = reporterModuleUrl(durationsReporterPath)
  const baselineFiles = new Set(files)
  const totalShards = manifest.shards.length

  function mergeShardDurations(shard: ManifestShard): void {
    if (!existsSync(shard.durationsFile)) return
    try {
      const parsed = parseDurationsJsonl(readFileSync(shard.durationsFile, 'utf8'), root)
      for (const [file, duration] of Object.entries(parsed)) {
        if (!baselineFiles.has(file)) continue
        const previous = manifest.fileDurations[file] ?? 0
        manifest.fileDurations[file] = roundMs(Math.max(previous, duration))
      }
    } catch (error) {
      manifest.errors.push(`shard ${shard.index}: 无法读取耗时文件：${(error as Error).message}`)
    }
  }

  function buildCleanups(): CleanupRecord[] {
    const records: CleanupRecord[] = []
    for (const shard of manifest.shards) {
      const reportExists = existsSync(shard.reportFile)
      const reportBytes = reportExists ? statSync(shard.reportFile).size : 0
      const completed = shard.status === 'passed' || shard.status === 'failed'
      records.push({
        name: `shard-${shard.index}:report`,
        ok: reportExists && reportBytes > 0,
        blocking: true,
        detail: reportExists ? `${reportBytes} bytes` : 'missing',
      })
      records.push({
        name: `shard-${shard.index}:logs`,
        ok: existsSync(shard.stdoutFile) && existsSync(shard.stderrFile),
        blocking: true,
        detail: completed ? 'stdout/stderr captured' : `shard ${shard.status}`,
      })
      records.push({
        name: `shard-${shard.index}:durations`,
        ok: existsSync(shard.durationsFile) && statSync(shard.durationsFile).size > 0,
        blocking: false,
        detail: existsSync(shard.durationsFile) ? `${statSync(shard.durationsFile).size} bytes` : 'missing',
      })
    }
    let notificationFiles: string[] = []
    try {
      const logsDir = join(runDir, 'logs')
      notificationFiles = readdirSync(logsDir).filter(name => /^shard-\d+\.notifications\.jsonl$/.test(name))
    } catch {}
    records.push({
      name: 'notifications-silent',
      ok: notificationFiles.length === 0,
      blocking: true,
      detail: notificationFiles.length === 0 ? 'no notification log written' : notificationFiles.join(', '),
    })
    records.push({
      name: 'subprocesses',
      ok: state.active.size === 0,
      blocking: true,
      detail: `${state.active.size} active child process(es)`,
    })
    if (orphanScan) {
      records.push({
        name: 'orphan-scan',
        ok: orphanScan.ok,
        blocking: false,
        detail: orphanScan.ok ? 'read-only post-run scan completed' : `scan unavailable: ${orphanScan.detail}`,
      })
      records.push({
        name: 'orphan-processes',
        ok: orphanScan.ok && orphanScan.leftovers.length === 0,
        blocking: orphanScan.ok,
        detail: orphanScan.ok ? orphanScan.detail : 'scan unavailable',
      })
    }
    return records
  }

  function summarizeCleanups(): void {
    const failed = manifest.cleanups.filter(record => record.blocking !== false && !record.ok)
    manifest.cleanup = {
      ok: failed.length === 0,
      errors: failed.map(record => `${record.name}: ${record.detail ?? 'failed'}`),
      checkedAt: new Date().toISOString(),
    }
    for (const shard of manifest.shards) {
      const shardFailed = failed.filter(record => record.name.startsWith(`shard-${shard.index}:`))
      shard.cleanupOk = shardFailed.length === 0
      shard.cleanup = {
        ok: shardFailed.length === 0,
        errors: shardFailed.map(record => `${record.name}: ${record.detail ?? 'failed'}`),
      }
    }
  }

  function finalizeAcceptance(green: boolean, extraFailure?: string): void {
    const acceptance = manifest.acceptance
    acceptance.outcomes = { ...outcomeTotals }
    if (acceptance.mode === 'diagnostic') {
      acceptance.formalEquivalence = false
      acceptance.qualified = false
      acceptance.warnings = [...diagnosticWarnings]
      const baselineText = acceptance.baselineComparison
        ? '已与基线对照，结果仅用于诊断'
        : '未做基线对照'
      const warningText = diagnosticWarnings.length > 0
        ? `；警告：包含 ${diagnosticWarnings.length} 项跳过/待办用例（仅诊断记录，不得作为正式验收依据）`
        : ''
      const failureText = extraFailure ? `；${extraFailure}` : ''
      acceptance.note = `诊断运行：非正式等价验收；${baselineText}${warningText}${failureText}`
      return
    }
    const ok = green && !extraFailure
    acceptance.qualified = ok
    acceptance.formalEquivalence = ok
    acceptance.warnings = ok ? [] : [...formalFailures]
    if (ok) {
      if (manifest.mode === 'serial') {
        acceptance.note = acceptance.baselineComparison
          ? '正式串行运行：全部用例通过且无跳过/待办/取消/超时，并已通过基线逐例对照'
          : '正式串行运行：全部用例通过且无跳过/待办/取消/超时，可作为后续等价验收基线'
      } else {
        acceptance.note = '正式等价验收：独立、同输入、全部通过的串行基线，全部用例通过且逐例对照一致'
      }
      return
    }
    const modeText = manifest.mode === 'serial' ? '正式串行运行' : '正式等价验收'
    const cause = extraFailure
      ?? (manifest.mode === 'serial'
        ? '存在跳过/待办/取消/超时/失败用例或清理异常'
        : '存在非通过用例、清理异常或基线对照不一致')
    acceptance.note = `${modeText}未通过验收：${cause}；不得作为合格基线或正式验收结论`
  }

  function finalStatusForAbort(): void {
    if (!state.aborted) return
    manifest.interruptedBy = state.aborted.reason
    manifest.status = state.aborted.reason === 'timeout' ? 'timed-out' : 'cancelled'
    manifest.exitCode = state.aborted.code
    manifest.complete = false
    manifest.finishedAt = new Date().toISOString()
    manifest.wallMs = roundMs(performance.now() - startPerf)
    manifest.durationMs = manifest.wallMs
    manifest.acceptance.formalEquivalence = false
    manifest.acceptance.qualified = false
    manifest.acceptance.warnings = [...new Set([...manifest.acceptance.warnings, ...formalFailures, ...diagnosticWarnings])]
    manifest.acceptance.outcomes = { ...outcomeTotals }
    if (!manifest.acceptance.note.includes('运行中断')) {
      manifest.acceptance.note = `${manifest.acceptance.note}；运行中断，未完成验收`
    }
  }

  function emergencyExit(): void {
    for (const child of state.active.values()) killProcessTree(child, true)
    state.active.clear()
    finalStatusForAbort()
    manifest.cleanups = buildCleanups()
    summarizeCleanups()
    safeWriteManifest(runDir, manifest)
    process.exit(state.aborted?.code ?? EXIT_TEST_FAILURE)
  }

  function triggerAbort(reason: 'SIGINT' | 'SIGTERM' | 'timeout'): void {
    if (state.aborted) return
    const code = reason === 'SIGINT' ? EXIT_SIGINT : reason === 'SIGTERM' ? EXIT_SIGTERM : EXIT_TIMEOUT
    state.aborted = { reason, code }
    manifest.interruptedBy = reason
    for (const shard of manifest.shards) {
      if (shard.status === 'pending') {
        shard.status = 'cancelled'
        shard.durationMs = 0
        shard.finishedAt = new Date().toISOString()
        shard.error = reason === 'timeout' ? '未启动：运行超时' : `未启动：收到 ${reason}`
      }
    }
    for (const [index, child] of state.active) {
      killProcessTree(child, false)
      if (process.platform !== 'win32') {
        const timer = setTimeout(() => {
          if (state.active.get(index) === child) killProcessTree(child, true)
        }, 3000)
        timer.unref()
        state.killTimers.set(index, timer)
      }
    }
    safeWriteManifest(runDir, manifest)
    if (!state.safetyTimer) state.safetyTimer = setTimeout(emergencyExit, 15_000)
    console.error(`[browser-tests] 正在终止：${reason}`)
  }

  const onSignal = (signal: NodeJS.Signals): void => {
    if (signal !== 'SIGINT' && signal !== 'SIGTERM') return
    if (!state.aborted) {
      triggerAbort(signal)
    } else {
      emergencyExit()
    }
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  if (options.timeoutMs > 0) {
    state.timeoutTimer = setTimeout(() => triggerAbort('timeout'), options.timeoutMs)
  }

  async function runShard(shard: ManifestShard): Promise<void> {
    shard.status = 'running'
    shard.startedAt = new Date().toISOString()
    shard.error = null
    const startShard = performance.now()
    const concurrency = options.mode === 'serial' ? 1
      : options.mode === 'concurrency' ? options.concurrency : options.concurrencyInShard!
    const args = buildNodeTestArgs({
      files: shard.files,
      concurrency,
      reporterUrl,
      reporterFile: shard.reportFile,
      durationsReporterUrl,
      durationsFile: shard.durationsFile,
    })
    shard.command = [process.execPath, ...args]
    const env = buildChildEnv(process.env, {
      runDir,
      shardIndex: shard.index,
      shardCount: totalShards,
      runId: manifest.runId,
      mode: options.mode,
      root,
      productDigest,
    })
    safeWriteManifest(runDir, manifest)
    if (totalShards > 1) {
      console.log(`[分片 ${shard.index + 1}/${totalShards}] 开始（${shard.files.length} 个文件，片内并发 ${concurrency}）`)
    } else {
      console.log(`[运行] 开始（${shard.files.length} 个文件，并发 ${concurrency}）`)
    }

    let stdoutFd: number | null = null
    let stderrFd: number | null = null
    let child: ChildProcess
    try {
      stdoutFd = openSync(shard.stdoutFile, 'w')
      stderrFd = openSync(shard.stderrFile, 'w')
      child = spawn(process.execPath, args, {
        cwd: root,
        env,
        stdio: ['ignore', stdoutFd, stderrFd],
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      if (stdoutFd !== null) try { closeSync(stdoutFd) } catch {}
      if (stderrFd !== null) try { closeSync(stderrFd) } catch {}
      shard.status = 'error'
      shard.error = `无法启动测试子进程：${(error as Error).message}`
      shard.durationMs = roundMs(performance.now() - startShard)
      shard.finishedAt = new Date().toISOString()
      manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
      safeWriteManifest(runDir, manifest)
      return
    }
    if (stdoutFd !== null) try { closeSync(stdoutFd) } catch {}
    if (stderrFd !== null) try { closeSync(stderrFd) } catch {}
    state.active.set(shard.index, child)

    await new Promise<void>(resolvePromise => {
      let settled = false
      const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: Error): void => {
        if (settled) return
        settled = true
        const killTimer = state.killTimers.get(shard.index)
        if (killTimer) clearTimeout(killTimer)
        state.killTimers.delete(shard.index)
        state.active.delete(shard.index)
        shard.durationMs = roundMs(performance.now() - startShard)
        shard.finishedAt = new Date().toISOString()
        shard.exitCode = code
        shard.signal = signal ?? null
        if (spawnError) {
          shard.status = 'error'
          shard.error = `无法启动测试子进程：${spawnError.message}`
          manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
        } else if (state.aborted) {
          shard.status = state.aborted.reason === 'timeout' ? 'timed-out' : 'cancelled'
          shard.error = shard.error ?? (state.aborted.reason === 'timeout' ? '运行超时终止' : `收到 ${state.aborted.reason} 终止`)
        } else {
          const inspection = inspectShardReport(shard.reportFile)
          outcomeTotals.cases += inspection.counts.cases
          outcomeTotals.passed += inspection.counts.passed
          outcomeTotals.failed += inspection.counts.failed
          outcomeTotals.skipped += inspection.counts.skipped
          outcomeTotals.todo += inspection.counts.todo
          outcomeTotals.cancelled += inspection.counts.cancelled
          outcomeTotals.timedOut += inspection.counts.timedOut
          const structural = inspection.structuralIssues.map(message => `报告异常：${message}`)
          const exitProblem = code === 0 && !signal ? null : `退出码 ${code ?? 'null'}${signal ? `，信号 ${signal}` : ''}`
          if (options.diagnostic) {
            const soft = inspection.issues
              .filter(issue => isSoftReportOutcome(issue.outcome))
              .map(issue => issue.message)
            const hard = [
              ...inspection.issues
                .filter(issue => !isSoftReportOutcome(issue.outcome))
                .map(issue => issue.message),
              ...structural,
            ]
            diagnosticWarnings.push(...soft)
            const hardSummary = hard.length > 0 ? summarizeReportProblems(hard, '诊断运行存在失败或结构异常') : null
            const problems = [exitProblem, hardSummary].filter((value): value is string => value !== null)
            if (problems.length > 0) {
              shard.status = 'failed'
              shard.error = problems.join('；')
              manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
            } else {
              shard.status = 'passed'
            }
          } else {
            const failures = [...inspection.issues.map(issue => issue.message), ...structural]
            if (failures.length > 0 || exitProblem) {
              formalFailures.push(...failures)
              shard.status = 'failed'
              const failureSummary = failures.length > 0 ? summarizeReportProblems(failures, '正式运行验收不合格') : null
              shard.error = [exitProblem, failureSummary].filter((value): value is string => value !== null).join('；')
              manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
            } else {
              shard.status = 'passed'
            }
          }
        }
        mergeShardDurations(shard)
        safeWriteManifest(runDir, manifest)
        if (totalShards > 1) {
          const suffix = shard.status === 'passed' ? '' : ` · ${shard.error ?? shard.status}`
          console.log(`[分片 ${shard.index + 1}/${totalShards}] ${shard.status} ${((shard.durationMs ?? 0) / 1000).toFixed(1)}s${suffix}`)
        } else {
          const suffix = shard.status === 'passed' ? '' : ` · ${shard.error ?? shard.status}`
          console.log(`[运行] ${shard.status} ${((shard.durationMs ?? 0) / 1000).toFixed(1)}s${suffix}`)
        }
        resolvePromise()
      }
      child.once('error', error => finish(null, null, error))
      child.once('close', (code, signal) => finish(code, signal))
    })
  }

  const maxRunningShards = options.mode === 'shard'
    ? Math.max(1, Math.floor(options.maxParallel / options.concurrencyInShard!))
    : 1
  let nextShard = 0
  const running = new Set<Promise<void>>()
  const launch = (): void => {
    while (!state.aborted && running.size < maxRunningShards && nextShard < manifest.shards.length) {
      const shard = manifest.shards[nextShard++]
      if (shard.status !== 'pending') continue
      const task = (async () => {
        try {
          await runShard(shard)
        } catch (error) {
          shard.status = 'error'
          shard.error = `执行器异常：${(error as Error)?.message ?? String(error)}`
          shard.finishedAt = new Date().toISOString()
          manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
          safeWriteManifest(runDir, manifest)
        }
      })()
      running.add(task)
      const advance = () => {
        running.delete(task)
        launch()
      }
      task.then(advance, advance)
    }
  }
  launch()
  while (running.size > 0) await Promise.all([...running])
  if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null }
  if (state.safetyTimer) { clearTimeout(state.safetyTimer); state.safetyTimer = null }
  for (const timer of state.killTimers.values()) clearTimeout(timer)
  state.killTimers.clear()

  // Any shard skipped because an abort raced with scheduling must stay explicit.
  if (state.aborted) {
    for (const shard of manifest.shards) {
      if (shard.status === 'pending') {
        shard.status = 'cancelled'
        shard.durationMs = 0
        shard.finishedAt = new Date().toISOString()
        shard.error = '未启动：运行已取消'
      }
    }
  }

  if (!state.aborted) orphanScan = scanOrphanProcesses(manifest.runId, manifest.startedAt)
  manifest.cleanups = buildCleanups()
  summarizeCleanups()

  let exitCode: number
  let status: BrowserTestManifest['status']
  let runGreenBeforeVerify = false
  if (state.aborted) {
    exitCode = state.aborted.code
    status = state.aborted.reason === 'timeout' ? 'timed-out' : 'cancelled'
    finalStatusForAbort()
  } else {
    exitCode = EXIT_OK
    status = 'passed'
    const failedShard = manifest.shards.find(shard => shard.status !== 'passed' || shard.exitCode !== 0)
    const cleanupFailed = manifest.cleanups.some(record => record.blocking !== false && !record.ok)
    if (failedShard) {
      exitCode = EXIT_TEST_FAILURE
      status = 'failed'
    }
    if (cleanupFailed) {
      if (exitCode === EXIT_OK) exitCode = EXIT_TEST_FAILURE
      status = 'failed'
      manifest.errors.push('清理或产物校验失败，见 cleanups')
    }
    runGreenBeforeVerify = status === 'passed' && exitCode === EXIT_OK
    finalizeAcceptance(runGreenBeforeVerify)
    // Persist the completed run before independent verification so the verifier
    // observes complete=true and the final shard/cleanup state.
    manifest.status = status
    manifest.exitCode = exitCode
    manifest.complete = true
    manifest.finishedAt = new Date().toISOString()
    manifest.wallMs = roundMs(performance.now() - startPerf)
    manifest.durationMs = manifest.wallMs
    writeManifest(runDir, manifest)
  }

  let verifyFailed = false
  if (!state.aborted) {
    if (!verifyAvailable) {
      const message = `未找到校验脚本：${verifyScriptPath}`
      if (baselinePath) {
        verifyFailed = true
        manifest.errors.push(`${message}，无法完成基线对照`)
        manifest.verify = {
          ran: false, skipped: false, passed: false, exitCode: null, script: verifyScriptPath,
          baseline: baselinePath, command: null, logFile: null, error: message,
        }
        console.error(`错误：${message}`)
      } else {
        manifest.verify = {
          ran: false, skipped: true, passed: null, exitCode: null, script: verifyScriptPath,
          baseline: null, command: null, logFile: null, error: message,
        }
        console.error(`提示：${message}，跳过独立校验（仅诊断模式允许缺少校验脚本）`)
      }
    } else {
      const verifyArgs = [verifyScriptPath, '--run', runDir]
      if (baselinePath) {
        verifyArgs.push('--baseline', baselinePath)
        // Formal comparison runs request formal acceptance explicitly so a
        // diagnostic/inactive run can never be upgraded to formal equivalence.
        if (!options.diagnostic) verifyArgs.push('--formal')
      }
      const result = spawnSync(process.execPath, verifyArgs, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10 * 60_000,
        maxBuffer: 64 * 1024 * 1024,
      })
      const stdout = result.stdout ?? ''
      const stderr = result.stderr ?? ''
      const logFile = join(runDir, 'logs', 'verify.log')
      try {
        writeFileSync(logFile, `${stdout}${stderr}${result.error ? `\n[verify error] ${result.error.message}\n` : ''}`)
      } catch {}
      if (stdout) process.stdout.write(stdout)
      if (stderr) process.stderr.write(stderr)
      if (result.error) console.error(`校验进程异常：${result.error.message}`)
      const passed = result.status === 0 && !result.error
      verifyFailed = !passed
      const record: VerifyRecord = {
        ran: true,
        skipped: false,
        passed,
        exitCode: result.status,
        script: verifyScriptPath,
        baseline: baselinePath,
        command: [process.execPath, ...verifyArgs],
        logFile,
        error: result.error ? result.error.message : passed ? null : `校验退出码 ${result.status}`,
      }
      manifest.verify = record
      if (!passed) {
        manifest.errors.push(record.error ?? '独立校验失败')
        console.error(`[browser-tests] 独立校验失败（退出码 ${result.status ?? 'null'}），日志：${logFile}`)
      }
    }
  }

  if (!state.aborted) {
    if (verifyFailed) {
      if (exitCode === EXIT_OK) exitCode = EXIT_VERIFY_FAILURE
      status = 'failed'
    }
    const failureReasons: string[] = []
    if (!runGreenBeforeVerify) {
      failureReasons.push(manifest.mode === 'serial'
        ? '存在跳过/待办/取消/超时/失败用例或清理异常'
        : '存在非通过用例、清理异常或基线对照不一致')
    }
    if (verifyFailed) failureReasons.push('独立校验未通过')
    finalizeAcceptance(status === 'passed' && exitCode === EXIT_OK, failureReasons.length > 0 ? failureReasons.join('；') : undefined)
    manifest.status = status
    manifest.exitCode = exitCode
    manifest.complete = true
    manifest.finishedAt = new Date().toISOString()
    manifest.wallMs = roundMs(performance.now() - startPerf)
    manifest.durationMs = manifest.wallMs
  }
  process.removeListener('SIGINT', onSignal)
  process.removeListener('SIGTERM', onSignal)
  try {
    writeManifest(runDir, manifest)
  } catch (error) {
    console.error(`错误：无法写入最终 manifest：${(error as Error).message}`)
    return EXIT_USAGE
  }

  const passedShards = manifest.shards.filter(shard => shard.status === 'passed').length
  const acceptance = manifest.acceptance
  console.log(`[browser-tests] 完成：mode=${manifest.mode} status=${manifest.status} 分片=${passedShards}/${totalShards} 文件=${files.length} 用时=${((manifest.wallMs ?? 0) / 1000).toFixed(1)}s`)
  console.log(`runId: ${manifest.runId}`)
  console.log(`runDir: ${runDir}`)
  console.log(`manifest: ${join(runDir, 'manifest.json')}`)
  console.log(
    `acceptance: mode=${acceptance.mode} formalEquivalence=${acceptance.formalEquivalence} qualified=${acceptance.qualified}`
    + ` baseline=${acceptance.baselineComparison ? (baselinePath ?? 'provided') : 'none'}`
    + `${acceptance.baseline?.validated ? ' baselineValidated=true' : ''}`
    + (acceptance.outcomes ? ` outcomes=${JSON.stringify(acceptance.outcomes)}` : ''),
  )
  if (manifest.verify) {
    console.log(
      `verify: ${manifest.verify.skipped ? 'skipped' : manifest.verify.passed ? 'passed' : 'failed'}`
      + `${acceptance.mode === 'diagnostic' ? '（仅诊断结构校验，非正式等价结论）' : ''}`,
    )
  }
  if (acceptance.warnings.length > 0) {
    const label = acceptance.mode === 'diagnostic' ? '诊断警告' : '未通过项'
    const write = acceptance.mode === 'diagnostic' ? console.log : console.error
    write(`[browser-tests] ${label}（${acceptance.warnings.length}）：`)
    for (const warning of acceptance.warnings.slice(0, 10)) write(`  - ${warning}`)
    if (acceptance.warnings.length > 10) write(`  - ...（共 ${acceptance.warnings.length} 项）`)
  }
  if (acceptance.mode === 'diagnostic') {
    console.log('注意：本次为诊断运行（非正式等价验收，formalEquivalence=false，qualified=false），结果不得作为正式验收依据或合格基线。')
  } else if (acceptance.formalEquivalence && acceptance.qualified && manifest.status === 'passed') {
    if (acceptance.baselineComparison) {
      console.log('验收：正式等价验收通过（独立同输入基线逐例对照，校验结果见 verify）。')
    } else {
      console.log('验收：正式串行运行全部通过且无跳过/待办/取消/超时，可作为等价验收基线（本轮内部校验见 verify）。')
    }
  } else {
    console.error(`验收：未通过（${acceptance.note}）`)
  }
  if (exitCode !== EXIT_OK) {
    for (const shard of manifest.shards) {
      if (shard.status !== 'passed') {
        console.error(`  shard ${shard.index}/${totalShards} ${shard.status}${shard.error ? `：${shard.error}` : ''} · stderr: ${shard.stderrFile}`)
      }
    }
  }
  return exitCode
}

main().then(code => {
  process.exitCode = code
}).catch(error => {
  console.error(`[browser-tests] 未处理异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = EXIT_USAGE
})
