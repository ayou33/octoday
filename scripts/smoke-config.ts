/**
 * Deterministic smoke configuration identity shared by smoke observation and
 * related CI smoke tooling. The identity is derived only from the fixed smoke
 * execution contract and the normalized, sorted file selection; it never uses
 * timestamps, machine state, or input order.
 */
import { createHash } from 'node:crypto'

export const SMOKE_MANIFEST_SCHEMA_VERSION = 1
export const SMOKE_MIN_FILES = 3
export const SMOKE_MAX_FILES = 5
export const SMOKE_EXECUTION_TYPE = 'serial-smoke'
export const SMOKE_SELECTION_SOURCE = 'smoke'
export const SMOKE_SHARD_COUNT = 1
export const SMOKE_IN_SHARD_CONCURRENCY = 1
export const SMOKE_CONFIG_VERSION_PREFIX = 'smoke-v1'
export const SMOKE_CONFIG_HASH_LENGTH = 16

export interface SmokeConfigIssue {
  code: string
  message: string
}

export interface SmokeConfigIdentityResult {
  valid: boolean
  version: string | null
  normalizedFiles: string[]
  issues: SmokeConfigIssue[]
  errors: string[]
}

export class SmokeConfigError extends Error {
  code: string
  issues: SmokeConfigIssue[]

  constructor(issue: SmokeConfigIssue) {
    super(issue.message)
    this.name = 'SmokeConfigError'
    this.code = issue.code
    this.issues = [issue]
  }
}

export function compareSmokeFiles(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function normalizeRelativeFile(value: string): boolean {
  if (value.length === 0 || value !== value.trim()) return false
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

/**
 * Allowlist aligned with the fixed browser smoke manifest rules: a direct
 * child of tests/browser ending in .spec.ts.
 */
export function isAllowlistedSmokeFile(value: string): boolean {
  if (typeof value !== 'string' || !normalizeRelativeFile(value)) return false
  const segments = value.split('/')
  if (segments.length !== 3 || segments[0] !== 'tests' || segments[1] !== 'browser') return false
  const name = segments[2]
  return name.endsWith('.spec.ts') && name.length > '.spec.ts'.length
}

/**
 * Stable JSON serialization with object keys sorted recursively. Array order
 * is preserved, so callers must pass already normalized arrays.
 */
export function canonicalSmokeJson(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `[${value.map(entry => canonicalSmokeJson(entry)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort(compareSmokeFiles)
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalSmokeJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * Canonical payload hashed into the smoke configuration identity. Changing any
 * of these fields (manifest schema, normalized sorted files, execution type,
 * selection source, or scheduling policy) changes the identity.
 */
export function smokeConfigIdentityPayload(normalizedFiles: readonly string[]): Record<string, unknown> {
  return {
    schemaVersion: SMOKE_MANIFEST_SCHEMA_VERSION,
    files: [...normalizedFiles].sort(compareSmokeFiles),
    execution: {
      type: SMOKE_EXECUTION_TYPE,
      shardCount: SMOKE_SHARD_COUNT,
      inShardConcurrency: SMOKE_IN_SHARD_CONCURRENCY,
    },
    selection: {
      source: SMOKE_SELECTION_SOURCE,
    },
  }
}

export function canonicalSmokeConfigJson(normalizedFiles: readonly string[]): string {
  return canonicalSmokeJson(smokeConfigIdentityPayload(normalizedFiles))
}

export function computeSmokeConfigHash(normalizedFiles: readonly string[]): string {
  return createHash('sha256')
    .update(canonicalSmokeConfigJson(normalizedFiles), 'utf8')
    .digest('hex')
    .slice(0, SMOKE_CONFIG_HASH_LENGTH)
}

/**
 * Validates the fixed-manifest constraints for a smoke file selection and
 * derives its content-addressed identity. Never throws; callers can surface
 * issues as validation or invalid-evidence reasons.
 */
export function resolveSmokeConfigIdentity(files: unknown): SmokeConfigIdentityResult {
  const issues: SmokeConfigIssue[] = []
  if (!Array.isArray(files)) {
    issues.push({ code: 'files_type', message: 'smoke selection files must be an array' })
    return { valid: false, version: null, normalizedFiles: [], issues, errors: issues.map(issue => issue.message) }
  }
  if (files.length < SMOKE_MIN_FILES || files.length > SMOKE_MAX_FILES) {
    issues.push({
      code: 'files_count',
      message: `smoke selection must list ${SMOKE_MIN_FILES} to ${SMOKE_MAX_FILES} files; received ${files.length}`,
    })
  }
  const seen = new Set<string>()
  const normalizedFiles: string[] = []
  for (const entry of files) {
    if (typeof entry !== 'string') {
      issues.push({ code: 'files_type', message: `smoke selection file entry must be a string: ${JSON.stringify(entry)}` })
      continue
    }
    if (!normalizeRelativeFile(entry)) {
      issues.push({
        code: 'files_path',
        message: `smoke selection file must be a normalized repository-relative POSIX path: ${JSON.stringify(entry)}`,
      })
      continue
    }
    if (seen.has(entry)) {
      issues.push({ code: 'files_duplicate', message: `smoke selection contains duplicate file entry: ${entry}` })
      continue
    }
    seen.add(entry)
    if (!isAllowlistedSmokeFile(entry)) {
      issues.push({
        code: 'files_allowlist',
        message: `smoke selection file must be an allowlisted tests/browser/*.spec.ts file: ${entry}`,
      })
      continue
    }
    normalizedFiles.push(entry)
  }
  normalizedFiles.sort(compareSmokeFiles)
  if (issues.length > 0) {
    return { valid: false, version: null, normalizedFiles, issues, errors: issues.map(issue => issue.message) }
  }
  const hash = computeSmokeConfigHash(normalizedFiles)
  return {
    valid: true,
    version: `${SMOKE_CONFIG_VERSION_PREFIX}-${hash}`,
    normalizedFiles,
    issues,
    errors: [],
  }
}

export function normalizeSmokeConfigFiles(files: readonly string[]): string[] {
  const result = resolveSmokeConfigIdentity(files)
  if (!result.valid) throw new SmokeConfigError(result.issues[0]!)
  return result.normalizedFiles
}

/**
 * Strict convenience wrapper. Throws SmokeConfigError when the file list does
 * not satisfy the fixed smoke selection constraints.
 */
export function deriveSmokeConfigVersion(files: readonly string[]): string {
  const result = resolveSmokeConfigIdentity(files)
  if (!result.valid || result.version === null) {
    const first = result.issues[0] ?? { code: 'files_invalid', message: 'invalid smoke selection' }
    const error = new SmokeConfigError(first)
    error.issues = result.issues
    throw error
  }
  return result.version
}

/** Non-throwing alias returning null for invalid selections. */
export function smokeConfigVersionForFiles(files: readonly string[]): string | null {
  return resolveSmokeConfigIdentity(files).version
}
