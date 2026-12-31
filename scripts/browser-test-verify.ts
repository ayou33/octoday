import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  BROWSER_TEST_REPORT_SCHEMA_VERSION,
  OUTCOMES,
  canonicalFilesystemPath,
  canonicalRoot,
  emptyReportCounts,
  isCleanupFailure,
  normalizeReportPath,
  type ReportCounts,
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
      recordIssue(issues, 'manifest_invalid_file_entry', 'manifest files 中存在无效路径')
      return
    }
    const path = normalizeReportPath(rawPath, root)
    if (seen.has(path)) {
      recordIssue(issues, 'duplicate_manifest_file', `manifest files 中文件重复：${path}`, { file: path })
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
        recordIssue(issues, 'manifest_invalid_file_entry', 'manifest files 数组包含非字符串或对象条目')
      }
    }
  } else if (isObject(rawFiles)) {
    for (const [rawPath, value] of Object.entries(rawFiles)) add(rawPath, hashValue(value))
  } else {
    recordIssue(issues, 'manifest_missing_files', 'manifest 缺少 files 文件清单')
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
      recordIssue(issues, 'manifest_hash_conflict', `manifest 文件哈希不一致：${path}`, { file: path })
      continue
    }
    map.set(path, hash)
  }
  return map
}

function parseShardFiles(rawValue: unknown, root: string, shardIndex: number, issues: VerifyIssue[]): string[] {
  if (!Array.isArray(rawValue)) {
    recordIssue(issues, 'shard_missing_files', `分片 ${shardIndex} 缺少 files 清单`, { shard: shardIndex })
    return []
  }
  const files: string[] = []
  const seen = new Set<string>()
  for (const item of rawValue) {
    const rawPath = typeof item === 'string' ? item : isObject(item) ? valueFrom(item, ['path', 'file', 'relativePath', 'name']) : undefined
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      recordIssue(issues, 'shard_invalid_file_entry', `分片 ${shardIndex} 存在无效文件条目`, { shard: shardIndex })
      continue
    }
    const path = normalizeReportPath(rawPath, root)
    if (seen.has(path)) {
      recordIssue(issues, 'duplicate_file', `分片 ${shardIndex} 内文件重复：${path}`, { shard: shardIndex, file: path })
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
    errors.push(tag({ code: 'manifest_missing', message: `缺少 manifest.json：${manifestPath}` }))
    return { manifest: null, errors, warnings }
  }
  let raw: JsonObject
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!isObject(parsed)) {
      errors.push(tag({ code: 'manifest_invalid', message: `manifest.json 顶层不是对象：${manifestPath}` }))
      return { manifest: null, errors, warnings }
    }
    raw = parsed
  } catch (error) {
    errors.push(tag({ code: 'manifest_invalid', message: `manifest.json 无法解析：${error instanceof Error ? error.message : String(error)}` }))
    return { manifest: null, errors, warnings }
  }

  if (raw.schemaVersion !== undefined && raw.schemaVersion !== BROWSER_TEST_REPORT_SCHEMA_VERSION) {
    errors.push(tag({ code: 'manifest_schema_unsupported', message: `manifest schemaVersion=${String(raw.schemaVersion)} 不受支持` }))
  }

  const runId = text(raw.runId)
  if (runId === null) errors.push(tag({ code: 'manifest_missing_run_id', message: 'manifest 缺少唯一 runId' }))

  const rawRoot = text(raw.root) ?? text(raw.cwd) ?? text(raw.repoRoot)
  if (rawRoot === null) errors.push(tag({ code: 'manifest_missing_root', message: 'manifest 缺少 root 工作区路径' }))
  const root = canonicalRoot(rawRoot ?? undefined)
  const environment = isObject(raw.environment) ? raw.environment : {}
  if (raw.environment !== undefined && !isObject(raw.environment)) {
    errors.push(tag({ code: 'manifest_invalid_environment', message: 'manifest environment 不是对象' }))
  }

  const shardCountRaw = raw.shardCount
  const shardCount = typeof shardCountRaw === 'number' && Number.isInteger(shardCountRaw) && shardCountRaw > 0 ? shardCountRaw : 0
  if (shardCount === 0) errors.push(tag({ code: 'manifest_missing_shard_count', message: 'manifest 缺少有效的正整数 shardCount' }))

  const files = parseFilesField(raw.files ?? raw.testFiles ?? raw.fileList, root, errors)
  if (Array.isArray(raw.files ?? raw.testFiles ?? raw.fileList) || isObject(raw.files ?? raw.testFiles ?? raw.fileList)) {
    if (files.length === 0) errors.push(tag({ code: 'manifest_empty_files', message: 'manifest files 文件清单为空' }))
  }

  const fileHashMap = new Map<string, string>()
  for (const entry of files) {
    if (entry.hash !== null) {
      if (fileHashMap.has(entry.path) && fileHashMap.get(entry.path) !== entry.hash) {
        errors.push(tag({ code: 'manifest_hash_conflict', message: `manifest 文件哈希不一致：${entry.path}`, file: entry.path }))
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
        errors.push(tag({ code: 'manifest_hash_conflict', message: `manifest 文件哈希不一致：${path}`, file: path }))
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
      errors.push(tag({ code: 'missing_file_hash', message: `manifest 缺少文件哈希：${entry.path}`, file: entry.path }))
    }
  }
  for (const path of fileHashMap.keys()) {
    if (!filePathSet.has(path)) {
      errors.push(tag({ code: 'manifest_file_hash_unknown_file', message: `manifest fileHashes 含未登记文件：${path}`, file: path }))
    }
  }
  const fileSetDigest = stringFrom(raw, ['fileSetSha256', 'fileSetHash', 'fileSetDigest'])
    ?? stringFrom(environment, ['fileSetSha256', 'fileSetHash', 'fileSetDigest'])
  if (!fileSetDigest) {
    errors.push(tag({ code: 'manifest_missing_fileset_digest', message: 'manifest 缺少 fileSetSha256（或等价文件集合摘要）' }))
  } else if (files.length > 0) {
    const recomputed = createHash('sha256')
      .update(files.map(entry => `${entry.path}:${fileHashMap.get(entry.path) ?? ''}`).join('\n'))
      .digest('hex')
    if (recomputed !== fileSetDigest) {
      errors.push(tag({
        code: 'fileset_digest_mismatch',
        message: `manifest 文件集合摘要与 files/fileHashes 重算不一致（声明 ${fileSetDigest}，重算 ${recomputed}）`,
        declared: fileSetDigest,
        recomputed,
      }))
    }
  }

  const shards: ShardManifest[] = []
  const rawShards = raw.shards
  if (!Array.isArray(rawShards)) {
    errors.push(tag({ code: 'manifest_missing_shards', message: 'manifest 缺少 shards 数组' }))
  } else {
    for (const rawShard of rawShards) {
      if (!isObject(rawShard)) {
        errors.push(tag({ code: 'shard_invalid', message: 'manifest shards 存在非对象条目' }))
        continue
      }
      const rawIndex = valueFrom(rawShard, ['index', 'shardIndex', 'shardId', 'shard'])
      const index = typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : null
      if (index === null) {
        errors.push(tag({ code: 'shard_invalid_index', message: 'manifest shard 缺少有效的非负整数 index' }))
        continue
      }
      const rawTotal = valueFrom(rawShard, ['total', 'shardTotal'])
      const total = typeof rawTotal === 'number' && Number.isInteger(rawTotal) && rawTotal > 0 ? rawTotal : null
      const shardFiles = parseShardFiles(rawShard.files, root, index, errors)
      const rawExit = valueFrom(rawShard, ['exitCode', 'exit_code', 'code'])
      const exitCode = typeof rawExit === 'number' && Number.isInteger(rawExit) ? rawExit : null
      if (exitCode === null) {
        errors.push(tag({ code: 'shard_exit_code_missing', message: `分片 ${index} 缺少进程退出码 exitCode`, shard: index }))
      }
      const rawSignal = valueFrom(rawShard, ['signal'])
      const signal = typeof rawSignal === 'string' && rawSignal.trim().length > 0 ? rawSignal.trim() : null
      const status = text(rawShard.status)
      const reportFileRaw = text(valueFrom(rawShard, ['reportFile', 'reportPath', 'report']))
      let reportFileResolved = ''
      if (reportFileRaw === null) {
        errors.push(tag({ code: 'shard_report_missing_field', message: `分片 ${index} 缺少 reportFile`, shard: index }))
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
        message: `manifest 顶层 productDigest=${declaredDigest} 与 environment productDigest=${identity.productDigest} 不一致`,
      }))
    }
  }
  const rawExitCode = raw.exitCode
  const exitCode = typeof rawExitCode === 'number' && Number.isInteger(rawExitCode) ? rawExitCode : null
  if (rawExitCode === undefined || rawExitCode === null) {
    errors.push(tag({ code: 'manifest_missing_exit_code', message: 'manifest 缺少顶层进程退出码 exitCode' }))
  } else if (exitCode === null) {
    errors.push(tag({ code: 'manifest_invalid_exit_code', message: `manifest exitCode 不是整数：${String(rawExitCode)}` }))
  }
  let verifyRecord: JsonObject | null = null
  if (raw.verify !== undefined && raw.verify !== null) {
    if (isObject(raw.verify)) verifyRecord = raw.verify
    else errors.push(tag({ code: 'manifest_invalid_verify', message: 'manifest verify 字段不是对象' }))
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
  if (rawAcceptance !== undefined && rawAcceptance !== null) {
    if (!isObject(rawAcceptance)) {
      reasons.push('acceptance 字段不是对象')
    } else {
      const acceptanceMode = text(rawAcceptance.mode)
      if (acceptanceMode === 'diagnostic') reasons.push('acceptance.mode=diagnostic')
      else if (acceptanceMode !== null && acceptanceMode !== 'formal') reasons.push(`acceptance.mode=${acceptanceMode}`)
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
  if (manifest.mode === null) reasons.push('manifest 缺少 mode')
  else if (manifest.mode === 'concurrency') reasons.push('mode=concurrency 禁止正式等价验收')
  else if (manifest.mode !== 'serial' && manifest.mode !== 'shard') reasons.push(`mode=${manifest.mode} 不是正式运行模式`)
  if (manifest.mode === 'serial' && manifest.shardCount !== 1) {
    reasons.push(`serial 运行 shardCount=${manifest.shardCount}（应为 1）`)
  }
  return { formal: reasons.length === 0, reasons }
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
    add(`基线 manifest mode=${baselineMode ?? '缺失'}，正式等价验收只接受串行（serial）成功基线，拒绝并发/分片/诊断基线`, { mode: baselineMode })
  }
  if (manifest.shardCount !== 1) {
    add(`基线 manifest shardCount=${manifest.shardCount}，串行基线必须为单分片`, { shardCount: manifest.shardCount })
  }
  const rawAcceptance = manifest.raw.acceptance
  if (rawAcceptance !== undefined && rawAcceptance !== null) {
    if (!isObject(rawAcceptance)) {
      add('基线 manifest acceptance 字段不是对象，无法确认正式资格', { acceptance: rawAcceptance })
    } else {
      const acceptanceMode = text(rawAcceptance.mode)
      const formalEquivalence = rawAcceptance.formalEquivalence
      const qualified = rawAcceptance.qualified
      if (acceptanceMode === 'diagnostic' || formalEquivalence === false || qualified === false) {
        add('基线 manifest 记录为诊断或不合格运行（acceptance.mode=diagnostic、formalEquivalence=false 或 qualified=false），不能作为正式等价验收基线', { acceptance: rawAcceptance })
      } else {
        if (acceptanceMode !== null && acceptanceMode !== 'formal') {
          add(`基线 manifest acceptance.mode=${acceptanceMode}，不是正式运行标记`, { acceptance: rawAcceptance })
        }
        if (formalEquivalence !== undefined && formalEquivalence !== null && formalEquivalence !== true) {
          add(`基线 manifest acceptance.formalEquivalence=${String(formalEquivalence)}，不是正式运行标记`, { acceptance: rawAcceptance })
        }
        if (qualified !== undefined && qualified !== null && qualified !== true) {
          add(`基线 manifest acceptance.qualified=${String(qualified)}，不是合格正式运行标记`, { acceptance: rawAcceptance })
        }
        if (acceptanceMode !== 'formal' && formalEquivalence !== true && qualified !== true) {
          add('基线 manifest acceptance 缺少正式标记（需 acceptance.mode=formal、formalEquivalence=true 或 qualified=true）', { acceptance: rawAcceptance })
        }
      }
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
    recordIssue(errors, 'report_missing', `分片 ${shard.index} 报告文件缺失：${shard.reportFileResolved}`, { scope, shard: shard.index })
    return data
  }
  let content = ''
  try {
    const info = statSync(shard.reportFileResolved)
    if (!info.isFile()) {
      recordIssue(errors, 'report_missing', `分片 ${shard.index} 报告路径不是文件：${shard.reportFileResolved}`, { scope, shard: shard.index })
      return data
    }
    content = readFileSync(shard.reportFileResolved, 'utf8')
  } catch (error) {
    recordIssue(errors, 'report_unreadable', `分片 ${shard.index} 报告无法读取：${error instanceof Error ? error.message : String(error)}`, { scope, shard: shard.index })
    return data
  }
  const rawLines = content.split(/\r?\n/)
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') rawLines.pop()
  if (rawLines.length === 0) {
    recordIssue(errors, 'report_incomplete', `分片 ${shard.index} 报告为空`, { scope, shard: shard.index })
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
      recordIssue(errors, 'report_invalid_json', `分片 ${shard.index} 报告第 ${lineNumber} 行不是有效 JSON（可能截断或损坏）：${error instanceof Error ? error.message : String(error)}`, {
        scope, shard: shard.index, line: lineNumber, snippet: line.slice(0, 160),
      })
      continue
    }
    if (!isObject(record) || typeof record.type !== 'string' || record.type.length === 0) {
      data.parseErrors++
      recordIssue(errors, 'report_invalid_record', `分片 ${shard.index} 报告第 ${lineNumber} 行不是带 type 的对象`, { scope, shard: shard.index, line: lineNumber })
      continue
    }
    const type = record.type
    if (record.schemaVersion !== undefined && record.schemaVersion !== BROWSER_TEST_REPORT_SCHEMA_VERSION) {
      recordIssue(errors, 'report_schema_unsupported', `分片 ${shard.index} 报告第 ${lineNumber} 行 schemaVersion=${String(record.schemaVersion)} 不受支持`, {
        scope, shard: shard.index, line: lineNumber,
      })
    }
    if (data.runCompleteSeen && type !== 'run_complete') {
      data.extraAfterComplete = true
      recordIssue(errors, 'report_extra_after_complete', `分片 ${shard.index} 报告在 run_complete 之后仍有记录（第 ${lineNumber} 行 ${type}）`, { scope, shard: shard.index, line: lineNumber, recordType: type })
    }
    if (type === 'run_complete' && data.runCompleteSeen) {
      recordIssue(errors, 'duplicate_run_complete', `分片 ${shard.index} 报告包含多个 run_complete（第 ${lineNumber} 行）`, { scope, shard: shard.index, line: lineNumber })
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
        recordIssue(errors, 'record_missing_shard_metadata', `分片 ${shard.index} 报告第 ${lineNumber} 行缺少 shardId`, { scope, shard: shard.index, line: lineNumber, recordType: type })
      } else if (record.shardId !== shard.index) {
        recordIssue(errors, 'report_shard_mismatch', `分片 ${shard.index} 报告第 ${lineNumber} 行 shardId=${String(record.shardId)} 与 manifest 不符`, { scope, shard: shard.index, line: lineNumber })
      }
      if (record.shardCount === undefined || record.shardCount === null) {
        recordIssue(errors, 'record_missing_shard_metadata', `分片 ${shard.index} 报告第 ${lineNumber} 行缺少 shardCount`, { scope, shard: shard.index, line: lineNumber, recordType: type })
      } else if (record.shardCount !== manifest.shardCount) {
        recordIssue(errors, 'report_shard_count_mismatch', `分片 ${shard.index} 报告第 ${lineNumber} 行 shardCount=${String(record.shardCount)} 与 manifest 不符`, { scope, shard: shard.index, line: lineNumber })
      }
    }
    if (type === 'run_start') {
      if (data.runStart !== null) {
        recordIssue(errors, 'duplicate_run_start', `分片 ${shard.index} 报告包含多个 run_start（第 ${lineNumber} 行）`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const schema = record.schemaVersion
        if (typeof schema === 'number' && schema !== BROWSER_TEST_REPORT_SCHEMA_VERSION) {
          recordIssue(errors, 'report_schema_unsupported', `分片 ${shard.index} 报告 schemaVersion=${schema} 不受支持`, { scope, shard: shard.index, line: lineNumber })
        }
        data.runStart = record
      }
    } else if (type === 'case' || type === 'suite') {
      const kind: 'test' | 'suite' = type === 'suite' ? 'suite' : 'test'
      if (record.kind !== undefined && record.kind !== kind) {
        recordIssue(errors, 'report_record_kind_invalid', `分片 ${shard.index} 报告第 ${lineNumber} 行 kind 与 type 不符`, { scope, shard: shard.index, line: lineNumber })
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
        recordIssue(errors, 'report_invalid_case_record', `分片 ${shard.index} 报告第 ${lineNumber} 行用例记录字段不合法`, { scope, shard: shard.index, line: lineNumber, recordType: type })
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
        recordIssue(errors, 'retry_detected', `分片 ${shard.index} 用例存在重试尝试记录，首次失败不得被重试成功覆盖：${entry.file} :: ${entry.fullName}`, {
          scope, shard: shard.index, file: entry.file, fullName: entry.fullName, attempt: entry.attempt, passedOnAttempt: entry.passedOnAttempt,
        })
      }
      if (entry.unmatchedDeclaration) {
        recordIssue(errors, 'report_attribution_incomplete', `分片 ${shard.index} 用例无法匹配声明层级：${entry.fullName}`, {
          scope, shard: shard.index, file: entry.file, fullName: entry.fullName,
        })
      }
      if (!shard.files.includes(entry.file)) {
        recordIssue(errors, 'report_extra_file', `分片 ${shard.index} 报告包含未分配文件 ${entry.file} 的用例`, {
          scope, shard: shard.index, file: entry.file, line: lineNumber,
        })
      }
      if (kind === 'suite') data.suites.push(entry)
      else data.cases.push(entry)
    } else if (type === 'file_start') {
      const fileRaw = record.file
      if (typeof fileRaw !== 'string' || fileRaw.length === 0) {
        recordIssue(errors, 'report_invalid_file_record', `分片 ${shard.index} 报告第 ${lineNumber} 行 file_start 缺 file`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const file = normalizeReportPath(fileRaw, manifest.root)
        if (data.fileStarts.includes(file)) {
          recordIssue(errors, 'duplicate_file_start', `分片 ${shard.index} 报告重复 file_start：${file}`, { scope, shard: shard.index, file, line: lineNumber })
        }
        data.fileStarts.push(file)
      }
    } else if (type === 'file_complete') {
      const fileRaw = record.file
      const outcome = classifyRecordOutcome(record.outcome)
      if (typeof fileRaw !== 'string' || fileRaw.length === 0 || outcome === null || typeof record.passed !== 'boolean') {
        recordIssue(errors, 'report_invalid_file_record', `分片 ${shard.index} 报告第 ${lineNumber} 行 file_complete 字段不合法`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const file = normalizeReportPath(fileRaw, manifest.root)
        if (data.fileCompletes.has(file)) {
          recordIssue(errors, 'duplicate_file_complete', `分片 ${shard.index} 报告重复 file_complete：${file}`, { scope, shard: shard.index, file })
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
        recordIssue(errors, 'report_invalid_file_record', `分片 ${shard.index} 报告第 ${lineNumber} 行 file_summary 字段不合法`, { scope, shard: shard.index, line: lineNumber })
      } else {
        const file = normalizeReportPath(fileRaw, manifest.root)
        if (data.fileSummaries.has(file)) {
          recordIssue(errors, 'duplicate_file_summary', `分片 ${shard.index} 报告重复 file_summary：${file}`, { scope, shard: shard.index, file })
        } else {
          const counts: Record<string, number> = {}
          const allowedCountKeys = new Set(['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo', 'suites', 'topLevel'])
          for (const [key, value] of Object.entries(record.counts as JsonObject)) {
            if (!allowedCountKeys.has(key)) {
              recordIssue(errors, 'report_counts_mismatch', `分片 ${shard.index} 文件 ${file} file_summary.counts 含异常字段 ${key}`, {
                scope, shard: shard.index, file, field: key, summaryValue: value,
              })
              continue
            }
            if (typeof value !== 'number' || !Number.isFinite(value)) {
              recordIssue(errors, 'report_counts_mismatch', `分片 ${shard.index} 文件 ${file} file_summary.counts.${key} 不是有效数值`, {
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
        recordIssue(errors, 'report_incomplete', `分片 ${shard.index} 报告 run_complete 未标记 complete=true`, { scope, shard: shard.index, line: lineNumber })
      }
      if (record.success === undefined || record.success === null) {
        recordIssue(errors, 'run_complete_missing_success', `分片 ${shard.index} 报告 run_complete 缺少 success 标记`, { scope, shard: shard.index, line: lineNumber })
      } else if (typeof record.success !== 'boolean') {
        recordIssue(errors, 'run_complete_invalid_success', `分片 ${shard.index} 报告 run_complete.success 不是布尔值：${String(record.success)}`, { scope, shard: shard.index, line: lineNumber })
      } else if (record.success === false) {
        recordIssue(errors, 'run_complete_failed', `分片 ${shard.index} 报告 run_complete 声明 success=false（运行声明失败）`, { scope, shard: shard.index, line: lineNumber })
      }
      if (record.truncated === true) {
        recordIssue(errors, 'report_truncated', `分片 ${shard.index} 报告标记为截断`, { scope, shard: shard.index, line: lineNumber })
      }
      if (Array.isArray(record.warnings)) {
        for (const warning of record.warnings) {
          const code = isObject(warning) && typeof warning.code === 'string' ? warning.code : ''
          if (code === 'unmatched_complete' || code === 'unmatched_dequeue') {
            recordIssue(errors, 'report_attribution_incomplete', `分片 ${shard.index} run_complete.warnings 含未匹配声明记录：${code}`, { scope, shard: shard.index, line: lineNumber })
          }
        }
      }
    } else if (type === 'reporter_error') {
      recordIssue(errors, 'reporter_error', `分片 ${shard.index} 报告器记录错误：${String(record.error && isObject(record.error) ? record.error.message : record.error)}`, { scope, shard: shard.index, line: lineNumber })
    } else if (type === 'interrupted') {
      recordIssue(errors, 'test_interrupted', `分片 ${shard.index} 报告记录测试中断`, { scope, shard: shard.index, line: lineNumber })
    } else if (type === 'log' || type === 'diagnostic') {
      // Raw logs and diagnostics are preserved without affecting structural checks.
    } else {
      warnings.push({ code: 'report_unknown_record', message: `分片 ${shard.index} 报告包含未知记录类型 ${type}（第 ${lineNumber} 行）`, scope, shard: shard.index, line: lineNumber })
    }
    lastType = type
  }

  if (missingRunIdLines > 0) {
    recordIssue(errors, 'record_missing_run_id', `分片 ${shard.index} 报告有 ${missingRunIdLines} 条结构记录缺少 runId`, { scope, shard: shard.index })
  }
  if (mismatchedRunIdLines.length > 0) {
    recordIssue(errors, 'stale_report', `分片 ${shard.index} 报告混入其他运行编号的记录（runId=${[...seenRunIds].join(',')}，期望 ${manifest.runId}，首行 ${mismatchedRunIdLines[0]}）`, {
      scope, shard: shard.index, line: mismatchedRunIdLines[0], foundRunIds: [...seenRunIds], expectedRunId: manifest.runId,
    })
  }
  if (!data.runStart) {
    recordIssue(errors, 'report_missing_run_start', `分片 ${shard.index} 报告缺少 run_start`, { scope, shard: shard.index })
  } else {
    const expectedDigest = manifest.identity.productDigest
    const rawDigest = data.runStart.productDigest
    const actualDigest = typeof rawDigest === 'string' ? rawDigest.trim() : ''
    if (!expectedDigest) {
      recordIssue(errors, 'environment_missing_field', `manifest environment 缺少 productDigest，无法核对 run_start.productDigest`, { scope, shard: shard.index, field: 'productDigest' })
    }
    if (!actualDigest) {
      recordIssue(errors, 'report_product_digest_missing', `分片 ${shard.index} 报告 run_start 缺少 productDigest`, { scope, shard: shard.index })
    } else if (expectedDigest && actualDigest !== expectedDigest) {
      recordIssue(errors, 'product_digest_mismatch', `分片 ${shard.index} run_start.productDigest=${actualDigest} 与 manifest productDigest=${expectedDigest} 不一致`, {
        scope, shard: shard.index, expected: expectedDigest, actual: actualDigest,
      })
    }
    const startRoot = text(data.runStart.root)
    if (startRoot === null) {
      recordIssue(errors, 'report_root_missing', `分片 ${shard.index} 报告 run_start 缺少 root`, { scope, shard: shard.index })
    } else if (!sameCanonicalPath(startRoot, manifest.root)) {
      recordIssue(errors, 'report_root_mismatch', `分片 ${shard.index} run_start.root=${startRoot} 与 manifest root=${manifest.root} 不一致`, {
        scope, shard: shard.index, expected: manifest.root, actual: startRoot,
      })
    }
    for (const field of ['node', 'platform', 'arch'] as const) {
      const expectedValue = manifest.identity[field]
      const rawValue = data.runStart[field]
      const actualValue = typeof rawValue === 'string' && rawValue.trim().length > 0 ? rawValue.trim() : null
      if (!expectedValue) {
        recordIssue(errors, 'environment_missing_field', `manifest environment 缺少 ${field}，无法核对 run_start.${field}`, { scope, shard: shard.index, field })
      } else if (actualValue === null) {
        recordIssue(errors, 'report_environment_missing', `分片 ${shard.index} 报告 run_start 缺少 ${field}`, { scope, shard: shard.index, field })
      } else if (actualValue !== expectedValue) {
        recordIssue(errors, 'report_environment_mismatch', `分片 ${shard.index} run_start.${field}=${actualValue} 与 manifest ${field}=${expectedValue} 不一致`, {
          scope, shard: shard.index, field, expected: expectedValue, actual: actualValue,
        })
      }
    }
  }
  for (const summary of data.runSummaries) {
    if (typeof summary.success !== 'boolean') {
      recordIssue(errors, 'run_summary_invalid', `分片 ${shard.index} run_summary 缺少布尔 success 标记`, { scope, shard: shard.index })
    } else if (summary.success === false) {
      recordIssue(errors, 'run_summary_failed', `分片 ${shard.index} run_summary 声明 success=false`, { scope, shard: shard.index })
    }
    if (!isObject(summary.counts)) {
      recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} run_summary 缺少 counts`, { scope, shard: shard.index })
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
        recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} run_summary.counts 缺少有效数值 ${key}`, {
          scope, shard: shard.index, field: key, reportedValue: reported, derivedValue: expectedValue,
        })
      } else if (reported !== expectedValue) {
        recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} run_summary.counts.${key}=${reported} 与报告记录统计 ${expectedValue} 不符`, {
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
    recordIssue(errors, 'report_missing_run_summary', `分片 ${shard.index} 报告缺少 run_summary`, { scope, shard: shard.index })
  }
  if (data.runComplete) {
    const completeSummary = data.runComplete.runSummary
    if (!isObject(completeSummary)) {
      recordIssue(errors, 'run_complete_missing_run_summary', `分片 ${shard.index} 报告 run_complete 缺少 runSummary`, { scope, shard: shard.index })
    } else {
      if (typeof completeSummary.success !== 'boolean') {
        recordIssue(errors, 'run_summary_invalid', `分片 ${shard.index} run_complete.runSummary 缺少布尔 success 标记`, { scope, shard: shard.index })
      } else {
        if (completeSummary.success === false) {
          recordIssue(errors, 'run_summary_failed', `分片 ${shard.index} run_complete.runSummary 声明 success=false`, { scope, shard: shard.index })
        }
        if (typeof data.runComplete.success === 'boolean' && data.runComplete.success !== completeSummary.success) {
          recordIssue(errors, 'run_summary_run_complete_mismatch', `分片 ${shard.index} run_complete.success=${String(data.runComplete.success)} 与 runSummary.success=${String(completeSummary.success)} 不一致`, {
            scope, shard: shard.index,
          })
        }
      }
      if (!isObject(completeSummary.counts)) {
        recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} run_complete.runSummary 缺少 counts`, { scope, shard: shard.index })
      } else {
        for (const [key, expected] of runSummaryExpected) {
          const reported = completeSummary.counts[key]
          if (typeof reported !== 'number' || !Number.isFinite(reported)) {
            recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} run_complete.runSummary.counts 缺少有效数值 ${key}`, {
              scope, shard: shard.index, field: key, reportedValue: reported, derivedValue: expected,
            })
          } else if (reported !== expected) {
            recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} run_complete.runSummary.counts.${key}=${reported} 与报告记录统计 ${expected} 不符`, {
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
              recordIssue(errors, 'run_summary_counts_mismatch', `分片 ${shard.index} runSummary.counts.${key}=${summaryValue} 与 run_complete.counts 对应值 ${completeValue} 不一致`, {
                scope, shard: shard.index, field: key, summaryValue, completeValue,
              })
            }
          }
        }
        for (const summary of data.runSummaries) {
          if (typeof summary.success === 'boolean' && typeof completeSummary.success === 'boolean' && summary.success !== completeSummary.success) {
            recordIssue(errors, 'run_summary_run_complete_mismatch', `分片 ${shard.index} 独立 run_summary.success=${String(summary.success)} 与 run_complete.runSummary.success=${String(completeSummary.success)} 不一致`, {
              scope, shard: shard.index,
            })
          }
          if (!isObject(summary.counts)) continue
          for (const key of summaryCountKeys) {
            const independent = summary.counts[key]
            const embedded = completeSummary.counts[key]
            if (typeof independent === 'number' && typeof embedded === 'number' && independent !== embedded) {
              recordIssue(errors, 'run_summary_run_complete_mismatch', `分片 ${shard.index} 独立 run_summary.counts.${key}=${independent} 与 run_complete.runSummary.counts.${key}=${embedded} 不一致`, {
                scope, shard: shard.index, field: key, independent, embedded,
              })
            }
          }
        }
      }
    }
  }
  if (!data.runCompleteSeen) {
    recordIssue(errors, 'report_incomplete', `分片 ${shard.index} 报告缺少 run_complete（报告不完整或被截断）`, { scope, shard: shard.index })
  } else if (lastType !== 'run_complete') {
    recordIssue(errors, 'report_extra_after_complete', `分片 ${shard.index} 报告最后一行不是 run_complete（实际为 ${String(lastType)}）`, { scope, shard: shard.index })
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
  const strictNonPass = scope === 'baseline' ? true : hasBaseline && runFormalEligible
  const warn = (issue: VerifyIssue) => warnings.push({ scope, ...issue })
  const SUCCESS_STATUS = /^(?:pass|passed|ok|success|succeeded|complete|completed|done|finished)$/
  const FAILURE_STATUS = /(?:fail|crash|error|timeout|timed[- ]?out|timedout|cancel|abort|interrupt|incomplete|running|pending|queued|stopped)/

  // Manifest-level status, completion, exit code, verification and cleanup checks.
  if (manifest.complete === undefined) {
    push({ code: 'manifest_incomplete', message: 'manifest 缺少 complete 完成标记' })
  } else if (manifest.complete !== true) {
    push({ code: 'manifest_incomplete', message: 'manifest 标记 complete=false，运行尚未完成' })
  }
  if (manifest.exitCode === null) {
    // missing/invalid exitCode already recorded during manifest parsing
  } else if (manifest.exitCode !== 0) {
    push({ code: 'manifest_nonzero_exit', message: `manifest 顶层进程退出码为 ${manifest.exitCode}`, exitCode: manifest.exitCode })
  }
  if (manifest.status === null) {
    push({ code: 'manifest_missing_status', message: 'manifest 缺少 status 状态' })
  } else {
    const status = manifest.status.toLowerCase()
    if (FAILURE_STATUS.test(status)) {
      push({ code: 'manifest_status_failed', message: `manifest 状态异常：${manifest.status}` })
    } else if (!SUCCESS_STATUS.test(status)) {
      push({ code: 'manifest_status_unknown', message: `manifest 状态无法识别：${manifest.status}` })
    }
  }
  if (manifest.raw.interruptedBy !== undefined && manifest.raw.interruptedBy !== null && text(manifest.raw.interruptedBy) !== null) {
    push({ code: 'manifest_interrupted', message: `manifest 记录运行被中断：${String(manifest.raw.interruptedBy)}` })
  }
  if (manifest.raw.errors !== undefined) {
    if (!Array.isArray(manifest.raw.errors)) {
      push({ code: 'manifest_invalid_errors', message: 'manifest errors 字段不是数组' })
    } else if (manifest.raw.errors.length > 0) {
      push({
        code: 'manifest_errors',
        message: `manifest errors 非空：${manifest.raw.errors.slice(0, 3).map(item => String(item)).join('; ')}`,
        errors: manifest.raw.errors.slice(0, 10),
      })
    }
  }
  if (manifest.verify !== null) {
    const verify = manifest.verify
    if (verify.ran === false && verify.skipped !== true) {
      push({ code: 'manifest_verify_failed', message: 'manifest verify 未执行且未标记诊断跳过' })
    }
    if (verify.passed === false) {
      push({ code: 'manifest_verify_failed', message: 'manifest verify.passed=false，独立校验失败' })
    } else if (verify.ran === true && verify.skipped !== true && verify.passed !== true) {
      push({ code: 'manifest_verify_failed', message: 'manifest verify 未标记 passed=true' })
    }
    if (typeof verify.exitCode === 'number' && verify.exitCode !== 0) {
      push({ code: 'manifest_verify_exit_nonzero', message: `manifest verify 进程退出码为 ${verify.exitCode}`, exitCode: verify.exitCode })
    }
    if (text(verify.error) !== null && verify.passed !== true) {
      push({ code: 'manifest_verify_failed', message: `manifest verify 记录错误：${String(verify.error)}` })
    }
  }
  if (manifest.complete === true && (manifest.raw.cleanup === undefined || manifest.raw.cleanup === null)) {
    push({ code: 'cleanup_missing', message: 'manifest 缺少 cleanup 清理状态' })
  }
  if (manifest.complete === true && !Array.isArray(manifest.raw.cleanups)) {
    push({ code: 'cleanup_missing', message: 'manifest 缺少 cleanups 清理记录数组' })
  }
  let cleanupReported = false
  if (isCleanupFailure(manifest.cleanup)) {
    cleanupReported = true
    push({ code: 'cleanup_failed', message: 'manifest 记录清理失败', detail: manifest.cleanup })
  }
  if (!cleanupReported && Array.isArray(manifest.raw.cleanups)) {
    for (const record of manifest.raw.cleanups) {
      if (!isObject(record)) continue
      if (record.blocking === false) continue
      if (record.ok !== true) {
        cleanupReported = true
        push({ code: 'cleanup_failed', message: `manifest 清理项失败：${String(record.name ?? 'unknown')}${record.detail ? `（${String(record.detail)}）` : ''}`, detail: record })
      }
    }
  }

  // Shard counts, indices, files and per-shard metadata.
  const seenShardIndexes = new Map<number, ShardManifest>()
  for (const shard of manifest.shards) {
    if (seenShardIndexes.has(shard.index)) {
      push({ code: 'duplicate_shard_index', message: `manifest 分片编号重复：${shard.index}`, shard: shard.index })
    } else {
      seenShardIndexes.set(shard.index, shard)
    }
    if (shard.files.length === 0) {
      push({ code: 'shard_without_files', message: `分片 ${shard.index} 没有分配任何文件`, shard: shard.index })
    }
    if (shard.total !== null && manifest.shardCount > 0 && shard.total !== manifest.shardCount) {
      push({ code: 'shard_total_mismatch', message: `分片 ${shard.index} total=${shard.total} 与 manifest shardCount=${manifest.shardCount} 不一致`, shard: shard.index })
    }
    if (shard.exitCode === null) {
      // shard_exit_code_missing already recorded during manifest parsing
    } else if (shard.exitCode !== 0) {
      push({ code: 'shard_nonzero_exit', message: `分片 ${shard.index} 子进程退出码为 ${shard.exitCode}`, shard: shard.index, exitCode: shard.exitCode })
    }
    if (shard.signal !== null) {
      push({ code: 'shard_signalled', message: `分片 ${shard.index} 子进程被信号终止：${shard.signal}`, shard: shard.index, signal: shard.signal })
    }
    if (shard.status === null) {
      push({ code: 'shard_missing_status', message: `分片 ${shard.index} 缺少 status 状态`, shard: shard.index })
    } else {
      const status = shard.status.toLowerCase()
      if (FAILURE_STATUS.test(status)) {
        push({ code: 'shard_status_failed', message: `分片 ${shard.index} 状态异常：${shard.status}`, shard: shard.index })
      } else if (!SUCCESS_STATUS.test(status)) {
        push({ code: 'shard_status_unknown', message: `分片 ${shard.index} 状态无法识别：${shard.status}`, shard: shard.index })
      }
    }
    if (manifest.complete === true && shard.cleanupOk === undefined && (shard.cleanup === undefined || shard.cleanup === null)) {
      push({ code: 'cleanup_missing', message: `分片 ${shard.index} 缺少清理状态`, shard: shard.index })
    }
    if (shard.cleanupOk === false || isCleanupFailure(shard.cleanup)) {
      push({ code: 'cleanup_failed', message: `分片 ${shard.index} 记录清理失败`, shard: shard.index, detail: shard.cleanup ?? shard.cleanupOk })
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
        push({ code: 'missing_shard', message: `缺少分片 ${index}/${manifest.shardCount}（已登记编号：${indexes.join(', ') || '无'}）`, shard: index })
      }
    }
    for (const index of indexes) {
      if (!expected.has(index)) {
        push({ code: 'extra_shard', message: `分片编号 ${index} 超出 shardCount=${manifest.shardCount} 的连续编号范围`, shard: index })
      }
    }
  }

  // File assignment coverage.
  const assignedFiles = new Map<string, number>()
  for (const shard of manifest.shards) {
    for (const file of shard.files) {
      const owner = assignedFiles.get(file)
      if (owner !== undefined) {
        push({ code: 'duplicate_file_assignment', message: `文件被多个分片重复分配：${file}（分片 ${owner} 与 ${shard.index}）`, file, shards: [owner, shard.index] })
      } else {
        assignedFiles.set(file, shard.index)
      }
    }
  }
  for (const file of manifest.fileSet) {
    if (!assignedFiles.has(file)) {
      push({ code: 'missing_file', message: `manifest 文件未被任何分片执行：${file}`, file })
    }
  }
  for (const file of assignedFiles.keys()) {
    if (!manifest.fileSet.has(file)) {
      push({ code: 'extra_file', message: `分片包含 manifest 未登记的文件：${file}`, file })
    }
  }
  const seenReportFiles = new Map<string, number>()
  for (const shard of manifest.shards) {
    if (shard.reportFileResolved.length === 0) continue
    const owner = seenReportFiles.get(shard.reportFileResolved)
    if (owner !== undefined) {
      push({ code: 'duplicate_report_file', message: `多个分片引用同一报告文件：${shard.reportFileResolved}`, shards: [owner, shard.index] })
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
        push({ code: 'report_extra_file', message: `分片 ${shard.index} 报告 file_start 包含未分配文件 ${record}`, shard: shard.index, file: record })
      }
    }
    const starts = new Set(report.fileStarts)
    const completes = new Set(report.fileCompletes.keys())
    for (const file of shard.files) {
      if (!starts.has(file)) {
        push({ code: 'file_events_missing', message: `分片 ${shard.index} 报告缺少文件开始事件：${file}`, shard: shard.index, file })
      }
      if (!completes.has(file)) {
        push({ code: 'file_events_missing', message: `分片 ${shard.index} 报告缺少文件结束事件（文件未执行完毕）：${file}`, shard: shard.index, file })
      }
    }
    for (const file of completes) {
      if (!shard.files.includes(file)) {
        push({ code: 'report_extra_file', message: `分片 ${shard.index} 报告包含未分配文件的结束事件：${file}`, shard: shard.index, file })
      }
      const info = report.fileCompletes.get(file)!
      if (info.outcome === 'fail' || info.outcome === 'timeout' || info.outcome === 'cancelled') {
        inspection.hasFailures = true
      }
    }
    for (const file of report.fileSummaries.keys()) {
      if (!shard.files.includes(file)) {
        push({ code: 'report_extra_file', message: `分片 ${shard.index} 报告包含未分配文件的汇总：${file}`, shard: shard.index, file })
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
            message: `分片 ${shard.index} 文件 ${file} 汇总缺少字段 ${key}`,
            shard: shard.index, file, field: key, derivedValue: expected,
          })
          continue
        }
        if (summary.counts[key] !== expected) {
          push({
            code: 'report_counts_mismatch',
            message: `分片 ${shard.index} 文件 ${file} 汇总 ${key}=${summary.counts[key]} 与报告用例统计 ${expected} 不符`,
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
            message: `分片 ${shard.index} 文件 ${file} file_summary.success=${summary.success} 与文件结局 outcome=${completeForFile.outcome} 不一致`,
            shard: shard.index, file, summarySuccess: summary.success, outcome: completeForFile.outcome,
          })
        }
      }
      if (summary.success === false && completeForFile && completeForFile.outcome === 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `分片 ${shard.index} 文件 ${file} file_summary.success=false 但文件结局通过`, shard: shard.index, file })
      }
    }
    // File complete consistency per file.
    for (const [file, complete] of report.fileCompletes) {
      const fileCases = (recordsByFile.get(file) ?? []).filter(record => record.kind === 'test')
      const failing = fileCases.filter(record => record.outcome === 'fail' || record.outcome === 'timeout' || record.outcome === 'cancelled')
      if (failing.length > 0 && complete.outcome === 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `分片 ${shard.index} 文件 ${file} 存在失败用例但 file_complete 标记通过`, shard: shard.index, file })
      }
      if (complete.passed && complete.outcome !== 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `分片 ${shard.index} 文件 ${file} passed=true 与 outcome=${complete.outcome} 矛盾`, shard: shard.index, file })
      }
      if (!complete.passed && complete.outcome === 'pass') {
        push({ code: 'file_outcome_inconsistent', message: `分片 ${shard.index} 文件 ${file} passed=false 与 outcome=pass 矛盾`, shard: shard.index, file })
      }
      if (complete.outcome === 'fail' || complete.outcome === 'timeout' || complete.outcome === 'cancelled') {
        // A file can fail without individual failing cases (e.g. import error or hook).
        if (failing.length === 0) inspection.hasFailures = true
        inspection.hasNonPass = true
        push({ code: 'file_failed', message: `分片 ${shard.index} 文件 ${file} 执行失败（outcome=${complete.outcome}）`, shard: shard.index, file, outcome: complete.outcome, error: complete.error ?? undefined })
      } else if (complete.outcome === 'skip' || complete.outcome === 'todo') {
        inspection.hasNonPass = true
        const code = complete.outcome === 'skip' ? 'file_skipped' : 'file_todo'
        const message = `分片 ${shard.index} 文件 ${file} 结局为 ${complete.outcome}`
        if (strictNonPass) push({ code, message, shard: shard.index, file, outcome: complete.outcome })
        else warn({ code, message, shard: shard.index, file, outcome: complete.outcome })
      }
      if (complete.signal !== null) {
        push({ code: 'file_signalled', message: `分片 ${shard.index} 文件 ${file} 子进程被信号终止：${complete.signal}`, shard: shard.index, file, signal: complete.signal })
      }
      if (complete.exitCode !== null && complete.exitCode !== 0) {
        push({ code: 'file_nonzero_exit', message: `分片 ${shard.index} 文件 ${file} 执行退出码为 ${complete.exitCode}`, shard: shard.index, file, exitCode: complete.exitCode })
      }
      // Every completed file must carry its file_summary from the runner.
      if (!report.fileSummaries.has(file)) {
        push({ code: 'file_events_missing', message: `分片 ${shard.index} 文件结束缺少 file_summary：${file}`, shard: shard.index, file })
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
        push({ code: 'report_counts_mismatch', message: `分片 ${shard.index} run_complete 缺少 counts`, shard: shard.index })
      } else {
        for (const [key, expected] of Object.entries(derived)) {
          const value = counts[key]
          if (value === undefined) {
            push({ code: 'report_counts_mismatch', message: `分片 ${shard.index} run_complete.counts 缺少 ${key}`, shard: shard.index, field: key })
            continue
          }
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            push({ code: 'report_counts_mismatch', message: `分片 ${shard.index} run_complete.counts.${key} 不是有效数值`, shard: shard.index, field: key, reportedValue: value, derivedValue: expected })
            continue
          }
          if (value !== expected) {
            push({ code: 'report_counts_mismatch', message: `分片 ${shard.index} run_complete.counts.${key}=${String(value)} 与报告记录统计 ${expected} 不符`, shard: shard.index, field: key, reportedValue: value, derivedValue: expected })
          }
        }
      }
      if (complete.success === true && (derived.failed > 0 || derived.cancelled > 0 || derived.timedOut > 0 || [...report.fileCompletes.values()].some(entry => entry.outcome === 'fail' || entry.outcome === 'timeout' || entry.outcome === 'cancelled'))) {
        push({ code: 'run_success_inconsistent', message: `分片 ${shard.index} run_complete.success=true 但存在失败、取消或超时`, shard: shard.index })
      }
      if (!Array.isArray(complete.files)) {
        push({ code: 'run_complete_missing_files', message: `分片 ${shard.index} run_complete 缺少 files 数组`, shard: shard.index })
      } else if (complete.files.length === 0) {
        push({ code: 'run_complete_missing_files', message: `分片 ${shard.index} run_complete.files 为空`, shard: shard.index })
      } else {
        const invalidEntries = complete.files.filter((value: unknown) => typeof value !== 'string' || value.length === 0)
        if (invalidEntries.length > 0) {
          push({ code: 'report_invalid_file_record', message: `分片 ${shard.index} run_complete.files 含非字符串条目`, shard: shard.index })
        }
        const normalizedFiles = complete.files
          .filter((value: unknown): value is string => typeof value === 'string' && value.length > 0)
          .map(file => normalizeReportPath(file, manifest.root))
        const completedSet = new Set(normalizedFiles)
        if (completedSet.size !== normalizedFiles.length) {
          push({ code: 'duplicate_run_complete_file', message: `分片 ${shard.index} run_complete.files 含重复文件`, shard: shard.index })
        }
        for (const file of shard.files) {
          if (!completedSet.has(file)) {
            push({ code: 'file_events_missing', message: `分片 ${shard.index} run_complete.files 缺少文件：${file}`, shard: shard.index, file })
          }
        }
        for (const file of completedSet) {
          if (!shard.files.includes(file)) {
            push({ code: 'report_extra_file', message: `分片 ${shard.index} run_complete.files 包含未分配文件：${file}`, shard: shard.index, file })
          }
        }
        for (const file of report.fileCompletes.keys()) {
          if (!completedSet.has(file)) {
            push({ code: 'file_events_missing', message: `分片 ${shard.index} run_complete.files 缺少实际完成文件：${file}`, shard: shard.index, file })
          }
        }
        for (const file of completedSet) {
          if (!report.fileCompletes.has(file)) {
            push({ code: 'report_extra_file', message: `分片 ${shard.index} run_complete.files 声明了无 file_complete 的文件：${file}`, shard: shard.index, file })
          }
        }
      }
    }

    // Duplicate identity and global collection.
    for (const record of report.cases) {
      const key = caseIdentityKey(record)
      if (inspection.cases.has(key)) {
        push({ code: 'duplicate_case', message: `用例重复出现：${record.file} :: ${record.fullName}（${record.line}:${record.column} #${record.occurrence}）`, file: record.file, fullName: record.fullName, line: record.line, column: record.column, occurrence: record.occurrence, shard: shard.index })
      } else {
        inspection.cases.set(key, record)
      }
      allCases.push(record)
    }
    for (const record of report.suites) {
      const key = caseIdentityKey(record)
      if (inspection.suites.has(key)) {
        push({ code: 'duplicate_suite', message: `测试套件重复出现：${record.file} :: ${record.fullName}（${record.line}:${record.column} #${record.occurrence}）`, file: record.file, fullName: record.fullName, line: record.line, column: record.column, occurrence: record.occurrence, shard: shard.index })
      } else {
        inspection.suites.set(key, record)
      }
      allSuites.push(record)
    }
    for (const [file, complete] of report.fileCompletes) {
      if (inspection.fileCompletes.has(file)) {
        push({ code: 'duplicate_file_complete', message: `多个分片报告同一文件结束事件：${file}`, file })
      } else {
        inspection.fileCompletes.set(file, complete)
      }
    }
    for (const [file, summary] of report.fileSummaries) {
      if (inspection.fileSummaries.has(file)) {
        push({ code: 'duplicate_file_summary', message: `多个分片报告同一文件汇总：${file}`, file })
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
      push({ code: 'test_failed', message: `用例失败：${record.file} :: ${record.fullName}（${record.line}:${record.column} #${record.occurrence}）`, file: record.file, fullName: record.fullName, path: record.path, line: record.line, column: record.column, occurrence: record.occurrence, error: record.error ?? undefined })
    } else if (record.outcome === 'skip') {
      counts.skipped++
      inspection.hasNonPass = true
      const message = `用例被跳过：${record.file} :: ${record.fullName}`
      if (scope === 'run' && !strictNonPass) warn({ code: 'test_skipped', message, file: record.file, fullName: record.fullName })
      else push({ code: 'test_skipped', message: scope === 'baseline' ? `基线${message}` : `正式运行${message}`, file: record.file, fullName: record.fullName })
    } else if (record.outcome === 'todo') {
      counts.todo++
      inspection.hasNonPass = true
      const message = `用例标记待办：${record.file} :: ${record.fullName}`
      if (scope === 'run' && !strictNonPass) warn({ code: 'test_todo', message, file: record.file, fullName: record.fullName })
      else push({ code: 'test_todo', message: scope === 'baseline' ? `基线${message}` : `正式运行${message}`, file: record.file, fullName: record.fullName })
    } else if (record.outcome === 'cancelled') {
      counts.cancelled++
      inspection.hasFailures = true
      inspection.hasNonPass = true
      push({ code: 'test_cancel', message: `用例被取消：${record.file} :: ${record.fullName}（${record.line}:${record.column} #${record.occurrence}）`, file: record.file, fullName: record.fullName, path: record.path, line: record.line, column: record.column, occurrence: record.occurrence })
    } else if (record.outcome === 'timeout') {
      counts.timedOut++
      inspection.hasFailures = true
      inspection.hasNonPass = true
      push({ code: 'test_timeout', message: `用例超时：${record.file} :: ${record.fullName}（${record.line}:${record.column} #${record.occurrence}）`, file: record.file, fullName: record.fullName, path: record.path, line: record.line, column: record.column, occurrence: record.occurrence })
    }
  }
  for (const record of allSuites) {
    if (record.outcome === 'pass') continue
    inspection.hasNonPass = true
    const message = `测试套件 ${record.fullName} 结局为 ${record.outcome}（${record.file}）`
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
    push({ code: 'same_run_id', message: `当前运行与基线的 runId 相同：${run.runId}，禁止用同一运行互为基线` })
  }
  for (const file of baseline.fileSet) {
    if (!run.fileSet.has(file)) {
      push({ code: 'missing_file', message: `当前运行 manifest 缺少基线文件：${file}`, file })
    }
  }
  for (const file of run.fileSet) {
    if (!baseline.fileSet.has(file)) {
      push({ code: 'extra_file', message: `当前运行 manifest 包含基线没有的文件：${file}`, file })
    }
  }
  for (const file of [...baseline.fileSet].filter(file => run.fileSet.has(file)).sort()) {
    const baselineHash = baseline.fileHashMap.get(file) ?? baseline.files.find(entry => entry.path === file)?.hash ?? null
    const runHash = run.fileHashMap.get(file) ?? run.files.find(entry => entry.path === file)?.hash ?? null
    if (baselineHash === null) {
      push({ code: 'baseline_missing_file_hash', message: `基线 manifest 缺少文件哈希：${file}`, file, scope: 'baseline' })
    }
    if (runHash === null) {
      push({ code: 'missing_file_hash', message: `当前运行 manifest 缺少文件哈希：${file}`, file })
    }
    if (baselineHash !== null && runHash !== null && baselineHash !== runHash) {
      push({ code: 'file_hash_mismatch', message: `文件哈希与基线不一致：${file}（基线 ${baselineHash}，当前 ${runHash}）`, file, baselineHash, runHash })
    }
  }

  const requiredKeys: Array<'node' | 'platform' | 'arch' | 'productDigest'> = ['node', 'platform', 'arch', 'productDigest']
  for (const key of requiredKeys) {
    const runValue = run.identity[key]
    const baselineValue = baseline.identity[key]
    if (!runValue) push({ code: 'environment_missing_field', message: `当前运行 manifest environment 缺少 ${key}`, field: key })
    if (!baselineValue) push({ code: 'baseline_environment_missing_field', message: `基线 manifest environment 缺少 ${key}`, field: key, scope: 'baseline' })
    if (runValue && baselineValue && runValue !== baselineValue) {
      push({ code: 'environment_mismatch', message: `环境字段 ${key} 与基线不一致（基线 ${baselineValue}，当前 ${runValue}）`, field: key, baselineValue, runValue })
    }
  }
  const optionalKeys: Array<'browser' | 'browserVersion' | 'depsHash' | 'commit'> = ['browser', 'browserVersion', 'depsHash', 'commit']
  for (const key of optionalKeys) {
    const runValue = run.identity[key]
    const baselineValue = baseline.identity[key]
    if (runValue === undefined && baselineValue === undefined) continue
    if (runValue === undefined || baselineValue === undefined) {
      push({ code: 'environment_missing_field', message: `环境字段 ${key} 仅一方提供（基线 ${baselineValue ?? '缺失'}，当前 ${runValue ?? '缺失'}）`, field: key, baselineValue, runValue })
      continue
    }
    if (runValue !== baselineValue) {
      push({ code: 'environment_mismatch', message: `环境字段 ${key} 与基线不一致（基线 ${baselineValue}，当前 ${runValue}）`, field: key, baselineValue, runValue })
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
          message: `缺少基线用例：${baselineRecord.file} :: ${baselineRecord.fullName}（${baselineRecord.line}:${baselineRecord.column} #${baselineRecord.occurrence}，基线结局 ${baselineRecord.outcome}）`,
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
          message: `出现基线不存在的用例：${runRecord.file} :: ${runRecord.fullName}（${runRecord.line}:${runRecord.column} #${runRecord.occurrence}，当前结局 ${runRecord.outcome}）`,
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
          message: `用例结局变化：${runRecord.file} :: ${runRecord.fullName}（${runRecord.line}:${runRecord.column} #${runRecord.occurrence}）${baselineRecord.outcome} -> ${runRecord.outcome}`,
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
      push({ code: 'missing_file', message: `当前运行报告缺少文件结束事件：${file}`, file })
      continue
    }
    const baselineRecord = baseline.fileCompletes.get(file)!
    const runRecord = run.fileCompletes.get(file)!
    if (baselineRecord.outcome !== runRecord.outcome) {
      push({
        code: 'file_outcome_changed',
        message: `文件结局变化：${file} ${baselineRecord.outcome} -> ${runRecord.outcome}`,
        file,
        from: baselineRecord.outcome,
        to: runRecord.outcome,
      })
    }
  }
  for (const file of run.fileCompletes.keys()) {
    if (!baseline.fileCompletes.has(file)) {
      push({ code: 'extra_file', message: `当前运行报告包含基线没有的文件结束事件：${file}`, file })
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
    errors.push({ code: 'baseline_required', message: '正式等价验收必须提供可信基目录 --baseline，不能仅做诊断校验', scope: 'run' })
  }
  const hasBaseline = baselineDir !== undefined
  const runInspection = inspectRun(runDir, 'run', hasBaseline || options.formal === true).inspection
  errors.push(...runInspection.errors)
  warnings.push(...runInspection.warnings)

  const runAssessment = runInspection.manifest ? assessRunFormality(runInspection.manifest) : null
  const runFormalEligible = runAssessment?.formal === true
  const runNotFormalReasons = runAssessment?.reasons ?? []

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
        message: '基线运行未达到全部通过（含失败、跳过、待办、取消、超时或不完整/结构错误），不能作为可信基准',
        scope: 'baseline',
        counts: baselineInspection.counts,
        hasFailures: baselineInspection.hasFailures,
      })
    }
    if (baselineInspection.errors.length > 0) baselineFormalEligible = false
  }

  // The current run must also be qualified before any formal equivalence verdict.
  if (runInspection.manifest && !runFormalEligible && (options.formal || hasBaseline)) {
    const detail = runNotFormalReasons.length > 0 ? runNotFormalReasons.join('；') : 'manifest 未声明正式资格'
    if (options.formal) {
      errors.push({
        code: 'run_not_formal',
        message: `显式要求正式等价验收，但当前运行不是正式运行（${detail}）；诊断/并发运行不得升级为正式等价结果`,
        scope: 'run',
        reasons: runNotFormalReasons,
      })
    } else {
      warnings.push({
        code: 'run_not_formal',
        message: `当前运行为非正式运行（${detail}）；已按诊断对照处理，不构成正式等价验收结论`,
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
        message: '未提供 --baseline：本次仅验证报告结构与失败标记，不证明与串行基线等价，不作为正式验收依据',
        scope: 'run',
      })
    }
  } else if (comparison === 'diagnostic') {
    warnings.push({
      code: 'diagnostic_comparison',
      message: '本次基线对照仅为诊断对照：当前运行或基线不具备正式等价资格，不证明正式等价，不作为正式验收依据',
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
  console.log('用法: node scripts/browser-test-verify.ts --run <runDir> [--baseline <baselineRunDir>] [--formal] [--json]')
  console.log('  校验浏览器测试分片/并发运行的 manifest、JSONL 报告、文件分片覆盖、用例等价性与清理状态。')
  console.log('  正式等价（comparison=formal、equivalent=true）要求当前运行为正式运行，且基线为独立、完整、全绿、同输入的正式串行基线。')
  console.log('  当前运行为诊断/并发等非正式运行或基线不合格时：不输出正式等价。')
  console.log('    - 未传 --formal 且提供基线：执行诊断对照，差异列在 differences，comparison=diagnostic、equivalent=false、verdict=diagnostic。')
  console.log('    - 显式 --formal：要求当前运行与基线均具备正式资格，不合格输入非零拒绝（错误码如 run_not_formal / wrong_baseline_mode）。')
  console.log('  未提供 --baseline：仅做结构与失败标记诊断，comparison=diagnostic、equivalent=false。')
  console.log('  --formal 强制要求 --baseline，避免把无基线诊断误当正式等价验收。')
  console.log('  退出码: 0 结构有效且无差异（仅正式等价时 equivalent=true，诊断结论始终非正式）；')
  console.log('          1 校验失败、输入不具备正式资格，或诊断对照存在差异；2 参数错误。')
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
    console.error(`参数错误：${error instanceof Error ? error.message : String(error)}`)
    printUsage()
    process.exitCode = 2
    return
  }
  if (values.help) {
    printUsage()
    return
  }
  if (!values.run || values.run.trim().length === 0) {
    console.error('参数错误：缺少 --run <runDir>')
    printUsage()
    process.exitCode = 2
    return
  }
  if (values.baseline !== undefined && values.baseline.trim().length === 0) {
    console.error('参数错误：--baseline 不能为空')
    process.exitCode = 2
    return
  }
  if (values.formal && !values.baseline) {
    console.error('参数错误：--formal 必须同时提供 --baseline <baselineRunDir>')
    printUsage()
    process.exitCode = 2
    return
  }
  let outcome: VerifyOutcome
  try {
    outcome = verifyRun({ runDir: values.run, baselineDir: values.baseline, formal: values.formal })
  } catch (error) {
    const issue: VerifyIssue = { code: 'verify_internal_error', message: `校验器内部错误：${error instanceof Error ? error.stack ?? error.message : String(error)}` }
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
        runNotFormalReasons: ['校验器内部错误'],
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
    const headline = summary.verdict === 'failed'
      ? '失败'
      : summary.verdict === 'equivalent'
        ? '等价通过（正式验收）'
        : summary.baselineDir !== null
          ? (summary.differences.length > 0
            ? '诊断对照完成：存在差异（非正式，不证明等价，不作为正式验收）'
            : '诊断对照完成：未发现差异（非正式，不证明等价，不作为正式验收）')
          : '诊断检查完成（未提供基线，不证明等价，不作为正式验收）'
    console.log(`浏览器测试报告校验：${headline}`)
    console.log(`运行目录：${summary.runDir}${summary.baselineDir ? `\n基线目录：${summary.baselineDir}` : ''}`)
    const run = summary.run
    console.log(`runId=${run.runId ?? '?'} mode=${run.mode ?? '?'} shards=${run.shardCount ?? '?'} files=${run.files.expected ?? '?'}/${run.files.completed}`)
    console.log(`用例：总数 ${run.counts.cases} 通过 ${run.counts.passed} 失败 ${run.counts.failed} 跳过 ${run.counts.skipped} 待办 ${run.counts.todo} 取消 ${run.counts.cancelled} 超时 ${run.counts.timedOut} 套件 ${run.counts.suites} 文件 ${run.counts.files}`)
    for (const shard of run.shards) {
      console.log(`  分片 ${shard.index}: files=${shard.files} cases=${shard.cases} suites=${shard.suites} exit=${shard.exitCode ?? '?'} outcomes=${JSON.stringify(shard.fileOutcomes)}`)
    }
    if (summary.baseline) {
      const baseline = summary.baseline
      console.log(`基线 runId=${baseline.runId ?? '?'} 用例 ${baseline.counts.cases} 通过 ${baseline.counts.passed} 失败 ${baseline.counts.failed}`)
    }
    if (summary.comparison === 'diagnostic' && summary.differences.length > 0) {
      console.log(`差异（${summary.differences.length}）：`)
      for (const difference of summary.differences) console.log(`  [${difference.code}] ${difference.message}`)
    }
    if (summary.warnings.length > 0) {
      console.log(`警告（${summary.warnings.length}）：`)
      for (const warning of summary.warnings) console.log(`  [${warning.code}] ${warning.message}`)
    }
    if (summary.errors.length > 0) {
      console.log(`错误（${summary.errors.length}）：`)
      for (const error of summary.errors) console.log(`  [${error.code}] ${error.message}`)
    }
  }
  process.exitCode = outcome.exitCode
}

if (process.argv[1] && canonicalFilesystemPath(process.argv[1]) === canonicalFilesystemPath(fileURLToPath(import.meta.url))) main()
