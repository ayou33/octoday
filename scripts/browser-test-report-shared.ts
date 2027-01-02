import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const BROWSER_TEST_REPORT_SCHEMA_VERSION = 1
export const BROWSER_TEST_MANIFEST_SCHEMA_VERSION = 2

export type SelectionSource = 'full' | 'explicit' | 'affected' | 'rerun' | 'smoke'

export const SELECTION_SOURCES: readonly SelectionSource[] = ['full', 'explicit', 'affected', 'rerun', 'smoke']

export interface SelectionDigests {
  discovered: string
  selected: string
  excluded: string
}

export interface SelectionCounts {
  discovered: number
  selected: number
  excluded: number
  requested: number
}

/**
 * Selection scope recorded independently of manifest.complete. It describes
 * which discovered browser test files were selected for execution and why.
 * A selected run (source !== 'full' or fullSuite === false) is never formal.
 */
export interface SelectionRecord {
  source: SelectionSource
  /** Coverage only: true when selectedFiles covers the full discovered inventory. */
  fullSuite: boolean
  discoveredFiles: string[]
  selectedFiles: string[]
  excludedFiles: string[]
  requestedFiles: string[]
  sourceRunId: string | null
  digests: SelectionDigests
  counts: SelectionCounts
}

export interface SelectionValidationIssue {
  code: 'selection_invalid'
  field?: string
  message: string
}

export interface SelectionRecordInput {
  source: SelectionSource
  discoveredFiles: string[]
  selectedFiles: string[]
  requestedFiles?: string[]
  sourceRunId?: string | null
}

/** Stable digest of a selection file list (newline-joined canonical paths). */
export function hashSelectionFileList(files: string[]): string {
  return createHash('sha256').update(files.join('\n')).digest('hex')
}

export function createSelectionRecord(input: SelectionRecordInput): SelectionRecord {
  const discoveredFiles = [...input.discoveredFiles]
  const selectedSet = new Set(input.selectedFiles)
  const selectedFiles = discoveredFiles.filter(file => selectedSet.has(file))
  const discoveredSet = new Set(discoveredFiles)
  if (selectedFiles.length !== selectedSet.size) {
    for (const file of input.selectedFiles) {
      if (!discoveredSet.has(file)) selectedFiles.push(file)
    }
  }
  const selectedFileSet = new Set(selectedFiles)
  const excludedFiles = discoveredFiles.filter(file => !selectedFileSet.has(file))
  const fullSuite = discoveredFiles.length === selectedFiles.length
    && selectedFiles.every(file => discoveredSet.has(file))
  const requestedFiles = [...(input.requestedFiles ?? [])]
  return {
    source: input.source,
    fullSuite,
    discoveredFiles,
    selectedFiles,
    excludedFiles,
    requestedFiles,
    sourceRunId: input.sourceRunId ?? null,
    digests: {
      discovered: hashSelectionFileList(discoveredFiles),
      selected: hashSelectionFileList(selectedFiles),
      excluded: hashSelectionFileList(excludedFiles),
    },
    counts: {
      discovered: discoveredFiles.length,
      selected: selectedFiles.length,
      excluded: excludedFiles.length,
      requested: requestedFiles.length,
    },
  }
}

export function isSelectionFormalEligible(selection: SelectionRecord | null | undefined): boolean {
  return selection !== null && selection !== undefined
    && selection.source === 'full'
    && selection.fullSuite === true
    && selection.selectedFiles.length > 0
}

/**
 * Human-readable acceptance qualification recorded alongside the legacy
 * `acceptance.mode` field:
 * - `formal`: full discovered inventory, formal serial/shard acceptance rules;
 * - `selected-strict`: selected invocation (strict all selected cases must pass,
 *   including skips/todos, but never formal equivalence and never a baseline);
 * - `diagnostic`: diagnostic invocation (skip/todo preserved as warnings and
 *   never formal acceptance evidence).
 * Selected runs remain strict; they are not downgraded to diagnostic semantics.
 */
export type AcceptanceQualification = 'formal' | 'selected-strict' | 'diagnostic'

export function resolveAcceptanceQualification(
  selection: SelectionRecord | null | undefined,
  diagnostic: boolean,
): AcceptanceQualification {
  if (diagnostic) return 'diagnostic'
  return isSelectionFormalEligible(selection) ? 'formal' : 'selected-strict'
}

export function isAcceptanceQualification(value: unknown): value is AcceptanceQualification {
  return value === 'formal' || value === 'selected-strict' || value === 'diagnostic'
}

/** Whether non-pass outcomes (skip/todo/failure) are strict errors for this qualification. */
export function isStrictAcceptanceQualification(qualification: AcceptanceQualification | null | undefined): boolean {
  return qualification === 'formal' || qualification === 'selected-strict'
}

function isNormalizedRepoPath(value: string): boolean {
  if (value.length === 0 || value !== value.trim()) return false
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
  if (isAbsolute(value)) return false
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

function readSelectionFileList(
  raw: Record<string, unknown>,
  field: string,
  issues: SelectionValidationIssue[],
  options: { sorted: boolean; allowEmpty: boolean },
): string[] {
  const value = raw[field]
  if (!Array.isArray(value)) {
    issues.push({ code: 'selection_invalid', field, message: `selection.${field} must be an array of canonical file paths` })
    return []
  }
  if (!options.allowEmpty && value.length === 0) {
    issues.push({ code: 'selection_invalid', field, message: `selection.${field} must not be empty` })
  }
  const files: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !isNormalizedRepoPath(item)) {
      issues.push({ code: 'selection_invalid', field, message: `selection.${field} contains an invalid path entry: ${JSON.stringify(item)}` })
      continue
    }
    if (seen.has(item)) {
      issues.push({ code: 'selection_invalid', field, message: `selection.${field} contains a duplicate entry: ${item}` })
      continue
    }
    seen.add(item)
    files.push(item)
  }
  if (options.sorted && files.length > 1) {
    for (let index = 1; index < files.length; index++) {
      if (!(files[index - 1] < files[index])) {
        issues.push({ code: 'selection_invalid', field, message: `selection.${field} must be sorted in deterministic discovery order` })
        break
      }
    }
  }
  return files
}

/**
 * Parses and strictly validates a manifest/dry-run selection record.
 * Absence is a legacy manifest (present=false, no issues); malformed or
 * inconsistent records return present=true with selection=null and issues.
 */
export function parseSelectionRecord(
  raw: unknown,
  expectedSelectedFiles?: string[],
): { present: boolean; selection: SelectionRecord | null; issues: SelectionValidationIssue[] } {
  if (raw === undefined) return { present: false, selection: null, issues: [] }
  if (raw === null) return { present: true, selection: null, issues: [{ code: 'selection_invalid', message: 'manifest selection must be an object; null is not legacy absence' }] }
  const issues: SelectionValidationIssue[] = []
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      present: true,
      selection: null,
      issues: [{ code: 'selection_invalid', message: 'manifest selection field must be an object' }],
    }
  }
  const record = raw as Record<string, unknown>
  const sourceValue = record.source
  const source = typeof sourceValue === 'string' && (SELECTION_SOURCES as readonly string[]).includes(sourceValue)
    ? sourceValue as SelectionSource
    : null
  if (source === null) {
    issues.push({ code: 'selection_invalid', field: 'source', message: `selection.source must be one of ${SELECTION_SOURCES.join(', ')}; received ${JSON.stringify(sourceValue)}` })
  }
  if (typeof record.fullSuite !== 'boolean') {
    issues.push({ code: 'selection_invalid', field: 'fullSuite', message: 'selection.fullSuite must be a boolean' })
  }
  const discoveredFiles = readSelectionFileList(record, 'discoveredFiles', issues, { sorted: true, allowEmpty: false })
  const selectedFiles = readSelectionFileList(record, 'selectedFiles', issues, { sorted: true, allowEmpty: false })
  const excludedFiles = readSelectionFileList(record, 'excludedFiles', issues, { sorted: true, allowEmpty: true })
  const requestedFiles = readSelectionFileList(record, 'requestedFiles', issues, { sorted: false, allowEmpty: source === 'full' || source === null })

  let sourceRunId: string | null = null
  if (record.sourceRunId === null) {
    sourceRunId = null
  } else if (typeof record.sourceRunId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(record.sourceRunId)) {
    sourceRunId = record.sourceRunId
  } else if (record.sourceRunId !== undefined) {
    issues.push({ code: 'selection_invalid', field: 'sourceRunId', message: 'selection.sourceRunId must be null or a valid run ID' })
  } else {
    issues.push({ code: 'selection_invalid', field: 'sourceRunId', message: 'selection.sourceRunId is required (null or a valid run ID)' })
  }

  const rawDigests = record.digests
  if (rawDigests === null || typeof rawDigests !== 'object' || Array.isArray(rawDigests)) {
    issues.push({ code: 'selection_invalid', field: 'digests', message: 'selection.digests must be an object with discovered, selected, and excluded digests' })
  } else {
    const digests = rawDigests as Record<string, unknown>
    const expected = {
      discovered: hashSelectionFileList(discoveredFiles),
      selected: hashSelectionFileList(selectedFiles),
      excluded: hashSelectionFileList(excludedFiles),
    }
    for (const key of ['discovered', 'selected', 'excluded'] as const) {
      const value = digests[key]
      if (typeof value !== 'string' || value.length === 0) {
        issues.push({ code: 'selection_invalid', field: `digests.${key}`, message: `selection.digests.${key} must be a non-empty digest string` })
      } else if (value !== expected[key]) {
        issues.push({ code: 'selection_invalid', field: `digests.${key}`, message: `selection.digests.${key} does not match the recorded ${key} file list` })
      }
    }
  }

  const rawCounts = record.counts
  if (rawCounts === null || typeof rawCounts !== 'object' || Array.isArray(rawCounts)) {
    issues.push({ code: 'selection_invalid', field: 'counts', message: 'selection.counts must be an object' })
  } else {
    const counts = rawCounts as Record<string, unknown>
    const expectedCounts = {
      discovered: discoveredFiles.length,
      selected: selectedFiles.length,
      excluded: excludedFiles.length,
      requested: requestedFiles.length,
    }
    for (const key of ['discovered', 'selected', 'excluded', 'requested'] as const) {
      const value = counts[key]
      if (typeof value !== 'number' || !Number.isInteger(value) || value !== expectedCounts[key]) {
        issues.push({ code: 'selection_invalid', field: `counts.${key}`, message: `selection.counts.${key} must equal ${expectedCounts[key]}` })
      }
    }
  }

  const discoveredSet = new Set(discoveredFiles)
  const selectedSet = new Set(selectedFiles)
  const excludedSet = new Set(excludedFiles)
  for (const file of selectedFiles) {
    if (!discoveredSet.has(file)) {
      issues.push({ code: 'selection_invalid', field: 'selectedFiles', message: `selection.selectedFiles contains a file not in discoveredFiles: ${file}` })
    }
  }
  for (const file of excludedFiles) {
    if (!discoveredSet.has(file)) {
      issues.push({ code: 'selection_invalid', field: 'excludedFiles', message: `selection.excludedFiles contains a file not in discoveredFiles: ${file}` })
    }
    if (selectedSet.has(file)) {
      issues.push({ code: 'selection_invalid', field: 'excludedFiles', message: `selection.excludedFiles overlaps selectedFiles: ${file}` })
    }
  }
  for (const file of discoveredFiles) {
    if (!selectedSet.has(file) && !excludedSet.has(file)) {
      issues.push({ code: 'selection_invalid', field: 'excludedFiles', message: `selection.excludedFiles is missing discovered file: ${file}` })
    }
  }
  for (const file of discoveredFiles) {
    if (selectedSet.has(file) && excludedSet.has(file)) {
      issues.push({ code: 'selection_invalid', field: 'excludedFiles', message: `selection file is both selected and excluded: ${file}` })
    }
  }
  const coverageComplete = discoveredFiles.length > 0 && selectedFiles.length === discoveredFiles.length
    && selectedFiles.every(file => discoveredSet.has(file))
  if (typeof record.fullSuite === 'boolean' && record.fullSuite !== coverageComplete) {
    issues.push({
      code: 'selection_invalid',
      field: 'fullSuite',
      message: `selection.fullSuite=${String(record.fullSuite)} is inconsistent with selected coverage (${selectedFiles.length}/${discoveredFiles.length})`,
    })
  }
  if (source === 'full') {
    if (record.fullSuite !== true) {
      issues.push({ code: 'selection_invalid', field: 'fullSuite', message: 'selection.source=full requires fullSuite=true' })
    }
    if (requestedFiles.length > 0) {
      issues.push({ code: 'selection_invalid', field: 'requestedFiles', message: 'selection.source=full must not record requestedFiles' })
    }
    if (sourceRunId !== null) {
      issues.push({ code: 'selection_invalid', field: 'sourceRunId', message: 'selection.source=full must have sourceRunId=null' })
    }
    if (excludedFiles.length > 0 || selectedFiles.length !== discoveredFiles.length) {
      issues.push({ code: 'selection_invalid', field: 'selectedFiles', message: 'selection.source=full must select every discovered file' })
    }
  } else if (source !== null) {
    if (requestedFiles.length === 0) {
      issues.push({ code: 'selection_invalid', field: 'requestedFiles', message: `selection.source=${source} requires non-empty requestedFiles` })
    }
    for (const file of requestedFiles) {
      if (!discoveredSet.has(file)) {
        issues.push({ code: 'selection_invalid', field: 'requestedFiles', message: `selection.requestedFiles contains a file not in discoveredFiles: ${file}` })
      } else if (!selectedSet.has(file)) {
        issues.push({ code: 'selection_invalid', field: 'requestedFiles', message: `selection.requestedFiles contains a file that was not selected: ${file}` })
      }
    }
    for (const file of selectedFiles) {
      if (!requestedFiles.includes(file)) {
        issues.push({ code: 'selection_invalid', field: 'requestedFiles', message: `selection.requestedFiles is missing selected file: ${file}` })
      }
    }
    if (source === 'rerun') {
      if (sourceRunId === null) {
        issues.push({ code: 'selection_invalid', field: 'sourceRunId', message: 'selection.source=rerun requires a valid sourceRunId' })
      }
    } else if (sourceRunId !== null) {
      issues.push({ code: 'selection_invalid', field: 'sourceRunId', message: `selection.source=${source} must have sourceRunId=null` })
    }
  }

  if (expectedSelectedFiles !== undefined && issues.length === 0) {
    const expectedSet = new Set(expectedSelectedFiles)
    for (const file of expectedSelectedFiles) {
      if (!selectedSet.has(file)) {
        issues.push({ code: 'selection_invalid', field: 'selectedFiles', message: `manifest files entry is missing from selection.selectedFiles: ${file}` })
      }
    }
    for (const file of selectedFiles) {
      if (!expectedSet.has(file)) {
        issues.push({ code: 'selection_invalid', field: 'selectedFiles', message: `manifest files entry is not in selection.selectedFiles: ${file}` })
      }
    }
  }

  if (issues.length > 0 || source === null) return { present: true, selection: null, issues }
  return {
    present: true,
    issues,
    selection: {
      source,
      fullSuite: record.fullSuite === true,
      discoveredFiles,
      selectedFiles,
      excludedFiles,
      requestedFiles,
      sourceRunId,
      digests: {
        discovered: hashSelectionFileList(discoveredFiles),
        selected: hashSelectionFileList(selectedFiles),
        excluded: hashSelectionFileList(excludedFiles),
      },
      counts: {
        discovered: discoveredFiles.length,
        selected: selectedFiles.length,
        excluded: excludedFiles.length,
        requested: requestedFiles.length,
      },
    },
  }
}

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
