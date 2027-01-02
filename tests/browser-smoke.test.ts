import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  SMOKE_CONFIG_RELATIVE_PATH, SMOKE_CONFIG_SCHEMA_VERSION, SMOKE_MAX_FILES, SMOKE_MIN_FILES,
  SmokeCliError, buildRunnerArgs, loadSmokeSelection, parseSmokeCli, resolveSmokeExit, runSmokeCli,
  validateSmokeConfig, type SmokeSpawn,
} from '../scripts/browser-smoke.ts'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const ALPHA = 'tests/browser/alpha.spec.ts'
const BETA = 'tests/browser/beta.spec.ts'
const GAMMA = 'tests/browser/gamma.spec.ts'
const DELTA = 'tests/browser/delta.spec.ts'
const EPSILON = 'tests/browser/epsilon.spec.ts'
const DISCOVERED = [ALPHA, BETA, GAMMA, DELTA, EPSILON]
const EXPECTED_REAL_SELECTION = [
  'tests/browser/management-access.spec.ts',
  'tests/browser/run-delivery.spec.ts',
  'tests/browser/task-creation-ux.spec.ts',
]

function validConfig(files: string[] = [ALPHA, BETA, GAMMA]): Record<string, unknown> {
  return { schemaVersion: SMOKE_CONFIG_SCHEMA_VERSION, files }
}

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  kill(signal?: NodeJS.Signals | number): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false
    this.killed = true
    if (typeof signal === 'string') this.signalCode = signal
    else this.signalCode = 'SIGTERM'
    return true
  }
}

interface SpawnCall {
  command: string
  args: string[]
  options: Record<string, unknown>
}

function createFakeSpawn(behavior: {
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  error?: Error
  throwSync?: Error
} = {}): { spawnRunner: SmokeSpawn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = []
  const spawnRunner = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
    calls.push({ command, args: [...args], options })
    if (behavior.throwSync) throw behavior.throwSync
    const child = new FakeChild()
    queueMicrotask(() => {
      if (behavior.error) {
        child.emit('error', behavior.error)
        return
      }
      if (behavior.signal) {
        child.exitCode = null
        child.signalCode = behavior.signal
        child.emit('exit', null, behavior.signal)
      } else {
        child.exitCode = behavior.exitCode ?? 0
        child.signalCode = null
        child.emit('exit', child.exitCode, null)
      }
    })
    return child
  }) as unknown as SmokeSpawn
  return { spawnRunner, calls }
}

async function createTempRoot(
  t: TestContext,
  config: unknown,
  discoveredFiles: string[] = [ALPHA, BETA, GAMMA],
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'octoday-browser-smoke-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'scripts'), { recursive: true })
  await mkdir(join(root, 'tests', 'browser'), { recursive: true })
  if (config !== null) {
    const content = typeof config === 'string' ? config : `${JSON.stringify(config, null, 2)}\n`
    await writeFile(join(root, SMOKE_CONFIG_RELATIVE_PATH), content, 'utf8')
  }
  for (const file of discoveredFiles) {
    await writeFile(join(root, file), '// fixture spec\n', 'utf8')
  }
  await writeFile(join(root, 'scripts', 'browser-tests.ts'), '// fixture runner\n', 'utf8')
  return root
}

test('smoke manifest is a fixed, valid 3-5 file selection of real browser specs', () => {
  const files = loadSmokeSelection(repoRoot)
  assert.ok(files.length >= SMOKE_MIN_FILES && files.length <= SMOKE_MAX_FILES)
  assert.deepEqual(files, EXPECTED_REAL_SELECTION)
  assert.deepEqual(files, [...files].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)))
  assert.equal(new Set(files).size, files.length)
  for (const file of files) {
    assert.match(file, /^tests\/browser\/[^/]+\.spec\.ts$/)
    assert.equal(existsSync(join(repoRoot, file)), true, `missing smoke spec: ${file}`)
  }
})

test('validateSmokeConfig accepts valid 3-5 file selections and normalizes to deterministic order', () => {
  assert.deepEqual(validateSmokeConfig(validConfig([GAMMA, ALPHA, BETA]), [BETA, EPSILON, ALPHA, DELTA, GAMMA]), [ALPHA, BETA, GAMMA])
  assert.deepEqual(validateSmokeConfig(validConfig([ALPHA, BETA, GAMMA, DELTA, EPSILON]), DISCOVERED), [ALPHA, BETA, DELTA, EPSILON, GAMMA])
  assert.deepEqual(validateSmokeConfig(validConfig([ALPHA, BETA, GAMMA, DELTA]), DISCOVERED), [ALPHA, BETA, DELTA, GAMMA])

  const first = validateSmokeConfig(validConfig([DELTA, BETA, EPSILON, ALPHA]), DISCOVERED)
  const second = validateSmokeConfig(validConfig([ALPHA, EPSILON, BETA, DELTA]), [EPSILON, DELTA, BETA, ALPHA, GAMMA])
  assert.deepEqual(first, [ALPHA, BETA, DELTA, EPSILON])
  assert.deepEqual(second, first)
})

test('validateSmokeConfig rejects malformed schema, sizes, and unknown config fields', () => {
  const cases: Array<{ name: string; raw: unknown; pattern: RegExp }> = [
    { name: 'null', raw: null, pattern: /must be a JSON object/ },
    { name: 'array', raw: [], pattern: /must be a JSON object/ },
    { name: 'primitive', raw: 'config', pattern: /must be a JSON object/ },
    { name: 'missing schemaVersion', raw: { files: [ALPHA, BETA, GAMMA] }, pattern: /schemaVersion must be 1/ },
    { name: 'wrong schemaVersion', raw: { schemaVersion: 2, files: [ALPHA, BETA, GAMMA] }, pattern: /schemaVersion must be 1/ },
    { name: 'string schemaVersion', raw: { schemaVersion: '1', files: [ALPHA, BETA, GAMMA] }, pattern: /schemaVersion must be 1/ },
    { name: 'unknown top-level field', raw: { schemaVersion: 1, files: [ALPHA, BETA, GAMMA], extra: true }, pattern: /unknown field "extra"/ },
    { name: 'files not array', raw: { schemaVersion: 1, files: ALPHA }, pattern: /files must be an array/ },
    { name: 'empty files', raw: validConfig([]), pattern: /must not be empty/ },
    { name: 'fewer than 3 entries (1)', raw: validConfig([ALPHA]), pattern: /must list 3 to 5 files; received 1/ },
    { name: 'fewer than 3 entries (2)', raw: validConfig([ALPHA, BETA]), pattern: /must list 3 to 5 files; received 2/ },
    {
      name: 'more than 5 entries (6)',
      raw: validConfig([ALPHA, BETA, GAMMA, DELTA, EPSILON, 'tests/browser/zeta.spec.ts']),
      pattern: /must list 3 to 5 files; received 6/,
    },
  ]
  for (const entry of cases) {
    assert.throws(() => validateSmokeConfig(entry.raw, DISCOVERED), (error: unknown) => {
      assert.ok(error instanceof SmokeCliError, entry.name)
      assert.match(error.message, entry.pattern, entry.name)
      return true
    }, entry.name)
  }
})

test('validateSmokeConfig rejects duplicate, non-spec, unknown, absent, traversal, absolute, and Windows-separator entries', () => {
  const cases: Array<{ name: string; entry: unknown; pattern: RegExp }> = [
    { name: 'duplicate', entry: ALPHA, pattern: /duplicate file entry/ },
    { name: 'non-string', entry: 42, pattern: /must be a string/ },
    { name: 'empty entry', entry: '', pattern: /must not be empty/ },
    { name: 'leading whitespace', entry: ` ${ALPHA}`, pattern: /leading or trailing whitespace/ },
    { name: 'trailing whitespace', entry: `${ALPHA} `, pattern: /leading or trailing whitespace/ },
    { name: 'NUL byte', entry: `${ALPHA}\0`, pattern: /NUL byte/ },
    { name: 'non-spec .test.ts', entry: 'tests/browser/alpha.test.ts', pattern: /\.spec\.ts/ },
    { name: 'non-spec .ts', entry: 'tests/browser/alpha.ts', pattern: /direct child|\.spec\.ts/ },
    { name: 'basename-only spec', entry: 'alpha.spec.ts', pattern: /under tests\/browser/ },
    { name: 'outside tests/browser', entry: 'tests/alpha.spec.ts', pattern: /under tests\/browser/ },
    { name: 'nested subdirectory', entry: 'tests/browser/sub/alpha.spec.ts', pattern: /direct child/ },
    { name: 'dot prefix normalization', entry: `./${ALPHA}`, pattern: /normalized repository-relative path/ },
    { name: 'dot segment', entry: 'tests/browser/./alpha.spec.ts', pattern: /normalized repository-relative path/ },
    { name: 'traversal segment', entry: 'tests/browser/../browser/alpha.spec.ts', pattern: /normalized repository-relative path/ },
    { name: 'traversal to root', entry: '../tests/browser/alpha.spec.ts', pattern: /normalized repository-relative path/ },
    { name: 'double slash', entry: 'tests//browser/alpha.spec.ts', pattern: /normalized repository-relative path/ },
    { name: 'trailing slash', entry: 'tests/browser/alpha.spec.ts/', pattern: /normalized repository-relative path/ },
    { name: 'POSIX absolute', entry: '/tests/browser/alpha.spec.ts', pattern: /repository-relative|absolute/ },
    { name: 'Windows drive absolute', entry: 'C:/repo/tests/browser/alpha.spec.ts', pattern: /repository-relative|absolute/ },
    { name: 'Windows separators', entry: 'tests\\browser\\alpha.spec.ts', pattern: /forward slashes/ },
    { name: 'Windows drive with backslashes', entry: 'C:\\repo\\tests\\browser\\alpha.spec.ts', pattern: /forward slashes/ },
    { name: 'absent/deleted file', entry: 'tests/browser/deleted.spec.ts', pattern: /not present in the discovered/ },
    { name: 'unknown file', entry: 'tests/browser/unknown.spec.ts', pattern: /not present in the discovered/ },
  ]
  for (const entry of cases) {
    const files = entry.name === 'duplicate'
      ? [ALPHA, entry.entry as string, BETA]
      : [entry.entry, BETA, GAMMA]
    assert.throws(() => validateSmokeConfig(validConfig(files as string[]), DISCOVERED), (error: unknown) => {
      assert.ok(error instanceof SmokeCliError, entry.name)
      assert.match(error.message, entry.pattern, entry.name)
      return true
    }, entry.name)
  }
})

test('loadSmokeSelection rejects missing, malformed, and stale fixed manifests before runner startup', async t => {
  const missingRoot = await createTempRoot(t, null)
  assert.throws(() => loadSmokeSelection(missingRoot), /Smoke config file not found: scripts\/browser-smoke-files\.json/)
  const missingSpawn = createFakeSpawn()
  const missingResult = await runSmokeCli([], { root: missingRoot, spawnRunner: missingSpawn.spawnRunner, stdout: () => {}, stderr: () => {} })
  assert.deepEqual(missingResult, { exitCode: 2, signal: null })
  assert.equal(missingSpawn.calls.length, 0)

  const malformedRoot = await createTempRoot(t, '{ not json')
  assert.throws(() => loadSmokeSelection(malformedRoot), /Unable to parse smoke config/)
  const malformedSpawn = createFakeSpawn()
  const malformedResult = await runSmokeCli([], { root: malformedRoot, spawnRunner: malformedSpawn.spawnRunner, stdout: () => {}, stderr: () => {} })
  assert.deepEqual(malformedResult, { exitCode: 2, signal: null })
  assert.equal(malformedSpawn.calls.length, 0)

  const invalidCases: Array<{ name: string; config: unknown; pattern: RegExp }> = [
    { name: 'empty selection', config: validConfig([]), pattern: /must not be empty/ },
    { name: 'too few entries', config: validConfig([ALPHA, BETA]), pattern: /must list 3 to 5 files; received 2/ },
    { name: 'duplicate entry', config: validConfig([ALPHA, ALPHA, BETA]), pattern: /duplicate file entry/ },
    { name: 'deleted entry', config: validConfig([ALPHA, BETA, 'tests/browser/deleted.spec.ts']), pattern: /missing, deleted, or unknown/ },
    { name: 'traversal entry', config: validConfig([ALPHA, BETA, 'tests/browser/../browser/gamma.spec.ts']), pattern: /normalized repository-relative path/ },
  ]
  for (const entry of invalidCases) {
    const root = await createTempRoot(t, entry.config)
    const stderr: string[] = []
    const spawn = createFakeSpawn()
    const result = await runSmokeCli([], {
      root,
      spawnRunner: spawn.spawnRunner,
      stdout: () => {},
      stderr: chunk => { stderr.push(chunk) },
    })
    assert.deepEqual(result, { exitCode: 2, signal: null }, entry.name)
    assert.equal(spawn.calls.length, 0, `${entry.name} must not spawn the runner`)
    assert.match(stderr.join(''), entry.pattern, entry.name)
  }
})

test('parseSmokeCli accepts only --out, --list, --dry-run, and --help; rejects override attempts', () => {
  assert.deepEqual(parseSmokeCli([]), { help: false, list: false, dryRun: false, out: null })
  assert.deepEqual(parseSmokeCli(['--out', 'run-dir']), { help: false, list: false, dryRun: false, out: 'run-dir' })
  assert.deepEqual(parseSmokeCli(['--out=run-dir']), { help: false, list: false, dryRun: false, out: 'run-dir' })
  assert.deepEqual(parseSmokeCli(['--list']), { help: false, list: true, dryRun: false, out: null })
  assert.deepEqual(parseSmokeCli(['--dry-run']), { help: false, list: false, dryRun: true, out: null })
  assert.deepEqual(parseSmokeCli(['--dry-run', '--out', 'run-dir']), { help: false, list: false, dryRun: true, out: 'run-dir' })
  assert.deepEqual(parseSmokeCli(['--help']), { help: true, list: false, dryRun: false, out: null })
  assert.deepEqual(parseSmokeCli(['-h']), { help: true, list: false, dryRun: false, out: null })

  const rejected: Array<{ args: string[]; pattern: RegExp }> = [
    { args: ['--file', ALPHA], pattern: /Unknown option: --file/ },
    { args: ['--config', 'other.json'], pattern: /Unknown option: --config/ },
    { args: ['--mode', 'serial'], pattern: /Unknown option: --mode/ },
    { args: ['--selection-origin', 'explicit'], pattern: /Unknown option: --selection-origin/ },
    { args: ['--unknown'], pattern: /Unknown option: --unknown/ },
    { args: ['positional'], pattern: /Unknown argument: positional/ },
    { args: ['--out'], pattern: /--out requires a directory value/ },
    { args: ['--out', '--unknown'], pattern: /--out requires a directory value/ },
    { args: ['--out', ''], pattern: /--out requires a non-empty directory value/ },
    { args: ['--out='], pattern: /--out requires a non-empty directory value/ },
    { args: ['--out', 'a', '--out', 'b'], pattern: /--out may be provided only once/ },
    { args: ['--list', '--out', 'run-dir'], pattern: /--list cannot be combined with --out/ },
    { args: ['--list', '--dry-run'], pattern: /--list cannot be combined with --dry-run/ },
  ]
  for (const entry of rejected) {
    assert.throws(() => parseSmokeCli(entry.args), (error: unknown) => {
      assert.ok(error instanceof SmokeCliError)
      assert.match(error.message, entry.pattern, entry.args.join(' '))
      return true
    }, entry.args.join(' '))
  }
})

test('browser-smoke CLI rejects bad arguments with exit code 2 and never creates a run or invokes the full suite', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'octoday-browser-smoke-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const outDir = join(dir, 'out')

  const unknown = spawnSync(process.execPath, [
    join(repoRoot, 'scripts', 'browser-smoke.ts'), '--out', outDir, '--unknown',
  ], { cwd: repoRoot, encoding: 'utf8', timeout: 20_000 })
  assert.equal(unknown.status, 2, unknown.stderr)
  assert.match(unknown.stderr, /Unknown option: --unknown/)
  assert.doesNotMatch(unknown.stdout, /\[browser-tests\]/)
  assert.equal(existsSync(outDir), false)

  const fileOverride = spawnSync(process.execPath, [
    join(repoRoot, 'scripts', 'browser-smoke.ts'), '--out', outDir, '--file', 'tests/browser/task-creation-ux.spec.ts',
  ], { cwd: repoRoot, encoding: 'utf8', timeout: 20_000 })
  assert.equal(fileOverride.status, 2, fileOverride.stderr)
  assert.match(fileOverride.stderr, /Unknown option: --file/)
  assert.equal(existsSync(outDir), false)

  const positional = spawnSync(process.execPath, [
    join(repoRoot, 'scripts', 'browser-smoke.ts'), 'tests/browser/task-creation-ux.spec.ts',
  ], { cwd: repoRoot, encoding: 'utf8', timeout: 20_000 })
  assert.equal(positional.status, 2, positional.stderr)
  assert.match(positional.stderr, /Unknown argument/)
})

test('browser-smoke CLI --list and --help expose the fixed selection without spawning tests', () => {
  const listed = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'browser-smoke.ts'), '--list'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 20_000,
  })
  assert.equal(listed.status, 0, listed.stderr)
  assert.equal(listed.stderr, '')
  assert.deepEqual(listed.stdout.trimEnd().split(/\r?\n/), EXPECTED_REAL_SELECTION)

  const help = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'browser-smoke.ts'), '--help'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 20_000,
  })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /usage:/i)
  assert.match(help.stdout, /selection-origin smoke/)
  assert.match(help.stdout, /non-formal/)
})

test('wrapper delegates the fixed selection to the serial runner with smoke origin and propagates exit status', async t => {
  const root = await createTempRoot(t, validConfig([GAMMA, ALPHA, BETA]))
  const expectedArgs = [
    '--mode', 'serial', '--selection-origin', 'smoke',
    '--file', ALPHA, '--file', BETA, '--file', GAMMA,
    '--out', 'run-dir',
  ]
  const spawn = createFakeSpawn({ exitCode: 7 })
  const result = await runSmokeCli(['--out', 'run-dir'], {
    root,
    spawnRunner: spawn.spawnRunner,
    stdout: () => {},
    stderr: () => {},
  })
  assert.deepEqual(result, { exitCode: 7, signal: null })
  assert.equal(spawn.calls.length, 1)
  const call = spawn.calls[0]
  assert.equal(call.command, process.execPath)
  assert.deepEqual(call.args, [join(root, 'scripts', 'browser-tests.ts'), ...expectedArgs])
  assert.equal(call.options.cwd, root)
  assert.equal(call.options.stdio, 'inherit')
  assert.equal(call.options.shell, false)
  assert.ok(call.args.includes('--file'))

  const signalSpawn = createFakeSpawn({ signal: 'SIGTERM' })
  const signalResult = await runSmokeCli([], {
    root,
    spawnRunner: signalSpawn.spawnRunner,
    stdout: () => {},
    stderr: () => {},
  })
  assert.deepEqual(signalResult, { exitCode: null, signal: 'SIGTERM' })
  assert.equal(resolveSmokeExit(null, 'SIGTERM'), 143)
  assert.equal(resolveSmokeExit(null, 'SIGINT'), 130)
  assert.equal(resolveSmokeExit(0, null), 0)
  assert.equal(resolveSmokeExit(7, null), 7)
  assert.equal(resolveSmokeExit(null, null), 1)

  const errorStderr: string[] = []
  const errorSpawn = createFakeSpawn({ error: new Error('spawn failed') })
  const errorResult = await runSmokeCli([], {
    root,
    spawnRunner: errorSpawn.spawnRunner,
    stdout: () => {},
    stderr: chunk => { errorStderr.push(chunk) },
  })
  assert.deepEqual(errorResult, { exitCode: 1, signal: null })
  assert.match(errorStderr.join(''), /failed to start browser test runner: spawn failed/)

  const throwStderr: string[] = []
  const throwingSpawn = createFakeSpawn({ throwSync: new Error('sync spawn failure') })
  const throwResult = await runSmokeCli([], {
    root,
    spawnRunner: throwingSpawn.spawnRunner,
    stdout: () => {},
    stderr: chunk => { throwStderr.push(chunk) },
  })
  assert.deepEqual(throwResult, { exitCode: 1, signal: null })
  assert.match(throwStderr.join(''), /sync spawn failure/)
})

test('buildRunnerArgs always includes explicit --file entries and never produces a full-suite invocation', () => {
  const args = buildRunnerArgs([ALPHA, BETA, GAMMA], { out: 'out-dir' })
  assert.deepEqual(args, [
    '--mode', 'serial', '--selection-origin', 'smoke',
    '--file', ALPHA, '--file', BETA, '--file', GAMMA,
    '--out', 'out-dir',
  ])
  const dryRun = buildRunnerArgs([ALPHA], { dryRun: true })
  assert.deepEqual(dryRun, ['--mode', 'serial', '--selection-origin', 'smoke', '--dry-run', '--file', ALPHA])
  assert.throws(() => buildRunnerArgs([]), /cannot be empty/)
  assert.equal(args.filter(arg => arg === '--file').length, 3)
  assert.equal(args.includes('--baseline'), false)
  assert.equal(args.includes('--diagnostic'), false)
})

test('browser-smoke --dry-run delegates through the existing runner and reports selected-strict non-formal semantics', () => {
  const result = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'browser-smoke.ts'), '--dry-run'], {
    cwd: repoRoot, encoding: 'utf8', timeout: 30_000,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const plan = JSON.parse(result.stdout) as Record<string, any>
  assert.equal(plan.mode, 'serial')
  assert.equal(plan.selection.source, 'smoke')
  assert.equal(plan.selection.fullSuite, false)
  assert.deepEqual(plan.selection.selectedFiles, EXPECTED_REAL_SELECTION)
  assert.equal(plan.selection.counts.selected, EXPECTED_REAL_SELECTION.length)
  assert.ok(plan.selection.counts.discovered > EXPECTED_REAL_SELECTION.length)
  assert.equal(plan.acceptanceMode, 'selected-strict')
  assert.equal(plan.acceptanceQualification, 'selected-strict')
  assert.equal(plan.acceptanceStrict, true)
  assert.equal(plan.acceptanceFormal, false)
  assert.deepEqual(plan.files, EXPECTED_REAL_SELECTION)
})
