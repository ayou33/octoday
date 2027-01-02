/**
 * Rerun failing browser test files in a new, independent, non-formal run directory.
 *
 * This driver never parses or executes commands recorded in manifests or reports.
 * It reconciles the original manifest, shard report events, case/suite outcomes,
 * shard diagnostics and cleanup records to select files for a diagnostic rerun,
 * validates those files against current discovery, records input changes, and
 * invokes the existing serial browser runner (`scripts/browser-tests.ts`) with
 * verified argument arrays.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { arch as osArch, cpus, platform as osPlatform, release as osRelease, tmpdir, type as osType } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_SHARDS, UsageError, captureSourceInputs, discoverBrowserTestFiles, hashDirectory, inspectShardReport,
  sha256File, validateRunId,
} from './browser-tests-core.ts'
import {
  BROWSER_TEST_MANIFEST_SCHEMA_VERSION, BROWSER_TEST_REPORT_SCHEMA_VERSION,
  canonicalFilesystemPath, parseSelectionRecord, redactSensitiveText, type SelectionRecord, type SelectionValidationIssue,
} from './browser-test-report-shared.ts'

const scriptPath = fileURLToPath(import.meta.url)
const defaultRoot = resolve(fileURLToPath(new URL('../', import.meta.url)))

const EXIT_OK = 0
const EXIT_TEST_FAILURE = 1
const EXIT_USAGE = 2
const EXIT_UNSAFE_SELECTION = 3

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const MAX_REPORT_BYTES = 64 * 1024 * 1024
const MAX_ERROR_TEXT = 500

class RerunError extends Error {
  exitCode: number
  constructor(message: string, exitCode: number) {
    super(message)
    this.exitCode = exitCode
  }
}

export interface RerunCliOptions {
  help: boolean
  run: string | null
  out: string | null
  root: string | null
  dryRun: boolean
  json: boolean
}

const VALUE_OPTIONS = new Set(['run', 'out', 'root'])
const BOOLEAN_OPTIONS = new Set(['dry-run', 'json', 'help'])

export function parseRerunCli(argv: string[]): RerunCliOptions {
  const values: Record<string, string | boolean> = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '-h') { values.help = true; continue }
    if (!arg.startsWith('--')) throw new UsageError(`Unknown argument: ${JSON.stringify(arg)}`)
    const equals = arg.indexOf('=')
    const key = equals >= 0 ? arg.slice(2, equals) : arg.slice(2)
    let value: string | undefined = equals >= 0 ? arg.slice(equals + 1) : undefined
    if (BOOLEAN_OPTIONS.has(key)) {
      if (value !== undefined) throw new UsageError(`Option --${key} does not accept a value`)
      values[key] = true
      continue
    }
    if (!VALUE_OPTIONS.has(key)) throw new UsageError(`Unknown option: --${key}`)
    if (value === undefined) {
      if (index + 1 >= argv.length) throw new UsageError(`Option --${key} requires a value`)
      value = argv[++index]
      if (value.startsWith('--')) throw new UsageError(`Option --${key} requires a value`)
    }
    if (value.length === 0) throw new UsageError(`Option --${key} cannot be empty`)
    values[key] = value
  }
  const help = values.help === true
  const text = (key: string): string | null => typeof values[key] === 'string' ? values[key] as string : null
  const run = text('run')
  if (!help && run === null) throw new UsageError('--run <runDir> is required')
  return {
    help,
    run,
    out: text('out'),
    root: text('root'),
    dryRun: values['dry-run'] === true,
    json: values.json === true,
  }
}

export function rerunHelpText(): string {
  return [
    'OctoDay browser failure rerun driver',
    '',
    'Usage:',
    '  node scripts/rerun-browser-failures.ts --run <originalRunDir> [--out <newRunDir>] [--dry-run] [--json] [--root <repoRoot>]',
    '',
    'Behavior:',
    '  - Reconciles the original manifest, shard assignment, report file events, case/suite outcomes, process exits,',
    '    diagnostics and cleanup records to select files for rerun: assertion/case failures, timeouts, cancellations,',
    '    file-level failures, crashes, started-but-incomplete files, missing file_summary, assigned-but-not-started',
    '    files, truncated/corrupt/missing reports (conservatively selecting the affected shard), shard aborts, and',
    '    cleanup/infrastructure failures.',
    '  - Skip/TODO outcomes and infrastructure failures are reported separately with their own explanations.',
    '  - Only report paths inside the validated run directory are read. Manifest or report paths outside the run',
    '    directory, malformed paths, and paths escaping the run directory are ignored/refused; commands recorded in',
    '    manifests or reports are never executed.',
    '  - Selected files are validated against current discovery (tests/browser/*.spec.ts). Missing/renamed selected files',
    '    refuse a safe selection (exit code 3). Changed sources, selected file hashes, dist/build, runtime, package/lock',
    '    and browser identity are compared with the original run and recorded explicitly.',
    '  - With failures, invokes the existing serial runner with repeated --file, --selection-origin rerun,',
    '    --source-run <originalRunId>, a new independent run directory and a new run ID. The new run is a non-formal',
    '    diagnostic/partial rerun linked to the original; it never changes the original verdict or artifacts.',
    '  - With no failure targets, reports that no rerun is needed and does not launch the suite.',
    '  - --dry-run prints the plan without creating directories or launching the runner. --json prints the plan (and',
    '    execution result) as JSON.',
    '  - --root overrides the repository root used for current discovery and input comparison (default: this script\'s',
    '    repository root). The runner is always loaded from that root\'s scripts/browser-tests.ts.',
    '',
    'Exit codes:',
    '  0  plan produced (dry-run), no rerun needed, or rerun executed and exited 0;',
    '  1  rerun executed and the runner exited 1 (or another non-zero runner exit code is propagated);',
    '  2  usage error, invalid run directory/manifest, or unsafe/missing runner;',
    '  3  safe selection refused (missing/renamed selected file, unsafe/malformed manifest paths, invalid scope).',
  ].join('\n')
}

function truncateText(value: string, max = MAX_ERROR_TEXT): string {
  const redacted = redactSensitiveText(value)
  return redacted.length > max ? `${redacted.slice(0, max)}…` : redacted
}

function isPathInside(parentCanonical: string, candidateCanonical: string): boolean {
  const rel = relative(parentCanonical, candidateCanonical)
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel)
}

function isNormalizedRepoSpecPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) return false
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value) || isAbsolute(value)) return false
  const parts = value.split('/')
  if (parts.length !== 3 || parts[0] !== 'tests' || parts[1] !== 'browser') return false
  const name = parts[2]
  return name.length > 0 && name !== '.' && name !== '..' && name.endsWith('.spec.ts')
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}…` : value)
  try { return JSON.stringify(value)?.slice(0, 200) ?? String(value) } catch { return String(value) }
}

// ---------------------------------------------------------------------------
// Safe manifest loading and report path resolution
// ---------------------------------------------------------------------------

interface LoadedRun {
  runDir: string
  manifestPath: string
  manifestSha256: string
  manifest: Record<string, unknown>
  runId: string
}

function loadRun(runArg: string): LoadedRun {
  const requested = resolve(process.cwd(), runArg)
  let stat
  try { stat = statSync(requested) } catch { throw new RerunError(`Run directory not found: ${requested}`, EXIT_USAGE) }
  if (!stat.isDirectory()) throw new RerunError(`Run path is not a directory: ${requested}`, EXIT_USAGE)
  const runDir = canonicalFilesystemPath(requested)
  const manifestPathRaw = join(runDir, 'manifest.json')
  if (!existsSync(manifestPathRaw)) throw new RerunError(`manifest.json not found in run directory: ${runDir}`, EXIT_USAGE)
  let manifestStat
  try { manifestStat = statSync(manifestPathRaw) } catch (error) {
    throw new RerunError(`Unable to stat manifest.json: ${(error as Error).message}`, EXIT_USAGE)
  }
  if (!manifestStat.isFile()) throw new RerunError(`manifest.json is not a regular file: ${manifestPathRaw}`, EXIT_USAGE)
  const manifestPath = canonicalFilesystemPath(manifestPathRaw)
  if (!isPathInside(runDir, manifestPath)) {
    throw new RerunError('manifest.json resolves outside the validated run directory; refusing to read it', EXIT_USAGE)
  }
  if (manifestStat.size > MAX_MANIFEST_BYTES) {
    throw new RerunError(`manifest.json is too large (${manifestStat.size} bytes; limit ${MAX_MANIFEST_BYTES})`, EXIT_USAGE)
  }
  let bytes: Buffer
  try { bytes = readFileSync(manifestPath) } catch (error) {
    throw new RerunError(`Unable to read manifest.json: ${(error as Error).message}`, EXIT_USAGE)
  }
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) } catch (error) {
    throw new RerunError(`manifest.json is malformed JSON: ${(error as Error).message}`, EXIT_USAGE)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RerunError('manifest.json must contain a JSON object', EXIT_USAGE)
  }
  const manifest = parsed as Record<string, unknown>
  if (manifest.kind !== 'octoday-browser-test-manifest') {
    throw new RerunError(`Unsupported manifest kind: ${describeValue(manifest.kind)}`, EXIT_USAGE)
  }
  if (manifest.schemaVersion !== BROWSER_TEST_REPORT_SCHEMA_VERSION && manifest.schemaVersion !== BROWSER_TEST_MANIFEST_SCHEMA_VERSION) {
    throw new RerunError(`Unsupported manifest schemaVersion: ${describeValue(manifest.schemaVersion)}`, EXIT_USAGE)
  }
  if (typeof manifest.runId !== 'string') throw new RerunError('manifest.runId must be a string', EXIT_USAGE)
  let runId: string
  try { runId = validateRunId(manifest.runId) } catch (error) {
    throw new RerunError(`Invalid manifest.runId: ${(error as Error).message}`, EXIT_USAGE)
  }
  if (typeof manifest.status !== 'string') throw new RerunError('manifest.status must be a string', EXIT_USAGE)
  if (typeof manifest.exitCode !== 'number' || !Number.isFinite(manifest.exitCode)) {
    throw new RerunError('manifest.exitCode must be a number', EXIT_USAGE)
  }
  if (typeof manifest.complete !== 'boolean') throw new RerunError('manifest.complete must be a boolean', EXIT_USAGE)
  if (!Array.isArray(manifest.files) || manifest.files.some(entry => typeof entry !== 'string')) {
    throw new RerunError('manifest.files must be an array of strings', EXIT_USAGE)
  }
  if (!Array.isArray(manifest.shards) || manifest.shards.length === 0) {
    throw new RerunError('manifest.shards must be a non-empty array', EXIT_USAGE)
  }
  for (let index = 0; index < manifest.shards.length; index++) {
    const shard = manifest.shards[index]
    if (!shard || typeof shard !== 'object' || Array.isArray(shard)) {
      throw new RerunError(`manifest.shards[${index}] must be an object`, EXIT_USAGE)
    }
    const entry = shard as Record<string, unknown>
    if (!Array.isArray(entry.files) || entry.files.some(file => typeof file !== 'string')) {
      throw new RerunError(`manifest.shards[${index}].files must be an array of strings`, EXIT_USAGE)
    }
    if (typeof entry.status !== 'string') {
      throw new RerunError(`manifest.shards[${index}].status must be a string`, EXIT_USAGE)
    }
  }
  return { runDir, manifestPath, manifestSha256: sha256Bytes(bytes), manifest, runId }
}

function sha256Bytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

interface ReportPathResolution {
  path: string | null
  source: 'manifest' | 'canonical' | 'none'
  unsafeManifestPathIgnored: boolean
  detail: string | null
}

function resolveReportPath(runDir: string, shardIndex: number | null, rawReportFile: unknown): ReportPathResolution {
  let unsafeManifestPathIgnored = false
  let detail: string | null = null
  let manifestPath: string | null = null
  if (rawReportFile !== undefined && rawReportFile !== null) {
    if (typeof rawReportFile !== 'string' || rawReportFile.trim().length === 0 || rawReportFile.includes('\0')) {
      unsafeManifestPathIgnored = true
      detail = `manifest report path is not a usable string: ${describeValue(rawReportFile)}`
    } else {
      const absoluteLike = isAbsolute(rawReportFile) || /^[A-Za-z]:[\\/]/.test(rawReportFile) || rawReportFile.startsWith('/')
      // Lexical containment first, so paths outside the run directory are never
      // resolved, stat-ed, or read (and network/device paths are not touched).
      const lexical = absoluteLike ? resolve(rawReportFile) : resolve(runDir, rawReportFile)
      if (isPathInside(runDir, lexical)) {
        const resolved = canonicalFilesystemPath(lexical)
        if (isPathInside(runDir, resolved)) {
          manifestPath = resolved
        } else {
          unsafeManifestPathIgnored = true
          detail = `manifest report path resolves (via symlink) outside the validated run directory and was ignored: ${describeValue(rawReportFile)}`
        }
      } else {
        unsafeManifestPathIgnored = true
        detail = `manifest report path resolves outside the validated run directory and was ignored: ${describeValue(rawReportFile)}`
      }
    }
  }
  const canonicalPath = shardIndex !== null && Number.isInteger(shardIndex) && shardIndex >= 0 && shardIndex <= MAX_SHARDS
    ? canonicalFilesystemPath(join(runDir, 'reports', `shard-${shardIndex}.jsonl`))
    : null
  const canonicalUsable = canonicalPath !== null && isPathInside(runDir, canonicalPath)
    && existsSync(canonicalPath) && safeIsFile(canonicalPath)
  if (manifestPath !== null && existsSync(manifestPath) && safeIsFile(manifestPath)) {
    return { path: manifestPath, source: 'manifest', unsafeManifestPathIgnored, detail }
  }
  if (canonicalUsable) {
    return { path: canonicalPath, source: 'canonical', unsafeManifestPathIgnored, detail }
  }
  if (manifestPath !== null) {
    return { path: manifestPath, source: 'manifest', unsafeManifestPathIgnored, detail }
  }
  if (canonicalPath !== null && isPathInside(runDir, canonicalPath)) {
    return { path: canonicalPath, source: 'canonical', unsafeManifestPathIgnored, detail }
  }
  return { path: null, source: 'none', unsafeManifestPathIgnored, detail }
}

function safeIsFile(filePath: string): boolean {
  try { return statSync(filePath).isFile() } catch { return false }
}

function reportSizeOk(filePath: string): boolean {
  try {
    const size = statSync(filePath).size
    return size >= 0 && size <= MAX_REPORT_BYTES
  } catch { return false }
}

// ---------------------------------------------------------------------------
// Plan types
// ---------------------------------------------------------------------------

export type ReasonCategory =
  | 'assertion_failure'
  | 'timeout'
  | 'cancelled'
  | 'file_failure'
  | 'suite_failure'
  | 'crash'
  | 'incomplete'
  | 'missing_summary'
  | 'not_started'
  | 'corrupt_report'
  | 'shard_abort'
  | 'cleanup_failure'
  | 'infrastructure_failure'
  | 'run_incomplete'
  | 'unattributed_failure'
  | 'duplicate_assignment'
  | 'unassigned'
  | 'unexpected_report_file'

export interface FileReason {
  category: ReasonCategory
  source: string
  message: string
}

export interface SkipTodoObservation {
  file: string | null
  kind: 'case' | 'suite' | 'file'
  name: string
  outcome: string
  message: string
}

export interface InfrastructureFailure {
  scope: 'shard' | 'run'
  shardIndex: number | null
  source: string
  message: string
}

export interface UncertainShard {
  index: number | null
  assignedFiles: string[]
  reason: string
}

export interface InputChange {
  kind: 'root' | 'source' | 'selected-file' | 'dist' | 'runtime' | 'package' | 'browser' | 'os'
  field: string
  original: string | null
  current: string | null
  detail?: string
}

export interface InputComparison {
  sameInputs: boolean
  fullyVerified: boolean
  changes: InputChange[]
  unverified: string[]
  selectedFileHashes: Record<string, { original: string | null; current: string | null; changed: boolean | null }>
  originalRoot: string | null
  currentRoot: string
}

export interface ShardPlanSummary {
  index: number | null
  assignedFiles: string[]
  reportFile: string | null
  reportSource: 'manifest' | 'canonical' | 'none'
  unsafeReportPathIgnored: boolean
  reportReadable: boolean
  reportTruncated: boolean
  reportTrustworthy: boolean
  reportDetail: string | null
  status: string
  exitCode: number | null
  signal: string | null
  selectedFiles: string[]
  skipTodo: SkipTodoObservation[]
  infrastructure: InfrastructureFailure[]
  corruptReasons: string[]
}

export interface UnsafePathEntry {
  where: string
  value: string
}

export interface RerunPlan {
  schemaVersion: 1
  kind: 'octoday-browser-rerun-plan'
  generator: string
  source: {
    runId: string
    runDir: string
    manifestPath: string
    manifestSha256: string
    root: string
    originalRoot: string | null
    status: string
    exitCode: number
    complete: boolean
    mode: string | null
    selectionSource: string | null
    files: string[]
    shardCount: number
  }
  selection: {
    safe: boolean
    safeSelectionIssues: string[]
    selectedFiles: string[]
    reasons: Record<string, FileReason[]>
    discoveredFiles: string[]
    missingSelectedFiles: string[]
    missingOriginalFiles: string[]
    renamedCandidates: Array<{ from: string; to: string; sha256: string; selected: boolean }>
    unsafePaths: UnsafePathEntry[]
    duplicateAssignments: Array<{ file: string; shards: number[] }>
    unexpectedReportFiles: string[]
  }
  skipTodo: SkipTodoObservation[]
  infrastructureFailures: InfrastructureFailure[]
  uncertainShards: UncertainShard[]
  shards: ShardPlanSummary[]
  inputComparison: InputComparison
  manifestWarnings: string[]
  originalErrors: string[]
  rerunNeeded: boolean
  noRerunNeeded: boolean
  runnerInvocation: {
    command: string[]
    cwd: string
    runId: string
    outDir: string
    sourceRunId: string
    invocation: 'dry-run' | 'executed' | 'not-invoked'
  } | null
  execution: {
    invoked: boolean
    exitCode: number | null
    runId: string
    outDir: string
    manifestPath: string
    newRunManifestStatus: string | null
    newRunManifestExitCode: number | null
    newRunSelectionSource: string | null
    newRunSourceRunId: string | null
    rerunRecordPath: string | null
    error: string | null
  } | null
}

// ---------------------------------------------------------------------------
// Manifest / diagnostics readers (tolerant, path-validated)
// ---------------------------------------------------------------------------

function readObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function readPathList(
  value: unknown,
  where: string,
  unsafePaths: UnsafePathEntry[],
): string[] | null {
  if (!Array.isArray(value)) return null
  const result: string[] = []
  for (const item of value) {
    if (isNormalizedRepoSpecPath(item)) result.push(item)
    else unsafePaths.push({ where, value: typeof item === 'string' ? item : describeValue(item) })
  }
  return result
}

function readFailedFileList(value: unknown, unsafePaths?: UnsafePathEntry[], where?: string): Array<{
  file: string
  outcome: string
  exitCode: number | null
  signal: string | null
  classificationKind: string | null
}> {
  if (!Array.isArray(value)) return []
  const entries: Array<{
    file: string
    outcome: string
    exitCode: number | null
    signal: string | null
    classificationKind: string | null
  }> = []
  for (const raw of value) {
    const record = readObject(raw)
    if (!record || typeof record.file !== 'string' || typeof record.outcome !== 'string') continue
    if (!isNormalizedRepoSpecPath(record.file)) {
      if (unsafePaths) unsafePaths.push({ where: `${where ?? 'filesFailed'}.file`, value: record.file })
      continue
    }
    const classification = readObject(record.classification)
    const kind = typeof record.classificationKind === 'string' && record.classificationKind.length > 0
      ? record.classificationKind
      : classification && typeof classification.kind === 'string' ? classification.kind : null
    entries.push({
      file: record.file,
      outcome: record.outcome,
      exitCode: typeof record.exitCode === 'number' ? record.exitCode : null,
      signal: typeof record.signal === 'string' ? record.signal : null,
      classificationKind: kind,
    })
  }
  return entries
}

function readStateLists(value: unknown): {
  filesStarted: string[] | null
  filesCompleted: string[] | null
  filesSummaryRecorded: string[] | null
  filesMissingComplete: string[] | null
  filesMissingSummary: string[] | null
  filesCompleteWithoutSummary: string[] | null
  filesTimedOut: string[] | null
  filesCancelled: string[] | null
  filesFailed: ReturnType<typeof readFailedFileList>
} | null {
  const state = readObject(value)
  if (!state) return null
  const strings = (key: string): string[] | null => {
    const raw = state[key]
    if (!Array.isArray(raw)) return null
    return raw.filter((item): item is string => typeof item === 'string')
  }
  return {
    filesStarted: strings('filesStarted'),
    filesCompleted: strings('filesCompleted'),
    filesSummaryRecorded: strings('filesSummaryRecorded'),
    filesMissingComplete: strings('filesMissingComplete'),
    filesMissingSummary: strings('filesMissingSummary'),
    filesCompleteWithoutSummary: strings('filesCompleteWithoutSummary'),
    filesTimedOut: strings('filesTimedOut'),
    filesCancelled: strings('filesCancelled'),
    filesFailed: readFailedFileList(state.filesFailed, undefined),
  }
}

// ---------------------------------------------------------------------------
// Input comparison
// ---------------------------------------------------------------------------

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return readObject(parsed)
  } catch { return null }
}

function sameRootPath(original: string, current: string): boolean {
  const left = resolve(original)
  const right = resolve(current)
  if (process.platform === 'win32') return left.toLowerCase() === right.toLowerCase()
  return left === right
}

function compareInputs(
  root: string,
  manifest: Record<string, unknown>,
  selectedFiles: string[],
  manifestFileHashes: Record<string, string>,
): InputComparison {
  const changes: InputChange[] = []
  const unverified: string[] = []
  const environment = readObject(manifest.environment)
  const originalRoot = typeof manifest.root === 'string' ? manifest.root : null
  if (originalRoot !== null) {
    if (!sameRootPath(originalRoot, root)) {
      changes.push({ kind: 'root', field: 'root', original: originalRoot, current: root, detail: 'original run recorded a different repository root; current discovery uses the current root' })
    }
  } else {
    unverified.push('root (original manifest did not record root)')
  }
  if (!environment) {
    unverified.push('environment (original manifest did not record input identity)')
  }

  // Source inputs (server, shared, src, tests/browser, tests/fixtures, scripts/browser-test*.ts, tests/support.ts)
  const currentSources = captureSourceInputs(root)
  const originalSources = environment ? readObject(environment.sourceInputs) : null
  if (originalSources && typeof originalSources.digest === 'string') {
    if (originalSources.digest !== currentSources.digest) {
      changes.push({ kind: 'source', field: 'environment.sourceInputs.digest', original: originalSources.digest, current: currentSources.digest })
    }
  } else if (environment) {
    unverified.push('sourceInputs.digest')
  }
  const originalDirs = originalSources ? readObject(originalSources.directories) : null
  if (originalDirs) {
    const names = new Set([...Object.keys(originalDirs), ...Object.keys(currentSources.directories)]).values()
    for (const name of [...names].sort()) {
      const original = readObject(originalDirs[name])
      const current = currentSources.directories[name]
      const originalSha = original && typeof original.sha256 === 'string' ? original.sha256 : null
      const currentSha = current ? current.sha256 : null
      if (originalSha !== currentSha) {
        changes.push({
          kind: 'source',
          field: `environment.sourceInputs.directories.${name}`,
          original: originalSha,
          current: currentSha,
          detail: original && current
            ? `fileCount ${String(original.fileCount)} -> ${current.fileCount}; bytes ${String(original.bytes)} -> ${current.bytes}`
            : original ? 'directory no longer present' : 'directory newly present',
        })
      }
    }
  } else if (originalSources) {
    unverified.push('sourceInputs.directories')
  }
  const originalFiles = originalSources ? readObject(originalSources.files) : null
  if (originalFiles) {
    const names = new Set([...Object.keys(originalFiles), ...Object.keys(currentSources.files)]).values()
    for (const name of [...names].sort()) {
      const originalValue = typeof originalFiles[name] === 'string' ? originalFiles[name] as string : null
      const currentValue = currentSources.files[name] ?? null
      if (originalValue !== currentValue) {
        changes.push({
          kind: 'source',
          field: `environment.sourceInputs.files.${name}`,
          original: originalValue,
          current: currentValue,
          detail: originalValue === null ? 'file added' : currentValue === null ? 'file removed' : 'file hash changed',
        })
      }
    }
  } else if (originalSources) {
    unverified.push('sourceInputs.files')
  }

  // Selected file hashes
  const selectedFileHashes: Record<string, { original: string | null; current: string | null; changed: boolean | null }> = {}
  for (const file of selectedFiles) {
    const originalHash = typeof manifestFileHashes[file] === 'string' ? manifestFileHashes[file] : null
    let currentHash: string | null = null
    try { currentHash = sha256File(join(root, file)).sha256 } catch { currentHash = null }
    let changed: boolean | null = null
    if (originalHash !== null && currentHash !== null) {
      changed = originalHash !== currentHash
      if (changed) {
        changes.push({
          kind: 'selected-file',
          field: `fileHashes.${file}`,
          original: originalHash,
          current: currentHash,
          detail: 'selected test file changed since the original run (post-fix diagnostic rerun; not same-input)',
        })
      }
    } else if (originalHash === null) {
      unverified.push(`selectedFileHash:${file} (missing from original manifest fileHashes)`)
    } else {
      unverified.push(`selectedFileHash:${file} (current file unreadable)`)
    }
    selectedFileHashes[file] = { original: originalHash, current: currentHash, changed }
  }

  // Build / dist
  const currentDist = hashDirectory(root, 'dist')
  if (environment) {
    const originalDistRaw = environment.dist
    if (originalDistRaw === undefined) {
      unverified.push('dist (original manifest did not record dist identity)')
    } else if (originalDistRaw === null) {
      if (currentDist.exists) {
        changes.push({
          kind: 'dist',
          field: 'environment.dist',
          original: null,
          current: currentDist.sha256,
          detail: `dist now exists (${currentDist.fileCount} files, ${currentDist.bytes} bytes); original run had no dist`,
        })
      }
    } else {
      const originalDist = readObject(originalDistRaw)
      const originalSha = originalDist && typeof originalDist.sha256 === 'string' ? originalDist.sha256 : null
      const currentSha = currentDist.exists ? currentDist.sha256 : null
      if (originalSha !== currentSha) {
        changes.push({
          kind: 'dist',
          field: 'environment.dist',
          original: originalSha,
          current: currentSha,
          detail: originalDist && currentDist.exists
            ? `fileCount ${String(originalDist.fileCount)} -> ${currentDist.fileCount}; bytes ${String(originalDist.bytes)} -> ${currentDist.bytes}`
            : originalDist ? 'dist no longer exists' : 'dist newly exists',
        })
      }
    }
  }

  // Node / runtime / OS
  if (environment) {
    if (typeof environment.node === 'string') {
      if (environment.node !== process.version) {
        changes.push({ kind: 'runtime', field: 'node', original: environment.node, current: process.version })
      }
    } else {
      unverified.push('node')
    }
    const runtime = readObject(environment.nodeRuntime)
    if (runtime) {
      const currentRuntime: Record<string, string> = {
        platform: process.platform,
        arch: process.arch,
        modules: process.versions.modules,
        v8: process.versions.v8,
      }
      for (const key of ['platform', 'arch', 'modules', 'v8']) {
        const original = typeof runtime[key] === 'string' ? runtime[key] as string : null
        if (original === null) unverified.push(`nodeRuntime.${key}`)
        else if (original !== currentRuntime[key]) {
          changes.push({ kind: 'runtime', field: `environment.nodeRuntime.${key}`, original, current: currentRuntime[key] })
        }
      }
    } else {
      unverified.push('nodeRuntime')
    }
    for (const [field, currentValue] of [['platform', process.platform], ['arch', process.arch]] as const) {
      if (typeof environment[field] === 'string') {
        if (environment[field] !== currentValue) {
          changes.push({ kind: 'runtime', field: `environment.${field}`, original: environment[field] as string, current: currentValue })
        }
      } else {
        unverified.push(`environment.${field}`)
      }
    }
    const originalOs = readObject(environment.os)
    if (originalOs) {
      const currentOs: Record<string, string | number> = {
        platform: osPlatform(),
        type: osType(),
        release: osRelease(),
        arch: osArch(),
        cpuCount: cpus().length,
      }
      for (const key of ['platform', 'type', 'release', 'arch', 'cpuCount']) {
        const original = originalOs[key]
        if (original === undefined || original === null) {
          unverified.push(`os.${key}`)
        } else if (String(original) !== String(currentOs[key])) {
          changes.push({ kind: 'os', field: `environment.os.${key}`, original: String(original), current: String(currentOs[key]) })
        }
      }
    } else {
      unverified.push('os')
    }
  }

  // Package / lock / dependency identity
  const currentPackage: Record<string, string | null> = {
    packageJsonSha256: existsSync(join(root, 'package.json')) ? sha256File(join(root, 'package.json')).sha256 : null,
    pnpmLockSha256: existsSync(join(root, 'pnpm-lock.yaml')) ? sha256File(join(root, 'pnpm-lock.yaml')).sha256 : null,
  }
  if (environment) {
    const originalPackage = readObject(environment.package)
    if (originalPackage) {
      for (const key of ['packageJsonSha256', 'pnpmLockSha256'] as const) {
        const original = typeof originalPackage[key] === 'string' ? originalPackage[key] as string : null
        if (original === null) {
          unverified.push(`package.${key}`)
        } else if (original !== currentPackage[key]) {
          changes.push({
            kind: 'package',
            field: `environment.package.${key}`,
            original,
            current: currentPackage[key],
            detail: currentPackage[key] === null ? 'current file missing' : 'package or lock identity changed',
          })
        }
      }
    } else {
      unverified.push('package')
    }
    const currentPlaywright = readJsonFile(join(root, 'node_modules', 'playwright-core', 'package.json'))
    const currentPlaywrightVersion = currentPlaywright && typeof currentPlaywright.version === 'string' ? currentPlaywright.version : null
    if (typeof environment.playwrightCore === 'string') {
      if (environment.playwrightCore !== currentPlaywrightVersion) {
        changes.push({
          kind: 'package',
          field: 'environment.playwrightCore',
          original: environment.playwrightCore,
          current: currentPlaywrightVersion,
          detail: currentPlaywrightVersion === null ? 'playwright-core install not found at current root' : 'playwright-core version changed',
        })
      }
    } else if (environment.playwrightCore === null && currentPlaywrightVersion !== null) {
      changes.push({ kind: 'package', field: 'environment.playwrightCore', original: null, current: currentPlaywrightVersion })
    } else if (environment.playwrightCore === undefined) {
      unverified.push('playwrightCore')
    }
    if (typeof environment.pnpm === 'string' && environment.pnpm.length > 0) {
      // Running package managers is intentionally avoided; record as unverified identity.
      unverified.push(`pnpm (original ${environment.pnpm}; not re-detected)`)
    }
  }

  // Browser identity (never execute manifest-provided browser paths)
  if (environment) {
    const originalBrowser = readObject(environment.browser)
    if (originalBrowser) {
      const originalPath = typeof originalBrowser.path === 'string' ? originalBrowser.path : null
      if (originalPath && /^[A-Za-z]:[\\/]/.test(originalPath) || originalPath && originalPath.startsWith('/') && !originalPath.startsWith('//')) {
        const existsNow = existsSync(originalPath)
        const existedOriginal = originalBrowser.exists === true
        if (existsNow !== existedOriginal) {
          changes.push({
            kind: 'browser',
            field: 'environment.browser.exists',
            original: String(originalBrowser.exists),
            current: String(existsNow),
            detail: `recorded browser path ${describeValue(originalPath)} (${String(originalBrowser.name ?? 'unknown')})`,
          })
        }
      } else {
        unverified.push('browser.path (recorded path not checkable)')
      }
    } else if (environment.browser === null) {
      unverified.push('browser (original manifest recorded no browser)')
    } else {
      unverified.push('browser')
    }
    if (typeof environment.browserVersion === 'string' && environment.browserVersion.length > 0) {
      unverified.push(`browser.version (original ${environment.browserVersion}; not re-detected without launching the browser)`)
    }
  }

  if (environment) {
    const git = readObject(environment.git)
    if (git && typeof git.head === 'string') {
      unverified.push(`git.head (original ${git.head}; not compared)`)
    }
  }

  // Only claim identical inputs when every compared identity field is equal and no identity
  // field was left unverified. The rerun is always diagnostic and never formal equivalence.
  const sameInputs = changes.length === 0 && unverified.length === 0
  return {
    sameInputs,
    fullyVerified: sameInputs,
    changes,
    unverified,
    selectedFileHashes,
    originalRoot,
    currentRoot: root,
  }
}

// ---------------------------------------------------------------------------
// Failure reconciliation
// ---------------------------------------------------------------------------

function classifyCrashKind(kind: string | null): 'crash' | 'timeout' | 'cancelled' | 'file_failure' {
  const normalized = (kind ?? '').toLowerCase()
  if (normalized.includes('timeout')) return 'timeout'
  if (normalized.includes('cancel')) return 'cancelled'
  if (normalized.includes('process_signalled') || normalized.includes('process_exit_nonzero')
    || normalized.includes('test_code_failure') || normalized.includes('unknown_failure')) return 'crash'
  return 'file_failure'
}

function readDiagnosticsLifecycle(
  diagnostics: Record<string, unknown> | null,
  where: string,
  unsafePaths: UnsafePathEntry[],
): {
  reportReadable: boolean | null
  reportTruncated: boolean | null
  malformedLines: number | null
  runStartSeen: boolean | null
  runCompleteSeen: boolean | null
  runCompleteComplete: boolean | null
  startedFiles: string[] | null
  completedFiles: string[] | null
  summarizedFiles: string[] | null
  assignedNotStartedFiles: string[] | null
  startedNotCompletedFiles: string[] | null
  completedNotSummarizedFiles: string[] | null
  filesMissingComplete: string[] | null
  filesMissingSummary: string[] | null
  filesCompleteWithoutSummary: string[] | null
  filesTimedOut: string[] | null
  filesCancelled: string[] | null
  filesFailed: ReturnType<typeof readFailedFileList>
  state: ReturnType<typeof readStateLists>
  cleanup: { ok: boolean | null; errors: string[] }
  resourceCleanup: { errors: string[]; skipped: string[] } | null
} | null {
  if (!diagnostics) return null
  const bool = (key: string): boolean | null => typeof diagnostics[key] === 'boolean' ? diagnostics[key] as boolean : null
  const number = (key: string): number | null => typeof diagnostics[key] === 'number' && Number.isFinite(diagnostics[key] as number) ? diagnostics[key] as number : null
  const cleanup = readObject(diagnostics.cleanup)
  const resourceCleanupRaw = readObject(diagnostics.resourceCleanup)
  let resourceCleanup: { errors: string[]; skipped: string[] } | null = null
  if (resourceCleanupRaw) {
    const errors = Array.isArray(resourceCleanupRaw.errors)
      ? resourceCleanupRaw.errors.map(entry => {
        const record = readObject(entry)
        return record ? `${String(record.path ?? '?')} (${String(record.error ?? 'error')})` : describeValue(entry)
      })
      : []
    const skipped = Array.isArray(resourceCleanupRaw.skipped)
      ? resourceCleanupRaw.skipped.map(entry => {
        const record = readObject(entry)
        return record ? `${String(record.path ?? '?')} (${String(record.reason ?? 'skipped')})` : describeValue(entry)
      })
      : []
    resourceCleanup = { errors, skipped }
  }
  const state = readStateLists(diagnostics.runCompleteState)
  if (state) {
    // State file lists also need path validation; filter and record unsafe entries.
    for (const key of ['filesStarted', 'filesCompleted', 'filesSummaryRecorded', 'filesMissingComplete',
      'filesMissingSummary', 'filesCompleteWithoutSummary', 'filesTimedOut', 'filesCancelled'] as const) {
      const list = state[key]
      if (!list) continue
      const valid = readPathList(list, `${where}.runCompleteState.${key}`, unsafePaths)
      state[key] = valid
    }
    const validFailed: typeof state.filesFailed = []
    for (const entry of state.filesFailed) {
      if (isNormalizedRepoSpecPath(entry.file)) validFailed.push(entry)
      else unsafePaths.push({ where: `${where}.runCompleteState.filesFailed`, value: entry.file })
    }
    state.filesFailed = validFailed
  }
  return {
    reportReadable: bool('reportReadable'),
    reportTruncated: bool('reportTruncated'),
    malformedLines: number('malformedLines'),
    runStartSeen: bool('runStartSeen'),
    runCompleteSeen: bool('runCompleteSeen'),
    runCompleteComplete: bool('runCompleteComplete'),
    startedFiles: readPathList(diagnostics.startedFiles, `${where}.startedFiles`, unsafePaths),
    completedFiles: readPathList(diagnostics.completedFiles, `${where}.completedFiles`, unsafePaths),
    summarizedFiles: readPathList(diagnostics.summarizedFiles, `${where}.summarizedFiles`, unsafePaths),
    assignedNotStartedFiles: readPathList(diagnostics.assignedNotStartedFiles, `${where}.assignedNotStartedFiles`, unsafePaths),
    startedNotCompletedFiles: readPathList(diagnostics.startedNotCompletedFiles, `${where}.startedNotCompletedFiles`, unsafePaths),
    completedNotSummarizedFiles: readPathList(diagnostics.completedNotSummarizedFiles, `${where}.completedNotSummarizedFiles`, unsafePaths),
    filesMissingComplete: readPathList(diagnostics.filesMissingComplete, `${where}.filesMissingComplete`, unsafePaths),
    filesMissingSummary: readPathList(diagnostics.filesMissingSummary, `${where}.filesMissingSummary`, unsafePaths),
    filesCompleteWithoutSummary: readPathList(diagnostics.filesCompleteWithoutSummary, `${where}.filesCompleteWithoutSummary`, unsafePaths),
    filesTimedOut: readPathList(diagnostics.filesTimedOut, `${where}.filesTimedOut`, unsafePaths),
    filesCancelled: readPathList(diagnostics.filesCancelled, `${where}.filesCancelled`, unsafePaths),
    filesFailed: readFailedFileList(diagnostics.filesFailed, unsafePaths, `${where}.filesFailed`),
    state,
    cleanup: {
      ok: cleanup && typeof cleanup.ok === 'boolean' ? cleanup.ok : null,
      errors: cleanup && Array.isArray(cleanup.errors) ? cleanup.errors.map(entry => typeof entry === 'string' ? entry : describeValue(entry)) : [],
    },
    resourceCleanup,
  }
}

interface AnalysisResult {
  plan: Omit<RerunPlan, 'runnerInvocation' | 'execution'>
  selectedSet: Set<string>
}

export function analyzeRun(input: {
  run: LoadedRun
  root: string
  discoveredFiles: string[]
}): AnalysisResult {
  const { run, root, discoveredFiles } = input
  const manifest = run.manifest
  const manifestWarnings: string[] = []
  const safeSelectionIssues: string[] = []
  const unsafePaths: UnsafePathEntry[] = []
  const unexpectedReportFiles = new Set<string>()
  const reasons = new Map<string, Map<string, FileReason>>()
  const skipTodo: SkipTodoObservation[] = []
  const skipTodoKeys = new Set<string>()
  const infrastructureFailures: InfrastructureFailure[] = []
  const infrastructureKeys = new Set<string>()
  const uncertainShards: UncertainShard[] = []
  const shardSummaries: ShardPlanSummary[] = []
  const addFileReason = (file: string, category: ReasonCategory, source: string, message: string) => {
    if (!isNormalizedRepoSpecPath(file)) return
    const safeMessage = truncateText(message)
    let entries = reasons.get(file)
    if (!entries) { entries = new Map(); reasons.set(file, entries) }
    const key = `${category}\0${source}\0${safeMessage}`
    if (!entries.has(key)) entries.set(key, { category, source, message: safeMessage })
  }
  const addSkipTodo = (entry: SkipTodoObservation) => {
    const safeEntry = { ...entry, message: truncateText(entry.message) }
    const key = `${safeEntry.file ?? ''}\0${safeEntry.kind}\0${safeEntry.name}\0${safeEntry.outcome}`
    if (skipTodoKeys.has(key)) return
    skipTodoKeys.add(key)
    skipTodo.push(safeEntry)
  }
  const addInfrastructure = (entry: InfrastructureFailure) => {
    const safeEntry = { ...entry, message: truncateText(entry.message) }
    const key = `${safeEntry.scope}\0${safeEntry.shardIndex ?? ''}\0${safeEntry.source}\0${safeEntry.message}`
    if (infrastructureKeys.has(key)) return
    infrastructureKeys.add(key)
    infrastructureFailures.push(safeEntry)
  }

  const manifestSchemaVersion = manifest.schemaVersion
  const rawManifestFiles = manifest.files as string[]
  const manifestFileSet = new Set<string>()
  const duplicateManifestFiles: string[] = []
  for (const file of rawManifestFiles) {
    if (isNormalizedRepoSpecPath(file)) {
      if (manifestFileSet.has(file)) {
        if (!duplicateManifestFiles.includes(file)) duplicateManifestFiles.push(file)
      } else {
        manifestFileSet.add(file)
      }
    } else {
      unsafePaths.push({ where: 'manifest.files', value: file })
    }
  }
  if (duplicateManifestFiles.length > 0) {
    safeSelectionIssues.push(`manifest.files contains duplicate file entr${duplicateManifestFiles.length === 1 ? 'y' : 'ies'}: ${duplicateManifestFiles.join(', ')}`)
  }
  const manifestFileHashes: Record<string, string> = {}
  const rawFileHashes = readObject(manifest.fileHashes)
  if (rawFileHashes) {
    const unknownHashFiles: string[] = []
    for (const [file, hash] of Object.entries(rawFileHashes)) {
      if (typeof hash === 'string') manifestFileHashes[file] = hash
      if (isNormalizedRepoSpecPath(file) && !manifestFileSet.has(file)) unknownHashFiles.push(file)
    }
    if (unknownHashFiles.length > 0) {
      unknownHashFiles.sort()
      safeSelectionIssues.push(`manifest.fileHashes references file(s) not listed in manifest.files: ${unknownHashFiles.slice(0, 5).join(', ')}${unknownHashFiles.length > 5 ? `; ${unknownHashFiles.length} total` : ''}`)
    }
  }

  // Validate the selection record with the shared strict parser. Absent selection is
  // legacy-compatible only for schemaVersion=1; every schemaVersion=2 manifest must
  // carry a valid selection record consistent with manifest.files.
  const parsedSelection = parseSelectionRecord(manifest.selection, rawManifestFiles)
  const selectionRecord: SelectionRecord | null = parsedSelection.selection
  const selectionIssues: SelectionValidationIssue[] = parsedSelection.issues
  let selectionScopeIssue: string | null = null
  if (manifestSchemaVersion === BROWSER_TEST_MANIFEST_SCHEMA_VERSION && !parsedSelection.present) {
    selectionScopeIssue = 'manifest schemaVersion=2 requires a selection record; missing scope cannot inherit legacy eligibility or be analyzed as a complete full run'
  } else if (parsedSelection.present && (parsedSelection.selection === null || parsedSelection.issues.length > 0)) {
    selectionScopeIssue = `manifest selection is malformed or inconsistent: ${parsedSelection.issues.map(issue => `${issue.field ?? 'selection'}: ${issue.message}`).slice(0, 4).join('; ') || 'invalid record'}`
  }
  if (selectionScopeIssue !== null) {
    safeSelectionIssues.push(selectionScopeIssue)
    manifestWarnings.push(selectionScopeIssue)
  }

  // Run-level cleanup attribution from manifest.cleanups.
  const shardCleanupFailures = new Map<number, Array<{ name: string; detail: string }>>()
  let failingBlockingCleanupCount = 0
  const runCleanupFailures: Array<{ name: string; detail: string }> = []
  const rawCleanups = Array.isArray(manifest.cleanups) ? manifest.cleanups : []
  for (const raw of rawCleanups) {
    const record = readObject(raw)
    if (!record) continue
    if (record.blocking === false || record.ok !== false) continue
    failingBlockingCleanupCount++
    const name = typeof record.name === 'string' ? record.name : 'unnamed-cleanup'
    const detail = typeof record.detail === 'string' ? truncateText(record.detail) : 'failed'
    const match = /^shard-(\d+):/.exec(name)
    if (match) {
      const index = Number(match[1])
      const list = shardCleanupFailures.get(index) ?? []
      list.push({ name, detail })
      shardCleanupFailures.set(index, list)
    } else {
      runCleanupFailures.push({ name, detail })
    }
  }
  const manifestCleanup = readObject(manifest.cleanup)
  if (manifestCleanup && manifestCleanup.ok === false && failingBlockingCleanupCount === 0) {
    const errors = Array.isArray(manifestCleanup.errors)
      ? manifestCleanup.errors.map(entry => typeof entry === 'string' ? truncateText(entry) : describeValue(entry))
      : []
    runCleanupFailures.push({
      name: 'manifest.cleanup',
      detail: errors.length > 0 ? errors.slice(0, 5).join('; ') : 'cleanup.ok=false',
    })
  }
  if (runCleanupFailures.length > 0) {
    for (const failure of runCleanupFailures) {
      addInfrastructure({
        scope: 'run',
        shardIndex: null,
        source: `manifest:cleanups:${failure.name}`,
        message: `run-level cleanup failure (${failure.name}): ${failure.detail}`,
      })
    }
  }

  const shards = manifest.shards as Array<Record<string, unknown>>
  const seenShardIndexes = new Set<number>()
  const duplicateShardIndexes = new Set<number>()
  const assignedOutsideManifest = new Set<string>()
  for (const shard of shards) {
    const indexRaw = shard.index
    const index = typeof indexRaw === 'number' && Number.isInteger(indexRaw) && indexRaw >= 0 && indexRaw <= MAX_SHARDS ? indexRaw : null
    if (index === null) {
      manifestWarnings.push(`shard has invalid index ${describeValue(indexRaw)}; its report path cannot be resolved safely`)
      safeSelectionIssues.push(`shard has invalid index ${describeValue(indexRaw)}`)
    } else if (seenShardIndexes.has(index)) {
      duplicateShardIndexes.add(index)
    } else {
      seenShardIndexes.add(index)
    }
    const assignedRaw = shard.files as string[]
    const assigned: string[] = []
    const duplicateAssignedEntries: string[] = []
    for (const file of assignedRaw) {
      if (isNormalizedRepoSpecPath(file)) {
        if (assigned.includes(file)) {
          if (!duplicateAssignedEntries.includes(file)) duplicateAssignedEntries.push(file)
        } else {
          assigned.push(file)
        }
        if (!manifestFileSet.has(file)) assignedOutsideManifest.add(file)
      } else {
        unsafePaths.push({ where: `manifest.shards[index=${describeValue(index)}].files`, value: file })
      }
    }
    if (duplicateAssignedEntries.length > 0) {
      manifestWarnings.push(`shard ${String(index ?? '?')} lists duplicate file assignment(s): ${duplicateAssignedEntries.join(', ')}; the file is executed once`)
    }
    assigned.sort()

    const diagnosticsRaw = readObject(shard.diagnostics)
    const diagnostics = readDiagnosticsLifecycle(diagnosticsRaw, `manifest.shards[index=${describeValue(index)}].diagnostics`, unsafePaths)

    const reportResolution = resolveReportPath(run.runDir, index, shard.reportFile)
    if (reportResolution.unsafeManifestPathIgnored) {
      manifestWarnings.push(reportResolution.detail ?? 'unsafe report path ignored')
    }
    let inspection: ReturnType<typeof inspectShardReport> | null = null
    let reportOversized = false
    if (reportResolution.path !== null && existsSync(reportResolution.path) && safeIsFile(reportResolution.path)) {
      if (reportSizeOk(reportResolution.path)) {
        try { inspection = inspectShardReport(reportResolution.path, assigned) } catch (error) {
          manifestWarnings.push(`unable to inspect shard report ${reportResolution.path}: ${truncateText((error as Error).message)}`)
          inspection = null
        }
      } else {
        reportOversized = true
      }
    }

    const corruptReasons: string[] = []
    if (!reportResolution.path) corruptReasons.push('report path unavailable')
    else if (reportResolution.unsafeManifestPathIgnored && reportResolution.source === 'canonical') {
      // fallback canonical report may still be valid; note warning only
    }
    if (reportResolution.path && !inspection) {
      corruptReasons.push(reportOversized ? 'report exceeds safe size limit' : 'report missing or unreadable')
      if (!existsSync(reportResolution.path)) corruptReasons.push(`missing report file: ${reportResolution.path}`)
    }
    if (inspection) {
      if (!inspection.readable) corruptReasons.push('report is not readable')
      if (inspection.truncated) corruptReasons.push('report is truncated or incomplete (run_complete missing/not complete or final line malformed)')
      if (inspection.malformedLines > 0) corruptReasons.push(`report has ${inspection.malformedLines} malformed JSON line(s)`)
      if (inspection.structuralIssues.length > 0) {
        corruptReasons.push(`report structural issues: ${inspection.structuralIssues.slice(0, 5).join('; ')}`)
      }
      if (!inspection.runStartSeen) corruptReasons.push('report is missing run_start')
      if (!inspection.runCompleteSeen) corruptReasons.push('report is missing run_complete')
      if (inspection.runCompleteComplete !== true) corruptReasons.push('report run_complete.complete is not true')
    }
    if (diagnostics) {
      if (diagnostics.reportReadable === false) corruptReasons.push('diagnostics reportReadable=false')
      if (diagnostics.reportTruncated === true) corruptReasons.push('diagnostics reportTruncated=true')
      if (diagnostics.malformedLines !== null && diagnostics.malformedLines > 0) corruptReasons.push(`diagnostics reported ${diagnostics.malformedLines} malformed line(s)`)
      if (diagnostics.runStartSeen === false) corruptReasons.push('diagnostics runStartSeen=false')
      if (diagnostics.runCompleteSeen === false) corruptReasons.push('diagnostics runCompleteSeen=false')
      if (diagnostics.runCompleteComplete === false) corruptReasons.push('diagnostics runCompleteComplete=false')
    }
    const trustworthy = corruptReasons.length === 0
    const shardSkipTodo: SkipTodoObservation[] = []
    const shardInfrastructure: InfrastructureFailure[] = []
    const shardSelectedBefore = new Set<string>()
    const selectAllAssigned = (category: ReasonCategory, source: string, message: string, uncertain?: UncertainShard) => {
      for (const file of assigned) {
        addFileReason(file, category, source, message)
        shardSelectedBefore.add(file)
      }
      if (uncertain) uncertainShards.push(uncertain)
    }
    const selectFile = (file: string, category: ReasonCategory, source: string, message: string) => {
      if (assigned.includes(file)) {
        addFileReason(file, category, source, message)
        shardSelectedBefore.add(file)
        return
      }
      if (isNormalizedRepoSpecPath(file)) {
        unexpectedReportFiles.add(file)
        // Attribution to an unassigned file is unreliable: conservatively select the shard's assigned files.
        const mismatch = `${message} (report attributes failure to unassigned file ${file}; conservatively selecting shard-assigned files)`
        for (const assignedFile of assigned) {
          addFileReason(assignedFile, 'unattributed_failure', `${source}:attribution-mismatch`, mismatch)
          shardSelectedBefore.add(assignedFile)
        }
        uncertainShards.push({ index, assignedFiles: [...assigned], reason: mismatch })
      } else {
        unsafePaths.push({ where: `${source}:file`, value: file })
      }
    }
    const addShardSkipTodo = (file: string | null, kind: 'case' | 'suite' | 'file', name: string, outcome: string, message: string) => {
      const entry: SkipTodoObservation = { file, kind, name, outcome, message }
      addSkipTodo(entry)
      shardSkipTodo.push(entry)
    }

    if (!trustworthy) {
      const message = `shard ${String(index ?? '?')} report is missing, truncated, or corrupt: ${corruptReasons.slice(0, 4).join('; ')}`
      const uncertain: UncertainShard = { index, assignedFiles: [...assigned], reason: message }
      selectAllAssigned('corrupt_report', `report:shard-${String(index ?? '?')}`, message, uncertain)
      // Still record any parsed skip/todo outcomes for explanation (without trusting them for selection).
      if (inspection) {
        for (const issue of inspection.issues) {
          if (issue.outcome !== 'skip' && issue.outcome !== 'todo') continue
          const fileValid = issue.file === null || isNormalizedRepoSpecPath(issue.file)
          if (!fileValid) { unsafePaths.push({ where: 'report:issue', value: issue.file ?? '' }); continue }
          addShardSkipTodo(issue.file, issue.kind, issue.name, issue.outcome, issue.message)
        }
      }
    } else if (inspection) {
      for (const issue of inspection.issues) {
        if (issue.outcome === 'skip' || issue.outcome === 'todo') {
          if (issue.file === null) {
            addShardSkipTodo(null, issue.kind, issue.name, issue.outcome, issue.message)
          } else if (isNormalizedRepoSpecPath(issue.file)) {
            addShardSkipTodo(issue.file, issue.kind, issue.name, issue.outcome, issue.message)
          } else {
            unsafePaths.push({ where: 'report:issue.file', value: issue.file })
          }
          continue
        }
        if (issue.file === null) {
          if (issue.outcome === 'fail' || issue.outcome === 'timeout' || issue.outcome === 'cancelled') {
            const message = `${issue.message} (no file attributed; conservatively selecting the shard)`
            const uncertain: UncertainShard = { index, assignedFiles: [...assigned], reason: message }
            selectAllAssigned(
              issue.outcome === 'timeout' ? 'timeout' : issue.outcome === 'cancelled' ? 'cancelled' : 'unattributed_failure',
              `report:issue:${issue.kind}`,
              message,
              uncertain,
            )
          }
          continue
        }
        if (!isNormalizedRepoSpecPath(issue.file)) {
          unsafePaths.push({ where: `report:issue:${issue.kind}`, value: issue.file })
          continue
        }
        const category: ReasonCategory = issue.kind === 'case'
          ? (issue.outcome === 'fail' ? 'assertion_failure' : issue.outcome === 'timeout' ? 'timeout' : 'cancelled')
          : issue.kind === 'suite'
            ? (issue.outcome === 'fail' ? 'suite_failure' : issue.outcome === 'timeout' ? 'timeout' : 'cancelled')
            : (issue.outcome === 'fail' ? 'file_failure' : issue.outcome === 'timeout' ? 'timeout' : 'cancelled')
        selectFile(issue.file, category, `report:${issue.kind}`, issue.message)
      }

      // Lifecycle facts from events (inspection) and manifest diagnostics.
      const selectList = (list: string[] | null, category: ReasonCategory, source: string, label: string) => {
        if (!list) return
        for (const file of list) {
          if (!isNormalizedRepoSpecPath(file)) {
            unsafePaths.push({ where: source, value: typeof file === 'string' ? file : describeValue(file) })
            continue
          }
          selectFile(file, category, source, `${label}: ${file}`)
        }
      }
      selectList(inspection.assignedNotStartedFiles, 'not_started', 'report:lifecycle', 'assigned but not started')
      selectList(inspection.startedNotCompletedFiles, 'incomplete', 'report:lifecycle', 'started but not completed')
      selectList(inspection.completedNotSummarizedFiles, 'missing_summary', 'report:lifecycle', 'completed without file_summary')
      const inspectionState = readStateLists(inspection.runCompleteState)
      const applyState = (state: ReturnType<typeof readStateLists>, source: string) => {
        if (!state) return
        selectList(state.filesMissingComplete, 'incomplete', source, 'file missing file_complete')
        selectList(state.filesMissingSummary, 'missing_summary', source, 'file missing file_summary')
        selectList(state.filesCompleteWithoutSummary, 'missing_summary', source, 'file complete without file_summary')
        selectList(state.filesTimedOut, 'timeout', source, 'file timed out')
        selectList(state.filesCancelled, 'cancelled', source, 'file cancelled')
        for (const failed of state.filesFailed) {
          if (!isNormalizedRepoSpecPath(failed.file)) {
            unsafePaths.push({ where: `${source}.filesFailed`, value: failed.file })
            continue
          }
          const category = classifyCrashKind(failed.classificationKind)
          const detail = [
            `outcome=${failed.outcome}`,
            `exitCode=${failed.exitCode ?? 'null'}`,
            `signal=${failed.signal ?? 'null'}`,
            failed.classificationKind ? `classification=${failed.classificationKind}` : null,
          ].filter(Boolean).join(', ')
          selectFile(failed.file, category, source, `file failed (${detail})`)
        }
      }
      applyState(inspectionState, 'report:run_complete.state')
      if (diagnostics) {
        selectList(diagnostics.assignedNotStartedFiles, 'not_started', 'manifest:diagnostics', 'assigned but not started')
        selectList(diagnostics.startedNotCompletedFiles, 'incomplete', 'manifest:diagnostics', 'started but not completed')
        selectList(diagnostics.completedNotSummarizedFiles, 'missing_summary', 'manifest:diagnostics', 'completed without file_summary')
        selectList(diagnostics.filesMissingComplete, 'incomplete', 'manifest:diagnostics', 'file missing file_complete')
        selectList(diagnostics.filesMissingSummary, 'missing_summary', 'manifest:diagnostics', 'file missing file_summary')
        selectList(diagnostics.filesCompleteWithoutSummary, 'missing_summary', 'manifest:diagnostics', 'file complete without file_summary')
        selectList(diagnostics.filesTimedOut, 'timeout', 'manifest:diagnostics', 'file timed out')
        selectList(diagnostics.filesCancelled, 'cancelled', 'manifest:diagnostics', 'file cancelled')
        for (const failed of diagnostics.filesFailed) {
          if (!isNormalizedRepoSpecPath(failed.file)) continue
          const category = classifyCrashKind(failed.classificationKind)
          selectFile(failed.file, category, 'manifest:diagnostics', `file failed (outcome=${failed.outcome}, exitCode=${failed.exitCode ?? 'null'}, signal=${failed.signal ?? 'null'}${failed.classificationKind ? `, classification=${failed.classificationKind}` : ''})`)
        }
        applyState(diagnostics.state, 'manifest:diagnostics:runCompleteState')
        // Derive lifecycle gaps from diagnostics file sets when the event-derived inspection lacks them.
        if (diagnostics.startedFiles) {
          for (const file of assigned) {
            if (!diagnostics.startedFiles.includes(file)) {
              selectFile(file, 'not_started', 'manifest:diagnostics', `assigned but not started (diagnostics.startedFiles): ${file}`)
            }
          }
        }
        if (diagnostics.completedFiles) {
          for (const file of assigned) {
            if (diagnostics.startedFiles && diagnostics.startedFiles.includes(file) && !diagnostics.completedFiles.includes(file)) {
              selectFile(file, 'incomplete', 'manifest:diagnostics', `started but not completed (diagnostics.completedFiles): ${file}`)
            }
          }
        }
        if (diagnostics.summarizedFiles) {
          for (const file of assigned) {
            if (diagnostics.completedFiles && diagnostics.completedFiles.includes(file) && !diagnostics.summarizedFiles.includes(file)) {
              selectFile(file, 'missing_summary', 'manifest:diagnostics', `completed without file_summary (diagnostics.summarizedFiles): ${file}`)
            }
          }
        }
        if (diagnostics.cleanup.ok === false || diagnostics.cleanup.errors.length > 0) {
          const message = `shard ${String(index ?? '?')} cleanup failed: ${diagnostics.cleanup.errors.slice(0, 3).join('; ') || 'cleanup.ok=false'}`
          shardInfrastructure.push({ scope: 'shard', shardIndex: index, source: 'manifest:diagnostics.cleanup', message })
          addInfrastructure(shardInfrastructure[shardInfrastructure.length - 1])
          selectAllAssigned('cleanup_failure', 'manifest:diagnostics.cleanup', message)
        }
        if (diagnostics.resourceCleanup && (diagnostics.resourceCleanup.errors.length > 0 || diagnostics.resourceCleanup.skipped.length > 0)) {
          const message = `shard ${String(index ?? '?')} resource cleanup failed: ${[...diagnostics.resourceCleanup.errors, ...diagnostics.resourceCleanup.skipped].slice(0, 3).join('; ')}`
          const failure: InfrastructureFailure = { scope: 'shard', shardIndex: index, source: 'manifest:diagnostics.resourceCleanup', message }
          shardInfrastructure.push(failure)
          addInfrastructure(failure)
          selectAllAssigned('cleanup_failure', 'manifest:diagnostics.resourceCleanup', message)
        }
      }
    }

    // Shard-level process state, aborts, cleanup failures, and unattributed exits.
    const shardStatus = typeof shard.status === 'string' ? shard.status : 'unknown'
    const shardExitCode = typeof shard.exitCode === 'number' && Number.isFinite(shard.exitCode) ? shard.exitCode : null
    const shardSignal = typeof shard.signal === 'string' && shard.signal.length > 0 ? shard.signal : null
    const shardCleanupRecord = readObject(shard.cleanup)
    const shardCleanupOkRaw = shard.cleanupOk
    const shardCleanupFailed = shardCleanupOkRaw === false
      || (shardCleanupRecord !== null && shardCleanupRecord.ok === false)
      || (Array.isArray(shardCleanupRecord?.errors) && (shardCleanupRecord.errors as unknown[]).length > 0)
    if (shardCleanupFailed) {
      const errors = Array.isArray(shardCleanupRecord?.errors)
        ? (shardCleanupRecord.errors as unknown[]).slice(0, 3).map(entry => typeof entry === 'string' ? truncateText(entry) : describeValue(entry))
        : []
      const message = `shard ${String(index ?? '?')} cleanup failed${errors.length > 0 ? `: ${errors.join('; ')}` : ''}`
      const failure: InfrastructureFailure = { scope: 'shard', shardIndex: index, source: 'manifest:shard.cleanup', message }
      shardInfrastructure.push(failure)
      addInfrastructure(failure)
      selectAllAssigned('cleanup_failure', 'manifest:shard.cleanup', message)
    }
    if (index !== null && shardCleanupFailures.has(index)) {
      for (const failureRecord of shardCleanupFailures.get(index)!) {
        const message = `shard ${index} cleanup record failed (${failureRecord.name}): ${failureRecord.detail}`
        const failure: InfrastructureFailure = { scope: 'shard', shardIndex: index, source: `manifest:cleanups:${failureRecord.name}`, message }
        shardInfrastructure.push(failure)
        addInfrastructure(failure)
        selectAllAssigned('cleanup_failure', `manifest:cleanups:${failureRecord.name}`, message)
      }
    }

    const shardAborted = shardStatus === 'cancelled' || shardStatus === 'timed-out' || shardStatus === 'error'
      || shardSignal !== null
    if (shardAborted) {
      const message = `shard ${String(index ?? '?')} aborted (status=${shardStatus}, exitCode=${shardExitCode ?? 'null'}${shardSignal ? `, signal=${shardSignal}` : ''}); conservatively selecting assigned files`
      const uncertain: UncertainShard = { index, assignedFiles: [...assigned], reason: message }
      selectAllAssigned('shard_abort', 'manifest:shard', message, uncertain)
    } else if (shardStatus !== 'passed' || (shardExitCode !== null && shardExitCode !== 0)) {
      // Non-zero/failed shard exit: if the report is trustworthy and already attributes the failure
      // (or skip/todo only), keep the attribution; otherwise the exit is unattributed and we select safely.
      const shardReasonCount = [...shardSelectedBefore].length
      const hasAttribution = shardReasonCount > 0 || shardSkipTodo.length > 0
      if (!hasAttribution) {
        const message = `shard ${String(index ?? '?')} exited with status=${shardStatus}, exitCode=${shardExitCode ?? 'null'}; failure could not be attributed to specific files (conservatively selecting assigned files)`
        const uncertain: UncertainShard = { index, assignedFiles: [...assigned], reason: message }
        selectAllAssigned('unattributed_failure', 'manifest:shard', message, uncertain)
      }
    }

    shardSummaries.push({
      index,
      assignedFiles: assigned,
      reportFile: reportResolution.path,
      reportSource: reportResolution.source,
      unsafeReportPathIgnored: reportResolution.unsafeManifestPathIgnored,
      reportReadable: inspection?.readable ?? false,
      reportTruncated: inspection ? inspection.truncated : true,
      reportTrustworthy: trustworthy,
      reportDetail: corruptReasons.length > 0 ? corruptReasons.slice(0, 6).join('; ') : null,
      status: shardStatus,
      exitCode: shardExitCode,
      signal: shardSignal,
      selectedFiles: [...shardSelectedBefore].sort(),
      skipTodo: shardSkipTodo,
      infrastructure: shardInfrastructure,
      corruptReasons,
    })
  }

  if (duplicateShardIndexes.size > 0) {
    safeSelectionIssues.push(`manifest contains duplicate shard index(es): ${[...duplicateShardIndexes].sort((a, b) => a - b).join(', ')}`)
  }

  // Manifest files not assigned to any shard, and duplicate assignments across shards.
  const assignmentsByFile = new Map<string, number[]>()
  for (const shard of shards) {
    const index = typeof shard.index === 'number' && Number.isInteger(shard.index) ? shard.index : -1
    for (const file of shard.files as string[]) {
      if (!isNormalizedRepoSpecPath(file)) continue
      const list = assignmentsByFile.get(file) ?? []
      if (!list.includes(index)) list.push(index)
      assignmentsByFile.set(file, list)
    }
  }
  const duplicateAssignments: Array<{ file: string; shards: number[] }> = []
  for (const [file, indexes] of [...assignmentsByFile.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (indexes.length > 1) {
      duplicateAssignments.push({ file, shards: [...indexes].sort((a, b) => a - b) })
      addFileReason(file, 'duplicate_assignment', 'manifest:shards', `file is assigned to multiple shards (${indexes.join(', ')}); rerunning it once`)
    }
  }
  for (const file of [...manifestFileSet].sort()) {
    if (!assignmentsByFile.has(file)) {
      addFileReason(file, 'unassigned', 'manifest:files', `manifest file is not assigned to any shard; selecting it conservatively`)
    }
  }

  // Run-level state.
  const allAssigned = [...new Set([...assignmentsByFile.keys()])].sort()
  const selectAllRunFiles = (category: ReasonCategory, source: string, message: string) => {
    for (const file of allAssigned) addFileReason(file, category, source, message)
  }
  if (manifest.interruptedBy !== null && manifest.interruptedBy !== undefined) {
    const message = `run was interrupted (interruptedBy=${describeValue(manifest.interruptedBy)}); conservatively selecting all assigned files`
    selectAllRunFiles('shard_abort', 'manifest:interruptedBy', message)
    uncertainShards.push({ index: null, assignedFiles: allAssigned, reason: message })
  }
  if (manifest.complete !== true) {
    const message = 'original run manifest is incomplete (complete!==true); conservatively selecting all assigned files'
    selectAllRunFiles('run_incomplete', 'manifest:complete', message)
    uncertainShards.push({ index: null, assignedFiles: allAssigned, reason: message })
  }
  if (runCleanupFailures.length > 0) {
    for (const failure of runCleanupFailures) {
      selectAllRunFiles('cleanup_failure', `manifest:cleanups:${failure.name}`, `run-level cleanup failure (${failure.name}): ${failure.detail}`)
    }
  }

  const originalErrors = Array.isArray(manifest.errors)
    ? manifest.errors.filter((entry): entry is string => typeof entry === 'string').map(entry => truncateText(entry, 300))
    : []
  const verifyRecord = readObject(manifest.verify)
  const verifyFailed = verifyRecord !== null && verifyRecord.passed === false
  if (verifyFailed) {
    manifestWarnings.push(`original independent verification failed: ${truncateText(String(verifyRecord.error ?? 'verify.passed=false'))}`)
  }

  // Safety: unsafe/malformed paths in manifest/selection/report/diagnostics.
  if (unsafePaths.length > 0) {
    const uniqueUnsafe: UnsafePathEntry[] = []
    const seenUnsafe = new Set<string>()
    for (const entry of unsafePaths) {
      const key = `${entry.where}\0${entry.value}`
      if (seenUnsafe.has(key)) continue
      seenUnsafe.add(key)
      uniqueUnsafe.push(entry)
    }
    unsafePaths.length = 0
    unsafePaths.push(...uniqueUnsafe)
    safeSelectionIssues.push(`manifest or report contains unsafe/malformed file path(s): ${uniqueUnsafe.slice(0, 5).map(entry => `${entry.where}=${describeValue(entry.value)}`).join('; ')}${uniqueUnsafe.length > 5 ? `; ${uniqueUnsafe.length} total` : ''}`)
  }
  if (assignedOutsideManifest.size > 0) {
    const unknownAssigned = [...assignedOutsideManifest].sort()
    safeSelectionIssues.push(`manifest shards assign file(s) not listed in manifest.files: ${unknownAssigned.slice(0, 5).join(', ')}${unknownAssigned.length > 5 ? `; ${unknownAssigned.length} total` : ''}`)
  }

  // Determine selected files (discovery-ordered) and check for missing/renamed files.
  const selectedFromAnalysis = [...reasons.keys()].sort()
  const discoveredSet = new Set(discoveredFiles)
  const missingSelectedFiles = selectedFromAnalysis.filter(file => !discoveredSet.has(file))
  if (missingSelectedFiles.length > 0) {
    safeSelectionIssues.push(`selected file(s) are missing from current discovery: ${missingSelectedFiles.join(', ')}`)
  }
  const selectedFiles = discoveredFiles.filter(file => reasons.has(file))

  // Report missing/renamed original files (infrastructure informational; selected missing refuses safe selection).
  const originalManifestFiles = [...manifestFileSet].sort()
  const missingOriginalFiles = originalManifestFiles.filter(file => !discoveredSet.has(file))
  const currentHashes = new Map<string, string[]>()
  for (const file of discoveredFiles) {
    try {
      const hash = sha256File(join(root, file)).sha256
      const list = currentHashes.get(hash) ?? []
      list.push(file)
      currentHashes.set(hash, list)
    } catch {}
  }
  const renamedCandidates: Array<{ from: string; to: string; sha256: string; selected: boolean }> = []
  const missingSelectedSet = new Set(missingSelectedFiles)
  for (const from of missingOriginalFiles) {
    const originalHash = manifestFileHashes[from]
    if (!originalHash) continue
    for (const to of (currentHashes.get(originalHash) ?? []).sort()) {
      renamedCandidates.push({ from, to, sha256: originalHash, selected: missingSelectedSet.has(from) })
    }
  }
  renamedCandidates.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0))

  // Final run-level failure reconciliation.
  const originalFailed = manifest.status !== 'passed' || manifest.exitCode !== 0
  if (originalFailed) {
    const selectedAfterShards = reasons.size
    if (selectedAfterShards === 0 && skipTodo.length === 0) {
      const errorSummary = originalErrors.length > 0 ? `; manifest errors: ${originalErrors.slice(0, 3).join(' | ')}` : ''
      const message = `original run failed (status=${manifest.status}, exitCode=${manifest.exitCode}) without attributable file failures${errorSummary}; conservatively selecting all assigned files`
      selectAllRunFiles('unattributed_failure', 'manifest:run', message)
      uncertainShards.push({ index: null, assignedFiles: allAssigned, reason: message })
    } else if (selectedAfterShards === 0 && skipTodo.length > 0) {
      // Skip/TODO outcomes cause strict formal runs to fail, but rerunning a skipped/todo file
      // does not reproduce a failure; keep them explained separately.
      manifestWarnings.push('original run did not pass, but the only non-pass outcomes are skip/TODO cases (explained separately; not selected for rerun)')
    } else if (verifyFailed && selectedAfterShards > 0) {
      manifestWarnings.push('original independent verification failed alongside selected file failures; rerun remains diagnostic')
    }
  } else if (verifyFailed || manifestWarnings.some(warning => warning.startsWith('original independent verification failed'))) {
    const message = 'original run recorded verification failure with no failed file attribution; conservatively selecting all assigned files'
    selectAllRunFiles('unattributed_failure', 'manifest:verify', message)
    uncertainShards.push({ index: null, assignedFiles: allAssigned, reason: message })
  }

  // Compare inputs using the selected files (or all manifest files if none selected? only selected matters).
  const inputComparison = compareInputs(root, manifest, selectedFiles, manifestFileHashes)

  // Re-sort reasons deterministically.
  const reasonsRecord: Record<string, FileReason[]> = {}
  for (const file of [...reasons.keys()].sort()) {
    const list = [...reasons.get(file)!.values()].sort((a, b) => {
      const ka = `${a.category}\0${a.source}\0${a.message}`
      const kb = `${b.category}\0${b.source}\0${b.message}`
      return ka < kb ? -1 : ka > kb ? 1 : 0
    })
    reasonsRecord[file] = list
  }
  skipTodo.sort((a, b) => {
    const ka = `${a.file ?? ''}\0${a.kind}\0${a.name}\0${a.outcome}`
    const kb = `${b.file ?? ''}\0${b.kind}\0${b.name}\0${b.outcome}`
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
  infrastructureFailures.sort((a, b) => {
    const ka = `${a.scope}\0${a.shardIndex ?? ''}\0${a.source}\0${a.message}`
    const kb = `${b.scope}\0${b.shardIndex ?? ''}\0${b.source}\0${b.message}`
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })

  const safe = safeSelectionIssues.length === 0
  const rerunNeeded = safe && selectedFiles.length > 0
  const noRerunNeeded = safe && selectedFiles.length === 0
  const selectionRecordSummary = selectionRecord
    ? { source: selectionRecord.source, fullSuite: selectionRecord.fullSuite, selectedFiles: selectionRecord.selectedFiles.length, sourceRunId: selectionRecord.sourceRunId }
    : null
  if (parsedSelection.present && parsedSelection.selection === null) {
    manifestWarnings.push('original manifest selection record could not be validated; safe selection is refused')
  }
  const selectionSource = selectionRecordSummary?.source
    ?? (parsedSelection.present
      ? 'invalid'
      : manifestSchemaVersion === BROWSER_TEST_MANIFEST_SCHEMA_VERSION ? 'missing' : null)

  const plan: Omit<RerunPlan, 'runnerInvocation' | 'execution'> = {
    schemaVersion: 1,
    kind: 'octoday-browser-rerun-plan',
    generator: 'scripts/rerun-browser-failures.ts',
    source: {
      runId: run.runId,
      runDir: run.runDir,
      manifestPath: run.manifestPath,
      manifestSha256: run.manifestSha256,
      root,
      originalRoot: typeof manifest.root === 'string' ? manifest.root : null,
      status: manifest.status as string,
      exitCode: manifest.exitCode as number,
      complete: manifest.complete as boolean,
      mode: typeof manifest.mode === 'string' ? manifest.mode : null,
      selectionSource,
      files: [...rawManifestFiles],
      shardCount: shards.length,
    },
    selection: {
      safe,
      safeSelectionIssues,
      selectedFiles,
      reasons: reasonsRecord,
      discoveredFiles: [...discoveredFiles],
      missingSelectedFiles,
      missingOriginalFiles,
      renamedCandidates,
      unsafePaths: [...unsafePaths],
      duplicateAssignments,
      unexpectedReportFiles: [...unexpectedReportFiles].sort(),
    },
    skipTodo,
    infrastructureFailures,
    uncertainShards,
    shards: shardSummaries,
    inputComparison,
    manifestWarnings,
    originalErrors,
    rerunNeeded,
    noRerunNeeded,
  }
  return { plan, selectedSet: new Set(selectedFiles) }
}

// ---------------------------------------------------------------------------
// Runner invocation (verified argument arrays only, never shell strings)
// ---------------------------------------------------------------------------

function generateRerunRunId(now: Date = new Date(), randomHex: string = randomBytes(4).toString('hex')): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'z').toLowerCase()
  return `rerun-${stamp}-${randomHex}`
}

function validateOutDir(outDir: string, runDir: string): string {
  const outCanonical = canonicalFilesystemPath(outDir)
  if (outCanonical === runDir || isPathInside(runDir, outCanonical)) {
    throw new RerunError(`--out must not be the original run directory or inside it: ${outDir}`, EXIT_USAGE)
  }
  if (isPathInside(outCanonical, runDir)) {
    throw new RerunError(`--out must not contain the original run directory: ${outDir}`, EXIT_USAGE)
  }
  return outDir
}

function checkOutDirAvailable(outDir: string, runDir: string): void {
  if (isPathInside(runDir, canonicalFilesystemPath(outDir))) {
    throw new RerunError(`--out must not be inside the original run directory: ${outDir}`, EXIT_USAGE)
  }
  if (existsSync(outDir)) {
    let stat
    try { stat = statSync(outDir) } catch (error) {
      throw new RerunError(`Unable to stat --out directory: ${(error as Error).message}`, EXIT_USAGE)
    }
    if (!stat.isDirectory()) throw new RerunError(`--out exists and is not a directory: ${outDir}`, EXIT_USAGE)
    const entries = readdirSyncSafe(outDir)
    if (entries.length > 0) {
      throw new RerunError(`--out directory is not empty; refusing to mix rerun artifacts: ${outDir}`, EXIT_USAGE)
    }
  }
}

function readdirSyncSafe(dir: string): string[] {
  try { return readdirSync(dir) } catch { return [] }
}

function buildRunnerArgs(input: {
  root: string
  selectedFiles: string[]
  originalRunId: string
  outDir: string
  newRunId: string
}): string[] {
  const runnerScript = join(input.root, 'scripts', 'browser-tests.ts')
  return [
    runnerScript,
    '--mode', 'serial',
    ...input.selectedFiles.flatMap(file => ['--file', file]),
    '--selection-origin', 'rerun',
    '--source-run', input.originalRunId,
    '--out', input.outDir,
    '--run-id', input.newRunId,
  ]
}

function formatPlanText(plan: RerunPlan): string {
  const lines: string[] = []
  lines.push(`[rerun] Source run: ${plan.source.runId} (${plan.source.runDir})`)
  lines.push(`[rerun] Original: status=${plan.source.status} exitCode=${plan.source.exitCode} complete=${plan.source.complete} mode=${plan.source.mode ?? 'unknown'} files=${plan.source.files.length} shards=${plan.source.shardCount}`)
  lines.push(`[rerun] Current root: ${plan.source.root}${plan.source.originalRoot && !sameRootPath(plan.source.originalRoot, plan.source.root) ? ` (original manifest root: ${plan.source.originalRoot})` : ''}`)
  lines.push(`[rerun] Safe selection: ${plan.selection.safe ? 'yes' : 'no'}`)
  if (!plan.selection.safe) {
    for (const issue of plan.selection.safeSelectionIssues) lines.push(`  ! ${issue}`)
  }
  if (plan.selection.safe) {
    lines.push(`[rerun] Selected files (${plan.selection.selectedFiles.length}):`)
    if (plan.selection.selectedFiles.length === 0) lines.push('  (none)')
    for (const file of plan.selection.selectedFiles) {
      lines.push(`  - ${file}`)
      for (const reason of plan.selection.reasons[file] ?? []) {
        lines.push(`      [${reason.category}] ${reason.message} (${reason.source})`)
      }
    }
  } else if (Object.keys(plan.selection.reasons).length > 0) {
    lines.push(`[rerun] Analyzed failure targets (${Object.keys(plan.selection.reasons).length}):`)
    for (const file of Object.keys(plan.selection.reasons).sort()) {
      lines.push(`  - ${file}`)
      for (const reason of plan.selection.reasons[file]) {
        lines.push(`      [${reason.category}] ${reason.message} (${reason.source})`)
      }
    }
  }
  lines.push(`[rerun] Skip/TODO outcomes (${plan.skipTodo.length}; reported separately${plan.selection.safe && plan.selection.selectedFiles.length === 0 ? ', not rerun targets' : ''}):`)
  if (plan.skipTodo.length === 0) lines.push('  (none)')
  for (const entry of plan.skipTodo.slice(0, 40)) {
    lines.push(`  - ${entry.file ?? '(unknown file)'} :: ${entry.name} — ${entry.outcome}: ${entry.message}`)
  }
  if (plan.skipTodo.length > 40) lines.push(`  - ... (${plan.skipTodo.length} items total)`)
  lines.push(`[rerun] Infrastructure failures (${plan.infrastructureFailures.length}):`)
  if (plan.infrastructureFailures.length === 0) lines.push('  (none)')
  for (const failure of plan.infrastructureFailures) {
    lines.push(`  - [${failure.scope}${failure.shardIndex !== null ? ` ${failure.shardIndex}` : ''}] ${failure.message} (${failure.source})`)
  }
  lines.push(`[rerun] Uncertain shards (${plan.uncertainShards.length}):`)
  if (plan.uncertainShards.length === 0) lines.push('  (none)')
  for (const uncertain of plan.uncertainShards) {
    lines.push(`  - [shard ${uncertain.index ?? '?'}] ${uncertain.reason} (${uncertain.assignedFiles.length} assigned file(s))`)
  }
  const changeCount = plan.inputComparison.changes.length
  lines.push(`[rerun] Input comparison: ${changeCount === 0 ? 'no detected input changes' : `${changeCount} input change(s) detected`}; ${plan.inputComparison.fullyVerified ? 'all compared identity fields verified equal' : 'not fully verified'}; rerun is diagnostic and never implies same-input equivalence`)
  for (const change of plan.inputComparison.changes) {
    lines.push(`  - ${change.field}: ${change.original ?? 'null'} -> ${change.current ?? 'null'}${change.detail ? ` (${change.detail})` : ''}`)
  }
  for (const item of plan.inputComparison.unverified) {
    lines.push(`  ~ unverified: ${item}`)
  }
  const missingSelected = plan.selection.missingSelectedFiles
  const renamed = plan.selection.renamedCandidates
  if (missingSelected.length > 0 || renamed.length > 0 || plan.selection.missingOriginalFiles.length > 0) {
    lines.push('[rerun] Missing/renamed files:')
    if (missingSelected.length > 0) lines.push(`  ! selected files missing from current discovery: ${missingSelected.join(', ')}`)
    for (const entry of renamed) {
      lines.push(`  - ${entry.selected ? 'selected ' : ''}renamed candidate: ${entry.from} -> ${entry.to} (sha256=${entry.sha256})`)
    }
    const otherMissing = plan.selection.missingOriginalFiles.filter(file => !missingSelected.includes(file))
    if (otherMissing.length > 0) lines.push(`  - original manifest files missing from current discovery (not selected): ${otherMissing.join(', ')}`)
  }
  if (plan.originalErrors.length > 0) {
    lines.push(`[rerun] Original manifest errors (${plan.originalErrors.length}):`)
    for (const error of plan.originalErrors.slice(0, 5)) lines.push(`  - ${error}`)
  }
  if (!plan.selection.safe) {
    lines.push('[rerun] Safe selection refused; no suite launched.')
  } else if (plan.noRerunNeeded) {
    lines.push(plan.skipTodo.length > 0
      ? `[rerun] No rerun needed: no failed/uncertain files were selected; only skip/TODO outcomes were recorded (${plan.skipTodo.length}, explained separately). Suite not launched.`
      : '[rerun] No rerun needed: no failures, incomplete files, uncertain shards, or infrastructure failures were found. Suite not launched.')
  }
  const invocation = plan.runnerInvocation
  if (invocation) {
    if (invocation.invocation === 'dry-run') {
      lines.push(`[rerun] Dry run: runner not invoked. Planned command (cwd=${invocation.cwd}):`)
      lines.push(`  ${[process.execPath, ...invocation.command].map(part => /\s/.test(part) ? JSON.stringify(part) : part).join(' ')}`)
      lines.push(`[rerun] Planned runId=${invocation.runId} outDir=${invocation.outDir} sourceRunId=${invocation.sourceRunId}`)
    } else if (invocation.invocation === 'executed' && plan.execution) {
      lines.push(`[rerun] Invoked runner: exitCode=${plan.execution.exitCode ?? 'null'} runId=${plan.execution.runId} outDir=${plan.execution.outDir}`)
      lines.push(`[rerun] New run manifest: ${plan.execution.manifestPath} status=${plan.execution.newRunManifestStatus ?? 'unknown'} selectionSource=${plan.execution.newRunSelectionSource ?? 'unknown'} sourceRunId=${plan.execution.newRunSourceRunId ?? 'unknown'}`)
      lines.push('[rerun] The new run is a non-formal partial rerun linked to the original; the original run artifacts and verdict are unchanged.')
    }
  }
  return lines.join('\n')
}

function buildPlanForOutput(input: {
  options: RerunCliOptions
  root: string
  analysis: AnalysisResult
  newRunId: string
  outDir: string
}): RerunPlan {
  const { analysis, root, newRunId, outDir, options } = input
  const selectedFiles = analysis.plan.selection.selectedFiles
  const plan: RerunPlan = {
    ...analysis.plan,
    runnerInvocation: null,
    execution: null,
  }
  if (analysis.plan.selection.safe && selectedFiles.length > 0) {
    const runnerArgs = buildRunnerArgs({
      root,
      selectedFiles,
      originalRunId: analysis.plan.source.runId,
      outDir,
      newRunId,
    })
    plan.runnerInvocation = {
      command: runnerArgs,
      cwd: root,
      runId: newRunId,
      outDir,
      sourceRunId: analysis.plan.source.runId,
      invocation: options.dryRun ? 'dry-run' : 'executed',
    }
  }
  return plan
}

async function runMain(options: RerunCliOptions): Promise<{ exitCode: number; plan: RerunPlan | null; error: string | null }> {
  const rootInput = options.root !== null ? resolve(process.cwd(), options.root) : defaultRoot
  let rootStat
  try { rootStat = statSync(rootInput) } catch {
    return { exitCode: EXIT_USAGE, plan: null, error: `Repository root not found: ${rootInput}` }
  }
  if (!rootStat.isDirectory()) return { exitCode: EXIT_USAGE, plan: null, error: `Repository root is not a directory: ${rootInput}` }
  const root = canonicalFilesystemPath(rootInput)

  let run: LoadedRun
  try {
    run = loadRun(options.run!)
  } catch (error) {
    if (error instanceof RerunError) return { exitCode: error.exitCode, plan: null, error: error.message }
    throw error
  }

  let discoveredFiles: string[]
  try {
    discoveredFiles = discoverBrowserTestFiles(root)
  } catch (error) {
    return { exitCode: EXIT_USAGE, plan: null, error: `Cannot discover current browser tests: ${(error as Error).message}` }
  }

  const analysis = analyzeRun({ run, root, discoveredFiles })

  const newRunId = generateRerunRunId()
  const requestedOutDir = options.out !== null ? resolve(process.cwd(), options.out) : join(tmpdir(), 'octoday-browser-tests', newRunId)
  let defaultOutDir: string
  try {
    defaultOutDir = validateOutDir(requestedOutDir, run.runDir)
  } catch (error) {
    if (error instanceof RerunError) return { exitCode: error.exitCode, plan: null, error: error.message }
    throw error
  }
  const plan = buildPlanForOutput({ options, root, analysis, newRunId, outDir: defaultOutDir })

  if (!plan.selection.safe) {
    return { exitCode: EXIT_UNSAFE_SELECTION, plan, error: null }
  }
  if (plan.noRerunNeeded || plan.runnerInvocation === null) {
    return { exitCode: EXIT_OK, plan, error: null }
  }
  if (options.dryRun) {
    return { exitCode: EXIT_OK, plan, error: null }
  }

  // Real rerun execution.
  try {
    checkOutDirAvailable(defaultOutDir, run.runDir)
  } catch (error) {
    if (error instanceof RerunError) return { exitCode: error.exitCode, plan, error: error.message }
    throw error
  }
  const runnerScript = join(root, 'scripts', 'browser-tests.ts')
  if (!existsSync(runnerScript) || !safeIsFile(runnerScript)) {
    return { exitCode: EXIT_USAGE, plan, error: `Runner script not found: ${runnerScript}` }
  }
  const runnerArgs = plan.runnerInvocation.command
  const result = spawnSync(process.execPath, runnerArgs, {
    cwd: root,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (!options.json) {
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  } else {
    if (result.stdout) process.stderr.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  }
  const exitCode = result.error ? EXIT_USAGE : (typeof result.status === 'number' ? result.status : EXIT_TEST_FAILURE)
  const newManifestPath = join(defaultOutDir, 'manifest.json')
  let newRunManifestStatus: string | null = null
  let newRunManifestExitCode: number | null = null
  let newRunSelectionSource: string | null = null
  let newRunSourceRunId: string | null = null
  if (existsSync(newManifestPath)) {
    const newManifest = readJsonFile(newManifestPath)
    if (newManifest) {
      newRunManifestStatus = typeof newManifest.status === 'string' ? newManifest.status : null
      newRunManifestExitCode = typeof newManifest.exitCode === 'number' ? newManifest.exitCode : null
      const selection = readObject(newManifest.selection)
      newRunSelectionSource = selection && typeof selection.source === 'string' ? selection.source : null
      newRunSourceRunId = selection && typeof selection.sourceRunId === 'string' ? selection.sourceRunId : null
    }
  }
  let rerunRecordPath: string | null = null
  if (existsSync(join(defaultOutDir, 'manifest.json'))) {
    rerunRecordPath = join(defaultOutDir, 'rerun.json')
    try {
      writeFileSync(rerunRecordPath, `${JSON.stringify({
        kind: 'octoday-browser-rerun-record',
        sourceRunId: run.runId,
        sourceRunDir: run.runDir,
        sourceManifestSha256: run.manifestSha256,
        newRunId,
        selectedFiles: plan.selection.selectedFiles,
        selectionReasons: plan.selection.reasons,
        skipTodo: plan.skipTodo,
        infrastructureFailures: plan.infrastructureFailures,
        uncertainShards: plan.uncertainShards,
        inputComparison: plan.inputComparison,
        runnerExitCode: exitCode,
      }, null, 2)}\n`, 'utf8')
    } catch { rerunRecordPath = null }
  }
  plan.execution = {
    invoked: true,
    exitCode,
    runId: newRunId,
    outDir: defaultOutDir,
    manifestPath: newManifestPath,
    newRunManifestStatus,
    newRunManifestExitCode,
    newRunSelectionSource,
    newRunSourceRunId,
    rerunRecordPath,
    error: result.error ? result.error.message : null,
  }
  return { exitCode, plan, error: result.error ? `Unable to launch runner: ${result.error.message}` : null }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let options: RerunCliOptions
  try {
    options = parseRerunCli(argv)
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`)
      console.error('Run with --help for usage')
      return EXIT_USAGE
    }
    throw error
  }
  if (options.help) {
    process.stdout.write(`${rerunHelpText()}\n`)
    return EXIT_OK
  }
  try {
    const outcome = await runMain(options)
    if (outcome.error) console.error(`Error: ${outcome.error}`)
    if (outcome.plan) {
      if (options.json) process.stdout.write(`${JSON.stringify(outcome.plan, null, 2)}\n`)
      else process.stdout.write(`${formatPlanText(outcome.plan)}\n`)
    }
    return outcome.exitCode
  } catch (error) {
    console.error(`[rerun] unhandled error: ${error instanceof Error ? error.message : String(error)}`)
    return EXIT_USAGE
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && canonicalFilesystemPath(resolve(process.argv[1])) === canonicalFilesystemPath(scriptPath)
if (invokedDirectly) {
  main().then(code => {
    process.exitCode = code
  }).catch(error => {
    console.error(`[rerun] unhandled exception: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exitCode = EXIT_USAGE
  })
}
