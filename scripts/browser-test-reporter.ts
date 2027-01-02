import { isAbsolute, resolve } from 'node:path'
import type { TestEvent } from 'node:test/reporters'
import {
  BROWSER_TEST_REPORT_SCHEMA_VERSION,
  canonicalRoot,
  emptyReportCounts,
  normalizeReportPath,
  redactSensitiveText,
  type SerializedError,
  type TestOutcome,
} from './browser-test-report-shared.ts'

type ReporterEvent = TestEvent | { type: string; data?: Record<string, unknown> }
type AnyRecord = Record<string, unknown>

/**
 * Bounds for captured reporter output. Every message is redacted before
 * truncation, and every per-file stream has an aggregate capture budget so a
 * noisy or hostile test file cannot grow the JSONL report without limit.
 */
export const H4_REPORTER_LIMITS = {
  logMessageChars: 4096,
  diagnosticMessageChars: 2048,
  scanChars: 262144,
  logCapturedCharsPerFile: 32768,
  diagnosticCapturedCharsPerFile: 16384,
  runDiagnosticCapturedChars: 32768,
  maxEventTypeKeys: 64,
} as const

interface CapturedMessage {
  message: string
  originalLength: number
  capturedLength: number
  truncated: boolean
  redacted: boolean
  suppressed: boolean
}

interface CaptureStats {
  events: number
  truncatedEvents: number
  suppressedEvents: number
  redactedEvents: number
  capturedChars: number
  originalChars: number
}

function emptyCaptureStats(): CaptureStats {
  return { events: 0, truncatedEvents: 0, suppressedEvents: 0, redactedEvents: 0, capturedChars: 0, originalChars: 0 }
}

function captureBoundedMessage(raw: string, messageLimit: number, budgetLimit: number, budgetUsed: number): CapturedMessage {
  const originalLength = raw.length
  const scanText = originalLength > H4_REPORTER_LIMITS.scanChars ? raw.slice(0, H4_REPORTER_LIMITS.scanChars) : raw
  const redactedText = redactSensitiveText(scanText)
  const redacted = redactedText !== scanText
  const remaining = Math.max(0, budgetLimit - budgetUsed)
  const allowed = Math.min(messageLimit, remaining)
  const message = redactedText.slice(0, allowed)
  const truncated = originalLength > H4_REPORTER_LIMITS.scanChars || redactedText.length > message.length
  return {
    message,
    originalLength,
    capturedLength: message.length,
    truncated,
    redacted,
    suppressed: allowed === 0 && redactedText.length > 0,
  }
}

function recordCapture(stats: CaptureStats, captured: CapturedMessage) {
  stats.events++
  stats.originalChars += captured.originalLength
  stats.capturedChars += captured.capturedLength
  if (captured.truncated) stats.truncatedEvents++
  if (captured.suppressed) stats.suppressedEvents++
  if (captured.redacted) stats.redactedEvents++
}

interface FileFailureEvidence {
  outcome: TestOutcome
  passed: boolean
  exitCode: number | null
  signal: string | null
  classification: {
    kind: string
    basis: 'observed_event_fields'
  }
  observed: {
    failureType?: string
    errorCode?: string
    exitCodePresent?: boolean
    signalPresent?: boolean
  }
}

interface Declaration {
  matchKey: string
  file: string
  fileAbs: string
  path: string[]
  name: string
  line: number | null
  column: number | null
  nesting: number
  occurrence: number
}

interface FileState {
  file: string
  fileAbs: string
  syntheticDeclared: boolean
  syntheticDequeued: boolean
  fileStarted: boolean
  fileComplete: boolean
  fileSummarySeen: boolean
  stack: Array<{ nesting: number; name: string; path: string[] }>
  occurrences: Map<string, number>
  declarations: Map<string, Declaration[]>
  pendingCompletes: Map<string, Array<Record<string, unknown>>>
  cases: number
  startedAt: string | null
  completedAt: string | null
  summaryAt: string | null
  lastEvent: { type: string; at: string } | null
  failureEvidence: FileFailureEvidence | null
}

function nonEmpty(value: string | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function optionalInteger(value: string | undefined): number | null {
  const text = nonEmpty(value)
  if (text === null) return null
  if (!/^-?\d+$/.test(text)) return null
  const parsed = Number(text)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function round(value: number): number {
  return Number(value.toFixed(3))
}

function isCancelError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as AnyRecord
  const failureType = candidate.failureType
  if (failureType === 'cancelled' || failureType === 'canceled' || failureType === 'testCancelled') return true
  if (candidate.name === 'AbortError') return true
  const stack = typeof candidate.stack === 'string' ? candidate.stack : ''
  if (/^AbortError(?::|\b)/.test(stack)) return true
  const message = typeof candidate.message === 'string' ? candidate.message : ''
  if (/^This operation was aborted$/i.test(message)) return true
  return false
}

function classifyOutcome(data: Record<string, unknown>): TestOutcome {
  const details = (data.details ?? {}) as AnyRecord
  const passed = details.passed === true
  const skip = data.skip
  const todo = data.todo
  const hasSkip = skip !== undefined && skip !== null && skip !== false
  const hasTodo = todo !== undefined && todo !== null && todo !== false
  if (passed) {
    if (hasTodo) return 'todo'
    if (hasSkip) return 'skip'
    return 'pass'
  }
  const error = details.error
  const failureType = error && typeof error === 'object' ? (error as AnyRecord).failureType : undefined
  if (failureType === 'testTimeoutFailure') return 'timeout'
  if (isCancelError(error)) return 'cancelled'
  return 'fail'
}

interface FileObservedFacts {
  observed: AnyRecord
  exitCode: number | null
  signal: string | null
  exitCodeSupplied: boolean
  signalSupplied: boolean
  failureType: string | null
  errorCode: string | null
}

/**
 * Copies only the file-level process fields that Node actually supplies on the
 * root `test:complete` event error. Missing fields stay missing instead of
 * being synthesized, and error message/stack stay in the existing `error`
 * record (already redacted by serializeError).
 */
function observeFileComplete(data: Record<string, unknown>): FileObservedFacts {
  const details = (data.details ?? {}) as AnyRecord
  const rawError = details.error && typeof details.error === 'object' ? details.error as AnyRecord : null
  const observed: AnyRecord = { passed: details.passed === true }
  if (typeof details.duration_ms === 'number') observed.durationMs = round(details.duration_ms)
  const errorObserved: AnyRecord = {}
  let exitCode: number | null = null
  let signal: string | null = null
  let exitCodeSupplied = false
  let signalSupplied = false
  let failureType: string | null = null
  let errorCode: string | null = null
  if (rawError) {
    if (typeof rawError.code === 'string') {
      errorObserved.code = rawError.code
      errorCode = rawError.code
    }
    if (typeof rawError.failureType === 'string') {
      errorObserved.failureType = rawError.failureType
      failureType = rawError.failureType
    }
    if (Object.prototype.hasOwnProperty.call(rawError, 'exitCode')) {
      exitCodeSupplied = true
      errorObserved.exitCode = typeof rawError.exitCode === 'number' ? rawError.exitCode : null
      exitCode = typeof rawError.exitCode === 'number' ? rawError.exitCode : null
    }
    if (Object.prototype.hasOwnProperty.call(rawError, 'signal')) {
      signalSupplied = true
      errorObserved.signal = typeof rawError.signal === 'string' ? rawError.signal : null
      signal = typeof rawError.signal === 'string' ? rawError.signal : null
    }
    if (rawError.cause !== undefined) errorObserved.hasCause = rawError.cause !== null
    observed.error = errorObserved
  }
  return { observed, exitCode, signal, exitCodeSupplied, signalSupplied, failureType, errorCode }
}

/**
 * Deterministic classification derived from observed event fields. It never
 * claims an underlying crash cause (assertion, OOM, native abort, and so on);
 * that remains unobserved unless Node supplies an explicit field.
 */
function classifyFileCompletion(outcome: TestOutcome, facts: FileObservedFacts): string {
  if (outcome === 'pass') return 'pass'
  if (outcome === 'timeout') return 'timeout'
  if (outcome === 'cancelled') return 'cancelled'
  if (outcome === 'skip') return 'skip'
  if (outcome === 'todo') return 'todo'
  if (facts.signal !== null && facts.signal.length > 0) return 'process_signalled'
  if (facts.failureType === 'subtestsFailed') return 'subtests_failed'
  if (facts.exitCode !== null && facts.exitCode !== 0) return 'process_exit_nonzero'
  if (facts.failureType === 'testCodeFailure') return 'test_code_failure'
  return 'unknown_failure'
}

function safePrimitive(value: unknown): unknown {
  if (typeof value === 'string') return redactSensitiveText(value)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return value.toISOString()
  return undefined
}

function safeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  const primitive = safePrimitive(value)
  if (primitive !== undefined || value === null || value === undefined) return primitive ?? null
  if (depth > 4) return '[depth limit]'
  if (typeof value === 'function') return `[function ${(value as { name?: string }).name ?? 'anonymous'}]`
  if (typeof value === 'symbol') return String(value)
  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    try {
      if (Array.isArray(value)) return value.slice(0, 100).map(item => safeValue(item, depth + 1, seen))
      const obj = value as AnyRecord
      if (value instanceof Error || typeof obj.stack === 'string' || typeof obj.message === 'string' && typeof obj.name === 'string') {
        return serializeError(value, depth + 1, seen)
      }
      const out: AnyRecord = {}
      let count = 0
      for (const key of Object.keys(obj)) {
        if (count >= 60) { out['[truncated]'] = true; break }
        out[key] = safeValue(obj[key], depth + 1, seen)
        count++
      }
      return out
    } finally {
      seen.delete(value)
    }
  }
  return String(value)
}

function serializeError(error: unknown, depth = 0, seen = new WeakSet<object>()): SerializedError | null {
  if (error === null || error === undefined) return null
  if (typeof error !== 'object') return { message: redactSensitiveText(String(error)) }
  if (seen.has(error)) return { message: '[circular]' }
  seen.add(error)
  try {
    const source = error as AnyRecord
    const out: SerializedError = {}
    const scalarKeys = [
      'name', 'message', 'stack', 'code', 'failureType', 'exitCode', 'signal', 'errno', 'syscall', 'path',
      'generatedMessage', 'actual', 'expected', 'operator', 'diff', 'type',
    ]
    for (const key of scalarKeys) {
      if (source[key] === undefined) continue
      if (key === 'message' || key === 'stack') {
        out[key] = redactSensitiveText(String(source[key]))
      } else {
        const value = safeValue(source[key], depth + 1, seen)
        if (value !== undefined) out[key] = value
      }
    }
    if (source.cause !== undefined) {
      out.cause = typeof source.cause === 'object' && source.cause !== null
        ? serializeError(source.cause, depth + 1, seen)
        : redactSensitiveText(String(source.cause))
    }
    for (const key of Object.keys(source)) {
      if (key in out || key === 'cause') continue
      const value = safeValue(source[key], depth + 1, seen)
      if (value !== undefined) out[key] = value
    }
    if (Object.keys(out).length === 0) out.message = redactSensitiveText(String(error))
    return out
  } finally {
    seen.delete(error)
  }
}

export default async function* browserTestReporter(source: AsyncIterable<ReporterEvent>): AsyncGenerator<string> {
  const env = process.env
  const startedAt = new Date().toISOString()
  const startedClock = performance.now()
  const root = canonicalRoot(nonEmpty(env.OCTODAY_TEST_ROOT) ?? undefined)
  const cwd = process.cwd()
  const runId = nonEmpty(env.OCTODAY_TEST_RUN_ID)
  const shardId = optionalInteger(env.OCTODAY_TEST_SHARD_ID)
  const shardCount = optionalInteger(env.OCTODAY_TEST_SHARD_COUNT)
  const mode = nonEmpty(env.OCTODAY_TEST_MODE)
  const productDigest = nonEmpty(env.OCTODAY_TEST_PRODUCT_DIGEST)

  const meta: AnyRecord = { schemaVersion: BROWSER_TEST_REPORT_SCHEMA_VERSION }
  if (runId !== null) meta.runId = runId
  if (shardId !== null) meta.shardId = shardId
  if (shardCount !== null) meta.shardCount = shardCount

  const counts = emptyReportCounts()
  const touchedFiles = new Set<string>()
  const completedFiles = new Set<string>()
  const warnings: Array<{ code: string; message: string; file?: string; name?: string }> = []
  const fileStates = new Map<string, FileState>()
  let eventCount = 0
  let observedFailure = false
  let lastRunSummary: AnyRecord | null = null
  let interrupted = false
  let lastSourceEvent: { type: string; at: string; file?: string } | null = null
  let lastEmittedRecord: { type: string; at: string; file?: string } | null = null
  const eventTypeCounts: Record<string, number> = {}
  const logBudgets = new Map<string, number>()
  const diagnosticBudgets = new Map<string, number>()
  const logStats = emptyCaptureStats()
  const diagnosticStats = emptyCaptureStats()
  const pendingFlush: AnyRecord[] = []

  function noteSourceEvent(type: string, info: { file: string } | null) {
    const at = new Date().toISOString()
    const record: { type: string; at: string; file?: string } = { type, at }
    if (info) record.file = info.file
    lastSourceEvent = record
    return at
  }

  function noteFileEvent(state: FileState, type: string, at: string) {
    state.lastEvent = { type, at }
  }

  function encode(record: AnyRecord): string {
    return JSON.stringify({ ...meta, ...record }) + '\n'
  }

  function fileInfo(rawFile: unknown): { file: string; fileAbs: string } | null {
    if (typeof rawFile !== 'string' || rawFile.length === 0) return null
    const fileAbs = isAbsolute(rawFile) ? resolve(rawFile) : resolve(cwd, rawFile)
    return { file: normalizeReportPath(fileAbs, root), fileAbs }
  }

  function samePath(left: string, right: string): boolean {
    return process.platform === 'win32'
      ? left.toLowerCase() === right.toLowerCase()
      : left === right
  }

  function matchesFileEventName(name: unknown, fileAbs: string): boolean {
    if (typeof name !== 'string' || name.length === 0) return false
    const candidate = isAbsolute(name) ? resolve(name) : resolve(cwd, name)
    return samePath(candidate, fileAbs)
  }

  function getFileState(info: { file: string; fileAbs: string }): FileState {
    let state = fileStates.get(info.fileAbs)
    if (!state) {
      state = {
        file: info.file,
        fileAbs: info.fileAbs,
        syntheticDeclared: false,
        syntheticDequeued: false,
        fileStarted: false,
        fileComplete: false,
        fileSummarySeen: false,
        stack: [],
        occurrences: new Map(),
        declarations: new Map(),
        pendingCompletes: new Map(),
        cases: 0,
        startedAt: null,
        completedAt: null,
        summaryAt: null,
        lastEvent: null,
        failureEvidence: null,
      }
      fileStates.set(info.fileAbs, state)
    }
    return state
  }

  function touchFile(info: { file: string; fileAbs: string }) {
    touchedFiles.add(info.file)
  }

  function emitFileStart(state: FileState, emit: (record: AnyRecord) => void) {
    if (state.fileStarted) return
    state.fileStarted = true
    state.startedAt = new Date().toISOString()
    emit({
      type: 'file_start',
      file: state.file,
      fileAbs: state.fileAbs,
      startedAt: state.startedAt,
    })
  }

  function emitFromComplete(
    state: FileState,
    declaration: Declaration,
    data: Record<string, unknown>,
    emit: (record: AnyRecord) => void,
    unmatchedDeclaration: boolean,
  ) {
    const details = (data.details ?? {}) as AnyRecord
    const kind = details.type === 'suite' ? 'suite' : 'test'
    const outcome = classifyOutcome(data)
    const durationMs = typeof details.duration_ms === 'number' ? round(details.duration_ms) : null
    const error = serializeError(details.error)
    const record: AnyRecord = {
      type: kind === 'suite' ? 'suite' : 'case',
      kind,
      file: state.file,
      fileAbs: state.fileAbs,
      name: declaration.name,
      path: declaration.path,
      fullName: declaration.path.join(' > '),
      line: declaration.line,
      column: declaration.column,
      nesting: declaration.nesting,
      occurrence: declaration.occurrence,
      outcome,
      durationMs,
      passed: details.passed === true,
      ...(data.skip !== undefined ? { skip: safeValue(data.skip, 0, new WeakSet()) } : {}),
      ...(data.todo !== undefined ? { todo: safeValue(data.todo, 0, new WeakSet()) } : {}),
      ...(error ? { error } : {}),
      ...(unmatchedDeclaration ? { unmatchedDeclaration: true } : {}),
      ...(typeof data.testNumber === 'number' ? { testNumber: data.testNumber } : {}),
      ...(typeof details.attempt === 'number' ? { attempt: details.attempt } : {}),
      ...(typeof details.passed_on_attempt === 'number' ? { passedOnAttempt: details.passed_on_attempt } : {}),
    }
    if (kind === 'suite') {
      counts.suites++
    } else {
      counts.cases++
      state.cases++
      if (outcome === 'pass') counts.passed++
      else if (outcome === 'fail') { counts.failed++; observedFailure = true }
      else if (outcome === 'skip') counts.skipped++
      else if (outcome === 'todo') counts.todo++
      else if (outcome === 'cancelled') { counts.cancelled++; observedFailure = true }
      else if (outcome === 'timeout') { counts.timedOut++; observedFailure = true }
    }
    if (kind === 'suite' && outcome !== 'pass' && outcome !== 'skip' && outcome !== 'todo') observedFailure = true
    if (unmatchedDeclaration) {
      warnings.push({ code: 'unmatched_complete', message: `Test completion without matching declaration: ${declaration.path.join(' > ')}`, file: state.file, name: declaration.name })
    }
    emit(record)
  }

  function handleDequeue(state: FileState, data: Record<string, unknown>, emit: (record: AnyRecord) => void) {
    const nesting = typeof data.nesting === 'number' ? data.nesting : 0
    const name = typeof data.name === 'string' ? data.name : ''
    const line = typeof data.line === 'number' ? data.line : null
    const column = typeof data.column === 'number' ? data.column : null
    if (nesting === 0 && line === 1 && column === 1 && matchesFileEventName(name, state.fileAbs) && !state.syntheticDequeued) {
      state.syntheticDequeued = true
      state.syntheticDeclared = true
      emitFileStart(state, emit)
      return
    }
    while (state.stack.length > 0 && state.stack[state.stack.length - 1].nesting >= nesting) state.stack.pop()
    const parentPath = state.stack.length > 0 ? state.stack[state.stack.length - 1].path : []
    const fullPath = [...parentPath, name]
    state.stack.push({ nesting, name, path: fullPath })
    const baseKey = JSON.stringify([state.file, fullPath])
    const occurrence = (state.occurrences.get(baseKey) ?? 0) + 1
    state.occurrences.set(baseKey, occurrence)
    const matchKey = JSON.stringify([state.file, nesting, name, line, column])
    const declaration: Declaration = {
      matchKey,
      file: state.file,
      fileAbs: state.fileAbs,
      path: fullPath,
      name,
      line,
      column,
      nesting,
      occurrence,
    }
    const pending = state.pendingCompletes.get(matchKey)
    if (pending && pending.length > 0) {
      const completeData = pending.shift()!
      if (pending.length === 0) state.pendingCompletes.delete(matchKey)
      emitFromComplete(state, declaration, completeData, emit, false)
      return
    }
    const queue = state.declarations.get(matchKey) ?? []
    queue.push(declaration)
    state.declarations.set(matchKey, queue)
  }

  function handleComplete(state: FileState, data: Record<string, unknown>, emit: (record: AnyRecord) => void) {
    const nesting = typeof data.nesting === 'number' ? data.nesting : 0
    const name = typeof data.name === 'string' ? data.name : ''
    const line = typeof data.line === 'number' ? data.line : null
    const column = typeof data.column === 'number' ? data.column : null
    if (
      nesting === 0 && line === 1 && column === 1
      && matchesFileEventName(name, state.fileAbs)
      && !state.fileComplete
      && (state.syntheticDeclared || state.fileSummarySeen)
    ) {
      state.fileComplete = true
      state.completedAt = new Date().toISOString()
      completedFiles.add(state.file)
      const details = (data.details ?? {}) as AnyRecord
      const outcome = classifyOutcome(data)
      const error = serializeError(details.error)
      const errorRecord = error ?? {}
      const facts = observeFileComplete(data)
      const exitCode = typeof errorRecord.exitCode === 'number' ? errorRecord.exitCode : null
      const signal = typeof errorRecord.signal === 'string' ? errorRecord.signal : null
      const classificationKind = classifyFileCompletion(outcome, facts)
      state.failureEvidence = {
        outcome,
        passed: details.passed === true,
        exitCode,
        signal,
        classification: { kind: classificationKind, basis: 'observed_event_fields' },
        observed: {
          ...(facts.failureType !== null ? { failureType: facts.failureType } : {}),
          ...(facts.errorCode !== null ? { errorCode: facts.errorCode } : {}),
          ...(facts.exitCodeSupplied ? { exitCodePresent: true } : {}),
          ...(facts.signalSupplied ? { signalPresent: true } : {}),
        },
      }
      counts.files++
      if (outcome === 'fail' || outcome === 'timeout' || outcome === 'cancelled') observedFailure = true
      emit({
        type: 'file_complete',
        kind: 'file',
        file: state.file,
        fileAbs: state.fileAbs,
        name,
        outcome,
        passed: details.passed === true,
        durationMs: typeof details.duration_ms === 'number' ? round(details.duration_ms) : null,
        exitCode,
        signal,
        completedAt: state.completedAt,
        observed: facts.observed,
        classification: { kind: classificationKind, basis: 'observed_event_fields' },
        ...(error ? { error } : {}),
      })
      return
    }
    const matchKey = JSON.stringify([state.file, nesting, name, line, column])
    const queue = state.declarations.get(matchKey)
    if (queue && queue.length > 0) {
      const declaration = queue.shift()!
      if (queue.length === 0) state.declarations.delete(matchKey)
      emitFromComplete(state, declaration, data, emit, false)
      return
    }
    const pending = state.pendingCompletes.get(matchKey) ?? []
    pending.push(data)
    state.pendingCompletes.set(matchKey, pending)
  }

  function flushUnmatched(emit: (record: AnyRecord) => void) {
    for (const state of fileStates.values()) {
      for (const [matchKey, queue] of state.declarations) {
        for (const declaration of queue) {
          warnings.push({ code: 'unmatched_dequeue', message: `Test declaration without completion: ${declaration.path.join(' > ')}`, file: state.file, name: declaration.name })
        }
        state.declarations.delete(matchKey)
      }
      for (const [matchKey, pending] of state.pendingCompletes) {
        for (const data of pending) {
          const name = typeof data.name === 'string' ? data.name : ''
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0
          const line = typeof data.line === 'number' ? data.line : null
          const column = typeof data.column === 'number' ? data.column : null
          const baseKey = JSON.stringify([state.file, [name]])
          const occurrence = (state.occurrences.get(baseKey) ?? 0) + 1
          state.occurrences.set(baseKey, occurrence)
          const declaration: Declaration = {
            matchKey,
            file: state.file,
            fileAbs: state.fileAbs,
            path: [name],
            name,
            line,
            column,
            nesting,
            occurrence,
          }
          emitFromComplete(state, declaration, data, emit, true)
        }
        state.pendingCompletes.delete(matchKey)
      }
    }
  }

  function buildRunComplete(sourceComplete: boolean, error?: SerializedError): AnyRecord {
    const finishedAt = new Date().toISOString()
    const runSummarySeen = lastRunSummary !== null
    const states = [...fileStates.values()].sort((left, right) => left.file.localeCompare(right.file))
    const startedFiles = states.filter(state => state.fileStarted).map(state => state.file).sort()
    const summaryFiles = states.filter(state => state.fileSummarySeen).map(state => state.file).sort()
    const completed = [...completedFiles].sort()
    const completedSet = new Set(completed)
    const summarySet = new Set(summaryFiles)
    const missingComplete = startedFiles.filter(file => !completedSet.has(file))
    const missingSummary = startedFiles.filter(file => !summarySet.has(file))
    const completeWithoutSummary = completed.filter(file => !summarySet.has(file))
    const failedFiles = states
      .filter(state => state.failureEvidence && ['fail', 'timeout', 'cancelled'].includes(state.failureEvidence.outcome))
      .map(state => ({ file: state.file, ...state.failureEvidence! }))
    const timedOutFiles = failedFiles.filter(entry => entry.outcome === 'timeout').map(entry => entry.file)
    const cancelledFiles = failedFiles.filter(entry => entry.outcome === 'cancelled').map(entry => entry.file)
    const fileLastEvents: Record<string, { type: string; at: string }> = {}
    for (const state of states) {
      if (state.lastEvent) fileLastEvents[state.file] = state.lastEvent
    }
    if (!runSummarySeen && !error) {
      warnings.push({ code: 'missing_run_summary', message: 'Event source ended without a run-level test:summary event' })
    }
    for (const file of missingComplete) {
      warnings.push({ code: 'file_missing_complete', message: `File started without file_complete: ${file}`, file })
    }
    for (const file of completeWithoutSummary) {
      warnings.push({ code: 'file_missing_summary', message: `File completed without file_summary: ${file}`, file })
    }
    const blockingWarnings = new Set([
      'unmatched_complete', 'unmatched_dequeue', 'missing_run_summary', 'file_missing_complete', 'file_missing_summary',
    ])
    const complete = sourceComplete && runSummarySeen
    const record: AnyRecord = {
      type: 'run_complete',
      schemaVersion: BROWSER_TEST_REPORT_SCHEMA_VERSION,
      complete,
      success: complete && !observedFailure && warnings.every(warning => !blockingWarnings.has(warning.code)),
      files: completed,
      counts: { ...counts, files: completedFiles.size },
      warnings,
      eventCount,
      durationMs: round(performance.now() - startedClock),
      startedAt,
      finishedAt,
      state: {
        runSummarySeen,
        interrupted,
        lastSourceEvent,
        lastEmittedRecord,
        filesStarted: startedFiles,
        filesCompleted: completed,
        filesSummaryRecorded: summaryFiles,
        filesMissingComplete: missingComplete,
        filesMissingSummary: missingSummary,
        filesCompleteWithoutSummary: completeWithoutSummary,
        filesFailed: failedFiles,
        filesTimedOut: timedOutFiles,
        filesCancelled: cancelledFiles,
        fileLastEvents,
      },
      sourceEventCounts: eventTypeCounts,
      logCapture: { ...logStats },
      diagnosticCapture: { ...diagnosticStats },
      cleanupFacts: {
        observedByReporter: false,
        manifestSource: 'manifest.json',
        manifestFields: ['shards[].exitCode', 'shards[].signal', 'shards[].status', 'shards[].cleanupOk', 'shards[].cleanup', 'cleanup', 'cleanups', 'interruptedBy', 'errors'],
      },
      ...(lastRunSummary ? { runSummary: lastRunSummary } : {}),
    }
    if (error) record.error = error
    return record
  }

  const runStartRecord: AnyRecord = {
    type: 'run_start',
    reporter: 'browser-test-reporter',
    schemaVersion: BROWSER_TEST_REPORT_SCHEMA_VERSION,
    ...(mode !== null ? { mode } : {}),
    ...(productDigest !== null ? { productDigest } : {}),
    root,
    cwd,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    startedAt,
  }
  lastEmittedRecord = { type: 'run_start', at: startedAt }
  yield encode(runStartRecord)

  try {
    for await (const rawEvent of source) {
      eventCount++
      const event = rawEvent as { type?: string; data?: Record<string, unknown> }
      const type = typeof event.type === 'string' ? event.type : ''
      const data = (event.data ?? {}) as Record<string, unknown>
      const at = new Date().toISOString()
      if (type.length > 0) {
        let key = type
        if (!(key in eventTypeCounts) && Object.keys(eventTypeCounts).length >= H4_REPORTER_LIMITS.maxEventTypeKeys) key = '[other]'
        eventTypeCounts[key] = (eventTypeCounts[key] ?? 0) + 1
      }
      const out: AnyRecord[] = []
      const emit = (record: AnyRecord) => out.push(record)

      if (type === 'test:enqueue') {
        if (typeof data.file === 'string' && data.name) {
          const info = fileInfo(data.file)
          if (info) {
            const state = getFileState(info)
            touchFile(info)
            noteSourceEvent(type, info)
            noteFileEvent(state, type, at)
            if (
              typeof data.nesting === 'number' && data.nesting === 0
              && typeof data.line === 'number' && data.line === 1
              && typeof data.column === 'number' && data.column === 1
              && matchesFileEventName(data.name, info.fileAbs)
              && !state.syntheticDeclared
            ) {
              state.syntheticDeclared = true
              emitFileStart(state, emit)
            }
          }
        }
      } else if (type === 'test:dequeue') {
        if (typeof data.file === 'string') {
          const info = fileInfo(data.file)
          if (info) {
            const state = getFileState(info)
            touchFile(info)
            noteSourceEvent(type, info)
            noteFileEvent(state, type, at)
            handleDequeue(state, data, emit)
          }
        }
      } else if (type === 'test:complete') {
        if (typeof data.file === 'string') {
          const info = fileInfo(data.file)
          if (info) {
            const state = getFileState(info)
            touchFile(info)
            noteSourceEvent(type, info)
            noteFileEvent(state, type, at)
            handleComplete(state, data, emit)
          }
        }
      } else if (type === 'test:summary') {
        if (typeof data.file === 'string') {
          const info = fileInfo(data.file)
          if (info) {
            const state = getFileState(info)
            touchFile(info)
            noteSourceEvent(type, info)
            noteFileEvent(state, type, at)
            state.fileSummarySeen = true
            state.summaryAt = at
            const rawCounts = (data.counts ?? {}) as Record<string, unknown>
            const summaryCounts: Record<string, number> = {}
            for (const key of ['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo', 'suites', 'topLevel']) {
              if (typeof rawCounts[key] === 'number') summaryCounts[key] = rawCounts[key] as number
            }
            emit({
              type: 'file_summary',
              file: state.file,
              fileAbs: state.fileAbs,
              success: data.success === true,
              counts: summaryCounts,
              durationMs: typeof data.duration_ms === 'number' ? round(data.duration_ms) : null,
              summaryAt: at,
            })
          }
        } else {
          noteSourceEvent(type, null)
          const rawCounts = (data.counts ?? {}) as Record<string, unknown>
          const summaryCounts: Record<string, number> = {}
          for (const key of ['tests', 'passed', 'failed', 'cancelled', 'skipped', 'todo', 'suites', 'topLevel']) {
            if (typeof rawCounts[key] === 'number') summaryCounts[key] = rawCounts[key] as number
          }
          lastRunSummary = {
            success: data.success === true,
            counts: summaryCounts,
            durationMs: typeof data.duration_ms === 'number' ? round(data.duration_ms) : null,
          }
          emit({ type: 'run_summary', ...lastRunSummary })
        }
      } else if (type === 'test:stderr' || type === 'test:stdout') {
        const info = typeof data.file === 'string' ? fileInfo(data.file) : null
        if (info) {
          touchFile(info)
          const state = getFileState(info)
          noteSourceEvent(type, info)
          noteFileEvent(state, type, at)
        } else {
          noteSourceEvent(type, null)
        }
        const stream = type === 'test:stderr' ? 'stderr' : 'stdout'
        const raw = typeof data.message === 'string' ? data.message : String(data.message ?? '')
        const budgetKey = `${stream}\u0000${info?.file ?? '<run>'}`
        const budgetUsed = logBudgets.get(budgetKey) ?? 0
        const captured = captureBoundedMessage(
          raw,
          H4_REPORTER_LIMITS.logMessageChars,
          H4_REPORTER_LIMITS.logCapturedCharsPerFile,
          budgetUsed,
        )
        logBudgets.set(budgetKey, budgetUsed + captured.capturedLength)
        recordCapture(logStats, captured)
        emit({
          type: 'log',
          stream,
          file: info?.file ?? null,
          ...(info ? { fileAbs: info.fileAbs } : {}),
          message: captured.message,
          originalLength: captured.originalLength,
          capturedLength: captured.capturedLength,
          truncated: captured.truncated,
          redacted: captured.redacted,
          ...(captured.suppressed ? { suppressed: true } : {}),
        })
      } else if (type === 'test:diagnostic') {
        const info = typeof data.file === 'string' ? fileInfo(data.file) : null
        if (info) {
          touchFile(info)
          const state = getFileState(info)
          noteSourceEvent(type, info)
          noteFileEvent(state, type, at)
        } else {
          noteSourceEvent(type, null)
        }
        const raw = typeof data.message === 'string' ? data.message : String(data.message ?? '')
        const budgetKey = info?.file ?? '<run>'
        const budgetUsed = diagnosticBudgets.get(budgetKey) ?? 0
        const captured = captureBoundedMessage(
          raw,
          H4_REPORTER_LIMITS.diagnosticMessageChars,
          info ? H4_REPORTER_LIMITS.diagnosticCapturedCharsPerFile : H4_REPORTER_LIMITS.runDiagnosticCapturedChars,
          budgetUsed,
        )
        diagnosticBudgets.set(budgetKey, budgetUsed + captured.capturedLength)
        recordCapture(diagnosticStats, captured)
        emit({
          type: 'diagnostic',
          level: typeof data.level === 'string' ? data.level : 'info',
          message: captured.message,
          originalLength: captured.originalLength,
          capturedLength: captured.capturedLength,
          truncated: captured.truncated,
          redacted: captured.redacted,
          nesting: typeof data.nesting === 'number' ? data.nesting : 0,
          ...(info ? { file: info.file, fileAbs: info.fileAbs } : {}),
          ...(typeof data.line === 'number' ? { line: data.line } : {}),
          ...(typeof data.column === 'number' ? { column: data.column } : {}),
          ...(captured.suppressed ? { suppressed: true } : {}),
        })
      } else if (type === 'test:interrupted') {
        const tests = Array.isArray(data.tests)
          ? data.tests.map(item => {
            const entry = (item ?? {}) as Record<string, unknown>
            const entryFile = typeof entry.file === 'string' ? fileInfo(entry.file) : null
            if (entryFile) {
              const state = getFileState(entryFile)
              noteFileEvent(state, type, at)
            }
            return {
              name: typeof entry.name === 'string' ? redactSensitiveText(entry.name) : entry.name,
              file: entryFile?.file ?? null,
              nesting: entry.nesting,
            }
          })
          : []
        const firstFile = tests.find(entry => typeof entry.file === 'string')?.file ?? null
        noteSourceEvent(type, firstFile ? { file: firstFile } : null)
        observedFailure = true
        interrupted = true
        emit({ type: 'interrupted', tests })
      } else {
        if (type.length > 0) noteSourceEvent(type, typeof data.file === 'string' ? fileInfo(data.file) : null)
      }

      for (const record of out) {
        lastEmittedRecord = {
          type: String(record.type),
          at: new Date().toISOString(),
          ...(typeof record.file === 'string' ? { file: record.file } : {}),
        }
        yield encode(record)
      }
    }
  } catch (error) {
    const serialized = serializeError(error)
    const errorRecord: AnyRecord = { type: 'reporter_error', error: serialized }
    lastEmittedRecord = { type: 'reporter_error', at: new Date().toISOString() }
    yield encode(errorRecord)
    yield encode(buildRunComplete(false, serialized ?? undefined))
    return
  }

  flushUnmatched(record => {
    // Flushed records are encoded below after the source ends.
    pendingFlush.push(record)
  })
  for (const record of pendingFlush) {
    lastEmittedRecord = {
      type: String(record.type),
      at: new Date().toISOString(),
      ...(typeof record.file === 'string' ? { file: record.file } : {}),
    }
    yield encode(record)
  }

  yield encode(buildRunComplete(true))
}
