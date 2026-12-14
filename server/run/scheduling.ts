import { createHash } from 'node:crypto'
import type { Attempt, ParallelCheck, Run } from '../../shared/contracts.ts'
import { guaranteesReadOnly } from '../../shared/read-only.ts'
import { withinDirectory } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { compatibleSession } from './continuation-context.ts'

export type Execution = { run: Run; executionId: string; sessionKey?: string }

function overlaps(a: Run, b: Run) {
  const left = a.project.directory
  const right = b.project.directory
  return withinDirectory(left, right) || withinDirectory(right, left)
}

export function scheduling(store: Store, run: Run, active: Iterable<Execution>) {
  // Reserve a resumed session before its subprocess reports the session ID.
  const continuation = run.continuation
  const parent = continuation && run.stageIndex === 0 && !run.templateName &&
    continuation.mode !== 'handoff' && continuation.mode !== 'fork' ? store.getRun(continuation.parentId) : undefined
  const source = parent && compatibleSession(parent, run.project.directory, run.stages[0])
  const sessionKey = source && JSON.stringify([source.engine.provider, source.attempt.sessionId])
  const conflicts: Execution[] = []
  for (const other of active) {
    if (sessionKey && (other.sessionKey === sessionKey || other.run.id === parent?.id)) {
      return { sessionKey, sessionBusy: true, conflicts }
    }
    if (!run.readOnly && !other.run.readOnly && overlaps(run, other.run)) conflicts.push(other)
  }
  return { sessionKey, sessionBusy: false, conflicts }
}

export function parallelCheck(run: Run, conflicts: Execution[]): ParallelCheck {
  const snapshot = [run.id, run.revision, conflicts.map(item => [item.executionId, item.run.title])]
  return {
    confirmation: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),
    conflicts: conflicts.map(({ run: { id, title, status } }) => ({ id, title, status })),
  }
}

// A reader without a sandbox never locks the directory, but can affect a workspace diff.
export function mayWrite(run: Run) {
  const engine = run.stages[run.stageIndex]?.engine
  return !run.readOnly || !engine || !guaranteesReadOnly(engine)
}

function recordOverlap(attempt: Attempt, id: string) {
  const ids = attempt.parallelRunIds ??= []
  if (ids.includes(id)) return false
  ids.push(id)
  return true
}

export function trackOverlap(run: Run, attempt: Attempt, active: Iterable<Execution>) {
  const updated: Run[] = []
  if (!mayWrite(run)) return updated
  for (const { run: other } of active) {
    if (other.id === run.id || !mayWrite(other) || !overlaps(run, other)) continue
    const current = other.attempts[other.stageIndex]?.at(-1)
    if (current?.status !== 'running') continue
    recordOverlap(attempt, other.id)
    if (recordOverlap(current, run.id)) updated.push(other)
  }
  return updated
}
