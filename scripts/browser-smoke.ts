import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discoverBrowserTestFiles, EXIT_OK, EXIT_USAGE } from './browser-tests-core.ts'

export const SMOKE_CONFIG_SCHEMA_VERSION = 1
export const SMOKE_CONFIG_RELATIVE_PATH = 'scripts/browser-smoke-files.json'
export const SMOKE_RUNNER_RELATIVE_PATH = 'scripts/browser-tests.ts'
export const SMOKE_MIN_FILES = 3
export const SMOKE_MAX_FILES = 5

export class SmokeCliError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SmokeCliError'
  }
}

export interface SmokeCliOptions {
  help: boolean
  list: boolean
  dryRun: boolean
  out: string | null
}

export interface SmokeRunResult {
  exitCode: number | null
  signal: NodeJS.Signals | null
}

export type SmokeSpawn = typeof spawn

export interface SmokeRunDependencies {
  root?: string
  spawnRunner?: SmokeSpawn
  stdout?: (chunk: string) => void
  stderr?: (chunk: string) => void
}

const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)))

const SIGNAL_EXIT_CODES: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGBUS: 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGSEGV: 11,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
}

export function helpText(): string {
  return [
    'OctoDay browser smoke runner',
    '',
    'Usage:',
    '  node scripts/browser-smoke.ts [--out DIR]',
    '  node scripts/browser-smoke.ts --list',
    '  node scripts/browser-smoke.ts --dry-run [--out DIR]',
    '  node scripts/browser-smoke.ts --help',
    '',
    'Runs the fixed selection in scripts/browser-smoke-files.json through the existing',
    'structured serial runner:',
    '  node scripts/browser-tests.ts --mode serial --selection-origin smoke --file ... [--out DIR]',
    '',
    'The selection is fixed in the repository. There is no option or environment variable',
    'to replace or extend the file list, and invalid or empty selections are rejected before',
    'the runner starts. A smoke run is a selected-strict, non-formal run: it cannot serve as',
    'a baseline or as formal acceptance evidence.',
    '',
    'Options:',
    '  --out DIR       run directory passed through to scripts/browser-tests.ts',
    '  --list          print the validated fixed selection, one path per line, without running tests',
    '  --dry-run       validate the fixed selection and delegate --dry-run to scripts/browser-tests.ts',
    '  --help, -h      show this help',
    '',
    'Exit codes follow scripts/browser-tests.ts; invalid arguments or configuration exit with 2.',
  ].join('\n')
}

export function parseSmokeCli(argv: readonly string[]): SmokeCliOptions {
  const options: SmokeCliOptions = { help: false, list: false, dryRun: false, out: null }
  let outSeen = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '-h' || arg === '--help') {
      options.help = true
      continue
    }
    if (arg === '--list') {
      options.list = true
      continue
    }
    if (arg === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (arg === '--out' || arg.startsWith('--out=')) {
      if (outSeen) throw new SmokeCliError('--out may be provided only once')
      outSeen = true
      let value: string
      if (arg === '--out') {
        if (index + 1 >= argv.length) throw new SmokeCliError('--out requires a directory value')
        value = argv[++index]
      } else {
        value = arg.slice('--out='.length)
      }
      if (value.length === 0) throw new SmokeCliError('--out requires a non-empty directory value')
      if (value.startsWith('-')) throw new SmokeCliError('--out requires a directory value')
      options.out = value
      continue
    }
    if (arg.startsWith('-')) throw new SmokeCliError(`Unknown option: ${arg}`)
    throw new SmokeCliError(`Unknown argument: ${arg}`)
  }
  if (options.list && options.out !== null) throw new SmokeCliError('--list cannot be combined with --out')
  if (options.list && options.dryRun) throw new SmokeCliError('--list cannot be combined with --dry-run')
  return options
}

function compareRepoPaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function validateSmokeEntry(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new SmokeCliError(`Smoke config file entry must be a string: ${JSON.stringify(raw)}`)
  }
  if (raw.length === 0) throw new SmokeCliError('Smoke config file entry must not be empty')
  if (raw.includes('\0')) throw new SmokeCliError('Smoke config file entry must not contain a NUL byte')
  if (raw !== raw.trim()) {
    throw new SmokeCliError(`Smoke config file entry must not contain leading or trailing whitespace: ${JSON.stringify(raw)}`)
  }
  if (raw.includes('\\')) {
    throw new SmokeCliError(`Smoke config file entry must use forward slashes ("/"); Windows separators are not allowed: ${JSON.stringify(raw)}`)
  }
  if (isAbsolute(raw) || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new SmokeCliError(`Smoke config file entry must be a repository-relative path; absolute paths are not allowed: ${JSON.stringify(raw)}`)
  }
  const segments = raw.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
    throw new SmokeCliError(`Smoke config file entry must be a normalized repository-relative path without "." or ".." segments: ${JSON.stringify(raw)}`)
  }
  if (segments[0] !== 'tests' || segments[1] !== 'browser') {
    throw new SmokeCliError(`Smoke config file entry must be under tests/browser/: ${JSON.stringify(raw)}`)
  }
  if (segments.length !== 3) {
    throw new SmokeCliError(`Smoke config file entry must be a direct child of tests/browser (no subdirectories): ${JSON.stringify(raw)}`)
  }
  const name = segments[2]
  if (!name.endsWith('.spec.ts') || name === '.spec.ts') {
    throw new SmokeCliError(`Smoke config file entry must name a .spec.ts browser test under tests/browser/: ${JSON.stringify(raw)}`)
  }
  return raw
}

/**
 * Validates the fixed smoke manifest document against the discovered
 * tests/browser/*.spec.ts inventory. Returns canonical sorted repo-relative
 * paths; never falls back to a full or partial selection.
 */
export function validateSmokeConfig(raw: unknown, discoveredFiles: readonly string[]): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SmokeCliError('Smoke config must be a JSON object with schemaVersion and files')
  }
  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'schemaVersion' && key !== 'files') {
      throw new SmokeCliError(`Smoke config contains unknown field ${JSON.stringify(key)}; only schemaVersion and files are allowed`)
    }
  }
  if (record.schemaVersion !== SMOKE_CONFIG_SCHEMA_VERSION) {
    throw new SmokeCliError(`Smoke config schemaVersion must be ${SMOKE_CONFIG_SCHEMA_VERSION}; received ${JSON.stringify(record.schemaVersion)}`)
  }
  const entries = record.files
  if (!Array.isArray(entries)) {
    throw new SmokeCliError('Smoke config files must be an array of repository-relative test paths')
  }
  if (entries.length === 0) throw new SmokeCliError('Smoke config files must not be empty')
  if (entries.length < SMOKE_MIN_FILES || entries.length > SMOKE_MAX_FILES) {
    throw new SmokeCliError(`Smoke config must list ${SMOKE_MIN_FILES} to ${SMOKE_MAX_FILES} files; received ${entries.length}`)
  }
  const discovered = new Set(discoveredFiles)
  const selected = new Set<string>()
  for (const entry of entries) {
    const file = validateSmokeEntry(entry)
    if (selected.has(file)) throw new SmokeCliError(`Smoke config contains duplicate file entry: ${file}`)
    if (!discovered.has(file)) {
      throw new SmokeCliError(`Smoke config file is not present in the discovered tests/browser/*.spec.ts inventory (missing, deleted, or unknown): ${file}`)
    }
    selected.add(file)
  }
  return [...selected].sort(compareRepoPaths)
}

export function loadSmokeSelection(root: string): string[] {
  const configPath = join(root, ...SMOKE_CONFIG_RELATIVE_PATH.split('/'))
  let text: string
  try {
    const stats = statSync(configPath)
    if (!stats.isFile()) throw new SmokeCliError(`Smoke config path is not a regular file: ${SMOKE_CONFIG_RELATIVE_PATH}`)
    text = readFileSync(configPath, 'utf8')
  } catch (error) {
    if (error instanceof SmokeCliError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new SmokeCliError(`Smoke config file not found: ${SMOKE_CONFIG_RELATIVE_PATH}`)
    throw new SmokeCliError(`Unable to read smoke config ${SMOKE_CONFIG_RELATIVE_PATH}: ${(error as Error).message}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new SmokeCliError(`Unable to parse smoke config ${SMOKE_CONFIG_RELATIVE_PATH}: ${(error as Error).message}`)
  }
  let discovered: string[]
  try {
    discovered = discoverBrowserTestFiles(root)
  } catch (error) {
    throw new SmokeCliError(`Unable to discover browser test files: ${(error as Error).message}`)
  }
  return validateSmokeConfig(parsed, discovered)
}

export function buildRunnerArgs(files: readonly string[], options: { out?: string | null; dryRun?: boolean } = {}): string[] {
  if (files.length === 0) throw new SmokeCliError('Smoke selection cannot be empty')
  const args = ['--mode', 'serial', '--selection-origin', 'smoke']
  if (options.dryRun) args.push('--dry-run')
  for (const file of files) args.push('--file', file)
  if (options.out) args.push('--out', options.out)
  return args
}

export function resolveSmokeExit(code: number | null, signal: NodeJS.Signals | null): number {
  if (!signal) return code ?? 1
  const number = SIGNAL_EXIT_CODES[signal]
  return number === undefined ? 1 : 128 + number
}

function writeLine(write: (chunk: string) => void, line: string): void {
  write(line.endsWith('\n') ? line : `${line}\n`)
}

export async function runSmokeCli(argv: readonly string[], dependencies: SmokeRunDependencies = {}): Promise<SmokeRunResult> {
  const root = dependencies.root ?? repoRoot
  const spawnRunner = dependencies.spawnRunner ?? spawn
  const stdout = dependencies.stdout ?? ((chunk: string) => { process.stdout.write(chunk) })
  const stderr = dependencies.stderr ?? ((chunk: string) => { process.stderr.write(chunk) })

  let options: SmokeCliOptions
  try {
    options = parseSmokeCli(argv)
  } catch (error) {
    if (error instanceof SmokeCliError) {
      writeLine(stderr, `Error: ${error.message}`)
      writeLine(stderr, 'Run with --help for usage')
      return { exitCode: EXIT_USAGE, signal: null }
    }
    throw error
  }
  if (options.help) {
    writeLine(stdout, helpText())
    return { exitCode: EXIT_OK, signal: null }
  }

  let files: string[]
  try {
    files = loadSmokeSelection(root)
  } catch (error) {
    if (error instanceof SmokeCliError) {
      writeLine(stderr, `Error: ${error.message}`)
      return { exitCode: EXIT_USAGE, signal: null }
    }
    throw error
  }
  if (options.list) {
    for (const file of files) writeLine(stdout, file)
    return { exitCode: EXIT_OK, signal: null }
  }

  let args: string[]
  try {
    args = buildRunnerArgs(files, options)
  } catch (error) {
    if (error instanceof SmokeCliError) {
      writeLine(stderr, `Error: ${error.message}`)
      return { exitCode: EXIT_USAGE, signal: null }
    }
    throw error
  }
  const runnerPath = join(root, ...SMOKE_RUNNER_RELATIVE_PATH.split('/'))
  try {
    if (!statSync(runnerPath).isFile()) throw new Error('not a regular file')
  } catch {
    writeLine(stderr, `Error: browser test runner not found: ${SMOKE_RUNNER_RELATIVE_PATH}`)
    return { exitCode: EXIT_USAGE, signal: null }
  }

  let child: ChildProcess
  try {
    child = spawnRunner(process.execPath, [runnerPath, ...args], {
      cwd: root,
      stdio: 'inherit',
      shell: false,
    })
  } catch (error) {
    writeLine(stderr, `Error: failed to start browser test runner: ${(error as Error).message}`)
    return { exitCode: 1, signal: null }
  }

  const forwardSignal = (signal: NodeJS.Signals): void => {
    if (child.exitCode !== null || child.signalCode !== null) return
    try { child.kill(signal) } catch {}
  }
  const onSigint = (): void => { forwardSignal('SIGINT') }
  const onSigterm = (): void => { forwardSignal('SIGTERM') }
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)

  return await new Promise<SmokeRunResult>((resolvePromise) => {
    let settled = false
    const finish = (result: SmokeRunResult): void => {
      if (settled) return
      settled = true
      process.removeListener('SIGINT', onSigint)
      process.removeListener('SIGTERM', onSigterm)
      resolvePromise(result)
    }
    child.once('error', error => {
      writeLine(stderr, `Error: failed to start browser test runner: ${error.message}`)
      finish({ exitCode: 1, signal: null })
    })
    child.once('exit', (code, signal) => {
      finish({ exitCode: code, signal })
    })
  })
}

const isDirectInvocation = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const entryPath = resolve(entry)
    const modulePath = resolve(fileURLToPath(import.meta.url))
    return process.platform === 'win32'
      ? entryPath.toLowerCase() === modulePath.toLowerCase()
      : entryPath === modulePath
  } catch {
    return false
  }
})()

if (isDirectInvocation) {
  runSmokeCli(process.argv.slice(2)).then(result => {
    if (result.signal) {
      try { process.kill(process.pid, result.signal) } catch {}
      process.exitCode = resolveSmokeExit(result.exitCode, result.signal)
    } else {
      process.exitCode = result.exitCode ?? 1
    }
  }).catch(error => {
    console.error(`[browser-smoke] unhandled exception: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exitCode = EXIT_USAGE
  })
}
