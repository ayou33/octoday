/**
 * Native `node --test` entry wrapper used by `pnpm test`.
 *
 * It preserves Node's native test discovery, file-level child isolation,
 * default file concurrency, exit code, and inherited stdout/stderr by spawning
 * the same `node --test` runner with the same target patterns. Its only job is
 * to give the regression test files an owned resource registry directory
 * (OCTODAY_TEST_RESOURCE_DIR) and, after the native runner exits, sweep
 * temporary resources that were recorded by test file processes that died
 * abruptly (SIGKILL, native abort, hard termination) before their JavaScript
 * `exit` hooks could run. Only resources recorded in this invocation's own
 * temporary registry are considered; no global process, temp-directory, or
 * unrelated path is scanned or killed.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  accessSync, closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdtempSync, openSync,
  readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BROWSER_TEST_REPORT_SCHEMA_VERSION, canonicalFilesystemPath } from './browser-test-report-shared.ts'
import { inspectShardReport, type ShardReportInspection } from './browser-tests-core.ts'
import { sweepResourceRecords } from './test-resource-registry.ts'

export const DEFAULT_TEST_TARGETS = ['tests/*.test.ts', 'verification/collaboration/*.test.ts']
const REGISTRY_PREFIX = 'octoday-regression-'

export class RegressionWrapperUsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegressionWrapperUsageError'
  }
}

export interface RegressionWrapperArgs {
  targets: string[]
  evidenceFile: string | null
}

/**
 * Parses only the wrapper-owned `--evidence` option and passes every other
 * argument (native Node options, globs, explicit targets) through unchanged.
 */
export function parseRegressionWrapperArgs(argv: string[]): RegressionWrapperArgs {
  const targets: string[] = []
  let evidenceFile: string | null = null
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--') {
      targets.push(...argv.slice(index))
      break
    }
    if (arg === '--evidence') {
      if (evidenceFile !== null) throw new RegressionWrapperUsageError('--evidence may be provided only once')
      if (index + 1 >= argv.length) throw new RegressionWrapperUsageError('--evidence requires a file path')
      const value = argv[++index]
      if (value.length === 0) throw new RegressionWrapperUsageError('--evidence requires a non-empty file path')
      if (value.startsWith('--')) throw new RegressionWrapperUsageError('--evidence requires a file path before the next option')
      evidenceFile = value
      continue
    }
    if (arg.startsWith('--evidence=')) {
      if (evidenceFile !== null) throw new RegressionWrapperUsageError('--evidence may be provided only once')
      const value = arg.slice('--evidence='.length)
      if (value.length === 0) throw new RegressionWrapperUsageError('--evidence requires a non-empty file path')
      evidenceFile = value
      continue
    }
    targets.push(arg)
  }
  return {
    targets: targets.length > 0 ? targets : [...DEFAULT_TEST_TARGETS],
    evidenceFile,
  }
}

interface OwnedRecordSummary {
  runId: string
  shardId: string | null
  ownerPid: number
  path: string
}

export interface RegressionCleanupSummary {
  removed: string[]
  absent: string[]
  skipped: string[]
  errors: string[]
  residualRecords: string[]
  registryRemoved: boolean
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function readRegistryRecords(registryDir: string): { records: OwnedRecordSummary[]; invalid: string[] } {
  const records: OwnedRecordSummary[] = []
  const invalid: string[] = []
  let names: string[]
  try {
    names = readdirSync(registryDir).filter(name => name.endsWith('.json')).sort()
  } catch {
    return { records, invalid }
  }
  for (const name of names) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(registryDir, name), 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('record is not an object')
      const raw = parsed as Record<string, unknown>
      if (raw.version !== 1 || typeof raw.runId !== 'string' || raw.runId.length === 0
        || (raw.shardId !== null && typeof raw.shardId !== 'string')
        || typeof raw.ownerPid !== 'number' || !Number.isInteger(raw.ownerPid)
        || typeof raw.path !== 'string' || raw.path.length === 0) {
        throw new Error('record schema is invalid')
      }
      records.push({
        runId: raw.runId,
        shardId: raw.shardId as string | null,
        ownerPid: raw.ownerPid,
        path: raw.path,
      })
    } catch (error) {
      invalid.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { records, invalid }
}

/**
 * Sweeps only resources recorded in the given wrapper-owned registry directory.
 * Records whose owner process is still alive are left untouched. Valid paths are
 * removed through the shared registry sweep (which enforces temp-root and
 * symlink/junction safety and exact run/shard ownership).
 */
export function sweepRegressionResources(registryDir: string): RegressionCleanupSummary {
  const removed = new Set<string>()
  const absent = new Set<string>()
  const skipped = new Set<string>()
  const errors = new Set<string>()
  const { records, invalid } = readRegistryRecords(registryDir)
  for (const problem of invalid) errors.add(`invalid ownership record: ${problem}`)
  const groups = new Map<string, { runId: string; shardId: string | null; records: OwnedRecordSummary[] }>()
  for (const record of records) {
    const key = JSON.stringify([record.runId, record.shardId])
    const group = groups.get(key) ?? { runId: record.runId, shardId: record.shardId, records: [] }
    group.records.push(record)
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    const alive = group.records.filter(record => isProcessAlive(record.ownerPid))
    if (alive.length > 0) {
      for (const record of alive) skipped.add(`${record.path} (owner pid ${record.ownerPid} still alive)`)
      continue
    }
    const result = sweepResourceRecords(registryDir, { runId: group.runId, shardId: group.shardId })
    for (const item of result.removed) removed.add(item)
    for (const item of result.absent) absent.add(item)
    for (const item of result.errors) errors.add(`${item.path}: ${item.error}`)
    for (const item of result.skipped) {
      if (item.reason === 'owned by another run or shard') continue
      skipped.add(`${item.path} (${item.reason})`)
    }
  }
  let residualRecords: string[] = []
  try {
    residualRecords = readdirSync(registryDir).filter(name => name.endsWith('.json')).sort()
  } catch {
    residualRecords = []
  }
  let registryRemoved = false
  if (residualRecords.length === 0) {
    try {
      rmSync(registryDir, { recursive: true, force: true })
      registryRemoved = true
    } catch (error) {
      errors.add(`unable to remove registry directory: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return {
    removed: [...removed].sort(),
    absent: [...absent].sort(),
    skipped: [...skipped].sort(),
    errors: [...errors].sort(),
    residualRecords,
    registryRemoved,
  }
}

function reportCleanupProblems(registryDir: string, summary: RegressionCleanupSummary): void {
  if (summary.errors.length === 0 && summary.skipped.length === 0 && summary.residualRecords.length === 0) return
  console.error(
    `[run-regression-tests] owned resource cleanup left ${summary.residualRecords.length} registry record(s) in ${registryDir}`
    + ` (removed ${summary.removed.length}, absent ${summary.absent.length}, skipped ${summary.skipped.length}, errors ${summary.errors.length})`,
  )
  for (const entry of [...summary.errors, ...summary.skipped].slice(0, 10)) console.error(`  - ${entry}`)
  if (summary.errors.length + summary.skipped.length > 10) {
    console.error(`  - ... (${summary.errors.length + summary.skipped.length} items total)`)
  }
}

export interface RegressionEvidenceCleanup extends RegressionCleanupSummary {
  ok: boolean
}

export interface WrapperEvidenceRecord {
  type: 'wrapper_complete'
  schemaVersion: number
  runId: string
  complete: true
  exitCode: number | null
  signal: string | null
  durationMs: number
  finishedAt: string
  cleanup: RegressionEvidenceCleanup
}

export function cleanupIsClean(summary: RegressionCleanupSummary): boolean {
  return summary.errors.length === 0
    && summary.skipped.length === 0
    && summary.residualRecords.length === 0
    && summary.registryRemoved
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const PROTECTED_EVIDENCE_DIRECTORIES = new Set([
  '.git', '.github', 'src', 'server', 'shared', 'tests', 'scripts', 'docs', 'dist', 'node_modules', '.octoday',
])
const PROTECTED_EVIDENCE_SUBDIRECTORIES = ['verification/collaboration'] as const
const PROTECTED_EVIDENCE_FILES = new Set([
  'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'pnpm-workspace.yaml',
  'vite.config.ts', 'tsconfig.json', 'index.html', '.gitignore', '.gitattributes', '.npmrc',
  '.nvmrc', '.editorconfig', '.octoday.preferences.json', 'README.md', 'README.zh-CN.md',
  'AGENTS.md', 'CLAUDE.md',
])

export interface RegressionEvidenceTarget {
  display: string
  targetPath: string
  parentDir: string
  baseName: string
}

interface FileIdentity {
  dev: number
  ino: number
  birthtimeMs: number
}

interface PreparedEvidence extends RegressionEvidenceTarget {
  tempDir: string
  tempFile: string
  dirIdentity: FileIdentity
  tempIdentity: FileIdentity
  scratchRemoved: boolean
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function caseInsensitivePaths(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin'
}

function comparablePath(value: string): string {
  const resolved = resolve(value)
  return caseInsensitivePaths() ? resolved.toLowerCase() : resolved
}

function isPathInsideOrEqual(parent: string, child: string): boolean {
  const parentKey = comparablePath(parent)
  const childKey = comparablePath(child)
  if (parentKey === childKey) return true
  const prefix = parentKey.endsWith(sep) ? parentKey : `${parentKey}${sep}`
  return childKey.startsWith(prefix)
}

function lexicalRelative(parent: string, child: string): string | null {
  const raw = relative(resolve(parent), resolve(child))
  if (raw === '') return ''
  if (isAbsolute(raw)) return null
  const rel = raw.replace(/\\/g, '/')
  if (rel === '..' || rel.startsWith('../')) return null
  return rel
}

function evidenceAliasKey(name: string): string {
  let key = caseInsensitivePaths() ? name.toLowerCase() : name
  if (process.platform === 'win32') key = key.replace(/[. ]+$/g, '')
  return key
}

function findProjectRoot(start: string): string {
  const initial = resolve(start)
  let current = initial
  for (;;) {
    try {
      if (existsSync(join(current, '.git'))) return current
    } catch {
      // Continue walking upward; the lexical start directory remains the fallback root.
    }
    const parent = dirname(current)
    if (parent === current) return initial
    current = parent
  }
}

function assertEvidenceTargetAllowed(absolute: string, display: string, projectRoot: string): void {
  const segments = absolute.split(/[\\/]+/).filter(segment => segment.length > 0)
  if (segments.some(segment => segment.toLowerCase() === '.git')) {
    throw new Error(`evidence path must not target Git internals: ${display}`)
  }
  const rel = lexicalRelative(projectRoot, absolute)
  if (rel === null) return
  if (rel === '') throw new Error(`evidence path must not target the repository root: ${display}`)
  const parts = rel.split('/').filter(part => part.length > 0)
  const first = parts[0] ?? ''
  const firstKey = caseInsensitivePaths() ? first.toLowerCase() : first
  if (PROTECTED_EVIDENCE_DIRECTORIES.has(firstKey)) {
    throw new Error(`evidence path targets protected source/config directory ${first}/: ${display}`)
  }
  const relKey = caseInsensitivePaths() ? rel.toLowerCase() : rel
  for (const protectedSub of PROTECTED_EVIDENCE_SUBDIRECTORIES) {
    if (relKey === protectedSub || relKey.startsWith(`${protectedSub}/`)) {
      throw new Error(`evidence path targets protected directory ${protectedSub}/: ${display}`)
    }
  }
  const isProtectedFile = PROTECTED_EVIDENCE_FILES.has(rel)
    || (caseInsensitivePaths() && [...PROTECTED_EVIDENCE_FILES].some(file => file.toLowerCase() === relKey))
  if (isProtectedFile) {
    throw new Error(`evidence path targets protected source/config file ${rel}: ${display}`)
  }
}

function evidenceScanAnchor(absolute: string, cwd: string): string {
  const candidates: string[] = []
  for (const raw of [tmpdir(), cwd]) {
    const resolved = resolve(raw)
    candidates.push(resolved)
    try { candidates.push(realpathSync.native(resolved)) } catch {}
  }
  let best: string | null = null
  for (const candidate of candidates) {
    if (!isPathInsideOrEqual(candidate, absolute)) continue
    if (best === null || candidate.length > best.length) best = candidate
  }
  if (best !== null) return best
  const root = parsePath(absolute).root
  return root.length > 0 ? root : absolute
}

function assertNoEvidenceLinkComponents(absolute: string, display: string, cwd: string): void {
  const anchor = evidenceScanAnchor(absolute, cwd)
  const rel = lexicalRelative(anchor, absolute)
  const parts = rel !== null && rel.length > 0 ? rel.split('/').filter(part => part.length > 0) : []
  let current = anchor
  for (let index = -1; index < parts.length; index++) {
    if (index >= 0) current = join(current, parts[index])
    let info: ReturnType<typeof lstatSync>
    try {
      info = lstatSync(current)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') break
      if (code === 'ENOTDIR') throw new Error(`evidence parent path is not a directory: ${current}`)
      throw new Error(`unable to inspect evidence path ${display}: ${errorMessage(error)}`)
    }
    if (info.isSymbolicLink()) {
      if (index === parts.length - 1) throw new Error(`evidence path is a symbolic link or junction: ${display}`)
      throw new Error(`evidence path contains a symbolic link or junction component: ${display}`)
    }
    if (!info.isDirectory() && index < parts.length - 1) {
      throw new Error(`evidence parent path is not a directory: ${current}`)
    }
  }
}

/**
 * Validates an evidence destination without creating or modifying anything.
 * The destination must be a brand-new regular file path inside an existing,
 * writable, link-free parent directory; existing files (regular, empty, old
 * evidence, corrupt), directories, links, hard links, Git internals, and
 * protected source/config paths are rejected.
 */
export function resolveEvidenceTarget(rawValue: string, options: { cwd?: string; projectRoot?: string } = {}): RegressionEvidenceTarget {
  if (typeof rawValue !== 'string' || rawValue.length === 0) {
    throw new Error('evidence path must be a non-empty string')
  }
  if (rawValue.includes('\0')) throw new Error('evidence path contains a NUL byte')
  if (rawValue.trim().length === 0) throw new Error('evidence path must not be blank')
  const cwd = resolve(options.cwd ?? process.cwd())
  const absolute = resolve(cwd, rawValue)
  const rootPath = parsePath(absolute).root
  if (absolute === rootPath || dirname(absolute) === absolute) {
    throw new Error(`evidence path must not target a filesystem root: ${rawValue}`)
  }
  if (/[\\/]$/.test(rawValue)) {
    throw new Error(`evidence path must name a file, not a directory: ${rawValue}`)
  }
  const baseName = basename(absolute)
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new Error(`evidence path does not name a file: ${rawValue}`)
  }
  if (process.platform === 'win32') {
    if (/[. ]$/.test(baseName)) {
      throw new Error(`evidence file name must not end with a dot or space on Windows: ${rawValue}`)
    }
    if (WINDOWS_RESERVED_NAME.test(baseName)) {
      throw new Error(`evidence file name is reserved on Windows: ${rawValue}`)
    }
    if (/[<>:"|?*\u0000-\u001f]/.test(baseName)) {
      throw new Error(`evidence file name contains invalid Windows characters: ${rawValue}`)
    }
  } else if (/[\u0000-\u001f]/.test(baseName)) {
    throw new Error(`evidence file name contains control characters: ${rawValue}`)
  }
  const projectRoot = resolve(options.projectRoot ?? findProjectRoot(cwd))
  assertEvidenceTargetAllowed(absolute, rawValue, projectRoot)
  assertNoEvidenceLinkComponents(absolute, rawValue, cwd)
  const parent = dirname(absolute)
  let parentInfo: ReturnType<typeof statSync>
  try {
    parentInfo = statSync(parent)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new Error(`evidence parent directory does not exist: ${parent}`)
    if (code === 'ENOTDIR') throw new Error(`evidence parent path is not a directory: ${parent}`)
    throw new Error(`unable to inspect evidence parent directory ${parent}: ${errorMessage(error)}`)
  }
  if (!parentInfo.isDirectory()) throw new Error(`evidence parent path is not a directory: ${parent}`)
  try {
    accessSync(parent, constants.W_OK)
  } catch (error) {
    throw new Error(`evidence parent directory is not writable: ${parent} (${errorMessage(error)})`)
  }
  let targetInfo: ReturnType<typeof lstatSync> | null = null
  try {
    targetInfo = lstatSync(absolute)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      if (code === 'ENOTDIR') throw new Error(`evidence parent path is not a directory: ${parent}`)
      throw new Error(`unable to inspect evidence path ${rawValue}: ${errorMessage(error)}`)
    }
  }
  if (targetInfo !== null) {
    if (targetInfo.isSymbolicLink()) throw new Error(`evidence path is a symbolic link or junction: ${rawValue}`)
    if (targetInfo.isDirectory()) throw new Error(`evidence path is a directory: ${rawValue}`)
    if (targetInfo.nlink > 1) throw new Error(`evidence path is an existing hard link: ${rawValue}`)
    throw new Error(`evidence path already exists: ${rawValue}`)
  }
  let entries: Array<{ name: string }>
  try {
    entries = readdirSync(parent, { withFileTypes: true })
  } catch (error) {
    throw new Error(`unable to list evidence parent directory ${parent}: ${errorMessage(error)}`)
  }
  const targetKey = evidenceAliasKey(baseName)
  for (const entry of entries) {
    if (evidenceAliasKey(entry.name) === targetKey) {
      throw new Error(`evidence path already exists (alias ${entry.name}): ${rawValue}`)
    }
  }
  return { display: rawValue, targetPath: absolute, parentDir: parent, baseName }
}

function captureFileIdentity(info: { dev: number; ino: number; birthtimeMs: number }): FileIdentity {
  return { dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs }
}

function sameFileIdentity(info: { dev: number; ino: number; birthtimeMs: number }, expected: FileIdentity): boolean {
  if (info.dev !== expected.dev) return false
  if (expected.ino !== 0 || info.ino !== 0) return info.ino === expected.ino
  return info.birthtimeMs === expected.birthtimeMs
}

function removePreparedEvidenceScratch(evidence: PreparedEvidence): void {
  if (evidence.scratchRemoved) return
  evidence.scratchRemoved = true
  try {
    rmSync(evidence.tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  } catch {
    // Best effort for a private scratch directory owned by this wrapper invocation.
  }
}

function prepareEvidenceScratch(target: RegressionEvidenceTarget): PreparedEvidence {
  let tempDir = ''
  try {
    tempDir = mkdtempSync(join(target.parentDir, `.octoday-evidence-${process.pid}-`))
    const dirIdentity = captureFileIdentity(statSync(tempDir))
    const tempFile = join(tempDir, 'evidence.jsonl')
    const fd = openSync(tempFile, 'wx', 0o600)
    let tempIdentity: FileIdentity
    try {
      tempIdentity = captureFileIdentity(fstatSync(fd))
    } finally {
      closeSync(fd)
    }
    return { ...target, tempDir, tempFile, dirIdentity, tempIdentity, scratchRemoved: false }
  } catch (error) {
    if (tempDir.length > 0) {
      try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) } catch {}
    }
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new Error(`evidence parent directory is not writable: ${target.parentDir} (${errorMessage(error)})`)
    }
    throw error
  }
}

function inspectOwnedEvidenceScratch(evidence: PreparedEvidence): 'written' | 'unwritten' {
  let dirInfo: ReturnType<typeof lstatSync>
  try {
    dirInfo = lstatSync(evidence.tempDir)
  } catch (error) {
    throw new Error(`evidence scratch directory is missing or unreadable: ${errorMessage(error)}`)
  }
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory() || !sameFileIdentity(dirInfo, evidence.dirIdentity)) {
    throw new Error('evidence scratch directory was replaced or modified during the run')
  }
  let fileInfo: ReturnType<typeof lstatSync>
  try {
    fileInfo = lstatSync(evidence.tempFile)
  } catch (error) {
    throw new Error(`evidence scratch file is missing or unreadable: ${errorMessage(error)}`)
  }
  if (fileInfo.isSymbolicLink()) throw new Error('evidence scratch file was replaced by a symbolic link or junction')
  if (!fileInfo.isFile()) throw new Error('evidence scratch file is no longer a regular file')
  if (fileInfo.nlink > 1) throw new Error('evidence scratch file has unexpected hard links')
  if (!sameFileIdentity(fileInfo, evidence.tempIdentity)) throw new Error('evidence scratch file identity changed during the run')
  return fileInfo.size > 0 ? 'written' : 'unwritten'
}

function appendOwnedEvidenceLine(evidence: PreparedEvidence, record: unknown): void {
  let fd: number
  try {
    fd = openSync(evidence.tempFile, 'r+')
  } catch (error) {
    throw new Error(`unable to open evidence scratch file: ${errorMessage(error)}`)
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new Error('evidence scratch file is not a regular file')
    if (info.nlink > 1) throw new Error('evidence scratch file has unexpected hard links')
    if (!sameFileIdentity(info, evidence.tempIdentity)) throw new Error('evidence scratch file identity changed during the run')
    const size = info.size
    let needsNewline = false
    if (size > 0) {
      const last = Buffer.alloc(1)
      const bytesRead = readSync(fd, last, 0, 1, size - 1)
      needsNewline = bytesRead === 1 && last[0] !== 0x0a
    }
    const data = Buffer.from(`${needsNewline ? '\n' : ''}${JSON.stringify(record)}\n`, 'utf8')
    let offset = 0
    while (offset < data.length) {
      const written = writeSync(fd, data, offset, data.length - offset, size + offset)
      if (written <= 0) throw new Error('unable to write wrapper cleanup record to evidence scratch file')
      offset += written
    }
  } finally {
    try { closeSync(fd) } catch {}
  }
}

function publishOwnedEvidence(evidence: PreparedEvidence): void {
  let existing: ReturnType<typeof lstatSync> | null = null
  try {
    existing = lstatSync(evidence.targetPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      if (code === 'ENOTDIR') throw new Error(`evidence parent path is not a directory: ${evidence.parentDir}`)
      throw new Error(`unable to inspect evidence path ${evidence.display}: ${errorMessage(error)}`)
    }
  }
  if (existing !== null) {
    throw new Error(`evidence path already exists; refusing to overwrite: ${evidence.display}`)
  }
  try {
    linkSync(evidence.tempFile, evidence.targetPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      throw new Error(`evidence path already exists; refusing to overwrite: ${evidence.display}`)
    }
    throw new Error(`unable to publish evidence file ${evidence.display}: ${errorMessage(error)}`)
  }
}

function evidenceReporterUrl(): string {
  return pathToFileURL(fileURLToPath(new URL('./browser-test-reporter.ts', import.meta.url))).href
}

export function buildRegressionNodeArgs(targets: string[], evidencePath: string | null): string[] {
  if (evidencePath === null) return ['--test', ...targets]
  return [
    '--test',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    `--test-reporter=${evidenceReporterUrl()}`,
    `--test-reporter-destination=${evidencePath}`,
    ...targets,
  ]
}

export type RegressionEvidenceMode = 'full' | 'local'

export interface RegressionEvidenceIssue {
  code: string
  message: string
}

export interface RegressionEvidenceValidationInput {
  file: string
  expectedFiles: string[]
  mode: RegressionEvidenceMode
  /** Optional wrapper run id binding when the caller knows the expected run. */
  runId?: string | null
}

export interface RegressionEvidenceCounts {
  expectedFiles: number
  startedFiles: number
  completedFiles: number
  summarizedFiles: number
  cases: number
  passed: number
  failed: number
  skipped: number
  todo: number
  cancelled: number
  timedOut: number
  suites: number
  files: number
}

export interface RegressionEvidenceValidationResult {
  ok: boolean
  file: string
  mode: RegressionEvidenceMode
  issues: RegressionEvidenceIssue[]
  counts: RegressionEvidenceCounts
  runId: string | null
  durationMs: number | null
  cleanup: RegressionEvidenceCleanup | null
  wrapper: { exitCode: number | null; signal: string | null; durationMs: number | null } | null
  files: { expected: string[]; started: string[]; completed: string[]; summarized: string[] }
  report: {
    runStartSeen: boolean
    runCompleteSeen: boolean
    complete: boolean | null
    success: boolean | null
    truncated: boolean
    malformedLines: number
  }
}

interface EvidenceCompleteFact {
  file: string
  outcome: string
  passed: boolean | null
  exitCode: number | null
  signal: string | null
}

interface EvidenceScan {
  root: string | null
  runStartCount: number
  runCompleteCount: number
  wrapperCount: number
  runComplete: Record<string, unknown> | null
  wrapper: Record<string, unknown> | null
  lastNonEmptyRecord: Record<string, unknown> | null
  lastNonEmptyType: string | null
  recordsAfterRunComplete: number
  missingRunId: number
  runIds: Set<string>
  missingSchemaVersion: number
  schemaVersions: Set<number>
  fileStarts: string[]
  fileCompletes: string[]
  fileSummaries: string[]
  completeFacts: EvidenceCompleteFact[]
  runCompleteFiles: unknown[] | null
}

function normalizeEvidencePath(value: string, root: string | null): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) return ''
  const slashed = trimmed.replace(/\\/g, '/')
  const looksAbsolute = isAbsolute(trimmed) || /^[A-Za-z]:\//.test(slashed) || slashed.startsWith('/')
  if (looksAbsolute) {
    if (root !== null && root.length > 0) {
      const rel = relative(resolve(root), resolve(trimmed)).replace(/\\/g, '/')
      if (rel.length > 0 && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) return rel
    }
    return slashed
  }
  const parts: string[] = []
  for (const part of slashed.split('/')) {
    if (part.length === 0 || part === '.') continue
    parts.push(part)
  }
  return parts.join('/')
}

function evidencePathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function sortedUniquePaths(values: string[]): string[] {
  const unique = new Map<string, string>()
  for (const value of values) {
    if (value.length === 0) continue
    const key = evidencePathKey(value)
    if (!unique.has(key)) unique.set(key, value)
  }
  return [...unique.values()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
}

function scanEvidenceText(text: string): EvidenceScan {
  const scan: EvidenceScan = {
    root: null,
    runStartCount: 0,
    runCompleteCount: 0,
    wrapperCount: 0,
    runComplete: null,
    wrapper: null,
    lastNonEmptyRecord: null,
    lastNonEmptyType: null,
    recordsAfterRunComplete: 0,
    missingRunId: 0,
    runIds: new Set<string>(),
    missingSchemaVersion: 0,
    schemaVersions: new Set<number>(),
    fileStarts: [],
    fileCompletes: [],
    fileSummaries: [],
    completeFacts: [],
    runCompleteFiles: null,
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (scan.runCompleteCount > 0) scan.recordsAfterRunComplete++
    let record: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      record = parsed as Record<string, unknown>
    } catch {
      scan.lastNonEmptyRecord = null
      scan.lastNonEmptyType = null
      continue
    }
    const type = typeof record.type === 'string' ? record.type : ''
    scan.lastNonEmptyRecord = record
    scan.lastNonEmptyType = type
    if (typeof record.runId === 'string' && record.runId.trim().length > 0) scan.runIds.add(record.runId.trim())
    else scan.missingRunId++
    if (typeof record.schemaVersion === 'number' && Number.isFinite(record.schemaVersion)) scan.schemaVersions.add(record.schemaVersion)
    else scan.missingSchemaVersion++
    if (type === 'run_start') {
      scan.runStartCount++
      if (scan.root === null) {
        if (typeof record.root === 'string' && record.root.length > 0) scan.root = record.root
        else if (typeof record.cwd === 'string' && record.cwd.length > 0) scan.root = record.cwd
      }
    } else if (type === 'run_complete') {
      scan.runCompleteCount++
      if (scan.runComplete === null) {
        scan.runComplete = record
        scan.runCompleteFiles = Array.isArray(record.files) ? [...record.files] : null
      }
    } else if (type === 'wrapper_complete') {
      scan.wrapperCount++
      if (scan.wrapper === null) scan.wrapper = record
    } else if (type === 'file_start') {
      if (typeof record.file === 'string' && record.file.length > 0) scan.fileStarts.push(record.file)
    } else if (type === 'file_complete') {
      if (typeof record.file === 'string' && record.file.length > 0) {
        scan.fileCompletes.push(record.file)
        scan.completeFacts.push({
          file: record.file,
          outcome: typeof record.outcome === 'string' && record.outcome.length > 0 ? record.outcome : 'missing',
          passed: typeof record.passed === 'boolean' ? record.passed : null,
          exitCode: typeof record.exitCode === 'number' && Number.isFinite(record.exitCode) ? record.exitCode : null,
          signal: typeof record.signal === 'string' && record.signal.length > 0 ? record.signal : null,
        })
      }
    } else if (type === 'file_summary') {
      if (typeof record.file === 'string' && record.file.length > 0) scan.fileSummaries.push(record.file)
    }
  }
  return scan
}

function stringArrayField(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  if (!value.every(item => typeof item === 'string')) return null
  return [...value] as string[]
}

function readWrapperCleanup(record: Record<string, unknown>): RegressionEvidenceCleanup | null {
  const raw = record.cleanup
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const cleanup = raw as Record<string, unknown>
  const removed = stringArrayField(cleanup.removed)
  const absent = stringArrayField(cleanup.absent)
  const skipped = stringArrayField(cleanup.skipped)
  const errors = stringArrayField(cleanup.errors)
  const residualRecords = stringArrayField(cleanup.residualRecords)
  if (!removed || !absent || !skipped || !errors || !residualRecords) return null
  if (typeof cleanup.ok !== 'boolean' || typeof cleanup.registryRemoved !== 'boolean') return null
  return {
    ok: cleanup.ok,
    removed,
    absent,
    skipped,
    errors,
    residualRecords,
    registryRemoved: cleanup.registryRemoved,
  }
}

function structuralIssueCode(message: string): string {
  if (/could not be parsed|malformed/i.test(message)) return 'evidence_malformed'
  if (/Structured report file missing/i.test(message)) return 'evidence_missing'
  if (/Unable to read structured report/i.test(message)) return 'evidence_unreadable'
  if (/missing run_start/i.test(message)) return 'run_start_missing'
  if (/missing run_complete/i.test(message)) return 'run_complete_missing'
  if (/run_complete\.complete is not true/i.test(message)) return 'run_incomplete'
  if (/records after run_complete/i.test(message)) return 'records_after_run_complete'
  if (/duplicate/i.test(message)) return 'duplicate_record'
  if (/run_complete/i.test(message)) return 'run_complete_invalid'
  if (/invalid outcome/i.test(message)) return 'invalid_outcome'
  return 'report_structure'
}

function outcomeCode(outcome: string): string {
  return outcome.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'unknown'
}

/**
 * Validates wrapper evidence JSONL for the executor. Both `full` and `local`
 * runs are strict about the selected scope: every expected file must start,
 * complete and summarize, every case must pass (no fail/skip/todo/cancel/
 * timeout), no process exit may be non-zero or signalled, and the wrapper must
 * record a clean resource cleanup.
 */
export function validateRegressionEvidence(input: RegressionEvidenceValidationInput): RegressionEvidenceValidationResult {
  const file = resolve(input.file)
  const mode = input.mode
  const issues: RegressionEvidenceIssue[] = []
  const issueKeys = new Set<string>()
  const addIssue = (code: string, message: string): void => {
    const key = `${code}\u0000${message}`
    if (issueKeys.has(key)) return
    issueKeys.add(key)
    issues.push({ code, message })
  }
  const result: RegressionEvidenceValidationResult = {
    ok: false,
    file,
    mode,
    issues,
    counts: {
      expectedFiles: 0,
      startedFiles: 0,
      completedFiles: 0,
      summarizedFiles: 0,
      cases: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      todo: 0,
      cancelled: 0,
      timedOut: 0,
      suites: 0,
      files: 0,
    },
    runId: null,
    durationMs: null,
    cleanup: null,
    wrapper: null,
    files: { expected: [], started: [], completed: [], summarized: [] },
    report: { runStartSeen: false, runCompleteSeen: false, complete: null, success: null, truncated: false, malformedLines: 0 },
  }

  if (mode !== 'full' && mode !== 'local') addIssue('invalid_mode', `Unsupported evidence validation mode: ${String(mode)}`)

  const expectedPaths = (root: string | null): string[] => {
    if (!Array.isArray(input.expectedFiles)) {
      addIssue('expected_files_invalid', 'expectedFiles must be an array of file paths')
      return []
    }
    const list: string[] = []
    const seen = new Set<string>()
    for (const entry of input.expectedFiles) {
      if (typeof entry !== 'string') {
        addIssue('expected_file_invalid', `expectedFiles contains a non-string entry: ${JSON.stringify(entry)}`)
        continue
      }
      const normalized = normalizeEvidencePath(entry, root)
      if (normalized.length === 0) {
        addIssue('expected_file_invalid', `expectedFiles contains an empty path: ${JSON.stringify(entry)}`)
        continue
      }
      const key = evidencePathKey(normalized)
      if (seen.has(key)) {
        addIssue('expected_files_duplicate', `expectedFiles contains duplicate file: ${normalized}`)
        continue
      }
      seen.add(key)
      list.push(normalized)
    }
    if (list.length === 0) addIssue('expected_files_empty', 'expectedFiles must name at least one file')
    return list
  }

  if (!existsSync(file)) {
    const expected = expectedPaths(null)
    result.files.expected = expected
    result.counts.expectedFiles = expected.length
    addIssue('evidence_missing', `Evidence report file does not exist: ${file}`)
    return result
  }
  let fileInfo: ReturnType<typeof statSync>
  try {
    fileInfo = statSync(file)
  } catch (error) {
    const expected = expectedPaths(null)
    result.files.expected = expected
    result.counts.expectedFiles = expected.length
    addIssue('evidence_unreadable', `Unable to stat evidence report: ${file} (${error instanceof Error ? error.message : String(error)})`)
    return result
  }
  if (!fileInfo.isFile()) {
    const expected = expectedPaths(null)
    result.files.expected = expected
    result.counts.expectedFiles = expected.length
    addIssue('evidence_unreadable', `Evidence report path is not a regular file: ${file}`)
    return result
  }
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    const expected = expectedPaths(null)
    result.files.expected = expected
    result.counts.expectedFiles = expected.length
    addIssue('evidence_unreadable', `Unable to read evidence report: ${file} (${error instanceof Error ? error.message : String(error)})`)
    return result
  }

  const scan = scanEvidenceText(text)
  const expected = expectedPaths(scan.root)
  result.files.expected = expected
  result.counts.expectedFiles = expected.length
  if (text.trim().length === 0) addIssue('evidence_empty', `Evidence report file is empty: ${file}`)

  const inspection: ShardReportInspection = inspectShardReport(file, expected)
  const started = sortedUniquePaths(inspection.startedFiles.map(value => normalizeEvidencePath(value, scan.root)))
  const completed = sortedUniquePaths(inspection.completedFiles.map(value => normalizeEvidencePath(value, scan.root)))
  const summarized = sortedUniquePaths(inspection.summarizedFiles.map(value => normalizeEvidencePath(value, scan.root)))
  result.files = { expected, started, completed, summarized }
  result.counts = {
    expectedFiles: expected.length,
    startedFiles: started.length,
    completedFiles: completed.length,
    summarizedFiles: summarized.length,
    cases: inspection.counts.cases,
    passed: inspection.counts.passed,
    failed: inspection.counts.failed,
    skipped: inspection.counts.skipped,
    todo: inspection.counts.todo,
    cancelled: inspection.counts.cancelled,
    timedOut: inspection.counts.timedOut,
    suites: inspection.counts.suites,
    files: inspection.counts.files,
  }
  result.report = {
    runStartSeen: inspection.runStartSeen,
    runCompleteSeen: inspection.runCompleteSeen,
    complete: inspection.runCompleteComplete,
    success: inspection.runCompleteSuccess,
    truncated: inspection.truncated,
    malformedLines: inspection.malformedLines,
  }
  const durationRaw = scan.runComplete?.durationMs
  result.durationMs = typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw >= 0 ? durationRaw : null
  const wrapperRunId = scan.wrapper !== null && typeof scan.wrapper.runId === 'string' && scan.wrapper.runId.trim().length > 0
    ? scan.wrapper.runId.trim()
    : null
  const runIdList = [...scan.runIds]
  result.runId = wrapperRunId ?? (runIdList.length === 1 ? runIdList[0] : null)

  const trailerAfterRunCompleteValid = scan.wrapperCount === 1
    && scan.lastNonEmptyRecord !== null
    && scan.lastNonEmptyType === 'wrapper_complete'
    && scan.runCompleteCount === 1
    && scan.recordsAfterRunComplete === 1
  for (const structural of inspection.structuralIssues) {
    if (structural === 'Report has records after run_complete' && trailerAfterRunCompleteValid) continue
    addIssue(structuralIssueCode(structural), structural)
  }
  if (inspection.truncated) addIssue('evidence_truncated', 'Evidence report is truncated or incomplete')
  if (inspection.runCompleteSeen && inspection.runCompleteSuccess !== true) {
    addIssue('run_not_success', `Evidence report run_complete.success is ${String(inspection.runCompleteSuccess)}; expected true`)
  }
  if (inspection.runSummarySuccess === false) addIssue('run_summary_not_success', 'Evidence report run_summary.success is false')

  if (scan.runStartCount > 1) addIssue('duplicate_run_start', `Evidence report has ${scan.runStartCount} run_start records`)
  if (scan.runCompleteCount > 1) addIssue('duplicate_run_complete', `Evidence report has ${scan.runCompleteCount} run_complete records`)
  if (inspection.runCompleteSeen) {
    const allowedAfter = trailerAfterRunCompleteValid ? 1 : 0
    if (scan.recordsAfterRunComplete > allowedAfter) {
      addIssue('records_after_run_complete', `Evidence report has ${scan.recordsAfterRunComplete} record(s) after run_complete`)
    }
  }
  if (scan.missingRunId > 0) addIssue('missing_run_id', `Evidence report has ${scan.missingRunId} record(s) without a runId`)
  if (scan.runIds.size > 1) addIssue('mixed_run_ids', `Evidence report mixes runId values: ${[...scan.runIds].sort().join(', ')}`)
  if (scan.missingSchemaVersion > 0) {
    addIssue('missing_schema_version', `Evidence report has ${scan.missingSchemaVersion} record(s) without a numeric schemaVersion`)
  }
  if (scan.schemaVersions.size > 1) {
    addIssue('mixed_schema_versions', `Evidence report mixes schemaVersion values: ${[...scan.schemaVersions].sort().map(String).join(', ')}`)
  } else if (scan.schemaVersions.size === 1) {
    const version = [...scan.schemaVersions][0]
    if (version !== BROWSER_TEST_REPORT_SCHEMA_VERSION) {
      addIssue('unsupported_schema_version', `Evidence report schemaVersion is ${version}; expected ${BROWSER_TEST_REPORT_SCHEMA_VERSION}`)
    }
  }
  if (typeof input.runId === 'string' && input.runId.length > 0 && result.runId !== input.runId) {
    addIssue('run_id_mismatch', `Evidence report runId ${result.runId ?? '?(missing)'} does not match expected runId ${input.runId}`)
  }

  for (const issue of inspection.issues) {
    addIssue(`${issue.kind}_${outcomeCode(issue.outcome)}`, issue.message)
  }
  for (const key of ['failed', 'skipped', 'todo', 'cancelled', 'timedOut'] as const) {
    if (inspection.counts[key] > 0) {
      addIssue(`count_${key}`, `Evidence report counts.${key} is ${inspection.counts[key]}; expected 0`)
    }
  }
  if (inspection.counts.cases === 0) addIssue('no_cases', 'Evidence report contains no test cases')

  for (const fact of scan.completeFacts) {
    const filePath = normalizeEvidencePath(fact.file, scan.root)
    if (fact.passed === false && fact.outcome === 'pass') addIssue('file_passed_false', `File marked pass with passed=false: ${filePath}`)
    if (fact.outcome !== 'pass') addIssue(`file_${outcomeCode(fact.outcome)}`, `File ${fact.outcome}: ${filePath}`)
    if (fact.exitCode !== null && fact.exitCode !== 0) {
      addIssue('file_exit_nonzero', `File process exited non-zero: ${filePath} (exitCode=${fact.exitCode})`)
    }
    if (fact.signal !== null) addIssue('file_signal', `File process was terminated by signal: ${filePath} (signal=${fact.signal})`)
  }

  const state = inspection.runCompleteState
  if (state) {
    if (state.interrupted === true) addIssue('run_interrupted', 'Evidence report run_complete.state.interrupted is true')
    for (const missing of state.filesMissingComplete) addIssue('file_not_completed', `File started without file_complete: ${missing}`)
    for (const missing of state.filesMissingSummary) addIssue('file_not_summarized', `File started without file_summary: ${missing}`)
    for (const missing of state.filesCompleteWithoutSummary) addIssue('file_not_summarized', `File completed without file_summary: ${missing}`)
    for (const failed of state.filesFailed) {
      if (failed.exitCode !== null && failed.exitCode !== 0) {
        addIssue('file_exit_nonzero', `File process exited non-zero: ${failed.file} (exitCode=${failed.exitCode})`)
      }
      if (failed.signal !== null) addIssue('file_signal', `File process was terminated by signal: ${failed.file} (signal=${failed.signal})`)
      const fileKey = evidencePathKey(normalizeEvidencePath(failed.file, scan.root))
      const covered = inspection.issues.some(issue => issue.file !== null
        && evidencePathKey(normalizeEvidencePath(issue.file, scan.root)) === fileKey)
      if (!covered) addIssue(`file_${outcomeCode(failed.outcome)}`, `File ${failed.outcome}: ${failed.file}`)
    }
    for (const filePath of state.filesTimedOut) addIssue('file_timeout', `File timed out: ${filePath}`)
    for (const filePath of state.filesCancelled) addIssue('file_cancelled', `File cancelled: ${filePath}`)
  }

  const rawWarnings = scan.runComplete?.warnings
  if (Array.isArray(rawWarnings)) {
    for (const warning of rawWarnings) {
      if (warning && typeof warning === 'object' && !Array.isArray(warning)) {
        const entry = warning as Record<string, unknown>
        const code = typeof entry.code === 'string' ? entry.code : 'unknown'
        const message = typeof entry.message === 'string' ? entry.message : JSON.stringify(warning)
        addIssue('report_warning', `Evidence report warning (${code}): ${message}`)
      } else {
        addIssue('report_warning', `Evidence report warning: ${JSON.stringify(warning)}`)
      }
    }
  }

  const compareFiles = (label: string, actual: string[], missingCode: string, extraCode: string): void => {
    const expectedByKey = new Map(expected.map(value => [evidencePathKey(value), value]))
    const actualByKey = new Map(actual.map(value => [evidencePathKey(value), value]))
    for (const [key, expectedFile] of expectedByKey) {
      if (!actualByKey.has(key)) addIssue(missingCode, `Expected file missing from ${label}: ${expectedFile}`)
    }
    for (const [key, actualFile] of actualByKey) {
      if (!expectedByKey.has(key)) addIssue(extraCode, `Unexpected extra file in ${label}: ${actualFile}`)
    }
  }
  compareFiles('file_start', started, 'file_not_started', 'extra_file_started')
  compareFiles('file_complete', completed, 'file_not_completed', 'extra_file_completed')
  compareFiles('file_summary', summarized, 'file_not_summarized', 'extra_file_summarized')

  const duplicateCounts = (label: string, values: string[], code: string): void => {
    const counts = new Map<string, { file: string; count: number }>()
    for (const value of values) {
      const normalized = normalizeEvidencePath(value, scan.root)
      const key = evidencePathKey(normalized)
      const entry = counts.get(key) ?? { file: normalized, count: 0 }
      entry.count++
      counts.set(key, entry)
    }
    for (const entry of counts.values()) {
      if (entry.count > 1) addIssue(code, `Duplicate ${label} record (${entry.count}x) for file: ${entry.file}`)
    }
  }
  duplicateCounts('file_start', scan.fileStarts, 'duplicate_file_start')
  duplicateCounts('file_complete', scan.fileCompletes, 'duplicate_file_complete')
  duplicateCounts('file_summary', scan.fileSummaries, 'duplicate_file_summary')

  if (inspection.runCompleteSeen && scan.runCompleteFiles !== null) {
    const named: string[] = []
    for (const value of scan.runCompleteFiles) {
      if (typeof value !== 'string' || value.trim().length === 0) {
        addIssue('run_complete_files_invalid', `run_complete.files contains an invalid entry: ${JSON.stringify(value)}`)
      } else {
        named.push(normalizeEvidencePath(value, scan.root))
      }
    }
    const duplicateNames = new Map<string, { file: string; count: number }>()
    for (const value of named) {
      const key = evidencePathKey(value)
      const entry = duplicateNames.get(key) ?? { file: value, count: 0 }
      entry.count++
      duplicateNames.set(key, entry)
    }
    for (const entry of duplicateNames.values()) {
      if (entry.count > 1) addIssue('run_complete_files_duplicate', `run_complete.files contains duplicate file (${entry.count}x): ${entry.file}`)
    }
    const declared = sortedUniquePaths(named)
    const declaredKeys = new Set(declared.map(evidencePathKey))
    const expectedKeys = new Set(expected.map(evidencePathKey))
    for (const expectedFile of expected) {
      if (!declaredKeys.has(evidencePathKey(expectedFile))) addIssue('run_complete_files_missing', `run_complete.files is missing expected file: ${expectedFile}`)
    }
    for (const declaredFile of declared) {
      if (!expectedKeys.has(evidencePathKey(declaredFile))) addIssue('run_complete_files_extra', `run_complete.files contains unexpected file: ${declaredFile}`)
    }
  }

  if (inspection.counts.files !== expected.length) {
    addIssue('file_count_mismatch', `Evidence report completed ${inspection.counts.files} file(s); expected ${expected.length}`)
  }

  if (scan.wrapperCount === 0) {
    addIssue('cleanup_missing', 'Evidence report is missing the wrapper_complete cleanup record')
  } else {
    if (scan.wrapperCount > 1) addIssue('duplicate_wrapper_record', `Evidence report has ${scan.wrapperCount} wrapper_complete records`)
    const trailerLast = scan.lastNonEmptyRecord !== null && scan.lastNonEmptyType === 'wrapper_complete'
    if (!trailerLast) addIssue('wrapper_record_not_last', 'wrapper_complete record is not the final report record')
    const wrapper = scan.wrapper
    if (!wrapper) {
      addIssue('wrapper_record_invalid', 'wrapper_complete record is missing or malformed')
    } else {
      if (typeof wrapper.runId !== 'string' || wrapper.runId.trim().length === 0) {
        addIssue('wrapper_run_id_missing', 'wrapper_complete record is missing runId')
      }
      if (wrapper.complete !== true) addIssue('wrapper_incomplete', `wrapper_complete.complete is ${String(wrapper.complete)}; expected true`)
      const exitCode = typeof wrapper.exitCode === 'number' && Number.isFinite(wrapper.exitCode) ? wrapper.exitCode : null
      const signal = typeof wrapper.signal === 'string' && wrapper.signal.length > 0
        ? wrapper.signal
        : wrapper.signal === null || wrapper.signal === undefined ? null : String(wrapper.signal)
      if (exitCode !== null && exitCode !== 0) addIssue('child_exit_nonzero', `Wrapper recorded child exit code ${exitCode}; expected 0`)
      else if (exitCode === null && signal === null) addIssue('child_exit_unknown', 'Wrapper recorded neither a child exit code nor a signal')
      if (signal !== null) addIssue('child_signal', `Wrapper recorded child signal ${signal}; expected none`)
      const duration = typeof wrapper.durationMs === 'number' && Number.isFinite(wrapper.durationMs) && wrapper.durationMs >= 0
        ? wrapper.durationMs
        : null
      if (duration === null) addIssue('wrapper_duration_invalid', 'wrapper_complete.durationMs is missing or invalid')
      const cleanup = readWrapperCleanup(wrapper)
      if (!cleanup) {
        addIssue('cleanup_invalid', 'wrapper_complete cleanup record is missing or malformed')
      } else {
        result.cleanup = cleanup
        if (!cleanup.ok || cleanup.errors.length > 0 || cleanup.skipped.length > 0
          || cleanup.residualRecords.length > 0 || !cleanup.registryRemoved) {
          const detail = [...cleanup.errors, ...cleanup.skipped].slice(0, 4).join('; ')
          addIssue(
            'cleanup_failed',
            `Wrapper cleanup did not pass (errors=${cleanup.errors.length}, skipped=${cleanup.skipped.length},`
            + ` residualRecords=${cleanup.residualRecords.length}, registryRemoved=${cleanup.registryRemoved})`
            + (detail ? `: ${detail}` : ''),
          )
        }
      }
      result.wrapper = { exitCode, signal, durationMs: duration }
    }
  }

  result.ok = issues.length === 0
  return result
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let parsed: RegressionWrapperArgs
  try {
    parsed = parseRegressionWrapperArgs(argv)
  } catch (error) {
    console.error(`[run-regression-tests] ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  const targets = parsed.targets
  let evidence: PreparedEvidence | null = null
  if (parsed.evidenceFile !== null) {
    let evidenceTarget: RegressionEvidenceTarget
    try {
      evidenceTarget = resolveEvidenceTarget(parsed.evidenceFile)
    } catch (error) {
      console.error(`[run-regression-tests] invalid evidence path: ${errorMessage(error)}`)
      return 2
    }
    try {
      evidence = prepareEvidenceScratch(evidenceTarget)
    } catch (error) {
      console.error(`[run-regression-tests] unable to prepare evidence file: ${errorMessage(error)}`)
      return 2
    }
  }
  const cleanupEvidenceScratch = (): void => {
    if (evidence !== null) removePreparedEvidenceScratch(evidence)
  }
  process.on('exit', cleanupEvidenceScratch)
  try {
    const evidenceRunId = evidence !== null
      ? `node-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
      : null
    let registryDir: string
    try {
      const tempBase = realpathSync.native(tmpdir())
      registryDir = mkdtempSync(join(tempBase, REGISTRY_PREFIX))
    } catch (error) {
      console.error(`[run-regression-tests] unable to create owned resource registry: ${errorMessage(error)}`)
      return 1
    }
    let cleaned = false
    const cleanup = (): RegressionCleanupSummary => {
      const summary = sweepRegressionResources(registryDir)
      if (!cleaned) {
        cleaned = true
        reportCleanupProblems(registryDir, summary)
      }
      return summary
    }
    const onExit = (): void => { if (!cleaned) cleanup() }
    process.on('exit', onExit)

    const childEnv: NodeJS.ProcessEnv = { ...process.env, OCTODAY_TEST_RESOURCE_DIR: registryDir }
    // Give test children the same physical root as the registry. macOS /var aliases
    // and Windows short paths otherwise disagree with Git and native realpath.
    const tempRoot = dirname(registryDir)
    if (process.platform === 'win32') {
      childEnv.TEMP = tempRoot
      childEnv.TMP = tempRoot
    } else {
      childEnv.TMPDIR = tempRoot
    }
    // The outer wrapper may itself be launched from a Node test runner process
    // (for example an isolated wrapper test); clear the recursion marker so the
    // spawned native runner executes normally.
    delete childEnv.NODE_TEST_CONTEXT
    if (evidenceRunId !== null) {
      // Evidence mode only: bind all reporter records to this invocation and
      // normalize reported file paths relative to the wrapper's working directory.
      childEnv.OCTODAY_TEST_RUN_ID = evidenceRunId
      childEnv.OCTODAY_TEST_ROOT = process.cwd()
    }
    const spawnedAt = Date.now()
    const child = spawn(process.execPath, buildRegressionNodeArgs(targets, evidence !== null ? evidence.tempFile : null), {
      stdio: 'inherit',
      windowsHide: true,
      env: childEnv,
    })
    let receivedSignal: NodeJS.Signals | null = null
    const forwardSignal = (signal: NodeJS.Signals): void => {
      if (receivedSignal !== null) return
      receivedSignal = signal
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(signal) } catch {}
      }
    }
    process.on('SIGINT', forwardSignal)
    process.on('SIGTERM', forwardSignal)

    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolveResult => {
      let settled = false
      const finish = (code: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
        if (settled) return
        settled = true
        resolveResult({ code, signal, error })
      }
      child.once('error', error => finish(null, null, error))
      child.once('close', (code, signal) => finish(code, signal))
    })

    process.removeListener('SIGINT', forwardSignal)
    process.removeListener('SIGTERM', forwardSignal)
    const childDurationMs = Date.now() - spawnedAt
    const cleanupSummary = cleanup()
    process.removeListener('exit', onExit)

    let evidenceFailed = false
    if (evidence !== null && evidenceRunId !== null && !result.error) {
      const wrapperRecord: WrapperEvidenceRecord = {
        type: 'wrapper_complete',
        schemaVersion: BROWSER_TEST_REPORT_SCHEMA_VERSION,
        runId: evidenceRunId,
        complete: true,
        exitCode: typeof result.code === 'number' ? result.code : null,
        signal: result.signal ?? receivedSignal,
        durationMs: childDurationMs,
        finishedAt: new Date().toISOString(),
        cleanup: { ok: cleanupIsClean(cleanupSummary), ...cleanupSummary },
      }
      try {
        const scratchState = inspectOwnedEvidenceScratch(evidence)
        if (scratchState === 'written') {
          appendOwnedEvidenceLine(evidence, wrapperRecord)
          publishOwnedEvidence(evidence)
        }
      } catch (error) {
        evidenceFailed = true
        console.error(`[run-regression-tests] unable to record wrapper cleanup in evidence file: ${errorMessage(error)}`)
      }
    }

    if (result.error) {
      console.error(`[run-regression-tests] unable to start native node test runner: ${result.error.message}`)
      return 1
    }
    if (typeof result.code === 'number') {
      if (result.code === 0 && evidenceFailed) return 1
      return result.code
    }
    const signal = result.signal ?? receivedSignal
    if (signal !== null) {
      cleanupEvidenceScratch()
      try {
        process.kill(process.pid, signal)
      } catch {}
    }
    return 1
  } finally {
    cleanupEvidenceScratch()
    process.removeListener('exit', cleanupEvidenceScratch)
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && canonicalFilesystemPath(resolve(process.argv[1])) === canonicalFilesystemPath(fileURLToPath(import.meta.url))
if (invokedDirectly) {
  main().then(code => {
    process.exitCode = code
  }).catch(error => {
    console.error(`[run-regression-tests] unhandled error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exitCode = 1
  })
}
