import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const SCRIPT_FILES = [
  'browser-tests.ts',
  'browser-tests-core.ts',
  'browser-tests-durations.ts',
  'browser-test-reporter.ts',
  'browser-test-verify.ts',
  'browser-test-report-shared.ts',
  'test-resource-registry.ts',
  'browser-tests-serial-groups.json',
]
const SPEC_NAMES = ['alpha', 'beta'] as const

function specSource(name: string): string {
  return [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    `test('${name} passes', () => { assert.equal(1, 1) })`,
    `test('${name} second', () => { assert.ok(true) })`,
    '',
  ].join('\n')
}

async function createFixture(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'octoday-browser-verify-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'scripts'), { recursive: true })
  await mkdir(join(dir, 'tests', 'browser'), { recursive: true })
  for (const file of SCRIPT_FILES) {
    await copyFile(join(repoRoot, 'scripts', file), join(dir, 'scripts', file))
  }
  await copyFile(join(repoRoot, 'package.json'), join(dir, 'package.json'))
  await copyFile(join(repoRoot, 'pnpm-lock.yaml'), join(dir, 'pnpm-lock.yaml'))
  for (const name of SPEC_NAMES) {
    await writeFile(join(dir, 'tests', 'browser', `${name}.spec.ts`), specSource(name), 'utf8')
  }
  return dir
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'OCTODAY_TEST_NOTIFICATIONS', 'OCTODAY_TEST_NOTIFICATIONS_LOG', 'OCTODAY_DISABLE_COLLAB_NOTICES',
    'OCTODAY_TEST_DESKTOP_LOG', 'OCTODAY_TEST_ENV_PROBE',
  ]) delete env[key]
  return env
}

function runRunner(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [join(cwd, 'scripts', 'browser-tests.ts'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: cleanEnv(),
  })
}

function runVerify(cwd: string, args: string[]) {
  const result = spawnSync(process.execPath, [join(cwd, 'scripts', 'browser-test-verify.ts'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: cleanEnv(),
  })
  let json: Record<string, any> | null = null
  try {
    json = JSON.parse(result.stdout) as Record<string, any>
  } catch {
    json = null
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json }
}

async function readManifest(runDir: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(join(runDir, 'manifest.json'), 'utf8')) as Record<string, any>
}

async function mutateReportToSkip(runDir: string): Promise<void> {
  const manifest = await readManifest(runDir)
  const reportPath = manifest.shards[0].reportFile as string
  const lines = (await readFile(reportPath, 'utf8')).split(/\r?\n/).filter(line => line.trim().length > 0)
  const records = lines.map(line => JSON.parse(line) as Record<string, any>)
  const target = records.find(record => record.type === 'case' && record.outcome === 'pass')
  assert.ok(target, 'diagnostic report must contain a passing case to mutate')
  target.outcome = 'skip'
  target.skip = 'diagnostic-mutation'
  for (const summary of records.filter(record => record.type === 'file_summary' && record.file === target.file)) {
    summary.counts.passed -= 1
    summary.counts.skipped += 1
  }
  for (const record of records.filter(record => record.type === 'run_summary')) {
    record.counts.passed -= 1
    record.counts.skipped += 1
  }
  for (const record of records.filter(record => record.type === 'run_complete')) {
    record.counts.passed -= 1
    record.counts.skipped += 1
    record.runSummary.counts.passed -= 1
    record.runSummary.counts.skipped += 1
  }
  await writeFile(reportPath, `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
}

test('Real CLI: a diagnostic concurrency report cannot be upgraded to formal equivalence by --formal, and diagnostic comparison keeps a diagnostic verdict', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'baseline-serial')
  const serial = runRunner(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(serial.status, 0, `${serial.stdout}\n${serial.stderr}`)
  const baselineManifest = await readManifest(baselineDir)
  assert.equal(baselineManifest.mode, 'serial')
  assert.equal(baselineManifest.acceptance.mode, 'formal')
  assert.equal(baselineManifest.acceptance.formalEquivalence, true)
  assert.equal(baselineManifest.verify.passed, true)

  const diagnosticDir = join(fixture, 'concurrency-diagnostic')
  const concurrency = runRunner(fixture, [
    '--mode', 'concurrency', '--concurrency', '2', '--diagnostic', '--out', diagnosticDir,
  ])
  assert.equal(concurrency.status, 0, `${concurrency.stdout}\n${concurrency.stderr}`)
  const diagnosticManifest = await readManifest(diagnosticDir)
  assert.equal(diagnosticManifest.mode, 'concurrency')
  assert.equal(diagnosticManifest.acceptance.mode, 'diagnostic')
  assert.equal(diagnosticManifest.acceptance.formalEquivalence, false)
  assert.equal(diagnosticManifest.verify.passed, true)

  // Primary regression: diagnostic concurrency run + valid green serial baseline + --formal.
  const rejected = runVerify(fixture, ['--run', diagnosticDir, '--baseline', baselineDir, '--formal', '--json'])
  assert.equal(rejected.status, 1, `${rejected.stdout}\n${rejected.stderr}`)
  assert.ok(rejected.json, `expected JSON output, got ${rejected.stdout}\n${rejected.stderr}`)
  assert.equal(rejected.json.ok, false)
  assert.equal(rejected.json.equivalent, false)
  assert.equal(rejected.json.comparison, 'diagnostic')
  assert.equal(rejected.json.verdict, 'failed')
  assert.equal(rejected.json.formalRequested, true)
  assert.equal(rejected.json.runFormalEligible, false)
  assert.equal(rejected.json.baselineFormalEligible, true)
  assert.ok((rejected.json.errors as Array<{ code: string }>).some(error => error.code === 'run_not_formal'))
  assert.ok((rejected.json.runNotFormalReasons as string[]).some(reason => reason.includes('mode=concurrency')))
  assert.ok((rejected.json.runNotFormalReasons as string[]).some(reason => reason.includes('acceptance.mode=diagnostic')))

  // Same inputs without --formal: diagnostic comparison with no differences exits 0 but stays non-formal.
  const diagnosticCompare = runVerify(fixture, ['--run', diagnosticDir, '--baseline', baselineDir, '--json'])
  assert.equal(diagnosticCompare.status, 0, `${diagnosticCompare.stdout}\n${diagnosticCompare.stderr}`)
  assert.equal(diagnosticCompare.json?.ok, true)
  assert.equal(diagnosticCompare.json?.equivalent, false)
  assert.equal(diagnosticCompare.json?.comparison, 'diagnostic')
  assert.equal(diagnosticCompare.json?.verdict, 'diagnostic')
  assert.equal(diagnosticCompare.json?.runFormalEligible, false)
  assert.equal(diagnosticCompare.json?.baselineFormalEligible, true)
  assert.deepEqual(diagnosticCompare.json?.differences, [])
  const warnings = ((diagnosticCompare.json?.warnings ?? []) as Array<{ code: string }>).map(warning => warning.code)
  assert.ok(warnings.includes('run_not_formal'))
  assert.ok(warnings.includes('diagnostic_comparison'))

  // No baseline diagnostic still only validates structure and never claims formal equivalence.
  const noBaseline = runVerify(fixture, ['--run', diagnosticDir, '--json'])
  assert.equal(noBaseline.status, 0, `${noBaseline.stdout}\n${noBaseline.stderr}`)
  assert.equal(noBaseline.json?.comparison, 'diagnostic')
  assert.equal(noBaseline.json?.equivalent, false)
  assert.equal(noBaseline.json?.verdict, 'diagnostic')
  assert.ok(((noBaseline.json?.warnings ?? []) as Array<{ code: string }>).some(warning => warning.code === 'diagnostic_only'))

  // Diagnostic comparison with a real difference: details listed, verdict stays diagnostic, exit 1.
  await mutateReportToSkip(diagnosticDir)
  const diffCompare = runVerify(fixture, ['--run', diagnosticDir, '--baseline', baselineDir, '--json'])
  assert.equal(diffCompare.status, 1, `${diffCompare.stdout}\n${diffCompare.stderr}`)
  assert.equal(diffCompare.json?.ok, false)
  assert.equal(diffCompare.json?.comparison, 'diagnostic')
  assert.equal(diffCompare.json?.equivalent, false)
  assert.equal(diffCompare.json?.verdict, 'diagnostic')
  assert.deepEqual(diffCompare.json?.errors, [])
  const differences = (diffCompare.json?.differences ?? []) as Array<{ code: string }>
  assert.ok(differences.some(issue => issue.code === 'new_skip'))
  assert.ok(((diffCompare.json?.warnings ?? []) as Array<{ code: string }>).some(warning => warning.code === 'test_skipped'))

  const diffFormal = runVerify(fixture, ['--run', diagnosticDir, '--baseline', baselineDir, '--formal', '--json'])
  assert.equal(diffFormal.status, 1, `${diffFormal.stdout}\n${diffFormal.stderr}`)
  assert.equal(diffFormal.json?.equivalent, false)
  assert.equal(diffFormal.json?.comparison, 'diagnostic')
  assert.ok((diffFormal.json?.errors as Array<{ code: string }>).some(error => error.code === 'run_not_formal'))
  assert.ok(((diffFormal.json?.differences ?? []) as Array<{ code: string }>).some(issue => issue.code === 'new_skip'))

  // Formal shard run + valid formal baseline + --formal stays equivalent and exits 0.
  const formalShardDir = join(fixture, 'formal-shard')
  const formalShard = runRunner(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--out', formalShardDir,
  ])
  assert.equal(formalShard.status, 0, `${formalShard.stdout}\n${formalShard.stderr}`)
  const formalShardManifest = await readManifest(formalShardDir)
  assert.equal(formalShardManifest.acceptance.mode, 'formal')
  assert.equal(formalShardManifest.acceptance.formalEquivalence, true)
  assert.equal(formalShardManifest.verify.passed, true)
  const formalVerify = runVerify(fixture, ['--run', formalShardDir, '--baseline', baselineDir, '--formal', '--json'])
  assert.equal(formalVerify.status, 0, `${formalVerify.stdout}\n${formalVerify.stderr}`)
  assert.equal(formalVerify.json?.ok, true)
  assert.equal(formalVerify.json?.equivalent, true)
  assert.equal(formalVerify.json?.comparison, 'formal')
  assert.equal(formalVerify.json?.verdict, 'equivalent')
  assert.equal(formalVerify.json?.formalRequested, true)
  assert.equal(formalVerify.json?.runFormalEligible, true)
  assert.equal(formalVerify.json?.baselineFormalEligible, true)
  assert.deepEqual(formalVerify.json?.differences, [])

  // Formal shard run against the (mutated) diagnostic concurrency report as baseline must be rejected.
  const wrongBaseline = runVerify(fixture, ['--run', formalShardDir, '--baseline', diagnosticDir, '--formal', '--json'])
  assert.equal(wrongBaseline.status, 1, `${wrongBaseline.stdout}\n${wrongBaseline.stderr}`)
  assert.equal(wrongBaseline.json?.ok, false)
  assert.equal(wrongBaseline.json?.equivalent, false)
  assert.equal(wrongBaseline.json?.comparison, 'diagnostic')
  assert.equal(wrongBaseline.json?.verdict, 'failed')
  assert.equal(wrongBaseline.json?.runFormalEligible, true)
  assert.equal(wrongBaseline.json?.baselineFormalEligible, false)
  assert.ok((wrongBaseline.json?.errors as Array<{ code: string }>).some(error => error.code === 'wrong_baseline_mode'))

  // Explicit --formal without baseline is rejected as a usage error.
  const missingBaseline = spawnSync(process.execPath, [join(fixture, 'scripts', 'browser-test-verify.ts'), '--run', formalShardDir, '--formal', '--json'], {
    cwd: fixture, encoding: 'utf8', timeout: 60_000, env: cleanEnv(),
  })
  assert.equal(missingBaseline.status, 2)
  assert.match(missingBaseline.stderr, /--formal/)
})
