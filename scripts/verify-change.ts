/**
 * V04 affected verification planner (strictly read-only).
 *
 * Discovers Git changes, loads and validates `scripts/verification-map.json`,
 * computes the affected verification scope, and renders JSON or readable text.
 * It never writes to the repository, runs builds/tests, or starts services.
 * The only write possible is an explicitly requested `--out` plan destination.
 *
 * `planVerification` and the exported types are the integration surface for the
 * executor added later by Agent C.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, existsSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, statSync,
  unlinkSync, writeFileSync, type Dirent,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executeCli, ExecuteError, EXIT_CODE_DESCRIPTIONS } from './verify-execute.ts'

export const MAP_RELATIVE_PATH = 'scripts/verification-map.json'
export const DOCS_TEST_FILES = ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'] as const
export const I18N_NODE_TEST = 'tests/i18n.test.ts'
export const I18N_BROWSER_TEST = 'tests/browser/language.spec.ts'
export const STANDARD_CHECKS = ['build', 'style', 'i18n'] as const
export const ALL_PLAN_CHECKS = ['build', 'style', 'i18n', 'docs'] as const
export type ModuleCheckId = typeof STANDARD_CHECKS[number]
export type CheckId = typeof ALL_PLAN_CHECKS[number]

const PROTECTED_OUT_DIRECTORIES = new Set([
  '.git', 'src', 'server', 'shared', 'tests', 'scripts', 'dist', 'node_modules', '.octoday',
])
const PROTECTED_OUT_SUBDIRECTORIES = ['verification/collaboration'] as const
const PROTECTED_OUT_FILES = new Set([
  'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'pnpm-workspace.yaml',
  'vite.config.ts', 'tsconfig.json', 'index.html', '.gitignore', '.gitattributes', '.npmrc',
  '.nvmrc', '.editorconfig', '.octoday.preferences.json',
])
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

export class VerificationError extends Error {
  readonly code: string
  readonly exitCode: number
  constructor(code: string, message: string, exitCode = 2) {
    super(message)
    this.name = 'VerificationError'
    this.code = code
    this.exitCode = exitCode
  }
}

export type FileChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'renamed-from'
  | 'copied'
  | 'copied-from'
  | 'typechanged'
  | 'unmerged'
  | 'untracked'
  | 'explicit'

export interface ChangedFile {
  path: string
  status: FileChangeStatus
  oldPath?: string
  newPath?: string
}

export type PlanModeKind = 'working-tree' | 'base' | 'commit' | 'range' | 'explicit'

export interface VerificationMapModule {
  id: string
  description: string
  source: string[]
  nodeTests: string[]
  browserTests: string[]
  related: string[]
  checks: ModuleCheckId[]
}

export interface VerificationMapPublicCore {
  pattern: string
  reason: string
}

export interface VerificationMapTooling {
  pattern: string
  reason: string
  tests: string[]
}

export interface VerificationMapTestDisposition {
  /** Exact repo-relative deleted test path (literal; wildcards are rejected). */
  path: string
  type: 'retired' | 'replaced'
  reason: string
  /** SHA-256 of the normalized comparison-base test content. */
  originalSha256: string
  /** Required for type "replaced": exact runnable replacement test path. */
  replacement?: string
}

export interface VerificationMap {
  version: 1
  modules: VerificationMapModule[]
  publicCore: VerificationMapPublicCore[]
  docs: string[]
  tooling: VerificationMapTooling[]
  testDispositions?: VerificationMapTestDisposition[]
}

export interface DurationData {
  node?: Record<string, number>
  browser?: Record<string, number>
  checks?: Record<string, number>
  sources?: string[]
}

export interface PlanOptions {
  cwd?: string
  noBrowser?: boolean
  base?: string
  commit?: string
  range?: string
  files?: string[]
  mapPath?: string
  durations?: DurationData
  durationFile?: string
}

export interface PlanModeInfo {
  kind: PlanModeKind
  base: string | null
  mergeBase: string | null
  commit: string | null
  commitSha: string | null
  range: string | null
  comparisonBase: string | null
  explicitFiles: string[]
  noBrowser: boolean
  note: string | null
}

export interface ModuleReason {
  module: string
  reasons: string[]
}

export type DeletedTestCategory = 'node' | 'browser' | 'collaboration' | 'unknown'

export interface DeletedTestDisposition {
  /** Deleted test path at the comparison base (same as oldPath). */
  path: string
  oldPath: string
  owners: string[]
  /** Primary owner label, or 'unknown' when no base/current map owns the path. */
  owner: string
  category: DeletedTestCategory
  /** Comparison base commit the test was deleted from, or null when the base is empty/unborn. */
  deletedAtBase: string | null
  disposition: 'requires-owner-disposition' | 'replacement-verified' | 'retired-verified'
  resolved: boolean
  /** Actionable owner guidance for unresolved deletions. */
  action: string | null
  message: string
  /** Present only when a Git-recognized rename replacement was verified as runnable and mapped. */
  newPath?: string
  replacement?: string
}

export interface PlanEstimates {
  status: 'complete' | 'partial' | 'unknown'
  nodeMs: number | null
  browserMs: number | null
  checksMs: number | null
  totalMs: number | null
  sources: string[]
  reason: string | null
}

export interface VerificationPlan {
  schemaVersion: 1
  mode: PlanModeKind
  base: string | null
  mergeBase: string | null
  commit: string | null
  range: string | null
  comparisonBase: string | null
  explicitFiles: string[]
  noBrowser: boolean
  note: string | null
  repoRoot: string
  clean: boolean
  files: ChangedFile[]
  modules: string[]
  moduleReasons: ModuleReason[]
  reasons: string[]
  checks: CheckId[]
  nodeTests: string[]
  browserTests: string[]
  fullFallback: boolean
  fullFallbackReasons: string[]
  unclassifiedTests: string[]
  skippedScope: string[]
  deletedTests: DeletedTestDisposition[]
  warnings: string[]
  estimates: PlanEstimates
  commands: string[]
  remainingFormal: string[]
  docsOnly: boolean
}

export interface CliOptions extends PlanOptions {
  json: boolean
  execute: boolean
  help: boolean
  out: string | null
}

interface GitResult {
  ok: boolean
  status: number | null
  stdout: Buffer
  stderr: string
  error: Error | null
}

interface Inventory {
  nodeTests: string[]
  browserTests: string[]
  allTests: string[]
}

interface ValidationContext {
  root: string
  inventory: Inventory
  deletedPaths: Set<string>
  comparisonBase?: string | null
}

interface ValidatedMapResult {
  map: VerificationMap
  warnings: string[]
  deletedTests: DeletedTestDisposition[]
  testDispositions: VerificationMapTestDisposition[]
  testOwners: Map<string, { modules: Set<string>; tooling: boolean }>
  unclassifiedTests: string[]
}

function toPosix(value: string): string {
  return value.split(sep).join('/').replace(/\\/g, '/')
}

function normalizeRepoRelativePath(input: string, label: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new VerificationError('INVALID_PATH', `${label}: path must be a non-empty string`)
  }
  if (input.includes('\0')) throw new VerificationError('INVALID_PATH', `${label}: path contains a NUL byte`)
  const posix = input.replace(/\\/g, '/')
  if (/^[A-Za-z]:\//.test(posix) || posix.startsWith('/')) {
    throw new VerificationError('INVALID_PATH', `${label}: ${JSON.stringify(input)} is absolute; expected a repo-relative POSIX path`)
  }
  const rawSegments = posix.split('/')
  if (rawSegments.some(segment => segment === '..')) {
    throw new VerificationError('INVALID_PATH', `${label}: ${JSON.stringify(input)} escapes the repository root`)
  }
  const normalized = rawSegments.filter(segment => segment !== '' && segment !== '.').join('/')
  if (!normalized) throw new VerificationError('INVALID_PATH', `${label}: ${JSON.stringify(input)} is not a file path`)
  return normalized
}

export function validatePattern(pattern: unknown, label: string, issues: string[]): string | null {
  if (typeof pattern !== 'string' || pattern.trim().length === 0) {
    issues.push(`${label}: pattern must be a non-empty string`)
    return null
  }
  if (pattern.includes('\0')) {
    issues.push(`${label}: pattern contains a NUL byte`)
    return null
  }
  if (pattern.includes('\\')) {
    issues.push(`${label}: pattern ${JSON.stringify(pattern)} must use POSIX separators (no backslash)`)
    return null
  }
  if (pattern.startsWith('/') || /^[A-Za-z]:/.test(pattern)) {
    issues.push(`${label}: pattern ${JSON.stringify(pattern)} must be repo-relative (not absolute)`)
    return null
  }
  if (pattern.endsWith('/')) {
    issues.push(`${label}: pattern ${JSON.stringify(pattern)} must not end with "/"`)
    return null
  }
  const segments = pattern.split('/')
  if (segments.some(segment => segment === '..')) {
    issues.push(`${label}: pattern ${JSON.stringify(pattern)} must not contain ".."`)
    return null
  }
  if (segments.some(segment => segment === '' || segment === '.')) {
    issues.push(`${label}: pattern ${JSON.stringify(pattern)} contains an empty or "." segment`)
    return null
  }
  return pattern
}

/** Convert a repo-relative POSIX glob (`*`, `?`, `**`) into a RegExp. */
export function globToRegExp(pattern: string): RegExp {
  let regex = '^'
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        const followedBySlash = pattern[i + 2] === '/'
        if (followedBySlash) {
          regex += '(?:.*/)?'
          i += 2
        } else {
          regex += '.*'
          i += 1
        }
      } else {
        regex += '[^/]*'
      }
    } else if (char === '?') {
      regex += '[^/]'
    } else {
      regex += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  regex += '$'
  return new RegExp(regex)
}

const globCache = new Map<string, RegExp>()

export function matchGlob(pattern: string, path: string): boolean {
  let regex = globCache.get(pattern)
  if (!regex) {
    regex = globToRegExp(pattern)
    globCache.set(pattern, regex)
  }
  return regex.test(path)
}

function matchesAny(patterns: readonly string[], path: string): string | null {
  for (const pattern of patterns) {
    if (matchGlob(pattern, path)) return pattern
  }
  return null
}

function listFiles(root: string, relativeDirectory: string): string[] {
  const directory = resolve(root, relativeDirectory)
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(entry => entry.isFile())
    .map(entry => `${relativeDirectory}/${entry.name}`)
    .sort()
}

export function discoverInventory(root: string): Inventory {
  const nodeTests = new Set<string>()
  for (const path of listFiles(root, 'tests')) {
    const name = path.slice('tests/'.length)
    if (name.endsWith('.test.ts')) nodeTests.add(path)
  }
  for (const path of listFiles(root, 'verification/collaboration')) {
    if (path.endsWith('.test.ts')) nodeTests.add(path)
  }
  // Browser-looking test files are Node tests, not browser specs.
  for (const path of listFiles(root, 'tests/browser')) {
    const name = path.slice('tests/browser/'.length)
    if (/^browser-test-.*\.test\.ts$/.test(name)) nodeTests.add(path)
  }
  const browserTests = new Set<string>()
  for (const path of listFiles(root, 'tests/browser')) {
    const name = path.slice('tests/browser/'.length)
    if (!name.endsWith('.spec.ts')) continue
    if (/^browser-test-.*\.test\.ts$/.test(name)) continue
    browserTests.add(path)
  }
  const sortedNode = [...nodeTests].sort()
  const sortedBrowser = [...browserTests].sort()
  return {
    nodeTests: sortedNode,
    browserTests: sortedBrowser,
    allTests: [...new Set([...sortedNode, ...sortedBrowser])].sort(),
  }
}

function runnableTestKind(path: string): 'node' | 'browser' | null {
  if (path.startsWith('tests/browser/')) {
    const name = path.slice('tests/browser/'.length)
    if (name.includes('/')) return null
    if (/^browser-test-.*\.test\.ts$/.test(name)) return 'node'
    if (name.endsWith('.spec.ts')) return 'browser'
    return null
  }
  if (/^tests\/[^/]+\.test\.ts$/.test(path)) return 'node'
  if (/^verification\/collaboration\/[^/]+\.test\.ts$/.test(path)) return 'node'
  return null
}

function categoryForTestPath(path: string): DeletedTestCategory {
  if (/^verification\/collaboration\/[^/]+\.test\.ts$/.test(path)) return 'collaboration'
  const kind = runnableTestKind(path)
  if (kind === 'browser') return 'browser'
  if (kind === 'node') return 'node'
  return 'unknown'
}

/**
 * Normalize test source solely for the conservative content-identity check:
 * decode strict UTF-8, strip a leading UTF-8 BOM, and convert CRLF to LF.
 * All other bytes (indentation, comments, assertions, whitespace, final
 * newline) remain significant. Returns null for unreadable/non-UTF-8 content.
 */
export function normalizeTestContent(input: Buffer | Uint8Array | string): string | null {
  let text: string
  if (typeof input === 'string') {
    text = input
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(input)
    } catch {
      return null
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.replace(/\r\n/g, '\n')
}

/** SHA-256 of normalized test content, or null when content is unreadable. */
export function normalizedTestContentSha256(input: Buffer | Uint8Array | string): string | null {
  const normalized = normalizeTestContent(input)
  if (normalized === null) return null
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

interface GitBlobReadResult {
  ok: boolean
  buffer: Buffer | null
  reason: string | null
}

function readGitBlob(root: string, sha: string | null, path: string, label: string): GitBlobReadResult {
  if (!sha) {
    return { ok: false, buffer: null, reason: `${label} ${path} is unavailable because there is no comparison base commit` }
  }
  const result = runGitRaw(root, ['show', `${sha}:${path}`])
  if (!result.ok) {
    const detail = gitErrorText(result)
    return {
      ok: false,
      buffer: null,
      reason: `${label} ${path} is missing or unreadable at ${sha}${detail ? ` (${detail})` : ''}`,
    }
  }
  return { ok: true, buffer: result.stdout, reason: null }
}

function readWorkingTreeTestContent(root: string, path: string): GitBlobReadResult {
  try {
    const full = resolve(root, path)
    const stats = lstatSync(full)
    if (!stats.isFile()) {
      return { ok: false, buffer: null, reason: `working tree test ${path} is not a regular file` }
    }
    return { ok: true, buffer: readFileSync(full), reason: null }
  } catch (error) {
    return {
      ok: false,
      buffer: null,
      reason: `working tree test ${path} is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

function validateLiteralTestPath(value: unknown, label: string, issues: string[]): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push(`${label}: expected a non-empty repo-relative test path`)
    return null
  }
  if (/[*?]/.test(value)) {
    issues.push(`${label}: wildcard/global paths are not allowed (${JSON.stringify(value)})`)
    return null
  }
  const posix = value.replace(/\\/g, '/')
  if (posix.endsWith('/') || posix.split('/').some(segment => segment === '' || segment === '.')) {
    issues.push(`${label}: ${JSON.stringify(value)} must be a canonical repo-relative file path`)
    return null
  }
  let normalized: string
  try {
    normalized = normalizeRepoRelativePath(value, label)
  } catch (error) {
    issues.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
  if (runnableTestKind(normalized) === null) {
    issues.push(`${label}: ${normalized} is not a runnable test path`)
    return null
  }
  return normalized
}

function inventoryFromPaths(paths: readonly string[]): Inventory {
  const nodeTests = new Set<string>()
  const browserTests = new Set<string>()
  for (const raw of paths) {
    const path = raw.replace(/\\/g, '/')
    const kind = runnableTestKind(path)
    if (kind === 'node') nodeTests.add(path)
    else if (kind === 'browser') browserTests.add(path)
  }
  const sortedNode = [...nodeTests].sort()
  const sortedBrowser = [...browserTests].sort()
  return {
    nodeTests: sortedNode,
    browserTests: sortedBrowser,
    allTests: [...new Set([...sortedNode, ...sortedBrowser])].sort(),
  }
}

function listTreePathsAtCommit(root: string, sha: string): string[] {
  const result = runGitRaw(root, ['ls-tree', '-r', '-z', '--name-only', sha])
  if (!result.ok) {
    throw new VerificationError('GIT_FAILED', `git ls-tree failed for ${sha}: ${gitErrorText(result)}`)
  }
  const paths: string[] = []
  for (const raw of splitNul(result.stdout)) {
    if (!raw) continue
    paths.push(normalizeRepoRelativePath(raw, 'git tree path'))
  }
  return paths
}

function inventoryAtCommit(root: string, sha: string): Inventory {
  return inventoryFromPaths(listTreePathsAtCommit(root, sha))
}

interface OwnerInfo {
  modules: Set<string>
  tooling: Set<number>
  labels: Set<string>
}

function createOwnerInfo(): OwnerInfo {
  return { modules: new Set<string>(), tooling: new Set<number>(), labels: new Set<string>() }
}

function addOwnerPath(
  owners: Map<string, OwnerInfo>,
  path: string,
  moduleId: string | null,
  toolingIndex: number | null,
): void {
  if (moduleId === null && toolingIndex === null) return
  const entry = owners.get(path) ?? createOwnerInfo()
  if (moduleId !== null) {
    entry.modules.add(moduleId)
    entry.labels.add(`module ${moduleId}`)
  }
  if (toolingIndex !== null) {
    entry.tooling.add(toolingIndex)
    entry.labels.add(`tooling[${toolingIndex}]`)
  }
  owners.set(path, entry)
}

function extractMapOwnership(raw: unknown, inventoryPaths: readonly string[]): {
  owners: Map<string, OwnerInfo>
  referenced: Set<string>
  invalidReason: string | null
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { owners: new Map(), referenced: new Set(), invalidReason: 'map must be a JSON object' }
  }
  const record = raw as Record<string, unknown>
  if (!Array.isArray(record.modules)) {
    return { owners: new Map(), referenced: new Set(), invalidReason: 'modules must be an array' }
  }
  const owners = new Map<string, OwnerInfo>()
  const referenced = new Set<string>()
  const addReference = (reference: unknown, moduleId: string | null, toolingIndex: number | null): void => {
    if (typeof reference !== 'string' || reference.trim().length === 0) return
    const normalized = reference.replace(/\\/g, '/')
    if (/[*?]/.test(normalized)) {
      for (const candidate of inventoryPaths) {
        if (!matchGlob(normalized, candidate)) continue
        referenced.add(candidate)
        addOwnerPath(owners, candidate, moduleId, toolingIndex)
      }
      return
    }
    try {
      const path = normalizeRepoRelativePath(normalized, 'comparison base map reference')
      referenced.add(path)
      addOwnerPath(owners, path, moduleId, toolingIndex)
    } catch {
      // Ignore malformed entries in the historical map; the base test inventory still drives deletion detection.
    }
  }
  for (const entry of record.modules) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    const moduleId = typeof item.id === 'string' && item.id.length > 0 ? item.id : null
    if (Array.isArray(item.nodeTests)) {
      for (const reference of item.nodeTests) addReference(reference, moduleId, null)
    }
    if (Array.isArray(item.browserTests)) {
      for (const reference of item.browserTests) addReference(reference, moduleId, null)
    }
  }
  if (Array.isArray(record.tooling)) {
    for (const [index, entry] of record.tooling.entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const item = entry as Record<string, unknown>
      if (!Array.isArray(item.tests)) continue
      for (const reference of item.tests) addReference(reference, null, index)
    }
  }
  return { owners, referenced, invalidReason: null }
}

function buildOwnerInfoFromMap(map: VerificationMap): Map<string, OwnerInfo> {
  const owners = new Map<string, OwnerInfo>()
  for (const module of map.modules) {
    for (const path of module.nodeTests) addOwnerPath(owners, path, module.id, null)
    for (const path of module.browserTests) addOwnerPath(owners, path, module.id, null)
  }
  for (const [index, entry] of map.tooling.entries()) {
    for (const path of entry.tests) addOwnerPath(owners, path, null, index)
  }
  return owners
}

function resolveComparisonMapRelativePath(root: string, mapPath: string | undefined): string | null {
  if (mapPath === undefined) return MAP_RELATIVE_PATH
  const absolute = isAbsolute(mapPath) ? mapPath : resolve(root, mapPath)
  const rel = relative(root, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return normalizeRepoRelativePath(toPosix(rel), 'verification map path')
}

interface ComparisonBaseData {
  sha: string | null
  inventory: Inventory
  mapStatus: 'ok' | 'missing' | 'invalid' | 'unavailable' | 'no-base'
  owners: Map<string, OwnerInfo>
  referenced: Set<string>
  warnings: string[]
}

function loadComparisonBase(
  root: string,
  options: PlanOptions,
  discovery: DiscoveryResult,
): ComparisonBaseData {
  const warnings: string[] = []
  const sha = discovery.comparisonBase
  if (sha === null) {
    return {
      sha: null,
      inventory: inventoryFromPaths([]),
      mapStatus: 'no-base',
      owners: new Map(),
      referenced: new Set(),
      warnings,
    }
  }
  const inventory = inventoryAtCommit(root, sha)
  const mapRelative = resolveComparisonMapRelativePath(root, options.mapPath)
  if (mapRelative === null) {
    warnings.push(
      `Comparison base verification map is unavailable at ${sha}; using base test inventory fallback and retaining deleted test gaps`,
    )
    return { sha, inventory, mapStatus: 'unavailable', owners: new Map(), referenced: new Set(), warnings }
  }
  const shown = runGitRaw(root, ['show', `${sha}:${mapRelative}`])
  if (!shown.ok) {
    warnings.push(
      `Comparison base verification map ${mapRelative} is missing at ${sha}; using base test inventory fallback and retaining deleted test gaps`,
    )
    return { sha, inventory, mapStatus: 'missing', owners: new Map(), referenced: new Set(), warnings }
  }
  let raw: unknown
  try {
    raw = JSON.parse(shown.stdout.toString('utf8'))
  } catch (error) {
    warnings.push(
      `Comparison base verification map ${mapRelative} is invalid at ${sha} (invalid JSON: ${error instanceof Error ? error.message : String(error)}); using base test inventory fallback and retaining deleted test gaps`,
    )
    return { sha, inventory, mapStatus: 'invalid', owners: new Map(), referenced: new Set(), warnings }
  }
  const extracted = extractMapOwnership(raw, inventory.allTests)
  if (extracted.invalidReason) {
    warnings.push(
      `Comparison base verification map ${mapRelative} is invalid at ${sha} (${extracted.invalidReason}); using base test inventory fallback and retaining deleted test gaps`,
    )
    return { sha, inventory, mapStatus: 'invalid', owners: new Map(), referenced: new Set(), warnings }
  }
  return {
    sha,
    inventory,
    mapStatus: 'ok',
    owners: extracted.owners,
    referenced: extracted.referenced,
    warnings,
  }
}

export interface CheckTestRequirements {
  nodeTests: string[]
  browserTests: string[]
  missingNodeTests: string[]
  missingBrowserTests: string[]
}

/**
 * Shared planner/executor rule for tests that are owned by a selected check.
 * The planner expands these into `plan.nodeTests`/`plan.browserTests`, so the
 * executor must not add any check-owned tests on its own.
 */
export function resolveCheckTestRequirements(
  check: CheckId,
  inventory: { nodeTests: readonly string[]; browserTests: readonly string[] },
  options: { noBrowser?: boolean } = {},
): CheckTestRequirements {
  const nodeSet = new Set(inventory.nodeTests)
  const browserSet = new Set(inventory.browserTests)
  const expectedNode = check === 'i18n'
    ? [I18N_NODE_TEST]
    : check === 'docs'
      ? [...DOCS_TEST_FILES]
      : []
  const expectedBrowser = check === 'i18n' && options.noBrowser !== true ? [I18N_BROWSER_TEST] : []
  const nodeTests = expectedNode.filter(file => nodeSet.has(file)).sort()
  const browserTests = expectedBrowser.filter(file => browserSet.has(file)).sort()
  const missingNodeTests = expectedNode.filter(file => !nodeSet.has(file)).sort()
  const missingBrowserTests = expectedBrowser.filter(file => !browserSet.has(file)).sort()
  return { nodeTests, browserTests, missingNodeTests, missingBrowserTests }
}

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
}

function runGitRaw(cwd: string, args: string[]): GitResult {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'buffer',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    env: gitEnv(),
  })
  if (result.error) {
    return { ok: false, status: result.status, stdout: Buffer.alloc(0), stderr: '', error: result.error }
  }
  const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? '')
  const stderrBuffer = Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.from(result.stderr ?? '')
  return {
    ok: result.status === 0,
    status: result.status,
    stdout,
    stderr: stderrBuffer.toString('utf8').trim(),
    error: null,
  }
}

function gitErrorText(result: GitResult): string {
  if (result.error) return result.error.message
  return result.stderr || `exit ${result.status}`
}

function runGit(cwd: string, args: string[]): Buffer {
  const result = runGitRaw(cwd, args)
  if (!result.ok) {
    if (result.error) {
      throw new VerificationError('GIT_FAILED', `Unable to run git: ${result.error.message}`)
    }
    throw new VerificationError('GIT_FAILED', `git ${args.join(' ')} failed: ${gitErrorText(result)}`)
  }
  return result.stdout
}

function runGitText(cwd: string, args: string[]): string {
  return runGit(cwd, args).toString('utf8').replace(/\r?\n$/, '')
}

function resolveRepoRoot(cwd: string): string {
  if (!existsSync(cwd)) throw new VerificationError('INVALID_CWD', `Working directory does not exist: ${cwd}`)
  let result: GitResult
  try {
    result = runGitRaw(cwd, ['rev-parse', '--show-toplevel'])
  } catch (error) {
    throw new VerificationError('NOT_A_REPOSITORY', `Unable to run git in ${cwd}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!result.ok) {
    throw new VerificationError('NOT_A_REPOSITORY', `Not a Git repository: ${cwd}${result.stderr ? ` (${result.stderr})` : ''}`)
  }
  const raw = result.stdout.toString('utf8').replace(/\r?\n$/, '')
  if (!raw) throw new VerificationError('NOT_A_REPOSITORY', `Not a Git repository: ${cwd}`)
  try {
    return realpathSync.native(raw)
  } catch {
    return resolve(raw)
  }
}

function assertNotShallow(root: string): void {
  const shallow = runGitText(root, ['rev-parse', '--is-shallow-repository']).trim()
  if (shallow === 'true') {
    throw new VerificationError(
      'SHALLOW_REPOSITORY',
      'Repository is shallow; full history is required for reliable verification planning',
    )
  }
}

function splitNul(output: Buffer): string[] {
  const text = output.toString('utf8')
  if (text.length === 0) return []
  const tokens = text.split('\0')
  if (tokens[tokens.length - 1] === '') tokens.pop()
  return tokens
}

function emitRename(files: ChangedFile[], oldPath: string, newPath: string, kind: 'renamed' | 'copied'): void {
  files.push({ path: newPath, status: kind, oldPath })
  files.push({ path: oldPath, status: kind === 'renamed' ? 'renamed-from' : 'copied-from', newPath })
}

function sortChangedFiles(files: ChangedFile[]): ChangedFile[] {
  const seen = new Set<string>()
  const unique: ChangedFile[] = []
  for (const file of files) {
    const key = JSON.stringify([file.path, file.status, file.oldPath ?? '', file.newPath ?? ''])
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(file)
  }
  unique.sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1
    if (a.status !== b.status) return a.status < b.status ? -1 : 1
    return (a.oldPath ?? '').localeCompare(b.oldPath ?? '')
  })
  return unique
}

function parseDefaultStatus(output: Buffer): ChangedFile[] {
  const tokens = splitNul(output)
  const files: ChangedFile[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    index += 1
    if (token.length < 4 || token[2] !== ' ') {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected git status record: ${JSON.stringify(token)}`)
    }
    const x = token[0]
    const y = token[1]
    const currentPathRaw = token.slice(3)
    const currentPath = normalizeRepoRelativePath(currentPathRaw, 'git status path')
    const isRename = x === 'R' || y === 'R'
    const isCopy = x === 'C' || y === 'C'
    let oldPath: string | undefined
    if (isRename || isCopy) {
      if (index >= tokens.length) {
        throw new VerificationError('GIT_OUTPUT_INVALID', `Rename/copy record for ${currentPath} is missing its source path`)
      }
      oldPath = normalizeRepoRelativePath(tokens[index], 'git status rename source')
      index += 1
    }
    if (isRename && oldPath) {
      emitRename(files, oldPath, currentPath, 'renamed')
      continue
    }
    if (isCopy && oldPath) {
      emitRename(files, oldPath, currentPath, 'copied')
      continue
    }
    const code = `${x}${y}`
    let status: FileChangeStatus
    if (x === 'U' || y === 'U' || code === 'AA' || code === 'DD') status = 'unmerged'
    else if (x === '?' && y === '?') status = 'untracked'
    else if (x === 'D' || y === 'D') status = 'deleted'
    else if (x === 'A' || y === 'A') status = 'added'
    else if (x === 'T' || y === 'T') status = 'typechanged'
    else if (x === 'M' || y === 'M') status = 'modified'
    else if (x === ' ' && y === ' ') continue
    else {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected git status code ${JSON.stringify(code)} for ${currentPath}`)
    }
    files.push({ path: currentPath, status })
  }
  return sortChangedFiles(files)
}

function parseNameStatus(output: Buffer): ChangedFile[] {
  const tokens = splitNul(output)
  const files: ChangedFile[] = []
  let index = 0
  while (index < tokens.length) {
    const code = tokens[index]
    index += 1
    if (!/^(?:[AMDTUXC]|R\d*|C\d*)$/.test(code)) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected git diff status token: ${JSON.stringify(code)}`)
    }
    const first = code[0]
    if (first === 'R' || first === 'C') {
      if (index + 1 >= tokens.length) {
        throw new VerificationError('GIT_OUTPUT_INVALID', `Rename/copy record ${code} is missing source or destination path`)
      }
      const oldPath = normalizeRepoRelativePath(tokens[index], 'git diff rename source')
      const newPath = normalizeRepoRelativePath(tokens[index + 1], 'git diff rename destination')
      index += 2
      emitRename(files, oldPath, newPath, first === 'R' ? 'renamed' : 'copied')
      continue
    }
    if (index >= tokens.length) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `git diff record ${code} is missing its path`)
    }
    const path = normalizeRepoRelativePath(tokens[index], 'git diff path')
    index += 1
    const status: FileChangeStatus = first === 'A' ? 'added'
      : first === 'D' ? 'deleted'
        : first === 'T' ? 'typechanged'
          : first === 'U' ? 'unmerged'
            : first === 'M' ? 'modified'
              : 'modified'
    files.push({ path, status })
  }
  return sortChangedFiles(files)
}

function parseRawDiffTree(output: Buffer): ChangedFile[] {
  const tokens = splitNul(output)
  const files: ChangedFile[] = []
  let index = 0
  if (tokens.length > 0 && tokens[0].length > 0 && !tokens[0].startsWith(':')) {
    if (!/^[0-9a-f]{7,64}$/i.test(tokens[0])) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected diff-tree header: ${JSON.stringify(tokens[0])}`)
    }
    index += 1
  }
  while (index < tokens.length) {
    const record = tokens[index]
    index += 1
    if (!record.startsWith(':')) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected diff-tree record: ${JSON.stringify(record)}`)
    }
    const parts = record.slice(1).split(' ')
    if (parts.length < 5) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Malformed diff-tree record: ${JSON.stringify(record)}`)
    }
    const code = parts[4]
    const first = code[0]
    if (!'AMDTURC'.includes(first)) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected diff-tree status: ${JSON.stringify(code)}`)
    }
    if (first === 'R' || first === 'C') {
      if (index + 1 >= tokens.length) {
        throw new VerificationError('GIT_OUTPUT_INVALID', `diff-tree rename/copy record ${code} is missing paths`)
      }
      const oldPath = normalizeRepoRelativePath(tokens[index], 'diff-tree rename source')
      const newPath = normalizeRepoRelativePath(tokens[index + 1], 'diff-tree rename destination')
      index += 2
      emitRename(files, oldPath, newPath, first === 'R' ? 'renamed' : 'copied')
      continue
    }
    if (index >= tokens.length) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `diff-tree record ${code} is missing its path`)
    }
    const path = normalizeRepoRelativePath(tokens[index], 'diff-tree path')
    index += 1
    const status: FileChangeStatus = first === 'A' ? 'added'
      : first === 'D' ? 'deleted'
        : first === 'T' ? 'typechanged'
          : first === 'U' ? 'unmerged'
            : first === 'M' ? 'modified'
              : 'modified'
    files.push({ path, status })
  }
  return sortChangedFiles(files)
}

function resolveCommit(root: string, ref: string, label: string): string {
  if (!ref || ref.trim().length === 0 || ref.includes('\0')) {
    throw new VerificationError('INVALID_REF', `${label}: ref must be a non-empty string`)
  }
  const result = runGitRaw(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  if (!result.ok) {
    throw new VerificationError('INVALID_REF', `Invalid ${label} ref ${JSON.stringify(ref)}${result.stderr ? `: ${result.stderr}` : ''}`)
  }
  const sha = result.stdout.toString('utf8').trim()
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) {
    throw new VerificationError('GIT_OUTPUT_INVALID', `Unable to resolve ${label} ref ${JSON.stringify(ref)} to a commit`)
  }
  return sha
}

interface DiscoveryResult {
  mode: PlanModeInfo
  files: ChangedFile[]
  comparisonBase: string | null
  targetSha: string | null
}

function normalizeExplicitFile(cwd: string, root: string, input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new VerificationError('INVALID_PATH', '--file requires a non-empty path')
  }
  if (input.includes('\0')) throw new VerificationError('INVALID_PATH', '--file path contains a NUL byte')
  const candidate = process.platform === 'win32' ? input : input.replace(/\\/g, '/')
  const absolute = resolve(cwd, candidate)
  const rel = relative(root, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new VerificationError('INVALID_PATH', `Explicit path escapes the repository root: ${JSON.stringify(input)}`)
  }
  return normalizeRepoRelativePath(toPosix(rel), 'explicit path')
}

interface HeadState {
  kind: 'commit' | 'unborn'
  ref: string | null
  sha: string | null
}

/**
 * Distinguish a normal HEAD commit and a true unborn initial branch (HEAD is a
 * symbolic ref whose target does not exist yet) from a corrupt/invalid HEAD.
 */
function detectHeadState(root: string): HeadState {
  const head = runGitRaw(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (head.ok) {
    const sha = head.stdout.toString('utf8').trim()
    if (!/^[0-9a-f]{7,64}$/i.test(sha)) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unable to resolve HEAD to a commit: ${JSON.stringify(sha)}`)
    }
    return { kind: 'commit', ref: null, sha }
  }
  if (head.error) {
    throw new VerificationError('GIT_FAILED', `Unable to inspect HEAD: ${head.error.message}`)
  }
  const symbolic = runGitRaw(root, ['symbolic-ref', '--quiet', 'HEAD'])
  if (!symbolic.ok) {
    if (symbolic.error) {
      throw new VerificationError('GIT_FAILED', `Unable to inspect HEAD: ${symbolic.error.message}`)
    }
    const detail = head.stderr || symbolic.stderr
    throw new VerificationError('GIT_FAILED', `HEAD is not a valid commit or symbolic reference${detail ? `: ${detail}` : ''}`)
  }
  const ref = symbolic.stdout.toString('utf8').trim()
  if (!/^refs\/.+/.test(ref)) {
    throw new VerificationError('GIT_FAILED', `HEAD symbolic reference is invalid: ${JSON.stringify(ref)}`)
  }
  const refObject = runGitRaw(root, ['rev-parse', '--verify', '--quiet', ref])
  if (refObject.ok) {
    throw new VerificationError('GIT_FAILED', `HEAD points to ${ref}, which exists but does not resolve to a commit`)
  }
  if (refObject.error) {
    throw new VerificationError('GIT_FAILED', `Unable to verify HEAD ref ${ref}: ${refObject.error.message}`)
  }
  if (refObject.status !== 1) {
    throw new VerificationError('GIT_FAILED', `Unable to verify HEAD ref ${ref}${refObject.stderr ? `: ${refObject.stderr}` : ''}`)
  }
  return { kind: 'unborn', ref, sha: null }
}

function repositoryHasNoHistory(root: string): boolean {
  let head: HeadState
  try {
    head = detectHeadState(root)
  } catch {
    return false
  }
  if (head.kind !== 'unborn') return false
  const refs = runGitRaw(root, ['for-each-ref', '--format=%(refname)'])
  if (!refs.ok) return false
  return refs.stdout.toString('utf8').trim().length === 0
}

function discoverChanges(root: string, cwd: string, options: PlanOptions): DiscoveryResult {
  const modeInputs = [
    options.base !== undefined ? 'base' : null,
    options.commit !== undefined ? 'commit' : null,
    options.range !== undefined ? 'range' : null,
    options.files !== undefined ? 'files' : null,
  ].filter((value): value is string => value !== null)
  if (modeInputs.length > 1) {
    throw new VerificationError('CONFLICTING_ARGS', `Conflicting discovery modes: ${modeInputs.join(', ')}`)
  }
  const baseMode = {
    kind: 'working-tree' as PlanModeKind,
    base: null as string | null,
    mergeBase: null as string | null,
    commit: null as string | null,
    commitSha: null as string | null,
    range: null as string | null,
    comparisonBase: null as string | null,
    explicitFiles: [] as string[],
    noBrowser: options.noBrowser === true,
    note: null as string | null,
  }

  if (options.base !== undefined) {
    const ref = options.base.trim()
    let baseSha: string
    try {
      baseSha = resolveCommit(root, ref, 'base')
    } catch (error) {
      if (error instanceof VerificationError && error.code === 'INVALID_REF' && repositoryHasNoHistory(root)) {
        throw new VerificationError('GIT_NO_HEAD', `Repository has no HEAD commit or history; --base requires commit history (${error.message})`)
      }
      throw error
    }
    const headState = detectHeadState(root)
    if (headState.kind === 'unborn') {
      throw new VerificationError('GIT_NO_HEAD', 'Repository has no HEAD commit; --base requires commit history')
    }
    const mergeBaseResult = runGitRaw(root, ['merge-base', baseSha, 'HEAD'])
    if (!mergeBaseResult.ok) {
      if (mergeBaseResult.status === 1) {
        throw new VerificationError('MISSING_MERGE_BASE', `No merge-base between base ${JSON.stringify(ref)} and HEAD`)
      }
      throw new VerificationError('GIT_FAILED', `git merge-base failed: ${gitErrorText(mergeBaseResult)}`)
    }
    const mergeBase = mergeBaseResult.stdout.toString('utf8').trim()
    if (!/^[0-9a-f]{7,64}$/i.test(mergeBase)) {
      throw new VerificationError('GIT_OUTPUT_INVALID', `Unexpected merge-base output: ${JSON.stringify(mergeBase)}`)
    }
    const files = parseNameStatus(runGit(root, ['diff', '--name-status', '-z', '-M', mergeBase]))
    const untracked = splitNul(runGit(root, ['ls-files', '--others', '--exclude-standard', '-z']))
    for (const rawPath of untracked) {
      if (!rawPath) continue
      files.push({ path: normalizeRepoRelativePath(rawPath, 'untracked path'), status: 'untracked' })
    }
    return {
      mode: {
        ...baseMode,
        kind: 'base',
        base: ref,
        mergeBase,
        comparisonBase: mergeBase,
        note: 'Merge-base comparison includes staged, unstaged, and untracked working-tree changes.',
      },
      files: sortChangedFiles(files),
      comparisonBase: mergeBase,
      targetSha: null,
    }
  }

  if (options.commit !== undefined) {
    const ref = options.commit.trim()
    let commitSha: string
    try {
      commitSha = resolveCommit(root, ref, 'commit')
    } catch (error) {
      if (error instanceof VerificationError && error.code === 'INVALID_REF' && repositoryHasNoHistory(root)) {
        throw new VerificationError('GIT_NO_HEAD', `Repository has no HEAD commit or history; --commit requires commit history (${error.message})`)
      }
      throw error
    }
    const parents = runGitText(root, ['rev-list', '--parents', '-n', '1', commitSha]).trim().split(/\s+/)
    const parentBase = parents.length > 1 ? parents[1] : null
    let args: string[]
    if (parents.length > 2) {
      // A merge commit has no single diff-tree output; use its first-parent change.
      args = ['diff-tree', '-r', '-z', '-M', '--no-commit-id', `${commitSha}^1`, commitSha]
    } else {
      args = ['diff-tree', '-r', '-z', '-M', '--root', commitSha]
    }
    const files = parseRawDiffTree(runGit(root, args))
    return {
      mode: { ...baseMode, kind: 'commit', commit: ref, commitSha, comparisonBase: parentBase },
      files,
      comparisonBase: parentBase,
      targetSha: commitSha,
    }
  }

  if (options.range !== undefined) {
    const range = options.range.trim()
    if (!range || range.includes('...') || range.split('..').length !== 2) {
      throw new VerificationError('INVALID_RANGE', `Invalid --range ${JSON.stringify(options.range)}; expected <from>..<to>`)
    }
    const [fromRef, toRef] = range.split('..')
    if (!fromRef || !toRef) {
      throw new VerificationError('INVALID_RANGE', `Invalid --range ${JSON.stringify(options.range)}; both endpoints are required`)
    }
    let fromSha: string
    let toSha: string
    try {
      fromSha = resolveCommit(root, fromRef, 'range start')
      toSha = resolveCommit(root, toRef, 'range end')
    } catch (error) {
      if (error instanceof VerificationError && error.code === 'INVALID_REF' && repositoryHasNoHistory(root)) {
        throw new VerificationError('GIT_NO_HEAD', `Repository has no HEAD commit or history; --range requires commit history (${error.message})`)
      }
      throw error
    }
    const files = parseNameStatus(runGit(root, ['diff', '--name-status', '-z', '-M', `${fromSha}..${toSha}`]))
    return {
      mode: {
        ...baseMode,
        kind: 'range',
        range,
        comparisonBase: fromSha,
        note: `Comparing ${fromRef} (${fromSha})..${toRef} (${toSha})`,
      },
      files,
      comparisonBase: fromSha,
      targetSha: toSha,
    }
  }

  if (options.files !== undefined) {
    if (options.files.length === 0) throw new VerificationError('INVALID_ARGS', '--file requires at least one path')
    const headState = detectHeadState(root)
    const comparisonBase = headState.kind === 'commit' ? headState.sha : null
    const files: ChangedFile[] = []
    for (const input of options.files) {
      const path = normalizeExplicitFile(cwd, root, input)
      let status: FileChangeStatus = 'explicit'
      if (comparisonBase !== null && !existsSync(resolve(root, path))) {
        const inBase = runGitRaw(root, ['cat-file', '-e', `${comparisonBase}:${path}`])
        if (inBase.ok) status = 'deleted'
      }
      files.push({ path, status })
    }
    const sorted = sortChangedFiles(files)
    return {
      mode: {
        ...baseMode,
        kind: 'explicit',
        comparisonBase,
        explicitFiles: sorted.map(file => file.path),
        note: 'Explicit path selection only; does not include other local changes.',
      },
      files: sorted,
      comparisonBase,
      targetSha: null,
    }
  }

  const headState = detectHeadState(root)
  const comparisonBase = headState.kind === 'commit' ? headState.sha : null
  const files = parseDefaultStatus(runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']))
  return {
    mode: {
      ...baseMode,
      kind: 'working-tree',
      comparisonBase,
      note: headState.kind === 'unborn'
        ? 'Staged, unstaged, and untracked changes in a repository with an unborn HEAD (no commits yet).'
        : 'Staged, unstaged, and untracked changes relative to HEAD.',
    },
    files,
    comparisonBase,
    targetSha: null,
  }
}

function asStringArray(value: unknown, label: string, issues: string[], defaultEmpty = true): string[] {
  if (value === undefined && defaultEmpty) return []
  if (!Array.isArray(value)) {
    issues.push(`${label}: expected an array`)
    return []
  }
  const result: string[] = []
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      issues.push(`${label}[${index}]: expected a non-empty string`)
      continue
    }
    result.push(entry)
  }
  return result
}

interface TestReferenceResult {
  matched: string[]
  deleted: string[]
  valid: boolean
}

function defaultDeletedAction(path: string): string {
  return `Restore ${path}, map a verified replacement in ${MAP_RELATIVE_PATH}, or record an explicit owner disposition (replace/retire).`
}

function recordDeletedDisposition(
  path: string,
  ownerLabel: string,
  warnings: string[],
  deletedTests: DeletedTestDisposition[],
  comparisonBase: string | null = null,
): void {
  const already = deletedTests.find(item => item.path === path)
  if (already) {
    if (!already.owners.includes(ownerLabel)) {
      already.owners.push(ownerLabel)
      already.owners.sort()
      already.owner = already.owners.join(', ')
    }
  } else {
    deletedTests.push({
      path,
      oldPath: path,
      owners: [ownerLabel],
      owner: ownerLabel,
      category: categoryForTestPath(path),
      deletedAtBase: comparisonBase,
      disposition: 'requires-owner-disposition',
      resolved: false,
      action: defaultDeletedAction(path),
      message: `Mapped test ${path} was deleted or moved; update the verification map or record an owner disposition.`,
    })
  }
  const warning = `Deleted mapped test requires explicit disposition: ${path}`
  if (!warnings.includes(warning)) warnings.push(warning)
}

function resolveTestReference(
  rawPath: string,
  kind: 'node' | 'browser' | 'any',
  label: string,
  context: ValidationContext,
  issues: string[],
  warnings: string[],
  deletedTests: DeletedTestDisposition[],
  ownerLabel: string,
): TestReferenceResult {
  const path = rawPath.replace(/\\/g, '/')
  if (/[*?]/.test(path)) {
    const pattern = validatePattern(path, label, issues)
    if (!pattern) return { matched: [], deleted: [], valid: false }
    const pool = kind === 'node'
      ? context.inventory.nodeTests
      : kind === 'browser'
        ? context.inventory.browserTests
        : context.inventory.allTests
    const matched = pool.filter(candidate => matchGlob(pattern, candidate)).sort()
    if (matched.length > 0) return { matched, deleted: [], valid: true }
    const deleted = [...context.deletedPaths].filter(candidate => matchGlob(pattern, candidate)).sort()
    if (deleted.length > 0) {
      for (const missing of deleted) recordDeletedDisposition(missing, ownerLabel, warnings, deletedTests, context.comparisonBase ?? null)
      return { matched: [], deleted, valid: true }
    }
    issues.push(`${label}: test pattern ${JSON.stringify(path)} matched no discovered runnable tests`)
    return { matched: [], deleted: [], valid: false }
  }
  let normalized: string
  try {
    normalized = normalizeRepoRelativePath(path, label)
  } catch (error) {
    issues.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
    return { matched: [], deleted: [], valid: false }
  }
  const inNode = context.inventory.nodeTests.includes(normalized)
  const inBrowser = context.inventory.browserTests.includes(normalized)
  const categoryOk = kind === 'node' ? inNode : kind === 'browser' ? inBrowser : (inNode || inBrowser)
  if (categoryOk) return { matched: [normalized], deleted: [], valid: true }
  const fullPath = resolve(context.root, normalized)
  const exists = existsSync(fullPath)
  if (!exists && context.deletedPaths.has(normalized)) {
    recordDeletedDisposition(normalized, ownerLabel, warnings, deletedTests, context.comparisonBase ?? null)
    return { matched: [], deleted: [normalized], valid: true }
  }
  if (exists) {
    const expected = kind === 'node'
      ? 'a discovered node test (tests/*.test.ts or verification/collaboration/*.test.ts)'
      : kind === 'browser'
        ? 'a discovered browser spec (tests/browser/*.spec.ts)'
        : 'a discovered runnable test'
    issues.push(`${label}: ${normalized} exists but is not ${expected}`)
  } else {
    issues.push(`${label}: referenced test does not exist: ${normalized}`)
  }
  return { matched: [], deleted: [], valid: false }
}

export function validateVerificationMap(raw: unknown, context: ValidationContext): ValidatedMapResult {
  const issues: string[] = []
  const warnings: string[] = []
  const deletedTests: DeletedTestDisposition[] = []
  const testOwners = new Map<string, { modules: Set<string>; tooling: boolean }>()
  const addOwner = (path: string, moduleId: string | null): void => {
    const owner = testOwners.get(path) ?? { modules: new Set<string>(), tooling: false }
    if (moduleId) owner.modules.add(moduleId)
    else owner.tooling = true
    testOwners.set(path, owner)
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new VerificationError('MAP_INVALID', `${MAP_RELATIVE_PATH}: map must be a JSON object`)
  }
  const record = raw as Record<string, unknown>
  if (record.version !== 1) {
    issues.push(`version: expected 1, received ${JSON.stringify(record.version)}`)
  }
  if (!Array.isArray(record.modules)) {
    issues.push('modules: expected an array')
  }
  if (record.publicCore !== undefined && !Array.isArray(record.publicCore)) {
    issues.push('publicCore: expected an array')
  }
  if (record.docs !== undefined && !Array.isArray(record.docs)) {
    issues.push('docs: expected an array')
  }
  if (record.tooling !== undefined && !Array.isArray(record.tooling)) {
    issues.push('tooling: expected an array')
  }
  if (record.testDispositions !== undefined && !Array.isArray(record.testDispositions)) {
    issues.push('testDispositions: expected an array')
  }

  const modules: VerificationMapModule[] = []
  const moduleIds = new Set<string>()
  const moduleRaw = Array.isArray(record.modules) ? record.modules : []
  if (Array.isArray(record.modules) && moduleRaw.length === 0) {
    issues.push('modules: at least one module is required')
  }
  const pendingReferences: Array<{
    kind: 'module' | 'tooling'
    index: number
    field: 'nodeTests' | 'browserTests' | 'tests'
    path: string
    moduleId: string | null
    entryCount: number
  }> = []

  for (const [index, entry] of moduleRaw.entries()) {
    const label = `modules[${index}]`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`${label}: expected an object`)
      continue
    }
    const item = entry as Record<string, unknown>
    const id = item.id
    if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
      issues.push(`${label}.id: expected a valid kebab-case module id, received ${JSON.stringify(id)}`)
    } else if (moduleIds.has(id)) {
      issues.push(`${label}.id: duplicate module id ${JSON.stringify(id)}`)
    } else {
      moduleIds.add(id)
    }
    const description = item.description === undefined ? '' : item.description
    if (typeof description !== 'string') issues.push(`${label}.description: expected a string`)

    const sourceRaw = asStringArray(item.source, `${label}.source`, issues)
    const source: string[] = []
    for (const [patternIndex, pattern] of sourceRaw.entries()) {
      const valid = validatePattern(pattern, `${label}.source[${patternIndex}]`, issues)
      if (valid) source.push(valid)
    }
    const nodeTestsRaw = asStringArray(item.nodeTests, `${label}.nodeTests`, issues)
    const nodeTests: string[] = []
    for (const [testIndex, path] of nodeTestsRaw.entries()) {
      const normalizedPath = path.replace(/\\/g, '/')
      nodeTests.push(normalizedPath)
      pendingReferences.push({ kind: 'module', index, field: 'nodeTests', path: normalizedPath, moduleId: typeof id === 'string' ? id : null, entryCount: testIndex })
    }
    const browserTestsRaw = asStringArray(item.browserTests, `${label}.browserTests`, issues)
    const browserTests: string[] = []
    for (const [testIndex, path] of browserTestsRaw.entries()) {
      const normalizedPath = path.replace(/\\/g, '/')
      browserTests.push(normalizedPath)
      pendingReferences.push({ kind: 'module', index, field: 'browserTests', path: normalizedPath, moduleId: typeof id === 'string' ? id : null, entryCount: testIndex })
    }
    const related = asStringArray(item.related, `${label}.related`, issues)
    const checksRaw = asStringArray(item.checks, `${label}.checks`, issues)
    const checks: ModuleCheckId[] = []
    for (const [checkIndex, check] of checksRaw.entries()) {
      if (!(STANDARD_CHECKS as readonly string[]).includes(check)) {
        issues.push(`${label}.checks[${checkIndex}]: unknown check ${JSON.stringify(check)} (allowed: ${STANDARD_CHECKS.join(', ')})`)
        continue
      }
      checks.push(check as ModuleCheckId)
    }
    if (typeof id === 'string' && source.length === 0 && nodeTests.length === 0 && browserTests.length === 0 && checks.length === 0) {
      issues.push(`${label}: module ${JSON.stringify(id)} is empty; declare source patterns, tests, or checks`)
    }
    if (typeof id === 'string' && moduleIds.has(id) && !modules.some(module => module.id === id)) {
      modules.push({
        id,
        description: typeof description === 'string' ? description : '',
        source,
        nodeTests,
        browserTests,
        related,
        checks,
      })
    }
  }

  const pendingRelated: Array<{ moduleId: string; related: string[]; label: string }> = []
  for (const module of modules) {
    pendingRelated.push({ moduleId: module.id, related: module.related, label: `module ${module.id}` })
  }
  for (const item of pendingRelated) {
    for (const relatedId of item.related) {
      if (relatedId === item.moduleId) {
        issues.push(`${item.label}.related: module cannot relate to itself (${JSON.stringify(relatedId)})`)
      } else if (!moduleIds.has(relatedId)) {
        issues.push(`${item.label}.related: unknown related module id ${JSON.stringify(relatedId)}`)
      }
    }
  }

  const publicCore: VerificationMapPublicCore[] = []
  const publicCoreRaw = Array.isArray(record.publicCore) ? record.publicCore : []
  for (const [index, entry] of publicCoreRaw.entries()) {
    const label = `publicCore[${index}]`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`${label}: expected an object`)
      continue
    }
    const item = entry as Record<string, unknown>
    const pattern = validatePattern(item.pattern, `${label}.pattern`, issues)
    const reason = item.reason
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      issues.push(`${label}.reason: expected a non-empty string`)
    }
    if (pattern) publicCore.push({ pattern, reason: typeof reason === 'string' ? reason : '' })
  }

  const docs: string[] = []
  const docsRaw = Array.isArray(record.docs) ? record.docs : []
  for (const [index, entry] of docsRaw.entries()) {
    const pattern = validatePattern(entry, `docs[${index}]`, issues)
    if (pattern) docs.push(pattern)
  }

  const tooling: VerificationMapTooling[] = []
  const toolingRaw = Array.isArray(record.tooling) ? record.tooling : []
  for (const [index, entry] of toolingRaw.entries()) {
    const label = `tooling[${index}]`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`${label}: expected an object`)
      continue
    }
    const item = entry as Record<string, unknown>
    const pattern = validatePattern(item.pattern, `${label}.pattern`, issues)
    const reason = item.reason
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      issues.push(`${label}.reason: expected a non-empty string`)
    }
    const testsRaw = asStringArray(item.tests, `${label}.tests`, issues)
    const tests: string[] = []
    for (const [testIndex, path] of testsRaw.entries()) {
      const normalizedPath = path.replace(/\\/g, '/')
      tests.push(normalizedPath)
      pendingReferences.push({ kind: 'tooling', index, field: 'tests', path: normalizedPath, moduleId: null, entryCount: testIndex })
    }
    if (pattern) tooling.push({ pattern, reason: typeof reason === 'string' ? reason : '', tests })
  }

  const testDispositions: VerificationMapTestDisposition[] = []
  const testDispositionPaths = new Set<string>()
  const testDispositionsRaw = Array.isArray(record.testDispositions) ? record.testDispositions : []
  for (const [index, entry] of testDispositionsRaw.entries()) {
    const label = `testDispositions[${index}]`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`${label}: expected an object`)
      continue
    }
    const item = entry as Record<string, unknown>
    const path = validateLiteralTestPath(item.path, `${label}.path`, issues)
    if (path) {
      if (testDispositionPaths.has(path)) {
        issues.push(`${label}.path: duplicate test disposition for ${path}`)
      } else {
        testDispositionPaths.add(path)
      }
    }
    const typeRaw = item.type
    let type: 'retired' | 'replaced' | null = null
    if (typeRaw !== 'retired' && typeRaw !== 'replaced') {
      issues.push(`${label}.type: expected "retired" or "replaced", received ${JSON.stringify(typeRaw)}`)
    } else {
      type = typeRaw
    }
    let reason: string | null = null
    if (typeof item.reason !== 'string' || item.reason.trim().length === 0) {
      issues.push(`${label}.reason: expected a non-empty reason string`)
    } else {
      reason = item.reason.trim()
    }
    let replacement: string | undefined
    if (type === 'retired') {
      if (item.replacement !== undefined) {
        issues.push(`${label}.replacement: not allowed when type is "retired"`)
      }
    } else if (type === 'replaced') {
      if (typeof item.replacement !== 'string' || item.replacement.trim().length === 0) {
        issues.push(`${label}.replacement: required non-empty runnable test path when type is "replaced"`)
      } else {
        const normalizedReplacement = validateLiteralTestPath(item.replacement, `${label}.replacement`, issues)
        if (normalizedReplacement) {
          replacement = normalizedReplacement
          if (path && normalizedReplacement === path) {
            issues.push(`${label}.replacement: must differ from the deleted path ${path}`)
          }
        }
      }
    }
    let hash: string | null = null
    if (typeof item.originalSha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(item.originalSha256)) {
      issues.push(`${label}.originalSha256: expected a 64-character hexadecimal SHA-256 hash of normalized base test content`)
    } else {
      hash = item.originalSha256.toLowerCase()
    }
    if (path && hash) {
      const baseBlob = readGitBlob(context.root, context.comparisonBase ?? null, path, 'original base test content')
      if (!baseBlob.ok || !baseBlob.buffer) {
        issues.push(`${label}.originalSha256: cannot verify ${path}: ${baseBlob.reason ?? 'base content is unavailable'}`)
      } else {
        const computed = normalizedTestContentSha256(baseBlob.buffer)
        if (computed === null) {
          issues.push(`${label}.originalSha256: base version of ${path} is not readable UTF-8 test content`)
        } else if (computed !== hash) {
          issues.push(
            `${label}.originalSha256: does not match normalized base content of ${path} at ${context.comparisonBase ?? '(none)'} (computed ${computed})`,
          )
        }
      }
    }
    if (path && type && reason && hash && (type === 'retired' || replacement)) {
      testDispositions.push({
        path,
        type,
        reason,
        originalSha256: hash,
        ...(replacement ? { replacement } : {}),
      })
    }
  }
  testDispositions.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  // Validate and expand test references (exact paths and globs) after modules/tooling exist.
  const moduleNodeExpanded = new Map<string, Set<string>>()
  const moduleBrowserExpanded = new Map<string, Set<string>>()
  const toolingExpanded = new Map<number, Set<string>>()
  const recordOwner = (path: string, moduleId: string | null): void => addOwner(path, moduleId)

  for (const reference of pendingReferences) {
    const kind: 'node' | 'browser' | 'any' = reference.kind === 'module'
      ? (reference.field === 'nodeTests' ? 'node' : 'browser')
      : 'any'
    const ownerLabel = reference.kind === 'module'
      ? `module ${reference.moduleId ?? '<invalid>'}`
      : `tooling[${reference.index}]`
    const label = reference.kind === 'module'
      ? `module ${reference.moduleId ?? '<invalid>'}.${reference.field}`
      : `tooling[${reference.index}].tests`
    const result = resolveTestReference(
      reference.path,
      kind,
      label,
      context,
      issues,
      warnings,
      deletedTests,
      ownerLabel,
    )
    for (const path of [...result.matched, ...result.deleted]) recordOwner(path, reference.kind === 'module' ? reference.moduleId : null)
    if (reference.kind === 'module') {
      if (!reference.moduleId) continue
      if (reference.field === 'nodeTests') {
        const set = moduleNodeExpanded.get(reference.moduleId) ?? new Set<string>()
        for (const path of result.matched) set.add(path)
        moduleNodeExpanded.set(reference.moduleId, set)
      } else {
        const set = moduleBrowserExpanded.get(reference.moduleId) ?? new Set<string>()
        for (const path of result.matched) set.add(path)
        moduleBrowserExpanded.set(reference.moduleId, set)
      }
    } else {
      const set = toolingExpanded.get(reference.index) ?? new Set<string>()
      for (const path of result.matched) set.add(path)
      toolingExpanded.set(reference.index, set)
    }
  }
  for (const module of modules) {
    module.nodeTests = [...(moduleNodeExpanded.get(module.id) ?? [])].sort()
    module.browserTests = [...(moduleBrowserExpanded.get(module.id) ?? [])].sort()
  }
  for (const [index, entry] of tooling.entries()) {
    entry.tests = [...(toolingExpanded.get(index) ?? [])].sort()
  }

  if (issues.length > 0) {
    throw new VerificationError('MAP_INVALID', `${MAP_RELATIVE_PATH}: ${issues.join('; ')}`)
  }

  const referenced = new Set<string>()
  for (const module of modules) {
    for (const path of module.nodeTests) referenced.add(path)
    for (const path of module.browserTests) referenced.add(path)
  }
  for (const entry of tooling) {
    for (const path of entry.tests) referenced.add(path)
  }
  const unclassifiedTests = context.inventory.allTests.filter(path => !referenced.has(path)).sort()

  return {
    map: {
      version: 1,
      modules,
      publicCore,
      docs,
      tooling,
      ...(testDispositions.length > 0 ? { testDispositions } : {}),
    },
    warnings: warnings.sort(),
    deletedTests: deletedTests.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    testDispositions,
    testOwners,
    unclassifiedTests,
  }
}

export function loadVerificationMap(root: string, mapPath: string | undefined, context: ValidationContext): ValidatedMapResult {
  const absoluteMap = mapPath === undefined
    ? resolve(root, MAP_RELATIVE_PATH)
    : (isAbsolute(mapPath) ? mapPath : resolve(root, mapPath))
  if (!existsSync(absoluteMap)) {
    throw new VerificationError('MAP_NOT_FOUND', `Verification map not found: ${toPosix(relative(root, absoluteMap)) || absoluteMap}`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(absoluteMap, 'utf8'))
  } catch (error) {
    throw new VerificationError('MAP_INVALID', `${toPosix(relative(root, absoluteMap))}: invalid JSON (${error instanceof Error ? error.message : String(error)})`)
  }
  return validateVerificationMap(raw, context)
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\\\''`)}'`
}

function commandString(args: string[]): string {
  return args.map(shellQuote).join(' ')
}

function checkCommand(check: CheckId): string | null {
  if (check === 'build') return 'pnpm build'
  if (check === 'style') return 'pnpm style:check'
  // i18n and docs checks execute through the normal node/browser test lists.
  return null
}

function readJsonLinesDurations(path: string): Record<string, number> {
  const result: Record<string, number> = {}
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const record = parsed as Record<string, unknown>
    const file = typeof record.file === 'string' ? record.file : null
    const duration = typeof record.durationMs === 'number'
      ? record.durationMs
      : typeof record.duration_ms === 'number'
        ? record.duration_ms
        : null
    if (file && duration !== null && Number.isFinite(duration) && duration >= 0) {
      result[file] = Math.max(result[file] ?? 0, duration)
    }
  }
  return result
}

function normalizeDurationKey(file: string, root: string): string | null {
  if (!file) return null
  if (isAbsolute(file)) {
    const rel = relative(root, file)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    return toPosix(rel)
  }
  try {
    return normalizeRepoRelativePath(file, 'duration path')
  } catch {
    return null
  }
}

function findFilesRecursively(directory: string, predicate: (name: string) => boolean, depth = 0): string[] {
  if (depth > 8 || !existsSync(directory)) return []
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  const found: string[] = []
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = resolve(directory, entry.name)
    if (entry.isDirectory()) found.push(...findFilesRecursively(full, predicate, depth + 1))
    else if (entry.isFile() && predicate(entry.name)) found.push(full)
  }
  return found.sort()
}

export function loadDurationData(root: string, options: PlanOptions): { data: DurationData; problems: string[] } {
  const problems: string[] = []
  if (options.durations) {
    return { data: { ...options.durations, sources: options.durations.sources ?? ['explicit'] }, problems }
  }
  if (options.durationFile) {
    const absolute = isAbsolute(options.durationFile) ? options.durationFile : resolve(root, options.durationFile)
    try {
      const parsed: unknown = JSON.parse(readFileSync(absolute, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected a JSON object')
      const record = parsed as Record<string, unknown>
      const data: DurationData = { sources: [toPosix(relative(root, absolute))] }
      for (const key of ['node', 'browser', 'checks'] as const) {
        const value = record[key]
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const entries: Record<string, number> = {}
          for (const [file, duration] of Object.entries(value as Record<string, unknown>)) {
            if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) entries[file] = duration
          }
          data[key] = entries
        }
      }
      return { data, problems }
    } catch (error) {
      problems.push(`duration file unreadable: ${absolute} (${error instanceof Error ? error.message : String(error)})`)
      return { data: {}, problems }
    }
  }

  const data: DurationData = { node: {}, browser: {}, sources: [] }
  const nodeSource = resolve(root, 'verification/v01/raw/run-default.events.jsonl')
  if (existsSync(nodeSource)) {
    try {
      const sums: Record<string, number> = {}
      for (const line of readFileSync(nodeSource, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        let parsed: unknown
        try { parsed = JSON.parse(trimmed) } catch { continue }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        const event = parsed as Record<string, unknown>
        if (event.type !== 'test:pass' && event.type !== 'test:complete') continue
        if (event.type === 'test:complete' && event.nesting !== 0) continue
        if (typeof event.file !== 'string') continue
        const duration = typeof event.duration_ms === 'number' ? event.duration_ms : typeof event.durationMs === 'number' ? event.durationMs : null
        if (duration === null || !Number.isFinite(duration) || duration < 0) continue
        const key = normalizeDurationKey(event.file, root)
        if (!key) continue
        // Prefer per-test pass entries and ignore duplicate complete entries.
        if (event.type === 'test:pass' || sums[key] === undefined) sums[key] = (sums[key] ?? 0) + duration
      }
      data.node = sums
      data.sources!.push('verification/v01/raw/run-default.events.jsonl')
    } catch (error) {
      problems.push(`node duration source unreadable: ${error instanceof Error ? error.message : String(error)}`)
    }
  } else {
    problems.push('no node duration source found')
  }

  const browserFiles = findFilesRecursively(resolve(root, 'verification'), name => name.endsWith('.durations.jsonl'))
  if (browserFiles.length > 0) {
    const durations: Record<string, number> = {}
    let loaded = 0
    for (const file of browserFiles) {
      try {
        const entries = readJsonLinesDurations(file)
        let used = false
        for (const [rawFile, duration] of Object.entries(entries)) {
          const key = normalizeDurationKey(rawFile, root)
          if (!key) continue
          durations[key] = Math.max(durations[key] ?? 0, duration)
          used = true
        }
        if (used) loaded += 1
      } catch {
        // Ignore individual unreadable historical duration files.
      }
    }
    if (loaded > 0) {
      data.browser = durations
      data.sources!.push('verification/**/*.durations.jsonl')
    } else {
      problems.push('browser duration files were found but none could be loaded')
    }
  } else {
    problems.push('no browser duration source found')
  }

  return { data, problems }
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100
}

function buildEstimates(
  planNodeTests: string[],
  planBrowserTests: string[],
  checks: CheckId[],
  fullFallback: boolean,
  data: DurationData,
  problems: string[],
): PlanEstimates {
  const reasons: string[] = [...problems]
  const nodeMap = data.node ?? {}
  const browserMap = data.browser ?? {}
  const checksMap = data.checks ?? {}

  const nodeMissing = planNodeTests.filter(file => !(file in nodeMap))
  let nodeMs: number | null
  if (planNodeTests.length === 0) nodeMs = 0
  else if (nodeMissing.length > 0 || Object.keys(nodeMap).length === 0) {
    nodeMs = null
    if (nodeMissing.length > 0) {
      reasons.push(`missing node durations for ${nodeMissing.length} selected file(s)`)
    }
  } else {
    nodeMs = roundMs(planNodeTests.reduce((sum, file) => sum + nodeMap[file], 0))
  }

  let browserMs: number | null
  const browserMissing = planBrowserTests.filter(file => !(file in browserMap))
  if (planBrowserTests.length === 0) browserMs = 0
  else if (browserMissing.length > 0 || Object.keys(browserMap).length === 0) {
    browserMs = null
    if (browserMissing.length > 0) {
      reasons.push(`missing browser durations for ${browserMissing.length} selected file(s)`)
    }
  } else {
    browserMs = roundMs(planBrowserTests.reduce((sum, file) => sum + browserMap[file], 0))
  }

  let checksMs: number | null
  if (checks.length === 0) checksMs = 0
  else {
    const missing = checks.filter(check => !(check in checksMap))
    if (missing.length > 0) {
      checksMs = null
      reasons.push(`missing check durations for ${missing.join(', ')}`)
    } else {
      checksMs = roundMs(checks.reduce((sum, check) => sum + checksMap[check], 0))
    }
  }

  // The total reflects every selected component, including build/style checks.
  const totalMs = nodeMs !== null && browserMs !== null && checksMs !== null
    ? roundMs(nodeMs + browserMs + checksMs)
    : null
  let status: PlanEstimates['status']
  if (nodeMs === null && browserMs === null) status = 'unknown'
  else if (nodeMs === null || browserMs === null || checksMs === null) status = 'partial'
  else status = 'complete'
  if (status !== 'complete') {
    if (planNodeTests.length === 0 && planBrowserTests.length === 0 && checks.length === 0) {
      status = 'complete'
      reasons.length = 0
    }
  }
  const uniqueSources = [...new Set(data.sources ?? [])].filter(Boolean).sort()
  if (uniqueSources.length === 0 && problems.length === 0) reasons.push('no duration data available')
  const uniqueReasons = [...new Set(reasons)].sort()
  return {
    status,
    nodeMs,
    browserMs,
    checksMs,
    totalMs,
    sources: uniqueSources,
    reason: uniqueReasons.length > 0 ? uniqueReasons.join('; ') : null,
  }
}

function buildCommands(
  plan: Pick<VerificationPlan, 'checks' | 'nodeTests' | 'browserTests' | 'fullFallback' | 'noBrowser'>,
): string[] {
  const commands: string[] = []
  for (const check of plan.checks) {
    const command = checkCommand(check)
    if (command) commands.push(command)
  }
  if (plan.nodeTests.length > 0) {
    if (plan.fullFallback) commands.push('pnpm test')
    else commands.push(commandString(['node', '--test', ...plan.nodeTests]))
  }
  if (plan.browserTests.length > 0 && !plan.noBrowser) {
    if (plan.fullFallback) commands.push('pnpm test:browser:serial')
    else commands.push(commandString([
      'node', 'scripts/browser-tests.ts', '--mode', 'serial', '--selection-origin', 'affected',
      ...plan.browserTests.flatMap(file => ['--file', file]),
    ]))
  }
  return [...new Set(commands)]
}

/**
 * Compute the read-only verification plan. Throws VerificationError (exit 2)
 * for invalid arguments, map errors, or Git errors.
 */
export function planVerification(options: PlanOptions = {}): VerificationPlan {
  const cwdInput = options.cwd ?? process.cwd()
  const cwd = existsSync(cwdInput) ? resolve(cwdInput) : cwdInput
  const root = resolveRepoRoot(cwd)
  assertNotShallow(root)

  const discovery = discoverChanges(root, cwd, options)
  const inventory = discoverInventory(root)
  const comparison = loadComparisonBase(root, options, discovery)
  const targetInventory = discovery.targetSha === null
    ? inventory
    : inventoryAtCommit(root, discovery.targetSha)
  const deletedPaths = new Set<string>()
  for (const file of discovery.files) {
    if (file.status === 'deleted' || file.status === 'renamed-from' || file.status === 'copied-from') {
      deletedPaths.add(file.path)
    }
  }
  const mapContext: ValidationContext = {
    root,
    inventory,
    deletedPaths,
    comparisonBase: comparison.sha,
  }
  const validation = loadVerificationMap(root, options.mapPath, mapContext)
  const map = validation.map
  const currentOwners = buildOwnerInfoFromMap(map)
  const mapMismatchWarnings: string[] = []
  if (comparison.mapStatus === 'ok') {
    for (const testPath of inventory.allTests) {
      const oldInfo = comparison.owners.get(testPath)
      if (!oldInfo || oldInfo.labels.size === 0) continue
      const currentInfo = currentOwners.get(testPath)
      if (currentInfo && currentInfo.labels.size > 0) continue
      if (deletedPaths.has(testPath)) continue
      mapMismatchWarnings.push(
        `Verification map mismatch: existing runnable test ${testPath} is no longer mapped (previously ${[...oldInfo.labels].sort().join(', ')}); reported as unclassified`,
      )
    }
  }

  const mapAbsolute = options.mapPath === undefined
    ? resolve(root, MAP_RELATIVE_PATH)
    : (isAbsolute(options.mapPath) ? options.mapPath : resolve(root, options.mapPath))
  const mapRel = toPosix(relative(root, mapAbsolute))
  const mapChanged = discovery.files.some(file =>
    file.path === mapRel || file.path === MAP_RELATIVE_PATH
  )

  const directModuleReasons = new Map<string, Set<string>>()
  const relatedModuleReasons = new Map<string, Set<string>>()
  const reasons = new Set<string>()
  const fullFallbackReasons = new Set<string>()
  const skippedScope = new Set<string>()
  const warnings = new Set([...validation.warnings, ...comparison.warnings, ...mapMismatchWarnings])
  const plannedNode = new Set<string>()
  const plannedBrowser = new Set<string>()
  const plannedChecks = new Set<CheckId>()

  const nodeInventory = new Set(inventory.nodeTests)
  const browserInventory = new Set(inventory.browserTests)
  const allInventory = new Set(inventory.allTests)
  const moduleById = new Map(map.modules.map(module => [module.id, module]))
  let fullFallback = false

  const addReason = (reason: string): Set<string> => {
    reasons.add(reason)
    return reasons
  }

  const selectModule = (moduleId: string, reason: string, direct: boolean): void => {
    const module = moduleById.get(moduleId)
    if (!module) return
    const collection = direct ? directModuleReasons : relatedModuleReasons
    const entry = collection.get(moduleId) ?? new Set<string>()
    entry.add(reason)
    collection.set(moduleId, entry)
    addReason(reason)
    for (const path of module.nodeTests) {
      if (nodeInventory.has(path)) plannedNode.add(path)
    }
    for (const path of module.browserTests) {
      if (browserInventory.has(path)) plannedBrowser.add(path)
    }
    for (const check of module.checks) plannedChecks.add(check)
  }

  const handleTestOwnersForDeleted = (path: string): void => {
    const handledModules = new Set<string>()
    const oldInfo = comparison.owners.get(path)
    if (oldInfo) {
      for (const moduleId of oldInfo.modules) {
        handledModules.add(moduleId)
        selectModule(moduleId, `deleted/moved mapped test ${path} uses original module scope (${moduleId})`, true)
      }
      if (oldInfo.tooling.size > 0) {
        fullFallback = true
        const reason = `deleted/moved mapped tooling test ${path} requires conservative full fallback`
        fullFallbackReasons.add(reason)
      }
    }
    const owners = validation.testOwners.get(path)
    if (owners) {
      for (const moduleId of owners.modules) {
        if (handledModules.has(moduleId)) continue
        selectModule(moduleId, `deleted/moved mapped test ${path} uses original module scope (${moduleId})`, true)
      }
      if (owners.tooling) {
        for (const entry of map.tooling) {
          if (!entry.tests.includes(path)) continue
          for (const test of entry.tests) {
            if (nodeInventory.has(test)) plannedNode.add(test)
            if (browserInventory.has(test)) plannedBrowser.add(test)
          }
        }
        fullFallback = true
        const reason = `deleted/moved mapped tooling test ${path} requires conservative full fallback`
        fullFallbackReasons.add(reason)
        skippedScope.add(`deleted tooling test requires disposition: ${path}`)
      }
    }
  }

  // Independently discover deleted/moved runnable tests from the comparison
  // base inventory and Git change list, so removing a map reference in the
  // same change cannot hide the original ownership.
  const renameCandidates = new Map<string, Set<string>>()
  const addRenameCandidate = (oldPathValue: string, newPathValue: string): void => {
    if (!oldPathValue || !newPathValue || oldPathValue === newPathValue) return
    const set = renameCandidates.get(oldPathValue) ?? new Set<string>()
    set.add(newPathValue)
    renameCandidates.set(oldPathValue, set)
  }
  const deletionCandidates = new Set<string>()
  for (const file of discovery.files) {
    if (file.status === 'renamed') {
      if (file.oldPath) addRenameCandidate(file.oldPath, file.path)
    } else if (file.status === 'renamed-from') {
      if (file.newPath) addRenameCandidate(file.path, file.newPath)
    } else if (file.status === 'deleted') {
      deletionCandidates.add(file.path)
    }
  }
  for (const oldPathValue of renameCandidates.keys()) deletionCandidates.add(oldPathValue)

  const baseTestPaths = new Set(comparison.inventory.allTests)
  const targetTestPaths = new Set(targetInventory.allTests)
  const currentTestPaths = new Set(inventory.allTests)
  const validationDeletedByPath = new Map(validation.deletedTests.map(item => [item.path, item]))

  const dispositionByPath = new Map(validation.testDispositions.map(item => [item.path, item]))
  const baseNormalizedCache = new Map<string, { ok: boolean; normalized: string | null; reason: string | null }>()
  const readBaseNormalized = (oldPathValue: string): { ok: boolean; normalized: string | null; reason: string | null } => {
    const cached = baseNormalizedCache.get(oldPathValue)
    if (cached) return cached
    const blob = readGitBlob(root, comparison.sha, oldPathValue, 'original base test content')
    let entry: { ok: boolean; normalized: string | null; reason: string | null }
    if (!blob.ok || !blob.buffer) {
      entry = { ok: false, normalized: null, reason: blob.reason ?? `original base test content ${oldPathValue} is unreadable` }
    } else {
      const normalized = normalizeTestContent(blob.buffer)
      entry = normalized === null
        ? { ok: false, normalized: null, reason: `original base test content ${oldPathValue} is not readable UTF-8 text` }
        : { ok: true, normalized, reason: null }
    }
    baseNormalizedCache.set(oldPathValue, entry)
    return entry
  }
  const workingNormalizedCache = new Map<string, { ok: boolean; normalized: string | null; reason: string | null }>()
  const readWorkingNormalized = (targetPath: string): { ok: boolean; normalized: string | null; reason: string | null } => {
    const cached = workingNormalizedCache.get(targetPath)
    if (cached) return cached
    const file = readWorkingTreeTestContent(root, targetPath)
    let entry: { ok: boolean; normalized: string | null; reason: string | null }
    if (!file.ok || !file.buffer) {
      entry = { ok: false, normalized: null, reason: file.reason ?? `working tree test ${targetPath} is unreadable` }
    } else {
      const normalized = normalizeTestContent(file.buffer)
      entry = normalized === null
        ? { ok: false, normalized: null, reason: `working tree test ${targetPath} is not readable UTF-8 text` }
        : { ok: true, normalized, reason: null }
    }
    workingNormalizedCache.set(targetPath, entry)
    return entry
  }
  const verifyReplacementContentIdentity = (
    oldPathValue: string,
    candidate: string,
  ): { ok: boolean; reason: string | null } => {
    const base = readBaseNormalized(oldPathValue)
    if (!base.ok || base.normalized === null) {
      return { ok: false, reason: base.reason ?? `original base test content ${oldPathValue} is unreadable` }
    }
    const working = readWorkingNormalized(candidate)
    if (!working.ok || working.normalized === null) {
      return { ok: false, reason: working.reason ?? `working tree test ${candidate} is unreadable` }
    }
    if (working.normalized !== base.normalized) {
      return {
        ok: false,
        reason: `replacement ${candidate} content in the working tree differs from original base version of ${oldPathValue}`,
      }
    }
    if (discovery.targetSha !== null) {
      const targetBlob = readGitBlob(root, discovery.targetSha, candidate, 'target commit test content')
      if (!targetBlob.ok || !targetBlob.buffer) {
        return { ok: false, reason: targetBlob.reason ?? `target commit test content ${candidate} is unreadable` }
      }
      const targetNormalized = normalizeTestContent(targetBlob.buffer)
      if (targetNormalized === null) {
        return { ok: false, reason: `target commit test content ${candidate} is not readable UTF-8 text` }
      }
      if (targetNormalized !== base.normalized) {
        return {
          ok: false,
          reason: `target commit version of ${candidate} differs from the working tree or original base version of ${oldPathValue}`,
        }
      }
    }
    return { ok: true, reason: null }
  }

  const verifyReplacementTarget = (
    oldPathValue: string,
    candidate: string,
    requireContentIdentity: boolean,
  ): { ok: boolean; reason: string | null } => {
    if (runnableTestKind(candidate) === null) {
      return { ok: false, reason: `replacement candidate ${candidate} is not a runnable test path` }
    }
    const oldCategory = categoryForTestPath(oldPathValue)
    const candidateCategory = categoryForTestPath(candidate)
    if (candidateCategory !== oldCategory) {
      return {
        ok: false,
        reason: `replacement candidate ${candidate} changes test category from ${oldCategory} to ${candidateCategory}`,
      }
    }
    if (!targetTestPaths.has(candidate)) {
      return { ok: false, reason: `replacement candidate ${candidate} is not present in the compared tree` }
    }
    if (!currentTestPaths.has(candidate)) {
      return { ok: false, reason: `replacement candidate ${candidate} is not present as a runnable test in the working tree` }
    }
    if (requireContentIdentity) {
      if (comparison.mapStatus !== 'ok') {
        return {
          ok: false,
          reason: `original base verification map at ${comparison.sha ?? '(none)'} is unavailable or invalid; cannot validate the original mapping for ${oldPathValue}`,
        }
      }
      const oldInfo = comparison.owners.get(oldPathValue)
      if (!oldInfo || oldInfo.labels.size === 0) {
        return {
          ok: false,
          reason: `original base verification map at ${comparison.sha ?? '(none)'} does not map deleted test ${oldPathValue}`,
        }
      }
    }
    const candidateOwners = currentOwners.get(candidate)
    if (!candidateOwners || candidateOwners.labels.size === 0) {
      return { ok: false, reason: `replacement candidate ${candidate} is not mapped to a module or tooling owner in the current verification map` }
    }
    if (requireContentIdentity) {
      const identity = verifyReplacementContentIdentity(oldPathValue, candidate)
      if (!identity.ok) return identity
    }
    return { ok: true, reason: null }
  }

  const changedTestTargetPaths = [...new Set(discovery.files
    .filter(file => file.status !== 'deleted' && file.status !== 'renamed-from' && file.status !== 'copied-from' && file.status !== 'unmerged')
    .map(file => file.path))]
    .filter(path => runnableTestKind(path) !== null && currentTestPaths.has(path))

  const analyzeAutoRename = (oldPathValue: string): { ok: boolean; candidateNewPath: string | null; reason: string | null } => {
    const gitCandidates = new Set(renameCandidates.get(oldPathValue) ?? [])
    if (gitCandidates.size === 0) {
      return { ok: false, candidateNewPath: null, reason: 'no Git-recognized replacement' }
    }
    const sortedGit = [...gitCandidates].sort()
    if (gitCandidates.size > 1) {
      return { ok: false, candidateNewPath: sortedGit[0] ?? null, reason: `multiple rename candidates: ${sortedGit.join(', ')}` }
    }
    const candidate = sortedGit[0]
    const base = readBaseNormalized(oldPathValue)
    if (!base.ok || base.normalized === null) {
      return { ok: false, candidateNewPath: candidate, reason: base.reason ?? `original base test content ${oldPathValue} is unreadable` }
    }
    const candidates = new Set<string>(gitCandidates)
    for (const targetPath of changedTestTargetPaths) {
      if (targetPath === oldPathValue || candidates.has(targetPath)) continue
      const working = readWorkingNormalized(targetPath)
      if (working.ok && working.normalized !== null && working.normalized === base.normalized) {
        candidates.add(targetPath)
      }
    }
    if (candidates.size > 1) {
      const sorted = [...candidates].sort()
      return { ok: false, candidateNewPath: sorted[0] ?? candidate, reason: `multiple rename candidates: ${sorted.join(', ')}` }
    }
    if (!candidate) return { ok: false, candidateNewPath: null, reason: 'no Git-recognized replacement' }
    const verification = verifyReplacementTarget(oldPathValue, candidate, true)
    return verification.ok
      ? { ok: true, candidateNewPath: candidate, reason: null }
      : { ok: false, candidateNewPath: candidate, reason: verification.reason }
  }

  const makeDeletedEntry = (
    path: string,
    resolved: boolean,
    candidateNewPath: string | null,
    unresolvedReason: string | null,
    explicit?: { type: 'retired' | 'replaced'; reason: string },
  ): DeletedTestDisposition => {
    const ownerSet = new Set<string>()
    const oldInfo = comparison.owners.get(path)
    if (oldInfo) for (const label of oldInfo.labels) ownerSet.add(label)
    const validationEntry = validationDeletedByPath.get(path)
    if (validationEntry) for (const label of validationEntry.owners) ownerSet.add(label)
    const owners = [...ownerSet].sort()
    const owner = owners.length > 0 ? owners.join(', ') : 'unknown'
    if (resolved && explicit?.type === 'retired') {
      return {
        path,
        oldPath: path,
        owners,
        owner,
        category: categoryForTestPath(path),
        deletedAtBase: comparison.sha,
        disposition: 'retired-verified',
        resolved: true,
        action: null,
        message: `Deleted test ${path} is retired by explicit owner disposition: ${explicit.reason}`,
      }
    }
    if (resolved && candidateNewPath) {
      const message = explicit?.type === 'replaced'
        ? `Deleted test ${path} is replaced by ${candidateNewPath} under explicit owner disposition: ${explicit.reason}`
        : `Deleted test ${path} is covered by verified replacement ${candidateNewPath}.`
      return {
        path,
        oldPath: path,
        owners,
        owner,
        category: categoryForTestPath(path),
        deletedAtBase: comparison.sha,
        disposition: 'replacement-verified',
        resolved: true,
        action: null,
        message,
        newPath: candidateNewPath,
        replacement: candidateNewPath,
      }
    }
    const candidateNote = candidateNewPath
      ? ` Replacement candidate ${candidateNewPath} could not be verified: ${unresolvedReason ?? 'unverified'}.`
      : ''
    const reasonNote = unresolvedReason && !candidateNewPath ? ` Reason: ${unresolvedReason}.` : ''
    const action = candidateNewPath
      ? `Verify replacement ${candidateNewPath} is runnable, mapped, and selected, update the map ownership, or record an explicit owner disposition (replace/retire) for ${path}.`
      : defaultDeletedAction(path)
    return {
      path,
      oldPath: path,
      owners,
      owner,
      category: categoryForTestPath(path),
      deletedAtBase: comparison.sha,
      disposition: 'requires-owner-disposition',
      resolved: false,
      action,
      message: `Deleted test ${path} requires an owner disposition.${candidateNote}${reasonNote}`,
    }
  }

  const deletedDispositionMap = new Map<string, DeletedTestDisposition>()
  for (const path of [...deletionCandidates].sort()) {
    if (!baseTestPaths.has(path)) continue
    if (targetTestPaths.has(path)) continue
    const validationEntry = validationDeletedByPath.get(path)
    const explicitDisposition = dispositionByPath.get(path)
    let resolved = false
    let resolvedType: 'auto' | 'replaced' | 'retired' | null = null
    let candidateNewPath: string | null = null
    let unresolvedReason: string | null = null
    if (explicitDisposition) {
      if (explicitDisposition.type === 'retired') {
        resolved = true
        resolvedType = 'retired'
      } else {
        candidateNewPath = explicitDisposition.replacement ?? null
        if (!candidateNewPath) {
          unresolvedReason = 'explicit replacement disposition is missing its replacement path'
        } else {
          const verification = verifyReplacementTarget(path, candidateNewPath, false)
          if (!verification.ok) {
            unresolvedReason = `explicit replacement disposition cannot be verified: ${verification.reason}`
          } else {
            resolved = true
            resolvedType = 'replaced'
          }
        }
      }
    } else {
      const analyzed = analyzeAutoRename(path)
      candidateNewPath = analyzed.candidateNewPath
      if (analyzed.ok) {
        resolved = true
        resolvedType = 'auto'
      } else {
        unresolvedReason = analyzed.reason
      }
    }
    if (validationEntry) {
      resolved = false
      resolvedType = null
      unresolvedReason = `current verification map still references deleted path ${path}`
    }
    const explicitSummary = explicitDisposition
      ? {
          type: explicitDisposition.type,
          reason: explicitDisposition.reason,
        }
      : undefined
    deletedDispositionMap.set(
      path,
      makeDeletedEntry(
        path,
        resolved,
        candidateNewPath,
        unresolvedReason,
        resolvedType === 'retired' || resolvedType === 'replaced' ? explicitSummary : undefined,
      ),
    )
  }
  for (const item of validation.deletedTests) {
    if (deletedDispositionMap.has(item.path)) continue
    deletedDispositionMap.set(
      item.path,
      makeDeletedEntry(item.path, false, null, 'current verification map references a deleted test path'),
    )
  }
  let deletedTests = [...deletedDispositionMap.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  for (const file of discovery.files) {
    const path = file.path
    const wasDeletedOrMoved = deletedPaths.has(path)
    let classified = false

    if (file.status === 'unmerged') {
      fullFallback = true
      const reason = `unmerged path ${path} requires conservative full fallback`
      fullFallbackReasons.add(reason)
      addReason(reason)
      classified = true
    }

    if (nodeInventory.has(path) || browserInventory.has(path)) {
      if (!wasDeletedOrMoved) {
        classified = true
        if (browserInventory.has(path)) plannedBrowser.add(path)
        else plannedNode.add(path)
        addReason(`changed test selected directly: ${path}`)
      }
    }

    if (wasDeletedOrMoved) {
      const owners = validation.testOwners.get(path)
      const oldOwners = comparison.owners.get(path)
      if (owners || oldOwners || deletedDispositionMap.has(path)) {
        classified = true
        if (owners || oldOwners) handleTestOwnersForDeleted(path)
      }
    }

    if (mapChanged && path === mapRel) {
      classified = true
      addReason('verification map changed; running tooling tests and conservative full fallback')
      for (const entry of map.tooling) {
        for (const test of entry.tests) {
          if (nodeInventory.has(test)) plannedNode.add(test)
          if (browserInventory.has(test)) plannedBrowser.add(test)
        }
      }
      fullFallback = true
      fullFallbackReasons.add('verification map changed; requiring full Node regression and full Browser acceptance')
      continue
    }

    const moduleMatches: Array<{ module: VerificationMapModule; pattern: string }> = []
    for (const module of map.modules) {
      const matchedPattern = matchesAny(module.source, path)
      if (matchedPattern) moduleMatches.push({ module, pattern: matchedPattern })
    }
    const publicCoreMatches = map.publicCore.filter(entry => matchGlob(entry.pattern, path))
    const docsPattern = map.docs.find(pattern => matchGlob(pattern, path)) ?? null

    for (const entry of map.tooling) {
      if (!matchGlob(entry.pattern, path)) continue
      classified = true
      const reason = `tooling path ${path} matches ${entry.pattern} (${entry.reason})`
      addReason(reason)
      for (const test of entry.tests) {
        if (nodeInventory.has(test)) plannedNode.add(test)
        if (browserInventory.has(test)) plannedBrowser.add(test)
      }
      const guardOnly = moduleMatches.length > 0 || docsPattern !== null
      if (!guardOnly) {
        fullFallback = true
        fullFallbackReasons.add(`${reason}; requiring full Node regression and full Browser acceptance`)
      }
    }

    for (const entry of publicCoreMatches) {
      classified = true
      const reason = `public core path ${path} matches ${entry.pattern} (${entry.reason})`
      addReason(reason)
      fullFallback = true
      fullFallbackReasons.add(`${reason}; requiring full Node regression and full Browser acceptance`)
    }

    for (const match of moduleMatches) {
      classified = true
      selectModule(match.module.id, `path ${path} matches module ${match.module.id} source ${match.pattern}`, true)
    }

    if (docsPattern !== null) classified = true

    if (!classified) {
      const reason = `unmatched changed path ${path}; requiring conservative full fallback`
      addReason(reason)
      fullFallback = true
      fullFallbackReasons.add(`${reason} (full Node regression and full Browser acceptance)`)
    }
  }

  // One-hop related modules from directly matched modules only.
  for (const directModuleId of directModuleReasons.keys()) {
    const module = moduleById.get(directModuleId)
    if (!module) continue
    for (const relatedId of module.related) {
      if (directModuleReasons.has(relatedId)) continue
      if (!moduleById.has(relatedId)) continue
      selectModule(relatedId, `one-hop related module ${relatedId} of ${directModuleId}`, false)
    }
  }

  const docsOnly = discovery.files.length > 0
    && discovery.files.every(file => map.docs.some(pattern => matchGlob(pattern, file.path)))
    && directModuleReasons.size === 0
    && relatedModuleReasons.size === 0
    && ![...plannedNode].some(path => !DOCS_TEST_FILES.includes(path as typeof DOCS_TEST_FILES[number]))
    && !plannedBrowser.size
    && fullFallback === false
    && !mapChanged
    && deletedTests.length === 0
    && map.publicCore.every(entry => !discovery.files.some(file => matchGlob(entry.pattern, file.path)))

  if (docsOnly) {
    plannedNode.clear()
    plannedBrowser.clear()
    plannedChecks.clear()
    plannedChecks.add('docs')
    addReason('documentation-only change selects documentation checks only')
  }

  if (!docsOnly && discovery.files.length > 0 && !fullFallback
    && plannedNode.size === 0 && plannedBrowser.size === 0 && plannedChecks.size === 0) {
    fullFallback = true
    const reason = 'no runnable tests or checks matched the changed paths; requiring conservative full fallback'
    addReason(reason)
    fullFallbackReasons.add(`${reason} (full Node regression and full Browser acceptance)`)
  }

  if (fullFallback) {
    for (const test of inventory.nodeTests) plannedNode.add(test)
    for (const test of inventory.browserTests) plannedBrowser.add(test)
    for (const check of STANDARD_CHECKS) plannedChecks.add(check)
  }

  // Expand check-owned tests in the planner so the executor can consume the
  // plan lists as-is (it must not add i18n/docs/language tests on its own).
  for (const check of plannedChecks) {
    const requirements = resolveCheckTestRequirements(check, inventory, { noBrowser: options.noBrowser === true })
    for (const path of requirements.nodeTests) plannedNode.add(path)
    for (const path of requirements.browserTests) plannedBrowser.add(path)
    for (const path of requirements.missingNodeTests) {
      warnings.add(`check ${check} requires missing Node test: ${path}`)
    }
    for (const path of requirements.missingBrowserTests) {
      warnings.add(`check ${check} requires missing browser test: ${path}`)
    }
  }

  const plannedBrowserSorted = [...plannedBrowser].sort()
  let browserTests: string[] = plannedBrowserSorted
  if (options.noBrowser === true) {
    if (plannedBrowserSorted.length > 0) {
      for (const path of plannedBrowserSorted) {
        skippedScope.add(`browser test omitted by --no-browser: ${path}`)
      }
    }
    if (fullFallback) skippedScope.add('full browser acceptance omitted by --no-browser')
    if (plannedChecks.has('i18n') && browserInventory.has(I18N_BROWSER_TEST)) {
      skippedScope.add(`browser test omitted by --no-browser (i18n check): ${I18N_BROWSER_TEST}`)
    }
    browserTests = []
    addReason('--no-browser omitted browser tests and checks')
  }

  // Any plan that executes browser tests must rebuild first and never rely on
  // an existing dist directory. --no-browser omits browser tests, so build is
  // then only kept/added when other selected checks need it.
  if (browserTests.length > 0 && !plannedChecks.has('build')) {
    plannedChecks.add('build')
    addReason('browser tests selected; build check required (never rely on existing dist)')
  }

  const checks = [...plannedChecks].sort()
  const nodeTests = [...plannedNode].sort()

  // Auto-verified and explicitly replaced deletions still require the replacement
  // target to be part of the effective selected test scope that will run.
  for (const item of [...deletedDispositionMap.values()]) {
    if (!item.resolved || !item.newPath) continue
    const targetPath = item.newPath
    const selected = categoryForTestPath(targetPath) === 'browser'
      ? browserTests.includes(targetPath)
      : nodeTests.includes(targetPath)
    if (selected) continue
    deletedDispositionMap.set(
      item.path,
      makeDeletedEntry(
        item.path,
        false,
        targetPath,
        `replacement candidate ${targetPath} is not included in the effective verification scope`,
      ),
    )
  }
  deletedTests = [...deletedDispositionMap.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  // Deleted mapped tests: explicit disposition, never silently dropped.
  for (const item of deletedTests) {
    if (item.resolved) {
      if (item.newPath) addReason(`deleted test ${item.path} covered by verified replacement ${item.newPath}`)
      else addReason(`deleted test ${item.path} retired with explicit owner disposition`)
    } else {
      warnings.add(`Deleted mapped test requires explicit disposition: ${item.path}`)
      skippedScope.add(`deleted mapped test requires disposition: ${item.path}`)
    }
  }

  if (discovery.files.length === 0) {
    addReason('clean working tree; no affected verification scope')
  }

  const moduleIds = [...new Set([...directModuleReasons.keys(), ...relatedModuleReasons.keys()])].sort()
  const moduleReasons: ModuleReason[] = moduleIds.map(moduleId => ({
    module: moduleId,
    reasons: [...new Set([
      ...(directModuleReasons.get(moduleId) ?? []),
      ...(relatedModuleReasons.get(moduleId) ?? []),
    ])].sort(),
  }))

  const { data: durationData, problems: durationProblems } = loadDurationData(root, options)
  const estimates = buildEstimates(nodeTests, browserTests, checks, fullFallback, durationData, durationProblems)

  const remainingFormal: string[] = []
  if (!fullFallback) {
    remainingFormal.push('full node regression (pnpm test)')
    remainingFormal.push('full browser acceptance (pnpm test:browser:serial)')
  } else {
    if (fullFallback && options.noBrowser === true) remainingFormal.push('full browser acceptance (pnpm test:browser:serial)')
  }
  // With an explicit targeted browser run the browser selection is non-formal.
  if (!fullFallback && browserTests.length > 0) {
    // already covered above
  }

  const planBase = {
    schemaVersion: 1 as const,
    mode: discovery.mode.kind,
    base: discovery.mode.base,
    mergeBase: discovery.mode.mergeBase,
    commit: discovery.mode.commit,
    commitSha: discovery.mode.commitSha,
    range: discovery.mode.range,
    comparisonBase: discovery.mode.comparisonBase,
    explicitFiles: discovery.mode.explicitFiles,
    noBrowser: discovery.mode.noBrowser,
    note: discovery.mode.note,
    repoRoot: root,
    clean: discovery.files.length === 0,
    files: discovery.files,
    modules: moduleIds,
    moduleReasons,
    reasons: [...reasons].sort(),
    checks,
    nodeTests,
    browserTests,
    fullFallback,
    fullFallbackReasons: [...fullFallbackReasons].sort(),
    unclassifiedTests: validation.unclassifiedTests,
    skippedScope: [...skippedScope].sort(),
    deletedTests,
    warnings: [...warnings].sort(),
    estimates,
    docsOnly,
    remainingFormal: [...new Set(remainingFormal)].sort(),
  }
  const commands = buildCommands(planBase)
  return { ...planBase, commands }
}

export function formatPlanText(plan: VerificationPlan): string {
  const lines: string[] = []
  lines.push('Verification plan (schemaVersion 1)')
  let modeLine = `Mode: ${plan.mode}`
  if (plan.base) modeLine += ` (base ${plan.base}${plan.mergeBase ? `, merge-base ${plan.mergeBase}` : ''})`
  if (plan.commit) modeLine += ` (commit ${plan.commit})`
  if (plan.range) modeLine += ` (range ${plan.range})`
  if (plan.explicitFiles.length > 0) modeLine += ` (${plan.explicitFiles.join(', ')})`
  lines.push(modeLine)
  if (plan.comparisonBase) lines.push(`Comparison base: ${plan.comparisonBase}`)
  if (plan.note) lines.push(`Note: ${plan.note}`)
  lines.push(`Repository: ${plan.repoRoot}`)
  lines.push(plan.clean ? 'Working tree: clean' : `Changed files (${plan.files.length}):`)
  for (const file of plan.files) {
    const detail = file.oldPath ? ` <- ${file.oldPath}` : file.newPath ? ` -> ${file.newPath}` : ''
    lines.push(`  ${file.status.toUpperCase()} ${file.path}${detail}`)
  }
  lines.push(`Modules: ${plan.modules.length > 0 ? plan.modules.join(', ') : '(none)'}`)
  if (plan.moduleReasons.length > 0) {
    lines.push('Module reasons:')
    for (const entry of plan.moduleReasons) {
      lines.push(`  ${entry.module}: ${entry.reasons.join('; ')}`)
    }
  }
  lines.push(`Reasons: ${plan.reasons.length > 0 ? '' : '(none)'}`)
  for (const reason of plan.reasons) lines.push(`  - ${reason}`)
  lines.push(`Checks: ${plan.checks.length > 0 ? plan.checks.join(', ') : '(none)'}`)
  lines.push(`Node tests (${plan.nodeTests.length}):`)
  for (const test of plan.nodeTests) lines.push(`  - ${test}`)
  lines.push(`Browser tests (${plan.browserTests.length}):`)
  for (const test of plan.browserTests) lines.push(`  - ${test}`)
  lines.push(`Full fallback: ${plan.fullFallback ? 'yes' : 'no'}`)
  if (plan.fullFallbackReasons.length > 0) {
    lines.push('Full fallback reasons:')
    for (const reason of plan.fullFallbackReasons) lines.push(`  - ${reason}`)
  }
  lines.push(`Unclassified runnable tests (${plan.unclassifiedTests.length}):`)
  for (const test of plan.unclassifiedTests) lines.push(`  - ${test}`)
  lines.push(`Skipped scope (${plan.skippedScope.length}):`)
  for (const item of plan.skippedScope) lines.push(`  - ${item}`)
  if (plan.deletedTests.length > 0) {
    lines.push(`Deleted test dispositions (${plan.deletedTests.length}):`)
    for (const item of plan.deletedTests) {
      lines.push(`  - ${item.path} [${item.disposition}] owner: ${item.owner} deletedAtBase: ${item.deletedAtBase ?? '(none)'}`)
      if (item.newPath) lines.push(`    replacement: ${item.newPath}`)
      if (item.action) lines.push(`    action: ${item.action}`)
    }
  }
  if (plan.warnings.length > 0) {
    lines.push('Warnings:')
    for (const warning of plan.warnings) lines.push(`  - ${warning}`)
  }
  const est = plan.estimates
  lines.push(`Estimates: status=${est.status} nodeMs=${est.nodeMs ?? 'unknown'} browserMs=${est.browserMs ?? 'unknown'} checksMs=${est.checksMs ?? 'unknown'} totalMs=${est.totalMs ?? 'unknown'}`)
  if (est.sources.length > 0) lines.push(`  sources: ${est.sources.join(', ')}`)
  if (est.reason) lines.push(`  reason: ${est.reason}`)
  lines.push('Commands:')
  for (const command of plan.commands) lines.push(`  - ${command}`)
  lines.push(`Remaining formal: ${plan.remainingFormal.length > 0 ? '' : '(none)'}`)
  for (const item of plan.remainingFormal) lines.push(`  - ${item}`)
  return lines.join('\n') + '\n'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isCaseInsensitivePathPlatform(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin'
}

function comparablePath(value: string): string {
  const resolved = resolve(value)
  return isCaseInsensitivePathPlatform() ? resolved.toLowerCase() : resolved
}

function isPathInsideOrEqual(parent: string, child: string): boolean {
  const parentKey = comparablePath(parent)
  const childKey = comparablePath(child)
  if (parentKey === childKey) return true
  const prefix = parentKey.endsWith(sep) ? parentKey : `${parentKey}${sep}`
  return childKey.startsWith(prefix)
}

function relativePathInsideOrEqual(parent: string, child: string): string | null {
  const rel = relative(comparablePath(parent), comparablePath(child))
  if (rel === '') return ''
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return rel
}

function fileNameAliasKey(name: string): string {
  let key = isCaseInsensitivePathPlatform() ? name.toLowerCase() : name
  if (process.platform === 'win32') key = key.replace(/[. ]+$/g, '')
  return key
}

function resolveGitDirectoriesForOut(root: string): string[] {
  const dirs = new Set<string>()
  const add = (raw: string): void => {
    const trimmed = raw.trim()
    if (!trimmed) return
    const absolute = isAbsolute(trimmed) ? resolve(trimmed) : resolve(root, trimmed)
    dirs.add(absolute)
    try {
      dirs.add(realpathSync.native(absolute))
    } catch {
      // A `.git` file or missing directory still protects its lexical path.
    }
  }
  const absoluteGitDir = runGitRaw(root, ['rev-parse', '--absolute-git-dir'])
  if (absoluteGitDir.ok) add(absoluteGitDir.stdout.toString('utf8').replace(/\r?\n$/, ''))
  const commonDir = runGitRaw(root, ['rev-parse', '--git-common-dir'])
  if (commonDir.ok) add(commonDir.stdout.toString('utf8').replace(/\r?\n$/, ''))
  add(resolve(root, '.git'))
  return [...dirs]
}

function assertPlanOutTargetAllowed(root: string, target: string, display: string, gitDirs: string[]): void {
  const rel = relativePathInsideOrEqual(root, target)
  if (rel !== null) {
    if (rel === '') {
      throw new VerificationError('OUT_PROTECTED', `--out must not target the repository root: ${display}`)
    }
    const posix = toPosix(rel)
    const segments = posix.split('/')
    const first = segments[0]
    const firstKey = isCaseInsensitivePathPlatform() ? first.toLowerCase() : first
    if (PROTECTED_OUT_DIRECTORIES.has(firstKey)) {
      throw new VerificationError('OUT_PROTECTED', `--out must not target protected Git/source/config path ${first}/: ${display}`)
    }
    const posixKey = isCaseInsensitivePathPlatform() ? posix.toLowerCase() : posix
    for (const protectedSub of PROTECTED_OUT_SUBDIRECTORIES) {
      if (posixKey === protectedSub || posixKey.startsWith(`${protectedSub}/`)) {
        throw new VerificationError('OUT_PROTECTED', `--out must not target protected path ${protectedSub}/: ${display}`)
      }
    }
    if (PROTECTED_OUT_FILES.has(posixKey)) {
      throw new VerificationError('OUT_PROTECTED', `--out must not target protected configuration file ${posix}: ${display}`)
    }
    if (segments.some(segment => (isCaseInsensitivePathPlatform() ? segment.toLowerCase() : segment) === '.git')) {
      throw new VerificationError('OUT_PROTECTED', `--out must not target Git internals: ${display}`)
    }
  }
  for (const gitDir of gitDirs) {
    if (isPathInsideOrEqual(gitDir, target)) {
      throw new VerificationError('OUT_PROTECTED', `--out must not target Git internals: ${display}`)
    }
  }
}

/**
 * Validate a plan-mode `--out` destination without creating anything. The
 * actual write still uses exclusive creation (`wx`/O_EXCL) to close TOCTOU.
 */
export function resolvePlanOutPath(repoRoot: string, out: string, baseCwd: string): string {
  if (typeof out !== 'string' || out.length === 0) {
    throw new VerificationError('INVALID_OUT', '--out requires a non-empty file path')
  }
  if (out.includes('\0')) {
    throw new VerificationError('INVALID_OUT', '--out path contains a NUL byte')
  }
  if (/[\\/]$/.test(out)) {
    throw new VerificationError('INVALID_OUT', `--out must be a file path, not a directory: ${out}`)
  }
  const absolute = resolve(baseCwd, out)
  const resolvedRoot = resolve(absolute, sep)
  if (absolute === resolvedRoot || /^[A-Za-z]:[\\/]?$/.test(absolute)) {
    throw new VerificationError('INVALID_OUT', `--out cannot target a filesystem root: ${out}`)
  }
  const baseName = basename(absolute)
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new VerificationError('INVALID_OUT', `--out does not name a file: ${out}`)
  }
  if (process.platform === 'win32') {
    if (/[. ]$/.test(baseName)) {
      throw new VerificationError('INVALID_OUT', `--out file name must not end with a dot or space on Windows: ${out}`)
    }
    if (WINDOWS_RESERVED_NAME.test(baseName)) {
      throw new VerificationError('INVALID_OUT', `--out file name is reserved on Windows: ${out}`)
    }
    if (/[<>:"|?*\u0000-\u001f]/.test(baseName)) {
      throw new VerificationError('INVALID_OUT', `--out file name contains characters invalid on Windows: ${out}`)
    }
  }
  const parent = dirname(absolute)
  let canonicalParent: string
  try {
    canonicalParent = realpathSync.native(parent)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw new VerificationError('OUT_PARENT_MISSING', `--out parent directory does not exist: ${parent}`)
    }
    throw new VerificationError('INVALID_OUT', `Unable to resolve --out parent directory ${parent}: ${errorText(error)}`)
  }
  let parentStats: ReturnType<typeof statSync>
  try {
    parentStats = statSync(canonicalParent)
  } catch (error) {
    throw new VerificationError('INVALID_OUT', `Unable to inspect --out parent directory ${canonicalParent}: ${errorText(error)}`)
  }
  if (!parentStats.isDirectory()) {
    throw new VerificationError('OUT_PARENT_NOT_DIRECTORY', `--out parent path is not a directory: ${parent}`)
  }
  const target = join(canonicalParent, baseName)
  let targetStats: ReturnType<typeof lstatSync> | null = null
  try {
    targetStats = lstatSync(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new VerificationError('INVALID_OUT', `Unable to inspect --out path ${out}: ${errorText(error)}`)
    }
  }
  if (targetStats) {
    const kind = targetStats.isSymbolicLink()
      ? 'symbolic link or junction'
      : targetStats.isDirectory()
        ? 'directory'
        : 'file'
    throw new VerificationError('OUT_EXISTS', `Refusing to overwrite existing ${kind} at --out path: ${out}`)
  }
  let entries: Dirent[]
  try {
    entries = readdirSync(canonicalParent, { withFileTypes: true })
  } catch (error) {
    throw new VerificationError('INVALID_OUT', `Unable to list --out parent directory ${canonicalParent}: ${errorText(error)}`)
  }
  const targetKey = fileNameAliasKey(baseName)
  for (const entry of entries) {
    if (fileNameAliasKey(entry.name) === targetKey) {
      throw new VerificationError('OUT_EXISTS', `Refusing to overwrite existing path alias ${entry.name} at --out: ${out}`)
    }
  }
  assertPlanOutTargetAllowed(repoRoot, target, out, resolveGitDirectoriesForOut(repoRoot))
  return target
}

function writePlanFileExclusive(target: string, content: string, display: string): void {
  let fd: number
  try {
    fd = openSync(target, 'wx', 0o600)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || code === 'EISDIR') {
      throw new VerificationError('OUT_EXISTS', `Refusing to overwrite existing --out path: ${display}`)
    }
    throw new VerificationError('OUT_WRITE_FAILED', `Unable to create --out file ${display}: ${errorText(error)}`)
  }
  try {
    writeFileSync(fd, content, 'utf8')
  } catch (error) {
    try { closeSync(fd) } catch {}
    try { unlinkSync(target) } catch {}
    throw new VerificationError('OUT_WRITE_FAILED', `Unable to write --out file ${display}: ${errorText(error)}`)
  }
  try {
    closeSync(fd)
  } catch (error) {
    try { unlinkSync(target) } catch {}
    throw new VerificationError('OUT_WRITE_FAILED', `Unable to finish --out file ${display}: ${errorText(error)}`)
  }
}

export function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    json: false,
    execute: false,
    help: false,
    out: null,
  }
  const files: string[] = []
  let sawBase = false
  let sawCommit = false
  let sawRange = false
  let sawOut = false

  const needValue = (flag: string, value: string | undefined): string => {
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      throw new VerificationError('INVALID_ARGS', `${flag} requires a value`)
    }
    return value
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--no-browser') options.noBrowser = true
    else if (arg === '--execute') options.execute = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--base' || arg.startsWith('--base=')) {
      const value = arg.includes('=') ? arg.slice('--base='.length) : needValue('--base', argv[++i])
      if (value.trim().length === 0) throw new VerificationError('INVALID_ARGS', '--base requires a non-empty ref')
      if (sawBase) throw new VerificationError('CONFLICTING_ARGS', '--base may be specified only once')
      sawBase = true
      options.base = value
    } else if (arg === '--commit' || arg.startsWith('--commit=')) {
      const value = arg.includes('=') ? arg.slice('--commit='.length) : needValue('--commit', argv[++i])
      if (value.trim().length === 0) throw new VerificationError('INVALID_ARGS', '--commit requires a non-empty ref')
      if (sawCommit) throw new VerificationError('CONFLICTING_ARGS', '--commit may be specified only once')
      sawCommit = true
      options.commit = value
    } else if (arg === '--range' || arg.startsWith('--range=')) {
      const value = arg.includes('=') ? arg.slice('--range='.length) : needValue('--range', argv[++i])
      if (value.trim().length === 0) throw new VerificationError('INVALID_ARGS', '--range requires a non-empty value')
      if (sawRange) throw new VerificationError('CONFLICTING_ARGS', '--range may be specified only once')
      sawRange = true
      options.range = value
    } else if (arg === '--file' || arg.startsWith('--file=')) {
      const value = arg.includes('=') ? arg.slice('--file='.length) : needValue('--file', argv[++i])
      if (value.length === 0) throw new VerificationError('INVALID_ARGS', '--file requires a non-empty path')
      files.push(value)
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg.includes('=') ? arg.slice('--out='.length) : needValue('--out', argv[++i])
      if (value.length === 0) throw new VerificationError('INVALID_ARGS', '--out requires a non-empty path')
      if (sawOut) throw new VerificationError('INVALID_ARGS', '--out may be specified only once')
      sawOut = true
      options.out = value
    } else if (arg.startsWith('-')) {
      throw new VerificationError('INVALID_ARGS', `Unknown option: ${arg}`)
    } else {
      throw new VerificationError('INVALID_ARGS', `Unexpected argument: ${arg}`)
    }
  }

  if (files.length > 0) options.files = files
  const modes = [options.base !== undefined, options.commit !== undefined, options.range !== undefined, options.files !== undefined]
    .filter(Boolean).length
  if (modes > 1) {
    throw new VerificationError('CONFLICTING_ARGS', '--base, --commit, --range, and --file are mutually exclusive')
  }
  return options
}

function helpText(): string {
  return [
    'Usage: node scripts/verify-change.ts [options]',
    '',
    'Read-only affected verification planner (default) or affected verification executor (--execute).',
    'Plan mode exit codes: 0 plan ok, 2 invalid input/map/git error.',
    'Execute mode exit codes:',
    ...Object.entries(EXIT_CODE_DESCRIPTIONS).map(([code, description]) => `  ${code}: ${description}`),
    '',
    'Options:',
    '  --json             Output the schemaVersion 1 plan (or execution report) as JSON',
    '  --base <ref>       Compare the merge-base of <ref> and HEAD to the working tree (plus untracked files)',
    '  --commit <commit>  Diff a single commit (including its root)',
    '  --range <a..b>     Diff commit range a..b',
    '  --file <path>      Explicit path selection (repeatable); excludes other local changes',
    '  --no-browser       Omit browser tests and browser checks; report them as skipped and outstanding',
    '  --out <path>       Plan mode: write rendered plan to a new file (never overwrites). Execute mode: fresh report directory',
    '  --execute          Execute the affected verification plan (verify:affected)',
    '  --help, -h         Show this help',
  ].join('\n') + '\n'
}

export function runCli(argv: string[]): { exitCode: number; stdout: string; stderr: string } {
  try {
    const options = parseCliArgs(argv)
    if (options.help) return { exitCode: 0, stdout: helpText(), stderr: '' }
    const plan = planVerification(options)
    if (options.execute) {
      const result = executeCli(plan, {
        cwd: options.cwd ?? process.cwd(),
        out: options.out,
        json: options.json,
        planText: formatPlanText(plan),
      })
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
    }
    const rendered = options.json ? JSON.stringify(plan, null, 2) + '\n' : formatPlanText(plan)
    if (options.out) {
      const target = resolvePlanOutPath(plan.repoRoot, options.out, options.cwd ?? process.cwd())
      writePlanFileExclusive(target, rendered, options.out)
    }
    return { exitCode: 0, stdout: rendered, stderr: '' }
  } catch (error) {
    if (error instanceof VerificationError || error instanceof ExecuteError) {
      return { exitCode: error.exitCode, stdout: '', stderr: `verify-change: ${error.code}: ${error.message}\n` }
    }
    return { exitCode: 1, stdout: '', stderr: `verify-change: unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n` }
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const result = runCli(argv)
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  return result.exitCode
}

function isInvokedDirectly(): boolean {
  if (process.argv[1] === undefined) return false
  const invoked = resolve(process.argv[1])
  const self = fileURLToPath(import.meta.url)
  try {
    return realpathSync.native(invoked) === realpathSync.native(self)
  } catch {
    return invoked === resolve(self)
  }
}

if (isInvokedDirectly()) {
  main().then(code => {
    process.exitCode = code
  }).catch(error => {
    process.stderr.write(`verify-change: unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
