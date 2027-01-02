import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync, chmodSync, constants, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, parse as parsePath, sep } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  resolveEvidenceTarget, sweepRegressionResources, validateRegressionEvidence,
} from '../scripts/run-regression-tests.ts'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const wrapperPath = join(repoRoot, 'scripts', 'run-regression-tests.ts')

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

function runWrapper(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [wrapperPath, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...env },
  })
}

interface WrapperAsyncResult {
  status: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}

function runWrapperAsync(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<WrapperAsyncResult> {
  return new Promise((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, [wrapperPath, ...args], {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.once('error', rejectResult)
    child.once('close', (code, signal) => resolveResult({ status: code, signal, stdout, stderr }))
  })
}

function fileSha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function scratchEntries(dir: string): string[] {
  try {
    return readdirSync(dir).filter(name => name.startsWith('.octoday-evidence-'))
  } catch {
    return []
  }
}

function writeMarkerFixture(dir: string): void {
  writeFixtureFiles(dir, {
    'marker.test.ts': [
      "import { test } from 'node:test'",
      "import { writeFileSync } from 'node:fs'",
      "test('marker', () => {",
      "  if (process.env.OCTODAY_EVIDENCE_MARKER) writeFileSync(process.env.OCTODAY_EVIDENCE_MARKER, 'ran')",
      "  console.log('SHOULD_NOT_RUN')",
      "})",
      '',
    ].join('\n'),
  })
}

function assertEvidenceRejected(
  work: { root: string; fixture: string; marker: string },
  args: string[],
  pattern: RegExp,
  env: NodeJS.ProcessEnv = {},
): void {
  const result = runWrapper(work.fixture, [...args, 'marker.test.ts'], {
    OCTODAY_EVIDENCE_MARKER: work.marker,
    ...env,
  })
  assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, pattern)
  assert.doesNotMatch(result.stdout, /SHOULD_NOT_RUN/)
  assert.equal(existsSync(work.marker), false, 'tests must not start when the evidence target is rejected')
}

test('wrapper gives child tests the physical temp root when the OS path is an alias', t => {
  const fixture = tempDir(t, 'octoday-regression-alias-')
  const target = join(fixture, 'physical')
  const alias = join(fixture, 'alias')
  mkdirSync(target)
  symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(fixture, 'temp.test.ts'), [
    "import assert from 'node:assert/strict'",
    "import { tmpdir } from 'node:os'",
    "import { realpathSync } from 'node:fs'",
    "import { dirname } from 'node:path'",
    "assert.equal(tmpdir(), realpathSync.native('physical'))",
    "assert.equal(dirname(process.env.OCTODAY_TEST_RESOURCE_DIR), tmpdir())",
  ].join('\n'))
  const result = runWrapper(fixture, ['temp.test.ts'], { TMPDIR: alias, TEMP: alias, TMP: alias })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
})

test('wrapper preserves native node --test discovery, output, and exit code', t => {
  const fixture = tempDir(t, 'octoday-regression-wrapper-')
  writeFileSync(join(fixture, 'pass-a.test.ts'), [
    "import { test } from 'node:test'",
    "test('fixture passes', () => { console.log('FIXTURE_OUTPUT_A') })",
    '',
  ].join('\n'), 'utf8')
  writeFileSync(join(fixture, 'pass-b.test.ts'), [
    "import { test } from 'node:test'",
    "test('fixture passes', () => { console.log('FIXTURE_OUTPUT_B') })",
    '',
  ].join('\n'), 'utf8')
  const passing = runWrapper(fixture, ['*.test.ts'])
  assert.equal(passing.status, 0, `${passing.stdout}\n${passing.stderr}`)
  assert.match(passing.stdout, /FIXTURE_OUTPUT_A/)
  assert.match(passing.stdout, /FIXTURE_OUTPUT_B/)
  assert.match(passing.stdout, /tests 2/)
  assert.equal(passing.stderr.trim(), '')

  writeFileSync(join(fixture, 'fail.test.ts'), [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    "test('fails deliberately', () => { assert.equal(1, 2) })",
    '',
  ].join('\n'), 'utf8')
  const failing = runWrapper(fixture, ['fail.test.ts'])
  assert.equal(failing.status, 1, `${failing.stdout}\n${failing.stderr}`)
  const combined = `${failing.stdout}${failing.stderr}`
  assert.match(combined, /fails deliberately/)
  assert.match(combined, /failing tests|test failed/)
})

test('wrapper sweeps harness directories left by an abruptly killed test file process', t => {
  const fixture = tempDir(t, 'octoday-regression-crash-')
  const harnessFile = join(fixture, 'harness-dir.txt')
  const supportUrl = pathToFileURL(join(repoRoot, 'tests', 'support.ts')).href
  writeFileSync(join(fixture, 'crash.test.ts'), [
    "import { test } from 'node:test'",
    "import { writeFileSync } from 'node:fs'",
    `import { harness } from ${JSON.stringify(supportUrl)}`,
    "test('crashes abruptly after registering a harness directory', async () => {",
    '  const h = await harness()',
    "  writeFileSync(process.env.OCTODAY_TEST_HARNESS_FILE!, h.dir)",
    "  process.kill(process.pid, 'SIGKILL')",
    '})',
    '',
  ].join('\n'), 'utf8')
  t.after(() => {
    if (!existsSync(harnessFile)) return
    const dir = readFileSync(harnessFile, 'utf8').trim()
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const result = runWrapper(fixture, ['crash.test.ts'], { OCTODAY_TEST_HARNESS_FILE: harnessFile })
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  assert.ok(existsSync(harnessFile), 'fixture must have registered a harness directory before crashing')
  const harnessDir = readFileSync(harnessFile, 'utf8').trim()
  assert.ok(harnessDir.length > 0)
  assert.equal(existsSync(harnessDir), false, 'abrupt-death harness directory must be swept by the wrapper')
  assert.match(`${result.stdout}${result.stderr}`, /failing tests|test failed/)
})

test('sweepRegressionResources removes dead-owner records, preserves live-owner records, and reports invalid records', t => {
  const root = tempDir(t, 'octoday-regression-sweep-')

  // Dead owner: resource removed through the shared safe sweep and registry cleaned up.
  const deadRegistry = join(root, 'dead-registry')
  mkdirSync(deadRegistry)
  const deadResource = join(root, 'dead-owned-resource')
  mkdirSync(deadResource)
  writeFileSync(join(deadResource, 'artifact.txt'), 'owned')
  const deadChild = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' })
  assert.ok(typeof deadChild.pid === 'number' && deadChild.pid > 0)
  writeFileSync(join(deadRegistry, 'record.json'), JSON.stringify({
    version: 1, runId: 'local-dead', shardId: null, ownerPid: deadChild.pid,
    kind: 'harness', path: deadResource, createdAt: new Date().toISOString(),
  }))
  const deadSweep = sweepRegressionResources(deadRegistry)
  assert.deepEqual(deadSweep.removed, [deadResource])
  assert.deepEqual(deadSweep.errors, [])
  assert.deepEqual(deadSweep.residualRecords, [])
  assert.equal(deadSweep.registryRemoved, true)
  assert.equal(existsSync(deadResource), false)
  assert.equal(existsSync(deadRegistry), false)

  // Live owner: resource and record are left untouched.
  const liveRegistry = join(root, 'live-registry')
  mkdirSync(liveRegistry)
  const liveResource = join(root, 'live-owned-resource')
  mkdirSync(liveResource)
  writeFileSync(join(liveRegistry, 'record.json'), JSON.stringify({
    version: 1, runId: 'local-live', shardId: null, ownerPid: process.pid,
    kind: 'harness', path: liveResource, createdAt: new Date().toISOString(),
  }))
  const liveSweep = sweepRegressionResources(liveRegistry)
  assert.deepEqual(liveSweep.removed, [])
  assert.equal(liveSweep.skipped.length, 1)
  assert.match(liveSweep.skipped[0], /still alive/)
  assert.deepEqual(liveSweep.residualRecords, ['record.json'])
  assert.equal(liveSweep.registryRemoved, false)
  assert.equal(existsSync(liveResource), true)
  assert.equal(existsSync(join(liveRegistry, 'record.json')), true)

  // Invalid record: reported, left for inspection, never treated as a removable resource.
  const invalidRegistry = join(root, 'invalid-registry')
  mkdirSync(invalidRegistry)
  writeFileSync(join(invalidRegistry, 'broken.json'), '{ not json')
  const invalidSweep = sweepRegressionResources(invalidRegistry)
  assert.deepEqual(invalidSweep.removed, [])
  assert.equal(invalidSweep.errors.length, 1)
  assert.match(invalidSweep.errors[0], /invalid ownership record/)
  assert.deepEqual(invalidSweep.residualRecords, ['broken.json'])
  assert.equal(invalidSweep.registryRemoved, false)
})

function writeFixtureFiles(dir: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const full = join(dir, relative)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
}

function evidenceWork(t: TestContext): { root: string; fixture: string; evidence: string; artifacts: string } {
  const root = tempDir(t, 'octoday-regression-evidence-')
  const fixture = join(root, 'fixture')
  const artifacts = join(root, 'artifacts')
  mkdirSync(fixture)
  mkdirSync(artifacts)
  return { root, fixture, evidence: join(artifacts, 'evidence.jsonl'), artifacts }
}

function issueCodes(result: ReturnType<typeof validateRegressionEvidence>): string[] {
  return result.issues.map(issue => issue.code)
}

function parseEvidenceLines(file: string): Array<Record<string, unknown>> {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

test('evidence mode records passing local and full runs while preserving native output and exit code', t => {
  const local = evidenceWork(t)
  writeFixtureFiles(local.fixture, {
    'pass-a.test.ts': [
      "import { test } from 'node:test'",
      "test('fixture a passes', () => { console.log('EVIDENCE_OUTPUT_A') })",
      '',
    ].join('\n'),
    'pass-b.test.ts': [
      "import { test } from 'node:test'",
      "test('fixture b passes', () => { console.log('EVIDENCE_OUTPUT_B') })",
      '',
    ].join('\n'),
  })
  const localRun = runWrapper(local.fixture, [
    '--evidence', local.evidence,
    '--test-concurrency=2',
    'pass-a.test.ts', 'pass-b.test.ts',
  ])
  assert.equal(localRun.status, 0, `${localRun.stdout}\n${localRun.stderr}`)
  assert.match(localRun.stdout, /EVIDENCE_OUTPUT_A/)
  assert.match(localRun.stdout, /EVIDENCE_OUTPUT_B/)
  assert.match(localRun.stdout, /tests 2/)
  assert.equal(localRun.stderr.trim(), '')

  const records = parseEvidenceLines(local.evidence)
  const types = records.map(record => String(record.type))
  assert.ok(types.includes('run_start'))
  assert.ok(types.includes('file_start'))
  assert.ok(types.includes('case'))
  assert.ok(types.includes('file_summary'))
  assert.ok(types.includes('file_complete'))
  assert.ok(types.includes('run_summary'))
  assert.ok(types.includes('run_complete'))
  assert.equal(types.at(-1), 'wrapper_complete')
  const runComplete = records.find(record => record.type === 'run_complete')!
  assert.equal(runComplete.complete, true)
  assert.equal(runComplete.success, true)
  assert.equal((runComplete.counts as Record<string, number>).cases, 2)
  assert.equal((runComplete.counts as Record<string, number>).passed, 2)
  assert.equal(typeof runComplete.durationMs, 'number')
  const runIds = new Set(records.map(record => record.runId))
  assert.equal(runIds.size, 1)
  assert.ok(typeof [...runIds][0] === 'string' && String([...runIds][0]).length > 0)

  const localValidation = validateRegressionEvidence({
    file: local.evidence,
    expectedFiles: ['pass-a.test.ts', 'pass-b.test.ts'],
    mode: 'local',
  })
  assert.equal(localValidation.ok, true, JSON.stringify(localValidation.issues, null, 2))
  assert.deepEqual(localValidation.issues, [])
  assert.equal(localValidation.counts.expectedFiles, 2)
  assert.equal(localValidation.counts.startedFiles, 2)
  assert.equal(localValidation.counts.completedFiles, 2)
  assert.equal(localValidation.counts.summarizedFiles, 2)
  assert.equal(localValidation.counts.cases, 2)
  assert.equal(localValidation.counts.passed, 2)
  assert.equal(localValidation.counts.failed, 0)
  assert.equal(localValidation.counts.skipped, 0)
  assert.equal(localValidation.counts.todo, 0)
  assert.equal(localValidation.counts.cancelled, 0)
  assert.equal(localValidation.counts.timedOut, 0)
  assert.equal(localValidation.counts.files, 2)
  assert.equal(localValidation.cleanup?.ok, true)
  assert.equal(localValidation.wrapper?.exitCode, 0)
  assert.equal(localValidation.wrapper?.signal, null)
  assert.ok(localValidation.durationMs !== null)
  assert.ok(localValidation.runId !== null)

  const fullValidation = validateRegressionEvidence({
    file: local.evidence,
    expectedFiles: ['pass-a.test.ts', 'pass-b.test.ts'],
    mode: 'full',
  })
  assert.equal(fullValidation.ok, true, JSON.stringify(fullValidation.issues, null, 2))

  const full = evidenceWork(t)
  writeFixtureFiles(full.fixture, {
    'tests/full-a.test.ts': [
      "import { test } from 'node:test'",
      "test('full target a passes', () => { console.log('EVIDENCE_FULL_A') })",
      '',
    ].join('\n'),
    'verification/collaboration/full-b.test.ts': [
      "import { test } from 'node:test'",
      "test('full target b passes', () => { console.log('EVIDENCE_FULL_B') })",
      '',
    ].join('\n'),
  })
  const fullRun = runWrapper(full.fixture, [`--evidence=${full.evidence}`])
  assert.equal(fullRun.status, 0, `${fullRun.stdout}\n${fullRun.stderr}`)
  assert.match(fullRun.stdout, /EVIDENCE_FULL_A/)
  assert.match(fullRun.stdout, /EVIDENCE_FULL_B/)
  assert.match(fullRun.stdout, /tests 2/)
  const fullValidationResult = validateRegressionEvidence({
    file: full.evidence,
    expectedFiles: ['tests/full-a.test.ts', 'verification/collaboration/full-b.test.ts'],
    mode: 'full',
  })
  assert.equal(fullValidationResult.ok, true, JSON.stringify(fullValidationResult.issues, null, 2))
  assert.equal(fullValidationResult.counts.cases, 2)
})

test('wrapper refuses to overwrite existing evidence and leaves it unchanged', t => {
  const work = evidenceWork(t)
  writeFixtureFiles(work.fixture, {
    'pass.test.ts': [
      "import { test } from 'node:test'",
      "test('fixture passes', () => { console.log('SHOULD_NOT_RUN') })",
      '',
    ].join('\n'),
  })
  const staleContent = '{"type":"run_start","runId":"stale-run","schemaVersion":1}\n'
  writeFileSync(work.evidence, staleContent, 'utf8')
  const beforeHash = fileSha256(work.evidence)
  const result = runWrapper(work.fixture, ['--evidence', work.evidence, 'pass.test.ts'])
  assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stderr, /already exists/)
  assert.doesNotMatch(result.stdout, /SHOULD_NOT_RUN/)
  assert.equal(fileSha256(work.evidence), beforeHash)
  assert.equal(readFileSync(work.evidence, 'utf8'), staleContent)
  assert.deepEqual(scratchEntries(work.artifacts), [])
})

test('evidence validation rejects missing, empty, malformed, and truncated evidence even after zero exit', t => {
  const work = evidenceWork(t)
  writeFixtureFiles(work.fixture, {
    'pass.test.ts': [
      "import { test } from 'node:test'",
      "test('fixture passes', () => {})",
      '',
    ].join('\n'),
  })
  const zeroEvidence = join(work.root, 'artifacts', 'zero-exit.jsonl')
  const zeroRun = runWrapper(work.fixture, ['--evidence', zeroEvidence, 'pass.test.ts'])
  assert.equal(zeroRun.status, 0, `${zeroRun.stdout}\n${zeroRun.stderr}`)
  assert.equal(validateRegressionEvidence({
    file: zeroEvidence,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  }).ok, true)
  rmSync(zeroEvidence)
  const zeroWithoutEvidence = validateRegressionEvidence({
    file: zeroEvidence,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(zeroWithoutEvidence.ok, false)
  assert.ok(issueCodes(zeroWithoutEvidence).includes('evidence_missing'))

  const missing = validateRegressionEvidence({
    file: join(work.root, 'artifacts', 'never-written.jsonl'),
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(missing.ok, false)
  assert.ok(issueCodes(missing).includes('evidence_missing'))
  assert.equal(missing.counts.cases, 0)

  const empty = join(work.root, 'artifacts', 'empty.jsonl')
  writeFileSync(empty, '', 'utf8')
  const emptyValidation = validateRegressionEvidence({
    file: empty,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(emptyValidation.ok, false)
  assert.ok(issueCodes(emptyValidation).includes('evidence_empty'))
  assert.ok(issueCodes(emptyValidation).includes('run_start_missing'))
  assert.ok(issueCodes(emptyValidation).includes('run_complete_missing'))

  const malformed = join(work.root, 'artifacts', 'malformed.jsonl')
  writeFileSync(malformed, '{"type":"run_start","schemaVersion":1,"runId":"x"}\nnot json\n', 'utf8')
  const malformedValidation = validateRegressionEvidence({
    file: malformed,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(malformedValidation.ok, false)
  assert.ok(issueCodes(malformedValidation).includes('evidence_malformed'))

  const passing = join(work.root, 'artifacts', 'passing.jsonl')
  const passingRun = runWrapper(work.fixture, ['--evidence', passing, 'pass.test.ts'])
  assert.equal(passingRun.status, 0, `${passingRun.stdout}\n${passingRun.stderr}`)
  const passingText = readFileSync(passing, 'utf8')

  const lines = passingText.split(/\r?\n/).filter(line => line.trim().length > 0)
  const completeIndex = lines.findIndex(line => line.includes('"type":"run_complete"'))
  assert.ok(completeIndex > 0)
  const truncated = join(work.root, 'artifacts', 'truncated.jsonl')
  writeFileSync(truncated, `${lines.slice(0, completeIndex).join('\n')}\n`, 'utf8')
  const truncatedValidation = validateRegressionEvidence({
    file: truncated,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(truncatedValidation.ok, false)
  assert.ok(issueCodes(truncatedValidation).includes('run_complete_missing'))
  assert.ok(issueCodes(truncatedValidation).includes('evidence_truncated'))
  assert.ok(issueCodes(truncatedValidation).includes('cleanup_missing'))

  const partial = join(work.root, 'artifacts', 'partial.jsonl')
  writeFileSync(partial, passingText.slice(0, Math.floor(passingText.length / 2)), 'utf8')
  const partialValidation = validateRegressionEvidence({
    file: partial,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(partialValidation.ok, false)
  assert.ok(issueCodes(partialValidation).includes('evidence_truncated'))
})

test('evidence validation rejects wrong, extra, duplicate, and mixed-run file evidence', t => {
  const work = evidenceWork(t)
  writeFixtureFiles(work.fixture, {
    'pass-a.test.ts': [
      "import { test } from 'node:test'",
      "test('a passes', () => {})",
      '',
    ].join('\n'),
    'pass-b.test.ts': [
      "import { test } from 'node:test'",
      "test('b passes', () => {})",
      '',
    ].join('\n'),
  })
  const run = runWrapper(work.fixture, ['--evidence', work.evidence, 'pass-a.test.ts', 'pass-b.test.ts'])
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`)

  const missingExpected = validateRegressionEvidence({
    file: work.evidence,
    expectedFiles: ['pass-a.test.ts'],
    mode: 'local',
  })
  assert.equal(missingExpected.ok, false)
  const missingCodes = issueCodes(missingExpected)
  assert.ok(missingCodes.some(code => code.startsWith('extra_file_')))
  assert.ok(missingCodes.includes('run_complete_files_extra'))
  assert.ok(missingCodes.includes('file_count_mismatch'))

  const extraExpected = validateRegressionEvidence({
    file: work.evidence,
    expectedFiles: ['pass-a.test.ts', 'pass-b.test.ts', 'pass-c.test.ts'],
    mode: 'local',
  })
  assert.equal(extraExpected.ok, false)
  const extraCodes = issueCodes(extraExpected)
  assert.ok(extraCodes.includes('file_not_started'))
  assert.ok(extraCodes.includes('file_not_completed'))
  assert.ok(extraCodes.includes('file_not_summarized'))
  assert.ok(extraCodes.includes('run_complete_files_missing'))

  const duplicateExpected = validateRegressionEvidence({
    file: work.evidence,
    expectedFiles: ['pass-a.test.ts', 'pass-a.test.ts', 'pass-b.test.ts'],
    mode: 'local',
  })
  assert.equal(duplicateExpected.ok, false)
  assert.ok(issueCodes(duplicateExpected).includes('expected_files_duplicate'))

  const runIdMismatch = validateRegressionEvidence({
    file: work.evidence,
    expectedFiles: ['pass-a.test.ts', 'pass-b.test.ts'],
    mode: 'local',
    runId: 'another-run',
  })
  assert.equal(runIdMismatch.ok, false)
  assert.ok(issueCodes(runIdMismatch).includes('run_id_mismatch'))

  const records = parseEvidenceLines(work.evidence)
  const mixed = records.map(record => record.type === 'case' && record.file === 'pass-b.test.ts'
    ? { ...record, runId: 'other-run-id' }
    : record)
  const mixedFile = join(work.root, 'artifacts', 'mixed.jsonl')
  writeFileSync(mixedFile, `${mixed.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const mixedValidation = validateRegressionEvidence({
    file: mixedFile,
    expectedFiles: ['pass-a.test.ts', 'pass-b.test.ts'],
    mode: 'local',
  })
  assert.equal(mixedValidation.ok, false)
  assert.ok(issueCodes(mixedValidation).includes('mixed_run_ids'))

  const firstStart = records.find(record => record.type === 'file_start' && record.file === 'pass-a.test.ts')!
  const duplicated = [...records]
  duplicated.splice(duplicated.indexOf(firstStart), 0, { ...firstStart })
  const duplicateFile = join(work.root, 'artifacts', 'duplicate.jsonl')
  writeFileSync(duplicateFile, `${duplicated.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const duplicateValidation = validateRegressionEvidence({
    file: duplicateFile,
    expectedFiles: ['pass-a.test.ts', 'pass-b.test.ts'],
    mode: 'local',
  })
  assert.equal(duplicateValidation.ok, false)
  assert.ok(issueCodes(duplicateValidation).includes('duplicate_file_start'))
})

test('evidence validation rejects failing, skipped, todo, and abruptly crashed test files', t => {
  const work = evidenceWork(t)
  writeFixtureFiles(work.fixture, {
    'fail.test.ts': [
      "import { test } from 'node:test'",
      "import assert from 'node:assert/strict'",
      "test('fails deliberately', () => { assert.equal(1, 2) })",
      '',
    ].join('\n'),
    'skip-todo.test.ts': [
      "import { test } from 'node:test'",
      "test('skipped case', { skip: true }, () => {})",
      "test('todo case', { todo: true }, () => {})",
      '',
    ].join('\n'),
    'crash.test.ts': [
      "import { test } from 'node:test'",
      "test('crashes abruptly', () => { process.kill(process.pid, 'SIGKILL') })",
      '',
    ].join('\n'),
  })
  const failEvidence = join(work.root, 'artifacts', 'fail.jsonl')
  const failRun = runWrapper(work.fixture, ['--evidence', failEvidence, 'fail.test.ts'])
  assert.equal(failRun.status, 1, `${failRun.stdout}\n${failRun.stderr}`)
  const failValidation = validateRegressionEvidence({
    file: failEvidence,
    expectedFiles: ['fail.test.ts'],
    mode: 'local',
  })
  assert.equal(failValidation.ok, false)
  const failCodes = issueCodes(failValidation)
  assert.ok(failCodes.includes('case_fail'))
  assert.ok(failCodes.includes('file_fail'))
  assert.ok(failCodes.includes('file_exit_nonzero'))
  assert.ok(failCodes.includes('child_exit_nonzero'))
  assert.ok(failCodes.includes('run_not_success'))
  assert.ok(failValidation.counts.failed > 0)

  const skipEvidence = join(work.root, 'artifacts', 'skip-todo.jsonl')
  const skipRun = runWrapper(work.fixture, ['--evidence', skipEvidence, 'skip-todo.test.ts'])
  assert.equal(skipRun.status, 0, `${skipRun.stdout}\n${skipRun.stderr}`)
  const skipValidation = validateRegressionEvidence({
    file: skipEvidence,
    expectedFiles: ['skip-todo.test.ts'],
    mode: 'local',
  })
  assert.equal(skipValidation.ok, false)
  const skipCodes = issueCodes(skipValidation)
  assert.ok(skipCodes.includes('case_skip'))
  assert.ok(skipCodes.includes('case_todo'))
  assert.ok(skipCodes.includes('count_skipped'))
  assert.ok(skipCodes.includes('count_todo'))

  const crashEvidence = join(work.root, 'artifacts', 'crash.jsonl')
  const crashRun = runWrapper(work.fixture, ['--evidence', crashEvidence, 'crash.test.ts'])
  assert.equal(crashRun.status, 1, `${crashRun.stdout}\n${crashRun.stderr}`)
  const crashValidation = validateRegressionEvidence({
    file: crashEvidence,
    expectedFiles: ['crash.test.ts'],
    mode: 'local',
  })
  assert.equal(crashValidation.ok, false)
  const crashCodes = issueCodes(crashValidation)
  assert.ok(crashCodes.includes('file_fail'))
  assert.ok(crashCodes.includes('file_not_summarized'))
  assert.ok(crashCodes.includes('child_exit_nonzero'))
})

test('evidence validation rejects cleanup failures, missing trailer, and failed wrapper metadata', t => {
  const work = evidenceWork(t)
  writeFixtureFiles(work.fixture, {
    'pass.test.ts': [
      "import { test } from 'node:test'",
      "test('passes', () => {})",
      '',
    ].join('\n'),
  })
  const run = runWrapper(work.fixture, ['--evidence', work.evidence, 'pass.test.ts'])
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`)
  assert.equal(validateRegressionEvidence({
    file: work.evidence,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  }).ok, true)

  const records = parseEvidenceLines(work.evidence)
  const wrapper = records.at(-1)!
  assert.equal(wrapper.type, 'wrapper_complete')

  const cleanupFailedRecords = records.map(record => record.type === 'wrapper_complete'
    ? { ...record, cleanup: { ...(record.cleanup as Record<string, unknown>), ok: false, errors: ['simulated cleanup error'] } }
    : record)
  const cleanupFailedFile = join(work.root, 'artifacts', 'cleanup-failed.jsonl')
  writeFileSync(cleanupFailedFile, `${cleanupFailedRecords.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const cleanupFailed = validateRegressionEvidence({
    file: cleanupFailedFile,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(cleanupFailed.ok, false)
  assert.ok(issueCodes(cleanupFailed).includes('cleanup_failed'))

  const noTrailerFile = join(work.root, 'artifacts', 'no-trailer.jsonl')
  writeFileSync(noTrailerFile, `${records.slice(0, -1).map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const noTrailer = validateRegressionEvidence({
    file: noTrailerFile,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(noTrailer.ok, false)
  assert.ok(issueCodes(noTrailer).includes('cleanup_missing'))

  const badExitRecords = records.map(record => record.type === 'wrapper_complete' ? { ...record, exitCode: 7 } : record)
  const badExitFile = join(work.root, 'artifacts', 'bad-exit.jsonl')
  writeFileSync(badExitFile, `${badExitRecords.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const badExit = validateRegressionEvidence({
    file: badExitFile,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(badExit.ok, false)
  assert.ok(issueCodes(badExit).includes('child_exit_nonzero'))

  const signaledRecords = records.map(record => record.type === 'wrapper_complete' ? { ...record, exitCode: null, signal: 'SIGTERM' } : record)
  const signaledFile = join(work.root, 'artifacts', 'signaled.jsonl')
  writeFileSync(signaledFile, `${signaledRecords.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const signaled = validateRegressionEvidence({
    file: signaledFile,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(signaled.ok, false)
  assert.ok(issueCodes(signaled).includes('child_signal'))

  const malformedCleanupRecords = records.map(record => {
    if (record.type !== 'wrapper_complete') return record
    const { cleanup: _cleanup, ...rest } = record
    return rest
  })
  const malformedCleanupFile = join(work.root, 'artifacts', 'malformed-cleanup.jsonl')
  writeFileSync(malformedCleanupFile, `${malformedCleanupRecords.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const malformedCleanup = validateRegressionEvidence({
    file: malformedCleanupFile,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(malformedCleanup.ok, false)
  assert.ok(issueCodes(malformedCleanup).includes('cleanup_invalid'))
})

test('wrapper rejects malformed --evidence usage without spawning tests', t => {
  const work = evidenceWork(t)
  writeFixtureFiles(work.fixture, {
    'pass.test.ts': [
      "import { test } from 'node:test'",
      "test('fixture passes', () => { console.log('SHOULD_NOT_RUN') })",
      '',
    ].join('\n'),
  })
  const missingValue = runWrapper(work.fixture, ['--evidence'])
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /--evidence requires a file path/)
  assert.doesNotMatch(missingValue.stdout, /SHOULD_NOT_RUN/)

  const duplicate = runWrapper(work.fixture, ['--evidence', work.evidence, '--evidence', join(work.root, 'other.jsonl'), 'pass.test.ts'])
  assert.equal(duplicate.status, 2)
  assert.match(duplicate.stderr, /only once/)
  assert.doesNotMatch(duplicate.stdout, /SHOULD_NOT_RUN/)

  const directoryTarget = join(work.root, 'evidence-dir')
  mkdirSync(directoryTarget)
  const directoryRun = runWrapper(work.fixture, ['--evidence', directoryTarget, 'pass.test.ts'])
  assert.equal(directoryRun.status, 2)
  assert.match(directoryRun.stderr, /evidence path is a directory/)
  assert.doesNotMatch(directoryRun.stdout, /SHOULD_NOT_RUN/)
})

test('evidence target validation rejects existing files, directories, links, Git internals, and protected paths before spawning tests', t => {
  const base = evidenceWork(t)
  const work = { ...base, marker: join(base.root, 'marker.txt') }
  writeMarkerFixture(base.fixture)
  const artifacts = base.artifacts

  const existing = join(artifacts, 'existing.jsonl')
  const existingContent = 'keep-existing-file\n'
  writeFileSync(existing, existingContent, 'utf8')
  const existingHash = fileSha256(existing)
  assertEvidenceRejected(work, ['--evidence', existing], /already exists/)
  assert.equal(fileSha256(existing), existingHash)
  assert.equal(readFileSync(existing, 'utf8'), existingContent)

  const readme = join(base.fixture, 'README.md')
  writeFileSync(readme, '# Sentinel readme\n', 'utf8')
  const readmeHash = fileSha256(readme)
  assertEvidenceRejected(work, ['--evidence', readme], /protected|already exists/)
  assert.equal(fileSha256(readme), readmeHash)

  const empty = join(artifacts, 'empty.jsonl')
  writeFileSync(empty, '', 'utf8')
  const emptyHash = fileSha256(empty)
  assertEvidenceRejected(work, ['--evidence', empty], /already exists/)
  assert.equal(fileSha256(empty), emptyHash)
  assert.equal(statSync(empty).size, 0)

  const oldEvidence = join(artifacts, 'old-evidence.jsonl')
  writeFileSync(oldEvidence, '{"type":"run_start","runId":"old-run","schemaVersion":1}\n', 'utf8')
  const oldHash = fileSha256(oldEvidence)
  assertEvidenceRejected(work, ['--evidence', oldEvidence], /already exists/)
  assert.equal(fileSha256(oldEvidence), oldHash)

  const corrupt = join(artifacts, 'corrupt.jsonl')
  writeFileSync(corrupt, '{"type":"run_start"\nnot-json\n', 'utf8')
  const corruptHash = fileSha256(corrupt)
  assertEvidenceRejected(work, ['--evidence', corrupt], /already exists/)
  assert.equal(fileSha256(corrupt), corruptHash)

  const directoryTarget = join(artifacts, 'directory-target')
  mkdirSync(directoryTarget)
  const directoryKeep = join(directoryTarget, 'keep.txt')
  writeFileSync(directoryKeep, 'directory-keep\n', 'utf8')
  const directoryKeepHash = fileSha256(directoryKeep)
  assertEvidenceRejected(work, ['--evidence', directoryTarget], /evidence path is a directory/)
  assert.equal(fileSha256(directoryKeep), directoryKeepHash)

  const victimDir = join(base.root, 'victim-target-dir')
  mkdirSync(victimDir)
  const victimDirFile = join(victimDir, 'keep.txt')
  writeFileSync(victimDirFile, 'victim-dir-content\n', 'utf8')
  const victimDirFileHash = fileSha256(victimDirFile)
  const targetJunction = join(artifacts, 'target-junction')
  symlinkSync(victimDir, targetJunction, process.platform === 'win32' ? 'junction' : 'dir')
  assertEvidenceRejected(work, ['--evidence', targetJunction], /symbolic link or junction/)
  assert.ok(lstatSync(targetJunction).isSymbolicLink())
  assert.equal(fileSha256(victimDirFile), victimDirFileHash)
  assert.deepEqual(readdirSync(victimDir), ['keep.txt'])

  const symlinkVictim = join(base.root, 'victim-symlink-file.txt')
  writeFileSync(symlinkVictim, 'victim-symlink-content\n', 'utf8')
  const symlinkVictimHash = fileSha256(symlinkVictim)
  const targetSymlink = join(artifacts, 'target-symlink.jsonl')
  let fileSymlinkCreated = false
  try {
    symlinkSync(symlinkVictim, targetSymlink, 'file')
    fileSymlinkCreated = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) throw error
  }
  if (fileSymlinkCreated) {
    assertEvidenceRejected(work, ['--evidence', targetSymlink], /symbolic link or junction/)
    assert.equal(fileSha256(symlinkVictim), symlinkVictimHash)
    assert.ok(lstatSync(targetSymlink).isSymbolicLink())
  } else {
    t.diagnostic('file symlink creation is unavailable in this environment; junction coverage remains active')
  }

  const junctionVictim = join(base.root, 'victim-junction-parent')
  mkdirSync(junctionVictim)
  const junctionKeep = join(junctionVictim, 'keep.txt')
  writeFileSync(junctionKeep, 'junction-parent-keep\n', 'utf8')
  const junctionKeepHash = fileSha256(junctionKeep)
  const junctionParent = join(base.root, 'junction-parent')
  symlinkSync(junctionVictim, junctionParent, process.platform === 'win32' ? 'junction' : 'dir')
  const throughJunction = join(junctionParent, 'evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', throughJunction], /symbolic link or junction component/)
  assert.equal(existsSync(join(junctionVictim, 'evidence.jsonl')), false)
  assert.equal(fileSha256(junctionKeep), junctionKeepHash)
  assert.deepEqual(readdirSync(junctionVictim), ['keep.txt'])

  mkdirSync(join(junctionVictim, 'nested'))
  const throughNestedJunction = join(junctionParent, 'nested', 'evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', throughNestedJunction], /symbolic link or junction component/)
  assert.equal(existsSync(join(junctionVictim, 'nested', 'evidence.jsonl')), false)
  assert.equal(fileSha256(junctionKeep), junctionKeepHash)

  const hardVictim = join(base.root, 'hardlink-victim.txt')
  writeFileSync(hardVictim, 'hardlink-victim-content\n', 'utf8')
  const hardVictimHash = fileSha256(hardVictim)
  const hardLinkTarget = join(artifacts, 'hardlink-target.jsonl')
  linkSync(hardVictim, hardLinkTarget)
  assertEvidenceRejected(work, ['--evidence', hardLinkTarget], /hard link/)
  assert.equal(fileSha256(hardLinkTarget), hardVictimHash)
  assert.equal(fileSha256(hardVictim), hardVictimHash)
  assert.equal(statSync(hardLinkTarget).nlink, 2)

  const fixtureGit = join(base.fixture, '.git')
  mkdirSync(fixtureGit)
  const fixtureGitTarget = join(fixtureGit, 'evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', fixtureGitTarget], /Git internals/)
  assert.equal(existsSync(fixtureGitTarget), false)

  const externalGit = join(base.root, '.git')
  mkdirSync(externalGit)
  const externalGitTarget = join(externalGit, 'evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', externalGitTarget], /Git internals/)
  assert.equal(existsSync(externalGitTarget), false)

  const srcDir = join(base.fixture, 'src')
  mkdirSync(srcDir)
  const srcTarget = join(srcDir, 'new-evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', srcTarget], /protected source\/config directory/)
  assert.equal(existsSync(srcTarget), false)

  const packageTarget = join(base.fixture, 'package.json')
  assertEvidenceRejected(work, ['--evidence', packageTarget], /protected source\/config file/)
  assert.equal(existsSync(packageTarget), false)

  const docsDir = join(base.fixture, 'docs')
  mkdirSync(docsDir)
  const docsTarget = join(docsDir, 'new-evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', docsTarget], /protected source\/config directory/)
  assert.equal(existsSync(docsTarget), false)

  const collaborationDir = join(base.fixture, 'verification', 'collaboration')
  mkdirSync(collaborationDir, { recursive: true })
  const collaborationTarget = join(collaborationDir, 'evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', collaborationTarget], /protected directory/)
  assert.equal(existsSync(collaborationTarget), false)

  assert.deepEqual(scratchEntries(artifacts), [])
})

test('wrapper rejects invalid evidence arguments and missing or invalid parents before spawning tests', t => {
  const base = evidenceWork(t)
  const work = { ...base, marker: join(base.root, 'marker.txt') }
  writeMarkerFixture(base.fixture)

  const missingParent = join(base.root, 'missing-parent', 'evidence.jsonl')
  assertEvidenceRejected(work, ['--evidence', missingParent], /parent directory does not exist/)
  assert.equal(existsSync(join(base.root, 'missing-parent')), false)

  const notDir = join(base.root, 'not-a-dir')
  writeFileSync(notDir, 'file-parent-content\n', 'utf8')
  const notDirHash = fileSha256(notDir)
  assertEvidenceRejected(work, ['--evidence', join(notDir, 'evidence.jsonl')], /parent path is not a directory/)
  assert.equal(fileSha256(notDir), notDirHash)

  const nestedDir = join(base.artifacts, 'nested')
  mkdirSync(nestedDir)
  assertEvidenceRejected(work, ['--evidence', `${nestedDir}${sep}`], /must name a file, not a directory/)
  assert.deepEqual(readdirSync(nestedDir), [])

  const rootPath = parsePath(base.root).root
  assertEvidenceRejected(work, ['--evidence', rootPath], /filesystem root/)

  const emptyOption = runWrapper(base.fixture, ['--evidence=', 'marker.test.ts'], {
    OCTODAY_EVIDENCE_MARKER: work.marker,
  })
  assert.equal(emptyOption.status, 2)
  assert.match(emptyOption.stderr, /--evidence requires a non-empty file path/)
  assert.doesNotMatch(emptyOption.stdout, /SHOULD_NOT_RUN/)
  assert.equal(existsSync(work.marker), false)

  const missingBeforeOption = runWrapper(base.fixture, ['--evidence', '--test-concurrency=1', 'marker.test.ts'], {
    OCTODAY_EVIDENCE_MARKER: work.marker,
  })
  assert.equal(missingBeforeOption.status, 2)
  assert.match(missingBeforeOption.stderr, /requires a file path before the next option/)
  assert.doesNotMatch(missingBeforeOption.stdout, /SHOULD_NOT_RUN/)
  assert.equal(existsSync(work.marker), false)

  assert.throws(() => resolveEvidenceTarget('bad\0path', { cwd: base.fixture }), /NUL/)
  assert.throws(() => resolveEvidenceTarget('   ', { cwd: base.fixture }), /blank/)

  if (process.platform === 'win32') {
    assertEvidenceRejected(work, ['--evidence', join(base.artifacts, 'CON')], /reserved on Windows/)
    assertEvidenceRejected(work, ['--evidence', join(base.artifacts, 'evidence.')], /must not end with a dot or space/)
  }
  assert.equal(existsSync(work.marker), false)
})

if (process.platform !== 'win32' && process.getuid?.() !== 0) test('wrapper rejects a non-writable evidence parent directory', t => {
  const base = evidenceWork(t)
  const work = { ...base, marker: join(base.root, 'marker.txt') }
  writeMarkerFixture(base.fixture)
  const parent = join(base.root, 'readonly-parent')
  mkdirSync(parent)
  const keep = join(parent, 'keep.txt')
  writeFileSync(keep, 'readonly-keep\n', 'utf8')
  const keepHash = fileSha256(keep)
  chmodSync(parent, 0o555)
  // Restore permissions before evidenceWork's cleanup hook removes the tree.
  try {
    assert.throws(() => accessSync(parent, constants.W_OK), { code: 'EACCES' })
    assertEvidenceRejected(work, ['--evidence', join(parent, 'evidence.jsonl')], /not writable/)
    assert.equal(fileSha256(keep), keepHash)
    assert.equal(existsSync(join(parent, 'evidence.jsonl')), false)
  } finally {
    chmodSync(parent, 0o755)
  }
})

test('wrapper creates brand-new relative and absolute evidence files with valid structured evidence', t => {
  const base = evidenceWork(t)
  writeFixtureFiles(base.fixture, {
    'pass.test.ts': [
      "import { test } from 'node:test'",
      "test('passes', () => {})",
      '',
    ].join('\n'),
  })
  const relativeDir = join(base.fixture, 'artifacts')
  mkdirSync(relativeDir)
  const relativeRun = runWrapper(base.fixture, ['--evidence', join('artifacts', 'local.jsonl'), 'pass.test.ts'])
  assert.equal(relativeRun.status, 0, `${relativeRun.stdout}\n${relativeRun.stderr}`)
  const relativeTarget = join(relativeDir, 'local.jsonl')
  assert.ok(existsSync(relativeTarget))
  const relativeValidation = validateRegressionEvidence({
    file: relativeTarget,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(relativeValidation.ok, true, JSON.stringify(relativeValidation.issues, null, 2))
  assert.equal(relativeValidation.wrapper?.exitCode, 0)
  assert.deepEqual(readdirSync(relativeDir), ['local.jsonl'])

  const absoluteRun = runWrapper(base.fixture, ['--evidence', base.evidence, 'pass.test.ts'])
  assert.equal(absoluteRun.status, 0, `${absoluteRun.stdout}\n${absoluteRun.stderr}`)
  const absoluteValidation = validateRegressionEvidence({
    file: base.evidence,
    expectedFiles: ['pass.test.ts'],
    mode: 'local',
  })
  assert.equal(absoluteValidation.ok, true, JSON.stringify(absoluteValidation.issues, null, 2))
  assert.deepEqual(readdirSync(base.artifacts), ['evidence.jsonl'])
})

test('evidence publish failure leaves a concurrently created target untouched and removes scratch files', t => {
  const base = evidenceWork(t)
  writeFixtureFiles(base.fixture, {
    'replace.test.ts': [
      "import { test } from 'node:test'",
      "import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "test('replaces evidence target during run', () => {",
      "  const target = process.env.OCTODAY_EVIDENCE_TARGET",
      "  const parent = process.env.OCTODAY_EVIDENCE_PARENT",
      "  const mode = process.env.OCTODAY_EVIDENCE_MODE",
      "  const victim = process.env.OCTODAY_EVIDENCE_VICTIM",
      "  mkdirSync(parent, { recursive: true })",
      "  if (mode === 'file') {",
      "    writeFileSync(target, 'replacement-by-test\\n')",
      "  } else {",
      "    mkdirSync(victim, { recursive: true })",
      "    writeFileSync(join(victim, 'keep.txt'), 'victim')",
      "    symlinkSync(victim, target, process.platform === 'win32' ? 'junction' : 'dir')",
      "  }",
      "})",
      '',
    ].join('\n'),
  })

  const fileTarget = join(base.artifacts, 'replacement.jsonl')
  const fileRun = runWrapper(base.fixture, ['--evidence', fileTarget, 'replace.test.ts'], {
    OCTODAY_EVIDENCE_TARGET: fileTarget,
    OCTODAY_EVIDENCE_PARENT: base.artifacts,
    OCTODAY_EVIDENCE_MODE: 'file',
    OCTODAY_EVIDENCE_VICTIM: join(base.root, 'unused-file-victim'),
  })
  assert.equal(fileRun.status, 1, `${fileRun.stdout}\n${fileRun.stderr}`)
  assert.match(`${fileRun.stdout}${fileRun.stderr}`, /already exists|refusing to overwrite|unable to record/)
  assert.equal(readFileSync(fileTarget, 'utf8'), 'replacement-by-test\n')
  assert.deepEqual(scratchEntries(base.artifacts), [])

  const junctionTarget = join(base.root, 'replacement-junction.jsonl')
  const junctionVictim = join(base.root, 'replacement-victim-dir')
  const junctionRun = runWrapper(base.fixture, ['--evidence', junctionTarget, 'replace.test.ts'], {
    OCTODAY_EVIDENCE_TARGET: junctionTarget,
    OCTODAY_EVIDENCE_PARENT: base.root,
    OCTODAY_EVIDENCE_MODE: 'junction',
    OCTODAY_EVIDENCE_VICTIM: junctionVictim,
  })
  assert.equal(junctionRun.status, 1, `${junctionRun.stdout}\n${junctionRun.stderr}`)
  assert.match(`${junctionRun.stdout}${junctionRun.stderr}`, /already exists|refusing to overwrite|unable to record/)
  assert.ok(lstatSync(junctionTarget).isSymbolicLink())
  assert.equal(readFileSync(join(junctionVictim, 'keep.txt'), 'utf8'), 'victim')
  assert.deepEqual(readdirSync(junctionVictim), ['keep.txt'])
  assert.deepEqual(scratchEntries(base.root), [])
})

test('wrapper_complete failure on a tampered scratch file publishes nothing and leaves victims untouched', t => {
  const base = evidenceWork(t)
  writeFixtureFiles(base.fixture, {
    'tamper.test.ts': [
      "import { test } from 'node:test'",
      "import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "test('tampers with private evidence scratch', () => {",
      "  const parent = process.env.OCTODAY_EVIDENCE_PARENT",
      "  const mode = process.env.OCTODAY_EVIDENCE_TAMPER",
      "  const victim = process.env.OCTODAY_EVIDENCE_VICTIM",
      "  const scratch = readdirSync(parent).find(name => name.startsWith('.octoday-evidence-'))",
      "  if (!scratch) throw new Error('scratch directory not found')",
      "  const file = join(parent, scratch, 'evidence.jsonl')",
      "  rmSync(file, { force: true })",
      "  if (mode === 'junction') {",
      "    mkdirSync(victim, { recursive: true })",
      "    writeFileSync(join(victim, 'keep.txt'), 'victim')",
      "    symlinkSync(victim, file, process.platform === 'win32' ? 'junction' : 'dir')",
      "  }",
      "})",
      '',
    ].join('\n'),
  })

  for (const mode of ['delete', 'junction'] as const) {
    const target = join(base.artifacts, `${mode}-target.jsonl`)
    const victim = join(base.root, `tamper-victim-${mode}`)
    const run = runWrapper(base.fixture, ['--evidence', target, 'tamper.test.ts'], {
      OCTODAY_EVIDENCE_PARENT: base.artifacts,
      OCTODAY_EVIDENCE_TAMPER: mode,
      OCTODAY_EVIDENCE_VICTIM: victim,
    })
    assert.equal(run.status, 1, `${mode}: ${run.stdout}\n${run.stderr}`)
    assert.match(run.stderr, /evidence scratch|missing or unreadable|replaced|symbolic link|unable to record/)
    assert.equal(existsSync(target), false, `${mode}: target must not be published`)
    assert.deepEqual(scratchEntries(base.artifacts), [], `${mode}: scratch must be cleaned up`)
    if (mode === 'junction') {
      assert.equal(readFileSync(join(victim, 'keep.txt'), 'utf8'), 'victim')
      assert.deepEqual(readdirSync(victim), ['keep.txt'])
    }
  }
  assert.deepEqual(readdirSync(base.artifacts), [])
})

test('concurrent wrapper processes requesting the same new evidence path have at most one winner', async t => {
  const base = evidenceWork(t)
  writeFixtureFiles(base.fixture, {
    'slow.test.ts': [
      "import { test } from 'node:test'",
      "test('slow passes', async () => { await new Promise(resolve => setTimeout(resolve, 500)) })",
      '',
    ].join('\n'),
  })
  const [first, second] = await Promise.all([
    runWrapperAsync(base.fixture, ['--evidence', base.evidence, 'slow.test.ts']),
    runWrapperAsync(base.fixture, ['--evidence', base.evidence, 'slow.test.ts']),
  ])
  const results = [first, second]
  const detail = results.map(result => `status=${result.status}\n${result.stdout}\n${result.stderr}`).join('\n---\n')
  const winners = results.filter(result => result.status === 0)
  const losers = results.filter(result => result.status !== 0)
  assert.equal(winners.length, 1, detail)
  assert.equal(losers.length, 1, detail)
  assert.match(losers[0].stderr, /already exists|refusing to overwrite/i)
  const validation = validateRegressionEvidence({
    file: base.evidence,
    expectedFiles: ['slow.test.ts'],
    mode: 'local',
  })
  assert.equal(validation.ok, true, JSON.stringify(validation.issues, null, 2))
  const records = parseEvidenceLines(base.evidence)
  assert.equal(new Set(records.map(record => String(record.runId))).size, 1)
  assert.deepEqual(readdirSync(base.artifacts), ['evidence.jsonl'])
  assert.deepEqual(scratchEntries(base.artifacts), [])
})

test('failing and crashing children keep wrapper trailers, unrelated hashes, and scratch cleanup', t => {
  const base = evidenceWork(t)
  const sentinel = join(base.root, 'sentinel.txt')
  writeFileSync(sentinel, 'unchanged-original\n', 'utf8')
  const sentinelHash = fileSha256(sentinel)
  writeFixtureFiles(base.fixture, {
    'fail.test.ts': [
      "import { test } from 'node:test'",
      "import assert from 'node:assert/strict'",
      "test('fails deliberately', () => { assert.equal(1, 2) })",
      '',
    ].join('\n'),
    'crash.test.ts': [
      "import { test } from 'node:test'",
      "test('crashes abruptly', () => { process.kill(process.pid, 'SIGKILL') })",
      '',
    ].join('\n'),
  })

  const failEvidence = join(base.artifacts, 'fail.jsonl')
  const failRun = runWrapper(base.fixture, ['--evidence', failEvidence, 'fail.test.ts'])
  assert.equal(failRun.status, 1, `${failRun.stdout}\n${failRun.stderr}`)
  assert.ok(existsSync(failEvidence))
  const failRecords = parseEvidenceLines(failEvidence)
  assert.equal(failRecords.at(-1)?.type, 'wrapper_complete')
  assert.equal(failRecords.at(-1)?.exitCode, 1)
  assert.equal(fileSha256(sentinel), sentinelHash)
  assert.deepEqual(scratchEntries(base.artifacts), [])

  const crashEvidence = join(base.artifacts, 'crash.jsonl')
  const crashRun = runWrapper(base.fixture, ['--evidence', crashEvidence, 'crash.test.ts'])
  assert.equal(crashRun.status, 1, `${crashRun.stdout}\n${crashRun.stderr}`)
  assert.ok(existsSync(crashEvidence))
  const crashRecords = parseEvidenceLines(crashEvidence)
  assert.equal(crashRecords.at(-1)?.type, 'wrapper_complete')
  assert.ok(typeof crashRecords.at(-1)?.exitCode === 'number' && crashRecords.at(-1)?.exitCode !== 0)
  assert.equal(fileSha256(sentinel), sentinelHash)
  assert.deepEqual(scratchEntries(base.artifacts), [])
})
