/**
 * T01 final independent review script (Agent C).
 *
 * Design goals:
 * - Do not import implementer test fixtures; use an independent temporary repository fixture and real CLI spawn.
 * - Cover two must-fix fixes (formal serial non-pass determination and independent verifier diagnostic eligibility constraints).
 * - Cover the fault regression matrix and N01/isolation checks.
 * - Default to silent, never trigger any real system notification, and do not run the full browser suite.
 * - Exit code 0 means all independent review assertions passed; non-zero means blocking issues exist.
 *
 * Run: node verification/t01/independent-final-review.ts
 * Optional argument: run only groups whose names contain the given substring (e.g. cli / verify / n01).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const filter = process.argv[2] ?? ''
const SCRIPT_FILES = [
  'browser-tests.ts',
  'browser-tests-core.ts',
  'browser-tests-durations.ts',
  'browser-tests-serial-groups.json',
  'browser-test-reporter.ts',
  'browser-test-verify.ts',
  'browser-test-report-shared.ts',
  'test-resource-registry.ts',
]

interface CheckResult {
  group: string
  id: string
  description: string
  expected: string
  actual: string
  pass: boolean
  detail?: string
}

const results: CheckResult[] = []
const failures: CheckResult[] = []

function record(
  group: string,
  id: string,
  description: string,
  expected: string,
  actual: string,
  pass: boolean,
  detail?: string,
) {
  if (filter && !group.toLowerCase().includes(filter.toLowerCase()) && !id.toLowerCase().includes(filter.toLowerCase())) return
  const item: CheckResult = { group, id, description, expected, actual, pass, detail }
  results.push(item)
  if (!pass) failures.push(item)
  const status = pass ? 'PASS' : 'FAIL'
  console.log(`[${status}] ${group} :: ${id} | ${description} | expected=${expected} | actual=${actual}`)
  if (!pass && detail) console.log(`       detail: ${detail}`)
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeJson(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function readReport(path: string): any[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as any)
}

function writeReport(path: string, records: any[]) {
  writeFileSync(path, `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
}

function parseJsonOutput(text: string): any {
  const trimmed = (text ?? '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try { return JSON.parse(trimmed.slice(start, end + 1)) } catch {}
    }
    return null
  }
}

function errorCodes(json: any): string[] {
  return Array.isArray(json?.errors) ? json.errors.map((entry: any) => String(entry?.code ?? '')).filter(Boolean) : []
}

function errorSummary(json: any): string {
  if (!json) return 'no-json'
  const codes = errorCodes(json)
  return codes.length > 0 ? codes.slice(0, 8).join(',') : `ok=${String(json.ok)} verdict=${String(json.verdict)} equivalent=${String(json.equivalent)}`
}

function hasCode(json: any, pattern: RegExp): boolean {
  return errorCodes(json).some(code => pattern.test(code))
}

function deepReplace(value: any, source: string, target: string): any {
  if (typeof value === 'string') {
    const sourcePosix = source.replaceAll('\\', '/')
    const targetPosix = target.replaceAll('\\', '/')
    return value.split(source).join(target).split(sourcePosix).join(targetPosix)
  }
  if (Array.isArray(value)) return value.map(item => deepReplace(item, source, target))
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {}
    for (const [key, item] of Object.entries(value)) out[key] = deepReplace(item, source, target)
    return out
  }
  return value
}

function countOutcomes(records: any[]) {
  const cases = records.filter(record => record.type === 'case')
  const suites = records.filter(record => record.type === 'suite')
  const count = (outcome: string) => cases.filter(record => record.outcome === outcome).length
  return {
    tests: cases.length,
    passed: count('pass'),
    failed: count('fail'),
    skipped: count('skip'),
    todo: count('todo'),
    cancelled: count('cancelled'),
    timedOut: count('timeout'),
    suites: suites.length,
  }
}

/** Rebuilds internally consistent summaries after a targeted report mutation. */
function renormalizeReport(records: any[], manifest: any, options: { skipSuccess?: boolean } = {}) {
  const shardId = Number(records.find(record => record.type === 'run_start')?.shardId ?? -1)
  const fileCompletes = new Map<string, any>()
  for (const record of records) {
    if (record.type === 'file_complete' && typeof record.file === 'string') fileCompletes.set(record.file, record)
  }
  for (const record of records) {
    if (record.type === 'file_summary') {
      const file = String(record.file ?? '')
      const fileCases = records.filter(entry => entry.type === 'case' && entry.file === file)
      const counts = countOutcomes(fileCases)
      record.counts = {
        tests: counts.tests,
        passed: counts.passed,
        failed: counts.failed,
        cancelled: counts.cancelled + counts.timedOut,
        skipped: counts.skipped,
        todo: counts.todo,
        suites: counts.suites,
      }
      const complete = fileCompletes.get(file)
      record.success = complete ? complete.outcome === 'pass' : counts.failed === 0
    }
  }
  const all = countOutcomes(records)
  const summaryCounts = {
    tests: all.tests,
    passed: all.passed,
    failed: all.failed,
    skipped: all.skipped,
    todo: all.todo,
    cancelled: all.cancelled + all.timedOut,
    suites: all.suites,
  }
  const noHardFailure = all.failed === 0 && all.cancelled === 0 && all.timedOut === 0
  const overallSuccess = options.skipSuccess ? true : noHardFailure
  for (const record of records) {
    if (record.type === 'run_summary') {
      record.counts = { ...summaryCounts }
      record.success = overallSuccess
    }
  }
  for (const record of records) {
    if (record.type === 'run_complete') {
      record.runSummary = {
        ...(record.runSummary ?? {}),
        success: overallSuccess,
        counts: { ...summaryCounts },
      }
      record.counts = {
        files: [...fileCompletes.keys()].length,
        suites: all.suites,
        cases: all.tests,
        passed: all.passed,
        failed: all.failed,
        skipped: all.skipped,
        todo: all.todo,
        cancelled: all.cancelled,
        timedOut: all.timedOut,
      }
      record.success = overallSuccess
      record.complete = true
      if (shardId >= 0) {
        // keep metadata untouched; shardId is part of record meta
      }
    }
  }
  void manifest
  return records
}

function cloneRun(sourceDir: string, targetDir: string): any {
  cpSync(sourceDir, targetDir, { recursive: true })
  const manifestPath = join(targetDir, 'manifest.json')
  const manifest = deepReplace(readJson(manifestPath), sourceDir, targetDir)
  writeJson(manifestPath, manifest)
  return manifest
}

function mutateReports(runDir: string, manifest: any, mutate: (records: any[], shard: any) => any[] | void) {
  for (const shard of manifest.shards) {
    const reportPath = shard.reportFile
    if (!existsSync(reportPath)) continue
    const records = readReport(reportPath)
    const result = mutate(records, shard)
    writeReport(reportPath, result ?? records)
  }
}

const tmpBase = mkdtempSync(join(tmpdir(), 'octoday-independent-final-review-'))
const runsRoot = join(tmpBase, 'runs')
const clonesRoot = join(tmpBase, 'clones')
const snapshotDir = join(tmpBase, 'scripts-snapshot')
mkdirSync(runsRoot, { recursive: true })
mkdirSync(clonesRoot, { recursive: true })
mkdirSync(snapshotDir, { recursive: true })

const startTime = Date.now()

try {
  // Snapshot scripts once so every run in this review uses the exact same implementation snapshot.
  for (const file of SCRIPT_FILES) {
    const source = join(repoRoot, 'scripts', file)
    if (!existsSync(source)) {
      console.error(`Missing script: ${source}`)
      process.exit(2)
    }
    cpSync(source, join(snapshotDir, file))
  }
  // Dependency-completeness guard: every local relative import in the
  // snapshot must resolve to another snapshotted file. Without this a future
  // helper module omitted from SCRIPT_FILES would only surface as a child
  // process module-resolution error inside an unrelated check.
  {
    const missingDependencies: string[] = []
    const importPatterns = [
      /^[ \t]*(?:import|export)\b[^;]*?\bfrom\s*['"](\.[^'"]+)['"]/gm,
      /^[ \t]*import\s*['"](\.[^'"]+)['"]/gm,
      /\b(?:import|require)\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
    ]
    for (const file of SCRIPT_FILES.filter(entry => /\.(?:ts|mts|cts|js|mjs|cjs)$/.test(entry))) {
      const source = readFileSync(join(snapshotDir, file), 'utf8')
      const specifiers = new Set<string>()
      for (const pattern of importPatterns) {
        for (const match of source.matchAll(pattern)) {
          if (match[1]) specifiers.add(match[1])
        }
      }
      for (const specifier of specifiers) {
        const base = resolve(snapshotDir, dirname(file), specifier)
        const candidates = [base, `${base}.ts`, `${base}.json`, join(base, 'index.ts')]
        if (!candidates.some(candidate => existsSync(candidate) && statSync(candidate).isFile())) {
          missingDependencies.push(`${file} -> ${specifier}`)
        }
      }
    }
    if (missingDependencies.length > 0) {
      console.error(`[snapshot] dependency completeness guard failed; missing: ${missingDependencies.join(', ')}`)
      process.exit(2)
    }
  }
  const snapshotHash = createHash('sha256')
  for (const file of SCRIPT_FILES) {
    snapshotHash.update(file)
    snapshotHash.update('\0')
    snapshotHash.update(readFileSync(join(snapshotDir, file)))
  }
  console.log(`[snapshot] ${SCRIPT_FILES.join(', ')}`)
  console.log(`[snapshot] sha256=${snapshotHash.digest('hex')}`)
  console.log(`[snapshot] repoRoot=${repoRoot}`)
  console.log(`[snapshot] node=${process.version} platform=${process.platform} arch=${process.arch}`)

  function createFixture(name: string, specs: Record<string, string>): string {
    const dir = join(tmpBase, `fixture-${name}`)
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    mkdirSync(join(dir, 'tests', 'browser'), { recursive: true })
    for (const file of SCRIPT_FILES) cpSync(join(snapshotDir, file), join(dir, 'scripts', file))
    cpSync(join(repoRoot, 'package.json'), join(dir, 'package.json'))
    cpSync(join(repoRoot, 'pnpm-lock.yaml'), join(dir, 'pnpm-lock.yaml'))
    for (const [fileName, content] of Object.entries(specs)) {
      writeFileSync(join(dir, 'tests', 'browser', fileName), content, 'utf8')
    }
    return dir
  }

  function cleanEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const key of [
      'OCTODAY_TEST_NOTIFICATIONS',
      'OCTODAY_TEST_NOTIFICATIONS_LOG',
      'OCTODAY_DISABLE_COLLAB_NOTICES',
      'OCTODAY_TEST_DESKTOP_LOG',
      'OCTODAY_TEST_ENV_PROBE',
      'OCTODAY_TEST_RUN_ID',
      'OCTODAY_TEST_SHARD_ID',
      'OCTODAY_TEST_SHARD_COUNT',
      'OCTODAY_TEST_MODE',
    ]) delete env[key]
    return env
  }

  function runCli(fixture: string, args: string[], timeout = 120_000) {
    return spawnSync(process.execPath, [join(fixture, 'scripts', 'browser-tests.ts'), ...args], {
      cwd: fixture,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      env: cleanEnv(),
    })
  }

  function runVerify(fixture: string, args: string[], timeout = 60_000) {
    return spawnSync(process.execPath, [join(fixture, 'scripts', 'browser-test-verify.ts'), ...args], {
      cwd: fixture,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      env: cleanEnv(),
    })
  }

  function greenSpec(name: string): string {
    return [
      "import { test } from 'node:test'",
      "import assert from 'node:assert/strict'",
      `test('${name} passes', () => {`,
      "  assert.equal(process.env.OCTODAY_TEST_NOTIFICATIONS, 'silent')",
      "  assert.equal(process.env.OCTODAY_DISABLE_COLLAB_NOTICES, '1')",
      "  assert.notEqual(process.env.OCTODAY_TEST_NOTIFICATIONS_LOG, undefined)",
      "  assert.equal(1, 1)",
      '})',
      '',
    ].join('\n')
  }

  const greenSpecs: Record<string, string> = {
    'alpha.spec.ts': greenSpec('alpha'),
    'beta.spec.ts': greenSpec('beta'),
    'gamma.spec.ts': greenSpec('gamma'),
    'delta.spec.ts': greenSpec('delta'),
  }
  const greenFixture = createFixture('green', greenSpecs)

  // ---------------------------------------------------------------------------
  // Static N01 / compatibility checks
  // ---------------------------------------------------------------------------
  const packageJson = readJson(join(repoRoot, 'package.json'))
  const nativeBrowserScript = String(packageJson?.scripts?.['test:browser'] ?? '')
  record(
    'n01',
    'native-script-compat',
    'package.json native test:browser keeps the serial node --test entry',
    'includes node --test and keeps --test-concurrency=1 tests/browser/*.spec.ts',
    nativeBrowserScript,
    nativeBrowserScript.includes('node --test')
      && nativeBrowserScript.includes('--test-concurrency=1')
      && nativeBrowserScript.includes('tests/browser/*.spec.ts'),
  )
  const scriptCorpus = SCRIPT_FILES
    .filter(file => file.endsWith('.ts'))
    .map(file => readFileSync(join(snapshotDir, file), 'utf8'))
    .join('\n')
  const forbiddenNotificationPatterns = [
    /notify-send/i, /terminal-notifier/i, /osascript/i, /OCTODAY_NOTICE_PAYLOAD/,
    /desktop-notification-probe/i, /OCTODAY_TEST_NOTIFICATIONS\s*=\s*['"]real['"]/,
    /new\s+Notification\s*\(/,
  ]
  const forbiddenHits = forbiddenNotificationPatterns
    .map(pattern => ({ pattern: String(pattern), matched: pattern.test(scriptCorpus) }))
    .filter(entry => entry.matched)
  record(
    'n01',
    'scripts-no-real-notification',
    'runner/verifier/reporter sources contain no real system notification triggers',
    'no notify-send/terminal-notifier/osascript/notice payload/real mode',
    forbiddenHits.length === 0 ? 'none' : forbiddenHits.map(hit => hit.pattern).join(','),
    forbiddenHits.length === 0,
  )
  record(
    'n01',
    'runner-no-timeout-injection',
    'runner does not inject test timeout or retry flags to mask failures',
    'no --test-timeout / --test-retries',
    /--test-timeout/.test(scriptCorpus) || /--test-retries/.test(scriptCorpus)
      ? 'found injected timeout/retry option'
      : 'none',
    !/--test-timeout/.test(scriptCorpus) && !/--test-retries/.test(scriptCorpus),
  )

  // ---------------------------------------------------------------------------
  // CLI scenarios
  // ---------------------------------------------------------------------------
  const baselineDir = join(runsRoot, 'baseline-serial')
  const baselineRun = runCli(greenFixture, ['--mode', 'serial', '--out', baselineDir])
  const baselineManifest = existsSync(join(baselineDir, 'manifest.json'))
    ? readJson(join(baselineDir, 'manifest.json'))
    : null
  record(
    'cli',
    'serial-green-baseline',
    'real CLI serial green baseline passes and generates a trusted manifest',
    'exit=0 status=passed verify.passed=true acceptance.formalEquivalence=true qualified=true',
    `exit=${baselineRun.status} status=${baselineManifest?.status} verify=${baselineManifest?.verify?.passed} fe=${baselineManifest?.acceptance?.formalEquivalence} qualified=${baselineManifest?.acceptance?.qualified}`,
    baselineRun.status === 0
      && baselineManifest?.status === 'passed'
      && baselineManifest?.verify?.passed === true
      && baselineManifest?.acceptance?.formalEquivalence === true
      && baselineManifest?.acceptance?.qualified === true,
    `stdout=${baselineRun.stdout?.slice(-1200)}\nstderr=${baselineRun.stderr?.slice(-800)}`,
  )
  const baselineNotifications = existsSync(join(baselineDir, 'logs', 'shard-0.notifications.jsonl'))
  record(
    'n01',
    'baseline-no-notification-log',
    'baseline run generates no real notification records; log directory has no notifications file',
    'logs/shard-0.notifications.jsonl does not exist',
    baselineNotifications ? 'exists' : 'absent',
    !baselineNotifications,
  )

  // Formal shard run and positive equivalence.
  const shardDir = join(runsRoot, 'shard-formal')
  const shardRun = runCli(greenFixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--out', shardDir,
  ])
  const shardManifest = existsSync(join(shardDir, 'manifest.json')) ? readJson(join(shardDir, 'manifest.json')) : null
  record(
    'cli',
    'shard-formal-green',
    'real CLI formal two-shard run passes against the green serial baseline',
    'exit=0 status=passed verify.passed=true acceptance formal+baselineComparison',
    `exit=${shardRun.status} status=${shardManifest?.status} verify=${shardManifest?.verify?.passed} acceptance=${shardManifest?.acceptance?.mode}/${shardManifest?.acceptance?.formalEquivalence}/${shardManifest?.acceptance?.baselineComparison}`,
    shardRun.status === 0
      && shardManifest?.status === 'passed'
      && shardManifest?.verify?.passed === true
      && shardManifest?.acceptance?.mode === 'formal'
      && shardManifest?.acceptance?.formalEquivalence === true
      && shardManifest?.acceptance?.baselineComparison === true,
    `stdout=${shardRun.stdout?.slice(-1200)}\nstderr=${shardRun.stderr?.slice(-800)}`,
  )

  const positiveVerify = runVerify(greenFixture, ['--run', shardDir, '--baseline', baselineDir, '--formal', '--json'])
  const positiveJson = parseJsonOutput(positiveVerify.stdout)
  record(
    'verify',
    'formal-positive',
    'independent verify --formal: formal shards are formally equivalent to a valid serial baseline and pass',
    'exit=0 equivalent=true verdict=equivalent comparison=formal',
    `exit=${positiveVerify.status} ${errorSummary(positiveJson)} equivalent=${positiveJson?.equivalent} verdict=${positiveJson?.verdict} comparison=${positiveJson?.comparison}`,
    positiveVerify.status === 0
      && positiveJson?.ok === true
      && positiveJson?.equivalent === true
      && positiveJson?.verdict === 'equivalent'
      && positiveJson?.comparison === 'formal',
    `stdout=${positiveVerify.stdout?.slice(0, 1200)}\nstderr=${positiveVerify.stderr?.slice(0, 800)}`,
  )

  // Diagnostic runs.
  const diagConcurrencyDir = join(runsRoot, 'diag-concurrency')
  const diagConcurrencyRun = runCli(greenFixture, [
    '--mode', 'concurrency', '--concurrency', '2', '--diagnostic', '--out', diagConcurrencyDir,
  ])
  const diagConcurrencyManifest = existsSync(join(diagConcurrencyDir, 'manifest.json'))
    ? readJson(join(diagConcurrencyDir, 'manifest.json'))
    : null
  record(
    'cli',
    'concurrency-diagnostic-run',
    'real CLI concurrent diagnostic run succeeds and the manifest explicitly marks it non-formal',
    'exit=0 acceptance.mode=diagnostic formalEquivalence=false',
    `exit=${diagConcurrencyRun.status} acceptance=${diagConcurrencyManifest?.acceptance?.mode}/${diagConcurrencyManifest?.acceptance?.formalEquivalence}`,
    diagConcurrencyRun.status === 0
      && diagConcurrencyManifest?.acceptance?.mode === 'diagnostic'
      && diagConcurrencyManifest?.acceptance?.formalEquivalence === false,
    `stdout=${diagConcurrencyRun.stdout?.slice(-1200)}\nstderr=${diagConcurrencyRun.stderr?.slice(-800)}`,
  )

  const diagFormalReject = runVerify(greenFixture, [
    '--run', diagConcurrencyDir, '--baseline', baselineDir, '--formal', '--json',
  ])
  const diagFormalRejectJson = parseJsonOutput(diagFormalReject.stdout)
  // Verifier diagnostics identify diagnostic/non-formal ineligibility in English.
  record(
    'verify',
    'diagnostic-run-formal-rejected',
    'independent verify --formal rejects a diagnostic concurrent run (must not be upgraded to formal equivalence)',
    'exit!=0 equivalent=false verdict!=equivalent and the error identifies diagnostic/non-formal ineligibility',
    `exit=${diagFormalReject.status} ${errorSummary(diagFormalRejectJson)} equivalent=${diagFormalRejectJson?.equivalent} verdict=${diagFormalRejectJson?.verdict}`,
    diagFormalReject.status !== 0
      && diagFormalRejectJson?.equivalent !== true
      && diagFormalRejectJson?.verdict !== 'equivalent'
      && Array.isArray(diagFormalRejectJson?.errors)
      && diagFormalRejectJson.errors.some((entry: any) => /diagnostic|non-formal|not formal|formal/i.test(`${entry?.code ?? ''} ${entry?.message ?? ''}`)),
    `stdout=${diagFormalReject.stdout?.slice(0, 1400)}\nstderr=${diagFormalReject.stderr?.slice(0, 800)}`,
  )

  const diagCompare = runVerify(greenFixture, ['--run', diagConcurrencyDir, '--baseline', baselineDir, '--json'])
  const diagCompareJson = parseJsonOutput(diagCompare.stdout)
  record(
    'verify',
    'diagnostic-run-comparison-stays-diagnostic',
    'diagnostic report comparison against the serial baseline may run, but the verdict stays diagnostic',
    'exit=0 ok=true equivalent=false verdict=diagnostic comparison!=formal',
    `exit=${diagCompare.status} ${errorSummary(diagCompareJson)} equivalent=${diagCompareJson?.equivalent} verdict=${diagCompareJson?.verdict} comparison=${diagCompareJson?.comparison}`,
    diagCompare.status === 0
      && diagCompareJson?.ok === true
      && diagCompareJson?.equivalent === false
      && diagCompareJson?.verdict === 'diagnostic'
      && diagCompareJson?.comparison !== 'formal',
    `stdout=${diagCompare.stdout?.slice(0, 1400)}\nstderr=${diagCompare.stderr?.slice(0, 800)}`,
  )

  // Diagnostic run with actual differences: differences must be listed but
  // conclusion must remain diagnostic (never equivalent/formal).
  {
    const dir = join(clonesRoot, 'diag-different')
    const manifest = cloneRun(diagConcurrencyDir, dir)
    mutateReports(dir, manifest, (records) => {
      const first = records.find(record => record.type === 'case')
      if (first) {
        first.outcome = 'skip'
        first.passed = false
        first.skip = 'synthetic diagnostic difference'
      }
      renormalizeReport(records, manifest)
    })
    const run = runVerify(greenFixture, ['--run', dir, '--baseline', baselineDir, '--json'])
    const json = parseJsonOutput(run.stdout)
    const differences = Array.isArray(json?.differences) ? json.differences : []
    record(
      'verify',
      'diagnostic-differences-stay-diagnostic',
      'diagnostic run with differences lists them, but the verdict remains diagnostic',
      'exit!=2 verdict=diagnostic equivalent=false differences include new_skip/test_skipped/outcome_changed',
      `exit=${run.status} verdict=${json?.verdict} equivalent=${json?.equivalent} comparison=${json?.comparison} differences=${differences.length} ${differences.map((entry: any) => entry?.code).filter(Boolean).slice(0, 5).join(',')}`,
      run.status !== 2
        && json?.verdict === 'diagnostic'
        && json?.equivalent === false
        && json?.comparison !== 'formal'
        && differences.some((entry: any) => /new_skip|test_skipped|outcome_changed/.test(String(entry?.code ?? ''))),
      `stdout=${run.stdout?.slice(0, 1600)}\nstderr=${run.stderr?.slice(0, 800)}`,
    )
  }

  const diagFormalNoBaseline = runVerify(greenFixture, ['--run', diagConcurrencyDir, '--formal', '--json'])
  record(
    'verify',
    'formal-without-baseline-usage',
    '--formal without --baseline is rejected as a usage error',
    'exit=2',
    `exit=${diagFormalNoBaseline.status}`,
    diagFormalNoBaseline.status === 2,
    `stderr=${diagFormalNoBaseline.stderr?.slice(0, 600)}`,
  )

  const diagSerialDir = join(runsRoot, 'diag-serial')
  // Diagnostic CLI stdout uses English diagnostic/non-formal markers.
  const diagSerialRun = runCli(greenFixture, ['--mode', 'serial', '--diagnostic', '--out', diagSerialDir])
  const diagSerialManifest = existsSync(join(diagSerialDir, 'manifest.json'))
    ? readJson(join(diagSerialDir, 'manifest.json'))
    : null
  record(
    'cli',
    'serial-diagnostic-run',
    'real CLI serial diagnostic run is marked non-formal',
    'exit=0 acceptance diagnostic/formalEquivalence=false and stdout explicitly states diagnostic/non-formal',
    `exit=${diagSerialRun.status} acceptance=${diagSerialManifest?.acceptance?.mode}/${diagSerialManifest?.acceptance?.formalEquivalence} stdoutHasDiag=${/diagnostic/i.test(diagSerialRun.stdout ?? '')}`,
    diagSerialRun.status === 0
      && diagSerialManifest?.acceptance?.mode === 'diagnostic'
      && diagSerialManifest?.acceptance?.formalEquivalence === false
      && /diagnostic/i.test(diagSerialRun.stdout ?? '')
      && /non-formal/i.test(diagSerialRun.stdout ?? ''),
    `stdout=${diagSerialRun.stdout?.slice(-1200)}\nstderr=${diagSerialRun.stderr?.slice(-800)}`,
  )

  const diagAsBaseline = runVerify(greenFixture, [
    '--run', shardDir, '--baseline', diagSerialDir, '--formal', '--json',
  ])
  const diagAsBaselineJson = parseJsonOutput(diagAsBaseline.stdout)
  record(
    'verify',
    'diagnostic-baseline-rejected',
    'diagnostic serial baseline cannot be used as a formal comparison baseline',
    'exit!=0 equivalent=false',
    `exit=${diagAsBaseline.status} ${errorSummary(diagAsBaselineJson)} equivalent=${diagAsBaselineJson?.equivalent}`,
    diagAsBaseline.status !== 0 && diagAsBaselineJson?.equivalent !== true,
    `stdout=${diagAsBaseline.stdout?.slice(0, 1200)}`,
  )
  {
    const plainDiagBaseline = runVerify(greenFixture, ['--run', shardDir, '--baseline', diagSerialDir, '--json'])
    const plainJson = parseJsonOutput(plainDiagBaseline.stdout)
    record(
      'verify',
      'diagnostic-baseline-plain-rejected',
      'even without --formal, a diagnostic baseline must not produce a formal-equivalence conclusion',
      'exit!=0 equivalent=false verdict!=equivalent',
      `exit=${plainDiagBaseline.status} ${errorSummary(plainJson)} verdict=${plainJson?.verdict} equivalent=${plainJson?.equivalent}`,
      plainDiagBaseline.status !== 0 && plainJson?.equivalent !== true && plainJson?.verdict !== 'equivalent',
      `stdout=${plainDiagBaseline.stdout?.slice(0, 1200)}`,
    )
  }

  // ---------------------------------------------------------------------------
  // Must-fix 1: formal serial with skip/todo/cancel/timeout/fail
  // ---------------------------------------------------------------------------
  const serialFailFixture = createFixture('serial-fail', greenSpecs)
  const serialOutcomes: Array<{ kind: string; outcome: string; spec: string }> = [
    {
      kind: 'skip',
      outcome: 'skip',
      spec: [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('alpha passes', () => {",
        "  assert.equal(process.env.OCTODAY_TEST_NOTIFICATIONS, 'silent')",
        "  assert.equal(process.env.OCTODAY_DISABLE_COLLAB_NOTICES, '1')",
        '})',
        "test('alpha skipped', { skip: 'synthetic skip' }, () => {})",
        '',
      ].join('\n'),
    },
    {
      kind: 'todo',
      outcome: 'todo',
      spec: [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('alpha passes', () => {",
        "  assert.equal(process.env.OCTODAY_TEST_NOTIFICATIONS, 'silent')",
        "  assert.equal(process.env.OCTODAY_DISABLE_COLLAB_NOTICES, '1')",
        '})',
        "test('alpha todo', { todo: 'synthetic todo' }, () => {})",
        '',
      ].join('\n'),
    },
    {
      kind: 'fail',
      outcome: 'fail',
      spec: [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('alpha passes', () => {",
        "  assert.equal(1, 1)",
        '})',
        "test('alpha fails', () => {",
        "  assert.fail('synthetic failure')",
        '})',
        '',
      ].join('\n'),
    },
    {
      kind: 'timeout',
      outcome: 'timeout',
      spec: [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('alpha passes', () => { assert.equal(1, 1) })",
        "test('alpha timeout', { timeout: 150 }, async () => {",
        '  await new Promise(resolve => setTimeout(resolve, 700))',
        '})',
        '',
      ].join('\n'),
    },
    {
      kind: 'cancel',
      outcome: 'cancelled',
      spec: [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        'const controller = new AbortController()',
        "test('alpha passes', () => { assert.equal(1, 1) })",
        "test('alpha cancelled', { signal: controller.signal }, async () => {",
        '  setImmediate(() => controller.abort())',
        '  await new Promise(resolve => setTimeout(resolve, 400))',
        '})',
        '',
      ].join('\n'),
    },
  ]

  for (const scenario of serialOutcomes) {
    writeFileSync(join(serialFailFixture, 'tests', 'browser', 'alpha.spec.ts'), scenario.spec, 'utf8')
    const outDir = join(runsRoot, `serial-${scenario.kind}`)
    const run = runCli(serialFailFixture, ['--mode', 'serial', '--out', outDir])
    const manifest = existsSync(join(outDir, 'manifest.json')) ? readJson(join(outDir, 'manifest.json')) : null
    const reportPath = manifest?.shards?.[0]?.reportFile ?? join(outDir, 'reports', 'shard-0.jsonl')
    const records = existsSync(reportPath) ? readReport(reportPath) : []
    const rawOutcomePresent = records.some(record => record.type === 'case' && record.outcome === scenario.outcome)
    const outputLines = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.split(/\r?\n/)
    // browser-tests CLI output and manifest notes use English labels.
    const conclusionLine = outputLines.find(line => line.startsWith('Acceptance: ')) ?? ''
    const completionLine = outputLines.find(line => line.includes('[browser-tests] done:')) ?? ''
    const acceptance = manifest?.acceptance ?? {}
    const noteClaimsBaseline = /can serve as an equivalence acceptance baseline|all cases passed with no skips/.test(String(acceptance.note ?? ''))
    const acceptanceClaimsBaseline = acceptance.qualified === true || acceptance.formalEquivalence === true || noteClaimsBaseline
    const stdoutClaimsPassed = /status=passed/.test(completionLine)
      || /^Acceptance: formal/i.test(conclusionLine)
      || /can serve as an equivalence acceptance baseline|^Acceptance: .*passed/i.test(conclusionLine)
    const stdoutClaimsFormalPass = /^Acceptance: formal/i.test(conclusionLine) && !/diagnostic/i.test(conclusionLine)
    const consistentGreen = run.status === 0
      && manifest?.status === 'passed'
      && manifest?.exitCode === 0
      && manifest?.verify?.passed === true
      && stdoutClaimsPassed
    record(
      'cli',
      `formal-serial-${scenario.kind}-not-passed`,
      `structured formal serial run with ${scenario.kind} must not pass or claim baseline eligibility`,
      'exit!=0 manifest.status!=passed manifest.exitCode!=0 raw report keeps failing acceptance; terminal does not claim pass/baseline eligibility',
      `exit=${run.status} status=${manifest?.status} exitCode=${manifest?.exitCode} verify=${manifest?.verify?.passed} qualified=${String(acceptance.qualified)} fe=${String(acceptance.formalEquivalence)} rawOutcome=${rawOutcomePresent} claimsPass=${stdoutClaimsPassed} claimsBaseline=${acceptanceClaimsBaseline}`,
      run.status !== 0
        && manifest !== null
        && manifest.status !== 'passed'
        && manifest.exitCode !== 0
        && manifest.verify?.passed !== true
        && rawOutcomePresent
        && acceptance.qualified !== true
        && acceptance.formalEquivalence !== true
        && !noteClaimsBaseline
        && !acceptanceClaimsBaseline
        && !stdoutClaimsPassed
        && /^Acceptance: failed/i.test(conclusionLine),
      `conclusion=${conclusionLine} completion=${completionLine} consistentGreen=${consistentGreen} claimsFormalPass=${stdoutClaimsFormalPass}\nstdout=${run.stdout?.slice(-1600)}\nstderr=${run.stderr?.slice(-1200)}\nacceptance=${JSON.stringify(manifest?.acceptance)}`,
    )
  }

  // Diagnostic serial with skip: warning allowed, but never formal pass.
  writeFileSync(
    join(serialFailFixture, 'tests', 'browser', 'alpha.spec.ts'),
    serialOutcomes.find(entry => entry.kind === 'skip')!.spec,
    'utf8',
  )
  const diagSerialSkipDir = join(runsRoot, 'serial-diag-skip')
  // Diagnostic CLI stdout uses English diagnostic/non-formal markers.
  const diagSerialSkip = runCli(serialFailFixture, ['--mode', 'serial', '--diagnostic', '--out', diagSerialSkipDir])
  const diagSerialSkipManifest = existsSync(join(diagSerialSkipDir, 'manifest.json'))
    ? readJson(join(diagSerialSkipDir, 'manifest.json'))
    : null
  const diagSkipRecords = existsSync(diagSerialSkipManifest?.shards?.[0]?.reportFile ?? '')
    ? readReport(diagSerialSkipManifest.shards[0].reportFile)
    : []
  record(
    'cli',
    'diagnostic-serial-skip-allowed-warning',
    'diagnostic serial run with skips may keep warnings but must not claim a formal pass',
    'exit=0 acceptance.mode=diagnostic formalEquivalence=false terminal explicitly states diagnostic/non-formal; report keeps skip',
    `exit=${diagSerialSkip.status} acceptance=${diagSerialSkipManifest?.acceptance?.mode}/${diagSerialSkipManifest?.acceptance?.formalEquivalence} hasSkip=${diagSkipRecords.some(record => record.type === 'case' && record.outcome === 'skip')}`,
    diagSerialSkip.status === 0
      && diagSerialSkipManifest?.acceptance?.mode === 'diagnostic'
      && diagSerialSkipManifest?.acceptance?.formalEquivalence === false
      && /diagnostic/i.test(diagSerialSkip.stdout ?? '')
      && /non-formal/i.test(diagSerialSkip.stdout ?? '')
      && !/can serve as an equivalence acceptance baseline/i.test(diagSerialSkip.stdout ?? '')
      && diagSkipRecords.some(record => record.type === 'case' && record.outcome === 'skip'),
    `stdout=${diagSerialSkip.stdout?.slice(-1400)}\nstderr=${diagSerialSkip.stderr?.slice(-800)}`,
  )

  // Real abnormal process exit (nonzero shard exit, incomplete report).
  const crashFixture = createFixture('crash', {
    'crash.spec.ts': [
      "import { test } from 'node:test'",
      "test('crash inside file', () => { assert.ok(true) })",
      'process.exit(7)',
      '',
    ].join('\n'),
  })
  const crashDir = join(runsRoot, 'serial-crash')
  const crashRun = runCli(crashFixture, ['--mode', 'serial', '--out', crashDir])
  const crashManifest = existsSync(join(crashDir, 'manifest.json')) ? readJson(join(crashDir, 'manifest.json')) : null
  record(
    'cli',
    'real-process-abnormal-exit',
    'real test file nonzero exit fails the serial run and manifest is not marked passed',
    'exit!=0 manifest.status!=passed shard/exitCode nonzero; does not claim pass',
    `exit=${crashRun.status} status=${crashManifest?.status} exitCode=${crashManifest?.exitCode} shardExit=${crashManifest?.shards?.[0]?.exitCode} verify=${crashManifest?.verify?.passed}`,
    crashRun.status !== 0
      && crashManifest !== null
      && crashManifest.status !== 'passed'
      && crashManifest.exitCode !== 0
      && (crashManifest.shards ?? []).some((shard: any) => shard.exitCode !== 0 || shard.status !== 'passed')
      && crashManifest.verify?.passed !== true,
    `stdout=${crashRun.stdout?.slice(-1400)}\nstderr=${crashRun.stderr?.slice(-800)}`,
  )

  // ---------------------------------------------------------------------------
  // Verifier fault matrix using realistic clones of CLI outputs
  // ---------------------------------------------------------------------------
  function verifyExpectation(
    id: string,
    description: string,
    runDir: string,
    baseline: string,
    expectation: {
      expectPass?: boolean
      codePattern?: RegExp
      extraArgs?: string[]
      fixture?: string
      timeout?: number
    } = {},
  ) {
    const args = ['--run', runDir, '--baseline', baseline, '--formal', '--json', ...(expectation.extraArgs ?? [])]
    const run = runVerify(expectation.fixture ?? greenFixture, args, expectation.timeout ?? 60_000)
    const json = parseJsonOutput(run.stdout)
    const passExpected = expectation.expectPass === true
    let pass = passExpected
      ? run.status === 0 && json?.ok === true && json?.equivalent === true && json?.verdict === 'equivalent'
      : run.status !== 0 && json?.equivalent !== true && json?.verdict !== 'equivalent' && errorCodes(json).length > 0
    if (pass && !passExpected && expectation.codePattern) {
      pass = hasCode(json, expectation.codePattern)
    }
    const codes = errorCodes(json)
    record(
      'matrix',
      id,
      description,
      passExpected
        ? 'exit=0 equivalent=true'
        : `exit!=0 equivalent=false${expectation.codePattern ? ` code~/${expectation.codePattern.source}/` : ''}`,
      `exit=${run.status} ${errorSummary(json)}${codes.length ? ` [${codes.slice(0, 10).join(',')}]` : ''}`,
      pass,
      `stdout=${run.stdout?.slice(0, 1400)}\nstderr=${run.stderr?.slice(0, 700)}`,
    )
    return { run, json }
  }

  // 1. missing baseline directory
  verifyExpectation(
    'missing-baseline-dir',
    'formal verification is rejected when the baseline directory is missing',
    shardDir,
    join(runsRoot, 'does-not-exist'),
    { codePattern: /baseline|manifest_missing/ },
  )

  // 2. same run as baseline
  verifyExpectation(
    'same-run-id',
    'the same run cannot be its own baseline',
    baselineDir,
    baselineDir,
    { codePattern: /same_run_id/ },
  )

  // 3. non-serial/non-formal baseline mode
  {
    const dir = join(clonesRoot, 'baseline-wrong-mode')
    const manifest = cloneRun(baselineDir, dir)
    manifest.mode = 'concurrency'
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('baseline-wrong-mode', 'a non-serial mode baseline cannot be used for formal verification', shardDir, dir, {
      codePattern: /wrong_baseline_mode/,
    })
  }

  // 4. baseline contains skip
  {
    const dir = join(clonesRoot, 'baseline-with-skip')
    const manifest = cloneRun(baselineDir, dir)
    mutateReports(dir, manifest, (records) => {
      const first = records.find(record => record.type === 'case')
      if (first) {
        first.outcome = 'skip'
        first.passed = false
        first.skip = 'synthetic skip'
      }
      renormalizeReport(records, manifest)
    })
    verifyExpectation('baseline-with-skip', 'a baseline with skipped tests cannot be used as a green baseline', shardDir, dir, {
      codePattern: /baseline_not_green|baseline_test_skipped/,
    })
  }

  // 5. dynamic case decrease 4 -> 2
  {
    const dir = join(clonesRoot, 'dynamic-decrease')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records, shard) => {
      if (shard.index === 0) {
        for (let index = records.length - 1; index >= 0; index--) {
          if (records[index].type === 'case') records.splice(index, 1)
        }
      }
      renormalizeReport(records, manifest)
    })
    verifyExpectation('dynamic-case-decrease', 'dynamic case count decrease (4 to 2) is rejected', dir, baselineDir, {
      codePattern: /missing_case/,
    })
  }

  // 6. run_complete.success=false contradiction
  {
    const dir = join(clonesRoot, 'run-complete-success-false')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const complete = records.find(record => record.type === 'run_complete')
      if (complete) complete.success = false
    })
    verifyExpectation('run-complete-success-false', 'run_complete.success=false must be rejected even if everything else passes', dir, baselineDir, {
      codePattern: /run_complete_failed|run_summary_run_complete_mismatch/,
    })
  }

  // 7. run_summary vs run_complete contradiction
  {
    const dir = join(clonesRoot, 'run-summary-contradiction')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const summary = records.find(record => record.type === 'run_summary')
      if (summary) summary.success = false
    })
    verifyExpectation('run-summary-contradiction', 'contradiction between run_summary.success and run_complete is rejected', dir, baselineDir, {
      codePattern: /run_summary_failed|run_summary_run_complete_mismatch/,
    })
  }

  // 8. file_summary success contradiction
  {
    const dir = join(clonesRoot, 'file-summary-success-false')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const summary = records.find(record => record.type === 'file_summary')
      if (summary) summary.success = false
    })
    verifyExpectation('file-summary-success-false', 'file_summary.success=false contradicting a passing file is rejected', dir, baselineDir, {
      codePattern: /file_outcome_inconsistent/,
    })
  }

  // 9. file_summary counts keys missing
  {
    const dir = join(clonesRoot, 'file-summary-counts-missing')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const summary = records.find(record => record.type === 'file_summary')
      if (summary) summary.counts = {}
    })
    verifyExpectation('file-summary-counts-missing', 'missing file_summary.counts fields are rejected', dir, baselineDir, {
      codePattern: /report_counts_mismatch/,
    })
  }

  // 10. duplicate case record
  {
    const dir = join(clonesRoot, 'duplicate-case')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const index = records.findIndex(record => record.type === 'case')
      if (index >= 0) records.splice(index + 1, 0, { ...records[index] })
      renormalizeReport(records, manifest)
    })
    verifyExpectation('duplicate-case', 'fully duplicate case records within the same file are rejected', dir, baselineDir, {
      codePattern: /duplicate_case/,
    })
  }

  // 11. new skip vs baseline
  {
    const dir = join(clonesRoot, 'new-skip')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const first = records.find(record => record.type === 'case')
      if (first) {
        first.outcome = 'skip'
        first.passed = false
        first.skip = 'synthetic skip'
      }
      renormalizeReport(records, manifest)
    })
    verifyExpectation('new-skip', 'new skipped tests relative to the baseline are rejected', dir, baselineDir, {
      codePattern: /new_skip|test_skipped/,
    })
  }

  // 12. shard nonzero exit with green-looking report
  {
    const dir = join(clonesRoot, 'shard-nonzero-exit')
    const manifest = cloneRun(shardDir, dir)
    manifest.shards[0].exitCode = 3221226505
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('shard-nonzero-exit', 'nonzero shard process exit is rejected even if the report passes', dir, baselineDir, {
      codePattern: /shard_nonzero_exit|manifest_nonzero_exit/,
    })
  }

  // 13. shard signalled
  {
    const dir = join(clonesRoot, 'shard-signal')
    const manifest = cloneRun(shardDir, dir)
    manifest.shards[0].signal = 'SIGKILL'
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('shard-signal', 'a shard terminated by a signal is rejected', dir, baselineDir, {
      codePattern: /shard_signalled/,
    })
  }

  // 14. report truncated (missing run_complete)
  {
    const dir = join(clonesRoot, 'report-truncated')
    const manifest = cloneRun(shardDir, dir)
    const path = manifest.shards[0].reportFile
    const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
    lines.pop()
    writeFileSync(path, `${lines.join('\n')}\n`, 'utf8')
    verifyExpectation('report-truncated', 'a truncated report missing run_complete is rejected', dir, baselineDir, {
      codePattern: /report_incomplete|report_extra_after_complete/,
    })
  }

  // 15. malformed report JSON
  {
    const dir = join(clonesRoot, 'report-malformed')
    const manifest = cloneRun(shardDir, dir)
    const path = manifest.shards[0].reportFile
    const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(line => line.trim().length > 0)
    lines[Math.min(2, lines.length - 1)] = '{not valid json'
    writeFileSync(path, `${lines.join('\n')}\n`, 'utf8')
    verifyExpectation('report-malformed', 'a report with a corrupted JSON line is rejected', dir, baselineDir, {
      codePattern: /report_invalid_json/,
    })
  }

  // 16. empty report
  {
    const dir = join(clonesRoot, 'report-empty')
    const manifest = cloneRun(shardDir, dir)
    writeFileSync(manifest.shards[0].reportFile, '', 'utf8')
    verifyExpectation('report-empty', 'an empty report file is rejected', dir, baselineDir, {
      codePattern: /report_incomplete/,
    })
  }

  // 17. stale runId mixed into report
  {
    const dir = join(clonesRoot, 'stale-run-id')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const first = records.find(record => record.type === 'case')
      if (first) first.runId = 'stale-old-run-id'
    })
    verifyExpectation('stale-run-id', 'a report mixed with stale runId records is rejected', dir, baselineDir, {
      codePattern: /stale_report/,
    })
  }

  // 18. environment mismatch
  {
    const dir = join(clonesRoot, 'environment-mismatch')
    const manifest = cloneRun(shardDir, dir)
    manifest.environment.node = 'v0.0.0-synthetic'
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('environment-mismatch', 'runtime environment mismatch with the baseline is rejected', dir, baselineDir, {
      codePattern: /environment_mismatch|report_environment_mismatch/,
    })
  }

  // 19. manifest product digest conflict
  {
    const dir = join(clonesRoot, 'manifest-digest-conflict')
    const manifest = cloneRun(shardDir, dir)
    manifest.environment.productDigest = 'other-product-digest'
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('manifest-digest-conflict', 'manifest/productDigest conflict with the report and baseline is rejected', dir, baselineDir, {
      codePattern: /manifest_digest_conflict|product_digest_mismatch|environment_mismatch/,
    })
  }

  // 20. duplicate shard index
  {
    const dir = join(clonesRoot, 'duplicate-shard')
    const manifest = cloneRun(shardDir, dir)
    manifest.shards.push(JSON.parse(JSON.stringify(manifest.shards[1])))
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('duplicate-shard', 'a manifest with duplicate shard indexes is rejected', dir, baselineDir, {
      codePattern: /duplicate_shard_index|duplicate_report_file/,
    })
  }

  // 21. missing shard entry
  {
    const dir = join(clonesRoot, 'missing-shard')
    const manifest = cloneRun(shardDir, dir)
    manifest.shards = manifest.shards.filter((shard: any) => shard.index === 0)
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('missing-shard', 'a manifest missing shards is rejected', dir, baselineDir, {
      codePattern: /missing_shard|missing_file/,
    })
  }

  // 22. cleanup blocking failure
  {
    const dir = join(clonesRoot, 'cleanup-failure')
    const manifest = cloneRun(shardDir, dir)
    manifest.cleanup = { ok: false, errors: ['synthetic cleanup failure'], checkedAt: new Date().toISOString() }
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('cleanup-failure', 'a blocking cleanup failure is rejected', dir, baselineDir, {
      codePattern: /cleanup_failed/,
    })
  }

  // 23. non-blocking cleanup warning is allowed
  {
    const dir = join(clonesRoot, 'cleanup-nonblocking')
    const manifest = cloneRun(shardDir, dir)
    manifest.cleanups = Array.isArray(manifest.cleanups) ? manifest.cleanups : []
    manifest.cleanups.push({ name: 'observer-note', ok: false, blocking: false, detail: 'synthetic non-blocking note' })
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('cleanup-nonblocking-allowed', 'a non-blocking cleanup warning does not by itself reject a formal pass', dir, baselineDir, {
      expectPass: true,
    })
  }

  // 24. extra case relative to baseline
  {
    const dir = join(clonesRoot, 'extra-case')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records, shard) => {
      if (shard.index !== 0) return
      const targetFile = shard.files[0]
      const completeIndex = records.findIndex(record => record.type === 'file_complete' && record.file === targetFile)
      const extra = {
        schemaVersion: 1,
        runId: manifest.runId,
        shardId: shard.index,
        shardCount: manifest.shardCount,
        type: 'case',
        kind: 'test',
        file: targetFile,
        name: 'injected extra',
        path: ['injected extra'],
        fullName: 'injected extra',
        line: 999,
        column: 1,
        nesting: 0,
        occurrence: 1,
        outcome: 'pass',
        durationMs: 1,
        passed: true,
      }
      records.splice(completeIndex >= 0 ? completeIndex : records.length - 1, 0, extra)
      renormalizeReport(records, manifest)
    })
    verifyExpectation('extra-case', 'a case not present in the baseline is rejected', dir, baselineDir, {
      codePattern: /extra_case/,
    })
  }

  // 25. missing manifest
  {
    const dir = join(clonesRoot, 'missing-manifest')
    cloneRun(shardDir, dir)
    rmSync(join(dir, 'manifest.json'), { force: true })
    verifyExpectation('missing-manifest', 'a run directory missing manifest is rejected', dir, baselineDir, {
      codePattern: /manifest_missing/,
    })
  }

  // 26. missing report file
  {
    const dir = join(clonesRoot, 'missing-report')
    const manifest = cloneRun(shardDir, dir)
    rmSync(manifest.shards[0].reportFile, { force: true })
    verifyExpectation('missing-report', 'a missing shard report file is rejected', dir, baselineDir, {
      codePattern: /report_missing/,
    })
  }

  // 27. file hash mismatch / file set digest mismatch
  {
    const dir = join(clonesRoot, 'file-hash-mismatch')
    const manifest = cloneRun(shardDir, dir)
    const firstFile = manifest.files[0]
    manifest.fileHashes[firstFile] = '0'.repeat(64)
    writeJson(join(dir, 'manifest.json'), manifest)
    verifyExpectation('file-hash-mismatch', 'a file hash inconsistent with the file set digest is rejected', dir, baselineDir, {
      codePattern: /fileset_digest_mismatch|file_hash_mismatch|manifest_hash_conflict/,
    })
  }

  // 28. file_complete nonzero exit with pass outcome
  {
    const dir = join(clonesRoot, 'file-complete-nonzero')
    const manifest = cloneRun(shardDir, dir)
    mutateReports(dir, manifest, (records) => {
      const complete = records.find(record => record.type === 'file_complete')
      if (complete) complete.exitCode = 7
    })
    verifyExpectation('file-complete-nonzero', 'a file_complete nonzero exit is rejected even when outcome=pass', dir, baselineDir, {
      codePattern: /file_nonzero_exit/,
    })
  }

  // 29. report file non-JSON / missing run_summary maybe already covered
  // ---------------------------------------------------------------------------
  // N01 support.ts dynamic checks (temp services only)
  // ---------------------------------------------------------------------------
  try {
    const support = await import(pathToFileURL(join(repoRoot, 'tests', 'support.ts')).href)
    const created: string[] = []

    // Default silent
    {
      const h = await support.harness()
      created.push(h.dir)
      const app = await support.serve(h.dir)
      record(
        'n01',
        'support-default-silent',
        'tests/support.ts serve defaults to silent notification mode with logs inside a temp directory',
        `notificationMode=silent log inside temp dir`,
        `mode=${app.notificationMode} log=${String(app.notificationLogPath).includes(h.dir) ? 'inside-temp' : 'outside-temp'}`,
        app.notificationMode === 'silent'
          && typeof app.notificationLogPath === 'string'
          && app.notificationLogPath.startsWith(h.dir)
          && /^http:\/\/127\.0\.0\.1:\d+/.test(app.baseUrl),
      )
      await app.stop()
      await h.cleanup()
      record(
        'n01',
        'support-temp-cleanup',
        'the temporary directory is cleaned up after the temporary service stops',
        'the temporary directory does not exist',
        existsSync(h.dir) ? 'still-exists' : 'removed',
        !existsSync(h.dir),
      )
    }

    // Explicit undefined stays silent
    {
      const h = await support.harness()
      created.push(h.dir)
      const app = await support.serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: undefined })
      record(
        'n01',
        'support-explicit-undefined-silent',
        'an explicit undefined notification setting remains silent',
        'notificationMode=silent',
        `mode=${app.notificationMode}`,
        app.notificationMode === 'silent',
      )
      await app.stop()
      await h.cleanup()
      created.splice(created.indexOf(h.dir), 1)
    }

    // Explicit record keeps record mode with local log
    {
      const h = await support.harness()
      created.push(h.dir)
      const app = await support.serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: 'record' })
      record(
        'n01',
        'support-record-local-log',
        'explicit record mode stays record with logs in a temp directory',
        'notificationMode=record logPath=<temp>/test-notifications.jsonl',
        `mode=${app.notificationMode} log=${basename(String(app.notificationLogPath))} inside=${String(app.notificationLogPath).startsWith(h.dir)}`,
        app.notificationMode === 'record'
          && String(app.notificationLogPath) === join(h.dir, 'test-notifications.jsonl'),
      )
      await app.stop()
      await h.cleanup()
      created.splice(created.indexOf(h.dir), 1)
    }

    // Invalid values fail before spawn
    for (const invalid of ['', 'bogus', null as unknown as string]) {
      const h = await support.harness()
      created.push(h.dir)
      let threw = false
      let message = ''
      try {
        await support.serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: invalid })
      } catch (error) {
        threw = true
        message = error instanceof Error ? error.message : String(error)
      }
      record(
        'n01',
        `support-invalid-${invalid === '' ? 'empty' : invalid === null ? 'null' : 'unknown'}`,
        'an invalid notification mode is rejected before spawning the child process',
        'throws with mode error',
        `threw=${threw} message=${message.slice(0, 120)}`,
        threw && /OCTODAY_TEST_NOTIFICATIONS/.test(message),
      )
      await h.cleanup()
      created.splice(created.indexOf(h.dir), 1)
    }

    for (const dir of created) {
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
    }
  } catch (error) {
    record(
      'n01',
      'support-dynamic-checks',
      'tests/support.ts isolation checks run',
      'all pass',
      `error: ${error instanceof Error ? error.message : String(error)}`,
      false,
    )
  }

  // ---------------------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------------------
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
  const passed = results.filter(result => result.pass).length
  console.log(`\n[summary] passed=${passed} failed=${failures.length} total=${results.length} elapsed=${elapsed}s`)
  if (failures.length > 0) {
    console.log('[summary] failed checks:')
    for (const failure of failures) console.log(`  - ${failure.group} :: ${failure.id} :: expected=${failure.expected} actual=${failure.actual}`)
  }
  process.exitCode = failures.length > 0 ? 1 : 0
} catch (error) {
  console.error(`[fatal] ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 2
} finally {
  try {
    rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5 })
  } catch {}
}
