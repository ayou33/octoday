import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import type { TestContext } from 'node:test'
import {
  discoverBrowserTests,
  discoverNodeTests,
  ExecuteError,
  executeCli,
  executeVerification,
  EXIT_CODES,
  type CommandResult,
  type CommandRunContext,
  type CommandSpec,
  type ExecutionHooks,
  type ExecutionReport,
} from '../scripts/verify-execute.ts'
import {
  planVerification,
  type VerificationMap,
  type VerificationPlan,
} from '../scripts/verify-change.ts'
import { captureSourceInputs, hashDirectory, hashFileSet, sha256File as coreSha256File } from '../scripts/browser-tests-core.ts'
import { createSelectionRecord } from '../scripts/browser-test-report-shared.ts'

const repoScript = resolve(import.meta.dirname, '..', 'scripts', 'verify-change.ts')

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout.trim()
}

function write(root: string, relativePath: string, content: string): void {
  const full = join(root, relativePath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

function argValue(args: string[], flag: string): string | null {
  const index = args.indexOf(flag)
  if (index < 0 || index + 1 >= args.length) return null
  return args[index + 1] ?? null
}

function fileFlags(args: string[]): string[] {
  const files: string[] = []
  for (let index = 0; index < args.length - 1; index++) {
    if (args[index] === '--file') files.push(args[index + 1])
  }
  return files
}

function nodeTargetArgs(spec: CommandSpec): string[] {
  const evidenceIndex = spec.args.indexOf('--evidence')
  const start = evidenceIndex >= 0 ? evidenceIndex + 2 : 1
  return spec.args.slice(start)
}

function nodeEvidenceFilesFromSpec(spec: CommandSpec, context: CommandRunContext): string[] {
  const targets = nodeTargetArgs(spec)
  if (targets.length > 0) return [...new Set(targets)].sort()
  return discoverNodeTests(context.root)
}

function writeNodeEvidenceFile(root: string, evidenceFile: string, files: string[], options: {
  runId?: string
  mutateRecords?: (records: Array<Record<string, unknown>>) => Array<Record<string, unknown>>
} = {}): { records: Array<Record<string, unknown>> } {
  const runId = options.runId ?? 'node-fixture-run'
  const meta = { schemaVersion: 1, runId, shardId: 0, shardCount: 1 }
  const sorted = [...new Set(files)].sort()
  const records: Array<Record<string, unknown>> = [
    {
      ...meta, type: 'run_start', root: resolve(root),
      productDigest: '0'.repeat(64), node: process.version, platform: process.platform, arch: process.arch,
    },
  ]
  for (const file of sorted) {
    records.push({ ...meta, type: 'file_start', file })
    records.push({
      ...meta, type: 'case', kind: 'test', file, path: [basename(file)], name: basename(file),
      fullName: basename(file), outcome: 'pass', line: 1, column: 1, occurrence: 1,
    })
    records.push({ ...meta, type: 'file_complete', file, outcome: 'pass', passed: true, exitCode: 0, signal: null })
    records.push({
      ...meta, type: 'file_summary', file, success: true,
      counts: { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0, topLevel: 1 },
    })
  }
  const n = sorted.length
  records.push({
    ...meta, type: 'run_summary', success: true,
    counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 },
  })
  records.push({
    ...meta, type: 'run_complete', complete: true, success: true, files: sorted,
    counts: { files: n, suites: 0, cases: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
    runSummary: { success: true, counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } },
    warnings: [],
  })
  records.push({
    ...meta, type: 'wrapper_complete', complete: true, exitCode: 0, signal: null,
    durationMs: 1, finishedAt: new Date().toISOString(),
    cleanup: { ok: true, removed: [], absent: [], skipped: [], errors: [], residualRecords: [], registryRemoved: true },
  })
  const finalRecords = options.mutateRecords ? options.mutateRecords(records) : records
  mkdirSync(dirname(evidenceFile), { recursive: true })
  writeFileSync(evidenceFile, `${finalRecords.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  return { records: finalRecords }
}

interface BrowserFixtureOptions {
  runId: string
  mode: 'local' | 'full'
  files: string[]
  allSpecs?: string[]
  mutateManifest?: (manifest: Record<string, unknown>) => Record<string, unknown>
  mutateRecords?: (records: Array<Record<string, unknown>>) => Array<Record<string, unknown>>
  omitManifest?: boolean
  manifestContent?: string
  reportContent?: string
  omitReport?: boolean
}

function writeBrowserEvidenceFixture(
  root: string,
  runDir: string,
  options: BrowserFixtureOptions,
): { manifest: Record<string, unknown>; reportFile: string; records: Array<Record<string, unknown>> } {
  const allSpecs = options.allSpecs ?? discoverBrowserTests(root)
  const files = [...new Set(options.files)].sort()
  const selection = createSelectionRecord({
    source: options.mode === 'full' ? 'full' : 'affected',
    discoveredFiles: allSpecs,
    selectedFiles: files,
    requestedFiles: options.mode === 'local' ? files : [],
  })
  const fileHashes: Record<string, string> = {}
  const fileSizes: Record<string, number> = {}
  for (const file of files) {
    const digest = coreSha256File(resolve(root, file))
    fileHashes[file] = digest.sha256
    fileSizes[file] = digest.bytes
  }
  const fileSetSha256 = hashFileSet(files, fileHashes)
  const sourceInputs = captureSourceInputs(root)
  const dist = hashDirectory(root, 'dist')
  const productDigest = createHash('sha256').update(`fixture:${root}`).digest('hex')
  const packagePath = resolve(root, 'package.json')
  const lockPath = resolve(root, 'pnpm-lock.yaml')
  const packageJsonSha256 = existsSync(packagePath) ? coreSha256File(packagePath).sha256 : null
  const pnpmLockSha256 = existsSync(lockPath) ? coreSha256File(lockPath).sha256 : null
  const acceptance = options.mode === 'full'
    ? {
      mode: 'formal', qualification: 'formal', strict: true, formalEquivalence: true,
      qualified: true, baselineComparison: false, note: 'test fixture formal serial run', baseline: null, warnings: [],
    }
    : {
      mode: 'formal', qualification: 'selected-strict', strict: true, formalEquivalence: false,
      qualified: false, baselineComparison: false, note: 'test fixture affected selected run', baseline: null, warnings: [],
    }
  const now = new Date().toISOString()
  const reportFile = join(runDir, 'reports', 'shard-0.jsonl')
  const reportRel = reportFile
  let manifest: Record<string, unknown> = {
    schemaVersion: 2,
    kind: 'octoday-browser-test-manifest',
    runId: options.runId,
    root: resolve(root),
    productDigest,
    mode: 'serial',
    status: 'passed',
    exitCode: 0,
    complete: true,
    selection,
    startedAt: now,
    finishedAt: now,
    wallMs: 1,
    durationMs: 1,
    concurrency: 1,
    shardCount: 1,
    strategy: null,
    maxParallel: 1,
    serialGroups: [],
    serialGroupsSource: null,
    files,
    fileHashes,
    fileSizes,
    fileSetSha256,
    durationsSource: null,
    unknownDurationFiles: [],
    fileDurations: {},
    acceptance,
    durations: null,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      productDigest,
      sourceInputs,
      dist: dist.exists ? { sha256: dist.sha256, fileCount: dist.fileCount, bytes: dist.bytes } : null,
      package: { packageJsonSha256, pnpmLockSha256 },
    },
    shards: [{
      index: 0,
      total: 1,
      files,
      plannedLoadMs: null,
      status: 'passed',
      exitCode: 0,
      signal: null,
      durationMs: 1,
      startedAt: now,
      finishedAt: now,
      reportFile: reportRel,
      durationsFile: join(runDir, 'reports', 'shard-0.durations.jsonl'),
      stdoutFile: join(runDir, 'logs', 'shard-0.stdout.log'),
      stderrFile: join(runDir, 'logs', 'shard-0.stderr.log'),
      notificationLogFile: join(runDir, 'logs', 'shard-0.notifications.jsonl'),
      command: null,
      cleanupOk: true,
      cleanup: { ok: true, errors: [] },
      error: null,
      diagnostics: null,
    }],
    verify: null,
    cleanups: [{ name: 'shard-0:resources', blocking: true, ok: true, detail: 'fixture clean' }],
    cleanup: { ok: true, errors: [], checkedAt: now },
    interruptedBy: null,
    errors: [],
  }
  if (options.mutateManifest) manifest = options.mutateManifest(manifest)
  const meta = { schemaVersion: 1, runId: options.runId, shardId: 0, shardCount: 1 }
  const n = files.length
  let records: Array<Record<string, unknown>> = [
    {
      ...meta, type: 'run_start', root: resolve(root), productDigest,
      node: process.version, platform: process.platform, arch: process.arch,
    },
  ]
  for (const file of files) {
    records.push({ ...meta, type: 'file_start', file })
    records.push({
      ...meta, type: 'case', kind: 'test', file, path: [basename(file)], name: basename(file),
      fullName: basename(file), outcome: 'pass', line: 1, column: 1, occurrence: 1,
    })
    records.push({ ...meta, type: 'file_complete', file, outcome: 'pass', passed: true, exitCode: 0, signal: null })
    records.push({
      ...meta, type: 'file_summary', file, success: true,
      counts: { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0, topLevel: 1 },
    })
  }
  records.push({
    ...meta, type: 'run_summary', success: true,
    counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 },
  })
  records.push({
    ...meta, type: 'run_complete', complete: true, success: true, files,
    counts: { files: n, suites: 0, cases: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
    runSummary: { success: true, counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } },
    warnings: [],
  })
  if (options.mutateRecords) records = options.mutateRecords(records)
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  if (!options.omitReport) {
    writeFileSync(reportFile, options.reportContent ?? `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  }
  if (!options.omitManifest) {
    writeFileSync(join(runDir, 'manifest.json'), options.manifestContent ?? `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }
  return { manifest, reportFile, records }
}

function writeBrowserEvidenceFromSpec(spec: CommandSpec, context: CommandRunContext): void {
  const out = argValue(spec.args, '--out')
  const runId = argValue(spec.args, '--run-id')
  if (!out || !runId) return
  const localFiles = fileFlags(spec.args)
  if (localFiles.length > 0 && spec.args.includes('--selection-origin')) {
    writeBrowserEvidenceFixture(context.root, out, { runId, mode: 'local', files: localFiles })
  } else {
    writeBrowserEvidenceFixture(context.root, out, { runId, mode: 'full', files: discoverBrowserTests(context.root) })
  }
}

function fakeEvidenceHelperSource(): string {
  const coreUrl = new URL('../scripts/browser-tests-core.ts', import.meta.url).href
  return `
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { captureSourceInputs, hashDirectory, hashFileSet, sha256File } from ${JSON.stringify(coreUrl)}

function list(dir, accept) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && accept(e.name)).map(e => e.name).sort()
  } catch { return [] }
}

export function discoverNode(root) {
  const out = new Set()
  for (const name of list(join(root, 'tests'), n => n.endsWith('.test.ts'))) out.add('tests/' + name)
  for (const name of list(join(root, 'verification/collaboration'), n => n.endsWith('.test.ts'))) out.add('verification/collaboration/' + name)
  for (const name of list(join(root, 'tests/browser'), n => /^browser-test-.*\\.test\\.ts$/.test(n))) out.add('tests/browser/' + name)
  return [...out].sort()
}

export function discoverBrowser(root) {
  return list(join(root, 'tests/browser'), n => n.endsWith('.spec.ts') && !/^browser-test-.*\\.test\\.ts$/.test(n)).map(n => 'tests/browser/' + n).sort()
}

function sha(value) { return createHash('sha256').update(value).digest('hex') }

function nodeEvidenceJson(root, files) {
  const runId = 'node-fixture-run'
  const meta = { schemaVersion: 1, runId, shardId: 0, shardCount: 1 }
  const sorted = [...new Set(files)].sort()
  const records = [{ ...meta, type: 'run_start', root: resolve(root), productDigest: '0'.repeat(64), node: process.version, platform: process.platform, arch: process.arch }]
  for (const file of sorted) {
    records.push({ ...meta, type: 'file_start', file })
    records.push({ ...meta, type: 'case', kind: 'test', file, path: [basename(file)], name: basename(file), fullName: basename(file), outcome: 'pass', line: 1, column: 1, occurrence: 1 })
    records.push({ ...meta, type: 'file_complete', file, outcome: 'pass', passed: true, exitCode: 0, signal: null })
    records.push({ ...meta, type: 'file_summary', file, success: true, counts: { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0, topLevel: 1 } })
  }
  const n = sorted.length
  records.push({ ...meta, type: 'run_summary', success: true, counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } })
  records.push({ ...meta, type: 'run_complete', complete: true, success: true, files: sorted, counts: { files: n, suites: 0, cases: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 }, runSummary: { success: true, counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } }, warnings: [] })
  records.push({ ...meta, type: 'wrapper_complete', complete: true, exitCode: 0, signal: null, durationMs: 1, finishedAt: new Date().toISOString(), cleanup: { ok: true, removed: [], absent: [], skipped: [], errors: [], residualRecords: [], registryRemoved: true } })
  return records.map(record => JSON.stringify(record)).join('\\n') + '\\n'
}

export function writeNodeEvidence(root, evidenceFile, files) {
  mkdirSync(resolve(evidenceFile, '..'), { recursive: true })
  writeFileSync(evidenceFile, nodeEvidenceJson(root, files), 'utf8')
}

export function writeBrowserEvidence(root, outDir, runId, mode, files) {
  const allSpecs = discoverBrowser(root)
  const sorted = [...new Set(files)].sort()
  const selectedSet = new Set(sorted)
  const excluded = allSpecs.filter(file => !selectedSet.has(file))
  const fullSuite = allSpecs.length === sorted.length && sorted.every(file => allSpecs.includes(file))
  const selection = {
    source: mode === 'full' ? 'full' : 'affected',
    fullSuite,
    discoveredFiles: allSpecs,
    selectedFiles: sorted,
    excludedFiles: excluded,
    requestedFiles: mode === 'full' ? [] : sorted,
    sourceRunId: null,
    digests: { discovered: sha(allSpecs.join('\\n')), selected: sha(sorted.join('\\n')), excluded: sha(excluded.join('\\n')) },
    counts: { discovered: allSpecs.length, selected: sorted.length, excluded: excluded.length, requested: mode === 'full' ? 0 : sorted.length },
  }
  const fileHashes = {}
  const fileSizes = {}
  for (const file of sorted) {
    const digest = sha256File(resolve(root, file))
    fileHashes[file] = digest.sha256
    fileSizes[file] = digest.bytes
  }
  const fileSetSha256 = hashFileSet(sorted, fileHashes)
  const sourceInputs = captureSourceInputs(root)
  const dist = hashDirectory(root, 'dist')
  const productDigest = sha('fixture:' + root)
  const packagePath = resolve(root, 'package.json')
  const lockPath = resolve(root, 'pnpm-lock.yaml')
  const packageJsonSha256 = existsSync(packagePath) ? sha256File(packagePath).sha256 : null
  const pnpmLockSha256 = existsSync(lockPath) ? sha256File(lockPath).sha256 : null
  const acceptance = mode === 'full'
    ? { mode: 'formal', qualification: 'formal', strict: true, formalEquivalence: true, qualified: true, baselineComparison: false, note: 'fixture', baseline: null, warnings: [] }
    : { mode: 'formal', qualification: 'selected-strict', strict: true, formalEquivalence: false, qualified: false, baselineComparison: false, note: 'fixture', baseline: null, warnings: [] }
  const now = new Date().toISOString()
  const reportFile = join(outDir, 'reports', 'shard-0.jsonl')
  const manifest = {
    schemaVersion: 2, kind: 'octoday-browser-test-manifest', runId, root: resolve(root), productDigest,
    mode: 'serial', status: 'passed', exitCode: 0, complete: true, selection,
    startedAt: now, finishedAt: now, wallMs: 1, durationMs: 1, concurrency: 1, shardCount: 1,
    strategy: null, maxParallel: 1, serialGroups: [], serialGroupsSource: null,
    files: sorted, fileHashes, fileSizes, fileSetSha256,
    durationsSource: null, unknownDurationFiles: [], fileDurations: {}, acceptance, durations: null,
    environment: {
      node: process.version, platform: process.platform, arch: process.arch, productDigest, sourceInputs,
      dist: dist.exists ? { sha256: dist.sha256, fileCount: dist.fileCount, bytes: dist.bytes } : null,
      package: { packageJsonSha256, pnpmLockSha256 },
    },
    shards: [{
      index: 0, total: 1, files: sorted, plannedLoadMs: null, status: 'passed', exitCode: 0, signal: null,
      durationMs: 1, startedAt: now, finishedAt: now, reportFile,
      durationsFile: join(outDir, 'reports', 'shard-0.durations.jsonl'),
      stdoutFile: join(outDir, 'logs', 'shard-0.stdout.log'),
      stderrFile: join(outDir, 'logs', 'shard-0.stderr.log'),
      notificationLogFile: join(outDir, 'logs', 'shard-0.notifications.jsonl'),
      command: null, cleanupOk: true, cleanup: { ok: true, errors: [] }, error: null, diagnostics: null,
    }],
    verify: null,
    cleanups: [{ name: 'shard-0:resources', blocking: true, ok: true, detail: 'fixture clean' }],
    cleanup: { ok: true, errors: [], checkedAt: now },
    interruptedBy: null,
    errors: [],
  }
  const meta = { schemaVersion: 1, runId, shardId: 0, shardCount: 1 }
  const records = [{ ...meta, type: 'run_start', root: resolve(root), productDigest, node: process.version, platform: process.platform, arch: process.arch }]
  for (const file of sorted) {
    records.push({ ...meta, type: 'file_start', file })
    records.push({ ...meta, type: 'case', kind: 'test', file, path: [basename(file)], name: basename(file), fullName: basename(file), outcome: 'pass', line: 1, column: 1, occurrence: 1 })
    records.push({ ...meta, type: 'file_complete', file, outcome: 'pass', passed: true, exitCode: 0, signal: null })
    records.push({ ...meta, type: 'file_summary', file, success: true, counts: { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0, topLevel: 1 } })
  }
  const n = sorted.length
  records.push({ ...meta, type: 'run_summary', success: true, counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } })
  records.push({ ...meta, type: 'run_complete', complete: true, success: true, files: sorted, counts: { files: n, suites: 0, cases: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 }, runSummary: { success: true, counts: { tests: n, passed: n, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } }, warnings: [] })
  mkdirSync(join(outDir, 'reports'), { recursive: true })
  writeFileSync(reportFile, records.map(record => JSON.stringify(record)).join('\\n') + '\\n', 'utf8')
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\\n', 'utf8')
}
`
}

function baseMap(): VerificationMap {
  return {
    version: 1,
    modules: [
      {
        id: 'alpha',
        description: 'Alpha module',
        source: ['src/alpha/**'],
        nodeTests: ['tests/alpha.test.ts'],
        browserTests: ['tests/browser/alpha.spec.ts'],
        related: ['beta'],
        checks: ['build', 'style'],
      },
      {
        id: 'beta',
        description: 'Beta module',
        source: ['src/beta/**'],
        nodeTests: ['tests/beta.test.ts'],
        browserTests: ['tests/browser/beta.spec.ts'],
        related: ['gamma'],
        checks: ['style', 'i18n'],
      },
      {
        id: 'gamma',
        description: 'Gamma module',
        source: ['src/gamma/**'],
        nodeTests: ['tests/gamma.test.ts', 'tests/i18n.test.ts'],
        browserTests: ['tests/browser/language.spec.ts'],
        related: [],
        checks: ['i18n'],
      },
    ],
    publicCore: [{ pattern: 'shared/**', reason: 'Shared core affects every module.' }],
    docs: ['docs/**', 'README.md'],
    tooling: [
      { pattern: 'scripts/**', reason: 'Repository tooling scripts.', tests: ['tests/tooling.test.ts'] },
      { pattern: 'docs/**', reason: 'Documentation guards.', tests: ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'] },
      { pattern: 'tests/browser-test-*.test.ts', reason: 'Browser tooling tests are node tests.', tests: ['tests/browser-test-sample.test.ts'] },
    ],
  }
}

interface FixtureOptions {
  map?: VerificationMap | Record<string, unknown>
  files?: Record<string, string>
  omit?: string[]
  cliFakes?: boolean
  noCommit?: boolean
}

interface Fixture {
  root: string
  plan: (options?: Parameters<typeof planVerification>[0]) => VerificationPlan
}

function makeRepo(t: TestContext, options: FixtureOptions = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'octoday-v04-exec-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }))
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'v04-exec@example.invalid'])
  git(root, ['config', 'user.name', 'V04 Exec Test'])
  git(root, ['config', 'core.autocrlf', 'false'])

  const defaults: Record<string, string> = {
    'src/alpha/a.ts': 'export const alpha = 1\n',
    'src/beta/b.ts': 'export const beta = 1\n',
    'src/gamma/g.ts': 'export const gamma = 1\n',
    'shared/core.ts': 'export const core = 1\n',
    'docs/guide.md': '# Guide\n',
    'README.md': '# Readme\n',
    'scripts/check-styles.ts': 'export {}\n',
    'scripts/run-regression-tests.ts': 'export {}\n',
    'scripts/browser-tests.ts': 'export {}\n',
    'tests/alpha.test.ts': "import test from 'node:test'\ntest('alpha', () => {})\n",
    'tests/beta.test.ts': "import test from 'node:test'\ntest('beta', () => {})\n",
    'tests/gamma.test.ts': "import test from 'node:test'\ntest('gamma', () => {})\n",
    'tests/tooling.test.ts': "import test from 'node:test'\ntest('tooling', () => {})\n",
    'tests/browser-test-sample.test.ts': "import test from 'node:test'\ntest('browser tooling', () => {})\n",
    'tests/docs-language.test.ts': "import test from 'node:test'\ntest('docs language', () => {})\n",
    'tests/feature-docs.test.ts': "import test from 'node:test'\ntest('feature docs', () => {})\n",
    'tests/browser/alpha.spec.ts': "import test from 'node:test'\ntest('alpha browser', () => {})\n",
    'tests/browser/beta.spec.ts': "import test from 'node:test'\ntest('beta browser', () => {})\n",
    'tests/browser/language.spec.ts': "import test from 'node:test'\ntest('language', () => {})\n",
    'tests/i18n.test.ts': "import test from 'node:test'\ntest('i18n', () => {})\n",
  }
  if (options.cliFakes) {
    defaults['scripts/check-styles.ts'] = "console.log('fake style ok')\n"
    defaults['scripts/fake-evidence.mjs'] = fakeEvidenceHelperSource()
    defaults['scripts/run-regression-tests.ts'] = [
      "import { resolve } from 'node:path'",
      "import { discoverNode, writeNodeEvidence } from './fake-evidence.mjs'",
      "const args = process.argv.slice(2)",
      "let evidence = null",
      "const targets = []",
      "for (let i = 0; i < args.length; i++) {",
      "  if (args[i] === '--evidence') { evidence = args[++i]; continue }",
      "  targets.push(args[i])",
      "}",
      "if (evidence) {",
      "  const root = process.cwd()",
      "  writeNodeEvidence(root, resolve(evidence), targets.length > 0 ? targets : discoverNode(root))",
      "}",
      "console.log('fake node args ' + args.join(' '))",
      '',
    ].join('\n')
    defaults['scripts/browser-tests.ts'] = [
      "import { resolve } from 'node:path'",
      "import { discoverBrowser, writeBrowserEvidence } from './fake-evidence.mjs'",
      "const args = process.argv.slice(2)",
      "let outDir = null",
      "let runId = null",
      "const selected = []",
      "for (let i = 0; i < args.length; i++) {",
      "  const arg = args[i]",
      "  if (arg === '--out') { outDir = args[++i]; continue }",
      "  if (arg === '--run-id') { runId = args[++i]; continue }",
      "  if (arg === '--file') { selected.push(args[++i]); continue }",
      "  if (arg === '--mode' || arg === '--selection-origin') { i++; continue }",
      "}",
      "if (outDir && runId) {",
      "  const root = process.cwd()",
      "  const files = selected.length > 0 ? selected : discoverBrowser(root)",
      "  writeBrowserEvidence(root, resolve(outDir), runId, selected.length > 0 ? 'local' : 'full', files)",
      "}",
      "console.log('fake browser args ' + args.join(' '))",
      '',
    ].join('\n')
    defaults['node_modules/typescript/bin/tsc'] = 'process.exit(0)\n'
    defaults['node_modules/vite/bin/vite.js'] = [
      "const fs = require('node:fs')",
      "fs.mkdirSync('dist', { recursive: true })",
      "fs.writeFileSync('dist/index.html', 'built')",
      "console.log('fake vite build')",
      '',
    ].join('\n')
  }
  const files = { ...defaults, ...(options.files ?? {}) }
  for (const [path, content] of Object.entries(files)) {
    if (options.omit?.includes(path)) continue
    write(root, path, content)
  }
  write(root, 'scripts/verification-map.json', `${JSON.stringify(options.map ?? baseMap(), null, 2)}\n`)
  if (!options.noCommit) {
    git(root, ['add', '-A'])
    git(root, ['commit', '-qm', 'initial'])
  }
  return {
    root,
    plan: (planOptions = {}) => planVerification({ cwd: root, ...planOptions }),
  }
}

interface RecordedCall {
  spec: CommandSpec
  context: CommandRunContext
}

interface Recorder {
  calls: RecordedCall[]
  hooks: ExecutionHooks
}

function makeRecorder(
  onCommand?: (spec: CommandSpec, context: CommandRunContext, calls: RecordedCall[]) => CommandResult | void,
  cleanup?: ExecutionHooks['cleanup'],
  options: { autoEvidence?: boolean | ((spec: CommandSpec) => boolean) } = {},
): Recorder {
  const calls: RecordedCall[] = []
  return {
    calls,
    hooks: {
      runCommand: (spec, context) => {
        calls.push({ spec, context })
        const result = onCommand?.(spec, context, calls) ?? { exitCode: 0, durationMs: 1 }
        const autoEvidence = typeof options.autoEvidence === 'function'
          ? options.autoEvidence(spec)
          : options.autoEvidence !== false
        if (autoEvidence && result.error == null && (result.exitCode ?? 0) === 0) {
          if (spec.phase === 'node') {
            const evidenceFile = argValue(spec.args, '--evidence')
            if (evidenceFile && !existsSync(evidenceFile)) {
              writeNodeEvidenceFile(context.root, evidenceFile, nodeEvidenceFilesFromSpec(spec, context))
            }
          } else if (spec.phase === 'browser') {
            const out = argValue(spec.args, '--out')
            if (out && !existsSync(join(out, 'manifest.json'))) {
              writeBrowserEvidenceFromSpec(spec, context)
            }
          }
        }
        return result
      },
      cleanup,
      now: (() => {
        let value = 1000
        return () => {
          value += 10
          return value
        }
      })(),
    },
  }
}

function readReport(report: ExecutionReport): ExecutionReport {
  return JSON.parse(readFileSync(join(report.reportDir, 'report.json'), 'utf8')) as ExecutionReport
}

function commandCalls(calls: RecordedCall[], phase: CommandSpec['phase']): RecordedCall[] {
  return calls.filter(call => call.spec.phase === phase)
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

test('clean tree reports no changes and exits 0 without build, tests, or identity work', (t) => {
  const repo = makeRepo(t)
  const plan = repo.plan()
  assert.equal(plan.clean, true)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'no_changes')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.success, true)
  assert.equal(report.scope, 'no_changes')
  assert.equal(report.commands.length, 0)
  assert.equal(recorder.calls.length, 0)
  assert.equal(report.identity.initial, null)
  assert.equal(report.browserRunDir, null)
  assert.ok(report.remainingFormal.includes('full node regression (pnpm test)'))
  assert.ok(report.remainingFormal.includes('full browser acceptance (pnpm test:browser:serial)'))
  for (const file of Object.values(report.reportFiles)) assert.ok(existsSync(file), `missing ${file}`)
  assert.equal(readReport(report).status, 'no_changes')
})

test('docs-only change runs only documentation node tests and no build', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'docs/guide.md', '# Updated guide\n')
  const plan = repo.plan()
  assert.deepEqual(plan.checks, ['docs'])
  assert.equal(plan.docsOnly, true)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'docs_only_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.scope, 'docs_only')
  assert.equal(commandCalls(recorder.calls, 'build').length, 0)
  assert.equal(commandCalls(recorder.calls, 'browser').length, 0)
  const node = commandCalls(recorder.calls, 'node')
  assert.equal(node.length, 1)
  assert.deepEqual(nodeTargetArgs(node[0].spec), [
    'tests/docs-language.test.ts',
    'tests/feature-docs.test.ts',
  ])
  assert.ok(node[0].spec.args.includes('--evidence'))
  assert.equal(report.formalComplete, false)
  assert.ok(report.remainingFormal.includes('full node regression (pnpm test)'))
  assert.ok(report.remainingFormal.includes('full browser acceptance (pnpm test:browser:serial)'))
  const reports = report.planVsExecuted.executed
  assert.deepEqual(reports.nodeTests, ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'])
  assert.equal(reports.browserMode, 'none')
})

test('local affected run builds once, runs style, validated node files, and serial affected browser files', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  assert.equal(plan.fullFallback, false)
  const recorder = makeRecorder((spec, context) => {
    if (spec.phase === 'build' && spec.id === 'build-bundle') {
      mkdirSync(join(context.root, 'dist'), { recursive: true })
      writeFileSync(join(context.root, 'dist', 'index.html'), 'built', 'utf8')
    }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.success, true)
  assert.equal(report.formalComplete, false)

  const build = commandCalls(recorder.calls, 'build')
  assert.equal(build.length, 2, 'build runs typecheck and bundle exactly once each')
  assert.deepEqual(build.map(call => call.spec.id), ['build-typecheck', 'build-bundle'])
  const style = commandCalls(recorder.calls, 'style')
  assert.equal(style.length, 1)
  assert.deepEqual(style[0].spec.args, ['scripts/check-styles.ts'])
  const node = commandCalls(recorder.calls, 'node')
  assert.equal(node.length, 1)
  assert.deepEqual(nodeTargetArgs(node[0].spec), [
    'tests/alpha.test.ts',
    'tests/beta.test.ts',
    'tests/i18n.test.ts',
  ])
  assert.ok(node[0].spec.args.includes('--evidence'))
  const browser = commandCalls(recorder.calls, 'browser')
  assert.equal(browser.length, 1)
  const browserArgs = browser[0].spec.args
  assert.equal(browserArgs[0], 'scripts/browser-tests.ts')
  assert.deepEqual(browserArgs.slice(1, 5), ['--mode', 'serial', '--selection-origin', 'affected'])
  const fileFlags = browserArgs.flatMap((value, index) => value === '--file' ? [browserArgs[index + 1]] : [])
  assert.deepEqual(fileFlags, [
    'tests/browser/alpha.spec.ts',
    'tests/browser/beta.spec.ts',
    'tests/browser/language.spec.ts',
  ])
  assert.ok(browserArgs.includes('--out'))
  assert.ok(!browserArgs.some(value => value.includes('shard') || value.includes('parallel')))
  assert.deepEqual(report.planVsExecuted.addedByChecks.nodeTests, [])
  assert.deepEqual(report.planVsExecuted.addedByChecks.browserTests, [])
  assert.ok(browserArgs.includes('--run-id'))
  assert.ok(report.evidence.node.valid)
  assert.ok(report.evidence.browser.valid)
  assert.equal(report.evidence.browser.selectedStrict, true)

  // Execution order: build before style, style before node, node before browser.
  const phases = recorder.calls.map(call => call.spec.phase)
  assert.ok(phases.indexOf('build') < phases.indexOf('style'))
  assert.ok(phases.lastIndexOf('build') < phases.indexOf('style'))
  assert.ok(phases.indexOf('style') < phases.indexOf('node'))
  assert.ok(phases.indexOf('node') < phases.indexOf('browser'))

  const persisted = readReport(report)
  assert.equal(persisted.status, 'local_pass')
  assert.equal(persisted.commands.length, 5)
  for (const command of report.commands) {
    assert.ok(existsSync(join(report.reportDir, command.logFile)))
    assert.ok(existsSync(join(report.reportDir, command.stderrLogFile)))
  }
  assert.ok(report.remainingFormal.includes('full node regression (pnpm test)'))
  assert.ok(report.remainingFormal.includes('full browser acceptance (pnpm test:browser:serial)'))
})

test('full fallback invokes full node wrapper without targets and full serial browser entry without files', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  const plan = repo.plan()
  assert.equal(plan.fullFallback, true)
  const recorder = makeRecorder((spec, context) => {
    if (spec.phase === 'build' && spec.id === 'build-bundle') {
      mkdirSync(join(context.root, 'dist'), { recursive: true })
      writeFileSync(join(context.root, 'dist', 'index.html'), 'built', 'utf8')
    }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'full_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.formalComplete, true)
  assert.deepEqual(report.remainingFormal, [])
  const node = commandCalls(recorder.calls, 'node')
  assert.equal(node.length, 1)
  assert.deepEqual(nodeTargetArgs(node[0].spec), [], 'no target arguments')
  assert.ok(node[0].spec.args.includes('--evidence'))
  const browser = commandCalls(recorder.calls, 'browser')
  assert.equal(browser.length, 1)
  const browserArgs = browser[0].spec.args
  assert.equal(browserArgs[0], 'scripts/browser-tests.ts')
  assert.deepEqual(browserArgs.slice(1, 5), ['--mode', 'serial', '--run-id', report.evidence.browser.expectedRunId])
  assert.equal(browserArgs[5], '--out')
  assert.equal(browserArgs[6], report.browserRunDir)
  assert.ok(!browserArgs.includes('--file'))
  assert.ok(!browserArgs.some(value => value.includes('shard') || value.includes('parallel')))
  assert.equal(report.planVsExecuted.executed.nodeMode, 'full')
  assert.equal(report.planVsExecuted.executed.browserMode, 'full')
  assert.equal(report.evidence.browser.formal, true)
  assert.deepEqual(report.plan.nodeTests, report.planVsExecuted.executed.nodeTests)
})

test('--no-browser that omits required browser checks is incomplete and exits 5', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan({ noBrowser: true })
  assert.equal(plan.noBrowser, true)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.success, false)
  assert.equal(report.incomplete, true)
  assert.equal(report.formalComplete, false)
  assert.ok(report.incompleteReasons.some(reason => reason.includes('--no-browser') && reason.includes('omitted')))
  assert.equal(commandCalls(recorder.calls, 'browser').length, 0)
  assert.equal(report.browserRunDir, null)
  assert.equal(report.planVsExecuted.executed.browserMode, 'skipped_no_browser')
  assert.ok(report.remainingFormal.includes('full browser acceptance (pnpm test:browser:serial)'))
  assert.ok(report.remainingFormal.includes('full node regression (pnpm test)'))
  assert.ok(report.skippedScope.some(item => item.includes('tests/browser/alpha.spec.ts')))
  assert.ok(report.omittedBrowser.files.includes('tests/browser/alpha.spec.ts'))
  assert.ok(report.omittedBrowser.files.includes('tests/browser/language.spec.ts'))
  assert.ok(report.omittedBrowser.remainingCommands.length > 0)
  assert.ok(report.planVsExecuted.notRun.some(item => item.id === 'browser:tests/browser/alpha.spec.ts'))
})

test('--no-browser without any browser requirement still exits 0', (t) => {
  const map = baseMap()
  map.modules[0].browserTests = []
  map.modules[0].nodeTests = []
  map.modules[0].related = []
  map.modules[0].checks = ['style']
  map.modules[1].nodeTests = ['tests/alpha.test.ts', 'tests/beta.test.ts']
  map.modules[1].browserTests = ['tests/browser/alpha.spec.ts', 'tests/browser/beta.spec.ts']
  map.modules[1].checks = []
  map.modules[2].checks = []
  const repo = makeRepo(t, { map })
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan({ noBrowser: true })
  assert.equal(plan.noBrowser, true)
  assert.equal(plan.fullFallback, false)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.success, true)
  assert.equal(report.incomplete, false)
  assert.equal(report.omittedBrowser.files.length, 0)
  assert.equal(commandCalls(recorder.calls, 'browser').length, 0)
})

test('build failure stops later checks and tests and exits 3', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  const recorder = makeRecorder((spec) => {
    if (spec.phase === 'build' && spec.id === 'build-typecheck') return { exitCode: 1, durationMs: 2 }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'build_failed')
  assert.equal(report.exitCode, EXIT_CODES.INFRA)
  assert.equal(report.success, false)
  assert.equal(report.failure.buildFailed, true)
  assert.equal(commandCalls(recorder.calls, 'build').length, 1, 'bundle is not run after typecheck failure')
  assert.equal(commandCalls(recorder.calls, 'style').length, 0)
  assert.equal(commandCalls(recorder.calls, 'node').length, 0)
  assert.equal(commandCalls(recorder.calls, 'browser').length, 0)
  assert.equal(report.checks.find(check => check.id === 'build')?.status, 'failed')
  assert.ok(report.checks.find(check => check.id === 'style')?.status === 'not_run')
  assert.ok(report.planVsExecuted.notRun.some(item => item.id === 'check:style' && /build failed/.test(item.reason)))
})

test('node test failure propagates with exit 1 and failed command details', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  const recorder = makeRecorder((spec) => {
    if (spec.phase === 'node') return { exitCode: 1, durationMs: 3 }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'test_failed')
  assert.equal(report.exitCode, EXIT_CODES.TEST_FAILURE)
  assert.equal(report.success, false)
  assert.equal(report.failure.testFailed, true)
  const node = report.commands.find(command => command.phase === 'node')
  assert.equal(node?.status, 'failed')
  assert.equal(node?.exitCode, 1)
  assert.ok(report.checks.some(check => check.id === 'i18n' && check.status === 'failed'))
})

test('style check failure propagates with exit 1', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  const recorder = makeRecorder((spec) => {
    if (spec.phase === 'style') return { exitCode: 2, durationMs: 1 }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'check_failed')
  assert.equal(report.exitCode, EXIT_CODES.TEST_FAILURE)
  assert.equal(report.failure.checkFailed, true)
  assert.equal(report.checks.find(check => check.id === 'style')?.status, 'failed')
})

test('browser test failure propagates with exit 1 and preserves failed command', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  const recorder = makeRecorder((spec) => {
    if (spec.phase === 'browser') return { exitCode: 1, durationMs: 4 }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'test_failed')
  assert.equal(report.exitCode, EXIT_CODES.TEST_FAILURE)
  assert.equal(report.failure.testFailed, true)
  const browser = report.commands.find(command => command.phase === 'browser')
  assert.equal(browser?.status, 'failed')
  assert.equal(browser?.exitCode, 1)
})

test('empty local selection never calls the node wrapper with an empty target list or the browser runner without files', (t) => {
  const map = baseMap()
  map.modules[0].nodeTests = []
  map.modules[0].browserTests = []
  map.modules[0].related = []
  map.modules[0].checks = ['style']
  map.modules[1].nodeTests = ['tests/alpha.test.ts', 'tests/beta.test.ts']
  map.modules[1].browserTests = ['tests/browser/alpha.spec.ts', 'tests/browser/beta.spec.ts']
  map.modules[1].checks = []
  map.modules[2].checks = []
  const repo = makeRepo(t, { map })
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  assert.deepEqual(plan.checks, ['style'])
  assert.deepEqual(plan.nodeTests, [])
  assert.deepEqual(plan.browserTests, [])
  assert.equal(plan.fullFallback, false)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(commandCalls(recorder.calls, 'node').length, 0)
  assert.equal(commandCalls(recorder.calls, 'browser').length, 0)
  assert.equal(commandCalls(recorder.calls, 'style').length, 1)
  assert.equal(report.planVsExecuted.executed.nodeMode, 'none')
  assert.equal(report.planVsExecuted.executed.browserMode, 'none')
})

test('input changes during execution mark the report STALE and exit 4 without success', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  let mutated = false
  const recorder = makeRecorder((spec, context) => {
    if (spec.phase === 'style' && !mutated) {
      mutated = true
      writeFileSync(join(context.root, 'src', 'beta', 'b.ts'), 'export const beta = 99\n', 'utf8')
    }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'stale')
  assert.equal(report.exitCode, EXIT_CODES.STALE)
  assert.equal(report.success, false)
  assert.equal(report.failure.stale, true)
  assert.ok(report.identity.staleDetails.some(detail => detail.field === 'input:modified' && detail.message.includes('src/beta/b.ts')), JSON.stringify(report.identity.staleDetails))
  assert.ok(report.failure.staleReasons.some(reason => /Input modified during execution: src\/beta\/b\.ts/.test(reason)))
  const persisted = readReport(report)
  assert.equal(persisted.status, 'stale')
  assert.equal(persisted.success, false)
})

test('dist changed by build is allowed, dist replaced after build is stale', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  write(repo.root, 'dist/index.html', 'old\n')
  git(repo.root, ['add', 'dist/index.html'])
  git(repo.root, ['commit', '-qm', 'old dist'])
  const plan = repo.plan()

  // Build replaces dist and nothing else changes it.
  const accepted = makeRecorder((spec, context) => {
    if (spec.phase === 'build' && spec.id === 'build-bundle') {
      writeFileSync(join(context.root, 'dist', 'index.html'), 'built\n', 'utf8')
    }
  })
  const acceptedReport = executeVerification(plan, { cwd: repo.root, hooks: accepted.hooks })
  assert.equal(acceptedReport.status, 'local_pass')
  assert.equal(acceptedReport.exitCode, EXIT_CODES.OK)
  assert.equal(acceptedReport.failure.stale, false)

  // Reset changed file and run again with a browser step replacing dist after the build.
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 3\n')
  const plan2 = repo.plan()
  const stale = makeRecorder((spec, context) => {
    if (spec.phase === 'build' && spec.id === 'build-bundle') {
      writeFileSync(join(context.root, 'dist', 'index.html'), 'built\n', 'utf8')
    }
    if (spec.phase === 'browser') {
      writeFileSync(join(context.root, 'dist', 'index.html'), 'replaced\n', 'utf8')
    }
  })
  const staleReport = executeVerification(plan2, { cwd: repo.root, hooks: stale.hooks })
  assert.equal(staleReport.status, 'stale')
  assert.equal(staleReport.exitCode, EXIT_CODES.STALE)
  assert.equal(staleReport.success, false)
  assert.ok(staleReport.identity.staleDetails.some(detail => detail.field === 'dist'))
})

test('missing planned documentation check exits 5 and never silently passes with an empty wrapper call', (t) => {
  const map = baseMap()
  map.tooling = map.tooling.filter(entry => entry.pattern !== 'docs/**')
  const repo = makeRepo(t, {
    map,
    omit: ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'],
  })
  write(repo.root, 'docs/guide.md', '# Updated guide\n')
  const plan = repo.plan()
  assert.deepEqual(plan.checks, ['docs'])
  assert.equal(plan.docsOnly, true)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.success, false)
  assert.equal(report.incomplete, true)
  assert.equal(recorder.calls.length, 0)
  assert.ok(report.incompleteChecks.some(item => item.check === 'docs'))
  assert.equal(report.checks.find(check => check.id === 'docs')?.status, 'incomplete')
})

test('report directory validation rejects non-empty, file, protected, and root paths before spawning', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  const recorder = makeRecorder()

  const nonEmpty = join(repo.root, 'existing-report')
  mkdirSync(nonEmpty, { recursive: true })
  const sentinel = join(nonEmpty, 'sentinel.txt')
  writeFileSync(sentinel, 'keep', 'utf8')
  assert.throws(
    () => executeVerification(plan, { cwd: repo.root, out: nonEmpty, hooks: recorder.hooks }),
    (error: unknown) => error instanceof ExecuteError && error.code === 'INVALID_OUT' && error.exitCode === EXIT_CODES.USAGE,
  )
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep')

  const fileOut = join(repo.root, 'a-file')
  writeFileSync(fileOut, 'file', 'utf8')
  assert.throws(
    () => executeVerification(plan, { cwd: repo.root, out: fileOut, hooks: recorder.hooks }),
    (error: unknown) => error instanceof ExecuteError && error.code === 'INVALID_OUT',
  )

  assert.throws(
    () => executeVerification(plan, { cwd: repo.root, out: join(repo.root, 'scripts', 'report'), hooks: recorder.hooks }),
    (error: unknown) => error instanceof ExecuteError && error.code === 'INVALID_OUT',
  )
  assert.throws(
    () => executeVerification(plan, { cwd: repo.root, out: repo.root, hooks: recorder.hooks }),
    (error: unknown) => error instanceof ExecuteError && error.code === 'INVALID_OUT',
  )
  assert.equal(recorder.calls.length, 0)
})

test('report directory is fresh, immutable, and tool-generated reports outside input dirs do not trigger stale', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const out = join(repo.root, 'out-report')
  const recorder = makeRecorder()
  const report = executeVerification(repo.plan(), { cwd: repo.root, out, hooks: recorder.hooks })
  assert.equal(report.reportDir, out)
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.failure.stale, false)
  const planPath = join(out, 'plan.txt')
  const jsonPath = join(out, 'report.json')
  const textPath = join(out, 'report.txt')
  const hashes = [sha256File(planPath), sha256File(jsonPath), sha256File(textPath)]
  assert.ok(existsSync(join(out, 'logs')))

  const secondRecorder = makeRecorder()
  assert.throws(
    () => executeVerification(repo.plan(), { cwd: repo.root, out, hooks: secondRecorder.hooks }),
    (error: unknown) => error instanceof ExecuteError && error.code === 'INVALID_OUT',
  )
  assert.equal(secondRecorder.calls.length, 0, 'rejected before spawning')
  assert.deepEqual([sha256File(planPath), sha256File(jsonPath), sha256File(textPath)], hashes)
})

test('cleanup failure is reported and exits 3 while preserving the report', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const recorder = makeRecorder(undefined, () => {
    throw new Error('cleanup boom')
  })
  const report = executeVerification(repo.plan(), { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'cleanup_failed')
  assert.equal(report.exitCode, EXIT_CODES.INFRA)
  assert.equal(report.success, false)
  assert.equal(report.failure.cleanupFailed, true)
  assert.equal(report.cleanup?.error, 'cleanup boom')
  assert.ok(existsSync(join(report.reportDir, 'report.json')))
  assert.equal(readReport(report).status, 'cleanup_failed')
})

test('executeCli returns JSON report output and text output with plan first', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan()
  const jsonRecorder = makeRecorder()
  const jsonResult = executeCli(plan, {
    cwd: repo.root,
    hooks: jsonRecorder.hooks,
    json: true,
    planText: 'PLAN TEXT\n',
  })
  assert.equal(jsonResult.exitCode, EXIT_CODES.OK)
  assert.equal(jsonResult.stderr, '')
  const parsed = JSON.parse(jsonResult.stdout) as ExecutionReport
  assert.equal(parsed.kind, 'verification-execution')
  assert.equal(parsed.status, 'local_pass')
  assert.equal(parsed.plan.schemaVersion, 1)

  const textRecorder = makeRecorder()
  const textResult = executeCli(plan, {
    cwd: repo.root,
    hooks: textRecorder.hooks,
    planText: 'PLAN TEXT\n',
  })
  assert.equal(textResult.exitCode, EXIT_CODES.OK)
  assert.ok(textResult.stdout.startsWith('PLAN TEXT\n'))
  assert.match(textResult.stdout, /Verification execution/)
})

test('CLI --execute prints the plan, runs fake scripts with argv arrays, and writes a fresh report', (t) => {
  const repo = makeRepo(t, { cliFakes: true })
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const out = join(repo.root, 'cli-report')
  const result = spawnSync(process.execPath, [repoScript, '--execute', '--out', out], {
    cwd: repo.root,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /Verification plan \(schemaVersion 1\)/)
  assert.match(result.stdout, /Verification execution \(schemaVersion 1\)/)
  const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')) as ExecutionReport
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, 0)
  assert.equal(report.planVsExecuted.executed.nodeMode, 'local')
  assert.equal(report.planVsExecuted.executed.browserMode, 'local')
  const browserLog = readFileSync(join(out, 'logs', 'browser-tests.log'), 'utf8')
  assert.match(browserLog, /fake browser args --mode serial --selection-origin affected/)
  assert.ok(existsSync(join(out, 'browser-run', 'manifest.json')))
  assert.ok(existsSync(join(out, 'node-evidence.jsonl')))
  assert.ok(existsSync(join(out, 'plan.txt')))
  assert.ok(existsSync(join(out, 'report.txt')))
  assert.ok(!result.stdout.includes('Warning: verify-change'))

  const reuse = spawnSync(process.execPath, [repoScript, '--execute', '--out', out], {
    cwd: repo.root,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(reuse.status, 2)
  assert.match(reuse.stderr, /INVALID_OUT/)
})

test('browser evidence faults fail even when the browser command exits 0', (t) => {
  interface Context { root: string; out: string; runId: string; files: string[] }
  const cases: Array<[string, (context: Context) => void, RegExp]> = [
    ['missing manifest', context => {
      writeBrowserEvidenceFixture(context.root, context.out, { runId: context.runId, mode: 'local', files: context.files, omitManifest: true })
    }, /manifest/i],
    ['empty manifest', context => {
      writeBrowserEvidenceFixture(context.root, context.out, { runId: context.runId, mode: 'local', files: context.files, manifestContent: '' })
    }, /manifest/i],
    ['corrupt manifest', context => {
      writeBrowserEvidenceFixture(context.root, context.out, { runId: context.runId, mode: 'local', files: context.files, manifestContent: '{not-json' })
    }, /manifest/i],
    ['wrong runId', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateManifest: manifest => ({ ...manifest, runId: 'other-run-id' }),
      })
    }, /runId/i],
    ['wrong input digest', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateManifest: manifest => ({
          ...manifest,
          environment: { ...(manifest.environment as Record<string, unknown>), sourceInputs: { digest: 'bad-input-digest' } },
        }),
      })
    }, /input digest/i],
    ['wrong dist identity', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateManifest: manifest => ({
          ...manifest,
          environment: {
            ...(manifest.environment as Record<string, unknown>),
            dist: { sha256: 'bad-dist', fileCount: 1, bytes: 1 },
          },
        }),
      })
    }, /dist/i],
    ['partial files', context => {
      writeBrowserEvidenceFixture(context.root, context.out, { runId: context.runId, mode: 'local', files: [context.files[0]] })
    }, /planned file|file count|missing/i],
    ['missing report completion event', context => {
      const lastFile = context.files[context.files.length - 1]
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateRecords: records => records.filter(record => !(record.type === 'file_complete' && record.file === lastFile)),
      })
    }, /file|completion/i],
    ['duplicate case record', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateRecords: records => {
          const firstCase = records.find(record => record.type === 'case')
          return firstCase ? [...records, firstCase] : records
        },
      })
    }, /duplicate|after run_complete|case/i],
    ['crash without run summary', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateRecords: records => records.filter(record => record.type !== 'run_complete' && record.type !== 'run_summary'),
      })
    }, /run_complete|incomplete|summary/i],
    ['skipped case with exit 0', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateRecords: records => records.map(record => record.type === 'case' ? { ...record, outcome: 'skip' } : record),
      })
    }, /skipped|skip|case/i],
    ['failed case with exit 0', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateRecords: records => records.map(record => record.type === 'case' ? { ...record, outcome: 'fail' } : record),
      })
    }, /failed|fail|case/i],
    ['selected run posing as formal', context => {
      writeBrowserEvidenceFixture(context.root, context.out, {
        runId: context.runId, mode: 'local', files: context.files,
        mutateManifest: manifest => ({
          ...manifest,
          acceptance: {
            mode: 'formal', qualification: 'formal', strict: true, formalEquivalence: true,
            qualified: true, baselineComparison: false, note: 'forged formal', baseline: null, warnings: [],
          },
          selection: { ...(manifest.selection as Record<string, unknown>), source: 'full' },
        }),
      })
    }, /selection\.source|selected-strict|qualification/i],
  ]
  for (const [name, writeFault, pattern] of cases) {
    const repo = makeRepo(t)
    write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
    const plan = repo.plan()
    const recorder = makeRecorder((spec, context) => {
      if (spec.phase !== 'browser') return
      const out = argValue(spec.args, '--out')!
      const runId = argValue(spec.args, '--run-id')!
      const files = fileFlags(spec.args).sort()
      writeFault({ root: context.root, out, runId, files })
    }, undefined, { autoEvidence: spec => spec.phase !== 'browser' })
    const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
    assert.equal(report.status, 'test_failed', name)
    assert.equal(report.exitCode, EXIT_CODES.TEST_FAILURE, name)
    assert.equal(report.success, false, name)
    assert.equal(report.formalComplete, false, name)
    assert.equal(report.evidence.browser.valid, false, name)
    assert.ok(report.evidence.browser.errors.some(error => pattern.test(error)), `${name}: ${JSON.stringify(report.evidence.browser.errors)}`)
    const persisted = readReport(report)
    assert.equal(persisted.exitCode, EXIT_CODES.TEST_FAILURE, name)
    assert.equal(persisted.evidence.browser.valid, false, name)
  }
})

test('node evidence faults fail even when the node command exits 0', (t) => {
  interface Context { root: string; evidenceFile: string; files: string[] }
  const cases: Array<[string, (context: Context) => void, RegExp]> = [
    ['missing evidence', () => {}, /does not exist|missing/i],
    ['empty evidence', context => { writeFileSync(context.evidenceFile, '', 'utf8') }, /empty/i],
    ['corrupt evidence', context => { writeFileSync(context.evidenceFile, '{not-json\n', 'utf8') }, /parse|corrupt|malformed|line/i],
    ['skipped case', context => {
      writeNodeEvidenceFile(context.root, context.evidenceFile, context.files, {
        mutateRecords: records => records.map(record => record.type === 'case' ? { ...record, outcome: 'skip' } : record),
      })
    }, /skip/i],
    ['failed case', context => {
      writeNodeEvidenceFile(context.root, context.evidenceFile, context.files, {
        mutateRecords: records => records.map(record => record.type === 'case' ? { ...record, outcome: 'fail' } : record),
      })
    }, /fail/i],
    ['crash without summary', context => {
      writeNodeEvidenceFile(context.root, context.evidenceFile, context.files, {
        mutateRecords: records => records.filter(record => record.type !== 'run_complete' && record.type !== 'wrapper_complete'),
      })
    }, /run_complete|truncated|cleanup|incomplete/i],
    ['missing expected file', context => {
      writeNodeEvidenceFile(context.root, context.evidenceFile, context.files.slice(0, -1))
    }, /missing|expected/i],
    ['duplicate case', context => {
      writeNodeEvidenceFile(context.root, context.evidenceFile, context.files, {
        mutateRecords: records => {
          const firstCase = records.find(record => record.type === 'case')
          return firstCase ? [...records, firstCase] : records
        },
      })
    }, /duplicate|after run_complete/i],
  ]
  for (const [name, writeFault, pattern] of cases) {
    const repo = makeRepo(t)
    write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
    const plan = repo.plan()
    const recorder = makeRecorder((spec, context) => {
      if (spec.phase !== 'node') return
      const evidenceFile = argValue(spec.args, '--evidence')!
      const files = nodeTargetArgs(spec)
      writeFault({ root: context.root, evidenceFile, files })
    }, undefined, { autoEvidence: spec => spec.phase !== 'node' })
    const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
    assert.equal(report.status, 'test_failed', name)
    assert.equal(report.exitCode, EXIT_CODES.TEST_FAILURE, name)
    assert.equal(report.success, false, name)
    assert.equal(report.formalComplete, false, name)
    assert.equal(report.evidence.node.valid, false, name)
    assert.ok(report.evidence.node.errors.some(error => pattern.test(error)), `${name}: ${JSON.stringify(report.evidence.node.errors)}`)
  }
})

test('docs-only mutation during execution is stale and exits 4', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'docs/guide.md', '# Updated guide\n')
  const plan = repo.plan()
  assert.equal(plan.docsOnly, true)
  let mutated = false
  const recorder = makeRecorder((spec, context) => {
    if (spec.phase === 'node' && !mutated) {
      mutated = true
      writeFileSync(join(context.root, 'docs', 'guide.md'), '# Mutated during run\n', 'utf8')
    }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'stale')
  assert.equal(report.exitCode, EXIT_CODES.STALE)
  assert.ok(report.identity.staleDetails.some(detail =>
    detail.field === 'input:modified' && detail.message.includes('docs/guide.md')), JSON.stringify(report.identity.staleDetails))
})

test('map, config, and added/deleted test changes during execution are stale with changed paths', (t) => {
  const mutations: Array<[string, string, (root: string) => void]> = [
    ['map', 'scripts/verification-map.json', root => {
      writeFileSync(join(root, 'scripts', 'verification-map.json'), `${readFileSync(join(root, 'scripts', 'verification-map.json'), 'utf8')}\n`, 'utf8')
    }],
    ['config', 'vite.config.ts', root => {
      writeFileSync(join(root, 'vite.config.ts'), 'export default { changed: true }\n', 'utf8')
    }],
    ['added test', 'tests/new-during-run.test.ts', root => {
      writeFileSync(join(root, 'tests', 'new-during-run.test.ts'), "import test from 'node:test'\ntest('new', () => {})\n", 'utf8')
    }],
    ['deleted test', 'tests/gamma.test.ts', root => {
      rmSync(join(root, 'tests', 'gamma.test.ts'))
    }],
  ]
  for (const [label, path, mutate] of mutations) {
    const repo = makeRepo(t, label === 'config' ? { files: { 'vite.config.ts': 'export default {}\n' } } : {})
    write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
    const plan = repo.plan()
    let mutated = false
    const recorder = makeRecorder((spec, context) => {
      if (spec.phase === 'node' && !mutated) {
        mutated = true
        mutate(context.root)
      }
    })
    const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
    assert.equal(report.exitCode, EXIT_CODES.STALE, `${label}: ${JSON.stringify(report.identity.staleDetails)}`)
    assert.equal(report.status, 'stale', label)
    assert.ok(report.identity.staleDetails.some(detail => detail.message.includes(path)),
      `${label}: ${JSON.stringify(report.identity.staleDetails)}`)
  }
})

test('unreadable input entries fail the run instead of being skipped', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const link = join(repo.root, 'docs', 'unreadable-link.md')
  try {
    symlinkSync(join(repo.root, 'missing-target.md'), link, 'file')
  } catch {
    try {
      symlinkSync(join(repo.root, 'src'), join(repo.root, 'docs', 'unreadable-link'), 'junction')
    } catch {
      t.skip('symbolic links are not available for this test environment')
      return
    }
  }
  const plan = repo.plan()
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.exitCode, EXIT_CODES.STALE)
  assert.equal(report.status, 'stale')
  assert.ok(report.identity.staleDetails.some(detail => detail.field === 'input:unreadable' && detail.message.includes('docs/unreadable-link')))
  assert.equal(commandCalls(recorder.calls, 'node').length, 0)
})

test('report directory inside docs is excluded precisely without hiding docs input changes', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const out = join(repo.root, 'docs', 'verify-report')
  const recorder = makeRecorder()
  const report = executeVerification(repo.plan(), { cwd: repo.root, out, hooks: recorder.hooks })
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.failure.stale, false)

  const repo2 = makeRepo(t)
  write(repo2.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const out2 = join(repo2.root, 'docs', 'verify-report')
  let mutated = false
  const recorder2 = makeRecorder((spec, context) => {
    if (spec.phase === 'node' && !mutated) {
      mutated = true
      writeFileSync(join(context.root, 'docs', 'guide.md'), '# Changed outside report dir\n', 'utf8')
    }
  })
  const stale = executeVerification(repo2.plan(), { cwd: repo2.root, out: out2, hooks: recorder2.hooks })
  assert.equal(stale.exitCode, EXIT_CODES.STALE)
  assert.ok(stale.identity.staleDetails.some(detail => detail.message.includes('docs/guide.md')))
})

test('plan binding rejects a plan made stale between planning and the first executor snapshot', (t) => {
  interface BindingCase {
    name: string
    prepare?: (root: string) => void
    planOptions?: Parameters<typeof planVerification>[0]
    mutate: (root: string) => void
    expectedPathIncludes: string[]
  }
  const cases: BindingCase[] = [
    {
      name: 'docs-only plan becomes a public core change',
      prepare: root => write(root, 'docs/guide.md', '# Updated guide\n'),
      mutate: root => write(root, 'shared/core.ts', 'export const core = 2\n'),
      expectedPathIncludes: ['shared/core.ts'],
    },
    {
      name: 'module selection becomes another module selection',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => write(root, 'src/gamma/g.ts', 'export const gamma = 2\n'),
      expectedPathIncludes: ['src/gamma/g.ts', 'gamma'],
    },
    {
      name: 'a selected related module file changes content before execution',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => write(root, 'src/beta/b.ts', 'export const beta = 2\n'),
      expectedPathIncludes: ['src/beta/b.ts'],
    },
    {
      name: 'verification map changes after planning',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => {
        const mapPath = join(root, 'scripts', 'verification-map.json')
        writeFileSync(mapPath, `${readFileSync(mapPath, 'utf8')}\n`, 'utf8')
      },
      expectedPathIncludes: ['scripts/verification-map.json'],
    },
    {
      name: 'helper script changes after planning',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => write(root, 'scripts/check-styles.ts', 'export const changed = true\n'),
      expectedPathIncludes: ['scripts/check-styles.ts'],
    },
    {
      name: 'a new test is added after planning',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => write(root, 'tests/late-added.test.ts', "import test from 'node:test'\ntest('late', () => {})\n"),
      expectedPathIncludes: ['tests/late-added.test.ts'],
    },
    {
      name: 'a planned test is deleted after planning',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => rmSync(join(root, 'tests', 'alpha.test.ts')),
      expectedPathIncludes: ['tests/alpha.test.ts'],
    },
    {
      name: 'a mapped test is renamed after planning',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      mutate: root => git(root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts']),
      expectedPathIncludes: ['tests/alpha-renamed.test.ts', 'tests/alpha.test.ts'],
    },
    {
      name: 'a clean plan gains a new working-tree change',
      mutate: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      expectedPathIncludes: ['src/alpha/a.ts'],
    },
    {
      name: 'an untracked change is staged after planning',
      prepare: root => write(root, 'src/alpha/late.ts', 'export const late = 1\n'),
      mutate: root => git(root, ['add', 'src/alpha/late.ts']),
      expectedPathIncludes: ['src/alpha/late.ts'],
    },
    {
      name: 'a staged change is unstaged after planning',
      prepare: root => {
        write(root, 'src/alpha/late.ts', 'export const late = 1\n')
        git(root, ['add', 'src/alpha/late.ts'])
      },
      mutate: root => git(root, ['reset', '--', 'src/alpha/late.ts']),
      expectedPathIncludes: ['src/alpha/late.ts'],
    },
    {
      name: 'base mode sees a new change after planning',
      prepare: root => write(root, 'src/alpha/a.ts', 'export const alpha = 2\n'),
      planOptions: { base: 'HEAD' },
      mutate: root => write(root, 'src/beta/b.ts', 'export const beta = 2\n'),
      expectedPathIncludes: ['src/beta/b.ts'],
    },
    {
      name: 'commit mode sees HEAD move after planning',
      prepare: root => {
        write(root, 'src/alpha/a.ts', 'export const alpha = 2\n')
        git(root, ['add', 'src/alpha/a.ts'])
        git(root, ['commit', '-qm', 'alpha change'])
      },
      planOptions: { commit: 'HEAD' },
      mutate: root => {
        write(root, 'src/beta/b.ts', 'export const beta = 2\n')
        git(root, ['add', 'src/beta/b.ts'])
        git(root, ['commit', '-qm', 'beta change'])
      },
      expectedPathIncludes: ['src/beta/b.ts'],
    },
    {
      name: 'range mode sees HEAD move after planning',
      prepare: root => {
        write(root, 'src/alpha/a.ts', 'export const alpha = 2\n')
        git(root, ['add', 'src/alpha/a.ts'])
        git(root, ['commit', '-qm', 'alpha change'])
        write(root, 'src/beta/b.ts', 'export const beta = 2\n')
        git(root, ['add', 'src/beta/b.ts'])
        git(root, ['commit', '-qm', 'beta change'])
      },
      planOptions: { range: 'HEAD~2..HEAD' },
      mutate: root => {
        write(root, 'src/gamma/g.ts', 'export const gamma = 2\n')
        git(root, ['add', 'src/gamma/g.ts'])
        git(root, ['commit', '-qm', 'gamma change'])
      },
      expectedPathIncludes: ['src/gamma/g.ts'],
    },
  ]

  for (const bindingCase of cases) {
    const repo = makeRepo(t)
    bindingCase.prepare?.(repo.root)
    const plan = repo.plan(bindingCase.planOptions ?? {})
    bindingCase.mutate(repo.root)
    const recorder = makeRecorder()
    const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
    assert.equal(report.status, 'stale', bindingCase.name)
    assert.equal(report.exitCode, EXIT_CODES.STALE, bindingCase.name)
    assert.equal(report.success, false, bindingCase.name)
    assert.equal(report.formalComplete, false, bindingCase.name)
    assert.equal(report.failure.stale, true, bindingCase.name)
    assert.equal(recorder.calls.length, 0, `${bindingCase.name}: no commands should start for a stale plan`)
    assert.equal(report.commands.length, 0, bindingCase.name)
    assert.equal(report.identity.initial, null, bindingCase.name)
    assert.equal(report.identity.afterBuild, null, bindingCase.name)
    assert.equal(report.identity.final, null, bindingCase.name)
    assert.equal(report.cleanup?.tempDir, null, bindingCase.name)
    assert.ok(report.identity.staleDetails.length > 0, bindingCase.name)
    assert.ok(report.identity.staleDetails.every(detail => detail.field.startsWith('plan:')), bindingCase.name)
    for (const expected of bindingCase.expectedPathIncludes) {
      assert.ok(
        report.failure.staleReasons.some(reason => reason.includes(expected)),
        `${bindingCase.name}: expected stale reason to mention ${expected}: ${JSON.stringify(report.failure.staleReasons)}`,
      )
    }
    const persisted = readReport(report)
    assert.equal(persisted.status, 'stale', bindingCase.name)
    assert.equal(persisted.exitCode, EXIT_CODES.STALE, bindingCase.name)
    assert.equal(persisted.success, false, bindingCase.name)
    assert.equal(persisted.formalComplete, false, bindingCase.name)
  }
})

test('plan binding supports unborn initial repositories and rejects new files added later', (t) => {
  const repo = makeRepo(t, { noCommit: true })
  git(repo.root, ['add', '-A'])
  const plan = repo.plan()
  assert.equal(plan.mode, 'working-tree')
  assert.equal(plan.clean, false)
  write(repo.root, 'docs/late-added.md', '# Late addition\n')
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.exitCode, EXIT_CODES.STALE)
  assert.equal(report.status, 'stale')
  assert.equal(report.success, false)
  assert.equal(report.formalComplete, false)
  assert.equal(recorder.calls.length, 0)
  assert.ok(report.failure.staleReasons.some(reason => reason.includes('docs/late-added.md')), JSON.stringify(report.failure.staleReasons))
})

test('explicit --file plans keep their stated scope and ignore unrelated workspace changes during binding', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  write(repo.root, 'docs/guide.md', '# Updated guide\n')
  const plan = repo.plan({ files: ['src/alpha/a.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.deepEqual(plan.explicitFiles, ['src/alpha/a.ts'])
  assert.deepEqual(plan.files.map(file => [file.path, file.status]), [['src/alpha/a.ts', 'explicit']])
  // An unrelated change after planning is outside the explicit plan's scope.
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  const recorder = makeRecorder((spec, context) => {
    if (spec.phase === 'build' && spec.id === 'build-bundle') {
      mkdirSync(join(context.root, 'dist'), { recursive: true })
      writeFileSync(join(context.root, 'dist', 'index.html'), 'built', 'utf8')
    }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.success, true)
  assert.equal(report.failure.stale, false)
  assert.ok(recorder.calls.length > 0)
  const node = commandCalls(recorder.calls, 'node')
  assert.equal(node.length, 1)
  assert.ok(!nodeTargetArgs(node[0].spec).includes('tests/docs-language.test.ts'))
  assert.ok(!nodeTargetArgs(node[0].spec).includes('tests/feature-docs.test.ts'))
})

test('unresolved coverage gaps block formal completion and exit 5; resolved dispositions may pass', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  rmSync(join(repo.root, 'tests', 'beta.test.ts'))
  const plan = repo.plan()
  assert.equal(plan.fullFallback, true)
  assert.ok(plan.deletedTests.length > 0)
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.status, 'partial')
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.ok(report.coverageGap.unresolvedReasons.some(reason => reason.includes('tests/beta.test.ts')))

  const resolvedPlan: VerificationPlan = {
    ...plan,
    deletedTests: plan.deletedTests.map(item => ({ ...item, disposition: 'resolved' })) as unknown as VerificationPlan['deletedTests'],
  }
  const recorder2 = makeRecorder()
  const resolved = executeVerification(resolvedPlan, { cwd: repo.root, hooks: recorder2.hooks })
  assert.equal(resolved.exitCode, EXIT_CODES.OK, JSON.stringify(resolved.incompleteReasons))
  assert.equal(resolved.formalComplete, true)
  assert.equal(resolved.status, 'full_pass')
  assert.equal(resolved.coverageGap.unresolved, false)
  assert.ok(resolved.coverageGap.resolvedDeletedTests.length > 0)
})

test('unclassified runnable tests block formal completion and force incomplete exit 5', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  write(repo.root, 'tests/unmapped.test.ts', "import test from 'node:test'\ntest('unmapped', () => {})\n")
  write(repo.root, 'tests/browser/unmapped.spec.ts', "import test from 'node:test'\ntest('unmapped browser', () => {})\n")
  const plan = repo.plan()
  assert.ok(plan.unclassifiedTests.includes('tests/unmapped.test.ts'))
  const recorder = makeRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.ok(report.incompleteReasons.some(reason => reason.includes('tests/unmapped.test.ts')))
})

test('executor never adds i18n, docs, or language browser tests that are not in the plan', (t) => {
  // The shared planner only adds tests that exist in the inventory. When a
  // requested i18n check has no i18n test files, the fresh plan lists the
  // check without those tests; the executor must consume that plan as-is.
  const i18nMap = baseMap()
  i18nMap.modules[0].checks = ['build', 'style']
  i18nMap.modules[1].related = []
  i18nMap.modules[1].checks = ['style', 'i18n']
  i18nMap.modules[2].nodeTests = []
  i18nMap.modules[2].browserTests = []
  i18nMap.modules[2].checks = []
  const i18nRepo = makeRepo(t, {
    map: i18nMap,
    omit: ['tests/i18n.test.ts', 'tests/browser/language.spec.ts'],
  })
  write(i18nRepo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const i18nPlan = i18nRepo.plan()
  assert.ok(i18nPlan.checks.includes('i18n'))
  assert.ok(!i18nPlan.nodeTests.includes('tests/i18n.test.ts'))
  assert.ok(!i18nPlan.browserTests.includes('tests/browser/language.spec.ts'))
  const i18nRecorder = makeRecorder()
  const i18nReport = executeVerification(i18nPlan, { cwd: i18nRepo.root, hooks: i18nRecorder.hooks })
  const node = commandCalls(i18nRecorder.calls, 'node')
  assert.equal(node.length, 1)
  assert.deepEqual(nodeTargetArgs(node[0].spec), [...i18nPlan.nodeTests].sort())
  const browser = commandCalls(i18nRecorder.calls, 'browser')
  assert.equal(browser.length, 1)
  assert.deepEqual(fileFlags(browser[0].spec.args), [...i18nPlan.browserTests].sort())
  assert.deepEqual(i18nReport.planVsExecuted.executed.nodeTests, [...i18nPlan.nodeTests].sort())
  assert.deepEqual(i18nReport.planVsExecuted.executed.browserTests, [...i18nPlan.browserTests].sort())
  assert.ok(!node[0].spec.args.includes('tests/i18n.test.ts'))
  assert.ok(!browser[0].spec.args.includes('tests/browser/language.spec.ts'))
  assert.equal(i18nReport.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(i18nReport.checks.find(check => check.id === 'i18n')?.status, 'incomplete')
  assert.deepEqual(i18nReport.planVsExecuted.addedByChecks.nodeTests, [])
  assert.deepEqual(i18nReport.planVsExecuted.addedByChecks.browserTests, [])

  // Documentation checks with missing documentation tests likewise run nothing
  // and report the check incomplete instead of inventing test targets.
  const docsMap = baseMap()
  docsMap.tooling = docsMap.tooling.filter(entry => entry.pattern !== 'docs/**')
  const docsRepo = makeRepo(t, {
    map: docsMap,
    omit: ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'],
  })
  write(docsRepo.root, 'docs/guide.md', '# Updated guide\n')
  const docsPlan = docsRepo.plan()
  assert.deepEqual(docsPlan.checks, ['docs'])
  assert.equal(docsPlan.docsOnly, true)
  assert.deepEqual(docsPlan.nodeTests, [])
  const docsRecorder = makeRecorder()
  const docsReport = executeVerification(docsPlan, { cwd: docsRepo.root, hooks: docsRecorder.hooks })
  assert.equal(commandCalls(docsRecorder.calls, 'node').length, 0)
  assert.equal(commandCalls(docsRecorder.calls, 'browser').length, 0)
  assert.equal(docsReport.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(docsReport.checks.find(check => check.id === 'docs')?.status, 'incomplete')
  assert.deepEqual(docsReport.planVsExecuted.addedByChecks.nodeTests, [])
  assert.deepEqual(docsReport.planVsExecuted.addedByChecks.browserTests, [])
})

test('executor rejects a plan that runs browser tests without the build check', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const base = repo.plan()
  const invalid: VerificationPlan = { ...base, checks: base.checks.filter(check => check !== 'build') }
  assert.ok(!invalid.checks.includes('build'))
  const recorder = makeRecorder()
  assert.throws(
    () => executeVerification(invalid, { cwd: repo.root, hooks: recorder.hooks }),
    (error: unknown) => error instanceof ExecuteError && error.code === 'INVALID_PLAN' && error.exitCode === EXIT_CODES.USAGE,
  )
  assert.equal(recorder.calls.length, 0)
})

test('node failure and stale inputs take precedence over --no-browser incompleteness', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = repo.plan({ noBrowser: true })
  const failing = makeRecorder((spec) => {
    if (spec.phase === 'node') return { exitCode: 1, durationMs: 1 }
  })
  const failed = executeVerification(plan, { cwd: repo.root, hooks: failing.hooks })
  assert.equal(failed.exitCode, EXIT_CODES.TEST_FAILURE)
  assert.equal(failed.status, 'test_failed')
  assert.equal(failed.incomplete, true)

  const repo2 = makeRepo(t)
  write(repo2.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan2 = repo2.plan({ noBrowser: true })
  let mutated = false
  const staleRecorder = makeRecorder((spec, context) => {
    if (spec.phase === 'style' && !mutated) {
      mutated = true
      writeFileSync(join(context.root, 'docs', 'guide.md'), '# Mutated\n', 'utf8')
    }
  })
  const stale = executeVerification(plan2, { cwd: repo2.root, hooks: staleRecorder.hooks })
  assert.equal(stale.exitCode, EXIT_CODES.STALE)
  assert.equal(stale.status, 'stale')
})

function removeMapTestReference(root: string, testPath: string): void {
  const mapPath = join(root, 'scripts', 'verification-map.json')
  const map = JSON.parse(readFileSync(mapPath, 'utf8')) as VerificationMap
  for (const module of map.modules) {
    module.nodeTests = module.nodeTests.filter(test => test !== testPath)
    module.browserTests = module.browserTests.filter(test => test !== testPath)
  }
  for (const entry of map.tooling) {
    entry.tests = entry.tests.filter(test => test !== testPath)
  }
  writeFileSync(mapPath, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
}

function makeFormalRecorder(
  onCommand?: (spec: CommandSpec, context: CommandRunContext, calls: RecordedCall[]) => CommandResult | void,
): Recorder {
  return makeRecorder((spec, context, calls) => {
    if (spec.phase === 'build' && spec.id === 'build-bundle') {
      mkdirSync(join(context.root, 'dist'), { recursive: true })
      writeFileSync(join(context.root, 'dist', 'index.html'), 'built', 'utf8')
    }
    return onCommand?.(spec, context, calls)
  })
}

function assertFormalEvidence(report: ExecutionReport, label = ''): void {
  assert.equal(report.evidence.node.valid, true, `${label}: ${JSON.stringify(report.evidence.node)}`)
  assert.equal(report.evidence.node.complete, true, label)
  assert.equal(report.evidence.browser.valid, true, `${label}: ${JSON.stringify(report.evidence.browser)}`)
  assert.equal(report.evidence.browser.complete, true, label)
  assert.equal(report.evidence.browser.formal, true, label)
}

test('workspace coverage audit blocks formal completion for a default-mode deleted test with its map reference removed', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  rmSync(join(repo.root, 'tests', 'beta.test.ts'))
  removeMapTestReference(repo.root, 'tests/beta.test.ts')
  const plan = repo.plan()
  assert.equal(plan.mode, 'working-tree')
  assert.equal(plan.fullFallback, true)
  const plannedGap = plan.deletedTests.find(item => item.path === 'tests/beta.test.ts')
  assert.ok(plannedGap)
  assert.equal(plannedGap.owner, 'module beta')
  assert.deepEqual(plannedGap.owners, ['module beta'])

  const recorder = makeFormalRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assertFormalEvidence(report)
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.success, false)
  assert.equal(report.formalComplete, false)
  assert.equal(report.incomplete, true)
  assert.equal(report.coverageGap.unresolved, true)
  assert.deepEqual({
    required: report.coverageGap.audit.required,
    performed: report.coverageGap.audit.performed,
    available: report.coverageGap.audit.available,
    reusedPlanBinding: report.coverageGap.audit.reusedPlanBinding,
    mode: report.coverageGap.audit.mode,
    error: report.coverageGap.audit.error,
    deletedPaths: report.coverageGap.audit.deletedTests.map(item => item.path),
    unclassified: report.coverageGap.audit.unclassifiedTests,
  }, {
    required: true,
    performed: true,
    available: true,
    reusedPlanBinding: true,
    mode: 'working-tree',
    error: null,
    deletedPaths: ['tests/beta.test.ts'],
    unclassified: [],
  })
  assert.deepEqual(report.coverageGap.audit.deletedTests.map(item => item.path), ['tests/beta.test.ts'])
  assert.deepEqual(report.coverageGap.audit.unclassifiedTests, [])
  assert.deepEqual(report.coverageGap.plan.deletedTests.map(item => item.path), ['tests/beta.test.ts'])
  assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), ['tests/beta.test.ts'])
  assert.deepEqual(report.coverageGap.unclassifiedTests, [])
  assert.deepEqual(report.coverageGap.resolvedDeletedTests, [])
  assert.equal(report.coverageGap.deletedTests.length, 1)
  const merged = report.coverageGap.deletedTests[0]
  assert.deepEqual(merged.origins, ['plan', 'workspace'])
  assert.equal(merged.path, 'tests/beta.test.ts')
  assert.equal(merged.oldPath, 'tests/beta.test.ts')
  assert.deepEqual(merged.owners, ['module beta'])
  assert.equal(merged.owner, 'module beta')
  assert.equal(merged.category, 'node')
  assert.equal(merged.disposition, 'requires-owner-disposition')
  assert.equal(merged.resolved, false)
  assert.ok(merged.action?.includes('tests/beta.test.ts'))
  assert.equal(merged.planAction, merged.action)
  assert.equal(merged.workspaceAction, merged.action)
  assert.equal(merged.messages.length, 1)
  assert.deepEqual(report.coverageGap.entries.map(entry => ({
    origin: entry.origin,
    kind: entry.kind,
    path: entry.path,
    owner: entry.owner,
    resolved: entry.resolved,
  })), [
    { origin: 'plan', kind: 'deleted-test', path: 'tests/beta.test.ts', owner: 'module beta', resolved: false },
    { origin: 'workspace', kind: 'deleted-test', path: 'tests/beta.test.ts', owner: 'module beta', resolved: false },
  ])
  for (const entry of report.coverageGap.entries) {
    assert.ok(entry.action?.includes('tests/beta.test.ts'))
    assert.equal(entry.disposition, 'requires-owner-disposition')
    assert.equal(entry.category, 'node')
  }
  assert.equal(report.coverageGap.formalBlockers.length, 1)
  assert.ok(report.coverageGap.formalBlockers[0].includes('unresolved coverage gap: deleted test tests/beta.test.ts'))
  assert.ok(report.coverageGap.formalBlockers[0].includes('origin=plan+workspace'))
  assert.ok(report.coverageGap.formalBlockers[0].includes('owner=module beta'))
  assert.ok(report.coverageGap.formalBlockers[0].includes(merged.action!))
  assert.ok(report.coverageGap.unresolvedReasons.some(reason =>
    reason.includes('Deleted test requires owner disposition: tests/beta.test.ts')
    && reason.includes('origin=plan+workspace')
    && reason.includes('action=')))
  assert.ok(report.incompleteReasons.some(reason =>
    reason.startsWith('Formal completion requirements not met:')
    && reason.includes('unresolved coverage gaps')
    && reason.includes('unresolved coverage gap: deleted test tests/beta.test.ts')))
  const persisted = readReport(report)
  assert.equal(persisted.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(persisted.formalComplete, false)
  assert.equal(persisted.coverageGap.unresolved, true)
  assert.equal(persisted.coverageGap.audit.reusedPlanBinding, true)
})

test('explicit --file shared/core full fallback audits unrelated workspace deletion and blocks formal completion', (t) => {
  const repo = makeRepo(t)
  rmSync(join(repo.root, 'tests', 'beta.test.ts'))
  removeMapTestReference(repo.root, 'tests/beta.test.ts')
  const plan = repo.plan({ files: ['shared/core.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.deepEqual(plan.explicitFiles, ['shared/core.ts'])
  assert.deepEqual(plan.files.map(file => [file.path, file.status]), [['shared/core.ts', 'explicit']])
  assert.equal(plan.fullFallback, true)
  assert.deepEqual(plan.deletedTests, [])

  const recorder = makeFormalRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assertFormalEvidence(report)
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.success, false)
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.equal(report.coverageGap.audit.required, true)
  assert.equal(report.coverageGap.audit.performed, true)
  assert.equal(report.coverageGap.audit.available, true)
  assert.equal(report.coverageGap.audit.reusedPlanBinding, false)
  assert.equal(report.coverageGap.audit.error, null)
  assert.equal(report.coverageGap.audit.mode, 'working-tree')
  assert.deepEqual(report.coverageGap.plan.deletedTests, [])
  assert.deepEqual(report.coverageGap.plan.unclassifiedTests, [])
  assert.deepEqual(report.coverageGap.audit.deletedTests.map(item => item.path), ['tests/beta.test.ts'])
  assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), ['tests/beta.test.ts'])
  assert.deepEqual(report.coverageGap.deletedTests.map(item => item.path), ['tests/beta.test.ts'])
  const merged = report.coverageGap.deletedTests[0]
  assert.deepEqual(merged.origins, ['workspace'])
  assert.deepEqual(merged.owners, ['module beta'])
  assert.equal(merged.owner, 'module beta')
  assert.equal(merged.category, 'node')
  assert.equal(merged.resolved, false)
  assert.equal(merged.planAction, null)
  assert.ok(merged.workspaceAction?.includes('tests/beta.test.ts'))
  assert.equal(merged.action, merged.workspaceAction)
  assert.deepEqual(merged.messages, [report.coverageGap.audit.deletedTests[0].message])
  assert.deepEqual(report.coverageGap.entries.map(entry => ({
    origin: entry.origin,
    kind: entry.kind,
    path: entry.path,
    owner: entry.owner,
    action: entry.action,
  })), [{
    origin: 'workspace',
    kind: 'deleted-test',
    path: 'tests/beta.test.ts',
    owner: 'module beta',
    action: merged.workspaceAction,
  }])
  assert.equal(report.coverageGap.formalBlockers.length, 1)
  assert.ok(report.coverageGap.formalBlockers[0].includes('unresolved coverage gap: deleted test tests/beta.test.ts'))
  assert.ok(report.coverageGap.formalBlockers[0].includes('origin=workspace'))
  assert.ok(report.coverageGap.formalBlockers[0].includes('owner=module beta'))
  assert.ok(report.incompleteReasons.some(reason =>
    reason.includes('Formal completion requirements not met:')
    && reason.includes('unresolved coverage gap: deleted test tests/beta.test.ts')))
})

test('explicit --file multiple, unknown, tooling, and map scopes each full fallback and audit unrelated workspace deletions', (t) => {
  const cases: Array<[string, string[]]> = [
    ['multiple files', ['shared/core.ts', 'src/alpha/a.ts']],
    ['unknown file', ['notes/unknown.txt']],
    ['tooling file', ['scripts/check-styles.ts']],
    ['verification map', ['scripts/verification-map.json']],
  ]
  for (const [label, files] of cases) {
    const repo = makeRepo(t)
    rmSync(join(repo.root, 'tests', 'beta.test.ts'))
    removeMapTestReference(repo.root, 'tests/beta.test.ts')
    const plan = repo.plan({ files })
    assert.equal(plan.mode, 'explicit', label)
    assert.deepEqual(plan.explicitFiles, [...files].sort(), label)
    assert.equal(plan.fullFallback, true, `${label}: ${JSON.stringify(plan.fullFallbackReasons)}`)
    assert.deepEqual(plan.deletedTests, [], label)
    const recorder = makeFormalRecorder()
    const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
    assertFormalEvidence(report, label)
    assert.equal(report.status, 'partial', label)
    assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE, label)
    assert.equal(report.success, false, label)
    assert.equal(report.formalComplete, false, label)
    assert.equal(report.coverageGap.unresolved, true, label)
    assert.equal(report.coverageGap.audit.required, true, label)
    assert.equal(report.coverageGap.audit.performed, true, label)
    assert.equal(report.coverageGap.audit.available, true, label)
    assert.equal(report.coverageGap.audit.reusedPlanBinding, false, label)
    assert.deepEqual(report.coverageGap.plan.deletedTests, [], label)
    assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), ['tests/beta.test.ts'], label)
    assert.equal(report.coverageGap.deletedTests.length, 1, label)
    const merged = report.coverageGap.deletedTests[0]
    assert.deepEqual(merged.origins, ['workspace'], label)
    assert.deepEqual(merged.owners, ['module beta'], label)
    assert.equal(merged.owner, 'module beta', label)
    assert.equal(merged.action, merged.workspaceAction, label)
    assert.ok(report.coverageGap.formalBlockers.some(blocker =>
      blocker.includes('unresolved coverage gap: deleted test tests/beta.test.ts')
      && blocker.includes('origin=workspace')
      && blocker.includes('owner=module beta')), label)
  }
})

test('base, commit, and range plans union plan-origin deleted tests with a separate working-tree deletion', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  rmSync(join(repo.root, 'tests', 'beta.test.ts'))
  removeMapTestReference(repo.root, 'tests/beta.test.ts')
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'core change and beta test deletion'])
  rmSync(join(repo.root, 'tests', 'gamma.test.ts'))
  removeMapTestReference(repo.root, 'tests/gamma.test.ts')

  const modes: Array<{
    label: 'base' | 'commit' | 'range'
    options: Parameters<typeof planVerification>[0]
    expectedPlanDeleted: string[]
    expectedGammaOrigins: string[]
  }> = [
    {
      label: 'base',
      options: { base: 'HEAD~1' },
      expectedPlanDeleted: ['tests/beta.test.ts', 'tests/gamma.test.ts'],
      expectedGammaOrigins: ['plan', 'workspace'],
    },
    {
      label: 'commit',
      options: { commit: 'HEAD' },
      expectedPlanDeleted: ['tests/beta.test.ts'],
      expectedGammaOrigins: ['workspace'],
    },
    {
      label: 'range',
      options: { range: 'HEAD~1..HEAD' },
      expectedPlanDeleted: ['tests/beta.test.ts'],
      expectedGammaOrigins: ['workspace'],
    },
  ]

  for (const mode of modes) {
    const plan = repo.plan(mode.options)
    assert.equal(plan.mode, mode.label)
    assert.equal(plan.fullFallback, true, mode.label)
    assert.deepEqual(plan.deletedTests.map(item => item.path), mode.expectedPlanDeleted, mode.label)
    const recorder = makeFormalRecorder()
    const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
    assertFormalEvidence(report, mode.label)
    assert.equal(report.status, 'partial', mode.label)
    assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE, mode.label)
    assert.equal(report.success, false, mode.label)
    assert.equal(report.formalComplete, false, mode.label)
    assert.equal(report.coverageGap.unresolved, true, mode.label)
    assert.equal(report.coverageGap.audit.required, true, mode.label)
    assert.equal(report.coverageGap.audit.performed, true, mode.label)
    assert.equal(report.coverageGap.audit.available, true, mode.label)
    assert.equal(report.coverageGap.audit.reusedPlanBinding, false, mode.label)
    assert.deepEqual(report.coverageGap.plan.deletedTests.map(item => item.path), mode.expectedPlanDeleted, mode.label)
    assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), ['tests/gamma.test.ts'], mode.label)
    assert.deepEqual(report.coverageGap.deletedTests.map(item => item.path), ['tests/beta.test.ts', 'tests/gamma.test.ts'], mode.label)
    const beta = report.coverageGap.deletedTests.find(item => item.path === 'tests/beta.test.ts')
    const gamma = report.coverageGap.deletedTests.find(item => item.path === 'tests/gamma.test.ts')
    assert.ok(beta, mode.label)
    assert.ok(gamma, mode.label)
    assert.deepEqual(beta.origins, ['plan'], mode.label)
    assert.deepEqual(beta.owners, ['module beta'], mode.label)
    assert.equal(beta.owner, 'module beta', mode.label)
    assert.ok(beta.action?.includes('tests/beta.test.ts'), mode.label)
    assert.deepEqual(gamma.origins, mode.expectedGammaOrigins, mode.label)
    assert.deepEqual(gamma.owners, ['module gamma'], mode.label)
    assert.equal(gamma.owner, 'module gamma', mode.label)
    assert.ok(gamma.action?.includes('tests/gamma.test.ts'), mode.label)
    assert.ok(report.coverageGap.formalBlockers.some(blocker =>
      blocker.includes('unresolved coverage gap: deleted test tests/beta.test.ts')
      && blocker.includes('origin=plan')), mode.label)
    assert.ok(report.coverageGap.formalBlockers.some(blocker =>
      blocker.includes('unresolved coverage gap: deleted test tests/gamma.test.ts')
      && blocker.includes(`origin=${mode.expectedGammaOrigins.join('+')}`)), mode.label)
    assert.ok(report.coverageGap.entries.some(entry =>
      entry.origin === 'plan' && entry.path === 'tests/beta.test.ts' && entry.owner === 'module beta'), mode.label)
    assert.ok(report.coverageGap.entries.some(entry =>
      entry.origin === 'workspace' && entry.path === 'tests/gamma.test.ts' && entry.owner === 'module gamma'), mode.label)
  }
})

test('workspace coverage audit detects staged-delete/unstaged-map and unstaged-delete/staged-map deletions', (t) => {
  const variants: Array<{
    label: string
    prepare: (root: string) => void
  }> = [
    {
      label: 'staged delete + unstaged map',
      prepare: root => {
        git(root, ['rm', '-q', 'tests/beta.test.ts'])
        removeMapTestReference(root, 'tests/beta.test.ts')
      },
    },
    {
      label: 'unstaged delete + staged map',
      prepare: root => {
        rmSync(join(root, 'tests', 'beta.test.ts'))
        removeMapTestReference(root, 'tests/beta.test.ts')
        git(root, ['add', 'scripts/verification-map.json'])
      },
    },
  ]
  for (const variant of variants) {
    const repo = makeRepo(t)
    variant.prepare(repo.root)
    const plan = repo.plan({ files: ['shared/core.ts'] })
    assert.equal(plan.mode, 'explicit', variant.label)
    assert.equal(plan.fullFallback, true, variant.label)
    assert.deepEqual(plan.deletedTests, [], variant.label)
    const report = executeVerification(plan, { cwd: repo.root, hooks: makeFormalRecorder().hooks })
    assertFormalEvidence(report, variant.label)
    assert.equal(report.status, 'partial', variant.label)
    assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE, variant.label)
    assert.equal(report.formalComplete, false, variant.label)
    assert.equal(report.coverageGap.unresolved, true, variant.label)
    assert.equal(report.coverageGap.audit.available, true, variant.label)
    assert.equal(report.coverageGap.audit.reusedPlanBinding, false, variant.label)
    assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), ['tests/beta.test.ts'], variant.label)
    const merged = report.coverageGap.deletedTests[0]
    assert.deepEqual(merged.origins, ['workspace'], variant.label)
    assert.deepEqual(merged.owners, ['module beta'], variant.label)
    assert.equal(merged.owner, 'module beta', variant.label)
    assert.equal(merged.category, 'node', variant.label)
    assert.ok(merged.action?.includes('tests/beta.test.ts'), variant.label)
    assert.ok(report.coverageGap.formalBlockers.some(blocker =>
      blocker.includes('unresolved coverage gap: deleted test tests/beta.test.ts')
      && blocker.includes('origin=workspace')), variant.label)
  }
})

test('workspace coverage audit detects Browser and collaboration test deletions even when the plan is explicit', (t) => {
  const map = baseMap()
  map.tooling.push({
    pattern: 'verification/collaboration/**',
    reason: 'Collaboration verification tests.',
    tests: ['verification/collaboration/audit.test.ts'],
  })
  const repo = makeRepo(t, {
    map,
    files: {
      'verification/collaboration/audit.test.ts': "import test from 'node:test'\ntest('collaboration', () => {})\n",
    },
  })
  rmSync(join(repo.root, 'tests', 'browser', 'alpha.spec.ts'))
  rmSync(join(repo.root, 'verification', 'collaboration', 'audit.test.ts'))
  removeMapTestReference(repo.root, 'tests/browser/alpha.spec.ts')
  removeMapTestReference(repo.root, 'verification/collaboration/audit.test.ts')

  const plan = repo.plan({ files: ['shared/core.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.equal(plan.fullFallback, true)
  assert.deepEqual(plan.deletedTests, [])
  const report = executeVerification(plan, { cwd: repo.root, hooks: makeFormalRecorder().hooks })
  assertFormalEvidence(report)
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.equal(report.coverageGap.audit.available, true)
  assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), [
    'tests/browser/alpha.spec.ts',
    'verification/collaboration/audit.test.ts',
  ])
  assert.deepEqual(report.coverageGap.deletedTests.map(item => item.path), [
    'tests/browser/alpha.spec.ts',
    'verification/collaboration/audit.test.ts',
  ])
  const browser = report.coverageGap.deletedTests.find(item => item.path === 'tests/browser/alpha.spec.ts')
  const collaboration = report.coverageGap.deletedTests.find(item => item.path === 'verification/collaboration/audit.test.ts')
  assert.ok(browser)
  assert.ok(collaboration)
  assert.deepEqual(browser.origins, ['workspace'])
  assert.equal(browser.category, 'browser')
  assert.deepEqual(browser.owners, ['module alpha'])
  assert.equal(browser.owner, 'module alpha')
  assert.ok(browser.action?.includes('tests/browser/alpha.spec.ts'))
  assert.deepEqual(collaboration.origins, ['workspace'])
  assert.equal(collaboration.category, 'collaboration')
  assert.deepEqual(collaboration.owners, ['tooling[3]'])
  assert.equal(collaboration.owner, 'tooling[3]')
  assert.ok(collaboration.action?.includes('verification/collaboration/audit.test.ts'))
  assert.deepEqual(report.coverageGap.entries.map(entry => [entry.origin, entry.path, entry.category, entry.owner]), [
    ['workspace', 'tests/browser/alpha.spec.ts', 'browser', 'module alpha'],
    ['workspace', 'verification/collaboration/audit.test.ts', 'collaboration', 'tooling[3]'],
  ])
})

test('workspace coverage audit detects deletion of an unmapped runnable test bypassed by an explicit scope', (t) => {
  const repo = makeRepo(t, {
    files: {
      'tests/legacy-unmapped.test.ts': "import test from 'node:test'\ntest('legacy', () => {})\n",
    },
  })
  rmSync(join(repo.root, 'tests', 'legacy-unmapped.test.ts'))
  const plan = repo.plan({ files: ['shared/core.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.equal(plan.fullFallback, true)
  assert.deepEqual(plan.deletedTests, [])
  const report = executeVerification(plan, { cwd: repo.root, hooks: makeFormalRecorder().hooks })
  assertFormalEvidence(report)
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.equal(report.coverageGap.audit.available, true)
  assert.deepEqual(report.coverageGap.workspace.deletedTests.map(item => item.path), ['tests/legacy-unmapped.test.ts'])
  assert.deepEqual(report.coverageGap.deletedTests.map(item => item.path), ['tests/legacy-unmapped.test.ts'])
  const merged = report.coverageGap.deletedTests[0]
  assert.deepEqual(merged.origins, ['workspace'])
  assert.deepEqual(merged.owners, [])
  assert.equal(merged.owner, 'unknown')
  assert.equal(merged.category, 'node')
  assert.equal(merged.disposition, 'requires-owner-disposition')
  assert.equal(merged.resolved, false)
  assert.ok(merged.action?.includes('tests/legacy-unmapped.test.ts'))
  assert.deepEqual(report.coverageGap.entries, [{
    origin: 'workspace',
    kind: 'deleted-test',
    path: 'tests/legacy-unmapped.test.ts',
    owner: 'unknown',
    owners: [],
    action: merged.action,
    message: merged.messages[0],
    category: 'node',
    disposition: 'requires-owner-disposition',
    resolved: false,
    deletedAtBase: report.coverageGap.audit.deletedTests[0].deletedAtBase,
  }])
  assert.ok(report.coverageGap.formalBlockers.some(blocker =>
    blocker.includes('unresolved coverage gap: deleted test tests/legacy-unmapped.test.ts')
    && blocker.includes('origin=workspace')
    && blocker.includes('owner=unknown')
    && blocker.includes(merged.action!)), JSON.stringify(report.coverageGap.formalBlockers))
})

test('full fallback without any coverage gap stays formally complete for default and explicit plans', (t) => {
  const defaultRepo = makeRepo(t)
  write(defaultRepo.root, 'shared/core.ts', 'export const core = 2\n')
  const defaultPlan = defaultRepo.plan()
  assert.equal(defaultPlan.mode, 'working-tree')
  assert.equal(defaultPlan.fullFallback, true)
  const defaultReport = executeVerification(defaultPlan, { cwd: defaultRepo.root, hooks: makeFormalRecorder().hooks })
  assertFormalEvidence(defaultReport, 'default')
  assert.equal(defaultReport.status, 'full_pass')
  assert.equal(defaultReport.exitCode, EXIT_CODES.OK)
  assert.equal(defaultReport.success, true)
  assert.equal(defaultReport.formalComplete, true)
  assert.equal(defaultReport.incomplete, false)
  assert.equal(defaultReport.coverageGap.unresolved, false)
  assert.deepEqual(defaultReport.coverageGap.unresolvedReasons, [])
  assert.equal(defaultReport.coverageGap.warning, null)
  assert.deepEqual(defaultReport.coverageGap.unclassifiedTests, [])
  assert.deepEqual(defaultReport.coverageGap.deletedTests, [])
  assert.deepEqual(defaultReport.coverageGap.resolvedDeletedTests, [])
  assert.deepEqual(defaultReport.coverageGap.entries, [])
  assert.deepEqual(defaultReport.coverageGap.formalBlockers, [])
  assert.deepEqual(defaultReport.coverageGap.plan, { unclassifiedTests: [], deletedTests: [] })
  assert.deepEqual(defaultReport.coverageGap.workspace, { unclassifiedTests: [], deletedTests: [] })
  assert.deepEqual({
    required: defaultReport.coverageGap.audit.required,
    performed: defaultReport.coverageGap.audit.performed,
    available: defaultReport.coverageGap.audit.available,
    reusedPlanBinding: defaultReport.coverageGap.audit.reusedPlanBinding,
    mode: defaultReport.coverageGap.audit.mode,
    error: defaultReport.coverageGap.audit.error,
    deletedPaths: defaultReport.coverageGap.audit.deletedTests.map(item => item.path),
    unclassified: defaultReport.coverageGap.audit.unclassifiedTests,
  }, {
    required: true,
    performed: true,
    available: true,
    reusedPlanBinding: true,
    mode: 'working-tree',
    error: null,
    deletedPaths: [],
    unclassified: [],
  })

  const explicitRepo = makeRepo(t)
  const explicitPlan = explicitRepo.plan({ files: ['shared/core.ts'] })
  assert.equal(explicitPlan.mode, 'explicit')
  assert.equal(explicitPlan.fullFallback, true)
  const explicitReport = executeVerification(explicitPlan, { cwd: explicitRepo.root, hooks: makeFormalRecorder().hooks })
  assertFormalEvidence(explicitReport, 'explicit')
  assert.equal(explicitReport.status, 'full_pass')
  assert.equal(explicitReport.exitCode, EXIT_CODES.OK)
  assert.equal(explicitReport.success, true)
  assert.equal(explicitReport.formalComplete, true)
  assert.equal(explicitReport.incomplete, false)
  assert.equal(explicitReport.coverageGap.unresolved, false)
  assert.deepEqual(explicitReport.coverageGap.unresolvedReasons, [])
  assert.equal(explicitReport.coverageGap.warning, null)
  assert.deepEqual(explicitReport.coverageGap.deletedTests, [])
  assert.deepEqual(explicitReport.coverageGap.entries, [])
  assert.deepEqual(explicitReport.coverageGap.formalBlockers, [])
  assert.deepEqual({
    required: explicitReport.coverageGap.audit.required,
    performed: explicitReport.coverageGap.audit.performed,
    available: explicitReport.coverageGap.audit.available,
    reusedPlanBinding: explicitReport.coverageGap.audit.reusedPlanBinding,
    mode: explicitReport.coverageGap.audit.mode,
    error: explicitReport.coverageGap.audit.error,
    deletedPaths: explicitReport.coverageGap.audit.deletedTests.map(item => item.path),
    unclassified: explicitReport.coverageGap.audit.unclassifiedTests,
  }, {
    required: true,
    performed: true,
    available: true,
    reusedPlanBinding: false,
    mode: 'working-tree',
    error: null,
    deletedPaths: [],
    unclassified: [],
  })
})

test('explicit local run with an unrelated workspace deletion stays scoped local_pass without a coverage audit', (t) => {
  const repo = makeRepo(t)
  rmSync(join(repo.root, 'tests', 'gamma.test.ts'))
  removeMapTestReference(repo.root, 'tests/gamma.test.ts')
  const plan = repo.plan({ files: ['src/alpha/a.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.deepEqual(plan.explicitFiles, ['src/alpha/a.ts'])
  assert.equal(plan.fullFallback, false)
  assert.deepEqual(plan.deletedTests, [])
  assert.deepEqual(plan.unclassifiedTests, [])
  const recorder = makeFormalRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'local_pass')
  assert.equal(report.exitCode, EXIT_CODES.OK)
  assert.equal(report.success, true)
  assert.equal(report.formalComplete, false)
  assert.equal(report.failure.stale, false)
  assert.deepEqual(report.remainingFormal, [
    'full browser acceptance (pnpm test:browser:serial)',
    'full node regression (pnpm test)',
  ])
  assert.equal(report.coverageGap.unresolved, false)
  assert.deepEqual(report.coverageGap.unresolvedReasons, [])
  assert.deepEqual(report.coverageGap.deletedTests, [])
  assert.deepEqual(report.coverageGap.unclassifiedTests, [])
  assert.deepEqual(report.coverageGap.entries, [])
  assert.deepEqual(report.coverageGap.formalBlockers, [])
  assert.deepEqual(report.coverageGap.plan, { unclassifiedTests: [], deletedTests: [] })
  assert.deepEqual(report.coverageGap.workspace, { unclassifiedTests: [], deletedTests: [] })
  assert.deepEqual(report.coverageGap.audit, {
    required: false,
    performed: false,
    available: null,
    reusedPlanBinding: false,
    mode: 'working-tree',
    error: null,
    deletedTests: [],
    unclassifiedTests: [],
  })
  const node = commandCalls(recorder.calls, 'node')
  assert.equal(node.length, 1)
  assert.deepEqual(nodeTargetArgs(node[0].spec), [...plan.nodeTests].sort())
  const browser = commandCalls(recorder.calls, 'browser')
  assert.equal(browser.length, 1)
  assert.deepEqual(fileFlags(browser[0].spec.args), [...plan.browserTests].sort())
  assert.equal(report.planVsExecuted.executed.nodeMode, 'local')
  assert.equal(report.planVsExecuted.executed.browserMode, 'local')
  assert.deepEqual(report.planVsExecuted.executed.nodeTests, [...plan.nodeTests].sort())
  assert.deepEqual(report.planVsExecuted.executed.browserTests, [...plan.browserTests].sort())
  assert.ok(!nodeTargetArgs(node[0].spec).includes('tests/docs-language.test.ts'))
  assert.ok(!nodeTargetArgs(node[0].spec).includes('tests/feature-docs.test.ts'))
})

test('a coverage gap appearing during execution is stale, exits 4, and never reports formal completion', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  const plan = repo.plan()
  assert.equal(plan.fullFallback, true)
  let mutated = false
  const recorder = makeFormalRecorder((spec, context) => {
    if (spec.phase === 'browser' && !mutated) {
      mutated = true
      rmSync(join(context.root, 'tests', 'beta.test.ts'))
      removeMapTestReference(context.root, 'tests/beta.test.ts')
    }
  })
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.status, 'stale')
  assert.equal(report.exitCode, EXIT_CODES.STALE)
  assert.equal(report.success, false)
  assert.equal(report.formalComplete, false)
  assert.equal(report.failure.stale, true)
  assert.ok(report.failure.staleReasons.some(reason => reason.includes('Input deleted during execution: tests/beta.test.ts')), JSON.stringify(report.failure.staleReasons))
  assert.ok(report.failure.staleReasons.some(reason => reason.includes('Input modified during execution: scripts/verification-map.json')))
  assert.ok(report.identity.staleDetails.some(detail => detail.field === 'input:deleted' && detail.message.includes('tests/beta.test.ts')))
  assert.equal(report.coverageGap.audit.required, true)
  assert.equal(report.coverageGap.audit.performed, true)
  assert.equal(report.coverageGap.audit.available, true)
  const persisted = readReport(report)
  assert.equal(persisted.status, 'stale')
  assert.equal(persisted.exitCode, EXIT_CODES.STALE)
  assert.equal(persisted.formalComplete, false)
})

test('workspace coverage audit merges unclassified tests with plan and workspace origin labels', (t) => {
  const repo = makeRepo(t, {
    files: {
      'tests/unmapped-audit.test.ts': "import test from 'node:test'\ntest('unmapped audit', () => {})\n",
    },
  })
  const plan = repo.plan({ files: ['shared/core.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.equal(plan.fullFallback, true)
  assert.deepEqual(plan.unclassifiedTests, ['tests/unmapped-audit.test.ts'])
  const report = executeVerification(plan, { cwd: repo.root, hooks: makeFormalRecorder().hooks })
  assertFormalEvidence(report)
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.success, false)
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.equal(report.coverageGap.audit.available, true)
  assert.equal(report.coverageGap.audit.reusedPlanBinding, false)
  assert.deepEqual(report.coverageGap.unclassifiedTests, ['tests/unmapped-audit.test.ts'])
  assert.deepEqual(report.coverageGap.plan.unclassifiedTests, ['tests/unmapped-audit.test.ts'])
  assert.deepEqual(report.coverageGap.workspace.unclassifiedTests, ['tests/unmapped-audit.test.ts'])
  assert.deepEqual(report.coverageGap.audit.unclassifiedTests, ['tests/unmapped-audit.test.ts'])
  const expectedAction = 'Map tests/unmapped-audit.test.ts to a module or tooling owner in scripts/verification-map.json, or remove the retired test.'
  assert.deepEqual(report.coverageGap.entries, [
    {
      origin: 'plan',
      kind: 'unclassified-test',
      path: 'tests/unmapped-audit.test.ts',
      owner: null,
      owners: [],
      action: expectedAction,
      message: 'Unclassified runnable test tests/unmapped-audit.test.ts reported by the plan.',
      category: null,
      disposition: null,
      resolved: false,
      deletedAtBase: null,
    },
    {
      origin: 'workspace',
      kind: 'unclassified-test',
      path: 'tests/unmapped-audit.test.ts',
      owner: null,
      owners: [],
      action: expectedAction,
      message: 'Unclassified runnable test tests/unmapped-audit.test.ts reported by the workspace coverage audit.',
      category: null,
      disposition: null,
      resolved: false,
      deletedAtBase: null,
    },
  ])
  assert.deepEqual(report.coverageGap.formalBlockers, [
    'unresolved coverage gap: unclassified runnable test tests/unmapped-audit.test.ts [origin=plan+workspace]',
  ])
  assert.ok(report.coverageGap.unresolvedReasons.some(reason =>
    reason === `Unclassified runnable test reported by the map: tests/unmapped-audit.test.ts [origin=plan+workspace; action=${expectedAction}]`))
  assert.ok(report.incompleteReasons.some(reason =>
    reason.startsWith('Formal completion requirements not met:')
    && reason.includes('unresolved coverage gap: unclassified runnable test tests/unmapped-audit.test.ts [origin=plan+workspace]')))
})

test('workspace coverage audit failure blocks formal completion with exit 5 and never silently passes', (t) => {
  const repo = makeRepo(t)
  const plan = repo.plan({ files: ['shared/core.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.equal(plan.fullFallback, true)
  writeFileSync(join(repo.root, '.git', 'index'), 'corrupt-index', 'utf8')
  const recorder = makeFormalRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assertFormalEvidence(report)
  assert.equal(report.failure.stale, false)
  assert.equal(report.status, 'partial')
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.success, false)
  assert.equal(report.incomplete, true)
  assert.equal(report.formalComplete, false)
  assert.equal(report.coverageGap.unresolved, true)
  assert.equal(report.coverageGap.audit.required, true)
  assert.equal(report.coverageGap.audit.performed, true)
  assert.equal(report.coverageGap.audit.available, false)
  assert.equal(report.coverageGap.audit.reusedPlanBinding, false)
  assert.equal(report.coverageGap.audit.mode, 'working-tree')
  assert.ok(report.coverageGap.audit.error?.includes('GIT_FAILED'), report.coverageGap.audit.error ?? '')
  assert.ok(report.coverageGap.audit.error?.includes('git status'), report.coverageGap.audit.error ?? '')
  assert.deepEqual(report.coverageGap.deletedTests, [])
  assert.deepEqual(report.coverageGap.unclassifiedTests, [])
  assert.deepEqual(report.coverageGap.workspace, { unclassifiedTests: [], deletedTests: [] })
  assert.equal(report.coverageGap.formalBlockers.length, 1)
  assert.ok(report.coverageGap.formalBlockers[0].startsWith('workspace coverage audit unavailable/incomplete: GIT_FAILED:'))
  assert.ok(report.coverageGap.unresolvedReasons.some(reason =>
    reason.startsWith('Workspace coverage audit unavailable: GIT_FAILED:')))
  assert.ok(report.incompleteReasons.some(reason =>
    reason.startsWith('Formal completion requirements not met:')
    && reason.includes('unresolved coverage gaps')
    && reason.includes('workspace coverage audit unavailable/incomplete: GIT_FAILED:')))
  assert.ok(commandCalls(recorder.calls, 'node').length === 1)
  assert.ok(commandCalls(recorder.calls, 'browser').length === 1)
  const persisted = readReport(report)
  assert.equal(persisted.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(persisted.formalComplete, false)
  assert.equal(persisted.coverageGap.audit.available, false)
})
