/**
 * Aggregates CI smoke observation records without any remote calls or runner
 * execution. Input is a JSON array of observation records. Only records with
 * `source: "github-actions"` are eligible; local records are counted and
 * excluded.
 *
 * Structural/schema errors reject the whole input (exit 1). Records that are
 * structurally valid but fail smoke evidence rules (config identity, file
 * selection, positive case count, duration/result/cleanup/artifact consistency,
 * reused sample/workflow IDs) are retained as invalid evidence: they stay
 * visible in totals, invalid record items, and failure reporting, and they
 * always block promotion.
 *
 * Exit codes: 0 success, 1 invalid input/config or unreadable file, 2 usage.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveSmokeConfigIdentity } from './smoke-config.ts'

export const SMOKE_OBSERVATION_SCHEMA_VERSION = 1
export const SMOKE_OBSERVATION_KIND = 'octoday-smoke-observation'
export const SMOKE_BUDGET_MS = 90_000
export const MIN_PROMOTION_SAMPLES = 20
export const MIN_PROMOTION_COMMITS = 2
export const MAX_INPUT_BYTES = 16 * 1024 * 1024
export const MAX_RETRIES = 100
/**
 * Upper bound for reported smoke case counts. The fixed 3-5 file smoke
 * selection currently has 8 cases; 1000 leaves generous headroom for future
 * manifests (about 200-333 cases per file) while rejecting absurd or corrupted
 * values such as Number.MAX_SAFE_INTEGER.
 */
export const MAX_SMOKE_CASE_COUNT = 1000

export type FirstResult = 'pass' | 'fail'
export type CleanupStatus = 'ok' | 'failed' | 'unknown'
export type ArtifactStatus = 'complete' | 'missing' | 'incomplete'

export interface ObservationRecord {
  source: 'github-actions'
  workflowRunId: string
  runAttempt: number
  commitSha: string
  triggeredAt: string
  event: string
  smokeConfigVersion: string
  runner: string
  browserVersion: string
  files: string[]
  caseCount: number
  firstResult: FirstResult
  failureStage?: string
  failureCategory?: string
  testDurationMs: number
  jobDurationMs: number
  cleanup: CleanupStatus
  artifact: ArtifactStatus
  retries?: number | unknown[]
  artifactUrl?: string
  retryCount: number
}

export interface FailureItem {
  workflowRunId: string
  runAttempt: number
  commitSha: string
  failureStage: string | null
  failureCategory: string | null
  classification: 'test' | 'infrastructure' | 'unexplained'
  cleanup: CleanupStatus
  artifact: ArtifactStatus
  invalidReasons?: string[]
}

export interface InvalidRecordItem {
  workflowRunId: string
  runAttempt: number
  commitSha: string
  smokeConfigVersion: string
  firstResult: FirstResult
  cleanup: CleanupStatus
  artifact: ArtifactStatus
  selected: boolean
  reasons: string[]
}

export interface InvalidRecordSummary {
  total: number
  selected: number
  records: InvalidRecordItem[]
  byReason: Record<string, number>
}

export interface OtherVersionIssue {
  workflowRunId: string
  runAttempt: number
  commitSha: string
  smokeConfigVersion: string
  firstResult: FirstResult
  cleanup: CleanupStatus
  artifact: ArtifactStatus
  failureStage: string | null
  failureCategory: string | null
  classification: 'test' | 'infrastructure' | 'unexplained' | null
  selected: false
  kinds: string[]
  invalidReasons?: string[]
}

export interface OtherVersionFailures {
  total: number
  firstFail: number
  retryFail: number
  cleanupFailed: number
  cleanupUnknown: number
  missingArtifacts: number
  incompleteArtifacts: number
  unexplainedFailures: number
  items: OtherVersionIssue[]
}

export interface ObservationAnalysis {
  schemaVersion: number
  kind: string
  generatedAt: string
  source: 'github-actions'
  selectedConfigVersion: string | null
  availableConfigVersions: string[]
  totals: {
    inputRecords: number
    eligibleGithubRecords: number
    excludedLocal: number
    excludedOtherVersions: number
    selectedRecords: number
    selectedFirstAttempts: number
    selectedRetryAttempts: number
    validFirstAttempts: number
    invalidRecords: number
    invalidSelectedRecords: number
    invalidFirstAttempts: number
    retryAttempts: number
    uniqueCommits: number
    firstPass: number
    firstFail: number
    infrastructureFailures: number
    testFailures: number
    unexplainedFailures: number
    cleanupFailed: number
    cleanupUnknown: number
    missingArtifacts: number
    incompleteArtifacts: number
    otherVersionFailures: number
  }
  validFirstAttempts: number
  uniqueCommits: number
  commits: string[]
  firstAttempts: { total: number; pass: number; fail: number; passRate: number }
  firstPass: number
  firstFail: number
  invalidRecords: number
  invalid: InvalidRecordSummary
  excludedOtherVersionFailures: number
  otherVersionFailures: OtherVersionFailures
  failures: {
    total: number
    test: number
    infrastructure: number
    unexplained: number
    byStage: Record<string, number>
    byCategory: Record<string, number>
    items: FailureItem[]
  }
  cleanup: {
    ok: number
    failed: number
    unknown: number
    failures: Array<{ workflowRunId: string; runAttempt: number; commitSha: string; cleanup: CleanupStatus }>
  }
  artifacts: {
    complete: number
    incomplete: number
    missing: number
    missingItems: Array<{ workflowRunId: string; runAttempt: number; commitSha: string; artifact: ArtifactStatus }>
  }
  retries: {
    attempts: number
    workflowRuns: number
    pass: number
    fail: number
    firstAttemptRecordsReportingRetries: number
    reportedRetryCount: number
    records: Array<{
      workflowRunId: string
      runAttempt: number
      commitSha: string
      firstResult: FirstResult
      cleanup: CleanupStatus
      artifact: ArtifactStatus
      testDurationMs: number
      jobDurationMs: number
      invalidReasons?: string[]
    }>
  }
  durations: {
    unit: 'ms'
    test: { min: number | null; median: number | null; p95: number | null; max: number | null }
    job: { min: number | null; median: number | null; p95: number | null; max: number | null }
  }
  smokeBudget: {
    budgetMs: number
    withinCount: number
    withinRate: number
    passWithinCount: number
    passWithinRate: number
    within90sCount: number
    within90sRate: number
    passWithin90sCount: number
    passWithin90sRate: number
    passRateWithin90s: number
    passRateWithinBudget: number
  }
  recommended: boolean
  recommendation: 'promote' | 'hold'
  cleanupFailures: number
  missingArtifacts: number
  incompleteArtifacts: number
  infrastructureFailures: number
  testFailures: number
  unexplainedFailures: number
  promotion: {
    recommended: boolean
    reasons: string[]
    conditions: {
      minimumSamples: boolean
      multipleCommits: boolean
      zeroFirstFailures: boolean
      zeroUnexplainedInstability: boolean
      zeroCleanupFailures: boolean
      zeroMissingArtifacts: boolean
      zeroInvalidRecords: boolean
      zeroRetryFailures: boolean
      zeroOtherVersionFailures: boolean
    }
  }
}

interface EvidenceIssue {
  code: string
  message: string
}

export class ObservationError extends Error {
  exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.name = 'ObservationError'
    this.exitCode = exitCode
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validToken(value: string, maxLength: number): boolean {
  return value.length > 0 && value.length <= maxLength
    && value === value.trim()
    && !/[\u0000-\u001f\u007f]/.test(value)
}

function validIdentifier(value: string, maxLength: number): boolean {
  return value.length > 0 && value.length <= maxLength && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
}

function normalizedRelativeFile(value: string): boolean {
  if (value.length === 0 || value !== value.trim()) return false
  if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

function validIsoTimestamp(value: string): boolean {
  if (value.length === 0 || value.length > 64) return false
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false
  return Number.isFinite(Date.parse(value))
}

function parseRetries(item: Record<string, unknown>, label: string, errors: string[]): number {
  const retriesRaw = item.retries
  let retriesCount: number | null = null
  if (retriesRaw !== undefined && retriesRaw !== null) {
    if (typeof retriesRaw === 'number') {
      if (!Number.isSafeInteger(retriesRaw) || retriesRaw < 0 || retriesRaw > MAX_RETRIES) {
        errors.push(`${label}.retries must be an integer between 0 and ${MAX_RETRIES}`)
      } else {
        retriesCount = retriesRaw
      }
    } else if (Array.isArray(retriesRaw)) {
      if (retriesRaw.length > MAX_RETRIES) {
        errors.push(`${label}.retries must contain at most ${MAX_RETRIES} entries`)
      } else {
        retriesCount = retriesRaw.length
        retriesRaw.forEach((entry, index) => {
          const validEntry = typeof entry === 'string'
            ? entry.trim().length > 0 && entry.length <= 256 && !/[\u0000-\u001f\u007f]/.test(entry)
            : isRecord(entry)
          if (!validEntry) errors.push(`${label}.retries[${index}] must be a non-empty string or object`)
        })
      }
    } else {
      errors.push(`${label}.retries must be a non-negative integer or an array`)
    }
  }
  const retryCountRaw = item.retryCount
  let retryCountValue: number | null = null
  if (retryCountRaw !== undefined && retryCountRaw !== null) {
    if (typeof retryCountRaw !== 'number' || !Number.isSafeInteger(retryCountRaw) || retryCountRaw < 0 || retryCountRaw > MAX_RETRIES) {
      errors.push(`${label}.retryCount must be an integer between 0 and ${MAX_RETRIES}`)
    } else {
      retryCountValue = retryCountRaw
      if (retriesCount !== null && retriesCount !== retryCountValue) {
        errors.push(`${label}.retryCount (${retryCountValue}) does not match retries count (${retriesCount})`)
      }
    }
  }
  return retryCountValue ?? retriesCount ?? 0
}

export interface ParsedObservationInput {
  records: ObservationRecord[]
  excludedLocal: number
  errors: string[]
}

export function parseObservationRecords(raw: unknown): ParsedObservationInput {
  const errors: string[] = []
  const records: ObservationRecord[] = []
  let excludedLocal = 0
  if (!Array.isArray(raw)) {
    return { records, excludedLocal, errors: ['observation input must be a JSON array'] }
  }
  const seenKeys = new Set<string>()
  for (let index = 0; index < raw.length; index++) {
    const item = raw[index]
    const label = `records[${index}]`
    if (!isRecord(item)) {
      errors.push(`${label} must be an object`)
      continue
    }
    if (item.source === 'local') {
      excludedLocal++
      continue
    }
    if (item.source !== 'github-actions') {
      errors.push(`${label}.source must be "github-actions" (local records are excluded; missing or other sources are invalid)`)
      continue
    }
    const before = errors.length
    const workflowRaw = item.workflowRunId
    let workflowRunId = ''
    if (typeof workflowRaw === 'string') workflowRunId = workflowRaw.trim()
    else if (typeof workflowRaw === 'number') {
      if (!Number.isSafeInteger(workflowRaw) || workflowRaw <= 0) {
        errors.push(`${label}.workflowRunId must be a positive integer when numeric`)
      } else {
        workflowRunId = String(workflowRaw)
      }
    }
    if (!validIdentifier(workflowRunId, 80)) errors.push(`${label}.workflowRunId must be a non-empty identifier (letters, digits, dot, underscore, hyphen)`)
    const runAttempt = item.runAttempt
    if (typeof runAttempt !== 'number' || !Number.isSafeInteger(runAttempt) || runAttempt < 1) {
      errors.push(`${label}.runAttempt must be a safe integer >= 1`)
    }
    const commitRaw = item.commitSha
    if (typeof commitRaw !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(commitRaw.trim())) {
      errors.push(`${label}.commitSha must be a 7-64 character hexadecimal commit SHA`)
    }
    const commitSha = typeof commitRaw === 'string' ? commitRaw.trim().toLowerCase() : ''
    const triggeredAt = item.triggeredAt
    if (typeof triggeredAt !== 'string' || !validIsoTimestamp(triggeredAt)) {
      errors.push(`${label}.triggeredAt must be a parseable ISO date/time string with timezone`)
    }
    const event = typeof item.event === 'string' ? item.event.trim() : ''
    if (!validIdentifier(event, 64)) errors.push(`${label}.event must be a 1-64 character identifier`)
    const versionRaw = item.smokeConfigVersion
    let smokeConfigVersion = ''
    if (typeof versionRaw === 'string') smokeConfigVersion = versionRaw.trim()
    else if (typeof versionRaw === 'number' && Number.isFinite(versionRaw)) smokeConfigVersion = String(versionRaw)
    if (!validIdentifier(smokeConfigVersion, 64)) errors.push(`${label}.smokeConfigVersion must be a non-empty version identifier`)
    const runner = typeof item.runner === 'string' ? item.runner.trim() : ''
    if (!validToken(runner, 128)) errors.push(`${label}.runner must be a bounded non-empty printable string`)
    const browserVersion = typeof item.browserVersion === 'string' ? item.browserVersion.trim() : ''
    if (!validToken(browserVersion, 128)) errors.push(`${label}.browserVersion must be a bounded non-empty printable string`)
    const filesRaw = item.files
    const files: string[] = []
    if (!Array.isArray(filesRaw)) {
      errors.push(`${label}.files must be an array of normalized repository-relative paths`)
    } else {
      const seenFiles = new Set<string>()
      for (const entry of filesRaw) {
        if (typeof entry !== 'string' || !normalizedRelativeFile(entry)) {
          errors.push(`${label}.files contains an invalid path: ${JSON.stringify(entry)}`)
          continue
        }
        if (seenFiles.has(entry)) {
          errors.push(`${label}.files contains a duplicate path: ${entry}`)
          continue
        }
        seenFiles.add(entry)
        files.push(entry)
      }
      files.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    }
    const caseCount = item.caseCount
    if (typeof caseCount !== 'number' || !Number.isSafeInteger(caseCount) || caseCount < 0) {
      errors.push(`${label}.caseCount must be a non-negative integer`)
    }
    const firstResult = item.firstResult
    if (firstResult !== 'pass' && firstResult !== 'fail') {
      errors.push(`${label}.firstResult must be "pass" or "fail"`)
    }
    const failureStageRaw = item.failureStage
    let failureStage: string | undefined
    if (failureStageRaw !== undefined && failureStageRaw !== null) {
      if (typeof failureStageRaw !== 'string' || failureStageRaw.trim().length > 64 || /[\u0000-\u001f\u007f]/.test(failureStageRaw)) {
        errors.push(`${label}.failureStage must be a bounded string when present`)
      } else if (failureStageRaw.trim().length > 0) {
        failureStage = failureStageRaw.trim()
      }
    }
    const failureCategoryRaw = item.failureCategory
    let failureCategory: string | undefined
    if (failureCategoryRaw !== undefined && failureCategoryRaw !== null) {
      if (typeof failureCategoryRaw !== 'string' || failureCategoryRaw.trim().length > 64 || /[\u0000-\u001f\u007f]/.test(failureCategoryRaw)) {
        errors.push(`${label}.failureCategory must be a bounded string when present`)
      } else if (failureCategoryRaw.trim().length > 0) {
        failureCategory = failureCategoryRaw.trim()
      }
    }
    const testDurationMs = item.testDurationMs
    if (typeof testDurationMs !== 'number' || !Number.isFinite(testDurationMs) || testDurationMs < 0) {
      errors.push(`${label}.testDurationMs must be a finite number >= 0`)
    }
    const jobDurationMs = item.jobDurationMs
    if (typeof jobDurationMs !== 'number' || !Number.isFinite(jobDurationMs) || jobDurationMs < 0) {
      errors.push(`${label}.jobDurationMs must be a finite number >= 0`)
    }
    const cleanup = item.cleanup
    if (cleanup !== 'ok' && cleanup !== 'failed' && cleanup !== 'unknown') {
      errors.push(`${label}.cleanup must be "ok", "failed", or "unknown"`)
    }
    const artifact = item.artifact
    if (artifact !== 'complete' && artifact !== 'incomplete' && artifact !== 'missing') {
      errors.push(`${label}.artifact must be "complete", "incomplete", or "missing"`)
    }
    const retryCount = parseRetries(item, label, errors)
    const artifactUrlRaw = item.artifactUrl
    let artifactUrl: string | undefined
    if (artifactUrlRaw !== undefined && artifactUrlRaw !== null) {
      if (typeof artifactUrlRaw !== 'string' || artifactUrlRaw.length === 0 || artifactUrlRaw.length > 1024 || /[\u0000-\u001f\u007f]/.test(artifactUrlRaw)) {
        errors.push(`${label}.artifactUrl must be a bounded printable URL string when present`)
      } else {
        artifactUrl = artifactUrlRaw
      }
    }
    if (errors.length > before) continue
    const key = `${workflowRunId}\u0000${String(runAttempt)}\u0000${smokeConfigVersion}`
    if (seenKeys.has(key)) {
      errors.push(`${label} duplicates sample key workflowRunId="${workflowRunId}", runAttempt=${String(runAttempt)}, smokeConfigVersion="${smokeConfigVersion}"`)
      continue
    }
    seenKeys.add(key)
    const record: ObservationRecord = {
      source: 'github-actions',
      workflowRunId,
      runAttempt: runAttempt as number,
      commitSha,
      triggeredAt: triggeredAt as string,
      event,
      smokeConfigVersion,
      runner,
      browserVersion,
      files,
      caseCount: caseCount as number,
      firstResult: firstResult as FirstResult,
      testDurationMs: testDurationMs as number,
      jobDurationMs: jobDurationMs as number,
      cleanup: cleanup as CleanupStatus,
      artifact: artifact as ArtifactStatus,
      retryCount,
    }
    if (failureStage !== undefined) record.failureStage = failureStage
    if (failureCategory !== undefined) record.failureCategory = failureCategory
    if (artifactUrl !== undefined) record.artifactUrl = artifactUrl
    if (item.retries !== undefined && item.retries !== null) {
      record.retries = typeof item.retries === 'number' ? item.retries : [...(item.retries as unknown[])]
    }
    records.push(record)
  }
  return { records, excludedLocal, errors }
}

function versionParts(version: string): string[] {
  return version.match(/\d+|\D+/g) ?? [version]
}

export function compareConfigVersions(left: string, right: string): number {
  const leftParts = versionParts(left)
  const rightParts = versionParts(right)
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index++) {
    const a = leftParts[index]
    const b = rightParts[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) {
      const difference = Number(a) - Number(b)
      if (difference !== 0) return difference < 0 ? -1 : 1
    } else {
      const difference = a.localeCompare(b)
      if (difference !== 0) return difference < 0 ? -1 : 1
    }
  }
  return 0
}

function latestVersion(versions: string[]): string | null {
  if (versions.length === 0) return null
  const sorted = [...versions].sort(compareConfigVersions)
  return sorted[sorted.length - 1] ?? null
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return round(sorted[middle])
  return round((sorted[middle - 1] + sorted[middle]) / 2)
}

function p95NearestRank(sorted: number[]): number | null {
  if (sorted.length === 0) return null
  const rank = Math.max(1, Math.ceil(0.95 * sorted.length))
  return round(sorted[Math.min(sorted.length - 1, rank - 1)])
}

function durationStats(values: number[]): { min: number | null; median: number | null; p95: number | null; max: number | null } {
  const sorted = [...values].sort((left, right) => left - right)
  return {
    min: sorted.length > 0 ? round(sorted[0]) : null,
    median: median(sorted),
    p95: p95NearestRank(sorted),
    max: sorted.length > 0 ? round(sorted[sorted.length - 1]) : null,
  }
}

const TEST_CATEGORIES = new Set(['test', 'tests', 'product', 'assertion', 'regression', 'spec', 'unit', 'e2e'])
const INFRASTRUCTURE_CATEGORIES = new Set([
  'infra', 'infrastructure', 'environment', 'env', 'runner', 'browser', 'network', 'setup', 'teardown',
  'workflow', 'ci', 'toolchain', 'dependency', 'dependencies', 'service', 'machine', 'host',
])
const UNEXPLAINED_CATEGORIES = new Set(['unknown', 'unexplained', 'unclassified', 'unresolved', 'other', ''])

function classifyFailure(category: string | undefined): 'test' | 'infrastructure' | 'unexplained' {
  if (category === undefined) return 'unexplained'
  const normalized = category.trim().toLowerCase()
  if (UNEXPLAINED_CATEGORIES.has(normalized)) return 'unexplained'
  if (TEST_CATEGORIES.has(normalized)) return 'test'
  if (INFRASTRUCTURE_CATEGORIES.has(normalized)) return 'infrastructure'
  if (/infra|environment|runner|network|browser/.test(normalized)) return 'infrastructure'
  if (/test|product|assert|regression|spec/.test(normalized)) return 'test'
  return 'unexplained'
}

function recordFilesSignature(record: ObservationRecord): string {
  const identity = resolveSmokeConfigIdentity(record.files)
  const files = identity.valid
    ? identity.normalizedFiles
    : [...record.files].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  return files.join('\u0000')
}

function evaluateRecordEvidence(record: ObservationRecord): EvidenceIssue[] {
  const issues: EvidenceIssue[] = []
  const identity = resolveSmokeConfigIdentity(record.files)
  if (!identity.valid) {
    for (const issue of identity.issues) issues.push({ code: issue.code, message: issue.message })
  } else if (record.smokeConfigVersion !== identity.version) {
    issues.push({
      code: 'config_identity_mismatch',
      message: `smokeConfigVersion "${record.smokeConfigVersion}" does not match derived smoke config identity "${identity.version}" for files [${identity.normalizedFiles.join(', ')}]`,
    })
  }
  if (!Number.isSafeInteger(record.caseCount) || record.caseCount <= 0 || record.caseCount > MAX_SMOKE_CASE_COUNT) {
    issues.push({
      code: 'case_count',
      message: `caseCount must be an integer between 1 and ${MAX_SMOKE_CASE_COUNT} for valid evidence; received ${String(record.caseCount)}`,
    })
  }
  if (record.runAttempt > 1 && record.retryCount > 0) {
    issues.push({
      code: 'retry_semantics',
      message: `retry attempt runAttempt=${record.runAttempt} must not report retries; received retryCount=${record.retryCount}`,
    })
  }
  if (!Number.isFinite(record.testDurationMs) || !Number.isFinite(record.jobDurationMs)
    || record.testDurationMs < 0 || record.jobDurationMs < 0 || record.jobDurationMs < record.testDurationMs) {
    issues.push({
      code: 'duration_consistency',
      message: `durations must be finite, non-negative, and jobDurationMs (${record.jobDurationMs}) must be >= testDurationMs (${record.testDurationMs})`,
    })
  }
  if (record.firstResult === 'pass' && (record.failureStage !== undefined || record.failureCategory !== undefined)) {
    issues.push({
      code: 'result_consistency',
      message: 'passed firstResult must not include failureStage or failureCategory fields',
    })
  }
  if (record.cleanup !== 'ok') {
    issues.push({
      code: `cleanup_${record.cleanup}`,
      message: `cleanup must be "ok" for valid evidence; received "${record.cleanup}"`,
    })
  }
  if (record.artifact !== 'complete') {
    issues.push({
      code: `artifact_${record.artifact}`,
      message: `artifact must be "complete" for valid evidence; received "${record.artifact}"`,
    })
  }
  if (record.artifact === 'missing' && record.artifactUrl !== undefined) {
    issues.push({
      code: 'artifact_consistency',
      message: 'artifact "missing" must not include artifactUrl',
    })
  }
  return issues
}

function detectReuseIssues(records: ObservationRecord[]): EvidenceIssue[][] {
  const issuesByIndex: EvidenceIssue[][] = records.map(() => [])
  const sampleGroups = new Map<string, number[]>()
  const runGroups = new Map<string, number[]>()
  records.forEach((record, index) => {
    const sampleKey = `${record.workflowRunId}\u0000${String(record.runAttempt)}`
    const sampleGroup = sampleGroups.get(sampleKey)
    if (sampleGroup) sampleGroup.push(index)
    else sampleGroups.set(sampleKey, [index])
    const runGroup = runGroups.get(record.workflowRunId)
    if (runGroup) runGroup.push(index)
    else runGroups.set(record.workflowRunId, [index])
  })
  for (const [sampleKey, indices] of sampleGroups) {
    if (indices.length <= 1) continue
    const separator = sampleKey.indexOf('\u0000')
    const workflowRunId = sampleKey.slice(0, separator)
    const runAttempt = sampleKey.slice(separator + 1)
    for (const index of indices) {
      issuesByIndex[index]!.push({
        code: 'reused_sample_id',
        message: `sample identity workflowRunId="${workflowRunId}" runAttempt=${runAttempt} appears ${indices.length} times across records`,
      })
    }
  }
  for (const [workflowRunId, indices] of runGroups) {
    if (indices.length <= 1) continue
    const signatures = indices.map(index => {
      const record = records[index]!
      return [
        record.commitSha,
        record.event,
        record.smokeConfigVersion,
        recordFilesSignature(record),
      ].join('\u0000')
    })
    const first = signatures[0]
    if (signatures.every(signature => signature === first)) continue
    for (const index of indices) {
      issuesByIndex[index]!.push({
        code: 'reused_workflow_run',
        message: `workflowRunId "${workflowRunId}" is reused across records with inconsistent commitSha, event, smokeConfigVersion, or files`,
      })
    }
  }
  return issuesByIndex
}

function issueStrings(issues: EvidenceIssue[]): string[] {
  return issues.map(issue => `${issue.code}: ${issue.message}`)
}

export function analyzeObservationRecords(records: ObservationRecord[], options: { config?: string | null } = {}): ObservationAnalysis {
  const availableConfigVersions = [...new Set(records.map(record => record.smokeConfigVersion))].sort(compareConfigVersions)
  let selectedConfigVersion: string | null
  if (options.config !== undefined && options.config !== null && options.config.length > 0) {
    selectedConfigVersion = options.config
    if (!availableConfigVersions.includes(selectedConfigVersion)) {
      throw new ObservationError(`no observation records match smokeConfigVersion "${selectedConfigVersion}" (available: ${availableConfigVersions.join(', ') || 'none'})`)
    }
  } else {
    selectedConfigVersion = latestVersion(availableConfigVersions)
  }

  const reuseIssues = detectReuseIssues(records)
  const evaluated = records.map((record, index) => {
    const issues = [...evaluateRecordEvidence(record), ...(reuseIssues[index] ?? [])]
    return { record, issues, selected: record.smokeConfigVersion === selectedConfigVersion }
  })
  const selectedEntries = evaluated.filter(entry => entry.selected)
  const invalidEntries = evaluated.filter(entry => entry.issues.length > 0)
  const invalidSelectedEntries = selectedEntries.filter(entry => entry.issues.length > 0)
  const selectedFirstEntries = selectedEntries.filter(entry => entry.record.runAttempt === 1)
  const validFirstEntries = selectedFirstEntries.filter(entry => entry.issues.length === 0)
  const selectedRetryEntries = selectedEntries.filter(entry => entry.record.runAttempt > 1)
  const firstSamples = selectedFirstEntries.map(entry => entry.record)
  const validFirstSamples = validFirstEntries.map(entry => entry.record)
  const retrySamples = selectedRetryEntries.map(entry => entry.record)
  const excludedOtherVersions = evaluated.filter(entry => !entry.selected).length
  const invalidTotal = invalidEntries.length
  const invalidSelectedTotal = invalidSelectedEntries.length
  const invalidFirstTotal = selectedFirstEntries.filter(entry => entry.issues.length > 0).length

  const byReason: Record<string, number> = Object.create(null) as Record<string, number>
  for (const entry of invalidEntries) {
    const codes = new Set(entry.issues.map(issue => issue.code))
    for (const code of codes) byReason[code] = (byReason[code] ?? 0) + 1
  }
  const invalidItems: InvalidRecordItem[] = invalidEntries.map(entry => ({
    workflowRunId: entry.record.workflowRunId,
    runAttempt: entry.record.runAttempt,
    commitSha: entry.record.commitSha,
    smokeConfigVersion: entry.record.smokeConfigVersion,
    firstResult: entry.record.firstResult,
    cleanup: entry.record.cleanup,
    artifact: entry.record.artifact,
    selected: entry.selected,
    reasons: issueStrings(entry.issues),
  }))

  const otherVersionFailures: OtherVersionFailures = {
    total: 0,
    firstFail: 0,
    retryFail: 0,
    cleanupFailed: 0,
    cleanupUnknown: 0,
    missingArtifacts: 0,
    incompleteArtifacts: 0,
    unexplainedFailures: 0,
    items: [],
  }
  for (const entry of evaluated) {
    if (entry.selected) continue
    const record = entry.record
    const kinds: string[] = []
    if (record.firstResult === 'fail') {
      if (record.runAttempt === 1) {
        otherVersionFailures.firstFail++
        kinds.push('first-failure')
      } else {
        otherVersionFailures.retryFail++
        kinds.push('retry-failure')
      }
    }
    if (record.cleanup === 'failed') {
      otherVersionFailures.cleanupFailed++
      kinds.push('cleanup-failed')
    } else if (record.cleanup === 'unknown') {
      otherVersionFailures.cleanupUnknown++
      kinds.push('cleanup-unknown')
    }
    if (record.artifact === 'missing') {
      otherVersionFailures.missingArtifacts++
      kinds.push('artifact-missing')
    } else if (record.artifact === 'incomplete') {
      otherVersionFailures.incompleteArtifacts++
      kinds.push('artifact-incomplete')
    }
    const classification = record.firstResult === 'fail' ? classifyFailure(record.failureCategory) : null
    if (classification === 'unexplained') otherVersionFailures.unexplainedFailures++
    if (kinds.length === 0) continue
    otherVersionFailures.total++
    const item: OtherVersionIssue = {
      workflowRunId: record.workflowRunId,
      runAttempt: record.runAttempt,
      commitSha: record.commitSha,
      smokeConfigVersion: record.smokeConfigVersion,
      firstResult: record.firstResult,
      cleanup: record.cleanup,
      artifact: record.artifact,
      failureStage: record.failureStage ?? null,
      failureCategory: record.failureCategory ?? null,
      classification,
      selected: false,
      kinds,
    }
    if (entry.issues.length > 0) item.invalidReasons = issueStrings(entry.issues)
    otherVersionFailures.items.push(item)
  }

  const commits = [...new Set(validFirstSamples.map(record => record.commitSha.toLowerCase()))].sort()
  const firstPass = validFirstSamples.filter(record => record.firstResult === 'pass').length
  const firstFail = validFirstSamples.filter(record => record.firstResult === 'fail').length
  const allFirstFails = firstSamples.filter(record => record.firstResult === 'fail').length
  const failureItems: FailureItem[] = []
  const byStage: Record<string, number> = Object.create(null) as Record<string, number>
  const byCategory: Record<string, number> = Object.create(null) as Record<string, number>
  let testFailures = 0
  let infrastructureFailures = 0
  let unexplainedFailures = 0
  const cleanupFailures: ObservationAnalysis['cleanup']['failures'] = []
  const missingItems: ObservationAnalysis['artifacts']['missingItems'] = []
  let cleanupOk = 0
  let cleanupFailed = 0
  let cleanupUnknown = 0
  let artifactComplete = 0
  let artifactIncomplete = 0
  let artifactMissing = 0

  for (const entry of selectedFirstEntries) {
    const record = entry.record
    if (record.cleanup === 'ok') cleanupOk++
    else if (record.cleanup === 'failed') {
      cleanupFailed++
      cleanupFailures.push({ workflowRunId: record.workflowRunId, runAttempt: record.runAttempt, commitSha: record.commitSha, cleanup: record.cleanup })
    } else {
      cleanupUnknown++
      cleanupFailures.push({ workflowRunId: record.workflowRunId, runAttempt: record.runAttempt, commitSha: record.commitSha, cleanup: record.cleanup })
    }
    if (record.artifact === 'complete') artifactComplete++
    else if (record.artifact === 'incomplete') {
      artifactIncomplete++
      missingItems.push({ workflowRunId: record.workflowRunId, runAttempt: record.runAttempt, commitSha: record.commitSha, artifact: record.artifact })
    } else {
      artifactMissing++
      missingItems.push({ workflowRunId: record.workflowRunId, runAttempt: record.runAttempt, commitSha: record.commitSha, artifact: record.artifact })
    }
    if (record.firstResult === 'fail') {
      const classification = classifyFailure(record.failureCategory)
      if (classification === 'test') testFailures++
      else if (classification === 'infrastructure') infrastructureFailures++
      else unexplainedFailures++
      const stageKey = record.failureStage ?? 'unspecified'
      const categoryKey = record.failureCategory ?? 'unclassified'
      byStage[stageKey] = (byStage[stageKey] ?? 0) + 1
      byCategory[categoryKey] = (byCategory[categoryKey] ?? 0) + 1
      const item: FailureItem = {
        workflowRunId: record.workflowRunId,
        runAttempt: record.runAttempt,
        commitSha: record.commitSha,
        failureStage: record.failureStage ?? null,
        failureCategory: record.failureCategory ?? null,
        classification,
        cleanup: record.cleanup,
        artifact: record.artifact,
      }
      if (entry.issues.length > 0) item.invalidReasons = issueStrings(entry.issues)
      failureItems.push(item)
    }
  }

  const retryPass = retrySamples.filter(record => record.firstResult === 'pass').length
  const retryFail = retrySamples.filter(record => record.firstResult === 'fail').length
  const firstAttemptsReportingRetries = firstSamples.filter(record => record.retryCount > 0).length
  const reportedRetryCount = firstSamples.reduce((total, record) => total + record.retryCount, 0)
  const retryWorkflowRuns = new Set(retrySamples.map(record => record.workflowRunId)).size

  const testDurations = durationStats(validFirstSamples.map(record => record.testDurationMs))
  const jobDurations = durationStats(validFirstSamples.map(record => record.jobDurationMs))
  const withinBudget = validFirstSamples.filter(record => record.testDurationMs <= SMOKE_BUDGET_MS).length
  const passWithinBudget = validFirstSamples.filter(record => record.firstResult === 'pass' && record.testDurationMs <= SMOKE_BUDGET_MS).length
  const total = validFirstSamples.length
  const withinRate = total > 0 ? round(withinBudget / total) : 0
  const passWithinRate = total > 0 ? round(passWithinBudget / total) : 0
  const passRateWithinBudget = withinBudget > 0 ? round(passWithinBudget / withinBudget) : 0
  const passRate = total > 0 ? round(firstPass / total) : 0

  const conditions = {
    minimumSamples: total >= MIN_PROMOTION_SAMPLES,
    multipleCommits: commits.length >= MIN_PROMOTION_COMMITS,
    zeroFirstFailures: allFirstFails === 0,
    zeroUnexplainedInstability: unexplainedFailures === 0,
    zeroCleanupFailures: cleanupFailed === 0 && cleanupUnknown === 0,
    zeroMissingArtifacts: artifactMissing === 0 && artifactIncomplete === 0,
    zeroInvalidRecords: invalidTotal === 0,
    zeroRetryFailures: retryFail === 0,
    zeroOtherVersionFailures: otherVersionFailures.total === 0,
  }
  const reasons: string[] = []
  if (!conditions.minimumSamples) {
    reasons.push(`needs at least ${MIN_PROMOTION_SAMPLES} valid first-attempt samples; found ${total} (selected first attempts ${firstSamples.length}, invalid first attempts ${invalidFirstTotal})`)
  }
  if (!conditions.multipleCommits) reasons.push(`needs first-attempt samples across at least ${MIN_PROMOTION_COMMITS} commits; found ${commits.length}`)
  if (!conditions.zeroFirstFailures) reasons.push(`first-attempt failures must be zero; found ${allFirstFails}`)
  if (!conditions.zeroUnexplainedInstability) reasons.push(`unexplained instability must be zero; found ${unexplainedFailures}`)
  if (!conditions.zeroCleanupFailures) reasons.push(`unresolved cleanup results must be zero; failed=${cleanupFailed}, unknown=${cleanupUnknown}`)
  if (!conditions.zeroMissingArtifacts) reasons.push(`missing or incomplete artifacts must be zero; missing=${artifactMissing}, incomplete=${artifactIncomplete}`)
  if (!conditions.zeroInvalidRecords) {
    const summary = Object.entries(byReason).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([code, count]) => `${code}=${count}`).join(', ')
    reasons.push(`invalid evidence records must be zero; found ${invalidTotal} (selected ${invalidSelectedTotal}; ${summary || 'no reasons'})`)
  }
  if (!conditions.zeroRetryFailures) reasons.push(`retry-attempt failures must be zero; found ${retryFail}`)
  if (!conditions.zeroOtherVersionFailures) {
    reasons.push(
      `other-config-version failures must be zero; found ${otherVersionFailures.total} record(s) `
      + `(firstFail=${otherVersionFailures.firstFail}, retryFail=${otherVersionFailures.retryFail}, `
      + `cleanupFailed=${otherVersionFailures.cleanupFailed}, cleanupUnknown=${otherVersionFailures.cleanupUnknown}, `
      + `missingArtifacts=${otherVersionFailures.missingArtifacts}, incompleteArtifacts=${otherVersionFailures.incompleteArtifacts})`,
    )
  }
  const recommended = reasons.length === 0

  const totals = {
    inputRecords: records.length,
    eligibleGithubRecords: records.length,
    excludedLocal: 0,
    excludedOtherVersions,
    selectedRecords: selectedEntries.length,
    selectedFirstAttempts: firstSamples.length,
    selectedRetryAttempts: retrySamples.length,
    validFirstAttempts: total,
    invalidRecords: invalidTotal,
    invalidSelectedRecords: invalidSelectedTotal,
    invalidFirstAttempts: invalidFirstTotal,
    retryAttempts: retrySamples.length,
    uniqueCommits: commits.length,
    firstPass,
    firstFail,
    infrastructureFailures,
    testFailures,
    unexplainedFailures,
    cleanupFailed,
    cleanupUnknown,
    missingArtifacts: artifactMissing,
    incompleteArtifacts: artifactIncomplete,
    otherVersionFailures: otherVersionFailures.total,
  }
  const retryRecords = selectedRetryEntries.map(entry => {
    const record = entry.record
    const item: ObservationAnalysis['retries']['records'][number] = {
      workflowRunId: record.workflowRunId,
      runAttempt: record.runAttempt,
      commitSha: record.commitSha,
      firstResult: record.firstResult,
      cleanup: record.cleanup,
      artifact: record.artifact,
      testDurationMs: record.testDurationMs,
      jobDurationMs: record.jobDurationMs,
    }
    if (entry.issues.length > 0) item.invalidReasons = issueStrings(entry.issues)
    return item
  })
  return {
    schemaVersion: SMOKE_OBSERVATION_SCHEMA_VERSION,
    kind: SMOKE_OBSERVATION_KIND,
    generatedAt: new Date().toISOString(),
    source: 'github-actions',
    selectedConfigVersion,
    availableConfigVersions,
    totals,
    validFirstAttempts: total,
    uniqueCommits: commits.length,
    commits,
    firstAttempts: { total, pass: firstPass, fail: firstFail, passRate },
    firstPass,
    firstFail,
    invalidRecords: invalidTotal,
    invalid: {
      total: invalidTotal,
      selected: invalidSelectedTotal,
      records: invalidItems,
      byReason,
    },
    excludedOtherVersionFailures: otherVersionFailures.total,
    otherVersionFailures,
    failures: {
      total: failureItems.length,
      test: testFailures,
      infrastructure: infrastructureFailures,
      unexplained: unexplainedFailures,
      byStage,
      byCategory,
      items: failureItems,
    },
    cleanup: { ok: cleanupOk, failed: cleanupFailed, unknown: cleanupUnknown, failures: cleanupFailures },
    artifacts: { complete: artifactComplete, incomplete: artifactIncomplete, missing: artifactMissing, missingItems },
    retries: {
      attempts: retrySamples.length,
      workflowRuns: retryWorkflowRuns,
      pass: retryPass,
      fail: retryFail,
      firstAttemptRecordsReportingRetries: firstAttemptsReportingRetries,
      reportedRetryCount,
      records: retryRecords,
    },
    durations: { unit: 'ms', test: testDurations, job: jobDurations },
    smokeBudget: {
      budgetMs: SMOKE_BUDGET_MS,
      withinCount: withinBudget,
      withinRate,
      passWithinCount: passWithinBudget,
      passWithinRate,
      within90sCount: withinBudget,
      within90sRate: withinRate,
      passWithin90sCount: passWithinBudget,
      passWithin90sRate: passWithinRate,
      passRateWithin90s: passRateWithinBudget,
      passRateWithinBudget,
    },
    recommended,
    recommendation: recommended ? 'promote' : 'hold',
    cleanupFailures: cleanupFailed,
    missingArtifacts: artifactMissing,
    incompleteArtifacts: artifactIncomplete,
    infrastructureFailures,
    testFailures,
    unexplainedFailures,
    promotion: { recommended, reasons, conditions },
  }
}

export function analyzeObservationInput(raw: unknown, options: { config?: string | null; excludedLocal?: number } = {}): ObservationAnalysis {
  const parsed = parseObservationRecords(raw)
  if (parsed.errors.length > 0) {
    throw new ObservationError(`invalid observation records:\n- ${parsed.errors.join('\n- ')}`)
  }
  const analysis = analyzeObservationRecords(parsed.records, options)
  analysis.totals.excludedLocal = options.excludedLocal ?? parsed.excludedLocal
  analysis.totals.inputRecords = parsed.records.length + analysis.totals.excludedLocal
  return analysis
}

export function formatObservationText(analysis: ObservationAnalysis): string {
  const lines = [
    `OctoDay smoke observation (config ${analysis.selectedConfigVersion ?? 'none'})`,
    `Records: total ${analysis.totals.inputRecords}; eligible ${analysis.totals.eligibleGithubRecords}; excluded local ${analysis.totals.excludedLocal}; other versions ${analysis.totals.excludedOtherVersions}; selected ${analysis.totals.selectedRecords}; invalid ${analysis.invalidRecords} (selected ${analysis.invalid.selected})`,
    `Valid first attempts: ${analysis.validFirstAttempts} across ${analysis.uniqueCommits} commit(s); retry attempts tracked separately: ${analysis.retries.attempts}`,
    `Other-version failures: ${analysis.otherVersionFailures.total} (firstFail ${analysis.otherVersionFailures.firstFail}; retryFail ${analysis.otherVersionFailures.retryFail}; cleanup failed/unknown ${analysis.otherVersionFailures.cleanupFailed}/${analysis.otherVersionFailures.cleanupUnknown}; missing/incomplete artifacts ${analysis.otherVersionFailures.missingArtifacts}/${analysis.otherVersionFailures.incompleteArtifacts})`,
    `First attempts: pass ${analysis.firstPass}, fail ${analysis.firstFail} (pass rate ${Math.round(analysis.firstAttempts.passRate * 1000) / 10}%)`,
    `Failures: total ${analysis.failures.total}; test ${analysis.failures.test}; infrastructure ${analysis.failures.infrastructure}; unexplained ${analysis.failures.unexplained}`,
    `Cleanup: ok ${analysis.cleanup.ok}; failed ${analysis.cleanup.failed}; unknown ${analysis.cleanup.unknown}`,
    `Artifacts: complete ${analysis.artifacts.complete}; incomplete ${analysis.artifacts.incomplete}; missing ${analysis.artifacts.missing}`,
    `Test duration ms: median ${analysis.durations.test.median ?? 'n/a'}; p95 ${analysis.durations.test.p95 ?? 'n/a'}; max ${analysis.durations.test.max ?? 'n/a'}`,
    `Job duration ms: median ${analysis.durations.job.median ?? 'n/a'}; p95 ${analysis.durations.job.p95 ?? 'n/a'}; max ${analysis.durations.job.max ?? 'n/a'}`,
    `Smoke budget: <=${analysis.smokeBudget.budgetMs} ms within ${analysis.smokeBudget.withinCount}/${analysis.validFirstAttempts} (${Math.round(analysis.smokeBudget.withinRate * 1000) / 10}%); pass within budget ${analysis.smokeBudget.passWithinCount} (${Math.round(analysis.smokeBudget.passWithinRate * 1000) / 10}%)`,
    `Promotion recommendation: ${analysis.promotion.recommended ? 'RECOMMENDED' : 'NOT RECOMMENDED'}`,
  ]
  if (analysis.promotion.reasons.length > 0) {
    lines.push('Reasons:')
    for (const reason of analysis.promotion.reasons) lines.push(`- ${reason}`)
  }
  if (analysis.invalid.records.length > 0) {
    lines.push('Invalid records:')
    for (const item of analysis.invalid.records.slice(0, 20)) {
      lines.push(`- ${item.workflowRunId}#${item.runAttempt} (${item.commitSha}, config ${item.smokeConfigVersion}): ${item.reasons.join('; ')}`)
    }
    if (analysis.invalid.records.length > 20) lines.push(`- ... ${analysis.invalid.records.length - 20} more invalid record(s)`)
  }
  return `${lines.join('\n')}\n`
}

export const SMOKE_OBSERVATION_USAGE = `Usage: node scripts/smoke-observation.ts --input <observations.json> [--config <version>] [--json]

Validates CI smoke observation records and computes first-attempt reliability
metrics and a promotion recommendation. No remote calls are made.

Observation record schema (input is a JSON array):
{
  "source": "github-actions",            // required; "local" records are excluded
  "workflowRunId": "123456789",          // unique sample identity: workflowRunId + runAttempt
  "runAttempt": 1,                       // safe integer >= 1; only runAttempt === 1 counts as a first attempt
  "commitSha": "0123456789abcdef...",     // 7-64 hex characters, normalized to lowercase
  "triggeredAt": "2027-01-02T03:04:05Z", // ISO date/time with timezone
  "event": "push",
  "smokeConfigVersion": "smoke-v1-0123456789abcdef", // must equal the derived identity for "files"
  "runner": "ubuntu-latest",
  "browserVersion": "159.0.0.0",
  "files": [                             // 3-5 unique normalized allowlisted tests/browser/*.spec.ts entries
    "tests/browser/management-access.spec.ts",
    "tests/browser/run-delivery.spec.ts",
    "tests/browser/task-creation-ux.spec.ts"
  ],
  "caseCount": 8,                        // integer 1-1000 (MAX_SMOKE_CASE_COUNT)
  "firstResult": "pass",                 // "pass" | "fail"; a pass must not include failure fields
  "failureStage": "test",                // optional
  "failureCategory": "test",             // optional; "test" or "infrastructure" classify failures;
                                         // omitted/unknown categories count as unexplained instability
  "testDurationMs": 3210,                // finite >= 0 and <= jobDurationMs
  "jobDurationMs": 18200,
  "cleanup": "ok",                       // "ok" | "failed" | "unknown"; only "ok" is valid evidence
  "artifact": "complete",                // "complete" | "missing" | "incomplete"; only "complete" is valid evidence
  "retries": 0,                          // optional count (0-100) or array; must be 0 on retry attempts
  "artifactUrl": "https://..."           // optional; not allowed when artifact is "missing"
}

The smoke config identity is derived by scripts/smoke-config.ts as
"smoke-v1-<sha256prefix>" over canonical JSON containing the fixed manifest
schema version, normalized sorted file list, serial smoke execution type,
selection.source "smoke", and single-shard/in-shard-concurrency-1 scheduling.
File order does not change the identity. Records whose files do not derive
their declared smokeConfigVersion, or that otherwise fail evidence checks
(file selection, case count 1-1000, duration/result/cleanup/artifact
consistency, reused sample/workflow IDs), are reported as invalid records,
stay visible in totals and failure/invalid reporting, and always block
promotion.

Only the latest available smokeConfigVersion is analyzed by default; use
--config to pin a version. Promotion requires zero invalid records, zero
failures/cleanup/artifact problems in records of other config versions (see
otherVersionFailures), at least 20 valid first attempts across at least 2
commits, zero first failures, zero unexplained instability, zero retry
failures, zero unresolved cleanup results (failed or unknown), and complete
artifacts only. Retried attempts are never counted as first attempts. A smoke
pass never counts as formal acceptance.
`

export function parseObservationCliArgs(argv: string[]): { input: string; config: string | null; json: boolean; help: boolean } {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        input: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
        config: { type: 'string' },
      },
    })
  } catch (error) {
    throw new ObservationError(`invalid arguments: ${errorMessage(error)}`, 2)
  }
  if (parsed.values.help === true) return { input: '', config: null, json: false, help: true }
  const input = parsed.values.input
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new ObservationError('missing required option --input <json>', 2)
  }
  if (input.includes('\0')) throw new ObservationError('--input path contains a NUL byte', 2)
  const rawConfig = parsed.values.config
  let config: string | null = null
  if (rawConfig !== undefined) {
    if (typeof rawConfig !== 'string' || rawConfig.trim().length === 0 || !validIdentifier(rawConfig.trim(), 64)) {
      throw new ObservationError('--config must be a non-empty version identifier', 2)
    }
    config = rawConfig.trim()
  }
  return { input, config, json: parsed.values.json === true, help: false }
}

function readInputFile(rawPath: string): unknown {
  const absolute = resolve(rawPath)
  let size: number
  try {
    const stats = statSync(absolute)
    if (!stats.isFile()) throw new ObservationError(`input path is not a regular file: ${rawPath}`)
    size = stats.size
  } catch (error) {
    if (error instanceof ObservationError) throw error
    throw new ObservationError(`unable to inspect input file: ${errorMessage(error)}`)
  }
  if (size > MAX_INPUT_BYTES) throw new ObservationError(`input file exceeds the ${MAX_INPUT_BYTES}-byte limit`)
  let text: string
  try {
    text = readFileSync(absolute, 'utf8')
  } catch (error) {
    throw new ObservationError(`unable to read input file: ${errorMessage(error)}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new ObservationError(`input file is not valid JSON: ${errorMessage(error)}`)
  }
}

export function runObservationCli(argv: string[]): number {
  let json = false
  try {
    const args = parseObservationCliArgs(argv)
    json = args.json
    if (args.help) {
      console.log(SMOKE_OBSERVATION_USAGE)
      return 0
    }
    const raw = readInputFile(args.input)
    const parsed = parseObservationRecords(raw)
    if (parsed.errors.length > 0) {
      if (json) console.log(JSON.stringify({ errors: parsed.errors }, null, 2))
      for (const error of parsed.errors) console.error(`error: ${error}`)
      return 1
    }
    const analysis = analyzeObservationRecords(parsed.records, { config: args.config })
    analysis.totals.excludedLocal = parsed.excludedLocal
    analysis.totals.inputRecords = parsed.records.length + parsed.excludedLocal
    if (json) console.log(JSON.stringify(analysis, null, 2))
    else process.stdout.write(formatObservationText(analysis))
    return 0
  } catch (error) {
    const message = errorMessage(error)
    if (json) console.log(JSON.stringify({ error: message }, null, 2))
    console.error(`error: ${message}`)
    if (error instanceof ObservationError) return error.exitCode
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
  process.exitCode = runObservationCli(process.argv.slice(2))
}
