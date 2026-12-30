import type { TaskNotification } from '../../shared/task-notifications.ts'
import { errorMessage } from '../errors.ts'
import type { CollaborationOwner } from './owner.ts'

export type CollaborationNoticeMode = 'production' | 'silent' | 'record' | 'real'

export type CollaborationNoticesOptions = {
  deliver: (notice: TaskNotification) => Promise<void> | void
  mode: () => CollaborationNoticeMode
  language: () => string
  /** Serializes desktop deliveries with task notifications. Defaults to running immediately. */
  queue?: (task: () => Promise<void>) => Promise<void>
  environment?: () => NodeJS.ProcessEnv
  /** Additional attempts after the first failure. Defaults to 2. */
  maxRetries?: number
  /** Delay before retry attempt `attempt + 1`. Defaults to 250ms then 1000ms. */
  retryDelayMs?: (attempt: number) => number
  onError?: (error: unknown) => void
  now?: () => number
  seenLimit?: number
}

export type CollaborationNoticeKey = {
  iterationId: string
  requestId: string
  version: number
  phase: string
  key: string
}

export function collaborationNoticeKey(requestId: string, phase: string, version: number) {
  return `notice:${requestId}:${phase}:${version}`
}

export function collaborationNoticeLabel(phase: string, english: boolean) {
  if (phase === 'completed') return english ? 'Verification passed' : '协作请求已完成'
  if (phase === 'needs_followup') return english ? 'Follow-up needed' : '协作请求待跟进'
  return english ? 'Collaboration request' : '协作请求待处理'
}

function defaultRetryDelay(attempt: number) {
  return attempt === 0 ? 250 : 1000
}

/**
 * Commit-after notification bridge for collaboration requests. Incoming pending callbacks are
 * treated as already-committed events: they only trigger workspace attention and desktop
 * delivery, never business writes. Duplicate, late or stale callbacks are ignored, and a failed
 * desktop delivery never marks the notice as sent so a later callback or the bounded in-memory
 * retry can compensate.
 */
export class CollaborationNotices {
  private readonly options: CollaborationNoticesOptions
  private active?: { owner: CollaborationOwner; token: symbol }
  private readonly delivered = new Set<string>()
  private readonly seenByOwner = new WeakMap<CollaborationOwner, Set<string>>()
  private readonly timers = new Set<NodeJS.Timeout>()
  private disposed = false

  constructor(options: CollaborationNoticesOptions) {
    this.options = options
  }

  attach(owner: CollaborationOwner) {
    if (this.disposed) throw new Error('协作通知桥已释放')
    this.detach()
    const token = Symbol('collaboration-notices')
    this.active = { owner, token }
    owner.setPendingHandler((iterationId, requestId, version, phase = 'pending') => {
      this.handle(owner, token, iterationId, requestId, version, phase)
    })
  }

  detach(owner?: CollaborationOwner) {
    const active = this.active
    if (!active) return
    if (owner && active.owner !== owner) return
    this.active = undefined
    this.delivered.clear()
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    try { active.owner.setPendingHandler(undefined) } catch { /* release continues */ }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    const owner = this.active?.owner
    this.detach()
    if (owner) this.seenByOwner.delete(owner)
  }

  /** Test/observability helper: number of keys currently awaiting delivery or retry. */
  get pendingDeliveries() { return this.delivered.size }

  private current(owner: CollaborationOwner, token: symbol) {
    return !this.disposed && this.active?.owner === owner && this.active.token === token
  }

  private report(error: unknown) {
    if (this.options.onError) this.options.onError(error)
    else console.error(`协作通知失败 · ${errorMessage(error)}`)
  }

  private remember(owner: CollaborationOwner, key: string) {
    let seen = this.seenByOwner.get(owner)
    if (!seen) { seen = new Set(); this.seenByOwner.set(owner, seen) }
    seen.add(key)
    const limit = this.options.seenLimit ?? 2000
    while (seen.size > limit) {
      const oldest = seen.values().next().value
      if (oldest === undefined) break
      seen.delete(oldest)
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const queue = this.options.queue ?? (run => run())
    try { return Promise.resolve(queue(task)) }
    catch (error) { return Promise.reject(error) }
  }

  private handle(owner: CollaborationOwner, token: symbol, iterationId: string, requestId: string, version: number, phase: string) {
    try {
      if (!this.current(owner, token)) return
      const key = collaborationNoticeKey(requestId, phase, version)
      if (owner.noticeSent(key)) return
      // Stale/out-of-order events must not refresh attention or notify for an old version.
      if (!owner.noticeCurrent(requestId, phase, version)) return
      let seen = this.seenByOwner.get(owner)
      if (!seen) { seen = new Set(); this.seenByOwner.set(owner, seen) }
      if (!seen.has(key)) {
        this.remember(owner, key)
        owner.service.store.changes.notify('attention')
      }
      if (this.delivered.has(key)) return
      if (this.options.mode() === 'silent') return
      if ((this.options.environment?.() ?? process.env).OCTODAY_DISABLE_COLLAB_NOTICES === '1') return
      const iteration = owner.service.store.getConfig('iterations', iterationId)
      if (!iteration) return
      const english = this.options.language() === 'en'
      this.delivered.add(key)
      this.startDelivery({ owner, token, key, iterationId, iterationName: iteration.name, projectId: iteration.projectId, requestId, version, phase, english })
    } catch (error) {
      this.report(error)
    }
  }

  private startDelivery(context: {
    owner: CollaborationOwner; token: symbol; key: string; iterationId: string; iterationName: string
    projectId: string; requestId: string; version: number; phase: string; english: boolean
  }) {
    const { owner, token, key } = context
    const maxRetries = this.options.maxRetries ?? 2
    const retryDelay = this.options.retryDelayMs ?? defaultRetryDelay
    const now = this.options.now ?? (() => Date.now())
    const attempt = (retry: number) => {
      const task = async () => {
        if (!this.current(owner, token)) return
        if (!owner.noticeCurrent(context.requestId, context.phase, context.version)) {
          this.delivered.delete(key)
          return
        }
        const notice: TaskNotification = {
          id: now(), at: new Date(now()).toISOString(), kind: 'action', runId: '',
          label: collaborationNoticeLabel(context.phase, context.english),
          title: context.iterationName,
          collaboration: { iterationId: context.iterationId, projectId: context.projectId, requestId: context.requestId },
        }
        await this.options.deliver(notice)
        if (!this.current(owner, token)) return
        try { owner.recordNotice(key) } catch (error) { this.report(error) }
        this.delivered.delete(key)
      }
      void this.enqueue(task).then(() => undefined, error => {
        if (!this.current(owner, token)) return
        this.report(error)
        if (retry < maxRetries) {
          const timer = setTimeout(() => {
            this.timers.delete(timer)
            if (!this.current(owner, token)) return
            if (owner.noticeSent(key)) { this.delivered.delete(key); return }
            attempt(retry + 1)
          }, retryDelay(retry))
          this.timers.add(timer)
        } else {
          // Keep the key retryable by a later committed event; no sent marker was persisted.
          this.delivered.delete(key)
        }
      })
    }
    attempt(0)
  }
}
