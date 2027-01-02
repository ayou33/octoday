import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  BROWSER_TEST_MANIFEST_SCHEMA_VERSION,
  BROWSER_TEST_REPORT_SCHEMA_VERSION,
  OUTCOMES,
  canonicalFilesystemPath,
  canonicalRoot,
  emptyReportCounts,
  isCleanupFailure,
  isSelectionFormalEligible,
  isStrictAcceptanceQualification,
  normalizeReportPath,
  parseSelectionRecord,
  type AcceptanceQualification,
  type ReportCounts,
  type SelectionRecord,
  type SerializedError,
  type TestOutcome,
} from './browser-test-report-shared.ts'

type JsonObject = Record<string, unknown>

export interface VerifyIssue {
  code: string
  message: string
  scope?: 'run' | 'baseline'
  [key: string]: unknown
}

interface FileEntry {
  path: string
  hash: string | null
}

interface ShardManifest {
  index: number
  total: number | null
  files: string[]
  exitCode: number | null
  signal: string | null
  status: string | null
  reportFileRaw: string | null
  reportFileResolved: string
  cleanup: unknown
  cleanupOk: boolean | undefined
  durationMs: number | null
}

interface ParsedManifest {
  dir: string
  root: string
  raw: JsonObject
  runId: string
  mode: string | null
  shardCount: number
  files: FileEntry[]
  fileSet: Set<string>
  fileHashMap: Map<string, string>
  environment: JsonObject
  identity: {
    node?: string
    platform?: string
    arch?: string
    productDigest?: string
    browser?: string
    browserVersion?: string
    depsHash?: string
    commit?: string
  }
  shards: ShardManifest[]
  status: string | null
  exitCode: number | null
  complete: boolean | undefined
  verify: JsonObject | null
  cleanup: unknown
  startedAt?: string
  finishedAt?: string
  durationMs?: number
  selectionPresent: boolean
  selection: SelectionRecord | null
}

interface ReportCase {
  kind: 'test' | 'suite'
  file: string
  path: string[]
  fullName: string
  name: string
  line: number | null
  column: number | null
  occurrence: number
  outcome: TestOutcome
  durationMs: number | null
  error: SerializedError | null
  unmatchedDeclaration: boolean
  attempt: number | null
  passedOnAttempt: number | null
}

interface FileCompleteRecord {
  file: string
  outcome: TestOutcome
  passed: boolean
  exitCode: number | null
  signal: string | null
  error: SerializedError | null
  durationMs: number | null
}

interface FileSummaryRecord {
  file: string
  success: boolean
  counts: Record<string, number>
  durationMs: number | null
}

interface ReportData {
  shardIndex: number
  reportFile: string
  lines: number
  cases: ReportCase[]
  suites: ReportCase[]
  fileStarts: string[]
  fileCompletes: Map<string, FileCompleteRecord>
  fileCompleteList: FileCompleteRecord[]
  fileSummaries: Map<string, FileSummaryRecord>
  runStart: JsonObject | null
  runComplete: JsonObject | null
  runSummary: JsonObject | null
  runSummaries: JsonObject[]
  runCompleteSeen: boolean
  extraAfterComplete: boolean
  parseErrors: number
  maxLine: number
}

interface RunInspection {
  dir: string
  manifest: ParsedManifest | null
  errors: VerifyIssue[]
  warnings: VerifyIssue[]
  cases: Map<string, ReportCase>
  suites: Map<string, ReportCase>
  fileCompletes: Map<string, FileCompleteRecord>
  fileSummaries: Map<string, FileSummaryRecord>
  counts: ReportCounts
  hasFailures: boolean
  hasNonPass: boolean
  shardSummaries: Array<{
    index: number
    files: number
    cases: number
    suites: number
    exitCode: number | null
    fileOutcomes: Record<string, number>
  }>
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function sameCanonicalPath(left: string, right: string): boolean {
  const a = canonicalFilesystemPath(left)
  const b = canonicalFilesystemPath(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function hashValue(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (isObject(value)) {
    const digest = text(value.digest) ?? text(value.hash) ?? text(value.sha256) ?? text(value.value) ?? text(value.hex)
    if (digest === null) return null
    const algorithm = text(value.algorithm) ?? text(value.algo)
    if (value.sha256 !== undefined && digest !== null) return `sha256:${digest}`
    return algorithm ? `${algorithm}:${digest}` : digest
  }
  return null
}

function recordIssue(issues: VerifyIssue[], code: string, message: string, extra: Record<string, unknown> = {}) {
  issues.push({ code, message, ...extra })
}

function valueFrom(record: JsonObject, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key]
  }
  return undefined
}

function stringFrom(record: JsonObject, keys: string[]): string | undefined {
  const value = valueFrom(record, keys)
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (isObject(value)) return JSON.stringify(value)
  return undefined
}

function buildIdentity(raw: JsonObject, environment: JsonObject): ParsedManifest['identity'] {
  const build = isObject(raw.build) ? raw.build : {}
  const envBuild = isObject(environment.build) ? environment.build : {}
  const artifact = isObject(raw.artifact) ? raw.artifact : {}
  const envArtifact = isObject(environment.artifact) ? environment.artifact : {}
  const pick = (envKeys: string[], rawKeys: string[], extraEnv: string[] = []): string | undefined => {
    for (const key of envKeys) {
      if (environment[key] !== undefined && environment[key] !== null) {
        const value = stringFrom(environment, [key])
        if (value !== undefined) return value
      }
    }
    for (const key of extraEnv) {
      if (envBuild[key] !== undefined && envBuild[key] !== null) {
        const value = stringFrom(envBuild, [key])
        if (value !== undefined) return value
      }
    }
    for (const key of rawKeys) {
      if (raw[key] !== undefined && raw[key] !== null) {
        const value = stringFrom(raw, [key])
        if (value !== undefined) return value
      }
    }
    for (const key of ['digest', 'hash', 'id']) {
      if (build[key] !== undefined && build[key] !== null) {
        const value = stringFrom(build, [key])
        if (value !== undefined) return value
      }
    }
    for (const key of ['digest', 'hash']) {
      if (artifact[key] !== undefined && artifact[key] !== null) {
        const value = stringFrom(artifact, [key])
        if (value !== undefined) return value
      }
      if (envArtifact[key] !== undefined && envArtifact[key] !== null) {
        const value = stringFrom(envArtifact, [key])
        if (value !== undefined) return value
      }
    }
    return undefined
  }
  const browserObject = environment.browser
  const browserVersionExtra = isObject(browserObject) ? stringFrom(browserObject, ['version']) : undefined
  const browserText = browserObject === undefined || browserObject === null
    ? pick(['browser'], ['browser'])
    : (() => {
      if (typeof browserObject === 'string' && browserObject.trim().length > 0) return browserObject.trim()
      if (isObject(browserObject)) {
        const name = stringFrom(browserObject, ['name', 'id', 'browser'])
        const version = stringFrom(browserObject, ['version'])
        if (name && version) return `${name}@${version}`
        if (name) return name
        if (version) return version
      }
      return undefined
    })()
  return {
    node: pick(['node', 'nodeVersion'], ['node', 'nodeVersion']),
    platform: pick(['platform', 'os'], ['platform', 'os']),
    arch: pick(['arch'], ['arch']),
    productDigest: pick(['productDigest', 'buildDigest', 'artifactDigest'], ['productDigest', 'buildDigest', 'artifactDigest'], ['digest', 'hash']),
    browser: browserText,
    browserVersion: pick(['browserVersion'], ['browserVersion']) ?? browserVersionExtra,
    depsHash: pick(['depsHash', 'dependenciesHash', 'lockHash', 'lockfileHash'], ['depsHash', 'dependenciesHash', 'lockHash', 'lockfileHash']),
    commit: pick(['commit', 'gitCommit'], ['commit', 'gitCommit']),
  }
}

function parseFilesField(
  rawFiles: unknown,
  root: string,
  issues: VerifyIssue[],
): FileEntry[] {
  const entries: FileEntry[] = []
  const seen = new Set<string>()
  const add = (rawPath: unknown, hash: string | null) => {
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      recordIssue(issues, 'manifest_invalid_file_entry', 'Invalid path in manifest files')
      return
    }
    const path = normalizeReportPath(rawPath, root)
    if (seen.has(path)) {
      recordIssue(issues, 'duplicate_manifest_file', `Duplicate file in manifest files: ${path}`, { file: path })
      return
    }
    seen.add(path)
    entries.push({ path, hash })
  }
  if (Array.isArray(rawFiles)) {
    for (const item of rawFiles) {
      if (typeof item === 'string') {
        add(item, null)
      } else if (isObject(item)) {
        const rawPath = valueFrom(item, ['path', 'file', 'relativePath', 'name'])
        const hash = hashValue(valueFrom(item, ['hash', 'sha256', 'digest', 'contentHash']))
        add(rawPath, hash)
      } else {
        recordIssue(issues, 'manifest_invalid_file_entry', 'manifest files array contains a non-string or non-object entry')
      }
    }
  } else if (isObject(rawFiles)) {
    for (const [rawPath, value] of Object.entries(rawFiles)) add(rawPath, hashValue(value))
  } else {
    recordIssue(issues, 'manifest_missing_files', 'manifest is missing the files list')
  }
  return entries
}

function parseHashMap(rawValue: unknown, root: string, issues: VerifyIssue[]): Map<string, string> {
  const map = new Map<string, string>()
  if (!isObject(rawValue)) return map
  for (const [rawPath, value] of Object.entries(rawValue)) {
    const hash = hashValue(value)
    if (hash === null) continue
    const path = normalizeReportPath(rawPath, root)
    const existing = map.get(path)
    if (existing !== undefined && existing !== hash) {
      recordIssue(issues, 'manifest_hash_conflict', `Conflicting manifest file hash: ${path}`, { file: path })
      continue
    }
    map.set(path, hash)
  }
  return map
}

function parseShardFiles(rawValue: unknown, root: string, shardIndex: number, issues: VerifyIssue[]): string[] {
  if (!Array.isArray(rawValue)) {
    recordIssue(issues, 'shard_missing_files', `Shard ${shardIndex} is missing the files list`, { shard: shardIndex })
    return []
  }
  const files: string[] = []
  const seen = new Set<string>()
  for (const item of rawValue) {
    const rawPath = typeof item === 'string' ? item : isObject(item) ? valueFrom(item, ['path', 'file', 'relativePath', 'name']) : undefined
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      recordIssue(issues, 'shard_invalid_file_entry', `Shard ${shardIndex} has an invalid file entry`, { shard: shardIndex })
      continue
    }
    const path = normalizeReportPath(rawPath, root)
    if (seen.has(path)) {
      recordIssue(issues, 'duplicate_file', `Duplicate file in shard ${shardIndex}: ${path}`, { shard: shardIndex, file: path })
      continue
    }
    seen.add(path)
    files.push(path)
  }
  return files
}

function loadManifest(dir: string, scope: 'run' | 'baseline'): { manifest: ParsedManifest | null; errors: VerifyIssue[]; warnings: VerifyIssue[] } {
  const errors: VerifyIssue[] = []
  const warnings: VerifyIssue[] = []
  const tag = (issue: VerifyIssue): VerifyIssue => ({ scope, ...issue })
  const manifestPath = resolve(dir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    errors.push(tag({ code: 'manifest_missing', message: `Missing manifest.json: ${manifestPath}` }))
    return { manifest: null, errors, warnings }
  }
  let raw: JsonObject
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!isObject(parsed)) {
      errors.push(tag({ code: 'manifest_invalid', message: `manifest.json top level is not an object: ${manifestPath}` }))
      return { manifest: null, errors, warnings }
    }
    raw = parsed
  } catch (error) {
    errors.push(tag({ code: 'manifest_invalid', message: `Unable to parse manifest.json: ${error instanceof Error ? error.message : String(error)}` }))
    return { manifest: null, errors, warnings }
  }

  const manifestSchemaVersion = raw.schemaVersion
  if (manifestSchemaVersion !== undefined && manifestSchemaVersion !== BROWSER_TEST_REPORT_SCHEMA_VERSION && manifestSchemaVersion !== BROWSER_TEST_MANIFEST_SCHEMA_VERSION) {
    errors.push(tag({ code: 'manifest_schema_unsupported', message: `Unsupported manifest schemaVersion=${String(manifestSchemaVersion)}` }))
  }

  const runId = text(raw.runId)
  if (runId === null) errors.push(tag({ code: 'manifest_missing_run_id', message: 'manifest is missing a unique runId' }))

  const rawRoot = text(raw.root) ?? text(raw.cwd) ?? text(raw.repoRoot)
  if (rawRoot === null) errors.push(tag({ code: 'manifest_missing_root', message: 'manifest is missing the root workspace path' }))
  const root = canonicalRoot(rawRoot ?? undefined)
  const environment = isObject(raw.environment) ? raw.environment : {}
  if (raw.environment !== undefined && !isObject(raw.environment)) {
    errors.push(tag({ code: 'manifest_invalid_environment', message: 'manifest environment is not an object' }))
  }

  const shardCountRaw = raw.shardCount
  const shardCount = typeof shardCountRaw === 'number' && Number.isInteger(shardCountRaw) && shardCountRaw > 0 ? shardCountRaw : 0
  if (shardCount === 0) errors.push(tag({ code: 'manifest_missing_shard_count', message: 'manifest is missing a valid positive integer shardCount' }))

  const files = parseFilesField(raw.files ?? raw.testFiles ?? raw.fileList, root, errors)
  if (Array.isArray(raw.files ?? raw.testFiles ?? raw.fileList) || isObject(raw.files ?? raw.testFiles ?? raw.fileList)) {
    if (files.length === 0) errors.push(tag({ code: 'manifest_empty_files', message: 'manifest files list is empty' }))
  }
  const selectionResult = parseSelectionRecord(raw.selection, files.map(entry => entry.path))
  if (manifestSchemaVersion === BROWSER_TEST_MANIFEST_SCHEMA_VERSION && !selectionResult.present) {
    errors.push(tag({
      code: 'selection_invalid',
      message: 'manifest schemaVersion=2 requires a selection record; missing scope cannot inherit legacy eligibility',
    }))
  }
  for (const issue of selectionResult.issues) {
    errors.push(tag({
      code: 'selection_invalid',
      message: `manifest selection is malformed or inconsistent (${issue.field ?? 'selection'}): ${issue.message}`,
      ...(issue.field ? { field: issue.field } : {}),
    }))
  }

  const fileHashMap = new Map<string, string>()
  for (const entry of files) {
    if (entry.hash !== null) {
      if (fileHashMap.has(entry.path) && fileHashMap.get(entry.path) !== entry.hash) {
        errors.push(tag({ code: 'manifest_hash_conflict', message: `Conflicting manifest file hash: ${entry.path}`, file: entry.path }))
      }
      fileHashMap.set(entry.path, entry.hash)
    }
  }
  const externalHashSources = [
    raw.fileHashes, raw.hashes, raw.contentHashes,
    environment.fileHashes, environment.hashes, environment.fileDigests,
  ]
  for (const source of externalHashSources) {
    if (source === undefined) continue
    const map = parseHashMap(source, root, errors)
    for (const [path, hash] of map) {
      const existing = fileHashMap.get(path)
      if (existing !== undefined && existing !== hash) {
        errors.push(tag({ code: 'manifest_hash_conflict', message: `Conflicting manifest file hash: ${path}`, file: path }))
        continue
      }
      fileHashMap.set(path, hash)
      const entry = files.find(candidate => candidate.path === path)
      if (entry && entry.hash === null) entry.hash = hash
    }
  }
  const filePathSet = new Set(files.map(entry => entry.path))
  for (const entry of files) {
    if (!fileHashMap.get(entry.path)) {
      errors.push(tag({ code: 'missing_file_hash', message: `manifest is missing file hash: ${entry.path}`, file: entry.path }))
    }
  }
  for (const path of fileHashMap.keys()) {
    if (!filePathSet.has(path)) {
      errors.push(tag({ code: 'manifest_file_hash_unknown_file', message: `manifest fileHashes contains unregistered file: ${path}`, file: path }))
    }
  }
  const fileSetDigest = stringFrom(raw, ['fileSetSha256', 'fileSetHash', 'fileSetDigest'])
    ?? stringFrom(environment, ['fileSetSha256', 'fileSetHash', 'fileSetDigest'])
  if (!fileSetDigest) {
    errors.push(tag({ code: 'manifest_missing_fileset_digest', message: 'manifest is missing fileSetSha256 (or equivalent file set digest)' }))
  } else if (files.length > 0) {
    const recomputed = createHash('sha256')
      .update(files.map(entry => `${entry.path}:${fileHashMap.get(entry.path) ?? ''}`).join('\n'))
      .digest('hex')
    if (recomputed !== fileSetDigest) {
      errors.push(tag({
        code: 'fileset_digest_mismatch',
        message: `manifest file set digest does not match recomputed files/fileHashes (declared ${fileSetDigest}, recomputed ${recomputed})`,
        declared: fileSetDigest,
        recomputed,
      }))
    }
  }

  const shards: ShardManifest[] = []
  const rawShards = raw.shards
  if (!Array.isArray(rawShards)) {
    errors.push(tag({ code: 'manifest_missing_shards', message: 'manifest is missing the shards array' }))
  } else {
    for (const rawShard of rawShards) {
      if (!isObject(rawShard)) {
        errors.push(tag({ code: 'shard_invalid', message: 'manifest shards contains a non-object entry' }))
        continue
      }
      const rawIndex = valueFrom(rawShard, ['index', 'shardIndex', 'shardId', 'shard'])
      const index = typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : null
      if (index === null) {
        errors.push(tag({ code: 'shard_invalid_index', message: 'manifest shard is missing a valid non-negative integer index' }))
        continue
      }
      const rawTotal = valueFrom(rawShard, ['total', 'shardTotal'])
      const total = typeof rawTotal === 'number' && Number.isInteger(rawTotal) && rawTotal > 0 ? rawTotal : null
      const shardFiles = parseShardFiles(rawShard.files, root, index, errors)
      const rawExit = valueFrom(rawShard, ['exitCode', 'exit_code', 'code'])
      const exitCode = typeof rawExit === 'number' && Number.isInteger(rawExit) ? rawExit : null
      if (exitCode === null) {
        errors.push(tag({ code: 'shard_exit_code_missing', message: `Shard ${index} is missing process exit code exitCode`, shard: index }))
      }
      const rawSignal = valueFrom(rawShard, ['signal'])
      const signal = typeof rawSignal === 'string' && rawSignal.trim().length > 0 ? rawSignal.trim() : null
      const status = text(rawShard.status)
      const reportFileRaw = text(valueFrom(rawShard, ['reportFile', 'reportPath', 'report']))
      let reportFileResolved = ''
      if (reportFileRaw === null) {
        errors.push(tag({ code: 'shard_report_missing_field', message: `Shard ${index} is missing reportFile`, shard: index }))
      } else {
        reportFileResolved = isAbsolute(reportFileRaw) ? resolve(reportFileRaw) : resolve(dir, reportFileRaw)
      }
      const cleanupRaw = rawShard.cleanup ?? rawShard.cleanupResult ?? rawShard.cleanupStatus
      const cleanupOkRaw = rawShard.cleanupOk ?? rawShard.cleanupSucceeded ?? rawShard.cleaned
      const cleanupOk = typeof cleanupOkRaw === 'boolean' ? cleanupOkRaw : undefined
      const durationMs = numberOrNull(valueFrom(rawShard, ['durationMs', 'duration_ms', 'elapsedMs']))
      shards.push({
        index,
        total,
        files: shardFiles,
        exitCode,
        signal,
        status,
        reportFileRaw,
        reportFileResolved,
        cleanup: cleanupRaw,
        cleanupOk,
        durationMs,
      })
    }
  }

  const identity = buildIdentity(raw, environment)
  if (raw.productDigest !== undefined && raw.productDigest !== null && raw.productDigest !== '') {
    const declaredDigest = stringFrom(raw, ['productDigest'])
    if (declaredDigest !== undefined && identity.productDigest !== undefined && declaredDigest !== identity.productDigest) {
      errors.push(tag({
        code: 'manifest_digest_conflict',
        message: `manifest top-level productDigest=${declaredDigest} does not match environment productDigest=${identity.productDigest}`,
      }))
    }
  }
  const rawExitCode = raw.exitCode
  const exitCode = typeof rawExitCode === 'number' && Number.isInteger(rawExitCode) ? rawExitCode : null
  if (rawExitCode === undefined || rawExitCode === null) {
    errors.push(tag({ code: 'manifest_missing_exit_code', message: 'manifest is missing top-level process exit code exitCode' }))
  } else if (exitCode === null) {
    errors.push(tag({ code: 'manifest_invalid_exit_code', message: `manifest exitCode is not an integer: ${String(rawExitCode)}` }))
  }
  let verifyRecord: JsonObject | null = null
  if (raw.verify !== undefined && raw.verify !== null) {
    if (isObject(raw.verify)) verifyRecord = raw.verify
    else errors.push(tag({ code: 'manifest_invalid_verify', message: 'manifest verify field is not an object' }))
  }

  const manifest: ParsedManifest = {
    dir,
    root,
    raw,
    runId: runId ?? '',
    mode: text(raw.mode),
    shardCount,
    files,
    fileSet: new Set(files.map(file => file.path)),
    fileHashMap,
    environment,
    identity,
    shards,
    status: text(raw.status),
    exitCode,
    complete: typeof raw.complete === 'boolean' ? raw.complete : undefined,
    verify: verifyRecord,
    cleanup: raw.cleanup ?? raw.cleanupResult ?? raw.cleanupStatus,
    startedAt: text(raw.startedAt) ?? undefined,
    finishedAt: text(raw.finishedAt) ?? undefined,
    durationMs: numberOrNull(raw.durationMs) ?? undefined,
    selectionPresent: selectionResult.present,
    selection: selectionResult.selection,
  }

  for (const error of errors) error.scope = scope
  for (const warning of warnings) warning.scope = scope
  return { manifest, errors, warnings }
}

function classifyRecordOutcome(value: unknown): TestOutcome | null {
  return typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value) ? value as TestOutcome : null
}

/**
 * Determines whether a manifest represents a formal (non-diagnostic) acceptance run.
 * Legacy manifests that predate the acceptance record are accepted when their mode
 * can only be a formal runner mode (serial/shard). Explicit diagnostic markers,
 * diagnostic mode/formalEquivalence=false, and --mode concurrency are never formal.
 */
function assessRunFormality(manifest: ParsedManifest): { formal: boolean; reasons: string[] } {
  const reasons: string[] = []
  const rawAcceptance = manifest.raw.acceptance
  const manifestSchemaVersion = manifest.raw.schemaVersion
  if (manifestSchemaVersion === BROWSER_TEST_MANIFEST_SCHEMA_VERSION && !manifest.selectionPresent) {
    reasons.push('manifest schemaVersion=2 requires a selection record')
  }
  if (rawAcceptance !== undefined && rawAcceptance !== null) {
    if (!isObject(rawAcceptance)) {
      reasons.push('acceptance field is not an object')
    } else {
      const acceptanceMode = text(rawAcceptance.mode)
      if (acceptanceMode === 'diagnostic') reasons.push('acceptance.mode=diagnostic')
      else if (acceptanceMode !== null && acceptanceMode !== 'formal') reasons.push(`acceptance.mode=${acceptanceMode}`)
      const qualification = text(rawAcceptance.qualification)
      if (qualification === 'diagnostic') reasons.push('acceptance.qualification=diagnostic')
      else if (qualification === 'selected-strict') reasons.push('acceptance.qualification=selected-strict (selected runs are strict but non-formal)')
      else if (qualification !== null && qualification !== 'formal') reasons.push(`acceptance.qualification=${qualification}`)
      const selectionNonFormal = manifest.selectionPresent
        && (manifest.selection === null || !isSelectionFormalEligible(manifest.selection))
      if (qualification === 'formal' && selectionNonFormal) {
        reasons.push('acceptance.qualification=formal conflicts with non-formal selection')
      }
      const formalEquivalence = rawAcceptance.formalEquivalence
      if (formalEquivalence === false) reasons.push('acceptance.formalEquivalence=false')
      else if (formalEquivalence !== undefined && formalEquivalence !== null && formalEquivalence !== true) {
        reasons.push(`acceptance.formalEquivalence=${String(formalEquivalence)}`)
      }
      const qualified = rawAcceptance.qualified
      if (qualified === false) reasons.push('acceptance.qualified=false')
      else if (qualified !== undefined && qualified !== null && qualified !== true) {
        reasons.push(`acceptance.qualified=${String(qualified)}`)
      }
    }
  }
  if (manifest.mode === null) reasons.push('manifest is missing mode')
  else if (manifest.mode === 'concurrency') reasons.push('mode=concurrency is not allowed for formal equivalence acceptance')
  else if (manifest.mode !== 'serial' && manifest.mode !== 'shard') reasons.push(`mode=${manifest.mode} is not a formal run mode`)
  if (manifest.mode === 'serial' && manifest.shardCount !== 1) {
    reasons.push(`serial run shardCount=${manifest.shardCount} (expected 1)`)
  }
  if (manifest.selectionPresent) {
    if (manifest.selection === null) {
      reasons.push('selection is malformed or inconsistent')
    } else if (!isSelectionFormalEligible(manifest.selection)) {
      if (manifest.selection.source !== 'full') {
        reasons.push(`selection.source=${manifest.selection.source} (selected runs are not formal)`)
      }
      if (manifest.selection.fullSuite !== true) {
        reasons.push('selection.fullSuite=false (partial selection is not formal)')
      }
      if (manifest.selection.selectedFiles.length === 0) {
        reasons.push('selection.selectedFiles is empty')
      }
    }
  }
  return { formal: reasons.length === 0, reasons }
}

/**
 * Resolves a human-readable acceptance qualification for a run manifest.
 * Selected runs are strict but non-formal; diagnostic runs keep permissive
 * skip/todo warning semantics. Older manifests remain readable.
 */
function resolveRunQualification(manifest: ParsedManifest | null): AcceptanceQualification | 'unknown' {
  if (!manifest) return 'unknown'
  const rawAcceptance = isObject(manifest.raw.acceptance) ? manifest.raw.acceptance : null
  const declared = rawAcceptance ? text(rawAcceptance.qualification) : null
  const modeText = rawAcceptance ? text(rawAcceptance.mode) : null
  if (modeText === 'diagnostic' || declared === 'diagnostic') return 'diagnostic'
  if (manifest.selectionPresent) {
    if (manifest.selection === null) return 'unknown'
    if (!isSelectionFormalEligible(manifest.selection)) return 'selected-strict'
  }
  if (declared === 'selected-strict') return 'selected-strict'
  if (declared !== null && declared !== 'formal') return 'unknown'
  return 'formal'
}

/**
 * Enforces that a baseline manifest is a formal, single-shard, serial acceptance run.
 * Manifests without an acceptance record (historical runner output) remain compatible.
 */
function assessBaselineManifest(manifest: ParsedManifest): VerifyIssue[] {
  const issues: VerifyIssue[] = []
  const add = (message: string, extra: Record<string, unknown> = {}) => {
    issues.push({ code: 'wrong_baseline_mode', message, scope: 'baseline', ...extra })
  }
  const baselineMode = manifest.mode
  if (baselineMode !== 'serial') {
    add(`Baseline manifest mode=${baselineMode ?? 'missing'}; formal equivalence acceptance only accepts a successful serial baseline and rejects concurrency/shard/diagnostic baselines`, { mode: baselineMode })
  }
  if (manifest.shardCount !== 1) {
    add(`Baseline manifest shardCount=${manifest.shardCount}; a serial baseline must be a single shard`, { shardCount: manifest.shardCount })
  }
  const rawAcceptance = manifest.raw.acceptance
  if (rawAcceptance !== undefined && rawAcceptance !== null) {
    if (!isObject(rawAcceptance)) {
      add('Baseline manifest acceptance field is not an object; cannot confirm formal eligibility', { acceptance: rawAcceptance })
    } else {
      const acceptanceMode = text(rawAcceptance.mode)
      const qualification = text(rawAcceptance.qualification)
      const formalEquivalence = rawAcceptance.formalEquivalence
      const qualified = rawAcceptance.qualified
      if (qualification === 'selected-strict') {
        add('Baseline manifest acceptance.qualification=selected-strict (selected runs are strict but non-formal) and cannot serve as a formal equivalence baseline', { acceptance: rawAcceptance })
      } else if (qualification === 'diagnostic') {
        add('Baseline manifest acceptance.qualification=diagnostic and cannot serve as a formal equivalence baseline', { acceptance: rawAcceptance })
      } else if (qualification !== null && qualification !== 'formal') {
        add(`Baseline manifest acceptance.qualification=${qualification} is not a formal run marker`, { acceptance: rawAcceptance })
      }
      if (acceptanceMode === 'diagnostic' || formalEquivalence === false || qualified === false) {
        add('Baseline manifest records a diagnostic or unqualified run (acceptance.mode=diagnostic, formalEquivalence=false, or qualified=false) and cannot serve as a formal equivalence baseline', { acceptance: rawAcceptance })
      } else {
        if (acceptanceMode !== null && acceptanceMode !== 'formal') {
          add(`Baseline manifest acceptance.mode=${acceptanceMode} is not a formal run marker`, { acceptance: rawAcceptance })
        }
        if (formalEquivalence !== undefined && formalEquivalence !== null && formalEquivalence !== true) {
          add(`Baseline manifest acceptance.formalEquivalence=${String(formalEquivalence)} is not a formal run marker`, { acceptance: rawAcceptance })
        }
        if (qualified !== undefined && qualified !== null && qualified !== true) {
          add(`Baseline manifest acceptance.qualified=${String(qualified)} is not a qualified formal run marker`, { acceptance: rawAcceptance })
        }
        if (acceptanceMode !== 'formal' && formalEquivalence !== true && qualified !== true) {
          add('Baseline manifest acceptance is missing formal markers (require acceptance.mode=formal, formalEquivalence=true, or qualified=true)', { acceptance: rawAcceptance })
        }
      }
    }
  }
  if (manifest.selectionPresent) {
    if (manifest.selection === null) {
      issues.push({
        code: 'baseline_selection_invalid',
        message: 'Baseline manifest selection field is malformed or inconsistent; cannot confirm formal baseline eligibility',
        scope: 'baseline',
      })
    } else if (!isSelectionFormalEligible(manifest.selection)) {
      issues.push({
        code: 'baseline_selected',
        message: `Baseline manifest is a selected run (selection.source=${manifest.selection.source}, fullSuite=${String(manifest.selection.fullSuite)}, `
          + `selected ${manifest.selection.counts.selected}/${manifest.selection.counts.discovered} files); selected runs can never serve as a formal equivalence baseline`,
        scope: 'baseline',
        selection: manifest.selection,
      })
    }
  }
  return issues
}

function safeCaseFullName(path: string[]) {
  return path.join(' > ')
}

function inspectReport(
  shard: ShardManifest,
  manifest: ParsedManifest,
  errors: VerifyIssue[],
  warnings: VerifyIssue[],
  scope: 'run' | 'baseline',
): ReportData {
  const data: ReportData = {
    shardIndex: shard.index,
    reportFile: shard.reportFileResolved,
    lines: 0,
    cases: [],
    suites: [],
    fileStarts: [],
    fileCompletes: new Map(),
    fileCompleteList: [],
    fileSummaries: new Map(),
    runStart: null,
    runComplete: null,
    runSummary: null,
    runSummaries: [],
    runCompleteSeen: false,
    extraAfterComplete: false,
    parseErrors: 0,
    maxLine: 0,
  }
  if (shard.reportFileResolved.length === 0) return data
  if (!existsSync(shard.reportFileResolved)) {
    recordIssue(errors, 'report_missing', `Shard ${shard.index} report file missing: ${shard.reportFileResolved}`, { scope, shard: shard.index })
    return data
  }
  let content = ''
  try {
    const info = statSync(shard.reportFileResolved)
    if (!info.isFile()) {
      recordIssue(errors, 'report_missing', `Shard ${shard.index} report path is not a file: ${shard.reportFileResolved}`, { scope, shard: shard.index })
      return data
    }
    content = readFileSync(shard.reportFileResolved, 'utf8')
  } catch (error) {
    recordIssue(errors, 'report_unreadable', `Shard ${shard.index} report unreadable: ${error instanceof Error ? error.message : String(error)}`, { scope, shard: shard.index })
    return data
  }
  const rawLines = content.split(/\r?\n/)
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop()
  if (rawLines.length === 0) {
    recordIssue(errors, 'report_incomplete', `Shard ${shard.index} report is empty`, { scope, shard: shard.index })
    return data
  }

  const structuralTypes = new Set(['run_start', 'case', 'suite', 'file_start', 'file_complete', 'file_summary', 'run_summary', 'run_complete'])
  let lastType: string | null = null
  const seenRunIds = new Set<string>()
  const mismatchedRunIdLines: number[] = []
  let missingRunIdLines = 0
  let missingShardIdLines = 0
  let mismatchedShardIdLines = 0
  let mismatchedShardCountLines = 0

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const line = rawLines[lineIndex]
    const lineNumber = lineIndex + 1
    if (line.trim().length === 0) continue
    data.lines++
    data.maxLine = lineNumber
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch (error) {
      data.parseErrors++
      recordIssue(errors, 'report_invalid_json', `Shard ${shard.index} report line ${lineNumber} is not valid JSON (possibly truncated or corrupt): ${error instanceof Error ? error.message : String(error)}`, {
        scope, shard: shard.index, line: lineNumber, snippet: line.slice(0, 160),
      })
      continue
    }
    if (!isObject(record) || typeof record.type !== 'string' || record.type.length === 0) {
      data.parseErrors++
      recordIssue(errors, 'report_invalid_record', `Shard ${shard.index} report line ${lineNumber} is not an object with a type field`, { scope, shard: shard.index, line: lineNumber })
      continue
    }
    const type = record.type
    if (record.schemaVersion !== undefined && record.schemaVersion !== BROWSER_TEST_REPORT_SCHEMA_VERSION) {
      recordIssue(errors, 'report_schema_unsupported', `Shard ${shard.index} report line ${lineNumber} has unsupported schemaVersion=${String(record.schemaVersion)}`, {
        scope, shard: shard.index, line: lineNumber,
      })
    }
    if (data.runCompleteSeen && type !== 'run_complete') {
      data.extraAfterComplete = true
      recordIssue(errors, 'report_extra_after_complete', `Shard ${shard.index} report has records after run_complete (line ${lineNumber} ${type})`, { scope, shard: shard.index, line: lineNumber, recordType: type })
    }
    if (type === 'run_complete' && data.runCompleteSeen) {
      recordIssue(errors, 'duplicate_run_complete', `Shard ${shard.index} report contains multiple run_complete records (line ${lineNumber})`, { scope, shard: shard.index, line: lineNumber })
    }

    const recordRunId = record.runId
    if (recordRunId === undefined || recordRunId === null || typeof recordRunId !== 'string' || recordRunId.length === 0) {
      if (structuralTypes.has(type)) {
        missingRunIdLines++
      }
    } else if (recordRunId !== manifest.runId) {
      mismatchedRunIdLines.push(lineNumber)
      seenRunIds.add(recordRunId)
    }
    if (structuralTypes.has(type)) {
      if (record.shardId === undefined || record.shardId === null) {
        missingShardIdLines++
      } else if (record.shardId !== shard.index) {
        mismatchedShardIdLines++
      }
      if (record.shardCount === undefined || record.shardCount === null) {
        // handled per-record below as error as well
      } else if (record.shardCount !== manifest.shardCount) {
        mismatchedShardCountLines++
      }
      if (record.shardId === undefined || record.shardId === null) {
        recordIssue(errors, 'record_missing_shard_metadata', `Shard ${shard.index} report line ${lineNumber} is missing shardId`, { scope, shard: shard.index, line: lineNumber, recordType: type })
      } else if (record.shardId !== shard.index) {
        recordIssue(errors, 'report_shard_mismatch', `Shard ${shard.index} report line ${lineNumber} shardId=${String(record.shardId)} does not match manifest`, { scope, shard: shard.index, line: lineNumber })
      }
      if (record.shardCount === undefined || record.shardCount === null) {
        recordIssue(errors, 'record_missing_shard_metadata', `Shard ${shard.index} report line ${lineNumber} is missing shardCount`, { scope, shard: shard.index, line: lineNumber, recordType: type })
      } else if (record.shardCount !== manifest.shardCount) {
        recordIssue(errors, 'report_shard_count_mismatch', `Shard ${shard.index} report line ${lineNumber} shardCount=${String(record.shardCount)} does not match manifest`, { scope, shard: shard.index, line: lineNumber })
      }
    }
    if (type === 'run_start') {
      if (data.runStart !== null) {
        recordIssue(errors, 'duplicate_run_start', `Shard ${shard.index} report contains multiple run_start records (line ${lineNumber})`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const schema = record.schemaVersion
        if (typeof schema === 'number' && schema !== BROWSER_TEST_REPORT_SCHEMA_VERSION) {
          recordIssue(errors, 'report_schema_unsupported', `Shard ${shard.index} report has unsupported schemaVersion=${schema}`, { scope, shard: shard.index, line: lineNumber })
        }
        data.runStart = record
      }
    } else if (type === 'case' || type === 'suite') {
      const kind: 'test' | 'suite' = type === 'suite' ? 'suite' : 'test'
      if (record.kind !== undefined && record.kind !== kind) {
        recordIssue(errors, 'report_record_kind_invalid', `Shard ${shard.index} report line ${lineNumber} has kind inconsistent with type`, { scope, shard: shard.index, line: lineNumber })
      }
      const fileRaw = record.file
      const pathRaw = record.path
      const outcome = classifyRecordOutcome(record.outcome)
      let valid = true
      if (typeof fileRaw !== 'string' || fileRaw.length === 0) valid = false
      if (!Array.isArray(pathRaw) || pathRaw.length === 0 || pathRaw.some(part => typeof part !== 'string' || part.length === 0)) valid = false
      if (outcome === null) valid = false
      const line = record.line === null || record.line === undefined ? null : numberOrNull(record.line)
      const column = record.column === null || record.column === undefined ? null : numberOrNull(record.column)
      if (record.line !== undefined && record.line !== null && line === null) valid = false
      if (record.column !== undefined && record.column !== null && column === null) valid = false
      const occurrence = record.occurrence
      if (typeof occurrence !== 'number' || !Number.isInteger(occurrence) || occurrence < 1) valid = false
      if (!valid) {
        recordIssue(errors, 'report_invalid_case_record', `Shard ${shard.index} report line ${lineNumber} has invalid case record fields`, { scope, shard: shard.index, line: lineNumber, recordType: type })
        continue
      }
      const file = normalizeReportPath(fileRaw as string, manifest.root)
      const path = (pathRaw as string[]).slice()
      const entry: ReportCase = {
        kind,
        file,
        path,
        fullName: typeof record.fullName === 'string' && record.fullName.length > 0 ? record.fullName : safeCaseFullName(path),
        name: typeof record.name === 'string' ? record.name : path[path.length - 1],
        line: line as number | null,
        column: column as number | null,
        occurrence: occurrence as number,
        outcome: outcome as TestOutcome,
        durationMs: numberOrNull(record.durationMs),
        error: isObject(record.error) ? record.error as SerializedError : null,
        unmatchedDeclaration: record.unmatchedDeclaration === true,
        attempt: numberOrNull(record.attempt),
        passedOnAttempt: numberOrNull(record.passedOnAttempt),
      }
      if (entry.attempt !== null && entry.attempt > 1 || entry.passedOnAttempt !== null) {
        recordIssue(errors, 'retry_detected', `Shard ${shard.index} has a retry attempt record; an initial failure must not be overwritten by a successful retry: ${entry.file} :: ${entry.fullName}`, {
          scope, shard: shard.index, file: entry.file, fullName: entry.fullName, attempt: entry.attempt, passedOnAttempt: entry.passedOnAttempt,
        })
      }
      if (entry.unmatchedDeclaration) {
        recordIssue(errors, 'report_attribution_incomplete', `Shard ${shard.index} case cannot be matched to declared hierarchy: ${entry.fullName}`, {
          scope, shard: shard.index, file: entry.file, fullName: entry.fullName,
        })
      }
      if (!shard.files.includes(entry.file)) {
        recordIssue(errors, 'report_extra_file', `Shard ${shard.index} report contains a case for unassigned file ${entry.file}`, {
          scope, shard: shard.index, file: entry.file, line: lineNumber,
        })
      }
      if (kind === 'suite') data.suites.push(entry)
      else data.cases.push(entry)
    } else if (type === 'file_start') {
      const fileRaw = record.file
      if (typeof fileRaw !== 'string' || fileRaw.length === 0) {
        recordIssue(errors, 'report_invalid_file_record', `Shard ${shard.index} report line ${lineNumber} file_start is missing file`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const file = normalizeReportPath(fileRaw, manifest.root)
        if (data.fileStarts.includes(file)) {
          recordIssue(errors, 'duplicate_file_start', `Shard ${shard.index} report has duplicate file_start: ${file}`, { scope, shard: shard.index, file, line: lineNumber })
        }
        data.fileStarts.push(file)
      }
    } else if (type === 'file_complete') {
      const fileRaw = record.file
      const outcome = classifyRecordOutcome(record.outcome)
      if (typeof fileRaw !== 'string' || fileRaw.length === 0 || outcome === null || typeof record.passed !== 'boolean') {
        recordIssue(errors, 'report_invalid_file_record', `Shard ${shard.index} report line ${lineNumber} has invalid file_complete fields`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const file = normalizeReportPath(fileRaw, manifest.root)
        if (data.fileCompletes.has(file)) {
          recordIssue(errors, 'duplicate_file_complete', `Shard ${shard.index} report has duplicate file_complete: ${file}`, { scope, shard: shard.index, file })
        } else {
          const entry: FileCompleteRecord = {
            file,
            outcome,
            passed: record.passed === true,
            exitCode: numberOrNull(record.exitCode),
            signal: typeof record.signal === 'string' && record.signal.length > 0 ? record.signal : null,
            error: isObject(record.error) ? record.error as SerializedError : null,
            durationMs: numberOrNull(record.durationMs),
          }
          data.fileCompletes.set(file, entry)
          data.fileCompleteList.push(entry)
        }
      }
    } else if (type === 'file_summary') {
      const fileRaw = record.file
      if (typeof fileRaw !== 'string' || fileRaw.length === 0 || !isObject(record.counts) || typeof record.success !== 'boolean') {
        recordIssue(errors, 'report_invalid_file_record', `Shard ${shard.index} report line ${lineNumber} has invalid file_summary fields`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const file = normalizeReportPath(fileRaw, manifest.root)
        if (data.fileSummaries.has(file)) {
          recordIssue(errors, 'duplicate_file_summary', `Shard ${shard.index} report has duplicate file_summary: ${file}`, { scope, shard: shard.index, file })
        } else {
          const counts: Record<string, number> = {}
          const allowedCountKeys = new Set(['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo', 'suites', 'topLevel'])
          for (const [key, value] of Object.entries(record.counts as JsonObject)) {
            if (!allowedCountKeys.has(key)) {
              recordIssue(errors, 'report_counts_mismatch', `Shard ${shard.index} file ${file} file_summary.counts contains unexpected field ${key}`, {
                scope, shard: shard.index, file, field: key, summaryValue: value,
              })
              continue
            }
            if (typeof value !== 'number' || !Number.isFinite(value)) {
              recordIssue(errors, 'report_counts_mismatch', `Shard ${shard.index} file ${file} file_summary.counts.${key} is not a valid number`, {
                scope, shard: shard.index, file, field: key, summaryValue: value,
              })
              continue
            }
            counts[key] = value
          }
          data.fileSummaries.set(file, {
            file,
            success: record.success === true,
            counts,
            durationMs: numberOrNull(record.durationMs),
          })
        }
      }
    } else if (type === 'run_summary') {
      data.runSummary = record
      data.runSummaries.push(record)
    } else if (type === 'run_complete') {
      data.runCompleteSeen = true
      data.runComplete = record
      if (record.complete !== true) {
        recordIssue(errors, 'report_incomplete', `Shard ${shard.index} report run_complete is not marked complete=true`, { scope, shard: shard.index, line: lineNumber })
      }
      if (record.success === undefined || record.success === null) {
        recordIssue(errors, 'run_complete_missing_success', `Shard ${shard.index} report run_complete is missing the success marker`, { scope, shard: shard.index, line: lineNumber })
      } else if (typeof record.success !== 'boolean') {
        recordIssue(errors, 'run_complete_invalid_success', `Shard ${shard.index} report run_complete.success is not a boolean: ${String(record.success)}`, { scope, shard: shard.index, line: lineNumber })
      } else if (record.success === false) {
        recordIssue(errors, 'run_complete_failed', `Shard ${shard.index} report run_complete declares success=false (run declares failure)`, { scope, shard: shard.index, line: lineNumber })
      }
      if (record.truncated === true) {
        recordIssue(errors, 'report_truncated', `Shard ${shard.index} report is marked as truncated`, { scope, shard: shard.index, line: lineNumber })
      }
      if (Array.isArray(record.warnings)) {
        for (const warning of record.warnings) {
          const code = isObject(warning) && typeof warning.code === 'string' ? warning.code : ''
          if (code === 'unmatched_complete' || code === 'unmatched_dequeue') {
            recordIssue(errors, 'report_attribution_incomplete', `Shard ${shard.index} run_complete.warnings contains an unmatched declaration record: ${code}`, { scope, shard: shard.index, line: lineNumber })
          }
        }
      }
    } else if (type === 'reporter_error') {
      recordIssue(errors, 'reporter_error', `Shard ${shard.index} reporter recorded an error: ${String(record.error && isObject(record.error) ? record.error.message : record.error)}`, { scope, shard: shard.index, line: lineNumber })
    } else if (type === 'interrupted') {
      recordIssue(errors, 'test_interrupted', `Shard ${shard.index} report records a test interruption`, { scope, shard: shard.index, line: lineNumber })
    } else if (type === 'log' || type === 'diagnostic') {
      // Raw logs and diagnostics are preserved without affecting structural checks.
    } else {
      warnings.push({ code: 'report_unknown_record', message: `Shard ${shard.index} report contains unknown record type ${type} (line ${lineNumber})`, scope, shard: shard.index, line: lineNumber })
    }
    lastType = type
  }

  if (missingRunIdLines > 0) {
    recordIssue(errors, 'record_missing_run_id', `Shard ${shard.index} report has ${missingRunIdLines} structural records missing runId`, { scope, shard: shard.index })
  }
  if (mismatchedRunIdLines.length > 0) {
    recordIssue(errors, 'stale_report', `Shard ${shard.index} report mixes in records from another run (runId=${[...seenRunIds].join(',')}, expected ${manifest.runId}, first line ${mismatchedRunIdLines[0]})`, {
      scope, shard: shard.index, line: mismatchedRunIdLines[0], foundRunIds: [...seenRunIds], expectedRunId: manifest.runId,
    })
  }
  if (!data.runStart) {
    recordIssue(errors, 'report_missing_run_start', `Shard ${shard.index} report is missing run_start`, { scope, shard: shard.index })
  } else {
    const expectedDigest = manifest.identity.productDigest
    const rawDigest = data.runStart.productDigest
    const actualDigest = typeof rawDigest === 'string' ? rawDigest.trim() : ''
    if (!expectedDigest) {
      recordIssue(errors, 'environment_missing_field', `manifest environment is missing productDigest; cannot verify run_start.productDigest`, { scope, shard: shard.index, field: 'productDigest' })
    }
    if (!actualDigest) {
      recordIssue(errors, 'report_product_digest_missing', `Shard ${shard.index} report run_start is missing productDigest`, { scope, shard: shard.index })
    } else if (expectedDigest && actualDigest !== expectedDigest) {
      recordIssue(errors, 'product_digest_mismatch', `Shard ${shard.index} run_start.productDigest=${actualDigest} does not match manifest productDigest=${expectedDigest}`, {
        scope, shard: shard.index, expected: expectedDigest, actual: actualDigest,
      })
    }
    const startRoot = text(data.runStart.root)
    if (startRoot === null) {
      recordIssue(errors, 'report_root_missing', `Shard ${shard.index} report run_start is missing root`, { scope, shard: shard.index })
    } else if (!sameCanonicalPath(startRoot, manifest.root)) {
      recordIssue(errors, 'report_root_mismatch', `Shard ${shard.index} run_start.root=${startRoot} does not match manifest root=${manifest.root}`, {
        scope, shard: shard.index, expected: manifest.root, actual: startRoot,
      })
    }
    for (const field of ['node', 'platform', 'arch'] as const) {
      const expectedValue = manifest.identity[field]
      const rawValue = data.runStart[field]
      const actualValue = typeof rawValue === 'string' && rawValue.trim().length > 0 ? rawValue.trim() : null
      if (!expectedValue) {
        recordIssue(errors, 'environment_missing_field', `manifest environment is missing ${field}; cannot verify run_start.${field}`, { scope, shard: shard.index, field })
      } else if (actualValue === null) {
        recordIssue(errors, 'report_environment_missing', `Shard ${shard.index} report run_start is missing ${field}`, { scope, shard: shard.index, field })
      } else if (actualValue !== expectedValue) {
        recordIssue(errors, 'report_environment_mismatch', `Shard ${shard.index} run_start.${field}=${actualValue} does not match manifest ${field}=${expectedValue}`, {
          scope, shard: shard.index, field, expected: expectedValue, actual: actualValue,
        })
      }
    }
  }
  for (const summary of data.runSummaries) {
    if (typeof summary.success !== 'boolean') {
      recordIssue(errors, 'run_summary_invalid', `Shard ${shard.index} run_summary is missing a boolean success marker`, { scope, shard: shard.index })
    } else if (summary.success === false) {
      recordIssue(errors, 'run_summary_failed', `Shard ${shard.index} run_summary declares success=false`, { scope, shard: shard.index })
    }
    if (!isObject(summary.counts)) {
      recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} run_summary is missing counts`, { scope, shard: shard.index })
      continue
    }
    const derived = deriveFileCounts(data.cases)
    const expectedCounts: Array<[string, number]> = [
      ['tests', data.cases.length],
      ['passed', derived.passed],
      ['failed', derived.failed],
      ['skipped', derived.skipped],
      ['todo', derived.todo],
      ['cancelled', derived.cancelled + derived.timedOut],
      ['suites', data.suites.length],
    ]
    for (const [key, expectedValue] of expectedCounts) {
      const reported = summary.counts[key]
      if (typeof reported !== 'number' || !Number.isFinite(reported)) {
        recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} run_summary.counts is missing a valid number for ${key}`, {
          scope, shard: shard.index, field: key, reportedValue: reported, derivedValue: expectedValue,
        })
      } else if (reported !== expectedValue) {
        recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} run_summary.counts.${key}=${reported} does not match recorded report count ${expectedValue}`, {
          scope, shard: shard.index, field: key, reportedValue: reported, derivedValue: expectedValue,
        })
      }
    }
  }
  const runSummaryDerived = deriveFileCounts(data.cases)
  const runSummaryExpected: Array<[string, number]> = [
    ['tests', data.cases.length],
    ['passed', runSummaryDerived.passed],
    ['failed', runSummaryDerived.failed],
    ['skipped', runSummaryDerived.skipped],
    ['todo', runSummaryDerived.todo],
    ['cancelled', runSummaryDerived.cancelled + runSummaryDerived.timedOut],
    ['suites', data.suites.length],
  ]
  const summaryCountKeys = ['tests', 'passed', 'failed', 'skipped', 'todo', 'suites', 'cancelled'] as const
  if (data.runSummaries.length === 0) {
    recordIssue(errors, 'report_missing_run_summary', `Shard ${shard.index} report is missing run_summary`, { scope, shard: shard.index })
  }
  if (data.runComplete) {
    const completeSummary = data.runComplete.runSummary
    if (!isObject(completeSummary)) {
      recordIssue(errors, 'run_complete_missing_run_summary', `Shard ${shard.index} report run_complete is missing runSummary`, { scope, shard: shard.index })
    } else {
      if (typeof completeSummary.success !== 'boolean') {
        recordIssue(errors, 'run_summary_invalid', `Shard ${shard.index} run_complete.runSummary is missing a boolean success marker`, { scope, shard: shard.index })
      } else {
        if (completeSummary.success === false) {
          recordIssue(errors, 'run_summary_failed', `Shard ${shard.index} run_complete.runSummary declares success=false`, { scope, shard: shard.index })
        }
        if (typeof data.runComplete.success === 'boolean' && data.runComplete.success !== completeSummary.success) {
          recordIssue(errors, 'run_summary_run_complete_mismatch', `Shard ${shard.index} run_complete.success=${String(data.runComplete.success)} does not match runSummary.success=${String(completeSummary.success)}`, {
            scope, shard: shard.index,
          })
        }
      }
      if (!isObject(completeSummary.counts)) {
        recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} run_complete.runSummary is missing counts`, { scope, shard: shard.index })
      } else {
        for (const [key, expected] of runSummaryExpected) {
          const reported = completeSummary.counts[key]
          if (typeof reported !== 'number' || !Number.isFinite(reported)) {
            recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} run_complete.runSummary.counts is missing a valid number for ${key}`, {
              scope, shard: shard.index, field: key, reportedValue: reported, derivedValue: expected,
            })
          } else if (reported !== expected) {
            recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} run_complete.runSummary.counts.${key}=${reported} does not match recorded report count ${expected}`, {
              scope, shard: shard.index, field: key, reportedValue: reported, derivedValue: expected,
            })
          }
        }
        const completeCounts = data.runComplete.counts
        if (isObject(completeCounts)) {
          const crossChecks: Array<[string, unknown]> = [
            ['tests', completeCounts.cases],
            ['passed', completeCounts.passed],
            ['failed', completeCounts.failed],
            ['skipped', completeCounts.skipped],
            ['todo', completeCounts.todo],
            ['suites', completeCounts.suites],
          ]
          if (typeof completeCounts.cancelled === 'number' && typeof completeCounts.timedOut === 'number') {
            crossChecks.push(['cancelled', completeCounts.cancelled + completeCounts.timedOut])
          }
          for (const [key, completeValue] of crossChecks) {
            const summaryValue = completeSummary.counts[key]
            if (typeof completeValue === 'number' && typeof summaryValue === 'number' && completeValue !== summaryValue) {
              recordIssue(errors, 'run_summary_counts_mismatch', `Shard ${shard.index} runSummary.counts.${key}=${summaryValue} does not match run_complete.counts value ${completeValue}`, {
                scope, shard: shard.index, field: key, summaryValue, completeValue,
              })
            }
          }
        }
        for (const summary of data.runSummaries) {
          if (typeof summary.success === 'boolean' && typeof completeSummary.success === 'boolean' && summary.success !== completeSummary.success) {
            recordIssue(errors, 'run_summary_run_complete_mismatch', `Shard ${shard.index} standalone run_summary.success=${String(summary.success)} does not match run_complete.runSummary.success=${String(completeSummary.success)}`, {
              scope, shard: shard.index,
            })
          }
          if (!isObject(summary.counts)) continue
          for (const key of summaryCountKeys) {
            const independent = summary.counts[key]
            const embedded = completeSummary.counts[key]
            if (typeof independent === 'number' && typeof embedded === 'number' && independent !== embedded) {
              recordIssue(errors, 'run_summary_run_complete_mismatch', `Shard ${shard.index} standalone run_summary.counts.${key}=${independent} does not match run_complete.runSummary.counts.${key}=${embedded}`, {
                scope, shard: shard.index, field: key, independent, embedded,
              })
            }
          }
        }
      }
    }
  }
  if (!data.runCompleteSeen) {
    recordIssue(errors, 'report_incomplete', `Shard ${shard.index} report is missing run_complete (incomplete or truncated)`, { scope, shard: shard.index })
  } else if (lastType !== 'run_complete') {
    recordIssue(errors, 'report_extra_after_complete', `Shard ${shard.index} report last line is not run_complete (actual: ${String(lastType)})`, { scope, shard: shard.index })
  }
  return data
}

function deriveFileCounts(records: ReportCase[]) {
  const counts = { cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0, suites: 0 }
  for (const record of records) {
    if (record.kind === 'suite') { counts.suites++; continue }
    counts.cases++
    if (record.outcome === 'pass') counts.passed++
    else if (record.outcome === 'fail') counts.failed++
    else if (record.outcome === 'skip') counts.skipped++
    else if (record.outcome === 'todo') counts.todo++
    else if (record.outcome === 'cancelled') counts.cancelled++
    else if (record.outcome === 'timeout') counts.timedOut++
  }
  return counts
}

function caseIdentityKey(record: Pick<ReportCase, 'file' | 'path' | 'line' | 'column' | 'occurrence'>): string {
  return JSON.stringify([record.file, record.path, record.line, record.column, record.occurrence])
}

function inspectRun(dir: string, scope: 'run' | 'baseline', hasBaseline = false): { inspection: RunInspection; fatal: boolean } {
  const errors: VerifyIssue[] = []
  const warnings: VerifyIssue[] = []
  const { manifest, errors: manifestErrors, warnings: manifestWarnings } = loadManifest(dir, scope)
  errors.push(...manifestErrors)
  warnings.push(...manifestWarnings)
  const inspection: RunInspection = {
    dir,
    manifest,
    errors,
    warnings,
    cases: new Map(),
    suites: new Map(),
    fileCompletes: new Map(),
    fileSummaries: new Map(),
    counts: emptyReportCounts(),
    hasFailures: false,
    hasNonPass: false,
    shardSummaries: [],
  }
  if (!manifest) return { inspection, fatal: true }

  const push = (issue: VerifyIssue) => errors.push({ scope, ...issue })
  // Baseline runs are always evaluated strictly; runs that are diagnostic or
  // otherwise ineligible for formal acceptance keep skip/todo as warnings.
  const runFormalEligible = scope === 'run' ? assessRunFormality(manifest).formal : true
  const acceptanceRecord = isObject(manifest.raw.acceptance) ? manifest.raw.acceptance : null
  const diagnosticAcceptance = acceptanceRecord !== null
    && (text(acceptanceRecord.mode) === 'diagnostic' || text(acceptanceRecord.qualification) === 'diagnostic')
  // Selected non-diagnostic runs are strict: every selected case/file must pass.
  // Diagnostic runs keep their existing preserved skip/todo warning semantics.
  const selectedRun = scope === 'run' && manifest.selectionPresent && !isSelectionFormalEligible(manifest.selection)
  const selectedPrefix = selectedRun ? 'Selected run ' : 'Formal run '
  const strictSelected = selectedRun && !diagnosticAcceptance
  const strictNonPass = scope === 'baseline' ? true : strictSelected ? true : hasBaseline && runFormalEligible
  const warn = (issue: VerifyIssue) => warnings.push({ scope, ...issue })
  const SUCCESS_STATUS = /^(?:pass|passed|ok|success|succeeded|complete|completed|done|finished)$/
  const FAILURE_STATUS = /(?:fail|crash|error|timeout|timed[- ]?out|timedout|cancel|abort|interrupt|incomplete|running|pending|queued|stopped)/

  // Manifest-level status, completion, exit code, verification and cleanup checks.
  if (manifest.complete === undefined) {
    push({ code: 'manifest_incomplete', message: 'manifest is missing the complete marker' })
  } else if (manifest.complete !== true) {
    push({ code: 'manifest_incomplete', message: 'manifest marks complete=false; the run has not finished' })
  }
  if (manifest.exitCode === null) {
    // missing/invalid exitCode already recorded during manifest parsing
  } else if (manifest.exitCode !== 0) {
    push({ code: 'manifest_nonzero_exit', message: `manifest top-level process exit code is ${manifest.exitCode}`, exitCode: manifest.exitCode })
  }
  if (manifest.status === null) {
    push({ code: 'manifest_missing_status', message: 'manifest is missing status' })
  } else {
    const status = manifest.status.toLowerCase()
    if (FAILURE_STATUS.test(status)) {
      push({ code: 'manifest_status_failed', message: `manifest status indicates failure: ${manifest.status}` })
    } else if (!SUCCESS_STATUS.test(status)) {
      push({ code: 'manifest_status_unknown', message: `manifest status is not recognized: ${manifest.status}` })
    }
  }
  if (manifest.raw.interruptedBy !== undefined && manifest.raw.interruptedBy !== null && text(manifest.raw.interruptedBy) !== null) {
    push({ code: 'manifest_interrupted', message: `manifest records the run as interrupted: ${String(manifest.raw.interruptedBy)}` })
  }
  if (manifest.raw.errors !== undefined) {
    if (!Array.isArray(manifest.raw.errors)) {
      push({ code: 'manifest_invalid_errors', message: 'manifest errors field is not an array' })
    } else if (manifest.raw.errors.length > 0) {
      push({
        code: 'manifest_errors',
        message: `manifest errors is not empty: ${manifest.raw.errors.slice(0, 3).map(item => String(item)).join('; ')}`,
        errors: manifest.raw.errors.slice(0, 10),
      })
    }
  }
  if (manifest.verify !== null) {
    const verify = manifest.verify
    if (verify.ran === false && verify.skipped !== true) {
      push({ code: 'manifest_verify_failed', message: 'manifest verify did not run and is not marked as skipped for diagnostics' })
    }
    if (verify.passed === false) {
      push({ code: 'manifest_verify_failed', message: 'manifest verify.passed=false; independent verification failed' })
    } else if (verify.ran === true && verify.skipped !== true && verify.passed !== true) {
      push({ code: 'manifest_verify_failed', message: 'manifest verify is not marked passed=true' })
    }
    if (typeof verify.exitCode === 'number' && verify.exitCode !== 0) {
      push({ code: 'manifest_verify_exit_nonzero', message: `manifest verify process exit code is ${verify.exitCode}`, exitCode: verify.exitCode })
    }
    if (text(verify.error) !== null && verify.passed !== true) {
      push({ code: 'manifest_verify_failed', message: `manifest verify recorded error: ${String(verify.error)}` })
    }
  }
  if (manifest.complete === true && (manifest.raw.cleanup === undefined || manifest.raw.cleanup === null)) {
    push({ code: 'cleanup_missing', message: 'manifest is missing cleanup status' })
  }
  if (manifest.complete === true && !Array.isArray(manifest.raw.cleanups)) {
    push({ code: 'cleanup_missing', message: 'manifest is missing the cleanups record array' })
  }
  let cleanupReported = false
  if (isCleanupFailure(manifest.cleanup)) {
    cleanupReported = true
    push({ code: 'cleanup_failed', message: 'manifest records cleanup failure', detail: manifest.cleanup })
  }
  if (!cleanupReported && Array.isArray(manifest.raw.cleanups)) {
    for (const record of manifest.raw.cleanups) {
      if (!isObject(record)) continue
      if (record.blocking === false) continue
      if (record.ok !== true) {
        cleanupReported = true
        push({ code: 'cleanup_failed', message: `manifest cleanup item failed: ${String(record.name ?? 'unknown')}${record.detail ? ` (${String(record.detail)})` : ''}`, detail: record })
      }
    }
  }

  // Shard counts, indices, files and per-shard metadata.
  const seenShardIndexes = new Map<number, ShardManifest>()
  for (const shard of manifest.shards) {
    if (seenShardIndexes.has(shard.index)) {
      push({ code: 'duplicate_shard_index', message: `manifest shard index is duplicated: ${shard.index}`, shard: shard.index })
    } else {
      seenShardIndexes.set(shard.index, shard)
    }
    if (shard.files.length === 0) {
      push({ code: 'shard_without_files', message: `Shard ${shard.index} has no assigned files`, shard: shard.index })
    }
    if (shard.total !== null && manifest.shardCount > 0 && shard.total !== manifest.shardCount) {
      push({ code: 'shard_total_mismatch', message: `Shard ${shard.index} total=${shard.total} does not match manifest shardCount=${manifest.shardCount}`, shard: shard.index })
    }
    if (shard.exitCode === null) {
      // shard_exit_code_missing already recorded during manifest parsing
    } else if (shard.exitCode !== 0) {
      push({ code: 'shard_nonzero_exit', message: `Shard ${shard.index} child process exit code is ${shard.exitCode}`, shard: shard.index, exitCode: shard.exitCode })
    }
    if (shard.signal !== null) {
      push({ code: 'shard_signalled', message: `Shard ${shard.index} child process was terminated by signal: ${shard.signal}`, shard: shard.index, signal: shard.signal })
    }
    if (shard.status === null) {
      push({ code: 'shard_missing_status', message: `Shard ${shard.index} is missing status`, shard: shard.index })
    } else {
      const status = shard.status.toLowerCase()
      if (FAILURE_STATUS.test(status)) {
        push({ code: 'shard_status_failed', message: `Shard ${shard.index} status indicates failure: ${shard.status}`, shard: shard.index })
      } else if (!SUCCESS_STATUS.test(status)) {
        push({ code: 'shard_status_unknown', message: `Shard ${shard.index} status is not recognized: ${shard.status}`, shard: shard.index })
      }
    }
    if (manifest.complete === true && shard.cleanupOk === undefined && (shard.cleanup === undefined || shard.cleanup === null)) {
      push({ code: 'cleanup_missing', message: `Shard ${shard.index} is missing cleanup status`, shard: shard.index })
    }
    if (shard.cleanupOk === false || isCleanupFailure(shard.cleanup)) {
      push({ code: 'cleanup_failed', message: `Shard ${shard.index} records cleanup failure`, shard: shard.index, detail: shard.cleanup ?? shard.cleanupOk })
    }
  }
  if (manifest.shardCount > 0) {
    // Accept both 0-based indexes (0..N-1) and 1-based indexes (1..N) so long as the
    // set is contiguous with exactly shardCount unique entries.
    const indexes = [...seenShardIndexes.keys()].sort((left, right) => left - right)
    const base = indexes.includes(0) ? 0 : 1
    const expected = new Set<number>()
    for (let offset = 0; offset < manifest.shardCount; offset++) expected.add(base + offset)
    for (const index of expected) {
      if (!seenShardIndexes.has(index)) {
        push({ code: 'missing_shard', message: `Missing shard ${index}/${manifest.shardCount} (registered indexes: ${indexes.join(', ') || 'none'})`, shard: index })
      }
    }
    for (const index of indexes) {
      if (!expected.has(index)) {
        push({ code: 'extra_shard', message: `Shard index ${index} is outside the contiguous range for shardCount=${manifest.shardCount}`, shard: index })
      }
    }
  }

  // File assignment coverage.
  const assignedFiles = new Map<string, number>()
  for (const shard of manifest.shards) {
    for (const file of shard.files) {
      const owner = assignedFiles.get(file)
      if (owner !== undefined) {
        push({ code: 'duplicate_file_assignment', message: `File assigned to multiple shards: ${file} (shards ${owner} and ${shard.index})`, file, shards: [owner, shard.index] })
      } else {
        assignedFiles.set(file, shard.index)
      }
    }
  }
  for (const file of manifest.fileSet) {
    if (!assignedFiles.has(file)) {
      push({ code: 'missing_file', message: `manifest file is not executed by any shard: ${file}`, file })
    }
  }
  for (const file of assignedFiles.keys()) {
    if (!manifest.fileSet.has(file)) {
      push({ code: 'extra_file', message: `Shard contains a file not registered in manifest: ${file}`, file })
    }
  }
  const seenReportFiles = new Map<string, number>()
  for (const shard of manifest.shards) {
    if (shard.reportFileResolved.length === 0) continue
    const owner = seenReportFiles.get(shard.reportFileResolved)
    if (owner !== undefined) {
      push({ code: 'duplicate_report_file', message: `Multiple shards reference the same report file: ${shard.reportFileResolved}`, shards: [owner, shard.index] })
    } else {
      seenReportFiles.set(shard.reportFileResolved, shard.index)
    }
  }

  // Inspect every shard report.
  const allCases: ReportCase[] = []
  const allSuites: ReportCase[] = []
  for (const shard of manifest.shards) {
    const report = inspectReport(shard, manifest, errors, warnings, scope)
    for (const record of report.fileStarts) {
      if (!shard.files.includes(record)) {
        push({ code: 'report_extra_file', message: `Shard ${shard.index} report file_start contains unassigned file ${record}`, shard: shard.index, file: record })
      }
    }
    const starts = new Set(report.fileStarts)
    const completes = new Set(report.fileCompletes.keys())
    for (const file of shard.files) {
      if (!starts.has(file)) {
        push({ code: 'file_events_missing', message: `Shard ${shard.index} report is missing file start event: ${file}`, shard: shard.index, file })
      }
      if (!completes.has(file)) {
        push({ code: 'file_events_missing', message: `Shard ${shard.index} report is missing file completion event (file did not finish): ${file}`, shard: shard.index, file })
      }
    }
    for (const file of completes) {
      if (!shard.files.includes(file)) {
        push({ code: 'report_extra_file', message: `Shard ${shard.index} report contains a completion event for unassigned file: ${file}`, shard: shard.index, file })
      }
      const info = report.fileCompletes.get(file)!
      if (info.outcome === 'fail' || info.outcome === 'timeout' || info.outcome === 'cancelled') {
        inspection.hasFailures = true
      }
    }
    for (const file of report.fileSummaries.keys()) {
      if (!shard.files.includes(file)) {
        push({ code: 'report_extra_file', message: `Shard ${shard.index} report contains a summary for unassigned file: ${file}`, shard: shard.index, file })
      }
    }
    // Also verify any cases/suites reference files assigned to this shard.
    for (const record of [...report.cases, ...report.suites]) {
      if (!shard.files.includes(record.file)) {
        // report_extra_file already emitted per record inside inspectReport.
      }
    }

    // Per-file summary count consistency.
    const recordsByFile = new Map<string, ReportCase[]>()
    for (const record of [...report.cases, ...report.suites]) {
      const list = recordsByFile.get(record.file) ?? []
      list.push(record)
      recordsByFile.set(record.file, list)
    }
    for (const [file, summary] of report.fileSummaries) {
      const records = recordsByFile.get(file) ?? []
      const derived = deriveFileCounts(records)
      const checks: Array<[string, number]> = [
        ['tests', derived.cases],
        ['passed', derived.passed],
        ['failed', derived.failed],
        ['skipped', derived.skipped],
        ['todo', derived.todo],
        ['cancelled', derived.cancelled + derived.timedOut],
        ['suites', derived.suites],
      ]
      for (const [key, expected] of checks) {
        if (summary.counts[key] === undefined) {
          push({
            code: 'report_counts_mismatch',
            message: `Shard ${shard.index} file ${file} summary is missing field ${key}`,
            shard: shard.index, file, field: key, derivedValue: expected,
          })
          continue
        }
        if (summary.counts[key] !== expected) {
          push({
            code: 'report_counts_mismatch',
            message: `Shard ${shard.index} file ${file} summary ${key}=${summary.counts[key]} does not match recorded case count ${expected}`,
            shard: shard.index, file, field: key, summaryValue: summary.counts[key], derivedValue: expected,
          })
        }
      }
      const completeForFile = report.fileCompletes.get(file)
      if (completeForFile) {
        const expectedSuccess = completeForFile.outcome === 'pass'
        if (summary.success !== expectedSuccess) {
          push({
            code: 'file_outcome_inconsistent',
            message: `Shard ${shard.index} file ${file} file_summary.success=${summary.success} does not match file outcome outcome=${completeForFile.outcome}`,
            shard: shard.index, file, summarySuccess: summary.success, outcome: completeForFile.outcome,
          })
        }
      }
      if (summary.success === false && completeForFile && completeForFile.outcome === 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `Shard ${shard.index} file ${file} file_summary.success=false but the file outcome passed`, shard: shard.index, file })
      }
    }
    // File complete consistency per file.
    for (const [file, complete] of report.fileCompletes) {
      const fileCases = (recordsByFile.get(file) ?? []).filter(record => record.kind === 'test')
      const failing = fileCases.filter(record => record.outcome === 'fail' || record.outcome === 'timeout' || record.outcome === 'cancelled')
      if (failing.length > 0 && complete.outcome === 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `Shard ${shard.index} file ${file} has failed cases but file_complete marks it passed`, shard: shard.index, file })
      }
      if (complete.passed && complete.outcome !== 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `Shard ${shard.index} file ${file} passed=true contradicts outcome=${complete.outcome}`, shard: shard.index, file })
      }
      if (!complete.passed && complete.outcome === 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `Shard ${shard.index} file ${file} passed=false contradicts outcome=pass`, shard: shard.index, file })
      }
      if (complete.outcome === 'fail' || complete.outcome === 'timeout' || complete.outcome === 'cancelled') {
        // A file can fail without individual failing cases (e.g. import error or hook).
        if (failing.length === 0) inspection.hasFailures = true
        inspection.hasNonPass = true
        push({ code: 'file_failed', message: `Shard ${shard.index} file ${file} failed (outcome=${complete.outcome})`, shard: shard.index, file, outcome: complete.outcome, error: complete.error ?? undefined })
      } else if (complete.outcome === 'skip' || complete.outcome === 'todo') {
        inspection.hasNonPass = true
        const code = complete.outcome === 'skip' ? 'file_skipped' : 'file_todo'
        const message = `Shard ${shard.index} file ${file} outcome is ${complete.outcome}`
        if (strictNonPass) push({ code, message, shard: shard.index, file, outcome: complete.outcome })
        else warn({ code, message, shard: shard.index, file, outcome: complete.outcome })
      }
      if (complete.signal !== null) {
        push({ code: 'file_signalled', message: `Shard ${shard.index} file ${file} child process was terminated by signal: ${complete.signal}`, shard: shard.index, file, signal: complete.signal })
      }
      if (complete.exitCode !== null && complete.exitCode !== 0) {
        push({ code: 'file_nonzero_exit', message: `Shard ${shard.index} file ${file} exited with code ${complete.exitCode}`, shard: shard.index, file, exitCode: complete.exitCode })
      }
      // Every completed file must carry its file_summary from the runner.
      if (!report.fileSummaries.has(file)) {
        push({ code: 'file_events_missing', message: `Shard ${shard.index} file completion is missing file_summary: ${file}`, shard: shard.index, file })
      }
    }

    // run_complete internal consistency.
    if (report.runComplete) {
      const complete = report.runComplete
      const fileCasesAll = report.cases
      const derived = {
        files: report.fileCompletes.size,
        suites: report.suites.length,
        cases: fileCasesAll.length,
        passed: fileCasesAll.filter(record => record.outcome === 'pass').length,
        failed: fileCasesAll.filter(record => record.outcome === 'fail').length,
        skipped: fileCasesAll.filter(record => record.outcome === 'skip').length,
        todo: fileCasesAll.filter(record => record.outcome === 'todo').length,
        cancelled: fileCasesAll.filter(record => record.outcome === 'cancelled').length,
        timedOut: fileCasesAll.filter(record => record.outcome === 'timeout').length,
      }
      const counts = complete.counts
      if (!isObject(counts)) {
        push({ code: 'report_counts_mismatch', message: `Shard ${shard.index} run_complete is missing counts`, shard: shard.index })
      } else {
        for (const [key, expected] of Object.entries(derived)) {
          const value = counts[key]
          if (value === undefined) {
            push({ code: 'report_counts_mismatch', message: `Shard ${shard.index} run_complete.counts is missing ${key}`, shard: shard.index, field: key })
            continue
          }
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            push({ code: 'report_counts_mismatch', message: `Shard ${shard.index} run_complete.counts.${key} is not a valid number`, shard: shard.index, field: key, reportedValue: value, derivedValue: expected })
            continue
          }
          if (value !== expected) {
            push({ code: 'report_counts_mismatch', message: `Shard ${shard.index} run_complete.counts.${key}=${String(value)} does not match recorded report count ${expected}`, shard: shard.index, field: key, reportedValue: value, derivedValue: expected })
          }
        }
      }
      if (complete.success === true && (derived.failed > 0 || derived.cancelled > 0 || derived.timedOut > 0 || [...report.fileCompletes.values()].some(entry => entry.outcome === 'fail' || entry.outcome === 'timeout' || entry.outcome === 'cancelled'))) {
        push({ code: 'run_success_inconsistent', message: `Shard ${shard.index} run_complete.success=true but there are failures, cancellations, or timeouts`, shard: shard.index })
      }
      if (!Array.isArray(complete.files)) {
        push({ code: 'run_complete_missing_files', message: `Shard ${shard.index} run_complete is missing the files array`, shard: shard.index })
      } else if (complete.files.length === 0) {
        push({ code: 'run_complete_missing_files', message: `Shard ${shard.index} run_complete.files is empty`, shard: shard.index })
      } else {
        const invalidEntries = complete.files.filter((value: unknown) => typeof value !== 'string' || value.length === 0)
        if (invalidEntries.length > 0) {
          push({ code: 'report_invalid_file_record', message: `Shard ${shard.index} run_complete.files contains non-string entries`, shard: shard.index })
        }
        const normalizedFiles = complete.files
          .filter((value: unknown): value is string => typeof value === 'string' && value.length > 0)
          .map(file => normalizeReportPath(file, manifest.root))
        const completedSet = new Set(normalizedFiles)
        if (completedSet.size !== normalizedFiles.length) {
          push({ code: 'duplicate_run_complete_file', message: `Shard ${shard.index} run_complete.files contains duplicate files`, shard: shard.index })
        }
        for (const file of shard.files) {
          if (!completedSet.has(file)) {
            push({ code: 'file_events_missing', message: `Shard ${shard.index} run_complete.files is missing file: ${file}`, shard: shard.index, file })
          }
        }
        for (const file of completedSet) {
          if (!shard.files.includes(file)) {
            push({ code: 'report_extra_file', message: `Shard ${shard.index} run_complete.files contains unassigned file: ${file}`, shard: shard.index, file })
          }
        }
        for (const file of report.fileCompletes.keys()) {
          if (!completedSet.has(file)) {
            push({ code: 'file_events_missing', message: `Shard ${shard.index} run_complete.files is missing actually completed file: ${file}`, shard: shard.index, file })
          }
        }
        for (const file of completedSet) {
          if (!report.fileCompletes.has(file)) {
            push({ code: 'report_extra_file', message: `Shard ${shard.index} run_complete.files declares file without file_complete: ${file}`, shard: shard.index, file })
          }
        }
      }
    }

    // Duplicate identity and global collection.
    for (const record of report.cases) {
      const key = caseIdentityKey(record)
      if (inspection.cases.has(key)) {
        push({ code: 'duplicate_case', message: `Duplicate case: ${record.file} :: ${record.fullName} (${record.line}:${record.column} #${record.occurrence})`, file: record.file, fullName: record.fullName, line: record.line, column: record.column, occurrence: record.occurrence, shard: shard.index })
      } else {
        inspection.cases.set(key, record)
      }
      allCases.push(record)
    }
    for (const record of report.suites) {
      const key = caseIdentityKey(record)
      if (inspection.suites.has(key)) {
        push({ code: 'duplicate_suite', message: `Duplicate test suite: ${record.file} :: ${record.fullName} (${record.line}:${record.column} #${record.occurrence})`, file: record.file, fullName: record.fullName, line: record.line, column: record.column, occurrence: record.occurrence, shard: shard.index })
      } else {
        inspection.suites.set(key, record)
      }
      allSuites.push(record)
    }
    for (const [file, complete] of report.fileCompletes) {
      if (inspection.fileCompletes.has(file)) {
        push({ code: 'duplicate_file_complete', message: `Multiple shards report the same file completion event: ${file}`, file })
      } else {
        inspection.fileCompletes.set(file, complete)
      }
    }
    for (const [file, summary] of report.fileSummaries) {
      if (inspection.fileSummaries.has(file)) {
        push({ code: 'duplicate_file_summary', message: `Multiple shards report the same file summary: ${file}`, file })
      } else {
        inspection.fileSummaries.set(file, summary)
      }
    }
    inspection.shardSummaries.push({
      index: shard.index,
      files: shard.files.length,
      cases: report.cases.length,
      suites: report.suites.length,
      exitCode: shard.exitCode,
      fileOutcomes: report.fileCompleteList.reduce<Record<string, number>>((acc, entry) => {
        acc[entry.outcome] = (acc[entry.outcome] ?? 0) + 1
        return acc
      }, {}),
    })
  }

  // Aggregate counts and failure details.
  const counts = emptyReportCounts()
  counts.files = inspection.fileCompletes.size
  counts.suites = allSuites.length
  counts.cases = allCases.length
  for (const record of allCases) {
    if (record.outcome === 'pass') counts.passed++
    else if (record.outcome === 'fail') {
      counts.failed++
      inspection.hasFailures = true
      inspection.hasNonPass = true
      push({ code: 'test_failed', message: `Case failed: ${record.file} :: ${record.fullName} (${record.line}:${record.column} #${record.occurrence})`, file: record.file, fullName: record.fullName, path: record.path, line: record.line, column: record.column, occurrence: record.occurrence, error: record.error ?? undefined })
    } else if (record.outcome === 'skip') {
      counts.skipped++
      inspection.hasNonPass = true
      const message = `Case skipped: ${record.file} :: ${record.fullName}`
      if (scope === 'run' && !strictNonPass) warn({ code: 'test_skipped', message, file: record.file, fullName: record.fullName })
      else push({ code: 'test_skipped', message: scope === 'baseline' ? `Baseline ${message}` : `${selectedPrefix}${message}`, file: record.file, fullName: record.fullName })
    } else if (record.outcome === 'todo') {
      counts.todo++
      inspection.hasNonPass = true
      const message = `Case marked todo: ${record.file} :: ${record.fullName}`
      if (scope === 'run' && !strictNonPass) warn({ code: 'test_todo', message, file: record.file, fullName: record.fullName })
      else push({ code: 'test_todo', message: scope === 'baseline' ? `Baseline ${message}` : `${selectedPrefix}${message}`, file: record.file, fullName: record.fullName })
    } else if (record.outcome === 'cancelled') {
      counts.cancelled++
      inspection.hasFailures = true
      inspection.hasNonPass = true
      push({ code: 'test_cancel', message: `Case cancelled: ${record.file} :: ${record.fullName} (${record.line}:${record.column} #${record.occurrence})`, file: record.file, fullName: record.fullName, path: record.path, line: record.line, column: record.column, occurrence: record.occurrence })
    } else if (record.outcome === 'timeout') {
      counts.timedOut++
      inspection.hasFailures = true
      inspection.hasNonPass = true
      push({ code: 'test_timeout', message: `Case timed out: ${record.file} :: ${record.fullName} (${record.line}:${record.column} #${record.occurrence})`, file: record.file, fullName: record.fullName, path: record.path, line: record.line, column: record.column, occurrence: record.occurrence })
    }
  }
  for (const record of allSuites) {
    if (record.outcome === 'pass') continue
    inspection.hasNonPass = true
    const message = `Test suite ${record.fullName} outcome is ${record.outcome} (${record.file})`
    if (record.outcome === 'fail') {
      inspection.hasFailures = true
      push({ code: 'suite_failed', message, file: record.file, fullName: record.fullName, error: record.error ?? undefined })
    } else if (record.outcome === 'timeout') {
      inspection.hasFailures = true
      push({ code: 'suite_timeout', message, file: record.file, fullName: record.fullName })
    } else if (record.outcome === 'cancelled') {
      inspection.hasFailures = true
      push({ code: 'suite_cancel', message, file: record.file, fullName: record.fullName })
    } else if (record.outcome === 'skip' || record.outcome === 'todo') {
      const code = record.outcome === 'skip' ? 'suite_skipped' : 'suite_todo'
      if (scope === 'run' && !strictNonPass) warn({ code, message, file: record.file, fullName: record.fullName })
      else push({ code, message, file: record.file, fullName: record.fullName })
    }
  }
  inspection.counts = counts
  return { inspection, fatal: false }
}

function compareManifests(run: ParsedManifest, baseline: ParsedManifest, errors: VerifyIssue[]) {
  const push = (issue: VerifyIssue) => errors.push(issue)

  if (run.runId === baseline.runId) {
    push({ code: 'same_run_id', message: `Current run and baseline share runId: ${run.runId}; using the same run as its own baseline is not allowed` })
  }
  for (const file of baseline.fileSet) {
    if (!run.fileSet.has(file)) {
      push({ code: 'missing_file', message: `Current run manifest is missing baseline file: ${file}`, file })
    }
  }
  for (const file of run.fileSet) {
    if (!baseline.fileSet.has(file)) {
      push({ code: 'extra_file', message: `Current run manifest contains file not in baseline: ${file}`, file })
    }
  }
  for (const file of [...baseline.fileSet].filter(file => run.fileSet.has(file)).sort()) {
    const baselineHash = baseline.fileHashMap.get(file) ?? baseline.files.find(entry => entry.path === file)?.hash ?? null
    const runHash = run.fileHashMap.get(file) ?? run.files.find(entry => entry.path === file)?.hash ?? null
    if (baselineHash === null) {
      push({ code: 'baseline_missing_file_hash', message: `Baseline manifest is missing file hash: ${file}`, file, scope: 'baseline' })
    }
    if (runHash === null) {
      push({ code: 'missing_file_hash', message: `Current run manifest is missing file hash: ${file}`, file })
    }
    if (baselineHash !== null && runHash !== null && baselineHash !== runHash) {
      push({ code: 'file_hash_mismatch', message: `File hash differs from baseline: ${file} (baseline ${baselineHash}, current ${runHash})`, file, baselineHash, runHash })
    }
  }

  const requiredKeys: Array<'node' | 'platform' | 'arch' | 'productDigest'> = ['node', 'platform', 'arch', 'productDigest']
  for (const key of requiredKeys) {
    const runValue = run.identity[key]
    const baselineValue = baseline.identity[key]
    if (!runValue) push({ code: 'environment_missing_field', message: `Current run manifest environment is missing ${key}`, field: key })
    if (!baselineValue) push({ code: 'baseline_environment_missing_field', message: `Baseline manifest environment is missing ${key}`, field: key, scope: 'baseline' })
    if (runValue && baselineValue && runValue !== baselineValue) {
      push({ code: 'environment_mismatch', message: `Environment field ${key} differs from baseline (baseline ${baselineValue}, current ${runValue})`, field: key, baselineValue, runValue })
    }
  }
  const optionalKeys: Array<'browser' | 'browserVersion' | 'depsHash' | 'commit'> = ['browser', 'browserVersion', 'depsHash', 'commit']
  for (const key of optionalKeys) {
    const runValue = run.identity[key]
    const baselineValue = baseline.identity[key]
    if (runValue === undefined && baselineValue === undefined) continue
    if (runValue === undefined || baselineValue === undefined) {
      push({ code: 'environment_missing_field', message: `Environment field ${key} was provided by only one side (baseline ${baselineValue ?? 'missing'}, current ${runValue ?? 'missing'})`, field: key, baselineValue, runValue })
      continue
    }
    if (runValue !== baselineValue) {
      push({ code: 'environment_mismatch', message: `Environment field ${key} differs from baseline (baseline ${baselineValue}, current ${runValue})`, field: key, baselineValue, runValue })
    }
  }
}

function compareOutcomes(
  run: RunInspection,
  baseline: RunInspection,
  errors: VerifyIssue[],
): void {
  const push = (issue: VerifyIssue) => errors.push(issue)
  const compareGroup = (
    kind: 'case' | 'suite',
    runMap: Map<string, ReportCase>,
    baselineMap: Map<string, ReportCase>,
  ) => {
    const missingCode = kind === 'case' ? 'missing_case' : 'missing_suite'
    const extraCode = kind === 'case' ? 'extra_case' : 'extra_suite'
    for (const [key, baselineRecord] of baselineMap) {
      const runRecord = runMap.get(key)
      if (!runRecord) {
        push({
          code: missingCode,
          message: `Missing baseline case: ${baselineRecord.file} :: ${baselineRecord.fullName} (${baselineRecord.line}:${baselineRecord.column} #${baselineRecord.occurrence}, baseline outcome ${baselineRecord.outcome})`,
          file: baselineRecord.file,
          fullName: baselineRecord.fullName,
          path: baselineRecord.path,
          line: baselineRecord.line,
          column: baselineRecord.column,
          occurrence: baselineRecord.occurrence,
          baselineOutcome: baselineRecord.outcome,
        })
      }
    }
    for (const [key, runRecord] of runMap) {
      const baselineRecord = baselineMap.get(key)
      if (!baselineRecord) {
        push({
          code: extraCode,
          message: `Case not present in baseline: ${runRecord.file} :: ${runRecord.fullName} (${runRecord.line}:${runRecord.column} #${runRecord.occurrence}, current outcome ${runRecord.outcome})`,
          file: runRecord.file,
          fullName: runRecord.fullName,
          path: runRecord.path,
          line: runRecord.line,
          column: runRecord.column,
          occurrence: runRecord.occurrence,
          outcome: runRecord.outcome,
        })
        continue
      }
      if (runRecord.outcome !== baselineRecord.outcome) {
        let code = 'outcome_changed'
        if (baselineRecord.outcome === 'pass') {
          if (runRecord.outcome === 'fail') code = 'new_failure'
          else if (runRecord.outcome === 'skip') code = 'new_skip'
          else if (runRecord.outcome === 'todo') code = 'new_todo'
          else if (runRecord.outcome === 'cancelled') code = 'new_cancel'
          else if (runRecord.outcome === 'timeout') code = 'new_timeout'
        }
        push({
          code,
          message: `Case outcome changed: ${runRecord.file} :: ${runRecord.fullName} (${runRecord.line}:${runRecord.column} #${runRecord.occurrence}) ${baselineRecord.outcome} -> ${runRecord.outcome}`,
          file: runRecord.file,
          fullName: runRecord.fullName,
          path: runRecord.path,
          line: runRecord.line,
          column: runRecord.column,
          occurrence: runRecord.occurrence,
          baselineOutcome: baselineRecord.outcome,
          outcome: runRecord.outcome,
          from: baselineRecord.outcome,
          to: runRecord.outcome,
        })
      }
    }
  }
  compareGroup('case', run.cases, baseline.cases)
  compareGroup('suite', run.suites, baseline.suites)

  for (const file of [...baseline.fileCompletes.keys()].sort()) {
    if (!run.fileCompletes.has(file)) {
      push({ code: 'missing_file', message: `Current run report is missing file completion event: ${file}`, file })
      continue
    }
    const baselineRecord = baseline.fileCompletes.get(file)!
    const runRecord = run.fileCompletes.get(file)!
    if (baselineRecord.outcome !== runRecord.outcome) {
      push({
        code: 'file_outcome_changed',
        message: `File outcome changed: ${file} ${baselineRecord.outcome} -> ${runRecord.outcome}`,
        file,
        from: baselineRecord.outcome,
        to: runRecord.outcome,
      })
    }
  }
  for (const file of run.fileCompletes.keys()) {
    if (!baseline.fileCompletes.has(file)) {
      push({ code: 'extra_file', message: `Current run report contains file completion event not in baseline: ${file}`, file })
    }
  }
}

function summarizeRun(inspection: RunInspection) {
  const manifest = inspection.manifest
  return {
    dir: inspection.dir,
    runId: manifest?.runId ?? null,
    mode: manifest?.mode ?? null,
    shardCount: manifest?.shardCount ?? null,
    environment: manifest?.environment ?? null,
    counts: inspection.counts,
    hasFailures: inspection.hasFailures,
    files: {
      expected: manifest?.files.length ?? null,
      completed: inspection.fileCompletes.size,
      manifest: manifest ? [...manifest.fileSet].sort() : [],
      assigned: manifest ? [...new Set(manifest.shards.flatMap(shard => shard.files))].sort() : [],
    },
    shards: inspection.shardSummaries,
    startedAt: manifest?.startedAt ?? null,
    finishedAt: manifest?.finishedAt ?? null,
    durationMs: manifest?.durationMs ?? null,
  }
}

export interface VerifyOptions {
  runDir: string
  baselineDir?: string
  formal?: boolean
}

export interface VerifyOutcome {
  ok: boolean
  exitCode: number
  errors: VerifyIssue[]
  warnings: VerifyIssue[]
  summary: {
    ok: boolean
    equivalent: boolean
    verdict: 'equivalent' | 'diagnostic' | 'failed'
    comparison: 'formal' | 'diagnostic'
    formalRequested: boolean
    runFormalEligible: boolean
    runQualification: AcceptanceQualification | 'unknown'
    runStrict: boolean
    runNotFormalReasons: string[]
    baselineFormalEligible: boolean | null
    runDir: string
    baselineDir: string | null
    run: ReturnType<typeof summarizeRun>
    baseline: ReturnType<typeof summarizeRun> | null
    errors: VerifyIssue[]
    warnings: VerifyIssue[]
    differences: VerifyIssue[]
  }
}

export function verifyRun(options: VerifyOptions): VerifyOutcome {
  const runDir = resolve(options.runDir)
  const baselineDir = options.baselineDir ? resolve(options.baselineDir) : undefined
  const errors: VerifyIssue[] = []
  const warnings: VerifyIssue[] = []
  const differences: VerifyIssue[] = []
  if (options.formal && !baselineDir) {
    errors.push({ code: 'baseline_required', message: 'Formal equivalence acceptance requires a trusted baseline directory via --baseline; a diagnostic check alone is not sufficient', scope: 'run' })
  }
  const hasBaseline = baselineDir !== undefined
  const runInspection = inspectRun(runDir, 'run', hasBaseline || options.formal === true).inspection
  errors.push(...runInspection.errors)
  warnings.push(...runInspection.warnings)

  const runAssessment = runInspection.manifest ? assessRunFormality(runInspection.manifest) : null
  const runFormalEligible = runAssessment?.formal === true
  const runNotFormalReasons = runAssessment?.reasons ?? []
  const runQualification = resolveRunQualification(runInspection.manifest)
  const runStrict = isStrictAcceptanceQualification(runQualification === 'unknown' ? null : runQualification)
  const runSelectedStrict = runQualification === 'selected-strict'

  let baselineInspection: RunInspection | null = null
  let baselineFormalEligible: boolean | null = null
  if (baselineDir) {
    baselineInspection = inspectRun(baselineDir, 'baseline', true).inspection
    for (const issue of baselineInspection.errors) {
      errors.push({ ...issue, code: `baseline_${issue.code}`, scope: 'baseline' })
    }
    for (const issue of baselineInspection.warnings) {
      warnings.push({ ...issue, code: `baseline_${issue.code}`, scope: 'baseline' })
    }
    baselineFormalEligible = true
    if (baselineInspection.manifest) {
      const baselineEligibilityIssues = assessBaselineManifest(baselineInspection.manifest)
      if (baselineEligibilityIssues.length > 0) {
        baselineFormalEligible = false
        errors.push(...baselineEligibilityIssues)
      }
    } else {
      baselineFormalEligible = false
    }
    const baselineNotGreen = baselineInspection.hasFailures
      || baselineInspection.hasNonPass
      || baselineInspection.errors.length > 0
      || baselineInspection.counts.failed > 0
      || baselineInspection.counts.cancelled > 0
      || baselineInspection.counts.timedOut > 0
      || baselineInspection.counts.skipped > 0
      || baselineInspection.counts.todo > 0
    if (baselineNotGreen) {
      baselineFormalEligible = false
      errors.push({
        code: 'baseline_not_green',
        message: 'Baseline run did not pass completely (including failures, skips, todos, cancellations, timeouts, or incomplete/structural errors) and cannot serve as a trusted baseline',
        scope: 'baseline',
        counts: baselineInspection.counts,
        hasFailures: baselineInspection.hasFailures,
      })
    }
    if (baselineInspection.errors.length > 0) baselineFormalEligible = false
  }

  // The current run must also be qualified before any formal equivalence verdict.
  if (runInspection.manifest && !runFormalEligible && (options.formal || hasBaseline)) {
    const detail = runNotFormalReasons.length > 0 ? runNotFormalReasons.join('; ') : 'manifest does not declare formal eligibility'
    const runLabel = runSelectedStrict
      ? 'selected strict non-formal run (strict selected semantics; failures/skips/todos fail)'
      : runQualification === 'diagnostic' ? 'diagnostic run' : 'non-formal run'
    if (options.formal) {
      errors.push({
        code: 'run_not_formal',
        message: `Formal equivalence acceptance was explicitly requested, but the current run is a ${runLabel} (${detail}); diagnostic or selected non-formal runs must not be upgraded to formal equivalence results`,
        scope: 'run',
        reasons: runNotFormalReasons,
      })
    } else {
      warnings.push({
        code: 'run_not_formal',
        message: `Current run is a ${runLabel} (${detail}); the comparison is non-formal and does not constitute a formal equivalence acceptance conclusion`,
        scope: 'run',
        reasons: runNotFormalReasons,
      })
    }
  }

  const comparisonIssues: VerifyIssue[] = []
  if (baselineInspection?.manifest && runInspection.manifest) {
    compareManifests(runInspection.manifest, baselineInspection.manifest, comparisonIssues)
    compareOutcomes(runInspection, baselineInspection, comparisonIssues)
  }
  const comparison: 'formal' | 'diagnostic' = hasBaseline && runFormalEligible && baselineFormalEligible === true
    ? 'formal'
    : 'diagnostic'
  differences.push(...comparisonIssues)
  // A formal run compared against any supplied baseline records comparison
  // discrepancies as errors (even when the baseline itself is disqualified).
  // A non-formal/diagnostic run keeps them as diagnostic differences only.
  if (hasBaseline && runFormalEligible) {
    errors.push(...comparisonIssues)
  }

  if (!hasBaseline) {
    if (!options.formal) {
      warnings.push({
        code: 'diagnostic_only',
        message: runSelectedStrict
          ? 'No --baseline provided: this selected strict run verifies report structure and strict selected outcomes only (non-formal; failures/skips/todos fail); selected runs are not formal acceptance evidence'
          : 'No --baseline provided: this run verifies report structure and failure markers only, does not prove equivalence with a serial baseline, and is not formal acceptance evidence',
        scope: 'run',
      })
    }
  } else if (comparison === 'diagnostic') {
    warnings.push({
      code: 'diagnostic_comparison',
      message: runSelectedStrict
        ? 'This baseline comparison is non-formal: the current run is a selected strict run (failures/skips/todos fail; qualified=false), the comparison does not prove formal equivalence, and it is not formal acceptance evidence'
        : 'This baseline comparison is diagnostic only: the current run or baseline is not eligible for formal equivalence, does not prove formal equivalence, and is not formal acceptance evidence',
      scope: 'run',
    })
  }

  const ok = errors.length === 0 && differences.length === 0
  const equivalent = ok && comparison === 'formal'
  const verdict: 'equivalent' | 'diagnostic' | 'failed' = errors.length > 0
    ? 'failed'
    : comparison === 'formal'
      ? 'equivalent'
      : 'diagnostic'
  const summary = {
    ok,
    equivalent,
    verdict,
    comparison,
    formalRequested: options.formal === true,
    runFormalEligible,
    runQualification,
    runStrict,
    runNotFormalReasons,
    baselineFormalEligible,
    runDir,
    baselineDir: baselineDir ?? null,
    run: summarizeRun(runInspection),
    baseline: baselineInspection ? summarizeRun(baselineInspection) : null,
    errors,
    warnings,
    differences,
  }
  return { ok, exitCode: ok ? 0 : 1, errors, warnings, summary }
}

function printUsage() {
  console.log('Usage: node scripts/browser-test-verify.ts --run <runDir> [--baseline <baselineRunDir>] [--formal] [--json]')
  console.log('  Verify the manifest, JSONL reports, shard file coverage, case equivalence, and cleanup status of a browser test shard/concurrency run.')
  console.log('  Formal equivalence (comparison=formal, equivalent=true) requires the current run to be formal and the baseline to be an independent, complete, all-green, same-input formal serial baseline.')
  console.log('  When the current run is diagnostic/concurrent or otherwise non-formal, or the baseline is ineligible, formal equivalence is never reported.')
  console.log('    - Without --formal and with a baseline: performs a diagnostic comparison, lists differences under differences, comparison=diagnostic, equivalent=false, verdict=diagnostic.')
  console.log('    - With explicit --formal: requires both the current run and baseline to have formal eligibility; ineligible input fails non-zero (error codes such as run_not_formal / wrong_baseline_mode).')
  console.log('  Without --baseline: performs structural and failure-marker diagnostics only, comparison=diagnostic, equivalent=false.')
  console.log('  --formal requires --baseline, preventing a baseline-less diagnostic from being mistaken for formal equivalence acceptance.')
  console.log('  Exit codes: 0 structurally valid with no differences (equivalent=true only for formal equivalence; diagnostic conclusions are always non-formal);')
  console.log('              1 verification failure, input lacking formal eligibility, or diagnostic comparison differences; 2 argument error.')
}

interface CliValues {
  run?: string
  baseline?: string
  formal?: boolean
  json?: boolean
  help?: boolean
}

function main() {
  let values: CliValues
  try {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      strict: true,
      allowPositionals: false,
      options: {
        run: { type: 'string' },
        baseline: { type: 'string' },
        formal: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
    values = parsed.values as CliValues
  } catch (error) {
    console.error(`Argument error: ${error instanceof Error ? error.message : String(error)}`)
    printUsage()
    process.exitCode = 2
    return
  }
  if (values.help) {
    printUsage()
    return
  }
  if (!values.run || values.run.trim().length === 0) {
    console.error('Argument error: missing --run <runDir>')
    printUsage()
    process.exitCode = 2
    return
  }
  if (values.baseline !== undefined && values.baseline.trim().length === 0) {
    console.error('Argument error: --baseline cannot be empty')
    process.exitCode = 2
    return
  }
  if (values.formal && !values.baseline) {
    console.error('Argument error: --formal requires --baseline <baselineRunDir>')
    printUsage()
    process.exitCode = 2
    return
  }
  let outcome: VerifyOutcome
  try {
    outcome = verifyRun({ runDir: values.run, baselineDir: values.baseline, formal: values.formal })
  } catch (error) {
    const issue: VerifyIssue = { code: 'verify_internal_error', message: `Verifier internal error: ${error instanceof Error ? error.stack ?? error.message : String(error)}` }
    outcome = {
      ok: false,
      exitCode: 1,
      errors: [issue],
      warnings: [],
      summary: {
        ok: false,
        equivalent: false,
        verdict: 'failed',
        comparison: 'diagnostic',
        formalRequested: values.formal === true,
        runFormalEligible: false,
        runQualification: 'unknown',
        runStrict: false,
        runNotFormalReasons: ['verifier internal error'],
        baselineFormalEligible: null,
        runDir: resolve(values.run),
        baselineDir: values.baseline ? resolve(values.baseline) : null,
        run: {
          dir: resolve(values.run),
          runId: null,
          mode: null,
          shardCount: null,
          environment: null,
          counts: emptyReportCounts(),
          hasFailures: false,
          files: { expected: null, completed: 0, manifest: [], assigned: [] },
          shards: [],
          startedAt: null,
          finishedAt: null,
          durationMs: null,
        },
        baseline: null,
        errors: [issue],
        warnings: [],
        differences: [],
      },
    }
  }
  if (values.json) {
    console.log(JSON.stringify(outcome.summary, null, 2))
  } else {
    const summary = outcome.summary
    const selectedStrict = summary.runQualification === 'selected-strict'
    const headline = summary.verdict === 'failed'
      ? `failed${selectedStrict ? ' (selected strict non-formal run; strict selected semantics)' : ''}`
      : summary.verdict === 'equivalent'
        ? 'equivalent passed (formal acceptance)'
        : selectedStrict
          ? summary.baselineDir !== null
            ? (summary.differences.length > 0
              ? 'Selected strict comparison complete: differences found (strict selected semantics; non-formal, does not prove formal equivalence, not formal acceptance)'
              : 'Selected strict comparison complete: no differences found (strict selected semantics; non-formal, does not prove formal equivalence, not formal acceptance)')
            : 'Selected strict check complete (no baseline provided; strict selected semantics; non-formal, does not prove formal equivalence, not formal acceptance)'
          : summary.baselineDir !== null
            ? (summary.differences.length > 0
              ? 'Diagnostic comparison complete: differences found (non-formal, does not prove equivalence, not formal acceptance)'
              : 'Diagnostic comparison complete: no differences found (non-formal, does not prove equivalence, not formal acceptance)')
            : 'Diagnostic check complete (no baseline provided; does not prove equivalence; not formal acceptance)'
    console.log(`Browser test report verification: ${headline}`)
    console.log(`Run directory: ${summary.runDir}${summary.baselineDir ? `\nBaseline directory: ${summary.baselineDir}` : ''}`)
    console.log(
      `Acceptance qualification: ${summary.runQualification}${selectedStrict
        ? ' (strict selected semantics: failures/skips/todos fail; non-formal: qualified=false, formalEquivalence=false)'
        : summary.runQualification === 'diagnostic'
          ? ' (diagnostic semantics: skip/todo preserved as warnings; non-formal)'
          : summary.runQualification === 'formal' ? ' (formal semantics)' : ''}`,
    )
    const run = summary.run
    console.log(`runId=${run.runId ?? '?'} mode=${run.mode ?? '?'} shards=${run.shardCount ?? '?'} files=${run.files.expected ?? '?'}/${run.files.completed}`)
    console.log(`Cases: total ${run.counts.cases} passed ${run.counts.passed} failed ${run.counts.failed} skipped ${run.counts.skipped} todo ${run.counts.todo} cancelled ${run.counts.cancelled} timed out ${run.counts.timedOut} suites ${run.counts.suites} files ${run.counts.files}`)
    for (const shard of run.shards) {
      console.log(`  shard ${shard.index}: files=${shard.files} cases=${shard.cases} suites=${shard.suites} exit=${shard.exitCode ?? '?'} outcomes=${JSON.stringify(shard.fileOutcomes)}`)
    }
    if (summary.baseline) {
      const baseline = summary.baseline
      console.log(`Baseline runId=${baseline.runId ?? '?'} cases ${baseline.counts.cases} passed ${baseline.counts.passed} failed ${baseline.counts.failed}`)
    }
    if (summary.comparison === 'diagnostic' && summary.differences.length > 0) {
      console.log(`Differences (${summary.differences.length}):`)
      for (const difference of summary.differences) console.log(`  [${difference.code}] ${difference.message}`)
    }
    if (summary.warnings.length > 0) {
      console.log(`Warnings (${summary.warnings.length}):`)
      for (const warning of summary.warnings) console.log(`  [${warning.code}] ${warning.message}`)
    }
    if (summary.errors.length > 0) {
      console.log(`Errors (${summary.errors.length}):`)
      for (const error of summary.errors) console.log(`  [${error.code}] ${error.message}`)
    }
  }
  process.exitCode = outcome.exitCode
}

if (process.argv[1] && canonicalFilesystemPath(process.argv[1]) === canonicalFilesystemPath(fileURLToPath(import.meta.url))) main()
