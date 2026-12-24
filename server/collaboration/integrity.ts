import { nextProgress, type ProgressState, type ProgressAction } from '../../shared/collaboration-progress.ts'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { collaborationDefaults } from './collaboration.ts'
import { hasCollaborationTables, ensureCollaborationSchema } from './schema.ts'
export type IntegrityIssue = { area: string; message: string }
export type IntegrityResult = { ok: boolean; issues: IntegrityIssue[] }

export function verifyCollaborationIntegrity(db: DatabaseSync, now = Date.now()): IntegrityResult {
  const issues: IntegrityIssue[] = []
  if (!hasCollaborationTables(db)) return { ok: true, issues }
  const requestRetention = collaborationDefaults.requestRetentionMs
  const attachments = db.prepare('SELECT * FROM collab_attachments').all() as Record<string, unknown>[]
  const attachmentIds = new Set<string>()
  for (const row of attachments) {
    const id = String(row.id)
    attachmentIds.add(id)
    const state = String(row.state)
    const bytes = Number(row.bytes)
    const reserved = Number(row.reserved_bytes)
    if (bytes < 0 || reserved < 0) issues.push({ area: 'quota', message: `附件 ${id} 字节数无效` })
    if (state === 'reserved') {
      if (row.data != null || bytes !== 0) issues.push({ area: 'attachments', message: `预留附件 ${id} 状态不一致` })
      continue
    }
    if (!row.data) { issues.push({ area: 'attachments', message: `附件 ${id} 缺少内容` }); continue }
    const data = Buffer.from(row.data as Uint8Array)
    if (data.length !== bytes) issues.push({ area: 'attachments', message: `附件 ${id} 字节数不一致` })
    const digest = createHash('sha256').update(data).digest('hex')
    if (digest !== String(row.sha256)) issues.push({ area: 'attachments', message: `附件 ${id} 校验值不一致` })
  }
  const requests = db.prepare('SELECT * FROM collab_requests').all() as Record<string, unknown>[]
  const requestById = new Map(requests.map(row => [String(row.id), row]))
  const versions = db.prepare('SELECT * FROM collab_request_versions').all() as Record<string, unknown>[]
  const versionsByRequest = new Map<string, Record<string, unknown>[]>()
  for (const version of versions) {
    const requestId = String(version.request_id)
    const list = versionsByRequest.get(requestId) ?? []
    list.push(version)
    versionsByRequest.set(requestId, list)
    const request = requestById.get(requestId)
    if (!request) { issues.push({ area: 'requests', message: `版本 ${requestId}#${version.version} 缺少请求` }); continue }
    const refs = parseIds(version.attachment_ids_json)
    const retention = request.retention_started_at == null ? null : Number(request.retention_started_at)
    for (const attachmentId of refs) {
      if (attachmentIds.has(attachmentId)) continue
      if (retention == null || retention + requestRetention > now) {
        issues.push({ area: 'references', message: `请求 ${requestId} 的附件 ${attachmentId} 丢失或未到清理期` })
      }
    }
  }
  for (const request of requests) {
    const id = String(request.id)
    const version = Number(request.current_version)
    if (!versionsByRequest.get(id)?.some(item => Number(item.version) === version)) {
      issues.push({ area: 'requests', message: `请求 ${id} 缺少当前版本 ${version}` })
    }
    const elementIds = parseIds(request.element_ids_json)
    for (const elementId of elementIds) {
      const link = db.prepare("SELECT 1 FROM collab_links WHERE request_id = ? AND kind = 'element' AND target_id = ?").get(id, elementId)
      if (!link) issues.push({ area: 'references', message: `请求 ${id} 的要素 ${elementId} 缺少来源关联` })
    }
  }
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collab_progress_events'").get()){
    const states=new Map<string,{state:ProgressState;revision:number;round:number}>()
    for(const event of db.prepare('SELECT * FROM collab_progress_events ORDER BY request_id,revision').iterate()){
      const id=String(event.request_id)
      const previous=states.get(id)??{state:'accepted' as const,revision:0,round:0}
      const state=nextProgress(previous.state,event.action as ProgressAction)
      const round=previous.round+Number(event.action==='deliver')
      if(requestById.get(id)?.status!=='approved'||!state||state!==event.state||previous.revision+1!==event.revision||round!==event.round){
        issues.push({area:'progress',message:`请求 ${id} 的处理记录不连续`})
        continue
      }
      states.set(id,{state,round,revision:previous.revision+1})
      for(const key of parseIds(event.attachment_ids_json)){
        if(!attachmentIds.has(key))issues.push({area:'progress',message:`请求 ${id} 的交付附件缺失`})
      }
    }
  }
  const reviews = db.prepare('SELECT * FROM collab_reviews').all() as Record<string, unknown>[]
  for (const review of reviews) {
    if (!requestById.has(String(review.request_id))) issues.push({ area: 'reviews', message: `处理记录 ${review.id} 缺少请求` })
  }
  const links = db.prepare('SELECT * FROM collab_links').all() as Record<string, unknown>[]
  for (const link of links) {
    if (!requestById.has(String(link.request_id))) issues.push({ area: 'references', message: `来源关联 ${link.request_id} 缺少请求` })
  }
  return { ok: issues.length === 0, issues }
}

function parseIds(value: unknown) {
  try {
    const parsed = JSON.parse(String(value))
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch { return [] }
}

export function scrubCollaborationCredentials(db: DatabaseSync, now = Date.now()) {
  if (!hasCollaborationTables(db)) return { invites: 0, sessions: 0 }
  ensureCollaborationSchema(db)
  const invites = db.prepare('UPDATE collab_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE revoked_at IS NULL').run(now)
  const sessions = db.prepare('UPDATE collab_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE revoked_at IS NULL').run(now)
  db.prepare("DELETE FROM collab_meta WHERE key IN ('migration.protected','migration.pending','migration.ready','migration.last','service.autoStart','service.lastConfig')").run()
  return { invites: Number(invites.changes), sessions: Number(sessions.changes) }
}


export function validateCopy(db: DatabaseSync, invalidate: boolean) {
  if (!hasCollaborationTables(db)) return
  const result = verifyCollaborationIntegrity(db)
  if (!result.ok) throw new Error(result.issues.map(item => item.message).join('；'))
  if (invalidate) scrubCollaborationCredentials(db)
}
