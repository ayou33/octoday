import { statusLabels, type RunEvent, type RunStatus } from '../../shared/contracts.ts'

type Source = 'acp' | 'api' | 'codex'
const sources = {
  acp: { start: 'tool_call', update: 'tool_call_update', id: 'toolCallId', comparable: false },
  api: { start: 'tool_call', update: 'tool_call_update', id: 'id', comparable: false },
  codex: { start: 'item/started', update: 'item/completed', id: 'id', comparable: false },
} as const satisfies Record<Source, { start: string; update: string; id: string; comparable: false }>
type Operation = 'read' | 'search' | 'edit' | 'execute' | 'other'
type Result = 'completed' | 'failed' | 'cancelled'
type Gap = 'missing-id' | 'missing-start' | 'missing-end' | 'out-of-order' | 'invalid-time'
  | 'unknown-status' | 'ambiguous-id' | 'excluded' | 'unknown-scope'

export type EfficiencyFact = { seq: number; atMs: number } & (
  | { kind: 'state'; status: RunStatus; queuedMessages: number | null }
  | { kind: 'boundary'; action: 'started' | 'finished' | 'supplement' }
  | { kind: 'operation'; startSeq: number; startedMs: number; operation: Operation; result: Result; comparable: false }
  | { kind: 'gap'; reason: Gap }
  | { kind: 'ignored'; reason: 'duplicate' | 'replay' | 'unsupported' | 'partial' }
)

// One offline stream belongs to one directory, run and execution unit. Never join streams by title.
export type EventScope = Readonly<{
  directoryId: string; runId: string; unitId: string; source: Source
}>

function operation(source: Source, data: Record<string, unknown>): Operation | undefined {
  if (source === 'api') {
    // A display title may contain a private path. Only classify the known verb.
    const verb = typeof data.title === 'string' ? data.title.split(' ', 1)[0] : ''
    if (verb === 'read_file') return 'read'
    if (verb === 'write_file' || verb === 'patch_file') return 'edit'
    return 'other'
  }
  if (source === 'codex') {
    switch (data.type) {
      case 'commandExecution': return 'execute'
      case 'fileChange': return 'edit'
      case 'mcpToolCall': return 'other'
      case 'webSearch': return 'search'
      default: return undefined
    }
  }
  switch (data.kind) {
    case 'read': case 'search': case 'execute': case 'edit': return data.kind
    default: return 'other'
  }
}

type Start = { seq: number; atMs: number; operation: Operation }

/** The caller supplies ordered, permission-filtered events and bounds the reader lifetime. */
export function createEventReader(scope: EventScope, clock: (event: RunEvent) => number = e => Date.parse(e.at)) {
  const { source } = scope
  const protocol = sources[source]
  const knownScope = !!(scope.directoryId && scope.runId && scope.unitId)
  const seen = new Set<number>()
  const pending = new Map<string, Start>()
  const closed = new Set<string>()
  let through = 0
  let previousTime = -Infinity
  let attemptKey = ''

  function finish(): EfficiencyFact[] {
    const gaps = Array.from(pending.values(), ({ seq, atMs }): EfficiencyFact =>
      ({ seq, atMs, kind: 'gap', reason: 'missing-end' }))
    pending.clear()
    closed.clear()
    return gaps
  }

  function read(event: RunEvent, visibility: 'allowed' | 'replay' | 'excluded' = 'allowed'): EfficiencyFact[] {
    const { seq, stageIndex, attempt, kind, name } = event
    const atMs = clock(event)
    const stamp = { seq, atMs: Number.isFinite(atMs) ? atMs : 0 }
    const ignore = (reason: 'duplicate' | 'replay' | 'unsupported' | 'partial'): EfficiencyFact[] =>
      [{ ...stamp, kind: 'ignored', reason }]
    const gap = (reason: Gap): EfficiencyFact[] => [...finish(), { ...stamp, kind: 'gap', reason }]
    if (!knownScope) return gap('unknown-scope')
    if (visibility === 'replay') return ignore('replay')
    if (seen.has(seq)) return ignore('duplicate')
    if (!Number.isSafeInteger(seq) || seq <= through) return gap('out-of-order')
    seen.add(seq)
    through = seq
    if (visibility === 'excluded') return gap('excluded')
    if (!Number.isFinite(atMs) || atMs < previousTime) return gap('invalid-time')
    previousTime = atMs
    const key = stageIndex + ':' + attempt
    const prefix = key === attemptKey ? [] : finish()
    attemptKey = key
    const data = event.data && typeof event.data === 'object' ? event.data as Record<string, unknown> : {}
    if (kind === 'state') {
      const status = data.status
      if (typeof status !== 'string' || !Object.hasOwn(statusLabels, status)) return [...prefix, ...gap('unknown-status')]
      // The stored state omits in-flight delivery. An empty queue never proves delivery.
      const queuedMessages = Array.isArray(data.queuedFollowups) ? data.queuedFollowups.length : null
      return [...prefix, { ...stamp, kind: 'state', status: status as RunStatus, queuedMessages }]
    }
    if (kind === 'turn' && (name === 'started' || name === 'finished' || name === 'supplement')) {
      return [...prefix, ...finish(), { ...stamp, kind: 'boundary', action: name }]
    }
    const start = name === protocol.start
    if (kind !== 'agent_item' || (!start && name !== protocol.update)) return [...prefix, ...ignore('unsupported')]
    const category = operation(source, data)
    if (!category) return [...prefix, ...ignore('unsupported')]
    const id = data[protocol.id]
    if (typeof id !== 'string' || !id.trim()) return [...prefix, ...gap('missing-id')]
    if (closed.has(id)) return [...prefix, ...(start ? gap('ambiguous-id') : ignore('duplicate'))]
    if (start) {
      if (pending.has(id)) return [...prefix, ...gap('ambiguous-id')]
      pending.set(id, { ...stamp, operation: category })
      return prefix
    }
    const first = pending.get(id)
    if (!first) return [...prefix, { ...stamp, kind: 'gap', reason: 'missing-start' }]
    const result = data.status
    if (source === 'acp' && (result == null || result === 'pending' || result === 'in_progress')) {
      return [...prefix, ...ignore('partial')]
    }
    pending.delete(id)
    closed.add(id)
    if (result !== 'completed' && result !== 'failed' && result !== 'cancelled') {
      return [...prefix, { ...stamp, kind: 'gap', reason: 'unknown-status' }]
    }
    return [...prefix, { ...stamp, kind: 'operation', startSeq: first.seq, startedMs: first.atMs,
      operation: first.operation, result, comparable: protocol.comparable }]
  }
  return { read, finish, pendingCount: () => pending.size,
    oldestPending() {
      for (const call of pending.values()) if (call.operation !== 'search') return call.atMs
    },
    executing() {
      for (const call of pending.values()) if (call.operation === 'execute') return true
      return false
    },
    blocking(at: number) {
      for (const call of pending.values()) {
        if (call.operation !== 'search' || at - call.atMs < 120_000) return true
      }
      return false
    } }
}
