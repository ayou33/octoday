import { writableRequest } from './request-access.ts'
import { migrationLock } from './migration.ts'
import { cleanBatch } from './storage.ts'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { collaborationDefaults, collaborationRequestStatuses, collaborationRequestTypes, validateCollaborationLinks } from './collaboration.ts'
import type {
  CollaborationAttachmentInput, CollaborationDefaults, CollaborationGuestView, CollaborationInviteKind,
  CollaborationIterationPublic, CollaborationRequestInput, CollaborationRequestStatus, CollaborationRequestType,
  CollaborationRequestView, CollaborationRequestVersionView, CollaborationSessionMode,
} from './collaboration.ts'
import type { Store } from '../storage/index.ts'
import type { Iteration, Project } from '../../shared/contracts.ts'
import { CollaborationImageQueue, CollaborationImageError } from './images.ts'
import type { ImageQueueOptions } from './images.ts'
import { ensureCollaborationSchema, getMeta, setMeta } from './schema.ts'

export class CollaborationError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status: number, message: string) {
    super(message)
    this.code = code
    this.status = status
  }
}

const notFound = () => new CollaborationError('not_found', 404, '不可访问')
const nameRequired = () => new CollaborationError('name_required', 400, '请输入称呼')

export type CollaborationGuest = { id: string; name: string; note: string; disabledAt: number | null; deletedAt: number | null; lastIp: string; lastSeenAt: number; createdAt: number }
export type CollaborationSession = {
  id: string; guestId: string; mode: CollaborationSessionMode; createdAt: number; lastSeenAt: number
  idleExpiresAt: number; absoluteExpiresAt: number; revokedAt: number | null; ip: string
}
export type CollaborationInvite = {
  id: string; kind: CollaborationInviteKind; iterationId: string; projectId: string; guestId: string | null
  createdAt: number; expiresAt: number; redeemedAt: number | null; revokedAt: number | null
}
export type CollaborationAttachment = {
  id: string; guestId: string; state: 'reserved' | 'temp' | 'committed'; mimeType: string; width: number; height: number
  bytes: number; reservedBytes: number; sha256: string; createdAt: number; expiresAt: number | null
}

export type CollaborationServiceOptions = {
  now?: () => number
  defaults?: Partial<CollaborationDefaults>
  images?: CollaborationImageQueue
  imageOptions?: ImageQueueOptions
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function parseJson<T>(value: unknown, fallback: T): T {
  try { return JSON.parse(String(value)) as T } catch { return fallback }
}

function chunks<T>(items: readonly T[], size = 200): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}

function guestFromRow(row: Record<string, unknown>): CollaborationGuest {
  return {
    id: String(row.id), name: String(row.name), note: String(row.note ?? ''),
    disabledAt: row.disabled_at == null ? null : Number(row.disabled_at),
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
    lastIp: String(row.last_ip ?? ''), lastSeenAt: Number(row.last_seen_at), createdAt: Number(row.created_at),
  }
}

function sessionFromRow(row: Record<string, unknown>): CollaborationSession {
  return {
    id: String(row.id), guestId: String(row.guest_id), mode: row.mode as CollaborationSessionMode,
    createdAt: Number(row.created_at), lastSeenAt: Number(row.last_seen_at), idleExpiresAt: Number(row.idle_expires_at),
    absoluteExpiresAt: Number(row.absolute_expires_at), revokedAt: row.revoked_at == null ? null : Number(row.revoked_at),
    ip: String(row.ip ?? ''),
  }
}

function inviteFromRow(row: Record<string, unknown>): CollaborationInvite {
  return {
    id: String(row.id), kind: row.kind as CollaborationInviteKind, iterationId: String(row.iteration_id),
    projectId: String(row.project_id), guestId: row.guest_id == null ? null : String(row.guest_id),
    createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
    redeemedAt: row.redeemed_at == null ? null : Number(row.redeemed_at), revokedAt: row.revoked_at == null ? null : Number(row.revoked_at),
  }
}

function attachmentFromRow(row: Record<string, unknown>): CollaborationAttachment {
  return {
    id: String(row.id), guestId: String(row.guest_id), state: row.state as CollaborationAttachment['state'],
    mimeType: String(row.mime ?? ''), width: Number(row.width), height: Number(row.height),
    bytes: Number(row.bytes), reservedBytes: Number(row.reserved_bytes), sha256: String(row.sha256 ?? ''),
    createdAt: Number(row.created_at), expiresAt: row.expires_at == null ? null : Number(row.expires_at),
  }
}

export class CollaborationService {
  readonly store: Store
  readonly db: DatabaseSync
  readonly defaults: CollaborationDefaults
  readonly images: CollaborationImageQueue
  private readonly clock: () => number

  constructor(store: Store, options: CollaborationServiceOptions = {}) {
    this.store = store
    this.db = store.db
    this.clock = options.now ?? Date.now
    this.defaults = { ...collaborationDefaults, ...options.defaults }
    this.images = options.images ?? new CollaborationImageQueue({ ...options.imageOptions })
    ensureCollaborationSchema(this.db)
    for (const key of ['guestQuotaBytes','globalQuotaBytes','requestRetentionMs'] as const) {
      const stored=Number(getMeta(this.db,key))
      if(Number.isSafeInteger(stored) && stored>0)this.defaults[key]=stored
    }
    this.db.prepare("UPDATE collab_sessions SET revoked_at = ? WHERE mode = 'temporary' AND revoked_at IS NULL").run(this.now())
  }

  now() { return this.clock() }

  private transaction<T>(fn: () => T): T { return this.store.transaction(fn) }

  private audit(action: string, detail: unknown, guestId?: string) {
    this.db.prepare('INSERT INTO collab_audit (guest_id, action, detail_json, created_at) VALUES (?, ?, ?, ?)')
      .run(guestId ?? null, action, JSON.stringify(detail), this.now())
  }

  private guestRow(id: string) {
    const row = this.db.prepare('SELECT * FROM collab_guests WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? guestFromRow(row) : undefined
  }

  private guestAndProject(iterationId: string, projectId?: string) {
    const iteration = this.store.getConfig('iterations', iterationId)
    if (!iteration) return undefined
    if (projectId && iteration.projectId !== projectId) return undefined
    const project = this.store.getConfig('projects', iteration.projectId)
    if (!project || project.archivedAt || iteration.archivedAt) return undefined
    return { iteration, project }
  }

  private publicIteration(iterationId: string): CollaborationIterationPublic | undefined {
    const target = this.guestAndProject(iterationId)
    if (!target) return undefined
    return { id: target.iteration.id, name: getMeta(this.db, 'public.name:'+iterationId) || 'Iteration', description: getMeta(this.db, 'public.description:'+iterationId) ?? '' }
  }

  isIterationOpen(iterationId: string) {
    return getMeta(this.db, `iteration.open:${iterationId}`) === '1'
  }

  openIteration(iterationId: string, name = 'Iteration', description = '') {
    if (!this.guestAndProject(iterationId)) throw new CollaborationError('iteration_unavailable', 404, '迭代不可用')
    setMeta(this.db, `iteration.open:${iterationId}`, '1')
    setMeta(this.db, 'public.name:'+iterationId, name)
    setMeta(this.db, 'public.description:'+iterationId, description)
    this.audit('iteration_open', { iterationId })
  }

  private closeIterationIfActive(iterationId: string, now = this.now()) {
    const open = this.isIterationOpen(iterationId)
    const invite = this.db.prepare(`SELECT 1 FROM collab_invites WHERE iteration_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL LIMIT 1`).get(iterationId)
    if (!open && !invite) return false
    setMeta(this.db, `iteration.open:${iterationId}`, '0')
    this.db.prepare(`UPDATE collab_invites SET revoked_at = ? WHERE iteration_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL`).run(now, iterationId)
    this.audit('iteration_close', { iterationId })
    return true
  }

  closeIteration(iterationId: string) {
    this.closeIterationIfActive(iterationId)
  }

  /** Runs inside the Store transaction that archives or deletes an iteration. */
  closeIterationScope(iterationId: string, deleted: boolean, now = this.now()) {
    this.closeIterationIfActive(iterationId, now)
    if (!deleted) return
    const rows = this.db.prepare('SELECT id FROM collab_requests WHERE iteration_id = ?').all(iterationId) as Record<string, unknown>[]
    for (const row of rows) this.startRequestRetention(String(row.id), now)
  }

  /** Runs inside the Store transaction that archives or deletes a project. */
  closeProjectScope(projectId: string, iterationIds: readonly string[], deleted: boolean, now = this.now()) {
    for (const iterationId of iterationIds) this.closeIterationIfActive(iterationId, now)
    if (deleted) this.markProjectDeletedRetention(projectId, now)
  }

  private openIterationFor(iterationId: string) {
    if (!this.isIterationOpen(iterationId)) return undefined
    return this.guestAndProject(iterationId)
  }

  createInvitation(input: { iterationId: string; kind?: CollaborationInviteKind; guestId?: string; now?: number }) {
    const now = input.now ?? this.now()
    const kind = input.kind ?? 'invite'
    if (!this.openIterationFor(input.iterationId)) throw new CollaborationError('iteration_unavailable', 409, '迭代未开放或不可用')
    if (kind === 'recovery') {
      if (!input.guestId) throw new CollaborationError('guest_required', 400, '缺少协作者身份')
      const guest = this.guestRow(input.guestId)
      if (!guest || guest.deletedAt) throw new CollaborationError('guest_missing', 404, '协作者不存在或已删除')
      if (guest.disabledAt) throw new CollaborationError('guest_disabled', 409, '协作者已停用')
      const auth = this.db.prepare('SELECT 1 FROM collab_authorizations WHERE guest_id = ? AND iteration_id = ? AND revoked_at IS NULL')
        .get(input.guestId, input.iterationId)
      if (!auth) throw new CollaborationError('authorization_missing', 409, '该身份未被授权访问此迭代')
      this.db.prepare(`UPDATE collab_invites SET revoked_at = ? WHERE guest_id = ? AND kind = 'recovery' AND redeemed_at IS NULL AND revoked_at IS NULL`)
        .run(now, input.guestId)
    }
    const token = randomBytes(32).toString('base64url')
    const id = randomUUID()
    const target = this.openIterationFor(input.iterationId)!
    const ttl = kind === 'recovery' ? this.defaults.recoveryInviteTtlMs : this.defaults.inviteTtlMs
    const expiresAt = now + ttl
    this.transaction(() => {
      this.db.prepare(`INSERT INTO collab_invites (id, token_hash, kind, iteration_id, project_id, guest_id, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, tokenHash(token), kind, input.iterationId, target.project.id, input.guestId ?? null, now, expiresAt)
      this.audit(kind === 'recovery' ? 'recovery_invite_created' : 'invite_created', { inviteId: id, iterationId: input.iterationId, guestId: input.guestId ?? null }, input.guestId)
    })
    return { id, token, kind, iterationId: input.iterationId, projectId: target.project.id, expiresAt, urlPath: `/invite/${token}` }
  }

  private validInvite(token: string, now: number) {
    const row = this.db.prepare('SELECT * FROM collab_invites WHERE token_hash = ?').get(tokenHash(token)) as Record<string, unknown> | undefined
    if (!row) return undefined
    const invite = inviteFromRow(row)
    if (invite.revokedAt !== null || invite.redeemedAt !== null || invite.expiresAt <= now) return undefined
    const target = this.openIterationFor(invite.iterationId)
    if (!target) return undefined
    if (invite.kind === 'recovery') {
      if (!invite.guestId) return undefined
      const guest = this.guestRow(invite.guestId)
      if (!guest || guest.disabledAt || guest.deletedAt) return undefined
      const auth = this.db.prepare('SELECT 1 FROM collab_authorizations WHERE guest_id = ? AND iteration_id = ? AND revoked_at IS NULL')
        .get(invite.guestId, invite.iterationId)
      if (!auth) return undefined
    }
    return { ...invite, project: target.project, iteration: target.iteration }
  }

  authenticate(token: string | undefined, now = this.now()) {
    if (!token) return undefined
    const row = this.db.prepare('SELECT * FROM collab_sessions WHERE token_hash = ?').get(tokenHash(token)) as Record<string, unknown> | undefined
    if (!row) return undefined
    const session = sessionFromRow(row)
    if (session.revokedAt !== null || session.idleExpiresAt <= now || session.absoluteExpiresAt <= now) return undefined
    const guest = this.guestRow(session.guestId)
    if (!guest || guest.disabledAt || guest.deletedAt) return undefined
    const idleExpiresAt = session.mode === 'persistent'
      ? Math.min(now + this.defaults.persistentIdleMs, session.absoluteExpiresAt)
      : Math.min(now + this.defaults.temporaryIdleMs, session.absoluteExpiresAt)
    this.db.prepare('UPDATE collab_sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?').run(now, idleExpiresAt, session.id)
    this.db.prepare('UPDATE collab_guests SET last_seen_at = ? WHERE id = ?').run(now, guest.id)
    return { guest, session: { ...session, lastSeenAt: now, idleExpiresAt } }
  }

  previewInvitation(token: string, options: { currentToken?: string; now?: number } = {}) {
    const now = options.now ?? this.now()
    const invite = this.validInvite(token, now)
    if (!invite) throw notFound()
    const current = this.authenticate(options.currentToken, now)
    return {
      kind: invite.kind,
      iteration: this.publicIteration(invite.iteration.id)!,
      expiresAt: invite.expiresAt,
      currentGuest: invite.kind === 'invite' && current ? { id: current.guest.id, name: current.guest.name } : undefined,
      hasCurrentSession: !!current,
    }
  }

  private createSessionRow(guestId: string, mode: CollaborationSessionMode, ip: string, now: number) {
    const token = randomBytes(32).toString('base64url')
    const id = randomUUID()
    const idle = mode === 'persistent' ? this.defaults.persistentIdleMs : this.defaults.temporaryIdleMs
    const idleExpiresAt = now + idle
    const absoluteExpiresAt = mode === 'persistent' ? now + this.defaults.persistentAbsoluteMs : Number.MAX_SAFE_INTEGER
    this.db.prepare(`INSERT INTO collab_sessions (id, token_hash, guest_id, mode, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, tokenHash(token), guestId, mode, now, now, idleExpiresAt, absoluteExpiresAt, ip)
    return { id, token, mode, idleExpiresAt, absoluteExpiresAt }
  }

  redeemInvitation(token: string, input: {
    name?: string; action?: 'continue' | 'new'; temporary?: boolean; currentToken?: string; ip?: string; now?: number
  } = {}) {
    const now = input.now ?? this.now()
    const ip = input.ip ?? ''
    const lookup = this.validInvite(token, now)
    if (!lookup) throw notFound()
    const current = this.authenticate(input.currentToken, now)
    const mode: CollaborationSessionMode = input.temporary ? 'temporary' : 'persistent'
    if (lookup.kind === 'recovery') {
      if (current && current.guest.id !== lookup.guestId) throw new CollaborationError('cannot_merge_identity', 409, '请先退出当前身份再兑换恢复邀请')
      return this.transaction(() => {
        const claimed = this.db.prepare('UPDATE collab_invites SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL AND revoked_at IS NULL').run(now, lookup.id)
        if (Number(claimed.changes) !== 1) throw notFound()
        this.db.prepare('UPDATE collab_sessions SET revoked_at = ? WHERE guest_id = ? AND revoked_at IS NULL').run(now, lookup.guestId!)
        const guest = this.guestRow(lookup.guestId!)!
        this.db.prepare('UPDATE collab_guests SET last_ip = ?, last_seen_at = ? WHERE id = ?').run(ip, now, guest.id)
        const session = this.createSessionRow(guest.id, mode, ip, now)
        this.audit('recovery_redeemed', { inviteId: lookup.id, iterationId: lookup.iterationId, sessionId: session.id }, guest.id)
        return { guest, iterationId: lookup.iterationId, session, sessionToken: session.token }
      })
    }
    let guest: CollaborationGuest | undefined
    let revokeCurrentSessionId: string | undefined
    if (current) {
      if (!input.action) {
        throw new CollaborationError('identity_confirmation_required', 409, '请确认是否继续使用当前身份')
      }
      if (input.action === 'continue') guest = current.guest
      else if (input.action === 'new') revokeCurrentSessionId = current.session.id
      else throw new CollaborationError('action_invalid', 400, '身份选择无效')
    }
    if (!guest) {
      const name = input.name?.trim()
      if (!name) throw nameRequired()
      if (name.length > 150) throw new CollaborationError('name_invalid', 400, '称呼过长')
    }
    return this.transaction(() => {
      const claimed = this.db.prepare('UPDATE collab_invites SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL AND revoked_at IS NULL').run(now, lookup.id)
      if (Number(claimed.changes) !== 1) throw notFound()
      if (revokeCurrentSessionId) this.db.prepare('UPDATE collab_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, revokeCurrentSessionId)
      let targetGuest = guest
      if (!targetGuest) {
        const id = randomUUID()
        const name = input.name!.trim()
        this.db.prepare('INSERT INTO collab_guests (id, name, note, created_at, last_ip, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, name, '', now, ip, now)
        targetGuest = { id, name, note: '', disabledAt: null, deletedAt: null, lastIp: ip, lastSeenAt: now, createdAt: now }
      }
      const existing = this.db.prepare('SELECT revoked_at FROM collab_authorizations WHERE guest_id = ? AND iteration_id = ?')
        .get(targetGuest.id, lookup.iterationId) as Record<string, unknown> | undefined
      if (existing && existing.revoked_at != null) throw new CollaborationError('authorization_revoked', 409, '该迭代授权已撤销')
      if (!existing) {
        this.db.prepare('INSERT INTO collab_authorizations (guest_id, iteration_id, project_id, created_at) VALUES (?, ?, ?, ?)')
          .run(targetGuest.id, lookup.iterationId, lookup.projectId, now)
      }
      this.db.prepare('UPDATE collab_guests SET last_ip = ?, last_seen_at = ? WHERE id = ?').run(ip, now, targetGuest.id)
      const session = this.createSessionRow(targetGuest.id, mode, ip, now)
      this.audit('invite_redeemed', { inviteId: lookup.id, iterationId: lookup.iterationId, sessionId: session.id, action: input.action ?? 'new' }, targetGuest.id)
      return { guest: targetGuest, iterationId: lookup.iterationId, session, sessionToken: session.token }
    })
  }

  logout(token: string | undefined, now = this.now()) {
    if (!token) return false
    const result = this.db.prepare('UPDATE collab_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(now, tokenHash(token))
    return Number(result.changes) > 0
  }

  disableGuest(guestId: string, now = this.now()) {
    this.transaction(() => {
      this.db.prepare('UPDATE collab_guests SET disabled_at = COALESCE(disabled_at, ?) WHERE id = ?').run(now, guestId)
      this.db.prepare('UPDATE collab_sessions SET revoked_at = ? WHERE guest_id = ? AND revoked_at IS NULL').run(now, guestId)
      this.db.prepare(`UPDATE collab_invites SET revoked_at = ? WHERE guest_id = ? AND kind = 'recovery' AND redeemed_at IS NULL AND revoked_at IS NULL`).run(now, guestId)
      this.audit('guest_disabled', { guestId }, guestId)
    })
  }

  enableGuest(guestId: string) {
    const result = this.db.prepare('UPDATE collab_guests SET disabled_at = NULL WHERE id = ? AND deleted_at IS NULL').run(guestId)
    if (!Number(result.changes)) throw new CollaborationError('guest_missing', 404, '协作者不存在或已删除')
  }

  /** Removes guests without submissions; otherwise anonymizes a disabled guest and keeps requests for traceability. */
  deleteGuest(guestId: string, now = this.now()): 'removed' | 'anonymized' {
    return this.transaction(() => {
      const guest = this.guestRow(guestId)
      if (!guest || guest.deletedAt) throw new CollaborationError('guest_missing', 404, '协作者不存在或已删除')
      const content = this.db.prepare(`SELECT (SELECT COUNT(*) FROM collab_requests WHERE guest_id = ?)
        + (SELECT COUNT(*) FROM collab_attachments WHERE guest_id = ?) AS count`).get(guestId, guestId) as Record<string, unknown>
      if (!Number(content.count)) {
        for (const table of ['collab_sessions', 'collab_invites', 'collab_authorizations'])
          this.db.prepare(`DELETE FROM ${table} WHERE guest_id = ?`).run(guestId)
        this.db.prepare('DELETE FROM collab_guests WHERE id = ?').run(guestId)
        this.audit('guest_removed', {}, guestId)
        return 'removed'
      }
      if (!guest.disabledAt) throw new CollaborationError('guest_active', 409, '请先停用该协作者，再删除身份信息。')
      this.db.prepare("UPDATE collab_guests SET name = '', note = '', last_ip = '', deleted_at = ? WHERE id = ?").run(now, guestId)
      this.db.prepare("UPDATE collab_sessions SET ip = '', revoked_at = COALESCE(revoked_at, ?) WHERE guest_id = ?").run(now, guestId)
      this.db.prepare('UPDATE collab_invites SET revoked_at = ? WHERE guest_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL').run(now, guestId)
      this.db.prepare('UPDATE collab_authorizations SET revoked_at = COALESCE(revoked_at, ?) WHERE guest_id = ?').run(now, guestId)
      this.audit('guest_anonymized', {}, guestId)
      return 'anonymized'
    })
  }

  revokeIterationAuthorization(guestId: string, iterationId: string, now = this.now()) {
    this.db.prepare('UPDATE collab_authorizations SET revoked_at = ? WHERE guest_id = ? AND iteration_id = ? AND revoked_at IS NULL').run(now, guestId, iterationId)
    this.audit('authorization_revoked', { guestId, iterationId }, guestId)
  }

  revokeSession(sessionId: string, now = this.now()) {
    this.db.prepare('UPDATE collab_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, sessionId)
  }

  listGuests(iterationId?: string): CollaborationGuestView[] {
    const rows = this.db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM collab_requests r WHERE r.guest_id = g.id) AS request_count,
      (SELECT COUNT(*) FROM collab_attachments a WHERE a.guest_id = g.id) AS attachment_count
      FROM collab_guests g WHERE g.deleted_at IS NULL
      ${iterationId ? 'AND EXISTS (SELECT 1 FROM collab_authorizations a WHERE a.guest_id = g.id AND a.iteration_id = ? AND a.revoked_at IS NULL)' : ''}
      ORDER BY g.created_at, g.id`).all(...(iterationId ? [iterationId] : [])) as Record<string, unknown>[]
    const authorizations = new Map<string, string[]>()
    for (const group of chunks(rows.map(row => String(row.id)))) {
      if (!group.length) continue
      const items = this.db.prepare(`SELECT guest_id, iteration_id FROM collab_authorizations
        WHERE revoked_at IS NULL AND guest_id IN (${group.map(() => '?').join(',')})
        ORDER BY created_at, iteration_id`).all(...group) as Record<string, unknown>[]
      for (const item of items) {
        const guestId = String(item.guest_id)
        const list = authorizations.get(guestId) ?? []
        list.push(String(item.iteration_id))
        authorizations.set(guestId, list)
      }
    }
    return rows.map(row => ({
      id: String(row.id), name: String(row.name), note: String(row.note ?? ''), disabled: row.disabled_at != null,
      lastIp: String(row.last_ip ?? ''), lastSeenAt: Number(row.last_seen_at), createdAt: Number(row.created_at),
      iterations: authorizations.get(String(row.id)) ?? [], requestCount: Number(row.request_count ?? 0),
      attachmentCount: Number(row.attachment_count ?? 0),
    }))
  }

  requireAccess(token: string | undefined, iterationId: string, now?: number): { guest: CollaborationGuest; session: CollaborationSession; iteration: Iteration; project: Project }
  requireAccess(token: string | undefined, iterationId?: undefined, now?: number): { guest: CollaborationGuest; session: CollaborationSession }
  requireAccess(token: string | undefined, iterationId?: string, now = this.now()) {
    const auth = this.authenticate(token, now)
    if (!auth) throw notFound()
    if (!iterationId) return auth as { guest: CollaborationGuest; session: CollaborationSession }
    const authorization = this.db.prepare('SELECT 1 FROM collab_authorizations WHERE guest_id = ? AND iteration_id = ? AND revoked_at IS NULL')
      .get(auth.guest.id, iterationId)
    const target = this.openIterationFor(iterationId)
    if (!authorization || !target) throw notFound()
    return { ...auth, iteration: target.iteration, project: target.project } as { guest: CollaborationGuest; session: CollaborationSession; iteration: Iteration; project: Project }
  }

  authorizedIterations(token: string | undefined, now = this.now()) {
    const auth = this.requireAccess(token, undefined, now)
    const rows = this.db.prepare('SELECT iteration_id FROM collab_authorizations WHERE guest_id = ? AND revoked_at IS NULL ORDER BY created_at')
      .all(auth.guest.id) as Record<string, unknown>[]
    return rows.flatMap(row => {
      const iterationId = String(row.iteration_id)
      if (!this.isIterationOpen(iterationId)) return []
      const iteration = this.publicIteration(iterationId)
      return iteration ? [iteration] : []
    })
  }

  switchIteration(token: string | undefined, iterationId: string, now = this.now()) {
    const access = this.requireAccess(token, iterationId, now)
    return this.publicIteration(access.iteration.id)!
  }

  private validateRequestFields(input: CollaborationRequestInput, attachmentIds: readonly string[] = []) {
    const type = (input as CollaborationRequestInput & { type?: string }).type
    if (type !== undefined && !collaborationRequestTypes.includes(type as CollaborationRequestType)) throw new CollaborationError('request_type_invalid', 400, '请求类型无效')
    const title = input.title?.trim() ?? ''
    const description = input.description?.trim() ?? ''
    const expectedResult = input.expectedResult?.trim() ?? ''
    if (!title) throw new CollaborationError('title_required', 400, '请输入标题')
    if (title.length > this.defaults.titleMax) throw new CollaborationError('title_limit', 400, '标题超过长度限制')
    if (!description) throw new CollaborationError('description_required', 400, '请输入详细描述')
    if (description.length > this.defaults.descriptionMax) throw new CollaborationError('description_limit', 400, '详细描述超过长度限制')
    if (expectedResult.length > this.defaults.expectedResultMax) throw new CollaborationError('expected_result_limit', 400, '期望结果超过长度限制')
    let links: string[]
    try { links = validateCollaborationLinks(input.links, this.defaults) }
    catch { throw new CollaborationError('links_invalid', 400, '资料链接无效') }
    const uniqueAttachments = [...new Set(attachmentIds)]
    if (uniqueAttachments.length !== attachmentIds.length) throw new CollaborationError('attachment_duplicate', 400, '截图重复')
    if (uniqueAttachments.length > this.defaults.imageMaxCount) throw new CollaborationError('image_count_limit', 400, '截图数量超过上限')
    return { title, description, expectedResult, links, attachmentIds: uniqueAttachments }
  }

  private assertOwnedAttachments(guestId: string, attachmentIds: readonly string[], now: number) {
    for (const id of attachmentIds) {
      const row = this.db.prepare('SELECT * FROM collab_attachments WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!row) throw new CollaborationError('attachment_missing', 400, '附件不存在')
      const attachment = attachmentFromRow(row)
      if (row.owner_upload || attachment.guestId !== guestId) throw new CollaborationError('attachment_missing', 400, '附件不存在')
      if (attachment.state === 'reserved') throw new CollaborationError('attachment_processing', 409, '附件仍在处理中')
      if (attachment.expiresAt !== null && attachment.expiresAt <= now) throw new CollaborationError('attachment_expired', 400, '附件已过期')
    }
  }

  async uploadAttachment(token: string | undefined, iterationId: string, input: { data: string | Buffer; mimeType?: string }, now = this.now()) {
    const auth = this.requireAccess(token, iterationId, now)
    return this.prepareAttachment(auth.guest.id,input,now)
  }

  async prepareAttachment(guestId:string,input:{data:string|Buffer},now=this.now(),ownerUpload=false){
    let bytes: Buffer
    if (Buffer.isBuffer(input.data)) bytes = input.data
    else {
      try { bytes = Buffer.from(input.data, 'base64') } catch { throw new CollaborationError('image_format', 400, '图片内容无效') }
    }
    if (!bytes.length) throw new CollaborationError('image_format', 400, '图片内容无效')
    if (bytes.length > this.defaults.imageMaxBytes) throw new CollaborationError('image_limit', 400, '图片超过大小限制')
    const id = randomUUID()
    const reserved = bytes.length
    this.transaction(() => {
      const guestUsed = Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_bytes ELSE bytes END), 0) AS used FROM collab_attachments WHERE owner_upload=0 AND guest_id = ?`).get(guestId) as { used: number }).used)
      const globalUsed = Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_bytes ELSE bytes END), 0) AS used FROM collab_attachments`).get() as { used: number }).used)
      if (!ownerUpload && guestUsed + reserved > this.defaults.guestQuotaBytes || globalUsed + reserved > this.defaults.globalQuotaBytes) {
        throw new CollaborationError('quota_exceeded', 409, '协作附件配额不足，仍可提交纯文本')
      }
      this.db.prepare(`INSERT INTO collab_attachments (id, guest_id, owner_upload, state, reserved_bytes, created_at, expires_at) VALUES (?, ?, ?, 'reserved', ?, ?, ?)`)
        .run(id, guestId, Number(ownerUpload), reserved, now, now + this.defaults.tempAttachmentTtlMs)
    })
    return this.images.process(bytes).then(
      normalized => {
        let overQuota = false
        const settled = this.transaction(() => {
          const row = this.db.prepare('SELECT * FROM collab_attachments WHERE id = ?').get(id) as Record<string, unknown> | undefined
          if (!row) return undefined
          const guestUsed = Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_bytes ELSE bytes END), 0) AS used
            FROM collab_attachments WHERE owner_upload=0 AND guest_id = ? AND id <> ?`).get(guestId, id) as { used: number }).used)
          const globalUsed = Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_bytes ELSE bytes END), 0) AS used
            FROM collab_attachments WHERE id <> ?`).get(id) as { used: number }).used)
          if (!ownerUpload && guestUsed + normalized.bytes > this.defaults.guestQuotaBytes || globalUsed + normalized.bytes > this.defaults.globalQuotaBytes) {
            overQuota = true
            return undefined
          }
          const expiresAt = now + this.defaults.tempAttachmentTtlMs
          this.db.prepare(`UPDATE collab_attachments SET state = 'temp', mime = ?, width = ?, height = ?, bytes = ?, reserved_bytes = 0,
            sha256 = ?, data = ?, expires_at = ? WHERE id = ?`)
            .run(normalized.mimeType, normalized.width, normalized.height, normalized.bytes, normalized.sha256, normalized.data, expiresAt, id)
          this.audit('attachment_uploaded', { attachmentId: id, mime: normalized.mimeType, bytes: normalized.bytes }, guestId)
          return { id, mimeType: normalized.mimeType, width: normalized.width, height: normalized.height, bytes: normalized.bytes, expiresAt }
        })
        if (!settled && overQuota) {
          this.db.prepare('DELETE FROM collab_attachments WHERE id = ?').run(id)
          throw new CollaborationError('quota_exceeded', 409, '协作附件配额不足，仍可提交纯文本')
        }
        if (!settled) throw new CollaborationError('attachment_missing', 409, '附件预留已失效')
        return settled
      },
      error => {
        this.db.prepare('DELETE FROM collab_attachments WHERE id = ?').run(id)
        if (error instanceof CollaborationImageError) {
          const status = error.code === 'image_queue_full' || error.code === 'image_timeout' ? 429 : 400
          throw new CollaborationError(error.code, status, error.message)
        }
        throw error
      },
    )
  }

  discardAttachment(attachmentId: string, guestId: string) {
    this.db.prepare("DELETE FROM collab_attachments WHERE id = ? AND guest_id = ? AND state IN ('temp', 'reserved')").run(attachmentId, guestId)
  }

  private submissionDigest(fields:ReturnType<CollaborationService['validateRequestFields']>, type:string, previousId?:string){
    const images=fields.attachmentIds.map(id=>this.db.prepare('SELECT sha256 FROM collab_attachments WHERE id=?').get(id)?.sha256)
    return createHash('sha256').update(JSON.stringify({...fields,attachmentIds:images,type,previousId})).digest('hex')
  }

  submitRequest(token: string | undefined, iterationId: string, input: CollaborationRequestInput & { previousId?:string; clientRequestId?: string; type?: CollaborationRequestType; attachmentIds?: string[] }, now = this.now()) {
    const access = this.requireAccess(token, iterationId, now)
    if(migrationLock(this.store))throw new CollaborationError('configuration_changed',409,'请求暂不可写')
    const attachmentIds = input.attachmentIds ?? []
    const fields = this.validateRequestFields(input, attachmentIds)
    const type = input.type
    if (!type || !collaborationRequestTypes.includes(type)) throw new CollaborationError('request_type_invalid', 400, '请求类型无效')
    if(input.previousId&&!this.db.prepare(`SELECT 1 FROM collab_inbox WHERE id=? AND guest_id=? AND iteration_id=?
      AND phase IN ('completed','closed','withdrawn','rejected','collected')`).get(input.previousId,access.guest.id,iterationId))
      throw new CollaborationError('not_found',404,'不可访问')
    if (input.clientRequestId) {
      const existing = this.db.prepare('SELECT * FROM collab_requests WHERE guest_id = ? AND client_id = ? AND iteration_id = ?').get(access.guest.id, input.clientRequestId, iterationId)
      if (existing) {
        const initial=this.currentVersionRow(String(existing.id),1)!
        const retry={...fields,attachmentIds:input.attachmentIds??parseJson<string[]>(initial.attachment_ids_json,[])}
        if(getMeta(this.db,'submission:'+existing.id)!==this.submissionDigest(retry,type,input.previousId))
          throw new CollaborationError('version_conflict',409,'内容已变化，请核对已提交的请求')
        for (const key of attachmentIds) this.discardAttachment(key,access.guest.id)
        return this.requestView(String(existing.id))
      }
    }
    this.assertOwnedAttachments(access.guest.id, fields.attachmentIds, now)
    const id = randomUUID()
    const clientId = input.clientRequestId ?? id
    this.transaction(() => {
      setMeta(this.db,'submission:'+id,this.submissionDigest(fields,type,input.previousId))
      if(input.previousId)setMeta(this.db,'previous:'+id,input.previousId)
      this.db.prepare(`INSERT INTO collab_requests (id, client_id, guest_id, project_id, iteration_id, type, status, current_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?)`)
        .run(id, clientId, access.guest.id, access.project.id, iterationId, type, now, now)
      this.db.prepare(`INSERT INTO collab_request_versions (request_id, version, title, description, expected_result, links_json, attachment_ids_json, created_at)
        VALUES (?, 1, ?, ?, ?, ?, ?, ?)`)
        .run(id, fields.title, fields.description, fields.expectedResult, JSON.stringify(fields.links), JSON.stringify(fields.attachmentIds), now)
      for (const attachmentId of fields.attachmentIds) {
        this.db.prepare("UPDATE collab_attachments SET state = 'committed', expires_at = NULL WHERE id = ? AND guest_id = ?").run(attachmentId, access.guest.id)
      }
      this.audit('request_submitted', { requestId: id, iterationId, version: 1 }, access.guest.id)
    })
    return this.requestView(id)
  }

  private requestRow(requestId: string) {
    const row = this.db.prepare('SELECT * FROM collab_requests WHERE id = ?').get(requestId) as Record<string, unknown> | undefined
    return row
  }

  private currentVersionRow(requestId: string, version: number) {
    return this.db.prepare('SELECT * FROM collab_request_versions WHERE request_id = ? AND version = ?').get(requestId, version) as Record<string, unknown> | undefined
  }

  private requestView(requestId: string): CollaborationRequestView {
    const row = this.requestRow(requestId)!
    const version = this.currentVersionRow(requestId, Number(row.current_version))!
    return {
      previousId:getMeta(this.db,'previous:'+requestId),
      id: String(row.id), iterationId: String(row.iteration_id), type: row.type as CollaborationRequestType,
      cleaned: !!getMeta(this.db,'cleaned:'+requestId+':'+row.current_version), status: row.status as CollaborationRequestStatus, currentVersion: Number(row.current_version),
      title: String(version.title), description: String(version.description), expectedResult: String(version.expected_result ?? ''),
      links: parseJson<string[]>(version.links_json, []), attachmentIds: parseJson<string[]>(version.attachment_ids_json, []),
      externalNote: String(row.external_note ?? ''), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    }
  }

  requestVersions(requestId: string): CollaborationRequestVersionView[] {
    return this.requestVersionsMany([requestId]).get(requestId) ?? []
  }

  requestVersionsMany(requestIds: readonly string[]): Map<string, CollaborationRequestVersionView[]> {
    const result = new Map<string, CollaborationRequestVersionView[]>()
    for (const id of requestIds) result.set(id, [])
    for (const group of chunks(requestIds)) {
      if (!group.length) continue
      const rows = this.db.prepare(`SELECT v.*, (SELECT value FROM collab_meta WHERE key = 'cleaned:' || v.request_id || ':' || v.version) AS cleaned_at
        FROM collab_request_versions v WHERE v.request_id IN (${group.map(() => '?').join(',')})
        ORDER BY v.request_id, v.version`).all(...group) as Record<string, unknown>[]
      for (const row of rows) {
        const id = String(row.request_id)
        const list = result.get(id) ?? []
        list.push({
          cleaned: Boolean(row.cleaned_at), version: Number(row.version), title: String(row.title), description: String(row.description),
          expectedResult: String(row.expected_result ?? ''), links: parseJson<string[]>(row.links_json, []),
          attachmentIds: parseJson<string[]>(row.attachment_ids_json, []), createdAt: Number(row.created_at),
        })
        result.set(id, list)
      }
    }
    return result
  }

  private requireOwnRequest(token: string | undefined, requestId: string, now: number) {
    const auth = this.requireAccess(token, undefined, now)
    const row = this.requestRow(requestId)
    if (!row || String(row.guest_id) !== auth.guest.id) throw notFound()
    const access = this.requireAccess(token, String(row.iteration_id), now)
    return { ...access, request: row }
  }

  listOwnRequests(token: string | undefined, iterationId: string, now = this.now(), page: { limit?: number; offset?: number } = {}) {
    const access = this.requireAccess(token, iterationId, now)
    const limit = page.limit !== undefined && Number.isFinite(page.limit)
      ? Math.min(200, Math.max(1, Math.floor(page.limit))) : undefined
    const offset = page.offset !== undefined && Number.isFinite(page.offset)
      ? Math.max(0, Math.floor(page.offset)) : 0
    const paging = limit !== undefined || offset > 0 ? ' LIMIT ? OFFSET ?' : ''
    const params: Array<string | number> = [access.guest.id, iterationId]
    if (paging) params.push(limit ?? -1, offset)
    const rows = this.db.prepare(`SELECT r.*, v.title, v.description, v.expected_result, v.links_json, v.attachment_ids_json,
      (SELECT value FROM collab_meta WHERE key = 'previous:' || r.id) AS previous_id,
      (SELECT value FROM collab_meta WHERE key = 'cleaned:' || r.id || ':' || r.current_version) AS cleaned_at
      FROM collab_requests r JOIN collab_request_versions v ON v.request_id = r.id AND v.version = r.current_version
      WHERE r.guest_id = ? AND r.iteration_id = ?
      ORDER BY r.updated_at DESC, r.created_at DESC, r.id DESC${paging}`).all(...params) as Record<string, unknown>[]
    return rows.map(row => this.requestViewFromRow(row))
  }

  private requestViewFromRow(row: Record<string, unknown>): CollaborationRequestView {
    return {
      previousId: row.previous_id == null ? undefined : String(row.previous_id),
      id: String(row.id), iterationId: String(row.iteration_id), type: row.type as CollaborationRequestType,
      cleaned: Boolean(row.cleaned_at), status: row.status as CollaborationRequestStatus, currentVersion: Number(row.current_version),
      title: String(row.title), description: String(row.description), expectedResult: String(row.expected_result ?? ''),
      links: parseJson<string[]>(row.links_json, []), attachmentIds: parseJson<string[]>(row.attachment_ids_json, []),
      externalNote: String(row.external_note ?? ''), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    }
  }

  getOwnRequest(token: string | undefined, requestId: string, now = this.now()) {
    const { request } = this.requireOwnRequest(token, requestId, now)
    return { ...this.requestView(String(request.id)), versions: this.requestVersions(String(request.id)) }
  }

  updateRequest(token: string | undefined, requestId: string, expectedVersion: number, input: CollaborationRequestInput & { clientRequestId?:string; type?: CollaborationRequestType; attachmentIds?: string[] }, now = this.now()) {
    const { guest, request } = this.requireOwnRequest(token, requestId, now)
    if(!writableRequest(this.store,requestId))throw new CollaborationError('configuration_changed',409,'请求暂不可写')
    const attachmentIds = input.attachmentIds ?? []
    const fields = this.validateRequestFields(input, attachmentIds)
    const type = input.type ?? request.type as CollaborationRequestType
    if (!collaborationRequestTypes.includes(type)) throw new CollaborationError('request_type_invalid', 400, '请求类型无效')
    const key='edit:'+requestId+':'+expectedVersion+':'+input.clientRequestId
    const digest=this.submissionDigest(fields,type)
    if(input.clientRequestId&&getMeta(this.db,key)===digest){
      for(const id of attachmentIds)this.discardAttachment(id,guest.id)
      return this.requestView(requestId)
    }
    if (!['pending', 'needs_info'].includes(String(request.status))) throw new CollaborationError('request_locked', 409, '当前状态不可修改')
    if (Number(request.current_version) !== expectedVersion) throw new CollaborationError('version_conflict', 409, '请求已有新版本，请刷新后核对')
    this.assertOwnedAttachments(guest.id, fields.attachmentIds, now)
    const nextVersion = expectedVersion + 1
    this.transaction(() => {
      if(input.clientRequestId)setMeta(this.db,key,digest)
      const updated = this.db.prepare(`UPDATE collab_requests SET type = ?, status = 'pending', current_version = ?, updated_at = ?
        WHERE id = ? AND current_version = ? AND status IN ('pending', 'needs_info')`)
        .run(type, nextVersion, now, requestId, expectedVersion)
      if (Number(updated.changes) !== 1) throw new CollaborationError('version_conflict', 409, '请求状态已变化')
      this.db.prepare(`INSERT INTO collab_request_versions (request_id, version, title, description, expected_result, links_json, attachment_ids_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(requestId, nextVersion, fields.title, fields.description, fields.expectedResult, JSON.stringify(fields.links), JSON.stringify(fields.attachmentIds), now)
      for (const attachmentId of fields.attachmentIds) {
        this.db.prepare("UPDATE collab_attachments SET state = 'committed', expires_at = NULL WHERE id = ? AND guest_id = ?").run(attachmentId, guest.id)
      }
      this.audit('request_resubmitted', { requestId, version: nextVersion }, guest.id)
    })
    return this.requestView(requestId)
  }

  withdrawRequest(token: string | undefined, requestId: string, expectedVersion?: number, now = this.now()) {
    const { guest, request } = this.requireOwnRequest(token, requestId, now)
    if(!writableRequest(this.store,requestId))throw new CollaborationError('configuration_changed',409,'请求暂不可写')
    if (!['pending', 'needs_info'].includes(String(request.status))) throw new CollaborationError('request_locked', 409, '当前状态不可撤回')
    if (expectedVersion !== undefined && Number(request.current_version) !== expectedVersion) throw new CollaborationError('version_conflict', 409, '请求已有新版本')
    this.transaction(() => {
      this.db.prepare("UPDATE collab_requests SET status = 'withdrawn', retention_started_at = ?, updated_at = ? WHERE id = ?").run(now, now, requestId)
      this.expireRequestAttachments(requestId, now, false)
      this.audit('request_withdrawn', { requestId, version: Number(request.current_version) }, guest.id)
    })
    this.store.changes.notify('attention')
    return this.requestView(requestId)
  }

  private attachmentsOfRequest(requestId: string) {
    return new Set(this.db.prepare('SELECT attachment_ids_json FROM collab_attachment_refs WHERE request_id=?').all(requestId).flatMap(row=>parseJson<string[]>(row.attachment_ids_json,[])))
  }

  private attachmentReferencedByOtherRequest(attachmentId: string, requestId: string) {
    const rows = this.db.prepare(`SELECT request_id, attachment_ids_json FROM collab_attachment_refs WHERE request_id <> ?`)
      .all(requestId) as Record<string, unknown>[]
    for (const row of rows) {
      if (!(parseJson<string[]>(row.attachment_ids_json, []).includes(attachmentId))) continue
      const other = this.requestRow(String(row.request_id))
      if (!other) continue
      if (other.retention_started_at == null) return true
    }
    return false
  }

  /** Sets expiry on attachments referenced by a request unless another live request still references them. */
  expireRequestAttachments(requestId: string, now: number, includeApproved = false) {
    const request = this.requestRow(requestId)
    if (!request) return 0
    const retention = this.defaults.requestRetentionMs
    let count = 0
    for (const attachmentId of this.attachmentsOfRequest(requestId)) {
      if (!includeApproved && ['approved', 'collected'].includes(String(request.status)) && request.retention_started_at == null) continue
      if (this.attachmentReferencedByOtherRequest(attachmentId, requestId)) continue
      const result = this.db.prepare('UPDATE collab_attachments SET expires_at = ? WHERE id = ? AND expires_at IS NULL').run(now + retention, attachmentId)
      count += Number(result.changes)
    }
    return count
  }

  markProjectDeletedRetention(projectId: string, now = this.now()) {
    this.transaction(() => {
      const requests = this.db.prepare('SELECT id FROM collab_requests WHERE project_id = ?').all(projectId) as Record<string, unknown>[]
      this.db.prepare(`UPDATE collab_invites SET revoked_at = ? WHERE project_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL`).run(now, projectId)
      for (const row of requests) {
        const requestId = String(row.id)
        this.db.prepare('UPDATE collab_requests SET retention_started_at = COALESCE(retention_started_at, ?) WHERE id = ?').run(now, requestId)
        this.expireRequestAttachments(requestId, now, true)
      }
      this.audit('project_deleted_retention', { projectId, requests: requests.length })
    })
  }

  startRequestRetention(requestId: string, now = this.now()) {
    const request = this.requestRow(requestId)
    if (!request) return
    this.db.prepare('UPDATE collab_requests SET retention_started_at = COALESCE(retention_started_at, ?) WHERE id = ?').run(now, requestId)
    this.expireRequestAttachments(requestId, now, false)
  }

  cleanupExpiredAttachments(now = this.now()) {
    return this.transaction(()=>cleanBatch(this.db,now)!)
  }

  getAttachment(token: string | undefined, attachmentId: string, now = this.now()) {
    const auth = this.authenticate(token, now)
    if (!auth) throw notFound()
    const row = this.db.prepare('SELECT * FROM collab_attachments WHERE id = ?').get(attachmentId) as Record<string, unknown> | undefined
    if (!row) throw notFound()
    const attachment = attachmentFromRow(row)
    if (attachment.guestId !== auth.guest.id) throw notFound()
    // Attachment download follows the owning request's iteration authorization.
    const versions = this.db.prepare('SELECT request_id, attachment_ids_json FROM collab_attachment_refs').all() as Record<string, unknown>[]
    const requestIds = versions.filter(row => parseJson<string[]>(row.attachment_ids_json, []).includes(attachmentId))
      .map(row => String(row.request_id))
    for (const requestId of requestIds) {
      const request = this.requestRow(requestId)
      if (!request || String(request.guest_id) !== auth.guest.id) continue
      const access = this.db.prepare('SELECT 1 FROM collab_authorizations WHERE guest_id = ? AND iteration_id = ? AND revoked_at IS NULL')
        .get(auth.guest.id, String(request.iteration_id))
      if (!access || !this.openIterationFor(String(request.iteration_id))) continue
      return { id: attachment.id, mimeType: attachment.mimeType, bytes: attachment.bytes, data: Buffer.from(row.data as Uint8Array), sha256: attachment.sha256 }
    }
    throw notFound()
  }

  quotaUsage(guestId?: string) {
    const guest = guestId
      ? Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_bytes ELSE bytes END), 0) AS used FROM collab_attachments WHERE owner_upload=0 AND guest_id = ?`).get(guestId) as { used: number }).used)
      : undefined
    const global = Number((this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'reserved' THEN reserved_bytes ELSE bytes END), 0) AS used FROM collab_attachments`).get() as { used: number }).used)
    return { guest, global }
  }

  requestStatus(requestId: string) {
    const request = this.requestRow(requestId)
    if (!request) throw notFound()
    return request.status as CollaborationRequestStatus
  }

  assertRequestStatus(status: string): asserts status is CollaborationRequestStatus {
    if (!collaborationRequestStatuses.includes(status as CollaborationRequestStatus)) throw new CollaborationError('status_invalid', 500, '状态无效')
  }

  /** Test/verification helper: removes a project's iteration open flags. */
  closeIterationForProject(projectId: string, now = this.now()) {
    const iterations = this.store.listConfig('iterations').filter(iteration => iteration.projectId === projectId)
    for (const iteration of iterations) {
      setMeta(this.db, `iteration.open:${iteration.id}`, '0')
      this.db.prepare('UPDATE collab_invites SET revoked_at = ? WHERE iteration_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL').run(now, iteration.id)
    }
  }
}

