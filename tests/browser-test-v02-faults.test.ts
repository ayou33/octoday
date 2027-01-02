import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { inspectShardReport } from '../scripts/browser-tests-core.ts'
import {
  createFixture, defaultSpec, readManifest, reportRecords, runRunner, runVerify,
} from './browser-test-v02-fixture.ts'

const PASS_SPEC = defaultSpec('pass')

function failingSpec(): string {
  return [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    "test('fails one', () => { assert.equal(1, 2) })",
    '',
  ].join('\n')
}

function skipSpec(): string {
  return [
    "import { test } from 'node:test'",
    "test('skipped one', { skip: 'intentional skip' }, () => {})",
    '',
  ].join('\n')
}

function todoSpec(): string {
  return [
    "import { test } from 'node:test'",
    "test('todo one', { todo: 'later' }, () => {})",
    '',
  ].join('\n')
}

function cancelSpec(): string {
  return [
    "import { test } from 'node:test'",
    "const controller = new AbortController()",
    "test('cancelled one', { signal: controller.signal }, async () => {",
    "  controller.abort(new DOMException('stop', 'AbortError'))",
    "  await new Promise(resolve => setTimeout(resolve, 50))",
    "})",
    '',
  ].join('\n')
}

function timeoutSpec(): string {
  return [
    "import { test } from 'node:test'",
    "test('timeout one', { timeout: 20 }, async () => {",
    "  await new Promise(resolve => setTimeout(resolve, 150))",
    "})",
    '',
  ].join('\n')
}

function crashSpec(): string {
  return [
    "import { test } from 'node:test'",
    "test('crash without summary', () => {",
    "  process.kill(process.pid, 'SIGKILL')",
    '})',
    '',
  ].join('\n')
}

test('V02 selected results are strict for failure, skip, todo, cancel, and timeout while diagnostic semantics stay unchanged', async t => {
  const outcomes: Array<{
    name: string
    spec: string
    expectedOutcome: string
    expectedWarning: RegExp
    verifyCode: string
  }> = [
    { name: 'fail.spec.ts', spec: failingSpec(), expectedOutcome: 'fail', expectedWarning: /failed/, verifyCode: 'test_failed' },
    { name: 'skip.spec.ts', spec: skipSpec(), expectedOutcome: 'skip', expectedWarning: /skipped/, verifyCode: 'test_skipped' },
    { name: 'todo.spec.ts', spec: todoSpec(), expectedOutcome: 'todo', expectedWarning: /todo/, verifyCode: 'test_todo' },
    { name: 'cancel.spec.ts', spec: cancelSpec(), expectedOutcome: 'cancelled', expectedWarning: /cancelled/, verifyCode: 'test_cancel' },
    { name: 'timeout.spec.ts', spec: timeoutSpec(), expectedOutcome: 'timeout', expectedWarning: /timed out/, verifyCode: 'test_timeout' },
  ]
  for (const entry of outcomes) {
    const fixture = await createFixture(t, {
      'pass.spec.ts': PASS_SPEC,
      'other.spec.ts': defaultSpec('other'),
      [entry.name]: entry.spec,
    })
    const out = join(fixture, `selected-${entry.expectedOutcome}`)
    const result = runRunner(fixture, [
      '--mode', 'serial', '--file', 'tests/browser/pass.spec.ts', '--file', `tests/browser/${entry.name}`, '--out', out,
    ])
    assert.equal(result.status, 1, `${entry.name}: ${result.stdout}\n${result.stderr}`)
    assert.match(result.stderr, /failed acceptance/)
    assert.match(result.stderr, /strict selected semantics/)
    assert.doesNotMatch(result.stdout, /Acceptance: selected run passed/)
    const manifest = readManifest(out)
    assert.equal(manifest.complete, true)
    assert.equal(manifest.status, 'failed')
    assert.equal(manifest.exitCode, 1)
    assert.equal(manifest.acceptance.formalEquivalence, false)
    assert.equal(manifest.acceptance.qualified, false)
    assert.equal(manifest.acceptance.qualification, 'selected-strict')
    assert.equal(manifest.acceptance.strict, true)
    assert.match(manifest.acceptance.note, /strict selected semantics/)
    assert.equal(manifest.selection.source, 'explicit')
    assert.equal(manifest.selection.fullSuite, false)
    assert.ok(
      (manifest.acceptance.warnings as string[]).some(warning => entry.expectedWarning.test(warning)),
      `${entry.name} warnings: ${JSON.stringify(manifest.acceptance.warnings)}`,
    )
    const records = reportRecords(out)
    assert.ok(
      records.some(record => record.type === 'case' && record.outcome === entry.expectedOutcome),
      `${entry.name} report must preserve the ${entry.expectedOutcome} outcome`,
    )
    const verified = runVerify(fixture, ['--run', out, '--json'])
    assert.equal(verified.status, 1, `${entry.name}: ${verified.stdout}\n${verified.stderr}`)
    assert.equal(verified.json?.ok, false)
    assert.equal(verified.json?.runQualification, 'selected-strict')
    assert.equal(verified.json?.runStrict, true)
    assert.ok(
      (verified.json?.errors as Array<{ code: string }>).some(error => error.code === entry.verifyCode),
      `${entry.name} verify errors: ${JSON.stringify(verified.json?.errors)}`,
    )
    assert.notEqual(verified.json?.equivalent, true)
  }

  // Diagnostic selection keeps its existing soft skip/todo warning semantics.
  const diagnosticFixture = await createFixture(t, {
    'pass.spec.ts': PASS_SPEC,
    'skip.spec.ts': skipSpec(),
  })
  const diagnosticOut = join(diagnosticFixture, 'selected-diagnostic')
  const diagnostic = runRunner(diagnosticFixture, [
    '--mode', 'serial', '--diagnostic', '--file', 'tests/browser/skip.spec.ts', '--out', diagnosticOut,
  ])
  assert.equal(diagnostic.status, 0, `${diagnostic.stdout}\n${diagnostic.stderr}`)
  const diagnosticManifest = readManifest(diagnosticOut)
  assert.equal(diagnosticManifest.status, 'passed')
  assert.equal(diagnosticManifest.acceptance.mode, 'diagnostic')
  assert.equal(diagnosticManifest.acceptance.qualification, 'diagnostic')
  assert.equal(diagnosticManifest.acceptance.strict, false)
  assert.equal(diagnosticManifest.acceptance.formalEquivalence, false)
  assert.equal(diagnosticManifest.acceptance.qualified, false)
  assert.equal(diagnosticManifest.selection.source, 'explicit')
  assert.ok((diagnosticManifest.acceptance.warnings as string[]).some(warning => /skipped/.test(warning)))
  assert.match(diagnostic.stdout, /qualification=diagnostic strict=false/)
  const diagnosticVerified = runVerify(diagnosticFixture, ['--run', diagnosticOut, '--json'])
  assert.equal(diagnosticVerified.status, 0, `${diagnosticVerified.stdout}\n${diagnosticVerified.stderr}`)
  assert.equal(diagnosticVerified.json?.runQualification, 'diagnostic')
  assert.equal(diagnosticVerified.json?.runStrict, false)
})

test('V02 inspectShardReport reports file lifecycle facts for truncated, missing, and complete reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'octoday-v02-inspect-'))
  const cleanup = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  try {
    const report = join(dir, 'report.jsonl')
    const meta = { schemaVersion: 1, runId: 'run-v02', shardId: 0, shardCount: 1 }
    const alpha = 'tests/browser/alpha.spec.ts'
    const beta = 'tests/browser/beta.spec.ts'
    writeFileSync(report, [
      { ...meta, type: 'run_start' },
      { ...meta, type: 'file_start', file: alpha },
      { ...meta, type: 'case', kind: 'test', file: alpha, path: ['a'], fullName: 'a', line: 1, column: 1, occurrence: 1, outcome: 'pass', passed: true },
      '{"type":"file_com',
    ].map(record => typeof record === 'string' ? record : JSON.stringify(record)).join('\n') + '\n', 'utf8')
    let inspected = inspectShardReport(report, [alpha, beta])
    assert.equal(inspected.readable, true)
    assert.equal(inspected.truncated, true)
    assert.equal(inspected.malformedLines, 1)
    assert.equal(inspected.runCompleteSeen, false)
    assert.deepEqual(inspected.startedFiles, [alpha])
    assert.deepEqual(inspected.completedFiles, [])
    assert.deepEqual(inspected.summarizedFiles, [])
    assert.deepEqual(inspected.assignedFiles, [alpha, beta])
    assert.deepEqual(inspected.assignedNotStartedFiles, [beta])
    assert.deepEqual(inspected.startedNotCompletedFiles, [alpha])
    assert.deepEqual(inspected.completedNotSummarizedFiles, [])
    assert.equal(inspected.lastEventType, 'case')
    assert.equal(inspected.lastEventFile, alpha)

    const completeReport = join(dir, 'complete.jsonl')
    writeFileSync(completeReport, [
      { ...meta, type: 'run_start' },
      { ...meta, type: 'file_start', file: alpha },
      { ...meta, type: 'case', kind: 'test', file: alpha, path: ['a'], fullName: 'a', line: 1, column: 1, occurrence: 1, outcome: 'pass', passed: true },
      { ...meta, type: 'file_summary', file: alpha, success: true, counts: { tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 1 } },
      { ...meta, type: 'file_complete', file: alpha, outcome: 'pass', passed: true, exitCode: 0, signal: null },
      { ...meta, type: 'run_complete', complete: true, success: true, files: [alpha], counts: { files: 1, suites: 0, cases: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 } },
    ].map(record => JSON.stringify(record)).join('\n') + '\n', 'utf8')
    inspected = inspectShardReport(completeReport, [alpha, beta])
    assert.equal(inspected.truncated, false)
    assert.equal(inspected.runCompleteSeen, true)
    assert.deepEqual(inspected.startedFiles, [alpha])
    assert.deepEqual(inspected.completedFiles, [alpha])
    assert.deepEqual(inspected.summarizedFiles, [alpha])
    assert.deepEqual(inspected.assignedNotStartedFiles, [beta])
    assert.deepEqual(inspected.startedNotCompletedFiles, [])
    assert.deepEqual(inspected.completedNotSummarizedFiles, [])
    assert.equal(inspected.lastEventType, 'run_complete')
    assert.equal(inspected.lastEventFile, null)

    const summarizedNotCompleted = join(dir, 'summary-only.jsonl')
    writeFileSync(summarizedNotCompleted, [
      { ...meta, type: 'run_start' },
      { ...meta, type: 'file_start', file: alpha },
      { ...meta, type: 'file_summary', file: alpha, success: true, counts: { tests: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0 } },
    ].map(record => JSON.stringify(record)).join('\n') + '\n', 'utf8')
    inspected = inspectShardReport(summarizedNotCompleted, [alpha, beta])
    assert.equal(inspected.truncated, true)
    assert.deepEqual(inspected.summarizedFiles, [alpha])
    assert.deepEqual(inspected.startedNotCompletedFiles, [alpha])
    assert.deepEqual(inspected.assignedNotStartedFiles, [beta])

    const missing = inspectShardReport(join(dir, 'missing.jsonl'), [alpha, beta])
    assert.equal(missing.readable, false)
    assert.equal(missing.truncated, false)
    assert.deepEqual(missing.assignedNotStartedFiles, [alpha, beta])
    assert.deepEqual(missing.startedFiles, [])
  } finally {
    cleanup()
  }
})

test('V02 crash without summary and missing run_complete are failed with diagnostics', async t => {
  const fixture = await createFixture(t, {
    'crash.spec.ts': crashSpec(),
    'pass.spec.ts': PASS_SPEC,
  })
  const out = join(fixture, 'selected-crash')
  const result = runRunner(fixture, [
    '--mode', 'serial', '--file', 'tests/browser/crash.spec.ts', '--out', out,
  ])
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.equal(manifest.status, 'failed')
  assert.equal(manifest.complete, true)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.equal(manifest.acceptance.strict, true)
  const diagnostics = manifest.shards[0].diagnostics
  assert.ok(diagnostics)
  assert.deepEqual(diagnostics.completedNotSummarizedFiles, ['tests/browser/crash.spec.ts'])
  assert.deepEqual(diagnostics.filesCompleteWithoutSummary, ['tests/browser/crash.spec.ts'])
  assert.equal(diagnostics.reportReadable, true)
  assert.ok(diagnostics.runCompleteSeen)
  assert.ok(diagnostics.runCompleteState)
  assert.equal(diagnostics.runCompleteState.filesStarted.includes('tests/browser/crash.spec.ts'), true)
  const failedFile = diagnostics.runCompleteState.filesFailed.find(
    (entry: { file: string; classificationKind: string | null; observed: Record<string, unknown> }) => entry.file === 'tests/browser/crash.spec.ts',
  )
  if (failedFile) {
    assert.ok(failedFile.classificationKind)
    assert.equal(typeof failedFile.observed, 'object')
  }
  assert.equal(diagnostics.exitCode, manifest.shards[0].exitCode)
  assert.equal(diagnostics.signal, manifest.shards[0].signal)
  assert.match(manifest.errors.join('\n'), /report issue|missing file_summary|File failed/)
  const verified = runVerify(fixture, ['--run', out, '--json'])
  assert.equal(verified.status, 1, `${verified.stdout}\n${verified.stderr}`)
  assert.equal(verified.json?.ok, false)
  assert.ok(
    (verified.json?.errors as Array<{ code: string }>).some(error => error.code === 'file_events_missing' || error.code === 'file_failed'),
  )

  // A reporter that stops after run_start leaves a truncated report with no
  // run_complete; the child itself exited 0, so only report inspection catches it.
  const fixture2 = await createFixture(t, { 'pass.spec.ts': PASS_SPEC })
  await import('node:fs/promises').then(({ writeFile }) => writeFile(
    join(fixture2, 'scripts', 'truncated-reporter.ts'),
    [
      'export default async function* (source: any) {',
      '  for await (const _event of source) { /* discard test events */ }',
      '  yield JSON.stringify({',
      '    schemaVersion: 1,',
      '    runId: process.env.OCTODAY_TEST_RUN_ID,',
      '    shardId: Number(process.env.OCTODAY_TEST_SHARD_ID),',
      '    shardCount: Number(process.env.OCTODAY_TEST_SHARD_COUNT),',
      "    type: 'run_start',",
      '    root: process.env.OCTODAY_TEST_ROOT,',
      '    node: process.version,',
      '    platform: process.platform,',
      '    arch: process.arch,',
      '    productDigest: process.env.OCTODAY_TEST_PRODUCT_DIGEST,',
      "  }) + '\\n'",
      '}',
      '',
    ].join('\n'),
    'utf8',
  ))
  const truncatedOut = join(fixture2, 'selected-truncated')
  const truncatedResult = runRunner(fixture2, [
    '--mode', 'serial', '--file', 'tests/browser/pass.spec.ts',
    '--reporter', 'scripts/truncated-reporter.ts', '--out', truncatedOut,
  ])
  assert.equal(truncatedResult.status, 1, `${truncatedResult.stdout}\n${truncatedResult.stderr}`)
  const truncatedManifest = readManifest(truncatedOut)
  assert.equal(truncatedManifest.status, 'failed')
  assert.equal(truncatedManifest.complete, true)
  assert.equal(truncatedManifest.acceptance.formalEquivalence, false)
  assert.equal(truncatedManifest.acceptance.qualified, false)
  assert.equal(truncatedManifest.acceptance.qualification, 'selected-strict')
  assert.equal(truncatedManifest.acceptance.strict, true)
  const truncatedDiagnostics = truncatedManifest.shards[0].diagnostics
  assert.ok(truncatedDiagnostics)
  assert.equal(truncatedDiagnostics.reportReadable, true)
  assert.equal(truncatedDiagnostics.reportTruncated, true)
  assert.equal(truncatedDiagnostics.runCompleteSeen, false)
  assert.equal(truncatedDiagnostics.runStartSeen, true)
  assert.deepEqual(truncatedDiagnostics.assignedNotStartedFiles, ['tests/browser/pass.spec.ts'])
  assert.equal(truncatedDiagnostics.lastEventType, 'run_start')
  assert.match(truncatedManifest.errors.join('\n'), /missing run_complete/)
  const truncatedVerify = runVerify(fixture2, ['--run', truncatedOut, '--json'])
  assert.equal(truncatedVerify.status, 1, `${truncatedVerify.stdout}\n${truncatedVerify.stderr}`)
  assert.ok((truncatedVerify.json?.errors as Array<{ code: string }>).some(error => error.code === 'report_incomplete'))
})

test('V02 shard diagnostics capture a bounded redacted stderr tail and sweep owned resources', async t => {
  const spec = [
    "import { test } from 'node:test'",
    "import { mkdirSync, writeFileSync, realpathSync, existsSync } from 'node:fs'",
    "import { tmpdir } from 'node:os'",
    "import { join } from 'node:path'",
    "const registry = process.env.OCTODAY_TEST_RESOURCE_DIR",
    "test('writes owned resource', () => {",
    "  if (!registry) throw new Error('missing OCTODAY_TEST_RESOURCE_DIR')",
    "  if (!existsSync(registry)) throw new Error('registry dir must exist before spawn')",
    "  const base = realpathSync(tmpdir())",
    "  const resource = join(base, `octoday-v02-owned-${process.pid}-${Date.now()}`)",
    "  mkdirSync(resource, { recursive: true })",
    "  writeFileSync(join(resource, 'artifact.txt'), 'owned')",
    "  writeFileSync(join(registry, `owned-${process.pid}.json`), JSON.stringify({",
    "    version: 1,",
    "    runId: process.env.OCTODAY_TEST_RUN_ID,",
    "    shardId: process.env.OCTODAY_TEST_SHARD_ID,",
    "    ownerPid: process.pid,",
    "    kind: 'fixture',",
    "    path: resource,",
    "    createdAt: new Date().toISOString(),",
    '  }))',
    "  writeFileSync(join(process.cwd(), 'owned-resource-path.txt'), resource)",
    '})',
    '',
  ].join('\n')
  const fixture = await createFixture(t, { 'resource.spec.ts': spec })
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(fixture, 'scripts', 'spy-reporter.ts'), [
    "import realReporter from './browser-test-reporter.ts'",
    "process.stderr.write('y'.repeat(6000) + ' token=supersecretvalue\\n')",
    "process.stderr.write('Authorization: Bearer ' + 'S'.repeat(5000) + '\\n')",
    'export default async function* (source: any) {',
    '  yield* realReporter(source)',
    '}',
    '',
  ].join('\n'), 'utf8')
  const out = join(fixture, 'resource-run')
  const result = runRunner(fixture, [
    '--mode', 'serial', '--file', 'tests/browser/resource.spec.ts',
    '--reporter', 'scripts/spy-reporter.ts', '--out', out,
  ])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.acceptance.qualified, false)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.equal(manifest.acceptance.strict, true)
  assert.match(result.stdout, /qualification=selected-strict strict=true/)
  assert.match(result.stdout, /Acceptance: selected run passed under strict selected semantics/)
  const resourcePath = readFileSync(join(fixture, 'owned-resource-path.txt'), 'utf8').trim()
  assert.equal(existsSync(resourcePath), false, 'owned resource must be swept after child close')
  const diagnostics = manifest.shards[0].diagnostics
  assert.ok(diagnostics)
  assert.equal(diagnostics.stderrBytes > 6000, true)
  assert.equal(diagnostics.stderrTruncated, true)
  assert.ok(diagnostics.stderrTail.length <= 4096)
  assert.ok(diagnostics.stderrTail.includes('token=[REDACTED]'))
  assert.equal(diagnostics.stderrTail.includes('supersecretvalue'), false)
  assert.equal(diagnostics.stderrTail.includes('S'.repeat(64)), false)
  assert.equal(diagnostics.resourceRegistryDir, join(out, 'resources', 'shard-0'))
  assert.equal(diagnostics.resourceCleanup.examined, 1)
  assert.deepEqual(diagnostics.resourceCleanup.removed, [resourcePath])
  assert.deepEqual(diagnostics.resourceCleanup.skipped, [])
  assert.deepEqual(diagnostics.resourceCleanup.errors, [])
  assert.equal(diagnostics.exitCode, 0)
  assert.equal(diagnostics.signal, null)
  assert.deepEqual(diagnostics.filesMissingComplete, [])
  assert.deepEqual(diagnostics.filesMissingSummary, [])
  assert.deepEqual(diagnostics.filesCompleteWithoutSummary, [])
  assert.deepEqual(diagnostics.cleanup, { ok: true, errors: [] })
  const resourceCleanup = (manifest.cleanups as Array<Record<string, any>>).find(record => record.name === 'shard-0:resources')
  assert.ok(resourceCleanup)
  assert.equal(resourceCleanup.ok, true)
  assert.equal(resourceCleanup.blocking, true)
  assert.equal(manifest.cleanup.ok, true)
  assert.equal(manifest.verify.passed, true)
})

test('V02 unknown or skipped owned resources fail blocking cleanup and verification', async t => {
  const spec = [
    "import { test } from 'node:test'",
    "import { writeFileSync, existsSync } from 'node:fs'",
    "import { tmpdir } from 'node:os'",
    "import { join } from 'node:path'",
    "const registry = process.env.OCTODAY_TEST_RESOURCE_DIR",
    "test('writes an out-of-temp resource record', () => {",
    "  if (!registry) throw new Error('missing OCTODAY_TEST_RESOURCE_DIR')",
    "  const outside = join(tmpdir(), '..', `octoday-v02-outside-${process.pid}`)",
    "  writeFileSync(join(registry, `outside-${process.pid}.json`), JSON.stringify({",
    "    version: 1,",
    "    runId: process.env.OCTODAY_TEST_RUN_ID,",
    "    shardId: process.env.OCTODAY_TEST_SHARD_ID,",
    "    ownerPid: process.pid,",
    "    kind: 'fixture',",
    "    path: outside,",
    "    createdAt: new Date().toISOString(),",
    '  }))',
    "  if (existsSync(outside)) throw new Error('fixture path must not exist')",
    '})',
    '',
  ].join('\n')
  const fixture = await createFixture(t, { 'leak.spec.ts': spec })
  const out = join(fixture, 'leak-run')
  const result = runRunner(fixture, [
    '--mode', 'serial', '--file', 'tests/browser/leak.spec.ts', '--out', out,
  ])
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.equal(manifest.status, 'failed')
  assert.equal(manifest.exitCode, 1)
  assert.equal(manifest.acceptance.qualified, false)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.cleanup.ok, false)
  const resourceCleanup = (manifest.cleanups as Array<Record<string, any>>).find(record => record.name === 'shard-0:resources')
  assert.ok(resourceCleanup)
  assert.equal(resourceCleanup.ok, false)
  assert.equal(resourceCleanup.blocking, true)
  assert.match(resourceCleanup.detail, /skipped|outside/)
  assert.match(manifest.cleanup.errors.join('\n'), /shard-0:resources/)
  const diagnostics = manifest.shards[0].diagnostics
  assert.ok(diagnostics)
  assert.equal(diagnostics.resourceCleanup.skipped.length, 1)
  assert.match(diagnostics.resourceCleanup.skipped[0].reason, /outside the OS temporary directory/)
  const verified = runVerify(fixture, ['--run', out, '--json'])
  assert.equal(verified.status, 1, `${verified.stdout}\n${verified.stderr}`)
  assert.ok((verified.json?.errors as Array<{ code: string }>).some(error => error.code === 'cleanup_failed'))
})

test('V02 timeout aborts a selected run without reporting success, sweeps resources, and records diagnostics', async t => {
  const slowSpec = [
    "import { test } from 'node:test'",
    "import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'",
    "import { tmpdir } from 'node:os'",
    "import { join } from 'node:path'",
    "const registry = process.env.OCTODAY_TEST_RESOURCE_DIR",
    "const base = realpathSync(tmpdir())",
    "const resource = join(base, `octoday-v02-timeout-owned-${process.pid}-${Date.now()}`)",
    "mkdirSync(resource, { recursive: true })",
    "writeFileSync(join(resource, 'artifact.txt'), 'owned before timeout')",
    "if (!registry) throw new Error('missing OCTODAY_TEST_RESOURCE_DIR')",
    "writeFileSync(join(registry, `timeout-${process.pid}.json`), JSON.stringify({",
    "  version: 1, runId: process.env.OCTODAY_TEST_RUN_ID, shardId: process.env.OCTODAY_TEST_SHARD_ID,",
    "  ownerPid: process.pid, kind: 'fixture', path: resource, createdAt: new Date().toISOString(),",
    '}))',
    "writeFileSync(join(process.cwd(), 'timeout-resource-path.txt'), resource)",
    "test('slow one', async () => {",
    "  await new Promise(resolve => setTimeout(resolve, 10_000))",
    '})',
    '',
  ].join('\n')
  const fixture = await createFixture(t, { 'slow.spec.ts': slowSpec })
  const out = join(fixture, 'timeout-run')
  const result = runRunner(fixture, [
    '--mode', 'serial', '--file', 'tests/browser/slow.spec.ts', '--timeout-ms', '1500', '--out', out,
  ])
  assert.equal(result.status, 124, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.equal(manifest.status, 'timed-out')
  assert.equal(manifest.complete, false)
  assert.equal(manifest.interruptedBy, 'timeout')
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.equal(manifest.acceptance.strict, true)
  const diagnostics = manifest.shards[0].diagnostics
  assert.ok(diagnostics)
  assert.ok(
    diagnostics.assignedNotStartedFiles.includes('tests/browser/slow.spec.ts')
    || diagnostics.startedNotCompletedFiles.includes('tests/browser/slow.spec.ts'),
  )
  const resourcePath = readFileSync(join(fixture, 'timeout-resource-path.txt'), 'utf8').trim()
  assert.equal(existsSync(resourcePath), false, 'owned resource must be swept on timeout abort')
  assert.equal(diagnostics.resourceCleanup.removed.includes(resourcePath), true)
  assert.ok((manifest.cleanups as Array<Record<string, any>>).some(record => record.name === 'shard-0:resources'))
  assert.doesNotMatch(result.stdout, /Acceptance: selected run passed/)
})
