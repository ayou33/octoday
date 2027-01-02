import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createSelectionRecord } from '../scripts/browser-test-report-shared.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const scriptPath = join(repoRoot, 'scripts', 'prepare-smoke-artifact.ts')
const gateScriptPath = join(repoRoot, 'scripts', 'smoke-artifact-upload-gate.ts')
const COMMIT = 'abcdef1234567890abcdef1234567890abcdef12'

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `octoday-${prefix}-`))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

function listFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), rel)
      else out.push(rel)
    }
  }
  walk(root, '')
  return out.sort()
}

function allArtifactText(root: string): string {
  return listFiles(root).map(rel => readFileSync(join(root, ...rel.split('/')), 'utf8')).join('\n')
}

interface FixtureOptions {
  status?: 'passed' | 'failed'
  complete?: boolean
  exitCode?: number
  cleanupOk?: boolean
  verifyPassed?: boolean
  files?: string[]
  reportLines?: string
  manifestOverride?: (manifest: Record<string, unknown>, ctx: FixtureContext) => void
}

interface FixtureContext {
  base: string
  workspace: string
  runDir: string
  artifactDir: string
  summaryPath: string
  outputPath: string
  files: string[]
  manifest: Record<string, unknown>
}

function defaultReportLines(ctx: FixtureContext, status: 'passed' | 'failed'): string {
  const success = status === 'passed'
  const lines: Array<Record<string, unknown>> = [
    {
      type: 'run_start', schemaVersion: 1, runId: 'smoke-run-1', root: ctx.workspace, cwd: ctx.workspace,
      mode: 'serial', productDigest: 'product-digest-abc',
    },
    {
      type: 'diagnostic', level: 'info', nesting: 0,
      message: `prepared ${join(ctx.workspace, 'tests', 'private.ts')} token=report-secret-abc123 password=reportpass Bearer abcdefghijklmnop`,
    },
    {
      type: 'case', kind: 'test', file: ctx.files[0], fileAbs: join(ctx.workspace, ctx.files[0]),
      name: 'first case', path: ['suite', 'first case'], fullName: 'suite > first case', line: 1, column: 1,
      outcome: success ? 'pass' : 'fail', durationMs: 10, passed: success,
      ...(success ? {} : {
        error: {
          name: 'AssertionError',
          message: `expected true at ${join(ctx.workspace, 'tests', 'private.ts')} password=fail-secret-xyz789`,
          stack: `Error: token=stack-secret-456\n    at ${join(ctx.workspace, 'tests', 'private.ts')}:12:3`,
        },
      }),
    },
    {
      type: 'case', kind: 'test', file: ctx.files[1], fileAbs: join(ctx.workspace, ctx.files[1]),
      name: 'second case', path: ['suite', 'second case'], fullName: 'suite > second case', line: 2, column: 1,
      outcome: 'pass', durationMs: 20, passed: true,
    },
    { type: 'file_complete', kind: 'file', file: ctx.files[0], fileAbs: join(ctx.workspace, ctx.files[0]), outcome: success ? 'pass' : 'fail', passed: success, durationMs: 1000 },
    { type: 'file_complete', kind: 'file', file: ctx.files[1], fileAbs: join(ctx.workspace, ctx.files[1]), outcome: 'pass', passed: true, durationMs: 1200 },
    { type: 'run_summary', success, counts: { tests: 2, passed: success ? 2 : 1, failed: success ? 0 : 1 }, durationMs: 3000 },
    {
      type: 'run_complete', schemaVersion: 1, complete: true, success, durationMs: 3000,
      files: ctx.files, counts: { files: 2, cases: 2, passed: success ? 2 : 1, failed: success ? 0 : 1 },
      warnings: [], state: success ? {} : { filesFailed: [{ file: ctx.files[0], outcome: 'fail' }] },
    },
  ]
  return lines.map(line => JSON.stringify(line)).join('\n') + '\n'
}

function createFixture(t: TestContext, options: FixtureOptions = {}): FixtureContext {
  const base = tempDir(t, 'smoke-artifact')
  const workspace = join(base, 'repo workspace')
  const runDir = join(base, 'run')
  const artifactDir = join(base, 'artifact')
  const summaryPath = join(base, 'github-summary.md')
  const outputPath = join(base, 'github-output.txt')
  const files = options.files ?? ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts']
  const status = options.status ?? 'passed'
  const success = status === 'passed'
  const cleanupOk = options.cleanupOk ?? true
  const verifyPassed = options.verifyPassed ?? success
  const exitCode = options.exitCode ?? (success ? 0 : 1)
  mkdirSync(workspace, { recursive: true })
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  mkdirSync(join(runDir, 'logs'), { recursive: true })
  mkdirSync(join(workspace, 'tests'), { recursive: true })
  writeFileSync(join(workspace, 'tests', 'private.ts'), 'export const value = true\n')
  writeFileSync(join(runDir, 'logs', 'shard-0.stdout.log'), 'RAW_STDOUT_MARKER token=raw-stdout-secret\n')
  writeFileSync(join(runDir, 'logs', 'shard-0.stderr.log'), 'RAW_STDERR_MARKER api_key=raw-stderr-secret\n')
  writeFileSync(join(runDir, 'logs', 'verify.log'), `Verification passed for ${workspace} password=verify-secret-321 Bearer abcdefghijklmnop\n`)
  writeFileSync(join(runDir, 'profile-data.json'), 'PROFILE_MARKER should-not-copy\n')
  writeFileSync(join(runDir, 'user-data.json'), 'USER_DATA_MARKER should-not-copy\n')
  mkdirSync(join(runDir, 'node_modules', 'package'), { recursive: true })
  writeFileSync(join(runDir, 'node_modules', 'package', 'index.js'), 'NODE_MODULES_MARKER should-not-copy\n')
  mkdirSync(join(runDir, 'tmp'), { recursive: true })
  writeFileSync(join(runDir, 'tmp', 'scratch.txt'), 'TEMP_MARKER should-not-copy\n')

  const selection = createSelectionRecord({
    source: 'smoke',
    discoveredFiles: files,
    selectedFiles: files,
    requestedFiles: files,
  })
  const manifest: Record<string, unknown> = {
    schemaVersion: 2,
    kind: 'octoday-browser-test-manifest',
    runId: 'smoke-run-1',
    root: workspace,
    productDigest: 'product-digest-abc',
    mode: 'serial',
    status,
    exitCode,
    complete: options.complete ?? true,
    selection,
    startedAt: '2027-01-02T00:00:00.000Z',
    finishedAt: '2027-01-02T00:00:05.000Z',
    wallMs: 5000,
    durationMs: 5000,
    concurrency: 1,
    shardCount: 1,
    strategy: null,
    maxParallel: 1,
    serialGroups: [],
    serialGroupsSource: null,
    files,
    fileHashes: Object.fromEntries(files.map((file, index) => [file, createHash('sha256').update(file).digest('hex')])),
    fileSizes: Object.fromEntries(files.map((file, index) => [file, 10 + index])),
    fileSetSha256: 'file-set-sha-123',
    durationsSource: null,
    unknownDurationFiles: [],
    fileDurations: {},
    acceptance: {
      mode: 'formal',
      qualification: 'selected-strict',
      strict: true,
      formalEquivalence: false,
      qualified: false,
      baselineComparison: false,
      note: 'Selected smoke run is strict but non-formal and never formal acceptance evidence',
      baseline: null,
      warnings: success ? [] : ['smoke failure'],
    },
    durations: null,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      commit: COMMIT,
      browser: { name: 'chromium', executablePath: join(workspace, 'browsers', 'chrome.exe') },
      token: 'env-secret-token-value',
      GITHUB_TOKEN: 'ghp_envsecret1234567890',
      envDump: { SECRET: 'RAW_ENV_DUMP_MARKER' },
      sourceInputs: { directories: {}, files: { 'package.json': 'hash' }, digest: 'source-digest' },
    },
    shards: [{
      index: 0,
      total: 1,
      files,
      plannedLoadMs: null,
      status: success ? 'passed' : 'failed',
      exitCode,
      signal: null,
      durationMs: 3000,
      startedAt: '2027-01-02T00:00:01.000Z',
      finishedAt: '2027-01-02T00:00:04.000Z',
      reportFile: join(runDir, 'reports', 'shard-0.jsonl'),
      durationsFile: join(runDir, 'reports', 'shard-0.durations.jsonl'),
      stdoutFile: join(runDir, 'logs', 'shard-0.stdout.log'),
      stderrFile: join(runDir, 'logs', 'shard-0.stderr.log'),
      notificationLogFile: join(runDir, 'logs', 'shard-0.notifications.jsonl'),
      command: [process.execPath, 'scripts/browser-tests.ts', '--out', runDir],
      cleanupOk,
      cleanup: { ok: cleanupOk, errors: cleanupOk ? [] : ['shard-0:resources failed token=cleanup-secret-888'] },
      error: success ? null : 'shard failed',
      diagnostics: {
        reportReadable: true,
        malformedLines: 0,
        stderrTail: 'tail password=tail-secret-555',
        stderrBytes: 42,
      },
    }],
    verify: {
      ran: true,
      skipped: false,
      passed: verifyPassed,
      exitCode: verifyPassed ? 0 : 1,
      script: 'scripts/browser-test-verify.ts',
      baseline: null,
      command: [process.execPath, 'scripts/browser-test-verify.ts', '--run', runDir],
      logFile: join(runDir, 'logs', 'verify.log'),
      error: verifyPassed ? null : 'verification exit code 1',
    },
    cleanups: [{
      name: 'shard-0:resources',
      ok: cleanupOk,
      blocking: true,
      detail: cleanupOk ? 'examined 0, removed 0, absent 0' : 'failed token=cleanup-secret-888',
    }],
    cleanup: {
      ok: cleanupOk,
      errors: cleanupOk ? [] : ['shard-0:resources: failed token=cleanup-secret-888'],
      checkedAt: '2027-01-02T00:00:05.000Z',
    },
    interruptedBy: null,
    errors: success ? [] : ['test failure recorded'],
    envDump: { leak: 'RAW_ENV_DUMP_MARKER' },
    counts: { discovered: 2, selected: 2 },
    digests: { discovered: 'digest-discovered', selected: 'digest-selected' },
  }
  const ctx: FixtureContext = { base, workspace, runDir, artifactDir, summaryPath, outputPath, files, manifest }
  options.manifestOverride?.(manifest, ctx)
  writeFileSync(join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  writeFileSync(join(runDir, 'reports', 'shard-0.jsonl'), options.reportLines ?? defaultReportLines(ctx, status))
  writeFileSync(summaryPath, 'Existing step summary\n')
  return ctx
}

function baseArgs(ctx: FixtureContext, overrides: Partial<Record<string, string | undefined>> = {}): string[] {
  const values: Record<string, string | undefined> = {
    '--run': ctx.runDir,
    '--artifact': ctx.artifactDir,
    '--github-run-id': '123456789',
    '--github-run-attempt': '1',
    '--commit': COMMIT,
    '--event': 'push',
    '--runner': 'ubuntu-latest',
    '--github-summary': ctx.summaryPath,
    ...overrides,
  }
  const args: string[] = []
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) args.push(key, value)
  }
  return args
}

function runPrepare(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.equal(result.error, undefined, `prepare-smoke-artifact spawn failed: ${result.error?.message}`)
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function runGate(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [gateScriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert.equal(result.error, undefined, `smoke-artifact-upload-gate spawn failed: ${result.error?.message}`)
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function canonical(value: string): string {
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function samePath(left: string, right: string): boolean {
  let leftReal = resolve(left)
  let rightReal = resolve(right)
  try { leftReal = realpathSync.native(leftReal) } catch {}
  try { rightReal = realpathSync.native(rightReal) } catch {}
  return canonical(leftReal) === canonical(rightReal)
}

function readOutputEntries(path: string): Array<[string, string]> {
  if (!existsSync(path)) return []
  const text = readFileSync(path, 'utf8')
  const entries: Array<[string, string]> = []
  for (const line of text.split(/\r?\n/)) {
    if (line.length === 0) continue
    const index = line.indexOf('=')
    assert.ok(index > 0, `GitHub output line must be key=value: ${line}`)
    entries.push([line.slice(0, index), line.slice(index + 1)])
  }
  return entries
}

function outputValues(path: string, key: string): string[] {
  return readOutputEntries(path).filter(([entryKey]) => entryKey === key).map(([, value]) => value)
}

function markerPath(artifactDir: string): string {
  return join(artifactDir, '.smoke-artifact-ready.json')
}

function readMarker(artifactDir: string): Record<string, any> {
  return JSON.parse(readFileSync(markerPath(artifactDir), 'utf8')) as Record<string, any>
}

function gateArgs(artifactPath: string, outputPath?: string): string[] {
  const args = ['--artifact', artifactPath]
  if (outputPath !== undefined) args.push('--github-output', outputPath)
  return args
}

function preparedArtifact(t: TestContext, options: FixtureOptions = {}): { ctx: FixtureContext; outputPath: string; artifactPath: string } {
  const ctx = createFixture(t, options)
  const outputPath = join(ctx.base, 'prepare-output.txt')
  const result = runPrepare(baseArgs(ctx, { '--github-output': outputPath }))
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['true'])
  const artifactPath = outputValues(outputPath, 'artifact_path')[0]
  assert.equal(artifactPath, realPathOf(ctx.artifactDir))
  return { ctx, outputPath, artifactPath }
}

function realPathOf(path: string): string {
  try { return realpathSync.native(path) } catch { return resolve(path) }
}

function tryHardlink(target: string, link: string): boolean {
  try {
    linkSync(target, link)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || code === 'EXDEV') return false
    throw error
  }
}

function readSummary(ctx: FixtureContext): Record<string, any> {
  return JSON.parse(readFileSync(join(ctx.artifactDir, 'summary.json'), 'utf8')) as Record<string, any>
}

function readArtifactManifest(ctx: FixtureContext): Record<string, any> {
  return JSON.parse(readFileSync(join(ctx.artifactDir, 'manifest.json'), 'utf8')) as Record<string, any>
}

function tryJunction(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return false
    throw error
  }
}

function tryFileSymlink(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, 'file')
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS') return false
    throw error
  }
}

test('builds a complete sanitized artifact and appends a failure-aware step summary', t => {
  const ctx = createFixture(t)
  const result = runPrepare(baseArgs(ctx))
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(listFiles(ctx.artifactDir), [
    '.smoke-artifact-ready.json', 'manifest.json', 'reports/shard-0.jsonl', 'summary.json', 'summary.md', 'verify.log',
  ])
  const summary = readSummary(ctx)
  assert.equal(summary.artifactStatus, 'complete')
  assert.equal(summary.testStatus, 'passed')
  assert.equal(summary.status, 'passed')
  assert.equal(summary.runId, 'smoke-run-1')
  assert.deepEqual(summary.files, ctx.files)
  assert.equal(summary.qualification, 'selected-strict')
  assert.deepEqual(summary.counts, {
    files: 2, suites: 0, cases: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0,
  })
  assert.deepEqual(summary.durations, {
    runMs: 5000, wallMs: 5000, sumShardMs: 3000, reportMs: 3000, testMs: 3000,
  })
  assert.equal(summary.cleanup.ok, true)
  assert.equal(summary.verify.status, 'passed')
  assert.equal(summary.verify.logMode, 'sanitized')
  assert.equal(summary.acceptance.qualification, 'selected-strict')
  assert.equal(summary.selection.source, 'smoke')
  assert.deepEqual(summary.selection.digests, summary.digests.selection)
  assert.equal(summary.digests.productDigest, 'product-digest-abc')
  assert.equal(summary.digests.fileSetSha256, 'file-set-sha-123')
  assert.equal(summary.digests.manifestDigests.discovered, 'digest-discovered')
  assert.deepEqual(summary.errors, [])

  const manifest = readArtifactManifest(ctx)
  assert.equal(manifest.root, '<workspace>')
  assert.equal(manifest.runId, 'smoke-run-1')
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.complete, true)
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.deepEqual(manifest.selection.digests, summary.selection.digests)
  assert.deepEqual(manifest.files, ctx.files)
  assert.equal(manifest.fileSetSha256, 'file-set-sha-123')
  assert.deepEqual(manifest.counts, { discovered: 2, selected: 2 })
  assert.equal(manifest.cleanup.ok, true)
  assert.equal(manifest.verify.passed, true)
  assert.ok(manifest.verify.logFile.startsWith('<run>'), `verify log path should be normalized: ${manifest.verify.logFile}`)
  assert.ok(manifest.shards[0].reportFile.startsWith('<run>'), `report path should be normalized: ${manifest.shards[0].reportFile}`)
  assert.ok(manifest.shards[0].command[3].startsWith('<run>'))
  assert.equal(manifest.environment.token, '[REDACTED]')
  assert.equal(manifest.environment.GITHUB_TOKEN, '[REDACTED]')
  assert.equal('envDump' in manifest.environment, false)
  assert.equal('envDump' in manifest, false)
  assert.equal(manifest.shards[0].diagnostics.stderrTail, '[OMITTED]')
  assert.ok(manifest.environment.browser.executablePath.includes('<workspace>'))

  const reportText = readFileSync(join(ctx.artifactDir, 'reports', 'shard-0.jsonl'), 'utf8')
  const records = reportText.trim().split('\n').map(line => JSON.parse(line) as Record<string, any>)
  assert.equal(records.length, 8)
  const runStart = records.find(record => record.type === 'run_start')!
  assert.equal(runStart.root, '<workspace>')
  assert.equal(runStart.cwd, '<workspace>')
  const diagnostic = records.find(record => record.type === 'diagnostic')!
  assert.match(diagnostic.message, /token=\[REDACTED\]/)
  assert.match(diagnostic.message, /password=\[REDACTED\]/)
  assert.match(diagnostic.message, /Bearer \[REDACTED\]/)
  assert.ok(diagnostic.message.includes('<workspace>/tests/'))
  const firstCase = records.find(record => record.type === 'case' && record.name === 'first case')!
  assert.equal(firstCase.outcome, 'pass')
  assert.equal(firstCase.file, ctx.files[0])
  assert.ok(firstCase.fileAbs.startsWith('<workspace>/'))

  const verifyText = readFileSync(join(ctx.artifactDir, 'verify.log'), 'utf8')
  assert.match(verifyText, /password=\[REDACTED\]/)
  assert.match(verifyText, /Bearer \[REDACTED\]/)
  assert.ok(verifyText.includes('<workspace>'))
  assert.equal(existsSync(join(ctx.artifactDir, 'reports', 'shard-0.durations.jsonl')), false)

  const everything = allArtifactText(ctx.artifactDir)
  for (const forbidden of [
    'RAW_STDOUT_MARKER', 'RAW_STDERR_MARKER', 'PROFILE_MARKER', 'USER_DATA_MARKER', 'NODE_MODULES_MARKER',
    'TEMP_MARKER', 'RAW_ENV_DUMP_MARKER', 'report-secret-abc123', 'reportpass', 'abcdefghijklmnop',
    'verify-secret-321', 'env-secret-token-value', 'ghp_envsecret1234567890', 'tail-secret-555',
    ctx.workspace, ctx.runDir,
  ]) {
    assert.equal(everything.includes(forbidden), false, `artifact must not contain ${forbidden}`)
  }
  assert.equal(everything.includes('[REDACTED]'), true)

  const stepSummary = readFileSync(ctx.summaryPath, 'utf8')
  assert.ok(stepSummary.startsWith('Existing step summary\n'))
  assert.match(stepSummary, /Artifact status: \*\*complete\*\*/)
  assert.match(stepSummary, /Test status: \*\*passed\*\*/)
  assert.match(stepSummary, /2 case\(s\) \(passed 2, failed 0/)
  assert.match(stepSummary, /test 3000 ms, run 5000 ms/)
  assert.match(stepSummary, /Qualification: selected-strict/)
  assert.match(stepSummary, /Cleanup: ok/)
  assert.ok(stepSummary.includes(`Artifact: ${ctx.artifactDir}`))
  assert.equal(stepSummary.includes('report-secret-abc123'), false)
})

test('preserves failure evidence and cleanup failures without masking a failed run', t => {
  const ctx = createFixture(t, { status: 'failed', cleanupOk: false, verifyPassed: false })
  const result = runPrepare(baseArgs(ctx))
  assert.equal(result.status, 0, result.stderr)
  const summary = readSummary(ctx)
  assert.equal(summary.artifactStatus, 'complete')
  assert.equal(summary.testStatus, 'failed')
  assert.equal(summary.status, 'failed')
  assert.equal(summary.runStatus, 'failed')
  assert.equal(summary.counts.cases, 2)
  assert.equal(summary.counts.passed, 1)
  assert.equal(summary.counts.failed, 1)
  assert.equal(summary.cleanup.ok, false)
  assert.ok(summary.cleanup.errors.length > 0)
  assert.equal(summary.verify.status, 'failed')
  // Failure evidence preserves both the failing case and its file completion record.
  assert.equal(summary.failureCount, 2)
  assert.equal(summary.failures.length, 2)
  assert.equal(summary.failures[0].kind, 'case')
  assert.equal(summary.failures[0].outcome, 'fail')
  assert.equal(summary.failures[0].file, ctx.files[0])
  assert.match(summary.failures[0].error.message, /<workspace>\/tests\/private\.ts password=\[REDACTED\]/)
  const artifactText = allArtifactText(ctx.artifactDir)
  assert.equal(artifactText.includes('fail-secret-xyz789'), false)
  assert.equal(artifactText.includes('stack-secret-456'), false)
  assert.equal(artifactText.includes('cleanup-secret-888'), false)
  assert.ok(artifactText.includes('[REDACTED]'))
  const reportRecord = JSON.parse(readFileSync(join(ctx.artifactDir, 'reports', 'shard-0.jsonl'), 'utf8').trim().split('\n').find(line => line.includes('"type":"case"') && line.includes('first case'))!) as Record<string, any>
  assert.equal(reportRecord.outcome, 'fail')
  assert.equal(reportRecord.passed, false)
  assert.match(reportRecord.error.message, /password=\[REDACTED\]/)
  assert.ok(reportRecord.error.stack.includes('<workspace>/tests/private.ts'))
  const stepSummary = readFileSync(ctx.summaryPath, 'utf8')
  assert.match(stepSummary, /Test status: \*\*failed\*\*/)
  assert.match(stepSummary, /Test failures: 2/)
  assert.match(stepSummary, /Cleanup: failed/)
  assert.equal(stepSummary.includes('Test status: **passed**'), false)
  assert.equal(stepSummary.includes('fail-secret-xyz789'), false)
})

test('creates a diagnostic incomplete artifact for a missing run and returns nonzero', t => {
  const base = tempDir(t, 'smoke-missing')
  const artifactDir = join(base, 'artifact')
  const summaryPath = join(base, 'summary.md')
  writeFileSync(summaryPath, 'Existing\n')
  const missingRun = join(base, 'does-not-exist')
  const result = runPrepare([
    '--run', missingRun,
    '--artifact', artifactDir,
    '--github-run-id', '42',
    '--github-run-attempt', '2',
    '--commit', COMMIT,
    '--event', 'pull_request',
    '--runner', 'ubuntu-latest',
    '--github-summary', summaryPath,
  ])
  assert.notEqual(result.status, 0)
  assert.equal(existsSync(artifactDir), true)
  const summary = JSON.parse(readFileSync(join(artifactDir, 'summary.json'), 'utf8')) as Record<string, any>
  assert.equal(summary.artifactStatus, 'incomplete')
  assert.equal(summary.testStatus, 'incomplete')
  assert.ok(summary.errors.length > 0)
  assert.equal(summary.source.githubRunAttempt, 2)
  assert.equal(summary.source.event, 'pull_request')
  assert.ok(listFiles(artifactDir).includes('summary.md'))
  assert.ok(listFiles(artifactDir).includes('verify.log'))
  const stepSummary = readFileSync(summaryPath, 'utf8')
  assert.match(stepSummary, /Artifact status: \*\*incomplete\*\*/)
  assert.match(stepSummary, /Test status: \*\*incomplete\*\*/)
  assert.match(stepSummary, /Artifact errors/)
  assert.equal(stepSummary.includes('Test status: **passed**'), false)
})

test('marks corrupt or missing evidence incomplete while preserving available sanitized evidence', async t => {
  await t.test('corrupt manifest', t2 => {
    const ctx = createFixture(t2)
    writeFileSync(join(ctx.runDir, 'manifest.json'), '{not valid json token=corrupt-manifest-secret')
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.equal(summary.testStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /manifest\.json is not valid JSON/.test(error)))
    assert.equal(allArtifactText(ctx.artifactDir).includes('corrupt-manifest-secret'), false)
    assert.equal(existsSync(join(ctx.artifactDir, 'manifest.json')), false)
  })

  await t.test('corrupt report line', t2 => {
    const ctx = createFixture(t2)
    const validLine = JSON.stringify({ type: 'run_start', root: ctx.workspace })
    writeFileSync(join(ctx.runDir, 'reports', 'shard-0.jsonl'), `${validLine}\n{broken token=corrupt-report-secret\n`)
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /not valid JSON/.test(error)))
    const artifactReport = readFileSync(join(ctx.artifactDir, 'reports', 'shard-0.jsonl'), 'utf8')
    assert.equal(artifactReport.includes('corrupt-report-secret'), false)
    assert.equal(artifactReport.trim().split('\n').length, 1)
    assert.equal(JSON.parse(artifactReport.trim()).type, 'run_start')
    assert.equal(allArtifactText(ctx.artifactDir).includes('corrupt-report-secret'), false)
  })

  await t.test('missing shard report', t2 => {
    const ctx = createFixture(t2)
    rmSync(join(ctx.runDir, 'reports', 'shard-0.jsonl'))
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /missing|reports/.test(error)))
    assert.equal(listFiles(ctx.artifactDir).includes('reports/shard-0.jsonl'), false)
  })

  await t.test('truncated report without run_complete', t2 => {
    const ctx = createFixture(t2)
    writeFileSync(join(ctx.runDir, 'reports', 'shard-0.jsonl'), `${JSON.stringify({ type: 'run_start', root: ctx.workspace })}\n`)
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /run_complete/.test(error)))
  })
})

test('rejects unsafe or non-fresh artifact directories without overwriting', t => {
  const ctx = createFixture(t)
  const nested = join(ctx.runDir, 'nested', 'artifact')
  const nestedResult = runPrepare(baseArgs(ctx, { '--artifact': nested }))
  assert.notEqual(nestedResult.status, 0)
  assert.match(nestedResult.stderr, /must not be the run directory or nested inside it/)
  assert.equal(existsSync(nested), false)

  mkdirSync(ctx.artifactDir)
  writeFileSync(join(ctx.artifactDir, 'keep.txt'), 'KEEP_MARKER\n')
  const nonEmptyResult = runPrepare(baseArgs(ctx))
  assert.notEqual(nonEmptyResult.status, 0)
  assert.match(nonEmptyResult.stderr, /not empty/)
  assert.deepEqual(listFiles(ctx.artifactDir), ['keep.txt'])
  assert.equal(readFileSync(join(ctx.artifactDir, 'keep.txt'), 'utf8'), 'KEEP_MARKER\n')

  const fileArtifact = join(ctx.base, 'artifact-file')
  writeFileSync(fileArtifact, 'file\n')
  const fileResult = runPrepare(baseArgs(ctx, { '--artifact': fileArtifact }))
  assert.notEqual(fileResult.status, 0)
  assert.equal(readFileSync(fileArtifact, 'utf8'), 'file\n')

  const target = join(ctx.base, 'linked-target')
  mkdirSync(target)
  writeFileSync(join(target, 'existing.txt'), 'EXISTING\n')
  const link = join(ctx.base, 'artifact-link')
  if (tryJunction(target, link)) {
    const linkResult = runPrepare(baseArgs(ctx, { '--artifact': link }))
    assert.notEqual(linkResult.status, 0)
    assert.match(linkResult.stderr, /symbolic link or junction/)
    assert.deepEqual(listFiles(target), ['existing.txt'])
    assert.equal(readFileSync(join(target, 'existing.txt'), 'utf8'), 'EXISTING\n')
  } else {
    t.diagnostic('junction creation unavailable; skipping artifact link case')
  }
})

test('accepts an existing empty artifact directory', t => {
  const ctx = createFixture(t)
  mkdirSync(ctx.artifactDir)
  const result = runPrepare(baseArgs(ctx))
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readSummary(ctx).artifactStatus, 'complete')
  assert.deepEqual(listFiles(ctx.artifactDir), [
    '.smoke-artifact-ready.json', 'manifest.json', 'reports/shard-0.jsonl', 'summary.json', 'summary.md', 'verify.log',
  ])
})

test('rejects symlinked/junctioned run, reports directory, and escaping manifest paths', async t => {
  await t.test('run directory junction', t2 => {
    const ctx = createFixture(t2)
    const link = join(ctx.base, 'run-link')
    if (!tryJunction(ctx.runDir, link)) {
      t2.diagnostic('junction creation unavailable; skipping run link case')
      return
    }
    const result = runPrepare(baseArgs(ctx, { '--run': link }))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /symbolic link or junction/.test(error)))
    const text = allArtifactText(ctx.artifactDir)
    assert.equal(text.includes('RAW_STDOUT_MARKER'), false)
    assert.equal(text.includes('report-secret-abc123'), false)
  })

  await t.test('reports directory junction', t2 => {
    const ctx = createFixture(t2)
    const realReports = join(ctx.base, 'external-reports')
    mkdirSync(realReports)
    writeFileSync(join(realReports, 'shard-0.jsonl'), defaultReportLines(ctx, 'passed').replace('report-secret-abc123', 'EXTERNAL_SECRET_MARKER'))
    rmSync(join(ctx.runDir, 'reports'), { recursive: true, force: true })
    if (!tryJunction(realReports, join(ctx.runDir, 'reports'))) {
      t2.diagnostic('junction creation unavailable; skipping reports junction case')
      return
    }
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /reports directory is a symbolic link or junction/.test(error)))
    assert.equal(allArtifactText(ctx.artifactDir).includes('EXTERNAL_SECRET_MARKER'), false)
  })

  await t.test('manifest report path escape', t2 => {
    const outsideDir = join(tempDir(t2, 'smoke-outside'), 'outside')
    mkdirSync(outsideDir)
    const outsideReport = join(outsideDir, 'secret.jsonl')
    writeFileSync(outsideReport, defaultReportLines({ base: '', workspace: outsideDir, runDir: outsideDir, artifactDir: '', summaryPath: '', outputPath: '', files: ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts'], manifest: {} }, 'passed').replace('report-secret-abc123', 'ESCAPED_REPORT_SECRET'))
    const ctx = createFixture(t2, {
      manifestOverride: manifest => {
        const shards = manifest.shards as Array<Record<string, unknown>>
        shards[0].reportFile = outsideReport
      },
    })
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /escapes the run directory|allowlisted/.test(error)))
    assert.equal(allArtifactText(ctx.artifactDir).includes('ESCAPED_REPORT_SECRET'), false)
    assert.equal(listFiles(ctx.artifactDir).includes('reports/secret.jsonl'), false)
  })

  await t.test('verify log path escape is not read and is synthesized', t2 => {
    const outsideDir = tempDir(t2, 'smoke-outside-verify')
    const outsideLog = join(outsideDir, 'verify.log')
    writeFileSync(outsideLog, 'OUTSIDE_VERIFY_SECRET token=outsideverifysecret\n')
    const ctx = createFixture(t2, {
      manifestOverride: manifest => {
        const verify = manifest.verify as Record<string, unknown>
        verify.logFile = outsideLog
      },
    })
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /verify\.logFile|escapes the run directory/.test(error)))
    assert.equal(allArtifactText(ctx.artifactDir).includes('OUTSIDE_VERIFY_SECRET'), false)
    assert.equal(summary.verify.logMode, 'synthesized')
  })

  await t.test('manifest and verify log file links are not followed when supported', t2 => {
    const outsideDir = tempDir(t2, 'smoke-link-outside')
    const secretManifest = join(outsideDir, 'secret-manifest.json')
    writeFileSync(secretManifest, JSON.stringify({ runId: 'leaked', status: 'passed', root: outsideDir, SECRET: 'LINKED_MANIFEST_SECRET' }))
    const ctx = createFixture(t2)
    const manifestPath = join(ctx.runDir, 'manifest.json')
    rmSync(manifestPath)
    if (!tryFileSymlink(secretManifest, manifestPath)) {
      t2.diagnostic('file symlink creation unavailable; skipping file link case')
      return
    }
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /symbolic link or junction/.test(error)))
    assert.equal(allArtifactText(ctx.artifactDir).includes('LINKED_MANIFEST_SECRET'), false)
  })
})

test('sanitizes auxiliary reports JSONL and ignores non-allowlisted files', t => {
  const ctx = createFixture(t)
  mkdirSync(join(ctx.runDir, 'reports'), { recursive: true })
  writeFileSync(join(ctx.runDir, 'reports', 'shard-0.durations.jsonl'), `${JSON.stringify({ file: ctx.files[0], durationMs: 1000, token: 'duration-secret-111', password: 'duration-password-222' })}\n`)
  writeFileSync(join(ctx.runDir, 'reports', 'notes.jsonl'), `${JSON.stringify({ type: 'note', message: `source=${ctx.workspace} api_key=notes-secret-333` })}\n`)
  writeFileSync(join(ctx.runDir, 'reports', 'ignore.txt'), 'IGNORED_TEXT_MARKER\n')
  writeFileSync(join(ctx.runDir, 'reports', 'ignore.json'), '{"secret":"IGNORED_JSON_MARKER"}\n')
  const result = runPrepare(baseArgs(ctx))
  assert.equal(result.status, 0, result.stderr)
  const files = listFiles(ctx.artifactDir)
  assert.ok(files.includes('reports/shard-0.jsonl'))
  assert.ok(files.includes('reports/shard-0.durations.jsonl'))
  assert.ok(files.includes('reports/notes.jsonl'))
  assert.equal(files.includes('reports/ignore.txt'), false)
  assert.equal(files.includes('reports/ignore.json'), false)
  const all = allArtifactText(ctx.artifactDir)
  assert.equal(all.includes('duration-secret-111'), false)
  assert.equal(all.includes('duration-password-222'), false)
  assert.equal(all.includes('notes-secret-333'), false)
  assert.equal(all.includes('IGNORED_TEXT_MARKER'), false)
  const durations = JSON.parse(readFileSync(join(ctx.artifactDir, 'reports', 'shard-0.durations.jsonl'), 'utf8').trim()) as Record<string, any>
  assert.equal(durations.token, '[REDACTED]')
  assert.equal(durations.password, '[REDACTED]')
  assert.equal(durations.file, ctx.files[0])
  const notes = JSON.parse(readFileSync(join(ctx.artifactDir, 'reports', 'notes.jsonl'), 'utf8').trim()) as Record<string, any>
  assert.ok(notes.message.includes('api_key=[REDACTED]'))
  assert.ok(notes.message.includes('<workspace>'))
})

test('bounds oversized manifest and report inputs', async t => {
  await t.test('oversized manifest', t2 => {
    const ctx = createFixture(t2)
    writeFileSync(join(ctx.runDir, 'manifest.json'), `{"padding":"${'x'.repeat(4 * 1024 * 1024 + 100)}"}`)
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /exceeds the .*size limit/.test(error)))
    assert.equal(existsSync(join(ctx.artifactDir, 'manifest.json')), false)
  })

  await t.test('oversized report', t2 => {
    const ctx = createFixture(t2)
    const header = JSON.stringify({ type: 'run_start', root: ctx.workspace })
    const padding = 'x'.repeat(16 * 1024 * 1024 + 100)
    writeFileSync(join(ctx.runDir, 'reports', 'shard-0.jsonl'), `${header}\n${padding}\n`)
    const result = runPrepare(baseArgs(ctx))
    assert.notEqual(result.status, 0)
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.some((error: string) => /exceeds the .*size limit/.test(error)))
    assert.equal(existsSync(join(ctx.artifactDir, 'reports', 'shard-0.jsonl')), false)
  })
})

test('synthesizes verify log when the safe log is absent and validates CLI usage', t => {
  const ctx = createFixture(t)
  rmSync(join(ctx.runDir, 'logs', 'verify.log'))
  const result = runPrepare(baseArgs(ctx))
  assert.equal(result.status, 0, result.stderr)
  const summary = readSummary(ctx)
  assert.equal(summary.artifactStatus, 'complete')
  assert.equal(summary.verify.logMode, 'synthesized')
  const verifyText = readFileSync(join(ctx.artifactDir, 'verify.log'), 'utf8')
  assert.match(verifyText, /Synthesized verify log/)
  assert.match(verifyText, /verify: passed/)
  assert.match(verifyText, /report reports\/shard-0\.jsonl/)

  const usage = runPrepare(['--run', ctx.runDir])
  assert.equal(usage.status, 2)
  assert.match(usage.stderr, /missing required option/)

  const badAttempt = runPrepare(baseArgs(ctx, { '--github-run-attempt': '0' }))
  assert.equal(badAttempt.status, 2)
  assert.match(badAttempt.stderr, /github-run-attempt/)

  const badCommit = runPrepare(baseArgs(ctx, { '--commit': 'not-a-sha' }))
  assert.equal(badCommit.status, 2)
  assert.match(badCommit.stderr, /commit/)
})

test('rejects symlinked or directory github summary paths without following them', t => {
  const ctx = createFixture(t)
  const dirSummary = join(ctx.base, 'summary-dir')
  mkdirSync(dirSummary)
  const dirResult = runPrepare(baseArgs(ctx, { '--github-summary': dirSummary }))
  assert.notEqual(dirResult.status, 0)
  assert.equal(readSummary(ctx).artifactStatus, 'complete')

  const target = join(ctx.base, 'summary-target.md')
  writeFileSync(target, 'TARGET\n')
  const link = join(ctx.base, 'summary-link.md')
  if (tryFileSymlink(target, link)) {
    const linkCtx = createFixture(t)
    const linkResult = runPrepare(baseArgs(linkCtx, { '--github-summary': link }))
    assert.notEqual(linkResult.status, 0)
    assert.equal(readFileSync(target, 'utf8'), 'TARGET\n')
  } else {
    t.diagnostic('file symlink creation unavailable; skipping github summary link case')
  }
})

test('does not mark skipped/todo or cleanup-failed smoke evidence as passed', t => {
  const skipped = createFixture(t)
  const reportPath = join(skipped.runDir, 'reports', 'shard-0.jsonl')
  const report = readFileSync(reportPath, 'utf8').replace('"outcome":"pass","durationMs":10,"passed":true', '"outcome":"skip","durationMs":10,"passed":true')
  writeFileSync(reportPath, report)
  const skipRun = runPrepare(baseArgs(skipped))
  assert.notEqual(skipRun.status, 0)
  const skipSummary = readSummary(skipped)
  assert.notEqual(skipSummary.testStatus, 'passed')
  assert.equal(skipSummary.artifactStatus, 'incomplete')
  assert.equal(skipSummary.counts.skipped, 1)

  const cleanup = createFixture(t, { status: 'passed', cleanupOk: false })
  const cleanupRun = runPrepare(baseArgs(cleanup))
  assert.equal(cleanupRun.status, 0)
  const cleanupSummary = readSummary(cleanup)
  assert.equal(cleanupSummary.testStatus, 'failed')
  assert.equal(cleanupSummary.artifactStatus, 'complete')
  assert.equal(cleanupSummary.cleanup.ok, false)
})

test('writes a validated readiness marker, emits safe outputs, and the gate accepts the artifact', t => {
  const ctx = createFixture(t)
  const outputPath = join(ctx.base, 'prepare-output.txt')
  const result = runPrepare(baseArgs(ctx, { '--github-output': outputPath }))
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /artifactReady: true/)
  assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['true'])
  const preparedPath = outputValues(outputPath, 'artifact_path')[0]
  assert.ok(preparedPath && samePath(preparedPath, ctx.artifactDir))

  const marker = readMarker(ctx.artifactDir)
  assert.equal(marker.schemaVersion, 1)
  assert.equal(marker.kind, 'octoday-smoke-artifact-ready')
  assert.equal(marker.artifactKind, 'octoday-smoke-artifact-summary')
  assert.equal(marker.preparationStatus, 'safe')
  assert.equal(marker.artifactStatus, 'complete')
  assert.equal(marker.diagnostic, false)
  assert.equal(marker.testStatus, 'passed')
  assert.equal(marker.runId, 'smoke-run-1')
  assert.deepEqual(marker.source, {
    githubRunId: '123456789',
    githubRunAttempt: 1,
    commit: COMMIT,
    event: 'push',
    runner: 'ubuntu-latest',
  })
  assert.match(marker.locationDigest, /^[0-9a-f]{64}$/)
  assert.match(marker.contentDigest, /^[0-9a-f]{64}$/)
  assert.deepEqual(marker.files.map((entry: { path: string }) => entry.path), [
    'manifest.json', 'reports/shard-0.jsonl', 'summary.json', 'summary.md', 'verify.log',
  ])
  assert.equal(marker.fileCount, marker.files.length)
  let totalBytes = 0
  const digest = createHash('sha256')
  for (const entry of marker.files as Array<{ path: string; bytes: number; sha256: string }>) {
    const content = readFileSync(join(ctx.artifactDir, ...entry.path.split('/')))
    assert.equal(entry.bytes, content.length)
    assert.equal(entry.sha256, createHash('sha256').update(content).digest('hex'))
    totalBytes += entry.bytes
    digest.update(`${entry.path}\0${entry.bytes}\0${entry.sha256}\n`)
  }
  assert.equal(marker.totalBytes, totalBytes)
  assert.equal(marker.contentDigest, digest.digest('hex'))
  assert.equal(allArtifactText(ctx.artifactDir).includes('RAW_STDOUT_MARKER'), false)
  assert.equal(allArtifactText(ctx.artifactDir).includes('report-secret-abc123'), false)
  assert.equal(allArtifactText(ctx.artifactDir).includes(ctx.workspace), false)
  assert.equal(allArtifactText(ctx.artifactDir).includes(ctx.runDir), false)

  const summary = readSummary(ctx)
  assert.ok(summary.artifactFiles.includes('.smoke-artifact-ready.json'))

  const gateOutput = join(ctx.base, 'gate-output.txt')
  const gate = runGate(gateArgs(preparedPath, gateOutput))
  assert.equal(gate.status, 0, `${gate.stdout}\n${gate.stderr}`)
  assert.match(gate.stdout, /upload_ready: true/)
  assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['true'])
  const uploadPath = outputValues(gateOutput, 'upload_path')[0]
  assert.ok(uploadPath && samePath(uploadPath, ctx.artifactDir))
  assert.deepEqual(outputValues(gateOutput, 'upload_reason'), [])
})

test('keeps failed test artifacts uploadable and defines safe incomplete diagnostics separately from unsafe input', async t => {
  await t.test('failed test run with complete safe artifact', t2 => {
    const ctx = createFixture(t2, { status: 'failed', cleanupOk: false, verifyPassed: false })
    const outputPath = join(ctx.base, 'prepare-output.txt')
    const result = runPrepare(baseArgs(ctx, { '--github-output': outputPath }))
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['true'])
    const marker = readMarker(ctx.artifactDir)
    assert.equal(marker.artifactStatus, 'complete')
    assert.equal(marker.testStatus, 'failed')
    assert.equal(marker.preparationStatus, 'safe')
    const gateOutput = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(ctx.artifactDir, gateOutput))
    assert.equal(gate.status, 0, `${gate.stdout}\n${gate.stderr}`)
    assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['true'])
  })

  await t.test('missing run produces a safe incomplete diagnostic that is uploadable', t2 => {
    const base = tempDir(t2, 'smoke-missing-safe')
    const artifactDir = join(base, 'artifact')
    const summaryPath = join(base, 'summary.md')
    const outputPath = join(base, 'prepare-output.txt')
    writeFileSync(summaryPath, 'Existing\n')
    const result = runPrepare([
      '--run', join(base, 'does-not-exist'),
      '--artifact', artifactDir,
      '--github-run-id', '42',
      '--github-run-attempt', '2',
      '--commit', COMMIT,
      '--event', 'pull_request',
      '--runner', 'ubuntu-latest',
      '--github-summary', summaryPath,
      '--github-output', outputPath,
    ])
    assert.notEqual(result.status, 0)
    assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['true'])
    const marker = readMarker(artifactDir)
    assert.equal(marker.artifactStatus, 'incomplete')
    assert.equal(marker.diagnostic, true)
    assert.equal(marker.preparationStatus, 'safe')
    assert.equal(marker.testStatus, 'incomplete')
    const summary = JSON.parse(readFileSync(join(artifactDir, 'summary.json'), 'utf8')) as Record<string, any>
    assert.equal(summary.artifactStatus, 'incomplete')
    assert.ok(summary.errors.length > 0)
    const gateOutput = join(base, 'gate-output.txt')
    const gate = runGate(gateArgs(artifactDir, gateOutput))
    assert.equal(gate.status, 0, `${gate.stdout}\n${gate.stderr}`)
    assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['true'])
  })

  await t.test('corrupt manifest and missing report remain safe incomplete diagnostics', t2 => {
    for (const mutate of [
      (ctx: FixtureContext) => writeFileSync(join(ctx.runDir, 'manifest.json'), '{broken token=corrupt-secret'),
      (ctx: FixtureContext) => rmSync(join(ctx.runDir, 'reports', 'shard-0.jsonl')),
    ]) {
      const ctx = createFixture(t2)
      mutate(ctx)
      const outputPath = join(ctx.base, 'prepare-output.txt')
      const result = runPrepare(baseArgs(ctx, { '--github-output': outputPath }))
      assert.notEqual(result.status, 0)
      assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['true'])
      const marker = readMarker(ctx.artifactDir)
      assert.equal(marker.artifactStatus, 'incomplete')
      assert.equal(marker.diagnostic, true)
      assert.equal(marker.preparationStatus, 'safe')
      const gateOutput = join(ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(ctx.artifactDir, gateOutput))
      assert.equal(gate.status, 0, `${gate.stdout}\n${gate.stderr}`)
      assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['true'])
    }
  })

  await t.test('unsafe input is rejected before marker creation and never marked ready', t2 => {
    const outsideDir = tempDir(t2, 'smoke-unsafe-outside')
    const outsideReport = join(outsideDir, 'secret.jsonl')
    const ctx = createFixture(t2, {
      manifestOverride: manifest => {
        const shards = manifest.shards as Array<Record<string, unknown>>
        shards[0].reportFile = outsideReport
      },
    })
    writeFileSync(outsideReport, 'OUTSIDE_REPORT_SECRET\n')
    const outputPath = join(ctx.base, 'prepare-output.txt')
    writeFileSync(outputPath, `keep=stale\nartifact_ready=true\nartifact_path=${join(ctx.base, 'old-artifact')}\n`)
    const result = runPrepare(baseArgs(ctx, { '--github-output': outputPath }))
    assert.notEqual(result.status, 0)
    assert.equal(existsSync(markerPath(ctx.artifactDir)), false)
    assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['false'])
    assert.deepEqual(outputValues(outputPath, 'artifact_path'), [])
    assert.equal(readFileSync(outputPath, 'utf8').includes('old-artifact'), false)
    assert.deepEqual(outputValues(outputPath, 'keep'), ['stale'])
    const summary = readSummary(ctx)
    assert.equal(summary.artifactStatus, 'incomplete')
    const gateOutput = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(ctx.artifactDir, gateOutput))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(gateOutput, 'upload_path'), [])
    assert.deepEqual(outputValues(gateOutput, 'upload_reason'), ['marker_missing'])
  })
})

test('rejects preparation failures without stale readiness outputs or overwrites', async t => {
  await t.test('pre-existing non-empty artifact directory', t2 => {
    const ctx = createFixture(t2)
    mkdirSync(ctx.artifactDir)
    writeFileSync(join(ctx.artifactDir, 'keep.txt'), 'KEEP_MARKER\n')
    const outputPath = join(ctx.base, 'prepare-output.txt')
    writeFileSync(outputPath, `other=value\nartifact_ready=true\nartifact_path=${join(ctx.base, 'stale')}\nartifact_note=keep\n`)
    const result = runPrepare(baseArgs(ctx, { '--github-output': outputPath }))
    assert.equal(result.status, 2)
    assert.deepEqual(listFiles(ctx.artifactDir), ['keep.txt'])
    assert.equal(readFileSync(join(ctx.artifactDir, 'keep.txt'), 'utf8'), 'KEEP_MARKER\n')
    assert.equal(readFileSync(outputPath, 'utf8').includes('stale'), false)
    assert.deepEqual(outputValues(outputPath, 'artifact_ready'), ['false'])
    assert.deepEqual(outputValues(outputPath, 'artifact_path'), [])
    assert.deepEqual(outputValues(outputPath, 'other'), ['value'])
    assert.deepEqual(outputValues(outputPath, 'artifact_note'), ['keep'])
    const gateOutput = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(ctx.artifactDir, gateOutput))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(gateOutput, 'upload_path'), [])
  })

  await t.test('relative, workspace, and filesystem root artifact paths', t2 => {
    const ctx = createFixture(t2)
    const relativeName = 'octoday-smoke-artifact-relative-should-not-exist'
    const relativeOutput = join(ctx.base, 'relative-output.txt')
    const relative = runPrepare(baseArgs(ctx, { '--artifact': relativeName, '--github-output': relativeOutput }))
    assert.equal(relative.status, 2)
    assert.deepEqual(outputValues(relativeOutput, 'artifact_ready'), ['false'])
    assert.equal(existsSync(join(repoRoot, relativeName)), false)

    const workspaceArtifact = join(repoRoot, '.octoday-smoke-artifact-inside-workspace')
    const workspaceOutput = join(ctx.base, 'workspace-output.txt')
    const workspace = runPrepare(baseArgs(ctx, { '--artifact': workspaceArtifact, '--github-output': workspaceOutput }))
    assert.equal(workspace.status, 2)
    assert.deepEqual(outputValues(workspaceOutput, 'artifact_ready'), ['false'])
    assert.equal(existsSync(workspaceArtifact), false)

    const rootOutput = join(ctx.base, 'root-output.txt')
    const root = runPrepare(baseArgs(ctx, { '--artifact': resolve('/'), '--github-output': rootOutput }))
    assert.equal(root.status, 2)
    assert.deepEqual(outputValues(rootOutput, 'artifact_ready'), ['false'])
    assert.deepEqual(outputValues(rootOutput, 'artifact_path'), [])
  })

  await t.test('reusing a prepared artifact directory fails without mixing', t2 => {
    const { ctx, artifactPath } = preparedArtifact(t2)
    const before = allArtifactText(ctx.artifactDir)
    const beforeMarker = readFileSync(markerPath(ctx.artifactDir), 'utf8')
    const output2 = join(ctx.base, 'second-output.txt')
    const second = runPrepare(baseArgs(ctx, { '--github-output': output2 }))
    assert.equal(second.status, 2)
    assert.deepEqual(outputValues(output2, 'artifact_ready'), ['false'])
    assert.deepEqual(outputValues(output2, 'artifact_path'), [])
    assert.equal(readFileSync(markerPath(ctx.artifactDir), 'utf8'), beforeMarker)
    assert.equal(allArtifactText(ctx.artifactDir), before)
    const gateOutput = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(artifactPath, gateOutput))
    assert.equal(gate.status, 0, `${gate.stdout}\n${gate.stderr}`)
    assert.deepEqual(outputValues(gateOutput, 'upload_ready'), ['true'])
  })
})

test('upload gate revalidates marker, exact file set, hashes, location, and links', async t => {
  await t.test('missing marker', t2 => {
    const { ctx } = preparedArtifact(t2)
    rmSync(markerPath(ctx.artifactDir))
    const output = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(ctx.artifactDir, output))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(output, 'upload_path'), [])
    assert.deepEqual(outputValues(output, 'upload_reason'), ['marker_missing'])
  })

  await t.test('unexpected file, directory, or extra report', t2 => {
    const cases: Array<{ mutate: (ctx: FixtureContext) => void; reason: string }> = [
      { mutate: ctx => writeFileSync(join(ctx.artifactDir, 'raw.log'), 'RAW_SECRET\n'), reason: 'unexpected_entry' },
      {
        mutate: ctx => {
          mkdirSync(join(ctx.artifactDir, 'extra'))
          writeFileSync(join(ctx.artifactDir, 'extra', 'file.txt'), 'EXTRA\n')
        },
        reason: 'unexpected_entry',
      },
      {
        mutate: ctx => writeFileSync(join(ctx.artifactDir, 'reports', 'shard-1.jsonl'), `${JSON.stringify({ type: 'run_start' })}\n`),
        reason: 'unexpected_entry',
      },
    ]
    for (const entry of cases) {
      const { ctx } = preparedArtifact(t2)
      entry.mutate(ctx)
      const output = join(ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
      assert.deepEqual(outputValues(output, 'upload_reason'), [entry.reason])
    }
  })

  await t.test('missing required file', t2 => {
    const { ctx } = preparedArtifact(t2)
    rmSync(join(ctx.artifactDir, 'summary.md'))
    const output = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(ctx.artifactDir, output))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(output, 'upload_reason'), ['missing_entry'])
  })

  await t.test('modified file hash mismatch', t2 => {
    const { ctx } = preparedArtifact(t2)
    writeFileSync(join(ctx.artifactDir, 'verify.log'), `${readFileSync(join(ctx.artifactDir, 'verify.log'), 'utf8')}tampered\n`)
    const output = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(ctx.artifactDir, output))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(output, 'upload_reason'), ['hash_mismatch'])
  })

  await t.test('tampered marker fields or digest', t2 => {
    {
      const { ctx } = preparedArtifact(t2)
      const marker = readMarker(ctx.artifactDir)
      marker.preparationStatus = 'unsafe'
      writeFileSync(markerPath(ctx.artifactDir), `${JSON.stringify(marker, null, 2)}\n`)
      const output = join(ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['marker_invalid'])
    }
    {
      const { ctx } = preparedArtifact(t2)
      const marker = readMarker(ctx.artifactDir)
      marker.contentDigest = '0'.repeat(64)
      writeFileSync(markerPath(ctx.artifactDir), `${JSON.stringify(marker, null, 2)}\n`)
      const output = join(ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['digest_mismatch'])
    }
    {
      const { ctx } = preparedArtifact(t2)
      const marker = readMarker(ctx.artifactDir)
      marker.testStatus = 'failed'
      writeFileSync(markerPath(ctx.artifactDir), `${JSON.stringify(marker, null, 2)}\n`)
      const output = join(ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['summary_mismatch'])
    }
  })

  await t.test('marker copied into a different directory or artifact', t2 => {
    {
      const { ctx } = preparedArtifact(t2)
      const copiedDir = join(ctx.base, 'copied-artifact')
      cpSync(ctx.artifactDir, copiedDir, { recursive: true })
      const output = join(ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(copiedDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
      assert.deepEqual(outputValues(output, 'upload_reason'), ['location_mismatch'])
    }
    {
      const first = preparedArtifact(t2)
      const second = preparedArtifact(t2)
      writeFileSync(markerPath(second.ctx.artifactDir), readFileSync(markerPath(first.ctx.artifactDir), 'utf8'))
      const output = join(second.ctx.base, 'gate-output.txt')
      const gate = runGate(gateArgs(second.ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['location_mismatch'])
      const firstOutput = join(first.ctx.base, 'first-gate-output.txt')
      const firstGate = runGate(gateArgs(first.artifactPath, firstOutput))
      assert.equal(firstGate.status, 0, `${firstGate.stdout}\n${firstGate.stderr}`)
    }
  })

  await t.test('junction and symlink escape attempts', t2 => {
    const rootLinkCase = preparedArtifact(t2)
    const linkPath = join(rootLinkCase.ctx.base, 'artifact-link')
    if (tryJunction(rootLinkCase.ctx.artifactDir, linkPath)) {
      const output = join(rootLinkCase.ctx.base, 'link-output.txt')
      const gate = runGate(gateArgs(linkPath, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
      assert.deepEqual(outputValues(output, 'upload_reason'), ['artifact_link'])
    } else {
      t2.diagnostic('junction creation unavailable; skipping artifact root link case')
    }

    const reportsCase = preparedArtifact(t2)
    const outsideReports = join(reportsCase.ctx.base, 'outside-reports')
    mkdirSync(outsideReports)
    cpSync(join(reportsCase.ctx.artifactDir, 'reports', 'shard-0.jsonl'), join(outsideReports, 'shard-0.jsonl'))
    rmSync(join(reportsCase.ctx.artifactDir, 'reports'), { recursive: true, force: true })
    if (tryJunction(outsideReports, join(reportsCase.ctx.artifactDir, 'reports'))) {
      const output = join(reportsCase.ctx.base, 'reports-link-output.txt')
      const gate = runGate(gateArgs(reportsCase.ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['artifact_link'])
    } else {
      t2.diagnostic('junction creation unavailable; skipping reports directory link case')
    }

    const fileCase = preparedArtifact(t2)
    const outsideFile = join(fileCase.ctx.base, 'outside-verify.log')
    writeFileSync(outsideFile, readFileSync(join(fileCase.ctx.artifactDir, 'verify.log')))
    rmSync(join(fileCase.ctx.artifactDir, 'verify.log'))
    if (tryFileSymlink(outsideFile, join(fileCase.ctx.artifactDir, 'verify.log'))) {
      const output = join(fileCase.ctx.base, 'file-link-output.txt')
      const gate = runGate(gateArgs(fileCase.ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['file_link'])
    } else {
      t2.diagnostic('file symlink creation unavailable; skipping artifact file link case')
    }

    const hardlinkCase = preparedArtifact(t2)
    const hardlinkTarget = join(hardlinkCase.ctx.base, 'hardlink-verify.log')
    const hardlinkPath = join(hardlinkCase.ctx.artifactDir, 'verify.log')
    writeFileSync(hardlinkTarget, readFileSync(hardlinkPath))
    unlinkSync(hardlinkPath)
    if (tryHardlink(hardlinkTarget, hardlinkPath)) {
      const output = join(hardlinkCase.ctx.base, 'hardlink-output.txt')
      const gate = runGate(gateArgs(hardlinkCase.ctx.artifactDir, output))
      assert.notEqual(gate.status, 0)
      assert.deepEqual(outputValues(output, 'upload_reason'), ['file_hardlink'])
    } else {
      t2.diagnostic('hard link creation unavailable; skipping artifact file hardlink case')
    }
  })

  await t.test('nested artifact path is not treated as an artifact root', t2 => {
    const { ctx } = preparedArtifact(t2)
    const output = join(ctx.base, 'gate-output.txt')
    const gate = runGate(gateArgs(join(ctx.artifactDir, 'reports'), output))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
    const reason = outputValues(output, 'upload_reason')[0]
    assert.match(reason, /unexpected_entry|missing_entry|marker_missing/)
  })
})

test('upload gate fails closed on missing, empty, unsafe, or non-temp paths and preserves existing outputs', async t => {
  await t.test('missing path with stale output keys', t2 => {
    const base = tempDir(t2, 'smoke-gate-missing')
    const output = join(base, 'gate-output.txt')
    writeFileSync(output, `keep=abc\nupload_ready=true\nupload_path=${join(base, 'stale')}\n`)
    const missing = join(base, 'does-not-exist')
    const gate = runGate(gateArgs(missing, output))
    assert.notEqual(gate.status, 0)
    assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(output, 'upload_path'), [])
    assert.deepEqual(outputValues(output, 'upload_reason'), ['artifact_missing'])
    assert.deepEqual(outputValues(output, 'keep'), ['abc'])
    assert.equal(readFileSync(output, 'utf8').includes('stale'), false)
  })

  await t.test('empty artifact value and missing artifact option', t2 => {
    const base = tempDir(t2, 'smoke-gate-empty')
    const output = join(base, 'gate-output.txt')
    const empty = runGate(gateArgs('', output))
    assert.notEqual(empty.status, 0)
    assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(output, 'upload_reason'), ['artifact_empty'])

    const noArgOutput = join(base, 'no-arg-output.txt')
    const noArg = runGate(['--github-output', noArgOutput])
    assert.equal(noArg.status, 2)
    assert.deepEqual(outputValues(noArgOutput, 'upload_ready'), ['false'])
    assert.deepEqual(outputValues(noArgOutput, 'upload_reason'), ['usage'])
  })

  await t.test('relative, traversal, root, workspace, non-temp, and file paths', t2 => {
    const base = tempDir(t2, 'smoke-gate-paths')
    const { ctx } = preparedArtifact(t2)
    const check = (artifact: string, expectedReason: string) => {
      const output = join(base, `gate-${expectedReason}.txt`)
      const gate = runGate(gateArgs(artifact, output))
      assert.notEqual(gate.status, 0, `expected rejection for ${artifact}`)
      assert.deepEqual(outputValues(output, 'upload_ready'), ['false'])
      assert.deepEqual(outputValues(output, 'upload_path'), [])
      assert.deepEqual(outputValues(output, 'upload_reason'), [expectedReason])
    }
    check('relative-artifact', 'artifact_relative')
    check(`${ctx.artifactDir}${sep}..${sep}${basename(ctx.artifactDir)}`, 'artifact_traversal')
    check(resolve('/'), 'artifact_root')
    const workspaceArtifact = join(repoRoot, '.octoday-smoke-gate-inside-workspace')
    check(workspaceArtifact, 'artifact_in_workspace')
    assert.equal(existsSync(workspaceArtifact), false)
    check(join(homedir(), 'octoday-smoke-artifact-not-in-temp'), 'artifact_not_temp')
    const fileOutput = join(base, 'gate-file.txt')
    const fileGate = runGate(gateArgs(join(ctx.artifactDir, 'summary.md'), fileOutput))
    assert.notEqual(fileGate.status, 0)
    assert.deepEqual(outputValues(fileOutput, 'upload_reason'), ['artifact_not_directory'])
  })

  await t.test('output protocol preserves unrelated keys and avoids duplicates or stale values', t2 => {
    const { ctx, artifactPath } = preparedArtifact(t2)
    const output = join(ctx.base, 'gate-output.txt')
    writeFileSync(output, `runner_note=keep me\nupload_ready=false\nupload_path=${join(ctx.base, 'stale')}\nupload_reason=old_reason\n`)
    const first = runGate(gateArgs(artifactPath, output))
    assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`)
    assert.deepEqual(outputValues(output, 'runner_note'), ['keep me'])
    assert.deepEqual(outputValues(output, 'upload_ready'), ['true'])
    assert.equal(outputValues(output, 'upload_path').length, 1)
    assert.ok(samePath(outputValues(output, 'upload_path')[0], artifactPath))
    assert.deepEqual(outputValues(output, 'upload_reason'), [])
    assert.equal(readFileSync(output, 'utf8').includes('stale'), false)

    const second = runGate(gateArgs(artifactPath, output))
    assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`)
    assert.deepEqual(outputValues(output, 'runner_note'), ['keep me'])
    assert.deepEqual(outputValues(output, 'upload_ready'), ['true'])
    assert.equal(outputValues(output, 'upload_path').length, 1)
  })

  await t.test('gate works without --github-output and prints a safe decision', t2 => {
    const { ctx, artifactPath } = preparedArtifact(t2)
    const ok = runGate(gateArgs(artifactPath))
    assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`)
    assert.match(ok.stdout, /upload_ready: true/)
    rmSync(markerPath(ctx.artifactDir))
    const rejected = runGate(gateArgs(artifactPath))
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stdout, /upload_ready: false/)
    assert.match(rejected.stdout, /upload_reason: marker_missing/)
  })
})

test('multiple workflow runs and attempts produce distinct artifact paths without mixing', t => {
  const first = createFixture(t)
  const second = createFixture(t, {
    manifestOverride: manifest => {
      manifest.runId = 'smoke-run-2'
    },
  })
  const secondArtifactDir = join(second.base, 'artifact-attempt-2')
  const firstOutput = join(first.base, 'prepare-output.txt')
  const secondOutput = join(second.base, 'prepare-output.txt')
  const firstResult = runPrepare(baseArgs(first, {
    '--github-run-id': '1001',
    '--github-run-attempt': '1',
    '--github-output': firstOutput,
  }))
  assert.equal(firstResult.status, 0, firstResult.stderr)
  const secondResult = runPrepare(baseArgs(second, {
    '--artifact': secondArtifactDir,
    '--github-run-id': '1001',
    '--github-run-attempt': '2',
    '--commit': '1234567890abcdef1234567890abcdef12345678',
    '--github-output': secondOutput,
  }))
  assert.equal(secondResult.status, 0, secondResult.stderr)

  const firstPath = outputValues(firstOutput, 'artifact_path')[0]
  const secondPath = outputValues(secondOutput, 'artifact_path')[0]
  assert.ok(firstPath && secondPath)
  assert.equal(samePath(firstPath, secondPath), false)
  assert.equal(samePath(firstPath, first.artifactDir), true)
  assert.equal(samePath(secondPath, secondArtifactDir), true)
  assert.equal(readMarker(first.artifactDir).source.githubRunAttempt, 1)
  assert.equal(readMarker(secondArtifactDir).source.githubRunAttempt, 2)
  assert.equal(readMarker(secondArtifactDir).source.commit, '1234567890abcdef1234567890abcdef12345678')
  assert.equal(readSummary(first).runId, 'smoke-run-1')
  assert.equal(readSummary({ ...first, artifactDir: secondArtifactDir }).runId, 'smoke-run-2')
  assert.equal(readFileSync(join(first.artifactDir, 'verify.log'), 'utf8').includes('smoke-run-2'), false)

  const firstGateOutput = join(first.base, 'gate-output.txt')
  const secondGateOutput = join(second.base, 'gate-output.txt')
  const firstGate = runGate(gateArgs(firstPath, firstGateOutput))
  const secondGate = runGate(gateArgs(secondPath, secondGateOutput))
  assert.equal(firstGate.status, 0, `${firstGate.stdout}\n${firstGate.stderr}`)
  assert.equal(secondGate.status, 0, `${secondGate.stdout}\n${secondGate.stderr}`)
  assert.ok(samePath(outputValues(firstGateOutput, 'upload_path')[0], first.artifactDir))
  assert.ok(samePath(outputValues(secondGateOutput, 'upload_path')[0], secondArtifactDir))

  const reuseOutput = join(second.base, 'reuse-output.txt')
  const reuse = runPrepare(baseArgs(second, {
    '--artifact': first.artifactDir,
    '--github-run-id': '1001',
    '--github-run-attempt': '2',
    '--github-output': reuseOutput,
  }))
  assert.equal(reuse.status, 2)
  assert.deepEqual(outputValues(reuseOutput, 'artifact_ready'), ['false'])
  assert.equal(readMarker(first.artifactDir).source.githubRunAttempt, 1)
})

test('redacts embedded POSIX and UNC paths while preserving routes, URLs, and relative paths', t => {
  const ctx = createFixture(t, {
    manifestOverride: manifest => {
      const environment = manifest.environment as Record<string, any>
      environment.browser = { name: 'chromium', executablePath: '/opt/data dir/My Browser/chrome' }
      const verify = manifest.verify as Record<string, any>
      verify.script = '/opt/scripts dir/verify script.ts'
    },
  })
  const dMessage = 'db at /srv/secret/octoday.sqlite and /opt/data/profile.json failed for user; '
    + 'unc \\\\fileserver\\share\\private.db and C:\\Users\\someone\\AppData\\db.sqlite token=leak-secret'
  const spacedMessage = 'failed at "/srv/secret/My Database/octoday.sqlite" and \'/srv/secret/My Other DB/profile.json\' '
    + 'and unquoted /srv/secret dir/My Database.sqlite stack (/srv/secret/My File.ts:12:3) '
    + 'drive C:\\Program Files\\App\\db.sqlite unc "\\\\fileserver\\share\\My DB\\private.db" token=space-secret'
  const preservedMessage = 'route /api/runs/123?x=1 and /mcp/workspace and url https://example.com/srv/secret/public '
    + 'and relative tests/browser/a.spec.ts and reports/shard-0.jsonl token=route-secret'
  const extraLines = [dMessage, spacedMessage, preservedMessage]
    .map(message => JSON.stringify({ type: 'diagnostic', level: 'info', nesting: 0, message }))
    .join('\n') + '\n'
  const reportPath = join(ctx.runDir, 'reports', 'shard-0.jsonl')
  writeFileSync(reportPath, `${readFileSync(reportPath, 'utf8')}${extraLines}`)
  writeFileSync(
    join(ctx.runDir, 'logs', 'verify.log'),
    `Verify failed at /srv/secret/octoday.sqlite file:///srv/secret/private.db token=verify-leak https://example.com/keep/path /api/runs/1\n`,
  )
  const result = runPrepare(baseArgs(ctx))
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)

  const records = readFileSync(join(ctx.artifactDir, 'reports', 'shard-0.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as Record<string, any>)
  const diagnostics = records.filter(record => record.type === 'diagnostic').map(record => String(record.message))
  const dRecord = diagnostics.find(message => message.includes('db at '))!
  const spacedRecord = diagnostics.find(message => message.includes('failed at '))!
  const preservedRecord = diagnostics.find(message => message.includes('route '))!
  assert.ok(dRecord, 'D reproduction diagnostic must be preserved as sanitized text')
  assert.equal(
    dRecord,
    'db at <abs> and <abs> failed for user; unc <abs> and <abs> token=[REDACTED]',
  )
  for (const forbidden of ['/srv/secret', '/opt/data', 'fileserver', 'C:\\Users', 'leak-secret']) {
    assert.equal(dRecord.includes(forbidden), false, `D diagnostic must not contain ${forbidden}`)
  }
  assert.ok(spacedRecord, 'spaced path diagnostic must be present')
  assert.equal(
    spacedRecord,
    'failed at "<abs>" and \'<abs>\' and unquoted <abs> stack (<abs>:12:3) '
      + 'drive <abs> unc "<abs>" token=[REDACTED]',
  )
  for (const forbidden of ['My Database', 'My Other DB', 'My File', 'Program Files', 'My DB', 'space-secret', '/srv', '/opt']) {
    assert.equal(spacedRecord.includes(forbidden), false, `spaced diagnostic must not contain ${forbidden}`)
  }
  assert.equal(
    preservedRecord,
    'route /api/runs/123?x=1 and /mcp/workspace and url https://example.com/srv/secret/public '
      + 'and relative tests/browser/a.spec.ts and reports/shard-0.jsonl token=[REDACTED]',
  )
  assert.equal(preservedRecord.includes('route-secret'), false)

  const verifyText = readFileSync(join(ctx.artifactDir, 'verify.log'), 'utf8')
  assert.ok(verifyText.includes('Verify failed at <abs> <abs> token=[REDACTED] https://example.com/keep/path /api/runs/1'))
  assert.equal(verifyText.includes('/srv/secret'), false)
  assert.equal(verifyText.includes('verify-leak'), false)

  const artifactManifest = readArtifactManifest(ctx)
  assert.equal(artifactManifest.environment.browser.executablePath, '<abs>')
  assert.equal(artifactManifest.verify.script, '<abs>')
  const everything = allArtifactText(ctx.artifactDir)
  for (const forbidden of [
    '/srv/secret/octoday.sqlite', '/srv/secret/My', '/srv/secret/private.db', '/opt/data', '/opt/scripts', '/opt/chromium',
    'fileserver', 'C:\\Users', 'My Database', 'Program Files', 'My DB', 'My Browser',
    'leak-secret', 'space-secret', 'route-secret', 'verify-leak',
  ]) {
    assert.equal(everything.includes(forbidden), false, `artifact must not contain ${forbidden}`)
  }
  assert.ok(everything.includes('https://example.com/srv/secret/public'))
  assert.ok(everything.includes('/api/runs/123?x=1'))
})
