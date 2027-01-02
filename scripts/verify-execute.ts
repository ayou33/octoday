/**
 * V04 affected verification executor.
 *
 * Consumes the read-only plan from `verify-change.ts` and runs only the planned
 * checks, Node tests and browser tests with fresh build output and input
 * identity checks. It always writes a report directory (explicit `--out` or a
 * fresh temporary directory) containing `plan.txt`, `report.json`, `report.txt`
 * and command logs.
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { captureSourceInputs, hashDirectory, sha256File } from './browser-tests-core.ts'
import { verifyRun } from './browser-test-verify.ts'
import { validateRegressionEvidence } from './run-regression-tests.ts'
import {
  planVerification,
  type CheckId,
  type DeletedTestDisposition,
  type PlanOptions,
  type VerificationPlan,
} from './verify-change.ts'

export const EXIT_CODES = {
  OK: 0,
  TEST_FAILURE: 1,
  USAGE: 2,
  INFRA: 3,
  STALE: 4,
  INCOMPLETE: 5,
} as const

export const EXIT_CODE_DESCRIPTIONS: Record<number, string> = {
  0: 'success (no changes, documentation-only, local affected pass with valid test evidence, or full fallback pass with complete evidence)',
  1: 'an executed check or test failed, or test evidence was missing, incomplete, or invalid',
  2: 'planning, usage, invalid input, invalid plan, or report path validation failed',
  3: 'build, infrastructure, runner, report write, or cleanup failed',
  4: 'stale or invalidated inputs/dist detected',
  5: 'executed scope incomplete: omitted required browser checks, unresolved coverage gaps, or a planned check could not be met',
}

export const DOCS_TEST_FILES = ['tests/docs-language.test.ts', 'tests/feature-docs.test.ts'] as const
const BROWSER_INVENTORY_DIR = 'tests/browser'
const PROTECTED_REPORT_DIRS = new Set(['src', 'server', 'shared', 'tests', 'scripts', 'dist', 'node_modules', '.git'])
// Required core inputs. Verification/ and other roots are added in a bounded
// way from plan-relevant paths; docs/config/map/scripts/tests are always covered.
const INPUT_DIRECTORIES = [
  'src', 'server', 'shared', 'tests', 'scripts', 'docs', 'config', 'public', 'verification/collaboration',
] as const
const INPUT_FILES = [
  'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'pnpm-workspace.yaml',
  'vite.config.ts', 'tsconfig.json', 'index.html', 'AGENTS.md', 'README.md', 'README.zh-CN.md',
] as const
const IDENTITY_FORMAT_VERSION = 2

export class ExecuteError extends Error {
  readonly code: string
  readonly exitCode: number
  constructor(code: string, message: string, exitCode: number = EXIT_CODES.USAGE) {
    super(message)
    this.name = 'ExecuteError'
    this.code = code
    this.exitCode = exitCode
  }
}

export type ExecutionPhase = 'build' | 'style' | 'i18n' | 'docs' | 'node' | 'browser'

export interface CommandSpec {
  id: string
  phase: ExecutionPhase
  executable: string
  args: string[]
  display: string
  logFile: string
  stderrLogFile: string
}

export interface CommandResult {
  exitCode: number | null
  signal?: NodeJS.Signals | string | null
  error?: string | null
  durationMs?: number
}

export interface CommandRunContext {
  root: string
  reportDir: string
  logsDir: string
  logPath: string
  stderrLogPath: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
}

export type CommandRunner = (spec: CommandSpec, context: CommandRunContext) => CommandResult

export interface ExecutionHooks {
  runCommand?: CommandRunner
  cleanup?: (context: { root: string; reportDir: string; tempWorkDir: string | null }) => void
  now?: () => number
}

export interface ExecuteOptions {
  cwd?: string
  out?: string | null
  json?: boolean
  planText?: string
  hooks?: ExecutionHooks
}

export type ExecutedCommandStatus = 'passed' | 'failed' | 'error'

export interface ExecutedCommand extends CommandSpec {
  status: ExecutedCommandStatus
  exitCode: number | null
  signal: string | null
  error: string | null
  durationMs: number
  logFile: string
  stderrLogFile: string
}

export type CheckExecutionStatus = 'passed' | 'failed' | 'incomplete' | 'not_run'

export interface CheckExecution {
  id: CheckId
  status: CheckExecutionStatus
  executedBy: string[]
  exitCode: number | null
  reason: string | null
}

export interface NotRunRecord {
  id: string
  kind: 'command' | 'phase' | 'check'
  reason: string
}

export interface DistSnapshot {
  exists: boolean
  sha256: string | null
  fileCount: number | null
  bytes: number | null
}

export interface InputFileEntry {
  sha256: string
  bytes: number
}

export interface InputSnapshot {
  digest: string
  files: Record<string, InputFileEntry>
  unreadable: Record<string, string>
  watched: string[]
}

export interface IdentitySnapshot {
  inputsDigest: string
  sourceInputsDigest: string
  dist: DistSnapshot
}

interface CapturedIdentity extends IdentitySnapshot {
  inputs: InputSnapshot
}

export interface StaleDetail {
  field: string
  expected: string | null
  actual: string | null
  message: string
}

export interface CleanupResult {
  tempDir: string | null
  removed: boolean
  error: string | null
}

export type CoverageGapOrigin = 'plan' | 'workspace'
export type CoverageGapKind = 'deleted-test' | 'unclassified-test'

export interface CoverageGapEntry {
  origin: CoverageGapOrigin
  kind: CoverageGapKind
  path: string
  owner: string | null
  owners: string[]
  action: string | null
  message: string
  category: string | null
  disposition: string | null
  resolved: boolean
  deletedAtBase: string | null
}

export interface CoverageDeletedTest extends Omit<DeletedTestDisposition, 'disposition'> {
  disposition: string
  origins: CoverageGapOrigin[]
  messages: string[]
  planAction: string | null
  workspaceAction: string | null
}

export interface WorkspaceCoverageAudit {
  required: boolean
  performed: boolean
  available: boolean | null
  reusedPlanBinding: boolean
  mode: 'working-tree'
  error: string | null
  deletedTests: VerificationPlan['deletedTests']
  unclassifiedTests: string[]
}

export interface CoverageGapReport {
  unclassifiedTests: string[]
  deletedTests: CoverageDeletedTest[]
  resolvedDeletedTests: CoverageDeletedTest[]
  unresolved: boolean
  unresolvedReasons: string[]
  warning: string | null
  plan: {
    unclassifiedTests: string[]
    deletedTests: VerificationPlan['deletedTests']
  }
  workspace: {
    unclassifiedTests: string[]
    deletedTests: VerificationPlan['deletedTests']
  }
  entries: CoverageGapEntry[]
  formalBlockers: string[]
  audit: WorkspaceCoverageAudit
}

export interface NodeEvidenceReport {
  required: boolean
  mode: 'none' | 'local' | 'full'
  evidenceFile: string | null
  commandExecuted: boolean
  commandExitCode: number | null
  valid: boolean
  complete: boolean
  expectedFiles: string[]
  executedFiles: string[]
  counts: Record<string, number> | null
  errors: string[]
  warnings: string[]
}

export interface BrowserEvidenceReport {
  required: boolean
  mode: 'none' | 'local' | 'full' | 'skipped_no_browser'
  runDir: string | null
  expectedRunId: string | null
  manifestRunId: string | null
  manifestPresent: boolean
  valid: boolean
  complete: boolean
  formal: boolean
  selectedStrict: boolean
  expectedFiles: string[]
  manifestFiles: string[]
  counts: Record<string, number> | null
  errors: string[]
  warnings: string[]
  verification: {
    ok: boolean
    verdict: string | null
    comparison: string | null
    runFormalEligible: boolean
    runQualification: string | null
    runStrict: boolean | null
    errors: Array<{ code: string; message: string }>
    warnings: Array<{ code: string; message: string }>
  } | null
}

export interface EvidenceReport {
  node: NodeEvidenceReport
  browser: BrowserEvidenceReport
}

export interface ExecutionReport {
  schemaVersion: 1
  kind: 'verification-execution'
  status: string
  success: boolean
  exitCode: number
  incomplete: boolean
  incompleteReasons: string[]
  formalComplete: boolean
  scope: 'no_changes' | 'docs_only' | 'local' | 'full_fallback'
  noBrowser: boolean
  fullFallback: boolean
  docsOnly: boolean
  failure: {
    buildFailed: boolean
    infraFailed: boolean
    cleanupFailed: boolean
    testFailed: boolean
    checkFailed: boolean
    stale: boolean
    staleReasons: string[]
  }
  plan: VerificationPlan
  planVsExecuted: {
    plan: {
      checks: CheckId[]
      nodeTests: string[]
      browserTests: string[]
      commands: string[]
      fullFallback: boolean
      noBrowser: boolean
      docsOnly: boolean
      clean: boolean
      skippedScope: string[]
      unclassifiedTests: string[]
    }
    executed: {
      checks: CheckId[]
      nodeTests: string[]
      browserTests: string[]
      nodeMode: 'none' | 'local' | 'full'
      browserMode: 'none' | 'local' | 'full' | 'skipped_no_browser'
      commands: string[]
    }
    addedByChecks: {
      nodeTests: string[]
      browserTests: string[]
    }
    notRun: NotRunRecord[]
    remainingFormal: string[]
  }
  checks: CheckExecution[]
  commands: ExecutedCommand[]
  evidence: EvidenceReport
  omittedBrowser: {
    files: string[]
    remainingCommands: string[]
  }
  remainingFormal: string[]
  skippedScope: string[]
  incompleteChecks: Array<{ check: CheckId | null; reason: string }>
  coverageGap: CoverageGapReport
  identity: {
    initial: IdentitySnapshot | null
    afterBuild: IdentitySnapshot | null
    final: IdentitySnapshot | null
    staleDetails: StaleDetail[]
  }
  cleanup: CleanupResult | null
  reportDir: string
  browserRunDir: string | null
  reportFiles: {
    plan: string
    json: string
    text: string
  }
  timings: {
    startedAt: string
    finishedAt: string
    durationMs: number
  }
}

export interface ExecuteCliResult {
  exitCode: number
  stdout: string
  stderr: string
}

interface PlannedExecution {
  checks: CheckId[]
  build: boolean
  style: boolean
  i18n: boolean
  docs: boolean
  i18nNodeFile: string | null
  i18nBrowserFile: string | null
  i18nBrowserRequired: boolean
  docsNodeFiles: string[]
  nodeMode: 'none' | 'local' | 'full'
  nodeFiles: string[]
  browserMode: 'none' | 'local' | 'full' | 'skipped_no_browser'
  browserFiles: string[]
  omittedBrowserFiles: string[]
  omittedRemainingCommands: string[]
  unmet: Array<{ check: CheckId | null; reason: string }>
  warnings: string[]
}

function toPosix(value: string): string {
  return value.split(sep).join('/').replace(/\\/g, '/')
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function commandDisplay(executable: string, args: string[]): string {
  return [executable, ...args].map(shellQuote).join(' ')
}

function isCodedError(error: unknown): error is { code: string; message: string; exitCode: number } {
  if (!error || typeof error !== 'object') return false
  const record = error as Record<string, unknown>
  return typeof record.code === 'string' && typeof record.message === 'string' && typeof record.exitCode === 'number'
}

export function isExecutionError(error: unknown): error is ExecuteError | { code: string; message: string; exitCode: number } {
  return error instanceof ExecuteError || isCodedError(error)
}

function listFilesIn(root: string, relativeDirectory: string, accept: (name: string) => boolean): string[] {
  const directory = resolve(root, relativeDirectory)
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(entry => entry.isFile() && accept(entry.name))
    .map(entry => `${relativeDirectory}/${entry.name}`)
    .sort()
}

export function discoverNodeTests(root: string): string[] {
  const found = new Set<string>()
  for (const path of listFilesIn(root, 'tests', name => name.endsWith('.test.ts'))) found.add(path)
  for (const path of listFilesIn(root, 'verification/collaboration', name => name.endsWith('.test.ts'))) found.add(path)
  for (const path of listFilesIn(root, 'tests/browser', name => /^browser-test-.*\.test\.ts$/.test(name))) found.add(path)
  return [...found].sort()
}

export function discoverBrowserTests(root: string): string[] {
  return listFilesIn(root, BROWSER_INVENTORY_DIR, name => name.endsWith('.spec.ts') && !/^browser-test-.*\.test\.ts$/.test(name))
}

function isFile(root: string, relativePath: string): boolean {
  try {
    return statSync(resolve(root, relativePath)).isFile()
  } catch {
    return false
  }
}

function normalizePlanRelativePath(input: unknown, label: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new ExecuteError('INVALID_PLAN_FILE', `${label}: expected a non-empty path`)
  }
  if (input.includes('\0')) throw new ExecuteError('INVALID_PLAN_FILE', `${label}: path contains a NUL byte`)
  if (input.startsWith('-')) throw new ExecuteError('INVALID_PLAN_FILE', `${label}: path must not start with "-"`)
  const slashed = input.replace(/\\/g, '/')
  if (/^[A-Za-z]:\//.test(slashed) || slashed.startsWith('/')) {
    throw new ExecuteError('INVALID_PLAN_FILE', `${label}: absolute path is not allowed: ${JSON.stringify(input)}`)
  }
  const segments = slashed.split('/')
  if (segments.some(segment => segment === '..')) {
    throw new ExecuteError('INVALID_PLAN_FILE', `${label}: path escapes the repository root: ${JSON.stringify(input)}`)
  }
  const normalized = segments.filter(segment => segment !== '' && segment !== '.').join('/')
  if (!normalized) throw new ExecuteError('INVALID_PLAN_FILE', `${label}: ${JSON.stringify(input)} is not a file path`)
  return normalized
}

export interface PlanBindingCheck {
  stale: boolean
  staleDetails: StaleDetail[]
  currentPlan: VerificationPlan | null
  /** True when currentPlan used the default working-tree scope relative to HEAD. */
  workspaceScope: boolean
}

const PLAN_BINDING_IGNORED_FIELDS = new Set(['estimates', 'deletedTests'])
const PLAN_BINDING_PATH_LIST_FIELDS = new Set(['explicitFiles', 'nodeTests', 'browserTests', 'unclassifiedTests'])
const PLAN_BINDING_SORTED_LIST_FIELDS = new Set([
  'explicitFiles', 'nodeTests', 'browserTests', 'unclassifiedTests',
  'modules', 'checks', 'skippedScope', 'warnings', 'reasons', 'fullFallbackReasons',
  'remainingFormal', 'commands',
])

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalizePlanValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizePlanValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort(compareText)) {
      result[key] = canonicalizePlanValue(record[key])
    }
    return result
  }
  return value
}

function normalizePathValue(value: unknown): unknown {
  return typeof value === 'string' ? value.replace(/\\/g, '/') : value
}

function normalizeFilesForBinding(value: unknown): unknown {
  if (!Array.isArray(value)) return canonicalizePlanValue(value)
  const entries = value.map(entry => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return canonicalizePlanValue(entry)
    const record = entry as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const key of Object.keys(record)) {
      normalized[key] = key === 'path' || key === 'oldPath' || key === 'newPath'
        ? normalizePathValue(record[key])
        : record[key]
    }
    return canonicalizePlanValue(normalized)
  })
  entries.sort((left, right) => {
    const leftRecord = (left !== null && typeof left === 'object' ? left : {}) as Record<string, unknown>
    const rightRecord = (right !== null && typeof right === 'object' ? right : {}) as Record<string, unknown>
    return compareText(String(leftRecord.path ?? ''), String(rightRecord.path ?? ''))
      || compareText(String(leftRecord.status ?? ''), String(rightRecord.status ?? ''))
      || compareText(JSON.stringify(left), JSON.stringify(right))
  })
  return entries
}

function normalizeModuleReasonsForBinding(value: unknown): unknown {
  if (!Array.isArray(value)) return canonicalizePlanValue(value)
  const entries = value.map(entry => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return canonicalizePlanValue(entry)
    const record = entry as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const key of Object.keys(record)) {
      if (key === 'reasons' && Array.isArray(record[key])) {
        normalized[key] = [...(record[key] as unknown[])].map(String).sort(compareText)
      } else {
        normalized[key] = record[key]
      }
    }
    return canonicalizePlanValue(normalized)
  })
  entries.sort((left, right) => {
    const leftRecord = (left !== null && typeof left === 'object' ? left : {}) as Record<string, unknown>
    const rightRecord = (right !== null && typeof right === 'object' ? right : {}) as Record<string, unknown>
    return compareText(String(leftRecord.module ?? ''), String(rightRecord.module ?? ''))
      || compareText(JSON.stringify(left), JSON.stringify(right))
  })
  return entries
}

function normalizePlanForBinding(plan: VerificationPlan): Record<string, unknown> {
  const raw = plan as unknown as Record<string, unknown>
  const normalized: Record<string, unknown> = {}
  for (const key of Object.keys(raw).sort(compareText)) {
    if (PLAN_BINDING_IGNORED_FIELDS.has(key)) continue
    const value = raw[key]
    if (key === 'files') {
      normalized[key] = normalizeFilesForBinding(value)
    } else if (key === 'moduleReasons') {
      normalized[key] = normalizeModuleReasonsForBinding(value)
    } else if (PLAN_BINDING_SORTED_LIST_FIELDS.has(key) && Array.isArray(value)) {
      const list = PLAN_BINDING_PATH_LIST_FIELDS.has(key)
        ? value.map(normalizePathValue)
        : [...value]
      normalized[key] = list.sort((left, right) => compareText(String(left), String(right)))
    } else {
      normalized[key] = canonicalizePlanValue(value)
    }
  }
  return normalized
}

function describeBindingValue(value: unknown, limit = 400): string | null {
  if (value === undefined) return null
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return String(value)
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

function describeStringListChange(key: string, expected: string[], actual: string[]): string {
  const expectedSet = new Set(expected)
  const actualSet = new Set(actual)
  const added = actual.filter(item => !expectedSet.has(item))
  const removed = expected.filter(item => !actualSet.has(item))
  const parts: string[] = []
  if (added.length > 0) parts.push(`added: ${added.join(', ')}`)
  if (removed.length > 0) parts.push(`removed: ${removed.join(', ')}`)
  return `Plan is stale: ${key} changed since plan generation (${parts.length > 0 ? parts.join('; ') : 'order or multiplicity changed'})`
}

function describeFilesChange(expected: unknown, actual: unknown): string {
  const toEntries = (value: unknown): Array<Record<string, unknown>> =>
    Array.isArray(value)
      ? value.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object' && !Array.isArray(entry))
      : []
  const expectedEntries = toEntries(expected)
  const actualEntries = toEntries(actual)
  const keyOf = (entry: Record<string, unknown>): string => JSON.stringify(entry)
  const expectedByPath = new Map<string, Record<string, unknown>>()
  const actualByPath = new Map<string, Record<string, unknown>>()
  for (const entry of expectedEntries) expectedByPath.set(String(entry.path ?? ''), entry)
  for (const entry of actualEntries) actualByPath.set(String(entry.path ?? ''), entry)
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const path of [...actualByPath.keys()].sort(compareText)) {
    if (!expectedByPath.has(path)) added.push(path)
  }
  for (const path of [...expectedByPath.keys()].sort(compareText)) {
    if (!actualByPath.has(path)) removed.push(path)
  }
  for (const path of [...actualByPath.keys()].sort(compareText)) {
    const before = expectedByPath.get(path)
    const after = actualByPath.get(path)
    if (!before || !after) continue
    if (keyOf(before) !== keyOf(after)) {
      const beforeStatus = String(before.status ?? '')
      const afterStatus = String(after.status ?? '')
      changed.push(beforeStatus === afterStatus ? path : `${path} (${beforeStatus} -> ${afterStatus})`)
    }
  }
  const parts: string[] = []
  if (added.length > 0) parts.push(`added: ${added.join(', ')}`)
  if (removed.length > 0) parts.push(`removed: ${removed.join(', ')}`)
  if (changed.length > 0) parts.push(`changed: ${changed.join(', ')}`)
  return `Plan is stale: files changed since plan generation (${parts.length > 0 ? parts.join('; ') : 'file details changed'})`
}

function describeModuleReasonsChange(expected: unknown, actual: unknown): string {
  const toMap = (value: unknown): Map<string, string> => {
    const map = new Map<string, string>()
    if (!Array.isArray(value)) return map
    for (const entry of value) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      map.set(String(record.module ?? ''), JSON.stringify(entry))
    }
    return map
  }
  const expectedMap = toMap(expected)
  const actualMap = toMap(actual)
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const moduleId of [...actualMap.keys()].sort(compareText)) {
    if (!expectedMap.has(moduleId)) added.push(moduleId)
    else if (expectedMap.get(moduleId) !== actualMap.get(moduleId)) changed.push(moduleId)
  }
  for (const moduleId of [...expectedMap.keys()].sort(compareText)) {
    if (!actualMap.has(moduleId)) removed.push(moduleId)
  }
  const parts: string[] = []
  if (added.length > 0) parts.push(`added modules: ${added.join(', ')}`)
  if (removed.length > 0) parts.push(`removed modules: ${removed.join(', ')}`)
  if (changed.length > 0) parts.push(`changed modules: ${changed.join(', ')}`)
  return `Plan is stale: moduleReasons changed since plan generation (${parts.length > 0 ? parts.join('; ') : 'module reasons changed'})`
}

function normalizeDeletedTestForBinding(item: unknown): Record<string, unknown> | null {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
  const raw = item as Record<string, unknown>
  const normalized: Record<string, unknown> = {}
  for (const key of Object.keys(raw)) {
    if (key === 'path' || key === 'oldPath' || key === 'newPath') normalized[key] = normalizePathValue(raw[key])
    else if (key === 'owners' && Array.isArray(raw[key])) {
      normalized[key] = [...(raw[key] as unknown[])].map(String).sort(compareText)
    } else normalized[key] = raw[key]
  }
  return canonicalizePlanValue(normalized) as Record<string, unknown>
}

function deletedTestEntriesEquivalent(expected: Record<string, unknown> | null, actual: Record<string, unknown> | null): boolean {
  if (!expected || !actual) return JSON.stringify(expected) === JSON.stringify(actual)
  if (JSON.stringify(expected) === JSON.stringify(actual)) return true
  const expectedDisposition = expected.disposition
  const actualDisposition = actual.disposition
  if (expectedDisposition === actualDisposition) return false
  // A plan may carry an explicit owner disposition (for example "resolved")
  // for a deletion the planner still reports as requiring disposition. Treat
  // that as an intentional plan decision; any other disposition change is stale.
  const explicitOverride = typeof expectedDisposition === 'string'
    && expectedDisposition.length > 0
    && expectedDisposition !== 'requires-owner-disposition'
    && expectedDisposition !== 'replacement-verified'
  if (!explicitOverride || actualDisposition !== 'requires-owner-disposition') return false
  const expectedRest: Record<string, unknown> = { ...expected }
  const actualRest: Record<string, unknown> = { ...actual }
  delete expectedRest.disposition
  delete actualRest.disposition
  return JSON.stringify(expectedRest) === JSON.stringify(actualRest)
}

function diffDeletedTestsForBinding(
  expected: VerificationPlan['deletedTests'],
  actual: VerificationPlan['deletedTests'],
): StaleDetail[] {
  const expectedItems = Array.isArray(expected) ? expected : []
  const actualItems = Array.isArray(actual) ? actual : []
  const expectedByPath = new Map<string, Record<string, unknown> | null>()
  const actualByPath = new Map<string, Record<string, unknown> | null>()
  const leftovers: Array<{ side: 'expected' | 'actual'; value: unknown }> = []
  const collect = (
    items: unknown[],
    target: Map<string, Record<string, unknown> | null>,
    side: 'expected' | 'actual',
  ): void => {
    for (const item of items) {
      const normalized = normalizeDeletedTestForBinding(item)
      const path = normalized && typeof normalized.path === 'string' ? normalized.path : null
      if (path === null) leftovers.push({ side, value: canonicalizePlanValue(item) })
      else target.set(path, normalized)
    }
  }
  collect(expectedItems as unknown[], expectedByPath, 'expected')
  collect(actualItems as unknown[], actualByPath, 'actual')
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const path of [...actualByPath.keys()].sort(compareText)) {
    if (!expectedByPath.has(path)) added.push(path)
  }
  for (const path of [...expectedByPath.keys()].sort(compareText)) {
    if (!actualByPath.has(path)) removed.push(path)
  }
  for (const path of [...expectedByPath.keys()].sort(compareText)) {
    if (!actualByPath.has(path)) continue
    if (!deletedTestEntriesEquivalent(expectedByPath.get(path) ?? null, actualByPath.get(path) ?? null)) {
      changed.push(path)
    }
  }
  const leftoverChanged = JSON.stringify(leftovers.filter(item => item.side === 'expected').map(item => item.value))
    !== JSON.stringify(leftovers.filter(item => item.side === 'actual').map(item => item.value))
  const parts: string[] = []
  if (added.length > 0) parts.push(`added: ${added.join(', ')}`)
  if (removed.length > 0) parts.push(`removed: ${removed.join(', ')}`)
  if (changed.length > 0) parts.push(`changed: ${changed.join(', ')}`)
  if (leftoverChanged) parts.push('unrecognized deleted test records changed')
  if (parts.length === 0) return []
  return [{
    field: 'plan:deletedTests',
    expected: describeBindingValue(expected),
    actual: describeBindingValue(actual),
    message: `Plan is stale: deletedTests changed since plan generation (${parts.join('; ')})`,
  }]
}

function diffPlanBinding(expected: VerificationPlan, actual: VerificationPlan): StaleDetail[] {
  const expectedNormalized = normalizePlanForBinding(expected)
  const actualNormalized = normalizePlanForBinding(actual)
  const details: StaleDetail[] = []
  const keys = [...new Set([...Object.keys(expectedNormalized), ...Object.keys(actualNormalized)])].sort(compareText)
  for (const key of keys) {
    const left = expectedNormalized[key]
    const right = actualNormalized[key]
    const leftJson = JSON.stringify(left)
    const rightJson = JSON.stringify(right)
    if (leftJson === rightJson) continue
    let message: string
    if (key === 'files') {
      message = describeFilesChange(left, right)
    } else if (key === 'moduleReasons') {
      message = describeModuleReasonsChange(left, right)
    } else if (Array.isArray(left) && Array.isArray(right) && left.every(item => typeof item === 'string') && right.every(item => typeof item === 'string')) {
      message = describeStringListChange(key, left as string[], right as string[])
    } else {
      message = `Plan is stale: ${key} changed since plan generation (expected ${describeBindingValue(left) ?? 'null'}; actual ${describeBindingValue(right) ?? 'null'})`
    }
    details.push({
      field: `plan:${key}`,
      expected: describeBindingValue(left),
      actual: describeBindingValue(right),
      message,
    })
  }
  details.push(...diffDeletedTestsForBinding(expected.deletedTests, actual.deletedTests))
  return details
}

function buildPlanBindingOptions(plan: VerificationPlan): { options: PlanOptions; workspaceScope: boolean } {
  const options: PlanOptions = {
    cwd: plan.repoRoot,
    noBrowser: plan.noBrowser === true,
  }
  if (plan.mode === 'base') {
    if (typeof plan.base === 'string' && plan.base.length > 0) options.base = plan.base
  } else if (plan.mode === 'commit') {
    if (typeof plan.commit === 'string' && plan.commit.length > 0) options.commit = plan.commit
  } else if (plan.mode === 'range') {
    if (typeof plan.range === 'string' && plan.range.length > 0) options.range = plan.range
  } else if (plan.mode === 'explicit') {
    options.files = Array.isArray(plan.explicitFiles) ? [...plan.explicitFiles] : []
  }
  const workspaceScope = options.base === undefined
    && options.commit === undefined
    && options.range === undefined
    && options.files === undefined
  return { options, workspaceScope }
}

export function checkPlanBinding(plan: VerificationPlan): PlanBindingCheck {
  if (plan === null || typeof plan !== 'object') {
    const detail: StaleDetail = {
      field: 'plan:input',
      expected: 'verification plan object',
      actual: String(plan),
      message: 'Plan is stale: verification plan is missing or invalid',
    }
    return { stale: true, staleDetails: [detail], currentPlan: null, workspaceScope: false }
  }
  if (typeof plan.repoRoot !== 'string' || plan.repoRoot.length === 0) {
    const detail: StaleDetail = {
      field: 'plan:repoRoot',
      expected: 'repository root path',
      actual: String(plan.repoRoot),
      message: 'Plan is stale: verification plan has no repository root to recompute its scope',
    }
    return { stale: true, staleDetails: [detail], currentPlan: null, workspaceScope: false }
  }
  const { options, workspaceScope } = buildPlanBindingOptions(plan)
  let currentPlan: VerificationPlan
  try {
    currentPlan = planVerification(options)
  } catch (error) {
    const code = isCodedError(error) ? error.code : null
    const message = error instanceof Error ? error.message : String(error)
    const detail: StaleDetail = {
      field: 'plan:error',
      expected: 'current verification plan',
      actual: code ? `${code}: ${message}` : message,
      message: `Plan is stale: unable to recompute verification plan for its declared scope (${code ? `${code}: ` : ''}${message})`,
    }
    return { stale: true, staleDetails: [detail], currentPlan: null, workspaceScope }
  }
  const details = diffPlanBinding(plan, currentPlan)
  return { stale: details.length > 0, staleDetails: details, currentPlan, workspaceScope }
}

function emptyWorkspaceCoverageAudit(required: boolean): WorkspaceCoverageAudit {
  return {
    required,
    performed: false,
    available: null,
    reusedPlanBinding: false,
    mode: 'working-tree',
    error: null,
    deletedTests: [],
    unclassifiedTests: [],
  }
}

function runWorkspaceCoverageAudit(
  plan: VerificationPlan,
  planBinding: PlanBindingCheck,
  root: string,
): WorkspaceCoverageAudit {
  if (planBinding.workspaceScope && planBinding.currentPlan !== null) {
    const current = planBinding.currentPlan
    return {
      required: true,
      performed: true,
      available: true,
      reusedPlanBinding: true,
      mode: 'working-tree',
      error: null,
      deletedTests: [...current.deletedTests],
      unclassifiedTests: [...current.unclassifiedTests],
    }
  }
  try {
    const workspacePlan = planVerification({ cwd: root, noBrowser: plan.noBrowser === true })
    return {
      required: true,
      performed: true,
      available: true,
      reusedPlanBinding: false,
      mode: 'working-tree',
      error: null,
      deletedTests: [...workspacePlan.deletedTests],
      unclassifiedTests: [...workspacePlan.unclassifiedTests],
    }
  } catch (error) {
    const code = isCodedError(error) ? error.code : null
    const message = error instanceof Error ? error.message : String(error)
    return {
      required: true,
      performed: true,
      available: false,
      reusedPlanBinding: false,
      mode: 'working-tree',
      error: code ? `${code}: ${message}` : message,
      deletedTests: [],
      unclassifiedTests: [],
    }
  }
}

function isDeletedDispositionUnresolved(item: DeletedTestDisposition | null | undefined): boolean {
  if (!item) return true
  return typeof item.disposition !== 'string'
    || item.disposition.length === 0
    || item.disposition === 'requires-owner-disposition'
}

function normalizeOriginDeletedItems(items: VerificationPlan['deletedTests']): DeletedTestDisposition[] {
  const byPath = new Map<string, DeletedTestDisposition>()
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw !== 'object' || typeof raw.path !== 'string' || raw.path.length === 0) continue
    const existing = byPath.get(raw.path)
    if (!existing) {
      byPath.set(raw.path, raw)
      continue
    }
    const owners = [...new Set([...(existing.owners ?? []), ...(raw.owners ?? [])])].sort(compareText)
    const keep = isDeletedDispositionUnresolved(existing) && !isDeletedDispositionUnresolved(raw) ? raw : existing
    byPath.set(raw.path, {
      ...keep,
      owners,
      owner: owners.length > 0 ? owners.join(', ') : 'unknown',
    })
  }
  return [...byPath.values()].sort((left, right) => compareText(left.path, right.path))
}

function unclassifiedAction(path: string): string {
  return `Map ${path} to a module or tooling owner in scripts/verification-map.json, or remove the retired test.`
}

interface CoverageGapComputation {
  report: CoverageGapReport
  unresolved: boolean
  formalBlockers: string[]
}

function computeCoverageGap(
  plan: VerificationPlan,
  workspaceAudit: WorkspaceCoverageAudit,
  auditRequired: boolean,
): CoverageGapComputation {
  const planUnclassified = [...new Set(Array.isArray(plan.unclassifiedTests) ? plan.unclassifiedTests : [])].sort(compareText)
  const workspaceAvailable = workspaceAudit.available === true
  const workspaceUnclassified = workspaceAvailable
    ? [...new Set(Array.isArray(workspaceAudit.unclassifiedTests) ? workspaceAudit.unclassifiedTests : [])].sort(compareText)
    : []
  const unclassifiedTests = [...new Set([...planUnclassified, ...workspaceUnclassified])].sort(compareText)

  const planDeletedItems = normalizeOriginDeletedItems(plan.deletedTests)
  const workspaceDeletedItems = workspaceAvailable ? normalizeOriginDeletedItems(workspaceAudit.deletedTests) : []
  const planDeletedByPath = new Map(planDeletedItems.map(item => [item.path, item]))
  const workspaceDeletedByPath = new Map(workspaceDeletedItems.map(item => [item.path, item]))
  const deletedPaths = [...new Set([...planDeletedByPath.keys(), ...workspaceDeletedByPath.keys()])].sort(compareText)

  const entries: CoverageGapEntry[] = []
  const gapReasons: string[] = []
  const coverageFormalBlockers: string[] = []

  for (const path of unclassifiedTests) {
    const origins: CoverageGapOrigin[] = []
    if (planUnclassified.includes(path)) origins.push('plan')
    if (workspaceUnclassified.includes(path)) origins.push('workspace')
    const action = unclassifiedAction(path)
    for (const origin of origins) {
      entries.push({
        origin,
        kind: 'unclassified-test',
        path,
        owner: null,
        owners: [],
        action,
        message: `Unclassified runnable test ${path} reported by the ${origin === 'plan' ? 'plan' : 'workspace coverage audit'}.`,
        category: null,
        disposition: null,
        resolved: false,
        deletedAtBase: null,
      })
    }
    const originLabel = origins.join('+')
    gapReasons.push(`Unclassified runnable test reported by the map: ${path} [origin=${originLabel}; action=${action}]`)
    coverageFormalBlockers.push(`unresolved coverage gap: unclassified runnable test ${path} [origin=${originLabel}]`)
  }

  for (const item of planDeletedItems) {
    entries.push({
      origin: 'plan',
      kind: 'deleted-test',
      path: item.path,
      owner: item.owner,
      owners: [...(item.owners ?? [])].sort(compareText),
      action: item.action ?? null,
      message: item.message ?? `Deleted test ${item.path} reported by the plan.`,
      category: item.category ?? null,
      disposition: typeof item.disposition === 'string' ? item.disposition : null,
      resolved: !isDeletedDispositionUnresolved(item),
      deletedAtBase: item.deletedAtBase ?? null,
    })
  }
  for (const item of workspaceDeletedItems) {
    entries.push({
      origin: 'workspace',
      kind: 'deleted-test',
      path: item.path,
      owner: item.owner,
      owners: [...(item.owners ?? [])].sort(compareText),
      action: item.action ?? null,
      message: item.message ?? `Deleted test ${item.path} reported by the workspace coverage audit.`,
      category: item.category ?? null,
      disposition: typeof item.disposition === 'string' ? item.disposition : null,
      resolved: !isDeletedDispositionUnresolved(item),
      deletedAtBase: item.deletedAtBase ?? null,
    })
  }
  entries.sort((left, right) =>
    compareText(left.kind, right.kind)
    || compareText(left.path, right.path)
    || compareText(left.origin, right.origin))

  const deletedTests: CoverageDeletedTest[] = []
  for (const path of deletedPaths) {
    const planItem = planDeletedByPath.get(path) ?? null
    const workspaceItem = workspaceDeletedByPath.get(path) ?? null
    if (!planItem && !workspaceItem) continue
    const origins: CoverageGapOrigin[] = []
    if (planItem) origins.push('plan')
    if (workspaceItem) origins.push('workspace')
    const ownersSet = new Set<string>()
    for (const item of [planItem, workspaceItem]) {
      for (const owner of item?.owners ?? []) {
        if (typeof owner === 'string' && owner.length > 0) ownersSet.add(owner)
      }
    }
    const owners = [...ownersSet].sort(compareText)
    const owner = owners.length > 0 ? owners.join(', ') : 'unknown'
    const planResolved = planItem !== null && !isDeletedDispositionUnresolved(planItem)
    const workspaceResolved = workspaceItem !== null && !isDeletedDispositionUnresolved(workspaceItem)
    let resolved = false
    let disposition = 'requires-owner-disposition'
    let resolutionItem: DeletedTestDisposition | null = null
    if (planResolved) {
      resolved = true
      disposition = planItem!.disposition
      resolutionItem = planItem
    } else if (!planItem && workspaceResolved) {
      resolved = true
      disposition = workspaceItem!.disposition
      resolutionItem = workspaceItem
    }
    const primary = resolutionItem ?? planItem ?? workspaceItem
    if (!primary) continue
    const category = planItem?.category ?? workspaceItem?.category ?? 'unknown'
    const deletedAtBase = planItem?.deletedAtBase ?? workspaceItem?.deletedAtBase ?? null
    const messages = [...new Set([planItem?.message, workspaceItem?.message]
      .filter((value): value is string => typeof value === 'string' && value.length > 0))].sort(compareText)
    const action = resolved ? null : (planItem?.action ?? workspaceItem?.action ?? primary.action ?? null)
    const merged: CoverageDeletedTest = {
      ...primary,
      path,
      oldPath: primary.oldPath ?? path,
      owners,
      owner,
      category,
      deletedAtBase,
      disposition,
      resolved,
      action,
      message: primary.message ?? messages[0] ?? `Deleted test ${path}`,
      origins,
      messages,
      planAction: planItem?.action ?? null,
      workspaceAction: workspaceItem?.action ?? null,
    }
    deletedTests.push(merged)
    if (!resolved) {
      const originLabel = origins.join('+')
      gapReasons.push(
        `Deleted test requires owner disposition: ${path} [origin=${originLabel}; category=${category}; owner=${owner}; action=${action ?? 'none'}]`,
      )
      coverageFormalBlockers.push(
        `unresolved coverage gap: deleted test ${path} [origin=${originLabel}; owner=${owner}; action=${action ?? 'none'}]`,
      )
    }
  }

  if (auditRequired && workspaceAudit.available !== true) {
    const detail = workspaceAudit.error ?? 'workspace coverage audit was not performed'
    gapReasons.push(`Workspace coverage audit unavailable: ${detail}`)
    coverageFormalBlockers.push(`workspace coverage audit unavailable/incomplete: ${detail}`)
  }

  const unresolved = gapReasons.length > 0
  const formalBlockers = [...new Set(coverageFormalBlockers)]
  return {
    unresolved,
    formalBlockers,
    report: {
      unclassifiedTests,
      deletedTests,
      resolvedDeletedTests: deletedTests.filter(item => item.resolved),
      unresolved,
      unresolvedReasons: [...new Set(gapReasons)],
      warning: gapReasons.length > 0 ? [...new Set(gapReasons)].join('; ') : null,
      plan: {
        unclassifiedTests: planUnclassified,
        deletedTests: planDeletedItems,
      },
      workspace: {
        unclassifiedTests: workspaceUnclassified,
        deletedTests: workspaceDeletedItems,
      },
      entries,
      formalBlockers,
      audit: workspaceAudit,
    },
  }
}

function validatePlanEnvelope(plan: VerificationPlan, root: string): void {
  const checks: CheckId[] = []
  for (const raw of plan.checks) {
    if (!['build', 'style', 'i18n', 'docs'].includes(raw)) {
      throw new ExecuteError('INVALID_PLAN_CHECK', `Unsupported planned check: ${JSON.stringify(raw)}`)
    }
    if (!checks.includes(raw)) checks.push(raw)
  }
  const nodeSeen = new Set<string>()
  for (const [index, raw] of plan.nodeTests.entries()) {
    const path = normalizePlanRelativePath(raw, `plan.nodeTests[${index}]`)
    if (nodeSeen.has(path)) {
      throw new ExecuteError('INVALID_PLAN_FILE', `plan.nodeTests[${index}] is duplicated: ${path}`)
    }
    nodeSeen.add(path)
  }
  const browserSeen = new Set<string>()
  for (const [index, raw] of plan.browserTests.entries()) {
    const path = normalizePlanRelativePath(raw, `plan.browserTests[${index}]`)
    if (browserSeen.has(path)) {
      throw new ExecuteError('INVALID_PLAN_FILE', `plan.browserTests[${index}] is duplicated: ${path}`)
    }
    browserSeen.add(path)
  }
  const browserRunnerAvailable = isFile(root, 'scripts/browser-tests.ts')
  const browserRequested = !plan.noBrowser
    && browserRunnerAvailable
    && (plan.fullFallback || plan.browserTests.length > 0)
  if (browserRequested && !checks.includes('build')) {
    throw new ExecuteError(
      'INVALID_PLAN',
      `Browser tests require the planned build check, but plan.checks=[${plan.checks.join(', ')}] does not include "build"`,
      EXIT_CODES.USAGE,
    )
  }
}

function buildStalePlanExecution(plan: VerificationPlan): PlannedExecution {
  const checks: CheckId[] = []
  for (const raw of plan.checks) {
    if (['build', 'style', 'i18n', 'docs'].includes(raw) && !checks.includes(raw)) checks.push(raw)
  }
  const build = checks.includes('build')
  const style = checks.includes('style')
  const i18n = checks.includes('i18n')
  const docs = checks.includes('docs')
  const nodeMode: PlannedExecution['nodeMode'] = plan.fullFallback
    ? 'full'
    : plan.nodeTests.length > 0
      ? 'local'
      : 'none'
  const browserMode: PlannedExecution['browserMode'] = plan.noBrowser
    ? 'skipped_no_browser'
    : plan.fullFallback
      ? 'full'
      : plan.browserTests.length > 0
        ? 'local'
        : 'none'
  return {
    checks,
    build,
    style,
    i18n,
    docs,
    i18nNodeFile: null,
    i18nBrowserFile: null,
    i18nBrowserRequired: false,
    docsNodeFiles: [],
    nodeMode,
    nodeFiles: nodeMode === 'none' ? [] : [...plan.nodeTests].sort(),
    browserMode,
    browserFiles: browserMode === 'local' || browserMode === 'full' ? [...plan.browserTests].sort() : [],
    omittedBrowserFiles: plan.noBrowser ? [...plan.browserTests].sort() : [],
    omittedRemainingCommands: [],
    unmet: [],
    warnings: [],
  }
}

function validatePlannedTestFiles(
  root: string,
  nodeInventory: Set<string>,
  browserInventory: Set<string>,
  nodeTests: string[],
  browserTests: string[],
): { nodeTests: string[]; browserTests: string[] } {
  const validatedNode: string[] = []
  const seenNode = new Set<string>()
  for (const [index, raw] of nodeTests.entries()) {
    const path = normalizePlanRelativePath(raw, `plan.nodeTests[${index}]`)
    if (seenNode.has(path)) {
      throw new ExecuteError('INVALID_PLAN_FILE', `plan.nodeTests[${index}] is duplicated: ${path}`)
    }
    seenNode.add(path)
    if (!nodeInventory.has(path)) {
      throw new ExecuteError(
        'INVALID_PLAN_FILE',
        `plan.nodeTests[${index}] is not a discovered Node test: ${path}`,
      )
    }
    if (!isFile(root, path)) {
      throw new ExecuteError('INVALID_PLAN_FILE', `plan.nodeTests[${index}] does not exist: ${path}`)
    }
    validatedNode.push(path)
  }
  const validatedBrowser: string[] = []
  const seenBrowser = new Set<string>()
  for (const [index, raw] of browserTests.entries()) {
    const path = normalizePlanRelativePath(raw, `plan.browserTests[${index}]`)
    if (seenBrowser.has(path)) {
      throw new ExecuteError('INVALID_PLAN_FILE', `plan.browserTests[${index}] is duplicated: ${path}`)
    }
    seenBrowser.add(path)
    if (!browserInventory.has(path)) {
      throw new ExecuteError(
        'INVALID_PLAN_FILE',
        `plan.browserTests[${index}] is not a discovered browser spec: ${path}`,
      )
    }
    if (!isFile(root, path)) {
      throw new ExecuteError('INVALID_PLAN_FILE', `plan.browserTests[${index}] does not exist: ${path}`)
    }
    validatedBrowser.push(path)
  }
  return { nodeTests: [...validatedNode].sort(), browserTests: [...validatedBrowser].sort() }
}

function buildPlannedExecution(plan: VerificationPlan, root: string): PlannedExecution {
  const nodeInventory = new Set(discoverNodeTests(root))
  const browserInventory = new Set(discoverBrowserTests(root))
  const { nodeTests: validatedPlanNode, browserTests: validatedPlanBrowser } = validatePlannedTestFiles(
    root, nodeInventory, browserInventory, plan.nodeTests, plan.browserTests,
  )

  const checks: CheckId[] = []
  const unmet: Array<{ check: CheckId | null; reason: string }> = []
  const warnings: string[] = []
  for (const raw of plan.checks) {
    if (!['build', 'style', 'i18n', 'docs'].includes(raw)) {
      throw new ExecuteError('INVALID_PLAN_CHECK', `Unsupported planned check: ${JSON.stringify(raw)}`)
    }
    if (!checks.includes(raw)) checks.push(raw)
  }
  const build = checks.includes('build')
  const style = checks.includes('style')
  const i18n = checks.includes('i18n')
  const docs = checks.includes('docs')

  // The executor consumes the normalized plan exactly as provided. Check
  // coverage files must already be part of plan.nodeTests/plan.browserTests;
  // the executor never silently adds unplanned tests.
  let i18nNodeFile: string | null = null
  let i18nBrowserFile: string | null = null
  let i18nBrowserRequired = false
  const omittedBrowserFiles = new Set<string>()
  if (i18n) {
    const i18nTest = 'tests/i18n.test.ts'
    if (nodeInventory.has(i18nTest) && isFile(root, i18nTest)) {
      i18nNodeFile = i18nTest
      if (!validatedPlanNode.includes(i18nTest)) {
        unmet.push({ check: 'i18n', reason: `i18n check requires ${i18nTest} in plan.nodeTests` })
      }
    } else {
      unmet.push({ check: 'i18n', reason: `i18n check requires discovered ${i18nTest}` })
    }
    const languageSpec = 'tests/browser/language.spec.ts'
    if (browserInventory.has(languageSpec) && isFile(root, languageSpec)) {
      i18nBrowserRequired = true
      if (plan.noBrowser) {
        omittedBrowserFiles.add(languageSpec)
      } else if (!validatedPlanBrowser.includes(languageSpec)) {
        unmet.push({ check: 'i18n', reason: `i18n check requires ${languageSpec} in plan.browserTests` })
      } else {
        i18nBrowserFile = languageSpec
      }
    } else if (!plan.noBrowser) {
      warnings.push(`i18n check browser language coverage not discovered: ${languageSpec}`)
    }
  }

  const docsNodeFiles: string[] = []
  if (docs) {
    const discoveredDocs = DOCS_TEST_FILES.filter(file => nodeInventory.has(file) && isFile(root, file))
    if (discoveredDocs.length === 0) {
      unmet.push({ check: 'docs', reason: 'docs check has no discovered documentation test files' })
    } else {
      docsNodeFiles.push(...discoveredDocs)
      for (const file of discoveredDocs) {
        if (!validatedPlanNode.includes(file)) {
          unmet.push({ check: 'docs', reason: `docs check requires ${file} in plan.nodeTests` })
        }
      }
    }
  }

  if (style && !isFile(root, 'scripts/check-styles.ts')) {
    unmet.push({ check: 'style', reason: 'style check script not found: scripts/check-styles.ts' })
  }

  let nodeMode: PlannedExecution['nodeMode'] = 'none'
  let nodeFiles: string[] = []
  if (plan.fullFallback) {
    if (!isFile(root, 'scripts/run-regression-tests.ts')) {
      unmet.push({ check: null, reason: 'node test runner not found: scripts/run-regression-tests.ts' })
    } else {
      nodeMode = 'full'
      nodeFiles = [...validatedPlanNode]
    }
  } else if (validatedPlanNode.length > 0) {
    if (!isFile(root, 'scripts/run-regression-tests.ts')) {
      unmet.push({ check: null, reason: 'node test runner not found: scripts/run-regression-tests.ts' })
    } else {
      nodeMode = 'local'
      nodeFiles = [...validatedPlanNode]
    }
  }

  let browserMode: PlannedExecution['browserMode'] = 'none'
  let browserFiles: string[] = []
  if (plan.noBrowser) {
    browserMode = 'skipped_no_browser'
    for (const file of validatedPlanBrowser) omittedBrowserFiles.add(file)
    for (const item of plan.skippedScope) {
      const prefix = 'browser test omitted by --no-browser: '
      if (item.startsWith(prefix)) omittedBrowserFiles.add(item.slice(prefix.length))
    }
  } else if (plan.fullFallback) {
    if (!isFile(root, 'scripts/browser-tests.ts')) {
      unmet.push({ check: null, reason: 'browser test runner not found: scripts/browser-tests.ts' })
    } else {
      browserMode = 'full'
      browserFiles = [...validatedPlanBrowser]
    }
  } else if (validatedPlanBrowser.length > 0) {
    if (!isFile(root, 'scripts/browser-tests.ts')) {
      unmet.push({ check: null, reason: 'browser test runner not found: scripts/browser-tests.ts' })
    } else {
      browserMode = 'local'
      browserFiles = [...validatedPlanBrowser]
    }
  }

  if ((browserMode === 'local' || browserMode === 'full') && !build) {
    throw new ExecuteError(
      'INVALID_PLAN',
      `Browser tests require the planned build check, but plan.checks=[${plan.checks.join(', ')}] does not include "build"`,
      EXIT_CODES.USAGE,
    )
  }

  const omittedRemainingCommands: string[] = []
  if (plan.noBrowser) {
    const fullBrowserRequired = plan.fullFallback
      || plan.skippedScope.some(item => item.includes('full browser acceptance omitted by --no-browser'))
    if (fullBrowserRequired) {
      omittedRemainingCommands.push('pnpm test:browser:serial')
    }
    if (omittedBrowserFiles.size > 0) {
      omittedRemainingCommands.push(
        `node scripts/browser-tests.ts --mode serial --selection-origin affected --file ${[...omittedBrowserFiles].sort().join(' --file ')}`,
      )
    }
  }

  return {
    checks,
    build,
    style,
    i18n,
    docs,
    i18nNodeFile,
    i18nBrowserFile,
    i18nBrowserRequired,
    docsNodeFiles,
    nodeMode,
    nodeFiles,
    browserMode,
    browserFiles,
    omittedBrowserFiles: [...omittedBrowserFiles].sort(),
    omittedRemainingCommands,
    unmet,
    warnings,
  }
}

interface ValidatedOutPath {
  path: string
  existed: boolean
}

function validateOutPath(root: string, out: string | null | undefined, cwd: string): ValidatedOutPath | null {
  if (out === null || out === undefined) return null
  if (typeof out !== 'string' || out.length === 0) {
    throw new ExecuteError('INVALID_OUT', '--out requires a non-empty report directory path')
  }
  if (out.includes('\0')) throw new ExecuteError('INVALID_OUT', '--out path contains a NUL byte')
  const absolute = resolve(cwd, out)
  const parsedRoot = resolve(absolute, sep)
  if (absolute === parsedRoot || /^[A-Za-z]:\\?$/.test(absolute)) {
    throw new ExecuteError('INVALID_OUT', `--out cannot be a filesystem root: ${absolute}`)
  }
  const toRepo = relative(absolute, root)
  if (toRepo === '') {
    throw new ExecuteError('INVALID_OUT', '--out report directory cannot be the repository root')
  }
  if (!toRepo.startsWith('..') && !isAbsolute(toRepo)) {
    throw new ExecuteError('INVALID_OUT', '--out report directory cannot be an ancestor of the repository root')
  }
  const fromRepo = relative(root, absolute)
  if (fromRepo && !fromRepo.startsWith('..') && !isAbsolute(fromRepo)) {
    const first = fromRepo.split(sep)[0]
    if (PROTECTED_REPORT_DIRS.has(first)) {
      throw new ExecuteError('INVALID_OUT', `--out report directory must not be inside input directory ${first}/`)
    }
    const posix = toPosix(fromRepo)
    if (posix === 'verification/collaboration' || posix.startsWith('verification/collaboration/')) {
      throw new ExecuteError('INVALID_OUT', '--out report directory must not be inside verification/collaboration/')
    }
  }
  let existed = false
  try {
    const stats = lstatSync(absolute)
    existed = true
    if (stats.isSymbolicLink()) throw new ExecuteError('INVALID_OUT', `--out report directory may not be a symbolic link: ${absolute}`)
    if (!stats.isDirectory()) throw new ExecuteError('INVALID_OUT', `--out path exists and is not a directory: ${absolute}`)
    let entries: string[]
    try {
      entries = readdirSync(absolute)
    } catch (error) {
      throw new ExecuteError('INVALID_OUT', `unable to read --out report directory ${absolute}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (entries.length > 0) {
      throw new ExecuteError('INVALID_OUT', `--out report directory is not empty; refusing to mix or overwrite reports: ${absolute}`)
    }
  } catch (error) {
    if (error instanceof ExecuteError) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new ExecuteError('INVALID_OUT', `unable to inspect --out report directory ${absolute}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { path: absolute, existed }
}

function createReportDir(validated: ValidatedOutPath | null): { reportDir: string; explicit: boolean } {
  if (validated) {
    try {
      if (!validated.existed) mkdirSync(validated.path, { recursive: true })
    } catch (error) {
      throw new ExecuteError('REPORT_DIR_FAILED', `unable to create --out report directory ${validated.path}: ${error instanceof Error ? error.message : String(error)}`, EXIT_CODES.INFRA)
    }
    return { reportDir: validated.path, explicit: true }
  }
  try {
    return { reportDir: mkdtempSync(join(tmpdir(), 'octoday-verify-report-')), explicit: false }
  } catch (error) {
    throw new ExecuteError('REPORT_DIR_FAILED', `unable to create temporary report directory: ${error instanceof Error ? error.message : String(error)}`, EXIT_CODES.INFRA)
  }
}

function defaultCommandRunner(spec: CommandSpec, context: CommandRunContext): CommandResult {
  mkdirSync(dirname(context.logPath), { recursive: true })
  let outFd: number | null = null
  let errFd: number | null = null
  try {
    outFd = openSync(context.logPath, 'w')
    errFd = openSync(context.stderrLogPath, 'w')
    const result = spawnSync(spec.executable, spec.args, {
      cwd: context.root,
      env: context.env,
      windowsHide: true,
      timeout: context.timeoutMs,
      stdio: ['ignore', outFd, errFd],
    })
    if (result.error) {
      return { exitCode: result.status, signal: result.signal, error: result.error.message }
    }
    return { exitCode: result.status, signal: result.signal, error: null }
  } catch (error) {
    return { exitCode: null, signal: null, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (outFd !== null) {
      try { closeSync(outFd) } catch {}
    }
    if (errFd !== null) {
      try { closeSync(errFd) } catch {}
    }
  }
}

function normalizeDist(exists: boolean, sha256: string | null, fileCount: number | null, bytes: number | null): DistSnapshot {
  return { exists, sha256, fileCount, bytes }
}

function captureDist(root: string): DistSnapshot {
  const hashed = hashDirectory(root, 'dist')
  if (!hashed.exists) return normalizeDist(false, null, null, null)
  return normalizeDist(true, hashed.sha256, hashed.fileCount, hashed.bytes)
}

interface InputScope {
  directories: string[]
  files: string[]
}

function isExcludedPath(absolutePath: string, excluded: string[]): boolean {
  const candidate = resolve(absolutePath)
  for (const item of excluded) {
    const excludedAbs = resolve(item)
    if (candidate === excludedAbs) return true
    const rel = relative(excludedAbs, candidate)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return true
  }
  return false
}

function buildInputScope(plan: VerificationPlan, root: string): InputScope {
  const directories = new Set<string>(INPUT_DIRECTORIES)
  const files = new Set<string>(INPUT_FILES)
  const addRelevantPath = (raw: unknown): void => {
    if (typeof raw !== 'string' || raw.length === 0) return
    const slashed = raw.replace(/\\/g, '/')
    const segments = slashed.split('/').filter(segment => segment !== '' && segment !== '.')
    if (segments.length === 0 || segments.includes('..') || /^[A-Za-z]:/.test(segments[0])) return
    const normalized = segments.join('/')
    if (segments.length === 1) {
      files.add(normalized)
      return
    }
    const top = segments[0]
    if ([...directories].some(dir => normalized === dir || normalized.startsWith(`${dir}/`) || dir.startsWith(`${normalized}/`))) {
      return
    }
    if (top === 'dist' || top === 'node_modules' || top === '.git') return
    // Bounded relevance: watch the containing directory of plan-relevant
    // paths outside the always-hashed roots so sibling additions are detected.
    directories.add(segments.slice(0, -1).join('/'))
  }
  for (const file of plan.files) {
    addRelevantPath(file.path)
    addRelevantPath(file.oldPath)
    addRelevantPath(file.newPath)
  }
  for (const test of plan.nodeTests) addRelevantPath(test)
  for (const test of plan.browserTests) addRelevantPath(test)
  void root
  return {
    directories: [...directories].sort(),
    files: [...files].sort(),
  }
}

function captureInputSnapshot(root: string, scope: InputScope, excluded: string[]): InputSnapshot {
  const files: Record<string, InputFileEntry> = {}
  const unreadable: Record<string, string> = {}
  const watched = new Set(scope.files)
  const readInputFile = (relativePath: string): void => {
    const absolute = resolve(root, relativePath)
    if (isExcludedPath(absolute, excluded)) return
    let stats
    try {
      stats = lstatSync(absolute)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      unreadable[relativePath] = error instanceof Error ? error.message : String(error)
      return
    }
    if (stats.isSymbolicLink()) {
      unreadable[relativePath] = 'symbolic link input entry is not supported'
      return
    }
    if (!stats.isFile()) {
      unreadable[relativePath] = 'input entry is not a regular file'
      return
    }
    try {
      const content = readFileSync(absolute)
      files[relativePath] = {
        sha256: createHash('sha256').update(content).digest('hex'),
        bytes: content.byteLength,
      }
    } catch (error) {
      unreadable[relativePath] = error instanceof Error ? error.message : String(error)
    }
  }
  const walk = (current: string): void => {
    let items
    try {
      items = readdirSync(current, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      const rel = toPosix(relative(root, current)) || '.'
      unreadable[rel] = error instanceof Error ? error.message : String(error)
      return
    }
    for (const entry of items) {
      const full = resolve(current, entry.name)
      if (isExcludedPath(full, excluded)) continue
      const rel = toPosix(relative(root, full))
      let stats
      try {
        stats = lstatSync(full)
      } catch (error) {
        unreadable[rel] = error instanceof Error ? error.message : String(error)
        continue
      }
      if (stats.isSymbolicLink()) {
        unreadable[rel] = 'symbolic link input entry is not supported'
      } else if (stats.isDirectory()) {
        walk(full)
      } else if (stats.isFile()) {
        readInputFile(rel)
      } else {
        unreadable[rel] = 'input entry is not a regular file or directory'
      }
    }
  }
  for (const file of scope.files) readInputFile(file)
  for (const directory of scope.directories) {
    const absolute = resolve(root, directory)
    if (isExcludedPath(absolute, excluded)) continue
    let stats
    try {
      stats = lstatSync(absolute)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      unreadable[directory] = error instanceof Error ? error.message : String(error)
      continue
    }
    if (stats.isSymbolicLink()) {
      unreadable[directory] = 'symbolic link input entry is not supported'
    } else if (stats.isDirectory()) {
      walk(absolute)
    } else {
      unreadable[directory] = 'input directory path is not a directory'
    }
  }
  const lines = [`format:${IDENTITY_FORMAT_VERSION}`]
  for (const path of Object.keys(files).sort()) {
    const entry = files[path]
    lines.push(`file:${path}:${entry.sha256}:${entry.bytes}`)
  }
  for (const path of Object.keys(unreadable).sort()) {
    lines.push(`unreadable:${path}:${unreadable[path]}`)
  }
  return {
    digest: createHash('sha256').update(lines.join('\n')).digest('hex'),
    files,
    unreadable,
    watched: [...watched].sort(),
  }
}

function captureIdentity(root: string, excluded: string[], scope: InputScope): CapturedIdentity {
  const inputs = captureInputSnapshot(root, scope, excluded)
  const source = captureSourceInputs(root)
  return {
    inputsDigest: inputs.digest,
    sourceInputsDigest: source.digest,
    dist: captureDist(root),
    inputs,
  }
}

function diffDist(expected: DistSnapshot, actual: DistSnapshot): string | null {
  if (expected.exists !== actual.exists) {
    return `exists expected=${expected.exists} actual=${actual.exists}`
  }
  if (!expected.exists) return null
  if (expected.sha256 !== actual.sha256) return `sha256 expected=${expected.sha256} actual=${actual.sha256}`
  if (expected.fileCount !== actual.fileCount) return `fileCount expected=${expected.fileCount} actual=${actual.fileCount}`
  if (expected.bytes !== actual.bytes) return `bytes expected=${expected.bytes} actual=${actual.bytes}`
  return null
}

function diffInputs(expected: InputSnapshot, actual: InputSnapshot): StaleDetail[] {
  const details: StaleDetail[] = []
  const expectedFiles = expected.files
  const actualFiles = actual.files
  const paths = new Set<string>([
    ...Object.keys(expectedFiles),
    ...Object.keys(actualFiles),
    ...expected.watched,
    ...actual.watched,
  ])
  const added: string[] = []
  const deleted: string[] = []
  const modified: string[] = []
  for (const path of [...paths].sort()) {
    const before = expectedFiles[path]
    const after = actualFiles[path]
    if (before && !after) deleted.push(path)
    else if (!before && after) added.push(path)
    else if (before && after && (before.sha256 !== after.sha256 || before.bytes !== after.bytes)) modified.push(path)
  }
  const addedByHash = new Map<string, string[]>()
  for (const path of added) {
    const list = addedByHash.get(actualFiles[path].sha256) ?? []
    list.push(path)
    addedByHash.set(actualFiles[path].sha256, list)
  }
  const consumedAdded = new Set<string>()
  for (const path of deleted) {
    const candidates = addedByHash.get(expectedFiles[path].sha256) ?? []
    const match = candidates.find(candidate => !consumedAdded.has(candidate))
    if (match) {
      consumedAdded.add(match)
      details.push({
        field: 'input:renamed',
        expected: path,
        actual: match,
        message: `Input renamed during execution: ${path} -> ${match}`,
      })
    } else {
      details.push({
        field: 'input:deleted',
        expected: path,
        actual: null,
        message: `Input deleted during execution: ${path}`,
      })
    }
  }
  for (const path of added) {
    if (consumedAdded.has(path)) continue
    details.push({
      field: 'input:added',
      expected: null,
      actual: path,
      message: `Input added during execution: ${path}`,
    })
  }
  for (const path of modified) {
    details.push({
      field: 'input:modified',
      expected: expectedFiles[path].sha256,
      actual: actualFiles[path].sha256,
      message: `Input modified during execution: ${path}`,
    })
  }
  for (const path of Object.keys(actual.unreadable).sort()) {
    details.push({
      field: 'input:unreadable',
      expected: expected.unreadable[path] ?? null,
      actual: path,
      message: `Input unreadable during execution: ${path} (${actual.unreadable[path]})`,
    })
  }
  return details
}

function compareIdentity(
  expected: CapturedIdentity,
  actual: CapturedIdentity,
  options: { compareDist: boolean },
): StaleDetail[] {
  const details: StaleDetail[] = [...diffInputs(expected.inputs, actual.inputs)]
  if (expected.inputsDigest !== actual.inputsDigest && details.length === 0) {
    details.push({
      field: 'inputsDigest',
      expected: expected.inputsDigest,
      actual: actual.inputsDigest,
      message: 'Relevant input digest changed during execution',
    })
  }
  if (expected.sourceInputsDigest !== actual.sourceInputsDigest && details.length === 0) {
    details.push({
      field: 'sourceInputsDigest',
      expected: expected.sourceInputsDigest,
      actual: actual.sourceInputsDigest,
      message: 'Source input digest changed during execution',
    })
  }
  if (options.compareDist) {
    const distDiff = diffDist(expected.dist, actual.dist)
    if (distDiff) {
      details.push({
        field: 'dist',
        expected: expected.dist.sha256 ?? `exists=${expected.dist.exists}`,
        actual: actual.dist.sha256 ?? `exists=${actual.dist.exists}`,
        message: `dist changed unexpectedly during execution (${distDiff})`,
      })
    }
  }
  return details
}

function writeLogPlaceholder(path: string): void {
  try {
    if (!existsSync(path)) writeFileSync(path, '', 'utf8')
  } catch {}
}

function relativeLogPath(logsDir: string, absolute: string): string {
  return `logs/${basename(absolute)}`
}

function sumCommandsDuration(commands: ExecutedCommand[], phases: ExecutionPhase[]): number {
  return Math.round(commands.filter(command => phases.includes(command.phase)).reduce((sum, command) => sum + command.durationMs, 0) * 1000) / 1000
}

function ensureCleanReportWrite(reportDir: string, fileName: string, content: string): void {
  const path = join(reportDir, fileName)
  try {
    writeFileSync(path, content, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    throw new ExecuteError(
      'REPORT_WRITE_FAILED',
      `unable to write report file ${path}: ${error instanceof Error ? error.message : String(error)}`,
      EXIT_CODES.INFRA,
    )
  }
}

function buildReportFiles(reportDir: string): ExecutionReport['reportFiles'] {
  return {
    plan: join(reportDir, 'plan.txt'),
    json: join(reportDir, 'report.json'),
    text: join(reportDir, 'report.txt'),
  }
}

function createExecutionRunId(startedMs: number): string {
  return `verify-${startedMs.toString(36)}-${randomBytes(4).toString('hex')}`
}

function createNodeEvidenceBase(mode: PlannedExecution['nodeMode'], evidenceFile: string | null, expectedFiles: string[]): NodeEvidenceReport {
  return {
    required: mode !== 'none',
    mode,
    evidenceFile,
    commandExecuted: false,
    commandExitCode: null,
    valid: mode === 'none',
    complete: mode === 'none',
    expectedFiles: [...expectedFiles].sort(),
    executedFiles: [],
    counts: null,
    errors: [],
    warnings: [],
  }
}

function validateNodeEvidenceExecution(input: {
  mode: 'local' | 'full'
  evidenceFile: string
  expectedFiles: string[]
  commandExecuted: boolean
  commandExitCode: number | null
  commandSignal: string | null
  commandError: string | null
}): NodeEvidenceReport {
  const report = createNodeEvidenceBase(input.mode, input.evidenceFile, input.expectedFiles)
  report.commandExecuted = input.commandExecuted
  report.commandExitCode = input.commandExitCode
  const validation = validateRegressionEvidence({
    file: input.evidenceFile,
    expectedFiles: report.expectedFiles,
    mode: input.mode,
  })
  report.executedFiles = [...validation.files.completed].sort()
  report.counts = {
    expectedFiles: validation.counts.expectedFiles,
    startedFiles: validation.counts.startedFiles,
    completedFiles: validation.counts.completedFiles,
    summarizedFiles: validation.counts.summarizedFiles,
    cases: validation.counts.cases,
    passed: validation.counts.passed,
    failed: validation.counts.failed,
    skipped: validation.counts.skipped,
    todo: validation.counts.todo,
    cancelled: validation.counts.cancelled,
    timedOut: validation.counts.timedOut,
    files: validation.counts.files,
  }
  const errors: string[] = validation.issues.map(issue => `[${issue.code}] ${issue.message}`)
  if (!input.commandExecuted) errors.push('Node test command was not executed')
  else if (input.commandError) errors.push(`Node test command failed to start: ${input.commandError}`)
  else if (input.commandExitCode !== 0) errors.push(`Node test command exited with code ${String(input.commandExitCode)}`)
  if (input.commandSignal) errors.push(`Node test command was terminated by signal ${input.commandSignal}`)
  report.errors = [...new Set(errors)]
  const expectedSet = new Set(report.expectedFiles)
  const executedSet = new Set(report.executedFiles)
  const sameFiles = expectedSet.size === executedSet.size
    && [...expectedSet].every(file => executedSet.has(file))
  report.complete = validation.ok
    && input.commandExecuted
    && input.commandExitCode === 0
    && input.commandSignal === null
    && !input.commandError
    && validation.counts.files === report.expectedFiles.length
    && validation.counts.cases > 0
    && validation.counts.passed === validation.counts.cases
    && validation.counts.failed === 0
    && validation.counts.skipped === 0
    && validation.counts.todo === 0
    && validation.counts.cancelled === 0
    && validation.counts.timedOut === 0
    && sameFiles
  report.valid = report.complete
  return report
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeManifestFileList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const result: string[] = []
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.length > 0) result.push(entry.replace(/\\/g, '/'))
  }
  return result.sort()
}

function createBrowserEvidenceBase(
  mode: PlannedExecution['browserMode'],
  runDir: string | null,
  expectedRunId: string | null,
  expectedFiles: string[],
  required = mode === 'local' || mode === 'full',
): BrowserEvidenceReport {
  return {
    required,
    mode,
    runDir,
    expectedRunId,
    manifestRunId: null,
    manifestPresent: false,
    valid: !required,
    complete: !required,
    formal: false,
    selectedStrict: false,
    expectedFiles: [...expectedFiles].sort(),
    manifestFiles: [],
    counts: null,
    errors: [],
    warnings: [],
    verification: null,
  }
}

function validateBrowserEvidenceExecution(input: {
  root: string
  runDir: string
  expectedRunId: string
  expectedFiles: string[]
  mode: 'local' | 'full'
  expectedSourceInputsDigest: string
  expectedDist: DistSnapshot
  commandExecuted: boolean
  commandExitCode: number | null
  commandSignal: string | null
  commandError: string | null
}): BrowserEvidenceReport {
  const report = createBrowserEvidenceBase(input.mode, input.runDir, input.expectedRunId, input.expectedFiles)
  const errors: string[] = []
  const addError = (message: string): void => {
    if (!errors.includes(message)) errors.push(message)
  }
  const manifestPath = join(input.runDir, 'manifest.json')
  let raw: Record<string, unknown> | null = null
  if (!existsSync(manifestPath)) {
    addError(`Browser manifest is missing: ${manifestPath}`)
  } else {
    try {
      const stats = statSync(manifestPath)
      if (!stats.isFile()) addError(`Browser manifest is not a file: ${manifestPath}`)
      else {
        const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
        if (!isObjectRecord(parsed)) addError(`Browser manifest top level is not an object: ${manifestPath}`)
        else {
          raw = parsed
          report.manifestPresent = true
        }
      }
    } catch (error) {
      addError(`Browser manifest is unreadable or corrupt: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const outcome = verifyRun({ runDir: input.runDir })
  report.verification = {
    ok: outcome.ok,
    verdict: outcome.summary.verdict,
    comparison: outcome.summary.comparison,
    runFormalEligible: outcome.summary.runFormalEligible,
    runQualification: outcome.summary.runQualification,
    runStrict: outcome.summary.runStrict,
    errors: outcome.summary.errors.map(issue => ({ code: issue.code, message: issue.message })),
    warnings: outcome.summary.warnings.map(issue => ({ code: issue.code, message: issue.message })),
  }
  report.warnings = outcome.summary.warnings.map(issue => `[${issue.code}] ${issue.message}`)
  for (const issue of outcome.summary.errors) addError(`Browser verification error [${issue.code}]: ${issue.message}`)

  const allowedWarnings = input.mode === 'full'
    ? new Set(['diagnostic_only'])
    : new Set(['diagnostic_only', 'run_not_formal'])
  for (const issue of outcome.summary.warnings) {
    if (!allowedWarnings.has(issue.code)) {
      addError(`Browser verification warning [${issue.code}]: ${issue.message}`)
    }
  }
  for (const difference of outcome.summary.differences) {
    addError(`Browser verification difference [${difference.code}]: ${difference.message}`)
  }

  const expected = report.expectedFiles
  const expectedSorted = [...expected].sort()
  if (raw !== null) {
    report.manifestRunId = typeof raw.runId === 'string' ? raw.runId : null
    if (report.manifestRunId !== input.expectedRunId) {
      addError(`Browser manifest runId mismatch: expected ${input.expectedRunId}, actual ${report.manifestRunId ?? '(missing)'}`)
    }
    if (raw.mode !== 'serial') addError(`Browser manifest mode must be serial, actual ${String(raw.mode)}`)
    if (raw.shardCount !== 1) addError(`Browser serial manifest shardCount must be 1, actual ${String(raw.shardCount)}`)
    if (raw.complete !== true) addError(`Browser manifest complete must be true, actual ${String(raw.complete)}`)
    if (raw.exitCode !== 0) addError(`Browser manifest exitCode must be 0, actual ${String(raw.exitCode)}`)
    if (raw.status !== 'passed') addError(`Browser manifest status must be passed, actual ${String(raw.status)}`)
    if (raw.interruptedBy !== null && raw.interruptedBy !== undefined) addError(`Browser manifest records interruption: ${String(raw.interruptedBy)}`)
    if (Array.isArray(raw.errors) && raw.errors.length > 0) addError(`Browser manifest errors is not empty: ${raw.errors.slice(0, 3).map(String).join('; ')}`)
    else if (raw.errors !== undefined && !Array.isArray(raw.errors)) addError('Browser manifest errors field is not an array')

    const manifestFiles = normalizeManifestFileList(raw.files)
    report.manifestFiles = manifestFiles
    const manifestSet = new Set(manifestFiles)
    const expectedSet = new Set(expectedSorted)
    for (const file of expectedSorted) {
      if (!manifestSet.has(file)) addError(`Browser manifest is missing planned file: ${file}`)
    }
    for (const file of manifestFiles) {
      if (!expectedSet.has(file)) addError(`Browser manifest contains unplanned file: ${file}`)
    }
    const rawFiles = Array.isArray(raw.files) ? raw.files : []
    if (rawFiles.length !== expectedSorted.length) {
      addError(`Browser manifest file count ${rawFiles.length} does not match planned ${expectedSorted.length}`)
    }

    const selection = isObjectRecord(raw.selection) ? raw.selection : null
    if (selection === null) {
      addError('Browser manifest is missing a selection record')
    } else {
      const expectedSource = input.mode === 'full' ? 'full' : 'affected'
      if (selection.source !== expectedSource) {
        addError(`Browser selection.source mismatch: expected ${expectedSource}, actual ${String(selection.source)}`)
      }
      const selectedFiles = Array.isArray(selection.selectedFiles)
        ? selection.selectedFiles.filter((v): v is string => typeof v === 'string').map(v => v.replace(/\\/g, '/')).sort()
        : []
      const selectedSet = new Set(selectedFiles)
      for (const file of expectedSorted) {
        if (!selectedSet.has(file)) addError(`Browser selection is missing planned file: ${file}`)
      }
      for (const file of selectedFiles) {
        if (!expectedSet.has(file)) addError(`Browser selection contains unplanned file: ${file}`)
      }
      if (input.mode === 'full' && selection.fullSuite !== true) {
        addError('Browser full fallback selection must have fullSuite=true')
      }
      if (input.mode === 'local') {
        const requested = Array.isArray(selection.requestedFiles)
          ? selection.requestedFiles.filter((v): v is string => typeof v === 'string').map(v => v.replace(/\\/g, '/')).sort()
          : []
        const requestedSet = new Set(requested)
        for (const file of expectedSorted) {
          if (!requestedSet.has(file)) addError(`Browser affected selection requestedFiles is missing planned file: ${file}`)
        }
        for (const file of requested) {
          if (!expectedSet.has(file)) addError(`Browser affected selection requestedFiles contains unplanned file: ${file}`)
        }
      }
    }

    const acceptance = isObjectRecord(raw.acceptance) ? raw.acceptance : null
    if (acceptance === null) {
      addError('Browser manifest is missing an acceptance record')
    } else {
      if (acceptance.mode !== 'formal') addError(`Browser acceptance.mode must be formal for this executor, actual ${String(acceptance.mode)}`)
      if (input.mode === 'full') {
        if (acceptance.qualification !== 'formal') addError(`Browser formal run requires acceptance.qualification=formal, actual ${String(acceptance.qualification)}`)
        if (acceptance.formalEquivalence !== true) addError(`Browser formal run requires acceptance.formalEquivalence=true, actual ${String(acceptance.formalEquivalence)}`)
        if (acceptance.qualified !== true) addError(`Browser formal run requires acceptance.qualified=true, actual ${String(acceptance.qualified)}`)
        if (acceptance.strict === false) addError('Browser formal run cannot have acceptance.strict=false')
      } else {
        if (acceptance.qualification !== 'selected-strict') addError(`Browser selected run requires acceptance.qualification=selected-strict, actual ${String(acceptance.qualification)}`)
        if (acceptance.formalEquivalence !== false) addError(`Browser selected run requires acceptance.formalEquivalence=false, actual ${String(acceptance.formalEquivalence)}`)
        if (acceptance.qualified !== false) addError(`Browser selected run requires acceptance.qualified=false, actual ${String(acceptance.qualified)}`)
        if (acceptance.strict !== true) addError(`Browser selected run requires acceptance.strict=true, actual ${String(acceptance.strict)}`)
      }
      if (Array.isArray(acceptance.warnings) && acceptance.warnings.length > 0) {
        addError(`Browser acceptance.warnings is not empty: ${acceptance.warnings.length}`)
      }
    }

    const cleanup = isObjectRecord(raw.cleanup) ? raw.cleanup : null
    if (cleanup === null) addError('Browser manifest is missing cleanup status')
    else {
      if (cleanup.ok !== true) addError(`Browser cleanup did not pass: ${String(cleanup.ok)}`)
      if (Array.isArray(cleanup.errors) && cleanup.errors.length > 0) addError(`Browser cleanup errors: ${cleanup.errors.length}`)
    }
    if (!Array.isArray(raw.cleanups)) addError('Browser manifest is missing cleanups records')
    else {
      for (const record of raw.cleanups) {
        if (!isObjectRecord(record)) continue
        if (record.blocking === false) continue
        if (record.ok !== true) addError(`Browser cleanup record failed: ${String(record.name ?? 'unknown')}`)
      }
    }

    const environment = isObjectRecord(raw.environment) ? raw.environment : null
    if (environment === null) {
      addError('Browser manifest is missing environment identity')
    } else {
      const sourceInputs = isObjectRecord(environment.sourceInputs) ? environment.sourceInputs : null
      const actualSourceDigest = sourceInputs && typeof sourceInputs.digest === 'string' ? sourceInputs.digest : null
      if (actualSourceDigest !== input.expectedSourceInputsDigest) {
        addError(`Browser manifest source input digest mismatch: expected ${input.expectedSourceInputsDigest}, actual ${actualSourceDigest ?? '(missing)'}`)
      }
      const manifestDist = isObjectRecord(environment.dist) ? environment.dist : null
      if (input.expectedDist.exists) {
        if (manifestDist === null) {
          addError('Browser manifest is missing dist identity')
        } else {
          if (manifestDist.sha256 !== input.expectedDist.sha256) {
            addError(`Browser manifest dist sha256 mismatch: expected ${input.expectedDist.sha256}, actual ${String(manifestDist.sha256)}`)
          }
          if (manifestDist.fileCount !== input.expectedDist.fileCount) {
            addError(`Browser manifest dist fileCount mismatch: expected ${input.expectedDist.fileCount}, actual ${String(manifestDist.fileCount)}`)
          }
          if (manifestDist.bytes !== input.expectedDist.bytes) {
            addError(`Browser manifest dist bytes mismatch: expected ${input.expectedDist.bytes}, actual ${String(manifestDist.bytes)}`)
          }
        }
      } else if (manifestDist !== null) {
        addError('Browser manifest records a dist output but the executor snapshot has no dist')
      }
      const packageRecord = isObjectRecord(environment.package) ? environment.package : null
      const packagePath = resolve(input.root, 'package.json')
      let expectedPackageHash: string | null = null
      try { if (existsSync(packagePath)) expectedPackageHash = sha256File(packagePath).sha256 } catch {}
      const actualPackageHash = packageRecord && typeof packageRecord.packageJsonSha256 === 'string'
        ? packageRecord.packageJsonSha256
        : null
      if (expectedPackageHash !== actualPackageHash) {
        addError(`Browser manifest package.json digest mismatch: expected ${expectedPackageHash ?? '(absent)'}, actual ${actualPackageHash ?? '(absent)'}`)
      }
      const lockPath = resolve(input.root, 'pnpm-lock.yaml')
      let expectedLockHash: string | null = null
      try { if (existsSync(lockPath)) expectedLockHash = sha256File(lockPath).sha256 } catch {}
      const actualLockHash = packageRecord && typeof packageRecord.pnpmLockSha256 === 'string'
        ? packageRecord.pnpmLockSha256
        : null
      if (expectedLockHash !== actualLockHash) {
        addError(`Browser manifest pnpm-lock.yaml digest mismatch: expected ${expectedLockHash ?? '(absent)'}, actual ${actualLockHash ?? '(absent)'}`)
      }
    }

    const fileHashes = isObjectRecord(raw.fileHashes) ? raw.fileHashes : null
    for (const file of expectedSorted) {
      let expectedHash: string
      try {
        expectedHash = sha256File(resolve(input.root, file)).sha256
      } catch (error) {
        addError(`Unable to hash planned browser file ${file}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      const declared = fileHashes
        ? fileHashes[file] ?? Object.entries(fileHashes).find(([key]) => key.replace(/\\/g, '/') === file)?.[1]
        : undefined
      if (declared !== expectedHash) {
        addError(`Browser manifest file hash mismatch for ${file}: expected ${expectedHash}, actual ${typeof declared === 'string' ? declared : '(missing)'}`)
      }
    }

    const acceptanceOk = acceptance !== null && (
      input.mode === 'full'
        ? acceptance.qualification === 'formal' && acceptance.formalEquivalence === true && acceptance.qualified === true
        : acceptance.qualification === 'selected-strict' && acceptance.formalEquivalence === false && acceptance.qualified === false && acceptance.strict === true
    )
    const outcomeFormal = outcome.ok
      && outcome.summary.runFormalEligible === true
      && outcome.summary.runQualification === 'formal'
    const outcomeSelected = outcome.ok
      && outcome.summary.runFormalEligible === false
      && outcome.summary.runQualification === 'selected-strict'
      && outcome.summary.runStrict === true
    report.formal = input.mode === 'full' && acceptanceOk && outcomeFormal && errors.length === 0
    report.selectedStrict = input.mode === 'local' && acceptanceOk && outcomeSelected && errors.length === 0
  }

  if (!input.commandExecuted) addError('Browser test command was not executed')
  else if (input.commandError) addError(`Browser test command failed to start: ${input.commandError}`)
  else if (input.commandExitCode !== 0) addError(`Browser test command exited with code ${String(input.commandExitCode)}`)
  if (input.commandSignal) addError(`Browser test command was terminated by signal ${input.commandSignal}`)

  const counts = outcome.summary.run.counts
  report.counts = { ...counts }
  if (outcome.summary.run.files.expected !== expectedSorted.length || counts.files !== expectedSorted.length) {
    addError(`Browser evidence completed ${counts.files} file(s) and declared ${String(outcome.summary.run.files.expected)}; expected ${expectedSorted.length}`)
  }
  if (counts.cases <= 0) addError('Browser evidence contains no test cases')
  if (counts.passed !== counts.cases) addError(`Browser evidence passed ${counts.passed}/${counts.cases} cases`)
  for (const key of ['failed', 'skipped', 'todo', 'cancelled', 'timedOut'] as const) {
    if (counts[key] !== 0) addError(`Browser evidence counts.${key} is ${counts[key]}; expected 0`)
  }

  report.errors = [...new Set(errors)]
  report.valid = report.errors.length === 0
    && input.commandExecuted
    && input.commandExitCode === 0
    && input.commandSignal === null
    && !input.commandError
    && outcome.ok
    && (input.mode === 'full' ? report.formal : report.selectedStrict)
  report.formal = input.mode === 'full' && report.valid && report.formal
  report.selectedStrict = input.mode === 'local' && report.valid && report.selectedStrict
  report.complete = report.valid
    && counts.cases > 0
    && counts.passed === counts.cases
    && counts.failed === 0
    && counts.skipped === 0
    && counts.todo === 0
    && counts.cancelled === 0
    && counts.timedOut === 0
    && counts.files === expectedSorted.length
  return report
}

export function executeVerification(plan: VerificationPlan, options: ExecuteOptions = {}): ExecutionReport {
  const root = plan.repoRoot
  const cwd = options.cwd ?? process.cwd()
  const hooks = options.hooks ?? {}
  const now = hooks.now ?? (() => Date.now())
  const startedMs = now()
  const startedAt = new Date(startedMs).toISOString()

  const validatedOut = validateOutPath(root, options.out ?? null, cwd)
  validatePlanEnvelope(plan, root)
  const planBinding = checkPlanBinding(plan)
  const planned = planBinding.stale
    ? buildStalePlanExecution(plan)
    : buildPlannedExecution(plan, root)
  const noChanges = plan.clean || plan.files.length === 0
  const formalCandidate = plan.fullFallback && !plan.noBrowser && !noChanges
  const coverageAuditRequired = formalCandidate && !planBinding.stale
  let workspaceCoverageAudit = emptyWorkspaceCoverageAudit(coverageAuditRequired)
  const createdReport = createReportDir(validatedOut)
  const reportDir = createdReport.reportDir
  const logsDir = join(reportDir, 'logs')
  try {
    mkdirSync(logsDir, { recursive: true })
  } catch (error) {
    throw new ExecuteError('REPORT_DIR_FAILED', `unable to create report logs directory ${logsDir}: ${error instanceof Error ? error.message : String(error)}`, EXIT_CODES.INFRA)
  }
  const browserRunDir = !planBinding.stale && !plan.noBrowser && (planned.browserMode === 'local' || planned.browserMode === 'full')
    ? join(reportDir, 'browser-run')
    : null
  const excludedFromIdentity = [reportDir, ...(browserRunDir ? [browserRunDir] : [])]
  const inputScope = buildInputScope(plan, root)
  const expectedRunId = createExecutionRunId(startedMs)
  const nodeEvidenceFile = join(reportDir, 'node-evidence.jsonl')
  const planText = options.planText ?? JSON.stringify(plan, null, 2) + '\n'

  const commands: ExecutedCommand[] = []
  const notRun: NotRunRecord[] = []
  const checksReport: CheckExecution[] = []
  const staleDetails: StaleDetail[] = []
  const incompleteReasons: string[] = []
  const incompleteChecks: Array<{ check: CheckId | null; reason: string }> = []
  const evidenceErrors: string[] = []
  for (const unmet of planned.unmet) {
    incompleteChecks.push({ check: unmet.check, reason: unmet.reason })
    incompleteReasons.push(unmet.reason)
  }
  if (planned.omittedBrowserFiles.length > 0 || planned.omittedRemainingCommands.length > 0) {
    const parts: string[] = []
    if (planned.omittedBrowserFiles.length > 0) {
      parts.push(`omitted files: ${planned.omittedBrowserFiles.join(', ')}`)
    }
    if (planned.omittedRemainingCommands.length > 0) {
      parts.push(`remaining commands: ${planned.omittedRemainingCommands.join('; ')}`)
    }
    const reason = `--no-browser omitted required browser checks (${parts.join('; ')})`
    incompleteChecks.push({ check: null, reason })
    incompleteReasons.push(reason)
    for (const file of planned.omittedBrowserFiles) {
      notRun.push({ id: `browser:${file}`, kind: 'phase', reason: 'skipped by --no-browser' })
    }
    for (const command of planned.omittedRemainingCommands) {
      notRun.push({ id: `browser-command:${command}`, kind: 'command', reason: 'skipped by --no-browser' })
    }
  }

  let buildFailed = false
  let infraFailed = false
  let cleanupFailed = false
  let testFailed = false
  let checkFailed = false
  let initialIdentity: CapturedIdentity | null = null
  let afterBuildIdentity: CapturedIdentity | null = null
  let finalIdentity: CapturedIdentity | null = null
  let cleanup: CleanupResult | null = null
  let tempWorkDir: string | null = null
  let stopReason: string | null = null
  let browserExecuted = false
  let nodeExecuted = false
  let nodeEvidence = createNodeEvidenceBase(
    planned.nodeMode,
    planned.nodeMode === 'none' ? null : nodeEvidenceFile,
    planned.nodeMode === 'none' ? [] : [...planned.nodeFiles].sort(),
  )
  let browserEvidence = createBrowserEvidenceBase(
    planned.browserMode,
    browserRunDir,
    planned.browserMode === 'local' || planned.browserMode === 'full' ? expectedRunId : null,
    planned.browserMode === 'local' || planned.browserMode === 'full' ? [...planned.browserFiles].sort() : [],
    planned.browserMode === 'local' || planned.browserMode === 'full',
  )

  if (planBinding.stale) {
    staleDetails.push(...planBinding.staleDetails)
    stopReason = 'verification plan is stale; no checks or tests were started'
    for (const detail of planBinding.staleDetails) incompleteReasons.push(detail.message)
    for (const check of planned.checks) {
      checksReport.push({ id: check, status: 'not_run', executedBy: [], exitCode: null, reason: stopReason })
      notRun.push({ id: `check:${check}`, kind: 'check', reason: stopReason })
    }
    cleanup = { tempDir: null, removed: false, error: null }
  }

  const remainingFormalSet = new Set<string>(plan.remainingFormal)
  if (!plan.fullFallback) {
    remainingFormalSet.add('full node regression (pnpm test)')
    remainingFormalSet.add('full browser acceptance (pnpm test:browser:serial)')
  } else if (plan.noBrowser) {
    remainingFormalSet.add('full browser acceptance (pnpm test:browser:serial)')
  } else if (planned.omittedBrowserFiles.length > 0 || planned.omittedRemainingCommands.length > 0) {
    remainingFormalSet.add('full browser acceptance (pnpm test:browser:serial)')
  }
  const remainingFormal = [...remainingFormalSet].sort()
  const skippedScope = new Set<string>(plan.skippedScope)
  for (const file of planned.omittedBrowserFiles) skippedScope.add(`browser test omitted by --no-browser: ${file}`)
  for (const command of planned.omittedRemainingCommands) {
    if (command.includes('test:browser:serial')) skippedScope.add('full browser acceptance omitted by --no-browser')
  }

  const runner = hooks.runCommand ?? defaultCommandRunner
  const env: NodeJS.ProcessEnv = { ...process.env }

  const runSpec = (spec: CommandSpec): ExecutedCommand => {
    const logPath = join(reportDir, spec.logFile)
    const stderrLogPath = join(reportDir, spec.stderrLogFile)
    const context: CommandRunContext = {
      root,
      reportDir,
      logsDir,
      logPath,
      stderrLogPath,
      env,
      timeoutMs: 0,
    }
    const commandStart = now()
    let result: CommandResult
    try {
      result = runner(spec, context)
    } catch (error) {
      result = { exitCode: null, error: error instanceof Error ? error.message : String(error) }
    }
    const durationMs = typeof result.durationMs === 'number' && Number.isFinite(result.durationMs) && result.durationMs >= 0
      ? result.durationMs
      : Math.max(0, now() - commandStart)
    writeLogPlaceholder(logPath)
    writeLogPlaceholder(stderrLogPath)
    const error = result.error ?? null
    const exitCode = result.exitCode ?? null
    const status: ExecutedCommandStatus = error !== null || exitCode === null
      ? 'error'
      : exitCode === 0
        ? 'passed'
        : 'failed'
    const record: ExecutedCommand = {
      ...spec,
      status,
      exitCode,
      signal: result.signal ? String(result.signal) : null,
      error,
      durationMs,
    }
    commands.push(record)
    return record
  }

  try {
    if (planBinding.stale) {
      // Plan binding failed: report stale without builds, tests, or identity work.
    } else if (noChanges) {
      // No commands and no identity capture: clean tree exits successfully.
    } else {
      try {
        tempWorkDir = mkdtempSync(join(tmpdir(), 'octoday-verify-work-'))
      } catch (error) {
        infraFailed = true
        stopReason = `unable to create temporary work directory: ${error instanceof Error ? error.message : String(error)}`
      }
      if (!stopReason) {
        initialIdentity = captureIdentity(root, excludedFromIdentity, inputScope)
        if (coverageAuditRequired && !workspaceCoverageAudit.performed) {
          workspaceCoverageAudit = runWorkspaceCoverageAudit(plan, planBinding, root)
        }
        const initialUnreadable = Object.keys(initialIdentity.inputs.unreadable).sort()
        if (initialUnreadable.length > 0) {
          for (const path of initialUnreadable) {
            const detail: StaleDetail = {
              field: 'input:unreadable',
              expected: null,
              actual: path,
              message: `Input unreadable: ${path} (${initialIdentity.inputs.unreadable[path]})`,
            }
            staleDetails.push(detail)
          }
          stopReason = 'inputs unreadable'
          incompleteReasons.push(...staleDetails.map(detail => detail.message))
          for (const check of planned.checks) {
            checksReport.push({ id: check, status: 'not_run', executedBy: [], exitCode: null, reason: stopReason })
          }
        }

        // Build once when planned. Build failure stops every dependent phase.
        if (!stopReason && planned.build) {
          const typecheckSpec: CommandSpec = {
            id: 'build-typecheck',
            phase: 'build',
            executable: process.execPath,
            args: ['node_modules/typescript/bin/tsc', '--noEmit'],
            display: commandDisplay('node', ['node_modules/typescript/bin/tsc', '--noEmit']),
            logFile: 'logs/build-typecheck.log',
            stderrLogFile: 'logs/build-typecheck.stderr.log',
          }
          const bundleSpec: CommandSpec = {
            id: 'build-bundle',
            phase: 'build',
            executable: process.execPath,
            args: ['node_modules/vite/bin/vite.js', 'build'],
            display: commandDisplay('node', ['node_modules/vite/bin/vite.js', 'build']),
            logFile: 'logs/build-bundle.log',
            stderrLogFile: 'logs/build-bundle.stderr.log',
          }
          if (hooks.runCommand) {
            const typecheck = runSpec(typecheckSpec)
            if (typecheck.status !== 'passed') {
              buildFailed = true
            } else {
              const bundle = runSpec(bundleSpec)
              if (bundle.status !== 'passed') buildFailed = true
            }
          } else {
            if (!isFile(root, 'node_modules/typescript/bin/tsc')) {
              buildFailed = true
              pushMissingCommand(commands, typecheckSpec, 'TypeScript compiler not found: node_modules/typescript/bin/tsc')
            } else {
              const typecheck = runSpec(typecheckSpec)
              if (typecheck.status !== 'passed') {
                buildFailed = true
              } else if (!isFile(root, 'node_modules/vite/bin/vite.js')) {
                buildFailed = true
                pushMissingCommand(commands, bundleSpec, 'Vite CLI not found: node_modules/vite/bin/vite.js')
              } else {
                const bundle = runSpec(bundleSpec)
                if (bundle.status !== 'passed') buildFailed = true
              }
            }
          }
          checksReport.push({
            id: 'build',
            status: buildFailed ? 'failed' : 'passed',
            executedBy: commands.filter(command => command.phase === 'build').map(command => command.id),
            exitCode: buildFailed
              ? (commands.filter(command => command.phase === 'build').find(command => command.status !== 'passed')?.exitCode ?? null)
              : 0,
            reason: buildFailed ? 'build command failed' : null,
          })
          if (buildFailed) {
            stopReason = 'build failed'
            incompleteReasons.push('build failed; dependent checks were not run')
            for (const check of planned.checks) {
              if (check === 'build') continue
              checksReport.push({ id: check, status: 'not_run', executedBy: [], exitCode: null, reason: 'build failed' })
              notRun.push({ id: `check:${check}`, kind: 'check', reason: 'build failed' })
            }
          }
        }

        // Input/dist identity check right after build (or at start when no build ran).
        if (!stopReason && initialIdentity) {
          afterBuildIdentity = captureIdentity(root, excludedFromIdentity, inputScope)
          if (planned.build && !buildFailed) {
            const inputDiffs = compareIdentity(initialIdentity, afterBuildIdentity, { compareDist: false })
            if (inputDiffs.length > 0) {
              staleDetails.push(...inputDiffs)
              stopReason = 'inputs changed during build'
            }
          } else if (!planned.build) {
            const diffs = compareIdentity(initialIdentity, afterBuildIdentity, { compareDist: true })
            if (diffs.length > 0) {
              staleDetails.push(...diffs)
              stopReason = 'inputs or dist changed before checks started'
            }
          }
          if (stopReason && staleDetails.length > 0) {
            incompleteReasons.push(staleDetails.map(detail => detail.message).join('; '))
          }
        }

        if (stopReason && staleDetails.length > 0 && !buildFailed) {
          for (const check of planned.checks) {
            if (!checksReport.some(entry => entry.id === check)) {
              checksReport.push({ id: check, status: 'not_run', executedBy: [], exitCode: null, reason: stopReason })
            }
          }
        }

        // Style check uses the existing script after a successful build.
        if (!stopReason && planned.style && !planned.unmet.some(entry => entry.check === 'style')) {
          const styleSpec: CommandSpec = {
            id: 'style-check',
            phase: 'style',
            executable: process.execPath,
            args: ['scripts/check-styles.ts'],
            display: commandDisplay('node', ['scripts/check-styles.ts']),
            logFile: 'logs/style-check.log',
            stderrLogFile: 'logs/style-check.stderr.log',
          }
          const style = runSpec(styleSpec)
          if (style.status === 'error') infraFailed = true
          else if (style.status === 'failed') checkFailed = true
          checksReport.push({
            id: 'style',
            status: style.status === 'passed' ? 'passed' : style.status === 'failed' ? 'failed' : 'not_run',
            executedBy: [style.id],
            exitCode: style.exitCode,
            reason: style.error ?? (style.status === 'failed' ? `style check exited ${style.exitCode}` : null),
          })
        }

        // Node tests: full fallback invokes the wrapper with no targets; local
        // runs pass only the validated planned files. Both record structured
        // evidence that must validate even when the process exits 0.
        if (!stopReason && planned.nodeMode !== 'none') {
          const args = planned.nodeMode === 'full'
            ? ['scripts/run-regression-tests.ts', '--evidence', nodeEvidenceFile]
            : ['scripts/run-regression-tests.ts', '--evidence', nodeEvidenceFile, ...planned.nodeFiles]
          const spec: CommandSpec = {
            id: 'node-tests',
            phase: 'node',
            executable: process.execPath,
            args,
            display: commandDisplay('node', args),
            logFile: 'logs/node-tests.log',
            stderrLogFile: 'logs/node-tests.stderr.log',
          }
          const node = runSpec(spec)
          nodeExecuted = true
          if (node.status === 'error') infraFailed = true
          else if (node.status === 'failed') testFailed = true
          nodeEvidence = validateNodeEvidenceExecution({
            mode: planned.nodeMode,
            evidenceFile: nodeEvidenceFile,
            expectedFiles: [...planned.nodeFiles].sort(),
            commandExecuted: true,
            commandExitCode: node.exitCode,
            commandSignal: node.signal,
            commandError: node.error,
          })
          if (node.status === 'passed' && !nodeEvidence.valid) {
            testFailed = true
            evidenceErrors.push(...nodeEvidence.errors.map(error => `Node evidence invalid: ${error}`))
          }
        }

        // Browser tests: local serial affected selection or true full entry; never parallel/shard.
        if (!stopReason && (planned.browserMode === 'local' || planned.browserMode === 'full')) {
          const runDir = browserRunDir!
          const args = planned.browserMode === 'local'
            ? [
              'scripts/browser-tests.ts', '--mode', 'serial', '--selection-origin', 'affected',
              '--run-id', expectedRunId,
              ...planned.browserFiles.flatMap(file => ['--file', file]),
              '--out', runDir,
            ]
            : ['scripts/browser-tests.ts', '--mode', 'serial', '--run-id', expectedRunId, '--out', runDir]
          const spec: CommandSpec = {
            id: 'browser-tests',
            phase: 'browser',
            executable: process.execPath,
            args,
            display: commandDisplay('node', args),
            logFile: 'logs/browser-tests.log',
            stderrLogFile: 'logs/browser-tests.stderr.log',
          }
          const browser = runSpec(spec)
          browserExecuted = true
          if (browser.status === 'error') infraFailed = true
          else if (browser.status === 'failed') {
            if (browser.exitCode === 2) infraFailed = true
            else testFailed = true
          }
          const expectedIdentity = afterBuildIdentity ?? initialIdentity
          browserEvidence = validateBrowserEvidenceExecution({
            root,
            runDir,
            expectedRunId,
            expectedFiles: [...planned.browserFiles].sort(),
            mode: planned.browserMode,
            expectedSourceInputsDigest: expectedIdentity?.sourceInputsDigest ?? '',
            expectedDist: expectedIdentity?.dist ?? { exists: false, sha256: null, fileCount: null, bytes: null },
            commandExecuted: true,
            commandExitCode: browser.exitCode,
            commandSignal: browser.signal,
            commandError: browser.error,
          })
          if (browser.status === 'passed' && !browserEvidence.valid) {
            testFailed = true
            evidenceErrors.push(...browserEvidence.errors.map(error => `Browser evidence invalid: ${error}`))
          }
        } else if (!stopReason && planned.browserMode === 'skipped_no_browser') {
          const omitted = planned.omittedBrowserFiles
          browserEvidence = createBrowserEvidenceBase('skipped_no_browser', null, null, [], omitted.length > 0)
          browserEvidence.valid = omitted.length === 0
          browserEvidence.complete = omitted.length === 0
          if (omitted.length > 0) {
            browserEvidence.errors = [`--no-browser omitted required browser checks: ${omitted.join(', ')}`]
          }
        }

        if (stopReason && staleDetails.length === 0 && buildFailed) {
          // Build failure already recorded; remaining phases are not run.
        }

        if (planned.style && !checksReport.some(entry => entry.id === 'style')) {
          const styleUnmet = planned.unmet.find(entry => entry.check === 'style')
          if (styleUnmet) ensureStyleIncompleteCheck(checksReport, planned.unmet, styleUnmet.reason)
        }
        const nodeCommand = commands.find(command => command.id === 'node-tests')
        const browserCommand = commands.find(command => command.id === 'browser-tests')
        const nodePassed = nodeExecuted && nodeCommand?.status === 'passed' && nodeEvidence.valid
        const nodeFailed = nodeExecuted && (nodeCommand?.status !== 'passed' || !nodeEvidence.valid)
        const browserPassed = browserExecuted && browserCommand?.status === 'passed' && browserEvidence.valid
        const browserFailed = browserExecuted && (browserCommand?.status !== 'passed' || !browserEvidence.valid)

        if (planned.i18n && !checksReport.some(entry => entry.id === 'i18n')) {
          const reason = planned.unmet.find(entry => entry.check === 'i18n')?.reason ?? null
          const plannedNodeFilesForCheck = planned.nodeMode === 'full' ? nodeEvidence.expectedFiles : planned.nodeFiles
          const nodeCoversI18n = planned.i18nNodeFile !== null
            && plannedNodeFilesForCheck.includes(planned.i18nNodeFile)
            && nodeExecuted
            && nodePassed
          const browserRequired = planned.i18nBrowserRequired
          const browserRequiredWithoutOmission = browserRequired && !plan.noBrowser
          let status: CheckExecutionStatus
          let checkReason: string | null = reason
          if (reason) {
            status = 'incomplete'
          } else if (stopReason) {
            status = 'not_run'
          } else if (nodeFailed || (browserFailed && browserRequiredWithoutOmission)) {
            status = 'failed'
          } else if (browserRequired && plan.noBrowser) {
            status = 'incomplete'
            checkReason = '--no-browser omitted required browser check: tests/browser/language.spec.ts'
          } else if (browserRequiredWithoutOmission && planned.i18nBrowserFile !== null && !(browserExecuted && browserPassed)) {
            status = browserFailed ? 'failed' : 'not_run'
          } else if (nodeCoversI18n && (!browserRequiredWithoutOmission || (browserExecuted && browserPassed))) {
            status = 'passed'
          } else if (!nodeCoversI18n && !nodeExecuted && !nodeFailed) {
            status = 'incomplete'
            checkReason = 'i18n check node test was not executed'
          } else {
            status = 'not_run'
          }
          checksReport.push({
            id: 'i18n',
            status,
            executedBy: [
              ...(nodeExecuted ? ['node-tests'] : []),
              ...(!plan.noBrowser && browserExecuted ? ['browser-tests'] : []),
            ],
            exitCode: status === 'passed' ? 0 : (nodeCommand?.exitCode ?? browserCommand?.exitCode ?? null),
            reason: checkReason ?? (status === 'failed' ? 'i18n check test execution failed' : null),
          })
        }

        if (planned.docs && !checksReport.some(entry => entry.id === 'docs')) {
          const reason = planned.unmet.find(entry => entry.check === 'docs')?.reason ?? null
          const plannedNodeFilesForCheck = planned.nodeMode === 'full' ? nodeEvidence.expectedFiles : planned.nodeFiles
          const docsCovered = planned.docsNodeFiles.length > 0
            && planned.docsNodeFiles.every(file => plannedNodeFilesForCheck.includes(file))
          let status: CheckExecutionStatus
          if (reason) status = 'incomplete'
          else if (stopReason) status = 'not_run'
          else if (nodeFailed) status = 'failed'
          else if (nodeExecuted && nodePassed && docsCovered) status = 'passed'
          else if (!nodeExecuted) status = 'not_run'
          else status = 'incomplete'
          checksReport.push({
            id: 'docs',
            status,
            executedBy: nodeExecuted ? ['node-tests'] : [],
            exitCode: status === 'passed' ? 0 : (nodeCommand?.exitCode ?? null),
            reason: reason ?? (status === 'failed' ? 'documentation test execution failed' : status === 'incomplete' ? 'documentation tests were not planned or covered' : null),
          })
        }

        // Fill any checks that were never executed (for example when an earlier phase stopped).
        for (const check of planned.checks) {
          if (!checksReport.some(entry => entry.id === check)) {
            checksReport.push({
              id: check,
              status: stopReason ? 'not_run' : 'incomplete',
              executedBy: [],
              exitCode: null,
              reason: stopReason ?? 'planned check was not executed',
            })
            if (!stopReason) {
              incompleteChecks.push({ check, reason: 'planned check was not executed' })
              incompleteReasons.push(`planned check was not executed: ${check}`)
            }
          }
        }

        if (!stopReason && initialIdentity) {
          finalIdentity = captureIdentity(root, excludedFromIdentity, inputScope)
          const expectedDist = planned.build && !buildFailed
            ? (afterBuildIdentity?.dist ?? initialIdentity.dist)
            : initialIdentity.dist
          const expectedIdentity: CapturedIdentity = {
            ...initialIdentity,
            dist: expectedDist,
          }
          const compareDist = !(planned.build && buildFailed)
          const finalDiffs = compareIdentity(expectedIdentity, finalIdentity, { compareDist })
          if (finalDiffs.length > 0) {
            staleDetails.push(...finalDiffs)
            incompleteReasons.push(...finalDiffs.map(detail => detail.message))
          }
        }
      }
    }
  } finally {
    if (!noChanges && tempWorkDir !== null) {
      let defaultCleanupError: string | null = null
      try {
        rmSync(tempWorkDir, { recursive: true, force: true })
        if (existsSync(tempWorkDir)) defaultCleanupError = `temporary work directory still exists: ${tempWorkDir}`
      } catch (error) {
        defaultCleanupError = error instanceof Error ? error.message : String(error)
      }
      let hookError: string | null = null
      if (hooks.cleanup) {
        try {
          hooks.cleanup({ root, reportDir, tempWorkDir })
        } catch (error) {
          hookError = error instanceof Error ? error.message : String(error)
        }
      }
      const error = defaultCleanupError ?? hookError
      cleanup = {
        tempDir: tempWorkDir,
        removed: defaultCleanupError === null && !existsSync(tempWorkDir),
        error,
      }
      if (error !== null) cleanupFailed = true
    } else {
      cleanup = { tempDir: null, removed: false, error: null }
    }
  }

  // Aggregate execution status.
  if (noChanges) {
    finalIdentity = null
  }
  if (checksReport.length === 0 && plan.checks.length > 0) {
    for (const check of plan.checks) {
      checksReport.push({ id: check, status: 'not_run', executedBy: [], exitCode: null, reason: stopReason })
    }
  }
  // Report missing checks even when no commands ran.
  for (const unmet of planned.unmet) {
    if (unmet.check === null) continue
    if (!checksReport.some(entry => entry.id === unmet.check)) {
      checksReport.push({ id: unmet.check, status: 'incomplete', executedBy: [], exitCode: null, reason: unmet.reason })
    } else {
      const entry = checksReport.find(item => item.id === unmet.check)
      if (entry && entry.status !== 'failed') {
        entry.status = 'incomplete'
        entry.reason = entry.reason ?? unmet.reason
      }
    }
  }
  for (const entry of checksReport) {
    if (entry.status === 'incomplete') {
      if (!incompleteChecks.some(item => item.check === entry.id)) {
        incompleteChecks.push({ check: entry.id, reason: entry.reason ?? 'check incomplete' })
      }
    }
  }

  if (planned.nodeMode !== 'none' && !nodeExecuted) {
    nodeEvidence.valid = false
    nodeEvidence.complete = false
    if (nodeEvidence.errors.length === 0) {
      nodeEvidence.errors.push(stopReason ? `Node tests were not executed: ${stopReason}` : 'Node tests were not executed')
    }
  }
  if ((planned.browserMode === 'local' || planned.browserMode === 'full') && !browserExecuted) {
    browserEvidence.valid = false
    browserEvidence.complete = false
    browserEvidence.formal = false
    browserEvidence.selectedStrict = false
    if (browserEvidence.errors.length === 0) {
      browserEvidence.errors.push(stopReason ? `Browser tests were not executed: ${stopReason}` : 'Browser tests were not executed')
    }
  }

  const coverageComputation = computeCoverageGap(plan, workspaceCoverageAudit, coverageAuditRequired)
  const coverageGap: CoverageGapReport = coverageComputation.report
  const coverageUnresolved = coverageComputation.unresolved
  if (!noChanges && coverageUnresolved) {
    for (const reason of coverageGap.unresolvedReasons) {
      incompleteChecks.push({ check: null, reason })
      incompleteReasons.push(reason)
    }
  }

  const stale = staleDetails.length > 0
  const sortedEqual = (left: string[], right: string[]): boolean => {
    const leftSorted = [...left].sort()
    const rightSorted = [...right].sort()
    return leftSorted.length === rightSorted.length && leftSorted.every((value, index) => value === rightSorted[index])
  }
  const allChecksExecutedPassed = plan.checks.length > 0
    && plan.checks.every(id => checksReport.some(entry => entry.id === id && entry.status === 'passed' && entry.executedBy.length > 0))
  const plannedNodeExpected = [...plan.nodeTests].sort()
  const plannedBrowserExpected = [...plan.browserTests].sort()
  const nodeFullEvidenceValid = planned.nodeMode === 'full'
    && nodeExecuted
    && nodeEvidence.valid
    && nodeEvidence.complete
    && nodeEvidence.errors.length === 0
    && sortedEqual(planned.nodeFiles, plannedNodeExpected)
    && sortedEqual(nodeEvidence.expectedFiles, plannedNodeExpected)
    && sortedEqual(nodeEvidence.executedFiles, plannedNodeExpected)
  const browserFormalEvidenceValid = planned.browserMode === 'full'
    && browserExecuted
    && browserEvidence.valid
    && browserEvidence.complete
    && browserEvidence.formal
    && browserEvidence.errors.length === 0
    && sortedEqual(planned.browserFiles, plannedBrowserExpected)
    && sortedEqual(browserEvidence.expectedFiles, plannedBrowserExpected)
    && sortedEqual(browserEvidence.manifestFiles, plannedBrowserExpected)
  const formalBlockers: string[] = []
  if (plan.fullFallback && !plan.noBrowser && !noChanges) {
    if (!allChecksExecutedPassed) formalBlockers.push('not all planned checks were executed and passed')
    if (!nodeFullEvidenceValid) formalBlockers.push('full Node evidence is missing, incomplete, or invalid')
    if (!browserFormalEvidenceValid) formalBlockers.push('formal Browser evidence is missing, incomplete, or invalid')
    if (remainingFormal.length > 0) formalBlockers.push(`remaining formal checks: ${remainingFormal.join(', ')}`)
    if (coverageUnresolved) {
      formalBlockers.push('unresolved coverage gaps')
      for (const blocker of coverageComputation.formalBlockers) formalBlockers.push(blocker)
    }
    if (planned.omittedBrowserFiles.length > 0) formalBlockers.push('required browser checks were omitted')
  }
  const formalComplete = formalBlockers.length === 0
    && plan.fullFallback
    && !plan.noBrowser
    && !noChanges
    && staleDetails.length === 0
    && !buildFailed
    && !infraFailed
    && !cleanupFailed
    && !testFailed
    && !checkFailed
    && incompleteChecks.length === 0
  if (plan.fullFallback && !plan.noBrowser && !noChanges && !formalComplete && formalBlockers.length > 0) {
    const reason = `Formal completion requirements not met: ${formalBlockers.join('; ')}`
    incompleteChecks.push({ check: null, reason })
    incompleteReasons.push(reason)
  }
  let exitCode: number
  if (stale) exitCode = EXIT_CODES.STALE
  else if (buildFailed || infraFailed || cleanupFailed) exitCode = EXIT_CODES.INFRA
  else if (testFailed || checkFailed) exitCode = EXIT_CODES.TEST_FAILURE
  else if (incompleteChecks.length > 0) exitCode = EXIT_CODES.INCOMPLETE
  else exitCode = EXIT_CODES.OK

  let status: string
  if (stale) status = 'stale'
  else if (buildFailed) status = 'build_failed'
  else if (infraFailed) status = 'infra_failed'
  else if (cleanupFailed) status = 'cleanup_failed'
  else if (testFailed) status = 'test_failed'
  else if (checkFailed) status = 'check_failed'
  else if (incompleteChecks.length > 0) status = 'partial'
  else if (noChanges) status = 'no_changes'
  else if (plan.docsOnly) status = 'docs_only_pass'
  else if (plan.noBrowser) status = 'no_browser'
  else if (plan.fullFallback && formalComplete) status = 'full_pass'
  else if (plan.fullFallback) status = 'fallback_pass'
  else status = 'local_pass'

  const scope: ExecutionReport['scope'] = noChanges
    ? 'no_changes'
    : plan.docsOnly
      ? 'docs_only'
      : plan.fullFallback
        ? 'full_fallback'
        : 'local'

  const incomplete = incompleteChecks.length > 0
  const success = exitCode === EXIT_CODES.OK

  const executedNodeTests = nodeExecuted ? [...nodeEvidence.executedFiles].sort() : []
  const executedBrowserTests = browserExecuted ? [...browserEvidence.manifestFiles].sort() : []

  const toPublicIdentity = (identity: CapturedIdentity | null): IdentitySnapshot | null => identity === null
    ? null
    : { inputsDigest: identity.inputsDigest, sourceInputsDigest: identity.sourceInputsDigest, dist: identity.dist }

  const started = startedMs
  const finished = now()
  const report: ExecutionReport = {
    schemaVersion: 1,
    kind: 'verification-execution',
    status,
    success,
    exitCode,
    incomplete,
    incompleteReasons: [...new Set(incompleteReasons)].sort(),
    formalComplete,
    scope,
    noBrowser: plan.noBrowser,
    fullFallback: plan.fullFallback,
    docsOnly: plan.docsOnly,
    failure: {
      buildFailed,
      infraFailed,
      cleanupFailed,
      testFailed,
      checkFailed,
      stale,
      staleReasons: staleDetails.map(detail => detail.message),
    },
    plan,
    planVsExecuted: {
      plan: {
        checks: [...plan.checks],
        nodeTests: [...plan.nodeTests],
        browserTests: [...plan.browserTests],
        commands: [...plan.commands],
        fullFallback: plan.fullFallback,
        noBrowser: plan.noBrowser,
        docsOnly: plan.docsOnly,
        clean: plan.clean,
        skippedScope: [...plan.skippedScope],
        unclassifiedTests: [...plan.unclassifiedTests],
      },
      executed: {
        checks: checksReport.filter(entry => entry.status === 'passed' || entry.status === 'failed').map(entry => entry.id),
        nodeTests: executedNodeTests,
        browserTests: executedBrowserTests,
        nodeMode: planned.nodeMode,
        browserMode: planned.browserMode,
        commands: commands.map(command => command.display),
      },
      addedByChecks: {
        nodeTests: [],
        browserTests: [],
      },
      notRun,
      remainingFormal,
    },
    checks: checksReport,
    commands,
    evidence: {
      node: nodeEvidence,
      browser: browserEvidence,
    },
    omittedBrowser: {
      files: [...planned.omittedBrowserFiles],
      remainingCommands: [...planned.omittedRemainingCommands],
    },
    remainingFormal,
    skippedScope: [...skippedScope].sort(),
    incompleteChecks,
    coverageGap,
    identity: {
      initial: toPublicIdentity(initialIdentity),
      afterBuild: toPublicIdentity(afterBuildIdentity),
      final: toPublicIdentity(finalIdentity),
      staleDetails,
    },
    cleanup,
    reportDir,
    browserRunDir,
    reportFiles: buildReportFiles(reportDir),
    timings: {
      startedAt,
      finishedAt: new Date(finished).toISOString(),
      durationMs: Math.max(0, finished - started),
    },
  }
  writeReportArtifacts(reportDir, planText, report)
  return report
}

function pushMissingCommand(commands: ExecutedCommand[], spec: CommandSpec, message: string): void {
  commands.push({
    ...spec,
    status: 'error',
    exitCode: null,
    signal: null,
    error: message,
    durationMs: 0,
  })
}

function ensureStyleIncompleteCheck(checks: CheckExecution[], unmet: PlannedExecution['unmet'], reason: string): void {
  if (!checks.some(entry => entry.id === 'style')) {
    checks.push({ id: 'style', status: 'incomplete', executedBy: [], exitCode: null, reason })
  }
}

function executionEvidenceErrors(report: ExecutionReport): string[] {
  const errors: string[] = []
  for (const error of report.evidence.node.errors) errors.push(`Node: ${error}`)
  for (const error of report.evidence.browser.errors) errors.push(`Browser: ${error}`)
  return errors
}

function writeReportArtifacts(reportDir: string, planText: string, report: ExecutionReport): void {
  ensureCleanReportWrite(reportDir, 'plan.txt', planText)
  ensureCleanReportWrite(reportDir, 'report.json', JSON.stringify(report, null, 2) + '\n')
  ensureCleanReportWrite(reportDir, 'report.txt', formatReportText(planText, report))
}

function formatReportText(planText: string, report: ExecutionReport): string {
  return `${planText.trimEnd()}\n\n${formatExecutionText(report)}`
}

export function formatExecutionText(report: ExecutionReport): string {
  const lines: string[] = []
  lines.push('Verification execution (schemaVersion 1)')
  lines.push(`Status: ${report.status} (exit ${report.exitCode}, success=${report.success ? 'yes' : 'no'}, scope=${report.scope})`)
  lines.push(`Incomplete: ${report.incomplete ? 'yes' : 'no'}`)
  if (report.incompleteReasons.length > 0) {
    lines.push('Incomplete reasons:')
    for (const reason of report.incompleteReasons) lines.push(`  - ${reason}`)
  }
  lines.push(`Formal verification complete: ${report.formalComplete ? 'yes' : 'no'}`)
  lines.push(`Full fallback: ${report.fullFallback ? 'yes' : 'no'}; no-browser: ${report.noBrowser ? 'yes' : 'no'}; docs-only: ${report.docsOnly ? 'yes' : 'no'}`)
  lines.push(`Report directory: ${report.reportDir}`)
  if (report.browserRunDir) lines.push(`Browser run directory: ${report.browserRunDir}`)
  lines.push('Checks:')
  if (report.checks.length === 0) lines.push('  (none)')
  for (const check of report.checks) {
    const extra = [
      check.executedBy.length > 0 ? `by ${check.executedBy.join(', ')}` : null,
      check.exitCode !== null ? `exit ${check.exitCode}` : null,
      check.reason ? check.reason : null,
    ].filter(Boolean).join('; ')
    lines.push(`  - ${check.id}: ${check.status}${extra ? ` (${extra})` : ''}`)
  }
  lines.push(`Commands executed (${report.commands.length}):`)
  for (const command of report.commands) {
    lines.push(`  - ${command.id} [${command.phase}] ${command.status}${command.exitCode !== null ? ` exit=${command.exitCode}` : ''} ${Math.round(command.durationMs)}ms: ${command.display}`)
    lines.push(`      log: ${command.logFile}${command.error ? ` (${command.error})` : ''}`)
  }
  if (report.commands.length === 0) lines.push('  (none)')
  const notRun = report.planVsExecuted.notRun
  if (notRun.length > 0) {
    lines.push(`Not run (${notRun.length}):`)
    for (const item of notRun) lines.push(`  - ${item.kind} ${item.id}: ${item.reason}`)
  }
  lines.push(`Remaining formal checks (${report.remainingFormal.length}):`)
  if (report.remainingFormal.length === 0) lines.push('  (none)')
  for (const item of report.remainingFormal) lines.push(`  - ${item}`)
  lines.push(`Skipped scope (${report.skippedScope.length}):`)
  for (const item of report.skippedScope) lines.push(`  - ${item}`)
  const nodeEvidence = report.evidence.node
  lines.push(`Node evidence: required=${nodeEvidence.required ? 'yes' : 'no'} mode=${nodeEvidence.mode} valid=${nodeEvidence.valid ? 'yes' : 'no'} complete=${nodeEvidence.complete ? 'yes' : 'no'} expected=${nodeEvidence.expectedFiles.length} executed=${nodeEvidence.executedFiles.length}${nodeEvidence.evidenceFile ? ` file=${nodeEvidence.evidenceFile}` : ''}`)
  for (const error of nodeEvidence.errors) lines.push(`  - error: ${error}`)
  for (const warning of nodeEvidence.warnings) lines.push(`  - warning: ${warning}`)
  const browserEvidence = report.evidence.browser
  lines.push(`Browser evidence: required=${browserEvidence.required ? 'yes' : 'no'} mode=${browserEvidence.mode} valid=${browserEvidence.valid ? 'yes' : 'no'} complete=${browserEvidence.complete ? 'yes' : 'no'} formal=${browserEvidence.formal ? 'yes' : 'no'} selectedStrict=${browserEvidence.selectedStrict ? 'yes' : 'no'} expected=${browserEvidence.expectedFiles.length} manifest=${browserEvidence.manifestFiles.length}${browserEvidence.manifestRunId ? ` runId=${browserEvidence.manifestRunId}` : ''}`)
  for (const error of browserEvidence.errors) lines.push(`  - error: ${error}`)
  for (const warning of browserEvidence.warnings) lines.push(`  - warning: ${warning}`)
  if (report.omittedBrowser.files.length > 0) {
    lines.push(`Omitted browser files (${report.omittedBrowser.files.length}): ${report.omittedBrowser.files.join(', ')}`)
  }
  if (report.omittedBrowser.remainingCommands.length > 0) {
    lines.push(`Remaining browser commands: ${report.omittedBrowser.remainingCommands.join('; ')}`)
  }
  if (report.coverageGap.unresolved) lines.push(`Coverage gap (unresolved): ${report.coverageGap.unresolvedReasons.join('; ')}`)
  const coverageAudit = report.coverageGap.audit
  if (coverageAudit.required || coverageAudit.performed) {
    lines.push(`Workspace coverage audit: required=${coverageAudit.required ? 'yes' : 'no'} performed=${coverageAudit.performed ? 'yes' : 'no'} available=${coverageAudit.available === null ? 'n/a' : coverageAudit.available ? 'yes' : 'no'} reusedPlanBinding=${coverageAudit.reusedPlanBinding ? 'yes' : 'no'}${coverageAudit.error ? ` error=${coverageAudit.error}` : ''}`)
  }
  if (report.identity.initial) lines.push(`Identity initial: inputs=${report.identity.initial.inputsDigest.slice(0, 12)} sources=${report.identity.initial.sourceInputsDigest.slice(0, 12)} dist=${report.identity.initial.dist.exists ? (report.identity.initial.dist.sha256 ?? '').slice(0, 12) : 'absent'}`)
  if (report.identity.afterBuild) lines.push(`Identity after build: inputs=${report.identity.afterBuild.inputsDigest.slice(0, 12)} sources=${report.identity.afterBuild.sourceInputsDigest.slice(0, 12)} dist=${report.identity.afterBuild.dist.exists ? (report.identity.afterBuild.dist.sha256 ?? '').slice(0, 12) : 'absent'}`)
  if (report.identity.final) lines.push(`Identity final: inputs=${report.identity.final.inputsDigest.slice(0, 12)} sources=${report.identity.final.sourceInputsDigest.slice(0, 12)} dist=${report.identity.final.dist.exists ? (report.identity.final.dist.sha256 ?? '').slice(0, 12) : 'absent'}`)
  if (report.failure.stale) {
    lines.push('Stale details:')
    for (const detail of report.identity.staleDetails) {
      lines.push(`  - ${detail.field}: ${detail.message} (expected=${detail.expected ?? 'null'} actual=${detail.actual ?? 'null'})`)
    }
  }
  if (report.cleanup) {
    lines.push(`Cleanup: ${report.cleanup.error ? `failed (${report.cleanup.error})` : report.cleanup.tempDir ? 'ok' : 'skipped'}`)
  }
  lines.push(`Duration: ${Math.round(report.timings.durationMs)}ms`)
  return lines.join('\n') + '\n'
}

export function executeCli(
  plan: VerificationPlan,
  options: ExecuteOptions & { planText?: string } = {},
): ExecuteCliResult {
  const report = executeVerification(plan, options)
  const text = formatExecutionText(report)
  const planText = options.planText ?? JSON.stringify(plan, null, 2) + '\n'
  const stdout = options.json ? JSON.stringify(report, null, 2) + '\n' : `${planText.trimEnd()}\n\n${text}`
  let stderr = ''
  if (report.exitCode !== EXIT_CODES.OK) {
    const evidenceErrors = executionEvidenceErrors(report)
    const detail = report.status === 'stale'
      ? report.failure.staleReasons.join('; ')
      : evidenceErrors.length > 0 && (report.failure.testFailed || report.failure.checkFailed)
        ? evidenceErrors.join('; ')
        : report.incompleteReasons.length > 0
          ? report.incompleteReasons.join('; ')
          : report.failure.buildFailed
            ? 'build failed'
            : report.failure.cleanupFailed
              ? (report.cleanup?.error ?? 'cleanup failed')
              : report.failure.infraFailed
                ? 'infrastructure command failed'
                : 'executed check or test failed'
    const prefix = report.status === 'stale' ? 'STALE' : report.status === 'partial' ? 'INCOMPLETE' : 'execution failed'
    stderr = `verify-change: ${prefix}: ${detail}\n`
  }
  return { exitCode: report.exitCode, stdout, stderr }
}

export function formatExitCodesHelp(): string {
  return Object.entries(EXIT_CODE_DESCRIPTIONS).map(([code, description]) => `  ${code}: ${description}`).join('\n')
}

