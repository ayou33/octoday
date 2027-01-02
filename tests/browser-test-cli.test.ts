import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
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
const SPEC_NAMES = ['alpha', 'beta', 'gamma', 'delta'] as const

function defaultSpec(name: string): string {
  return [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    `test('${name} passes', () => {`,
    "  assert.equal(process.env.OCTODAY_TEST_NOTIFICATIONS, 'silent')",
    "  assert.equal(process.env.OCTODAY_DISABLE_COLLAB_NOTICES, '1')",
    '  assert.equal(1, 1)',
    '})',
    '',
  ].join('\n')
}

function timingSpec(name: string, logPath: string): string {
  return [
    "import { test } from 'node:test'",
    "import { appendFileSync } from 'node:fs'",
    `test('${name} timing', async () => {`,
    `  const logPath = ${JSON.stringify(logPath)}`,
    "  appendFileSync(logPath, `start ${process.pid} ${process.env.OCTODAY_TEST_SHARD_ID ?? '?'} ${Date.now()}\\n`)",
    '  await new Promise(resolve => setTimeout(resolve, 350))',
    "  appendFileSync(logPath, `end ${process.pid} ${process.env.OCTODAY_TEST_SHARD_ID ?? '?'} ${Date.now()}\\n`)",
    '})',
    '',
  ].join('\n')
}

interface FixtureOptions {
  timingLog?: string
  specDir?: string
  specs?: Record<string, string>
}

async function createFixture(t: TestContext, options: FixtureOptions = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'octoday-browser-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'scripts'), { recursive: true })
  const specDir = options.specDir ?? join(dir, 'tests', 'browser')
  await mkdir(specDir, { recursive: true })
  for (const file of SCRIPT_FILES) {
    await copyFile(join(repoRoot, 'scripts', file), join(dir, 'scripts', file))
  }
  await copyFile(join(repoRoot, 'package.json'), join(dir, 'package.json'))
  await copyFile(join(repoRoot, 'pnpm-lock.yaml'), join(dir, 'pnpm-lock.yaml'))
  if (options.specs) {
    for (const [name, content] of Object.entries(options.specs)) {
      await writeFile(join(specDir, name), content, 'utf8')
    }
  } else {
    for (const name of SPEC_NAMES) {
      const content = options.timingLog ? timingSpec(name, options.timingLog) : defaultSpec(name)
      await writeFile(join(specDir, `${name}.spec.ts`), content, 'utf8')
    }
  }
  return dir
}

function runCli(cwd: string, args: string[], timeout = 90_000, extraEnv: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'OCTODAY_TEST_NOTIFICATIONS', 'OCTODAY_TEST_NOTIFICATIONS_LOG', 'OCTODAY_DISABLE_COLLAB_NOTICES',
    'OCTODAY_TEST_DESKTOP_LOG', 'OCTODAY_TEST_ENV_PROBE',
  ]) delete env[key]
  return spawnSync(process.execPath, [join(cwd, 'scripts', 'browser-tests.ts'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...env, ...extraEnv },
  })
}

function readJson<T = Record<string, any>>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function mutateReport(reportPath: string, mutate: (records: Array<Record<string, any>>) => void): void {
  const records = readFileSync(reportPath, 'utf8')
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as Record<string, any>)
  mutate(records)
  writeFileSync(reportPath, `${records.map(record => JSON.stringify(record)).join('\n')}\n`)
}

function recomputeRunComplete(records: Array<Record<string, any>>): void {
  const cases = records.filter(record => record.type === 'case')
  const complete = records.find(record => record.type === 'run_complete')
  if (!complete) return
  const counts = complete.counts as Record<string, number>
  counts.passed = cases.filter(record => record.outcome === 'pass').length
  counts.failed = cases.filter(record => record.outcome === 'fail').length
  counts.skipped = cases.filter(record => record.outcome === 'skip').length
  complete.success = counts.failed === 0 && counts.skipped === 0
}

async function cloneBaseline(
  source: string,
  target: string,
  mutate?: (manifest: Record<string, any>, reportPath: string) => void,
): Promise<void> {
  await cp(source, target, { recursive: true })
  const manifestPath = join(target, 'manifest.json')
  const manifest = readJson(manifestPath)
  const dirFor: Record<string, string> = {
    reportFile: 'reports',
    durationsFile: 'reports',
    stdoutFile: 'logs',
    stderrFile: 'logs',
    notificationLogFile: 'logs',
  }
  for (const shard of manifest.shards ?? []) {
    for (const [key, subdir] of Object.entries(dirFor)) {
      if (typeof shard[key] === 'string') {
        shard[key] = join(target, subdir, basename(shard[key]))
      }
    }
  }
  const reportPath = manifest.shards?.[0]?.reportFile as string
  if (mutate) mutate(manifest, reportPath)
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

function overlapMax(events: Array<{ time: number; delta: number }>): number {
  let active = 0
  let max = 0
  for (const event of events.sort((a, b) => (a.time - b.time) || (a.delta - b.delta))) {
    active += event.delta
    if (active > max) max = active
  }
  return max
}

test('Formal mode fails clearly with guidance when the baseline is missing; diagnostic mode succeeds without a baseline and marks itself non-formal', async t => {
  const fixture = await createFixture(t)
  const formalOut = join(fixture, 'formal-missing-baseline')
  const formal = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2', '--out', formalOut,
  ])
  assert.equal(formal.status, 2)
  assert.match(formal.stderr, /--baseline/)
  assert.match(formal.stderr, /--diagnostic/)
  assert.equal(existsSync(formalOut), false)

  const concurrencyOut = join(fixture, 'concurrency-formal')
  const formalConcurrency = runCli(fixture, ['--mode', 'concurrency', '--concurrency', '2', '--out', concurrencyOut])
  assert.equal(formalConcurrency.status, 2)
  assert.match(formalConcurrency.stderr, /concurrency/)
  assert.match(formalConcurrency.stderr, /serial groups/)
  assert.equal(existsSync(concurrencyOut), false)
  // Even with a baseline, concurrency cannot be formal because it cannot honor serial groups.
  const concurrencyBaselineDir = join(fixture, 'baseline-for-concurrency')
  const serialForConcurrency = runCli(fixture, ['--mode', 'serial', '--out', concurrencyBaselineDir])
  assert.equal(serialForConcurrency.status, 0, `${serialForConcurrency.stdout}\n${serialForConcurrency.stderr}`)
  const concurrencyWithBaselineOut = join(fixture, 'concurrency-formal-baseline')
  const formalConcurrencyWithBaseline = runCli(fixture, [
    '--mode', 'concurrency', '--concurrency', '2', '--baseline', concurrencyBaselineDir, '--out', concurrencyWithBaselineOut,
  ])
  assert.equal(formalConcurrencyWithBaseline.status, 2)
  assert.match(formalConcurrencyWithBaseline.stderr, /serial groups/)
  assert.equal(existsSync(concurrencyWithBaselineOut), false)
  // Diagnostic concurrency remains available for controlled concurrency sampling.
  const concurrencyDiagnosticOut = join(fixture, 'concurrency-diagnostic')
  const concurrencyDiagnostic = runCli(fixture, [
    '--mode', 'concurrency', '--concurrency', '2', '--diagnostic', '--out', concurrencyDiagnosticOut,
  ])
  assert.equal(concurrencyDiagnostic.status, 0, `${concurrencyDiagnostic.stdout}\n${concurrencyDiagnostic.stderr}`)
  const concurrencyManifest = readJson(join(concurrencyDiagnosticOut, 'manifest.json'))
  assert.equal(concurrencyManifest.acceptance.mode, 'diagnostic')
  assert.equal(concurrencyManifest.acceptance.formalEquivalence, false)
  assert.match(concurrencyDiagnostic.stdout, /non-formal equivalence acceptance/)

  const diagnosticOut = join(fixture, 'diagnostic')
  const diagnostic = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--diagnostic', '--out', diagnosticOut,
  ])
  assert.equal(diagnostic.status, 0, `${diagnostic.stdout}\n${diagnostic.stderr}`)
  assert.match(diagnostic.stdout, /Diagnostic mode/)
  assert.match(diagnostic.stdout, /non-formal equivalence acceptance/)
  assert.match(diagnostic.stdout, /no baseline comparison/)
  assert.match(diagnostic.stdout, /duration weight source=none/)
  const manifest = readJson(join(diagnosticOut, 'manifest.json'))
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.acceptance.mode, 'diagnostic')
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.baselineComparison, false)
  assert.equal(manifest.acceptance.baseline, null)
  assert.match(manifest.acceptance.note, /non-formal equivalence acceptance/)
  assert.match(manifest.acceptance.note, /no baseline comparison/)
  assert.equal(manifest.verify.baseline, null)
  assert.equal(manifest.verify.passed, true)
  assert.equal(manifest.durations.kind, 'none')
  assert.equal(manifest.durations.source, null)
  assert.equal(manifest.durations.matchedFiles, 0)
  assert.equal(manifest.shards.length, 2)
  const assigned = manifest.shards.flatMap((shard: any) => shard.files)
  assert.equal(assigned.length, SPEC_NAMES.length)
  assert.equal(new Set(assigned).size, SPEC_NAMES.length)
  for (const shard of manifest.shards) {
    assert.equal(shard.command[1], '--test')
    assert.equal(shard.command[2], '--test-concurrency=1')
    assert.equal(shard.status, 'passed')
  }
  assert.deepEqual(manifest.shards.map((shard: any) => shard.index), [0, 1])
})

test('A validated serial baseline enables formal shard equivalence acceptance, automatically derives scheduling durations, and supports diagnostic comparison', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'baseline-serial')
  const serial = runCli(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(serial.status, 0, `${serial.stdout}\n${serial.stderr}`)
  assert.match(serial.stdout, /Formal serial run/)
  const baseline = readJson(join(baselineDir, 'manifest.json'))
  assert.equal(baseline.mode, 'serial')
  assert.equal(baseline.status, 'passed')
  assert.equal(baseline.acceptance.mode, 'formal')
  assert.equal(baseline.acceptance.formalEquivalence, true)
  assert.equal(baseline.acceptance.baseline, null)
  assert.equal(baseline.verify.passed, true)
  assert.equal(Object.keys(baseline.fileDurations).length, SPEC_NAMES.length)

  const runDir = join(fixture, 'formal-shard')
  const formal = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--out', runDir,
  ])
  assert.equal(formal.status, 0, `${formal.stdout}\n${formal.stderr}`)
  assert.match(formal.stdout, /Baseline validation passed/)
  assert.match(formal.stdout, /Formal equivalence acceptance/)
  assert.match(formal.stdout, /duration weight source=baseline/)
  assert.match(formal.stdout, new RegExp(`baseline ${baselineDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
  const manifest = readJson(join(runDir, 'manifest.json'))
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.acceptance.mode, 'formal')
  assert.equal(manifest.acceptance.formalEquivalence, true)
  assert.equal(manifest.acceptance.baselineComparison, true)
  assert.equal(manifest.acceptance.baseline.validated, true)
  assert.equal(manifest.acceptance.baseline.path, baselineDir)
  assert.equal(manifest.acceptance.baseline.runId, baseline.runId)
  assert.equal(manifest.acceptance.baseline.mode, 'serial')
  assert.equal(manifest.acceptance.baseline.green, true)
  assert.equal(manifest.verify.ran, true)
  assert.equal(manifest.verify.passed, true)
  assert.equal(manifest.verify.baseline, baselineDir)
  assert.ok(manifest.verify.command.includes('--baseline'))
  assert.ok(manifest.verify.command.includes(baselineDir))
  assert.equal(manifest.durations.kind, 'baseline')
  assert.equal(manifest.durations.source, baselineDir)
  assert.equal(manifest.durations.error, null)
  assert.equal(manifest.durations.matchedFiles, SPEC_NAMES.length)
  assert.equal(manifest.durations.unknownFiles.length, 0)
  assert.equal(manifest.durations.strategy, 'duration')
  assert.equal(manifest.shards.length, 2)
  assert.notEqual(manifest.runId, baseline.runId)

  // Diagnostic run with a baseline still validates/compares but stays non-formal.
  const diagnosticDir = join(fixture, 'diagnostic-with-baseline')
  const diagnostic = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--diagnostic', '--baseline', baselineDir, '--out', diagnosticDir,
  ])
  assert.equal(diagnostic.status, 0, `${diagnostic.stdout}\n${diagnostic.stderr}`)
  assert.match(diagnostic.stdout, /Diagnostic mode/)
  assert.match(diagnostic.stdout, /non-formal equivalence acceptance/)
  assert.match(diagnostic.stdout, /must not be used as formal acceptance evidence/)
  const diagnosticManifest = readJson(join(diagnosticDir, 'manifest.json'))
  assert.equal(diagnosticManifest.acceptance.mode, 'diagnostic')
  assert.equal(diagnosticManifest.acceptance.formalEquivalence, false)
  assert.equal(diagnosticManifest.acceptance.baselineComparison, true)
  assert.equal(diagnosticManifest.acceptance.baseline.validated, true)
  assert.equal(diagnosticManifest.verify.baseline, baselineDir)
  assert.equal(diagnosticManifest.verify.passed, true)
})

test('Formal mode rejects missing, failed, skipped, non-serial, same-runId, environment-mismatched, and overlapping-directory baselines', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'baseline')
  const serial = runCli(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(serial.status, 0, `${serial.stdout}\n${serial.stderr}`)
  const baselineManifest = readJson(join(baselineDir, 'manifest.json'))

  const runFormal = (baseline: string, extra: string[] = [], outName = `reject-${Math.random().toString(36).slice(2)}`) => {
    const out = join(fixture, outName)
    return {
      out,
      result: runCli(fixture, [
        '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
        '--baseline', baseline, '--out', out, ...extra,
      ]),
    }
  }

  const missing = runFormal(join(fixture, 'does-not-exist'), [], 'reject-missing')
  assert.equal(missing.result.status, 2)
  assert.match(missing.result.stderr, /baseline_missing/)
  assert.equal(existsSync(missing.out), false)

  const diagnosticBaselineDir = join(fixture, 'baseline-diagnostic')
  const diagnosticBaseline = runCli(fixture, ['--mode', 'serial', '--diagnostic', '--out', diagnosticBaselineDir])
  assert.equal(diagnosticBaseline.status, 0, `${diagnosticBaseline.stdout}\n${diagnosticBaseline.stderr}`)
  const rejectedDiagnostic = runFormal(diagnosticBaselineDir, [], 'reject-diagnostic-baseline')
  assert.equal(rejectedDiagnostic.result.status, 2)
  assert.match(rejectedDiagnostic.result.stderr, /baseline_diagnostic/)

  const skippedDir = join(fixture, 'baseline-skipped')
  await cloneBaseline(baselineDir, skippedDir, (manifest, reportPath) => {
    mutateReport(reportPath, records => {
      const first = records.find(record => record.type === 'case')
      assert.ok(first)
      first.outcome = 'skip'
      recomputeRunComplete(records)
    })
    void manifest
  })
  const rejectedSkip = runFormal(skippedDir, [], 'reject-skipped')
  assert.equal(rejectedSkip.result.status, 2)
  assert.match(rejectedSkip.result.stderr, /baseline_skipped_case/)

  const failedDir = join(fixture, 'baseline-failed')
  await cloneBaseline(baselineDir, failedDir, (_manifest, reportPath) => {
    mutateReport(reportPath, records => {
      const first = records.find(record => record.type === 'case')
      assert.ok(first)
      first.outcome = 'fail'
      recomputeRunComplete(records)
    })
  })
  const rejectedFail = runFormal(failedDir, [], 'reject-failed')
  assert.equal(rejectedFail.result.status, 2)
  assert.match(rejectedFail.result.stderr, /baseline_failed_case/)

  const notSerialDir = join(fixture, 'baseline-shard')
  await cloneBaseline(baselineDir, notSerialDir, manifest => {
    manifest.mode = 'shard'
  })
  const rejectedSerial = runFormal(notSerialDir, [], 'reject-not-serial')
  assert.equal(rejectedSerial.result.status, 2)
  assert.match(rejectedSerial.result.stderr, /baseline_not_serial/)

  const incompleteDir = join(fixture, 'baseline-incomplete')
  await cloneBaseline(baselineDir, incompleteDir, manifest => {
    manifest.complete = false
    manifest.status = 'failed'
    manifest.exitCode = 1
  })
  const rejectedIncomplete = runFormal(incompleteDir, [], 'reject-incomplete')
  assert.equal(rejectedIncomplete.result.status, 2)
  assert.match(rejectedIncomplete.result.stderr, /baseline_not_complete/)

  const envDir = join(fixture, 'baseline-env')
  await cloneBaseline(baselineDir, envDir, manifest => {
    manifest.productDigest = 'other-digest'
    manifest.environment.productDigest = 'other-digest'
  })
  const rejectedEnv = runFormal(envDir, [], 'reject-env')
  assert.equal(rejectedEnv.result.status, 2)
  assert.match(rejectedEnv.result.stderr, /baseline_product_digest_mismatch|baseline_environment_mismatch/)

  const hashDir = join(fixture, 'baseline-hash')
  await cloneBaseline(baselineDir, hashDir, manifest => {
    manifest.fileHashes['tests/browser/alpha.spec.ts'] = '0'.repeat(64)
  })
  const rejectedHash = runFormal(hashDir, [], 'reject-hash')
  assert.equal(rejectedHash.result.status, 2)
  assert.match(rejectedHash.result.stderr, /baseline_file_hash_mismatch/)

  const sameId = runFormal(baselineDir, ['--run-id', baselineManifest.runId], 'reject-same-run-id')
  assert.equal(sameId.result.status, 2)
  assert.match(sameId.result.stderr, /baseline_same_run_id/)

  const overlapOut = join(baselineDir, 'nested-run')
  const overlap = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--out', overlapOut,
  ])
  assert.equal(overlap.status, 2)
  assert.match(overlap.stderr, /baseline_dir_overlap/)
  assert.equal(existsSync(overlapOut), false)
})

test('Historical durations are for scheduling only: a broken or missing source does not change the equivalence verdict and its source is recorded explicitly', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'baseline')
  const serial = runCli(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(serial.status, 0, `${serial.stdout}\n${serial.stderr}`)

  const missingDurations = join(fixture, 'missing-durations.json')
  const missingOut = join(fixture, 'missing-durations-run')
  const missing = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--durations', missingDurations, '--out', missingOut,
  ])
  assert.equal(missing.status, 0, `${missing.stdout}\n${missing.stderr}`)
  assert.match(missing.stderr, /affects shard scheduling only, not equivalence verification/)
  assert.match(missing.stdout, /duration weight source=explicit/)
  const missingManifest = readJson(join(missingOut, 'manifest.json'))
  assert.equal(missingManifest.verify.passed, true)
  assert.equal(missingManifest.acceptance.formalEquivalence, true)
  assert.equal(missingManifest.durations.kind, 'explicit')
  assert.equal(missingManifest.durations.error !== null, true)
  assert.equal(missingManifest.durations.matchedFiles, 0)
  assert.equal(missingManifest.durations.unknownFiles.length, SPEC_NAMES.length)

  const malformedDurations = join(fixture, 'bad-durations.json')
  await writeFile(malformedDurations, '{not-json', 'utf8')
  const malformedOut = join(fixture, 'malformed-durations-run')
  const malformed = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--durations', malformedDurations, '--out', malformedOut,
  ])
  assert.equal(malformed.status, 0, `${malformed.stdout}\n${malformed.stderr}`)
  const malformedManifest = readJson(join(malformedOut, 'manifest.json'))
  assert.equal(malformedManifest.verify.passed, true)
  assert.equal(malformedManifest.durations.error !== null, true)
  assert.equal(malformedManifest.acceptance.formalEquivalence, true)

  const partialDurations = join(fixture, 'partial-durations.json')
  await writeFile(partialDurations, JSON.stringify({ 'tests/browser/alpha.spec.ts': 5000 }), 'utf8')
  const partialOut = join(fixture, 'partial-durations-run')
  const partial = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--durations', partialDurations, '--out', partialOut,
  ])
  assert.equal(partial.status, 0, `${partial.stdout}\n${partial.stderr}`)
  const partialManifest = readJson(join(partialOut, 'manifest.json'))
  assert.equal(partialManifest.verify.passed, true)
  assert.equal(partialManifest.durations.kind, 'explicit')
  assert.equal(partialManifest.durations.error, null)
  assert.equal(partialManifest.durations.matchedFiles, 1)
  assert.equal(partialManifest.durations.unknownFiles.length, SPEC_NAMES.length - 1)
})

test('Independent verification failure exits non-zero and records the baseline invocation', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'baseline')
  const serial = runCli(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(serial.status, 0, `${serial.stdout}\n${serial.stderr}`)

  const logPath = join(fixture, 'fake-verify-args.json')
  const fakeVerify = join(fixture, 'fake-verify.mjs')
  await writeFile(fakeVerify, [
    "import { writeFileSync } from 'node:fs'",
    `writeFileSync(${JSON.stringify(logPath)}, JSON.stringify(process.argv.slice(2)))`,
    "process.stderr.write('fake verify failure\\n')",
    'process.exit(1)',
    '',
  ].join('\n'), 'utf8')

  const runDir = join(fixture, 'verify-failure-run')
  const result = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--verify-script', fakeVerify, '--out', runDir,
  ])
  assert.equal(result.status, 3, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /fake verify failure/)
  const manifest = readJson(join(runDir, 'manifest.json'))
  assert.equal(manifest.status, 'failed')
  assert.equal(manifest.exitCode, 3)
  assert.equal(manifest.verify.ran, true)
  assert.equal(manifest.verify.passed, false)
  assert.equal(manifest.verify.exitCode, 1)
  assert.equal(manifest.verify.baseline, baselineDir)
  assert.equal(manifest.acceptance.mode, 'formal')
  const recordedArgs = readJson<string[]>(logPath)
  const runIndex = recordedArgs.indexOf('--run')
  const baselineIndex = recordedArgs.indexOf('--baseline')
  assert.ok(runIndex >= 0)
  assert.ok(baselineIndex >= 0)
  assert.equal(recordedArgs[runIndex + 1], runDir)
  assert.equal(recordedArgs[baselineIndex + 1], baselineDir)
  assert.equal(manifest.verify.logFile, join(runDir, 'logs', 'verify.log'))
})

test('Serial groups stay in one shard, the file union is complete without duplicates, and in-shard concurrency above 1 is rejected', async t => {
  const fixture = await createFixture(t)
  const groupsPath = join(fixture, 'groups.json')
  await writeFile(groupsPath, JSON.stringify([['alpha.spec.ts', 'beta.spec.ts']]), 'utf8')

  const runDir = join(fixture, 'grouped-run')
  const grouped = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'round-robin', '--max-parallel', '2',
    '--diagnostic', '--serial-groups', groupsPath, '--out', runDir,
  ])
  assert.equal(grouped.status, 0, `${grouped.stdout}\n${grouped.stderr}`)
  const manifest = readJson(join(runDir, 'manifest.json'))
  assert.deepEqual(manifest.serialGroups, [
    ['tests/browser/alpha.spec.ts', 'tests/browser/beta.spec.ts'],
  ])
  const owners = manifest.shards
    .filter((shard: any) => shard.files.includes('tests/browser/alpha.spec.ts'))
    .map((shard: any) => shard.index)
  assert.equal(owners.length, 1)
  const owner = manifest.shards.find((shard: any) => shard.index === owners[0])
  assert.ok(owner.files.includes('tests/browser/beta.spec.ts'))
  const assigned = manifest.shards.flatMap((shard: any) => shard.files)
  assert.equal(assigned.length, SPEC_NAMES.length)
  assert.equal(new Set(assigned).size, SPEC_NAMES.length)
  for (const shard of manifest.shards) {
    assert.equal(shard.command[2], '--test-concurrency=1')
  }

  const rejectedOut = join(fixture, 'concurrency-in-shard-rejected')
  const rejected = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--concurrency-in-shard', '2', '--diagnostic', '--serial-groups', groupsPath, '--out', rejectedOut,
  ])
  assert.equal(rejected.status, 2)
  assert.match(rejected.stderr, /conflicts with shared-resource serial groups/)
  assert.equal(existsSync(rejectedOut), false)
})

test('The global concurrency cap keeps simultaneously running test child processes at or below max-parallel', async t => {
  const fixture = await createFixture(t)
  const logPath = join(fixture, 'timing.log')
  // Rewrite specs with timing markers into the same fixture's tests/browser dir.
  for (const name of SPEC_NAMES) {
    await writeFile(join(fixture, 'tests', 'browser', `${name}.spec.ts`), timingSpec(name, logPath), 'utf8')
  }
  const runDir = join(fixture, 'parallel-cap')
  const result = runCli(fixture, [
    '--mode', 'shard', '--shards', '4', '--strategy', 'duration', '--max-parallel', '2',
    '--diagnostic', '--out', runDir,
  ])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readJson(join(runDir, 'manifest.json'))
  assert.equal(manifest.shards.length, 4)
  assert.equal(manifest.maxParallel, 2)
  for (const shard of manifest.shards) assert.equal(shard.command[2], '--test-concurrency=1')
  const lines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean)
  const events = lines.map(line => {
    const [kind, , , time] = line.split(' ')
    return { time: Number(time), delta: kind === 'start' ? 1 : -1 }
  })
  assert.ok(events.length >= SPEC_NAMES.length * 2)
  const maxActive = overlapMax(events)
  assert.ok(maxActive <= 2, `Concurrently running shards exceed the limit: ${maxActive}`)
  const shardIds = new Set(lines.map(line => line.split(' ')[2]))
  assert.ok(shardIds.size >= 2)
})

test('A formal serial run with all dynamic cases passing exits 0 and is marked as a qualified baseline', async t => {
  const fixture = await createFixture(t, {
    specs: {
      'dynamic.spec.ts': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "for (const name of ['one', 'two']) {",
        "  test(`dynamic ${name}`, () => { assert.equal(1, 1) })",
        "}",
        '',
      ].join('\n'),
    },
  })
  const out = join(fixture, 'serial-dynamic')
  const result = runCli(fixture, ['--mode', 'serial', '--out', out])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readJson(join(out, 'manifest.json'))
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.exitCode, 0)
  assert.equal(manifest.complete, true)
  assert.equal(manifest.acceptance.mode, 'formal')
  assert.equal(manifest.acceptance.formalEquivalence, true)
  assert.equal(manifest.acceptance.qualified, true)
  assert.deepEqual(manifest.acceptance.warnings, [])
  assert.deepEqual(manifest.acceptance.outcomes, {
    cases: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0,
  })
  assert.equal(manifest.verify.ran, true)
  assert.equal(manifest.verify.passed, true)
  assert.match(result.stdout, /Acceptance: formal serial run passed/)
  assert.match(result.stdout, /can serve as an equivalence acceptance baseline/)
  assert.doesNotMatch(result.stderr, /Acceptance: failed/)
})

test('A formal serial run containing skipped or todo cases exits non-zero, rejects the baseline, and keeps the original report', async t => {
  const cases = [
    {
      fileName: 'skip.spec.ts',
      spec: [
        "import { test } from 'node:test'",
        "test('skipped one', { skip: 'intentional skip' }, () => {})",
        '',
      ].join('\n'),
      outcome: 'skip',
      countKey: 'skipped',
      label: 'skipped',
      name: 'skipped one',
    },
    {
      fileName: 'todo.spec.ts',
      spec: [
        "import { test } from 'node:test'",
        "test('todo one', { todo: 'later' }, () => {})",
        '',
      ].join('\n'),
      outcome: 'todo',
      countKey: 'todo',
      label: 'todo',
      name: 'todo one',
    },
  ] as const
  for (const entry of cases) {
    const fixture = await createFixture(t, {
      specs: {
        'pass.spec.ts': [
          "import { test } from 'node:test'",
          "import assert from 'node:assert/strict'",
          "test('alpha passes', () => { assert.equal(1, 1) })",
          '',
        ].join('\n'),
        [entry.fileName]: entry.spec,
      },
    })
    const out = join(fixture, `serial-${entry.outcome}`)
    const result = runCli(fixture, ['--mode', 'serial', '--out', out])
    assert.equal(result.status, 1, `${entry.outcome}: ${result.stdout}\n${result.stderr}`)
    const manifest = readJson(join(out, 'manifest.json'))
    assert.equal(manifest.status, 'failed')
    assert.equal(manifest.exitCode, 1)
    assert.equal(manifest.complete, true)
    assert.equal(manifest.acceptance.mode, 'formal')
    assert.equal(manifest.acceptance.formalEquivalence, false)
    assert.equal(manifest.acceptance.qualified, false)
    assert.match(manifest.acceptance.note, /cannot serve as a qualified baseline/)
    assert.ok(manifest.acceptance.warnings.some((warning: string) => warning.includes(entry.label)))
    assert.ok(manifest.acceptance.warnings.some((warning: string) => warning.includes(entry.name)))
    assert.equal(manifest.acceptance.outcomes.cases, 2)
    assert.equal(manifest.acceptance.outcomes.passed, 1)
    assert.equal(manifest.acceptance.outcomes[entry.countKey], 1)
    assert.equal(manifest.shards.length, 1)
    assert.equal(manifest.shards[0].status, 'failed')
    assert.equal(manifest.shards[0].exitCode, 0)
    assert.equal(manifest.verify.ran, true)
    assert.equal(manifest.verify.passed, false)
    assert.equal(result.stdout.includes('Acceptance: formal serial run passed'), false)
    assert.match(result.stderr, /Acceptance: failed/)
    assert.match(readFileSync(manifest.verify.logFile, 'utf8'), /manifest_status_failed|manifest_nonzero_exit/)
    const records = readFileSync(manifest.shards[0].reportFile, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => JSON.parse(line) as Record<string, any>)
    const caseRecord = records.find(record => record.type === 'case' && record.fullName === entry.name)
    assert.ok(caseRecord)
    assert.equal(caseRecord.outcome, entry.outcome)
    const complete = records.find(record => record.type === 'run_complete')
    assert.ok(complete)
    assert.equal(complete.counts[entry.countKey], 1)
    // A failed formal serial run is rejected before starting any formal shard.
    const shardOut = join(fixture, `formal-from-${entry.outcome}-baseline`)
    const shard = runCli(fixture, [
      '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
      '--baseline', out, '--out', shardOut,
    ])
    assert.equal(shard.status, 2)
    assert.match(shard.stderr, /baseline_not_passed|baseline_not_qualified|baseline_not_green/)
    assert.equal(existsSync(shardOut), false)
  }
})

test('A formal serial run containing failed, cancelled, or timed-out cases exits non-zero and preserves per-case outcomes', async t => {
  const fixture = await createFixture(t, {
    specs: {
      'fail.spec.ts': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('fails', () => { assert.equal(1, 2) })",
        '',
      ].join('\n'),
      'cancel.spec.ts': [
        "import { test } from 'node:test'",
        "const controller = new AbortController()",
        "test('cancelled one', { signal: controller.signal }, async () => {",
        "  controller.abort(new DOMException('stop', 'AbortError'))",
        "  await new Promise(resolve => setTimeout(resolve, 50))",
        "})",
        '',
      ].join('\n'),
      'timeout.spec.ts': [
        "import { test } from 'node:test'",
        "test('timeout one', { timeout: 20 }, async () => {",
        "  await new Promise(resolve => setTimeout(resolve, 150))",
        "})",
        '',
      ].join('\n'),
    },
  })
  const out = join(fixture, 'serial-hard-failures')
  const result = runCli(fixture, ['--mode', 'serial', '--out', out])
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  const manifest = readJson(join(out, 'manifest.json'))
  assert.equal(manifest.status, 'failed')
  assert.equal(manifest.exitCode, 1)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.ok(manifest.acceptance.warnings.some((warning: string) => /failed/.test(warning)))
  assert.ok(manifest.acceptance.warnings.some((warning: string) => /cancelled/.test(warning)))
  assert.ok(manifest.acceptance.warnings.some((warning: string) => /timed out/.test(warning)))
  assert.equal(manifest.acceptance.outcomes.failed, 1)
  assert.equal(manifest.acceptance.outcomes.cancelled, 1)
  assert.equal(manifest.acceptance.outcomes.timedOut, 1)
  assert.equal(manifest.verify.passed, false)
  const records = readFileSync(manifest.shards[0].reportFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, any>)
  assert.deepEqual(
    records.filter(record => record.type === 'case').map(record => record.outcome).sort(),
    ['cancelled', 'fail', 'timeout'],
  )

  const diagnosticOut = join(fixture, 'serial-diagnostic-fail')
  const diagnostic = runCli(fixture, ['--mode', 'serial', '--diagnostic', '--out', diagnosticOut])
  assert.notEqual(diagnostic.status, 0, `${diagnostic.stdout}\n${diagnostic.stderr}`)
  const diagnosticManifest = readJson(join(diagnosticOut, 'manifest.json'))
  assert.equal(diagnosticManifest.acceptance.mode, 'diagnostic')
  assert.equal(diagnosticManifest.acceptance.formalEquivalence, false)
  assert.equal(diagnosticManifest.acceptance.qualified, false)
  assert.equal(diagnosticManifest.status, 'failed')
})

test('A diagnostic serial run containing skipped cases keeps warnings but is explicitly non-formal and cannot serve as a formal baseline', async t => {
  const fixture = await createFixture(t, {
    specs: {
      'pass.spec.ts': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('alpha passes', () => { assert.equal(1, 1) })",
        '',
      ].join('\n'),
      'skip.spec.ts': [
        "import { test } from 'node:test'",
        "test('skipped one', { skip: 'intentional skip' }, () => {})",
        '',
      ].join('\n'),
    },
  })
  const out = join(fixture, 'serial-diagnostic-skip')
  const result = runCli(fixture, ['--mode', 'serial', '--diagnostic', '--out', out])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readJson(join(out, 'manifest.json'))
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.exitCode, 0)
  assert.equal(manifest.acceptance.mode, 'diagnostic')
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.match(manifest.acceptance.note, /non-formal equivalence acceptance/)
  assert.match(manifest.acceptance.note, /no baseline comparison/)
  assert.match(manifest.acceptance.note, /warning: includes/)
  assert.ok(manifest.acceptance.warnings.some((warning: string) => /skipped/.test(warning)))
  assert.equal(manifest.acceptance.outcomes.skipped, 1)
  assert.equal(manifest.verify.ran, true)
  assert.equal(manifest.verify.passed, true)
  assert.match(result.stdout, /Diagnostic mode/)
  assert.match(result.stdout, /diagnostic warnings/)
  assert.match(result.stdout, /must not be used as formal acceptance evidence or a qualified baseline/)
  assert.match(result.stdout, /verify: passed \(structural diagnostic check only; not a formal equivalence conclusion\)/)
  assert.doesNotMatch(result.stdout, /Acceptance: formal/)
  const report = readFileSync(manifest.shards[0].reportFile, 'utf8')
  assert.match(report, /"outcome":"skip"/)
})

test('A formal shard run that encounters a skipped case rejects the equivalence verdict and preserves the skip record', async t => {
  const fixture = await createFixture(t, {
    specs: {
      'conditional.spec.ts': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "const skip = process.env.OCTODAY_FIXTURE_SKIP === '1'",
        "test('conditional case', skip ? { skip: 'conditional skip' } : {}, () => { assert.equal(1, 1) })",
        '',
      ].join('\n'),
      'pass.spec.ts': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('alpha passes', () => { assert.equal(1, 1) })",
        '',
      ].join('\n'),
    },
  })
  const baselineDir = join(fixture, 'baseline-serial')
  const baseline = runCli(fixture, ['--mode', 'serial', '--out', baselineDir], 90_000, { OCTODAY_FIXTURE_SKIP: '0' })
  assert.equal(baseline.status, 0, `${baseline.stdout}\n${baseline.stderr}`)
  const runDir = join(fixture, 'formal-shard-skip')
  const formal = runCli(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', baselineDir, '--out', runDir,
  ], 90_000, { OCTODAY_FIXTURE_SKIP: '1' })
  assert.equal(formal.status, 1, `${formal.stdout}\n${formal.stderr}`)
  const manifest = readJson(join(runDir, 'manifest.json'))
  assert.equal(manifest.status, 'failed')
  assert.equal(manifest.exitCode, 1)
  assert.equal(manifest.acceptance.mode, 'formal')
  assert.equal(manifest.acceptance.baselineComparison, true)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.match(manifest.acceptance.note, /failed acceptance/)
  assert.ok(manifest.acceptance.warnings.some((warning: string) => /skipped/.test(warning) && /conditional case/.test(warning)))
  assert.equal(manifest.verify.ran, true)
  assert.equal(manifest.verify.passed, false)
  assert.match(formal.stderr, /Acceptance: failed/)
  const skipShard = manifest.shards.find((shard: any) => shard.files.includes('tests/browser/conditional.spec.ts'))
  assert.ok(skipShard)
  assert.equal(skipShard.status, 'failed')
  assert.match(skipShard.error, /skipped/)
  const report = readFileSync(skipShard.reportFile, 'utf8')
  assert.match(report, /"outcome":"skip"/)
})
