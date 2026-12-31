import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import browserTestReporter from '../scripts/browser-test-reporter.ts'
import { redactSensitiveText } from '../scripts/browser-test-report-shared.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const reporterPath = join(repoRoot, 'scripts', 'browser-test-reporter.ts')
const verifyScript = join(repoRoot, 'scripts', 'browser-test-verify.ts')

type Outcome = 'pass' | 'fail' | 'skip' | 'todo' | 'cancelled' | 'timeout'

interface CaseDef {
  file: string
  name: string
  path?: string[]
  line: number
  column?: number
  outcome?: Outcome
  occurrence?: number
  durationMs?: number
  error?: Record<string, unknown>
}

interface SuiteDef {
  file: string
  name: string
  path?: string[]
  line: number
  column?: number
  outcome?: Outcome
  occurrence?: number
}

interface ShardDef {
  index: number
  files: string[]
  cases?: CaseDef[]
  suites?: SuiteDef[]
  exitCode?: number | null
  signal?: string | null
  status?: string
  cleanup?: unknown
  cleanupOk?: boolean
  reportFile?: string
  transform?: (records: Record<string, unknown>[]) => void
}

interface BuildOptions {
  runId: string
  root: string
  mode?: string
  status?: string
  complete?: boolean
  environment?: Record<string, unknown>
  files?: string[]
  fileHashes?: Record<string, string>
  shardCount?: number
  shards: ShardDef[]
  cleanup?: unknown
  cleanups?: unknown[]
  manifestEdit?: (manifest: Record<string, unknown>) => void
}

interface RunHandle {
  dir: string
  root: string
  reportPaths: Map<number, string>
}

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `octoday-${prefix}-`))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

const ALPHA = 'tests/browser/alpha.spec.ts'
const BETA = 'tests/browser/beta.spec.ts'
const GAMMA = 'tests/browser/gamma.spec.ts'

function baseEnvironment(): Record<string, unknown> {
  return {
    node: 'v24.15.0',
    platform: process.platform,
    arch: process.arch,
    productDigest: 'product-digest-abc',
    browser: { name: 'chrome', path: 'C:/browser/chrome.exe', exists: true, version: '131.0' },
    browserVersion: '131.0',
    depsHash: 'deps-hash-1',
    commit: 'commit-abc',
  }
}

function baseFiles(): string[] {
  return [ALPHA, BETA, GAMMA]
}

function baseHashes(files: string[] = baseFiles()): Record<string, string> {
  return Object.fromEntries(files.map(file => [file, `sha256-${file.split('/').pop()}`]))
}

function computeFileSetDigest(files: string[], fileHashes: Record<string, string>): string {
  return createHash('sha256').update(files.map(file => `${file}:${fileHashes[file] ?? ''}`).join('\n')).digest('hex')
}

function baseCases(): CaseDef[] {
  return [
    { file: ALPHA, name: 'pass case', line: 10 },
    { file: ALPHA, name: 'shared name', line: 11 },
    { file: ALPHA, path: ['suite A'], name: 'nested leaf', line: 21 },
    { file: ALPHA, path: ['suite A'], name: 'same inner', line: 22 },
    { file: ALPHA, path: ['suite B'], name: 'same inner', line: 31 },
    { file: ALPHA, path: ['suite A'], name: 'repeat', line: 40 },
    { file: ALPHA, path: ['suite A'], name: 'repeat', line: 40 },
    { file: ALPHA, name: 'dynamic cursor', line: 50 },
    { file: ALPHA, name: 'dynamic codex', line: 50 },
    { file: BETA, name: 'shared name', line: 10 },
    { file: BETA, name: 'beta only', line: 12 },
    { file: GAMMA, name: 'gamma case', line: 15 },
    { file: GAMMA, path: ['suite A'], name: 'nested leaf', line: 21 },
  ]
}

function baseSuites(): SuiteDef[] {
  return [
    { file: ALPHA, name: 'suite A', line: 20 },
    { file: ALPHA, name: 'suite B', line: 30 },
    { file: GAMMA, name: 'suite A', line: 20 },
  ]
}

function caseFullPath(entry: { path?: string[]; name: string }): string[] {
  return [...(entry.path ?? []), entry.name]
}

function buildRun(dir: string, options: BuildOptions): RunHandle {
  mkdirSync(join(dir, 'reports'), { recursive: true })
  mkdirSync(join(dir, 'logs'), { recursive: true })
  const files = options.files ?? baseFiles()
  const fileHashes = options.fileHashes ?? baseHashes(files)
  const environment = options.environment ?? baseEnvironment()
  const shardCount = options.shardCount ?? options.shards.length
  const reportPaths = new Map<number, string>()
  const manifestShards: Record<string, unknown>[] = []
  const startedAt = '2026-12-30T09:00:00.000Z'
  const finishedAt = '2026-12-30T09:00:05.000Z'

  for (const shard of options.shards) {
    const reportPath = shard.reportFile
      ? (resolve(dir, shard.reportFile) === resolve(shard.reportFile) ? shard.reportFile : resolve(dir, shard.reportFile))
      : join(dir, 'reports', `shard-${shard.index}.jsonl`)
    reportPaths.set(shard.index, reportPath)
    const meta = { schemaVersion: 1, runId: options.runId, shardId: shard.index, shardCount }
    const records: Record<string, unknown>[] = []
    const productDigest = typeof environment.productDigest === 'string' ? environment.productDigest : undefined
    records.push({
      ...meta,
      type: 'run_start',
      reporter: 'synthetic',
      root: options.root,
      cwd: options.root,
      node: 'v24.15.0',
      platform: process.platform,
      arch: process.arch,
      ...(productDigest ? { productDigest } : {}),
      startedAt,
    })

    const caseOccurrences = new Map<string, number>()
    const preparedCases = (shard.cases ?? []).map(entry => {
      const fullPath = caseFullPath(entry)
      const key = JSON.stringify([entry.file, fullPath])
      const occurrence = entry.occurrence ?? ((caseOccurrences.get(key) ?? 0) + 1)
      caseOccurrences.set(key, Math.max(caseOccurrences.get(key) ?? 0, occurrence))
      return { ...entry, fullPath, occurrence }
    })
    const suiteOccurrences = new Map<string, number>()
    const preparedSuites = (shard.suites ?? []).map(entry => {
      const fullPath = caseFullPath(entry)
      const key = JSON.stringify([entry.file, fullPath])
      const occurrence = entry.occurrence ?? ((suiteOccurrences.get(key) ?? 0) + 1)
      suiteOccurrences.set(key, Math.max(suiteOccurrences.get(key) ?? 0, occurrence))
      return { ...entry, fullPath, occurrence }
    })

    const recordFor = (entry: CaseDef | SuiteDef, fullPath: string[], occurrence: number, kind: 'test' | 'suite') => {
      const outcome = entry.outcome ?? 'pass'
      return {
        ...meta,
        type: kind === 'suite' ? 'suite' : 'case',
        kind,
        file: entry.file,
        fileAbs: join(options.root, entry.file),
        name: entry.name,
        path: fullPath,
        fullName: fullPath.join(' > '),
        line: entry.line,
        column: entry.column ?? 1,
        nesting: fullPath.length - 1,
        occurrence,
        outcome,
        durationMs: 'durationMs' in entry && typeof entry.durationMs === 'number' ? entry.durationMs : 12.5,
        passed: outcome !== 'fail' && outcome !== 'cancelled' && outcome !== 'timeout',
        ...(entry.outcome === 'skip' ? { skip: 'synthetic skip' } : {}),
        ...(entry.outcome === 'todo' ? { todo: 'synthetic todo' } : {}),
        ...((('error' in entry && entry.error) || outcome === 'fail') ? { error: ('error' in entry ? entry.error : undefined) ?? { message: 'synthetic failure', stack: 'Error: synthetic failure\n    at fixture' } } : {}),
      }
    }

    for (const file of shard.files) {
      records.push({ ...meta, type: 'file_start', file, fileAbs: join(options.root, file) })
      const fileCases = preparedCases.filter(entry => entry.file === file)
      const fileSuites = preparedSuites.filter(entry => entry.file === file)
      for (const entry of fileCases) records.push(recordFor(entry, entry.fullPath, entry.occurrence, 'test'))
      for (const entry of fileSuites) records.push(recordFor(entry, entry.fullPath, entry.occurrence, 'suite'))
      const outcomes = fileCases.map(entry => entry.outcome ?? 'pass')
      const fileFailed = outcomes.some(outcome => outcome === 'fail' || outcome === 'cancelled' || outcome === 'timeout')
      const counts = {
        tests: fileCases.length,
        passed: outcomes.filter(outcome => outcome === 'pass').length,
        failed: outcomes.filter(outcome => outcome === 'fail').length,
        cancelled: outcomes.filter(outcome => outcome === 'cancelled' || outcome === 'timeout').length,
        skipped: outcomes.filter(outcome => outcome === 'skip').length,
        todo: outcomes.filter(outcome => outcome === 'todo').length,
        suites: fileSuites.length,
        topLevel: fileCases.length,
      }
      records.push({
        ...meta,
        type: 'file_summary',
        file,
        fileAbs: join(options.root, file),
        success: !fileFailed,
        counts,
        durationMs: 80,
      })
      records.push({
        ...meta,
        type: 'file_complete',
        kind: 'file',
        file,
        fileAbs: join(options.root, file),
        name: file,
        outcome: fileFailed ? 'fail' : 'pass',
        passed: !fileFailed,
        durationMs: 100,
        exitCode: fileFailed ? 1 : 0,
        signal: null,
      })
    }

    const allOutcomes = preparedCases.map(entry => entry.outcome ?? 'pass')
    const runFailed = allOutcomes.some(outcome => outcome === 'fail' || outcome === 'cancelled' || outcome === 'timeout')
    const counts = {
      files: shard.files.length,
      suites: preparedSuites.length,
      cases: preparedCases.length,
      passed: allOutcomes.filter(outcome => outcome === 'pass').length,
      failed: allOutcomes.filter(outcome => outcome === 'fail').length,
      skipped: allOutcomes.filter(outcome => outcome === 'skip').length,
      todo: allOutcomes.filter(outcome => outcome === 'todo').length,
      cancelled: allOutcomes.filter(outcome => outcome === 'cancelled').length,
      timedOut: allOutcomes.filter(outcome => outcome === 'timeout').length,
    }
    const summaryCounts = {
      tests: preparedCases.length,
      passed: allOutcomes.filter(outcome => outcome === 'pass').length,
      failed: allOutcomes.filter(outcome => outcome === 'fail').length,
      cancelled: allOutcomes.filter(outcome => outcome === 'cancelled' || outcome === 'timeout').length,
      skipped: allOutcomes.filter(outcome => outcome === 'skip').length,
      todo: allOutcomes.filter(outcome => outcome === 'todo').length,
      suites: preparedSuites.length,
      topLevel: preparedCases.length,
    }
    records.push({
      ...meta,
      type: 'run_summary',
      success: !runFailed,
      counts: summaryCounts,
      durationMs: 150,
    })
    records.push({
      ...meta,
      type: 'run_complete',
      complete: true,
      success: !runFailed,
      files: [...shard.files].sort(),
      counts,
      runSummary: { success: !runFailed, counts: summaryCounts, durationMs: 150 },
      warnings: [],
      eventCount: records.length + 1,
      durationMs: 150,
      startedAt,
      finishedAt,
    })
    shard.transform?.(records)
    writeFileSync(reportPath, records.map(record => `${JSON.stringify(record)}\n`).join(''), 'utf8')
    manifestShards.push({
      index: shard.index,
      total: shardCount,
      files: [...shard.files],
      plannedLoadMs: 0,
      status: shard.status ?? 'passed',
      exitCode: shard.exitCode !== undefined ? shard.exitCode : 0,
      signal: shard.signal ?? null,
      durationMs: 100,
      startedAt,
      finishedAt,
      reportFile: reportPath,
      durationsFile: join(dir, 'reports', `shard-${shard.index}.durations.jsonl`),
      stdoutFile: join(dir, 'logs', `shard-${shard.index}.stdout.log`),
      stderrFile: join(dir, 'logs', `shard-${shard.index}.stderr.log`),
      notificationLogFile: join(dir, 'logs', `shard-${shard.index}.notifications.jsonl`),
      command: [],
      cleanupOk: shard.cleanupOk ?? true,
      cleanup: shard.cleanup ?? { ok: true, errors: [] },
      error: null,
    })
  }

  const manifest: Record<string, unknown> = {
    schemaVersion: 1,
    kind: 'octoday-browser-test-manifest',
    runId: options.runId,
    root: options.root,
    mode: options.mode ?? 'shard',
    status: options.status ?? 'passed',
    exitCode: 0,
    complete: options.complete ?? true,
    startedAt,
    finishedAt,
    wallMs: 5000,
    durationMs: 5000,
    concurrency: 1,
    shardCount,
    strategy: null,
    maxParallel: 1,
    files,
    fileHashes,
    fileSizes: Object.fromEntries(files.map(file => [file, 100])),
    fileSetSha256: computeFileSetDigest(files, fileHashes),
    durationsSource: null,
    unknownDurationFiles: [],
    fileDurations: {},
    environment,
    shards: manifestShards,
    verify: null,
    cleanups: options.cleanups ?? [{ name: 'subprocesses', ok: true, blocking: true, detail: '0 active' }],
    cleanup: options.cleanup ?? { ok: true, errors: [], checkedAt: finishedAt },
    interruptedBy: null,
    errors: [],
  }
  options.manifestEdit?.(manifest)
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return { dir, root: options.root, reportPaths }
}

function writeBaseline(dir: string, root: string, overrides: Partial<BuildOptions> = {}): RunHandle {
  return buildRun(dir, {
    runId: 'run-baseline-0001',
    root,
    mode: 'serial',
    shardCount: 1,
    shards: [{
      index: 1,
      files: baseFiles(),
      cases: baseCases(),
      suites: baseSuites(),
    }],
    ...overrides,
  })
}

function writeCurrent(dir: string, root: string, overrides: Partial<BuildOptions> = {}): RunHandle {
  const cases = overrides.files ? baseCases().filter(entry => (overrides.files ?? baseFiles()).includes(entry.file)) : baseCases()
  const suites = overrides.files ? baseSuites().filter(entry => (overrides.files ?? baseFiles()).includes(entry.file)) : baseSuites()
  return buildRun(dir, {
    runId: 'run-current-0002',
    root,
    mode: 'shard',
    shardCount: 2,
    shards: [
      { index: 0, files: [ALPHA], cases: cases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: cases.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
    ],
    ...overrides,
  })
}

function readManifest(dir: string): Record<string, any> {
  return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, any>
}

function writeManifest(dir: string, manifest: Record<string, unknown>) {
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

function reportPathFor(dir: string, shardIndex: number): string {
  const manifest = readManifest(dir)
  const shard = manifest.shards.find((entry: Record<string, unknown>) => entry.index === shardIndex)
  assert.ok(shard, `shard ${shardIndex} exists`)
  return resolve(dir, String(shard.reportFile))
}

function editRecords(dir: string, shardIndex: number, mutate: (records: Record<string, any>[]) => Record<string, any>[] | void) {
  const path = reportPathFor(dir, shardIndex)
  const records = readFileSync(path, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0).map(line => JSON.parse(line) as Record<string, any>)
  const result = mutate(records)
  const output = Array.isArray(result) ? result : records
  writeFileSync(path, output.map(record => `${JSON.stringify(record)}\n`).join(''), 'utf8')
}

function verify(runDir: string, baselineDir?: string, formal = false) {
  const args = [verifyScript, '--run', runDir]
  if (baselineDir) args.push('--baseline', baselineDir)
  if (formal) args.push('--formal')
  args.push('--json')
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  let json: Record<string, any> | null = null
  try {
    json = JSON.parse(result.stdout) as Record<string, any>
  } catch {
    json = null
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json }
}

function errorCodes(result: ReturnType<typeof verify>): string[] {
  assert.ok(result.json, `expected JSON output, got stdout=${result.stdout} stderr=${result.stderr}`)
  return ((result.json.errors as Array<{ code: string }>) ?? []).map(error => error.code)
}

function expectFailure(result: ReturnType<typeof verify>, ...codes: string[]) {
  assert.notEqual(result.status, 0, `expected non-zero exit, got ${result.status} stdout=${result.stdout}`)
  assert.equal(result.json?.ok, false)
  const found = errorCodes(result)
  for (const code of codes) assert.ok(found.includes(code), `expected error code ${code}, got ${found.join(', ')}\n${result.stdout}`)
}

function expectPass(result: ReturnType<typeof verify>) {
  assert.equal(result.status, 0, `expected exit 0, got ${result.status}\n${JSON.stringify(result.json?.errors ?? result.stderr)}`)
  assert.equal(result.json?.ok, true)
  assert.deepEqual(result.json?.errors, [])
}

function reporterEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('OCTODAY_TEST_')) delete env[key]
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  return { ...env, ...overrides }
}

function replaceCase(cases: CaseDef[], predicate: (entry: CaseDef, index: number) => boolean, outcome: Outcome): CaseDef[] {
  return cases.map((entry, index) => predicate(entry, index) ? { ...entry, outcome } : entry)
}

test('Reporter converts Node test events into parseable JSONL, preserving dynamic names, nesting, duplicate-name occurrence indices, and failure details', t => {
  const dir = tempDir(t, 'reporter')
  const spec = `
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

test('pass case', () => { console.error('fixture-log-marker') })
test('skip case', { skip: 'not now' }, () => {})
test('todo case', { todo: 'later' }, () => {})
test('fail case', () => { assert.equal(1, 2) })
test('timeout case', { timeout: 30 }, async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
test('cancel case', { signal: AbortSignal.abort() }, () => {})
test('redact case', () => { throw new Error('Bearer abcdefghijklmnop token=supersecret keep=value {"password":"jsonsecret","api_key":"key123456","API key": "spaced secret"} API key rawkey123456 pairing abcdef0123456789abcdef01') })
for (const provider of ['cursor', 'codex']) test(provider + ' dynamic', () => {})
for (const index of [0, 1]) test('repeat name', () => {})
describe('suite A', () => {
  test('same leaf', () => {})
  test('dup inner', () => {})
})
describe('suite B', () => {
  test('same leaf', () => {})
})
`
  const specPath = join(dir, 'full.spec.ts')
  writeFileSync(specPath, spec, 'utf8')
  const outPath = join(dir, 'report.jsonl')
  const env = reporterEnv({
    OCTODAY_TEST_RUN_ID: 'reporter-run-1',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_MODE: 'serial',
    OCTODAY_TEST_ROOT: dir,
    OCTODAY_TEST_PRODUCT_DIGEST: 'fixture-product-digest',
  })
  const result = spawnSync(process.execPath, [
    '--test',
    '--test-concurrency=1',
    `--test-reporter=${pathToFileURL(reporterPath).href}`,
    `--test-reporter-destination=${outPath}`,
    'full.spec.ts',
  ], { cwd: dir, env, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  assert.equal(result.status, 1, `expected failing fixture exit 1, got ${result.status}\n${result.stderr}`)
  const lines = readFileSync(outPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
  const records = lines.map(line => JSON.parse(line) as Record<string, any>)
  assert.ok(records.length > 10)

  const start = records[0]
  assert.equal(start.type, 'run_start')
  assert.equal(start.schemaVersion, 1)
  assert.equal(start.runId, 'reporter-run-1')
  assert.equal(start.shardId, 0)
  assert.equal(start.shardCount, 1)
  assert.equal(start.productDigest, 'fixture-product-digest')
  const complete = records.at(-1)!
  assert.equal(complete.type, 'run_complete')
  assert.equal(complete.complete, true)
  assert.equal(complete.success, false)
  assert.equal(complete.runId, 'reporter-run-1')
  assert.equal(complete.shardId, 0)
  assert.equal(complete.shardCount, 1)
  assert.equal(complete.counts.cases, 14)
  assert.equal(complete.counts.passed, 8)
  assert.equal(complete.counts.failed, 2)
  assert.equal(complete.counts.skipped, 1)
  assert.equal(complete.counts.todo, 1)
  assert.equal(complete.counts.cancelled, 1)
  assert.equal(complete.counts.timedOut, 1)
  assert.equal(complete.counts.suites, 2)
  assert.equal(complete.counts.files, 1)
  assert.deepEqual(complete.files, ['full.spec.ts'])
  assert.deepEqual(complete.warnings, [])
  for (const record of records) {
    if (['run_start', 'case', 'suite', 'file_start', 'file_complete', 'file_summary', 'run_complete'].includes(record.type)) {
      assert.equal(record.runId, 'reporter-run-1')
      assert.equal(record.shardId, 0)
      assert.equal(record.shardCount, 1)
    }
  }

  const cases = records.filter(record => record.type === 'case')
  const suites = records.filter(record => record.type === 'suite')
  const byName = new Map<string, Record<string, any>>()
  for (const entry of cases) byName.set(entry.name, entry)
  assert.equal(byName.get('pass case')?.outcome, 'pass')
  assert.equal(byName.get('pass case')?.file, 'full.spec.ts')
  assert.equal(byName.get('skip case')?.outcome, 'skip')
  assert.equal(byName.get('todo case')?.outcome, 'todo')
  assert.equal(byName.get('fail case')?.outcome, 'fail')
  assert.match(String(byName.get('fail case')?.error?.message), /Expected values to be strictly equal/)
  assert.match(String(byName.get('fail case')?.error?.stack), /ERR_TEST_FAILURE/)
  assert.equal(byName.get('timeout case')?.outcome, 'timeout')
  assert.match(String(byName.get('timeout case')?.error?.message), /timed out/)
  assert.equal(byName.get('cancel case')?.outcome, 'cancelled')
  assert.match(String(byName.get('cancel case')?.error?.stack), /AbortError/)
  const redact = byName.get('redact case')
  assert.equal(redact?.outcome, 'fail')
  const redactMessage = String(redact?.error?.message)
  assert.match(redactMessage, /Bearer \[REDACTED\]/)
  assert.match(redactMessage, /token=\[REDACTED\]/)
  assert.match(redactMessage, /keep=value/)
  assert.match(redactMessage, /"password":"\[REDACTED\]"/)
  assert.match(redactMessage, /"api_key":"\[REDACTED\]"/)
  assert.match(redactMessage, /"API key": "\[REDACTED\]"/)
  assert.match(redactMessage, /API key \[REDACTED\]/)
  for (const secret of ['jsonsecret', 'key123456', 'spaced secret', 'rawkey123456', 'abcdef0123456789abcdef01']) {
    assert.ok(!redactMessage.includes(secret), `secret ${secret} must be redacted`)
    assert.ok(!String(redact?.error?.stack).includes(secret), `secret ${secret} must be redacted in stack`)
  }
  const fullStack = `${String(redact?.error?.stack ?? '')}\n${String(redact?.error?.cause?.stack ?? '')}`
  assert.match(fullStack, /\n\s+at /)
  assert.ok(fullStack.split('\n').length >= 3, 'stack must not be truncated')

  const dynamic = cases.filter(record => /dynamic$/.test(String(record.name)))
  assert.deepEqual(dynamic.map(record => record.name).sort(), ['codex dynamic', 'cursor dynamic'])
  assert.equal(new Set(dynamic.map(record => record.line)).size, 1)
  const genericLoops = cases.filter(record => record.name === 'repeat name')
  assert.deepEqual(genericLoops.map(record => record.occurrence).sort(), [1, 2])
  assert.equal(genericLoops[0].line, genericLoops[1].line)
  const sameLeaves = cases.filter(record => record.name === 'same leaf')
  assert.deepEqual(
    sameLeaves.map(record => record.path.join(' > ')).sort(),
    ['suite A > same leaf', 'suite B > same leaf'],
  )
  assert.ok(sameLeaves.every(record => record.occurrence === 1))
  assert.deepEqual(suites.map(record => record.path.join(' > ')).sort(), ['suite A', 'suite B'])
  assert.deepEqual(suites.map(record => record.outcome), ['pass', 'pass'])

  const fileStart = records.find(record => record.type === 'file_start')
  assert.equal(fileStart?.file, 'full.spec.ts')
  const fileComplete = records.find(record => record.type === 'file_complete')
  assert.equal(fileComplete?.outcome, 'fail')
  assert.equal(fileComplete?.passed, false)
  assert.equal(fileComplete?.exitCode, 1)
  const fileSummary = records.find(record => record.type === 'file_summary')
  assert.equal(fileSummary?.counts.tests, 14)
  assert.equal(fileSummary?.counts.failed, 2)
  assert.equal(fileSummary?.counts.cancelled, 2)
  const logs = records.filter(record => record.type === 'log' && record.stream === 'stderr')
  assert.ok(logs.some(record => String(record.message).includes('fixture-log-marker')))
  assert.ok(logs.every(record => record.file === 'full.spec.ts'))
})

test('Reporter normalizes relative paths across concurrent files and writes the success completion marker', t => {
  const dir = tempDir(t, 'reporter-multi')
  mkdirSync(join(dir, 'tests', 'browser'), { recursive: true })
  writeFileSync(join(dir, 'tests', 'browser', 'one.spec.ts'), `
import { test } from 'node:test'
test('one', () => {})
for (const provider of ['a', 'b']) test('dyn ' + provider, () => {})
`, 'utf8')
  writeFileSync(join(dir, 'tests', 'browser', 'two.spec.ts'), `
import { test, describe } from 'node:test'
describe('two suite', () => {
  test('inner', () => {})
})
test('two top', () => {})
`, 'utf8')
  const outPath = join(dir, 'report.jsonl')
  const env = reporterEnv({
    OCTODAY_TEST_RUN_ID: 'reporter-run-2',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_MODE: 'concurrency',
    OCTODAY_TEST_ROOT: dir,
  })
  const result = spawnSync(process.execPath, [
    '--test',
    '--test-concurrency=2',
    `--test-reporter=${pathToFileURL(reporterPath).href}`,
    `--test-reporter-destination=${outPath}`,
    'tests/browser/one.spec.ts',
    'tests/browser/two.spec.ts',
  ], { cwd: dir, env, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  assert.equal(result.status, 0, `expected pass exit 0, got ${result.status}\n${result.stderr}`)
  const records = readFileSync(outPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0).map(line => JSON.parse(line) as Record<string, any>)
  const complete = records.at(-1)!
  assert.equal(complete.type, 'run_complete')
  assert.equal(complete.complete, true)
  assert.equal(complete.success, true)
  assert.equal(complete.counts.cases, 5)
  assert.deepEqual(complete.files, ['tests/browser/one.spec.ts', 'tests/browser/two.spec.ts'])
  const files = new Set(records.filter(record => record.type === 'file_complete').map(record => record.file))
  assert.deepEqual([...files].sort(), ['tests/browser/one.spec.ts', 'tests/browser/two.spec.ts'])
  assert.ok(records.filter(record => record.type === 'case').every(record => record.file.startsWith('tests/browser/')))
  const twoInner = records.find(record => record.type === 'case' && record.name === 'inner')
  assert.deepEqual(twoInner?.path, ['two suite', 'inner'])
})

test('A valid multi-shard run passes when its union matches the baseline (supports 0/1-based indices and a serial run with one shard)', t => {
  const root = tempDir(t, 'valid')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const current = writeCurrent(join(root, 'current'), root)
  const paired = verify(current.dir, baseline.dir)
  expectPass(paired)
  assert.equal(paired.json?.run.counts.cases, 13)
  assert.equal(paired.json?.baseline.counts.cases, 13)
  assert.equal(paired.json?.run.shards.length, 2)
  expectPass(verify(current.dir))
  expectPass(verify(baseline.dir))

  // Without a baseline, skips/todos are recorded as warnings; with a baseline they must match.
  const skippedCases = replaceCase(baseCases(), entry => entry.file === BETA && entry.name === 'beta only', 'skip')
  const suites = baseSuites()
  const skipped = writeCurrent(join(root, 'skipped'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: skippedCases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: skippedCases.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
    ],
  })
  const standalone = verify(skipped.dir)
  expectPass(standalone)
  assert.ok((standalone.json?.warnings as Array<{ code: string }>).some(warning => warning.code === 'test_skipped'))
  expectFailure(verify(skipped.dir, baseline.dir), 'new_skip')
})

test('Reporter writes reporter_error and an incomplete completion marker when the event source fails', async () => {
  async function* source() {
    yield { type: 'test:enqueue', data: { nesting: 0, name: 'a.spec.ts', type: 'test', line: 1, column: 1, file: 'a.spec.ts' } }
    throw new Error('source exploded')
  }
  const chunks: string[] = []
  for await (const chunk of browserTestReporter(source() as AsyncIterable<never>)) chunks.push(chunk)
  const records = chunks.join('').split(/\r?\n/).filter(line => line.trim().length > 0).map(line => JSON.parse(line) as Record<string, any>)
  assert.ok(records.some(record => record.type === 'reporter_error'))
  const complete = records.at(-1)!
  assert.equal(complete.type, 'run_complete')
  assert.equal(complete.complete, false)
  assert.equal(complete.success, false)
  assert.match(String(complete.error?.message), /source exploded/)
})

test('Skipping a file is rejected (shard union is smaller than the baseline)', t => {
  const root = tempDir(t, 'missing-file')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const current = writeCurrent(join(root, 'current'), root, {
    files: [ALPHA, BETA],
    shards: [
      { index: 0, files: [ALPHA], cases: baseCases().filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA], cases: baseCases().filter(entry => entry.file === BETA) },
    ],
  })
  expectFailure(verify(current.dir, baseline.dir), 'missing_file')
})

test('Executing a file twice is rejected (the same file appears in two shards)', t => {
  const root = tempDir(t, 'duplicate-file')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const cases = baseCases()
  const suites = baseSuites()
  const current = writeCurrent(join(root, 'current'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: cases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      {
        index: 1,
        files: [ALPHA, BETA, GAMMA],
        cases: cases.filter(entry => entry.file !== ALPHA || entry.name === 'pass case'),
        suites: suites.filter(entry => entry.file !== ALPHA),
      },
    ],
  })
  expectFailure(verify(current.dir, baseline.dir), 'duplicate_file_assignment')
})

test('Rejected when totals match but one case is missing and another is duplicated', t => {
  const root = tempDir(t, 'replace-case')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const cases = baseCases()
  const modified = cases
    .filter(entry => !(entry.file === ALPHA && entry.name === 'pass case'))
    .concat([{ file: ALPHA, path: ['suite A'], name: 'repeat', line: 40 }])
  const suites = baseSuites()
  const current = writeCurrent(join(root, 'current'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: modified.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: modified.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
    ],
  })
  const result = verify(current.dir, baseline.dir)
  expectFailure(result, 'missing_case', 'extra_case')
  assert.equal(result.json?.run.counts.cases, baselineCount(result))
  const codes = errorCodes(result)
  assert.ok(!codes.includes('report_counts_mismatch'), 'report internal counts stay consistent')
  const missing = (result.json?.errors as Array<Record<string, any>>).find(error => error.code === 'missing_case')
  assert.equal(missing?.fullName, 'pass case')
  const extra = (result.json?.errors as Array<Record<string, any>>).find(error => error.code === 'extra_case')
  assert.equal(extra?.fullName, 'suite A > repeat')
  assert.equal(extra?.occurrence, 3)
})

function baselineCount(result: ReturnType<typeof verify>): number {
  return result.json?.baseline?.counts?.cases ?? -1
}

test('Exact duplicate case records within the same file are rejected', t => {
  const root = tempDir(t, 'duplicate-case')
  const current = writeCurrent(join(root, 'current'), root, {
    shards: [
      {
        index: 0,
        files: [ALPHA],
        cases: baseCases().filter(entry => entry.file === ALPHA),
        suites: baseSuites().filter(entry => entry.file === ALPHA),
        transform: records => {
          const firstCase = records.find(record => record.type === 'case')!
          records.splice(records.indexOf(firstCase), 0, { ...firstCase })
        },
      },
      { index: 1, files: [BETA, GAMMA], cases: baseCases().filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  expectFailure(verify(current.dir), 'duplicate_case', 'report_counts_mismatch')
})

test('A successful retry record cannot replace the original failed record', t => {
  const root = tempDir(t, 'retry')
  const current = writeCurrent(join(root, 'current'), root, {
    shards: [
      {
        index: 0,
        files: [ALPHA],
        cases: baseCases().filter(entry => entry.file === ALPHA),
        suites: baseSuites().filter(entry => entry.file === ALPHA),
        transform: records => {
          const firstCase = records.find(record => record.type === 'case')!
          firstCase.attempt = 2
          firstCase.passedOnAttempt = 2
        },
      },
      { index: 1, files: [BETA, GAMMA], cases: baseCases().filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  expectFailure(verify(current.dir), 'retry_detected')
})

test('Rejected when an entire shard or its report file is missing', t => {
  const root = tempDir(t, 'missing-shard')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const current = writeCurrent(join(root, 'current'), root)
  const manifest = readManifest(current.dir)
  manifest.shards = manifest.shards.filter((shard: Record<string, unknown>) => shard.index === 0)
  writeManifest(current.dir, manifest)
  const result = verify(current.dir, baseline.dir)
  expectFailure(result, 'missing_shard')
  assert.ok(errorCodes(result).includes('missing_file'))

  const root2 = tempDir(t, 'missing-report')
  const baseline2 = writeBaseline(join(root2, 'baseline'), root2)
  const current2 = writeCurrent(join(root2, 'current'), root2)
  const manifest2 = readManifest(current2.dir)
  const shard1 = manifest2.shards.find((shard: Record<string, unknown>) => shard.index === 1)
  rmSync(resolve(current2.dir, shard1.reportFile))
  expectFailure(verify(current2.dir, baseline2.dir), 'report_missing', 'file_events_missing')
})

test('A shard child process with a non-zero exit code or abnormal signal fails even if its report passes', t => {
  const root = tempDir(t, 'shard-crash')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const current = writeCurrent(join(root, 'current'), root)
  const manifest = readManifest(current.dir)
  const shard1 = manifest.shards.find((shard: Record<string, unknown>) => shard.index === 1)
  shard1.exitCode = 1
  shard1.status = 'failed'
  writeManifest(current.dir, manifest)
  const result = verify(current.dir, baseline.dir)
  expectFailure(result, 'shard_nonzero_exit', 'shard_status_failed')
  assert.equal(result.json?.run.counts.cases, 13)

  const root2 = tempDir(t, 'shard-crash-signal')
  const baseline2 = writeBaseline(join(root2, 'baseline'), root2)
  const current2 = writeCurrent(join(root2, 'current'), root2)
  const manifest2 = readManifest(current2.dir)
  const shard2 = manifest2.shards.find((shard: Record<string, unknown>) => shard.index === 0)
  shard2.exitCode = null
  shard2.signal = 'SIGKILL'
  shard2.status = 'error'
  writeManifest(current2.dir, manifest2)
  expectFailure(verify(current2.dir, baseline2.dir), 'shard_signalled', 'shard_exit_code_missing', 'shard_status_failed')
})

test('Rejected when the report lacks run_complete, or its JSON is truncated, corrupt, or empty', t => {
  const root = tempDir(t, 'report-corrupt')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const noComplete = writeCurrent(join(root, 'no-complete'), root)
  editRecords(noComplete.dir, 1, records => records.filter(record => record.type !== 'run_complete'))
  expectFailure(verify(noComplete.dir, baseline.dir), 'report_incomplete')

  const truncated = writeCurrent(join(root, 'truncated'), root)
  const truncatedPath = reportPathFor(truncated.dir, 1)
  const truncatedText = readFileSync(truncatedPath, 'utf8')
  writeFileSync(truncatedPath, truncatedText.slice(0, Math.floor(truncatedText.length * 0.6)), 'utf8')
  expectFailure(verify(truncated.dir, baseline.dir), 'report_invalid_json', 'report_incomplete')

  const broken = writeCurrent(join(root, 'broken'), root)
  editRecords(broken.dir, 0, records => {
    const index = records.findIndex(record => record.type === 'case')
    records.splice(index, 0, { type: 'case', broken: true })
    return records
  })
  const brokenPath = reportPathFor(broken.dir, 0)
  const brokenText = readFileSync(brokenPath, 'utf8').replace(/\{"type":"case","broken":true\}/, '{not json')
  writeFileSync(brokenPath, brokenText, 'utf8')
  expectFailure(verify(broken.dir, baseline.dir), 'report_invalid_json')

  const empty = writeCurrent(join(root, 'empty'), root)
  writeFileSync(reportPathFor(empty.dir, 1), '', 'utf8')
  expectFailure(verify(empty.dir, baseline.dir), 'report_incomplete')

  const emptyDir = join(root, 'no-manifest')
  mkdirSync(emptyDir, { recursive: true })
  expectFailure(verify(emptyDir, baseline.dir), 'manifest_missing')
  writeFileSync(join(emptyDir, 'manifest.json'), '{bad json', 'utf8')
  expectFailure(verify(emptyDir, baseline.dir), 'manifest_invalid')
})

test('Rejected when the child process reports success but file events are missing, file summary counts disagree, or the run_complete success flag conflicts', t => {
  const root = tempDir(t, 'incomplete-success')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const noFileComplete = writeCurrent(join(root, 'no-file-complete'), root)
  editRecords(noFileComplete.dir, 1, records => records.filter(record => !(record.type === 'file_complete' && record.file === GAMMA)))
  expectFailure(verify(noFileComplete.dir, baseline.dir), 'file_events_missing', 'report_counts_mismatch')

  const noFileStart = writeCurrent(join(root, 'no-file-start'), root)
  editRecords(noFileStart.dir, 0, records => records.filter(record => !(record.type === 'file_start' && record.file === ALPHA)))
  expectFailure(verify(noFileStart.dir, baseline.dir), 'file_events_missing')

  const badSummary = writeCurrent(join(root, 'bad-summary'), root)
  editRecords(badSummary.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    summary.counts.passed = summary.counts.passed + 1
  })
  expectFailure(verify(badSummary.dir, baseline.dir), 'report_counts_mismatch')

  const silentMissingCase = writeCurrent(join(root, 'silent-missing'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: baseCases().filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: baseCases().filter(entry => entry.file === BETA || entry.name === 'gamma case'), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  expectFailure(verify(silentMissingCase.dir, baseline.dir), 'missing_case')

  const inconsistentSuccess = writeCurrent(join(root, 'inconsistent-success'), root, {
    shards: [
      {
        index: 0,
        files: [ALPHA],
        cases: replaceCase(baseCases().filter(entry => entry.file === ALPHA), entry => entry.name === 'pass case', 'fail'),
        suites: baseSuites().filter(entry => entry.file === ALPHA),
        transform: records => {
          const complete = records.find(record => record.type === 'run_complete')!
          complete.success = true
        },
      },
      { index: 1, files: [BETA, GAMMA], cases: baseCases().filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  expectFailure(verify(inconsistentSuccess.dir, baseline.dir), 'run_success_inconsistent', 'test_failed')
})

test('Changes in timeout, cancellation, skip, and todo outcomes are all rejected without masking the original failure', t => {
  const root = tempDir(t, 'outcome-change')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  for (const [outcome, code] of [
    ['fail', 'new_failure'],
    ['timeout', 'new_timeout'],
    ['cancelled', 'new_cancel'],
    ['skip', 'new_skip'],
    ['todo', 'new_todo'],
  ] as const) {
    const cases = replaceCase(baseCases(), entry => entry.file === BETA && entry.name === 'beta only', outcome)
    const suites = baseSuites()
    const current = writeCurrent(join(root, `current-${outcome}`), root, {
      shards: [
        { index: 0, files: [ALPHA], cases: cases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
        { index: 1, files: [BETA, GAMMA], cases: cases.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
      ],
    })
    const result = verify(current.dir, baseline.dir)
    expectFailure(result, code)
    if (outcome === 'timeout') assert.ok(errorCodes(result).includes('test_timeout'))
    if (outcome === 'cancelled') assert.ok(errorCodes(result).includes('test_cancel'))
    if (outcome === 'fail') assert.ok(errorCodes(result).includes('test_failed'))
    const changed = (result.json?.errors as Array<Record<string, any>>).find(error => error.code === code)
    assert.equal(changed?.from, 'pass')
    assert.equal(changed?.to, outcome)
  }
})

test('Same-name, dynamic-loop, and nested cases are distinguished by file, full path, source location, and duplicate-name occurrence index', t => {
  const root = tempDir(t, 'same-names')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const suites = baseSuites()

  // Only beta's "shared name" changes; alpha's same-name case at the same line stays passing.
  const betaCases = baseCases().map(entry => entry.file === BETA && entry.name === 'shared name' ? { ...entry, outcome: 'fail' as const } : entry)
  const betaCurrent = writeCurrent(join(root, 'beta-fail'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: betaCases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: betaCases.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
    ],
  })
  const betaResult = verify(betaCurrent.dir, baseline.dir)
  expectFailure(betaResult, 'new_failure')
  const betaErrors = (betaResult.json?.errors as Array<Record<string, any>>).filter(error => error.code === 'new_failure')
  assert.equal(betaErrors.length, 1)
  assert.equal(betaErrors[0].file, BETA)
  assert.equal(betaErrors[0].line, 10)

  // Gamma's "suite A > nested leaf" shares path/name/line with alpha's but belongs to another file.
  const gammaCases = baseCases().map(entry => entry.file === GAMMA && entry.name === 'nested leaf' ? { ...entry, outcome: 'timeout' as const } : entry)
  const gammaCurrent = writeCurrent(join(root, 'gamma-timeout'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: gammaCases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: gammaCases.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
    ],
  })
  const gammaResult = verify(gammaCurrent.dir, baseline.dir)
  expectFailure(gammaResult, 'new_timeout')
  const gammaErrors = (gammaResult.json?.errors as Array<Record<string, any>>).filter(error => error.code === 'new_timeout')
  assert.equal(gammaErrors.length, 1)
  assert.equal(gammaErrors[0].file, GAMMA)
  assert.deepEqual(gammaErrors[0].path, ['suite A', 'nested leaf'])

  // The second same-name, same-line dynamic case is occurrence 2 and can be distinguished from occurrence 1.
  let repeatIndex = 0
  const repeatCases = baseCases().map(entry => {
    if (entry.file === ALPHA && entry.name === 'repeat') {
      repeatIndex++
      if (repeatIndex === 2) return { ...entry, outcome: 'fail' as const }
    }
    return entry
  })
  const repeatCurrent = writeCurrent(join(root, 'repeat-second'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: repeatCases.filter(entry => entry.file === ALPHA), suites: suites.filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: repeatCases.filter(entry => entry.file !== ALPHA), suites: suites.filter(entry => entry.file !== ALPHA) },
    ],
  })
  const repeatResult = verify(repeatCurrent.dir, baseline.dir)
  expectFailure(repeatResult, 'new_failure')
  const repeatErrors = (repeatResult.json?.errors as Array<Record<string, any>>).filter(error => error.code === 'new_failure')
  assert.equal(repeatErrors.length, 1)
  assert.equal(repeatErrors[0].fullName, 'suite A > repeat')
  assert.equal(repeatErrors[0].occurrence, 2)
  assert.equal(repeatErrors[0].line, 40)
})

test('Rejected for stale run IDs, mixed reports, and mismatched baseline environment or file hashes', t => {
  const root = tempDir(t, 'stale')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const foreign = writeCurrent(join(root, 'foreign-source'), root, { runId: 'run-old-9999' })
  const current = writeCurrent(join(root, 'current-mixed'), root)
  cpSync(reportPathFor(foreign.dir, 1), reportPathFor(current.dir, 1))
  expectFailure(verify(current.dir, baseline.dir), 'stale_report')

  const mixed = writeCurrent(join(root, 'mixed-line'), root)
  editRecords(mixed.dir, 0, records => {
    const caseRecord = records.find(record => record.type === 'case')!
    records.push({ ...caseRecord, runId: 'run-old-9999', name: 'foreign injected', line: 999 })
  })
  expectFailure(verify(mixed.dir, baseline.dir), 'stale_report')

  const baselineCloneDir = join(root, 'baseline-mismatch')
  cpSync(baseline.dir, baselineCloneDir, { recursive: true })
  editManifest(baselineCloneDir, manifest => {
    const environment = manifest.environment as Record<string, unknown>
    environment.productDigest = 'old-product-digest'
    const hashes = manifest.fileHashes as Record<string, string>
    hashes[ALPHA] = 'old-alpha-hash'
  })
  expectFailure(verify(current.dir, baselineCloneDir), 'environment_mismatch', 'file_hash_mismatch')

  const sameId = writeCurrent(join(root, 'same-id'), root, {
    runId: 'run-baseline-0001',
  })
  expectFailure(verify(sameId.dir, baseline.dir), 'same_run_id')
})

function editManifest(dir: string, mutate: (manifest: Record<string, any>) => void) {
  const manifest = readManifest(dir)
  mutate(manifest)
  writeManifest(dir, manifest)
}

test('Distinguishes cleanup failure markers from non-blocking cleanup, and rejects by default on cleanup failure', t => {
  const root = tempDir(t, 'cleanup')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const current = writeCurrent(join(root, 'current'), root)
  editManifest(current.dir, manifest => {
    const shard = manifest.shards.find((entry: Record<string, any>) => entry.index === 1)
    shard.cleanupOk = false
    shard.cleanup = { ok: false, errors: ['shard-1:logs: missing stderr'] }
    manifest.cleanup = { ok: false, errors: ['subprocesses: 1 active child process'], checkedAt: '2026-12-30T09:00:05.000Z' }
  })
  const result = verify(current.dir, baseline.dir)
  expectFailure(result, 'cleanup_failed')
  const cleanupErrors = (result.json?.errors as Array<Record<string, any>>).filter(error => error.code === 'cleanup_failed')
  assert.ok(cleanupErrors.length >= 2)

  const root2 = tempDir(t, 'cleanup-nonblocking')
  const baseline2 = writeBaseline(join(root2, 'baseline'), root2)
  const current2 = writeCurrent(join(root2, 'current'), root2)
  editManifest(current2.dir, manifest => {
    manifest.cleanups = [
      { name: 'subprocesses', ok: true, blocking: true, detail: '0 active' },
      { name: 'shard-0:durations', ok: false, blocking: false, detail: 'missing' },
    ]
  })
  expectPass(verify(current2.dir, baseline2.dir))
})

test('An incomplete baseline or a failed baseline is rejected as a trusted baseline', t => {
  const root = tempDir(t, 'baseline-bad')
  const baseline = writeBaseline(join(root, 'baseline'), root, {
    shards: [{
      index: 1,
      files: baseFiles(),
      cases: replaceCase(baseCases(), entry => entry.file === GAMMA && entry.name === 'gamma case', 'fail'),
      suites: baseSuites(),
    }],
  })
  const current = writeCurrent(join(root, 'current'), root)
  expectFailure(verify(current.dir, baseline.dir), 'baseline_not_green', 'baseline_test_failed')
})

test('Redaction covers JSON-quoted credentials, API keys, api_key, and 24-character hex pairing codes while preserving stack traces', () => {
  const raw = 'Error: {"token": "quoted-secret", \'password\': \'single-secret\', "apiKey": "camel-secret", "api-key": "dash-secret"} API key phrase-secret123 api_key=under-secret pairing code abcdef0123456789abcdef01 code=0123456789abcdefabcdef12\n    at Object.<anonymous> (Z:/repo/file.ts:1:2)\n    at Module._compile (node:internal/modules/cjs/loader:100:20)'
  const redacted = redactSensitiveText(raw)
  for (const secret of ['quoted-secret', 'single-secret', 'camel-secret', 'dash-secret', 'phrase-secret123', 'under-secret', 'abcdef0123456789abcdef01', '0123456789abcdefabcdef12']) {
    assert.ok(!redacted.includes(secret), `expected ${secret} redacted`)
  }
  assert.match(redacted, /"token": "\[REDACTED\]"/)
  assert.match(redacted, /'password': '\[REDACTED\]'/)
  assert.match(redacted, /"apiKey": "\[REDACTED\]"/)
  assert.match(redacted, /"api-key": "\[REDACTED\]"/)
  assert.match(redacted, /API key \[REDACTED\]/)
  assert.match(redacted, /api_key=\[REDACTED\]/)
  assert.match(redacted, /pairing code \[REDACTED\]/)
  assert.match(redacted, /\n\s+at Object\.<anonymous>/)
  assert.match(redacted, /at Module\._compile/)
})

test('Strictly validates file_summary counts, success, and file_complete passed consistency', t => {
  const root = tempDir(t, 'strict-summary')

  const missingField = writeCurrent(join(root, 'missing-field'), root)
  editRecords(missingField.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    delete summary.counts.suites
  })
  expectFailure(verify(missingField.dir), 'report_counts_mismatch')

  const emptyCounts = writeCurrent(join(root, 'empty-counts'), root)
  editRecords(emptyCounts.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    summary.counts = {}
  })
  expectFailure(verify(emptyCounts.dir), 'report_counts_mismatch')

  const extraCount = writeCurrent(join(root, 'extra-count'), root)
  editRecords(extraCount.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    summary.counts.unexpected = 3
  })
  expectFailure(verify(extraCount.dir), 'report_counts_mismatch')

  const nonNumeric = writeCurrent(join(root, 'non-numeric'), root)
  editRecords(nonNumeric.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    summary.counts.passed = '9'
  })
  expectFailure(verify(nonNumeric.dir), 'report_counts_mismatch')

  const passedContradiction = writeCurrent(join(root, 'passed-contradiction'), root)
  editRecords(passedContradiction.dir, 0, records => {
    const complete = records.find(record => record.type === 'file_complete' && record.file === ALPHA)!
    complete.passed = false
  })
  expectFailure(verify(passedContradiction.dir), 'file_outcome_inconsistent')

  const successContradiction = writeCurrent(join(root, 'success-contradiction'), root)
  editRecords(successContradiction.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    summary.success = false
  })
  expectFailure(verify(successContradiction.dir), 'file_outcome_inconsistent')
})

test('run_complete validates files, complete counts, no trailing events, productDigest, and duplicate file_start', t => {
  const root = tempDir(t, 'strict-run')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const noFiles = writeCurrent(join(root, 'no-files'), root)
  editRecords(noFiles.dir, 0, records => {
    const complete = records.find(record => record.type === 'run_complete')!
    delete complete.files
  })
  expectFailure(verify(noFiles.dir), 'run_complete_missing_files')

  const emptyFiles = writeCurrent(join(root, 'empty-files'), root)
  editRecords(emptyFiles.dir, 0, records => {
    const complete = records.find(record => record.type === 'run_complete')!
    complete.files = []
  })
  expectFailure(verify(emptyFiles.dir), 'run_complete_missing_files')

  const missingCount = writeCurrent(join(root, 'missing-count'), root)
  editRecords(missingCount.dir, 0, records => {
    const complete = records.find(record => record.type === 'run_complete')!
    delete complete.counts.timedOut
  })
  expectFailure(verify(missingCount.dir), 'report_counts_mismatch')

  const afterComplete = writeCurrent(join(root, 'after-complete'), root)
  editRecords(afterComplete.dir, 0, records => {
    records.push({ schemaVersion: 1, runId: 'run-current-0002', shardId: 0, shardCount: 2, type: 'log', stream: 'stderr', file: ALPHA, message: 'late log after run_complete' })
  })
  expectFailure(verify(afterComplete.dir), 'report_extra_after_complete')

  const afterCompleteCase = writeCurrent(join(root, 'after-complete-case'), root)
  editRecords(afterCompleteCase.dir, 0, records => {
    const sample = records.find(record => record.type === 'case')!
    records.push({ ...sample, name: 'late case', path: ['late case'] })
  })
  expectFailure(verify(afterCompleteCase.dir), 'report_extra_after_complete')

  const digestMismatch = writeCurrent(join(root, 'digest-mismatch'), root)
  editRecords(digestMismatch.dir, 0, records => {
    const start = records.find(record => record.type === 'run_start')!
    start.productDigest = 'other-product-digest'
  })
  expectFailure(verify(digestMismatch.dir), 'product_digest_mismatch')

  const digestMissing = writeCurrent(join(root, 'digest-missing'), root)
  editRecords(digestMissing.dir, 0, records => {
    const start = records.find(record => record.type === 'run_start')!
    delete start.productDigest
  })
  expectFailure(verify(digestMissing.dir), 'report_product_digest_missing')

  const manifestDigestMissing = writeCurrent(join(root, 'manifest-digest-missing'), root)
  editManifest(manifestDigestMissing.dir, manifest => {
    const environment = manifest.environment as Record<string, unknown>
    delete environment.productDigest
  })
  expectFailure(verify(manifestDigestMissing.dir), 'environment_missing_field')

  const duplicateStart = writeCurrent(join(root, 'duplicate-start'), root)
  editRecords(duplicateStart.dir, 0, records => {
    const start = records.find(record => record.type === 'file_start')!
    records.push({ ...start })
  })
  expectFailure(verify(duplicateStart.dir), 'duplicate_file_start')

  // run_start digest and manifest digest agree but differ from baseline productDigest.
  const changedDigest = writeCurrent(join(root, 'changed-digest'), root)
  const changedValue = 'product-digest-changed'
  editManifest(changedDigest.dir, manifest => {
    const environment = manifest.environment as Record<string, unknown>
    environment.productDigest = changedValue
  })
  editRecords(changedDigest.dir, 0, records => {
    records.find(record => record.type === 'run_start')!.productDigest = changedValue
  })
  editRecords(changedDigest.dir, 1, records => {
    records.find(record => record.type === 'run_start')!.productDigest = changedValue
  })
  expectFailure(verify(changedDigest.dir, baseline.dir), 'environment_mismatch')
})

test('Validates manifest file-set digest, file hashes, and environment identity item by item', t => {
  const root = tempDir(t, 'hashes')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const hashTamper = writeCurrent(join(root, 'hash-tamper'), root)
  editManifest(hashTamper.dir, manifest => {
    const hashes = manifest.fileHashes as Record<string, string>
    hashes[ALPHA] = 'tampered-alpha-hash'
  })
  expectFailure(verify(hashTamper.dir), 'fileset_digest_mismatch')

  const hashAndDigest = writeCurrent(join(root, 'hash-and-digest'), root)
  editManifest(hashAndDigest.dir, manifest => {
    const hashes = manifest.fileHashes as Record<string, string>
    hashes[ALPHA] = 'different-alpha-hash'
    manifest.fileSetSha256 = computeFileSetDigest(manifest.files as string[], hashes)
  })
  expectPass(verify(hashAndDigest.dir))
  expectFailure(verify(hashAndDigest.dir, baseline.dir), 'file_hash_mismatch')

  const missingDigest = writeCurrent(join(root, 'missing-digest'), root)
  editManifest(missingDigest.dir, manifest => {
    delete manifest.fileSetSha256
  })
  expectFailure(verify(missingDigest.dir), 'manifest_missing_fileset_digest')

  const missingHash = writeCurrent(join(root, 'missing-hash'), root)
  editManifest(missingHash.dir, manifest => {
    const hashes = manifest.fileHashes as Record<string, string>
    delete hashes[BETA]
    manifest.fileSetSha256 = computeFileSetDigest(manifest.files as string[], hashes)
  })
  expectFailure(verify(missingHash.dir), 'missing_file_hash')

  for (const field of ['node', 'platform', 'arch', 'productDigest'] as const) {
    const cloneDir = join(root, `baseline-${field}`)
    cpSync(baseline.dir, cloneDir, { recursive: true })
    editManifest(cloneDir, manifest => {
      const environment = manifest.environment as Record<string, unknown>
      environment[field] = `${String(environment[field])}-different`
    })
    expectFailure(verify(writeCurrent(join(root, `current-${field}`), root).dir, cloneDir), 'environment_mismatch')
  }

  const differentHashesBaseline = join(root, 'baseline-hashes')
  cpSync(baseline.dir, differentHashesBaseline, { recursive: true })
  editManifest(differentHashesBaseline, manifest => {
    const hashes = manifest.fileHashes as Record<string, string>
    hashes[GAMMA] = 'old-gamma-hash'
    manifest.fileSetSha256 = computeFileSetDigest(manifest.files as string[], hashes)
  })
  expectFailure(verify(writeCurrent(join(root, 'current-hash-diff'), root).dir, differentHashesBaseline), 'file_hash_mismatch')
})

test('Missing CLI arguments return a non-zero exit code and show usage', () => {
  const result = spawnSync(process.execPath, [verifyScript], { cwd: repoRoot, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /missing --run/)
})

function currentShardRunSummary(file: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const cases = baseCases().filter(entry => (file === ALPHA ? entry.file === ALPHA : entry.file !== ALPHA))
  const suites = baseSuites().filter(entry => (file === ALPHA ? entry.file === ALPHA : entry.file !== ALPHA))
  return {
    schemaVersion: 1,
    runId: 'run-current-0002',
    shardId: file === ALPHA ? 0 : 1,
    shardCount: 2,
    type: 'run_summary',
    success: true,
    counts: {
      tests: cases.length,
      passed: cases.length,
      failed: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      suites: suites.length,
      topLevel: cases.length,
    },
    durationMs: 90,
    ...overrides,
  }
}

function insertBeforeRunComplete(dir: string, shardIndex: number, record: Record<string, unknown>) {
  editRecords(dir, shardIndex, records => {
    const index = records.findIndex(entry => entry.type === 'run_complete')
    records.splice(index < 0 ? records.length : index, 0, record)
  })
}

test('Rejected for run_complete.success=false, missing or non-boolean success, and failed or conflicting run_summary', t => {
  const root = tempDir(t, 'run-complete-flags')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const successFalse = writeCurrent(join(root, 'success-false'), root)
  editRecords(successFalse.dir, 0, records => {
    records.find(record => record.type === 'run_complete')!.success = false
  })
  const falseWithBaseline = verify(successFalse.dir, baseline.dir)
  expectFailure(falseWithBaseline, 'run_complete_failed')
  assert.equal(falseWithBaseline.json?.equivalent, false)
  expectFailure(verify(successFalse.dir), 'run_complete_failed')

  const missingSuccess = writeCurrent(join(root, 'missing-success'), root)
  editRecords(missingSuccess.dir, 0, records => {
    delete records.find(record => record.type === 'run_complete')!.success
  })
  expectFailure(verify(missingSuccess.dir), 'run_complete_missing_success')

  const invalidSuccess = writeCurrent(join(root, 'invalid-success'), root)
  editRecords(invalidSuccess.dir, 0, records => {
    records.find(record => record.type === 'run_complete')!.success = 'true'
  })
  expectFailure(verify(invalidSuccess.dir), 'run_complete_invalid_success')

  const completeFalse = writeCurrent(join(root, 'complete-false'), root)
  editRecords(completeFalse.dir, 0, records => {
    records.find(record => record.type === 'run_complete')!.complete = false
  })
  expectFailure(verify(completeFalse.dir), 'report_incomplete')

  const unmatchedWarning = writeCurrent(join(root, 'unmatched-warning'), root)
  editRecords(unmatchedWarning.dir, 0, records => {
    const complete = records.find(record => record.type === 'run_complete')!
    complete.warnings = [{ code: 'unmatched_dequeue', message: 'missing declaration' }]
  })
  expectFailure(verify(unmatchedWarning.dir), 'report_attribution_incomplete')

  const summaryFailed = writeCurrent(join(root, 'summary-failed'), root)
  insertBeforeRunComplete(summaryFailed.dir, 0, currentShardRunSummary(ALPHA, { success: false }))
  expectFailure(verify(summaryFailed.dir), 'run_summary_failed')

  const summaryMissingSuccess = writeCurrent(join(root, 'summary-missing-success'), root)
  const missingSummarySuccess = currentShardRunSummary(ALPHA)
  delete missingSummarySuccess.success
  insertBeforeRunComplete(summaryMissingSuccess.dir, 0, missingSummarySuccess)
  expectFailure(verify(summaryMissingSuccess.dir), 'run_summary_invalid')

  const summaryCountMismatch = writeCurrent(join(root, 'summary-count-mismatch'), root)
  const badSummary = currentShardRunSummary(ALPHA)
  ;(badSummary.counts as Record<string, number>).passed = 8
  insertBeforeRunComplete(summaryCountMismatch.dir, 0, badSummary)
  expectFailure(verify(summaryCountMismatch.dir), 'run_summary_counts_mismatch')

  const summaryMissingCounts = writeCurrent(join(root, 'summary-missing-counts'), root)
  insertBeforeRunComplete(summaryMissingCounts.dir, 0, currentShardRunSummary(ALPHA, { counts: {} }))
  expectFailure(verify(summaryMissingCounts.dir), 'run_summary_counts_mismatch')

  const summaryMissingCountsObject = writeCurrent(join(root, 'summary-no-counts'), root)
  const noCounts = currentShardRunSummary(ALPHA)
  delete noCounts.counts
  insertBeforeRunComplete(summaryMissingCountsObject.dir, 0, noCounts)
  expectFailure(verify(summaryMissingCountsObject.dir), 'run_summary_counts_mismatch')

  const missingRunSummary = writeCurrent(join(root, 'missing-run-summary'), root)
  editRecords(missingRunSummary.dir, 0, records => records.filter(record => record.type !== 'run_summary'))
  expectFailure(verify(missingRunSummary.dir), 'report_missing_run_summary')
  expectFailure(verify(missingRunSummary.dir, baseline.dir), 'report_missing_run_summary')

  const missingEmbeddedSummary = writeCurrent(join(root, 'missing-embedded-summary'), root)
  editRecords(missingEmbeddedSummary.dir, 0, records => {
    delete records.find(record => record.type === 'run_complete')!.runSummary
  })
  expectFailure(verify(missingEmbeddedSummary.dir), 'run_complete_missing_run_summary')

  const embeddedCountMismatch = writeCurrent(join(root, 'embedded-count-mismatch'), root)
  editRecords(embeddedCountMismatch.dir, 0, records => {
    records.find(record => record.type === 'run_complete')!.runSummary.counts.passed = 1
  })
  expectFailure(verify(embeddedCountMismatch.dir), 'run_summary_counts_mismatch', 'run_summary_run_complete_mismatch')

  const embeddedSuccessMismatch = writeCurrent(join(root, 'embedded-success-mismatch'), root)
  editRecords(embeddedSuccessMismatch.dir, 0, records => {
    records.find(record => record.type === 'run_complete')!.runSummary.success = false
  })
  expectFailure(verify(embeddedSuccessMismatch.dir), 'run_summary_failed', 'run_summary_run_complete_mismatch')

  const completeCountsConflict = writeCurrent(join(root, 'summary-vs-complete'), root)
  editRecords(completeCountsConflict.dir, 0, records => {
    const complete = records.find(record => record.type === 'run_complete')!
    complete.runSummary.counts.suites = 99
    records.find(record => record.type === 'run_summary')!.counts.suites = 99
  })
  expectFailure(verify(completeCountsConflict.dir), 'run_summary_counts_mismatch')

  const validSummary = writeCurrent(join(root, 'valid-summary'), root)
  insertBeforeRunComplete(validSummary.dir, 0, currentShardRunSummary(ALPHA))
  expectPass(verify(validSummary.dir))
})

test('Rejected when manifest completion flag, status, exit code, verify, errors, cleanup, or cleanup conflicts with the report', t => {
  const root = tempDir(t, 'manifest-state')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const runCases: Array<[string, (manifest: Record<string, any>) => void, string[]]> = [
    ['exit-nonzero', manifest => { manifest.exitCode = 1 }, ['manifest_nonzero_exit']],
    ['exit-missing', manifest => { delete manifest.exitCode }, ['manifest_missing_exit_code']],
    ['status-failed', manifest => { manifest.status = 'failed' }, ['manifest_status_failed']],
    ['status-running', manifest => { manifest.status = 'running' }, ['manifest_status_failed']],
    ['status-unknown', manifest => { manifest.status = 'mystery' }, ['manifest_status_unknown']],
    ['status-missing', manifest => { delete manifest.status }, ['manifest_missing_status']],
    ['complete-missing', manifest => { delete manifest.complete }, ['manifest_incomplete']],
    ['complete-false', manifest => { manifest.complete = false }, ['manifest_incomplete']],
    ['verify-failed', manifest => {
      manifest.verify = { ran: true, skipped: false, passed: false, exitCode: 1, error: 'verify exit 1' }
    }, ['manifest_verify_failed', 'manifest_verify_exit_nonzero']],
    ['verify-not-run', manifest => {
      manifest.verify = { ran: false, skipped: false, passed: null, exitCode: null, error: 'missing script' }
    }, ['manifest_verify_failed']],
    ['errors', manifest => { manifest.errors = ['shard 1: crash'] }, ['manifest_errors']],
    ['interrupted', manifest => { manifest.interruptedBy = 'SIGTERM' }, ['manifest_interrupted']],
    ['cleanup-missing', manifest => { manifest.cleanup = null }, ['cleanup_missing']],
    ['cleanups-missing', manifest => { delete manifest.cleanups }, ['cleanup_missing']],
    ['cleanup-record-missing-ok', manifest => { manifest.cleanups = [{ name: 'subprocesses', blocking: true }] }, ['cleanup_failed']],
    ['digest-conflict', manifest => { manifest.productDigest = 'top-level-other-digest' }, ['manifest_digest_conflict']],
    ['shard-total-mismatch', manifest => { manifest.shards[0].total = 99 }, ['shard_total_mismatch']],
    ['shard-status-missing', manifest => { delete manifest.shards[1].status }, ['shard_missing_status']],
    ['shard-status-unknown', manifest => { manifest.shards[1].status = 'mystery' }, ['shard_status_unknown']],
    ['shard-cleanup-missing', manifest => { delete manifest.shards[0].cleanupOk; delete manifest.shards[0].cleanup }, ['cleanup_missing']],
  ]
  for (const [name, mutate, codes] of runCases) {
    const current = writeCurrent(join(root, name), root)
    editManifest(current.dir, mutate)
    expectFailure(verify(current.dir), ...codes)
    expectFailure(verify(current.dir, baseline.dir), ...codes)
  }

  // A manifest that claims success while the only report declares run_complete.success=false.
  const conflict = writeCurrent(join(root, 'manifest-green-report-failed'), root)
  editRecords(conflict.dir, 0, records => {
    records.find(record => record.type === 'run_complete')!.success = false
  })
  expectFailure(verify(conflict.dir, baseline.dir), 'run_complete_failed')
})

test('Rejected for report root/environment mismatch, duplicate end events, missing file_summary, and duplicate run_complete.files', t => {
  const root = tempDir(t, 'report-cross')
  const baseline = writeBaseline(join(root, 'baseline'), root)

  const rootMismatch = writeCurrent(join(root, 'root-mismatch'), root)
  editRecords(rootMismatch.dir, 0, records => {
    records.find(record => record.type === 'run_start')!.root = join(root, 'elsewhere')
  })
  expectFailure(verify(rootMismatch.dir, baseline.dir), 'report_root_mismatch')

  const rootMissing = writeCurrent(join(root, 'root-missing'), root)
  editRecords(rootMissing.dir, 0, records => {
    delete records.find(record => record.type === 'run_start')!.root
  })
  expectFailure(verify(rootMissing.dir), 'report_root_missing')

  const nodeMismatch = writeCurrent(join(root, 'node-mismatch'), root)
  editRecords(nodeMismatch.dir, 0, records => {
    records.find(record => record.type === 'run_start')!.node = 'v0.0.0'
  })
  expectFailure(verify(nodeMismatch.dir), 'report_environment_mismatch')

  const duplicateRunFiles = writeCurrent(join(root, 'duplicate-run-files'), root)
  editRecords(duplicateRunFiles.dir, 0, records => {
    const complete = records.find(record => record.type === 'run_complete')!
    complete.files = [...complete.files, ALPHA]
  })
  expectFailure(verify(duplicateRunFiles.dir), 'duplicate_run_complete_file')

  const duplicateComplete = writeCurrent(join(root, 'duplicate-complete'), root)
  editRecords(duplicateComplete.dir, 0, records => {
    const complete = records.find(record => record.type === 'file_complete' && record.file === ALPHA)!
    records.push({ ...complete })
  })
  expectFailure(verify(duplicateComplete.dir), 'duplicate_file_complete')

  const duplicateSummary = writeCurrent(join(root, 'duplicate-summary'), root)
  editRecords(duplicateSummary.dir, 0, records => {
    const summary = records.find(record => record.type === 'file_summary' && record.file === ALPHA)!
    records.push({ ...summary })
  })
  expectFailure(verify(duplicateSummary.dir), 'duplicate_file_summary')

  const missingSummary = writeCurrent(join(root, 'missing-summary'), root)
  editRecords(missingSummary.dir, 0, records => records.filter(record => !(record.type === 'file_summary' && record.file === ALPHA)))
  expectFailure(verify(missingSummary.dir), 'file_events_missing')

  // A failing file must still carry its file_summary.
  const failingCases = replaceCase(baseCases(), entry => entry.file === GAMMA && entry.name === 'gamma case', 'fail')
  const failingShard = writeCurrent(join(root, 'failing-no-summary'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: failingCases.filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      {
        index: 1,
        files: [BETA, GAMMA],
        cases: failingCases.filter(entry => entry.file !== ALPHA),
        suites: baseSuites().filter(entry => entry.file !== ALPHA),
        transform: records => {
          const target = records.findIndex(record => record.type === 'file_summary' && record.file === GAMMA)
          if (target >= 0) records.splice(target, 1)
        },
      },
    ],
  })
  expectFailure(verify(failingShard.dir), 'file_events_missing', 'test_failed')

  // Failing file outcome and failing case must not be declared as summary/run success.
  const fileContradiction = writeCurrent(join(root, 'file-fail-declared-success'), root, {
    shards: [
      {
        index: 0,
        files: [ALPHA],
        cases: replaceCase(baseCases().filter(entry => entry.file === ALPHA), entry => entry.name === 'pass case', 'fail'),
        suites: baseSuites().filter(entry => entry.file === ALPHA),
        transform: records => {
          records.find(record => record.type === 'file_summary')!.success = true
          records.find(record => record.type === 'run_complete')!.success = true
        },
      },
      { index: 1, files: [BETA, GAMMA], cases: baseCases().filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  expectFailure(verify(fileContradiction.dir), 'file_outcome_inconsistent', 'run_success_inconsistent', 'test_failed')
})

test('Rejected for fewer dynamic cases, nested replacement with the same total, skip/todo in a formal run, and an incomplete baseline', t => {
  const root = tempDir(t, 'dynamic-shrink')

  // Dynamic loop shrinks from 4 runtime cases to 2 with the same file identity.
  const dynamicBaseRun = buildRun(join(root, 'dynamic-baseline'), {
    runId: 'run-baseline-dyn',
    root,
    mode: 'serial',
    shardCount: 1,
    files: [ALPHA],
    shards: [{
      index: 1,
      files: [ALPHA],
      cases: [
        { file: ALPHA, name: 'dyn 1', line: 50 },
        { file: ALPHA, name: 'dyn 2', line: 50 },
        { file: ALPHA, name: 'dyn 3', line: 50 },
        { file: ALPHA, name: 'dyn 4', line: 50 },
      ],
    }],
  })
  const dynamicShrink = buildRun(join(root, 'dynamic-shrink-run'), {
    runId: 'run-current-dyn',
    root,
    mode: 'shard',
    shardCount: 1,
    files: [ALPHA],
    shards: [{
      index: 0,
      files: [ALPHA],
      cases: [
        { file: ALPHA, name: 'dyn 1', line: 50 },
        { file: ALPHA, name: 'dyn 2', line: 50 },
      ],
    }],
  })
  const shrinkResult = verify(dynamicShrink.dir, dynamicBaseRun.dir)
  expectFailure(shrinkResult, 'missing_case')
  const missingDynamic = (shrinkResult.json?.errors as Array<Record<string, any>>).filter(error => error.code === 'missing_case')
  assert.equal(missingDynamic.length, 2)
  assert.deepEqual(missingDynamic.map(error => error.fullName).sort(), ['dyn 3', 'dyn 4'])

  // Same total count but nested case replaced by a top-level case of the same name/line.
  const baseNested = writeBaseline(join(root, 'nested-baseline'), root)
  const swappedCases = baseCases().map(entry => entry.file === ALPHA && entry.path?.join('>') === 'suite A' && entry.name === 'nested leaf'
    ? { ...entry, path: undefined }
    : entry)
  const nestedSwap = writeCurrent(join(root, 'nested-swap'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: swappedCases.filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: swappedCases.filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  expectFailure(verify(nestedSwap.dir, baseNested.dir), 'missing_case', 'extra_case')

  // A baseline containing skip/todo or incomplete manifest cannot be trusted.
  const skippedCases = replaceCase(baseCases(), entry => entry.file === BETA && entry.name === 'beta only', 'skip')
  const skippedRun = writeCurrent(join(root, 'skip-baseline'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: skippedCases.filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: skippedCases.filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  const baselineWithSkip = writeBaseline(join(root, 'baseline-with-skip'), root, {
    shards: [{
      index: 1,
      files: baseFiles(),
      cases: skippedCases,
      suites: baseSuites(),
    }],
  })
  expectFailure(verify(skippedRun.dir, baselineWithSkip.dir), 'baseline_not_green', 'test_skipped', 'baseline_test_skipped')

  const incompleteBaseline = writeBaseline(join(root, 'baseline-incomplete'), root, { complete: false })
  expectFailure(verify(skippedRun.dir, incompleteBaseline.dir), 'baseline_not_green', 'baseline_manifest_incomplete')

  // Formal run with skip/todo must fail even if the report otherwise passes.
  const formalSkipped = writeBaseline(join(root, 'formal-skip-baseline'), root)
  const skippedResult = verify(skippedRun.dir, formalSkipped.dir)
  expectFailure(skippedResult, 'new_skip', 'test_skipped')
})

test('Diagnostic checks are clearly separated from formal equivalence; --formal requires a baseline', t => {
  const root = tempDir(t, 'semantics')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const current = writeCurrent(join(root, 'current'), root)

  const diagnostic = verify(current.dir)
  expectPass(diagnostic)
  assert.equal(diagnostic.json?.comparison, 'diagnostic')
  assert.equal(diagnostic.json?.equivalent, false)
  assert.equal(diagnostic.json?.verdict, 'diagnostic')
  assert.ok((diagnostic.json?.warnings as Array<{ code: string }>).some(warning => warning.code === 'diagnostic_only'))

  const formal = verify(current.dir, baseline.dir)
  expectPass(formal)
  assert.equal(formal.json?.comparison, 'formal')
  assert.equal(formal.json?.equivalent, true)
  assert.equal(formal.json?.verdict, 'equivalent')

  const skippedCases = replaceCase(baseCases(), entry => entry.file === BETA && entry.name === 'beta only', 'skip')
  const skipped = writeCurrent(join(root, 'skipped-diagnostic'), root, {
    shards: [
      { index: 0, files: [ALPHA], cases: skippedCases.filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: skippedCases.filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
  })
  const skippedDiagnostic = verify(skipped.dir)
  expectPass(skippedDiagnostic)
  assert.equal(skippedDiagnostic.json?.equivalent, false)
  assert.equal(skippedDiagnostic.json?.verdict, 'diagnostic')
  assert.ok((skippedDiagnostic.json?.warnings as Array<{ code: string }>).some(warning => warning.code === 'test_skipped'))

  for (const mode of ['shard', 'concurrency'] as const) {
    const wrongModeBaseline = writeBaseline(join(root, `baseline-${mode}`), root, { mode })
    const wrongMode = verify(current.dir, wrongModeBaseline.dir)
    expectFailure(wrongMode, 'wrong_baseline_mode')
    assert.equal(wrongMode.json?.equivalent, false)
  }
  const missingModeBaseline = writeBaseline(join(root, 'baseline-no-mode'), root, {
    manifestEdit: manifest => { delete manifest.mode },
  })
  expectFailure(verify(current.dir, missingModeBaseline.dir), 'wrong_baseline_mode')
  const diagnosticBaseline = writeBaseline(join(root, 'baseline-diagnostic'), root, {
    manifestEdit: manifest => {
      manifest.acceptance = { mode: 'diagnostic', formalEquivalence: false, baselineComparison: false, note: 'diagnostic', baseline: null }
    },
  })
  expectFailure(verify(current.dir, diagnosticBaseline.dir), 'wrong_baseline_mode')
  const multiShardBaseline = writeBaseline(join(root, 'baseline-multishard'), root, { shardCount: 2 })
  expectFailure(verify(current.dir, multiShardBaseline.dir), 'wrong_baseline_mode')

  const formalWithoutBaseline = spawnSync(process.execPath, [verifyScript, '--run', current.dir, '--formal', '--json'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  })
  assert.equal(formalWithoutBaseline.status, 2)
  assert.match(formalWithoutBaseline.stderr, /--formal/)
})

test('Diagnostic runs and baseline comparisons always yield diagnostic verdicts; explicit --formal rejects non-formal runs and baselines', t => {
  const root = tempDir(t, 'verify-eligibility')
  const baseline = writeBaseline(join(root, 'baseline'), root)
  const diagnosticAcceptance = {
    mode: 'diagnostic',
    formalEquivalence: false,
    baselineComparison: false,
    note: 'diagnostic fixture',
    baseline: null,
  }

  // Diagnostic shard run + valid formal baseline, without --formal: compare only, never formal.
  const diagnostic = writeCurrent(join(root, 'diagnostic-run'), root, {
    runId: 'run-diagnostic-0003',
    manifestEdit: manifest => { manifest.acceptance = diagnosticAcceptance },
  })
  const compared = verify(diagnostic.dir, baseline.dir)
  expectPass(compared)
  assert.equal(compared.json?.comparison, 'diagnostic')
  assert.equal(compared.json?.equivalent, false)
  assert.equal(compared.json?.verdict, 'diagnostic')
  assert.equal(compared.json?.formalRequested, false)
  assert.equal(compared.json?.runFormalEligible, false)
  assert.equal(compared.json?.baselineFormalEligible, true)
  assert.ok((compared.json?.runNotFormalReasons as string[]).some(reason => reason.includes('acceptance.mode=diagnostic')))
  assert.deepEqual(compared.json?.differences, [])
  const comparedWarnings = (compared.json?.warnings as Array<{ code: string }>).map(warning => warning.code)
  assert.ok(comparedWarnings.includes('run_not_formal'))
  assert.ok(comparedWarnings.includes('diagnostic_comparison'))
  assert.ok(!comparedWarnings.includes('diagnostic_only'))

  // --formal must reject the same diagnostic run with a clear code and never claim equivalence.
  const formalRejected = verify(diagnostic.dir, baseline.dir, true)
  expectFailure(formalRejected, 'run_not_formal')
  assert.equal(formalRejected.json?.ok, false)
  assert.equal(formalRejected.json?.comparison, 'diagnostic')
  assert.equal(formalRejected.json?.equivalent, false)
  assert.equal(formalRejected.json?.verdict, 'failed')
  assert.equal(formalRejected.json?.formalRequested, true)
  assert.equal(formalRejected.json?.runFormalEligible, false)
  const humanFormal = spawnSync(process.execPath, [verifyScript, '--run', diagnostic.dir, '--baseline', baseline.dir, '--formal'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  })
  assert.equal(humanFormal.status, 1)
  assert.match(humanFormal.stdout, /Browser test report verification: failed/)
  assert.doesNotMatch(humanFormal.stdout, /equivalent passed/)
  assert.match(humanFormal.stdout, /run_not_formal/)

  // Diagnostic comparison with differences: details are listed, verdict stays diagnostic, exit 1.
  const skippedCases = replaceCase(baseCases(), entry => entry.file === BETA && entry.name === 'beta only', 'skip')
  const diagnosticDiff = buildRun(join(root, 'diagnostic-diff'), {
    runId: 'run-diagnostic-0004',
    root,
    mode: 'shard',
    shardCount: 2,
    shards: [
      { index: 0, files: [ALPHA], cases: skippedCases.filter(entry => entry.file === ALPHA), suites: baseSuites().filter(entry => entry.file === ALPHA) },
      { index: 1, files: [BETA, GAMMA], cases: skippedCases.filter(entry => entry.file !== ALPHA), suites: baseSuites().filter(entry => entry.file !== ALPHA) },
    ],
    manifestEdit: manifest => { manifest.acceptance = diagnosticAcceptance },
  })
  const diffCompared = verify(diagnosticDiff.dir, baseline.dir)
  assert.equal(diffCompared.status, 1)
  assert.equal(diffCompared.json?.ok, false)
  assert.equal(diffCompared.json?.comparison, 'diagnostic')
  assert.equal(diffCompared.json?.equivalent, false)
  assert.equal(diffCompared.json?.verdict, 'diagnostic')
  assert.deepEqual(diffCompared.json?.errors, [])
  const diffCodes = (diffCompared.json?.differences as Array<{ code: string }>).map(issue => issue.code)
  assert.ok(diffCodes.includes('new_skip'))
  assert.ok((diffCompared.json?.warnings as Array<{ code: string }>).some(warning => warning.code === 'test_skipped'))
  const diffFormal = verify(diagnosticDiff.dir, baseline.dir, true)
  expectFailure(diffFormal, 'run_not_formal')
  assert.equal(diffFormal.json?.comparison, 'diagnostic')
  assert.equal(diffFormal.json?.equivalent, false)
  assert.ok((diffFormal.json?.differences as Array<{ code: string }>).some(issue => issue.code === 'new_skip'))

  // Legacy manifest without acceptance but mode=concurrency is still non-formal.
  const concurrencyLegacy = writeCurrent(join(root, 'concurrency-legacy'), root, {
    runId: 'run-concurrency-legacy',
    mode: 'concurrency',
  })
  const concurrencyCompared = verify(concurrencyLegacy.dir, baseline.dir)
  expectPass(concurrencyCompared)
  assert.equal(concurrencyCompared.json?.comparison, 'diagnostic')
  assert.equal(concurrencyCompared.json?.equivalent, false)
  assert.equal(concurrencyCompared.json?.verdict, 'diagnostic')
  assert.equal(concurrencyCompared.json?.runFormalEligible, false)
  assert.ok((concurrencyCompared.json?.runNotFormalReasons as string[]).some(reason => reason.includes('mode=concurrency')))
  expectFailure(verify(concurrencyLegacy.dir, baseline.dir, true), 'run_not_formal')

  // acceptance.mode=formal with formalEquivalence=false is still non-formal.
  const informalAcceptance = writeCurrent(join(root, 'informal-acceptance'), root, {
    runId: 'run-informal-0006',
    manifestEdit: manifest => {
      manifest.acceptance = { mode: 'formal', formalEquivalence: false, baselineComparison: false, note: 'fixture', baseline: null }
    },
  })
  const informal = verify(informalAcceptance.dir, baseline.dir)
  expectPass(informal)
  assert.equal(informal.json?.comparison, 'diagnostic')
  assert.equal(informal.json?.equivalent, false)
  assert.equal(informal.json?.verdict, 'diagnostic')
  assert.equal(informal.json?.runFormalEligible, false)
  expectFailure(verify(informalAcceptance.dir, baseline.dir, true), 'run_not_formal')

  // Runner acceptance.qualified=false also disqualifies a run from formal eligibility.
  const unqualifiedRun = writeCurrent(join(root, 'unqualified-run'), root, {
    runId: 'run-unqualified-0007',
    manifestEdit: manifest => {
      manifest.acceptance = { mode: 'formal', formalEquivalence: true, qualified: false, baselineComparison: false, note: 'fixture', baseline: null }
    },
  })
  const unqualified = verify(unqualifiedRun.dir, baseline.dir)
  expectPass(unqualified)
  assert.equal(unqualified.json?.comparison, 'diagnostic')
  assert.equal(unqualified.json?.equivalent, false)
  assert.equal(unqualified.json?.verdict, 'diagnostic')
  assert.equal(unqualified.json?.runFormalEligible, false)
  assert.ok((unqualified.json?.runNotFormalReasons as string[]).some(reason => reason.includes('acceptance.qualified=false')))
  expectFailure(verify(unqualifiedRun.dir, baseline.dir, true), 'run_not_formal')

  // Formal run vs diagnostic/unsuitable baselines: rejected; never reported as formal equivalence.
  const formalRun = writeCurrent(join(root, 'formal-run'), root)
  const baselineDiag = verify(formalRun.dir, diagnostic.dir)
  expectFailure(baselineDiag, 'wrong_baseline_mode')
  assert.equal(baselineDiag.json?.comparison, 'diagnostic')
  assert.equal(baselineDiag.json?.equivalent, false)
  assert.equal(baselineDiag.json?.verdict, 'failed')
  assert.equal(baselineDiag.json?.runFormalEligible, true)
  assert.equal(baselineDiag.json?.baselineFormalEligible, false)
  const baselineDiagFormal = verify(formalRun.dir, diagnostic.dir, true)
  expectFailure(baselineDiagFormal, 'wrong_baseline_mode')
  assert.equal(baselineDiagFormal.json?.comparison, 'diagnostic')
  assert.equal(baselineDiagFormal.json?.equivalent, false)

  const serialDiagnosticBaseline = writeBaseline(join(root, 'baseline-serial-diagnostic'), root, {
    runId: 'run-baseline-serial-diag',
    manifestEdit: manifest => { manifest.acceptance = diagnosticAcceptance },
  })
  const serialBaselineRejected = verify(formalRun.dir, serialDiagnosticBaseline.dir)
  expectFailure(serialBaselineRejected, 'wrong_baseline_mode')
  assert.equal(serialBaselineRejected.json?.comparison, 'diagnostic')
  assert.equal(serialBaselineRejected.json?.equivalent, false)
  assert.equal(serialBaselineRejected.json?.baselineFormalEligible, false)

  const emptyAcceptanceBaseline = writeBaseline(join(root, 'baseline-empty-acceptance'), root, {
    runId: 'run-baseline-empty-acceptance',
    manifestEdit: manifest => { manifest.acceptance = {} },
  })
  expectFailure(verify(formalRun.dir, emptyAcceptanceBaseline.dir), 'wrong_baseline_mode')

  const unqualifiedBaseline = writeBaseline(join(root, 'baseline-unqualified'), root, {
    runId: 'run-baseline-unqualified',
    manifestEdit: manifest => {
      manifest.acceptance = { mode: 'formal', formalEquivalence: true, qualified: false, baselineComparison: false, note: 'fixture', baseline: null }
    },
  })
  const unqualifiedBaselineResult = verify(formalRun.dir, unqualifiedBaseline.dir)
  expectFailure(unqualifiedBaselineResult, 'wrong_baseline_mode')
  assert.equal(unqualifiedBaselineResult.json?.comparison, 'diagnostic')
  assert.equal(unqualifiedBaselineResult.json?.equivalent, false)
  assert.equal(unqualifiedBaselineResult.json?.baselineFormalEligible, false)

  // A tampered acceptance record that claims formal mode/formalEquivalence but lacks qualification markers is rejected.
  const nonBooleanQualifiedBaseline = writeBaseline(join(root, 'baseline-nonboolean-qualified'), root, {
    runId: 'run-baseline-nonboolean-qualified',
    manifestEdit: manifest => {
      manifest.acceptance = { mode: 'formal', formalEquivalence: true, qualified: 'yes', baselineComparison: false, note: 'fixture', baseline: null }
    },
  })
  expectFailure(verify(formalRun.dir, nonBooleanQualifiedBaseline.dir), 'wrong_baseline_mode')

  // Diagnostic vs diagnostic baseline: baseline has no formal qualification, so rejected as baseline.
  const diagnostic2 = writeCurrent(join(root, 'diagnostic-run-2'), root, {
    runId: 'run-diagnostic-0005',
    manifestEdit: manifest => { manifest.acceptance = diagnosticAcceptance },
  })
  const diagVsDiag = verify(diagnostic2.dir, diagnostic.dir)
  expectFailure(diagVsDiag, 'wrong_baseline_mode')
  assert.equal(diagVsDiag.json?.comparison, 'diagnostic')
  assert.equal(diagVsDiag.json?.equivalent, false)
  assert.equal(diagVsDiag.json?.verdict, 'failed')
  assert.equal(diagVsDiag.json?.baselineFormalEligible, false)

  // Formal run + valid formal baseline + explicit --formal remains equivalent and exits 0.
  const formalCli = spawnSync(process.execPath, [verifyScript, '--run', formalRun.dir, '--baseline', baseline.dir, '--formal', '--json'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  })
  assert.equal(formalCli.status, 0, formalCli.stdout)
  const formalJson = JSON.parse(formalCli.stdout) as Record<string, any>
  assert.equal(formalJson.ok, true)
  assert.equal(formalJson.equivalent, true)
  assert.equal(formalJson.comparison, 'formal')
  assert.equal(formalJson.verdict, 'equivalent')
  assert.equal(formalJson.formalRequested, true)
  assert.equal(formalJson.runFormalEligible, true)
  assert.equal(formalJson.baselineFormalEligible, true)
  assert.deepEqual(formalJson.differences, [])
})

test('Actual reporter output is field-compatible with the verifier (including run_summary, root, and environment)', t => {
  const rootDir = tempDir(t, 'real-reporter')
  const runDir = join(rootDir, 'run')
  mkdirSync(join(rootDir, 'tests', 'browser'), { recursive: true })
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  mkdirSync(join(runDir, 'logs'), { recursive: true })
  const specRel = 'tests/browser/real.spec.ts'
  writeFileSync(join(rootDir, specRel), `
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
test('real pass', () => { assert.equal(1, 1) })
describe('real suite', () => {
  test('nested pass', () => {})
})
`, 'utf8')
  const reportPath = join(runDir, 'reports', 'shard-0.jsonl')
  const env = reporterEnv({
    OCTODAY_TEST_RUN_ID: 'real-run-1',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_MODE: 'serial',
    OCTODAY_TEST_ROOT: rootDir,
    OCTODAY_TEST_PRODUCT_DIGEST: 'real-product-digest',
  })
  const run = spawnSync(process.execPath, [
    '--test',
    '--test-concurrency=1',
    `--test-reporter=${pathToFileURL(reporterPath).href}`,
    `--test-reporter-destination=${reportPath}`,
    specRel,
  ], { cwd: rootDir, env, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  assert.equal(run.status, 0, `reporter run failed: ${run.stderr}`)
  const fileHash = createHash('sha256').update(readFileSync(join(rootDir, specRel))).digest('hex')
  const fileSetSha256 = createHash('sha256').update(`${specRel}:${fileHash}`).digest('hex')
  const startedAt = '2026-12-30T10:00:00.000Z'
  const manifest = {
    schemaVersion: 1,
    kind: 'octoday-browser-test-manifest',
    runId: 'real-run-1',
    root: rootDir,
    productDigest: 'real-product-digest',
    mode: 'serial',
    status: 'passed',
    exitCode: 0,
    complete: true,
    startedAt,
    finishedAt: startedAt,
    wallMs: 1000,
    durationMs: 1000,
    concurrency: 1,
    shardCount: 1,
    strategy: null,
    maxParallel: 1,
    files: [specRel],
    fileHashes: { [specRel]: fileHash },
    fileSizes: { [specRel]: 100 },
    fileSetSha256,
    durationsSource: null,
    unknownDurationFiles: [],
    fileDurations: {},
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      productDigest: 'real-product-digest',
    },
    shards: [{
      index: 0,
      total: 1,
      files: [specRel],
      status: 'passed',
      exitCode: 0,
      signal: null,
      reportFile: reportPath,
      cleanupOk: true,
      cleanup: { ok: true, errors: [] },
    }],
    verify: null,
    cleanups: [{ name: 'subprocesses', ok: true, blocking: true, detail: '0 active' }],
    cleanup: { ok: true, errors: [], checkedAt: startedAt },
    interruptedBy: null,
    errors: [],
  }
  writeFileSync(join(runDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  const result = verify(runDir)
  expectPass(result)
  assert.equal(result.json?.run.counts.cases, 2)
  assert.equal(result.json?.run.counts.suites, 1)
  const records = readFileSync(reportPath, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0).map(line => JSON.parse(line) as Record<string, any>)
  assert.ok(records.some(record => record.type === 'run_summary'))
})
