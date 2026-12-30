import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Store } from '../../server/storage/index.ts'
import { createBackup } from '../../server/storage/backup.ts'
import { CollaborationOwner } from '../../server/collaboration/owner.ts'
import { history } from '../../server/collaboration/progress.ts'
import { taskSource } from '../../server/collaboration/task-links.ts'
import { CollaborationService } from '../../server/collaboration/service.ts'
import { createGuest, setupCollaboration, solidPng, type TestEnvironment } from './helpers.ts'
import { prepareCombinedReview, commitCombinedReview } from './review.ts'
import { restoreBackupWithCollaborationScrub, verifyCollaborationIntegrity } from './migration.ts'

type Harness = { env: TestEnvironment; owner: CollaborationOwner }

function withOwner(t: TestContext): Harness {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store)
  t.after(async () => { await owner.dispose(); env.cleanup() })
  return { env, owner }
}

async function seedRequest(env: TestEnvironment, token: string, title: string, iterationId = env.iterationId) {
  const png = await solidPng(6, 4)
  const upload = await env.service.uploadAttachment(token, iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const request = env.service.submitRequest(token, iterationId, {
    type: 'requirement', title, description: `${title}的详细描述`, expectedResult: '验收结果',
    links: ['https://design.example/spec'], attachmentIds: [upload.id],
  })
  return { request, attachmentId: upload.id }
}

async function commitRequestToTask(env: TestEnvironment, requestId: string, version: number) {
  const description = `${requestId}的详细描述`
  const goal = description
  const plan = await prepareCombinedReview(env.service, {
    requestId, version,
    task: { goal, goalSources: [{ start: 0, end: goal.length, kind: 'external' }], engineId: env.engineId, includeAttachmentIds: [] },
    elements: [{ name: '规则资料', category: '参考', kind: 'text', value: '规则内容' }],
    preferences: env.preferences,
  })
  return commitCombinedReview(env.service, plan)
}

function auditRows(env: TestEnvironment, action: string) {
  return env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_audit WHERE action = ?').get(action) as { count: number }
}

function counts(env: TestEnvironment) {
  const count = (table: string) => Number((env.service.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count)
  return {
    requests: count('collab_requests'), versions: count('collab_request_versions'), links: count('collab_links'),
    progress: count('collab_progress_events'), attachments: count('collab_attachments'),
  }
}

test('项目归档与恢复：关闭协作范围、保留请求交付与任务关联，重复操作幂等', async t => {
  const { env, owner } = withOwner(t)
  const guest = createGuest(env.service, env.iterationId, { name: '项目归档协作者' })
  const pending = await seedRequest(env, guest.sessionToken, '待处理请求')
  const delivered = await seedRequest(env, guest.sessionToken, '已交付请求')
  const committed = await commitRequestToTask(env, delivered.request.id, delivered.request.currentVersion)
  await (await import('../../server/collaboration/progress.ts')).advance(env.service, delivered.request.id,
    { action: 'deliver', revision: 0, operation: randomUUID(), note: '已交付内容' }, { owner: true })
  const invite = env.service.createInvitation({ iterationId: env.iterationId })
  const before = counts(env)
  const closeAuditBefore = Number(auditRows(env, 'iteration_close').count)

  const archived = env.store.changeProject(env.project.id, 'archive')
  assert.ok(archived.archivedAt)
  assert.equal(env.store.getConfig('iterations', env.iterationId)?.archivedAt, undefined)
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.equal(Number((env.service.db.prepare('SELECT revoked_at FROM collab_invites WHERE id = ?').get(invite.id) as { revoked_at: number | null }).revoked_at) > 0, true)
  assert.throws(() => env.service.previewInvitation(invite.token), /不可访问/)
  assert.deepEqual(owner.pending(), [])
  assert.deepEqual(env.service.authorizedIterations(guest.sessionToken), [])
  assert.equal(auditRows(env, 'iteration_close').count, closeAuditBefore + 1)
  assert.deepEqual(counts(env), before)
  assert.equal(env.service.requestStatus(pending.request.id), 'pending')
  assert.equal(env.service.requestStatus(delivered.request.id), 'approved')
  assert.equal(history(env.service.db, delivered.request.id).length, 1)
  const task = env.store.getRun(committed.taskId!)!
  assert.ok(task)

  const again = env.store.changeProject(env.project.id, 'archive')
  assert.equal(again.archivedAt, archived.archivedAt)
  assert.equal(auditRows(env, 'iteration_close').count, closeAuditBefore + 1)

  const restored = env.store.changeProject(env.project.id, 'restore')
  assert.equal(restored.archivedAt, undefined)
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.deepEqual(owner.pending().map(item => item.id), [pending.request.id])
  assert.throws(() => env.service.listOwnRequests(guest.sessionToken, env.iterationId), /不可访问/)
  assert.deepEqual(counts(env), before)
  const restoreAgain = env.store.changeProject(env.project.id, 'restore')
  assert.equal(restoreAgain.archivedAt, undefined)

  env.service.openIteration(env.iterationId, '集卡活动', '对外说明：奖励展示调整')
  assert.deepEqual(owner.pending().map(item => item.id), [pending.request.id])
  assert.equal(taskSource(env.store, committed.taskId!)?.id, delivered.request.id)
  assert.equal(env.service.listOwnRequests(guest.sessionToken, env.iterationId).length, 2)
  const attachment = env.service.getAttachment(guest.sessionToken, delivered.attachmentId)
  assert.ok(attachment.data.length > 0)
})

test('迭代归档与恢复：冻结访问与写入、保留历史，重复操作幂等且恢复不自动开放', async t => {
  const { env, owner } = withOwner(t)
  const guest = createGuest(env.service, env.iterationId, { name: '迭代归档协作者' })
  const pending = await seedRequest(env, guest.sessionToken, '迭代内请求')
  const invite = env.service.createInvitation({ iterationId: env.iterationId })
  const before = counts(env)
  const closeAuditBefore = Number(auditRows(env, 'iteration_close').count)

  const archived = env.store.changeIteration(env.iterationId, 'archive')
  assert.ok(archived.archivedAt)
  assert.equal(archived.active, false)
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.equal(Number((env.service.db.prepare('SELECT revoked_at FROM collab_invites WHERE id = ?').get(invite.id) as { revoked_at: number | null }).revoked_at) > 0, true)
  assert.deepEqual(owner.pending(), [])
  assert.throws(() => env.service.submitRequest(guest.sessionToken, env.iterationId, { type: 'defect', title: '归档后提交', description: '应被拒绝' }), /不可访问/)
  assert.equal(auditRows(env, 'iteration_close').count, closeAuditBefore + 1)
  assert.deepEqual(counts(env), before)

  const again = env.store.changeIteration(env.iterationId, 'archive')
  assert.equal(again.archivedAt, archived.archivedAt)
  assert.equal(auditRows(env, 'iteration_close').count, closeAuditBefore + 1)

  const restored = env.store.changeIteration(env.iterationId, 'restore')
  assert.equal(restored.archivedAt, undefined)
  assert.equal(restored.active, false)
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.deepEqual(owner.pending().map(item => item.id), [pending.request.id])
  assert.throws(() => env.service.listOwnRequests(guest.sessionToken, env.iterationId), /不可访问/)
  assert.deepEqual(env.store.changeIteration(env.iterationId, 'restore').archivedAt, undefined)
  assert.deepEqual(counts(env), before)

  env.service.openIteration(env.iterationId, '集卡活动', '对外说明：奖励展示调整')
  assert.deepEqual(owner.pending().map(item => item.id), [pending.request.id])
  assert.equal(env.service.listOwnRequests(guest.sessionToken, env.iterationId)[0]?.id, pending.request.id)
})

test('删除迭代：进入留存期并保留请求文字与关联，重复删除和不存在对象保持幂等', async t => {
  const { env, owner } = withOwner(t)
  const guest = createGuest(env.service, env.iterationId, { name: '删除迭代协作者' })
  const pending = await seedRequest(env, guest.sessionToken, '待删除请求')
  const committedRequest = await seedRequest(env, guest.sessionToken, '已受理请求')
  const committed = await commitRequestToTask(env, committedRequest.request.id, committedRequest.request.currentVersion)
  const before = counts(env)
  const auditBefore = Number(auditRows(env, 'iteration_close').count)

  env.store.deleteConfig('iterations', env.iterationId)
  assert.equal(env.store.getConfig('iterations', env.iterationId), undefined)
  assert.equal(env.store.getConfig('resources', committed.elementIds[0]!), undefined)
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.equal(auditRows(env, 'iteration_close').count, auditBefore + 1)
  assert.deepEqual(counts(env), before)
  for (const requestId of [pending.request.id, committedRequest.request.id]) {
    const row = env.service.db.prepare('SELECT retention_started_at FROM collab_requests WHERE id = ?').get(requestId) as { retention_started_at: number | null }
    assert.equal(typeof row.retention_started_at, 'number')
  }
  for (const attachmentId of [pending.attachmentId, committedRequest.attachmentId]) {
    const row = env.service.db.prepare('SELECT expires_at FROM collab_attachments WHERE id = ?').get(attachmentId) as { expires_at: number | null }
    assert.equal(typeof row.expires_at, 'number')
  }
  assert.equal(taskSource(env.store, committed.taskId!)?.id, committedRequest.request.id)
  assert.ok(env.store.getRun(committed.taskId!))
  assert.deepEqual(owner.pending(), [])

  const retentionRows = env.service.db.prepare('SELECT id, retention_started_at FROM collab_requests ORDER BY id').all()
  env.store.deleteConfig('iterations', env.iterationId)
  env.store.deleteConfig('iterations', randomUUID())
  assert.equal(auditRows(env, 'iteration_close').count, auditBefore + 1)
  assert.deepEqual(env.service.db.prepare('SELECT id, retention_started_at FROM collab_requests ORDER BY id').all(), retentionRows)
  assert.deepEqual(counts(env), before)

  env.clock.advance(31 * 86400000)
  const cleaned = env.service.cleanupExpiredAttachments()
  assert.ok(cleaned.deleted >= 2)
  const versionTitle = (requestId: string) => (env.service.db.prepare('SELECT title FROM collab_request_versions WHERE request_id = ? AND version = 1').get(requestId) as { title: string }).title
  assert.equal(versionTitle(pending.request.id), '待删除请求')
  assert.equal(versionTitle(committedRequest.request.id), '已受理请求')
  assert.deepEqual(history(env.service.db, committedRequest.request.id), [])
  assert.equal(Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ?').get(committedRequest.request.id) as { count: number }).count), 2)
})

test('删除项目：校验确认语义、覆盖全部请求留存、保留历史与关联，普通项目不受影响', async t => {
  const { env } = withOwner(t)
  const guest = createGuest(env.service, env.iterationId, { name: '删除项目协作者' })
  const pending = await seedRequest(env, guest.sessionToken, '项目内请求')
  const committedRequest = await seedRequest(env, guest.sessionToken, '已受理请求')
  const committed = await commitRequestToTask(env, committedRequest.request.id, committedRequest.request.currentVersion)
  const invite = env.service.createInvitation({ iterationId: env.iterationId })
  // 旧数据中可能存在迭代配置已删除但请求仍归属项目的记录。
  env.service.db.prepare("UPDATE collab_requests SET iteration_id = 'legacy-iteration', retention_started_at = NULL WHERE id = ?").run(pending.request.id)
  env.service.db.prepare('UPDATE collab_attachments SET expires_at = NULL WHERE id = ?').run(pending.attachmentId)

  const otherProject = env.store.saveConfig('projects', { name: '未受影响项目', directory: env.projectDirectory, description: '', testCommand: null })
  const otherIteration = env.store.saveConfig('iterations', { projectId: otherProject.id, name: '其他迭代', description: '', active: true })
  env.service.openIteration(otherIteration.id, '其他迭代', '保持可访问')
  const otherGuest = createGuest(env.service, otherIteration.id, { name: '其他协作者' })
  const otherRequest = env.service.submitRequest(otherGuest.sessionToken, otherIteration.id, { type: 'defect', title: '其他请求', description: '保持可访问' })

  const confirmation = { name: env.project.name, archivedAt: '2000-01-01T00:00:00.000Z' }
  assert.throws(() => env.store.deleteProject(randomUUID(), confirmation), /找不到项目|project_missing/)
  assert.throws(() => env.store.deleteProject(env.project.id, confirmation), /仅可删除已归档的项目|delete_archived/)
  const archived = env.store.changeProject(env.project.id, 'archive')
  assert.throws(() => env.store.deleteProject(env.project.id, { name: '不匹配', archivedAt: archived.archivedAt! }), /项目已变更或名称不匹配|project_mismatch/)
  assert.throws(() => env.store.deleteProject(env.project.id, { name: env.project.name, archivedAt: confirmation.archivedAt }), /项目已变更或名称不匹配|project_mismatch/)

  env.store.deleteProject(env.project.id, { name: archived.name, archivedAt: archived.archivedAt! })
  assert.equal(env.store.getConfig('projects', env.project.id), undefined)
  assert.equal(env.store.getConfig('iterations', env.iterationId), undefined)
  assert.equal(env.store.getRun(committed.taskId!), undefined)
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.equal(Number((env.service.db.prepare('SELECT revoked_at FROM collab_invites WHERE id = ?').get(invite.id) as { revoked_at: number | null }).revoked_at) > 0, true)
  assert.ok(auditRows(env, 'project_deleted_retention').count >= 1)
  for (const requestId of [pending.request.id, committedRequest.request.id]) {
    const row = env.service.db.prepare('SELECT project_id, iteration_id, retention_started_at FROM collab_requests WHERE id = ?').get(requestId) as Record<string, unknown>
    assert.equal(row.project_id, env.project.id)
    assert.equal(typeof row.retention_started_at, 'number')
  }
  const orphanAttachment = env.service.db.prepare('SELECT expires_at FROM collab_attachments WHERE id = ?').get(pending.attachmentId) as { expires_at: number | null }
  assert.equal(typeof orphanAttachment.expires_at, 'number')
  assert.equal(history(env.service.db, committedRequest.request.id).length, 0)
  assert.equal(Number((env.service.db.prepare("SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ? AND kind = 'task'").get(committedRequest.request.id) as { count: number }).count), 1)

  assert.throws(() => env.store.deleteProject(env.project.id, { name: archived.name, archivedAt: archived.archivedAt! }), /找不到项目|project_missing/)
  // 其他项目及其协作者数据不受影响。
  assert.ok(env.store.getConfig('projects', otherProject.id))
  assert.equal(env.service.requestStatus(otherRequest.id), 'pending')
  assert.equal(env.service.listOwnRequests(otherGuest.sessionToken, otherIteration.id).length, 1)

  env.clock.advance(31 * 86400000)
  assert.ok(env.service.cleanupExpiredAttachments().deleted >= 2)
  assert.equal((env.service.db.prepare('SELECT title FROM collab_request_versions WHERE request_id = ? AND version = 1').get(pending.request.id) as { title: string }).title, '项目内请求')
})

test('事务中途失败与回滚：协作约束或后续写入失败不留下部分数据且不发送通知', async t => {
  const { env, owner } = withOwner(t)
  const guest = createGuest(env.service, env.iterationId, { name: '回滚协作者' })
  const pending = await seedRequest(env, guest.sessionToken, '回滚请求')
  const committedRequest = await seedRequest(env, guest.sessionToken, '已受理回滚请求')
  const committed = await commitRequestToTask(env, committedRequest.request.id, committedRequest.request.currentVersion)
  const invite = env.service.createInvitation({ iterationId: env.iterationId })
  const before = counts(env)
  let pendingNotices = 0
  let taskNotices = 0
  owner.onPending = () => { pendingNotices++ }
  const unsubscribeNotices = env.store.subscribeTaskNotices(() => { taskNotices++ })

  // 协作约束（写入审计）失败：归档事务整体回滚。
  env.service.db.exec(`CREATE TRIGGER fail_collab_audit BEFORE INSERT ON collab_audit
    WHEN NEW.action = 'iteration_close' BEGIN SELECT RAISE(ABORT, '模拟协作约束失败'); END`)
  assert.throws(() => env.store.changeIteration(env.iterationId, 'archive'), /模拟协作约束失败/)
  env.service.db.exec('DROP TRIGGER fail_collab_audit')
  assert.equal(env.store.getConfig('iterations', env.iterationId)?.archivedAt, undefined)
  assert.equal(env.store.getConfig('iterations', env.iterationId)?.active, true)
  assert.equal(env.service.isIterationOpen(env.iterationId), true)
  assert.equal((env.service.db.prepare('SELECT revoked_at FROM collab_invites WHERE id = ?').get(invite.id) as { revoked_at: number | null }).revoked_at, null)
  assert.deepEqual(counts(env), before)

  // 协作写入完成后，后续配置保存失败：协作写入随事务一起回滚。
  env.service.db.exec(`CREATE TRIGGER fail_iteration_archive BEFORE UPDATE ON configs
    WHEN NEW.kind = 'iterations' AND json_extract(NEW.json, '$.archivedAt') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, '模拟归档保存失败'); END`)
  assert.throws(() => env.store.changeIteration(env.iterationId, 'archive'), /模拟归档保存失败/)
  env.service.db.exec('DROP TRIGGER fail_iteration_archive')
  assert.equal(env.store.getConfig('iterations', env.iterationId)?.archivedAt, undefined)
  assert.equal(env.service.isIterationOpen(env.iterationId), true)
  assert.equal((env.service.db.prepare('SELECT revoked_at FROM collab_invites WHERE id = ?').get(invite.id) as { revoked_at: number | null }).revoked_at, null)
  assert.deepEqual(counts(env), before)

  // 项目归档在协作写入后失败：迭代关闭标记、邀请撤销与审计一起回滚。
  env.service.db.exec(`CREATE TRIGGER fail_project_archive BEFORE UPDATE ON configs
    WHEN NEW.kind = 'projects' AND json_extract(NEW.json, '$.archivedAt') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, '模拟项目归档失败'); END`)
  assert.throws(() => env.store.changeProject(env.project.id, 'archive'), /模拟项目归档失败/)
  env.service.db.exec('DROP TRIGGER fail_project_archive')
  assert.equal(env.store.getConfig('projects', env.project.id)?.archivedAt, undefined)
  assert.equal(env.service.isIterationOpen(env.iterationId), true)
  assert.equal((env.service.db.prepare('SELECT revoked_at FROM collab_invites WHERE id = ?').get(invite.id) as { revoked_at: number | null }).revoked_at, null)
  assert.deepEqual(counts(env), before)

  // 项目删除在协作写入后失败：不留下留存标记、不删除项目数据、不发任务通知。
  const closeAuditBefore = Number(auditRows(env, 'iteration_close').count)
  const archived = env.store.changeProject(env.project.id, 'archive')
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  const retentionBefore = env.service.db.prepare('SELECT id, retention_started_at FROM collab_requests ORDER BY id').all()
  const deleteAuditBefore = Number(auditRows(env, 'project_deleted_retention').count)
  env.service.db.exec(`CREATE TRIGGER fail_project_delete BEFORE DELETE ON configs
    WHEN OLD.kind = 'projects' BEGIN SELECT RAISE(ABORT, '模拟项目删除失败'); END`)
  assert.throws(() => env.store.deleteProject(env.project.id, { name: archived.name, archivedAt: archived.archivedAt! }), /模拟项目删除失败/)
  env.service.db.exec('DROP TRIGGER fail_project_delete')
  assert.ok(env.store.getConfig('projects', env.project.id))
  assert.ok(env.store.getRun(committed.taskId!))
  assert.equal(env.service.isIterationOpen(env.iterationId), false)
  assert.deepEqual(env.service.db.prepare('SELECT id, retention_started_at FROM collab_requests ORDER BY id').all(), retentionBefore)
  assert.equal(auditRows(env, 'project_deleted_retention').count, deleteAuditBefore)
  assert.equal(auditRows(env, 'iteration_close').count, closeAuditBefore + 1)
  assert.deepEqual(counts(env), before)
  assert.equal(taskNotices, 0)
  assert.equal(pendingNotices, 0)
  assert.equal(env.service.requestStatus(pending.request.id), 'pending')

  env.store.changeProject(env.project.id, 'restore')
  unsubscribeNotices()
  assert.equal(taskNotices, 0)
})

test('备份还原后归档状态、协作历史与任务关联仍可读，源库会话不受影响', async t => {
  const { env, owner } = withOwner(t)
  const guest = createGuest(env.service, env.iterationId, { name: '备份协作者' })
  const pending = await seedRequest(env, guest.sessionToken, '备份请求')
  const committedRequest = await seedRequest(env, guest.sessionToken, '已受理备份请求')
  const committed = await commitRequestToTask(env, committedRequest.request.id, committedRequest.request.currentVersion)
  env.store.changeProject(env.project.id, 'archive')
  assert.ok(env.service.authenticate(guest.sessionToken))
  const before = counts(env)

  const backupParent = mkdtempSync(join(tmpdir(), 'octoday-lifecycle-backup-'))
  const restoreParent = mkdtempSync(join(tmpdir(), 'octoday-lifecycle-restore-'))
  t.after(() => { rmSync(backupParent, { recursive: true, force: true }); rmSync(restoreParent, { recursive: true, force: true }) })
  const backup = await createBackup(env.store, backupParent, env.preferences)
  assert.ok(env.service.authenticate(guest.sessionToken))
  const restored = await restoreBackupWithCollaborationScrub(backup.directory, restoreParent, env.clock.value + 1000)
  const target = new Store(join(restored.directory, 'workbench.sqlite'))
  try {
    const integrity = verifyCollaborationIntegrity(target.db, env.clock.value + 1000)
    assert.equal(integrity.ok, true)
    assert.ok(target.getConfig('projects', env.project.id)?.archivedAt)
    assert.ok(target.getConfig('iterations', env.iterationId))
    const service = new CollaborationService(target, { now: () => env.clock.value + 1000 })
    assert.equal(service.authenticate(guest.sessionToken), undefined)
    const currentCounts = counts({ ...env, service })
    assert.deepEqual(currentCounts, before)
    // 任务历史快照在归档与还原后仍可读取，关联保持原样。
    assert.ok(target.getRun(committed.taskId!))
    assert.equal(target.historyRuns(env.project.id, { limit: 10 }).items.some(item => item.id === committed.taskId), true)
    assert.equal(service.db.prepare("SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ? AND kind = 'task'").get(committedRequest.request.id)?.count, 1)
    assert.equal(service.db.prepare('SELECT COUNT(*) AS count FROM collab_progress_events WHERE request_id = ?').get(committedRequest.request.id)?.count, 0)
    // 还原后恢复项目并重新开放迭代，协作者可经恢复邀请继续读取原请求与附件。
    target.changeProject(env.project.id, 'restore')
    service.openIteration(env.iterationId, '集卡活动', '对外说明：奖励展示调整')
    const recovered = createGuest(service, env.iterationId, { name: '备份协作者', kind: 'recovery', guestId: guest.guest.id })
    const requests = service.listOwnRequests(recovered.sessionToken, env.iterationId)
    assert.deepEqual(new Set(requests.map(item => item.id)), new Set([pending.request.id, committedRequest.request.id]))
    assert.ok(service.getAttachment(recovered.sessionToken, pending.attachmentId).data.length > 0)
  } finally { target.close() }
})

test('旧数据库结构可读，生命周期归档与删除在兼容升级后生效', async t => {
  const env = setupCollaboration()
  env.store.close()
  const legacy = new Store(join(env.dir, 'legacy', 'workbench.sqlite'))
  let owner: CollaborationOwner | undefined
  t.after(async () => {
    await owner?.dispose()
    try { legacy.close() } catch {}
    env.cleanup()
  })
  legacy.db.exec(`CREATE TABLE collab_guests (id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, disabled_at INTEGER, last_ip TEXT NOT NULL DEFAULT '', last_seen_at INTEGER NOT NULL);
    CREATE TABLE collab_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO collab_guests (id, name, created_at, last_seen_at) VALUES ('legacy-guest', '旧协作者', 1, 1);`)
  owner = new CollaborationOwner(legacy)
  const project = legacy.saveConfig('projects', { name: '旧项目', directory: env.dir, description: '', testCommand: null })
  const iteration = legacy.saveConfig('iterations', { projectId: project.id, name: '旧迭代', description: '', active: true })
  assert.deepEqual(owner.service.listGuests().map(item => item.name), ['旧协作者'])
  assert.throws(() => legacy.deleteConfig('projects', project.id), /二次确认|delete_confirmation/)
  legacy.changeIteration(iteration.id, 'archive')
  assert.equal(legacy.changeIteration(iteration.id, 'restore').archivedAt, undefined)
  legacy.deleteConfig('iterations', iteration.id)
  assert.equal(legacy.getConfig('iterations', iteration.id), undefined)
})


test('最小同步生命周期接口：事件类型、失败回滚、释放与嵌套事务', async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store)
  t.after(async () => { await owner.dispose(); env.cleanup() })
  const events: string[] = []
  const unsubscribe = env.store.registerScopeLifecycle(event => {
    events.push(event.scope === 'iteration'
      ? `iteration:${event.action}:${event.iterationId}`
      : `project:${event.action}:${event.projectId}:${event.iterationIds.join(',')}`)
  })
  t.after(unsubscribe)

  env.store.changeIteration(env.iterationId, 'archive')
  env.store.changeIteration(env.iterationId, 'restore')
  assert.deepEqual(events, [`iteration:archive:${env.iterationId}`])
  env.store.changeProject(env.project.id, 'archive')
  assert.deepEqual(events.at(-1), `project:archive:${env.project.id}:${env.iterationId}`)
  env.store.changeProject(env.project.id, 'restore')
  const eventCountBeforeMissing = events.length
  env.store.deleteConfig('iterations', randomUUID())
  assert.equal(events.length, eventCountBeforeMissing)

  // 后续约束失败时，已执行的协作所有者写入与配置更新一并回滚。
  env.service.openIteration(env.iterationId, '集卡活动', '对外说明：奖励展示调整')
  const closeAuditBefore = Number(auditRows(env, 'iteration_close').count)
  const fail = env.store.registerScopeLifecycle(() => { throw new Error('约束失败') })
  assert.throws(() => env.store.changeIteration(env.iterationId, 'archive'), /约束失败/)
  fail()
  assert.equal(env.service.isIterationOpen(env.iterationId), true)
  assert.equal(env.store.getConfig('iterations', env.iterationId)?.archivedAt, undefined)
  assert.equal(Number(auditRows(env, 'iteration_close').count), closeAuditBefore)
  // 同步约束在事务内被调用；失败后只能以提交状态核对回滚，不存在提交后通知。
  assert.equal(events.length, 3)

  // 释放所有者后不再参与后续生命周期操作。
  await owner.dispose()
  const eventsBeforeDispose = events.length
  env.store.changeIteration(env.iterationId, 'archive')
  assert.equal(env.service.isIterationOpen(env.iterationId), true)
  env.store.deleteConfig('iterations', env.iterationId)
  assert.equal(env.service.isIterationOpen(env.iterationId), true)
  assert.deepEqual(events.slice(eventsBeforeDispose), [`iteration:archive:${env.iterationId}`, `iteration:delete:${env.iterationId}`])

  // 嵌套事务使用保存点：内层失败只回滚内层，外层失败回滚全部。
  const nested = env.store.saveConfig('projects', { name: '嵌套项目', directory: env.projectDirectory, description: '', testCommand: null })
  env.store.transaction(() => {
    env.store.saveConfig('projects', { ...nested, name: '外层修改' }, nested.id)
    assert.throws(() => env.store.transaction(() => {
      env.store.saveConfig('projects', { ...nested, name: '内层修改' }, nested.id)
      throw new Error('内层失败')
    }), /内层失败/)
  })
  assert.equal(env.store.getConfig('projects', nested.id)?.name, '外层修改')
  assert.throws(() => env.store.transaction(() => {
    env.store.saveConfig('projects', { ...nested, name: '外层失败' }, nested.id)
    throw new Error('外层失败')
  }), /外层失败/)
  assert.equal(env.store.getConfig('projects', nested.id)?.name, '外层修改')
})
