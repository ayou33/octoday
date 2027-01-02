import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BROWSER_TEST_MANIFEST_SCHEMA_VERSION, canonicalFilesystemPath, createSelectionRecord, isSelectionFormalEligible, parseSelectionRecord,
  toPosixPath,
  type SelectionRecord, type SelectionSource,
} from './browser-test-report-shared.ts'

export type Mode = 'serial' | 'concurrency' | 'shard'
export type Strategy = 'round-robin' | 'duration'
export type ShardStatus = 'pending' | 'running' | 'passed' | 'failed' | 'cancelled' | 'timed-out' | 'error'
export type RunStatus = 'running' | 'passed' | 'failed' | 'cancelled' | 'timed-out' | 'error'

export const HARD_MAX_CONCURRENCY = 4
export const DEFAULT_CONCURRENCY = 2
export const DEFAULT_MAX_PARALLEL = 2
export const MAX_SHARDS = 32
export const EXIT_OK = 0
export const EXIT_TEST_FAILURE = 1
export const EXIT_USAGE = 2
export const EXIT_VERIFY_FAILURE = 3
export const EXIT_TIMEOUT = 124
export const EXIT_SIGINT = 130
export const EXIT_SIGTERM = 143

export const NOTIFICATION_ENV_KEYS = [
  'OCTODAY_TEST_NOTIFICATIONS',
  'OCTODAY_TEST_NOTIFICATIONS_LOG',
  'OCTODAY_DISABLE_COLLAB_NOTICES',
  'OCTODAY_TEST_DESKTOP_LOG',
  'OCTODAY_TEST_ENV_PROBE',
] as const

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

export interface MachineProfile {
  cpus: number
  availableParallelism: number
  totalMemBytes: number
}

export function readMachineProfile(): MachineProfile {
  const list = cpus()
  return {
    cpus: list.length,
    availableParallelism: availableParallelism(),
    totalMemBytes: totalmem(),
  }
}

// Conservative resource ceiling shared by every mode. Values are deliberately
// below the raw machine count because each browser test file owns a server and a browser.
export function maxConcurrencyForMachine(machine: MachineProfile): number {
  const cpu = Math.max(1, Math.floor(machine.availableParallelism || machine.cpus || 1))
  const memoryGB = machine.totalMemBytes / (1024 ** 3)
  if (cpu < 2 || memoryGB < 4) return 1
  if (cpu < 4 || memoryGB < 8) return 2
  return HARD_MAX_CONCURRENCY
}

export interface CliOptions {
  help: boolean
  mode: Mode
  dryRun: boolean
  concurrency: number
  shards: number | null
  strategy: Strategy | null
  concurrencyInShard: number | null
  maxParallel: number
  durations: string | null
  serialGroups: string | null
  out: string | null
  runId: string | null
  baseline: string | null
  diagnostic: boolean
  reporter: string
  verifyScript: string
  timeoutMs: number
  /** Raw repeatable --file values in the order they were provided. */
  requestedFiles: string[]
  selectionOrigin: SelectionOriginOption | null
  sourceRunId: string | null
}

export type SelectionOriginOption = Exclude<SelectionSource, 'full'>

export const SELECTION_ORIGIN_OPTIONS: readonly SelectionOriginOption[] = ['explicit', 'affected', 'rerun', 'smoke']

const STRING_OPTIONS = new Set([
  'mode', 'concurrency', 'shards', 'strategy', 'concurrency-in-shard', 'max-parallel',
  'durations', 'serial-groups', 'out', 'run-id', 'baseline', 'reporter', 'verify-script', 'timeout-ms',
  'selection-origin', 'source-run',
])
const BOOLEAN_OPTIONS = new Set(['dry-run', 'help', 'diagnostic'])

function parseIntegerOption(raw: string, flag: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw)) throw new UsageError(`--${flag} requires an integer from ${min} to ${max}, received ${JSON.stringify(raw)}`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new UsageError(`--${flag} requires an integer from ${min} to ${max}, received ${JSON.stringify(raw)}`)
  }
  return value
}

export function validateRunId(runId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(runId)) {
    throw new UsageError('--run-id may contain only letters, digits, dots, underscores, and hyphens; length 1 to 80; and must start with a letter or digit')
  }
  return runId
}

export function parseCli(argv: string[], machine: MachineProfile = readMachineProfile()): CliOptions {
  const values: Record<string, string | boolean> = {}
  const requestedFiles: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '-h') { values.help = true; continue }
    if (!arg.startsWith('--')) throw new UsageError(`Unknown argument: ${arg}`)
    const equals = arg.indexOf('=')
    const key = equals >= 0 ? arg.slice(2, equals) : arg.slice(2)
    let value: string | undefined = equals >= 0 ? arg.slice(equals + 1) : undefined
    if (BOOLEAN_OPTIONS.has(key)) {
      if (value !== undefined) throw new UsageError(`Option --${key} does not accept a value`)
      values[key] = true
      continue
    }
    if (key !== 'file' && !STRING_OPTIONS.has(key)) throw new UsageError(`Unknown option: --${key}`)
    if (value === undefined) {
      if (index + 1 >= argv.length) throw new UsageError(`Option --${key} requires a value`)
      value = argv[++index]
      if (value.startsWith('--')) throw new UsageError(`Option --${key} requires a value`)
    }
    if (value === '') throw new UsageError(`Option --${key} cannot be empty`)
    if (key === 'file') {
      requestedFiles.push(value)
      continue
    }
    values[key] = value
  }

  const help = values.help === true
  const cap = maxConcurrencyForMachine(machine)
  const has = (key: string) => key in values
  const text = (key: string) => values[key] as string | undefined

  const rawMode = text('mode') ?? 'serial'
  if (rawMode !== 'serial' && rawMode !== 'concurrency' && rawMode !== 'shard') {
    throw new UsageError(`--mode accepts only serial, concurrency, or shard; received ${JSON.stringify(rawMode)}`)
  }
  const mode: Mode = rawMode
  const rawStrategy = text('strategy')
  if (rawStrategy !== undefined && rawStrategy !== 'round-robin' && rawStrategy !== 'duration') {
    throw new UsageError(`--strategy accepts only round-robin or duration; received ${JSON.stringify(rawStrategy)}`)
  }
  const shardOnly = ['shards', 'strategy', 'concurrency-in-shard', 'max-parallel']
  if (mode !== 'shard') {
    for (const key of shardOnly) {
      if (has(key)) throw new UsageError(`--${key} is only valid with --mode shard`)
    }
  }
  if (mode !== 'concurrency' && has('concurrency')) {
    throw new UsageError('--concurrency is only valid with --mode concurrency')
  }
  if (mode !== 'shard' && has('durations')) {
    throw new UsageError('--durations is only valid with --mode shard')
  }
  if (mode !== 'shard' && has('serial-groups')) {
    throw new UsageError('--serial-groups is only valid with --mode shard; concurrency mode cannot enforce file groups and risks shared-resource contention')
  }

  const concurrency = mode === 'concurrency'
    ? (has('concurrency')
      ? parseIntegerOption(text('concurrency')!, 'concurrency', 1, HARD_MAX_CONCURRENCY)
      : Math.min(DEFAULT_CONCURRENCY, cap))
    : mode === 'serial' ? 1 : 0
  if (mode === 'concurrency' && concurrency > cap) {
    throw new UsageError(`Recommended concurrency cap for this machine is ${cap} (requested ${concurrency}); lower --concurrency`)
  }

  if (mode === 'shard' && !has('shards')) throw new UsageError('--mode shard requires --shards <count>')
  const shards = mode === 'shard'
    ? parseIntegerOption(text('shards') ?? '', 'shards', 1, MAX_SHARDS)
    : null
  const strategy: Strategy | null = mode === 'shard' ? (rawStrategy as Strategy | undefined) ?? 'round-robin' : null
  const concurrencyInShard = mode === 'shard'
    ? (has('concurrency-in-shard')
      ? parseIntegerOption(text('concurrency-in-shard')!, 'concurrency-in-shard', 1, HARD_MAX_CONCURRENCY)
      : 1)
    : null
  if (concurrencyInShard !== null && concurrencyInShard > cap) {
    throw new UsageError(`Recommended concurrency cap for this machine is ${cap} (current --concurrency-in-shard ${concurrencyInShard})`)
  }
  let maxParallel = 1
  if (mode === 'shard') {
    maxParallel = has('max-parallel')
      ? parseIntegerOption(text('max-parallel')!, 'max-parallel', 1, HARD_MAX_CONCURRENCY)
      : Math.min(DEFAULT_MAX_PARALLEL, cap)
    if (maxParallel > cap) {
      throw new UsageError(`Recommended concurrency cap for this machine is ${cap} (current --max-parallel ${maxParallel})`)
    }
    if (maxParallel < concurrencyInShard!) {
      throw new UsageError(`--max-parallel (${maxParallel}) cannot be less than --concurrency-in-shard (${concurrencyInShard})`)
    }
  }

  const runId = text('run-id') !== undefined ? validateRunId(text('run-id')!) : null
  const timeoutMs = has('timeout-ms')
    ? parseIntegerOption(text('timeout-ms')!, 'timeout-ms', 0, 86_400_000)
    : 0
  const diagnostic = values.diagnostic === true
  const baseline = text('baseline') ?? null
  if (requestedFiles.length > 0 && mode !== 'serial') {
    throw new UsageError(`--file selection is only valid with --mode serial; received --mode ${mode}`)
  }
  if (requestedFiles.length > 0 && baseline !== null) {
    throw new UsageError('--file selection cannot be combined with --baseline; a selected run is never eligible as a formal baseline or formal equivalence comparison')
  }
  if (mode === 'concurrency' && !diagnostic) {
    throw new UsageError(
      '--mode concurrency cannot enforce shared-resource serial groups and is not allowed as a formal equivalence acceptance mode (rejected even with --baseline).'
      + 'Use --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline <serial baseline dir> for formal equivalence acceptance;'
      + 'pass --diagnostic explicitly for controlled concurrent sampling or diagnostics.',
    )
  }
  if (mode !== 'serial' && !diagnostic && baseline === null) {
    throw new UsageError(
      `--mode ${mode} is a formal equivalence acceptance mode by default and requires --baseline <successful serial baseline run dir>.`
      + `Run pnpm test:browser:serial to create a serial baseline, then retry with --baseline <runDir>;`
      + `pass --diagnostic explicitly to diagnose only shard/concurrency behavior or timing, or use --mode serial.`,
    )
  }

  const hasSelection = requestedFiles.length > 0
  const rawSelectionOrigin = text('selection-origin')
  if (rawSelectionOrigin !== undefined && !(SELECTION_ORIGIN_OPTIONS as readonly string[]).includes(rawSelectionOrigin)) {
    throw new UsageError(`--selection-origin accepts only ${SELECTION_ORIGIN_OPTIONS.join(', ')}; received ${JSON.stringify(rawSelectionOrigin)}`)
  }
  const selectionOrigin = rawSelectionOrigin !== undefined ? rawSelectionOrigin as SelectionOriginOption : null
  const rawSourceRun = text('source-run')
  const sourceRunId = rawSourceRun !== undefined ? validateRunId(rawSourceRun) : null
  if (hasSelection && mode !== 'serial') {
    throw new UsageError(`--file selection is only valid with --mode serial; received --mode ${mode}`)
  }
  if (hasSelection && baseline !== null) {
    throw new UsageError('--file selection cannot be combined with --baseline; a selected run is never eligible as a formal baseline or formal equivalence comparison')
  }
  if (!hasSelection) {
    if (selectionOrigin !== null) throw new UsageError('--selection-origin requires at least one --file selection')
    if (sourceRunId !== null) throw new UsageError('--source-run requires at least one --file selection')
  } else {
    const origin = selectionOrigin ?? 'explicit'
    if (origin === 'rerun' && sourceRunId === null) {
      throw new UsageError('--selection-origin rerun requires --source-run <runId>')
    }
    if (origin !== 'rerun' && sourceRunId !== null) {
      throw new UsageError('--source-run is only valid with --selection-origin rerun')
    }
  }

  return {
    help,
    mode,
    dryRun: values['dry-run'] === true,
    concurrency: mode === 'shard' ? concurrencyInShard! : concurrency,
    shards,
    strategy,
    concurrencyInShard,
    maxParallel,
    durations: text('durations') ?? null,
    serialGroups: text('serial-groups') ?? null,
    out: text('out') ?? null,
    runId,
    baseline,
    diagnostic,
    reporter: text('reporter') ?? 'scripts/browser-test-reporter.ts',
    verifyScript: text('verify-script') ?? 'scripts/browser-test-verify.ts',
    timeoutMs,
    requestedFiles,
    selectionOrigin: hasSelection ? (selectionOrigin ?? 'explicit') : null,
    sourceRunId: hasSelection && (selectionOrigin ?? 'explicit') === 'rerun' ? sourceRunId : null,
  }
}

export function helpText(): string {
  return [
    'OctoDay browser test runner',
    '',
    'Usage:',
    '  # Formal serial baseline (usable as the baseline for later formal equivalence acceptance)',
    '  node scripts/browser-tests.ts --mode serial [--out DIR]',
    '  # Non-formal serial selection (repeatable --file; never a formal baseline or equivalent result)',
    '  node scripts/browser-tests.ts --mode serial --file <tests/browser/file.spec.ts> [--file <path>...] [--out DIR]',
    '  # Formal equivalence acceptance: requires an independent, same-input, fully passing serial baseline (only shard/serial supported)',
    '  node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline <baseline run dir> [--durations PATH]',
    '  # concurrency does not support serial groups and is diagnostics-only:',
    '  node scripts/browser-tests.ts --mode concurrency --concurrency 2 --diagnostic',
    '  # Diagnostic run: runs without a baseline; manifest and output explicitly mark it non-formal',
    '  node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --diagnostic [--baseline DIR] [--durations PATH]',
    '',
    'Acceptance semantics:',
    '  formal (default, without --diagnostic)',
    '    - shard/concurrency are formal equivalence acceptance modes and require --baseline <runDir>; the baseline must:',
    '      * be a complete, successful (status=passed, exitCode=0, cleanup passed) serial run;',
    '      * report every case as passed, with no failures, skips, todos, cancellations, or timeouts;',
    '      * be independent of the current run (different runId, non-overlapping directories);',
    '      * have the same inputs as the current run (matching productDigest, node/platform/arch, file set and hashes, browser, and other environment fields).',
    '      A missing or invalid baseline fails immediately (exit code 2); it never silently passes sharding without a baseline.',
    '    - If no mode is specified and no valid baseline is available, the formal entry point fails and tells you to create a serial baseline or pass --diagnostic explicitly.',
    '    - A serial run is itself the formal baseline and does not require --baseline; when --baseline is provided, it is validated and compared case by case as well.',
    '    - If a formal run (including formal serial) has any case/suite/file-level failure, skip, todo, cancellation, or timeout,',
    '      acceptance fails: manifest.status=failed, non-zero exitCode (1), acceptance.formalEquivalence=false,',
    '      acceptance.qualified=false, and acceptance.warnings lists the problems; it cannot serve as a qualified baseline or formal pass;',
    '      the raw structured report is preserved unchanged to keep skip/todo records.',
    '  diagnostic (explicit --diagnostic)',
    '    - May run without a baseline to observe sharding behavior and timing;',
    '    - manifest acceptance.mode=diagnostic, formalEquivalence=false, qualified=false, and output explicitly states',
    '      "diagnostic mode (non-formal equivalence acceptance)"; it cannot be used as formal evidence or a qualified baseline;',
    '    - Skip/todo warnings are allowed: a structurally valid diagnostic run with no failures/cancellations/timeouts/crashes may exit 0;',
    '      skip/todo details are recorded in acceptance.warnings and the terminal explicitly marks the run non-formal; failures or structural errors still exit non-zero;',
    '    - When --baseline is also provided, the baseline is validated and compared, but the conclusion remains diagnostic only.',
    '',
    'Modes:',
    '  serial       all tests/browser/*.spec.ts in fixed sorted order, single process --test-concurrency=1 (same as pnpm test:browser)',
    '  concurrency  fixed file list, single Node process with controlled concurrency --test-concurrency=N; cannot enforce shared-resource serial groups,',
    '               so it is not allowed as a formal equivalence acceptance mode (rejected even with --baseline) and is only allowed with --diagnostic',
    '  shard        file sharding, each shard in its own Node child process with separate reports and logs; serial within shards by default (formal requires --baseline)',
    '',
    'Options:',
    '  --shards K                 number of shards (required for --mode shard; 1..32 and no more than the test file count)',
    '  --strategy S               round-robin (default) or duration (assigns longer historical files first to the lightest shard)',
    '  --durations PATH           historical duration source for scheduling only (JSON file, previous manifest, or run directory).',
    '                             When omitted, derived automatically from the baseline manifest/report if a baseline exists; missing or invalid sources only warn and',
    '                             fall back to balanced assignment, without affecting correctness (decided by baseline equivalence verification).',
    '                             An explicit --durations takes precedence over baseline durations.',
    '  --serial-groups PATH       JSON file: [[filename,...],...] (basenames relative to tests/browser); by default reads',
    '                             scripts/browser-tests-serial-groups.json (no groups if absent); files in the same group are never split',
    '  --concurrency N            per-process concurrency for --mode concurrency (default 2, hard cap 4, subject to the machine recommended cap).',
    '                             concurrency mode does not enforce serial groups; shared-resource file groups cannot be constrained and may race;',
    '                             use --mode shard when you need serial groups (both round-robin and duration honor groups)',
    '  --concurrency-in-shard N   --test-concurrency within each shard (default 1). When non-empty serial groups are loaded,',
    '                             concurrency > 1 inside a shard breaks shared-resource mutual exclusion and is rejected (exit code 2); serial within shards by default',
    '  --max-parallel N           global concurrency cap shared by all shard child processes (default 2; when in-shard concurrency > 1, at most floor(N/in-shard concurrency) shards run at once)',
    '  --out DIR                  run directory (must not exist or must be empty; by default creates octoday-browser-tests/<runId> under the system temp directory)',
    '  --run-id ID                explicit unique run ID (generated automatically by default)',
    '  --baseline DIR             required baseline for formal equivalence acceptance (optional in diagnostic mode); validated before the run and used after it by',
    '                             scripts/browser-test-verify.ts --run <current dir> --baseline <baseline dir> for case-by-case comparison',
    '  --diagnostic               explicitly mark a diagnostic run (non-formal equivalence acceptance, baseline optional); manifest records',
    '                             acceptance.mode=diagnostic, formalEquivalence=false; must not be used for formal acceptance',
    '  --reporter PATH            structured test reporter path (default scripts/browser-test-reporter.ts)',
    '  --verify-script PATH       independent verification script path (default scripts/browser-test-verify.ts)',
    '  --timeout-ms N             wall-clock timeout for the whole run in milliseconds (0 disables)',
    '  --file PATH                repeatable; serial-only explicit selection of discovered tests/browser/*.spec.ts files.',
    '                             Windows separators and absolute paths inside the workspace are normalized; empty, unknown, duplicate,',
    '                             outside-root, non-serial, or --baseline-conflicting selections are rejected (exit code 2).',
    '                             A selected run (even all files) records selection.source=explicit and stays non-formal: qualified=false,',
    '                             formalEquivalence=false, and it can never be used as a baseline or formal comparison.',
    '  --selection-origin S       internal selection origin for --file: explicit (default), affected, rerun, or smoke; requires --file',
    '  --source-run ID            source run ID recorded in selection.sourceRunId; only valid with --selection-origin rerun (requires --file)',
    '  --dry-run                  only print file discovery, duration matching, acceptance mode, selection, and shard plan as JSON; no tests, no files written, baseline not validated',
    '  --help, -h                 show this help',
    '',
    'Isolation and artifacts:',
    '  - Each test child process strips inherited test notification variables and explicitly sets OCTODAY_TEST_NOTIFICATIONS=silent;',
    '    notification log paths live under logs/ in this run directory; real is never set.',
    '  - The run directory contains manifest.json, reports/shard-N.jsonl (custom reporter events),',
    '    reports/shard-N.durations.jsonl, logs/shard-N.stdout.log, and logs/shard-N.stderr.log.',
    '  - Shard index starts at 0, matching OCTODAY_TEST_SHARD_ID and scripts/browser-test-verify.ts.',
    '  - The runner discovers tests/browser/*.spec.ts and fixes them as a sorted list; no shell glob is used.',
    '  - scripts/browser-test-verify.ts runs automatically when present; passing --baseline also performs per-case comparison.',
    '  - In formal mode, a missing valid baseline or verification script fails directly and never produces a "passed" conclusion; diagnostic mode marks itself non-formal.',
    '  - manifest records acceptance (mode, formalEquivalence, qualified, baselineComparison, note,',
    '    baseline, warnings, outcomes) and durations (scheduling duration source, errors, and unknown files).',
    '  - When a formal serial baseline is created, the structured report is checked automatically: skips, todos, cancellations, timeouts, or failures make status=failed and exit non-zero.',
    '',
    'Exit codes:',
    '  0 passed or structurally valid diagnostic run (diagnostic runs with skips/todos are still non-formal, explicitly marked in manifest/output);',
    '  1 test failure, formal run with skip/todo/cancellation/timeout/failure, missing report, or cleanup failure;',
    '  2 argument, configuration, or baseline validation error; 3 independent verification failure;',
    '  124 wall-clock timeout; 130 cancelled by SIGINT; 143 cancelled by SIGTERM.',
  ].join('\n')
}

export function discoverBrowserTestFiles(root: string): string[] {
  const directory = join(root, 'tests', 'browser')
  if (!existsSync(directory)) throw new UsageError(`Browser test directory not found: ${directory}`)
  const names = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.spec.ts'))
    .map(entry => entry.name)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  return names.map(name => `tests/browser/${name}`)
}

function selectionPathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/**
 * Normalizes a user-supplied --file value (including Windows separators,
 * absolute paths under the workspace, spaces, and Unicode) and validates it
 * against the discovered tests/browser/*.spec.ts inventory.
 */
export function normalizeSelectionFilePath(input: string, root: string, discoveredFiles: string[]): string {
  const trimmed = input.trim()
  if (trimmed.length === 0) throw new UsageError('--file path cannot be empty')
  if (trimmed.includes('\0')) throw new UsageError(`--file path contains a NUL byte: ${JSON.stringify(input)}`)
  const rootCanonical = canonicalFilesystemPath(root)
  const lookup = new Map<string, string>()
  for (const file of discoveredFiles) {
    lookup.set(selectionPathKey(canonicalFilesystemPath(join(rootCanonical, file))), file)
  }
  const slashed = trimmed.replace(/\\/g, '/')
  const looksAbsolute = isAbsolute(trimmed) || /^[A-Za-z]:\//.test(slashed) || slashed.startsWith('/')
  const candidate = canonicalFilesystemPath(looksAbsolute ? resolve(trimmed) : resolve(rootCanonical, slashed))
  const rel = relative(rootCanonical, candidate)
  const inside = rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel)
  if (!inside) {
    throw new UsageError(`--file path is outside the workspace root: ${JSON.stringify(input)}`)
  }
  const match = lookup.get(selectionPathKey(candidate))
  if (!match) {
    throw new UsageError(`--file must name a discovered tests/browser/*.spec.ts file: ${JSON.stringify(input)} (resolved to ${toPosixPath(rel)})`)
  }
  return match
}

export interface FileSelectionResult {
  source: SelectionOriginOption
  selectedFiles: string[]
  requestedFiles: string[]
  record: SelectionRecord
}

/**
 * Resolves repeatable --file values into a deterministic discovery-ordered
 * selection. Rejects empty, unknown, duplicate, outside-root, and non-spec paths.
 */
export function resolveFileSelection(
  requested: string[],
  discoveredFiles: string[],
  root: string,
  options: { source?: SelectionOriginOption; sourceRunId?: string | null } = {},
): FileSelectionResult {
  if (requested.length === 0) throw new UsageError('--file selection cannot be empty')
  const source = options.source ?? 'explicit'
  if (!(SELECTION_ORIGIN_OPTIONS as readonly string[]).includes(source)) {
    throw new UsageError(`--selection-origin accepts only ${SELECTION_ORIGIN_OPTIONS.join(', ')}; received ${JSON.stringify(source)}`)
  }
  const sourceRunId = options.sourceRunId ?? null
  if (source === 'rerun') {
    if (sourceRunId === null) throw new UsageError('--selection-origin rerun requires --source-run <runId>')
    validateRunId(sourceRunId)
  } else if (sourceRunId !== null) {
    throw new UsageError('--source-run is only valid with --selection-origin rerun')
  }
  const normalizedRequested: string[] = []
  const seen = new Set<string>()
  for (const raw of requested) {
    const match = normalizeSelectionFilePath(raw, root, discoveredFiles)
    if (seen.has(match)) throw new UsageError(`--file selection contains duplicate file: ${match}`)
    seen.add(match)
    normalizedRequested.push(match)
  }
  const selectedFiles = discoveredFiles.filter(file => seen.has(file))
  if (selectedFiles.length === 0) throw new UsageError('--file selection did not match any discovered tests/browser/*.spec.ts file')
  const record = createSelectionRecord({
    source,
    discoveredFiles,
    selectedFiles,
    requestedFiles: normalizedRequested,
    sourceRunId,
  })
  return { source, selectedFiles, requestedFiles: normalizedRequested, record }
}

export function createFullSelectionRecord(discoveredFiles: string[]): SelectionRecord {
  return createSelectionRecord({
    source: 'full',
    discoveredFiles,
    selectedFiles: discoveredFiles,
    requestedFiles: [],
    sourceRunId: null,
  })
}

export function sha256Buffer(buffer: Buffer | string): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export function sha256File(filePath: string): { sha256: string; bytes: number } {
  const content = readFileSync(filePath)
  return { sha256: sha256Buffer(content), bytes: content.byteLength }
}

export interface FileDigests {
  fileHashes: Record<string, string>
  fileSizes: Record<string, number>
  fileSetSha256: string
}

export function hashFileSet(files: string[], hashes: Record<string, string>): string {
  return sha256Buffer(files.map(file => `${file}:${hashes[file] ?? ''}`).join('\n'))
}

export function collectFileDigests(root: string, files: string[]): FileDigests {
  const fileHashes: Record<string, string> = {}
  const fileSizes: Record<string, number> = {}
  for (const file of files) {
    const digest = sha256File(join(root, file))
    fileHashes[file] = digest.sha256
    fileSizes[file] = digest.bytes
  }
  return { fileHashes, fileSizes, fileSetSha256: hashFileSet(files, fileHashes) }
}

export function hashDirectory(root: string, directory: string): { exists: false } | {
  exists: true
  sha256: string
  fileCount: number
  bytes: number
} {
  const absolute = join(root, directory)
  if (!existsSync(absolute)) return { exists: false }
  const entries: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) entries.push(full)
    }
  }
  walk(absolute)
  entries.sort((left, right) => {
    const a = relative(absolute, left).replace(/\\/g, '/')
    const b = relative(absolute, right).replace(/\\/g, '/')
    return a < b ? -1 : a > b ? 1 : 0
  })
  const digest = createHash('sha256')
  let bytes = 0
  for (const file of entries) {
    const relativePath = relative(absolute, file).replace(/\\/g, '/')
    const content = readFileSync(file)
    bytes += content.byteLength
    digest.update(`${relativePath}:${content.byteLength}:`)
    digest.update(content)
    digest.update('\n')
  }
  return { exists: true, sha256: digest.digest('hex'), fileCount: entries.length, bytes }
}

export function toRepoRelative(filePath: string, root: string): string {
  const slashed = filePath.replace(/\\/g, '/')
  if (isAbsolute(filePath) || /^[A-Za-z]:\//.test(slashed)) {
    const rel = relative(root, filePath).replace(/\\/g, '/')
    if (rel && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) return rel
    return slashed
  }
  return slashed.replace(/^\.\//, '')
}

function plainNumberRecord(value: unknown): Record<string, number> {
  const result: Record<string, number> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) result[key] = raw
  }
  return result
}

function normalizeDurationEntries(entries: Record<string, number>, root: string): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [key, duration] of Object.entries(entries)) {
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) continue
    const normalized = toRepoRelative(key, root)
    result[normalized] = Math.max(result[normalized] ?? 0, duration)
  }
  return result
}

function durationEntriesFromJson(value: unknown, root: string): Record<string, number> {
  if (Array.isArray(value)) {
    const entries: Record<string, number> = {}
    for (const item of value) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const file = record.file ?? record.path ?? record.name
      const duration = record.durationMs ?? record.duration_ms ?? record.duration
      if (typeof file === 'string' && typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
        entries[file] = duration
      }
    }
    return normalizeDurationEntries(entries, root)
  }
  if (!value || typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  if (record.fileDurations && typeof record.fileDurations === 'object') {
    return normalizeDurationEntries(plainNumberRecord(record.fileDurations), root)
  }
  if (record.durations && typeof record.durations === 'object') {
    return normalizeDurationEntries(plainNumberRecord(record.durations), root)
  }
  if (Array.isArray(record.files)) {
    const entries = durationEntriesFromJson(record.files, root)
    if (Object.keys(entries).length > 0) return entries
  }
  return normalizeDurationEntries(plainNumberRecord(record), root)
}

export function parseDurationsJsonl(text: string, root: string): Record<string, number> {
  const entries: Record<string, number> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: unknown
    try { parsed = JSON.parse(line) } catch { continue }
    if (!parsed || typeof parsed !== 'object') continue
    const record = parsed as Record<string, unknown>
    const data = (record.data && typeof record.data === 'object' ? record.data : {}) as Record<string, unknown>
    const file = typeof record.file === 'string' ? record.file
      : typeof data.file === 'string' ? data.file : undefined
    const rawDuration = record.durationMs ?? record.duration_ms ?? data.durationMs ?? data.duration_ms
    const duration = typeof rawDuration === 'number' ? rawDuration : undefined
    if (file && duration !== undefined && Number.isFinite(duration) && duration >= 0) {
      const normalized = toRepoRelative(file, root)
      entries[normalized] = Math.max(entries[normalized] ?? 0, duration)
    }
  }
  return entries
}

export function loadDurations(source: string, root: string): { durations: Record<string, number>; sourceLabel: string } {
  if (!existsSync(source)) throw new UsageError(`Duration source not found: ${source}`)
  const stats = statSync(source)
  if (stats.isFile()) {
    const text = readFileSync(source, 'utf8')
    if (source.endsWith('.jsonl')) {
      return { durations: parseDurationsJsonl(text, root), sourceLabel: source }
    }
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch (error) {
      throw new UsageError(`Unable to parse duration JSON: ${source} (${(error as Error).message})`)
    }
    const durations = durationEntriesFromJson(parsed, root)
    // A single report file passed directly may still contain JSONL events.
    if (Object.keys(durations).length === 0 && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const nested = parseDurationsJsonl(text, root)
      Object.assign(durations, nested)
    }
    return { durations, sourceLabel: source }
  }
  if (!stats.isDirectory()) throw new UsageError(`Duration source is not a file or directory: ${source}`)
  const durations: Record<string, number> = {}
  const manifestPath = join(source, 'manifest.json')
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      const direct = durationEntriesFromJson(manifest, root)
      Object.assign(durations, direct)
      if (Array.isArray(manifest.shards)) {
        for (const shard of manifest.shards) {
          if (!shard || typeof shard !== 'object') continue
          const record = shard as Record<string, unknown>
          const files = Array.isArray(record.files) ? record.files.filter((file): file is string => typeof file === 'string') : []
          const shardDuration = typeof record.durationMs === 'number' ? record.durationMs : undefined
          // Only a single-file shard can attribute its wall time to that file,
          // and only when no explicit per-file summary exists.
          if (shardDuration !== undefined && files.length === 1) {
            const normalized = toRepoRelative(files[0], root)
            if (durations[normalized] === undefined) durations[normalized] = shardDuration
          }
          if (typeof record.durationsFile === 'string' && existsSync(record.durationsFile)) {
            const parsed = parseDurationsJsonl(readFileSync(record.durationsFile, 'utf8'), root)
            for (const [file, value] of Object.entries(parsed)) durations[file] = Math.max(durations[file] ?? 0, value)
          }
        }
      }
    } catch (error) {
      throw new UsageError(`Unable to parse historical manifest: ${manifestPath} (${(error as Error).message})`)
    }
  }
  const reportsDir = join(source, 'reports')
  if (existsSync(reportsDir) && statSync(reportsDir).isDirectory()) {
    for (const name of readdirSync(reportsDir).sort()) {
      if (!name.endsWith('.durations.jsonl')) continue
      const parsed = parseDurationsJsonl(readFileSync(join(reportsDir, name), 'utf8'), root)
      for (const [file, value] of Object.entries(parsed)) durations[file] = Math.max(durations[file] ?? 0, value)
    }
  }
  if (Object.keys(durations).length === 0) {
    const manifestJson = existsSync(join(source, 'durations.json')) ? join(source, 'durations.json') : null
    if (manifestJson) Object.assign(durations, durationEntriesFromJson(JSON.parse(readFileSync(manifestJson, 'utf8')), root))
  }
  return { durations, sourceLabel: source }
}

export function matchDurations(files: string[], raw: Record<string, number>, root: string): {
  matched: Record<string, number>
  unknown: string[]
} {
  const normalized = normalizeDurationEntries(raw, root)
  const byBasename = new Map<string, string[]>()
  for (const key of Object.keys(normalized)) {
    const name = basename(key)
    const list = byBasename.get(name) ?? []
    list.push(key)
    byBasename.set(name, list)
  }
  const matched: Record<string, number> = {}
  const unknown: string[] = []
  for (const file of files) {
    if (normalized[file] !== undefined) {
      matched[file] = normalized[file]
      continue
    }
    const candidates = byBasename.get(basename(file)) ?? []
    if (candidates.length === 1 && normalized[candidates[0]] !== undefined) {
      matched[file] = normalized[candidates[0]]
    } else {
      unknown.push(file)
    }
  }
  return { matched, unknown }
}

export function medianDuration(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export interface SerialGroupsResult {
  groups: string[][]
  ignored: string[]
  source: string | null
}

export function loadSerialGroups(source: string | null, files: string[], root: string): SerialGroupsResult {
  let resolved: string | null = null
  let explicit = false
  if (source) {
    resolved = source
    explicit = true
  } else {
    const candidate = join(root, 'scripts', 'browser-tests-serial-groups.json')
    if (existsSync(candidate)) resolved = candidate
  }
  if (!resolved) return { groups: [], ignored: [], source: null }
  if (!existsSync(resolved)) {
    if (explicit) throw new UsageError(`Serial group config not found: ${resolved}`)
    return { groups: [], ignored: [], source: null }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(resolved, 'utf8'))
  } catch (error) {
    throw new UsageError(`Unable to parse serial group config: ${resolved} (${(error as Error).message})`)
  }
  if (!Array.isArray(parsed)) throw new UsageError('Serial group config must be a [[filename,...],...] array')
  const byBasename = new Map<string, string>()
  for (const file of files) byBasename.set(basename(file), file)
  const claims = new Map<string, number>()
  const groups: string[][] = []
  const ignored: string[] = []
  parsed.forEach((rawGroup, groupIndex) => {
    if (!Array.isArray(rawGroup) || rawGroup.some(item => typeof item !== 'string' || item.trim().length === 0)) {
      throw new UsageError(`Serial group config group ${groupIndex + 1} must be an array of non-empty strings`)
    }
    const members: string[] = []
    for (const rawName of rawGroup as string[]) {
      const name = rawName.trim()
      const file = name.startsWith('tests/browser/') ? (files.includes(name) ? name : undefined) : byBasename.get(basename(name))
      if (!file) {
        ignored.push(name)
        continue
      }
      const owner = claims.get(file)
      if (owner !== undefined) {
        throw new UsageError(`Serial group config contains duplicate file: ${file} (group ${owner + 1} and group ${groupIndex + 1})`)
      }
      claims.set(file, groupIndex)
      members.push(file)
    }
    if (members.length > 0) groups.push([...new Set(members)].sort())
  })
  return { groups, ignored: [...new Set(ignored)].sort(), source: resolved }
}

export interface ShardPlan {
  index: number
  files: string[]
  plannedLoadMs: number
  estimatedWeights: Record<string, number>
}

export function planShards(
  files: string[],
  shardCount: number,
  strategy: Strategy,
  matchedDurations: Record<string, number> = {},
  serialGroups: string[][] = [],
): { shards: ShardPlan[]; unknownFiles: string[]; fallbackDurationMs: number } {
  if (!Number.isInteger(shardCount) || shardCount < 1) throw new UsageError('Shard count must be a positive integer')
  if (shardCount > files.length) throw new UsageError(`Shard count ${shardCount} cannot exceed test file count ${files.length}`)
  if (shardCount > MAX_SHARDS) throw new UsageError(`Shard count cannot exceed ${MAX_SHARDS}`)
  const unknownFiles = files.filter(file => matchedDurations[file] === undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const knownValues = Object.values(matchedDurations).filter(value => Number.isFinite(value) && value >= 0)
  const fallbackDurationMs = medianDuration(knownValues)
  const weights: Record<string, number> = {}
  for (const file of files) weights[file] = matchedDurations[file] ?? fallbackDurationMs

  const fileSet = new Set(files)
  const assigned = new Set<string>()
  const units: Array<{ key: string; files: string[]; weight: number }> = []
  for (const group of serialGroups) {
    const members = [...new Set(group.filter(file => fileSet.has(file)))].sort()
    if (members.length === 0) continue
    for (const member of members) {
      if (assigned.has(member)) throw new UsageError(`Serial group contains duplicate file: ${member}`)
      assigned.add(member)
    }
    units.push({
      key: members[0],
      files: members,
      weight: members.reduce((sum, file) => sum + weights[file], 0),
    })
  }
  for (const file of files) {
    if (assigned.has(file)) continue
    assigned.add(file)
    units.push({ key: file, files: [file], weight: weights[file] })
  }
  units.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))

  const buckets: string[][] = Array.from({ length: shardCount }, () => [])
  if (strategy === 'round-robin') {
    units.forEach((unit, index) => buckets[index % shardCount].push(...unit.files))
  } else {
    const sorted = [...units].sort((left, right) => {
      const diff = right.weight - left.weight
      if (diff !== 0) return diff
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0
    })
    const loads = new Array<number>(shardCount).fill(0)
    const counts = new Array<number>(shardCount).fill(0)
    for (const unit of sorted) {
      let target = 0
      for (let index = 1; index < shardCount; index++) {
        if (loads[index] < loads[target]
          || (loads[index] === loads[target] && counts[index] < counts[target])) target = index
      }
      buckets[target].push(...unit.files)
      loads[target] += unit.weight
      counts[target] += 1
    }
  }
  const shards: ShardPlan[] = buckets.map((bucket, index) => {
    const ordered = [...bucket].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const estimatedWeights: Record<string, number> = {}
    let plannedLoadMs = 0
    for (const file of ordered) {
      estimatedWeights[file] = weights[file]
      plannedLoadMs += weights[file]
    }
    return { index, files: ordered, plannedLoadMs: Math.round(plannedLoadMs * 1000) / 1000, estimatedWeights }
  })
  return { shards, unknownFiles, fallbackDurationMs }
}

export function validatePartition(files: string[], shardFiles: string[][], label = 'Shard'): void {
  const baseline = new Set(files)
  const seen = new Map<string, number>()
  shardFiles.forEach((bucket, index) => {
    for (const file of bucket) {
      const previous = seen.get(file)
      if (previous !== undefined) {
        throw new UsageError(`${label} assigns duplicate file: ${file} (shard ${previous + 1} and ${index + 1})`)
      }
      if (!baseline.has(file)) throw new UsageError(`${label} contains a file outside the baseline list: ${file}`)
      seen.set(file, index)
    }
  })
  const missing = files.filter(file => !seen.has(file))
  if (missing.length > 0) throw new UsageError(`${label} is missing file: ${missing.join(', ')}`)
}

export function buildNodeTestArgs(input: {
  files: string[]
  concurrency: number
  reporterUrl: string
  reporterFile: string
  durationsReporterUrl: string
  durationsFile: string
  specReporter?: boolean
}): string[] {
  const args = ['--test', `--test-concurrency=${input.concurrency}`]
  if (input.specReporter !== false) args.push('--test-reporter=spec', '--test-reporter-destination=stdout')
  args.push(`--test-reporter=${input.reporterUrl}`, `--test-reporter-destination=${input.reporterFile}`)
  args.push(`--test-reporter=${input.durationsReporterUrl}`, `--test-reporter-destination=${input.durationsFile}`)
  args.push(...input.files)
  return args
}

export function reporterModuleUrl(filePath: string): string {
  return pathToFileURL(filePath).href
}

export interface ChildEnvOptions {
  runDir: string
  shardIndex: number
  shardCount: number
  runId: string
  mode: Mode
  root: string
  productDigest?: string | null
}

export function resourceRegistryDir(runDir: string, shardIndex: number): string {
  return join(runDir, 'resources', `shard-${shardIndex}`)
}

export function buildChildEnv(baseEnv: NodeJS.ProcessEnv, options: ChildEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  for (const key of NOTIFICATION_ENV_KEYS) delete env[key]
  delete env.NODE_TEST_CONTEXT
  env.OCTODAY_TEST_NOTIFICATIONS = 'silent'
  env.OCTODAY_TEST_NOTIFICATIONS_LOG = join(options.runDir, 'logs', `shard-${options.shardIndex}.notifications.jsonl`)
  env.OCTODAY_DISABLE_COLLAB_NOTICES = '1'
  // Structured report metadata consumed by scripts/browser-test-reporter.ts.
  env.OCTODAY_TEST_RUN_ID = options.runId
  env.OCTODAY_TEST_SHARD_ID = String(options.shardIndex)
  env.OCTODAY_TEST_SHARD_COUNT = String(options.shardCount)
  env.OCTODAY_TEST_MODE = options.mode
  env.OCTODAY_TEST_ROOT = options.root
  env.OCTODAY_TEST_RESOURCE_DIR = resourceRegistryDir(options.runDir, options.shardIndex)
  if (options.productDigest) env.OCTODAY_TEST_PRODUCT_DIGEST = options.productDigest
  else delete env.OCTODAY_TEST_PRODUCT_DIGEST
  return env
}

/**
 * Bump when the captured input file set or digest format changes. A baseline
 * recorded under an older format cannot prove same-input equivalence with the
 * current code, even if every previously captured file is unchanged.
 */
export const SOURCE_INPUT_FORMAT_VERSION = 2

/** Non-imported runtime configuration files that still affect run behavior. */
export const SOURCE_INPUT_CONFIG_FILES = ['scripts/browser-tests-serial-groups.json'] as const

/** Runtime entry points whose local imports must be part of input identity. */
export const SOURCE_INPUT_SCRIPT_ROOTS = [
  'scripts/browser-tests.ts',
  'scripts/browser-test-verify.ts',
  'scripts/browser-test-reporter.ts',
  'scripts/browser-tests-durations.ts',
  'scripts/rerun-browser-failures.ts',
  'tests/support.ts',
] as const

export interface LocalScriptDependencyResult {
  files: string[]
  missing: Array<{ from: string; specifier: string }>
}

/** Extracts static, side-effect, dynamic, and require() relative module specifiers. */
export function extractLocalModuleSpecifiers(source: string): string[] {
  const found = new Set<string>()
  const patterns = [
    /^[ \t]*(?:import|export)\b[^;]*?\bfrom\s*['"](\.[^'"]+)['"]/gm,
    /^[ \t]*import\s*['"](\.[^'"]+)['"]/gm,
    /\b(?:import|require)\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) found.add(match[1])
    }
  }
  return [...found].sort()
}

function resolveLocalDependency(root: string, sourceFile: string, specifier: string): string | null {
  const base = resolve(root, dirname(sourceFile), specifier)
  const candidates = [base, `${base}.ts`, `${base}.json`, join(base, 'index.ts')]
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate) || !statSync(candidate).isFile()) continue
      const rel = relative(root, candidate).replace(/\\/g, '/')
      if (rel.length > 0 && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) return rel
    } catch {}
  }
  return null
}

/**
 * Transitive closure of local relative imports reachable from `entryFiles`.
 * Missing targets are reported instead of silently ignored so snapshot and
 * identity guards can fail with a clear diagnostic.
 */
export function collectLocalScriptDependencies(root: string, entryFiles: string[]): LocalScriptDependencyResult {
  const visited = new Set<string>()
  const files = new Set<string>()
  const missing: Array<{ from: string; specifier: string }> = []
  const queue: string[] = []
  const enqueue = (relativePath: string) => {
    const normalized = relativePath.replace(/\\/g, '/')
    if (visited.has(normalized)) return
    let full: string
    try {
      full = join(root, normalized)
      if (!existsSync(full) || !statSync(full).isFile()) return
    } catch {
      return
    }
    visited.add(normalized)
    files.add(normalized)
    queue.push(normalized)
  }
  for (const entry of entryFiles) enqueue(entry)
  while (queue.length > 0) {
    const current = queue.shift()!
    if (!/\.(?:ts|mts|cts|js|mjs|cjs)$/.test(current)) continue
    let source: string
    try { source = readFileSync(join(root, current), 'utf8') } catch { continue }
    for (const specifier of extractLocalModuleSpecifiers(source)) {
      const resolved = resolveLocalDependency(root, current, specifier)
      if (resolved === null) {
        missing.push({ from: current, specifier })
        continue
      }
      enqueue(resolved)
    }
  }
  return {
    files: [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    missing,
  }
}

export interface SourceInputs {
  formatVersion: number
  directories: Record<string, { sha256: string; fileCount: number; bytes: number }>
  files: Record<string, string>
  digest: string
}

const HASHED_SOURCE_DIRECTORIES = ['server', 'shared', 'src', 'tests/browser', 'tests/fixtures'] as const

function isCoveredBySourceDirectory(relativePath: string): boolean {
  return HASHED_SOURCE_DIRECTORIES.some(directory => relativePath.startsWith(`${directory}/`))
}

export function captureSourceInputs(root: string): SourceInputs {
  const directories: Record<string, { sha256: string; fileCount: number; bytes: number }> = {}
  for (const directory of HASHED_SOURCE_DIRECTORIES) {
    const hashed = hashDirectory(root, directory)
    if (hashed.exists) {
      directories[directory] = { sha256: hashed.sha256, fileCount: hashed.fileCount, bytes: hashed.bytes }
    }
  }
  const files: Record<string, string> = {}
  const addFile = (relativePath: string) => {
    const full = join(root, relativePath)
    if (!existsSync(full)) return
    try {
      if (statSync(full).isFile()) files[relativePath] = sha256File(full).sha256
    } catch {}
  }
  const matchedFiles: string[] = ['tests/support.ts']
  addFile('tests/support.ts')
  for (const [directory, prefix] of [['scripts', 'browser-test'], ['tests', 'browser-test']] as const) {
    const full = join(root, directory)
    if (!existsSync(full) || !statSync(full).isDirectory()) continue
    for (const entry of readdirSync(full).sort()) {
      if (!entry.endsWith('.ts') || !entry.startsWith(prefix)) continue
      const relativePath = `${directory}/${entry}`
      matchedFiles.push(relativePath)
      addFile(relativePath)
    }
  }
  for (const configFile of SOURCE_INPUT_CONFIG_FILES) addFile(configFile)
  // Follow local imports from every matched source and runtime entry point so
  // new helper modules (for example scripts/test-resource-registry.ts) cannot
  // silently fall outside input identity. Files under hashed source
  // directories are already covered by their directory digest.
  const dependencyEntries = new Set<string>([...matchedFiles, ...SOURCE_INPUT_SCRIPT_ROOTS])
  const dependencies = collectLocalScriptDependencies(root, [...dependencyEntries])
  for (const relativePath of dependencies.files) {
    if (isCoveredBySourceDirectory(relativePath)) continue
    addFile(relativePath)
  }
  const lines: string[] = [`format:${SOURCE_INPUT_FORMAT_VERSION}`]
  for (const [name, value] of Object.entries(directories).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`dir:${name}:${value.sha256}:${value.fileCount}:${value.bytes}`)
  }
  for (const [name, value] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`file:${name}:${value}`)
  }
  return {
    formatVersion: SOURCE_INPUT_FORMAT_VERSION,
    directories,
    files,
    digest: sha256Buffer(lines.join('\n')),
  }
}

export type AcceptanceMode = 'formal' | 'diagnostic'

export interface AcceptanceBaselineRecord {
  path: string
  runId: string | null
  mode: string | null
  status: string | null
  green: boolean
  productDigest: string | null
  validated: boolean
}

export interface AcceptanceOutcomeCounts {
  cases: number
  passed: number
  failed: number
  skipped: number
  todo: number
  cancelled: number
  timedOut: number
}

export interface AcceptanceRecord {
  mode: AcceptanceMode
  /** True only when a formal run passed every acceptance gate (case/file outcomes, cleanup and verification). */
  formalEquivalence: boolean
  /** True only when the run is a qualified formal result; diagnostics and failed runs are never qualified. */
  qualified: boolean
  baselineComparison: boolean
  note: string
  baseline: AcceptanceBaselineRecord | null
  /** Non-pass outcomes (formal failures) or preserved skip/todo warnings (diagnostic). */
  warnings: string[]
  outcomes?: AcceptanceOutcomeCounts
}

export interface DurationSourceRecord {
  source: string | null
  kind: 'explicit' | 'baseline' | 'none'
  error: string | null
  matchedFiles: number
  unknownFiles: string[]
  strategy: Strategy | null
  fallbackDurationMs: number | null
}

export interface ResourceCleanupDiagnostics {
  registryDir: string
  examined: number
  removed: string[]
  absent: string[]
  skipped: Array<{ path: string; reason: string }>
  errors: Array<{ path: string; error: string }>
}

export interface ShardDiagnostics {
  reportReadable: boolean
  reportTruncated: boolean
  malformedLines: number
  runStartSeen: boolean
  runCompleteSeen: boolean
  runCompleteComplete: boolean | null
  runCompleteSuccess: boolean | null
  runCompleteState: ShardReportState | null
  startedFiles: string[]
  completedFiles: string[]
  summarizedFiles: string[]
  assignedNotStartedFiles: string[]
  startedNotCompletedFiles: string[]
  completedNotSummarizedFiles: string[]
  filesMissingComplete: string[]
  filesMissingSummary: string[]
  filesCompleteWithoutSummary: string[]
  lastEventType: string | null
  lastEventFile: string | null
  exitCode: number | null
  signal: string | null
  stderrBytes: number
  stderrTail: string
  stderrTruncated: boolean
  resourceRegistryDir: string
  resourceCleanup: ResourceCleanupDiagnostics | null
  cleanup: { ok: boolean; errors: string[] } | null
}

export interface ManifestShard {
  index: number
  total: number
  files: string[]
  plannedLoadMs: number | null
  status: ShardStatus
  exitCode: number | null
  signal: string | null
  durationMs: number | null
  startedAt: string | null
  finishedAt: string | null
  reportFile: string
  durationsFile: string
  stdoutFile: string
  stderrFile: string
  notificationLogFile: string
  command: string[] | null
  cleanupOk: boolean | null
  cleanup: { ok: boolean; errors: string[] } | null
  error: string | null
  diagnostics: ShardDiagnostics | null
}

export interface VerifyRecord {
  ran: boolean
  skipped: boolean
  passed: boolean | null
  exitCode: number | null
  script: string
  baseline: string | null
  command: string[] | null
  logFile: string | null
  error: string | null
}

export interface CleanupRecord {
  name: string
  ok: boolean
  blocking?: boolean
  detail?: string
}

export interface ManifestCleanup {
  ok: boolean
  errors: string[]
  checkedAt: string
}

export interface BrowserTestManifest {
  schemaVersion: number
  kind: 'octoday-browser-test-manifest'
  runId: string
  root: string
  productDigest: string
  mode: Mode
  status: RunStatus
  exitCode: number
  complete: boolean
  selection: SelectionRecord
  startedAt: string
  finishedAt: string | null
  wallMs: number | null
  durationMs: number | null
  concurrency: number
  shardCount: number
  strategy: Strategy | null
  maxParallel: number
  serialGroups: string[][]
  serialGroupsSource: string | null
  files: string[]
  fileHashes: Record<string, string>
  fileSizes: Record<string, number>
  fileSetSha256: string
  durationsSource: string | null
  unknownDurationFiles: string[]
  fileDurations: Record<string, number>
  acceptance: AcceptanceRecord
  durations: DurationSourceRecord | null
  environment: Record<string, unknown>
  shards: ManifestShard[]
  verify: VerifyRecord | null
  cleanups: CleanupRecord[]
  cleanup: ManifestCleanup | null
  interruptedBy: string | null
  errors: string[]
}

export interface ManifestInit {
  runId: string
  root: string
  productDigest?: string
  mode: Mode
  concurrency: number
  shardCount: number
  strategy: Strategy | null
  maxParallel: number
  serialGroups?: string[][]
  serialGroupsSource?: string | null
  files: string[]
  fileHashes: Record<string, string>
  fileSizes: Record<string, number>
  environment: Record<string, unknown>
  shards: Array<{ index: number; files: string[]; plannedLoadMs: number | null }>
  runDir: string
  startedAt?: string
  durationsSource?: string | null
  unknownDurationFiles?: string[]
  acceptance?: AcceptanceRecord
  durations?: DurationSourceRecord | null
  selection?: SelectionRecord
}

export function createManifest(init: ManifestInit): BrowserTestManifest {
  const startedAt = init.startedAt ?? new Date().toISOString()
  const total = init.shards.length
  const defaultAcceptance: AcceptanceRecord = init.acceptance ?? {
    mode: 'formal',
    formalEquivalence: init.mode === 'serial' && init.strategy === null,
    qualified: false,
    baselineComparison: false,
    note: init.mode === 'serial'
      ? 'Formal serial run (acceptance eligibility determined from actual results after completion)'
      : 'Formal run (acceptance semantics not recorded)',
    baseline: null,
    warnings: [],
  }
  const defaultDurations: DurationSourceRecord | null = init.durations ?? (init.mode === 'shard'
    ? {
      source: init.durationsSource ?? null,
      kind: init.durationsSource ? 'explicit' : 'none',
      error: null,
      matchedFiles: init.files.length - (init.unknownDurationFiles?.length ?? 0),
      unknownFiles: [...(init.unknownDurationFiles ?? [])],
      strategy: init.strategy,
      fallbackDurationMs: null,
    }
    : null)
  return {
    schemaVersion: BROWSER_TEST_MANIFEST_SCHEMA_VERSION,
    kind: 'octoday-browser-test-manifest',
    runId: init.runId,
    root: init.root,
    productDigest: init.productDigest ?? '',
    mode: init.mode,
    status: 'running',
    exitCode: 0,
    complete: false,
    selection: init.selection ?? createFullSelectionRecord(init.files),
    startedAt,
    finishedAt: null,
    wallMs: null,
    durationMs: null,
    concurrency: init.concurrency,
    shardCount: init.shardCount,
    strategy: init.strategy,
    maxParallel: init.maxParallel,
    serialGroups: (init.serialGroups ?? []).map(group => [...group]),
    serialGroupsSource: init.serialGroupsSource ?? null,
    files: [...init.files],
    fileHashes: { ...init.fileHashes },
    fileSizes: { ...init.fileSizes },
    fileSetSha256: hashFileSet(init.files, init.fileHashes),
    durationsSource: init.durationsSource ?? null,
    unknownDurationFiles: [...(init.unknownDurationFiles ?? [])],
    fileDurations: {},
    acceptance: defaultAcceptance,
    durations: defaultDurations,
    environment: init.environment,
    shards: init.shards.map(shard => ({
      index: shard.index,
      total,
      files: [...shard.files],
      plannedLoadMs: shard.plannedLoadMs,
      status: 'pending',
      exitCode: null,
      signal: null,
      durationMs: null,
      startedAt: null,
      finishedAt: null,
      reportFile: join(init.runDir, 'reports', `shard-${shard.index}.jsonl`),
      durationsFile: join(init.runDir, 'reports', `shard-${shard.index}.durations.jsonl`),
      stdoutFile: join(init.runDir, 'logs', `shard-${shard.index}.stdout.log`),
      stderrFile: join(init.runDir, 'logs', `shard-${shard.index}.stderr.log`),
      notificationLogFile: join(init.runDir, 'logs', `shard-${shard.index}.notifications.jsonl`),
      command: null,
      cleanupOk: null,
      cleanup: null,
      error: null,
      diagnostics: null,
    })),
    verify: null,
    cleanups: [],
    cleanup: null,
    interruptedBy: null,
    errors: [],
  }
}

export function generateRunId(now: Date = new Date(), randomHex: string = randomBytes(4).toString('hex')): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return `${stamp}-${randomHex}`
}

export type ShardReportIssueKind = 'case' | 'suite' | 'file'

export interface ShardReportIssue {
  kind: ShardReportIssueKind
  outcome: string
  file: string | null
  name: string
  message: string
}

export interface ShardReportEventMark {
  type: string
  at: string
  file?: string
}

export interface ShardReportFailedFile {
  file: string
  outcome: string
  passed: boolean | null
  exitCode: number | null
  signal: string | null
  classificationKind: string | null
  observed: Record<string, unknown>
}

export interface ShardReportState {
  runSummarySeen: boolean | null
  interrupted: boolean | null
  lastSourceEvent: ShardReportEventMark | null
  lastEmittedRecord: ShardReportEventMark | null
  filesStarted: string[]
  filesCompleted: string[]
  filesSummaryRecorded: string[]
  filesMissingComplete: string[]
  filesMissingSummary: string[]
  filesCompleteWithoutSummary: string[]
  filesFailed: ShardReportFailedFile[]
  filesTimedOut: string[]
  filesCancelled: string[]
  fileLastEvents: Record<string, { type: string; at: string }>
}

export interface ShardReportInspection {
  reportFile: string
  readable: boolean
  truncated: boolean
  malformedLines: number
  runStartSeen: boolean
  runCompleteSeen: boolean
  runCompleteComplete: boolean | null
  runCompleteSuccess: boolean | null
  runSummarySuccess: boolean | null
  counts: AcceptanceOutcomeCounts & { suites: number; files: number }
  issues: ShardReportIssue[]
  structuralIssues: string[]
  startedFiles: string[]
  completedFiles: string[]
  summarizedFiles: string[]
  assignedFiles: string[]
  assignedNotStartedFiles: string[]
  startedNotCompletedFiles: string[]
  completedNotSummarizedFiles: string[]
  lastEventType: string | null
  lastEventFile: string | null
  runCompleteState: ShardReportState | null
}

function outcomeText(outcome: string): string {
  switch (outcome) {
    case 'fail': return 'failed'
    case 'skip': return 'skipped'
    case 'todo': return 'todo'
    case 'cancelled': return 'cancelled'
    case 'timeout': return 'timed out'
    default: return outcome.length > 0 ? outcome : 'errored'
  }
}

export function isSoftReportOutcome(outcome: string): boolean {
  return outcome === 'skip' || outcome === 'todo'
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
}

function readEventMark(value: unknown): ShardReportEventMark | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.type !== 'string' || typeof record.at !== 'string') return null
  return typeof record.file === 'string'
    ? { type: record.type, at: record.at, file: record.file }
    : { type: record.type, at: record.at }
}

function readShardReportState(value: unknown): ShardReportState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const fileLastEvents: Record<string, { type: string; at: string }> = {}
  if (record.fileLastEvents && typeof record.fileLastEvents === 'object' && !Array.isArray(record.fileLastEvents)) {
    for (const [file, raw] of Object.entries(record.fileLastEvents as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const mark = raw as Record<string, unknown>
      if (typeof mark.type === 'string' && typeof mark.at === 'string') {
        fileLastEvents[file] = { type: mark.type, at: mark.at }
      }
    }
  }
  const filesFailed: ShardReportFailedFile[] = []
  if (Array.isArray(record.filesFailed)) {
    for (const raw of record.filesFailed) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const entry = raw as Record<string, unknown>
      if (typeof entry.file !== 'string' || typeof entry.outcome !== 'string') continue
      const classification = entry.classification && typeof entry.classification === 'object' && !Array.isArray(entry.classification)
        ? entry.classification as Record<string, unknown>
        : null
      const observed: Record<string, unknown> = {}
      if (entry.observed && typeof entry.observed === 'object' && !Array.isArray(entry.observed)) {
        for (const key of ['failureType', 'errorCode', 'exitCodePresent', 'signalPresent']) {
          const rawValue = (entry.observed as Record<string, unknown>)[key]
          if (typeof rawValue === 'string' || typeof rawValue === 'boolean') observed[key] = rawValue
        }
      }
      filesFailed.push({
        file: entry.file,
        outcome: entry.outcome,
        passed: typeof entry.passed === 'boolean' ? entry.passed : null,
        exitCode: typeof entry.exitCode === 'number' && Number.isFinite(entry.exitCode) ? entry.exitCode : null,
        signal: typeof entry.signal === 'string' && entry.signal.length > 0 ? entry.signal : null,
        classificationKind: classification && typeof classification.kind === 'string' ? classification.kind : null,
        observed,
      })
    }
  }
  return {
    runSummarySeen: typeof record.runSummarySeen === 'boolean' ? record.runSummarySeen : null,
    interrupted: typeof record.interrupted === 'boolean' ? record.interrupted : null,
    lastSourceEvent: readEventMark(record.lastSourceEvent),
    lastEmittedRecord: readEventMark(record.lastEmittedRecord),
    filesStarted: readStringList(record.filesStarted),
    filesCompleted: readStringList(record.filesCompleted),
    filesSummaryRecorded: readStringList(record.filesSummaryRecorded),
    filesMissingComplete: readStringList(record.filesMissingComplete),
    filesMissingSummary: readStringList(record.filesMissingSummary),
    filesCompleteWithoutSummary: readStringList(record.filesCompleteWithoutSummary),
    filesFailed,
    filesTimedOut: readStringList(record.filesTimedOut),
    filesCancelled: readStringList(record.filesCancelled),
    fileLastEvents,
  }
}

// Reads the structured JSONL report produced by scripts/browser-test-reporter.ts
// and derives the outcome facts used for acceptance (independent of the Node
// process exit code, which stays 0 for skipped/todo cases). Optional
// assignedFiles adds file lifecycle facts for reruns and diagnostics.
export function inspectShardReport(reportFile: string, assignedFiles: string[] = []): ShardReportInspection {
  const counts = { cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0, suites: 0, files: 0 }
  const inspection: ShardReportInspection = {
    reportFile,
    readable: false,
    truncated: false,
    malformedLines: 0,
    runStartSeen: false,
    runCompleteSeen: false,
    runCompleteComplete: null,
    runCompleteSuccess: null,
    runSummarySuccess: null,
    counts,
    issues: [],
    structuralIssues: [],
    startedFiles: [],
    completedFiles: [],
    summarizedFiles: [],
    assignedFiles: [...assignedFiles],
    assignedNotStartedFiles: [...assignedFiles],
    startedNotCompletedFiles: [],
    completedNotSummarizedFiles: [],
    lastEventType: null,
    lastEventFile: null,
    runCompleteState: null,
  }
  const addStructural = (message: string) => { inspection.structuralIssues.push(message) }
  if (!existsSync(reportFile)) {
    addStructural(`Structured report file missing: ${reportFile}`)
    return inspection
  }
  let text: string
  try {
    text = readFileSync(reportFile, 'utf8')
  } catch (error) {
    addStructural(`Unable to read structured report: ${reportFile} (${(error as Error).message})`)
    return inspection
  }
  inspection.readable = true
  const completedFiles = new Set<string>()
  const startedFiles = new Set<string>()
  const summarizedFiles = new Set<string>()
  const identities = new Set<string>()
  const fileSummaryFailures = new Set<string>()
  let recordAfterComplete = false
  let lastNonEmptyLineMalformed = false
  let lineNumber = 0
  let runCompleteCounts: Record<string, unknown> | null = null
  const nonFiniteCountKeys = new Set<string>()

  for (const rawLine of text.split(/\r?\n/)) {
    lineNumber++
    const line = rawLine.trim()
    if (!line) continue
    if (inspection.runCompleteSeen) recordAfterComplete = true
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      record = parsed as Record<string, unknown>
      lastNonEmptyLineMalformed = false
    } catch {
      inspection.malformedLines++
      lastNonEmptyLineMalformed = true
      addStructural(`Report line ${lineNumber} could not be parsed`)
      continue
    }
    const type = typeof record.type === 'string' ? record.type : ''
    const file = typeof record.file === 'string' && record.file.trim().length > 0 ? record.file : null
    inspection.lastEventType = type.length > 0 ? type : null
    inspection.lastEventFile = file
    if (type === 'run_start') {
      inspection.runStartSeen = true
      continue
    }
    if (type === 'case' || type === 'suite') {
      const kind = type === 'suite' ? 'suite' : 'case'
      const name = typeof record.fullName === 'string' && record.fullName.length > 0
        ? record.fullName
        : typeof record.name === 'string' && record.name.length > 0 ? record.name : '?'
      const rawOutcome = typeof record.outcome === 'string' ? record.outcome : ''
      const outcome = rawOutcome || 'missing'
      if (kind === 'suite') {
        counts.suites++
      } else {
        counts.cases++
        if (outcome === 'pass') counts.passed++
        else if (outcome === 'fail') counts.failed++
        else if (outcome === 'skip') counts.skipped++
        else if (outcome === 'todo') counts.todo++
        else if (outcome === 'cancelled') counts.cancelled++
        else if (outcome === 'timeout') counts.timedOut++
      }
      const pathPart = Array.isArray(record.path) ? record.path.map(value => String(value)) : []
      const identity = JSON.stringify([
        kind,
        file ?? '',
        pathPart.length > 0 ? pathPart : name,
        record.line ?? null,
        record.column ?? null,
        record.occurrence ?? null,
      ])
      if (identities.has(identity)) {
        addStructural(`Report contains duplicate ${kind === 'suite' ? 'suite' : 'case'}: ${file ?? '?'} :: ${name}`)
      }
      identities.add(identity)
      if (outcome === 'pass') {
        if (record.passed === false) addStructural(`Report ${kind === 'suite' ? 'suite' : 'case'} ${file ?? '?'} :: ${name} passed=false contradicts outcome=pass`)
        continue
      }
      const known = outcome === 'fail' || outcome === 'skip' || outcome === 'todo' || outcome === 'cancelled' || outcome === 'timeout'
      if (!known) addStructural(`Report ${kind === 'suite' ? 'suite' : 'case'} has invalid outcome: ${outcome} (${file ?? '?'} :: ${name})`)
      inspection.issues.push({
        kind,
        outcome,
        file,
        name,
        message: `${kind === 'suite' ? 'Suite' : 'Case'} ${outcomeText(outcome)}: ${file ?? '?'} :: ${name}`,
      })
      continue
    }
    if (type === 'file_start') {
      if (file) startedFiles.add(file)
      continue
    }
    if (type === 'file_complete') {
      if (file) completedFiles.add(file)
      const outcome = typeof record.outcome === 'string' && record.outcome.length > 0 ? record.outcome : 'missing'
      const exitCode = typeof record.exitCode === 'number' ? record.exitCode : null
      const signal = typeof record.signal === 'string' && record.signal.length > 0 ? record.signal : null
      const runtimeFailure = record.passed === false || (exitCode !== null && exitCode !== 0) || signal !== null
      const badOutcome = outcome !== 'pass' || runtimeFailure
      if (badOutcome) {
        const issueOutcome = runtimeFailure ? 'fail' : outcome
        inspection.issues.push({
          kind: 'file',
          outcome: issueOutcome,
          file,
          name: file ?? '?',
          message: `File ${outcomeText(issueOutcome)}: ${file ?? '?'} (outcome=${outcome}`
            + `${exitCode !== null ? `, exitCode=${exitCode}` : ''}${signal ? `, signal=${signal}` : ''})`,
        })
      }
      continue
    }
    if (type === 'file_summary') {
      if (file) summarizedFiles.add(file)
      if (record.success === false && file) fileSummaryFailures.add(file)
      continue
    }
    if (type === 'run_summary') {
      if (typeof record.success === 'boolean') inspection.runSummarySuccess = record.success
      continue
    }
    if (type === 'run_complete') {
      inspection.runCompleteSeen = true
      inspection.runCompleteState = readShardReportState(record.state)
      inspection.runCompleteComplete = typeof record.complete === 'boolean' ? record.complete : null
      inspection.runCompleteSuccess = typeof record.success === 'boolean' ? record.success : null
      if (inspection.runCompleteComplete !== true) addStructural('Report run_complete.complete is not true')
      if (inspection.runCompleteSuccess === null) addStructural('Report run_complete is missing a boolean success')
      if (!Array.isArray(record.files)) addStructural('Report run_complete is missing the files array')
      if (record.counts && typeof record.counts === 'object' && !Array.isArray(record.counts)) {
        runCompleteCounts = record.counts as Record<string, unknown>
      } else {
        addStructural('Report run_complete is missing counts')
      }
      continue
    }
  }

  inspection.counts.files = completedFiles.size
  const sortStrings = (values: Iterable<string>) => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  inspection.startedFiles = sortStrings(startedFiles)
  inspection.completedFiles = sortStrings(completedFiles)
  inspection.summarizedFiles = sortStrings(summarizedFiles)
  inspection.assignedNotStartedFiles = sortStrings(assignedFiles.filter(file => !startedFiles.has(file)))
  inspection.startedNotCompletedFiles = sortStrings([...startedFiles].filter(file => !completedFiles.has(file)))
  inspection.completedNotSummarizedFiles = sortStrings([...completedFiles].filter(file => !summarizedFiles.has(file)))
  inspection.truncated = inspection.readable && (lastNonEmptyLineMalformed || !inspection.runCompleteSeen || inspection.runCompleteComplete !== true)
  const filesWithIssues = new Set(inspection.issues.map(issue => issue.file).filter((file): file is string => file !== null))
  for (const file of [...fileSummaryFailures].sort()) {
    if (filesWithIssues.has(file)) continue
    inspection.issues.push({
      kind: 'file',
      outcome: 'fail',
      file,
      name: file,
      message: `File failed: ${file} (file_summary.success=false)`,
    })
  }
  if (!inspection.runStartSeen) addStructural('Report is missing run_start')
  if (!inspection.runCompleteSeen) addStructural('Report is missing run_complete (incomplete, truncated, or process exited abnormally)')
  if (recordAfterComplete) addStructural('Report has records after run_complete')
  if (inspection.runSummarySuccess === false && inspection.issues.length === 0) {
    addStructural('run_summary.success=false but the report has no failure, skip, or todo records')
  }
  if (inspection.runCompleteSuccess === false && inspection.issues.length === 0) {
    addStructural('run_complete.success=false but the report has no failure, skip, or todo records')
  }
  if (runCompleteCounts) {
    const parsed: Record<string, number> = {
      cases: counts.cases,
      passed: counts.passed,
      failed: counts.failed,
      skipped: counts.skipped,
      todo: counts.todo,
      cancelled: counts.cancelled,
      timedOut: counts.timedOut,
    }
    for (const key of ['cases', 'passed', 'failed', 'skipped', 'todo', 'cancelled', 'timedOut']) {
      const value = runCompleteCounts[key]
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        if (!nonFiniteCountKeys.has(key)) {
          nonFiniteCountKeys.add(key)
          addStructural(`Report run_complete.counts.${key} is missing or not a valid number`)
        }
        continue
      }
      if (value !== parsed[key]) {
        addStructural(`Report run_complete.counts.${key}=${value} does not match per-case count ${parsed[key]}`)
      }
    }
  }
  return inspection
}

export function resolveScriptPath(value: string, root: string): string {
  return isAbsolute(value) ? value : resolve(root, value)
}

export function resolveInputPath(value: string, cwd: string): string {
  return isAbsolute(value) ? value : resolve(cwd, value)
}


interface BaselineIdentity {
  node: string | null
  platform: string | null
  arch: string | null
  productDigest: string | null
  browser: string | null
  browserVersion: string | null
  depsHash: string | null
  commit: string | null
}

function identityString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function extractIdentity(environment: Record<string, unknown>, raw: Record<string, unknown>): BaselineIdentity {
  const browserObject = environment.browser
  let browser = identityString(environment.browser)
  let browserVersion = identityString(environment.browserVersion)
  if (browserObject && typeof browserObject === 'object' && !Array.isArray(browserObject)) {
    const record = browserObject as Record<string, unknown>
    const name = identityString(record.name) ?? identityString(record.id) ?? identityString(record.browser)
    const version = identityString(record.version)
    if (name && version) browser = `${name}@${version}`
    else if (name) browser = name
    else if (version) browser = version
    if (!browserVersion && version) browserVersion = version
  }
  return {
    node: identityString(environment.node) ?? identityString(raw.node),
    platform: identityString(environment.platform) ?? identityString(raw.platform),
    arch: identityString(environment.arch) ?? identityString(raw.arch),
    productDigest: identityString(environment.productDigest)
      ?? identityString(environment.buildDigest)
      ?? identityString(raw.productDigest)
      ?? identityString(raw.buildDigest),
    browser,
    browserVersion,
    depsHash: identityString(environment.depsHash)
      ?? identityString(environment.dependenciesHash)
      ?? identityString(raw.depsHash),
    commit: identityString(environment.commit) ?? identityString(raw.commit),
  }
}

function normalizeReportKey(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '')
}

function pathsOverlap(first: string, second: string): boolean {
  const normalize = (value: string) => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const a = normalize(first)
  const b = normalize(second)
  if (a === b) return true
  const rel = (from: string, to: string) => relative(from, to)
  const aToB = rel(a, b)
  const bToA = rel(b, a)
  const inside = (value: string) => value.length > 0 && !value.startsWith('..') && !isAbsolute(value)
  return inside(aToB) || inside(bToA)
}

export interface BaselineIssue {
  code: string
  message: string
}

export interface BaselineValidationResult {
  ok: boolean
  path: string
  runId: string | null
  mode: string | null
  status: string | null
  green: boolean
  productDigest: string | null
  issues: BaselineIssue[]
}

export interface BaselineValidationInput {
  baselineDir: string
  runDir: string
  runId: string
  files: string[]
  fileHashes: Record<string, string>
  environment: Record<string, unknown>
  productDigest: string
}

// Preflight validation of a candidate baseline before spending time on the run.
// It enforces a complete, green, independent, same-input serial baseline; the
// independent verifier re-checks structure and performs per-case comparison.
export function validateBaseline(input: BaselineValidationInput): BaselineValidationResult {
  const baselineDir = resolve(input.baselineDir)
  const issues: BaselineIssue[] = []
  const add = (code: string, message: string) => issues.push({ code, message })
  const result: BaselineValidationResult = {
    ok: false,
    path: baselineDir,
    runId: null,
    mode: null,
    status: null,
    green: false,
    productDigest: null,
    issues,
  }
  if (!existsSync(baselineDir) || !statSync(baselineDir).isDirectory()) {
    add('baseline_missing', `Baseline directory does not exist or is not a directory: ${baselineDir}`)
    return result
  }
  if (pathsOverlap(baselineDir, resolve(input.runDir))) {
    add('baseline_dir_overlap', `Baseline directory overlaps the current run directory: baseline ${baselineDir}, current ${resolve(input.runDir)}`)
  }
  const manifestPath = join(baselineDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    add('baseline_manifest_missing', `Baseline is missing manifest.json: ${manifestPath}`)
    return result
  }
  let raw: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      add('baseline_manifest_invalid', `Baseline manifest.json top level is not an object: ${manifestPath}`)
      return result
    }
    raw = parsed as Record<string, unknown>
  } catch (error) {
    add('baseline_manifest_invalid', `Unable to parse baseline manifest.json: ${(error as Error).message}`)
    return result
  }
  const baselineRunId = identityString(raw.runId)
  const baselineMode = identityString(raw.mode)
  const baselineStatus = identityString(raw.status)
  result.runId = baselineRunId
  result.mode = baselineMode
  result.status = baselineStatus
  if (raw.kind !== undefined && raw.kind !== 'octoday-browser-test-manifest') {
    add('baseline_manifest_invalid', `Unsupported baseline manifest kind: ${String(raw.kind)}`)
  }
  if (!baselineRunId) add('baseline_manifest_invalid', 'Baseline manifest is missing a unique runId')
  else if (baselineRunId === input.runId) {
    add('baseline_same_run_id', `Baseline runId matches the current run (${baselineRunId}); the baseline must be independent`)
  }
  const acceptance = raw.acceptance && typeof raw.acceptance === 'object' && !Array.isArray(raw.acceptance)
    ? raw.acceptance as Record<string, unknown>
    : null
  if (acceptance && identityString(acceptance.mode) === 'diagnostic') {
    add('baseline_diagnostic', 'Baseline is an explicit diagnostic run (acceptance.mode=diagnostic) and cannot serve as a formal equivalence baseline')
  } else if (acceptance && (acceptance.formalEquivalence === false || acceptance.qualified === false)) {
    add('baseline_not_qualified', 'Baseline acceptance marks a non-formal equivalence or unqualified run (formalEquivalence/qualified is false) and cannot serve as a formal equivalence baseline')
  }
  if (baselineMode !== 'serial') {
    add('baseline_not_serial', `Baseline must be a serial run (mode=serial); actual: ${baselineMode ?? 'missing'}`)
  }
  if (raw.complete !== true) add('baseline_not_complete', 'Baseline manifest.complete is not true (run did not complete)')
  if (baselineStatus !== 'passed') add('baseline_not_passed', `Baseline run status is not passed: ${baselineStatus ?? 'missing'}`)
  if (raw.exitCode !== 0) add('baseline_not_passed', `Baseline manifest.exitCode is not 0: ${String(raw.exitCode)}`)
  if (raw.interruptedBy !== undefined && raw.interruptedBy !== null) {
    add('baseline_not_passed', `Baseline run was interrupted: ${String(raw.interruptedBy)}`)
  }
  if (Array.isArray(raw.errors) && raw.errors.length > 0) {
    add('baseline_manifest_errors', `Baseline manifest records errors: ${raw.errors.map(value => String(value)).join('; ')}`)
  }
  const cleanup = raw.cleanup && typeof raw.cleanup === 'object' ? raw.cleanup as Record<string, unknown> : null
  if (!cleanup || cleanup.ok !== true) {
    add('baseline_cleanup_failed', 'Baseline cleanup did not pass (manifest.cleanup.ok is not true)')
  }
  if (Array.isArray(raw.cleanups)) {
    const failedCleanups = raw.cleanups.filter(record => {
      if (!record || typeof record !== 'object') return false
      const entry = record as Record<string, unknown>
      return entry.blocking !== false && entry.ok !== true
    })
    if (failedCleanups.length > 0) add('baseline_cleanup_failed', 'Baseline has blocking cleanup failures (manifest.cleanups)')
  }
  if (raw.shardCount !== 1) add('baseline_not_serial', `Baseline shardCount must be 1; actual: ${String(raw.shardCount)}`)
  const shards = Array.isArray(raw.shards) ? raw.shards : null
  if (!shards || shards.length !== 1) {
    add('baseline_not_serial', `Baseline must contain exactly 1 shard; actual: ${shards ? shards.length : 'missing'}`)
  }
  const baselineFiles: string[] = Array.isArray(raw.files)
    ? raw.files.filter((file): file is string => typeof file === 'string' && file.length > 0).map(normalizeReportKey)
    : []
  if (baselineFiles.length === 0) add('baseline_manifest_invalid', 'Baseline manifest is missing the files list')
  const baselineSchemaVersion = raw.schemaVersion
  if (baselineSchemaVersion !== undefined && baselineSchemaVersion !== 1 && baselineSchemaVersion !== BROWSER_TEST_MANIFEST_SCHEMA_VERSION) {
    add('baseline_schema_unsupported', `Baseline manifest has unsupported schemaVersion=${String(baselineSchemaVersion)}`)
  }
  const selectionResult = parseSelectionRecord(raw.selection, baselineFiles)
  if (baselineSchemaVersion === BROWSER_TEST_MANIFEST_SCHEMA_VERSION && !selectionResult.present) {
    add('selection_invalid', 'Baseline manifest schemaVersion=2 requires a selection record; missing scope cannot inherit legacy eligibility')
  }
  for (const issue of selectionResult.issues) {
    add('selection_invalid', `Baseline manifest selection is malformed or inconsistent (${issue.field ?? 'selection'}): ${issue.message}`)
  }
  if (selectionResult.present && selectionResult.selection !== null && !isSelectionFormalEligible(selectionResult.selection)) {
    add(
      'baseline_selected',
      `Baseline manifest is a selected run (selection.source=${selectionResult.selection.source}, fullSuite=${String(selectionResult.selection.fullSuite)}, `
      + `selected ${selectionResult.selection.counts.selected}/${selectionResult.selection.counts.discovered} files); selected runs can never serve as a formal equivalence baseline`,
    )
  }
  const baselineHashMap = new Map<string, string>()
  if (raw.fileHashes && typeof raw.fileHashes === 'object' && !Array.isArray(raw.fileHashes)) {
    for (const [file, hash] of Object.entries(raw.fileHashes as Record<string, unknown>)) {
      if (typeof hash === 'string' && hash.length > 0) baselineHashMap.set(normalizeReportKey(file), hash)
    }
  }
  if (baselineFiles.length > 0 && baselineHashMap.size === 0) {
    add('baseline_manifest_invalid', 'Baseline manifest is missing file hashes (fileHashes)')
  }
  const currentFiles = new Set(input.files.map(normalizeReportKey))
  const baselineFileSet = new Set(baselineFiles)
  for (const file of currentFiles) {
    if (!baselineFileSet.has(file)) add('baseline_file_set_mismatch', `Baseline is missing current file: ${file}`)
  }
  for (const file of baselineFileSet) {
    if (!currentFiles.has(file)) add('baseline_file_set_mismatch', `Baseline contains a file that no longer exists: ${file}`)
  }
  for (const file of currentFiles) {
    if (!baselineFileSet.has(file)) continue
    const baselineHash = baselineHashMap.get(file) ?? null
    const currentHash = input.fileHashes[file] ?? null
    if (!baselineHash) add('baseline_file_hash_missing', `Baseline is missing file hash: ${file}`)
    else if (currentHash && baselineHash !== currentHash) {
      add('baseline_file_hash_mismatch', `Baseline file hash differs from current: ${file}`)
    }
  }
  if (baselineFiles.length > 0 && baselineHashMap.size > 0) {
    const recomputed = hashFileSet(baselineFiles, Object.fromEntries(baselineHashMap))
    const declared = identityString(raw.fileSetSha256)
    if (!declared) add('baseline_manifest_invalid', 'Baseline manifest is missing fileSetSha256')
    else if (declared !== recomputed) add('baseline_manifest_invalid', 'Baseline manifest file set digest does not match files/fileHashes')
  }

  const baselineEnvironment = raw.environment && typeof raw.environment === 'object' && !Array.isArray(raw.environment)
    ? raw.environment as Record<string, unknown>
    : {}
  if (!raw.environment || typeof raw.environment !== 'object' || Array.isArray(raw.environment)) {
    add('baseline_manifest_invalid', 'Baseline manifest is missing the environment object')
  }
  const baselineIdentity = extractIdentity(baselineEnvironment, raw)
  const currentIdentity = extractIdentity(input.environment, {
    node: input.environment.node,
    platform: input.environment.platform,
    arch: input.environment.arch,
    productDigest: input.productDigest,
  })
  result.productDigest = baselineIdentity.productDigest
  if (identityString(raw.productDigest) && identityString(raw.productDigest) !== input.productDigest) {
    add('baseline_product_digest_mismatch', `Baseline productDigest differs from current (baseline ${String(raw.productDigest)}, current ${input.productDigest})`)
  }
  for (const key of ['node', 'platform', 'arch', 'productDigest'] as const) {
    const baselineValue = baselineIdentity[key]
    const currentValue = currentIdentity[key]
    if (!baselineValue) add('baseline_environment_missing', `Baseline environment is missing ${key}`)
    else if (currentValue && baselineValue !== currentValue) {
      add('baseline_environment_mismatch', `Environment field ${key} differs from baseline (baseline ${baselineValue}, current ${currentValue})`)
    }
  }
  for (const key of ['browser', 'browserVersion', 'depsHash', 'commit'] as const) {
    const baselineValue = baselineIdentity[key]
    const currentValue = currentIdentity[key]
    if (baselineValue === null && currentValue === null) continue
    if (baselineValue === null || currentValue === null) {
      add('baseline_environment_mismatch', `Environment field ${key} was provided by only one side (baseline ${baselineValue ?? 'missing'}, current ${currentValue ?? 'missing'})`)
      continue
    }
    if (baselineValue !== currentValue) {
      add('baseline_environment_mismatch', `Environment field ${key} differs from baseline (baseline ${baselineValue}, current ${currentValue})`)
    }
  }

  // Source-input identity must prove the same captured input set, including
  // newly significant dependency files. A legacy manifest without sourceInputs
  // or with an older format/digest or missing current dependency cannot be
  // treated as same-input with the current code even if productDigest were
  // forged to match.
  const baselineSourceInputs = baselineEnvironment.sourceInputs && typeof baselineEnvironment.sourceInputs === 'object' && !Array.isArray(baselineEnvironment.sourceInputs)
    ? baselineEnvironment.sourceInputs as Record<string, unknown>
    : null
  const currentEnvironment = input.environment && typeof input.environment === 'object' && !Array.isArray(input.environment)
    ? input.environment as Record<string, unknown>
    : null
  const currentSourceInputs = currentEnvironment?.sourceInputs && typeof currentEnvironment.sourceInputs === 'object' && !Array.isArray(currentEnvironment.sourceInputs)
    ? currentEnvironment.sourceInputs as Record<string, unknown>
    : null
  if (currentSourceInputs) {
    if (!baselineSourceInputs) {
      add('baseline_source_inputs_missing', 'Baseline manifest is missing environment.sourceInputs input identity; it cannot be treated as same-input with current code')
    } else {
      const baselineFormat = typeof baselineSourceInputs.formatVersion === 'number' ? baselineSourceInputs.formatVersion : null
      const currentFormat = typeof currentSourceInputs.formatVersion === 'number' ? currentSourceInputs.formatVersion : null
      if (baselineFormat !== currentFormat || currentFormat !== SOURCE_INPUT_FORMAT_VERSION) {
        add(
          'baseline_source_inputs_mismatch',
          `Baseline source input identity format ${String(baselineFormat ?? 'legacy/missing')} does not match current format ${String(currentFormat ?? 'missing')} (expected ${SOURCE_INPUT_FORMAT_VERSION})`,
        )
      }
      const baselineDigest = identityString(baselineSourceInputs.digest)
      const currentDigest = identityString(currentSourceInputs.digest)
      if (!baselineDigest || !currentDigest || baselineDigest !== currentDigest) {
        add(
          'baseline_source_inputs_mismatch',
          `Baseline source input digest differs from current (baseline ${baselineDigest ?? 'missing'}, current ${currentDigest ?? 'missing'})`,
        )
      }
      const baselineFiles = baselineSourceInputs.files && typeof baselineSourceInputs.files === 'object' && !Array.isArray(baselineSourceInputs.files)
        ? baselineSourceInputs.files as Record<string, unknown>
        : null
      const currentFiles = currentSourceInputs.files && typeof currentSourceInputs.files === 'object' && !Array.isArray(currentSourceInputs.files)
        ? currentSourceInputs.files as Record<string, unknown>
        : null
      if (currentFiles) {
        if (!baselineFiles) {
          add('baseline_source_inputs_missing_dependency', 'Baseline source input identity is missing its files map and cannot prove dependency completeness')
        } else {
          const missingFiles = Object.keys(currentFiles)
            .filter(file => typeof baselineFiles[file] !== 'string')
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          if (missingFiles.length > 0) {
            add(
              'baseline_source_inputs_missing_dependency',
              `Baseline source input identity lacks current input file(s): ${missingFiles.slice(0, 8).join(', ')}`,
            )
          }
          const mismatchedFiles = Object.keys(currentFiles)
            .filter(file => typeof baselineFiles[file] === 'string' && baselineFiles[file] !== currentFiles[file])
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          if (mismatchedFiles.length > 0 && baselineDigest === currentDigest) {
            add(
              'baseline_source_inputs_mismatch',
              `Baseline source input file hash differs from current: ${mismatchedFiles.slice(0, 8).join(', ')}`,
            )
          }
        }
      }
    }
  }

  // Inspect the serial baseline report(s) for greenness and integrity.
  let reportCases = 0
  let reportCasesPassed = 0
  let reportFailure = false
  const reportFiles = new Set<string>()
  if (shards) {
    for (const rawShard of shards) {
      if (!rawShard || typeof rawShard !== 'object') continue
      const shard = rawShard as Record<string, unknown>
      const index = typeof shard.index === 'number' ? shard.index : -1
      if (shard.status !== 'passed') add('baseline_not_green', `Baseline shard ${index} status is not passed: ${String(shard.status)}`)
      if (shard.exitCode !== 0) add('baseline_not_green', `Baseline shard ${index} exit code is not 0: ${String(shard.exitCode)}`)
      if (shard.signal !== undefined && shard.signal !== null) add('baseline_not_green', `Baseline shard ${index} was terminated by signal: ${String(shard.signal)}`)
      if (shard.cleanupOk === false) add('baseline_cleanup_failed', `Baseline shard ${index} cleanup failed`)
      if (identityString(shard.error)) add('baseline_not_green', `Baseline shard ${index} recorded error: ${String(shard.error)}`)
      const reportFileRaw = identityString(shard.reportFile)
      if (!reportFileRaw) {
        add('baseline_report_missing', `Baseline shard ${index} is missing reportFile`)
        continue
      }
      const reportFile = isAbsolute(reportFileRaw) ? resolve(reportFileRaw) : resolve(baselineDir, reportFileRaw)
      if (!existsSync(reportFile) || !statSync(reportFile).isFile()) {
        add('baseline_report_missing', `Baseline report file missing: ${reportFile}`)
        continue
      }
      let text: string
      try { text = readFileSync(reportFile, 'utf8') } catch (error) {
        add('baseline_report_unreadable', `Unable to read baseline report: ${reportFile} (${(error as Error).message})`)
        continue
      }
      if (text.trim().length === 0) {
        add('baseline_report_corrupt', `Baseline report is empty: ${reportFile}`)
        continue
      }
      let runStartSeen = false
      let runCompleteSeen = false
      let recordAfterComplete = false
      const caseIdentities = new Set<string>()
      let runCompleteCounts: Record<string, unknown> | null = null
      let runCompleteSuccess: unknown = null
      let runCompleteComplete: unknown = null
      let runCompleteFiles: unknown = null
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        let record: Record<string, unknown>
        try {
          const parsed: unknown = JSON.parse(line)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
          record = parsed as Record<string, unknown>
        } catch {
          add('baseline_report_corrupt', `Baseline report contains an unparseable line: ${reportFile}`)
          reportFailure = true
          break
        }
        const type = identityString(record.type) ?? ''
        if (runCompleteSeen) recordAfterComplete = true
        if (type === 'run_start') {
          runStartSeen = true
          const digest = identityString(record.productDigest)
          if (digest && digest !== input.productDigest) {
            add('baseline_report_identity_mismatch', `Baseline report run_start.productDigest differs from current (report ${digest}, current ${input.productDigest})`)
          }
        } else if (type === 'case') {
          const outcome = identityString(record.outcome) ?? 'missing'
          const pathPart = Array.isArray(record.path) ? record.path.map(value => String(value)) : []
          const identity = JSON.stringify([
            normalizeReportKey(String(record.file ?? '')),
            pathPart.length > 0 ? pathPart : String(record.fullName ?? record.name ?? ''),
            record.line ?? null,
            record.column ?? null,
            record.occurrence ?? null,
          ])
          if (caseIdentities.has(identity)) {
            add('baseline_report_corrupt', `Baseline report contains duplicate case: ${String(record.fullName ?? record.name ?? '?')} (${String(record.file ?? '?')})`)
          }
          caseIdentities.add(identity)
          if (outcome === 'pass') reportCasesPassed++
          else {
            reportFailure = true
            if (outcome === 'fail') add('baseline_failed_case', `Baseline contains failed case: ${String(record.fullName ?? record.name ?? '?')} (${String(record.file ?? '?')})`)
            else if (outcome === 'skip') add('baseline_skipped_case', `Baseline contains skipped case: ${String(record.fullName ?? record.name ?? '?')} (${String(record.file ?? '?')})`)
            else if (outcome === 'todo') add('baseline_todo_case', `Baseline contains todo case: ${String(record.fullName ?? record.name ?? '?')} (${String(record.file ?? '?')})`)
            else if (outcome === 'cancelled') add('baseline_cancelled_case', `Baseline contains cancelled case: ${String(record.fullName ?? record.name ?? '?')} (${String(record.file ?? '?')})`)
            else if (outcome === 'timeout') add('baseline_timeout_case', `Baseline contains timeout case: ${String(record.fullName ?? record.name ?? '?')} (${String(record.file ?? '?')})`)
            else add('baseline_report_corrupt', `Baseline case has invalid outcome: ${outcome} (${reportFile})`)
          }
          if (record.passed === false && outcome === 'pass') {
            add('baseline_report_corrupt', `Baseline case passed=false contradicts outcome=pass: ${String(record.fullName ?? record.name ?? '?')}`)
          }
          reportCases++
        } else if (type === 'suite') {
          const outcome = identityString(record.outcome) ?? 'missing'
          if (outcome !== 'pass') {
            reportFailure = true
            add('baseline_not_green', `Baseline suite outcome is not pass: ${String(record.fullName ?? record.name ?? '?')} (outcome=${outcome})`)
          }
        } else if (type === 'file_complete') {
          const file = identityString(record.file)
          if (file) reportFiles.add(normalizeReportKey(file))
          const outcome = identityString(record.outcome) ?? 'missing'
          if (outcome !== 'pass' || record.passed === false) {
            reportFailure = true
            add('baseline_not_green', `Baseline file outcome is not pass: ${file ?? '?'} (outcome=${outcome})`)
          }
          if (typeof record.exitCode === 'number' && record.exitCode !== 0) {
            reportFailure = true
            add('baseline_not_green', `Baseline file process exit code is non-zero: ${file ?? '?'} (${record.exitCode})`)
          }
          if (record.signal !== undefined && record.signal !== null) {
            reportFailure = true
            add('baseline_not_green', `Baseline file was terminated by signal: ${file ?? '?'} (${String(record.signal)})`)
          }
        } else if (type === 'file_summary') {
          if (record.success === false) {
            reportFailure = true
            add('baseline_not_green', `Baseline file summary success=false: ${String(record.file ?? '?')}`)
          }
          const counts = record.counts && typeof record.counts === 'object' ? record.counts as Record<string, unknown> : null
          if (counts) {
            for (const key of ['failed', 'skipped', 'todo', 'cancelled']) {
              const value = counts[key]
              if (typeof value === 'number' && value > 0) {
                reportFailure = true
                add('baseline_not_green', `Baseline file summary for ${String(record.file ?? '?')} has ${key}=${value}; baseline must pass completely`)
              }
            }
          }
        } else if (type === 'run_complete') {
          runCompleteSeen = true
          runCompleteComplete = record.complete
          runCompleteSuccess = record.success
          runCompleteFiles = record.files
          runCompleteCounts = record.counts && typeof record.counts === 'object' && !Array.isArray(record.counts)
            ? record.counts as Record<string, unknown>
            : null
          if (record.complete !== true) {
            reportFailure = true
            add('baseline_report_incomplete', `Baseline report run_complete.complete is not true: ${reportFile}`)
          }
          if (record.success !== true) {
            reportFailure = true
            add('baseline_not_green', `Baseline report run_complete.success is not true: ${reportFile}`)
          }
        }
      }
      if (!runStartSeen) add('baseline_report_corrupt', `Baseline report is missing run_start: ${reportFile}`)
      if (!runCompleteSeen) add('baseline_report_incomplete', `Baseline report is missing run_complete (incomplete or truncated): ${reportFile}`)
      if (recordAfterComplete) add('baseline_report_corrupt', `Baseline report has records after run_complete: ${reportFile}`)
      if (runCompleteComplete !== true || runCompleteSuccess !== true) reportFailure = true
      if (!runCompleteCounts) {
        add('baseline_report_corrupt', `Baseline report run_complete is missing counts: ${reportFile}`)
      } else {
        for (const key of ['failed', 'skipped', 'todo', 'cancelled', 'timedOut']) {
          const value = runCompleteCounts[key]
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            add('baseline_report_corrupt', `Baseline report run_complete.counts is missing a valid ${key}: ${reportFile}`)
            continue
          }
          if (value !== 0) {
            reportFailure = true
            add('baseline_not_green', `Baseline report run_complete.counts.${key}=${value}; baseline must pass completely with no skips, cancellations, or timeouts`)
          }
        }
        if (typeof runCompleteCounts.cases === 'number' && runCompleteCounts.cases !== reportCases) {
          add('baseline_report_corrupt', `Baseline report run_complete.counts.cases=${runCompleteCounts.cases} does not match actual case count ${reportCases}: ${reportFile}`)
        }
        if (typeof runCompleteCounts.passed === 'number' && runCompleteCounts.passed !== reportCasesPassed) {
          add('baseline_report_corrupt', `Baseline report run_complete.counts.passed=${runCompleteCounts.passed} does not match actual passed count ${reportCasesPassed}: ${reportFile}`)
        }
      }
      if (Array.isArray(runCompleteFiles)) {
        const declared = new Set(runCompleteFiles
          .filter((file): file is string => typeof file === 'string' && file.length > 0)
          .map(normalizeReportKey))
        for (const file of baselineFileSet) {
          if (!declared.has(file)) add('baseline_report_incomplete', `Baseline report run_complete.files is missing file: ${file}`)
        }
        for (const file of declared) {
          if (!baselineFileSet.has(file)) add('baseline_report_corrupt', `Baseline report run_complete.files contains unregistered file: ${file}`)
        }
      } else if (runCompleteSeen) {
        add('baseline_report_corrupt', `Baseline report run_complete is missing the files array: ${reportFile}`)
      }
    }
  }
  if (reportCases === 0) add('baseline_report_incomplete', 'Baseline report contains no case records')
  if (baselineFiles.length > 0 && reportFiles.size !== baselineFiles.length) {
    const missing = [...baselineFileSet].filter(file => !reportFiles.has(file))
    if (missing.length > 0) add('baseline_report_incomplete', `Baseline report is missing file completion events: ${missing.join(', ')}`)
  }
  result.green = !reportFailure && reportCases > 0 && issues.every(issue => !issue.code.startsWith('baseline_not_green') && issue.code !== 'baseline_failed_case')
  result.ok = issues.length === 0
  return result
}
