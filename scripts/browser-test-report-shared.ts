import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const BROWSER_TEST_REPORT_SCHEMA_VERSION = 1

export type TestOutcome = 'pass' | 'fail' | 'skip' | 'todo' | 'cancelled' | 'timeout'

export const OUTCOMES: readonly TestOutcome[] = ['pass', 'fail', 'skip', 'todo', 'cancelled', 'timeout']

export interface SerializedError {
  name?: string
  message?: string
  stack?: string
  code?: string | number
  failureType?: string
  cause?: unknown
  [key: string]: unknown
}

export interface ReportCounts {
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

export interface CaseIdentityFields {
  file: string
  path: string[]
  line: number
  column: number
  occurrence: number
}

export function emptyReportCounts(): ReportCounts {
  return { files: 0, suites: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 }
}

export function toPosixPath(value: string): string {
  return value.split(/[\\/]+/).join('/')
}

export function canonicalRoot(value: string | undefined): string {
  return resolve(value && value.length > 0 ? value : process.cwd())
}

/**
 * Normalizes a test file path to a stable repository-relative POSIX path.
 * Absolute paths outside the root are preserved as absolute POSIX paths so that
 * unexpected files are still reported instead of collapsing to a common basename.
 */
export function canonicalFilesystemPath(value: string): string {
  const target = resolve(value)
  let current = target
  const tail: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(current)
      return tail.length > 0 ? join(real, ...tail) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return target
      tail.unshift(basename(current))
      current = parent
    }
  }
}

export function normalizeReportPath(input: string, root: string, baseForRelative?: string): string {
  const trimmed = input.trim()
  // Resolve symlinked roots (for example macOS /var -> /private/var) on both sides before comparing.
  const canonicalRoot = canonicalFilesystemPath(root)
  const base = baseForRelative ? canonicalFilesystemPath(baseForRelative) : canonicalRoot
  const resolved = isAbsolute(trimmed) ? canonicalFilesystemPath(trimmed) : resolve(base, trimmed)
  const rel = relative(canonicalRoot, resolved)
  if (rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return toPosixPath(rel)
  return toPosixPath(resolved)
}

const CREDENTIAL_KEY_PATTERN = /(["']?)((?:access_token|refresh_token|token|password|passwd|secret|api[\s_-]?key|apikey|authorization|cookie|set-cookie|x-collab-identity|x-api-key))\1(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\r\n]+)/gi
const API_KEY_PHRASE_PATTERN = /\b(api\s+key\s*[:=]?\s*)(["']?)([A-Za-z0-9._~+/=-]{6,})\2/gi
const PAIRING_CODE_PATTERN = /\b((?:pairing\s+code|pair[_-]?code)\s*[:=\s]*)([a-f0-9]{16,})/gi
const QUERY_SECRET_PATTERN = /([?&](?:code|token|password|api[_-]?key)=)[^&\s"'`]+/gi
const HEADER_SECRET_PATTERN = /\b((?:set-cookie|cookie|authorization|x-collab-identity)\s*[:=]\s*)[^\r\n]+/gi
const HEX24_PATTERN = /\b[a-f0-9]{24}\b/gi
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi

function isRedactedValue(rawValue: string): boolean {
  const unquoted = (rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith("'") && rawValue.endsWith("'"))
    ? rawValue.slice(1, -1)
    : rawValue
  return unquoted === '[REDACTED]'
}

/** Redacts common credential shapes without truncating stacks or diagnostic context. */
export function redactSensitiveText(value: string): string {
  let text = value
  text = text.replace(BEARER_PATTERN, '$1[REDACTED]')
  text = text.replace(CREDENTIAL_KEY_PATTERN, (match, quoteBefore: string, key: string, separator: string, rawValue: string) => {
    if (isRedactedValue(rawValue)) return match
    const valueQuote = rawValue.startsWith('"') ? '"' : rawValue.startsWith("'") ? "'" : ''
    return `${quoteBefore}${key}${quoteBefore}${separator}${valueQuote}[REDACTED]${valueQuote}`
  })
  text = text.replace(API_KEY_PHRASE_PATTERN, (match, prefix: string, quote: string, rawValue: string) => {
    if (isRedactedValue(rawValue)) return match
    return `${prefix}${quote}[REDACTED]${quote}`
  })
  text = text.replace(PAIRING_CODE_PATTERN, (match, prefix: string, rawValue: string) => {
    if (isRedactedValue(rawValue)) return match
    return `${prefix}[REDACTED]`
  })
  text = text.replace(QUERY_SECRET_PATTERN, '$1[REDACTED]')
  text = text.replace(HEADER_SECRET_PATTERN, '$1[REDACTED]')
  text = text.replace(HEX24_PATTERN, '[REDACTED]')
  return text
}

export function isCleanupFailure(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'boolean') return !value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized.length === 0) return false
    return !/^(?:ok|passed|pass|complete|completed|success|succeeded|clean|cleaned|done)$/.test(normalized)
  }
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (record.ok === false || record.success === false || record.clean === false) return true
    if (record.failed === true || record.error !== undefined && record.error !== null && record.error !== false && record.error !== '') return true
    for (const key of ['status', 'state', 'result']) {
      const status = record[key]
      if (typeof status === 'string' && isCleanupFailure(status)) return true
    }
    for (const key of ['errors', 'failures', 'residualProcesses', 'residual', 'leftovers', 'orphans', 'failed']) {
      const val = record[key]
      if (Array.isArray(val) && val.length > 0) return true
      if (typeof val === 'number' && val > 0) return true
    }
    return false
  }
  return false
}
