import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync,
} from 'node:fs'
import { arch as osArch, cpus, platform as osPlatform, release as osRelease, type as osType } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  captureSourceInputs, hashDirectory, sha256File,
} from '../scripts/browser-tests-core.ts'
import { createSelectionRecord } from '../scripts/browser-test-report-shared.ts'
import {
  createFixture, defaultSpec, readManifest, runRunner, runVerify,
} from './browser-test-v02-fixture.ts'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const driverPath = join(repoRoot, 'scripts', 'rerun-browser-failures.ts')
const V01_RUN_DIR = join(repoRoot, 'verification', 'v01', 'raw', 'browser-serial', 'run')

const ALPHA = 'tests/browser/alpha.spec.ts'
const BETA = 'tests/browser/beta.spec.ts'
const GAMMA = 'tests/browser/gamma.spec.ts'
const DELTA = 'tests/browser/delta.spec.ts'

type CaseOutcome = 'pass' | 'fail' | 'skip' | 'todo' | 'timeout' | 'cancelled'

interface ReportSpec {
  file: string
  cases?: Array<{ name?: string; outcome: CaseOutcome }>
  start?: boolean
  complete?: boolean
  summary?: boolean
  exitCode?: number
  signal?: string | null
  classificationKind?: string
  fileOutcome?: 'pass' | 'fail'
}

interface ReportOptions {
  omitRunComplete?: boolean
  runSuccess?: boolean
  runCompleteSuccess?: boolean
  runCompleteComplete?: boolean
  extraRunCompleteState?: Record<string, unknown>
}

function buildReport(specs: ReportSpec[], options: ReportOptions = {}): string {
  const records: Array<Record<string, unknown>> = []
  const counts = { cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 }
  const startedFiles: string[] = []
  const completedFiles: string[] = []
  const summarizedFiles: string[] = []
  const filesMissingComplete: string[] = []
  const filesMissingSummary: string[] = []
  const filesCompleteWithoutSummary: string[] = []
  const filesTimedOut: string[] = []
  const filesCancelled: string[] = []
  const filesFailed: Array<Record<string, unknown>> = []
  const fileLastEvents: Record<string, { type: string; at: string }> = {}
  let anyBad = false
  let anySoft = false
  const now = '2026-12-31T00:00:00.000Z'
  records.push({ schemaVersion: 1, type: 'run_start', runId: 'synthetic-run', startedAt: now })
  for (const spec of specs) {
    const cases = spec.cases ?? [{ outcome: 'pass' as CaseOutcome }]
    const caseOutcomes = cases.map(entry => entry.outcome)
    const caseBad = caseOutcomes.some(outcome => outcome === 'fail' || outcome === 'timeout' || outcome === 'cancelled')
    const caseSoft = caseOutcomes.some(outcome => outcome === 'skip' || outcome === 'todo')
    if (caseBad) anyBad = true
    if (caseSoft) anySoft = true
    const fileOutcome = spec.fileOutcome ?? (caseBad ? 'fail' : 'pass')
    if (fileOutcome === 'fail') anyBad = true
    if (spec.start !== false) {
      records.push({ schemaVersion: 1, type: 'file_start', file: spec.file, startedAt: now })
      startedFiles.push(spec.file)
    }
    for (const [index, entry] of cases.entries()) {
      const name = entry.name ?? `case ${index + 1}`
      const outcome = entry.outcome
      counts.cases++
      if (outcome === 'pass') counts.passed++
      else if (outcome === 'fail') counts.failed++
      else if (outcome === 'skip') counts.skipped++
      else if (outcome === 'todo') counts.todo++
      else if (outcome === 'cancelled') counts.cancelled++
      else if (outcome === 'timeout') counts.timedOut++
      const passed = outcome === 'pass'
      records.push({
        schemaVersion: 1, type: 'case', kind: 'test', file: spec.file, name, fullName: name,
        path: [name], line: index + 1, column: 1, occurrence: 1, outcome, passed,
      })
    }
    const summaryPresent = spec.summary !== false
    if (summaryPresent) {
      records.push({
        schemaVersion: 1, type: 'file_summary', file: spec.file,
        success: fileOutcome === 'pass' && !caseBad,
        counts: { cases: cases.length, passed: caseOutcomes.filter(o => o === 'pass').length, failed: caseOutcomes.filter(o => o === 'fail').length },
      })
      summarizedFiles.push(spec.file)
    }
    const completePresent = spec.complete !== false
    if (completePresent) {
      const exitCode = spec.exitCode ?? (fileOutcome === 'fail' ? 1 : 0)
      const signal = spec.signal ?? null
      const classificationKind = spec.classificationKind ?? (
        fileOutcome === 'fail'
          ? caseOutcomes.includes('timeout') ? 'timeout'
            : caseOutcomes.includes('cancelled') ? 'cancelled' : 'subtests_failed'
          : 'pass'
      )
      records.push({
        schemaVersion: 1, type: 'file_complete', kind: 'file', file: spec.file, outcome: fileOutcome,
        passed: fileOutcome === 'pass' && !caseBad, exitCode, signal, durationMs: 10,
        classification: { kind: classificationKind, basis: 'observed_event_fields' },
        error: fileOutcome === 'fail' || signal ? { name: 'Error', message: 'test failed', exitCode, signal } : undefined,
      })
      completedFiles.push(spec.file)
      fileLastEvents[spec.file] = { type: 'file_complete', at: now }
      if (!summaryPresent) filesCompleteWithoutSummary.push(spec.file)
      if (fileOutcome === 'fail' || exitCode !== 0 || signal !== null) {
        filesFailed.push({
          file: spec.file, outcome: fileOutcome, passed: fileOutcome === 'pass' && !caseBad,
          exitCode, signal, classification: { kind: classificationKind, basis: 'observed_event_fields' },
          observed: { passed: fileOutcome === 'pass' && !caseBad, exitCode, signal },
        })
      }
      if (classificationKind === 'timeout') filesTimedOut.push(spec.file)
      if (classificationKind === 'cancelled') filesCancelled.push(spec.file)
    } else {
      filesMissingComplete.push(spec.file)
    }
    if (completePresent && !summaryPresent) filesMissingSummary.push(spec.file)
    if (spec.start === false && completePresent) filesMissingComplete.push(spec.file)
  }
  const runSuccess = options.runSuccess ?? !(anyBad || anySoft)
  if (!options.omitRunComplete) {
    records.push({ schemaVersion: 1, type: 'run_summary', success: runSuccess, counts: { ...counts, files: completedFiles.length, suites: 0 } })
    records.push({
      schemaVersion: 1, type: 'run_complete',
      complete: options.runCompleteComplete ?? true,
      success: options.runCompleteSuccess ?? runSuccess,
      files: completedFiles,
      counts: { files: completedFiles.length, suites: 0, ...counts },
      warnings: [],
      state: {
        runSummarySeen: true,
        interrupted: false,
        lastSourceEvent: { type: 'test:summary', at: now },
        lastEmittedRecord: { type: 'run_complete', at: now },
        filesStarted: startedFiles,
        filesCompleted: completedFiles,
        filesSummaryRecorded: summarizedFiles,
        filesMissingComplete,
        filesMissingSummary,
        filesCompleteWithoutSummary,
        filesFailed,
        filesTimedOut,
        filesCancelled,
        fileLastEvents,
        ...(options.extraRunCompleteState ?? {}),
      },
    })
  }
  return `${records.map(record => JSON.stringify(record)).join('\n')}\n`
}

interface SyntheticShard {
  index?: number
  files: string[]
  report?: string
  reportFile?: string | null
  status?: string
  exitCode?: number | null
  signal?: string | null
  cleanupOk?: boolean | null
  cleanup?: { ok: boolean; errors: string[] } | null
  diagnostics?: Record<string, unknown> | null
  error?: string | null
  command?: string[]
}

interface SyntheticRunInput {
  runDir: string
  root: string
  files: string[]
  shards: SyntheticShard[]
  schemaVersion?: number
  omitSelection?: boolean
  status?: string
  exitCode?: number
  complete?: boolean
  selection?: unknown
  environment?: Record<string, unknown> | null
  fileHashes?: Record<string, string>
  cleanups?: Array<Record<string, unknown>>
  cleanup?: Record<string, unknown> | null
  verify?: Record<string, unknown> | null
  errors?: string[]
  interruptedBy?: string | null
  runId?: string
  mode?: string
  rootInManifest?: string
  manifestRaw?: string
}

function manifestFor(input: SyntheticRunInput): Record<string, unknown> {
  const files = [...input.files].sort()
  const fileHashes: Record<string, string> = {}
  for (const file of files) {
    const full = join(input.root, file)
    if (existsSync(full)) fileHashes[file] = sha256File(full).sha256
    else fileHashes[file] = `missing-${file}`
  }
  const manifest: Record<string, unknown> = {
    schemaVersion: input.schemaVersion ?? 1,
    kind: 'octoday-browser-test-manifest',
    runId: input.runId ?? '20261231T085026Z-1234abcd',
    root: input.rootInManifest ?? input.root,
    productDigest: 'synthetic-product',
    mode: input.mode ?? 'serial',
    status: input.status ?? 'failed',
    exitCode: input.exitCode ?? 1,
    complete: input.complete ?? true,
    ...(input.omitSelection
      ? {}
      : {
        selection: input.selection === undefined
          ? createSelectionRecord({ source: 'full', discoveredFiles: files, selectedFiles: files })
          : input.selection,
      }),
    startedAt: '2026-12-31T00:00:00.000Z',
    finishedAt: '2026-12-31T00:01:00.000Z',
    wallMs: 60_000,
    durationMs: 60_000,
    concurrency: 1,
    shardCount: input.shards.length,
    strategy: null,
    maxParallel: 1,
    serialGroups: [],
    serialGroupsSource: null,
    files,
    fileHashes: input.fileHashes ?? fileHashes,
    fileSizes: Object.fromEntries(files.map(file => [file, existsSync(join(input.root, file)) ? statSync(join(input.root, file)).size : 0])),
    fileSetSha256: 'synthetic-file-set',
    durationsSource: null,
    unknownDurationFiles: [],
    fileDurations: {},
    acceptance: {
      mode: 'formal', formalEquivalence: false, qualified: false, baselineComparison: false,
      note: 'synthetic run', baseline: null, warnings: [],
    },
    durations: null,
    environment: input.environment ?? {},
    shards: input.shards.map((shard, order) => ({
      index: shard.index ?? order,
      total: input.shards.length,
      files: [...shard.files].sort(),
      plannedLoadMs: 0,
      status: shard.status ?? ((input.status ?? 'failed') === 'passed' ? 'passed' : 'failed'),
      exitCode: shard.exitCode === undefined ? (input.exitCode ?? 1) : shard.exitCode,
      signal: shard.signal ?? null,
      durationMs: 1000,
      startedAt: '2026-12-31T00:00:00.000Z',
      finishedAt: '2026-12-31T00:00:01.000Z',
      reportFile: shard.reportFile === undefined ? join(input.runDir, 'reports', `shard-${shard.index ?? order}.jsonl`) : shard.reportFile,
      durationsFile: join(input.runDir, 'reports', `shard-${shard.index ?? order}.durations.jsonl`),
      stdoutFile: join(input.runDir, 'logs', `shard-${shard.index ?? order}.stdout.log`),
      stderrFile: join(input.runDir, 'logs', `shard-${shard.index ?? order}.stderr.log`),
      notificationLogFile: join(input.runDir, 'logs', `shard-${shard.index ?? order}.notifications.jsonl`),
      command: shard.command ?? ['synthetic-runner'],
      cleanupOk: shard.cleanupOk === undefined ? true : shard.cleanupOk,
      cleanup: shard.cleanup === undefined ? { ok: true, errors: [] } : shard.cleanup,
      error: shard.error ?? null,
      diagnostics: shard.diagnostics ?? null,
    })),
    verify: input.verify ?? { ran: true, skipped: false, passed: true, exitCode: 0, script: 'verify', baseline: null, command: ['synthetic-verify'], logFile: null, error: null },
    cleanups: input.cleanups ?? [],
    cleanup: input.cleanup ?? { ok: true, errors: [], checkedAt: '2026-12-31T00:01:00.000Z' },
    interruptedBy: input.interruptedBy ?? null,
    errors: input.errors ?? [],
  }
  return manifest
}

function writeSyntheticRun(input: SyntheticRunInput): { runDir: string; manifestPath: string } {
  mkdirSync(join(input.runDir, 'reports'), { recursive: true })
  mkdirSync(join(input.runDir, 'logs'), { recursive: true })
  for (const [order, shard] of input.shards.entries()) {
    if (shard.report === undefined) continue
    const reportPath = shard.reportFile && !shard.reportFile.startsWith('..')
      ? shard.reportFile
      : join(input.runDir, 'reports', `shard-${shard.index ?? order}.jsonl`)
    if (relative(input.runDir, reportPath).startsWith('..')) continue
    writeFileSync(reportPath, shard.report, 'utf8')
  }
  const manifestPath = join(input.runDir, 'manifest.json')
  if (input.manifestRaw !== undefined) {
    writeFileSync(manifestPath, input.manifestRaw, 'utf8')
  } else {
    writeFileSync(manifestPath, `${JSON.stringify(manifestFor(input), null, 2)}\n`, 'utf8')
  }
  return { runDir: input.runDir, manifestPath }
}

function runRerun(cwd: string, args: string[], timeout = 120_000) {
  return spawnSync(process.execPath, [driverPath, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...process.env },
  })
}

function parsePlan(stdout: string): Record<string, any> {
  try { return JSON.parse(stdout) as Record<string, any> } catch (error) {
    throw new Error(`Unable to parse rerun plan JSON: ${(error as Error).message}\n${stdout}`)
  }
}

function hashTree(dir: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        result[relative(dir, full).split(sep).join('/')] = createHash('sha256').update(readFileSync(full)).digest('hex')
      }
    }
  }
  walk(dir)
  return result
}

function failingSpec(): string {
  return [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    "test('fails one', () => { assert.equal(1, 2) })",
    '',
  ].join('\n')
}

function syntheticRoot(t: TestContext, specs: Record<string, string> = {
  'alpha.spec.ts': defaultSpec('alpha'),
  'beta.spec.ts': defaultSpec('beta'),
}) {
  return createFixture(t, specs)
}

function currentEnvironment(root: string): Record<string, unknown> {
  const dist = hashDirectory(root, 'dist')
  const packageJsonPath = join(root, 'package.json')
  const lockPath = join(root, 'pnpm-lock.yaml')
  return {
    node: process.version,
    sourceInputs: captureSourceInputs(root),
    nodeRuntime: {
      platform: process.platform,
      arch: process.arch,
      modules: process.versions.modules,
      v8: process.versions.v8,
    },
    platform: process.platform,
    arch: process.arch,
    pnpm: '12.5.1',
    playwrightCore: null,
    productDigest: 'synthetic-product',
    depsHash: 'synthetic-deps',
    commit: 'abc123',
    browser: { name: 'chrome', path: join(root, 'no-such-browser.exe'), exists: false, version: null, source: 'synthetic' },
    browserVersion: null,
    os: {
      platform: osPlatform(),
      type: osType(),
      release: osRelease(),
      arch: osArch(),
      cpuCount: cpus().length,
    },
    package: {
      packageJsonSha256: existsSync(packageJsonPath) ? sha256File(packageJsonPath).sha256 : null,
      pnpmLockSha256: existsSync(lockPath) ? sha256File(lockPath).sha256 : null,
    },
    dist: dist.exists ? dist : null,
    git: { available: true, head: 'abc123', branch: 'main', dirty: false },
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('V01 real raw run selects only approval-position.spec.ts and leaves raw evidence untouched', () => {
  const before = hashTree(V01_RUN_DIR)
  const result = runRerun(repoRoot, ['--run', V01_RUN_DIR, '--dry-run', '--json'])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const plan = parsePlan(result.stdout)
  assert.equal(plan.selection.safe, true, JSON.stringify(plan.selection.safeSelectionIssues))
  assert.deepEqual(plan.selection.selectedFiles, ['tests/browser/approval-position.spec.ts'])
  assert.deepEqual(plan.selection.missingSelectedFiles, [])
  const reasons = plan.selection.reasons['tests/browser/approval-position.spec.ts'] as Array<{ category: string }>
  assert.ok(reasons.some(reason => reason.category === 'assertion_failure'))
  assert.ok(reasons.some(reason => reason.category === 'file_failure'))
  assert.equal(plan.skipTodo.length, 0)
  assert.equal(plan.infrastructureFailures.length, 0)
  assert.equal(plan.uncertainShards.length, 0)
  assert.equal(plan.rerunNeeded, true)
  assert.equal(plan.runnerInvocation.invocation, 'dry-run')
  assert.equal(plan.execution, null)
  // Explicit input changes: source inputs, selected file hash, dist, root.
  const fields = plan.inputComparison.changes.map((change: { field: string }) => change.field)
  assert.ok(fields.includes('environment.sourceInputs.digest'))
  assert.ok(fields.includes('environment.sourceInputs.directories.tests/browser'))
  assert.ok(fields.includes('fileHashes.tests/browser/approval-position.spec.ts'))
  assert.ok(fields.includes('environment.dist'))
  assert.equal(plan.inputComparison.sameInputs, false)
  assert.equal(plan.inputComparison.fullyVerified, false)
  // A manifest report path that resolves outside a relocated run directory is ignored
  // and the canonical in-run report is read; when raw evidence already points inside
  // the validated run directory it is read as the manifest report source.
  const v01Manifest = JSON.parse(readFileSync(join(V01_RUN_DIR, 'manifest.json'), 'utf8')) as Record<string, any>
  const rawReportFile = v01Manifest.shards?.[0]?.reportFile
  const rawReportInside = typeof rawReportFile === 'string'
    && resolve(rawReportFile) !== resolve(V01_RUN_DIR)
    && resolve(rawReportFile).startsWith(`${resolve(V01_RUN_DIR)}${sep}`)
  assert.equal(plan.shards[0].reportSource, rawReportInside ? 'manifest' : 'canonical')
  assert.equal(plan.shards[0].reportTrustworthy, true)
  assert.equal(plan.shards[0].unsafeReportPathIgnored, !rawReportInside)
  // No modifications to the raw evidence.
  assert.deepEqual(hashTree(V01_RUN_DIR), before)
})

test('synthetic failed assertion selects the failing file with attribution', async t => {
  const root = await syntheticRoot(t)
  const runDir = join(root, 'run-fail')
  const report = buildReport([{ file: ALPHA, cases: [{ name: 'alpha fails', outcome: 'fail' }] }, { file: BETA }])
  writeSyntheticRun({ runDir, root, files: [ALPHA, BETA], shards: [{ files: [ALPHA, BETA], report }] })
  const before = hashTree(runDir)
  const result = runRerun(root, ['--root', root, '--run', runDir, '--dry-run', '--json'])
  assert.equal(result.status, 0, `${result.stderr}`)
  const plan = parsePlan(result.stdout)
  assert.deepEqual(plan.selection.selectedFiles, [ALPHA])
  const categories = (plan.selection.reasons[ALPHA] as Array<{ category: string }>).map(reason => reason.category)
  assert.ok(categories.includes('assertion_failure'))
  assert.ok(categories.includes('file_failure'))
  assert.deepEqual(hashTree(runDir), before)
})

test('timeout and cancellation are selected; skip and TODO are reported separately and not selected alone', async t => {
  const root = await syntheticRoot(t, {
    'alpha.spec.ts': defaultSpec('alpha'),
    'beta.spec.ts': defaultSpec('beta'),
    'gamma.spec.ts': defaultSpec('gamma'),
    'delta.spec.ts': defaultSpec('delta'),
  })
  const runDir = join(root, 'run-timeouts')
  const report = buildReport([
    { file: ALPHA, cases: [{ name: 'slow', outcome: 'timeout' }] },
    { file: BETA, cases: [{ name: 'cancel', outcome: 'cancelled' }] },
    { file: GAMMA, cases: [{ name: 'skipped', outcome: 'skip' }] },
    { file: DELTA, cases: [{ name: 'todo', outcome: 'todo' }] },
  ], { runSuccess: false })
  writeSyntheticRun({ runDir, root, files: [ALPHA, BETA, GAMMA, DELTA], shards: [{ files: [ALPHA, BETA, GAMMA, DELTA], report }] })
  const result = runRerun(root, ['--root', root, '--run', runDir, '--dry-run', '--json'])
  assert.equal(result.status, 0, `${result.stderr}`)
  const plan = parsePlan(result.stdout)
  assert.deepEqual(plan.selection.selectedFiles, [ALPHA, BETA])
  const alphaCategories = (plan.selection.reasons[ALPHA] as Array<{ category: string }>).map(reason => reason.category)
  const betaCategories = (plan.selection.reasons[BETA] as Array<{ category: string }>).map(reason => reason.category)
  assert.ok(alphaCategories.includes('timeout'))
  assert.ok(betaCategories.includes('cancelled'))
  assert.equal(plan.selection.reasons[GAMMA], undefined)
  assert.equal(plan.selection.reasons[DELTA], undefined)
  const skipTodo = plan.skipTodo as Array<{ file: string; outcome: string }>
  assert.deepEqual(skipTodo.map(entry => [entry.file, entry.outcome]), [[DELTA, 'todo'], [GAMMA, 'skip']])

  // Skip/TODO-only run: no rerun target, no runner launch, explained separately.
  const skipOnlyDir = join(root, 'run-skip-only')
  const skipOnlyReport = buildReport([
    { file: ALPHA, cases: [{ name: 'skipped', outcome: 'skip' }] },
    { file: BETA },
  ], { runSuccess: false })
  writeSyntheticRun({ runDir: skipOnlyDir, root, files: [ALPHA, BETA], shards: [{ files: [ALPHA, BETA], report: skipOnlyReport }] })
  const outDir = join(root, 'should-not-exist-skip')
  const textResult = runRerun(root, ['--root', root, '--run', skipOnlyDir, '--out', outDir, '--json'])
  assert.equal(textResult.status, 0, `${textResult.stderr}`)
  const skipPlan = parsePlan(textResult.stdout)
  assert.deepEqual(skipPlan.selection.selectedFiles, [])
  assert.equal(skipPlan.noRerunNeeded, true)
  assert.equal(skipPlan.execution, null)
  assert.equal(skipPlan.skipTodo.length, 1)
  assert.equal(existsSync(outDir), false)
})

test('crash without file_summary and assigned-but-not-started files are selected', async t => {
  const root = await syntheticRoot(t)
  // Crash without summary: file_complete present, file_summary absent.
  const crashRun = join(root, 'run-crash')
  const crashReport = buildReport([
    {
      file: ALPHA,
      cases: [{ name: 'crash', outcome: 'fail' }],
      summary: false,
      exitCode: 7,
      classificationKind: 'process_exit_nonzero',
    },
    { file: BETA },
  ], { runSuccess: false })
  writeSyntheticRun({ runDir: crashRun, root, files: [ALPHA, BETA], shards: [{ files: [ALPHA, BETA], report: crashReport }] })
  const crashResult = runRerun(root, ['--root', root, '--run', crashRun, '--dry-run', '--json'])
  assert.equal(crashResult.status, 0, `${crashResult.stderr}`)
  const crashPlan = parsePlan(crashResult.stdout)
  assert.deepEqual(crashPlan.selection.selectedFiles, [ALPHA])
  const crashCategories = (crashPlan.selection.reasons[ALPHA] as Array<{ category: string }>).map(reason => reason.category)
  assert.ok(crashCategories.includes('crash'), JSON.stringify(crashCategories))
  assert.ok(crashCategories.includes('missing_summary'), JSON.stringify(crashCategories))

  // Assigned-but-not-started: report has no events at all for BETA.
  const notStartedRun = join(root, 'run-not-started')
  const notStartedReport = buildReport([{ file: ALPHA }])
  writeSyntheticRun({
    runDir: notStartedRun,
    root,
    files: [ALPHA, BETA],
    shards: [{ files: [ALPHA, BETA], report: notStartedReport }],
  })
  const notStartedResult = runRerun(root, ['--root', root, '--run', notStartedRun, '--dry-run', '--json'])
  assert.equal(notStartedResult.status, 0, `${notStartedResult.stderr}`)
  const notStartedPlan = parsePlan(notStartedResult.stdout)
  assert.deepEqual(notStartedPlan.selection.selectedFiles, [BETA])
  const betaCategories = (notStartedPlan.selection.reasons[BETA] as Array<{ category: string }>).map(reason => reason.category)
  assert.ok(betaCategories.includes('not_started'), JSON.stringify(betaCategories))
})

test('truncated, corrupt, missing, and unsafe-outside reports conservatively select the uncertain shard', async t => {
  const root = await syntheticRoot(t)
  const cases: Array<{ name: string; report?: string; reportFile?: string | null; diagnostics?: Record<string, unknown> | null }> = [
    {
      name: 'truncated',
      report: buildReport([{ file: ALPHA }, { file: BETA }], { omitRunComplete: true }),
    },
    {
      name: 'corrupt-lines',
      report: `${buildReport([{ file: ALPHA }, { file: BETA }]).trimEnd()}\n{"type":"broken`,
    },
    {
      name: 'missing',
      report: undefined,
    },
    {
      name: 'diagnostics-truncated',
      report: buildReport([{ file: ALPHA }, { file: BETA }]),
      diagnostics: {
        reportReadable: true, reportTruncated: true, malformedLines: 0,
        runStartSeen: true, runCompleteSeen: true, runCompleteComplete: true, runCompleteSuccess: true,
      },
    },
  ]
  for (const entry of cases) {
    const runDir = join(root, `run-${entry.name}`)
    writeSyntheticRun({
      runDir,
      root,
      files: [ALPHA, BETA],
      shards: [{
        files: [ALPHA, BETA],
        report: entry.report,
        diagnostics: entry.diagnostics ?? null,
      }],
    })
    const result = runRerun(root, ['--root', root, '--run', runDir, '--dry-run', '--json'])
    assert.equal(result.status, 0, `${entry.name}: ${result.stderr}`)
    const plan = parsePlan(result.stdout)
    assert.deepEqual(plan.selection.selectedFiles, [ALPHA, BETA], entry.name)
    assert.ok(plan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'corrupt_report'), entry.name)
    assert.ok(plan.uncertainShards.length >= 1, entry.name)
    assert.equal(plan.shards[0].reportTrustworthy, false, entry.name)
  }

  // A report path outside the run directory is ignored; the outside pass report is never read.
  const unsafeRun = join(root, 'run-unsafe-report')
  const outsideReport = join(root, 'outside-evil.jsonl')
  writeFileSync(outsideReport, buildReport([{ file: ALPHA }, { file: BETA }]), 'utf8')
  const outsideBefore = readFileSync(outsideReport)
  writeSyntheticRun({
    runDir: unsafeRun,
    root,
    files: [ALPHA, BETA],
    shards: [{ files: [ALPHA, BETA], report: undefined, reportFile: outsideReport }],
  })
  const unsafeResult = runRerun(root, ['--root', root, '--run', unsafeRun, '--dry-run', '--json'])
  assert.equal(unsafeResult.status, 0, `${unsafeResult.stderr}`)
  const unsafePlan = parsePlan(unsafeResult.stdout)
  assert.deepEqual(unsafePlan.selection.selectedFiles, [ALPHA, BETA])
  assert.equal(unsafePlan.shards[0].unsafeReportPathIgnored, true)
  assert.equal(unsafePlan.shards[0].reportTrustworthy, false)
  assert.ok(unsafePlan.shards[0].reportFile.startsWith(join(unsafeRun, 'reports')))
  assert.deepEqual(readFileSync(outsideReport), outsideBefore)
})

test('shard aborts and cleanup/infrastructure failures select conservatively and are explained separately', async t => {
  const root = await syntheticRoot(t)
  // Shard abort with an otherwise passing report.
  const abortRun = join(root, 'run-abort')
  writeSyntheticRun({
    runDir: abortRun,
    root,
    files: [ALPHA, BETA],
    status: 'timed-out',
    exitCode: 124,
    shards: [{
      files: [ALPHA, BETA],
      report: buildReport([{ file: ALPHA }, { file: BETA }]),
      status: 'timed-out',
      exitCode: null,
      signal: null,
    }],
  })
  const abortResult = runRerun(root, ['--root', root, '--run', abortRun, '--dry-run', '--json'])
  assert.equal(abortResult.status, 0, `${abortResult.stderr}`)
  const abortPlan = parsePlan(abortResult.stdout)
  assert.deepEqual(abortPlan.selection.selectedFiles, [ALPHA, BETA])
  assert.ok(abortPlan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'shard_abort'))
  assert.ok(abortPlan.uncertainShards.length >= 1)

  // Shard cleanup failure with a passing report.
  const cleanupRun = join(root, 'run-cleanup')
  writeSyntheticRun({
    runDir: cleanupRun,
    root,
    files: [ALPHA],
    status: 'failed',
    exitCode: 1,
    shards: [{
      files: [ALPHA],
      report: buildReport([{ file: ALPHA }]),
      cleanupOk: false,
      cleanup: { ok: false, errors: ['leftover temp dir'] },
      diagnostics: {
        reportReadable: true, reportTruncated: false, malformedLines: 0,
        runStartSeen: true, runCompleteSeen: true, runCompleteComplete: true, runCompleteSuccess: true,
        resourceCleanup: { errors: [{ path: 'owned-resource', error: 'locked' }], skipped: [] },
      },
    }],
    cleanups: [{ name: 'shard-0:resources', ok: false, blocking: true, detail: 'skipped owned-resource' }],
    cleanup: { ok: false, errors: ['shard-0:resources: skipped owned-resource'], checkedAt: '2026-12-31T00:01:00.000Z' },
  })
  const cleanupResult = runRerun(root, ['--root', root, '--run', cleanupRun, '--dry-run', '--json'])
  assert.equal(cleanupResult.status, 0, `${cleanupResult.stderr}`)
  const cleanupPlan = parsePlan(cleanupResult.stdout)
  assert.deepEqual(cleanupPlan.selection.selectedFiles, [ALPHA])
  assert.ok(cleanupPlan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'cleanup_failure'))
  assert.ok(cleanupPlan.infrastructureFailures.length >= 2)
  assert.ok(cleanupPlan.infrastructureFailures.every((entry: { scope: string }) => entry.scope === 'shard'))

  // Run-level infrastructure-only cleanup failure.
  const runCleanupRun = join(root, 'run-cleanup-runlevel')
  writeSyntheticRun({
    runDir: runCleanupRun,
    root,
    files: [ALPHA, BETA],
    status: 'failed',
    exitCode: 1,
    shards: [{ files: [ALPHA, BETA], report: buildReport([{ file: ALPHA }, { file: BETA }]) }],
    cleanups: [{ name: 'subprocesses', ok: false, blocking: true, detail: '1 active child process' }],
    cleanup: { ok: false, errors: ['subprocesses: 1 active child process'], checkedAt: '2026-12-31T00:01:00.000Z' },
  })
  const runCleanupResult = runRerun(root, ['--root', root, '--run', runCleanupRun, '--dry-run', '--json'])
  assert.equal(runCleanupResult.status, 0, `${runCleanupResult.stderr}`)
  const runCleanupPlan = parsePlan(runCleanupResult.stdout)
  assert.deepEqual(runCleanupPlan.selection.selectedFiles, [ALPHA, BETA])
  assert.ok(runCleanupPlan.infrastructureFailures.some((entry: { scope: string }) => entry.scope === 'run'))
  assert.ok(runCleanupPlan.selection.reasons[BETA].some((reason: { category: string }) => reason.category === 'cleanup_failure'))
})

test('malformed and unsafe manifests are rejected safely without launching the runner', async t => {
  const root = await syntheticRoot(t)

  const badJsonRun = join(root, 'run-bad-json')
  writeSyntheticRun({ runDir: badJsonRun, root, files: [ALPHA], shards: [{ files: [ALPHA] }], manifestRaw: '{ not json' })
  const badJson = runRerun(root, ['--root', root, '--run', badJsonRun, '--dry-run'])
  assert.equal(badJson.status, 2)
  assert.match(badJson.stderr, /malformed JSON/)
  assert.equal(badJson.stdout, '')

  const missingManifestRun = join(root, 'run-missing-manifest')
  mkdirSync(missingManifestRun, { recursive: true })
  const missingManifest = runRerun(root, ['--root', root, '--run', missingManifestRun, '--dry-run'])
  assert.equal(missingManifest.status, 2)
  assert.match(missingManifest.stderr, /manifest\.json not found/)

  const wrongKindRun = join(root, 'run-wrong-kind')
  writeSyntheticRun({ runDir: wrongKindRun, root, files: [ALPHA], shards: [{ files: [ALPHA] }], manifestRaw: JSON.stringify({ kind: 'other', schemaVersion: 1 }) })
  const wrongKind = runRerun(root, ['--root', root, '--run', wrongKindRun, '--dry-run'])
  assert.equal(wrongKind.status, 2)
  assert.match(wrongKind.stderr, /Unsupported manifest kind/)

  // Unsafe paths in manifest assignment must be refused (never passed to the runner).
  const unsafePathsRun = join(root, 'run-unsafe-paths')
  writeSyntheticRun({
    runDir: unsafePathsRun,
    root,
    files: [ALPHA],
    shards: [{ files: [ALPHA, '../outside.spec.ts', 'C:\\Windows\\evil.spec.ts', 'tests\\browser\\alpha.spec.ts'], report: buildReport([{ file: ALPHA }]) }],
  })
  const outUnsafe = join(root, 'out-unsafe')
  const unsafePaths = runRerun(root, ['--root', root, '--run', unsafePathsRun, '--out', outUnsafe, '--json'])
  assert.equal(unsafePaths.status, 3, `${unsafePaths.stdout}\n${unsafePaths.stderr}`)
  const unsafePlan = parsePlan(unsafePaths.stdout)
  assert.equal(unsafePlan.selection.safe, false)
  assert.ok(unsafePlan.selection.unsafePaths.length >= 3)
  assert.ok(unsafePlan.selection.safeSelectionIssues.some((issue: string) => /unsafe\/malformed file path/.test(issue)))
  assert.equal(unsafePlan.execution, null)
  assert.equal(existsSync(outUnsafe), false)

  const unsafeDiagnosticsRun = join(root, 'run-unsafe-diagnostics')
  writeSyntheticRun({
    runDir: unsafeDiagnosticsRun,
    root,
    files: [ALPHA],
    shards: [{ files: [ALPHA], report: buildReport([{ file: ALPHA }]), diagnostics: {
      filesFailed: [{ file: '../escape.spec.ts', outcome: 'fail', exitCode: 1 }],
    } }],
  })
  const unsafeDiagnostics = runRerun(root, ['--root', root, '--run', unsafeDiagnosticsRun, '--dry-run', '--json'])
  assert.equal(unsafeDiagnostics.status, 3, `${unsafeDiagnostics.stdout}\n${unsafeDiagnostics.stderr}`)
  const unsafeDiagnosticsPlan = parsePlan(unsafeDiagnostics.stdout)
  assert.equal(unsafeDiagnosticsPlan.selection.safe, false)
  assert.ok(unsafeDiagnosticsPlan.selection.unsafePaths.some((entry: any) => entry.value === '../escape.spec.ts'))

  // Malformed selection record is refused.
  const badSelectionRun = join(root, 'run-bad-selection')
  writeSyntheticRun({
    runDir: badSelectionRun,
    root,
    files: [ALPHA],
    selection: { source: 'full', fullSuite: true },
    shards: [{ files: [ALPHA], report: buildReport([{ file: ALPHA }]) }],
  })
  const badSelection = runRerun(root, ['--root', root, '--run', badSelectionRun, '--dry-run', '--json'])
  assert.equal(badSelection.status, 3)
  const badSelectionPlan = parsePlan(badSelection.stdout)
  assert.equal(badSelectionPlan.selection.safe, false)
  assert.ok(badSelectionPlan.selection.safeSelectionIssues.some((issue: string) => /selection is malformed/.test(issue)))

  // --out inside the original run directory is rejected.
  const insideOut = runRerun(root, ['--root', root, '--run', badSelectionRun, '--out', join(badSelectionRun, 'nested')])
  assert.equal(insideOut.status, 2)
  assert.match(insideOut.stderr, /--out must not be the original run directory or inside it/)
})

test('missing and renamed selected files refuse safe selection', async t => {
  const root = await syntheticRoot(t, {
    'renamed.spec.ts': defaultSpec('renamed'),
    'other.spec.ts': defaultSpec('other'),
  })
  const missingFile = 'tests/browser/removed.spec.ts'
  const renamedTarget = 'tests/browser/renamed.spec.ts'
  const runDir = join(root, 'run-missing-file')
  const renamedHash = sha256File(join(root, renamedTarget)).sha256
  writeSyntheticRun({
    runDir,
    root,
    files: [missingFile],
    fileHashes: { [missingFile]: renamedHash },
    shards: [{ files: [missingFile], report: buildReport([{ file: missingFile, cases: [{ name: 'gone', outcome: 'fail' }] }]) }],
  })
  const outDir = join(root, 'out-missing')
  const result = runRerun(root, ['--root', root, '--run', runDir, '--out', outDir, '--dry-run', '--json'])
  assert.equal(result.status, 3, `${result.stdout}\n${result.stderr}`)
  const plan = parsePlan(result.stdout)
  assert.equal(plan.selection.safe, false)
  assert.deepEqual(plan.selection.missingSelectedFiles, [missingFile])
  assert.deepEqual(plan.selection.renamedCandidates, [{ from: missingFile, to: renamedTarget, sha256: renamedHash, selected: true }])
  assert.ok(plan.selection.safeSelectionIssues.some((issue: string) => /missing from current discovery/.test(issue)))
  assert.equal(plan.execution, null)
  assert.equal(existsSync(outDir), false)

  const text = runRerun(root, ['--root', root, '--run', runDir, '--dry-run'])
  assert.equal(text.status, 3)
  assert.match(text.stdout, /Safe selection: no/)
  assert.match(text.stdout, /Safe selection refused; no suite launched/)
  assert.match(text.stdout, /renamed candidate: tests\/browser\/removed\.spec\.ts -> tests\/browser\/renamed\.spec\.ts/)
})

test('input changes compare sources, selected hashes, dist, runtime, package/lock and browser identity', async t => {
  const root = await syntheticRoot(t)
  writeFileSync(join(root, 'tests', 'support.ts'), '// support v1\n', 'utf8')
  const environment = currentEnvironment(root)
  const runDir = join(root, 'run-inputs')
  const report = buildReport([{ file: ALPHA, cases: [{ name: 'fail', outcome: 'fail' }] }, { file: BETA }])
  writeSyntheticRun({
    runDir, root, files: [ALPHA, BETA], environment,
    shards: [{ files: [ALPHA, BETA], report }],
  })
  // Mutate selected file, another test file (source input), package identity, dist, and recorded runtime.
  writeFileSync(join(root, ALPHA), `${defaultSpec('alpha')}// changed after original run\n`, 'utf8')
  writeFileSync(join(root, BETA), `${defaultSpec('beta')}// changed source\n`, 'utf8')
  writeFileSync(join(root, 'tests', 'support.ts'), '// support v2\n', 'utf8')
  writeFileSync(join(root, 'package.json'), `${readFileSync(join(root, 'package.json'), 'utf8')}\n`, 'utf8')
  mkdirSync(join(root, 'dist'), { recursive: true })
  writeFileSync(join(root, 'dist', 'index.html'), '<!doctype html>changed build\n', 'utf8')
  const manifestOnDisk = JSON.parse(readFileSync(join(runDir, 'manifest.json'), 'utf8')) as Record<string, any>
  manifestOnDisk.environment.node = 'v0.0.0'
  manifestOnDisk.environment.nodeRuntime.v8 = 'old-v8'
  manifestOnDisk.environment.package.packageJsonSha256 = 'old-package-sha'
  manifestOnDisk.environment.browser = { name: 'chrome', path: join(root, 'no-such-browser.exe'), exists: true, version: null, source: 'synthetic' }
  writeFileSync(join(runDir, 'manifest.json'), `${JSON.stringify(manifestOnDisk, null, 2)}\n`, 'utf8')

  const result = runRerun(root, ['--root', root, '--run', runDir, '--dry-run', '--json'])
  assert.equal(result.status, 0, `${result.stderr}`)
  const plan = parsePlan(result.stdout)
  const changes = plan.inputComparison.changes as Array<{ kind: string; field: string }>
  const fields = changes.map(change => change.field)
  assert.ok(fields.includes('environment.sourceInputs.digest'))
  assert.ok(fields.includes('environment.sourceInputs.directories.tests/browser'))
  assert.ok(fields.includes('environment.sourceInputs.files.tests/support.ts'))
  assert.ok(fields.includes(`fileHashes.${ALPHA}`))
  assert.ok(fields.includes('environment.dist'))
  assert.ok(fields.includes('node'))
  assert.ok(fields.includes('environment.nodeRuntime.v8'))
  assert.ok(fields.includes('environment.package.packageJsonSha256'))
  assert.ok(fields.includes('environment.browser.exists'))
  assert.equal(plan.inputComparison.sameInputs, false)
  assert.equal(plan.inputComparison.fullyVerified, false)
  assert.ok(plan.inputComparison.unverified.some((entry: string) => /pnpm/.test(entry)))
  assert.equal(plan.inputComparison.selectedFileHashes[ALPHA].changed, true)

  const text = runRerun(root, ['--root', root, '--run', runDir, '--dry-run'])
  assert.equal(text.status, 0)
  assert.match(text.stdout, /input change\(s\) detected/)
  assert.match(text.stdout, /never implies same-input equivalence/)
  assert.match(text.stdout, /diagnostic rerun/)
})

test('no-failure run reports no rerun needed and does not launch the suite', async t => {
  const root = await syntheticRoot(t)
  const runDir = join(root, 'run-green')
  writeSyntheticRun({
    runDir,
    root,
    files: [ALPHA, BETA],
    status: 'passed',
    exitCode: 0,
    shards: [{
      files: [ALPHA, BETA],
      report: buildReport([{ file: ALPHA }, { file: BETA }]),
      status: 'passed',
      exitCode: 0,
    }],
    verify: { ran: true, skipped: false, passed: true, exitCode: 0, script: 'verify', baseline: null, command: ['synthetic-verify'], logFile: null, error: null },
  })
  const before = hashTree(runDir)
  const outDir = join(root, 'out-not-created')
  const result = runRerun(root, ['--root', root, '--run', runDir, '--out', outDir, '--json'])
  assert.equal(result.status, 0, `${result.stderr}`)
  const plan = parsePlan(result.stdout)
  assert.equal(plan.selection.safe, true)
  assert.deepEqual(plan.selection.selectedFiles, [])
  assert.equal(plan.rerunNeeded, false)
  assert.equal(plan.noRerunNeeded, true)
  assert.equal(plan.runnerInvocation, null)
  assert.equal(plan.execution, null)
  assert.equal(existsSync(outDir), false)
  assert.deepEqual(hashTree(runDir), before)

  const text = runRerun(root, ['--root', root, '--run', runDir, '--dry-run'])
  assert.equal(text.status, 0)
  assert.match(text.stdout, /No rerun needed/)
  assert.match(text.stdout, /Suite not launched/)
})

test('real rerun creates linked non-formal series-safe artifacts without touching the original', async t => {
  const fixture = await createFixture(t, {
    'failing.spec.ts': failingSpec(),
    'passing.spec.ts': defaultSpec('passing'),
  })
  const originalDir = join(fixture, 'original-run')
  const originalRun = runRunner(fixture, ['--mode', 'serial', '--out', originalDir])
  assert.equal(originalRun.status, 1, `${originalRun.stdout}\n${originalRun.stderr}`)
  const originalManifest = readManifest(originalDir)
  assert.equal(originalManifest.status, 'failed')
  assert.equal(originalManifest.selection.source, 'full')
  const originalBefore = hashTree(originalDir)

  // Fix the failing test after the original run: a post-fix diagnostic rerun.
  writeFileSync(join(fixture, 'tests', 'browser', 'failing.spec.ts'), defaultSpec('failing'), 'utf8')
  const newDir = join(fixture, 'rerun-run')
  const rerun = runRerun(fixture, ['--root', fixture, '--run', originalDir, '--out', newDir, '--json'])
  assert.equal(rerun.status, 0, `${rerun.stdout}\n${rerun.stderr}`)
  const plan = parsePlan(rerun.stdout)
  assert.equal(plan.execution.invoked, true)
  assert.equal(plan.execution.exitCode, 0)
  assert.equal(plan.selection.safe, true)
  assert.deepEqual(plan.selection.selectedFiles, ['tests/browser/failing.spec.ts'])
  assert.ok(plan.inputComparison.changes.some((change: { field: string }) => change.field === 'fileHashes.tests/browser/failing.spec.ts'))

  const newManifest = readManifest(newDir)
  assert.notEqual(newManifest.runId, originalManifest.runId)
  assert.equal(newManifest.status, 'passed')
  assert.equal(newManifest.exitCode, 0)
  assert.equal(newManifest.selection.source, 'rerun')
  assert.equal(newManifest.selection.sourceRunId, originalManifest.runId)
  assert.equal(newManifest.selection.fullSuite, false)
  assert.deepEqual(newManifest.selection.selectedFiles, ['tests/browser/failing.spec.ts'])
  assert.deepEqual(newManifest.selection.excludedFiles, ['tests/browser/passing.spec.ts'])
  assert.equal(newManifest.acceptance.qualified, false)
  assert.equal(newManifest.acceptance.formalEquivalence, false)
  assert.ok(plan.execution.rerunRecordPath && existsSync(plan.execution.rerunRecordPath))
  const rerunRecord = JSON.parse(readFileSync(plan.execution.rerunRecordPath, 'utf8')) as Record<string, any>
  assert.equal(rerunRecord.sourceRunId, originalManifest.runId)
  assert.equal(rerunRecord.newRunId, newManifest.runId)

  // Original artifacts and verdict are untouched.
  assert.deepEqual(hashTree(originalDir), originalBefore)
  const originalAfter = readManifest(originalDir)
  assert.equal(originalAfter.status, 'failed')
  assert.equal(originalAfter.exitCode, 1)
  const originalVerify = runVerify(fixture, ['--run', originalDir, '--json'])
  assert.equal(originalVerify.status, 1)

  // The new selected run cannot act as a baseline or be upgraded to formal acceptance.
  const rejected = runRunner(fixture, ['--mode', 'serial', '--baseline', newDir, '--out', join(fixture, 'rejected-run')])
  assert.equal(rejected.status, 2, `${rejected.stdout}\n${rejected.stderr}`)
  assert.match(rejected.stderr, /baseline_selected/)
  assert.equal(existsSync(join(fixture, 'rejected-run')), false)

  const greenDir = join(fixture, 'green-baseline')
  const green = runRunner(fixture, ['--mode', 'serial', '--out', greenDir])
  assert.equal(green.status, 0, `${green.stdout}\n${green.stderr}`)
  const formalReject = runVerify(fixture, ['--run', newDir, '--baseline', greenDir, '--formal', '--json'])
  assert.equal(formalReject.status, 1, `${formalReject.stdout}\n${formalReject.stderr}`)
  assert.equal(formalReject.json?.equivalent, false)
  assert.ok((formalReject.json?.errors as Array<{ code: string }>).some(error => error.code === 'run_not_formal'))
  const diagnosticCompare = runVerify(fixture, ['--run', newDir, '--baseline', greenDir, '--json'])
  assert.equal(diagnosticCompare.json?.equivalent, false)
  assert.notEqual(diagnosticCompare.json?.comparison, 'formal')
})

test('commands embedded in manifests and reports are never executed', async t => {
  const fixture = await createFixture(t, {
    'failing.spec.ts': failingSpec(),
    'passing.spec.ts': defaultSpec('passing'),
  })
  const marker = join(fixture, 'pwned-marker.txt')
  const command = [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'PWNED')`]
  const originalDir = join(fixture, 'original-run')
  const report = buildReport([{ file: 'tests/browser/failing.spec.ts', cases: [{ name: 'fails', outcome: 'fail' }] }])
  writeSyntheticRun({
    runDir: originalDir,
    root: fixture,
    files: ['tests/browser/failing.spec.ts'],
    shards: [{
      files: ['tests/browser/failing.spec.ts'],
      report,
      command,
    }],
    verify: {
      ran: true, skipped: false, passed: false, exitCode: 1, script: 'evil',
      baseline: null, command, logFile: null, error: 'synthetic',
    },
    errors: [`embedded command ${JSON.stringify(command)}`],
  })
  // Also embed a command-like record in the report body.
  writeFileSync(
    join(originalDir, 'reports', 'shard-0.jsonl'),
    `${report}${JSON.stringify({ type: 'command', command, file: 'tests/browser/failing.spec.ts' })}\n`,
    'utf8',
  )
  const outDir = join(fixture, 'rerun-out')
  const result = runRerun(fixture, ['--root', fixture, '--run', originalDir, '--out', outDir, '--json'])
  // The real runner runs the still-failing spec and exits 1; the embedded command must not run.
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.equal(existsSync(marker), false, 'embedded manifest/report command must never execute')
  const plan = parsePlan(result.stdout)
  assert.deepEqual(plan.selection.selectedFiles, ['tests/browser/failing.spec.ts'])
  assert.ok(plan.runnerInvocation.command.every((part: string) => part !== '-e' && !part.includes('PWNED')))
  assert.equal(plan.execution.invoked, true)
  assert.equal(existsSync(marker), false)
})

test('suite failures and report attribution to unassigned files are reconciled conservatively', async t => {
  const root = await syntheticRoot(t)
  // Suite-level failure with a file is selected with a suite_failure reason.
  const suiteRun = join(root, 'run-suite')
  const lines = buildReport([{ file: ALPHA }, { file: BETA }]).trimEnd().split('\n')
  lines.splice(1, 0, JSON.stringify({
    schemaVersion: 1, type: 'suite', kind: 'suite', file: ALPHA, name: 'suite fails',
    fullName: 'suite fails', path: ['suite fails'], line: 1, column: 1, occurrence: 1, outcome: 'fail', passed: false,
  }))
  writeSyntheticRun({
    runDir: suiteRun,
    root,
    files: [ALPHA, BETA],
    shards: [{ files: [ALPHA, BETA], report: `${lines.join('\n')}\n` }],
  })
  const suiteResult = runRerun(root, ['--root', root, '--run', suiteRun, '--dry-run', '--json'])
  assert.equal(suiteResult.status, 0, `${suiteResult.stderr}`)
  const suitePlan = parsePlan(suiteResult.stdout)
  assert.deepEqual(suitePlan.selection.selectedFiles, [ALPHA])
  assert.ok(suitePlan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'suite_failure'))

  // A failure attributed to a file that is not assigned to the shard is unreliable:
  // conservatively select the shard's assigned files and record the unexpected file.
  const mismatchRun = join(root, 'run-mismatch')
  const mismatchReport = buildReport([
    { file: ALPHA },
    { file: BETA },
    { file: GAMMA, cases: [{ name: 'other shard fail', outcome: 'fail' }] },
  ])
  writeSyntheticRun({
    runDir: mismatchRun,
    root,
    files: [ALPHA, BETA],
    shards: [{ files: [ALPHA, BETA], report: mismatchReport }],
  })
  const mismatchResult = runRerun(root, ['--root', root, '--run', mismatchRun, '--dry-run', '--json'])
  assert.equal(mismatchResult.status, 0, `${mismatchResult.stderr}`)
  const mismatchPlan = parsePlan(mismatchResult.stdout)
  assert.deepEqual(mismatchPlan.selection.selectedFiles, [ALPHA, BETA])
  assert.ok(mismatchPlan.selection.unexpectedReportFiles.includes(GAMMA))
  assert.ok(mismatchPlan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'unattributed_failure'))
  assert.ok(mismatchPlan.uncertainShards.length >= 1)
})

test('schemaVersion=2 requires a valid selection record and never treats malformed scope as a complete full run', async t => {
  const root = await syntheticRoot(t)
  const passingReport = buildReport([{ file: ALPHA }, { file: BETA }])
  const failingReport = buildReport([{ file: ALPHA, cases: [{ name: 'fail', outcome: 'fail' }] }, { file: BETA }])

  // A valid schemaVersion=2 full manifest reconciles normally.
  const validDir = join(root, 'run-v2-valid')
  writeSyntheticRun({
    runDir: validDir, root, files: [ALPHA, BETA], schemaVersion: 2,
    shards: [{ files: [ALPHA, BETA], report: failingReport }],
  })
  const valid = runRerun(root, ['--root', root, '--run', validDir, '--dry-run', '--json'])
  assert.equal(valid.status, 0, `${valid.stdout}\n${valid.stderr}`)
  const validPlan = parsePlan(valid.stdout)
  assert.equal(validPlan.selection.safe, true)
  assert.deepEqual(validPlan.selection.selectedFiles, [ALPHA])
  assert.equal(validPlan.source.selectionSource, 'full')

  // A valid schemaVersion=2 partial selected manifest reconciles against its own scope.
  const partialDir = join(root, 'run-v2-partial')
  writeSyntheticRun({
    runDir: partialDir, root, files: [ALPHA], schemaVersion: 2,
    selection: createSelectionRecord({
      source: 'explicit', discoveredFiles: [ALPHA, BETA], selectedFiles: [ALPHA], requestedFiles: [ALPHA],
    }),
    shards: [{ files: [ALPHA], report: buildReport([{ file: ALPHA, cases: [{ name: 'fail', outcome: 'fail' }] }]) }],
  })
  const partial = runRerun(root, ['--root', root, '--run', partialDir, '--dry-run', '--json'])
  assert.equal(partial.status, 0, `${partial.stdout}\n${partial.stderr}`)
  const partialPlan = parsePlan(partial.stdout)
  assert.equal(partialPlan.selection.safe, true)
  assert.deepEqual(partialPlan.selection.selectedFiles, [ALPHA])
  assert.equal(partialPlan.source.selectionSource, 'explicit')

  // Missing selection with a perfect passing report must never be analyzed as a complete full run.
  const missingDir = join(root, 'run-v2-missing-selection')
  writeSyntheticRun({
    runDir: missingDir, root, files: [ALPHA, BETA], schemaVersion: 2, omitSelection: true,
    status: 'passed', exitCode: 0,
    shards: [{ files: [ALPHA, BETA], report: passingReport, status: 'passed', exitCode: 0 }],
  })
  const outMissing = join(root, 'out-v2-missing')
  const missing = runRerun(root, ['--root', root, '--run', missingDir, '--out', outMissing, '--json'])
  assert.equal(missing.status, 3, `${missing.stdout}\n${missing.stderr}`)
  const missingPlan = parsePlan(missing.stdout)
  assert.equal(missingPlan.selection.safe, false)
  assert.equal(missingPlan.source.selectionSource, 'missing')
  assert.equal(missingPlan.rerunNeeded, false)
  assert.equal(missingPlan.noRerunNeeded, false)
  assert.equal(missingPlan.runnerInvocation, null)
  assert.equal(missingPlan.execution, null)
  assert.equal(existsSync(outMissing), false)
  assert.ok(missingPlan.selection.safeSelectionIssues.some((issue: string) => /schemaVersion=2 requires a selection record/.test(issue)))
  assert.ok(missingPlan.manifestWarnings.some((warning: string) => /schemaVersion=2 requires a selection record/.test(warning)))

  // selection: null is present-but-invalid, not legacy absence, for schema 1 and 2.
  for (const [label, schemaVersion] of [['v2', 2], ['v1', 1]] as const) {
    const nullDir = join(root, `run-${label}-null-selection`)
    writeSyntheticRun({
      runDir: nullDir, root, files: [ALPHA, BETA], schemaVersion, selection: null,
      shards: [{ files: [ALPHA, BETA], report: failingReport }],
    })
    const nullResult = runRerun(root, ['--root', root, '--run', nullDir, '--dry-run', '--json'])
    assert.equal(nullResult.status, 3, `${label}: ${nullResult.stdout}\n${nullResult.stderr}`)
    const nullPlan = parsePlan(nullResult.stdout)
    assert.equal(nullPlan.selection.safe, false, label)
    assert.equal(nullPlan.source.selectionSource, 'invalid', label)
    assert.ok(nullPlan.selection.safeSelectionIssues.some((issue: string) => /selection is malformed or inconsistent/.test(issue)), label)
    assert.ok(nullPlan.selection.safeSelectionIssues.some((issue: string) => /null is not legacy absence/.test(issue)), label)
  }

  // Legacy schemaVersion=1 manifests without selection stay compatible.
  const legacyDir = join(root, 'run-v1-legacy')
  writeSyntheticRun({
    runDir: legacyDir, root, files: [ALPHA, BETA], schemaVersion: 1, omitSelection: true,
    shards: [{ files: [ALPHA, BETA], report: failingReport }],
  })
  const legacy = runRerun(root, ['--root', root, '--run', legacyDir, '--dry-run', '--json'])
  assert.equal(legacy.status, 0, `${legacy.stdout}\n${legacy.stderr}`)
  const legacyPlan = parsePlan(legacy.stdout)
  assert.equal(legacyPlan.selection.safe, true)
  assert.deepEqual(legacyPlan.selection.selectedFiles, [ALPHA])
  assert.equal(legacyPlan.source.selectionSource, null)
})

test('selection inconsistencies, duplicates, unknown/deleted files, and origin/fullSuite conflicts refuse safe selection', async t => {
  const root = await syntheticRoot(t)
  const fullSelection = createSelectionRecord({
    source: 'full', discoveredFiles: [ALPHA, BETA], selectedFiles: [ALPHA, BETA],
  })
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const explicitSelection = () => createSelectionRecord({
    source: 'explicit', discoveredFiles: [ALPHA, BETA], selectedFiles: [ALPHA], requestedFiles: [ALPHA],
  })
  const cases: Array<{ name: string; files: string[]; selection: unknown; schemaVersion?: number; pattern: RegExp }> = [
    {
      name: 'selection-extra-selected-file',
      files: [ALPHA],
      selection: fullSelection,
      pattern: /manifest files entry is not in selection\.selectedFiles/,
    },
    {
      name: 'selection-missing-selected-file',
      files: [ALPHA, BETA],
      selection: explicitSelection(),
      pattern: /manifest files entry is missing from selection\.selectedFiles/,
    },
    {
      name: 'duplicate-selection-entry',
      files: [ALPHA],
      selection: (() => {
        const selection = clone(explicitSelection())
        selection.selectedFiles = [ALPHA, ALPHA]
        return selection
      })(),
      pattern: /selectedFiles contains a duplicate entry/,
    },
    {
      name: 'unknown-selection-file',
      files: [ALPHA],
      selection: (() => {
        const selection = clone(fullSelection)
        selection.selectedFiles = [ALPHA, BETA, GAMMA]
        return selection
      })(),
      pattern: /selectedFiles contains a file not in discoveredFiles/,
    },
    {
      name: 'duplicate-manifest-file',
      files: [ALPHA, ALPHA],
      selection: createSelectionRecord({ source: 'full', discoveredFiles: [ALPHA], selectedFiles: [ALPHA] }),
      pattern: /manifest\.files contains duplicate file entry/,
    },
    {
      name: 'full-source-not-full-suite',
      files: [ALPHA, BETA],
      selection: (() => {
        const selection = clone(fullSelection)
        selection.fullSuite = false
        return selection
      })(),
      pattern: /selection\.source=full requires fullSuite=true/,
    },
    {
      name: 'explicit-source-fullsuite-inconsistent',
      files: [ALPHA],
      selection: (() => {
        const selection = clone(explicitSelection())
        selection.fullSuite = true
        return selection
      })(),
      pattern: /selection\.fullSuite=true is inconsistent with selected coverage/,
    },
    {
      name: 'rerun-origin-without-source-run',
      files: [ALPHA],
      selection: createSelectionRecord({
        source: 'rerun', discoveredFiles: [ALPHA, BETA], selectedFiles: [ALPHA], requestedFiles: [ALPHA],
      }),
      pattern: /selection\.source=rerun requires a valid sourceRunId/,
    },
    {
      name: 'explicit-origin-with-source-run',
      files: [ALPHA],
      selection: createSelectionRecord({
        source: 'explicit', discoveredFiles: [ALPHA, BETA], selectedFiles: [ALPHA], requestedFiles: [ALPHA], sourceRunId: 'run-1',
      }),
      pattern: /selection\.source=explicit must have sourceRunId=null/,
    },
    {
      name: 'explicit-origin-empty-requested',
      files: [ALPHA],
      selection: (() => {
        const selection = clone(explicitSelection())
        selection.requestedFiles = []
        return selection
      })(),
      pattern: /selection\.source=explicit requires non-empty requestedFiles/,
    },
    {
      name: 'full-origin-with-requested',
      files: [ALPHA, BETA],
      selection: (() => {
        const selection = clone(fullSelection)
        selection.requestedFiles = [ALPHA]
        return selection
      })(),
      pattern: /selection\.source=full must not record requestedFiles/,
    },
  ]
  for (const entry of cases) {
    const runDir = join(root, `run-invalid-${entry.name}`)
    writeSyntheticRun({
      runDir, root, files: entry.files, schemaVersion: entry.schemaVersion ?? 2, selection: entry.selection,
      shards: [{
        files: [...new Set(entry.files)],
        report: buildReport([...new Set(entry.files)].map(file => ({ file }))),
      }],
    })
    const result = runRerun(root, ['--root', root, '--run', runDir, '--dry-run', '--json'])
    assert.equal(result.status, 3, `${entry.name}: ${result.stdout}\n${result.stderr}`)
    const plan = parsePlan(result.stdout)
    assert.equal(plan.selection.safe, false, entry.name)
    assert.equal(plan.rerunNeeded, false, entry.name)
    assert.equal(plan.runnerInvocation, null, entry.name)
    assert.ok(
      plan.selection.safeSelectionIssues.some((issue: string) => entry.pattern.test(issue)),
      `${entry.name}: ${JSON.stringify(plan.selection.safeSelectionIssues)}`,
    )
  }

  // A fileHash entry for a file deleted from manifest.files is an invalid scope.
  const unknownHashDir = join(root, 'run-unknown-hash')
  writeSyntheticRun({
    runDir: unknownHashDir, root, files: [ALPHA], schemaVersion: 2,
    fileHashes: { [ALPHA]: sha256File(join(root, ALPHA)).sha256, [BETA]: 'deleted-file-hash' },
    shards: [{ files: [ALPHA], report: buildReport([{ file: ALPHA }]) }],
  })
  const unknownHash = runRerun(root, ['--root', root, '--run', unknownHashDir, '--dry-run', '--json'])
  assert.equal(unknownHash.status, 3, `${unknownHash.stdout}\n${unknownHash.stderr}`)
  const unknownHashPlan = parsePlan(unknownHash.stdout)
  assert.equal(unknownHashPlan.selection.safe, false)
  assert.ok(unknownHashPlan.selection.safeSelectionIssues.some((issue: string) => /fileHashes references file\(s\) not listed in manifest\.files/.test(issue)))

  // Shard assignment to a file not listed in manifest.files is an invalid scope.
  const unknownAssignedDir = join(root, 'run-unknown-assigned')
  writeSyntheticRun({
    runDir: unknownAssignedDir, root, files: [ALPHA], schemaVersion: 2,
    selection: createSelectionRecord({ source: 'full', discoveredFiles: [ALPHA], selectedFiles: [ALPHA] }),
    shards: [{ files: [ALPHA, BETA], report: buildReport([{ file: ALPHA }, { file: BETA }]) }],
  })
  const unknownAssigned = runRerun(root, ['--root', root, '--run', unknownAssignedDir, '--dry-run', '--json'])
  assert.equal(unknownAssigned.status, 3, `${unknownAssigned.stdout}\n${unknownAssigned.stderr}`)
  const unknownAssignedPlan = parsePlan(unknownAssigned.stdout)
  assert.equal(unknownAssignedPlan.selection.safe, false)
  assert.ok(unknownAssignedPlan.selection.safeSelectionIssues.some((issue: string) => /not listed in manifest\.files/.test(issue)))

  // Duplicate shard indexes are refused as unsafe.
  const duplicateIndexDir = join(root, 'run-duplicate-shard-index')
  writeSyntheticRun({
    runDir: duplicateIndexDir, root, files: [ALPHA, BETA], schemaVersion: 2,
    shards: [
      { index: 0, files: [ALPHA], report: buildReport([{ file: ALPHA }]) },
      { index: 0, files: [BETA], report: buildReport([{ file: BETA }]) },
    ],
  })
  const duplicateIndex = runRerun(root, ['--root', root, '--run', duplicateIndexDir, '--dry-run', '--json'])
  assert.equal(duplicateIndex.status, 3, `${duplicateIndex.stdout}\n${duplicateIndex.stderr}`)
  const duplicateIndexPlan = parsePlan(duplicateIndex.stdout)
  assert.equal(duplicateIndexPlan.selection.safe, false)
  assert.ok(duplicateIndexPlan.selection.safeSelectionIssues.some((issue: string) => /duplicate shard index/.test(issue)))
})

test('duplicate assignments are handled conservatively while corrupt schema-2 reports and unstarted files are selected', async t => {
  const root = await syntheticRoot(t)

  // Cross-shard duplicate assignment: rerun the file once with an explicit reason even though both shards pass.
  const duplicateAssignmentDir = join(root, 'run-duplicate-assignment')
  writeSyntheticRun({
    runDir: duplicateAssignmentDir, root, files: [ALPHA, BETA], schemaVersion: 2,
    status: 'passed', exitCode: 0,
    shards: [
      { index: 0, files: [ALPHA, BETA], report: buildReport([{ file: ALPHA }, { file: BETA }]), status: 'passed', exitCode: 0 },
      { index: 1, files: [ALPHA], report: buildReport([{ file: ALPHA }]), status: 'passed', exitCode: 0 },
    ],
  })
  const duplicateAssignment = runRerun(root, ['--root', root, '--run', duplicateAssignmentDir, '--dry-run', '--json'])
  assert.equal(duplicateAssignment.status, 0, `${duplicateAssignment.stdout}\n${duplicateAssignment.stderr}`)
  const duplicateAssignmentPlan = parsePlan(duplicateAssignment.stdout)
  assert.equal(duplicateAssignmentPlan.selection.safe, true)
  assert.deepEqual(duplicateAssignmentPlan.selection.duplicateAssignments, [{ file: ALPHA, shards: [0, 1] }])
  assert.deepEqual(duplicateAssignmentPlan.selection.selectedFiles, [ALPHA])
  assert.ok(duplicateAssignmentPlan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'duplicate_assignment'))

  // Duplicate within one shard is deduplicated and recorded without selecting a passing file.
  const duplicateWithinDir = join(root, 'run-duplicate-within')
  writeSyntheticRun({
    runDir: duplicateWithinDir, root, files: [ALPHA, BETA], schemaVersion: 2,
    status: 'passed', exitCode: 0,
    shards: [{
      index: 0, files: [ALPHA, ALPHA, BETA],
      report: buildReport([{ file: ALPHA }, { file: BETA }]), status: 'passed', exitCode: 0,
    }],
  })
  const duplicateWithin = runRerun(root, ['--root', root, '--run', duplicateWithinDir, '--dry-run', '--json'])
  assert.equal(duplicateWithin.status, 0, `${duplicateWithin.stdout}\n${duplicateWithin.stderr}`)
  const duplicateWithinPlan = parsePlan(duplicateWithin.stdout)
  assert.equal(duplicateWithinPlan.selection.safe, true)
  assert.deepEqual(duplicateWithinPlan.selection.selectedFiles, [])
  assert.equal(duplicateWithinPlan.noRerunNeeded, true)
  assert.ok(duplicateWithinPlan.manifestWarnings.some((warning: string) => /duplicate file assignment/.test(warning)))

  // Schema-2 truncated/missing reports conservatively select the shard's assigned files.
  for (const [label, report] of [
    ['truncated', buildReport([{ file: ALPHA }, { file: BETA }], { omitRunComplete: true })],
    ['missing', undefined],
  ] as const) {
    const runDir = join(root, `run-v2-${label}-report`)
    writeSyntheticRun({
      runDir, root, files: [ALPHA, BETA], schemaVersion: 2,
      shards: [{ files: [ALPHA, BETA], report }],
    })
    const result = runRerun(root, ['--root', root, '--run', runDir, '--dry-run', '--json'])
    assert.equal(result.status, 0, `${label}: ${result.stdout}\n${result.stderr}`)
    const plan = parsePlan(result.stdout)
    assert.equal(plan.selection.safe, true, label)
    assert.deepEqual(plan.selection.selectedFiles, [ALPHA, BETA], label)
    assert.ok(plan.selection.reasons[ALPHA].some((reason: { category: string }) => reason.category === 'corrupt_report'), label)
    assert.equal(plan.shards[0].reportTrustworthy, false, label)
    assert.ok(plan.uncertainShards.length >= 1, label)
  }

  // Schema-2 assigned-but-not-started files are selected with not_started attribution.
  const notStartedDir = join(root, 'run-v2-not-started')
  writeSyntheticRun({
    runDir: notStartedDir, root, files: [ALPHA, BETA], schemaVersion: 2,
    status: 'failed', exitCode: 1,
    shards: [{ files: [ALPHA, BETA], report: buildReport([{ file: ALPHA }]) }],
  })
  const notStarted = runRerun(root, ['--root', root, '--run', notStartedDir, '--dry-run', '--json'])
  assert.equal(notStarted.status, 0, `${notStarted.stdout}\n${notStarted.stderr}`)
  const notStartedPlan = parsePlan(notStarted.stdout)
  assert.equal(notStartedPlan.selection.safe, true)
  assert.deepEqual(notStartedPlan.selection.selectedFiles, [BETA])
  assert.ok(notStartedPlan.selection.reasons[BETA].some((reason: { category: string }) => reason.category === 'not_started'))
})

test('CLI argument errors fail cleanly with exit code 2', () => {
  const missingRun = runRerun(repoRoot, ['--dry-run'])
  assert.equal(missingRun.status, 2)
  assert.match(missingRun.stderr, /--run <runDir> is required/)
  const unknown = runRerun(repoRoot, ['--run', V01_RUN_DIR, '--bogus'])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /Unknown option: --bogus/)
  const missingValue = runRerun(repoRoot, ['--run'])
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /requires a value/)
  const help = runRerun(repoRoot, ['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /OctoDay browser failure rerun driver/)
})
