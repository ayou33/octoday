/**
 * Prepares a minimal, sanitized CI smoke artifact from a browser-test run
 * directory. This script never creates or runs tests; it only copies an
 * allowlisted subset of structured evidence with bounded reads and exclusive
 * writes. Raw stdout/stderr logs, shard logs, profiles, temporary directories,
 * environment dumps, and user data are never copied.
 *
 * Exit codes:
 *   0  complete artifact prepared (the recorded test run itself may have failed)
 *   1  artifact prepared or partially prepared, but evidence is missing/corrupt/incomplete
 *   2  usage error, unsafe path, or artifact directory conflict (nothing written to artifact dir)
 */
import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readSync, readdirSync,
  realpathSync, writeSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  BROWSER_TEST_MANIFEST_SCHEMA_VERSION,
  BROWSER_TEST_REPORT_SCHEMA_VERSION,
  isAcceptanceQualification,
  parseSelectionRecord,
  redactSensitiveText,
  resolveAcceptanceQualification,
} from './browser-test-report-shared.ts'

export const SMOKE_ARTIFACT_SCHEMA_VERSION = 1
export const SMOKE_ARTIFACT_KIND = 'octoday-smoke-artifact-summary'
export const SMOKE_ARTIFACT_MARKER_FILENAME = '.smoke-artifact-ready.json'
export const SMOKE_ARTIFACT_MARKER_SCHEMA_VERSION = 1
export const SMOKE_ARTIFACT_MARKER_KIND = 'octoday-smoke-artifact-ready'
export const SMOKE_ARTIFACT_PREPARATION_STATUS = 'safe'

export const SMOKE_ARTIFACT_LIMITS = {
  manifestBytes: 4 * 1024 * 1024,
  reportBytes: 16 * 1024 * 1024,
  totalReportBytes: 48 * 1024 * 1024,
  reportFiles: 16,
  reportLineChars: 1024 * 1024,
  verifyLogBytes: 256 * 1024,
  markerBytes: 64 * 1024,
  summaryBytes: 4 * 1024 * 1024,
  artifactFiles: 21,
  artifactEntries: 32,
  artifactTotalBytes: 64 * 1024 * 1024,
  outputBytes: 4 * 1024 * 1024,
  errorCount: 200,
  failureCount: 100,
  githubRunIdChars: 64,
  commitChars: 64,
  tokenChars: 128,
  runIdChars: 256,
  statusChars: 64,
} as const

export class SmokeArtifactError extends Error {
  exitCode: number
  code: string

  constructor(message: string, code = 'usage', exitCode = 2) {
    super(message)
    this.name = 'SmokeArtifactError'
    this.code = code
    this.exitCode = exitCode
  }
}

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = { [key: string]: JsonValue }

export interface PrepareArtifactArgs {
  runDir: string
  artifactDir: string
  githubRunId: string
  githubRunAttempt: number
  commit: string
  event: string
  runner: string
  githubSummary: string | null
  githubOutput: string | null
  cwd: string
}

export interface ArtifactWriteResult {
  exitCode: number
  artifactStatus: 'complete' | 'incomplete'
  summary: JsonObject
  errors: string[]
  artifactPath: string
  artifactReady: boolean
}

interface WalkRoots {
  anchor: string
  target: string
}

interface StringSanitizer {
  sanitize: (value: string, keyName?: string, parentKeyName?: string) => string
}

const ALLOWED_MANIFEST_KEYS = new Set([
  'schemaVersion', 'kind', 'runId', 'root', 'productDigest', 'mode', 'status', 'exitCode', 'complete',
  'selection', 'startedAt', 'finishedAt', 'wallMs', 'durationMs', 'concurrency', 'shardCount', 'strategy',
  'maxParallel', 'serialGroups', 'serialGroupsSource', 'files', 'fileHashes', 'fileSizes', 'fileSetSha256',
  'durationsSource', 'unknownDurationFiles', 'fileDurations', 'acceptance', 'durations', 'environment',
  'shards', 'verify', 'cleanups', 'cleanup', 'interruptedBy', 'errors', 'counts', 'digests',
])

const ALLOWED_SHARD_KEYS = new Set([
  'index', 'total', 'files', 'plannedLoadMs', 'status', 'exitCode', 'signal', 'durationMs', 'startedAt',
  'finishedAt', 'reportFile', 'durationsFile', 'stdoutFile', 'stderrFile', 'notificationLogFile',
  'command', 'cleanupOk', 'cleanup', 'error', 'diagnostics',
])

const ALLOWED_ENVIRONMENT_KEYS = new Set([
  'capturedAt', 'node', 'sourceInputs', 'nodeRuntime', 'platform', 'arch', 'pnpm', 'playwrightCore',
  'productDigest', 'depsHash', 'commit', 'browser', 'browserVersion', 'os', 'package', 'dist', 'git',
])

const ALLOWED_DIAGNOSTIC_KEYS = new Set([
  'reportReadable', 'reportTruncated', 'malformedLines', 'runStartSeen', 'runCompleteSeen',
  'runCompleteComplete', 'runCompleteSuccess', 'runCompleteState', 'startedFiles', 'completedFiles',
  'summarizedFiles', 'assignedNotStartedFiles', 'startedNotCompletedFiles', 'completedNotSummarizedFiles',
  'filesMissingComplete', 'filesMissingSummary', 'filesCompleteWithoutSummary', 'lastEventType',
  'lastEventFile', 'exitCode', 'signal', 'stderrBytes', 'stderrTail', 'stderrTruncated',
  'resourceRegistryDir', 'resourceCleanup', 'cleanup',
])

const OMITTED_RAW_LOG_KEYS = new Set(['stderrTail', 'stdoutTail', 'logTail'])

const SENSITIVE_KEY_PATTERN = /(?:^|[_-])(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|apikey|authorization|proxy[_-]?authorization|cookie|set-cookie|x-collab-identity|x-api-key|private[_-]?key|credential|credentials?)(?:$|[_-])/i
const SENSITIVE_KEY_SUFFIX = /(?:token|secret|password|passwd|apikey|authorization|cookie)$/i

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_KEY_SUFFIX.test(key)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | undefined {
  const code = isRecord(error) ? error.code : undefined
  return typeof code === 'string' ? code : undefined
}

function isUnsafeInputCode(code: string | undefined): boolean {
  return code === 'path_link' || code === 'path_escape' || code === 'path_hardlink'
    || code === 'path_type' || code === 'path_unavailable'
    || code === 'input_invalid' || code === 'input_unavailable' || code === 'usage'
}

function canonicalKey(value: string): string {
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function pathInside(parent: string, child: string): boolean {
  const rel = relative(canonicalKey(parent), canonicalKey(child))
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function pathSameOrInside(parent: string, child: string): boolean {
  const left = canonicalKey(parent)
  const right = canonicalKey(child)
  return left === right || pathInside(left, right)
}

function realPathOrResolved(value: string): string {
  try {
    return realpathSync.native(value)
  } catch {
    return resolve(value)
  }
}

function resolveWalkRoots(absolute: string, cwd: string): WalkRoots {
  const candidates: string[] = []
  const addCandidate = (value: string | undefined | null) => {
    if (typeof value === 'string' && value.length > 0 && isAbsolute(value)) candidates.push(resolve(value))
  }
  addCandidate(tmpdir())
  addCandidate(cwd)
  addCandidate(homedir())
  addCandidate(process.env.GITHUB_WORKSPACE)
  addCandidate(process.env.RUNNER_TEMP)
  let best: WalkRoots | null = null
  let bestLength = -1
  for (const candidate of candidates) {
    if (!pathSameOrInside(candidate, absolute)) continue
    const ancestorReal = realPathOrResolved(candidate)
    const rel = relative(resolve(candidate), resolve(absolute))
    const mapped = rel.length === 0 ? ancestorReal : join(ancestorReal, rel)
    if (canonicalKey(mapped).length > bestLength) {
      bestLength = canonicalKey(mapped).length
      best = { anchor: ancestorReal, target: mapped }
    }
  }
  if (best !== null) return best
  const root = parsePath(resolve(absolute)).root || resolve(absolute)
  const rootReal = realPathOrResolved(root)
  const rel = relative(root, resolve(absolute))
  return {
    anchor: rootReal,
    target: rel.length === 0 ? rootReal : join(rootReal, rel),
  }
}

function relativeComponents(anchor: string, target: string): string[] {
  const rel = relative(canonicalKey(anchor), canonicalKey(target))
  if (rel.length === 0) return []
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new SmokeArtifactError(`path escapes its validation anchor: ${target}`, 'path_escape')
  }
  return rel.split(/[\\/]+/).filter(part => part.length > 0)
}

interface InspectedPath {
  anchor: string
  target: string
  exists: boolean
  missingIndex: number
  info: ReturnType<typeof lstatSync> | null
}

/**
 * Walks every existing component from a trusted anchor without following
 * symbolic links or junctions. Any link (including a Windows junction reported
 * as a symbolic link by lstat), non-directory ancestor, or realpath escape is
 * rejected.
 */
function inspectNoLinks(absolute: string, cwd: string, options: {
  label: string
  allowMissing: boolean
  expect: 'dir' | 'file' | 'any'
}): InspectedPath {
  const { anchor, target } = resolveWalkRoots(absolute, cwd)
  const parts = relativeComponents(anchor, target)
  let current = anchor
  let missingIndex = -1
  let info: ReturnType<typeof lstatSync> | null = null
  if (parts.length === 0) {
    try {
      info = lstatSync(current)
    } catch (error) {
      throw new SmokeArtifactError(`${options.label} is unavailable: ${errorMessage(error)}`, 'path_unavailable')
    }
    if (info.isSymbolicLink()) throw new SmokeArtifactError(`${options.label} is a symbolic link or junction`, 'path_link')
    if (options.expect === 'dir' && !info.isDirectory()) {
      throw new SmokeArtifactError(`${options.label} is not a directory`, 'path_type')
    }
    if (options.expect === 'file' && !info.isFile()) {
      throw new SmokeArtifactError(`${options.label} is not a regular file`, 'path_type')
    }
    return { anchor, target, exists: true, missingIndex, info }
  }
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index])
    const last = index === parts.length - 1
    let entryInfo: ReturnType<typeof lstatSync>
    try {
      entryInfo = lstatSync(current)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOENT') {
        if (!last && !options.allowMissing) {
          throw new SmokeArtifactError(`${options.label} parent directory does not exist: ${parts.slice(0, index).join('/') || '.'}`, 'path_missing')
        }
        if (!options.allowMissing) {
          throw new SmokeArtifactError(`${options.label} does not exist`, 'path_missing')
        }
        missingIndex = index
        return { anchor, target, exists: false, missingIndex, info: null }
      }
      if (code === 'ENOTDIR') {
        throw new SmokeArtifactError(`${options.label} parent path is not a directory`, 'path_type')
      }
      throw new SmokeArtifactError(`unable to inspect ${options.label}: ${errorMessage(error)}`, 'path_unavailable')
    }
    if (entryInfo.isSymbolicLink()) {
      throw new SmokeArtifactError(
        last ? `${options.label} is a symbolic link or junction` : `${options.label} contains a symbolic link or junction component`,
        'path_link',
      )
    }
    if (!last && !entryInfo.isDirectory()) {
      throw new SmokeArtifactError(`${options.label} parent path is not a directory`, 'path_type')
    }
    if (last) {
      if (options.expect === 'dir' && !entryInfo.isDirectory()) {
        throw new SmokeArtifactError(`${options.label} is not a directory`, 'path_type')
      }
      if (options.expect === 'file' && !entryInfo.isFile()) {
        throw new SmokeArtifactError(`${options.label} is not a regular file`, 'path_type')
      }
      info = entryInfo
    }
    let real: string
    try {
      real = realpathSync.native(current)
    } catch (error) {
      throw new SmokeArtifactError(`unable to resolve ${options.label}: ${errorMessage(error)}`, 'path_unavailable')
    }
    if (!pathSameOrInside(anchor, real)) {
      throw new SmokeArtifactError(`${options.label} resolves outside its expected directory`, 'path_escape')
    }
  }
  return { anchor, target, exists: true, missingIndex, info }
}

function windowsReservedName(name: string): boolean {
  const stem = name.split('.')[0]?.replace(/[ .]+$/, '').toUpperCase() ?? ''
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)
}

function validatePathString(raw: string, label: string): void {
  if (typeof raw !== 'string' || raw.length === 0) throw new SmokeArtifactError(`${label} must be a non-empty path`, 'usage')
  if (raw.includes('\0')) throw new SmokeArtifactError(`${label} contains a NUL byte`, 'usage')
  if (raw.trim().length === 0) throw new SmokeArtifactError(`${label} must not be blank`, 'usage')
  if (process.platform === 'win32') {
    const base = basename(resolve(raw))
    if (!base || base === '.' || base === '..') throw new SmokeArtifactError(`${label} must name a directory or file`, 'usage')
    if (/[. ]$/.test(base)) throw new SmokeArtifactError(`${label} must not end with a dot or space on Windows`, 'usage')
    if (windowsReservedName(base)) throw new SmokeArtifactError(`${label} uses a reserved Windows name`, 'usage')
    if (/[<>:"|?*\u0000-\u001f]/.test(base)) throw new SmokeArtifactError(`${label} contains invalid Windows characters`, 'usage')
  } else if (/[\u0000-\u001f]/.test(raw)) {
    throw new SmokeArtifactError(`${label} contains control characters`, 'usage')
  }
}

function validateDirectoryNotRoot(raw: string, label: string): string {
  const absolute = resolve(raw)
  const root = parsePath(absolute).root
  if (absolute === root || dirname(absolute) === absolute) {
    throw new SmokeArtifactError(`${label} must not target a filesystem root`, 'path_escape')
  }
  return absolute
}

function validateRunDirectory(raw: string, cwd: string): { rawResolved: string; real: string } {
  validatePathString(raw, '--run')
  const absolute = validateDirectoryNotRoot(resolve(cwd, raw), '--run')
  const inspected = inspectNoLinks(absolute, cwd, { label: 'run directory', allowMissing: false, expect: 'dir' })
  let real: string
  try {
    real = realpathSync.native(inspected.target)
  } catch (error) {
    throw new SmokeArtifactError(`unable to resolve run directory: ${errorMessage(error)}`, 'path_unavailable')
  }
  return { rawResolved: absolute, real }
}

interface PreparedArtifactDir {
  rawResolved: string
  real: string
}

function prepareFreshArtifactDirectory(raw: string, cwd: string, run: { rawResolved: string; real: string } | null): PreparedArtifactDir {
  validatePathString(raw, '--artifact')
  if (!isAbsolute(raw)) {
    throw new SmokeArtifactError('--artifact must be an absolute path', 'usage')
  }
  if (hasTraversalSegment(raw)) {
    throw new SmokeArtifactError('--artifact must not contain traversal segments', 'path_escape')
  }
  const absolute = validateDirectoryNotRoot(resolve(raw), '--artifact')
  const absoluteKey = canonicalKey(absolute)
  if (collectWorkspaceRoots(cwd).some(root => absoluteKey === root || pathInside(root, absoluteKey))) {
    throw new SmokeArtifactError('artifact directory must not be inside the repository workspace', 'artifact_in_workspace')
  }
  if (!isInsideAnyRoot(collectTempRoots(), absolute)) {
    throw new SmokeArtifactError('artifact directory must be under the OS temp directory or RUNNER_TEMP', 'artifact_not_temp')
  }
  // Reject nesting inside the run directory before creating anything. Compare
  // both lexical and resolved paths so relative spellings and aliases cannot
  // slip an artifact directory inside the run directory.
  if (run !== null) {
    if (
      pathSameOrInside(run.rawResolved, absolute)
      || pathSameOrInside(absolute, run.rawResolved)
      || pathSameOrInside(run.real, resolveWalkRoots(absolute, cwd).target)
      || pathSameOrInside(resolveWalkRoots(absolute, cwd).target, run.real)
    ) {
      throw new SmokeArtifactError('artifact directory must not be the run directory or nested inside it', 'artifact_inside_run')
    }
  }
  const inspected = inspectNoLinks(absolute, cwd, { label: 'artifact directory', allowMissing: true, expect: 'dir' })
  let createdAny = false
  if (!inspected.exists) {
    const parts = relativeComponents(inspected.anchor, inspected.target)
    let current = inspected.anchor
    for (let index = 0; index < inspected.missingIndex; index++) current = join(current, parts[index])
    for (let index = inspected.missingIndex; index < parts.length; index++) {
      current = join(current, parts[index])
      let existing: ReturnType<typeof lstatSync> | null = null
      try {
        existing = lstatSync(current)
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          throw new SmokeArtifactError(`unable to inspect artifact directory: ${errorMessage(error)}`, 'path_unavailable')
        }
      }
      if (existing !== null) {
        // A concurrent creator appeared for a component we expected to create
        // exclusively. Never adopt its contents.
        if (existing.isSymbolicLink()) throw new SmokeArtifactError('artifact path contains a symbolic link or junction component', 'path_link')
        if (!existing.isDirectory()) throw new SmokeArtifactError('artifact path component is not a directory', 'path_type')
        if (index === parts.length - 1) {
          throw new SmokeArtifactError('artifact directory was created concurrently; refusing to reuse it', 'artifact_conflict')
        }
        continue
      }
      try {
        mkdirSync(current)
        createdAny = true
      } catch (error) {
        const code = errorCode(error)
        if (code === 'EEXIST') {
          throw new SmokeArtifactError('artifact directory was created concurrently; refusing to reuse it', 'artifact_conflict')
        }
        throw new SmokeArtifactError(`unable to create artifact directory: ${errorMessage(error)}`, 'artifact_create_failed')
      }
      const info = lstatSync(current)
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new SmokeArtifactError('artifact directory changed type during creation', 'path_type')
      }
      const real = realpathSync.native(current)
      if (!pathSameOrInside(inspected.anchor, real)) {
        throw new SmokeArtifactError('artifact directory resolves outside its parent', 'path_escape')
      }
    }
  } else {
    if (!inspected.info?.isDirectory()) throw new SmokeArtifactError('artifact path is not a directory', 'path_type')
    let entries: string[]
    try {
      entries = readdirSync(inspected.target)
    } catch (error) {
      throw new SmokeArtifactError(`unable to read artifact directory: ${errorMessage(error)}`, 'path_unavailable')
    }
    if (entries.length > 0) {
      throw new SmokeArtifactError('artifact directory is not empty; refusing to overwrite or mix artifacts', 'artifact_not_empty')
    }
  }
  let real: string
  try {
    real = realpathSync.native(inspected.target)
  } catch (error) {
    throw new SmokeArtifactError(`unable to resolve artifact directory: ${errorMessage(error)}`, 'path_unavailable')
  }
  if (!isInsideAnyRoot(collectTempRoots(), real)) {
    throw new SmokeArtifactError('artifact directory resolves outside the OS temp directory or RUNNER_TEMP', 'artifact_not_temp')
  }
  const realKey = canonicalKey(real)
  if (collectWorkspaceRoots(cwd).some(root => realKey === root || pathInside(root, realKey))) {
    throw new SmokeArtifactError('artifact directory resolves inside the repository workspace', 'artifact_in_workspace')
  }
  if (run !== null && (pathSameOrInside(run.real, real) || pathSameOrInside(real, run.real))) {
    throw new SmokeArtifactError('artifact directory must not be the run directory or nested inside it', 'artifact_inside_run')
  }
  // Verify the fresh directory contains nothing and never adopt existing files.
  let remaining: string[] = []
  try {
    remaining = readdirSync(real)
  } catch (error) {
    throw new SmokeArtifactError(`unable to verify artifact directory: ${errorMessage(error)}`, 'path_unavailable')
  }
  if (remaining.length > 0) {
    throw new SmokeArtifactError(createdAny ? 'artifact directory is no longer empty' : 'artifact directory is not empty', 'artifact_not_empty')
  }
  return { rawResolved: absolute, real }
}

interface ReadBoundedResult {
  relative: string
  bytes: number
  text: string
}

function normalizeRelativeSegments(raw: string, label: string): string[] {
  if (raw.includes('\0')) throw new SmokeArtifactError(`${label} contains a NUL byte`, 'path_invalid')
  const trimmed = raw.replace(/^\.?[\\/]+/, '')
  const parts = trimmed.split(/[\\/]+/).filter(part => part.length > 0 && part !== '.')
  if (parts.length === 0) throw new SmokeArtifactError(`${label} is empty`, 'path_invalid')
  if (parts.some(part => part === '..')) throw new SmokeArtifactError(`${label} escapes the run directory`, 'path_escape')
  if (isAbsolute(raw)) throw new SmokeArtifactError(`${label} must be relative`, 'path_invalid')
  return parts
}

function resolveRunRelativePath(run: { rawResolved: string; real: string }, rawPath: string, label: string): string[] {
  if (typeof rawPath !== 'string' || rawPath.length === 0) throw new SmokeArtifactError(`${label} must be a non-empty path`, 'path_invalid')
  if (rawPath.includes('\0')) throw new SmokeArtifactError(`${label} contains a NUL byte`, 'path_invalid')
  if (isAbsolute(rawPath)) {
    const resolvedRaw = resolve(rawPath)
    let rel: string | null = null
    if (pathInside(run.real, resolvedRaw)) rel = relative(run.real, resolvedRaw)
    else if (pathSameOrInside(run.rawResolved, resolvedRaw)) rel = relative(resolve(run.rawResolved), resolvedRaw)
    else if (isAbsolute(run.rawResolved) && pathInside(run.rawResolved, resolvedRaw)) rel = relative(canonicalKey(run.rawResolved), resolvedRaw)
    if (rel === null) throw new SmokeArtifactError(`${label} escapes the run directory`, 'path_escape')
    return normalizeRelativeSegments(rel, label)
  }
  return normalizeRelativeSegments(rawPath, label)
}

function readBoundedRegularFile(baseDir: string, relativeParts: string[], label: string, maxBytes: number): ReadBoundedResult {
  let current = baseDir
  let info: ReturnType<typeof lstatSync> | null = null
  for (let index = 0; index < relativeParts.length; index++) {
    current = join(current, relativeParts[index])
    const last = index === relativeParts.length - 1
    let entryInfo: ReturnType<typeof lstatSync>
    try {
      entryInfo = lstatSync(current)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOENT') throw new SmokeArtifactError(`${label} is missing`, 'input_missing')
      if (code === 'ENOTDIR') throw new SmokeArtifactError(`${label} parent is not a directory`, 'input_invalid')
      throw new SmokeArtifactError(`unable to inspect ${label}: ${errorMessage(error)}`, 'input_unavailable')
    }
    if (entryInfo.isSymbolicLink()) {
      throw new SmokeArtifactError(
        last ? `${label} is a symbolic link or junction` : `${label} path contains a symbolic link or junction component`,
        'path_link',
      )
    }
    if (!last && !entryInfo.isDirectory()) throw new SmokeArtifactError(`${label} parent is not a directory`, 'input_invalid')
    if (last) {
      if (!entryInfo.isFile()) throw new SmokeArtifactError(`${label} is not a regular file`, 'input_invalid')
      info = entryInfo
    }
    let real: string
    try {
      real = realpathSync.native(current)
    } catch (error) {
      throw new SmokeArtifactError(`unable to resolve ${label}: ${errorMessage(error)}`, 'input_unavailable')
    }
    if (!pathSameOrInside(baseDir, real)) throw new SmokeArtifactError(`${label} resolves outside the run directory`, 'path_escape')
  }
  if (info === null) throw new SmokeArtifactError(`${label} is not a regular file`, 'input_invalid')
  if (info.nlink > 1) throw new SmokeArtifactError(`${label} has unexpected hard links`, 'path_hardlink')
  if (info.size > maxBytes) {
    throw new SmokeArtifactError(`${label} exceeds the ${maxBytes}-byte size limit (${info.size} bytes)`, 'input_too_large')
  }
  let fd: number | null = null
  try {
    const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
    fd = openSync(current, constants.O_RDONLY | noFollow)
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw new SmokeArtifactError(`${label} is not a regular file`, 'input_invalid')
    if (stats.nlink > 1) throw new SmokeArtifactError(`${label} has unexpected hard links`, 'path_hardlink')
    if (stats.size > maxBytes) throw new SmokeArtifactError(`${label} exceeds the ${maxBytes}-byte size limit (${stats.size} bytes)`, 'input_too_large')
    const buffer = Buffer.alloc(stats.size)
    let offset = 0
    while (offset < stats.size) {
      const count = readSync(fd, buffer, offset, stats.size - offset, offset)
      if (count <= 0) break
      offset += count
    }
    return {
      relative: relativeParts.join('/'),
      bytes: offset,
      text: buffer.subarray(0, offset).toString('utf8'),
    }
  } catch (error) {
    if (error instanceof SmokeArtifactError) throw error
    throw new SmokeArtifactError(`unable to read ${label}: ${errorMessage(error)}`, 'input_unavailable')
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}

function readRunFile(run: { rawResolved: string; real: string }, rawPath: string, label: string, maxBytes: number): ReadBoundedResult {
  const parts = resolveRunRelativePath(run, rawPath, label)
  return readBoundedRegularFile(run.real, parts, label, maxBytes)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface PathRootToken {
  path: string
  token: string
}

const EMBEDDED_PATH_STOP_CHARS = new Set(['"', "'", '`', '<', '>', '|', ';', ':', ',', '(', ')', '[', ']', '{', '}', '?', '*'])
const POSIX_EMBEDDED_PATH_START = /^[A-Za-z0-9._~@+\-\p{L}\p{N}]/u
const EMBEDDED_PATH_PLACEHOLDER = /^<(?:workspace|run|artifact|temp|home|abs)>/
const APPLICATION_ROUTE_PATH = /^\/(?:api|mcp)(?:\/|$)/

function isEmbeddedPathWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n'
}

function isEmbeddedPathBoundary(text: string, index: number): boolean {
  if (index <= 0) return true
  const previous = text[index - 1]
  return !/[A-Za-z0-9._~%+@\\/>-]/.test(previous)
}

function isEmbeddedPlaceholderPath(value: string): boolean {
  return EMBEDDED_PATH_PLACEHOLDER.test(value)
}

function isEmbeddedApplicationRoute(value: string): boolean {
  return APPLICATION_ROUTE_PATH.test(value)
}

function looksLikeAbsolutePathValue(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0 || isEmbeddedPlaceholderPath(trimmed)) return false
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return true
  return trimmed.startsWith('/')
}

function scanEmbeddedPathTokenEnd(text: string, start: number, kind: 'posix' | 'windows'): number {
  let index = start
  while (index < text.length) {
    const ch = text[index]
    if (isEmbeddedPathWhitespace(ch) || EMBEDDED_PATH_STOP_CHARS.has(ch)) break
    if (kind === 'posix' && ch === '\\') break
    index++
  }
  return index
}

function pathBaseLooksLikeFile(token: string): boolean {
  const normalized = token.replace(/\\/g, '/')
  const lastSegment = normalized.slice(normalized.lastIndexOf('/') + 1)
  return /\.[A-Za-z0-9_-]{1,16}$/.test(lastSegment)
}

function extendEmbeddedPathTokenEnd(text: string, end: number, kind: 'posix' | 'windows', baseToken: string): number {
  let fileLike = pathBaseLooksLikeFile(baseToken)
  let confirmedEnd = end
  let scan = end
  let pendingWeak = 0
  for (let step = 0; step < 8; step++) {
    let nextStart = scan
    while (nextStart < text.length && (text[nextStart] === ' ' || text[nextStart] === '\t')) nextStart++
    if (nextStart === scan || nextStart >= text.length) break
    const first = text[nextStart]
    if (first === '/' || first === '\\' || first === '"' || first === "'" || first === '`' || EMBEDDED_PATH_STOP_CHARS.has(first)) break
    const nextEnd = scanEmbeddedPathTokenEnd(text, nextStart, kind)
    if (nextEnd <= nextStart) break
    const tokenText = text.slice(nextStart, nextEnd)
    if (tokenText.includes('=') || tokenText.includes('[') || tokenText.includes(']')) break
    const after = nextEnd < text.length ? text[nextEnd] : ''
    const atEnd = after === '' || after === '\r' || after === '\n'
    const punctuation = after === ',' || after === ';' || after === ')' || after === ']' || after === '}'
      || after === '.' || after === '"' || after === "'" || after === '`' || after === ':'
    const tokenHasExtension = /\.[A-Za-z0-9_-]{1,16}$/.test(tokenText)
    const strongPathContinuation = tokenText.includes('/') || tokenText.includes('\\') || tokenHasExtension
    if (strongPathContinuation) {
      confirmedEnd = nextEnd
      pendingWeak = 0
      if (tokenHasExtension) fileLike = true
      if (atEnd || punctuation) break
      scan = nextEnd
      continue
    }
    if (fileLike && pendingWeak === 0) break
    if (atEnd) {
      confirmedEnd = nextEnd
      break
    }
    if (punctuation) {
      if (!fileLike && pendingWeak <= 1) confirmedEnd = nextEnd
      break
    }
    pendingWeak++
    if (pendingWeak >= 4) break
    scan = nextEnd
  }
  return confirmedEnd
}

function scanUncSharePathEnd(text: string, bodyStart: number): number | null {
  const end = scanEmbeddedPathTokenEnd(text, bodyStart, 'windows')
  if (end <= bodyStart) return null
  const body = text.slice(bodyStart, end)
  if (!/^[^\\/]+[\\/][^\\/]+/.test(body)) return null
  return end
}

function scanUncPathEnd(text: string, start: number): number | null {
  const two = text.slice(start, start + 2)
  if (two !== '\\\\' && two !== '//') return null
  if (two === '\\\\' && (text.startsWith('\\\\?\\', start) || text.startsWith('\\\\.\\', start))) {
    const afterPrefix = start + 4
    const remainder = text.slice(afterPrefix)
    if (/^[A-Za-z]:[\\/]/.test(remainder)) {
      const driveEnd = scanEmbeddedPathTokenEnd(text, afterPrefix + 3, 'windows')
      return extendEmbeddedPathTokenEnd(text, driveEnd, 'windows', text.slice(start, driveEnd))
    }
    if (/^UNC\\/i.test(remainder)) {
      const shareEnd = scanUncSharePathEnd(text, afterPrefix + 4)
      if (shareEnd !== null) {
        return extendEmbeddedPathTokenEnd(text, shareEnd, 'windows', text.slice(start, shareEnd))
      }
    }
    const bodyEnd = scanEmbeddedPathTokenEnd(text, afterPrefix, 'windows')
    if (bodyEnd <= afterPrefix) return null
    return extendEmbeddedPathTokenEnd(text, bodyEnd, 'windows', text.slice(start, bodyEnd))
  }
  const shareEnd = scanUncSharePathEnd(text, start + 2)
  if (shareEnd === null) return null
  return extendEmbeddedPathTokenEnd(text, shareEnd, 'windows', text.slice(start, shareEnd))
}

function scanDrivePathEnd(text: string, index: number): number | null {
  if (!/[A-Za-z]/.test(text[index] ?? '')) return null
  if (text[index + 1] !== ':') return null
  const separator = text[index + 2]
  if (separator !== '\\' && separator !== '/') return null
  if (!isEmbeddedPathBoundary(text, index)) return null
  const end = scanEmbeddedPathTokenEnd(text, index + 3, 'windows')
  return extendEmbeddedPathTokenEnd(text, end, 'windows', text.slice(index, end))
}

function scanPosixPathEnd(text: string, index: number): number | null {
  if (text[index] !== '/') return null
  if (text[index + 1] === '/') return null
  if (!isEmbeddedPathBoundary(text, index)) return null
  if (!POSIX_EMBEDDED_PATH_START.test(text.slice(index + 1))) return null
  const end = scanEmbeddedPathTokenEnd(text, index + 1, 'posix')
  const matched = text.slice(index, end)
  const segments = matched.split('/').filter(part => part.length > 0)
  if (segments.length === 0) return null
  if (segments.length === 1 && segments[0].length < 2) return null
  if (isEmbeddedApplicationRoute(matched)) return null
  return extendEmbeddedPathTokenEnd(text, end, 'posix', matched)
}

/** Replaces embedded absolute filesystem paths in free text with `<abs>`. */
function sanitizeEmbeddedAbsolutePaths(input: string): string {
  let output = ''
  let index = 0
  while (index < input.length) {
    const ch = input[index]
    let end: number | null = null
    if (ch === '\\' && input[index + 1] === '\\') {
      end = scanUncPathEnd(input, index)
    } else if (ch === '/' && input[index + 1] === '/') {
      end = scanUncPathEnd(input, index)
    } else if (ch === '/') {
      end = scanPosixPathEnd(input, index)
    } else if (/[A-Za-z]/.test(ch) && input[index + 1] === ':') {
      end = scanDrivePathEnd(input, index)
    }
    if (end !== null && end > index) {
      output += '<abs>'
      index = end
      continue
    }
    output += ch
    index++
  }
  return output
}

function sanitizeCompactPathSegment(input: string): string {
  let result = input.replace(/(?<![A-Za-z0-9])(["'])([^"'\r\n]*)\1(?![A-Za-z0-9])/g, (match: string, quote: string, inner: string) => {
    const trimmed = inner.trim()
    if (trimmed.length > 0 && looksLikeAbsolutePathValue(trimmed) && !isEmbeddedApplicationRoute(trimmed)) {
      return `${quote}<abs>${quote}`
    }
    return `${quote}${sanitizeEmbeddedAbsolutePaths(inner)}${quote}`
  })
  result = result.replace(/\(([^()\r\n]*)\)/g, (match: string, inner: string) => {
    const trimmed = inner.trim()
    if (trimmed.length > 0 && looksLikeAbsolutePathValue(trimmed) && !isEmbeddedApplicationRoute(trimmed)) {
      const suffix = trimmed.match(/:\d+(?::\d+)?$/)?.[0] ?? ''
      return `(<abs>${suffix})`
    }
    return `(${sanitizeEmbeddedAbsolutePaths(inner)})`
  })
  return sanitizeEmbeddedAbsolutePaths(result)
}

function sanitizeEmbeddedPathsInText(input: string): string {
  const withoutFileUrls = input.replace(/\bfile:\/\/[^\s"'`<>]+/gi, '<abs>')
  const urlPattern = /\b(?:https?|wss?|ftp):\/\/[^\s"'`<>]+/gi
  let output = ''
  let last = 0
  for (const match of withoutFileUrls.matchAll(urlPattern)) {
    const index = match.index ?? 0
    output += sanitizeCompactPathSegment(withoutFileUrls.slice(last, index))
    output += match[0]
    last = index + match[0].length
  }
  output += sanitizeCompactPathSegment(withoutFileUrls.slice(last))
  return output
}

function buildStringSanitizer(rootTokens: PathRootToken[]): StringSanitizer {
  const deduped = new Map<string, PathRootToken>()
  for (const entry of rootTokens) {
    if (typeof entry.path !== 'string' || entry.path.length === 0) continue
    const absolute = resolve(entry.path)
    if (!isAbsolute(absolute)) continue
    const key = canonicalKey(absolute)
    if (!deduped.has(key)) deduped.set(key, { path: absolute, token: entry.token })
  }
  const prepared = [...deduped.values()].sort((left, right) => right.path.length - left.path.length).map(entry => {
    const normalized = entry.path.replace(/\\/g, '/')
    const leading = normalized.startsWith('//') ? '[\\\\/]{2}' : normalized.startsWith('/') ? '[\\\\/]' : ''
    const body = normalized.replace(/^\/+/, '')
    const bodyPattern = body.split('/').filter(part => part.length > 0).map(escapeRegExp).join('[\\\\/]+')
    const pattern = `${leading}${bodyPattern}`
    const flags = process.platform === 'win32' ? 'gi' : 'g'
    return {
      token: entry.token,
      regex: new RegExp(`${pattern}(?=$|[\\\\/\\s"'\`\\)\\],;:])`, flags),
    }
  })
  const pathFieldKeys = new Set([
    'root', 'fileAbs', 'reportFile', 'durationsFile', 'stdoutFile', 'stderrFile', 'notificationLogFile',
    'logFile', 'artifactPath', 'cwd', 'executablePath', 'browserPath', 'script',
  ])

  const sanitizeText = (input: string, keyName?: string, parentKeyName?: string): string => {
    let text = redactSensitiveText(input)
    let replacedRoot = false
    for (const entry of prepared) {
      const before = text
      text = text.replace(entry.regex, entry.token)
      if (text !== before) replacedRoot = true
    }
    if (replacedRoot) text = text.replace(/\\/g, '/')
    const isPathField = typeof keyName === 'string'
      && (pathFieldKeys.has(keyName) || (keyName === 'path' && (parentKeyName === 'baseline' || parentKeyName === 'error')))
    if (isPathField && looksLikeAbsolutePathValue(text)) {
      // Absolute paths outside known workspace/run/temp roots are omitted, including paths with spaces.
      return '<abs>'
    }
    return sanitizeEmbeddedPathsInText(text)
  }
  return { sanitize: sanitizeText }
}

function sanitizeJsonValue(value: unknown, sanitizer: StringSanitizer, keyName?: string, parentKeyName?: string): JsonValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return sanitizer.sanitize(value, keyName, parentKeyName)
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.map(entry => sanitizeJsonValue(entry, sanitizer, undefined, keyName))
  }
  if (isRecord(value)) {
    const out: JsonObject = {}
    for (const [key, entry] of Object.entries(value)) {
      if (isSensitiveKey(key)) {
        out[key] = '[REDACTED]'
        continue
      }
      if (OMITTED_RAW_LOG_KEYS.has(key)) {
        out[key] = '[OMITTED]'
        continue
      }
      out[key] = sanitizeJsonValue(entry, sanitizer, key, keyName)
    }
    return out
  }
  return sanitizer.sanitize(String(value), keyName, parentKeyName)
}

function filterObjectKeys(value: Record<string, unknown>, allowed: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (allowed.has(key)) out[key] = value[key]
  }
  return out
}

function filterAllowlistedManifest(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_MANIFEST_KEYS.has(key)) continue
    if (key === 'shards' && Array.isArray(raw.shards)) {
      out.shards = raw.shards.map(entry => {
        if (!isRecord(entry)) return entry
        const shard = filterObjectKeys(entry, ALLOWED_SHARD_KEYS)
        if (isRecord(shard.diagnostics)) shard.diagnostics = filterObjectKeys(shard.diagnostics, ALLOWED_DIAGNOSTIC_KEYS)
        return shard
      })
    } else if (key === 'environment' && isRecord(raw.environment)) {
      const environment: Record<string, unknown> = {}
      for (const envKey of Object.keys(raw.environment)) {
        if (ALLOWED_ENVIRONMENT_KEYS.has(envKey) || isSensitiveKey(envKey)) {
          environment[envKey] = raw.environment[envKey]
        }
      }
      out.environment = environment
    } else {
      out[key] = raw[key]
    }
  }
  return out
}

function writeExclusiveFile(rootDir: string, relativePath: string, content: string): string {
  const parts = normalizeRelativeSegments(relativePath, 'artifact file path')
  let current = rootDir
  for (let index = 0; index < parts.length - 1; index++) {
    current = join(current, parts[index])
    let info: ReturnType<typeof lstatSync> | null = null
    try {
      info = lstatSync(current)
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new SmokeArtifactError(`unable to inspect artifact directory: ${errorMessage(error)}`, 'artifact_write_failed', 1)
    }
    if (info !== null) {
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new SmokeArtifactError(`artifact subdirectory is not a plain directory: ${parts[index]}`, 'artifact_write_failed', 1)
      }
    } else {
      try {
        mkdirSync(current)
      } catch (error) {
        throw new SmokeArtifactError(`unable to create artifact subdirectory: ${errorMessage(error)}`, 'artifact_write_failed', 1)
      }
      const created = lstatSync(current)
      if (created.isSymbolicLink() || !created.isDirectory()) {
        throw new SmokeArtifactError(`artifact subdirectory is not a plain directory: ${parts[index]}`, 'artifact_write_failed', 1)
      }
    }
  }
  const target = join(rootDir, ...parts)
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
  let fd: number | null = null
  try {
    fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o644)
    const data = Buffer.from(content, 'utf8')
    let offset = 0
    while (offset < data.length) {
      const written = writeSync(fd, data, offset, data.length - offset)
      if (written <= 0) throw new Error('write returned no progress')
      offset += written
    }
  } catch (error) {
    if (error instanceof SmokeArtifactError) throw error
    throw new SmokeArtifactError(`unable to write artifact file ${parts.join('/')}: ${errorMessage(error)}`, 'artifact_write_failed', 1)
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
  return parts.join('/')
}

function pushError(errors: string[], message: string): void {
  if (errors.length < SMOKE_ARTIFACT_LIMITS.errorCount) errors.push(message)
}

export function parsePrepareArgs(argv: string[], cwd = process.cwd()): PrepareArtifactArgs & { help: boolean } {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        run: { type: 'string' },
        artifact: { type: 'string' },
        'github-run-id': { type: 'string' },
        'github-run-attempt': { type: 'string' },
        commit: { type: 'string' },
        event: { type: 'string' },
        runner: { type: 'string' },
        'github-summary': { type: 'string' },
        'github-output': { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    })
  } catch (error) {
    throw new SmokeArtifactError(`invalid arguments: ${errorMessage(error)}`, 'usage')
  }
  const values = parsed.values
  if (values.help === true) {
    return {
      runDir: '', artifactDir: '', githubRunId: '', githubRunAttempt: 0, commit: '', event: '', runner: '',
      githubSummary: null, githubOutput: null, cwd, help: true,
    }
  }
  const required = ['run', 'artifact', 'github-run-id', 'github-run-attempt', 'commit', 'event', 'runner'] as const
  for (const key of required) {
    const value = values[key]
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new SmokeArtifactError(`missing required option --${key}`, 'usage')
    }
  }
  const runRaw = values.run as string
  const artifactRaw = values.artifact as string
  const githubRunId = (values['github-run-id'] as string).trim()
  const attemptRaw = (values['github-run-attempt'] as string).trim()
  const commit = (values.commit as string).trim()
  const event = (values.event as string).trim()
  const runner = (values.runner as string).trim()
  const githubSummaryRaw = values['github-summary']
  const githubOutputRaw = values['github-output']
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(githubRunId)) {
    throw new SmokeArtifactError('--github-run-id must be a 1-64 character identifier using letters, digits, dot, underscore, or hyphen', 'usage')
  }
  if (!/^\d{1,6}$/.test(attemptRaw)) {
    throw new SmokeArtifactError('--github-run-attempt must be a positive integer', 'usage')
  }
  const githubRunAttempt = Number(attemptRaw)
  if (!Number.isSafeInteger(githubRunAttempt) || githubRunAttempt < 1) {
    throw new SmokeArtifactError('--github-run-attempt must be a positive integer', 'usage')
  }
  if (!/^[0-9a-fA-F]{7,64}$/.test(commit)) {
    throw new SmokeArtifactError('--commit must be a 7-64 character hexadecimal commit SHA', 'usage')
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(event)) {
    throw new SmokeArtifactError('--event must be a 1-64 character identifier', 'usage')
  }
  if (runner.length > SMOKE_ARTIFACT_LIMITS.tokenChars || /[\u0000-\u001f\u007f]/.test(runner)) {
    throw new SmokeArtifactError('--runner must be a bounded printable string', 'usage')
  }
  if (githubSummaryRaw !== undefined) {
    if (typeof githubSummaryRaw !== 'string' || githubSummaryRaw.trim().length === 0) {
      throw new SmokeArtifactError('--github-summary requires a non-empty file path', 'usage')
    }
  }
  if (githubOutputRaw !== undefined) {
    if (typeof githubOutputRaw !== 'string' || githubOutputRaw.trim().length === 0) {
      throw new SmokeArtifactError('--github-output requires a non-empty file path', 'usage')
    }
  }
  return {
    runDir: runRaw,
    artifactDir: artifactRaw,
    githubRunId,
    githubRunAttempt,
    commit,
    event,
    runner,
    githubSummary: typeof githubSummaryRaw === 'string' ? githubSummaryRaw : null,
    githubOutput: typeof githubOutputRaw === 'string' ? githubOutputRaw : null,
    cwd,
    help: false,
  }
}

interface ReportFailureEvidence {
  kind: string
  file?: string
  name?: string
  outcome?: string
  durationMs?: number | null
  error?: JsonValue
  exitCode?: number | null
  signal?: string | null
}

interface ProcessedReport {
  name: string
  relative: string
  content: string
  records: number
  malformedLines: number
  runCompleteSeen: boolean
  complete: boolean
  success: boolean | null
  durationMs: number | null
}

interface ReportSummary {
  reports: ProcessedReport[]
  counts: {
    files: number
    suites: number
    cases: number
    passed: number
    failed: number
    skipped: number
    todo: number
    cancelled: number
    timedOut: number
  }
  failures: ReportFailureEvidence[]
  failureCount: number
  reportFailure: boolean
  reportDurationMs: number | null
  errors: string[]
  unsafeInput: boolean
}

function readReportsDirectoryNames(run: { rawResolved: string; real: string }, state: ReportSummary): string[] {
  const reportsDir = join(run.real, 'reports')
  let info: ReturnType<typeof lstatSync>
  try {
    info = lstatSync(reportsDir)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []
    state.unsafeInput = true
    pushError(state.errors, `unable to inspect reports directory: ${errorMessage(error)}`)
    return []
  }
  if (info.isSymbolicLink()) {
    state.unsafeInput = true
    pushError(state.errors, 'reports directory is a symbolic link or junction')
    return []
  }
  if (!info.isDirectory()) {
    state.unsafeInput = true
    pushError(state.errors, 'reports path is not a directory')
    return []
  }
  let entries: string[]
  try {
    entries = readdirSync(reportsDir)
  } catch (error) {
    state.unsafeInput = true
    pushError(state.errors, `unable to list reports directory: ${errorMessage(error)}`)
    return []
  }
  return entries.filter(name => /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.jsonl$/.test(name)).sort()
}

function expectedReportNames(manifest: Record<string, unknown> | null, run: { rawResolved: string; real: string }, state: ReportSummary): string[] {
  if (manifest === null || !Array.isArray(manifest.shards)) return []
  const names: string[] = []
  for (let index = 0; index < manifest.shards.length; index++) {
    const shard = manifest.shards[index]
    const shardIndex = isRecord(shard) && typeof shard.index === 'number' && Number.isInteger(shard.index) ? shard.index : index
    const fallback = `shard-${shardIndex}.jsonl`
    const reportFileRaw = isRecord(shard) ? asString(shard.reportFile) : null
    if (reportFileRaw === null || reportFileRaw.length === 0) {
      names.push(fallback)
      continue
    }
    try {
      const parts = resolveRunRelativePath(run, reportFileRaw, `manifest shard ${shardIndex} reportFile`)
      if (parts.length !== 2 || parts[0] !== 'reports' || !/^shard-\d+\.jsonl$/.test(parts[1])) {
        pushError(state.errors, `manifest shard ${shardIndex} reportFile is not an allowlisted reports/shard-<n>.jsonl path`)
        names.push(fallback)
        continue
      }
      names.push(parts[1])
    } catch (error) {
      if (error instanceof SmokeArtifactError && isUnsafeInputCode(error.code)) state.unsafeInput = true
      pushError(state.errors, `manifest shard ${shardIndex} reportFile was rejected: ${errorMessage(error)}`)
      names.push(fallback)
    }
  }
  return [...new Set(names)].sort()
}

function outcomeFailure(parsed: Record<string, unknown>): boolean {
  const outcome = typeof parsed.outcome === 'string' ? parsed.outcome : ''
  if (outcome === 'fail' || outcome === 'timeout' || outcome === 'cancelled') return true
  if (parsed.passed === false) return true
  return false
}

function collectFailureEvidence(kind: string, sanitized: JsonObject): ReportFailureEvidence | null {
  const outcome = typeof sanitized.outcome === 'string' ? sanitized.outcome : undefined
  const failed = outcome === 'fail' || outcome === 'timeout' || outcome === 'cancelled'
    || sanitized.passed === false
    || (kind === 'file_complete' && sanitized.success === false)
  if (!failed) return null
  const evidence: ReportFailureEvidence = { kind }
  if (typeof sanitized.file === 'string') evidence.file = sanitized.file
  if (typeof sanitized.fullName === 'string') evidence.name = sanitized.fullName
  else if (typeof sanitized.name === 'string') evidence.name = sanitized.name
  if (outcome !== undefined) evidence.outcome = outcome
  else if (kind === 'file_complete' && typeof sanitized.outcome !== 'string') evidence.outcome = 'fail'
  if (typeof sanitized.durationMs === 'number') evidence.durationMs = sanitized.durationMs
  if (sanitized.error !== undefined && sanitized.error !== null) evidence.error = sanitized.error
  if (typeof sanitized.exitCode === 'number' || sanitized.exitCode === null) evidence.exitCode = sanitized.exitCode
  if (typeof sanitized.signal === 'string' || sanitized.signal === null) evidence.signal = sanitized.signal
  return evidence
}

function processReportFile(
  run: { rawResolved: string; real: string },
  name: string,
  sanitizer: StringSanitizer,
  state: ReportSummary,
  totalBytes: { value: number },
  primary: boolean,
): ProcessedReport | null {
  const relative = `reports/${name}`
  let read: ReadBoundedResult
  try {
    read = readRunFile(run, relative, relative, SMOKE_ARTIFACT_LIMITS.reportBytes)
  } catch (error) {
    if (error instanceof SmokeArtifactError && isUnsafeInputCode(error.code)) state.unsafeInput = true
    pushError(state.errors, errorMessage(error))
    return null
  }
  if (totalBytes.value + read.bytes > SMOKE_ARTIFACT_LIMITS.totalReportBytes) {
    pushError(state.errors, `total report size exceeds the ${SMOKE_ARTIFACT_LIMITS.totalReportBytes}-byte limit`)
    return null
  }
  totalBytes.value += read.bytes
  const lines = read.text.split(/\r?\n/)
  let lineNumber = 0
  let records = 0
  let malformedLines = 0
  let runCompleteSeen = false
  let runCompleteValue: boolean | null = null
  let runCompleteSuccess: boolean | null = null
  let durationMs: number | null = null
  let runSummaryDuration: number | null = null
  const sanitizedLines: string[] = []
  const completedFiles = new Set<string>()
  let fileRunCompleteFiles: string[] | null = null
  for (const rawLine of lines) {
    lineNumber++
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (line.length > SMOKE_ARTIFACT_LIMITS.reportLineChars) {
      malformedLines++
      pushError(state.errors, `${relative} line ${lineNumber} exceeds the ${SMOKE_ARTIFACT_LIMITS.reportLineChars}-character line limit`)
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      malformedLines++
      pushError(state.errors, `${relative} line ${lineNumber} is not valid JSON`)
      continue
    }
    if (!isRecord(parsed)) {
      malformedLines++
      pushError(state.errors, `${relative} line ${lineNumber} is not a JSON object`)
      continue
    }
    let sanitized: JsonObject
    try {
      sanitized = sanitizeJsonValue(parsed, sanitizer) as JsonObject
    } catch (error) {
      malformedLines++
      pushError(state.errors, `${relative} line ${lineNumber} could not be sanitized: ${errorMessage(error)}`)
      continue
    }
    sanitizedLines.push(JSON.stringify(sanitized))
    records++
    const type = typeof parsed.type === 'string' ? parsed.type : ''
    if (type === 'case') {
      state.counts.cases++
      const outcome = typeof parsed.outcome === 'string' ? parsed.outcome : ''
      if (outcome === 'pass') state.counts.passed++
      else if (outcome === 'fail') { state.counts.failed++; state.reportFailure = true }
      else if (outcome === 'skip') { state.counts.skipped++; state.reportFailure = true }
      else if (outcome === 'todo') { state.counts.todo++; state.reportFailure = true }
      else if (outcome === 'cancelled') { state.counts.cancelled++; state.reportFailure = true }
      else if (outcome === 'timeout') { state.counts.timedOut++; state.reportFailure = true }
      else { state.reportFailure = true; if (parsed.passed === false) state.counts.failed++ }
    } else if (type === 'suite') {
      state.counts.suites++
      if (outcomeFailure(parsed)) state.reportFailure = true
    } else if (type === 'file_complete') {
      if (typeof parsed.file === 'string' && parsed.file.length > 0) completedFiles.add(parsed.file)
      if (parsed.success === false || outcomeFailure(parsed)) state.reportFailure = true
    } else if (type === 'run_summary') {
      if (typeof parsed.durationMs === 'number' && Number.isFinite(parsed.durationMs)) runSummaryDuration = parsed.durationMs
    } else if (type === 'run_complete') {
      runCompleteSeen = true
      runCompleteValue = parsed.complete === true
      runCompleteSuccess = typeof parsed.success === 'boolean' ? parsed.success : null
      if (typeof parsed.durationMs === 'number' && Number.isFinite(parsed.durationMs)) durationMs = parsed.durationMs
      if (Array.isArray(parsed.files)) {
        fileRunCompleteFiles = parsed.files.filter((entry): entry is string => typeof entry === 'string')
      }
      if (runCompleteValue !== true) state.reportFailure = true
      if (runCompleteSuccess === false) state.reportFailure = true
    }
    if (type === 'case' || type === 'suite' || type === 'file_complete') {
      const evidence = collectFailureEvidence(type, sanitized)
      if (evidence !== null) {
        state.failureCount++
        if (state.failures.length < SMOKE_ARTIFACT_LIMITS.failureCount) state.failures.push(evidence)
      }
    }
  }
  if (records === 0 && malformedLines === 0) {
    pushError(state.errors, `${relative} is empty`)
  }
  if (malformedLines > 0) {
    // Error already recorded per line; keep a concise aggregate.
    pushError(state.errors, `${relative} has ${malformedLines} malformed line(s)`)
  }
  if (primary && !runCompleteSeen) {
    pushError(state.errors, `${relative} is missing a run_complete record (truncated or corrupt report)`)
  } else if (primary && runCompleteValue !== true) {
    pushError(state.errors, `${relative} run_complete.complete is not true`)
  }
  if (completedFiles.size > 0) state.counts.files += completedFiles.size
  else if (fileRunCompleteFiles !== null) state.counts.files += new Set(fileRunCompleteFiles).size
  if (durationMs === null && runSummaryDuration !== null) durationMs = runSummaryDuration
  if (durationMs !== null) {
    state.reportDurationMs = (state.reportDurationMs ?? 0) + durationMs
  }
  return {
    name,
    relative,
    content: sanitizedLines.length > 0 ? `${sanitizedLines.join('\n')}\n` : '',
    records,
    malformedLines,
    runCompleteSeen,
    complete: primary
      ? runCompleteSeen && runCompleteValue === true && malformedLines === 0 && records > 0
      : malformedLines === 0 && records > 0,
    success: runCompleteSuccess,
    durationMs,
  }
}

function processReports(
  run: { rawResolved: string; real: string },
  manifest: Record<string, unknown> | null,
  sanitizer: StringSanitizer,
): ReportSummary {
  const state: ReportSummary = {
    reports: [],
    counts: { files: 0, suites: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
    failures: [],
    failureCount: 0,
    reportFailure: false,
    reportDurationMs: null,
    errors: [],
    unsafeInput: false,
  }
  const expected = expectedReportNames(manifest, run, state)
  const discovered = readReportsDirectoryNames(run, state)
  const names = [...new Set([...expected, ...discovered])].sort()
  if (names.length === 0) {
    pushError(state.errors, 'no shard JSONL reports were found')
    return state
  }
  const allowlisted = names.slice(0, SMOKE_ARTIFACT_LIMITS.reportFiles)
  if (names.length > SMOKE_ARTIFACT_LIMITS.reportFiles) {
    pushError(state.errors, `report count ${names.length} exceeds the ${SMOKE_ARTIFACT_LIMITS.reportFiles}-file limit`)
  }
  const expectedSet = new Set(expected)
  const totalBytes = { value: 0 }
  for (const name of allowlisted) {
    const primary = expectedSet.has(name) || /^shard-\d+\.jsonl$/.test(name)
    const report = processReportFile(run, name, sanitizer, state, totalBytes, primary)
    if (report !== null) state.reports.push(report)
  }
  for (const expectedName of expected) {
    if (!state.reports.some(report => report.name === expectedName)) {
      pushError(state.errors, `expected shard report is missing or unreadable: reports/${expectedName}`)
    } else {
      const report = state.reports.find(entry => entry.name === expectedName)
      if (report && !report.complete) pushError(state.errors, `expected shard report is incomplete or corrupt: reports/${expectedName}`)
    }
  }
  if (state.reports.length === 0) pushError(state.errors, 'no readable shard reports were produced')
  return state
}

interface VerifyLogResult {
  status: 'passed' | 'failed' | 'skipped' | 'not-recorded' | 'unknown'
  logMode: 'sanitized' | 'synthesized'
  content: string
  errors: string[]
  unsafeInput: boolean
}

function deriveVerifyStatus(verify: JsonObject | null): VerifyLogResult['status'] {
  if (verify === null) return 'not-recorded'
  if (verify.skipped === true) return 'skipped'
  if (verify.passed === true) return 'passed'
  if (verify.passed === false) return 'failed'
  if (verify.ran === true) return verify.exitCode === 0 ? 'passed' : 'failed'
  return 'unknown'
}

function synthesizeVerifyLog(
  status: VerifyLogResult['status'],
  verify: JsonObject | null,
  manifestStatus: string | null,
  artifactErrors: string[],
  reports: ProcessedReport[],
  counts: ReportSummary['counts'],
): string {
  const lines = [
    '# Synthesized verify log (no safe logs/verify.log was available)',
    `verify: ${status}`,
    `manifestStatus: ${manifestStatus ?? 'unknown'}`,
  ]
  if (verify !== null) {
    if (typeof verify.exitCode === 'number' || verify.exitCode === null) lines.push(`exitCode: ${String(verify.exitCode)}`)
    if (typeof verify.error === 'string' && verify.error.length > 0) lines.push(`error: ${verify.error}`)
    if (typeof verify.baseline === 'string' && verify.baseline.length > 0) lines.push(`baseline: ${verify.baseline}`)
  }
  lines.push(`reports: ${reports.length}`)
  lines.push(`files: ${counts.files}; cases: ${counts.cases}; passed: ${counts.passed}; failed: ${counts.failed}; skipped: ${counts.skipped}; todo: ${counts.todo}; cancelled: ${counts.cancelled}; timedOut: ${counts.timedOut}`)
  if (artifactErrors.length > 0) {
    lines.push('artifactErrors:')
    for (const error of artifactErrors.slice(0, 20)) lines.push(`- ${error}`)
  }
  for (const report of reports) {
    lines.push(`report ${report.relative}: complete=${String(report.complete)} records=${report.records} success=${String(report.success)}`)
  }
  return `${lines.join('\n')}\n`
}

function processVerifyLog(
  run: { rawResolved: string; real: string },
  manifest: Record<string, unknown> | null,
  sanitizer: StringSanitizer,
  artifactErrors: string[],
  reports: ProcessedReport[],
  counts: ReportSummary['counts'],
  canReadRun = true,
): VerifyLogResult {
  const rawVerify = manifest !== null && isRecord(manifest.verify) ? manifest.verify : null
  const verify = rawVerify === null ? null : sanitizeJsonValue(rawVerify, sanitizer) as JsonObject
  const status = deriveVerifyStatus(verify)
  const manifestStatus = manifest !== null && typeof manifest.status === 'string' ? sanitizer.sanitize(manifest.status) : null
  const logFileRaw = canReadRun
    ? (rawVerify !== null ? (asString(rawVerify.logFile) ?? 'logs/verify.log') : 'logs/verify.log')
    : null
  if (logFileRaw !== null && logFileRaw.length > 0) {
    const errors: string[] = []
    let unsafeInput = false
    try {
      const parts = resolveRunRelativePath(run, logFileRaw, 'manifest verify.logFile')
      if (parts.length !== 2 || parts[0] !== 'logs' || parts[1] !== 'verify.log') {
        throw new SmokeArtifactError('manifest verify.logFile is not the allowlisted logs/verify.log path', 'path_invalid')
      }
      const read = readRunFile(run, 'logs/verify.log', 'verify log', SMOKE_ARTIFACT_LIMITS.verifyLogBytes)
      const content = sanitizer.sanitize(read.text)
      return { status, logMode: 'sanitized', content: content.endsWith('\n') ? content : `${content}\n`, errors, unsafeInput }
    } catch (error) {
      if (error instanceof SmokeArtifactError && isUnsafeInputCode(error.code)) unsafeInput = true
      const missing = error instanceof SmokeArtifactError && error.code === 'input_missing'
      if (!missing) {
        errors.push(errorMessage(error))
        pushError(artifactErrors, `verify log was not copied: ${errorMessage(error)}`)
      }
      return {
        status,
        logMode: 'synthesized',
        content: sanitizer.sanitize(synthesizeVerifyLog(status, verify, manifestStatus, artifactErrors, reports, counts)),
        errors: [],
        unsafeInput,
      }
    }
  }
  return {
    status,
    logMode: 'synthesized',
    content: sanitizer.sanitize(synthesizeVerifyLog(status, verify, manifestStatus, artifactErrors, reports, counts)),
    errors: [],
    unsafeInput: false,
  }
}

function deriveCleanup(rawManifest: Record<string, unknown> | null): { ok: boolean | null; errors: string[]; known: boolean } {
  if (rawManifest === null) return { ok: null, errors: [], known: false }
  let known = false
  let ok = true
  const errors: string[] = []
  const addError = (message: string) => {
    if (!errors.includes(message)) errors.push(message)
  }
  const handleValue = (value: unknown, label: string) => {
    if (value === null || value === undefined) return
    known = true
    if (typeof value === 'boolean') {
      if (!value) { ok = false; addError(`${label}: failed`) }
      return
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized.length > 0 && !/^(?:ok|passed|pass|complete|completed|success|succeeded|clean|cleaned|done)$/.test(normalized)) {
        ok = false
        addError(`${label}: ${value}`)
      }
      return
    }
    if (Array.isArray(value)) {
      if (value.length > 0) { ok = false; addError(`${label}: ${value.length} issue(s)`) }
      return
    }
    if (!isRecord(value)) return
    if (value.ok === false || value.success === false || value.clean === false) {
      ok = false
      addError(`${label}: failed`)
    }
    if (typeof value.status === 'string' && !/^(?:ok|passed|pass|complete|completed|success|succeeded|clean|cleaned|done)$/i.test(value.status.trim())) {
      ok = false
      addError(`${label}: ${value.status}`)
    }
    if (Array.isArray(value.errors)) {
      for (const entry of value.errors) {
        if (typeof entry === 'string' && entry.length > 0) { ok = false; addError(entry) }
        else if (entry !== null && entry !== undefined) { ok = false; addError(`${label}: issue recorded`) }
      }
    }
    for (const key of ['failures', 'residualProcesses', 'residual', 'leftovers', 'orphans']) {
      const entry = value[key]
      if (Array.isArray(entry) && entry.length > 0) { ok = false; addError(`${label}: ${entry.length} ${key}`) }
      if (typeof entry === 'number' && entry > 0) { ok = false; addError(`${label}: ${entry} ${key}`) }
    }
  }
  if ('cleanup' in rawManifest) handleValue(rawManifest.cleanup, 'cleanup')
  if (Array.isArray(rawManifest.cleanups)) {
    for (const entry of rawManifest.cleanups) {
      if (!isRecord(entry)) continue
      if (entry.blocking === false) continue
      known = true
      if (entry.ok === false) {
        ok = false
        const name = typeof entry.name === 'string' ? entry.name : 'cleanup'
        const detail = typeof entry.detail === 'string' && entry.detail.length > 0 ? `: ${entry.detail}` : ''
        addError(`${name}${detail}`)
      }
    }
  }
  if (Array.isArray(rawManifest.shards)) {
    rawManifest.shards.forEach((shard, index) => {
      if (!isRecord(shard)) return
      const label = `shard-${typeof shard.index === 'number' ? shard.index : index}`
      if (shard.cleanupOk === false) {
        known = true
        ok = false
        addError(`${label}: cleanup failed`)
      }
      if (shard.cleanup !== undefined && shard.cleanup !== null) {
        handleValue(shard.cleanup, `${label} cleanup`)
      }
    })
  }
  return { ok: known ? ok : null, errors, known }
}

function sanitizedSumShardDuration(rawManifest: Record<string, unknown> | null): number | null {
  if (rawManifest === null || !Array.isArray(rawManifest.shards)) return null
  let total = 0
  let seen = false
  for (const shard of rawManifest.shards) {
    if (!isRecord(shard)) continue
    if (typeof shard.durationMs === 'number' && Number.isFinite(shard.durationMs)) {
      total += shard.durationMs
      seen = true
    }
  }
  return seen ? Math.round(total * 1000) / 1000 : null
}

function numericOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function computeTestStatus(
  manifestStatus: string | null,
  manifestComplete: boolean,
  artifactComplete: boolean,
  artifactErrors: string[],
  reportFailure: boolean,
): string {
  if (manifestStatus === 'failed') return 'failed'
  if (!manifestComplete || manifestStatus === null) return 'incomplete'
  if (manifestStatus === 'passed') {
    if (artifactComplete && artifactErrors.length === 0 && !reportFailure) return 'passed'
    if (reportFailure) return 'failed'
    return 'incomplete'
  }
  if (manifestStatus === 'running') return 'incomplete'
  if (artifactErrors.length > 0 || !artifactComplete) return manifestStatus
  return manifestStatus
}

function deriveQualification(rawManifest: Record<string, unknown> | null): string {
  if (rawManifest === null) return 'unknown'
  const acceptance = isRecord(rawManifest.acceptance) ? rawManifest.acceptance : null
  if (acceptance !== null && isAcceptanceQualification(acceptance.qualification)) return acceptance.qualification
  try {
    const parsed = parseSelectionRecord(rawManifest.selection)
    if (acceptance !== null && (acceptance.mode === 'formal' || acceptance.mode === 'diagnostic')) {
      return resolveAcceptanceQualification(parsed.selection, acceptance.mode === 'diagnostic')
    }
    if (parsed.selection !== null) return resolveAcceptanceQualification(parsed.selection, false)
  } catch {}
  return 'unknown'
}

function buildRootTokens(
  artifact: PreparedArtifactDir,
  run: { rawResolved: string; real: string } | null,
  manifestRoot: string | null,
): PathRootToken[] {
  const tokens: PathRootToken[] = [{ path: artifact.real, token: '<artifact>' }]
  if (artifact.rawResolved !== artifact.real) tokens.push({ path: artifact.rawResolved, token: '<artifact>' })
  if (run !== null) {
    tokens.push({ path: run.real, token: '<run>' })
    if (run.rawResolved !== run.real) tokens.push({ path: run.rawResolved, token: '<run>' })
  }
  if (manifestRoot !== null && isAbsolute(manifestRoot)) {
    tokens.push({ path: manifestRoot, token: '<workspace>' })
    try { tokens.push({ path: realpathSync.native(manifestRoot), token: '<workspace>' }) } catch {}
  }
  const workspaceEnv = process.env.GITHUB_WORKSPACE
  if (typeof workspaceEnv === 'string' && workspaceEnv.length > 0 && isAbsolute(workspaceEnv)) {
    tokens.push({ path: workspaceEnv, token: '<workspace>' })
  }
  tokens.push({ path: tmpdir(), token: '<temp>' })
  try { tokens.push({ path: realpathSync.native(tmpdir()), token: '<temp>' }) } catch {}
  tokens.push({ path: homedir(), token: '<home>' })
  try { tokens.push({ path: realpathSync.native(homedir()), token: '<home>' }) } catch {}
  return tokens
}

function validateManifest(raw: Record<string, unknown>, errors: string[]): { runId: string | null; status: string | null; complete: boolean } {
  let valid = true
  const runId = asString(raw.runId)
  if (runId === null || runId.trim().length === 0) {
    valid = false
    pushError(errors, 'manifest.runId is missing or not a non-empty string')
  } else if (runId.length > SMOKE_ARTIFACT_LIMITS.runIdChars || /[\u0000-\u001f\u007f]/.test(runId)) {
    valid = false
    pushError(errors, `manifest.runId must be at most ${SMOKE_ARTIFACT_LIMITS.runIdChars} printable characters`)
  }
  const status = asString(raw.status)
  if (status === null || status.trim().length === 0) {
    valid = false
    pushError(errors, 'manifest.status is missing or not a non-empty string')
  } else if (status.length > SMOKE_ARTIFACT_LIMITS.statusChars || /[\u0000-\u001f\u007f]/.test(status)) {
    valid = false
    pushError(errors, `manifest.status must be at most ${SMOKE_ARTIFACT_LIMITS.statusChars} printable characters`)
  } else if (status === 'running') {
    valid = false
    pushError(errors, 'manifest.status is running; the run did not finish')
  }
  if (typeof raw.complete !== 'boolean') {
    valid = false
    pushError(errors, 'manifest.complete is missing or not a boolean')
  } else if (raw.complete !== true) {
    valid = false
    pushError(errors, 'run manifest is not complete')
  }
  if (!Array.isArray(raw.files) || raw.files.some(entry => typeof entry !== 'string')) {
    valid = false
    pushError(errors, 'manifest.files is missing or not an array of strings')
  }
  if (raw.shards !== undefined && !Array.isArray(raw.shards)) {
    valid = false
    pushError(errors, 'manifest.shards is not an array')
  }
  if (raw.selection !== undefined) {
    const parsed = parseSelectionRecord(raw.selection)
    if (parsed.issues.length > 0) {
      for (const issue of parsed.issues.slice(0, 10)) pushError(errors, `manifest selection is invalid: ${issue.message}`)
      valid = false
    }
  }
  return { runId, status, complete: valid }
}

function summarizeFiles(rawManifest: Record<string, unknown> | null, sanitizedManifest: JsonObject | null): JsonValue {
  if (sanitizedManifest !== null && Array.isArray(sanitizedManifest.files)) return sanitizedManifest.files
  if (rawManifest !== null && Array.isArray(rawManifest.files)) {
    return rawManifest.files.filter((entry): entry is string => typeof entry === 'string')
  }
  return []
}

function buildSafeSummaryMarkdown(summary: JsonObject): string {
  const status = String(summary.testStatus ?? 'unknown')
  const artifactStatus = String(summary.artifactStatus ?? 'incomplete')
  const counts = isRecord(summary.counts) ? summary.counts : {}
  const durations = isRecord(summary.durations) ? summary.durations : {}
  const cleanup = isRecord(summary.cleanup) ? summary.cleanup : {}
  const verify = isRecord(summary.verify) ? summary.verify : {}
  const source = isRecord(summary.source) ? summary.source : {}
  const errors = Array.isArray(summary.errors) ? summary.errors.filter((entry): entry is string => typeof entry === 'string') : []
  const failures = Array.isArray(summary.failures) ? summary.failures : []
  const files = Array.isArray(summary.files) ? summary.files : []
  const lines = [
    '# Smoke artifact summary',
    '',
    `- Artifact status: **${artifactStatus}**`,
    `- Test status: **${status}**`,
    `- Run ID: ${String(summary.runId ?? 'unknown')}`,
    `- GitHub Actions: run ${String(source.githubRunId ?? '')} attempt ${String(source.githubRunAttempt ?? '')} · commit ${String(source.commit ?? '')} · event ${String(source.event ?? '')} · runner ${String(source.runner ?? '')}`,
    `- Files: ${String(counts.files ?? files.length)}; cases: ${String(counts.cases ?? 0)} (passed ${String(counts.passed ?? 0)}, failed ${String(counts.failed ?? 0)}, skipped ${String(counts.skipped ?? 0)}, todo ${String(counts.todo ?? 0)}, cancelled ${String(counts.cancelled ?? 0)}, timed out ${String(counts.timedOut ?? 0)})`,
    `- Test duration: ${String(durations.testMs ?? 'unknown')} ms; run duration: ${String(durations.runMs ?? 'unknown')} ms; shard sum: ${String(durations.sumShardMs ?? 'unknown')} ms`,
    `- Qualification: ${String(summary.qualification ?? 'unknown')}`,
    `- Cleanup: ${cleanup.ok === true ? 'ok' : cleanup.ok === false ? 'failed' : 'unknown'}`,
    `- Verification: ${String(verify.status ?? 'unknown')} (log: ${String(verify.logMode ?? 'unknown')})`,
    `- Artifact files: ${Array.isArray(summary.artifactFiles) ? summary.artifactFiles.join(', ') : ''}`,
  ]
  if (errors.length > 0) {
    lines.push('', '## Errors', '')
    for (const error of errors.slice(0, 20)) lines.push(`- ${error}`)
    if (errors.length > 20) lines.push(`- ... ${errors.length - 20} more error(s)`)
  }
  if (failures.length > 0) {
    lines.push('', '## Failure evidence', '')
    for (const entry of failures.slice(0, 20)) {
      if (!isRecord(entry)) continue
      const name = typeof entry.name === 'string' ? entry.name : ''
      const file = typeof entry.file === 'string' ? entry.file : ''
      const outcome = typeof entry.outcome === 'string' ? entry.outcome : 'failed'
      let message = ''
      if (isRecord(entry.error) && typeof entry.error.message === 'string') message = `: ${entry.error.message}`
      else if (typeof entry.error === 'string') message = `: ${entry.error}`
      lines.push(`- ${file}${name ? ` › ${name}` : ''}: ${outcome}${message}`)
    }
    if (failures.length > 20) lines.push(`- ... ${failures.length - 20} more failure record(s)`)
  }
  return `${lines.join('\n')}\n`
}

function buildGithubSummaryText(summary: JsonObject, artifactDisplay: string): string {
  const status = String(summary.testStatus ?? 'unknown')
  const artifactStatus = String(summary.artifactStatus ?? 'incomplete')
  const counts = isRecord(summary.counts) ? summary.counts : {}
  const durations = isRecord(summary.durations) ? summary.durations : {}
  const cleanup = isRecord(summary.cleanup) ? summary.cleanup : {}
  const verify = isRecord(summary.verify) ? summary.verify : {}
  const source = isRecord(summary.source) ? summary.source : {}
  const errors = Array.isArray(summary.errors) ? summary.errors.filter((entry): entry is string => typeof entry === 'string') : []
  const failures = Array.isArray(summary.failures) ? summary.failures : []
  const lines = [
    '### OctoDay smoke artifact',
    '',
    `- Artifact status: **${artifactStatus}**`,
    `- Test status: **${status}**`,
    `- Run ID: ${String(summary.runId ?? 'unknown')}`,
    `- Workflow run: ${String(source.githubRunId ?? '')} attempt ${String(source.githubRunAttempt ?? '')} · commit ${String(source.commit ?? '')} · event ${String(source.event ?? '')} · runner ${String(source.runner ?? '')}`,
    `- Files/cases: ${String(counts.files ?? 0)} file(s), ${String(counts.cases ?? 0)} case(s) (passed ${String(counts.passed ?? 0)}, failed ${String(counts.failed ?? 0)}, skipped ${String(counts.skipped ?? 0)}, todo ${String(counts.todo ?? 0)}, cancelled ${String(counts.cancelled ?? 0)}, timed out ${String(counts.timedOut ?? 0)})`,
    `- Durations: test ${String(durations.testMs ?? 'unknown')} ms, run ${String(durations.runMs ?? 'unknown')} ms`,
    `- Qualification: ${String(summary.qualification ?? 'unknown')}`,
    `- Cleanup: ${cleanup.ok === true ? 'ok' : cleanup.ok === false ? 'failed' : 'unknown'}`,
    `- Verification: ${String(verify.status ?? 'unknown')} (${String(verify.logMode ?? 'unknown')} verify log)`,
    `- Artifact: ${artifactDisplay}`,
  ]
  if (status === 'failed' || failures.length > 0) {
    lines.push(`- Test failures: ${String(summary.failureCount ?? failures.length)} recorded failure item(s)`)
  }
  if (errors.length > 0) {
    lines.push('', '#### Artifact errors', '')
    for (const error of errors.slice(0, 10)) lines.push(`- ${error}`)
    if (errors.length > 10) lines.push(`- ... ${errors.length - 10} more error(s)`)
  }
  if (failures.length > 0) {
    lines.push('', '#### Failure evidence', '')
    for (const entry of failures.slice(0, 5)) {
      if (!isRecord(entry)) continue
      const file = typeof entry.file === 'string' ? entry.file : ''
      const name = typeof entry.name === 'string' ? entry.name : ''
      const outcome = typeof entry.outcome === 'string' ? entry.outcome : 'failed'
      let message = ''
      if (isRecord(entry.error) && typeof entry.error.message === 'string') message = `: ${entry.error.message}`
      else if (typeof entry.error === 'string') message = `: ${entry.error}`
      lines.push(`- ${file}${name ? ` › ${name}` : ''}: ${outcome}${message}`)
    }
  }
  return `${lines.join('\n')}\n`
}

function appendGithubSummary(rawPath: string, content: string, cwd: string): void {
  validatePathString(rawPath, '--github-summary')
  const absolute = resolve(cwd, rawPath)
  const parent = dirname(absolute)
  const baseName = basename(absolute)
  if (absolute === parsePath(absolute).root || !baseName) {
    throw new SmokeArtifactError('--github-summary must name a file, not a filesystem root', 'usage')
  }
  inspectNoLinks(parent, cwd, { label: 'GitHub summary parent directory', allowMissing: false, expect: 'dir' })
  let parentReal: string
  try {
    parentReal = realpathSync.native(parent)
  } catch (error) {
    throw new SmokeArtifactError(`unable to resolve GitHub summary directory: ${errorMessage(error)}`, 'path_unavailable', 1)
  }
  const target = join(parentReal, baseName)
  let existingSize = 0
  let exists = false
  try {
    const info = lstatSync(target)
    exists = true
    if (info.isSymbolicLink()) throw new SmokeArtifactError('GitHub summary path is a symbolic link or junction', 'path_link', 1)
    if (!info.isFile()) throw new SmokeArtifactError('GitHub summary path is not a regular file', 'path_type', 1)
    if (info.nlink > 1) throw new SmokeArtifactError('GitHub summary path has unexpected hard links', 'path_hardlink', 1)
    existingSize = info.size
  } catch (error) {
    if (error instanceof SmokeArtifactError) throw error
    if (errorCode(error) !== 'ENOENT') {
      throw new SmokeArtifactError(`unable to inspect GitHub summary path: ${errorMessage(error)}`, 'path_unavailable', 1)
    }
  }
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
  let fd: number | null = null
  try {
    const flags = exists
      ? constants.O_WRONLY | constants.O_APPEND | noFollow
      : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow
    fd = openSync(target, flags, 0o644)
    const payload = Buffer.from(existingSize > 0 ? `\n${content}` : content, 'utf8')
    let offset = 0
    while (offset < payload.length) {
      const written = writeSync(fd, payload, offset, payload.length - offset)
      if (written <= 0) throw new Error('write returned no progress')
      offset += written
    }
  } catch (error) {
    if (error instanceof SmokeArtifactError) throw error
    throw new SmokeArtifactError(`unable to append GitHub step summary: ${errorMessage(error)}`, 'github_summary_failed', 1)
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function artifactLocationDigest(realPath: string): string {
  return sha256Hex(`octoday-smoke-artifact-location\0${canonicalKey(realPath)}`)
}

export function smokeArtifactContentDigest(files: Array<{ path: string; bytes: number; sha256: string }>): string {
  const hash = createHash('sha256')
  for (const entry of files) hash.update(`${entry.path}\0${entry.bytes}\0${entry.sha256}\n`)
  return hash.digest('hex')
}

function hasTraversalSegment(raw: string): boolean {
  return raw.split(/[\\/]+/).some(part => part === '..')
}

function collectWorkspaceRoots(cwd: string): string[] {
  const roots = new Set<string>()
  const add = (value: string | undefined | null) => {
    if (typeof value !== 'string' || value.length === 0 || !isAbsolute(value)) return
    const resolved = resolve(value)
    roots.add(canonicalKey(resolved))
    try { roots.add(canonicalKey(realpathSync.native(resolved))) } catch {}
  }
  add(cwd)
  add(process.env.GITHUB_WORKSPACE)
  return [...roots]
}

function collectTempRoots(): string[] {
  const roots = new Set<string>()
  const add = (value: string | undefined | null) => {
    if (typeof value !== 'string' || value.length === 0 || !isAbsolute(value)) return
    const resolved = resolve(value)
    roots.add(canonicalKey(resolved))
    try { roots.add(canonicalKey(realpathSync.native(resolved))) } catch {}
  }
  add(tmpdir())
  add(process.env.RUNNER_TEMP)
  return [...roots]
}

function isInsideAnyRoot(roots: string[], candidate: string): boolean {
  const key = canonicalKey(candidate)
  for (const root of roots) {
    if (key === root || pathInside(root, key)) return true
  }
  return false
}

export type ArtifactValidationReason =
  | 'ok'
  | 'artifact_empty'
  | 'artifact_invalid_path'
  | 'artifact_relative'
  | 'artifact_traversal'
  | 'artifact_root'
  | 'artifact_in_workspace'
  | 'artifact_not_temp'
  | 'artifact_missing'
  | 'artifact_not_directory'
  | 'artifact_link'
  | 'artifact_escape'
  | 'artifact_unavailable'
  | 'unexpected_entry'
  | 'missing_entry'
  | 'invalid_file'
  | 'file_link'
  | 'file_hardlink'
  | 'file_too_large'
  | 'limit_exceeded'
  | 'read_failed'
  | 'marker_missing'
  | 'marker_invalid'
  | 'marker_link'
  | 'marker_too_large'
  | 'marker_mismatch'
  | 'location_mismatch'
  | 'hash_mismatch'
  | 'digest_mismatch'
  | 'summary_invalid'
  | 'summary_mismatch'
  | 'manifest_invalid'
  | 'reports_invalid'
  | 'verify_log_invalid'
  | 'internal_error'

export interface ArtifactValidationResult {
  ok: boolean
  reason: ArtifactValidationReason
  detail: string
  artifactPath: string | null
  marker: JsonObject | null
}

class ArtifactValidationFailure extends Error {
  reason: ArtifactValidationReason

  constructor(reason: ArtifactValidationReason, detail: string) {
    super(detail)
    this.name = 'ArtifactValidationFailure'
    this.reason = reason
  }
}

function artifactAllowedFilePath(relative: string): boolean {
  if (relative === SMOKE_ARTIFACT_MARKER_FILENAME) return true
  if (relative === 'summary.json' || relative === 'summary.md' || relative === 'verify.log' || relative === 'manifest.json') return true
  if (!relative.startsWith('reports/')) return false
  const name = relative.slice('reports/'.length)
  return name.length > 0 && !name.includes('/') && !name.includes('\\')
    && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.jsonl$/.test(name)
}

function artifactFileLimit(relative: string): number {
  if (relative === SMOKE_ARTIFACT_MARKER_FILENAME) return SMOKE_ARTIFACT_LIMITS.markerBytes
  if (relative === 'summary.json' || relative === 'summary.md') return SMOKE_ARTIFACT_LIMITS.summaryBytes
  if (relative === 'manifest.json') return SMOKE_ARTIFACT_LIMITS.manifestBytes
  if (relative === 'verify.log') return SMOKE_ARTIFACT_LIMITS.verifyLogBytes
  return SMOKE_ARTIFACT_LIMITS.reportBytes
}

function readFailureReason(relative: string, kind: 'link' | 'hardlink' | 'too_large' | 'missing' | 'escape' | 'type' | 'read'): ArtifactValidationReason {
  const isMarker = relative === SMOKE_ARTIFACT_MARKER_FILENAME
  if (kind === 'link') return isMarker ? 'marker_link' : 'file_link'
  if (kind === 'too_large') return isMarker ? 'marker_too_large' : 'file_too_large'
  if (kind === 'read') return 'read_failed'
  if (kind === 'missing') return isMarker ? 'marker_missing' : 'missing_entry'
  if (kind === 'escape') return 'artifact_escape'
  if (kind === 'type') return isMarker ? 'marker_invalid' : 'invalid_file'
  return isMarker ? 'marker_invalid' : 'file_hardlink'
}

function readArtifactFileBounded(rootReal: string, relative: string, maxBytes: number): Buffer {
  const parts = relative.split('/')
  if (parts.length === 0 || parts.some(part => part.length === 0 || part === '.' || part === '..')) {
    throw new ArtifactValidationFailure('unexpected_entry', 'artifact file path is invalid')
  }
  let current = rootReal
  let lastInfo: ReturnType<typeof lstatSync> | null = null
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index])
    const last = index === parts.length - 1
    let info: ReturnType<typeof lstatSync>
    try {
      info = lstatSync(current)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') throw new ArtifactValidationFailure(readFailureReason(relative, 'missing'), 'artifact file is missing')
      throw new ArtifactValidationFailure(readFailureReason(relative, 'read'), 'artifact file could not be inspected')
    }
    if (info.isSymbolicLink()) throw new ArtifactValidationFailure(readFailureReason(relative, 'link'), 'artifact entry is a symbolic link or junction')
    if (!last && !info.isDirectory()) throw new ArtifactValidationFailure('unexpected_entry', 'artifact parent is not a directory')
    if (last) {
      if (!info.isFile()) throw new ArtifactValidationFailure(readFailureReason(relative, 'type'), 'artifact entry is not a regular file')
      if (info.nlink > 1) throw new ArtifactValidationFailure(readFailureReason(relative, 'hardlink'), 'artifact file has unexpected hard links')
      if (info.size > maxBytes) throw new ArtifactValidationFailure(readFailureReason(relative, 'too_large'), 'artifact file exceeds its size limit')
      lastInfo = info
    }
    let real: string
    try {
      real = realpathSync.native(current)
    } catch {
      throw new ArtifactValidationFailure(readFailureReason(relative, 'read'), 'artifact path could not be resolved')
    }
    if (!pathSameOrInside(rootReal, real)) throw new ArtifactValidationFailure('artifact_escape', 'artifact path escapes the artifact directory')
  }
  if (lastInfo === null) throw new ArtifactValidationFailure('read_failed', 'artifact file is unavailable')
  let fd: number | null = null
  try {
    const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
    fd = openSync(current, constants.O_RDONLY | noFollow)
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw new ArtifactValidationFailure(readFailureReason(relative, 'type'), 'artifact entry is not a regular file')
    if (stats.nlink > 1) throw new ArtifactValidationFailure(readFailureReason(relative, 'hardlink'), 'artifact file has unexpected hard links')
    if (stats.size > maxBytes) throw new ArtifactValidationFailure(readFailureReason(relative, 'too_large'), 'artifact file exceeds its size limit')
    if (stats.size !== lastInfo.size) throw new ArtifactValidationFailure('read_failed', 'artifact file changed during verification')
    const buffer = Buffer.alloc(stats.size)
    let offset = 0
    while (offset < stats.size) {
      const count = readSync(fd, buffer, offset, stats.size - offset, offset)
      if (count <= 0) break
      offset += count
    }
    if (offset !== stats.size) throw new ArtifactValidationFailure('read_failed', 'artifact file could not be read completely')
    return buffer
  } catch (error) {
    if (error instanceof ArtifactValidationFailure) throw error
    throw new ArtifactValidationFailure(readFailureReason(relative, 'read'), 'artifact file could not be read')
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}

interface ScannedArtifactTree {
  files: Map<string, number>
  dirs: Set<string>
}

function scanArtifactTree(rootReal: string): ScannedArtifactTree {
  const files = new Map<string, number>()
  const dirs = new Set<string>()
  const state = { entries: 0 }
  const walk = (dir: string, prefix: string, depth: number) => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      throw new ArtifactValidationFailure('read_failed', 'artifact directory could not be listed')
    }
    names.sort()
    for (const name of names) {
      state.entries++
      if (state.entries > SMOKE_ARTIFACT_LIMITS.artifactEntries) {
        throw new ArtifactValidationFailure('limit_exceeded', 'artifact contains too many entries')
      }
      if (name.length === 0 || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) {
        throw new ArtifactValidationFailure('unexpected_entry', 'artifact contains an invalid entry name')
      }
      const full = join(dir, name)
      const relative = prefix ? `${prefix}/${name}` : name
      let info: ReturnType<typeof lstatSync>
      try {
        info = lstatSync(full)
      } catch {
        throw new ArtifactValidationFailure('read_failed', 'artifact entry could not be inspected')
      }
      if (info.isSymbolicLink()) {
        if (relative === SMOKE_ARTIFACT_MARKER_FILENAME) throw new ArtifactValidationFailure('marker_link', 'artifact marker is a symbolic link or junction')
        if (depth === 0 && name === 'reports') throw new ArtifactValidationFailure('artifact_link', 'artifact reports directory is a symbolic link or junction')
        throw new ArtifactValidationFailure('file_link', 'artifact entry is a symbolic link or junction')
      }
      let real: string
      try {
        real = realpathSync.native(full)
      } catch {
        throw new ArtifactValidationFailure('read_failed', 'artifact entry could not be resolved')
      }
      if (!pathSameOrInside(rootReal, real) || canonicalKey(real) === canonicalKey(rootReal)) {
        throw new ArtifactValidationFailure('artifact_escape', 'artifact entry resolves outside the artifact directory')
      }
      if (info.isDirectory()) {
        if (depth !== 0 || name !== 'reports') {
          throw new ArtifactValidationFailure('unexpected_entry', 'artifact contains an unexpected directory')
        }
        dirs.add(relative)
        walk(full, relative, depth + 1)
      } else if (info.isFile()) {
        if (relative === SMOKE_ARTIFACT_MARKER_FILENAME && info.nlink > 1) {
          throw new ArtifactValidationFailure('marker_invalid', 'artifact marker has unexpected hard links')
        }
        if (relative !== SMOKE_ARTIFACT_MARKER_FILENAME && info.nlink > 1) {
          throw new ArtifactValidationFailure('file_hardlink', 'artifact file has unexpected hard links')
        }
        const limit = artifactFileLimit(relative)
        if (limit === 0) {
          throw new ArtifactValidationFailure('unexpected_entry', 'artifact contains an unexpected file')
        }
        if (info.size > limit) {
          throw new ArtifactValidationFailure(relative === SMOKE_ARTIFACT_MARKER_FILENAME ? 'marker_too_large' : 'file_too_large', 'artifact file exceeds its size limit')
        }
        if (files.has(relative)) throw new ArtifactValidationFailure('unexpected_entry', 'artifact contains a duplicate entry')
        files.set(relative, info.size)
      } else {
        throw new ArtifactValidationFailure(relative === SMOKE_ARTIFACT_MARKER_FILENAME ? 'marker_invalid' : 'invalid_file', 'artifact entry is not a regular file or directory')
      }
    }
  }
  walk(rootReal, '', 0)
  return { files, dirs }
}

const MARKER_KEYS = new Set([
  'schemaVersion', 'kind', 'artifactKind', 'preparationStatus', 'artifactStatus', 'diagnostic',
  'testStatus', 'runId', 'source', 'preparedAt', 'locationDigest', 'fileCount', 'totalBytes',
  'contentDigest', 'files',
])
const MARKER_FILE_KEYS = new Set(['path', 'bytes', 'sha256'])
const MARKER_SOURCE_KEYS = new Set(['githubRunId', 'githubRunAttempt', 'commit', 'event', 'runner'])

interface MarkerFileEntry {
  path: string
  bytes: number
  sha256: string
}

function validateMarkerObject(raw: unknown, expectedLocationDigest: string): JsonObject {
  if (!isRecord(raw)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker is not a JSON object')
  for (const key of Object.keys(raw)) {
    if (!MARKER_KEYS.has(key)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker contains an unexpected field')
  }
  for (const key of MARKER_KEYS) {
    if (!(key in raw)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker is missing a required field')
  }
  if (raw.schemaVersion !== SMOKE_ARTIFACT_MARKER_SCHEMA_VERSION) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker schema version is unsupported')
  if (raw.kind !== SMOKE_ARTIFACT_MARKER_KIND) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker kind is invalid')
  if (raw.artifactKind !== SMOKE_ARTIFACT_KIND) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker artifact kind is invalid')
  if (raw.preparationStatus !== SMOKE_ARTIFACT_PREPARATION_STATUS) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker preparation status is not safe')
  if (raw.artifactStatus !== 'complete' && raw.artifactStatus !== 'incomplete') throw new ArtifactValidationFailure('marker_invalid', 'artifact marker status is invalid')
  if (typeof raw.diagnostic !== 'boolean' || raw.diagnostic !== (raw.artifactStatus === 'incomplete')) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker diagnostic flag is inconsistent')
  }
  if (typeof raw.testStatus !== 'string' || raw.testStatus.length === 0 || raw.testStatus.length > SMOKE_ARTIFACT_LIMITS.runIdChars || /[\u0000-\u001f\u007f]/.test(raw.testStatus)) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker test status is invalid')
  }
  if (raw.runId !== null && (typeof raw.runId !== 'string' || raw.runId.length > SMOKE_ARTIFACT_LIMITS.runIdChars || /[\u0000-\u001f\u007f]/.test(raw.runId))) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker run identity is invalid')
  }
  if (!isRecord(raw.source)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source is invalid')
  for (const key of Object.keys(raw.source)) {
    if (!MARKER_SOURCE_KEYS.has(key)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source contains an unexpected field')
  }
  for (const key of MARKER_SOURCE_KEYS) {
    if (!(key in raw.source)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source is missing a required field')
  }
  const source = raw.source
  const redactedOrMatch = (value: unknown, pattern: RegExp): boolean => typeof value === 'string' && (value === '[REDACTED]' || pattern.test(value))
  if (!redactedOrMatch(source.githubRunId, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source run id is invalid')
  }
  if (typeof source.githubRunAttempt !== 'number' || !Number.isSafeInteger(source.githubRunAttempt) || source.githubRunAttempt < 1 || source.githubRunAttempt > 999999) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source run attempt is invalid')
  }
  if (!redactedOrMatch(source.commit, /^[0-9a-fA-F]{7,64}$/)) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source commit is invalid')
  }
  if (!redactedOrMatch(source.event, /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source event is invalid')
  }
  if (typeof source.runner !== 'string' || source.runner.length === 0 || source.runner.length > 256 || /[\u0000-\u001f\u007f]/.test(source.runner)) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker source runner is invalid')
  }
  if (typeof raw.preparedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(raw.preparedAt) || !Number.isFinite(Date.parse(raw.preparedAt))) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker timestamp is invalid')
  }
  if (typeof raw.locationDigest !== 'string' || !/^[0-9a-f]{64}$/.test(raw.locationDigest) || raw.locationDigest !== expectedLocationDigest) {
    throw new ArtifactValidationFailure('location_mismatch', 'artifact marker is bound to a different directory')
  }
  if (typeof raw.fileCount !== 'number' || !Number.isSafeInteger(raw.fileCount) || raw.fileCount < 0) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file count is invalid')
  }
  if (typeof raw.totalBytes !== 'number' || !Number.isSafeInteger(raw.totalBytes) || raw.totalBytes < 0) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker total size is invalid')
  }
  if (typeof raw.contentDigest !== 'string' || !/^[0-9a-f]{64}$/.test(raw.contentDigest)) {
    throw new ArtifactValidationFailure('marker_invalid', 'artifact marker content digest is invalid')
  }
  if (!Array.isArray(raw.files)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file list is invalid')
  if (raw.files.length !== raw.fileCount) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file count does not match its file list')
  if (raw.files.length > SMOKE_ARTIFACT_LIMITS.artifactFiles) throw new ArtifactValidationFailure('limit_exceeded', 'artifact marker lists too many files')
  let previousPath: string | null = null
  let totalBytes = 0
  const seen = new Set<string>()
  for (const entry of raw.files) {
    if (!isRecord(entry)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file entry is invalid')
    for (const key of Object.keys(entry)) {
      if (!MARKER_FILE_KEYS.has(key)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file entry contains an unexpected field')
    }
    for (const key of MARKER_FILE_KEYS) {
      if (!(key in entry)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file entry is missing a required field')
    }
    if (typeof entry.path !== 'string' || !artifactAllowedFilePath(entry.path) || entry.path === SMOKE_ARTIFACT_MARKER_FILENAME) {
      throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file path is not allowlisted')
    }
    if (seen.has(entry.path)) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker contains a duplicate file path')
    seen.add(entry.path)
    if (previousPath !== null && !(previousPath < entry.path)) {
      throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file list is not sorted')
    }
    previousPath = entry.path
    if (typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > artifactFileLimit(entry.path)) {
      throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file size is invalid')
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new ArtifactValidationFailure('marker_invalid', 'artifact marker file digest is invalid')
    }
    totalBytes += entry.bytes
  }
  if (totalBytes > SMOKE_ARTIFACT_LIMITS.artifactTotalBytes) throw new ArtifactValidationFailure('limit_exceeded', 'artifact marker total size exceeds the limit')
  if (totalBytes !== raw.totalBytes) throw new ArtifactValidationFailure('marker_invalid', 'artifact marker total size does not match its file list')
  const computedDigest = smokeArtifactContentDigest(raw.files as unknown as MarkerFileEntry[])
  if (computedDigest !== raw.contentDigest) throw new ArtifactValidationFailure('digest_mismatch', 'artifact marker content digest does not match its file list')
  return raw as JsonObject
}

function validateSummaryAgainstMarker(summary: Record<string, unknown>, marker: JsonObject, actualFiles: string[]): void {
  if (summary.schemaVersion !== SMOKE_ARTIFACT_SCHEMA_VERSION) throw new ArtifactValidationFailure('summary_mismatch', 'summary schema version does not match')
  if (summary.kind !== SMOKE_ARTIFACT_KIND) throw new ArtifactValidationFailure('summary_mismatch', 'summary kind does not match')
  if (summary.artifactStatus !== marker.artifactStatus) throw new ArtifactValidationFailure('summary_mismatch', 'summary artifact status does not match the marker')
  if (summary.testStatus !== marker.testStatus) throw new ArtifactValidationFailure('summary_mismatch', 'summary test status does not match the marker')
  const summaryRunId = summary.runId === undefined ? null : summary.runId
  if (summaryRunId !== marker.runId) throw new ArtifactValidationFailure('summary_mismatch', 'summary run identity does not match the marker')
  if (!isRecord(summary.source)) throw new ArtifactValidationFailure('summary_mismatch', 'summary source is invalid')
  const markerSource = marker.source as Record<string, unknown>
  for (const key of MARKER_SOURCE_KEYS) {
    if (summary.source[key] !== markerSource[key]) throw new ArtifactValidationFailure('summary_mismatch', 'summary source does not match the marker')
  }
  if (!Array.isArray(summary.artifactFiles) || summary.artifactFiles.some(entry => typeof entry !== 'string')) {
    throw new ArtifactValidationFailure('summary_mismatch', 'summary artifact file list is invalid')
  }
  const listed = new Set(summary.artifactFiles as string[])
  if (listed.size !== summary.artifactFiles.length) throw new ArtifactValidationFailure('summary_mismatch', 'summary artifact file list contains duplicates')
  if (listed.size !== actualFiles.length || actualFiles.some(path => !listed.has(path))) {
    throw new ArtifactValidationFailure('summary_mismatch', 'summary artifact file list does not match the directory')
  }
  if (marker.artifactStatus === 'complete') {
    if (summary.complete !== true) throw new ArtifactValidationFailure('summary_mismatch', 'complete artifact summary is not marked complete')
    if (!Array.isArray(summary.errors) || summary.errors.length !== 0) {
      throw new ArtifactValidationFailure('summary_mismatch', 'complete artifact summary contains errors')
    }
    if (!actualFiles.includes('manifest.json')) throw new ArtifactValidationFailure('missing_entry', 'complete artifact is missing manifest.json')
    if (!actualFiles.some(path => path.startsWith('reports/'))) throw new ArtifactValidationFailure('missing_entry', 'complete artifact is missing shard reports')
  }
}

export function validatePreparedSmokeArtifact(rawPath: string, cwd = process.cwd()): ArtifactValidationResult {
  const fail = (reason: ArtifactValidationReason, detail: string, artifactPath: string | null = null): ArtifactValidationResult => ({
    ok: false, reason, detail, artifactPath, marker: null,
  })
  try {
    if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.trim().length === 0) {
      return fail('artifact_empty', 'artifact path is empty')
    }
    if (rawPath.length > 4096 || rawPath.includes('\0') || /[\u0000-\u001f\u007f]/.test(rawPath)) {
      return fail('artifact_invalid_path', 'artifact path is invalid')
    }
    if (!isAbsolute(rawPath)) return fail('artifact_relative', 'artifact path must be absolute')
    if (hasTraversalSegment(rawPath)) return fail('artifact_traversal', 'artifact path contains traversal segments')
    let resolvedCandidate: string
    try {
      resolvedCandidate = resolve(rawPath)
    } catch {
      return fail('artifact_invalid_path', 'artifact path is invalid')
    }
    if (resolvedCandidate === parsePath(resolvedCandidate).root || dirname(resolvedCandidate) === resolvedCandidate) {
      return fail('artifact_root', 'artifact path must not target a filesystem root')
    }
    try {
      validatePathString(rawPath, '--artifact')
    } catch {
      return fail('artifact_invalid_path', 'artifact path uses invalid platform characters')
    }
    let resolved: string
    try {
      resolved = validateDirectoryNotRoot(rawPath, '--artifact')
    } catch (error) {
      if (error instanceof SmokeArtifactError && error.code === 'path_escape') return fail('artifact_root', 'artifact path must not target a filesystem root')
      return fail('artifact_invalid_path', 'artifact path is invalid')
    }
    const workspaceRoots = collectWorkspaceRoots(cwd)
    const resolvedKey = canonicalKey(resolved)
    if (workspaceRoots.some(root => resolvedKey === root || pathInside(root, resolvedKey))) {
      return fail('artifact_in_workspace', 'artifact path must not be inside the repository workspace')
    }
    const tempRoots = collectTempRoots()
    if (!isInsideAnyRoot(tempRoots, resolved)) {
      return fail('artifact_not_temp', 'artifact path must be under the OS temp directory or RUNNER_TEMP')
    }
    let inspected: InspectedPath
    try {
      inspected = inspectNoLinks(resolved, cwd, { label: 'artifact directory', allowMissing: false, expect: 'dir' })
    } catch (error) {
      if (error instanceof SmokeArtifactError) {
        if (error.code === 'path_missing') return fail('artifact_missing', 'artifact directory does not exist')
        if (error.code === 'path_link') return fail('artifact_link', 'artifact directory is or contains a symbolic link or junction')
        if (error.code === 'path_type') return fail('artifact_not_directory', 'artifact path is not a directory')
        if (error.code === 'path_escape') return fail('artifact_escape', 'artifact directory resolves outside its expected location')
        if (error.code === 'path_unavailable') return fail('artifact_unavailable', 'artifact directory is unavailable')
      }
      return fail('artifact_invalid_path', 'artifact directory could not be inspected safely')
    }
    const rootInfo = inspected.info
    if (!inspected.exists || rootInfo === null || rootInfo === undefined || !rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      return fail('artifact_not_directory', 'artifact path is not a plain directory')
    }
    let real: string
    try {
      real = realpathSync.native(inspected.target)
    } catch {
      return fail('artifact_unavailable', 'artifact directory could not be resolved')
    }
    if (!isInsideAnyRoot(collectTempRoots(), real)) {
      return fail('artifact_not_temp', 'artifact directory resolves outside the temp roots')
    }
    const realKey = canonicalKey(real)
    if (collectWorkspaceRoots(cwd).some(root => realKey === root || pathInside(root, realKey))) {
      return fail('artifact_in_workspace', 'artifact directory resolves inside the repository workspace')
    }
    const scanned = scanArtifactTree(real)
    const filePaths = [...scanned.files.keys()].sort()
    if (filePaths.length > SMOKE_ARTIFACT_LIMITS.artifactFiles) {
      return fail('limit_exceeded', 'artifact contains too many files', real)
    }
    for (const relative of filePaths) {
      if (!artifactAllowedFilePath(relative)) {
        return fail('unexpected_entry', 'artifact contains an unexpected file', real)
      }
    }
    if (scanned.dirs.has('reports') && !filePaths.some(path => path.startsWith('reports/'))) {
      return fail('unexpected_entry', 'artifact contains an empty or unexpected reports directory', real)
    }
    for (const required of ['summary.json', 'summary.md', 'verify.log']) {
      if (!scanned.files.has(required)) return fail('missing_entry', 'artifact is missing a required file', real)
    }
    if (!scanned.files.has(SMOKE_ARTIFACT_MARKER_FILENAME)) return fail('marker_missing', 'artifact readiness marker is missing', real)
    let totalBytes = 0
    for (const size of scanned.files.values()) {
      totalBytes += size
      if (totalBytes > SMOKE_ARTIFACT_LIMITS.artifactTotalBytes) {
        return fail('limit_exceeded', 'artifact total size exceeds the limit', real)
      }
    }
    const markerBuffer = readArtifactFileBounded(real, SMOKE_ARTIFACT_MARKER_FILENAME, SMOKE_ARTIFACT_LIMITS.markerBytes)
    let markerParsed: unknown
    try {
      markerParsed = JSON.parse(markerBuffer.toString('utf8'))
    } catch {
      return fail('marker_invalid', 'artifact marker is not valid JSON', real)
    }
    const marker = validateMarkerObject(markerParsed, artifactLocationDigest(real))
    const markerFiles = marker.files as unknown as MarkerFileEntry[]
    const actualEntries: MarkerFileEntry[] = []
    const buffers = new Map<string, Buffer>()
    for (const relative of filePaths) {
      if (relative === SMOKE_ARTIFACT_MARKER_FILENAME) continue
      const buffer = readArtifactFileBounded(real, relative, artifactFileLimit(relative))
      buffers.set(relative, buffer)
      actualEntries.push({ path: relative, bytes: buffer.length, sha256: sha256Hex(buffer) })
    }
    if (markerFiles.length !== actualEntries.length) {
      return fail('unexpected_entry', 'artifact file set does not match the marker', real)
    }
    for (let index = 0; index < actualEntries.length; index++) {
      const expected = markerFiles[index]
      const actual = actualEntries[index]
      if (expected.path !== actual.path) return fail('marker_mismatch', 'artifact file set does not match the marker', real)
      if (expected.bytes !== actual.bytes || expected.sha256 !== actual.sha256) {
        return fail('hash_mismatch', 'artifact file content does not match the marker', real)
      }
    }
    if (smokeArtifactContentDigest(actualEntries) !== marker.contentDigest) {
      return fail('digest_mismatch', 'artifact content digest does not match the marker', real)
    }
    const summaryBuffer = buffers.get('summary.json')
    let summaryParsed: unknown
    try {
      summaryParsed = summaryBuffer !== undefined ? JSON.parse(summaryBuffer.toString('utf8')) : null
    } catch {
      return fail('summary_invalid', 'summary.json is not valid JSON', real)
    }
    if (!isRecord(summaryParsed)) return fail('summary_invalid', 'summary.json is not a JSON object', real)
    validateSummaryAgainstMarker(summaryParsed, marker, filePaths)
    const summaryMd = buffers.get('summary.md')
    if (summaryMd === undefined || summaryMd.length === 0) return fail('summary_invalid', 'summary.md is empty', real)
    const verifyLog = buffers.get('verify.log')
    if (verifyLog === undefined || verifyLog.length === 0) return fail('verify_log_invalid', 'verify.log is empty', real)
    if (buffers.has('manifest.json')) {
      let manifestParsed: unknown
      try {
        manifestParsed = JSON.parse((buffers.get('manifest.json') as Buffer).toString('utf8'))
      } catch {
        return fail('manifest_invalid', 'manifest.json is not valid JSON', real)
      }
      if (!isRecord(manifestParsed)) return fail('manifest_invalid', 'manifest.json is not a JSON object', real)
    }
    let reportCount = 0
    for (const entry of actualEntries) {
      if (!entry.path.startsWith('reports/')) continue
      reportCount++
      if (reportCount > SMOKE_ARTIFACT_LIMITS.reportFiles) return fail('limit_exceeded', 'artifact contains too many report files', real)
      const buffer = buffers.get(entry.path) as Buffer
      const lines = buffer.toString('utf8').split(/\r?\n/)
      let records = 0
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (line.length === 0) continue
        if (line.length > SMOKE_ARTIFACT_LIMITS.reportLineChars) return fail('reports_invalid', 'artifact report line exceeds the limit', real)
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          return fail('reports_invalid', 'artifact report contains invalid JSON', real)
        }
        if (!isRecord(parsed)) return fail('reports_invalid', 'artifact report line is not a JSON object', real)
        records++
      }
      if (records === 0) return fail('reports_invalid', 'artifact report is empty', real)
    }
    return { ok: true, reason: 'ok', detail: '', artifactPath: real, marker }
  } catch (error) {
    if (error instanceof ArtifactValidationFailure) return fail(error.reason, error.message)
    return fail('internal_error', 'artifact validation failed unexpectedly')
  }
}

function markerSourceFromSummary(summary: JsonObject): JsonObject | null {
  if (!isRecord(summary.source)) return null
  const source: JsonObject = {}
  for (const key of MARKER_SOURCE_KEYS) {
    const value = summary.source[key]
    if (typeof value !== 'string' && typeof value !== 'number') return null
    source[key] = value
  }
  return source
}

interface MarkerWriteOutcome {
  ok: boolean
  reason: ArtifactValidationReason
  detail: string
}

function writeMarkerAndVerify(artifactReal: string, cwd: string, summary: JsonObject): MarkerWriteOutcome {
  try {
    if (!Array.isArray(summary.artifactFiles) || summary.artifactFiles.some(entry => typeof entry !== 'string')) {
      throw new ArtifactValidationFailure('summary_invalid', 'summary artifact file list is invalid before marker creation')
    }
    const expected = new Set(summary.artifactFiles as string[])
    expected.delete(SMOKE_ARTIFACT_MARKER_FILENAME)
    const scanned = scanArtifactTree(artifactReal)
    if (scanned.files.has(SMOKE_ARTIFACT_MARKER_FILENAME)) {
      throw new ArtifactValidationFailure('unexpected_entry', 'artifact marker already exists before creation')
    }
    const actualPaths = [...scanned.files.keys()].sort()
    for (const relative of actualPaths) {
      if (!artifactAllowedFilePath(relative)) throw new ArtifactValidationFailure('unexpected_entry', 'artifact contains an unexpected file before marker creation')
    }
    if (actualPaths.length !== expected.size || actualPaths.some(path => !expected.has(path))) {
      throw new ArtifactValidationFailure('unexpected_entry', 'artifact file set does not match the prepared file list')
    }
    if (scanned.dirs.has('reports') && !actualPaths.some(path => path.startsWith('reports/'))) {
      throw new ArtifactValidationFailure('unexpected_entry', 'artifact contains an empty reports directory')
    }
    const entries: MarkerFileEntry[] = []
    for (const relative of actualPaths) {
      const buffer = readArtifactFileBounded(artifactReal, relative, artifactFileLimit(relative))
      if (buffer.length !== scanned.files.get(relative)) {
        throw new ArtifactValidationFailure('read_failed', 'artifact file changed during marker creation')
      }
      entries.push({ path: relative, bytes: buffer.length, sha256: sha256Hex(buffer) })
    }
    const source = markerSourceFromSummary(summary)
    if (source === null) throw new ArtifactValidationFailure('marker_invalid', 'artifact identity is incomplete')
    const artifactStatus = summary.artifactStatus
    if (artifactStatus !== 'complete' && artifactStatus !== 'incomplete') {
      throw new ArtifactValidationFailure('marker_invalid', 'artifact status is invalid')
    }
    const testStatus = summary.testStatus
    if (typeof testStatus !== 'string') throw new ArtifactValidationFailure('marker_invalid', 'artifact test status is invalid')
    const runId = summary.runId === undefined ? null : summary.runId
    if (runId !== null && typeof runId !== 'string') throw new ArtifactValidationFailure('marker_invalid', 'artifact run identity is invalid')
    const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    if (totalBytes > SMOKE_ARTIFACT_LIMITS.artifactTotalBytes) {
      throw new ArtifactValidationFailure('limit_exceeded', 'artifact total size exceeds the limit')
    }
    const marker: JsonObject = {
      schemaVersion: SMOKE_ARTIFACT_MARKER_SCHEMA_VERSION,
      kind: SMOKE_ARTIFACT_MARKER_KIND,
      artifactKind: SMOKE_ARTIFACT_KIND,
      preparationStatus: SMOKE_ARTIFACT_PREPARATION_STATUS,
      artifactStatus,
      diagnostic: artifactStatus === 'incomplete',
      testStatus,
      runId,
      source,
      preparedAt: new Date().toISOString(),
      locationDigest: artifactLocationDigest(artifactReal),
      fileCount: entries.length,
      totalBytes,
      contentDigest: smokeArtifactContentDigest(entries),
      files: entries as unknown as JsonValue,
    }
    const markerText = `${JSON.stringify(marker, null, 2)}\n`
    if (Buffer.byteLength(markerText, 'utf8') > SMOKE_ARTIFACT_LIMITS.markerBytes) {
      throw new ArtifactValidationFailure('marker_too_large', 'artifact marker exceeds its size limit')
    }
    writeExclusiveFile(artifactReal, SMOKE_ARTIFACT_MARKER_FILENAME, markerText)
    const validation = validatePreparedSmokeArtifact(artifactReal, cwd)
    if (!validation.ok) return { ok: false, reason: validation.reason, detail: validation.detail }
    return { ok: true, reason: 'ok', detail: '' }
  } catch (error) {
    if (error instanceof ArtifactValidationFailure) return { ok: false, reason: error.reason, detail: error.message }
    if (error instanceof SmokeArtifactError) return { ok: false, reason: 'marker_invalid', detail: error.message }
    return { ok: false, reason: 'internal_error', detail: 'artifact marker creation failed unexpectedly' }
  }
}

export function appendGithubKeyValues(rawPath: string, entries: Array<[string, string]>, ownedKeys: string[], cwd = process.cwd()): void {
  validatePathString(rawPath, '--github-output')
  const absolute = resolve(cwd, rawPath)
  const parent = dirname(absolute)
  const baseName = basename(absolute)
  if (absolute === parsePath(absolute).root || !baseName) {
    throw new SmokeArtifactError('--github-output must name a file, not a filesystem root', 'usage')
  }
  const formatted = entries.map(([key, value]) => {
    if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new SmokeArtifactError('GitHub output key is invalid', 'github_output_failed', 1)
    if (typeof value !== 'string' || value.length > 4096 || /[\r\n\u0000]/.test(value)) {
      throw new SmokeArtifactError('GitHub output value is invalid', 'github_output_failed', 1)
    }
    return `${key}=${value}\n`
  }).join('')
  inspectNoLinks(parent, cwd, { label: 'GitHub output parent directory', allowMissing: false, expect: 'dir' })
  let parentReal: string
  try {
    parentReal = realpathSync.native(parent)
  } catch (error) {
    throw new SmokeArtifactError(`unable to resolve GitHub output directory: ${errorMessage(error)}`, 'path_unavailable', 1)
  }
  const target = join(parentReal, baseName)
  let exists = false
  let existing = ''
  try {
    const info = lstatSync(target)
    exists = true
    if (info.isSymbolicLink()) throw new SmokeArtifactError('GitHub output path is a symbolic link or junction', 'path_link', 1)
    if (!info.isFile()) throw new SmokeArtifactError('GitHub output path is not a regular file', 'path_type', 1)
    if (info.nlink > 1) throw new SmokeArtifactError('GitHub output path has unexpected hard links', 'path_hardlink', 1)
    if (info.size > SMOKE_ARTIFACT_LIMITS.outputBytes) throw new SmokeArtifactError('GitHub output file exceeds its size limit', 'github_output_failed', 1)
  } catch (error) {
    if (error instanceof SmokeArtifactError) throw error
    if (errorCode(error) !== 'ENOENT') {
      throw new SmokeArtifactError(`unable to inspect GitHub output path: ${errorMessage(error)}`, 'path_unavailable', 1)
    }
  }
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
  if (exists) {
    let fd: number | null = null
    try {
      fd = openSync(target, constants.O_RDONLY | noFollow)
      const stats = fstatSync(fd)
      if (!stats.isFile()) throw new SmokeArtifactError('GitHub output path is not a regular file', 'path_type', 1)
      if (stats.nlink > 1) throw new SmokeArtifactError('GitHub output path has unexpected hard links', 'path_hardlink', 1)
      if (stats.size > SMOKE_ARTIFACT_LIMITS.outputBytes) throw new SmokeArtifactError('GitHub output file exceeds its size limit', 'github_output_failed', 1)
      const buffer = Buffer.alloc(stats.size)
      let offset = 0
      while (offset < stats.size) {
        const count = readSync(fd, buffer, offset, stats.size - offset, offset)
        if (count <= 0) break
        offset += count
      }
      existing = buffer.subarray(0, offset).toString('utf8')
    } catch (error) {
      if (error instanceof SmokeArtifactError) throw error
      throw new SmokeArtifactError(`unable to read GitHub output file: ${errorMessage(error)}`, 'github_output_failed', 1)
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch {}
      }
    }
  }
  let staleFound = false
  const keptLines: string[] = []
  if (existing.length > 0) {
    for (const line of existing.split('\n')) {
      const withoutCr = line.endsWith('\r') ? line.slice(0, -1) : line
      if (ownedKeys.some(key => withoutCr.startsWith(`${key}=`))) {
        staleFound = true
        continue
      }
      keptLines.push(line)
    }
  }
  let payload: string
  let truncate = false
  if (staleFound) {
    let baseText = keptLines.join('\n')
    if (baseText.length > 0 && !baseText.endsWith('\n')) baseText += '\n'
    payload = `${baseText}${formatted}`
    truncate = true
  } else {
    const needsNewline = existing.length > 0 && !existing.endsWith('\n')
    payload = `${needsNewline ? '\n' : ''}${formatted}`
  }
  let fd: number | null = null
  try {
    const flags = !exists
      ? constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow
      : truncate
        ? constants.O_WRONLY | noFollow
        : constants.O_WRONLY | constants.O_APPEND | noFollow
    fd = openSync(target, flags, 0o644)
    if (truncate) ftruncateSync(fd, 0)
    const data = Buffer.from(payload, 'utf8')
    let offset = 0
    while (offset < data.length) {
      const written = writeSync(fd, data, offset, data.length - offset)
      if (written <= 0) throw new Error('write returned no progress')
      offset += written
    }
  } catch (error) {
    if (error instanceof SmokeArtifactError) throw error
    throw new SmokeArtifactError(`unable to write GitHub output: ${errorMessage(error)}`, 'github_output_failed', 1)
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}

export function prepareSmokeArtifact(args: PrepareArtifactArgs): ArtifactWriteResult {
  const cwd = args.cwd || process.cwd()
  let run: { rawResolved: string; real: string } | null = null
  let runError: string | null = null
  let runUnsafe = false
  try {
    run = validateRunDirectory(args.runDir, cwd)
  } catch (error) {
    if (!(error instanceof SmokeArtifactError)) throw error
    runError = error.message
    runUnsafe = error.code !== 'path_missing'
  }
  const lexicalRunResolved = (() => {
    try {
      validatePathString(args.runDir, '--run')
      return resolve(cwd, args.runDir)
    } catch {
      return null
    }
  })()
  const runHint = run ?? (lexicalRunResolved !== null
    ? { rawResolved: lexicalRunResolved, real: lexicalRunResolved }
    : null)
  // Artifact path validation and exclusive creation happen before any evidence
  // is read. A nested artifact path inside the run directory is rejected.
  const artifact = prepareFreshArtifactDirectory(args.artifactDir, cwd, runHint)
  const errors: string[] = []
  if (runError !== null) pushError(errors, `run directory was rejected: ${runError}`)

  const initialSanitizer = buildStringSanitizer(buildRootTokens(artifact, run ?? runHint, null))
  let rawManifest: Record<string, unknown> | null = null
  let manifestParseError: string | null = null
  let manifestUnsafe = false
  let sanitizer = initialSanitizer
  let manifestValid = false
  let manifestRunId: string | null = null
  let manifestStatus: string | null = null
  let manifestComplete = false
  const manifestErrors: string[] = []
  if (run !== null) {
    try {
      const read = readRunFile(run, 'manifest.json', 'manifest.json', SMOKE_ARTIFACT_LIMITS.manifestBytes)
      let parsed: unknown
      try {
        parsed = JSON.parse(read.text)
      } catch (error) {
        throw new SmokeArtifactError(`manifest.json is not valid JSON: ${errorMessage(error)}`, 'manifest_invalid')
      }
      if (!isRecord(parsed)) throw new SmokeArtifactError('manifest.json top level is not a JSON object', 'manifest_invalid')
      rawManifest = parsed
    } catch (error) {
      if (!(error instanceof SmokeArtifactError) || isUnsafeInputCode(error.code)) manifestUnsafe = true
      manifestParseError = error instanceof SmokeArtifactError ? error.message : `manifest.json could not be read: ${errorMessage(error)}`
      pushError(errors, manifestParseError)
    }
  }
  if (rawManifest !== null) {
    const manifestRoot = asString(rawManifest.root)
    sanitizer = buildStringSanitizer(buildRootTokens(artifact, run, manifestRoot))
    const validation = validateManifest(rawManifest, manifestErrors)
    manifestValid = manifestErrors.length === 0
    manifestRunId = validation.runId
    manifestStatus = validation.status
    manifestComplete = manifestValid && validation.complete
    for (const error of manifestErrors) pushError(errors, error)
  }

  const reportState: ReportSummary = run !== null
    ? processReports(run, rawManifest, sanitizer)
    : {
      reports: [],
      counts: { files: 0, suites: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
      failures: [], failureCount: 0, reportFailure: false, reportDurationMs: null, errors: [], unsafeInput: false,
    }
  if (run === null) pushError(reportState.errors, 'shard reports were not inspected because the run directory is unavailable')
  for (const error of reportState.errors) pushError(errors, error)

  let sanitizedManifest: JsonObject | null = null
  if (rawManifest !== null) {
    try {
      sanitizedManifest = sanitizeJsonValue(filterAllowlistedManifest(rawManifest), sanitizer) as JsonObject
    } catch (error) {
      pushError(errors, `manifest.json could not be sanitized: ${errorMessage(error)}`)
    }
  }
  if (manifestStatus === 'passed' && reportState.reportFailure) {
    pushError(errors, 'manifest reports a passed run but the structured report contains failures or a failed completion')
  }

  const verifyLog = processVerifyLog(
    run ?? { rawResolved: lexicalRunResolved ?? artifact.rawResolved, real: lexicalRunResolved ?? artifact.rawResolved },
    rawManifest,
    sanitizer,
    errors,
    reportState.reports,
    reportState.counts,
    run !== null,
  )

  const cleanup = deriveCleanup(rawManifest)
  const cleanupFailed = cleanup.known && cleanup.ok === false
  const qualification = deriveQualification(rawManifest)
  const sumShardMs = sanitizedSumShardDuration(rawManifest)
  const runDurationMs = numericOrNull(rawManifest?.durationMs) ?? numericOrNull(rawManifest?.wallMs)
  const testDurationMs = sumShardMs ?? reportState.reportDurationMs
  const unsafeInput = runUnsafe || manifestUnsafe || reportState.unsafeInput || verifyLog.unsafeInput
  if (unsafeInput && errors.length === 0) {
    pushError(errors, 'unsafe or link-based input evidence was rejected')
  }
  const artifactFiles: string[] = []
  let artifactWriteFailed = false
  let artifactComplete = run !== null
    && manifestParseError === null
    && manifestValid
    && manifestComplete
    && reportState.errors.length === 0
    && reportState.reports.length > 0
    && errors.length === 0
    && !(manifestStatus === 'passed' && reportState.reportFailure)

  // Write the sanitized allowlisted evidence. Every write is exclusive (wx)
  // so an existing file can never be overwritten.
  if (sanitizedManifest !== null) {
    try {
      const relative = writeExclusiveFile(artifact.real, 'manifest.json', `${JSON.stringify(sanitizedManifest, null, 2)}\n`)
      artifactFiles.push(relative)
    } catch (error) {
      artifactWriteFailed = true
      pushError(errors, errorMessage(error))
    }
  }
  for (const report of reportState.reports) {
    if (report.content.length === 0) continue
    try {
      const relative = writeExclusiveFile(artifact.real, report.relative, report.content)
      artifactFiles.push(relative)
    } catch (error) {
      artifactWriteFailed = true
      pushError(errors, errorMessage(error))
    }
  }
  try {
    const relative = writeExclusiveFile(artifact.real, 'verify.log', verifyLog.content)
    artifactFiles.push(relative)
  } catch (error) {
    artifactWriteFailed = true
    pushError(errors, errorMessage(error))
  }
  artifactComplete = artifactComplete && errors.length === 0
  const artifactStatus: 'complete' | 'incomplete' = artifactComplete ? 'complete' : 'incomplete'
  const testStatus = computeTestStatus(manifestStatus, manifestComplete, artifactComplete, errors, reportState.reportFailure || cleanupFailed)

  const safeFailures = reportState.failures as unknown as JsonValue
  const summaryRaw: Record<string, unknown> = {
    schemaVersion: SMOKE_ARTIFACT_SCHEMA_VERSION,
    kind: SMOKE_ARTIFACT_KIND,
    manifestSchemaVersion: BROWSER_TEST_MANIFEST_SCHEMA_VERSION,
    reportSchemaVersion: BROWSER_TEST_REPORT_SCHEMA_VERSION,
    artifactStatus,
    generatedAt: new Date().toISOString(),
    source: {
      githubRunId: args.githubRunId,
      githubRunAttempt: args.githubRunAttempt,
      commit: args.commit,
      event: args.event,
      runner: args.runner,
    },
    artifactPath: artifact.real,
    runId: manifestRunId ?? stringOrNull(rawManifest?.runId),
    status: testStatus,
    testStatus,
    runStatus: manifestStatus,
    recordedRunStatus: manifestStatus,
    exitCode: numericOrNull(rawManifest?.exitCode),
    complete: manifestComplete && artifactComplete,
    mode: stringOrNull(rawManifest?.mode),
    qualification,
    files: summarizeFiles(rawManifest, sanitizedManifest),
    digests: {
      productDigest: stringOrNull(rawManifest?.productDigest),
      fileSetSha256: stringOrNull(rawManifest?.fileSetSha256),
      fileHashes: sanitizedManifest?.fileHashes ?? null,
      manifestDigests: sanitizedManifest?.digests ?? null,
      selection: sanitizedManifest !== null && isRecord(sanitizedManifest.selection) ? sanitizedManifest.selection.digests ?? null : null,
    },
    counts: reportState.counts,
    acceptance: sanitizedManifest?.acceptance ?? null,
    selection: sanitizedManifest?.selection ?? null,
    cleanup: {
      ok: cleanup.ok,
      errors: cleanup.errors,
      manifest: sanitizedManifest?.cleanup ?? null,
      records: sanitizedManifest?.cleanups ?? null,
    },
    verify: {
      status: verifyLog.status,
      logMode: verifyLog.logMode,
      logFile: 'verify.log',
      record: sanitizedManifest?.verify ?? null,
    },
    reports: reportState.reports.map(report => ({
      file: report.relative,
      records: report.records,
      malformedLines: report.malformedLines,
      runCompleteSeen: report.runCompleteSeen,
      complete: report.complete,
      success: report.success,
      durationMs: report.durationMs,
    })),
    durations: {
      runMs: runDurationMs,
      wallMs: numericOrNull(rawManifest?.wallMs),
      sumShardMs,
      reportMs: reportState.reportDurationMs,
      testMs: testDurationMs,
    },
    failureCount: reportState.failureCount,
    failures: safeFailures,
    manifestErrors: sanitizedManifest?.errors ?? [],
    manifestParseError,
    errors,
    error: errors[0] ?? null,
    artifactFiles,
  }
  const safeSummary = sanitizeJsonValue(summaryRaw, sanitizer) as JsonObject
  const markerPlanned = !unsafeInput
  const artifactFilesWithSummary = [
    ...artifactFiles,
    'summary.json',
    'summary.md',
    ...(markerPlanned ? [SMOKE_ARTIFACT_MARKER_FILENAME] : []),
  ]
  safeSummary.artifactFiles = artifactFilesWithSummary
  let summaryWriteError: string | null = null
  try {
    writeExclusiveFile(artifact.real, 'summary.json', `${JSON.stringify(safeSummary, null, 2)}\n`)
  } catch (error) {
    summaryWriteError = errorMessage(error)
    artifactWriteFailed = true
  }
  if (summaryWriteError === null) {
    try {
      writeExclusiveFile(artifact.real, 'summary.md', buildSafeSummaryMarkdown(safeSummary))
    } catch (error) {
      summaryWriteError = errorMessage(error)
      artifactWriteFailed = true
    }
  }
  let finalErrors = errors
  let finalSummary = safeSummary
  let exitCode = artifactStatus === 'complete' ? 0 : 1
  if (summaryWriteError !== null) {
    finalErrors = [...errors, `summary could not be written: ${summaryWriteError}`]
    finalSummary = { ...safeSummary, artifactStatus: 'incomplete', testStatus: computeTestStatus(manifestStatus, manifestComplete, false, finalErrors, reportState.reportFailure), errors: finalErrors, error: finalErrors[0] ?? null }
    exitCode = 1
  }
  let githubSummaryError: string | null = null
  if (args.githubSummary !== null) {
    try {
      appendGithubSummary(args.githubSummary, buildGithubSummaryText(finalSummary, args.artifactDir), cwd)
    } catch (error) {
      githubSummaryError = errorMessage(error)
      finalErrors = [...finalErrors, `GitHub summary append failed: ${githubSummaryError}`]
      exitCode = 1
      console.error(`error: ${githubSummaryError}`)
    }
  }
  let artifactReady = false
  if (!unsafeInput && !artifactWriteFailed && summaryWriteError === null && githubSummaryError === null) {
    const markerOutcome = writeMarkerAndVerify(artifact.real, cwd, finalSummary)
    if (markerOutcome.ok) {
      artifactReady = true
    } else {
      finalErrors = [...finalErrors, `artifact readiness marker failed: ${markerOutcome.reason}: ${markerOutcome.detail}`]
      exitCode = 1
    }
  } else {
    exitCode = 1
  }
  return {
    exitCode,
    artifactStatus: finalSummary.artifactStatus === 'complete' ? 'complete' : 'incomplete',
    summary: finalSummary,
    errors: finalErrors,
    artifactPath: artifact.real,
    artifactReady,
  }
}

export const PREPARE_SMOKE_ARTIFACT_USAGE = `Usage: node scripts/prepare-smoke-artifact.ts --run <runDir> --artifact <artifactDir> --github-run-id <id> --github-run-attempt <n> --commit <sha> --event <name> --runner <name> [--github-summary <file>] [--github-output <file>]

Creates a fresh, minimal, sanitized smoke artifact under the OS temp directory
or RUNNER_TEMP (summary.json, summary.md, manifest.json, reports/*.jsonl,
verify.log, and .smoke-artifact-ready.json). Never copies raw logs, profiles,
temporary directories, environment dumps, or user data. Exit 0 only when a
complete artifact was prepared; the recorded test run itself may still have
failed. When --github-output is provided, artifact_ready=true and artifact_path
are written only after the readiness marker and exact file set validate.
`

const PREPARE_OUTPUT_KEYS = ['artifact_ready', 'artifact_path']

function findGithubOutputArg(argv: string[]): string | null {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--github-output') {
      const value = argv[index + 1]
      return typeof value === 'string' && value.trim().length > 0 ? value : null
    }
    if (arg.startsWith('--github-output=')) {
      const value = arg.slice('--github-output='.length)
      return value.trim().length > 0 ? value : null
    }
  }
  return null
}

function writePrepareOutput(githubOutput: string | null, ready: boolean, artifactPath: string | null): boolean {
  if (githubOutput === null) return true
  const entries: Array<[string, string]> = ready && artifactPath !== null
    ? [['artifact_ready', 'true'], ['artifact_path', artifactPath]]
    : [['artifact_ready', 'false']]
  try {
    appendGithubKeyValues(githubOutput, entries, PREPARE_OUTPUT_KEYS, process.cwd())
    return true
  } catch (error) {
    console.error(`error: ${errorMessage(error)}`)
    return false
  }
}

export function runPrepareCli(argv: string[]): number {
  let parsedOutput: string | null = null
  try {
    const args = parsePrepareArgs(argv)
    if ('help' in args && args.help) {
      console.log(PREPARE_SMOKE_ARTIFACT_USAGE)
      return 0
    }
    parsedOutput = args.githubOutput
    const result = prepareSmokeArtifact(args)
    console.log(`artifact: ${result.artifactPath}`)
    console.log(`artifactStatus: ${result.artifactStatus}`)
    console.log(`testStatus: ${String(result.summary.testStatus ?? 'unknown')}`)
    console.log(`artifactReady: ${result.artifactReady ? 'true' : 'false'}`)
    for (const error of result.errors) console.error(`error: ${error}`)
    const outputOk = writePrepareOutput(args.githubOutput, result.artifactReady, result.artifactPath)
    if (!outputOk) return result.exitCode === 0 ? 1 : result.exitCode
    if (result.exitCode === 0 && !result.artifactReady) return 1
    return result.exitCode
  } catch (error) {
    const outputPath = parsedOutput ?? findGithubOutputArg(argv)
    writePrepareOutput(outputPath, false, null)
    if (error instanceof SmokeArtifactError) {
      console.error(`error: ${error.message}`)
      if (error.code === 'usage') console.error(PREPARE_SMOKE_ARTIFACT_USAGE)
      return error.exitCode === 0 ? 1 : error.exitCode
    }
    console.error(`error: ${errorMessage(error)}`)
    return 1
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const left = realpathSync.native(resolve(entry))
    const right = realpathSync.native(fileURLToPath(import.meta.url))
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
  } catch {
    return resolve(entry) === resolve(fileURLToPath(import.meta.url))
  }
}

if (isMainModule()) {
  process.exitCode = runPrepareCli(process.argv.slice(2))
}

