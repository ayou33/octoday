import { createHmac, randomBytes } from 'node:crypto'
import { isApiExecutor, type Run, type RunEvent } from '../../shared/contracts.ts'
import type { ExecutionObservation } from '../../shared/execution-efficiency.ts'
import { createEventReader, type EventScope } from './events.ts'
import { planSignature, planTracker } from './plan.ts'

const minute = 60_000
const windowMs = 15 * minute
type Entry = { at: number; key?: string; read: boolean; edit: boolean; failed: boolean }
type Source = EventScope['source']

function protocol(run: Run): Source {
  const engine = run.stages[run.stageIndex]?.engine
  return engine && isApiExecutor(engine) ? 'api' : engine?.provider === 'codex' ? 'codex' : 'acp'
}

function group(entries: Entry[], failed: boolean) {
  const groups = new Map<string, { count: number; first: number; last: number }>()
  for (const entry of entries) {
    if (!entry.key) continue
    if (failed && !entry.failed) {
      groups.delete(entry.key)
      continue
    }
    if (!failed && (!entry.read || entry.failed)) continue
    const item = groups.get(entry.key) ?? { first: entry.at, last: entry.at, count: 0 }
    item.count++
    item.last = entry.at
    groups.set(entry.key, item)
  }
  const cutoff = (entries.at(-1)?.at ?? 0) - 2 * minute
  return [...groups.values()].filter(g => g.count >= 3 && g.last - g.first >= 5 * minute && g.last >= cutoff)
}

// Only a bounded rolling window for one uninterrupted execution turn.
// Publish on a completed operation. Reads of this observer never create a review.
export function observeExecution(run: Run, clock = Date.now, notify?: () => void) {
  const salt = randomBytes(16)
  const digest = (text: string) => createHmac('sha256', salt).update(text).digest('base64url')
  let enabled = true
  let turn = 0
  let stage = -1
  let attempt = 0
  let source: Source = 'acp'
  let reader: ReturnType<typeof createEventReader> | undefined
  let last = 0
  let lastTime = 0
  let limited = false
  let events = 0
  let plan = planTracker(run.project.directory, digest)
  let alert: { review: NonNullable<ExecutionObservation['review']>; reviewId: string; until: number;
    repeated: number; matchingFailures: number; overlap?: ExecutionObservation['overlap'] } | undefined
  let ignored = false
  let started = 0
  const issued = new Set<string>()
  let published: string | undefined
  let expiry: NodeJS.Timeout | undefined
  function publish() {
    if (!notify) return
    const next = review()
    if (next?.reviewId === published) return
    published = next?.reviewId
    clearTimeout(expiry)
    if (next) expiry = setTimeout(publish, Math.max(1, next.until - clock())).unref()
    notify()
  }
  function clearEvidence() {
    entries.length = 0
    alert = undefined
  }
  const keys = new Map<number, string>()
  const entries: Entry[] = []
  function reset(gap = false) {
    reader = undefined
    lastTime = 0
    limited = gap
    events = 0
    plan = planTracker(run.project.directory, digest)
    keys.clear()
    clearEvidence()
  }
  function active() {
    return enabled && turn > 0 && run.status === 'running' && !run.pending.length &&
      !run.sessionWait && !run.queuedFollowups?.length && run.stageIndex === stage &&
      run.attempts[stage]?.at(-1)?.number === attempt
  }
  function prune(now: number) {
    while (entries.length && entries[0].at < now - windowMs) entries.shift()
  }
  function accept(event: RunEvent, committed: boolean) {
    if (!committed) return reset(true)
    if (event.seq <= last) return
    last = event.seq
    if (event.kind === 'turn') {
      reset()
      if (event.name === 'started') {
        turn = event.seq
        ignored = false
        issued.clear()
        started = Date.parse(event.at)
        stage = event.stageIndex
        attempt = event.attempt
        source = protocol(run)
      } else if (event.name === 'finished') turn = 0
      return
    }
    if (!active()) return reset()
    if (event.kind !== 'agent_item') return
    if (event.stageIndex !== stage || event.attempt !== attempt) return reset(true)
    const { name } = event
    const data = event.data as Record<string, unknown> | null
    if (!data || typeof data !== 'object') return
    if (name === 'plan' || name === 'cursor/update_todos' || name === 'turn/plan/updated') {
      const value = planSignature(data.entries ?? data.todos ?? data.plan, digest)
      if (!value) return reset(true)
      if (plan.checkpoint(value, Date.parse(event.at))) clearEvidence()
      return
    }
    const start = name === (source === 'codex' ? 'item/started' : 'tool_call')
    if (!start && name !== (source === 'codex' ? 'item/completed' : 'tool_call_update')) return
    const id = source === 'acp' ? data.toolCallId : data.id
    if (typeof id !== 'string' || !id.trim() || id.length > 256) return reset(true)
    const at = Date.parse(event.at)
    if (!Number.isFinite(at) || at < lastTime) return reset(true)
    // A missing completion must not suppress the rest of a long session.
    const oldest = reader?.oldestPending()
    if (events >= 8192 || (oldest !== undefined && at - oldest > windowMs)) reset(true)
    events++
    lastTime = at
    reader ??= createEventReader({ directoryId: 'live', runId: run.id, unitId: String(turn), source })
    if (start) {
      if (reader.pendingCount() >= 256) return reset(true)
      if (source === 'acp' && data.status != null && data.status !== 'pending' && data.status !== 'in_progress') return reset(true)
      const label = source === 'codex' ? data.command : data.title
      if (typeof label === 'string' && label.trim() && label.length <= 1024) keys.set(event.seq, digest(label))
    }
    if (source === 'acp') plan.update(id, data)
    for (const fact of reader.read(event)) {
      if (fact.kind === 'gap') return reset(true)
      if (fact.kind === 'ignored' && fact.reason === 'unsupported') keys.delete(event.seq)
      if (fact.kind !== 'operation') continue
      const hash = keys.get(fact.startSeq)
      const key = hash && fact.operation + ':' + hash
      keys.delete(fact.startSeq)
      if (fact.result === 'cancelled') return reset()
      const edit = fact.operation === 'edit'
      const change = plan.complete(id, fact.operation, at, fact.result === 'completed')
      if (change.changed) clearEvidence()
      else if (edit && fact.result === 'completed') {
        entries.length = 0
        if (alert?.review !== 'plan') alert = undefined
      }
      if (alert?.review === 'failures' && fact.result === 'completed' && key && entries.some(e => e.failed && e.key === key)) alert = undefined
      prune(at)
      if (entries.length >= 1024) {
        entries.shift()
        limited = true
      }
      entries.push({ at, key, read: fact.operation === 'read', edit, failed: fact.result === 'failed' })
      if (ignored || at - started < 10 * minute || reader.blocking(at)) continue
      if (reader.pendingCount()) limited = true
      if (alert && alert.until > at) continue
      alert = undefined
      const overlap = !run.readOnly && change.overlap
      const span = at - entries[0].at
      const failures = fact.result === 'failed' && span >= 10 * minute && !issued.has('failures')
        ? Math.max(0, ...group(entries, true).map(g => g.count)) : 0
      const groups = !run.readOnly && fact.operation === 'read' && span >= 10 * minute &&
        entries.length >= 15 && !issued.has('reads') ? group(entries, false) : []
      const reason = overlap ? 'plan' : failures >= 3 ? 'failures'
        : groups.length >= 5 && groups.reduce((n, g) => n + g.count, 0) >= entries.length / 2 ? 'reads' : null
      if (!reason || issued.has(reason)) continue
      issued.add(reason)
      alert = { review: reason, reviewId: digest(String(event.seq)), until: at + 2 * minute,
        repeated: groups.length, matchingFailures: failures, overlap: overlap || undefined }
    }
  }
  function review() {
    if (!active() || !alert || ignored || alert.until <= clock()) return
    // A subsequent command cannot undo a completed plan comparison. Keep the
    // notice stable through tool bursts until progress, waiting or expiry.
    if (alert.review !== 'plan' && reader?.executing()) return
    return { ...alert, turn }
  }
  function snapshot(): ExecutionObservation | null {
    if (!turn || run.status !== 'running' || stage !== run.stageIndex || attempt !== run.attempts[stage]?.at(-1)?.number) return null
    if (!active()) reset()
    const now = clock()
    prune(now)
    const current = review()
    const recent = entries.at(-1)
    const minutes = recent ? Math.floor((recent.at - entries[0].at) / minute) : 0
    const reads = entries.filter(e => e.read).length
    return { stage, attempt, turn, enabled, limited, operations: entries.length, reads, minutes,
      edits: entries.filter(e => e.edit).length, failures: entries.filter(e => e.failed).length,
      repeated: current?.repeated ?? 0, matchingFailures: current?.matchingFailures ?? 0,
      review: current?.review ?? null, reviewId: current?.reviewId, overlap: current?.overlap }
  }
  return {
    record(event: RunEvent, committed = true) {
      try { accept(event, committed) } catch { reset(true) }
      publish()
    },
    dispose() {
      clearTimeout(expiry)
      reset()
      if (published) notify?.()
      published = undefined
    },
    snapshot,
    review,
    dismiss(id: string) {
      if (alert?.reviewId !== id) return false
      ignored = true
      publish()
      return true
    },
    setEnabled(value: boolean) {
      if (enabled !== value) { reset(); ignored = false; issued.clear() }
      enabled = value
      publish()
    },
  }
}
