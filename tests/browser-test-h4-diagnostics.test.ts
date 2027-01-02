import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import browserTestReporter, { H4_REPORTER_LIMITS } from '../scripts/browser-test-reporter.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const reporterPath = join(repoRoot, 'scripts', 'browser-test-reporter.ts')
const verifyScript = join(repoRoot, 'scripts', 'browser-test-verify.ts')

interface RecordMap {
  [key: string]: any
}

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `octoday-h4-${prefix}-`))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

function asyncEvents(events: Array<Record<string, unknown>>): AsyncIterable<never> {
  return (async function* () {
    for (const event of events) yield event
  })() as AsyncIterable<never>
}

async function collect(source: AsyncIterable<never>): Promise<{ records: RecordMap[]; raw: string }> {
  const chunks: string[] = []
  for await (const chunk of browserTestReporter(source)) chunks.push(chunk)
  const raw = chunks.join('')
  const lines = raw.split(/\r?\n/).filter(line => line.trim().length > 0)
  const records = lines.map(line => JSON.parse(line) as RecordMap)
  return { records, raw }
}

async function withReporterEnv(overrides: Record<string, string>, run: () => Promise<void>) {
  const saved = new Map<string, string | undefined>()
  for (const key of Object.keys(overrides)) {
    saved.set(key, process.env[key])
    process.env[key] = overrides[key]
  }
  try {
    await run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function fileLifecycleEvents(
  fileAbs: string,
  file: string,
  summary: Record<string, unknown> | null,
  complete: Record<string, unknown> | null,
): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = []
  events.push({
    type: 'test:enqueue',
    data: { file: fileAbs, name: fileAbs, nesting: 0, line: 1, column: 1 },
  })
  if (summary) events.push({ type: 'test:summary', data: { file: fileAbs, ...summary } })
  if (complete) events.push({ type: 'test:complete', data: { file: fileAbs, name: fileAbs, nesting: 0, line: 1, column: 1, ...complete } })
  return events
}

test('H4 file-level completion preserves Node exit/signal/error facts and separates observed values from classification', async t => {
  const root = tempDir(t, 'file-facts')
  const fileAbs = (name: string) => join(root, name)
  const summary = { success: false, counts: { tests: 1, failed: 1, passed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 1 }, duration_ms: 12 }

  const events: Array<Record<string, unknown>> = [
    ...fileLifecycleEvents(fileAbs('pass.spec.mjs'), 'pass.spec.mjs',
      { success: true, counts: { tests: 1, failed: 0, passed: 1, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 1 }, duration_ms: 5 },
      { details: { passed: true, type: 'test', duration_ms: 5 } }),
    ...fileLifecycleEvents(fileAbs('crash.spec.mjs'), 'crash.spec.mjs', summary,
      { details: { passed: false, type: 'test', duration_ms: 20, error: {
        name: 'Error', message: 'test failed', code: 'ERR_TEST_FAILURE', failureType: 'testCodeFailure',
        exitCode: 3221226505, signal: null, cause: 'test failed',
      } } }),
    ...fileLifecycleEvents(fileAbs('signalled.spec.mjs'), 'signalled.spec.mjs', summary,
      { details: { passed: false, type: 'test', duration_ms: 21, error: {
        name: 'Error', message: 'test failed', code: 'ERR_TEST_FAILURE', failureType: 'testCodeFailure',
        exitCode: null, signal: 'SIGKILL',
      } } }),
    ...fileLifecycleEvents(fileAbs('asserted.spec.mjs'), 'asserted.spec.mjs', summary,
      { details: { passed: false, type: 'test', duration_ms: 22, error: {
        name: 'Error', message: 'test failed', code: 'ERR_TEST_FAILURE', failureType: 'subtestsFailed',
        exitCode: 1, signal: null,
      } } }),
    ...fileLifecycleEvents(fileAbs('timeout.spec.mjs'), 'timeout.spec.mjs', summary,
      { details: { passed: false, type: 'test', duration_ms: 23, error: {
        name: 'Error', message: 'test timed out', code: 'ERR_TEST_FAILURE', failureType: 'testTimeoutFailure',
      } } }),
    ...fileLifecycleEvents(fileAbs('cancelled.spec.mjs'), 'cancelled.spec.mjs', summary,
      { details: { passed: false, type: 'test', duration_ms: 24, error: {
        name: 'AbortError', message: 'This operation was aborted', stack: 'AbortError: This operation was aborted\n    at fixture',
      } } }),
    { type: 'test:summary', data: { success: false, counts: { tests: 6, failed: 5, passed: 1, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 6 }, duration_ms: 100 } },
  ]

  await withReporterEnv({
    OCTODAY_TEST_RUN_ID: 'h4-run-facts',
    OCTODAY_TEST_SHARD_ID: '2',
    OCTODAY_TEST_SHARD_COUNT: '4',
    OCTODAY_TEST_MODE: 'shard',
    OCTODAY_TEST_ROOT: root,
  }, async () => {
    const { records } = await collect(asyncEvents(events))
    const completes = new Map(records.filter(record => record.type === 'file_complete').map(record => [record.file, record]))
    assert.equal(completes.size, 6)

    const pass = completes.get('pass.spec.mjs')!
    assert.equal(pass.outcome, 'pass')
    assert.equal(pass.exitCode, null)
    assert.equal(pass.signal, null)
    assert.equal(pass.observed.passed, true)
    assert.equal(pass.observed.error, undefined, 'Node supplied no error for a passing file')
    assert.equal(pass.classification.kind, 'pass')
    assert.equal(pass.classification.basis, 'observed_event_fields')

    const crash = completes.get('crash.spec.mjs')!
    assert.equal(crash.outcome, 'fail')
    assert.equal(crash.exitCode, 3221226505)
    assert.equal(crash.signal, null)
    assert.equal(crash.observed.error.exitCode, 3221226505)
    assert.equal(crash.observed.error.signal, null)
    assert.equal(crash.observed.error.failureType, 'testCodeFailure')
    assert.equal(crash.observed.error.code, 'ERR_TEST_FAILURE')
    assert.equal(crash.observed.error.hasCause, true)
    assert.equal(crash.classification.kind, 'process_exit_nonzero')
    assert.equal(crash.classification.basis, 'observed_event_fields')
    assert.equal(crash.error.exitCode, 3221226505)

    const signalled = completes.get('signalled.spec.mjs')!
    assert.equal(signalled.exitCode, null)
    assert.equal(signalled.signal, 'SIGKILL')
    assert.equal(signalled.classification.kind, 'process_signalled')

    const asserted = completes.get('asserted.spec.mjs')!
    assert.equal(asserted.classification.kind, 'subtests_failed')
    assert.equal(asserted.exitCode, 1)

    const timeout = completes.get('timeout.spec.mjs')!
    assert.equal(timeout.outcome, 'timeout')
    assert.equal(timeout.classification.kind, 'timeout')
    assert.equal(timeout.observed.error.exitCode, undefined, 'Node did not supply exitCode for this synthetic timeout event')

    const cancelled = completes.get('cancelled.spec.mjs')!
    assert.equal(cancelled.outcome, 'cancelled')
    assert.equal(cancelled.classification.kind, 'cancelled')

    const complete = records.at(-1)!
    assert.equal(complete.type, 'run_complete')
    assert.equal(complete.complete, true)
    assert.equal(complete.success, false)
    assert.equal(complete.runId, 'h4-run-facts')
    assert.equal(complete.shardId, 2)
    assert.equal(complete.shardCount, 4)
    assert.equal(complete.state.runSummarySeen, true)
    assert.deepEqual(complete.state.filesMissingComplete, [])
    assert.deepEqual(complete.state.filesMissingSummary, [])
    assert.deepEqual(complete.state.filesTimedOut, ['timeout.spec.mjs'])
    assert.deepEqual(complete.state.filesCancelled, ['cancelled.spec.mjs'])
    const failed = new Map((complete.state.filesFailed as RecordMap[]).map(entry => [entry.file, entry]))
    assert.deepEqual([...failed.keys()].sort(), ['asserted.spec.mjs', 'cancelled.spec.mjs', 'crash.spec.mjs', 'signalled.spec.mjs', 'timeout.spec.mjs'])
    assert.equal(failed.get('crash.spec.mjs')?.classification.kind, 'process_exit_nonzero')
    assert.equal(failed.get('crash.spec.mjs')?.observed.failureType, 'testCodeFailure')
    assert.equal(complete.state.lastSourceEvent.type, 'test:summary')
    assert.equal(complete.state.lastEmittedRecord.type, 'run_summary')
    assert.ok(complete.state.fileLastEvents['crash.spec.mjs'])
    assert.equal(complete.cleanupFacts.observedByReporter, false)
    assert.ok(Array.isArray(complete.cleanupFacts.manifestFields))
    for (const record of records) {
      if (record.type === 'log' || record.type === 'diagnostic') continue
      assert.equal(record.runId, 'h4-run-facts')
      assert.equal(record.shardId, 2)
      assert.equal(record.shardCount, 4)
    }
  })
})

test('H4 reporter bounds and redacts logs and diagnostics with per-file attribution and truncation metadata', async t => {
  const root = tempDir(t, 'capture')
  const fileA = join(root, 'a.spec.mjs')
  const fileB = join(root, 'b.spec.mjs')
  const longStderr = `stderr-head token=stderrsecret123 Bearer abcdefghijklmnop ${'x'.repeat(12000)}`
  const events: Array<Record<string, unknown>> = [
    ...fileLifecycleEvents(fileA, 'a.spec.mjs', null, null),
    { type: 'test:stderr', data: { file: fileA, message: longStderr } },
    { type: 'test:stdout', data: { file: fileA, message: 'short stdout ok' } },
    { type: 'test:diagnostic', data: { file: fileA, line: 7, column: 3, nesting: 0, level: 'info', message: `diag api_key=diagsecret456 ${'q'.repeat(8000)}` } },
    { type: 'test:diagnostic', data: { file: fileA, nesting: 0, level: 'info', message: 'short diag' } },
  ]
  for (let index = 0; index < 20; index++) {
    events.push({ type: 'test:stderr', data: { file: fileA, message: `flood-${index} token=floodsecret ${'z'.repeat(5000)}` } })
  }
  events.push({ type: 'test:stderr', data: { file: fileB, message: 'file-b-stderr token=filesecret789' } })
  events.push({ type: 'test:stdout', data: { file: fileB, message: `file-b-stdout ${'w'.repeat(6000)}` } })
  events.push({ type: 'test:diagnostic', data: { nesting: 0, level: 'info', message: `run-diag ${'r'.repeat(5000)}` } })
  events.push({ type: 'test:summary', data: { success: true, counts: { tests: 0, failed: 0, passed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0, topLevel: 0 }, duration_ms: 1 } })

  await withReporterEnv({
    OCTODAY_TEST_RUN_ID: 'h4-run-capture',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_MODE: 'diagnostic',
    OCTODAY_TEST_ROOT: root,
  }, async () => {
    const { records, raw } = await collect(asyncEvents(events))
    for (const secret of ['stderrsecret123', 'abcdefghijklmnop', 'diagsecret456', 'floodsecret', 'filesecret789']) {
      assert.ok(!raw.includes(secret), `secret ${secret} must not appear anywhere in JSONL output`)
    }
    assert.ok(raw.includes('[REDACTED]'))

    const logs = records.filter(record => record.type === 'log')
    const stderrA = logs.find(record => record.stream === 'stderr' && record.file === 'a.spec.mjs' && String(record.message).startsWith('stderr-head'))!
    assert.equal(stderrA.originalLength, longStderr.length)
    assert.equal(stderrA.truncated, true)
    assert.equal(stderrA.redacted, true)
    assert.ok(stderrA.capturedLength <= H4_REPORTER_LIMITS.logMessageChars)
    assert.equal(stderrA.message.length, stderrA.capturedLength)
    assert.match(stderrA.message, /token=\[REDACTED\]/)
    assert.equal(stderrA.fileAbs, fileA)

    const shortStdout = logs.find(record => record.stream === 'stdout' && record.file === 'a.spec.mjs' && record.message === 'short stdout ok')!
    assert.equal(shortStdout.originalLength, 'short stdout ok'.length)
    assert.equal(shortStdout.capturedLength, 'short stdout ok'.length)
    assert.equal(shortStdout.truncated, false)
    assert.equal(shortStdout.redacted, false)
    assert.equal(shortStdout.suppressed, undefined)

    const fileALogs = logs.filter(record => record.file === 'a.spec.mjs')
    for (const stream of ['stderr', 'stdout']) {
      const captured = fileALogs
        .filter(record => record.stream === stream)
        .reduce((sum, record) => sum + Number(record.capturedLength ?? 0), 0)
      assert.ok(captured <= H4_REPORTER_LIMITS.logCapturedCharsPerFile, `file A ${stream} captured ${captured} chars`)
    }
    const suppressed = fileALogs.filter(record => record.suppressed === true)
    assert.ok(suppressed.length > 0, 'budget exhaustion must mark later messages as suppressed')
    assert.ok(suppressed.every(record => record.truncated === true && record.message === '' && record.originalLength > 0))

    const fileBStderr = logs.find(record => record.file === 'b.spec.mjs' && record.stream === 'stderr')!
    assert.equal(fileBStderr.message, 'file-b-stderr token=[REDACTED]')
    assert.equal(fileBStderr.truncated, false)
    assert.equal(fileBStderr.redacted, true)
    const fileBStdout = logs.find(record => record.file === 'b.spec.mjs' && record.stream === 'stdout')!
    assert.equal(fileBStdout.truncated, true)
    assert.ok(fileBStdout.capturedLength <= H4_REPORTER_LIMITS.logMessageChars)

    const diagnostics = records.filter(record => record.type === 'diagnostic')
    const fileADiag = diagnostics.find(record => record.file === 'a.spec.mjs' && String(record.message).startsWith('diag '))!
    assert.equal(fileADiag.line, 7)
    assert.equal(fileADiag.column, 3)
    assert.equal(fileADiag.originalLength, `diag api_key=diagsecret456 ${'q'.repeat(8000)}`.length)
    assert.equal(fileADiag.truncated, true)
    assert.equal(fileADiag.redacted, true)
    assert.ok(fileADiag.capturedLength <= H4_REPORTER_LIMITS.diagnosticMessageChars)
    assert.match(fileADiag.message, /api_key=\[REDACTED\]/)
    const shortDiag = diagnostics.find(record => record.message === 'short diag')!
    assert.equal(shortDiag.truncated, false)
    assert.equal(shortDiag.originalLength, 'short diag'.length)
    const runDiag = diagnostics.find(record => record.file === undefined && String(record.message).startsWith('run-diag'))!
    assert.equal(runDiag.truncated, true)
    assert.ok(runDiag.capturedLength <= H4_REPORTER_LIMITS.diagnosticMessageChars)

    const complete = records.at(-1)!
    assert.equal(complete.logCapture.events, logs.length)
    assert.equal(complete.logCapture.truncatedEvents, logs.filter(record => record.truncated === true).length)
    assert.equal(complete.logCapture.suppressedEvents, suppressed.length)
    assert.ok(complete.logCapture.capturedChars <= H4_REPORTER_LIMITS.logCapturedCharsPerFile * 2)
    assert.equal(complete.diagnosticCapture.events, diagnostics.length)
  })
})

test('H4 reporter reports missing file summaries and run summary instead of claiming a complete run', async t => {
  const root = tempDir(t, 'missing-summary')
  const file = join(root, 'stalled.spec.mjs')
  const stalled: Array<Record<string, unknown>> = [
    { type: 'test:enqueue', data: { file, name: file, nesting: 0, line: 1, column: 1 } },
    { type: 'test:stderr', data: { file, message: 'stalled-child-output token=stalledsecret' } },
  ]
  await withReporterEnv({
    OCTODAY_TEST_RUN_ID: 'h4-run-missing',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_ROOT: root,
  }, async () => {
    const { records, raw } = await collect(asyncEvents(stalled))
    const complete = records.at(-1)!
    assert.equal(complete.type, 'run_complete')
    assert.equal(complete.complete, false)
    assert.equal(complete.success, false)
    assert.equal(complete.state.runSummarySeen, false)
    assert.deepEqual(complete.state.filesStarted, ['stalled.spec.mjs'])
    assert.deepEqual(complete.state.filesCompleted, [])
    assert.deepEqual(complete.state.filesMissingComplete, ['stalled.spec.mjs'])
    assert.deepEqual(complete.state.filesMissingSummary, ['stalled.spec.mjs'])
    assert.equal(complete.state.lastSourceEvent.type, 'test:stderr')
    assert.equal(complete.state.lastEmittedRecord.type, 'log')
    assert.equal(complete.state.fileLastEvents['stalled.spec.mjs'].type, 'test:stderr')
    const codes = (complete.warnings as Array<{ code: string }>).map(warning => warning.code)
    assert.ok(codes.includes('missing_run_summary'))
    assert.ok(codes.includes('file_missing_complete'))
    assert.ok(!raw.includes('stalledsecret'))
    assert.equal(records.filter(record => record.type === 'file_complete').length, 0)
    assert.equal(records.filter(record => record.type === 'file_summary').length, 0)
  })

  async function* failingSource() {
    yield { type: 'test:enqueue', data: { file, name: file, nesting: 0, line: 1, column: 1 } }
    yield { type: 'test:stderr', data: { file, message: 'before-crash token=crashsecret999' } }
    throw new Error('event stream truncated')
  }
  await withReporterEnv({
    OCTODAY_TEST_RUN_ID: 'h4-run-throw',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_ROOT: root,
  }, async () => {
    const chunks: string[] = []
    for await (const chunk of browserTestReporter(failingSource() as AsyncIterable<never>)) chunks.push(chunk)
    const raw = chunks.join('')
    assert.ok(!raw.includes('crashsecret999'))
    const records = raw.split(/\r?\n/).filter(line => line.trim().length > 0).map(line => JSON.parse(line) as RecordMap)
    assert.ok(records.some(record => record.type === 'reporter_error'))
    const complete = records.at(-1)!
    assert.equal(complete.type, 'run_complete')
    assert.equal(complete.complete, false)
    assert.equal(complete.success, false)
    assert.match(String(complete.error?.message), /event stream truncated/)
    assert.equal(complete.state.runSummarySeen, false)
    assert.deepEqual(complete.state.filesMissingComplete, ['stalled.spec.mjs'])
    assert.equal(complete.state.lastEmittedRecord.type, 'reporter_error')
  })
})

test('H4 actual Node 24 fixtures preserve failure exit facts, bound/redact logs, and do not mutate source artifacts', t => {
  const dir = tempDir(t, 'fixtures')
  const outPath = join(dir, 'report.jsonl')
  const fixtures: Record<string, string> = {
    'assert-fail.spec.mjs': `
import { test } from 'node:test'
import assert from 'node:assert/strict'
test('assertion fails', () => { assert.equal(1, 2) })
`,
    'crash-exit.spec.mjs': `
process.stderr.write('CRASH_STDERR_MARKER token=crashsecret123\\n')
process.exit(7)
`,
    'stderr-large.spec.mjs': `
import { test } from 'node:test'
console.error('STDERR_MARKER token=stderrsecret123 Bearer abcdefghijklmnop ' + 'x'.repeat(12000))
console.log('STDOUT_MARKER ' + 'y'.repeat(12000))
test('passes with output', () => {})
`,
    'timeout-cancel.spec.mjs': `
import { test } from 'node:test'
test('times out', { timeout: 50 }, async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
test('cancels', { signal: AbortSignal.abort() }, () => {})
`,
  }
  const fixturePaths = Object.keys(fixtures).map(name => join(dir, name))
  for (const [name, content] of Object.entries(fixtures)) writeFileSync(join(dir, name), content, 'utf8')
  const before = new Map(fixturePaths.map(path => [path, hashFile(path)]))

  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('OCTODAY_TEST_')) delete env[key]
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  Object.assign(env, {
    OCTODAY_TEST_RUN_ID: 'h4-run-node-fixtures',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_MODE: 'diagnostic',
    OCTODAY_TEST_ROOT: dir,
    OCTODAY_TEST_PRODUCT_DIGEST: 'h4-fixture-digest',
  })
  const result = spawnSync(process.execPath, [
    '--test',
    '--test-concurrency=1',
    `--test-reporter=${pathToFileURL(reporterPath).href}`,
    `--test-reporter-destination=${outPath}`,
    ...Object.keys(fixtures),
  ], { cwd: dir, env, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  assert.equal(result.status, 1, `expected failing fixture run, got ${result.status}\n${result.stderr}`)

  const raw = readFileSync(outPath, 'utf8')
  const records = raw.split(/\r?\n/).filter(line => line.trim().length > 0).map(line => JSON.parse(line) as RecordMap)
  for (const secret of ['crashsecret123', 'stderrsecret123', 'abcdefghijklmnop']) {
    assert.ok(!raw.includes(secret), `secret ${secret} must not be written to JSONL`)
  }
  for (const path of fixturePaths) {
    assert.equal(hashFile(path), before.get(path), `fixture ${path} must not be mutated`)
  }

  const completes = new Map(records.filter(record => record.type === 'file_complete').map(record => [record.file, record]))
  assert.deepEqual([...completes.keys()].sort(), [...Object.keys(fixtures)].sort())

  const assertFile = completes.get('assert-fail.spec.mjs')!
  assert.equal(assertFile.outcome, 'fail')
  assert.equal(assertFile.exitCode, 1)
  assert.equal(assertFile.classification.kind, 'subtests_failed')
  assert.equal(assertFile.observed.error.failureType, 'subtestsFailed')
  assert.equal(assertFile.observed.error.code, 'ERR_TEST_FAILURE')
  assert.match(String(assertFile.error?.message), /test failed/)

  const crashFile = completes.get('crash-exit.spec.mjs')!
  assert.equal(crashFile.outcome, 'fail')
  assert.equal(crashFile.exitCode, 7)
  assert.equal(crashFile.signal, null)
  assert.equal(crashFile.classification.kind, 'process_exit_nonzero')
  assert.equal(crashFile.observed.error.failureType, 'testCodeFailure')
  assert.equal(crashFile.observed.error.exitCode, 7)
  assert.equal(crashFile.observed.error.signal, null)
  assert.equal(crashFile.observed.error.hasCause, true)

  const logs = records.filter(record => record.type === 'log')
  const crashLog = logs.find(record => record.file === 'crash-exit.spec.mjs' && record.stream === 'stderr')!
  assert.ok(crashLog, 'crash stderr must be attributed to its file')
  assert.match(crashLog.message, /CRASH_STDERR_MARKER/)
  assert.match(crashLog.message, /token=\[REDACTED\]/)
  assert.equal(crashLog.redacted, true)

  const largeStderr = logs.find(record => record.file === 'stderr-large.spec.mjs' && record.stream === 'stderr')!
  assert.equal(largeStderr.truncated, true)
  assert.equal(largeStderr.redacted, true)
  assert.ok(largeStderr.originalLength > H4_REPORTER_LIMITS.logMessageChars)
  assert.ok(largeStderr.capturedLength <= H4_REPORTER_LIMITS.logMessageChars)
  assert.match(largeStderr.message, /STDERR_MARKER/)
  assert.match(largeStderr.message, /token=\[REDACTED\]/)
  const largeStdout = logs.find(record => record.file === 'stderr-large.spec.mjs' && record.stream === 'stdout')!
  assert.equal(largeStdout.truncated, true)
  assert.ok(largeStdout.capturedLength <= H4_REPORTER_LIMITS.logMessageChars)
  assert.match(largeStdout.message, /STDOUT_MARKER/)

  const cases = records.filter(record => record.type === 'case')
  const timedOut = cases.find(record => record.file === 'timeout-cancel.spec.mjs' && record.name === 'times out')!
  assert.equal(timedOut.outcome, 'timeout')
  const cancelled = cases.find(record => record.file === 'timeout-cancel.spec.mjs' && record.name === 'cancels')!
  assert.equal(cancelled.outcome, 'cancelled')
  const timeoutFile = completes.get('timeout-cancel.spec.mjs')!
  assert.equal(timeoutFile.outcome, 'fail')
  assert.equal(timeoutFile.classification.kind, 'subtests_failed')

  const complete = records.at(-1)!
  assert.equal(complete.type, 'run_complete')
  assert.equal(complete.complete, true)
  assert.equal(complete.success, false)
  assert.equal(complete.runId, 'h4-run-node-fixtures')
  assert.equal(complete.shardId, 0)
  assert.equal(complete.state.runSummarySeen, true)
  assert.deepEqual(complete.state.filesMissingComplete, [])
  // Node reports file_complete for an abrupt top-level exit but emits no file-level test:summary.
  assert.deepEqual(complete.state.filesMissingSummary, ['crash-exit.spec.mjs'])
  assert.deepEqual(complete.state.filesCompleteWithoutSummary, ['crash-exit.spec.mjs'])
  const warningCodes = (complete.warnings as Array<{ code: string }>).map(warning => warning.code)
  assert.ok(warningCodes.includes('file_missing_summary'))
  assert.deepEqual((complete.state.filesFailed as RecordMap[]).map(entry => entry.file).sort(), [
    'assert-fail.spec.mjs', 'crash-exit.spec.mjs', 'timeout-cancel.spec.mjs',
  ])
  assert.equal(complete.state.lastSourceEvent.type, 'test:summary')
  assert.ok(complete.state.lastEmittedRecord)
  assert.equal(complete.logCapture.redactedEvents > 0, true)
  assert.ok(complete.state.fileLastEvents['crash-exit.spec.mjs'])
})

function writeRunManifest(root: string, runDir: string, reportPath: string, specRel: string, runId: string) {
  const fileHash = createHash('sha256').update(readFileSync(join(root, specRel))).digest('hex')
  const fileSetSha256 = createHash('sha256').update(`${specRel}:${fileHash}`).digest('hex')
  const startedAt = '2026-12-31T00:00:00.000Z'
  const manifest = {
    schemaVersion: 1,
    kind: 'octoday-browser-test-manifest',
    runId,
    root,
    productDigest: 'h4-verify-digest',
    mode: 'diagnostic',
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
    fileSizes: { [specRel]: readFileSync(join(root, specRel)).length },
    fileSetSha256,
    durationsSource: null,
    unknownDurationFiles: [],
    fileDurations: {},
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      productDigest: 'h4-verify-digest',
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
}

test('H4 actual reporter output with diagnostics/logs stays verifier-readable and truncated copies are detected without mutation', t => {
  const dir = tempDir(t, 'verify')
  const root = join(dir, 'workspace')
  const runDir = join(dir, 'run')
  mkdirSync(root, { recursive: true })
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  mkdirSync(join(runDir, 'logs'), { recursive: true })
  const specRel = 'passing.spec.mjs'
  writeFileSync(join(root, specRel), `
import { test } from 'node:test'
console.error('verify-marker token=verify-secret-123 ' + 'v'.repeat(6000))
test('diagnostic test', (t) => { t.diagnostic('verify-diagnostic token=diag-secret-456 ' + 'd'.repeat(4000)); t.diagnostic('short') })
`, 'utf8')
  const reportPath = join(runDir, 'reports', 'shard-0.jsonl')
  const specPath = join(root, specRel)
  const specHashBefore = hashFile(specPath)
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('OCTODAY_TEST_')) delete env[key]
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  Object.assign(env, {
    OCTODAY_TEST_RUN_ID: 'h4-verify-run',
    OCTODAY_TEST_SHARD_ID: '0',
    OCTODAY_TEST_SHARD_COUNT: '1',
    OCTODAY_TEST_MODE: 'diagnostic',
    OCTODAY_TEST_ROOT: root,
    OCTODAY_TEST_PRODUCT_DIGEST: 'h4-verify-digest',
  })
  const run = spawnSync(process.execPath, [
    '--test',
    '--test-concurrency=1',
    `--test-reporter=${pathToFileURL(reporterPath).href}`,
    `--test-reporter-destination=${reportPath}`,
    specRel,
  ], { cwd: root, env, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  assert.equal(run.status, 0, `reporter run failed: ${run.stderr}`)
  const reportRaw = readFileSync(reportPath, 'utf8')
  assert.ok(!reportRaw.includes('verify-secret-123'))
  assert.ok(!reportRaw.includes('diag-secret-456'))
  assert.ok(reportRaw.includes('[REDACTED]'))

  writeRunManifest(root, runDir, reportPath, specRel, 'h4-verify-run')
  const validBefore = hashFile(reportPath)
  const verifyBinary = (...args: string[]) => spawnSync(process.execPath, [verifyScript, ...args], {
    cwd: repoRoot, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  })
  const valid = verifyBinary('--run', runDir, '--json')
  assert.equal(valid.status, 0, `valid report must verify: ${valid.stdout}\n${valid.stderr}`)
  const validJson = JSON.parse(valid.stdout) as RecordMap
  assert.equal(validJson.ok, true)
  assert.deepEqual(validJson.errors, [])
  assert.equal(hashFile(reportPath), validBefore, 'verifier must not modify the original report')

  const truncatedDir = join(dir, 'truncated')
  cpSync(runDir, truncatedDir, { recursive: true })
  const truncatedReportPath = join(truncatedDir, 'reports', 'shard-0.jsonl')
  const truncatedManifestPath = join(truncatedDir, 'manifest.json')
  const truncatedManifest = JSON.parse(readFileSync(truncatedManifestPath, 'utf8')) as RecordMap
  truncatedManifest.shards[0].reportFile = truncatedReportPath
  writeFileSync(truncatedManifestPath, `${JSON.stringify(truncatedManifest, null, 2)}\n`, 'utf8')
  const fullText = readFileSync(truncatedReportPath, 'utf8')
  const cutAt = fullText.length - 120
  writeFileSync(truncatedReportPath, fullText.slice(0, cutAt), 'utf8')
  const truncatedBefore = hashFile(truncatedReportPath)
  const truncated = verifyBinary('--run', truncatedDir, '--json')
  assert.notEqual(truncated.status, 0)
  const truncatedJson = JSON.parse(truncated.stdout) as RecordMap
  assert.equal(truncatedJson.ok, false)
  const codes = (truncatedJson.errors as Array<{ code: string }>).map(error => error.code)
  assert.ok(codes.includes('report_invalid_json') || codes.includes('report_incomplete'), `expected truncation codes, got ${codes.join(', ')}`)
  assert.equal(hashFile(truncatedReportPath), truncatedBefore, 'verifier must not modify the truncated report')
  assert.equal(hashFile(reportPath), validBefore, 'original report bytes must stay unchanged')
  assert.equal(hashFile(specPath), specHashBefore, 'fixture source bytes must stay unchanged')
})
