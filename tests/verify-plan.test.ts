import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test, { after } from 'node:test'
import {
  loadDurationData,
  globToRegExp,
  matchGlob,
  normalizeTestContent,
  normalizedTestContentSha256,
  parseCliArgs,
  planVerification,
  runCli,
  VerificationError,
  type VerificationMap,
  type VerificationMapTestDisposition,
} from '../scripts/verify-change.ts'
import {
  discoverBrowserTests,
  EXIT_CODES,
  executeVerification,
  type CommandResult,
  type CommandRunContext,
  type CommandSpec,
  type ExecutionHooks,
} from '../scripts/verify-execute.ts'
import { captureSourceInputs, hashDirectory, hashFileSet, sha256File as coreSha256File } from '../scripts/browser-tests-core.ts'
import { createSelectionRecord } from '../scripts/browser-test-report-shared.ts'

const script = resolve(import.meta.dirname, '..', 'scripts', 'verify-change.ts')

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout.trim()
}

function write(root: string, relativePath: string, content: string): void {
  const full = join(root, relativePath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

function sourceWithCases(cases: string[]): string {
  return [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    ...cases.map(name => `test(${JSON.stringify(name)}, () => { assert.equal(1, 1) })`),
    '',
  ].join('\n')
}

function replaceMappedTest(map: VerificationMap, oldPath: string, newPath: string): void {
  for (const module of map.modules) {
    module.nodeTests = module.nodeTests.map(path => path === oldPath ? newPath : path)
    module.browserTests = module.browserTests.map(path => path === oldPath ? newPath : path)
  }
  for (const tooling of map.tooling) {
    tooling.tests = tooling.tests.map(path => path === oldPath ? newPath : path)
  }
}

function withDispositions(map: VerificationMap, dispositions: unknown): VerificationMap {
  return { ...map, testDispositions: dispositions as VerificationMapTestDisposition[] }
}

function writeMap(root: string, map: VerificationMap): void {
  write(root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
}

const e2eScriptFiles: Record<string, string> = {
  'scripts/check-styles.ts': 'export {}\n',
  'scripts/run-regression-tests.ts': 'export {}\n',
  'scripts/browser-tests.ts': 'export {}\n',
}

function assertUnresolvedDeletedEntry(
  plan: ReturnType<typeof planVerification>,
  oldPath: string,
  expectedCategory: 'node' | 'browser' | 'collaboration' | 'unknown' = 'node',
) {
  const item = plan.deletedTests.find(entry => entry.path === oldPath)
  assert.ok(item, `missing deleted entry for ${oldPath}: ${JSON.stringify(plan.deletedTests)}`)
  assert.equal(item.category, expectedCategory)
  assert.equal(item.disposition, 'requires-owner-disposition')
  assert.equal(item.resolved, false)
  assert.equal(item.newPath, undefined)
  assert.equal(item.replacement, undefined)
  assert.ok(plan.skippedScope.some(entry => entry.includes(oldPath)), JSON.stringify(plan.skippedScope))
  assert.ok(plan.warnings.some(entry => entry.includes(oldPath)), JSON.stringify(plan.warnings))
  return item
}

function assertUnresolvedDeleted(
  plan: ReturnType<typeof planVerification>,
  oldPath: string,
  expectedCategory: 'node' | 'browser' | 'collaboration' | 'unknown' = 'node',
): void {
  assertUnresolvedDeletedEntry(plan, oldPath, expectedCategory)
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

function minimalMap(): VerificationMap {
  return {
    version: 1,
    modules: [
      {
        id: 'alpha',
        description: 'Alpha source module',
        source: ['src/**'],
        nodeTests: [],
        browserTests: [],
        related: [],
        checks: [],
      },
    ],
    publicCore: [],
    docs: ['docs/**'],
    tooling: [],
  }
}

interface Fixture {
  root: string
  cleanup: () => void
}

interface FixtureOptions {
  map?: VerificationMap | Record<string, unknown>
  mapText?: string
  files?: Record<string, string>
  skipDefaults?: boolean
  commit?: boolean
  ignorePaths?: string[]
}

function makeRepo(t: unknown, options: FixtureOptions = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'octoday-v04-'))
  const cleanup = (): void => {
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
  const context = t as { after?: (fn: () => void) => void } | null
  if (context && typeof context.after === 'function') context.after(cleanup)
  else after(cleanup)
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'v04@example.invalid'])
  git(root, ['config', 'user.name', 'V04 Test'])
  git(root, ['config', 'core.autocrlf', 'false'])
  const defaults: Record<string, string> = {
    'package.json': '{"name":"octoday-v04-fixture","private":true}\n',
    'src/alpha/a.ts': 'export const alpha = 1\n',
    'src/beta/b.ts': 'export const beta = 1\n',
    'src/gamma/g.ts': 'export const gamma = 1\n',
    'shared/core.ts': 'export const core = 1\n',
    'docs/guide.md': '# Guide\n',
    'README.md': '# Readme\n',
    'scripts/tool.ts': 'export const tool = 1\n',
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
  if (options.ignorePaths && options.ignorePaths.length > 0) {
    write(root, '.git/info/exclude', `${options.ignorePaths.join('\n')}\n`)
  }
  const files = options.skipDefaults ? { ...(options.files ?? {}) } : { ...defaults, ...(options.files ?? {}) }
  for (const [path, content] of Object.entries(files)) write(root, path, content)
  write(root, 'scripts/verification-map.json', options.mapText ?? `${JSON.stringify(options.map ?? baseMap(), null, 2)}\n`)
  if (options.commit !== false) {
    git(root, ['add', '-A'])
    git(root, ['commit', '-qm', 'initial'])
  }
  return { root, cleanup }
}

interface CliResult {
  status: number | null
  stdout: string
  stderr: string
}

function runCliProcess(args: string[], cwd: string): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', status => resolvePromise({ status, stdout, stderr }))
  })
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function removeLink(path: string): void {
  try {
    if (lstatSync(path).isDirectory()) rmdirSync(path)
    else unlinkSync(path)
  } catch {
    try { rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }) } catch {}
  }
}

function expectError(fn: () => unknown, code?: string): VerificationError {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof VerificationError, `expected VerificationError, got ${String(caught)}`)
  if (code) assert.equal(caught.code, code)
  return caught
}

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name)
      const relative = full.slice(root.length + 1).replace(/\\/g, '/')
      if (entry.isDirectory()) {
        result[`d:${relative}`] = String(statSync(full).mtimeMs)
        walk(full)
      } else if (entry.isFile()) {
        const buffer = readFileSync(full)
        result[`f:${relative}`] = `${buffer.length}:${createHash('sha256').update(buffer).digest('hex')}`
      }
    }
  }
  walk(root)
  return result
}

function argValue(args: string[], flag: string): string | null {
  const index = args.indexOf(flag)
  if (index < 0 || index + 1 >= args.length) return null
  return args[index + 1] ?? null
}

function fileFlags(args: string[]): string[] {
  const files: string[] = []
  for (let index = 0; index < args.length - 1; index += 1) {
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
  const root = context.root
  const result: string[] = []
  for (const entry of readdirSync(join(root, 'tests'), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.test.ts')) result.push(`tests/${entry.name}`)
  }
  try {
    for (const entry of readdirSync(join(root, 'verification/collaboration'), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.test.ts')) result.push(`verification/collaboration/${entry.name}`)
    }
  } catch {}
  try {
    for (const entry of readdirSync(join(root, 'tests/browser'), { withFileTypes: true })) {
      if (entry.isFile() && /^browser-test-.*\.test\.ts$/.test(entry.name)) result.push(`tests/browser/${entry.name}`)
    }
  } catch {}
  return [...new Set(result)].sort()
}

function writeNodeEvidenceFile(root: string, evidenceFile: string, files: string[]): void {
  const meta = { schemaVersion: 1, runId: 'node-fixture-run', shardId: 0, shardCount: 1 }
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
  const count = sorted.length
  records.push({
    ...meta, type: 'run_summary', success: true,
    counts: { tests: count, passed: count, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 },
  })
  records.push({
    ...meta, type: 'run_complete', complete: true, success: true, files: sorted,
    counts: { files: count, suites: 0, cases: count, passed: count, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
    runSummary: { success: true, counts: { tests: count, passed: count, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } },
    warnings: [],
  })
  records.push({
    ...meta, type: 'wrapper_complete', complete: true, exitCode: 0, signal: null,
    durationMs: 1, finishedAt: new Date().toISOString(),
    cleanup: { ok: true, removed: [], absent: [], skipped: [], errors: [], residualRecords: [], registryRemoved: true },
  })
  mkdirSync(dirname(evidenceFile), { recursive: true })
  writeFileSync(evidenceFile, `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
}

function writeBrowserEvidence(root: string, runDir: string, runId: string, files: string[]): void {
  const allSpecs = discoverBrowserTests(root)
  const uniqueFiles = [...new Set(files)].sort()
  const selection = createSelectionRecord({
    source: 'full',
    discoveredFiles: allSpecs,
    selectedFiles: uniqueFiles,
    requestedFiles: [],
  })
  const fileHashes: Record<string, string> = {}
  const fileSizes: Record<string, number> = {}
  for (const file of uniqueFiles) {
    const digest = coreSha256File(resolve(root, file))
    fileHashes[file] = digest.sha256
    fileSizes[file] = digest.bytes
  }
  const fileSetSha256 = hashFileSet(uniqueFiles, fileHashes)
  const sourceInputs = captureSourceInputs(root)
  const dist = hashDirectory(root, 'dist')
  const productDigest = createHash('sha256').update(`fixture:${root}`).digest('hex')
  const packagePath = resolve(root, 'package.json')
  const lockPath = resolve(root, 'pnpm-lock.yaml')
  const packageJsonSha256 = existsSync(packagePath) ? coreSha256File(packagePath).sha256 : null
  const pnpmLockSha256 = existsSync(lockPath) ? coreSha256File(lockPath).sha256 : null
  const acceptance = {
    mode: 'formal', qualification: 'formal', strict: true, formalEquivalence: true,
    qualified: true, baselineComparison: false, note: 'test fixture formal serial run', baseline: null, warnings: [],
  }
  const now = new Date().toISOString()
  const reportFile = join(runDir, 'reports', 'shard-0.jsonl')
  const manifest = {
    schemaVersion: 2, kind: 'octoday-browser-test-manifest', runId, root: resolve(root), productDigest,
    mode: 'serial', status: 'passed', exitCode: 0, complete: true, selection,
    startedAt: now, finishedAt: now, wallMs: 1, durationMs: 1, concurrency: 1, shardCount: 1,
    strategy: null, maxParallel: 1, serialGroups: [], serialGroupsSource: null,
    files: uniqueFiles, fileHashes, fileSizes, fileSetSha256,
    durationsSource: null, unknownDurationFiles: [], fileDurations: {}, acceptance, durations: null,
    environment: {
      node: process.version, platform: process.platform, arch: process.arch, productDigest, sourceInputs,
      dist: dist.exists ? { sha256: dist.sha256, fileCount: dist.fileCount, bytes: dist.bytes } : null,
      package: { packageJsonSha256, pnpmLockSha256 },
    },
    shards: [{
      index: 0, total: 1, files: uniqueFiles, plannedLoadMs: null, status: 'passed', exitCode: 0, signal: null,
      durationMs: 1, startedAt: now, finishedAt: now, reportFile,
      durationsFile: join(runDir, 'reports', 'shard-0.durations.jsonl'),
      stdoutFile: join(runDir, 'logs', 'shard-0.stdout.log'),
      stderrFile: join(runDir, 'logs', 'shard-0.stderr.log'),
      notificationLogFile: join(runDir, 'logs', 'shard-0.notifications.jsonl'),
      command: null, cleanupOk: true, cleanup: { ok: true, errors: [] }, error: null, diagnostics: null,
    }],
    verify: null,
    cleanups: [{ name: 'shard-0:resources', blocking: true, ok: true, detail: 'fixture clean' }],
    cleanup: { ok: true, errors: [], checkedAt: now },
    interruptedBy: null,
    errors: [],
  }
  const meta = { schemaVersion: 1, runId, shardId: 0, shardCount: 1 }
  const records: Array<Record<string, unknown>> = [{
    ...meta, type: 'run_start', root: resolve(root), productDigest,
    node: process.version, platform: process.platform, arch: process.arch,
  }]
  for (const file of uniqueFiles) {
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
  const count = uniqueFiles.length
  records.push({
    ...meta, type: 'run_summary', success: true,
    counts: { tests: count, passed: count, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 },
  })
  records.push({
    ...meta, type: 'run_complete', complete: true, success: true, files: uniqueFiles,
    counts: { files: count, suites: 0, cases: count, passed: count, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
    runSummary: { success: true, counts: { tests: count, passed: count, failed: 0, skipped: 0, todo: 0, cancelled: 0, suites: 0 } },
    warnings: [],
  })
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  writeFileSync(reportFile, `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  writeFileSync(join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
}

interface VerificationRecorder {
  calls: Array<{ spec: CommandSpec; context: CommandRunContext }>
  hooks: ExecutionHooks
}

function makeVerificationRecorder(): VerificationRecorder {
  const calls: VerificationRecorder['calls'] = []
  return {
    calls,
    hooks: {
      runCommand: (spec, context): CommandResult => {
        calls.push({ spec, context })
        if (spec.phase === 'node') {
          const evidenceFile = argValue(spec.args, '--evidence')
          if (evidenceFile && !existsSync(evidenceFile)) {
            writeNodeEvidenceFile(context.root, evidenceFile, nodeEvidenceFilesFromSpec(spec, context))
          }
        } else if (spec.phase === 'browser') {
          const out = argValue(spec.args, '--out')
          const runId = argValue(spec.args, '--run-id')
          if (out && runId && !existsSync(join(out, 'manifest.json'))) {
            const localFiles = fileFlags(spec.args)
            writeBrowserEvidence(context.root, out, runId, localFiles.length > 0 ? localFiles : discoverBrowserTests(context.root))
          }
        }
        return { exitCode: 0, durationMs: 1 }
      },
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

test('glob matching supports * and ** with repo-relative POSIX paths', () => {
  assert.ok(matchGlob('tests/*.test.ts', 'tests/a.test.ts'))
  assert.ok(!matchGlob('tests/*.test.ts', 'tests/browser/a.test.ts'))
  assert.ok(matchGlob('tests/**/*.test.ts', 'tests/a.test.ts'))
  assert.ok(matchGlob('tests/**/*.test.ts', 'tests/browser/a.spec.ts') === false)
  assert.ok(matchGlob('src/**', 'src/a/b/c.ts'))
  assert.ok(matchGlob('**/foo.ts', 'a/b/foo.ts'))
  assert.ok(matchGlob('**/foo.ts', 'foo.ts'))
  assert.ok(matchGlob('docs/**.md', 'docs/a/b.md'))
  assert.equal(globToRegExp('src/*.ts').test('src/sub/a.ts'), false)
})

test('clean tree yields an empty affected scope without fallback', () => {
  const repo = makeRepo(test)
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.schemaVersion, 1)
  assert.equal(plan.mode, 'working-tree')
  assert.equal(plan.clean, true)
  assert.deepEqual(plan.files, [])
  assert.equal(plan.fullFallback, false)
  assert.deepEqual(plan.nodeTests, [])
  assert.deepEqual(plan.browserTests, [])
  assert.deepEqual(plan.checks, [])
  assert.deepEqual(plan.modules, [])
  assert.deepEqual(plan.remainingFormal, ['full browser acceptance (pnpm test:browser:serial)', 'full node regression (pnpm test)'])
  assert.ok(plan.reasons.some(reason => /clean/i.test(reason)))
})

test('default mode includes staged, unstaged, untracked, rename, delete, and addition', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  git(repo.root, ['add', 'src/alpha/a.ts'])
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 3\n')
  write(repo.root, 'src/beta/b.ts', 'export const beta = 2\n')
  git(repo.root, ['mv', 'src/gamma/g.ts', 'src/gamma/renamed.ts'])
  write(repo.root, 'src/alpha/new.ts', 'export const added = 1\n')
  git(repo.root, ['add', 'src/alpha/new.ts'])
  write(repo.root, 'src/alpha/untracked.ts', 'export const untracked = 1\n')
  const plan = planVerification({ cwd: repo.root })
  const byPath = new Map(plan.files.map(file => [file.path, file]))
  assert.equal(plan.files.filter(file => file.path === 'src/alpha/a.ts').length, 1, 'staged+unstaged deduplicated')
  assert.equal(byPath.get('src/alpha/a.ts')?.status, 'modified')
  assert.equal(byPath.get('src/beta/b.ts')?.status, 'modified')
  assert.equal(byPath.get('src/alpha/new.ts')?.status, 'added')
  assert.equal(byPath.get('src/alpha/untracked.ts')?.status, 'untracked')
  const oldRename = byPath.get('src/gamma/g.ts')
  const newRename = byPath.get('src/gamma/renamed.ts')
  assert.equal(oldRename?.status, 'renamed-from')
  assert.equal(oldRename?.newPath, 'src/gamma/renamed.ts')
  assert.equal(newRename?.status, 'renamed')
  assert.equal(newRename?.oldPath, 'src/gamma/g.ts')
  assert.deepEqual(plan.modules, ['alpha', 'beta', 'gamma'])
  assert.equal(plan.fullFallback, false)
})

test('deletion uses original mapped scope and rename keeps both sides', () => {
  const repo = makeRepo(test)
  rmSync(join(repo.root, 'src/gamma/g.ts'))
  git(repo.root, ['mv', 'src/alpha/a.ts', 'src/beta/moved-alpha.ts'])
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.files.some(file => file.path === 'src/gamma/g.ts' && file.status === 'deleted'))
  assert.ok(plan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'renamed-from'))
  assert.ok(plan.files.some(file => file.path === 'src/beta/moved-alpha.ts' && file.status === 'renamed'))
  assert.ok(plan.modules.includes('alpha'))
  assert.ok(plan.modules.includes('beta'))
  assert.ok(plan.modules.includes('gamma'))
  assert.ok(plan.nodeTests.includes('tests/alpha.test.ts'))
  assert.ok(plan.nodeTests.includes('tests/beta.test.ts'))
  assert.ok(plan.nodeTests.includes('tests/gamma.test.ts'))
  assert.equal(plan.fullFallback, false)
})

test('paths with spaces and Unicode are normalized to repo-relative POSIX paths', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/alpha/文件 with spaces.ts', 'export const unicode = 1\n')
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'unicode file'])
  write(repo.root, 'src/alpha/文件 with spaces.ts', 'export const unicode = 2\n')
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.files.some(file => file.path === 'src/alpha/文件 with spaces.ts' && file.status === 'modified'))
  assert.ok(plan.modules.includes('alpha'))
})

test('explicit --file mode selects only listed paths and records the exclusion note', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/beta/b.ts', 'export const beta = 9\n')
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 9\n')
  const plan = planVerification({ cwd: repo.root, files: ['src/alpha/a.ts'] })
  assert.equal(plan.mode, 'explicit')
  assert.match(plan.note ?? '', /does not include other local changes/)
  assert.deepEqual(plan.files, [{ path: 'src/alpha/a.ts', status: 'explicit' }])
  assert.deepEqual(plan.modules, ['alpha', 'beta'])
  assert.ok(!plan.files.some(file => file.path === 'src/beta/b.ts'))
  // Related module beta is one hop from alpha; beta's own related gamma is not selected.
  assert.ok(!plan.modules.includes('gamma'))
  expectError(() => planVerification({ cwd: repo.root, files: ['../outside.ts'] }), 'INVALID_PATH')
})

test('CLI rejects unknown and conflicting arguments with exit code 2', () => {
  const repo = makeRepo(test)
  const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: repo.root, encoding: 'utf8', windowsHide: true })
  const conflicting = run(['--base', 'HEAD', '--commit', 'HEAD'])
  assert.equal(conflicting.status, 2)
  assert.match(conflicting.stderr, /CONFLICTING_ARGS|Conflicting|mutually exclusive/i)
  const unknown = run(['--wat'])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /INVALID_ARGS|Unknown option/)
  const fileAndRange = run(['--file', 'src/alpha/a.ts', '--range', 'HEAD~1..HEAD'])
  assert.equal(fileAndRange.status, 2)
  expectError(() => parseCliArgs(['--base', 'main', '--base', 'other']), 'CONFLICTING_ARGS')
  expectError(() => parseCliArgs(['--json', 'positional']), 'INVALID_ARGS')
  expectError(() => parseCliArgs(['--out']), 'INVALID_ARGS')
  assert.equal(run(['--execute', '--out']).status, 2)
})

test('invalid base, missing refs, range, commit, and shallow repositories fail clearly', (t) => {
  const repo = makeRepo(t)
  expectError(() => planVerification({ cwd: repo.root, base: 'does-not-exist' }), 'INVALID_REF')
  expectError(() => planVerification({ cwd: repo.root, commit: 'nope' }), 'INVALID_REF')
  expectError(() => planVerification({ cwd: repo.root, range: 'nope..HEAD' }), 'INVALID_REF')
  expectError(() => planVerification({ cwd: repo.root, range: 'HEAD' }), 'INVALID_RANGE')
  expectError(() => planVerification({ cwd: join(repo.root, 'no-such-dir') }), 'INVALID_CWD')
  const notGit = mkdtempSync(join(tmpdir(), 'octoday-v04-nogit-'))
  t.after(() => rmSync(notGit, { recursive: true, force: true }))
  expectError(() => planVerification({ cwd: notGit }), 'NOT_A_REPOSITORY')

  const shallowParent = mkdtempSync(join(tmpdir(), 'octoday-v04-shallow-'))
  t.after(() => rmSync(shallowParent, { recursive: true, force: true, maxRetries: 8 }))
  const clone = join(shallowParent, 'clone')
  const cloned = spawnSync('git', ['clone', '--depth', '1', `file://${repo.root.replace(/\\/g, '/')}`, clone], { encoding: 'utf8', windowsHide: true })
  if (cloned.status === 0) {
    expectError(() => planVerification({ cwd: clone, base: 'HEAD' }), 'SHALLOW_REPOSITORY')
  }
})

test('--base compares merge-base to working tree plus untracked; --commit and --range work', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'second'])
  write(repo.root, 'src/beta/b.ts', 'export const beta = 2\n')
  write(repo.root, 'src/beta/untracked.ts', 'export const betaUntracked = 1\n')
  const basePlan = planVerification({ cwd: repo.root, base: 'HEAD~1' })
  assert.equal(basePlan.mode, 'base')
  assert.equal(basePlan.base, 'HEAD~1')
  assert.ok(basePlan.mergeBase)
  assert.ok(basePlan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'modified'))
  assert.ok(basePlan.files.some(file => file.path === 'src/beta/b.ts' && file.status === 'modified'))
  assert.ok(basePlan.files.some(file => file.path === 'src/beta/untracked.ts' && file.status === 'untracked'))

  const commitPlan = planVerification({ cwd: repo.root, commit: 'HEAD' })
  assert.equal(commitPlan.mode, 'commit')
  assert.ok(commitPlan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'modified'))
  const rootPlan = planVerification({ cwd: repo.root, commit: 'HEAD~1' })
  assert.ok(rootPlan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'added'))
  assert.ok(rootPlan.files.some(file => file.path === 'src/beta/b.ts' && file.status === 'added'))

  const rangePlan = planVerification({ cwd: repo.root, range: 'HEAD~1..HEAD' })
  assert.equal(rangePlan.mode, 'range')
  assert.deepEqual(rangePlan.files, [{ path: 'src/alpha/a.ts', status: 'modified' }])
})

test('planning is strictly read-only and --out writes only the requested plan file', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const before = snapshot(repo.root)
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.files.length > 0)
  const after = snapshot(repo.root)
  assert.deepEqual(after, before)

  const cli = spawnSync(process.execPath, [script, '--json'], { cwd: repo.root, encoding: 'utf8', windowsHide: true })
  assert.equal(cli.status, 0)
  assert.equal(JSON.parse(cli.stdout).schemaVersion, 1)
  assert.deepEqual(snapshot(repo.root), before)
})

test('public core changes trigger full fallback with reasons and full suites', () => {
  const repo = makeRepo(test)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.fullFallback, true)
  assert.ok(plan.fullFallbackReasons.some(reason => /public core.*shared\/core\.ts/i.test(reason)))
  assert.ok(plan.reasons.some(reason => /public core/i.test(reason)))
  assert.deepEqual(plan.nodeTests, [
    'tests/alpha.test.ts',
    'tests/beta.test.ts',
    'tests/browser-test-sample.test.ts',
    'tests/docs-language.test.ts',
    'tests/feature-docs.test.ts',
    'tests/gamma.test.ts',
    'tests/i18n.test.ts',
    'tests/tooling.test.ts',
  ].sort())
  assert.deepEqual(plan.browserTests, [
    'tests/browser/alpha.spec.ts',
    'tests/browser/beta.spec.ts',
    'tests/browser/language.spec.ts',
  ].sort())
  assert.ok(plan.checks.includes('build'))
  assert.deepEqual(plan.commands, ['pnpm build', 'pnpm style:check', 'pnpm test', 'pnpm test:browser:serial'])
})

test('docs-only changes select documentation checks and expand docs tests', () => {
  const repo = makeRepo(test)
  write(repo.root, 'docs/guide.md', '# Updated guide\n')
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.docsOnly, true)
  assert.equal(plan.fullFallback, false)
  assert.deepEqual(plan.checks, ['docs'])
  assert.deepEqual(plan.nodeTests, ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'])
  assert.deepEqual(plan.browserTests, [])
  assert.deepEqual(plan.modules, [])
  assert.deepEqual(plan.commands, ['node --test tests/docs-language.test.ts tests/feature-docs.test.ts'])
})

test('unknown/unmatched source triggers full fallback and is never an empty plan', () => {
  const repo = makeRepo(test)
  write(repo.root, 'mystery/unknown.bin', 'data\n')
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.fullFallback, true)
  assert.ok(plan.fullFallbackReasons.some(reason => reason.includes('mystery/unknown.bin')))
  assert.ok(plan.nodeTests.length > 0)
  assert.ok(plan.browserTests.length > 0)
})

test('map and tooling changes select tooling tests plus conservative full fallback', () => {
  const repo = makeRepo(test)
  write(repo.root, 'scripts/tool.ts', 'export const tool = 2\n')
  const toolingPlan = planVerification({ cwd: repo.root })
  assert.equal(toolingPlan.fullFallback, true)
  assert.ok(toolingPlan.fullFallbackReasons.some(reason => /tooling path scripts\/tool\.ts/.test(reason)))
  assert.ok(toolingPlan.reasons.some(reason => /tooling path scripts\/tool\.ts/.test(reason)))
  assert.ok(toolingPlan.commands.includes('pnpm test'))

  const mapRepo = makeRepo(test)
  const map = baseMap()
  map.modules[0].description = 'Changed map description'
  write(mapRepo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const mapPlan = planVerification({ cwd: mapRepo.root })
  assert.equal(mapPlan.fullFallback, true)
  assert.ok(mapPlan.fullFallbackReasons.some(reason => /verification map changed/.test(reason)))
  assert.ok(mapPlan.reasons.some(reason => /verification map changed/.test(reason)))
})

test('matching modules union tests, one-hop related modules, and deduplicated sorted checks', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.fullFallback, false)
  assert.deepEqual(plan.modules, ['alpha', 'beta'])
  assert.deepEqual(plan.nodeTests, ['tests/alpha.test.ts', 'tests/beta.test.ts', 'tests/i18n.test.ts'])
  assert.deepEqual(plan.browserTests, [
    'tests/browser/alpha.spec.ts',
    'tests/browser/beta.spec.ts',
    'tests/browser/language.spec.ts',
  ])
  assert.deepEqual(plan.checks, ['build', 'i18n', 'style'])
  assert.ok(!plan.modules.includes('gamma'), 'one-hop related does not recurse')
  assert.ok(!plan.nodeTests.includes('tests/gamma.test.ts'))
  assert.ok(plan.commands.includes('node --test tests/alpha.test.ts tests/beta.test.ts tests/i18n.test.ts'))
  assert.ok(plan.commands.some(command => command.includes('tests/browser/language.spec.ts')))
  assert.ok(!plan.commands.some(command => command === 'node --test tests/i18n.test.ts tests/browser/language.spec.ts'))
})

test('changing a test selects it directly; an unclassified new test is included and reported', () => {
  const repo = makeRepo(test)
  write(repo.root, 'tests/alpha.test.ts', "import test from 'node:test'\ntest('alpha changed', () => {})\n")
  const testPlan = planVerification({ cwd: repo.root })
  assert.deepEqual(testPlan.nodeTests, ['tests/alpha.test.ts'])
  assert.deepEqual(testPlan.modules, [])
  assert.equal(testPlan.fullFallback, false)
  assert.deepEqual(testPlan.unclassifiedTests, [])

  write(repo.root, 'tests/new-feature.test.ts', "import test from 'node:test'\ntest('new', () => {})\n")
  const newPlan = planVerification({ cwd: repo.root })
  assert.ok(newPlan.nodeTests.includes('tests/new-feature.test.ts'))
  assert.ok(newPlan.nodeTests.includes('tests/alpha.test.ts'))
  assert.ok(newPlan.unclassifiedTests.includes('tests/new-feature.test.ts'))
  assert.equal(newPlan.fullFallback, false)
})

test('unclassified existing runnable tests are always reported', () => {
  const repo = makeRepo(test)
  write(repo.root, 'tests/unowned.test.ts', "import test from 'node:test'\ntest('unowned', () => {})\n")
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'add unowned test'])
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.unclassifiedTests.includes('tests/unowned.test.ts'))
  assert.ok(!plan.nodeTests.includes('tests/unowned.test.ts'))
})

test('missing mapped test is a map error; deleted mapped test gets an explicit disposition', () => {
  const missingRepo = makeRepo(test)
  const map = baseMap()
  map.modules[0].nodeTests.push('tests/does-not-exist.test.ts')
  write(missingRepo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const error = expectError(() => planVerification({ cwd: missingRepo.root }), 'MAP_INVALID')
  assert.match(error.message, /does-not-exist\.test\.ts/)

  const deletedRepo = makeRepo(test)
  rmSync(join(deletedRepo.root, 'tests/beta.test.ts'))
  const plan = planVerification({ cwd: deletedRepo.root })
  assert.ok(plan.files.some(file => file.path === 'tests/beta.test.ts' && file.status === 'deleted'))
  assert.ok(plan.deletedTests.some(item => item.path === 'tests/beta.test.ts' && item.disposition === 'requires-owner-disposition'))
  assert.ok(plan.skippedScope.some(item => item.includes('tests/beta.test.ts')))
  assert.ok(plan.warnings.some(item => item.includes('tests/beta.test.ts')))
})

test('map validation rejects duplicate ids, unknown related modules, invalid patterns, wrong test categories, and empty modules', () => {
  const cases: Array<[string, (map: VerificationMap) => void, RegExp]> = [
    ['duplicate id', map => { map.modules[1].id = 'alpha' }, /duplicate module id|unknown related module/i],
    ['unknown related', map => { map.modules[0].related.push('missing-module') }, /unknown related module/],
    ['absolute pattern', map => { map.modules[0].source.push('/etc/passwd') }, /repo-relative|not absolute/],
    ['parent escape pattern', map => { map.modules[0].source.push('../outside/**') }, /\.\./],
    ['empty module', map => {
      map.modules.push({ id: 'empty', description: '', source: [], nodeTests: [], browserTests: [], related: [], checks: [] })
    }, /empty/],
    ['wrong category node', map => { map.modules[0].nodeTests.push('tests/browser/alpha.spec.ts') }, /not a discovered node test/],
    ['wrong category browser', map => { map.modules[0].browserTests.push('tests/alpha.test.ts') }, /not a discovered browser spec/],
    ['unknown check', map => {
      ;(map.modules[0].checks as string[]).push('lint')
    }, /unknown check/],
    ['missing pattern', map => { map.modules[0].source.push('') }, /non-empty string/],
  ]
  for (const [name, mutate, expected] of cases) {
    const base = baseMap()
    mutate(base)
    const repo = makeRepo(test)
    write(repo.root, 'scripts/verification-map.json', `${JSON.stringify(base, null, 2)}\n`)
    const error = expectError(() => planVerification({ cwd: repo.root }), 'MAP_INVALID')
    assert.match(error.message, expected, name)
  }
  const missingMapRepo = makeRepo(test)
  rmSync(join(missingMapRepo.root, 'scripts/verification-map.json'))
  expectError(() => planVerification({ cwd: missingMapRepo.root }), 'MAP_NOT_FOUND')
})

test('map glob references expand and browser-test-*.test.ts stays a node test', () => {
  const map = baseMap()
  map.modules[0].nodeTests = ['tests/browser-test-*.test.ts']
  map.tooling = []
  const repo = makeRepo(test, { map })
  write(repo.root, 'tests/browser-test-sample.test.ts', "import test from 'node:test'\ntest('changed', () => {})\n")
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.nodeTests.includes('tests/browser-test-sample.test.ts'))
  assert.ok(!plan.browserTests.includes('tests/browser-test-sample.test.ts'))
  assert.ok(!plan.unclassifiedTests.includes('tests/browser-test-sample.test.ts'))
})

test('--no-browser omits browser tests and reports them as skipped and remaining formal', () => {
  const repo = makeRepo(test)
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const plan = planVerification({ cwd: repo.root, noBrowser: true })
  assert.equal(plan.noBrowser, true)
  assert.deepEqual(plan.browserTests, [])
  assert.ok(plan.skippedScope.some(item => item.includes('--no-browser') && item.includes('tests/browser/alpha.spec.ts')))
  assert.ok(plan.skippedScope.some(item => item.includes('tests/browser/beta.spec.ts')))
  assert.ok(plan.skippedScope.some(item => item.includes('tests/browser/language.spec.ts')))
  assert.ok(plan.nodeTests.includes('tests/i18n.test.ts'))
  assert.ok(plan.commands.includes('node --test tests/alpha.test.ts tests/beta.test.ts tests/i18n.test.ts'))
  assert.ok(plan.remainingFormal.includes('full browser acceptance (pnpm test:browser:serial)'))
  assert.ok(plan.commands.every(command => !command.includes('browser-tests.ts')))
  assert.ok(!plan.commands.includes('pnpm test:browser:serial'))
})

test('CLI --json / --out / --help provide deterministic output and exit codes', (t) => {
  const repo = makeRepo(t)
  const json = runCli(['--cwd-not-supported'])
  assert.equal(json.exitCode, 2)
  const help = spawnSync(process.execPath, [script, '--help'], { cwd: repo.root, encoding: 'utf8', windowsHide: true })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage:/)

  const before = snapshot(repo.root)
  const outPath = join(tmpdir(), `octoday-v04-out-${process.pid}-${Date.now()}.json`)
  t.after(() => rmSync(outPath, { force: true }))
  const result = spawnSync(process.execPath, [script, '--json', '--out', outPath], { cwd: repo.root, encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  const parsed = JSON.parse(readFileSync(outPath, 'utf8'))
  assert.equal(parsed.schemaVersion, 1)
  assert.deepEqual(snapshot(repo.root), before)

  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const text = planVerification({ cwd: repo.root, durations: { node: { 'tests/alpha.test.ts': 1000, 'tests/beta.test.ts': 500, 'tests/i18n.test.ts': 250 }, browser: { 'tests/browser/alpha.spec.ts': 2000, 'tests/browser/beta.spec.ts': 1000, 'tests/browser/language.spec.ts': 500 }, checks: { build: 3000, style: 400, i18n: 500 } } })
  assert.equal(text.estimates.status, 'complete')
  assert.equal(text.estimates.nodeMs, 1750)
  assert.equal(text.estimates.browserMs, 3500)
  assert.equal(text.estimates.checksMs, 3900)
  assert.equal(text.estimates.totalMs, 9150)

  const unknownRepo = makeRepo(test)
  write(unknownRepo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const unknownPlan = planVerification({ cwd: unknownRepo.root })
  assert.equal(unknownPlan.estimates.status, 'unknown')
  assert.equal(unknownPlan.estimates.nodeMs, null)
  assert.equal(unknownPlan.estimates.browserMs, null)
  assert.ok(unknownPlan.estimates.reason)
})

test('planVerification returns no undeclared or missing inventory tests', () => {
  const repo = makeRepo(test)
  const plan = planVerification({ cwd: repo.root, files: ['src/alpha/a.ts'] })
  assert.ok(plan.nodeTests.every(path => existsSync(join(repo.root, path))))
  assert.ok(plan.browserTests.every(path => existsSync(join(repo.root, path))))
  assert.equal(plan.fullFallback, false)
})

test('--base and --range parse renamed file status tokens', () => {
  const repo = makeRepo(test)
  git(repo.root, ['mv', 'src/alpha/a.ts', 'src/beta/moved.ts'])
  git(repo.root, ['commit', '-q', '-am', 'rename'])
  const basePlan = planVerification({ cwd: repo.root, base: 'HEAD~1' })
  assert.ok(basePlan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'renamed-from'))
  assert.ok(basePlan.files.some(file => file.path === 'src/beta/moved.ts' && file.status === 'renamed'))
  const rangePlan = planVerification({ cwd: repo.root, range: 'HEAD~1..HEAD' })
  assert.ok(rangePlan.files.some(file => file.status === 'renamed'))
})

test('browser-only modifications, additions, and renames plan a fresh build check', (t) => {
  const modified = makeRepo(t)
  write(modified.root, 'tests/browser/alpha.spec.ts', "import test from 'node:test'\ntest('changed', () => {})\n")
  const modifiedPlan = planVerification({ cwd: modified.root })
  assert.equal(modifiedPlan.fullFallback, false)
  assert.deepEqual(modifiedPlan.checks, ['build'])
  assert.deepEqual(modifiedPlan.nodeTests, [])
  assert.deepEqual(modifiedPlan.browserTests, ['tests/browser/alpha.spec.ts'])
  assert.ok(modifiedPlan.commands.includes('pnpm build'))
  assert.ok(modifiedPlan.commands.some(command => command.includes('browser-tests.ts') && command.includes('tests/browser/alpha.spec.ts')))
  assert.ok(modifiedPlan.reasons.some(reason => /build check required/i.test(reason)))

  const added = makeRepo(t)
  write(added.root, 'tests/browser/new-feature.spec.ts', "import test from 'node:test'\ntest('new', () => {})\n")
  const addedPlan = planVerification({ cwd: added.root })
  assert.deepEqual(addedPlan.checks, ['build'])
  assert.deepEqual(addedPlan.browserTests, ['tests/browser/new-feature.spec.ts'])
  assert.ok(addedPlan.commands.includes('pnpm build'))

  const renamed = makeRepo(t)
  git(renamed.root, ['mv', 'tests/browser/beta.spec.ts', 'tests/browser/gamma.spec.ts'])
  const renamedPlan = planVerification({ cwd: renamed.root })
  assert.ok(renamedPlan.checks.includes('build'))
  assert.ok(renamedPlan.browserTests.includes('tests/browser/gamma.spec.ts'))
  assert.ok(renamedPlan.commands.includes('pnpm build'))
})

test('browser fixtures, i18n auto browser, and multi-module unions include build and expanded tests', (t) => {
  const fixtureMap = baseMap()
  fixtureMap.modules = [
    {
      id: 'fixture',
      description: 'Fixture browser module',
      source: ['tests/fixtures/**'],
      nodeTests: [],
      browserTests: ['tests/browser/alpha.spec.ts'],
      related: [],
      checks: [],
    },
  ]
  const fixtureRepo = makeRepo(t, { map: fixtureMap, files: { 'tests/fixtures/data.json': '{"value":1}\n' } })
  write(fixtureRepo.root, 'tests/fixtures/data.json', '{"value":2}\n')
  const fixturePlan = planVerification({ cwd: fixtureRepo.root })
  assert.equal(fixturePlan.fullFallback, false)
  assert.deepEqual(fixturePlan.checks, ['build'])
  assert.deepEqual(fixturePlan.browserTests, ['tests/browser/alpha.spec.ts'])

  const i18nMap = baseMap()
  i18nMap.modules = [
    {
      id: 'alpha',
      description: 'Alpha module',
      source: ['src/alpha/**'],
      nodeTests: ['tests/alpha.test.ts'],
      browserTests: [],
      related: [],
      checks: ['i18n'],
    },
  ]
  const i18nRepo = makeRepo(t, { map: i18nMap })
  write(i18nRepo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const i18nPlan = planVerification({ cwd: i18nRepo.root })
  assert.equal(i18nPlan.fullFallback, false)
  assert.deepEqual(i18nPlan.checks, ['build', 'i18n'])
  assert.deepEqual(i18nPlan.nodeTests, ['tests/alpha.test.ts', 'tests/i18n.test.ts'])
  assert.deepEqual(i18nPlan.browserTests, ['tests/browser/language.spec.ts'])
  assert.ok(i18nPlan.commands.includes('pnpm build'))
  assert.ok(i18nPlan.commands.includes('node --test tests/alpha.test.ts tests/i18n.test.ts'))
  assert.ok(i18nPlan.commands.some(command => command.includes('browser-tests.ts') && command.includes('tests/browser/language.spec.ts')))
  assert.ok(!i18nPlan.commands.some(command => command.includes('--test tests/i18n.test.ts tests/browser/language.spec.ts')))

  const unionRepo = makeRepo(t)
  write(unionRepo.root, 'src/beta/b.ts', 'export const beta = 2\n')
  const unionPlan = planVerification({ cwd: unionRepo.root })
  assert.equal(unionPlan.fullFallback, false)
  assert.deepEqual(unionPlan.modules, ['beta', 'gamma'])
  assert.deepEqual(unionPlan.checks, ['build', 'i18n', 'style'])
  assert.deepEqual(unionPlan.nodeTests, ['tests/beta.test.ts', 'tests/gamma.test.ts', 'tests/i18n.test.ts'])
  assert.deepEqual(unionPlan.browserTests, ['tests/browser/beta.spec.ts', 'tests/browser/language.spec.ts'])
  assert.deepEqual([...new Set(unionPlan.nodeTests)], unionPlan.nodeTests)
  assert.deepEqual([...new Set(unionPlan.browserTests)], unionPlan.browserTests)
})

test('estimates reflect the auto-added build check and mark a missing build duration partial', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'tests/browser/alpha.spec.ts', "import test from 'node:test'\ntest('changed', () => {})\n")
  const missing = planVerification({
    cwd: repo.root,
    durations: { browser: { 'tests/browser/alpha.spec.ts': 2000 }, checks: { style: 100 } },
  })
  assert.deepEqual(missing.checks, ['build'])
  assert.equal(missing.estimates.status, 'partial')
  assert.equal(missing.estimates.checksMs, null)
  assert.equal(missing.estimates.totalMs, null)
  assert.match(missing.estimates.reason ?? '', /build/)

  const complete = planVerification({
    cwd: repo.root,
    durations: { browser: { 'tests/browser/alpha.spec.ts': 2000 }, checks: { build: 500 } },
  })
  assert.equal(complete.estimates.status, 'complete')
  assert.equal(complete.estimates.checksMs, 500)
  assert.equal(complete.estimates.totalMs, 2500)
})

test('--no-browser does not add build for browser-only changes but keeps needed checks', (t) => {
  const browserOnly = makeRepo(t)
  write(browserOnly.root, 'tests/browser/alpha.spec.ts', "import test from 'node:test'\ntest('changed', () => {})\n")
  const browserOnlyPlan = planVerification({ cwd: browserOnly.root, noBrowser: true })
  assert.deepEqual(browserOnlyPlan.browserTests, [])
  assert.deepEqual(browserOnlyPlan.checks, [])
  assert.deepEqual(browserOnlyPlan.nodeTests, [])
  assert.deepEqual(browserOnlyPlan.commands, [])
  assert.ok(browserOnlyPlan.skippedScope.some(item => item.includes('tests/browser/alpha.spec.ts')))

  const checked = makeRepo(t)
  write(checked.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const checkedPlan = planVerification({ cwd: checked.root, noBrowser: true })
  assert.deepEqual(checkedPlan.checks, ['build', 'i18n', 'style'])
  assert.deepEqual(checkedPlan.browserTests, [])
  assert.ok(checkedPlan.nodeTests.includes('tests/i18n.test.ts'))
  assert.ok(checkedPlan.commands.includes('pnpm build'))
})

test('full fallback commands run full node/browser entries without duplicate i18n commands', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'shared/core.ts', 'export const core = 2\n')
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.fullFallback, true)
  assert.deepEqual(plan.checks, ['build', 'i18n', 'style'])
  assert.deepEqual(plan.nodeTests, [
    'tests/alpha.test.ts',
    'tests/beta.test.ts',
    'tests/browser-test-sample.test.ts',
    'tests/docs-language.test.ts',
    'tests/feature-docs.test.ts',
    'tests/gamma.test.ts',
    'tests/i18n.test.ts',
    'tests/tooling.test.ts',
  ].sort())
  assert.deepEqual(plan.browserTests, [
    'tests/browser/alpha.spec.ts',
    'tests/browser/beta.spec.ts',
    'tests/browser/language.spec.ts',
  ].sort())
  assert.deepEqual(plan.commands, ['pnpm build', 'pnpm style:check', 'pnpm test', 'pnpm test:browser:serial'])

  const noBrowserPlan = planVerification({ cwd: repo.root, noBrowser: true })
  assert.deepEqual(noBrowserPlan.checks, ['build', 'i18n', 'style'])
  assert.deepEqual(noBrowserPlan.browserTests, [])
  assert.deepEqual(noBrowserPlan.commands, ['pnpm build', 'pnpm style:check', 'pnpm test'])
  assert.ok(noBrowserPlan.remainingFormal.includes('full browser acceptance (pnpm test:browser:serial)'))
})

test('unborn initial branch supports default working-tree discovery without mutating Git', (t) => {
  const empty = makeRepo(t, {
    commit: false,
    skipDefaults: true,
    map: minimalMap(),
    ignorePaths: ['/scripts/verification-map.json'],
  })
  const emptyPlan = planVerification({ cwd: empty.root })
  assert.equal(emptyPlan.mode, 'working-tree')
  assert.equal(emptyPlan.clean, true)
  assert.deepEqual(emptyPlan.files, [])
  assert.match(emptyPlan.note ?? '', /unborn/i)

  const repo = makeRepo(t, {
    commit: false,
    skipDefaults: true,
    map: minimalMap(),
    ignorePaths: ['/scripts/verification-map.json', 'ignored.log'],
  })
  write(repo.root, 'ignored.log', 'keep me\n')
  write(repo.root, 'src/staged.ts', 'export const staged = 1\n')
  git(repo.root, ['add', 'src/staged.ts'])
  write(repo.root, 'src/both.ts', 'export const both = 1\n')
  git(repo.root, ['add', 'src/both.ts'])
  write(repo.root, 'src/both.ts', 'export const both = 2\n')
  write(repo.root, 'src/untracked.ts', 'export const untracked = 1\n')
  write(repo.root, 'docs/notes.md', '# Notes\n')

  const before = snapshot(repo.root)
  const plan = planVerification({ cwd: repo.root })
  const after = snapshot(repo.root)
  const statusAfter = git(repo.root, ['status', '--porcelain=v1', '--untracked-files=all'])
  assert.deepEqual(after, before, 'unborn planning must not modify Git state, index, config, or working tree')
  assert.match(statusAfter, /(?:^|\n)A  src\/staged\.ts(?:\n|$)/)
  assert.match(statusAfter, /(?:^|\n)AM src\/both\.ts(?:\n|$)/)
  assert.match(statusAfter, /(?:^|\n)\?\? src\/untracked\.ts(?:\n|$)/)
  assert.equal(plan.mode, 'working-tree')
  assert.equal(plan.clean, false)

  const byPath = new Map(plan.files.map(file => [file.path, file]))
  assert.equal(byPath.get('src/staged.ts')?.status, 'added')
  assert.equal(plan.files.filter(file => file.path === 'src/both.ts').length, 1)
  assert.equal(byPath.get('src/both.ts')?.status, 'added')
  assert.equal(byPath.get('src/untracked.ts')?.status, 'untracked')
  assert.equal(plan.files.some(file => file.path === 'ignored.log'), false)
  assert.equal(existsSync(join(repo.root, 'ignored.log')), true)
  assert.equal(readFileSync(join(repo.root, 'ignored.log'), 'utf8'), 'keep me\n')

  const head = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd: repo.root, encoding: 'utf8', windowsHide: true,
  })
  assert.notEqual(head.status, 0, 'planning must not create an initial commit')
})

test('unborn compatibility rejects corrupt HEAD and history modes without history', (t) => {
  const corrupt = makeRepo(t, {
    commit: false,
    skipDefaults: true,
    map: minimalMap(),
    ignorePaths: ['/scripts/verification-map.json'],
  })
  write(corrupt.root, '.git/HEAD', 'not a valid HEAD\n')
  const corruptError = expectError(() => planVerification({ cwd: corrupt.root }))
  assert.equal(corruptError.exitCode, 2)

  const noHistory = makeRepo(t, {
    commit: false,
    skipDefaults: true,
    map: minimalMap(),
    ignorePaths: ['/scripts/verification-map.json'],
  })
  const before = snapshot(noHistory.root)
  expectError(() => planVerification({ cwd: noHistory.root, base: 'HEAD' }), 'GIT_NO_HEAD')
  expectError(() => planVerification({ cwd: noHistory.root, commit: 'HEAD' }), 'GIT_NO_HEAD')
  expectError(() => planVerification({ cwd: noHistory.root, range: 'HEAD~1..HEAD' }), 'GIT_NO_HEAD')
  assert.deepEqual(snapshot(noHistory.root), before)
})

test('default discovery supports detached HEAD and linked worktrees', (t) => {
  const repo = makeRepo(t)
  git(repo.root, ['checkout', '-q', '--detach', 'HEAD'])
  write(repo.root, 'src/alpha/a.ts', 'export const alpha = 3\n')
  const detachedPlan = planVerification({ cwd: repo.root })
  assert.equal(detachedPlan.mode, 'working-tree')
  assert.ok(detachedPlan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'modified'))
  assert.ok(detachedPlan.modules.includes('alpha'))

  const worktreeParent = mkdtempSync(join(tmpdir(), 'octoday-v04-wt-'))
  const worktreeRoot = join(worktreeParent, 'wt')
  t.after(() => rmSync(worktreeParent, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }))
  git(repo.root, ['worktree', 'add', '-q', '--detach', worktreeRoot, 'HEAD'])
  write(worktreeRoot, 'src/alpha/a.ts', 'export const alpha = 4\n')
  const worktreePlan = planVerification({ cwd: worktreeRoot })
  assert.equal(worktreePlan.mode, 'working-tree')
  assert.ok(worktreePlan.files.some(file => file.path === 'src/alpha/a.ts' && file.status === 'modified'))
  assert.ok(worktreePlan.modules.includes('alpha'))
})

test('--out rejects existing files, directories, protected paths, aliases, and missing parents', (t) => {
  const repo = makeRepo(t)
  write(repo.root, 'verification/v04/raw/plan-current.json', '{"existing":true}\n')
  write(repo.root, 'empty-report.json', '')
  mkdirSync(join(repo.root, 'existing-report'), { recursive: true })
  write(repo.root, 'existing-report/sentinel.txt', 'keep\n')
  const before = snapshot(repo.root)
  const unchangedFiles = [
    'README.md',
    'src/alpha/a.ts',
    'package.json',
    'scripts/verification-map.json',
    'verification/v04/raw/plan-current.json',
    'empty-report.json',
    'existing-report/sentinel.txt',
  ]
  const beforeHashes = new Map(unchangedFiles.map(file => [file, sha256(join(repo.root, file))]))

  const runOut = (out: string) => spawnSync(process.execPath, [script, '--json', '--out', out], {
    cwd: repo.root, encoding: 'utf8', windowsHide: true,
  })
  const existingTargets = [
    'README.md',
    'src/alpha/a.ts',
    'package.json',
    'scripts/verification-map.json',
    'verification/v04/raw/plan-current.json',
    'empty-report.json',
    'existing-report',
    './README.md',
    'nested/../README.md',
    join(repo.root, 'README.md'),
  ]
  if (process.platform === 'win32' || process.platform === 'darwin') existingTargets.push('README.MD')
  if (process.platform === 'win32') existingTargets.push('README.md.')
  for (const target of existingTargets) {
    const result = runOut(target)
    assert.equal(result.status, 2, `${target}: ${result.stderr}`)
    assert.equal(result.stdout, '', target)
    assert.match(result.stderr, /verify-change: (?:OUT_EXISTS|OUT_PROTECTED|INVALID_OUT):/i, target)
  }

  for (const target of ['src/new-output.json', 'scripts/new-report.json', '.git/new-output.json', 'package-lock.json']) {
    const result = runOut(target)
    assert.equal(result.status, 2, `${target}: ${result.stderr}`)
    assert.match(result.stderr, /OUT_PROTECTED|protected/i, target)
    assert.equal(existsSync(join(repo.root, target)), false, target)
  }

  const missingParent = runOut(join(repo.root, 'missing-parent', 'plan.json'))
  assert.equal(missingParent.status, 2)
  assert.match(missingParent.stderr, /OUT_PARENT_MISSING|parent directory does not exist/i)
  assert.equal(existsSync(join(repo.root, 'missing-parent')), false)

  for (const [file, hash] of beforeHashes) {
    assert.equal(sha256(join(repo.root, file)), hash, `${file} must be unchanged`)
  }
  assert.deepEqual(snapshot(repo.root), before, 'failed --out calls must not mutate files or Git state')
})

test('--out rejects symlink and junction targets and aliases without overwriting targets', (t) => {
  const repo = makeRepo(t)
  const readmeHash = sha256(join(repo.root, 'README.md'))
  const links: string[] = []
  t.after(() => {
    for (const link of links.reverse()) removeLink(link)
  })
  const realDir = join(repo.root, 'real-report-target')
  mkdirSync(realDir, { recursive: true })
  write(repo.root, 'real-report-target/existing.json', '{"keep":true}\n')
  const junction = join(repo.root, 'report-junction')
  let junctionCreated = false
  try {
    symlinkSync(realDir, junction, process.platform === 'win32' ? 'junction' : 'dir')
    junctionCreated = true
    links.push(junction)
  } catch {
    // Some platforms require privileges for links; the test still covers any link we can create.
  }
  assert.ok(junctionCreated, 'a directory symlink/junction could not be created on this platform')

  const runOut = (out: string) => spawnSync(process.execPath, [script, '--json', '--out', out], {
    cwd: repo.root, encoding: 'utf8', windowsHide: true,
  })
  const targetJunction = runOut(junction)
  assert.equal(targetJunction.status, 2)
  assert.match(targetJunction.stderr, /OUT_EXISTS|existing|overwrite/i)

  const throughJunction = runOut(join(junction, 'existing.json'))
  assert.equal(throughJunction.status, 2)
  assert.match(throughJunction.stderr, /OUT_EXISTS|existing|overwrite/i)
  assert.equal(readFileSync(join(realDir, 'existing.json'), 'utf8'), '{"keep":true}\n')

  const srcJunction = join(repo.root, 'src-junction')
  let srcJunctionCreated = false
  try {
    symlinkSync(join(repo.root, 'src'), srcJunction, process.platform === 'win32' ? 'junction' : 'dir')
    srcJunctionCreated = true
    links.push(srcJunction)
  } catch {
    // Optional on platforms that cannot create links.
  }
  if (srcJunctionCreated) {
    const protectedAlias = runOut(join(srcJunction, 'new-output.json'))
    assert.equal(protectedAlias.status, 2)
    assert.match(protectedAlias.stderr, /OUT_PROTECTED|protected/i)
    assert.equal(existsSync(join(repo.root, 'src', 'new-output.json')), false)
  }

  const fileLink = join(repo.root, 'readme-link.json')
  let fileLinkCreated = false
  try {
    symlinkSync(join(repo.root, 'README.md'), fileLink, 'file')
    fileLinkCreated = true
    links.push(fileLink)
  } catch {
    // Optional on platforms that cannot create file symlinks.
  }
  if (fileLinkCreated) {
    const fileAlias = runOut(fileLink)
    assert.equal(fileAlias.status, 2)
    assert.match(fileAlias.stderr, /OUT_EXISTS|existing|overwrite/i)
  }
  assert.equal(sha256(join(repo.root, 'README.md')), readmeHash)
})

test('--out creates a new file exclusively and concurrent creators yield one winner', async (t) => {
  const repo = makeRepo(t)
  const outDir = mkdtempSync(join(tmpdir(), 'octoday-v04-outdir-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }))

  const invalidPlanOut = join(outDir, 'invalid-plan.json')
  const invalid = spawnSync(process.execPath, [script, '--base', 'does-not-exist', '--out', invalidPlanOut], {
    cwd: repo.root, encoding: 'utf8', windowsHide: true,
  })
  assert.equal(invalid.status, 2)
  assert.equal(existsSync(invalidPlanOut), false, 'planning failure must not create --out')

  const target = join(outDir, 'plan.json')
  const first = spawnSync(process.execPath, [script, '--json', '--out', target], {
    cwd: repo.root, encoding: 'utf8', windowsHide: true,
  })
  assert.equal(first.status, 0, first.stderr)
  assert.equal(first.stderr, '')
  const written = readFileSync(target, 'utf8')
  assert.equal(written, first.stdout)
  assert.equal(JSON.parse(written).schemaVersion, 1)
  const writtenHash = sha256(target)

  const second = spawnSync(process.execPath, [script, '--json', '--out', target], {
    cwd: repo.root, encoding: 'utf8', windowsHide: true,
  })
  assert.equal(second.status, 2)
  assert.match(second.stderr, /OUT_EXISTS|existing|overwrite/i)
  assert.equal(second.stdout, '')
  assert.equal(sha256(target), writtenHash)

  const concurrent = join(outDir, 'concurrent.json')
  const results = await Promise.all([
    runCliProcess(['--json', '--out', concurrent], repo.root),
    runCliProcess(['--json', '--out', concurrent], repo.root),
  ])
  const codes = results.map(result => result.status).sort((left, right) => (left ?? 99) - (right ?? 99))
  assert.deepEqual(codes, [0, 2])
  const winner = results.find(result => result.status === 0)
  const loser = results.find(result => result.status === 2)
  assert.ok(winner)
  assert.ok(loser)
  assert.equal(loser.stdout, '')
  assert.match(loser.stderr, /OUT_EXISTS|existing|overwrite/i)
  const concurrentContent = readFileSync(concurrent, 'utf8')
  assert.equal(concurrentContent, winner.stdout)
  assert.equal(JSON.parse(concurrentContent).schemaVersion, 1)
  assert.deepEqual(readdirSync(outDir).sort(), ['concurrent.json', 'plan.json'])
})

test('deleted tests are discovered independently of current map references', (t) => {
  const kept = makeRepo(t)
  const keptHead = git(kept.root, ['rev-parse', 'HEAD'])
  rmSync(join(kept.root, 'tests/beta.test.ts'))
  const keptPlan = planVerification({ cwd: kept.root })
  const keptDeleted = keptPlan.deletedTests.find(item => item.path === 'tests/beta.test.ts')
  assert.ok(keptDeleted)
  assert.equal(keptDeleted.disposition, 'requires-owner-disposition')
  assert.equal(keptDeleted.resolved, false)
  assert.equal(keptDeleted.oldPath, 'tests/beta.test.ts')
  assert.deepEqual(keptDeleted.owners, ['module beta'])
  assert.equal(keptDeleted.owner, 'module beta')
  assert.equal(keptDeleted.category, 'node')
  assert.equal(keptDeleted.deletedAtBase, keptHead)
  assert.ok(keptDeleted.action?.includes('tests/beta.test.ts'))
  assert.equal(keptDeleted.newPath, undefined)
  assert.equal(keptDeleted.replacement, undefined)
  assert.ok(keptPlan.modules.includes('beta'))
  assert.ok(keptPlan.skippedScope.some(item => item.includes('tests/beta.test.ts')))
  assert.ok(keptPlan.warnings.some(item => item.includes('tests/beta.test.ts')))

  const removed = makeRepo(t)
  const removedHead = git(removed.root, ['rev-parse', 'HEAD'])
  rmSync(join(removed.root, 'tests/alpha.test.ts'))
  const map = baseMap()
  map.modules[0].nodeTests = []
  write(removed.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const plan = planVerification({ cwd: removed.root })
  const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(item)
  assert.equal(item.disposition, 'requires-owner-disposition')
  assert.equal(item.resolved, false)
  assert.equal(item.oldPath, 'tests/alpha.test.ts')
  assert.ok(item.owners.includes('module alpha'), JSON.stringify(item))
  assert.ok(item.owner.includes('module alpha'))
  assert.equal(item.deletedAtBase, removedHead)
  assert.equal(plan.comparisonBase, removedHead)
  assert.match(item.action ?? '', /verification-map|replacement|disposition/i)
  assert.equal(plan.fullFallback, true)
  assert.ok(plan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))
  assert.ok(plan.warnings.some(entry => entry.includes('tests/alpha.test.ts')))
})

test('deleting a test and adding an unrelated replacement does not infer replacement from map edits', (t) => {
  const repo = makeRepo(t)
  const head = git(repo.root, ['rev-parse', 'HEAD'])
  rmSync(join(repo.root, 'tests/alpha.test.ts'))
  write(repo.root, 'tests/unrelated-replacement.test.ts', "// Unrelated replacement fixture\nconst values = [1, 2, 3]\nfor (const value of values) { if (value < 0) throw new Error('bad') }\n")
  git(repo.root, ['add', 'tests/unrelated-replacement.test.ts'])
  const map = baseMap()
  map.modules[0].nodeTests = ['tests/unrelated-replacement.test.ts']
  write(repo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.files.some(file => file.path === 'tests/alpha.test.ts' && file.status === 'deleted'))
  assert.ok(plan.files.some(file => file.path === 'tests/unrelated-replacement.test.ts' && file.status === 'added'))
  assert.ok(!plan.files.some(file => file.status === 'renamed' || file.status === 'renamed-from'))
  const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(item)
  assert.equal(item.disposition, 'requires-owner-disposition')
  assert.equal(item.resolved, false)
  assert.equal(item.newPath, undefined)
  assert.equal(item.replacement, undefined)
  assert.ok(item.owners.includes('module alpha'))
  assert.equal(item.deletedAtBase, head)
  assert.ok(plan.nodeTests.includes('tests/unrelated-replacement.test.ts'))
  assert.ok(plan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))
})

test('staged and unstaged mixed test deletions and map edits retain the old owner gap', (t) => {
  const stagedDelete = makeRepo(t)
  const stagedHead = git(stagedDelete.root, ['rev-parse', 'HEAD'])
  git(stagedDelete.root, ['rm', '-q', 'tests/alpha.test.ts'])
  const mapA = baseMap()
  mapA.modules[0].nodeTests = []
  write(stagedDelete.root, 'scripts/verification-map.json', `${JSON.stringify(mapA, null, 2)}\n`)
  const planA = planVerification({ cwd: stagedDelete.root })
  const itemA = planA.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(itemA)
  assert.equal(itemA.disposition, 'requires-owner-disposition')
  assert.ok(itemA.owners.includes('module alpha'))
  assert.equal(itemA.deletedAtBase, stagedHead)
  assert.ok(planA.files.some(file => file.path === 'tests/alpha.test.ts' && file.status === 'deleted'))
  assert.ok(planA.files.some(file => file.path === 'scripts/verification-map.json' && file.status === 'modified'))
  assert.equal(planA.fullFallback, true)

  const stagedMap = makeRepo(t)
  const stagedMapHead = git(stagedMap.root, ['rev-parse', 'HEAD'])
  rmSync(join(stagedMap.root, 'tests/alpha.test.ts'))
  const mapB = baseMap()
  mapB.modules[0].nodeTests = []
  write(stagedMap.root, 'scripts/verification-map.json', `${JSON.stringify(mapB, null, 2)}\n`)
  git(stagedMap.root, ['add', 'scripts/verification-map.json'])
  const planB = planVerification({ cwd: stagedMap.root })
  const itemB = planB.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(itemB)
  assert.equal(itemB.disposition, 'requires-owner-disposition')
  assert.ok(itemB.owners.includes('module alpha'))
  assert.equal(itemB.deletedAtBase, stagedMapHead)
  assert.ok(planB.files.some(file => file.path === 'tests/alpha.test.ts' && file.status === 'deleted'))
  assert.ok(planB.files.some(file => file.path === 'scripts/verification-map.json' && file.status === 'modified'))
  assert.equal(planB.fullFallback, true)
})

test('removing a mapping reference for an existing test reports a map mismatch, not a test deletion', (t) => {
  const repo = makeRepo(t)
  const map = baseMap()
  map.modules[0].nodeTests = []
  write(repo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.fullFallback, true)
  assert.ok(!plan.files.some(file => file.path === 'tests/alpha.test.ts'))
  assert.ok(!plan.deletedTests.some(item => item.path === 'tests/alpha.test.ts'))
  assert.ok(plan.unclassifiedTests.includes('tests/alpha.test.ts'))
  assert.ok(plan.warnings.some(warning => /mismatch/i.test(warning) && warning.includes('tests/alpha.test.ts')))
})

test('plain rename and cross-module move with map updates are verified replacements', (t) => {
  const plain = makeRepo(t)
  const plainHead = git(plain.root, ['rev-parse', 'HEAD'])
  git(plain.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  const plainMap = baseMap()
  plainMap.modules[0].nodeTests = ['tests/alpha-renamed.test.ts']
  write(plain.root, 'scripts/verification-map.json', `${JSON.stringify(plainMap, null, 2)}\n`)
  const plainPlan = planVerification({ cwd: plain.root })
  const plainItem = plainPlan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(plainItem)
  assert.equal(plainItem.disposition, 'replacement-verified')
  assert.equal(plainItem.resolved, true)
  assert.equal(plainItem.oldPath, 'tests/alpha.test.ts')
  assert.equal(plainItem.newPath, 'tests/alpha-renamed.test.ts')
  assert.equal(plainItem.replacement, 'tests/alpha-renamed.test.ts')
  assert.deepEqual(plainItem.owners, ['module alpha'])
  assert.equal(plainItem.deletedAtBase, plainHead)
  assert.equal(plainItem.action, null)
  assert.ok(!plainPlan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))
  assert.ok(!plainPlan.warnings.some(entry => entry.includes('tests/alpha.test.ts')))
  assert.ok(plainPlan.nodeTests.includes('tests/alpha-renamed.test.ts'))

  const cross = makeRepo(t)
  const crossHead = git(cross.root, ['rev-parse', 'HEAD'])
  git(cross.root, ['mv', 'tests/alpha.test.ts', 'tests/beta-moved.test.ts'])
  const crossMap = baseMap()
  crossMap.modules[0].nodeTests = []
  crossMap.modules[1].nodeTests.push('tests/beta-moved.test.ts')
  write(cross.root, 'scripts/verification-map.json', `${JSON.stringify(crossMap, null, 2)}\n`)
  const crossPlan = planVerification({ cwd: cross.root })
  const crossItem = crossPlan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(crossItem)
  assert.equal(crossItem.disposition, 'replacement-verified')
  assert.equal(crossItem.resolved, true)
  assert.equal(crossItem.newPath, 'tests/beta-moved.test.ts')
  assert.equal(crossItem.deletedAtBase, crossHead)
  assert.ok(crossItem.owners.includes('module alpha'))
  assert.ok(!crossPlan.unclassifiedTests.includes('tests/beta-moved.test.ts'))
  assert.ok(crossPlan.nodeTests.includes('tests/beta-moved.test.ts'))
})

test('unverifiable Git renames stay unresolved with actionable guidance', (t) => {
  const unmapped = makeRepo(t)
  const unmappedHead = git(unmapped.root, ['rev-parse', 'HEAD'])
  git(unmapped.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-moved.test.ts'])
  const unmappedMap = baseMap()
  unmappedMap.modules[0].nodeTests = []
  write(unmapped.root, 'scripts/verification-map.json', `${JSON.stringify(unmappedMap, null, 2)}\n`)
  const plan = planVerification({ cwd: unmapped.root })
  assert.ok(plan.files.some(file => file.status === 'renamed' && file.path === 'tests/alpha-moved.test.ts'))
  const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(item)
  assert.equal(item.disposition, 'requires-owner-disposition')
  assert.equal(item.resolved, false)
  assert.equal(item.newPath, undefined)
  assert.equal(item.replacement, undefined)
  assert.ok(item.action?.includes('tests/alpha-moved.test.ts'))
  assert.ok(item.owners.includes('module alpha'))
  assert.equal(item.deletedAtBase, unmappedHead)
  assert.ok(plan.unclassifiedTests.includes('tests/alpha-moved.test.ts'))
  assert.ok(plan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))

  const nonRunnable = makeRepo(t)
  git(nonRunnable.root, ['mv', 'tests/gamma.test.ts', 'docs/gamma-moved.txt'])
  const nonRunnableMap = baseMap()
  nonRunnableMap.modules[2].nodeTests = ['tests/i18n.test.ts']
  write(nonRunnable.root, 'scripts/verification-map.json', `${JSON.stringify(nonRunnableMap, null, 2)}\n`)
  const plan2 = planVerification({ cwd: nonRunnable.root })
  const item2 = plan2.deletedTests.find(entry => entry.path === 'tests/gamma.test.ts')
  assert.ok(item2)
  assert.equal(item2.disposition, 'requires-owner-disposition')
  assert.equal(item2.resolved, false)
  assert.equal(item2.newPath, undefined)
  assert.ok(item2.action?.includes('docs/gamma-moved.txt'))
})

test('deleted node, browser, and collaboration tests are detected from the comparison base inventory', (t) => {
  const initialMap = baseMap()
  initialMap.modules[0].nodeTests.push('verification/collaboration/guest.test.ts')
  const repo = makeRepo(t, {
    map: initialMap,
    files: { 'verification/collaboration/guest.test.ts': "import test from 'node:test'\ntest('collaboration guest', () => {})\n" },
  })
  const head = git(repo.root, ['rev-parse', 'HEAD'])
  rmSync(join(repo.root, 'tests/alpha.test.ts'))
  rmSync(join(repo.root, 'tests/browser/alpha.spec.ts'))
  rmSync(join(repo.root, 'verification/collaboration/guest.test.ts'))
  const map = baseMap()
  map.modules[0].nodeTests = []
  map.modules[0].browserTests = []
  write(repo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const plan = planVerification({ cwd: repo.root })
  const byPath = new Map(plan.deletedTests.map(item => [item.path, item]))
  for (const [path, category, owner] of [
    ['tests/alpha.test.ts', 'node', 'module alpha'],
    ['tests/browser/alpha.spec.ts', 'browser', 'module alpha'],
    ['verification/collaboration/guest.test.ts', 'collaboration', 'module alpha'],
  ] as const) {
    const item = byPath.get(path)
    assert.ok(item, `missing deleted disposition for ${path}: ${JSON.stringify(plan.deletedTests)}`)
    assert.equal(item.category, category)
    assert.equal(item.disposition, 'requires-owner-disposition')
    assert.equal(item.resolved, false)
    assert.ok(item.owners.includes(owner), `${path}: ${JSON.stringify(item.owners)}`)
    assert.equal(item.deletedAtBase, head)
  }
  assert.ok(plan.skippedScope.some(entry => entry.includes('verification/collaboration/guest.test.ts')))
  assert.ok(plan.warnings.some(entry => entry.includes('tests/browser/alpha.spec.ts')))
})

test('missing or invalid comparison base map falls back to base test inventory and retains the deletion gap', (t) => {
  const missing = makeRepo(t, { ignorePaths: ['/scripts/verification-map.json'] })
  const missingHead = git(missing.root, ['rev-parse', 'HEAD'])
  assert.notEqual(spawnSync('git', ['cat-file', '-e', `${missingHead}:scripts/verification-map.json`], {
    cwd: missing.root, windowsHide: true,
  }).status, 0)
  const missingMap = baseMap()
  missingMap.modules[0].nodeTests = []
  write(missing.root, 'scripts/verification-map.json', `${JSON.stringify(missingMap, null, 2)}\n`)
  rmSync(join(missing.root, 'tests/alpha.test.ts'))
  const missingPlan = planVerification({ cwd: missing.root })
  const missingItem = missingPlan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(missingItem)
  assert.equal(missingItem.disposition, 'requires-owner-disposition')
  assert.equal(missingItem.resolved, false)
  assert.equal(missingItem.deletedAtBase, missingHead)
  assert.equal(missingItem.owner, 'unknown')
  assert.deepEqual(missingItem.owners, [])
  assert.ok(missingPlan.warnings.some(warning =>
    /missing/i.test(warning) && warning.includes('scripts/verification-map.json') && warning.includes(missingHead)))
  assert.ok(missingPlan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))

  const invalid = makeRepo(t, { mapText: '{"version":1,"modules":' })
  const invalidHead = git(invalid.root, ['rev-parse', 'HEAD'])
  const invalidMap = baseMap()
  invalidMap.modules[0].nodeTests = []
  write(invalid.root, 'scripts/verification-map.json', `${JSON.stringify(invalidMap, null, 2)}\n`)
  rmSync(join(invalid.root, 'tests/alpha.test.ts'))
  const invalidPlan = planVerification({ cwd: invalid.root })
  const invalidItem = invalidPlan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(invalidItem)
  assert.equal(invalidItem.disposition, 'requires-owner-disposition')
  assert.equal(invalidItem.owner, 'unknown')
  assert.equal(invalidItem.deletedAtBase, invalidHead)
  assert.ok(invalidPlan.warnings.some(warning =>
    /invalid/i.test(warning) && warning.includes('scripts/verification-map.json')))
  assert.ok(invalidPlan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))
})

test('base, commit, range, explicit, and root modes detect deleted tests from the right comparison base', (t) => {
  const repo = makeRepo(t)
  const rootSha = git(repo.root, ['rev-parse', 'HEAD'])
  rmSync(join(repo.root, 'tests/alpha.test.ts'))
  const map = baseMap()
  map.modules[0].nodeTests = []
  write(repo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'delete alpha test and map reference'])

  for (const [label, options] of [
    ['base', { base: 'HEAD~1' }],
    ['commit', { commit: 'HEAD' }],
    ['range', { range: 'HEAD~1..HEAD' }],
  ] as const) {
    const plan = planVerification({ cwd: repo.root, ...options })
    assert.equal(plan.comparisonBase, rootSha, label)
    const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
    assert.ok(item, `${label}: ${JSON.stringify(plan.deletedTests)}`)
    assert.equal(item.disposition, 'requires-owner-disposition', label)
    assert.ok(item.owners.includes('module alpha'), label)
    assert.equal(item.deletedAtBase, rootSha, label)
    assert.ok(plan.fullFallback, label)
  }

  const rootPlan = planVerification({ cwd: repo.root, commit: rootSha })
  assert.equal(rootPlan.comparisonBase, null)
  assert.deepEqual(rootPlan.deletedTests, [])

  const explicitRepo = makeRepo(t)
  const explicitHead = git(explicitRepo.root, ['rev-parse', 'HEAD'])
  rmSync(join(explicitRepo.root, 'tests/alpha.test.ts'))
  const explicitPlan = planVerification({ cwd: explicitRepo.root, files: ['tests/alpha.test.ts'] })
  assert.equal(explicitPlan.mode, 'explicit')
  assert.equal(explicitPlan.comparisonBase, explicitHead)
  assert.deepEqual(explicitPlan.files, [{ path: 'tests/alpha.test.ts', status: 'deleted' }])
  const explicitItem = explicitPlan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(explicitItem)
  assert.equal(explicitItem.disposition, 'requires-owner-disposition')
  assert.ok(explicitItem.owners.includes('module alpha'))
  assert.equal(explicitItem.deletedAtBase, explicitHead)
})

test('deleted test detection works in linked worktrees', (t) => {
  const repo = makeRepo(t)
  const head = git(repo.root, ['rev-parse', 'HEAD'])
  const parent = mkdtempSync(join(tmpdir(), 'octoday-v04-delete-wt-'))
  const worktreeRoot = join(parent, 'wt')
  t.after(() => rmSync(parent, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }))
  git(repo.root, ['worktree', 'add', '-q', '--detach', worktreeRoot, 'HEAD'])
  rmSync(join(worktreeRoot, 'tests/beta.test.ts'))
  const map = baseMap()
  map.modules[1].nodeTests = []
  write(worktreeRoot, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const plan = planVerification({ cwd: worktreeRoot })
  const item = plan.deletedTests.find(entry => entry.path === 'tests/beta.test.ts')
  assert.ok(item)
  assert.equal(item.disposition, 'requires-owner-disposition')
  assert.ok(item.owners.includes('module beta'))
  assert.equal(item.deletedAtBase, head)
  assert.equal(plan.comparisonBase, head)
})

test('unresolved deleted test with valid remaining evidence does not report full_pass or formalComplete', (t) => {
  const repo = makeRepo(t, {
    files: {
      'scripts/check-styles.ts': 'export {}\n',
      'scripts/run-regression-tests.ts': 'export {}\n',
      'scripts/browser-tests.ts': 'export {}\n',
    },
  })
  rmSync(join(repo.root, 'tests/beta.test.ts'))
  const map = baseMap()
  map.modules[1].nodeTests = []
  write(repo.root, 'scripts/verification-map.json', `${JSON.stringify(map, null, 2)}\n`)
  const plan = planVerification({ cwd: repo.root })
  assert.equal(plan.fullFallback, true)
  const deleted = plan.deletedTests.find(entry => entry.path === 'tests/beta.test.ts')
  assert.ok(deleted)
  assert.equal(deleted.disposition, 'requires-owner-disposition')
  assert.equal(deleted.resolved, false)

  const recorder = makeVerificationRecorder()
  const report = executeVerification(plan, { cwd: repo.root, hooks: recorder.hooks })
  assert.equal(report.plan.deletedTests.some(entry =>
    entry.path === 'tests/beta.test.ts' && entry.disposition === 'requires-owner-disposition'), true)
  assert.equal(report.coverageGap.unresolved, true)
  assert.ok(report.coverageGap.unresolvedReasons.some(reason => reason.includes('tests/beta.test.ts')))
  assert.equal(report.formalComplete, false)
  assert.notEqual(report.status, 'full_pass')
  assert.equal(report.success, false)
  assert.equal(report.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(report.evidence.node.valid, true, JSON.stringify(report.evidence.node))
  assert.equal(report.evidence.node.complete, true)
  assert.equal(report.evidence.browser.valid, true, JSON.stringify(report.evidence.browser))
  assert.equal(report.evidence.browser.formal, true)
})

test('content-identical renames verify Node, browser, collaboration, cross-module, and CRLF/BOM normalization', (t) => {
  assert.equal(normalizeTestContent('\ufeffline one\r\nline two\r\n'), 'line one\nline two\n')
  assert.equal(normalizeTestContent('line one\r\nline two'), 'line one\nline two')

  // Node test with CRLF + UTF-8 BOM in the working tree still matches LF base content.
  const crlfSource = sourceWithCases(['alpha one', 'alpha two'])
  const crlfRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': crlfSource } })
  git(crlfRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  write(crlfRepo.root, 'tests/alpha-renamed.test.ts', `\ufeff${crlfSource.replace(/\n/g, '\r\n')}`)
  const crlfMap = baseMap()
  replaceMappedTest(crlfMap, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(crlfRepo.root, crlfMap)
  const crlfPlan = planVerification({ cwd: crlfRepo.root })
  const crlfItem = crlfPlan.deletedTests.find(item => item.path === 'tests/alpha.test.ts')
  assert.ok(crlfItem)
  assert.equal(crlfItem.disposition, 'replacement-verified')
  assert.equal(crlfItem.resolved, true)
  assert.equal(crlfItem.newPath, 'tests/alpha-renamed.test.ts')
  assert.equal(crlfItem.replacement, 'tests/alpha-renamed.test.ts')
  assert.equal(crlfItem.deletedAtBase, git(crlfRepo.root, ['rev-parse', 'HEAD']))
  assert.deepEqual(crlfItem.owners, ['module alpha'])
  assert.equal(crlfItem.action, null)
  assert.ok(crlfPlan.nodeTests.includes('tests/alpha-renamed.test.ts'))
  assert.ok(!crlfPlan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))
  assert.ok(!crlfPlan.warnings.some(entry => entry.includes('tests/alpha.test.ts')))

  // Cross-module move with identical content.
  const crossSource = sourceWithCases(['cross alpha', 'cross beta'])
  const crossRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': crossSource } })
  git(crossRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/beta-moved.test.ts'])
  const crossMap = baseMap()
  crossMap.modules[0].nodeTests = []
  crossMap.modules[1].nodeTests.push('tests/beta-moved.test.ts')
  writeMap(crossRepo.root, crossMap)
  const crossPlan = planVerification({ cwd: crossRepo.root })
  const crossItem = crossPlan.deletedTests.find(item => item.path === 'tests/alpha.test.ts')
  assert.ok(crossItem)
  assert.equal(crossItem.disposition, 'replacement-verified')
  assert.equal(crossItem.resolved, true)
  assert.equal(crossItem.newPath, 'tests/beta-moved.test.ts')
  assert.ok(crossItem.owners.includes('module alpha'))
  assert.ok(crossPlan.nodeTests.includes('tests/beta-moved.test.ts'))
  assert.ok(!crossPlan.unclassifiedTests.includes('tests/beta-moved.test.ts'))

  // Browser spec rename with identical content.
  const browserRepo = makeRepo(t)
  git(browserRepo.root, ['mv', 'tests/browser/alpha.spec.ts', 'tests/browser/alpha-renamed.spec.ts'])
  const browserMap = baseMap()
  replaceMappedTest(browserMap, 'tests/browser/alpha.spec.ts', 'tests/browser/alpha-renamed.spec.ts')
  writeMap(browserRepo.root, browserMap)
  const browserPlan = planVerification({ cwd: browserRepo.root })
  const browserItem = browserPlan.deletedTests.find(item => item.path === 'tests/browser/alpha.spec.ts')
  assert.ok(browserItem)
  assert.equal(browserItem.category, 'browser')
  assert.equal(browserItem.disposition, 'replacement-verified')
  assert.equal(browserItem.resolved, true)
  assert.equal(browserItem.newPath, 'tests/browser/alpha-renamed.spec.ts')
  assert.ok(browserPlan.browserTests.includes('tests/browser/alpha-renamed.spec.ts'))

  // Collaboration test move with identical content and map update.
  const collaborationSource = sourceWithCases(['collaboration guest'])
  const collaborationMap = baseMap()
  collaborationMap.modules[0].nodeTests.push('verification/collaboration/guest.test.ts')
  const collaborationRepo = makeRepo(t, {
    map: collaborationMap,
    files: { 'verification/collaboration/guest.test.ts': collaborationSource },
  })
  git(collaborationRepo.root, ['mv', 'verification/collaboration/guest.test.ts', 'verification/collaboration/guest-renamed.test.ts'])
  const updatedCollaborationMap = baseMap()
  updatedCollaborationMap.modules[0].nodeTests.push('verification/collaboration/guest-renamed.test.ts')
  writeMap(collaborationRepo.root, updatedCollaborationMap)
  const collaborationPlan = planVerification({ cwd: collaborationRepo.root })
  const collaborationItem = collaborationPlan.deletedTests.find(item => item.path === 'verification/collaboration/guest.test.ts')
  assert.ok(collaborationItem)
  assert.equal(collaborationItem.category, 'collaboration')
  assert.equal(collaborationItem.disposition, 'replacement-verified')
  assert.equal(collaborationItem.resolved, true)
  assert.equal(collaborationItem.newPath, 'verification/collaboration/guest-renamed.test.ts')
})

test('renames with changed content, assertions, skip/todo, or reduced cases stay unresolved', (t) => {
  const sixCases = sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five', 'case six'])
  const changedCases: Array<{ name: string; base: string; target: string; expectRename?: boolean }> = [
    {
      name: 'case count reduction 6 -> 5',
      base: sixCases,
      target: sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five']),
      expectRename: true,
    },
    {
      name: 'removed assertion',
      base: sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five', 'case six']),
      target: sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five', 'case six'])
        .replace("test(\"case one\", () => { assert.equal(1, 1) })", "test(\"case one\", () => {})"),
      expectRename: true,
    },
    {
      name: 'skip/todo',
      base: "import test from 'node:test'\ntest('alpha', () => {})\n",
      target: "import test from 'node:test'\ntest.skip('alpha', () => {})\n",
      expectRename: true,
    },
    {
      name: 'constant assertion',
      base: "import test from 'node:test'\nimport assert from 'node:assert/strict'\nconst value = 2\ntest('alpha', () => { assert.equal(value, 2) })\n",
      target: "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('alpha', () => { assert.ok(true) })\n",
      expectRename: true,
    },
    {
      name: 'content changed with same case count',
      base: sourceWithCases(['case one', 'case two']),
      target: sourceWithCases(['case one', 'case two changed']),
      expectRename: true,
    },
  ]

  for (const changed of changedCases) {
    const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': changed.base } })
    git(repo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
    write(repo.root, 'tests/alpha-renamed.test.ts', changed.target)
    const map = baseMap()
    replaceMappedTest(map, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
    writeMap(repo.root, map)
    git(repo.root, ['add', '-A'])
    const plan = planVerification({ cwd: repo.root })
    const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
    assert.ok(item, `${changed.name}: ${JSON.stringify(plan.deletedTests)}`)
    if (changed.expectRename) {
      assert.ok(plan.files.some(file => file.status === 'renamed' && file.path === 'tests/alpha-renamed.test.ts'), `${changed.name}: ${JSON.stringify(plan.files)}`)
    }
    assertUnresolvedDeleted(plan, 'tests/alpha.test.ts')
    assert.match(item.message, /could not be verified|content|differs/i, changed.name)
  }

  // Cross-module move whose content changed is still unresolved.
  const crossRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': sourceWithCases(['alpha one', 'alpha two']) } })
  git(crossRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/beta-moved.test.ts'])
  write(crossRepo.root, 'tests/beta-moved.test.ts', sourceWithCases(['alpha one', 'alpha two']).replace('assert.equal(1, 1)', 'assert.equal(2, 2)'))
  const crossMap = baseMap()
  crossMap.modules[0].nodeTests = []
  crossMap.modules[1].nodeTests.push('tests/beta-moved.test.ts')
  writeMap(crossRepo.root, crossMap)
  git(crossRepo.root, ['add', '-A'])
  const crossPlan = planVerification({ cwd: crossRepo.root })
  assertUnresolvedDeleted(crossPlan, 'tests/alpha.test.ts')
})

test('unstaged edit after a staged rename stays unresolved even if the staged blob is unchanged', (t) => {
  const source = sourceWithCases(['alpha one', 'alpha two'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': source } })
  git(repo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  write(repo.root, 'tests/alpha-renamed.test.ts', `${source}// unstaged working-tree edit\n`)
  const map = baseMap()
  replaceMappedTest(map, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(repo.root, map)
  const plan = planVerification({ cwd: repo.root })
  assert.ok(plan.files.some(file => file.status === 'renamed' && file.path === 'tests/alpha-renamed.test.ts'), JSON.stringify(plan.files))
  const item = assertUnresolvedDeletedEntry(plan, 'tests/alpha.test.ts')
  assert.match(item.message, /working tree differs|differs from original base/i)
})

test('multiple or split rename candidates stay unresolved', (t) => {
  const source = sourceWithCases(['alpha one', 'alpha two'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': source } })
  git(repo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-one.test.ts'])
  write(repo.root, 'tests/alpha-two.test.ts', source)
  git(repo.root, ['add', '-A'])
  const map = baseMap()
  replaceMappedTest(map, 'tests/alpha.test.ts', 'tests/alpha-one.test.ts')
  writeMap(repo.root, map)
  git(repo.root, ['add', '-A'])
  const plan = planVerification({ cwd: repo.root })
  const item = assertUnresolvedDeletedEntry(plan, 'tests/alpha.test.ts')
  assert.match(item.message, /multiple rename candidates/i)
  assert.ok(plan.unclassifiedTests.includes('tests/alpha-two.test.ts'))
})

test('category changes and unmapped collaboration moves stay unresolved', (t) => {
  const nodeToBrowser = makeRepo(t)
  git(nodeToBrowser.root, ['mv', 'tests/alpha.test.ts', 'tests/browser/alpha-node.spec.ts'])
  const categoryMap = baseMap()
  categoryMap.modules[0].nodeTests = []
  categoryMap.modules[0].browserTests.push('tests/browser/alpha-node.spec.ts')
  writeMap(nodeToBrowser.root, categoryMap)
  const categoryPlan = planVerification({ cwd: nodeToBrowser.root })
  const categoryItem = assertUnresolvedDeletedEntry(categoryPlan, 'tests/alpha.test.ts')
  assert.match(categoryItem.message, /category/i)

  const collaborationMap = baseMap()
  collaborationMap.modules[0].nodeTests.push('verification/collaboration/guest.test.ts')
  const collaborationRepo = makeRepo(t, {
    map: collaborationMap,
    files: { 'verification/collaboration/guest.test.ts': sourceWithCases(['collaboration guest']) },
  })
  git(collaborationRepo.root, ['mv', 'verification/collaboration/guest.test.ts', 'verification/collaboration/guest-renamed.test.ts'])
  const missingMap = baseMap()
  missingMap.modules[0].nodeTests = []
  writeMap(collaborationRepo.root, missingMap)
  const collaborationPlan = planVerification({ cwd: collaborationRepo.root })
  const collaborationItem = assertUnresolvedDeletedEntry(collaborationPlan, 'verification/collaboration/guest.test.ts', 'collaboration')
  assert.ok(collaborationItem.action?.includes('verification/collaboration/guest-renamed.test.ts'))
  assert.match(collaborationItem.message, /not mapped/i)
})

test('unreadable original or target test content stays unresolved', (t) => {
  const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe])
  const repo = makeRepo(t)
  writeFileSync(join(repo.root, 'tests', 'alpha.test.ts'), binary)
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'binary test fixture'])
  git(repo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  const map = baseMap()
  replaceMappedTest(map, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(repo.root, map)
  const plan = planVerification({ cwd: repo.root })
  const item = assertUnresolvedDeletedEntry(plan, 'tests/alpha.test.ts')
  assert.match(item.message, /unreadable|UTF-8|readable/i)

  const targetRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': sourceWithCases(['alpha']) } })
  git(targetRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  writeFileSync(join(targetRepo.root, 'tests', 'alpha-renamed.test.ts'), binary)
  const targetMap = baseMap()
  replaceMappedTest(targetMap, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(targetRepo.root, targetMap)
  const targetPlan = planVerification({ cwd: targetRepo.root })
  const targetItem = assertUnresolvedDeletedEntry(targetPlan, 'tests/alpha.test.ts')
  assert.match(targetItem.message, /unreadable|UTF-8|readable/i)
})

test('historical commit target content differing from the working tree stays unresolved', (t) => {
  const baseSource = sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five', 'case six'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': baseSource } })
  git(repo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  const map = baseMap()
  replaceMappedTest(map, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(repo.root, map)
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'identical rename commit'])
  write(repo.root, 'tests/alpha-renamed.test.ts', `${baseSource}// working tree edit after commit\n`)
  const editedPlan = planVerification({ cwd: repo.root, commit: 'HEAD' })
  assertUnresolvedDeleted(editedPlan, 'tests/alpha.test.ts')

  const mismatchRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': baseSource } })
  git(mismatchRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  const changedContent = sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five'])
  write(mismatchRepo.root, 'tests/alpha-renamed.test.ts', changedContent)
  const mismatchMap = baseMap()
  replaceMappedTest(mismatchMap, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(mismatchRepo.root, mismatchMap)
  git(mismatchRepo.root, ['add', '-A'])
  git(mismatchRepo.root, ['commit', '-qm', 'changed rename commit'])
  // Restore the original base content only in the working tree: the historical
  // target commit still differs, so the rename cannot auto-resolve.
  write(mismatchRepo.root, 'tests/alpha-renamed.test.ts', baseSource)
  const commitPlan = planVerification({ cwd: mismatchRepo.root, commit: 'HEAD' })
  const item = assertUnresolvedDeletedEntry(commitPlan, 'tests/alpha.test.ts')
  assert.match(item.message, /target commit|differs/i)
})

test('testDispositions schema, path, reason, and originalSha256 validation errors are clear', (t) => {
  const source = sourceWithCases(['alpha one'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': source } })
  const originalHash = normalizedTestContentSha256(readFileSync(join(repo.root, 'tests', 'alpha.test.ts')))
  assert.ok(originalHash)
  rmSync(join(repo.root, 'tests', 'alpha.test.ts'))

  const invalidCases: Array<{ name: string; dispositions: unknown; expected: RegExp }> = [
    {
      name: 'missing originalSha256',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'retired', reason: 'retired intentionally' }],
      expected: /originalSha256/,
    },
    {
      name: 'malformed originalSha256',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'retired', reason: 'retired intentionally', originalSha256: 'not-a-hash' }],
      expected: /originalSha256/,
    },
    {
      name: 'mismatched originalSha256',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'retired', reason: 'retired intentionally', originalSha256: '0'.repeat(64) }],
      expected: /does not match normalized base content/i,
    },
    {
      name: 'wildcard path',
      dispositions: [{ path: 'tests/*.test.ts', type: 'retired', reason: 'retired intentionally', originalSha256: originalHash }],
      expected: /wildcard|global/i,
    },
    {
      name: 'non-runnable path',
      dispositions: [{ path: 'src/alpha/a.ts', type: 'retired', reason: 'retired intentionally', originalSha256: originalHash }],
      expected: /runnable test/i,
    },
    {
      name: 'empty reason',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'retired', reason: '   ', originalSha256: originalHash }],
      expected: /reason/i,
    },
    {
      name: 'duplicate path',
      dispositions: [
        { path: 'tests/alpha.test.ts', type: 'retired', reason: 'retired intentionally', originalSha256: originalHash },
        { path: 'tests/alpha.test.ts', type: 'retired', reason: 'retired twice', originalSha256: originalHash },
      ],
      expected: /duplicate/i,
    },
    {
      name: 'replaced without replacement',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'replaced', reason: 'replacement test', originalSha256: originalHash }],
      expected: /replacement/i,
    },
    {
      name: 'retired with replacement',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'retired', reason: 'retired', originalSha256: originalHash, replacement: 'tests/beta.test.ts' }],
      expected: /replacement.*not allowed|not allowed.*replacement/i,
    },
    {
      name: 'base path missing',
      dispositions: [{ path: 'tests/missing.test.ts', type: 'retired', reason: 'retired', originalSha256: originalHash }],
      expected: /missing or unreadable|originalSha256/i,
    },
    {
      name: 'unknown type',
      dispositions: [{ path: 'tests/alpha.test.ts', type: 'deleted', reason: 'retired', originalSha256: originalHash }],
      expected: /type/i,
    },
  ]

  for (const invalid of invalidCases) {
    const map = withDispositions({ ...baseMap(), modules: baseMap().modules.map(module => ({ ...module, nodeTests: [], browserTests: [] })) }, invalid.dispositions)
    writeMap(repo.root, map)
    const error = expectError(() => planVerification({ cwd: repo.root }), 'MAP_INVALID')
    assert.match(error.message, /testDispositions/, invalid.name)
    assert.match(error.message, invalid.expected, invalid.name)
  }
})

test('old testDispositions cannot be reused after the original base content changes', (t) => {
  const firstSource = sourceWithCases(['alpha v1'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': firstSource } })
  const oldHash = normalizedTestContentSha256(firstSource)
  assert.ok(oldHash)
  write(repo.root, 'tests/alpha.test.ts', sourceWithCases(['alpha v2']))
  git(repo.root, ['add', '-A'])
  git(repo.root, ['commit', '-qm', 'change test content'])
  rmSync(join(repo.root, 'tests', 'alpha.test.ts'))
  const map = baseMap()
  map.modules[0].nodeTests = []
  const staleMap = withDispositions(map, [{
    path: 'tests/alpha.test.ts',
    type: 'retired',
    reason: 'retired from earlier content version',
    originalSha256: oldHash,
  }])
  writeMap(repo.root, staleMap)
  const error = expectError(() => planVerification({ cwd: repo.root }), 'MAP_INVALID')
  assert.match(error.message, /does not match normalized base content/i)
  assert.match(error.message, /tests\/alpha\.test\.ts/)
})

test('valid explicit retired disposition resolves an intentional retirement with reason and base identity', (t) => {
  const source = sourceWithCases(['alpha one', 'alpha two'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': source } })
  const hash = normalizedTestContentSha256(source)
  assert.ok(hash)
  rmSync(join(repo.root, 'tests', 'alpha.test.ts'))
  const map = baseMap()
  map.modules[0].nodeTests = []
  const disposition = {
    path: 'tests/alpha.test.ts',
    type: 'retired' as const,
    reason: 'Intentional retirement: replaced by product decision.',
    originalSha256: hash,
  }
  writeMap(repo.root, withDispositions(map, [disposition]))
  const plan = planVerification({ cwd: repo.root })
  const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(item)
  assert.equal(item.disposition, 'retired-verified')
  assert.equal(item.resolved, true)
  assert.equal(item.action, null)
  assert.equal(item.newPath, undefined)
  assert.equal(item.replacement, undefined)
  assert.deepEqual(item.owners, ['module alpha'])
  assert.match(item.message, /Intentional retirement/)
  assert.ok(!plan.skippedScope.some(entry => entry.includes('tests/alpha.test.ts')))
  assert.ok(!plan.warnings.some(entry => entry.includes('tests/alpha.test.ts')))
  assert.equal(plan.fullFallback, true)
  assert.ok(plan.reasons.some(reason => reason.includes('retired')))

  // Keeping a stale current-map reference still requires cleanup even with a disposition.
  const staleRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': source } })
  rmSync(join(staleRepo.root, 'tests', 'alpha.test.ts'))
  writeMap(staleRepo.root, withDispositions(baseMap(), [disposition]))
  const stalePlan = planVerification({ cwd: staleRepo.root })
  assertUnresolvedDeleted(stalePlan, 'tests/alpha.test.ts')
})

test('valid explicit replaced disposition resolves a rewritten replacement only when mapped and selected', (t) => {
  const oldSource = sourceWithCases(['old alpha one', 'old alpha two'])
  const newSource = sourceWithCases(['new alpha one', 'new alpha two', 'new alpha three'])
  const repo = makeRepo(t, { files: { 'tests/alpha.test.ts': oldSource } })
  const hash = normalizedTestContentSha256(oldSource)
  assert.ok(hash)
  git(repo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-rewritten.test.ts'])
  write(repo.root, 'tests/alpha-rewritten.test.ts', newSource)
  const map = baseMap()
  map.modules[0].nodeTests = ['tests/alpha-rewritten.test.ts']
  writeMap(repo.root, withDispositions(map, [{
    path: 'tests/alpha.test.ts',
    type: 'replaced',
    reason: 'Rewritten coverage with new assertions.',
    originalSha256: hash,
    replacement: 'tests/alpha-rewritten.test.ts',
  }]))
  const plan = planVerification({ cwd: repo.root })
  const item = plan.deletedTests.find(entry => entry.path === 'tests/alpha.test.ts')
  assert.ok(item)
  assert.equal(item.disposition, 'replacement-verified')
  assert.equal(item.resolved, true)
  assert.equal(item.newPath, 'tests/alpha-rewritten.test.ts')
  assert.equal(item.replacement, 'tests/alpha-rewritten.test.ts')
  assert.equal(item.action, null)
  assert.match(item.message, /explicit owner disposition/i)
  assert.match(item.message, /Rewritten coverage/)
  assert.ok(plan.nodeTests.includes('tests/alpha-rewritten.test.ts'))

  // A replaced disposition whose replacement is not mapped stays unresolved.
  const unmappedRepo = makeRepo(t, { files: { 'tests/alpha.test.ts': oldSource } })
  rmSync(join(unmappedRepo.root, 'tests', 'alpha.test.ts'))
  write(unmappedRepo.root, 'tests/replacement.test.ts', newSource)
  const unmappedMap = baseMap()
  unmappedMap.modules[0].nodeTests = []
  unmappedMap.tooling[0].tests = unmappedMap.tooling[0].tests.filter(path => path !== 'tests/replacement.test.ts')
  writeMap(unmappedRepo.root, withDispositions(unmappedMap, [{
    path: 'tests/alpha.test.ts',
    type: 'replaced',
    reason: 'Replacement is not mapped yet.',
    originalSha256: hash,
    replacement: 'tests/replacement.test.ts',
  }]))
  const unmappedPlan = planVerification({ cwd: unmappedRepo.root })
  const unmappedItem = assertUnresolvedDeletedEntry(unmappedPlan, 'tests/alpha.test.ts')
  assert.match(unmappedItem.message, /not mapped/i)
  assert.ok(unmappedPlan.unclassifiedTests.includes('tests/replacement.test.ts'))

  // A replaced disposition whose mapped replacement is outside the selected scope stays unresolved.
  // Keep the (already recorded) disposition in the base map so the map does not change and
  // no full fallback silently selects every test.
  const unselectedMap = baseMap()
  unselectedMap.modules[0].nodeTests = []
  unselectedMap.modules[1].related = []
  const unselectedRepo = makeRepo(t, {
    map: withDispositions(unselectedMap, [{
      path: 'tests/alpha.test.ts',
      type: 'replaced',
      reason: 'Replacement is mapped but not selected.',
      originalSha256: hash,
      replacement: 'tests/gamma.test.ts',
    }]),
    files: { 'tests/alpha.test.ts': oldSource },
  })
  rmSync(join(unselectedRepo.root, 'tests', 'alpha.test.ts'))
  write(unselectedRepo.root, 'src/beta/b.ts', 'export const beta = 2\n')
  git(unselectedRepo.root, ['add', '-A'])
  git(unselectedRepo.root, ['commit', '-qm', 'delete alpha and touch beta'])
  const unselectedPlan = planVerification({ cwd: unselectedRepo.root, range: 'HEAD~1..HEAD' })
  assert.ok(!unselectedPlan.files.some(file => file.path === 'scripts/verification-map.json'))
  assert.ok(!unselectedPlan.modules.includes('gamma'), JSON.stringify(unselectedPlan.modules))
  assert.equal(unselectedPlan.fullFallback, false)
  const unselectedItem = assertUnresolvedDeletedEntry(unselectedPlan, 'tests/alpha.test.ts')
  assert.match(unselectedItem.message, /effective verification scope/i)
})

test('mapping removal alone and ordinary source-only scopes keep conservative behavior', (t) => {
  const removed = makeRepo(t)
  rmSync(join(removed.root, 'tests', 'alpha.test.ts'))
  const removedMap = baseMap()
  removedMap.modules[0].nodeTests = []
  writeMap(removed.root, removedMap)
  const removedPlan = planVerification({ cwd: removed.root })
  assertUnresolvedDeleted(removedPlan, 'tests/alpha.test.ts')

  const moduleRepo = makeRepo(t)
  write(moduleRepo.root, 'src/alpha/a.ts', 'export const alpha = 2\n')
  const modulePlan = planVerification({ cwd: moduleRepo.root })
  assert.ok(modulePlan.modules.includes('alpha'))
  assert.ok(modulePlan.nodeTests.includes('tests/alpha.test.ts'))
  assert.deepEqual(modulePlan.deletedTests, [])
  assert.equal(modulePlan.fullFallback, false)

  const fullRepo = makeRepo(t)
  write(fullRepo.root, 'shared/core.ts', 'export const core = 2\n')
  const fullPlan = planVerification({ cwd: fullRepo.root })
  assert.equal(fullPlan.fullFallback, true)
  assert.ok(fullPlan.nodeTests.includes('tests/alpha.test.ts'))
  assert.ok(fullPlan.browserTests.includes('tests/browser/alpha.spec.ts'))
  assert.deepEqual(fullPlan.deletedTests, [])
})

test('execution end-to-end: changed rename blocks formal completion; identical rename passes with valid evidence', (t) => {
  const sixCases = sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five', 'case six'])
  const negativeRepo = makeRepo(t, {
    files: { 'tests/alpha.test.ts': sixCases, ...e2eScriptFiles },
  })
  git(negativeRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  write(negativeRepo.root, 'tests/alpha-renamed.test.ts', sourceWithCases(['case one', 'case two', 'case three', 'case four', 'case five']))
  const negativeMap = baseMap()
  replaceMappedTest(negativeMap, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(negativeRepo.root, negativeMap)
  git(negativeRepo.root, ['add', '-A'])
  const negativePlan = planVerification({ cwd: negativeRepo.root })
  assertUnresolvedDeleted(negativePlan, 'tests/alpha.test.ts')
  const negativeRecorder = makeVerificationRecorder()
  const negativeReport = executeVerification(negativePlan, { cwd: negativeRepo.root, hooks: negativeRecorder.hooks })
  assert.equal(negativeReport.coverageGap.unresolved, true)
  assert.ok(negativeReport.coverageGap.unresolvedReasons.some(reason => reason.includes('tests/alpha.test.ts')))
  assert.equal(negativeReport.formalComplete, false)
  assert.notEqual(negativeReport.status, 'full_pass')
  assert.equal(negativeReport.success, false)
  assert.equal(negativeReport.exitCode, EXIT_CODES.INCOMPLETE)
  assert.equal(negativeReport.evidence.node.valid, true, JSON.stringify(negativeReport.evidence.node))
  assert.equal(negativeReport.evidence.node.complete, true)
  assert.equal(negativeReport.evidence.browser.valid, true, JSON.stringify(negativeReport.evidence.browser))
  assert.equal(negativeReport.evidence.browser.formal, true)

  const positiveRepo = makeRepo(t, {
    files: { 'tests/alpha.test.ts': sixCases, ...e2eScriptFiles },
  })
  git(positiveRepo.root, ['mv', 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts'])
  const positiveMap = baseMap()
  replaceMappedTest(positiveMap, 'tests/alpha.test.ts', 'tests/alpha-renamed.test.ts')
  writeMap(positiveRepo.root, positiveMap)
  git(positiveRepo.root, ['add', '-A'])
  const positivePlan = planVerification({ cwd: positiveRepo.root })
  const positiveItem = positivePlan.deletedTests.find(item => item.path === 'tests/alpha.test.ts')
  assert.ok(positiveItem)
  assert.equal(positiveItem.disposition, 'replacement-verified')
  assert.equal(positiveItem.resolved, true)
  assert.equal(positiveItem.newPath, 'tests/alpha-renamed.test.ts')
  const positiveRecorder = makeVerificationRecorder()
  const positiveReport = executeVerification(positivePlan, { cwd: positiveRepo.root, hooks: positiveRecorder.hooks })
  assert.equal(positiveReport.coverageGap.unresolved, false, JSON.stringify(positiveReport.coverageGap))
  assert.ok(positiveReport.coverageGap.resolvedDeletedTests.some(item => item.path === 'tests/alpha.test.ts'))
  assert.equal(positiveReport.formalComplete, true)
  assert.equal(positiveReport.status, 'full_pass')
  assert.equal(positiveReport.success, true)
  assert.equal(positiveReport.exitCode, EXIT_CODES.OK)
})

test('estimates use the compact baseline independently of raw runs and honor explicit overrides', t => {
  const { root } = makeRepo(t)
  const file = 'scripts/verification-durations.json'
  const node = { 'tests/alpha.test.ts': 42 }
  const browser = { 'tests/browser/alpha.spec.ts': 58 }
  write(root, file, JSON.stringify({ node, browser }))
  write(root, 'verification/temp/shard-0.durations.jsonl', JSON.stringify({ file: 'tests/browser/alpha.spec.ts', durationMs: 999 }))
  assert.deepEqual(loadDurationData(root, {}), { data: { node, browser, sources: [file] }, problems: [] })
  write(root, 'custom.json', JSON.stringify({ node: { a: 0, b: -1, c: '1' } }))
  assert.deepEqual(loadDurationData(root, { durationFile: 'custom.json' }).data.node, { a: 0 })
  assert.deepEqual(loadDurationData(root, { durations: { node }, durationFile: 'custom.json' }).data.node, node)
})

test('missing or broken estimates cannot change affected test selection', t => {
  const { root } = makeRepo(t)
  const options = { cwd: root, files: ['src/alpha/a.ts'] }
  const missing = planVerification(options)
  assert.match(missing.estimates.reason ?? '', /duration file unreadable/)
  write(root, 'scripts/verification-durations.json', '{')
  const broken = planVerification(options)
  assert.match(broken.estimates.reason ?? '', /duration file unreadable/)
  const valid = planVerification({ ...options, durations: { node: { 'tests/alpha.test.ts': 123 } } })
  assert.equal(valid.fullFallback, false)
  assert.ok(valid.nodeTests.includes('tests/alpha.test.ts'))
  for (const plan of [missing, broken]) {
    assert.deepEqual(plan.nodeTests, valid.nodeTests)
    assert.deepEqual(plan.browserTests, valid.browserTests)
    assert.deepEqual(plan.fullFallback, valid.fullFallback)
  }
})
