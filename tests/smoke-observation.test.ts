import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  SMOKE_CONFIG_HASH_LENGTH,
  SMOKE_CONFIG_VERSION_PREFIX,
  SMOKE_EXECUTION_TYPE,
  SMOKE_IN_SHARD_CONCURRENCY,
  SMOKE_MANIFEST_SCHEMA_VERSION,
  SMOKE_MAX_FILES,
  SMOKE_MIN_FILES,
  SMOKE_SELECTION_SOURCE,
  SMOKE_SHARD_COUNT,
  SmokeConfigError,
  canonicalSmokeConfigJson,
  deriveSmokeConfigVersion,
  resolveSmokeConfigIdentity,
} from '../scripts/smoke-config.ts'
import { MAX_SMOKE_CASE_COUNT, compareConfigVersions } from '../scripts/smoke-observation.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const scriptPath = join(repoRoot, 'scripts', 'smoke-observation.ts')
const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)
const FILES_A = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts']
const FILES_B = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/d.spec.ts']
const VERSION_A = deriveSmokeConfigVersion(FILES_A)
const VERSION_B = deriveSmokeConfigVersion(FILES_B)
const [EARLIER_VERSION, LATER_VERSION] = compareConfigVersions(VERSION_A, VERSION_B) <= 0
  ? [VERSION_A, VERSION_B]
  : [VERSION_B, VERSION_A]

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'octoday-smoke-observation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

function record(index: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const files = Array.isArray(overrides.files) ? overrides.files : FILES_A
  const identity = resolveSmokeConfigIdentity(files)
  const derivedVersion = identity.version ?? VERSION_A
  return {
    source: 'github-actions',
    workflowRunId: String(5000 + index),
    runAttempt: 1,
    commitSha: index % 2 === 0 ? COMMIT_A : COMMIT_B,
    triggeredAt: `2027-01-${String((index % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    event: 'push',
    smokeConfigVersion: derivedVersion,
    runner: 'ubuntu-latest',
    browserVersion: '159.0.0.0',
    files,
    caseCount: 5,
    firstResult: 'pass',
    testDurationMs: 1000 + index * 100,
    jobDurationMs: 10000 + index * 100,
    cleanup: 'ok',
    artifact: 'complete',
    retries: 0,
    ...overrides,
  }
}

interface CliResult {
  status: number | null
  stdout: string
  stderr: string
  json: Record<string, any> | null
}

function runCli(t: TestContext, input: unknown, extraArgs: string[] = [], options: { rawText?: string; json?: boolean } = {}): CliResult {
  const dir = tempDir(t)
  const inputPath = join(dir, 'observations.json')
  writeFileSync(inputPath, options.rawText ?? JSON.stringify(input))
  const args = [scriptPath]
  if (options.json !== false) args.push('--json')
  args.push('--input', inputPath, ...extraArgs)
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', timeout: 30_000 })
  assert.equal(result.error, undefined, `smoke-observation spawn failed: ${result.error?.message}`)
  const stdout = result.stdout ?? ''
  const stderr = result.stderr ?? ''
  let json: Record<string, any> | null = null
  if (options.json !== false && stdout.trim().length > 0) {
    try {
      json = JSON.parse(stdout) as Record<string, any>
    } catch {}
  }
  return { status: result.status, stdout, stderr, json }
}

test('smoke config identity is deterministic, order-invariant, and derives from the fixed execution contract', () => {
  assert.match(VERSION_A, new RegExp(`^${SMOKE_CONFIG_VERSION_PREFIX}-[0-9a-f]{${SMOKE_CONFIG_HASH_LENGTH}}$`))
  assert.equal(deriveSmokeConfigVersion(FILES_A), VERSION_A)
  assert.equal(deriveSmokeConfigVersion([...FILES_A].reverse()), VERSION_A)
  assert.equal(deriveSmokeConfigVersion(['tests/browser/c.spec.ts', 'tests/browser/a.spec.ts', 'tests/browser/b.spec.ts']), VERSION_A)
  assert.notEqual(VERSION_A, VERSION_B)

  const resolved = resolveSmokeConfigIdentity([...FILES_A].reverse())
  assert.equal(resolved.valid, true)
  assert.equal(resolved.version, VERSION_A)
  assert.deepEqual(resolved.normalizedFiles, [...FILES_A].sort())

  const canonical = JSON.parse(canonicalSmokeConfigJson([...FILES_A].reverse())) as Record<string, any>
  assert.equal(canonical.schemaVersion, SMOKE_MANIFEST_SCHEMA_VERSION)
  assert.deepEqual(canonical.files, [...FILES_A].sort())
  assert.equal(canonical.execution.type, SMOKE_EXECUTION_TYPE)
  assert.equal(canonical.execution.shardCount, SMOKE_SHARD_COUNT)
  assert.equal(canonical.execution.inShardConcurrency, SMOKE_IN_SHARD_CONCURRENCY)
  assert.equal(canonical.selection.source, SMOKE_SELECTION_SOURCE)
  assert.equal(SMOKE_MIN_FILES, 3)
  assert.equal(SMOKE_MAX_FILES, 5)
  assert.equal(canonicalSmokeConfigJson(FILES_A), canonicalSmokeConfigJson([...FILES_A].reverse()))

  const invalidCases: Array<{ name: string; files: unknown; code: string }> = [
    { name: 'empty', files: [], code: 'files_count' },
    { name: 'too few', files: FILES_A.slice(0, 2), code: 'files_count' },
    {
      name: 'too many',
      files: [...FILES_A, 'tests/browser/d.spec.ts', 'tests/browser/e.spec.ts', 'tests/browser/f.spec.ts'],
      code: 'files_count',
    },
    { name: 'duplicate', files: [FILES_A[0], FILES_A[0], FILES_A[1]], code: 'files_duplicate' },
    { name: 'non-string', files: [FILES_A[0], FILES_A[1], 42], code: 'files_type' },
    { name: 'non-spec', files: [FILES_A[0], FILES_A[1], 'tests/browser/c.ts'], code: 'files_allowlist' },
    { name: 'outside tests/browser', files: [FILES_A[0], FILES_A[1], 'tests/c.spec.ts'], code: 'files_allowlist' },
    { name: 'nested', files: [FILES_A[0], FILES_A[1], 'tests/browser/sub/c.spec.ts'], code: 'files_allowlist' },
    { name: 'absolute', files: [FILES_A[0], FILES_A[1], '/tests/browser/c.spec.ts'], code: 'files_path' },
    { name: 'backslash', files: [FILES_A[0], FILES_A[1], 'tests\\browser\\c.spec.ts'], code: 'files_path' },
  ]
  for (const entry of invalidCases) {
    const identity = resolveSmokeConfigIdentity(entry.files)
    assert.equal(identity.valid, false, entry.name)
    assert.equal(identity.version, null, entry.name)
    assert.ok(identity.issues.some(issue => issue.code === entry.code), `${entry.name}: expected ${entry.code}, got ${identity.issues.map(issue => issue.code).join(',')}`)
    assert.throws(() => deriveSmokeConfigVersion(entry.files as string[]), (error: unknown) => {
      assert.ok(error instanceof SmokeConfigError, entry.name)
      return true
    }, entry.name)
  }
})

test('recommends promotion for 20 valid first attempts across commits and computes metrics', t => {
  const records = Array.from({ length: 20 }, (_, index) => record(index))
  records.push({ source: 'local', workflowRunId: 'local-only' })
  for (let index = 0; index < 5; index++) {
    records.push(record(100 + index, { files: FILES_B }))
  }
  const result = runCli(t, records, ['--config', VERSION_A])
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.selectedConfigVersion, VERSION_A)
  assert.deepEqual(output.availableConfigVersions, [EARLIER_VERSION, LATER_VERSION])
  assert.equal(output.totals.inputRecords, 26)
  assert.equal(output.totals.eligibleGithubRecords, 25)
  assert.equal(output.totals.excludedLocal, 1)
  assert.equal(output.totals.excludedOtherVersions, 5)
  assert.equal(output.totals.selectedRecords, 20)
  assert.equal(output.totals.selectedFirstAttempts, 20)
  assert.equal(output.totals.selectedRetryAttempts, 0)
  assert.equal(output.totals.validFirstAttempts, 20)
  assert.equal(output.totals.invalidRecords, 0)
  assert.equal(output.validFirstAttempts, 20)
  assert.equal(output.invalidRecords, 0)
  assert.deepEqual(output.invalid, { total: 0, selected: 0, records: [], byReason: {} })
  assert.equal(output.uniqueCommits, 2)
  assert.deepEqual(output.commits, [COMMIT_A, COMMIT_B])
  assert.deepEqual(output.firstAttempts, { total: 20, pass: 20, fail: 0, passRate: 1 })
  assert.equal(output.firstPass, 20)
  assert.equal(output.firstFail, 0)
  assert.deepEqual(output.failures, { total: 0, test: 0, infrastructure: 0, unexplained: 0, byStage: {}, byCategory: {}, items: [] })
  assert.deepEqual(output.cleanup, { ok: 20, failed: 0, unknown: 0, failures: [] })
  assert.deepEqual(output.artifacts, { complete: 20, incomplete: 0, missing: 0, missingItems: [] })
  assert.deepEqual(output.durations.test, { min: 1000, median: 1950, p95: 2800, max: 2900 })
  assert.deepEqual(output.durations.job, { min: 10000, median: 10950, p95: 11800, max: 11900 })
  assert.equal(output.smokeBudget.budgetMs, 90_000)
  assert.equal(output.smokeBudget.withinCount, 20)
  assert.equal(output.smokeBudget.withinRate, 1)
  assert.equal(output.smokeBudget.passWithinCount, 20)
  assert.equal(output.smokeBudget.passWithinRate, 1)
  assert.equal(output.smokeBudget.within90sCount, 20)
  assert.equal(output.smokeBudget.passWithin90sRate, 1)
  assert.equal(output.promotion.recommended, true)
  assert.deepEqual(output.promotion.reasons, [])
  assert.deepEqual(output.promotion.conditions, {
    minimumSamples: true,
    multipleCommits: true,
    zeroFirstFailures: true,
    zeroUnexplainedInstability: true,
    zeroCleanupFailures: true,
    zeroMissingArtifacts: true,
    zeroInvalidRecords: true,
    zeroRetryFailures: true,
    zeroOtherVersionFailures: true,
  })
})

test('19 valid first attempts cannot promote', t => {
  const result = runCli(t, Array.from({ length: 19 }, (_, index) => record(index)))
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.validFirstAttempts, 19)
  assert.equal(output.invalidRecords, 0)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.minimumSamples, false)
  assert.match(output.promotion.reasons.join('\n'), /at least 20 valid first-attempt samples/)
})

test('20 samples from a single commit cannot promote', t => {
  const records = Array.from({ length: 20 }, (_, index) => record(index, { commitSha: COMMIT_A }))
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.validFirstAttempts, 20)
  assert.equal(output.uniqueCommits, 1)
  assert.equal(output.promotion.conditions.multipleCommits, false)
  assert.equal(output.promotion.recommended, false)
  assert.match(output.promotion.reasons.join('\n'), /at least 2 commits/)
})

test('20 zero-file and zero-case success records never promote and remain visible', t => {
  const zeroBoth = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { files: [], caseCount: 0 })))
  assert.equal(zeroBoth.status, 0, zeroBoth.stderr)
  const output = zeroBoth.json!
  assert.equal(output.validFirstAttempts, 0)
  assert.equal(output.invalidRecords, 20)
  assert.equal(output.invalid.total, 20)
  assert.equal(output.invalid.selected, 20)
  assert.equal(output.invalid.records.length, 20)
  assert.equal(output.invalid.byReason.files_count, 20)
  assert.equal(output.invalid.byReason.case_count, 20)
  assert.equal(output.totals.selectedRecords, 20)
  assert.equal(output.totals.selectedFirstAttempts, 20)
  assert.equal(output.totals.invalidFirstAttempts, 20)
  assert.deepEqual(output.firstAttempts, { total: 0, pass: 0, fail: 0, passRate: 0 })
  assert.equal(output.firstPass, 0)
  assert.equal(output.failures.total, 0)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.minimumSamples, false)
  assert.equal(output.promotion.conditions.zeroInvalidRecords, false)
  const reasons = output.promotion.reasons.join('\n')
  assert.match(reasons, /valid first-attempt samples/)
  assert.match(reasons, /invalid evidence records/)
  assert.match(output.invalid.records[0].reasons.join('\n'), /files_count/)
  assert.match(output.invalid.records[0].reasons.join('\n'), /case_count/)

  const zeroFiles = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { files: [] })))
  assert.equal(zeroFiles.status, 0, zeroFiles.stderr)
  assert.equal(zeroFiles.json!.validFirstAttempts, 0)
  assert.equal(zeroFiles.json!.invalidRecords, 20)
  assert.equal(zeroFiles.json!.invalid.byReason.files_count, 20)
  assert.equal(zeroFiles.json!.promotion.recommended, false)

  const zeroCases = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { caseCount: 0 })))
  assert.equal(zeroCases.status, 0, zeroCases.stderr)
  assert.equal(zeroCases.json!.validFirstAttempts, 0)
  assert.equal(zeroCases.json!.invalidRecords, 20)
  assert.equal(zeroCases.json!.invalid.byReason.case_count, 20)
  assert.equal(zeroCases.json!.promotion.recommended, false)

  const twoFiles = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { files: FILES_A.slice(0, 2) })))
  assert.equal(twoFiles.status, 0, twoFiles.stderr)
  assert.equal(twoFiles.json!.validFirstAttempts, 0)
  assert.equal(twoFiles.json!.invalid.byReason.files_count, 20)
  assert.equal(twoFiles.json!.promotion.recommended, false)

  const sixFiles = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, {
    files: [...FILES_A, 'tests/browser/d.spec.ts', 'tests/browser/e.spec.ts', 'tests/browser/f.spec.ts'],
  })))
  assert.equal(sixFiles.status, 0, sixFiles.stderr)
  assert.equal(sixFiles.json!.validFirstAttempts, 0)
  assert.equal(sixFiles.json!.invalid.byReason.files_count, 20)
  assert.equal(sixFiles.json!.promotion.recommended, false)

  const nonAllowlisted = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, {
    files: [FILES_A[0], FILES_A[1], 'tests/other.spec.ts'],
  })))
  assert.equal(nonAllowlisted.status, 0, nonAllowlisted.stderr)
  assert.equal(nonAllowlisted.json!.validFirstAttempts, 0)
  assert.equal(nonAllowlisted.json!.invalid.byReason.files_allowlist, 20)
  assert.equal(nonAllowlisted.json!.promotion.recommended, false)
})

test('mixed file lists sharing one config version never promote and remain visible', t => {
  const records = [
    ...Array.from({ length: 10 }, (_, index) => record(index)),
    ...Array.from({ length: 10 }, (_, index) => record(10 + index, { files: FILES_B, smokeConfigVersion: VERSION_A })),
  ]
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.selectedConfigVersion, VERSION_A)
  assert.equal(output.totals.selectedRecords, 20)
  assert.equal(output.totals.selectedFirstAttempts, 20)
  assert.equal(output.validFirstAttempts, 10)
  assert.equal(output.invalidRecords, 10)
  assert.equal(output.invalid.selected, 10)
  assert.equal(output.invalid.byReason.config_identity_mismatch, 10)
  assert.equal(output.invalid.records.length, 10)
  assert.match(output.invalid.records[0].reasons.join('\n'), /does not match derived smoke config identity/)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.minimumSamples, false)
  assert.equal(output.promotion.conditions.zeroInvalidRecords, false)
  assert.match(output.promotion.reasons.join('\n'), /invalid evidence records/)

  const allMismatched = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { files: FILES_B, smokeConfigVersion: VERSION_A })))
  assert.equal(allMismatched.status, 0, allMismatched.stderr)
  assert.equal(allMismatched.json!.selectedConfigVersion, VERSION_A)
  assert.equal(allMismatched.json!.validFirstAttempts, 0)
  assert.equal(allMismatched.json!.invalidRecords, 20)
  assert.equal(allMismatched.json!.promotion.recommended, false)
})

test('file order normalizes to the same identity and reversed file lists can promote', t => {
  const reversed = [...FILES_A].reverse()
  const records = Array.from({ length: 20 }, (_, index) => record(index, { files: reversed, smokeConfigVersion: VERSION_A }))
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.selectedConfigVersion, VERSION_A)
  assert.equal(output.validFirstAttempts, 20)
  assert.equal(output.invalidRecords, 0)
  assert.equal(output.promotion.recommended, true)
})

test('records with a non-derived or non-matching smokeConfigVersion are invalid evidence', t => {
  const legacy = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { smokeConfigVersion: 'v2' })))
  assert.equal(legacy.status, 0, legacy.stderr)
  assert.equal(legacy.json!.selectedConfigVersion, 'v2')
  assert.equal(legacy.json!.validFirstAttempts, 0)
  assert.equal(legacy.json!.invalidRecords, 20)
  assert.equal(legacy.json!.invalid.byReason.config_identity_mismatch, 20)
  assert.equal(legacy.json!.promotion.recommended, false)

  const wrongDerived = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { smokeConfigVersion: VERSION_B })))
  assert.equal(wrongDerived.status, 0, wrongDerived.stderr)
  assert.equal(wrongDerived.json!.validFirstAttempts, 0)
  assert.equal(wrongDerived.json!.invalidRecords, 20)
  assert.equal(wrongDerived.json!.invalid.byReason.config_identity_mismatch, 20)
  assert.equal(wrongDerived.json!.promotion.recommended, false)
})

test('duplicate exact sample keys are rejected while reused sample and workflow IDs block visibly', t => {
  const duplicate = Array.from({ length: 19 }, (_, index) => record(index))
  duplicate.push({ ...duplicate[0] })
  const rejected = runCli(t, duplicate)
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /duplicates sample key/)
  assert.ok(Array.isArray(rejected.json?.errors) && rejected.json!.errors.length > 0)

  const reusedSample = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    record(0, { files: FILES_B, smokeConfigVersion: VERSION_B }),
  ]
  const reusedSampleResult = runCli(t, reusedSample, ['--config', VERSION_A])
  assert.equal(reusedSampleResult.status, 0, reusedSampleResult.stderr)
  const reusedOut = reusedSampleResult.json!
  assert.equal(reusedOut.totals.selectedRecords, 20)
  assert.equal(reusedOut.validFirstAttempts, 19)
  assert.equal(reusedOut.invalidRecords, 2)
  assert.equal(reusedOut.invalid.selected, 1)
  assert.equal(reusedOut.invalid.byReason.reused_sample_id, 2)
  assert.equal(reusedOut.promotion.recommended, false)
  assert.equal(reusedOut.promotion.conditions.zeroInvalidRecords, false)

  const reusedRun = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    record(0, { runAttempt: 2, commitSha: COMMIT_B, testDurationMs: 500, jobDurationMs: 5000 }),
  ]
  const reusedRunResult = runCli(t, reusedRun)
  assert.equal(reusedRunResult.status, 0, reusedRunResult.stderr)
  const reusedRunOut = reusedRunResult.json!
  assert.equal(reusedRunOut.totals.selectedRecords, 21)
  assert.equal(reusedRunOut.totals.selectedRetryAttempts, 1)
  assert.equal(reusedRunOut.validFirstAttempts, 19)
  assert.equal(reusedRunOut.invalidRecords, 2)
  assert.equal(reusedRunOut.invalid.byReason.reused_workflow_run, 2)
  assert.equal(reusedRunOut.promotion.recommended, false)
  assert.match(reusedRunOut.invalid.records[0].reasons.join('\n'), /reused_workflow_run/)
})

test('20 retry attempts (runAttempt > 1) never satisfy first-attempt promotion', t => {
  const records = Array.from({ length: 20 }, (_, index) => record(index, { runAttempt: 2 }))
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.totals.selectedRecords, 20)
  assert.equal(output.totals.selectedFirstAttempts, 0)
  assert.equal(output.totals.selectedRetryAttempts, 20)
  assert.equal(output.validFirstAttempts, 0)
  assert.equal(output.invalidRecords, 0)
  assert.equal(output.retries.attempts, 20)
  assert.equal(output.firstAttempts.total, 0)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.minimumSamples, false)
  assert.match(output.promotion.reasons.join('\n'), /at least 20 valid first-attempt samples/)
})

test('retry attempts and reported retries are tracked separately and never counted as first', t => {
  const records = Array.from({ length: 19 }, (_, index) => record(index))
  records[0] = { ...records[0], firstResult: 'fail', failureCategory: 'test', failureStage: 'test' }
  records[1] = { ...records[1], retries: 3 }
  // Same workflow run and config as the first attempt, but attempt 2 is a retry, not a first attempt.
  records.push(record(0, { runAttempt: 2, firstResult: 'pass', retries: undefined, testDurationMs: 500, jobDurationMs: 5000 }))
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.totals.selectedRecords, 20)
  assert.equal(output.totals.selectedFirstAttempts, 19)
  assert.equal(output.totals.selectedRetryAttempts, 1)
  assert.equal(output.validFirstAttempts, 19)
  assert.equal(output.invalidRecords, 0)
  assert.equal(output.firstAttempts.total, 19)
  assert.equal(output.firstFail, 1)
  assert.equal(output.failures.test, 1)
  assert.equal(output.retries.attempts, 1)
  assert.equal(output.retries.workflowRuns, 1)
  assert.equal(output.retries.pass, 1)
  assert.equal(output.retries.fail, 0)
  assert.equal(output.retries.records.length, 1)
  assert.equal(output.retries.records[0].runAttempt, 2)
  assert.equal(output.retries.records[0].firstResult, 'pass')
  assert.equal(output.retries.firstAttemptRecordsReportingRetries, 1)
  assert.equal(output.retries.reportedRetryCount, 3)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.minimumSamples, false)
})

test('retry attempts reporting retries are invalid evidence and block promotion', t => {
  const records = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    record(0, { runAttempt: 2, retries: 2, retryCount: 2, testDurationMs: 500, jobDurationMs: 5000 }),
  ]
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.validFirstAttempts, 20)
  assert.equal(output.invalidRecords, 1)
  assert.equal(output.invalid.byReason.retry_semantics, 1)
  assert.equal(output.invalid.records[0].reasons.join('\n').includes('retry_semantics'), true)
  assert.equal(output.retries.attempts, 1)
  assert.equal(output.retries.records[0].invalidReasons !== undefined, true)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.zeroInvalidRecords, false)
})

test('an invalid record mixed with 20 valid records still blocks and remains visible', t => {
  const records = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    record(999, { files: [], caseCount: 0 }),
  ]
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.totals.inputRecords, 21)
  assert.equal(output.totals.selectedRecords, 21)
  assert.equal(output.totals.selectedFirstAttempts, 21)
  assert.equal(output.totals.validFirstAttempts, 20)
  assert.equal(output.totals.invalidFirstAttempts, 1)
  assert.equal(output.validFirstAttempts, 20)
  assert.equal(output.firstAttempts.total, 20)
  assert.equal(output.firstPass, 20)
  assert.equal(output.invalidRecords, 1)
  assert.equal(output.invalid.total, 1)
  assert.equal(output.invalid.selected, 1)
  assert.equal(output.invalid.records.length, 1)
  assert.equal(output.invalid.records[0].workflowRunId, '5999')
  assert.equal(output.invalid.records[0].selected, true)
  assert.match(output.invalid.records[0].reasons.join('\n'), /files_count/)
  assert.match(output.invalid.records[0].reasons.join('\n'), /case_count/)
  assert.equal(output.invalid.byReason.files_count, 1)
  assert.equal(output.invalid.byReason.case_count, 1)
  assert.equal(output.promotion.recommended, false)
  assert.equal(output.promotion.conditions.minimumSamples, true)
  assert.equal(output.promotion.conditions.zeroInvalidRecords, false)
  assert.match(output.promotion.reasons.join('\n'), /invalid evidence records must be zero; found 1/)

  const invalidFail = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    record(999, { files: [], firstResult: 'fail', failureCategory: 'test', failureStage: 'test' }),
  ]
  const invalidFailResult = runCli(t, invalidFail)
  assert.equal(invalidFailResult.status, 0, invalidFailResult.stderr)
  const failOut = invalidFailResult.json!
  assert.equal(failOut.validFirstAttempts, 20)
  assert.equal(failOut.firstFail, 0)
  assert.equal(failOut.failures.total, 1)
  assert.equal(failOut.failures.test, 1)
  assert.equal(failOut.failures.items.length, 1)
  assert.ok(Array.isArray(failOut.failures.items[0].invalidReasons))
  assert.equal(failOut.invalidRecords, 1)
  assert.equal(failOut.promotion.conditions.zeroFirstFailures, false)
  assert.equal(failOut.promotion.conditions.zeroInvalidRecords, false)
  assert.equal(failOut.promotion.recommended, false)
  assert.match(failOut.promotion.reasons.join('\n'), /first-attempt failures must be zero; found 1/)
  assert.match(failOut.promotion.reasons.join('\n'), /invalid evidence records/)

  const otherVersionInvalid = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    record(999, { files: [], smokeConfigVersion: VERSION_B }),
  ]
  const otherVersionResult = runCli(t, otherVersionInvalid, ['--config', VERSION_A])
  assert.equal(otherVersionResult.status, 0, otherVersionResult.stderr)
  const otherOut = otherVersionResult.json!
  assert.equal(otherOut.validFirstAttempts, 20)
  assert.equal(otherOut.invalidRecords, 1)
  assert.equal(otherOut.invalid.selected, 0)
  assert.equal(otherOut.invalid.records[0].selected, false)
  assert.equal(otherOut.promotion.recommended, false)
  assert.equal(otherOut.promotion.conditions.zeroInvalidRecords, false)
})

test('filters to the latest config version or an explicit --config without mixing versions', t => {
  const records = [
    ...Array.from({ length: 20 }, (_, index) => record(index)),
    ...Array.from({ length: 19 }, (_, index) => record(200 + index, { files: FILES_B })),
  ]
  const defaultLatest = runCli(t, records)
  assert.equal(defaultLatest.status, 0, defaultLatest.stderr)
  assert.equal(defaultLatest.json!.selectedConfigVersion, LATER_VERSION)
  const expectedDefaultValid = LATER_VERSION === VERSION_A ? 20 : 19
  assert.equal(defaultLatest.json!.validFirstAttempts, expectedDefaultValid)
  assert.equal(defaultLatest.json!.totals.excludedOtherVersions, expectedDefaultValid === 20 ? 19 : 20)
  assert.equal(defaultLatest.json!.invalidRecords, 0)
  assert.equal(defaultLatest.json!.promotion.recommended, expectedDefaultValid === 20)

  const pinnedA = runCli(t, records, ['--config', VERSION_A])
  assert.equal(pinnedA.status, 0, pinnedA.stderr)
  assert.equal(pinnedA.json!.selectedConfigVersion, VERSION_A)
  assert.equal(pinnedA.json!.validFirstAttempts, 20)
  assert.equal(pinnedA.json!.totals.excludedOtherVersions, 19)
  assert.equal(pinnedA.json!.promotion.recommended, true)

  const pinnedB = runCli(t, records, ['--config', VERSION_B])
  assert.equal(pinnedB.status, 0, pinnedB.stderr)
  assert.equal(pinnedB.json!.selectedConfigVersion, VERSION_B)
  assert.equal(pinnedB.json!.validFirstAttempts, 19)
  assert.equal(pinnedB.json!.totals.excludedOtherVersions, 20)
  assert.equal(pinnedB.json!.promotion.recommended, false)

  const missing = runCli(t, records, ['--config', 'v99'])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /no observation records match smokeConfigVersion "v99"/)
})

test('cleanup failures and unknown cleanup block promotion and appear as invalid evidence', t => {
  const failedRecords = Array.from({ length: 20 }, (_, index) => record(index))
  failedRecords[3] = { ...failedRecords[3], cleanup: 'failed' }
  const failed = runCli(t, failedRecords)
  assert.equal(failed.status, 0, failed.stderr)
  assert.equal(failed.json!.cleanup.failed, 1)
  assert.equal(failed.json!.cleanup.ok, 19)
  assert.equal(failed.json!.cleanup.failures.length, 1)
  assert.equal(failed.json!.invalidRecords, 1)
  assert.equal(failed.json!.invalid.byReason.cleanup_failed, 1)
  assert.equal(failed.json!.promotion.conditions.zeroCleanupFailures, false)
  assert.equal(failed.json!.promotion.conditions.zeroInvalidRecords, false)
  assert.equal(failed.json!.promotion.recommended, false)
  assert.match(failed.json!.promotion.reasons.join('\n'), /cleanup/)

  const unknownRecords = Array.from({ length: 20 }, (_, index) => record(index))
  unknownRecords[4] = { ...unknownRecords[4], cleanup: 'unknown' }
  const unknown = runCli(t, unknownRecords)
  assert.equal(unknown.status, 0, unknown.stderr)
  assert.equal(unknown.json!.cleanup.unknown, 1)
  assert.equal(unknown.json!.invalidRecords, 1)
  assert.equal(unknown.json!.invalid.byReason.cleanup_unknown, 1)
  assert.equal(unknown.json!.promotion.conditions.zeroCleanupFailures, false)
  assert.equal(unknown.json!.promotion.conditions.zeroInvalidRecords, false)
  assert.equal(unknown.json!.promotion.recommended, false)
})

test('unexplained failures block promotion while classified failures are reported separately', t => {
  const unexplainedRecords = Array.from({ length: 20 }, (_, index) => record(index))
  unexplainedRecords[2] = { ...unexplainedRecords[2], firstResult: 'fail', failureStage: 'test' }
  const unexplained = runCli(t, unexplainedRecords)
  assert.equal(unexplained.status, 0, unexplained.stderr)
  const unexplainedOut = unexplained.json!
  assert.equal(unexplainedOut.firstFail, 1)
  assert.equal(unexplainedOut.invalidRecords, 0)
  assert.equal(unexplainedOut.failures.total, 1)
  assert.equal(unexplainedOut.failures.unexplained, 1)
  assert.equal(unexplainedOut.failures.test, 0)
  assert.equal(unexplainedOut.failures.infrastructure, 0)
  assert.equal(unexplainedOut.failures.items[0].classification, 'unexplained')
  assert.equal(unexplainedOut.failures.byStage.test, 1)
  assert.equal(unexplainedOut.promotion.conditions.zeroUnexplainedInstability, false)
  assert.equal(unexplainedOut.promotion.recommended, false)

  const infraRecords = Array.from({ length: 20 }, (_, index) => record(index))
  infraRecords[5] = { ...infraRecords[5], firstResult: 'fail', failureCategory: 'infrastructure', failureStage: 'browser' }
  const infra = runCli(t, infraRecords)
  const infraOut = infra.json!
  assert.equal(infraOut.failures.infrastructure, 1)
  assert.equal(infraOut.failures.test, 0)
  assert.equal(infraOut.failures.unexplained, 0)
  assert.equal(infraOut.failures.items[0].classification, 'infrastructure')
  assert.equal(infraOut.failures.byStage.browser, 1)
  assert.equal(infraOut.promotion.conditions.zeroUnexplainedInstability, true)
  assert.equal(infraOut.promotion.conditions.zeroFirstFailures, false)
  assert.equal(infraOut.promotion.recommended, false)

  const testRecords = Array.from({ length: 20 }, (_, index) => record(index))
  testRecords[6] = { ...testRecords[6], firstResult: 'fail', failureCategory: 'test', failureStage: 'test' }
  const testFailure = runCli(t, testRecords)
  const testOut = testFailure.json!
  assert.equal(testOut.failures.test, 1)
  assert.equal(testOut.failures.unexplained, 0)
  assert.equal(testOut.failures.items[0].classification, 'test')
  assert.equal(testOut.promotion.conditions.zeroUnexplainedInstability, true)
  assert.equal(testOut.promotion.recommended, false)
})

test('missing and incomplete artifacts block promotion and appear as invalid evidence', t => {
  const missingRecords = Array.from({ length: 20 }, (_, index) => record(index))
  missingRecords[7] = { ...missingRecords[7], artifact: 'missing' }
  const missing = runCli(t, missingRecords)
  assert.equal(missing.status, 0, missing.stderr)
  assert.equal(missing.json!.artifacts.missing, 1)
  assert.equal(missing.json!.artifacts.missingItems.length, 1)
  assert.equal(missing.json!.invalidRecords, 1)
  assert.equal(missing.json!.invalid.byReason.artifact_missing, 1)
  assert.equal(missing.json!.promotion.conditions.zeroMissingArtifacts, false)
  assert.equal(missing.json!.promotion.conditions.zeroInvalidRecords, false)
  assert.equal(missing.json!.promotion.recommended, false)
  assert.match(missing.json!.promotion.reasons.join('\n'), /missing or incomplete artifacts/)

  const incompleteRecords = Array.from({ length: 20 }, (_, index) => record(index))
  incompleteRecords[8] = { ...incompleteRecords[8], artifact: 'incomplete' }
  const incomplete = runCli(t, incompleteRecords)
  assert.equal(incomplete.status, 0, incomplete.stderr)
  assert.equal(incomplete.json!.artifacts.incomplete, 1)
  assert.equal(incomplete.json!.invalidRecords, 1)
  assert.equal(incomplete.json!.invalid.byReason.artifact_incomplete, 1)
  assert.equal(incomplete.json!.promotion.conditions.zeroMissingArtifacts, false)
  assert.equal(incomplete.json!.promotion.conditions.zeroInvalidRecords, false)
  assert.equal(incomplete.json!.promotion.recommended, false)

  const mismatched = Array.from({ length: 20 }, (_, index) => record(index))
  mismatched[9] = { ...mismatched[9], artifact: 'missing', artifactUrl: 'https://example.test/artifact' }
  const mismatchedResult = runCli(t, mismatched)
  assert.equal(mismatchedResult.status, 0, mismatchedResult.stderr)
  assert.equal(mismatchedResult.json!.invalidRecords, 1)
  assert.equal(mismatchedResult.json!.invalid.byReason.artifact_consistency, 1)
  assert.match(mismatchedResult.json!.invalid.records[0].reasons.join('\n'), /artifact_consistency/)
  assert.equal(mismatchedResult.json!.promotion.recommended, false)
})

test('duration order, pass-with-failure-field, and timestamp consistency are validated', t => {
  const reversedDuration = Array.from({ length: 20 }, (_, index) => record(index))
  reversedDuration[3] = { ...reversedDuration[3], testDurationMs: 20_000, jobDurationMs: 10_000 }
  const reversed = runCli(t, reversedDuration)
  assert.equal(reversed.status, 0, reversed.stderr)
  assert.equal(reversed.json!.validFirstAttempts, 19)
  assert.equal(reversed.json!.invalidRecords, 1)
  assert.equal(reversed.json!.invalid.byReason.duration_consistency, 1)
  assert.equal(reversed.json!.promotion.recommended, false)

  const passWithFailure = Array.from({ length: 20 }, (_, index) => record(index))
  passWithFailure[4] = { ...passWithFailure[4], failureStage: 'test' }
  const failureFields = runCli(t, passWithFailure)
  assert.equal(failureFields.status, 0, failureFields.stderr)
  assert.equal(failureFields.json!.validFirstAttempts, 19)
  assert.equal(failureFields.json!.invalidRecords, 1)
  assert.equal(failureFields.json!.invalid.byReason.result_consistency, 1)
  assert.equal(failureFields.json!.promotion.recommended, false)

  const uppercaseCommits = Array.from({ length: 20 }, (_, index) => record(index, {
    commitSha: (index % 2 === 0 ? COMMIT_A : COMMIT_B).toUpperCase(),
  }))
  const normalized = runCli(t, uppercaseCommits)
  assert.equal(normalized.status, 0, normalized.stderr)
  assert.equal(normalized.json!.validFirstAttempts, 20)
  assert.equal(normalized.json!.invalidRecords, 0)
  assert.deepEqual(normalized.json!.commits, [COMMIT_A, COMMIT_B])
  assert.equal(normalized.json!.promotion.recommended, true)
})

test('computes <=90s budget rates and nearest-rank p95 durations', t => {
  const records = Array.from({ length: 20 }, (_, index) => record(index, {
    testDurationMs: 50_000,
    jobDurationMs: 130_000,
  }))
  records[0] = { ...records[0], testDurationMs: 120_000, jobDurationMs: 140_000 }
  records[1] = {
    ...records[1], firstResult: 'fail', failureCategory: 'test', failureStage: 'test',
    testDurationMs: 40_000, jobDurationMs: 120_000,
  }
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.invalidRecords, 0)
  assert.equal(output.validFirstAttempts, 20)
  assert.equal(output.smokeBudget.withinCount, 19)
  assert.equal(output.smokeBudget.withinRate, 0.95)
  assert.equal(output.smokeBudget.passWithinCount, 18)
  assert.equal(output.smokeBudget.passWithinRate, 0.9)
  assert.equal(output.smokeBudget.within90sCount, 19)
  assert.equal(output.smokeBudget.within90sRate, 0.95)
  assert.equal(output.smokeBudget.passWithin90sCount, 18)
  assert.equal(output.smokeBudget.passWithin90sRate, 0.9)
  assert.equal(output.durations.test.min, 40_000)
  assert.equal(output.durations.test.median, 50_000)
  assert.equal(output.durations.test.p95, 50_000)
  assert.equal(output.durations.test.max, 120_000)
  assert.equal(output.durations.job.min, 120_000)
  assert.equal(output.durations.job.median, 130_000)
  assert.equal(output.durations.job.p95, 130_000)
  assert.equal(output.durations.job.max, 140_000)
})

test('validates malformed records and invalid input files', t => {
  const invalidCases: Array<{ name: string; input: unknown; pattern: RegExp }> = [
    { name: 'missing source', input: [record(0, { source: undefined })], pattern: /\.source must be "github-actions"/ },
    { name: 'unknown source', input: [record(0, { source: 'other' })], pattern: /\.source must be "github-actions"/ },
    { name: 'invalid commit', input: [record(0, { commitSha: 'not-a-sha' })], pattern: /commitSha/ },
    { name: 'invalid attempt', input: [record(0, { runAttempt: 0 })], pattern: /runAttempt/ },
    { name: 'non-integer attempt', input: [record(0, { runAttempt: 1.5 })], pattern: /runAttempt/ },
    { name: 'string attempt', input: [record(0, { runAttempt: '1' })], pattern: /runAttempt/ },
    { name: 'empty workflow run id', input: [record(0, { workflowRunId: '' })], pattern: /workflowRunId/ },
    { name: 'zero numeric workflow run id', input: [record(0, { workflowRunId: 0 })], pattern: /workflowRunId/ },
    { name: 'invalid timestamp', input: [record(0, { triggeredAt: 'not-a-date' })], pattern: /triggeredAt/ },
    { name: 'date-only timestamp', input: [record(0, { triggeredAt: '2027-01-02' })], pattern: /triggeredAt/ },
    { name: 'missing config version', input: [record(0, { smokeConfigVersion: '' })], pattern: /smokeConfigVersion/ },
    { name: 'invalid result', input: [record(0, { firstResult: 'maybe' })], pattern: /firstResult/ },
    { name: 'invalid cleanup', input: [record(0, { cleanup: 'maybe' })], pattern: /cleanup/ },
    { name: 'invalid artifact', input: [record(0, { artifact: 'partial' })], pattern: /artifact/ },
    { name: 'invalid test duration', input: [record(0, { testDurationMs: -1 })], pattern: /testDurationMs/ },
    { name: 'non-numeric test duration', input: [record(0, { testDurationMs: '1000' })], pattern: /testDurationMs/ },
    { name: 'non-numeric job duration', input: [record(0, { jobDurationMs: '1000' })], pattern: /jobDurationMs/ },
    { name: 'files not array', input: [record(0, { files: 'tests/browser/a.spec.ts' })], pattern: /files must be an array/ },
    { name: 'duplicate file', input: [record(0, { files: ['tests/browser/a.spec.ts', 'tests/browser/a.spec.ts', 'tests/browser/b.spec.ts'] })], pattern: /duplicate path/ },
    { name: 'absolute file', input: [record(0, { files: ['/tmp/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts'] })], pattern: /invalid path/ },
    { name: 'backslash file', input: [record(0, { files: ['tests\\browser\\a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts'] })], pattern: /invalid path/ },
    { name: 'negative case count', input: [record(0, { caseCount: -1 })], pattern: /caseCount/ },
    { name: 'non-integer case count', input: [record(0, { caseCount: 1.5 })], pattern: /caseCount/ },
    { name: 'string case count', input: [record(0, { caseCount: '5' })], pattern: /caseCount/ },
    { name: 'negative retries', input: [record(0, { retries: -1 })], pattern: /retries/ },
    { name: 'string retries', input: [record(0, { retries: '3' })], pattern: /retries/ },
    { name: 'huge retries', input: [record(0, { retries: 101 })], pattern: /retries/ },
    { name: 'invalid retries array entry', input: [record(0, { retries: [null] })], pattern: /retries\[0\]/ },
    { name: 'retryCount mismatch', input: [record(0, { retries: 2, retryCount: 3 })], pattern: /retryCount/ },
    { name: 'negative retryCount', input: [record(0, { retryCount: -1, retries: undefined })], pattern: /retryCount/ },
    { name: 'empty artifactUrl', input: [record(0, { artifactUrl: '' })], pattern: /artifactUrl/ },
    { name: 'non-array input', input: { records: [] }, pattern: /must be a JSON array/ },
  ]
  for (const entry of invalidCases) {
    const result = runCli(t, entry.input)
    assert.equal(result.status, 1, `${entry.name}: expected exit 1, stderr=${result.stderr}`)
    assert.match(result.stderr, entry.pattern, entry.name)
  }
  const badJson = runCli(t, null, [], { rawText: '{not json' })
  assert.equal(badJson.status, 1)
  assert.match(badJson.stderr, /not valid JSON/)
})

test('prototype-named failure stages and categories remain own counters and serialize correctly', t => {
  const prototypeNames = ['__proto__', 'constructor', 'toString']
  const records = Array.from({ length: 20 }, (_, index) => {
    if (index >= prototypeNames.length) return record(index)
    const name = prototypeNames[index]
    return record(index, { firstResult: 'fail', failureStage: name, failureCategory: name })
  })
  const result = runCli(t, records)
  assert.equal(result.status, 0, result.stderr)
  const output = result.json!
  assert.equal(output.invalidRecords, 0)
  assert.equal(output.failures.total, 3)
  assert.equal(output.failures.unexplained, 3)
  assert.equal(output.promotion.recommended, false)
  for (const name of prototypeNames) {
    for (const map of [output.failures.byStage, output.failures.byCategory]) {
      assert.equal(Object.prototype.hasOwnProperty.call(map, name), true, `${name} must be an own key`)
      assert.equal(map[name], 1, `${name} count`)
    }
  }
  assert.deepEqual(Object.keys(output.failures.byStage).sort(), [...prototypeNames].sort())
  assert.deepEqual(Object.keys(output.failures.byCategory).sort(), [...prototypeNames].sort())
  const rawJson = JSON.stringify(output)
  assert.ok(rawJson.includes('"__proto__":1'))
  assert.ok(rawJson.includes('"constructor":1'))
  assert.ok(rawJson.includes('"toString":1'))
  assert.match(result.stdout, /"__proto__":\s*1/)
  assert.match(result.stdout, /"constructor":\s*1/)
  assert.match(result.stdout, /"toString":\s*1/)
})

test('caseCount must not exceed the documented upper bound and remains visible when invalid', t => {
  assert.equal(MAX_SMOKE_CASE_COUNT, 1000)
  const overBoundary = Array.from({ length: 20 }, (_, index) => (
    index === 3 ? record(index, { caseCount: Number.MAX_SAFE_INTEGER }) : record(index)
  ))
  const over = runCli(t, overBoundary)
  assert.equal(over.status, 0, over.stderr)
  const overOut = over.json!
  assert.equal(overOut.validFirstAttempts, 19)
  assert.equal(overOut.invalidRecords, 1)
  assert.equal(overOut.invalid.byReason.case_count, 1)
  assert.match(overOut.invalid.records[0].reasons.join('\n'), /between 1 and 1000/)
  assert.equal(overOut.promotion.conditions.zeroInvalidRecords, false)
  assert.equal(overOut.promotion.recommended, false)

  const allOver = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { caseCount: MAX_SMOKE_CASE_COUNT + 1 })))
  assert.equal(allOver.status, 0, allOver.stderr)
  assert.equal(allOver.json!.validFirstAttempts, 0)
  assert.equal(allOver.json!.invalidRecords, 20)
  assert.equal(allOver.json!.invalid.byReason.case_count, 20)
  assert.equal(allOver.json!.promotion.recommended, false)

  const atBoundary = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { caseCount: MAX_SMOKE_CASE_COUNT })))
  assert.equal(atBoundary.status, 0, atBoundary.stderr)
  assert.equal(atBoundary.json!.validFirstAttempts, 20)
  assert.equal(atBoundary.json!.invalidRecords, 0)
  assert.equal(atBoundary.json!.promotion.recommended, true)
})

test('failures in other config versions stay visible and block promotion globally', t => {
  const selectedPasses = Array.from({ length: 20 }, (_, index) => record(index))
  const failingFirstB = [...selectedPasses, record(999, {
    files: FILES_B, firstResult: 'fail', failureCategory: 'test', failureStage: 'test',
  })]
  const firstFailResult = runCli(t, failingFirstB, ['--config', VERSION_A])
  assert.equal(firstFailResult.status, 0, firstFailResult.stderr)
  const firstFailOut = firstFailResult.json!
  assert.equal(firstFailOut.selectedConfigVersion, VERSION_A)
  assert.equal(firstFailOut.validFirstAttempts, 20)
  assert.equal(firstFailOut.firstPass, 20)
  assert.equal(firstFailOut.firstFail, 0)
  assert.equal(firstFailOut.invalidRecords, 0)
  assert.equal(firstFailOut.totals.excludedOtherVersions, 1)
  assert.equal(firstFailOut.excludedOtherVersionFailures, 1)
  assert.equal(firstFailOut.otherVersionFailures.total, 1)
  assert.equal(firstFailOut.otherVersionFailures.firstFail, 1)
  assert.equal(firstFailOut.otherVersionFailures.retryFail, 0)
  assert.equal(firstFailOut.otherVersionFailures.items.length, 1)
  assert.equal(firstFailOut.otherVersionFailures.items[0].workflowRunId, '5999')
  assert.equal(firstFailOut.otherVersionFailures.items[0].smokeConfigVersion, VERSION_B)
  assert.equal(firstFailOut.otherVersionFailures.items[0].selected, false)
  assert.deepEqual(firstFailOut.otherVersionFailures.items[0].kinds, ['first-failure'])
  assert.equal(firstFailOut.otherVersionFailures.items[0].classification, 'test')
  assert.equal(firstFailOut.promotion.conditions.zeroOtherVersionFailures, false)
  assert.equal(firstFailOut.promotion.recommended, false)
  assert.match(firstFailOut.promotion.reasons.join('\n'), /other-config-version failures must be zero; found 1/)
  assert.ok(firstFailResult.stdout.includes('"workflowRunId": "5999"'))

  const failingRetryB = [...selectedPasses, record(999, {
    files: FILES_B, runAttempt: 2, firstResult: 'fail', failureCategory: 'test', failureStage: 'test',
  })]
  const retryResult = runCli(t, failingRetryB, ['--config', VERSION_A])
  assert.equal(retryResult.status, 0, retryResult.stderr)
  const retryOut = retryResult.json!
  assert.equal(retryOut.validFirstAttempts, 20)
  assert.equal(retryOut.invalidRecords, 0)
  assert.equal(retryOut.otherVersionFailures.total, 1)
  assert.equal(retryOut.otherVersionFailures.firstFail, 0)
  assert.equal(retryOut.otherVersionFailures.retryFail, 1)
  assert.deepEqual(retryOut.otherVersionFailures.items[0].kinds, ['retry-failure'])
  assert.equal(retryOut.promotion.conditions.zeroOtherVersionFailures, false)
  assert.equal(retryOut.promotion.recommended, false)
  assert.match(retryOut.promotion.reasons.join('\n'), /other-config-version failures/)

  const cleanupFailedB = [...selectedPasses, record(999, { files: FILES_B, cleanup: 'failed' })]
  const cleanupFailedOut = runCli(t, cleanupFailedB, ['--config', VERSION_A]).json!
  assert.equal(cleanupFailedOut.otherVersionFailures.cleanupFailed, 1)
  assert.ok(cleanupFailedOut.otherVersionFailures.items[0].kinds.includes('cleanup-failed'))
  assert.equal(cleanupFailedOut.promotion.recommended, false)

  const cleanupUnknownB = [...selectedPasses, record(999, { files: FILES_B, cleanup: 'unknown' })]
  const cleanupUnknownOut = runCli(t, cleanupUnknownB, ['--config', VERSION_A]).json!
  assert.equal(cleanupUnknownOut.otherVersionFailures.cleanupUnknown, 1)
  assert.ok(cleanupUnknownOut.otherVersionFailures.items[0].kinds.includes('cleanup-unknown'))
  assert.equal(cleanupUnknownOut.promotion.recommended, false)

  const missingArtifactB = [...selectedPasses, record(999, { files: FILES_B, artifact: 'missing' })]
  const missingOut = runCli(t, missingArtifactB, ['--config', VERSION_A]).json!
  assert.equal(missingOut.otherVersionFailures.missingArtifacts, 1)
  assert.ok(missingOut.otherVersionFailures.items[0].kinds.includes('artifact-missing'))
  assert.equal(missingOut.promotion.recommended, false)

  const incompleteArtifactB = [...selectedPasses, record(999, { files: FILES_B, artifact: 'incomplete' })]
  const incompleteOut = runCli(t, incompleteArtifactB, ['--config', VERSION_A]).json!
  assert.equal(incompleteOut.otherVersionFailures.incompleteArtifacts, 1)
  assert.ok(incompleteOut.otherVersionFailures.items[0].kinds.includes('artifact-incomplete'))
  assert.equal(incompleteOut.promotion.recommended, false)

  const passingOtherB = [...selectedPasses, record(999, { files: FILES_B })]
  const passingOut = runCli(t, passingOtherB, ['--config', VERSION_A]).json!
  assert.equal(passingOut.otherVersionFailures.total, 0)
  assert.equal(passingOut.promotion.conditions.zeroOtherVersionFailures, true)
  assert.equal(passingOut.promotion.recommended, true)
})

test('supports text output, --help, and usage validation', t => {
  const records = Array.from({ length: 20 }, (_, index) => record(index))
  const text = runCli(t, records, [], { json: false })
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /Valid first attempts: 20 across 2 commit\(s\)/)
  assert.match(text.stdout, /invalid 0 \(selected 0\)/)
  assert.match(text.stdout, /Promotion recommendation: RECOMMENDED/)
  assert.match(text.stdout, /median 1950; p95 2800; max 2900/)
  assert.match(text.stdout, /Test duration ms:/)
  assert.match(text.stdout, /Smoke budget: <=90000 ms within 20\/20/)

  const invalidText = runCli(t, Array.from({ length: 20 }, (_, index) => record(index, { files: [] })), [], { json: false })
  assert.equal(invalidText.status, 0, invalidText.stderr)
  assert.match(invalidText.stdout, /Promotion recommendation: NOT RECOMMENDED/)
  assert.match(invalidText.stdout, /Invalid records:/)
  assert.match(invalidText.stdout, /files_count/)

  const help = spawnSync(process.execPath, [scriptPath, '--help'], { cwd: repoRoot, encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout ?? '', /Usage: node scripts\/smoke-observation\.ts/)
  assert.match(help.stdout ?? '', /Observation record schema/)
  assert.match(help.stdout ?? '', /scripts\/smoke-config\.ts/)
  assert.match(help.stdout ?? '', /smoke-v1-/)

  const missing = spawnSync(process.execPath, [scriptPath, '--json'], { cwd: repoRoot, encoding: 'utf8' })
  assert.equal(missing.status, 2)
  assert.match(missing.stderr ?? '', /missing required option --input/)

  const unknown = spawnSync(process.execPath, [scriptPath, '--input', 'x.json', '--bogus'], { cwd: repoRoot, encoding: 'utf8' })
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr ?? '', /invalid arguments/)
})
