import assert from 'node:assert/strict'
import { createServer as createNetServer, type Server as NetServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { DatabaseSync } from 'node:sqlite'
import type { Iteration, Project, Run } from '../../shared/contracts.ts'
import type { TaskNotification } from '../../shared/task-notifications.ts'
import { Store } from '../../server/storage/index.ts'
import { savePreferences } from '../../server/preferences.ts'
import { CollaborationOwner, tryCreateCollaborationOwner } from '../../server/collaboration/owner.ts'
import { CollaborationError } from '../../server/collaboration/service.ts'
import { CollaborationNotices, type CollaborationNoticeMode } from '../../server/collaboration/notices.ts'
import { transfer, migrationLock } from '../../server/collaboration/migration.ts'
import { advance, linkTask } from '../../server/collaboration/progress.ts'
import { getMeta } from '../../server/collaboration/schema.ts'
import { SlidingWindowLimiter } from '../../server/collaboration/listener.ts'
import { createGuest, httpsRequest, setupCollaboration, solidPng } from './helpers.ts'
import { harness, serve } from '../../tests/support.ts'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function freePort(): Promise<number> {
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = address && typeof address !== 'string' ? address.port : 0
  await new Promise<void>(resolve => server.close(() => resolve()))
  assert.ok(port > 1024)
  return port
}

async function occupy(port: number): Promise<NetServer> {
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return server
}

const closeNet = (server: NetServer) => new Promise<void>(resolve => server.close(() => resolve()))

async function assertPortFree(port: number) {
  const probe = await occupy(port)
  await closeNet(probe)
}

function instrumentQueries(db: DatabaseSync) {
  let queries = 0
  const original = db.prepare.bind(db)
  ;(db as unknown as { prepare: typeof db.prepare }).prepare = ((...args: Parameters<typeof db.prepare>) => {
    queries++
    return original(...args)
  }) as typeof db.prepare
  return { count: () => queries, reset: () => { queries = 0 } }
}

function bytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function tableCounts(service: CollaborationOwner['service']) {
  const count = (table: string) => Number((service.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count)
  const meta = (prefix: string) => Number((service.db.prepare('SELECT COUNT(*) AS count FROM collab_meta WHERE key LIKE ?').get(prefix) as { count: number }).count)
  return {
    guests: count('collab_guests'), requests: count('collab_requests'), versions: count('collab_request_versions'),
    progress: count('collab_progress_events'), attachments: count('collab_attachments'), links: count('collab_links'),
    audit: count('collab_audit'), noticeMeta: meta('notice:%'),
  }
}

function insertProgress(db: DatabaseSync, requestId: string, revision: number, state: string, action = 'update', round = 0) {
  db.prepare(`INSERT INTO collab_progress_events
    (request_id,revision,round,state,action,note,instructions,links_json,attachment_ids_json,created_at,operation)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(requestId, revision, round, state, action, `说明 ${revision}`, '', '[]', '[]', Date.now() + revision, `op-${requestId}-${revision}`)
}

test('C7 capacity baseline: listing/pagination/reconnect on a large multi-collaborator dataset; data, permissions, subscriptions, and notices stay consistent after disable, re-enable, and rebuild', { timeout: 90_000 }, async t => {
  const env = setupCollaboration({ additionalIteration: { name: '二期迭代' } })
  const iteration1 = env.iterationId
  const iteration2 = 'iteration-two'
  let owner: CollaborationOwner | undefined
  let notices: CollaborationNotices | undefined
  let unsubscribeTopics: (() => void) | undefined
  t.after(async () => {
    try { unsubscribeTopics?.() } catch {}
    try { notices?.dispose() } catch {}
    try { await owner?.dispose() } catch {}
    env.cleanup()
  })

  owner = new CollaborationOwner(env.store)
  const service = owner.service
  const db = service.db
  const queries = instrumentQueries(db)
  const port = await freePort()
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port}`))

  // Synthetic scale: 6 collaborators, 2 iterations, 200 requests, 12-version heavy request with 60 progress events,
  // committed attachments and task links.
  const guestA = createGuest(service, iteration1, { name: '容量甲' })
  const guestB = createGuest(service, iteration1, { name: '容量乙' })
  const guestC = createGuest(service, iteration1, { name: '容量丙' })
  const guestD = createGuest(service, iteration1, { name: '容量丁' })
  const guestE = createGuest(service, iteration2, { name: '容量戊' })
  const guestF = createGuest(service, iteration2, { name: '容量己' })
  const guestTemp = createGuest(service, iteration1, { name: '容量临时', temporary: true })
  const resource = env.store.saveConfig('resources', {
    projectId: env.project.id, iterationId: iteration1, name: '容量需求依据', value: '参考资料', category: '需求', kind: 'text',
    fetch: false, accountId: '', prompt: '',
  })

  const png = await solidPng(6, 4)
  const pngBase64 = png.toString('base64')
  const attachments: string[] = []
  for (let index = 0; index < 7; index++) {
    env.clock.advance(5)
    const uploaded = await service.uploadAttachment(guestA.sessionToken, iteration1, { data: pngBase64, mimeType: 'image/png' })
    attachments.push(uploaded.id)
  }

  const submit = (guest: { sessionToken: string }, iterationId: string, prefix: string, index: number, attachmentId?: string) => {
    env.clock.advance(5)
    return service.submitRequest(guest.sessionToken, iterationId, {
      type: index % 2 ? 'defect' : 'requirement', title: `${prefix} ${index}`,
      description: `${prefix} 的详细描述 ${index} `.repeat(3), expectedResult: '期望结果',
      links: [`https://example.com/${prefix}/${index}`], clientRequestId: `${prefix}-${index}`,
      ...(attachmentId ? { attachmentIds: [attachmentId] } : {}),
    })
  }
  const requestsA = Array.from({ length: 40 }, (_, index) => submit(guestA, iteration1, '甲请求', index, attachments[index < 6 ? index : index === 28 ? 6 : undefined]))
  const requestsB = Array.from({ length: 40 }, (_, index) => submit(guestB, iteration1, '乙请求', index))
  const requestsC = Array.from({ length: 40 }, (_, index) => submit(guestC, iteration1, '丙请求', index))
  const requestsD = Array.from({ length: 40 }, (_, index) => submit(guestD, iteration1, '丁请求', index))
  const requestsE = Array.from({ length: 20 }, (_, index) => submit(guestE, iteration2, '戊请求', index))
  const requestsF = Array.from({ length: 20 }, (_, index) => submit(guestF, iteration2, '己请求', index))

  // Processed history for owner pagination.
  for (let index = 0; index < 24; index++) {
    db.prepare("UPDATE collab_requests SET status='rejected', external_note='已拒绝' WHERE id=?").run(requestsA[index]!.id)
  }
  for (let index = 0; index < 8; index++) {
    db.prepare("UPDATE collab_requests SET status='rejected', external_note='已拒绝' WHERE id=?").run(requestsB[index]!.id)
  }
  for (let index = 0; index < 4; index++) {
    db.prepare("UPDATE collab_requests SET status='withdrawn' WHERE id=?").run(requestsC[index]!.id)
  }

  // Heavy request: 12 versions and 60 progress events, with an attachment on the versioned request.
  const heavyId = requestsA[28]!.id
  db.prepare("UPDATE collab_requests SET status='approved', current_version=12, element_ids_json=?, updated_at=? WHERE id=?")
    .run(JSON.stringify([resource.id]), env.clock.value + 1000, heavyId)
  for (let version = 2; version <= 12; version++) {
    db.prepare(`INSERT INTO collab_request_versions
      (request_id,version,title,description,expected_result,links_json,attachment_ids_json,created_at)
      VALUES (?,?,?,?,?,?,?,?)`)
      .run(heavyId, version, `甲重型版本 ${version}`, '重型历史描述', '重型期望', '[]', version === 1 ? JSON.stringify([attachments[6]!]) : '[]', env.clock.value + version)
  }
  for (let revision = 1; revision <= 60; revision++) {
    insertProgress(db, heavyId, revision, revision === 60 ? 'needs_followup' : revision % 2 ? 'processing' : 'needs_followup', revision === 60 ? 'feedback' : 'update')
  }
  for (const index of [24, 25, 26, 27, 29, 30, 31, 32]) {
    const request = requestsA[index]!
    db.prepare("UPDATE collab_requests SET status='approved' WHERE id=?").run(request.id)
    insertProgress(db, request.id, 1, 'needs_followup', 'feedback')
  }

  // Real task link plus cloned linked tasks, preserving referential scope (same project and iteration).
  const commitRequest = requestsA[36]!
  const commitVersion = service.requestVersions(commitRequest.id)[0]!
  const commitGoal = [commitVersion.description, commitVersion.expectedResult, ...commitVersion.links].filter(Boolean).join('\n')
  const preview = await owner.action('preview', {
    requestId: commitRequest.id, version: 1,
    task: { goal: commitGoal, engineId: env.engineId, skills: [], instructions: [], includeAttachmentIds: [], append: false, readOnly: false },
    elements: [],
  }, env.preferences) as { token: string }
  const committed = await owner.action('commit', { token: preview.token, externalNote: '已受理', internalNote: '' }, env.preferences) as { taskId: string }
  const taskId = committed.taskId
  assert.ok(env.store.getRun(taskId))
  const savedRun = env.store.getRun(taskId)!
  for (let index = 0; index < 4; index++) {
    const target = requestsA[32 + index]!
    if (target.id === commitRequest.id) continue
    db.prepare("UPDATE collab_requests SET status='approved' WHERE id=?").run(target.id)
    const clone: Run = { ...savedRun, id: randomUUID(), title: `容量关联任务 ${index}`, collaboration: undefined }
    env.store.saveRun(clone, true, true)
    linkTask(service, target.id, clone.id)
  }
  assert.equal(getMeta(db, `notice:${requestsA[39]!.id}:pending:1`), undefined)

  const sample = {
    guests: 7, iterations: 2, requests: 200, rejectedOrWithdrawn: 36,
    heavyVersions: 12, heavyProgressEvents: 60, attachments: 7, taskLinks: 5,
  }
  assert.equal(tableCounts(service).guests, sample.guests)
  assert.equal(tableCounts(service).requests, sample.requests)
  assert.equal(tableCounts(service).attachments, sample.attachments)
  assert.ok(tableCounts(service).links >= sample.taskLinks)

  const memory = () => {
    const usage = process.memoryUsage()
    return { rssBytes: usage.rss, heapUsedBytes: usage.heapUsed }
  }
  const op = <T>(fn: () => T) => {
    queries.reset()
    const started = performance.now()
    const value = fn()
    const ms = Number((performance.now() - started).toFixed(2))
    return { value, ms, queries: queries.count(), bytes: bytes(value) }
  }
  const httpList = async (offset: number, limit = 25) => {
    const status = owner!.status()
    const started = performance.now()
    const response = await httpsRequest({
      port, hostHeader: `127.0.0.1:${port}`, ca: status.tls!.certificate,
      path: `/collab-api/iterations/${encodeURIComponent(iteration1)}/requests?limit=${limit}&offset=${offset}`,
      headers: { Cookie: `__Host-octoday_collab_session=${guestA.sessionToken}`, Connection: 'close' },
    })
    return { status: response.status, ms: Number((performance.now() - started).toFixed(2)), bytes: response.body.length, count: response.json<unknown[]>().length }
  }
  const subscriptionCounts = () => ({
    workspaceListeners: (env.store.changes as unknown as { listeners: Set<unknown> }).listeners.size,
    scopeListeners: (env.store as unknown as { scopeLifecycle: Set<unknown> }).scopeLifecycle.size,
    pendingNotices: notices?.pendingDeliveries ?? 0,
  })

  const measurePhase = async () => {
    const listPage = op(() => service.listOwnRequests(guestA.sessionToken, iteration1, undefined, { limit: 25, offset: 10 }))
    const listFull = op(() => service.listOwnRequests(guestA.sessionToken, iteration1))
    const reconnect = op(() => service.listOwnRequests(guestA.sessionToken, iteration1, undefined, { limit: 25, offset: 10 }))
    const detail = op(() => service.getOwnRequest(guestA.sessionToken, heavyId))
    const statusList0 = op(() => owner!.status(iteration1, new URLSearchParams('view=list&page=0')))
    const statusList1 = op(() => owner!.status(iteration1, new URLSearchParams('view=list&page=1')))
    const statusSummary = op(() => owner!.status(iteration1, new URLSearchParams('view=summary')))
    const statusDetail = op(() => owner!.status(iteration1, new URLSearchParams(`view=detail&requestId=${heavyId}`)))
    const statusDefault = op(() => owner!.status(iteration1))
    const pending = op(() => owner!.pending())
    const guests = op(() => service.listGuests(iteration1))
    queries.reset()
    const attachmentStarted = performance.now()
    const attachment = service.getAttachment(guestA.sessionToken, attachments[0]!)
    const attachmentMs = Number((performance.now() - attachmentStarted).toFixed(2))
    const attachmentQueries = queries.count()
    const httpPage = await httpList(10)
    const httpReconnect = await httpList(10)
    assert.deepEqual(listPage.value.map(item => item.id), reconnect.value.map(item => item.id))
    assert.equal(listFull.value.length, 40)
    assert.equal(detail.value.versions.length, 12)
    assert.equal(detail.value.versions[0]?.attachmentIds.includes(attachments[6]!), true)
    assert.equal(statusList0.value.requestCount, 160)
    assert.equal(statusList0.value.processedCount, 36)
    assert.equal(statusSummary.value.iterations[0]?.pending, statusList0.value.iterations[0]?.pending)
    assert.equal(statusDetail.value.requests[0]?.events.length, 60)
    assert.equal(pending.value.filter(item => item.iterationId === iteration1).length, statusSummary.value.iterations[0]?.pending)
    assert.ok(attachment.data.length > 0)
    assert.equal(httpPage.status, 200)
    assert.deepEqual(httpReconnect.count, httpPage.count)
    assert.equal(listPage.value.length, 25)
    return {
      ms: {
        listFull: listFull.ms, listPage: listPage.ms, reconnect: reconnect.ms, detail: detail.ms,
        statusList0: statusList0.ms, statusList1: statusList1.ms, statusDefault: statusDefault.ms,
        statusSummary: statusSummary.ms, statusDetail: statusDetail.ms, pending: pending.ms,
        guests: guests.ms, attachment: attachmentMs, httpPage: httpPage.ms, httpReconnect: httpReconnect.ms,
      },
      queries: {
        listFull: listFull.queries, listPage: listPage.queries, reconnect: reconnect.queries, detail: detail.queries,
        statusList0: statusList0.queries, statusList1: statusList1.queries, statusDefault: statusDefault.queries,
        statusSummary: statusSummary.queries, statusDetail: statusDetail.queries, pending: pending.queries,
        guests: guests.queries, attachment: attachmentQueries,
      },
      responseBytes: {
        listFull: listFull.bytes, listPage: listPage.bytes, detail: detail.bytes, statusList0: statusList0.bytes,
        statusSummary: statusSummary.bytes, statusDetail: statusDetail.bytes, pending: pending.bytes,
        guests: guests.bytes, attachment: attachment.data.length, httpPage: httpPage.bytes,
      },
      counts: {
        ownRequests: listFull.value.length, pageItems: listPage.value.length, pending: pending.value.length,
        guests: guests.value.length, heavyVersions: detail.value.versions.length, heavyEvents: statusDetail.value.requests[0]?.events.length,
        httpPage: httpPage.count,
        links: Number((db.prepare('SELECT COUNT(*) AS count FROM collab_links').get() as { count: number }).count),
      },
      memory: memory(),
      subscriptions: subscriptionCounts(),
    }
  }

  const enabled = await measurePhase()

  // Notification bridge (in-memory record mode: no desktop or OS delivery).
  const deliveries: TaskNotification[] = []
  const mode = { value: 'record' as CollaborationNoticeMode }
  notices = new CollaborationNotices({
    mode: () => mode.value, language: () => 'zh-CN', deliver: notice => { deliveries.push(notice) },
    now: () => env.clock.value, environment: () => ({}),
  })
  notices.attach(owner)
  const topics: string[][] = []
  unsubscribeTopics = env.store.changes.subscribe(list => topics.push([...list]))
  await delay(350)
  topics.length = 0
  const emitPending = (requestId: string, version = 1, phase = 'pending') => {
    ;(owner as unknown as { emitPending: (i: string, r: string, v: number, p?: string) => void })
      .emitPending(iteration1, requestId, version, phase)
  }
  const attentionCount = () => topics.flat().filter(topic => topic === 'attention').length
  const notifyRequest = requestsB[30]!
  emitPending(notifyRequest.id)
  emitPending(notifyRequest.id)
  await delay(380)
  assert.equal(deliveries.length, 1)
  assert.equal(attentionCount(), 1)
  const noticeKey = `notice:${notifyRequest.id}:pending:1`
  assert.equal(getMeta(db, noticeKey), '1')

  // Disable: listener stops, port closes, history and ordinary task operations remain available.
  const beforeDisable = tableCounts(service)
  await owner.stop()
  assert.equal(owner.status().url, undefined)
  await assertPortFree(port)
  const offlineRun: Run = { ...savedRun, id: randomUUID(), title: '停用期间普通任务', collaboration: undefined }
  env.store.saveRun(offlineRun, true, true)
  assert.ok(env.store.getRun(offlineRun.id))
  assert.equal(env.store.getConfig('projects', env.project.id)?.id, env.project.id)
  assert.deepEqual(tableCounts(service), beforeDisable)
  const stoppedList = service.listOwnRequests(guestA.sessionToken, iteration1)
  assert.equal(stoppedList.length, 40)
  assert.equal(service.getAttachment(guestA.sessionToken, attachments[0]!).data.length, enabled.responseBytes.attachment)
  const disabled = {
    listener: { url: owner.status().url ?? null, portFree: true },
    dataRetained: { requests: stoppedList.length, attachmentBytes: enabled.responseBytes.attachment },
    ordinaryTaskCreated: env.store.getRun(offlineRun.id)?.status,
    memory: memory(),
    subscriptions: subscriptionCounts(),
  }

  // Re-enable the same owner on the same port: data, sessions and subscriptions recover; same notice key is not redelivered.
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port}`))
  emitPending(notifyRequest.id)
  await delay(380)
  assert.equal(deliveries.length, 1)
  assert.equal(attentionCount(), 1)
  const secondNotifyRequest = requestsB[31]!
  emitPending(secondNotifyRequest.id)
  await delay(380)
  assert.equal(deliveries.length, 2)
  assert.equal(attentionCount(), 2)
  const reenabled = await measurePhase()
  assert.deepEqual(reenabled.queries, enabled.queries)
  assert.deepEqual(reenabled.counts, enabled.counts)
  assert.equal(reenabled.responseBytes.listFull, enabled.responseBytes.listFull)
  assert.equal(reenabled.responseBytes.statusList0, enabled.responseBytes.statusList0)

  // Recreate the owner (process restart semantics): persistent session survives, temporary session is revoked,
  // notice metadata and history stay, and a fresh notice bridge does not duplicate a delivered notice.
  const reenabledCounts = tableCounts(service)
  await owner.dispose()
  await assertPortFree(port)
  notices.dispose()
  notices = undefined
  owner = new CollaborationOwner(env.store)
  assert.equal(owner.noticeSent(noticeKey), true)
  assert.ok(owner.service.authenticate(guestA.sessionToken))
  assert.equal(owner.service.authenticate(guestTemp.sessionToken), undefined)
  assert.deepEqual(tableCounts(owner.service), reenabledCounts)
  assert.equal(owner.source(taskId)?.id, commitRequest.id)
  assert.ok((owner.snapshot(commitRequest.id)?.tasks.length ?? 0) >= 1)
  assert.equal(owner.service.getAttachment(guestA.sessionToken, attachments[0]!).data.length, enabled.responseBytes.attachment)
  const newDeliveries: TaskNotification[] = []
  notices = new CollaborationNotices({
    mode: () => 'record', language: () => 'zh-CN', deliver: notice => { newDeliveries.push(notice) },
    now: () => env.clock.value, environment: () => ({}),
  })
  notices.attach(owner)
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port}`))
  ;(owner as unknown as { emitPending: (i: string, r: string, v: number, p?: string) => void })
    .emitPending(iteration1, notifyRequest.id, 1, 'pending')
  await delay(380)
  assert.equal(newDeliveries.length, 0)
  assert.equal(deliveries.length, 2)
  const recreatedMetrics = await measurePhase()
  assert.deepEqual(recreatedMetrics.counts, enabled.counts)
  assert.equal(recreatedMetrics.responseBytes.listFull, enabled.responseBytes.listFull)
  assert.deepEqual(recreatedMetrics.queries, enabled.queries)

  const summary = {
    scene: '4B-capacity',
    sample, enabled, disabled, reenabled, recreated: recreatedMetrics,
    notifications: {
      delivered: deliveries.length, deliveredAfterRecreate: newDeliveries.length,
      attentionEvents: attentionCount(), metaKeys: tableCounts(owner.service).noticeMeta,
      mode: 'record(in-memory, no OS delivery)',
    },
    memoryDeltaBytes: recreatedMetrics.memory.heapUsedBytes - enabled.memory.heapUsedBytes,
    subscriptions: { enabled: enabled.subscriptions, disabled: disabled.subscriptions, reenabled: reenabled.subscriptions, recreated: recreatedMetrics.subscriptions },
  }
  t.diagnostic(JSON.stringify(summary))
  console.log(JSON.stringify(summary))
})

test('C7 lifecycle: repeated initialization, start/stop, and disposal leave no stray listeners, timers, subscriptions, or ports', { timeout: 60_000 }, async t => {
  const env = setupCollaboration()
  const baselineListeners = (env.store.changes as unknown as { listeners: Set<unknown> }).listeners.size
  const baselineScope = (env.store as unknown as { scopeLifecycle: Set<unknown> }).scopeLifecycle.size
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const activeIntervals = new Set<unknown>()
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const handle = originalSetInterval(...args)
    activeIntervals.add(handle)
    return handle
  }) as typeof setInterval
  globalThis.clearInterval = ((handle: unknown) => {
    activeIntervals.delete(handle)
    return originalClearInterval(handle as never)
  }) as typeof clearInterval
  t.after(async () => {
    try { await activeOwner?.dispose() } catch {}
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
    env.cleanup()
  })

  const memoryBefore = process.memoryUsage().heapUsed
  const port = await freePort()
  const cycles = 5
  let activeOwner: CollaborationOwner | undefined
  for (let cycle = 0; cycle < cycles; cycle++) {
    const created = tryCreateCollaborationOwner(env.store)
    assert.equal(created.ok, true, `cycle ${cycle}`)
    if (!created.ok) throw new Error(created.error)
    const owner = created.owner
    activeOwner = owner
    assert.equal((env.store.changes as unknown as { listeners: Set<unknown> }).listeners.size, baselineListeners + 1)
    assert.equal((env.store as unknown as { scopeLifecycle: Set<unknown> }).scopeLifecycle.size, baselineScope + 1)
    assert.throws(() => new CollaborationOwner(env.store), (error: unknown) =>
      error instanceof CollaborationError && error.code === 'collaboration_initialized')

    const noticeBridge = new CollaborationNotices({ mode: () => 'silent', language: () => 'zh-CN', deliver: () => {} })
    for (let repeat = 0; repeat < 3; repeat++) {
      noticeBridge.attach(owner)
      assert.equal(noticeBridge.pendingDeliveries, 0)
      noticeBridge.detach(owner)
    }
    noticeBridge.dispose()

    await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
    const status = owner.status()
    assert.ok(status.url?.endsWith(`:${port}`))
    const check = await httpsRequest({ port, hostHeader: `127.0.0.1:${port}`, ca: status.tls!.certificate, path: '/check', headers: { Connection: 'close' } })
    assert.equal(check.status, 200)
    await owner.stop()
    assert.equal(owner.status().url, undefined)
    await assertPortFree(port)

    // Start/stop a second time on the same owner and same port.
    await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
    assert.ok(owner.status().url?.endsWith(`:${port}`))
    await owner.stop()
    await assertPortFree(port)

    await owner.dispose()
    activeOwner = undefined
    assert.equal((env.store.changes as unknown as { listeners: Set<unknown> }).listeners.size, baselineListeners)
    assert.equal((env.store as unknown as { scopeLifecycle: Set<unknown> }).scopeLifecycle.size, baselineScope)
    assert.equal(activeIntervals.size, 0, `cycle ${cycle} intervals`)
    assert.equal((owner as unknown as { pendingHandler?: unknown }).pendingHandler, undefined)
    await assertPortFree(port)
  }
  const memoryAfter = process.memoryUsage().heapUsed
  const summary = {
    scene: '4B-lifecycle-cycles', cycles, startsPerOwner: 2, baselineListeners, baselineScope,
    residual: {
      listeners: (env.store.changes as unknown as { listeners: Set<unknown> }).listeners.size - baselineListeners,
      scope: (env.store as unknown as { scopeLifecycle: Set<unknown> }).scopeLifecycle.size - baselineScope,
      intervals: activeIntervals.size,
    },
    memoryDeltaBytes: memoryAfter - memoryBefore,
  }
  t.diagnostic(JSON.stringify(summary))
  console.log(JSON.stringify(summary))
  assert.ok(memoryAfter - memoryBefore < 64 * 1024 * 1024, JSON.stringify(summary))
})

test('C7 repeated directory switching: old port closes and old database releases; history, links, and notice metadata stay intact and old credentials are invalidated', { timeout: 60_000 }, async t => {
  const env = setupCollaboration()
  let owner: CollaborationOwner | undefined
  let target1: Store | undefined
  let target2: Store | undefined
  t.after(async () => {
    try { await owner?.dispose() } catch {}
    try { target2?.close() } catch {}
    try { target1?.close() } catch {}
    env.cleanup()
  })
  owner = new CollaborationOwner(env.store)
  const service = owner.service
  const guest = createGuest(service, env.iterationId, { name: '切换协作者' })
  const temporary = createGuest(service, env.iterationId, { name: '切换临时协作者', temporary: true })
  const png = await solidPng(6, 4)
  const upload = await service.uploadAttachment(guest.sessionToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const request = service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: '切换前请求', description: '切换后应保留的详细内容', expectedResult: '期望结果',
    links: ['https://example.com/switch'], attachmentIds: [upload.id],
  })
  const requestVersion = service.requestVersions(request.id)[0]!
  const requestGoal = [requestVersion.description, requestVersion.expectedResult, ...requestVersion.links].filter(Boolean).join('\n')
  const preview = await owner.action('preview', {
    requestId: request.id, version: 1,
    task: { goal: requestGoal, engineId: env.engineId, skills: [], instructions: [], includeAttachmentIds: [], append: false, readOnly: false },
    elements: [],
  }, env.preferences) as { token: string }
  const committed = await owner.action('commit', { token: preview.token, externalNote: '已受理', internalNote: '' }, env.preferences) as { taskId: string }
  const taskId = committed.taskId
  await advance(service, request.id, { action: 'deliver', revision: 0, operation: randomUUID(), note: '首次交付' }, { owner: true })
  owner.recordNotice('notice:switch-preserved')
  const before = tableCounts(service)

  const port1 = await freePort()
  await owner.action('start', { host: '127.0.0.1', port: port1, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port1}`))
  await owner.stop()
  await assertPortFree(port1)
  await owner.dispose()
  await assert.rejects(owner.action('progress', { requestId: request.id }, env.preferences), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'collaboration_stopped')
  const sourceDirectory = env.store.dataDirectory

  const switchDirectory = (source: Store, directory: string, preferencesFile: string) => {
    mkdirSync(directory, { recursive: true })
    savePreferences(preferencesFile, env.preferences)
    return transfer(source, directory, preferencesFile + '.transfer',
      () => savePreferences(preferencesFile, { ...env.preferences, dataDirectory: directory }))
  }

  const target1Directory = join(env.dir, 'switch-target-1')
  target1 = switchDirectory(env.store, target1Directory, join(env.dir, 'switch-preferences-1.json'))
  assert.ok(migrationLock(env.store))
  env.store.close()
  assert.equal(env.store.db.isOpen, false)

  owner = new CollaborationOwner(target1)
  assert.deepEqual(tableCounts(owner.service), before)
  assert.equal(owner.noticeSent('notice:switch-preserved'), true)
  assert.equal(owner.service.authenticate(guest.sessionToken), undefined)
  assert.equal(owner.service.authenticate(temporary.sessionToken), undefined)
  assert.equal(owner.service.requestVersions(request.id)[0]?.title, '切换前请求')
  assert.equal(owner.source(taskId)?.id, request.id)
  assert.ok((owner.snapshot(request.id)?.tasks.length ?? 0) >= 1)
  assert.equal(owner.service.db.prepare('SELECT COUNT(*) AS count FROM collab_progress_events WHERE request_id = ?').get(request.id)?.count, 1)
  const recovered1 = createGuest(owner.service, env.iterationId, { name: '恢复一号', kind: 'recovery', guestId: guest.guest.id })
  assert.equal(owner.service.listOwnRequests(recovered1.sessionToken, env.iterationId).length, 1)
  assert.equal(owner.service.getAttachment(recovered1.sessionToken, upload.id).data.length, upload.bytes)

  const port2 = await freePort()
  await owner.action('start', { host: '127.0.0.1', port: port2, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port2}`))
  const check2 = await httpsRequest({ port: port2, hostHeader: `127.0.0.1:${port2}`, ca: owner.status().tls!.certificate, path: '/check' })
  assert.equal(check2.status, 200)
  await owner.stop()
  await assertPortFree(port1)
  await assertPortFree(port2)
  const beforeSecond = tableCounts(owner.service)
  await owner.dispose()

  const target2Directory = join(env.dir, 'switch-target-2')
  target2 = switchDirectory(target1, target2Directory, join(env.dir, 'switch-preferences-2.json'))
  const target1Protected = !!migrationLock(target1)
  assert.equal(target1Protected, true)
  target1.close()
  assert.equal(target1.db.isOpen, false)
  owner = new CollaborationOwner(target2)
  assert.deepEqual(tableCounts(owner.service), beforeSecond)
  assert.equal(owner.noticeSent('notice:switch-preserved'), true)
  assert.equal(owner.source(taskId)?.id, request.id)
  assert.ok((owner.snapshot(request.id)?.tasks.length ?? 0) >= 1)
  assert.equal(owner.service.authenticate(recovered1.sessionToken), undefined)
  assert.equal(owner.service.db.prepare('SELECT COUNT(*) AS count FROM collab_meta WHERE key = ?').get('notice:switch-preserved')?.count, 1)
  const recovered2 = createGuest(owner.service, env.iterationId, { name: '恢复二号', kind: 'recovery', guestId: guest.guest.id })
  assert.equal(owner.service.listOwnRequests(recovered2.sessionToken, env.iterationId).length, 1)
  assert.equal(owner.service.getAttachment(recovered2.sessionToken, upload.id).data.length, upload.bytes)

  const summary = {
    scene: '4B-directory-switch', switches: 2, tables: before,
    ports: { port1, port2, freed: true }, oldDatabasesClosed: true,
    preserved: { noticeMeta: true, taskLinks: true, progressEvents: 1, attachmentBytes: upload.bytes },
    oldCredentialsRejected: true, lastSourceProtected: target1Protected, sourceDirectory,
  }
  t.diagnostic(JSON.stringify(summary))
  console.log(JSON.stringify(summary))
})

test('C7 rate limiter capacity: expired sessions and IP buckets are cleaned while staying bounded, without weakening current-window limiting', () => {
  const limiter = new SlidingWindowLimiter()
  const start = 1_000_000
  for (let index = 0; index < 3000; index++) assert.equal(limiter.check(`session:${index}`, 10, start), true)
  assert.equal(limiter.size, 3000)
  for (let index = 0; index < 9; index++) assert.equal(limiter.check('session:0', 10, start), true)
  assert.equal(limiter.check('session:0', 10, start), false)
  assert.equal(limiter.check('session:0', 10, start + 59_000), false)
  const later = start + 61_000
  assert.equal(limiter.check('session:fresh', 10, later), true)
  const afterSweep = limiter.size
  assert.equal(afterSweep, 1)
  assert.equal(limiter.check('session:0', 10, later), true)
  const disabled = new SlidingWindowLimiter()
  assert.equal(disabled.check('session:ignored', 0, start), true)
  assert.equal(disabled.size, 0)
  const summary = { scene: '4B-limiter-capacity', inserted: 3000, afterSweep, afterReadmit: limiter.size, disabledTracked: disabled.size }
  console.log(JSON.stringify(summary))
})

async function waitFor(predicate: () => boolean, timeoutMs = 5000, message = 'timed out waiting for condition') {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message)
    await delay(25)
  }
}

async function openNoticeEvents(app: Awaited<ReturnType<typeof serve>>) {
  const client = randomUUID()
  const controller = new AbortController()
  const events: Array<{ event: string; data: unknown }> = []
  const response = await app.managerFetch(`${app.baseUrl}/api/task-notifications/events?client=${client}`, { signal: controller.signal })
  assert.equal(response.status, 200)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        for (let index = buffer.indexOf('\n\n'); index >= 0; index = buffer.indexOf('\n\n')) {
          const block = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          let event = 'message'
          let data = ''
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) data += line.slice(6)
          }
          if (data) events.push({ event, data: JSON.parse(data) })
        }
      }
    } catch { /* stream ended by teardown */ }
  })()
  return { events, close() { controller.abort(); void reader.cancel().catch(() => {}) } }
}

function guestRequest(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  return httpsRequest({
    port, hostHeader: `127.0.0.1:${port}`, path, method: options.method ?? 'GET',
    rejectUnauthorized: false, ca: '',
    headers: {
      Connection: 'close',
      ...(options.headers ?? {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
    },
    ...(body === undefined ? {} : { body }),
  })
}

function storeCookies(response: { rawCookies: string[] }, cookies: Record<string, string>) {
  for (const raw of response.rawCookies) {
    const first = raw.split(';')[0] ?? ''
    const index = first.indexOf('=')
    if (index > 0) cookies[first.slice(0, index).trim()] = decodeURIComponent(first.slice(index + 1).trim())
  }
}

test('C7 recovery degradation: when collaboration is stopped or fails to start, ordinary tasks and workspace APIs stay available; after recovery, data and subscriptions work normally with no real notifications', { timeout: 90_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, { OCTODAY_TEST_DESKTOP_LOG: desktopLog })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const stream = await openNoticeEvents(app)
  t.after(() => stream.close())
  await waitFor(() => stream.events.some(event => event.event === 'notices'), 5000, 'workspace event stream was not established')
  const project = await app.api<Project>('/config/projects', 'POST', { name: '恢复项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '恢复迭代' })
  const resource = await app.api('/config/resources', 'POST', {
    projectId: project.id, iterationId: iteration.id, name: '恢复资料', category: '需求', kind: 'text', value: '内容',
    prompt: '', fetch: false, accountId: '',
  })
  const normalRun = () => app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: 'cursor-default', goal: '普通任务', start: false,
  })
  const firstRun = await normalRun()
  assert.equal(firstRun.status, 'saved')
  const port1 = await freePort()
  await app.api('/collaboration/start', 'POST', { host: '127.0.0.1', port: port1, dns: '' })
  await app.api('/collaboration/open', 'POST', { iterationId: iteration.id, title: '恢复公开名称', description: '恢复说明' })
  const { link } = await app.api<{ link: string }>('/collaboration/invite', 'POST', { iterationId: iteration.id })
  const inviteToken = link.split('/invite/')[1]!
  const cookies: Record<string, string> = {}
  storeCookies(await guestRequest(port1, `/invite/${inviteToken}`), cookies)
  const headers = () => ({
    Cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; '),
    'X-Collab-CSRF': cookies['__Host-octoday_collab_csrf'] ?? '',
  })
  const redeemed = await guestRequest(port1, `/collab-api/invitation/${inviteToken}/redeem`, {
    method: 'POST', headers: headers(), body: { action: 'new', name: '恢复协作者' },
  })
  assert.equal(redeemed.status, 200, redeemed.text)
  storeCookies(redeemed, cookies)
  const submitted = await guestRequest(port1, `/collab-api/iterations/${iteration.id}/requests`, {
    method: 'POST', headers: headers(), body: { type: 'requirement', title: '恢复协作请求', description: '内容', clientRequestId: 'recovery-request-1' },
  })
  assert.equal(submitted.status, 201, submitted.text)
  const requestId = submitted.json<{ id: string }>().id
  await waitFor(() => stream.events.some(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention')), 5000, 'collaboration pending refresh was not received')
  assert.ok((await app.api<Array<{ id: string }>>('/collaboration/pending')).some(item => item.id === requestId))
  assert.equal((await app.api<{ bytes: number }>('/collaboration/storage')).bytes, 0)

  // Stop: the LAN port closes, workbench APIs and ordinary tasks continue, history remains readable.
  await app.api('/collaboration/stop', 'POST', {})
  const statusStopped = await app.api<{ url?: string; bytes: number }>('/collaboration/status')
  assert.equal(statusStopped.url, undefined)
  await assertPortFree(port1)
  const runWhileStopped = await normalRun()
  assert.equal(runWhileStopped.status, 'saved')
  assert.equal((await app.api<{ id: string }>(`/runs/${runWhileStopped.id}`)).goal, '普通任务')
  assert.ok((await app.api<{ projects: Project[] }>('/catalog')).projects.some(item => item.id === project.id))
  const stoppedList = await app.api<{ requestCount: number; requests: Array<{ id: string }> }>(`/collaboration/status?iterationId=${iteration.id}&view=list&page=0`)
  assert.equal(stoppedList.requestCount, 1)
  assert.equal(stoppedList.requests[0]?.id, requestId)
  assert.ok((await app.api<Array<{ id: string }>>('/collaboration/pending')).some(item => item.id === requestId))

  // Port conflict: start fails cleanly, the workbench and ordinary tasks remain available, pending data stays.
  const blocker = await occupy(await freePort())
  const blockedPort = (blocker.address() as { port: number }).port
  const conflict = await app.managerFetch(`${app.baseUrl}/api/collaboration/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host: '127.0.0.1', port: blockedPort, dns: '' }),
  })
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json() as { code: string }).code, 'collaboration_port')
  await closeNet(blocker)
  assert.equal((await app.api<{ url?: string }>('/collaboration/status')).url, undefined)
  const runWhileBlocked = await normalRun()
  assert.equal(runWhileBlocked.status, 'saved')
  assert.ok((await app.api<Array<{ id: string }>>('/collaboration/pending')).some(item => item.id === requestId))

  // Re-enable on the same port: guest session, data, pending count and ordinary task API are intact.
  await app.api('/collaboration/start', 'POST', { host: '127.0.0.1', port: port1, dns: '' })
  const statusRestarted = await app.api<{ url?: string }>('/collaboration/status')
  assert.ok(statusRestarted.url?.endsWith(`:${port1}`))
  const session = await guestRequest(port1, '/collab-api/session', { headers: headers() })
  assert.equal(session.status, 200, session.text)
  assert.equal(session.json<{ guest: { name: string } }>().guest.name, '恢复协作者')
  const ownList = await guestRequest(port1, `/collab-api/iterations/${iteration.id}/requests?limit=10&offset=0`, { headers: headers() })
  assert.equal(ownList.status, 200, ownList.text)
  assert.equal(ownList.json<Array<{ id: string }>>()[0]?.id, requestId)
  const runAfterRestart = await normalRun()
  assert.equal(runAfterRestart.status, 'saved')
  assert.equal((await app.api<{ requests: Array<{ id: string }> }>(`/collaboration/status?iterationId=${iteration.id}&view=detail&requestId=${requestId}`)).requests[0]?.id, requestId)

  // Repeated stop/start cycles release the port each time without duplicate registration or residual pending data.
  for (let cycle = 0; cycle < 3; cycle++) {
    await app.api('/collaboration/stop', 'POST', {})
    assert.equal((await app.api<{ url?: string }>('/collaboration/status')).url, undefined)
    await assertPortFree(port1)
    await app.api('/collaboration/start', 'POST', { host: '127.0.0.1', port: port1, dns: '' })
    assert.ok((await app.api<{ url?: string }>('/collaboration/status')).url?.endsWith(`:${port1}`))
  }
  const finalList = await guestRequest(port1, `/collab-api/iterations/${iteration.id}/requests?limit=10&offset=0`, { headers: headers() })
  assert.equal(finalList.status, 200)
  assert.equal(finalList.json<Array<{ id: string }>>().length, 1)

  // N01: the default test instance is silent; no real desktop call or simulated delivery record exists.
  assert.equal((await app.api<{ bytes: number }>('/collaboration/storage')).bytes, 0)
  assert.equal(existsSync(desktopLog), false)
  assert.equal(silentNotificationLog(app), 0)
  const attentionEvents = stream.events.filter(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention')).length
  assert.ok(attentionEvents >= 1)
  stream.close()
  await delay(50)
  const summary = {
    scene: '4B-degrade-recovery', port: port1,
    phases: {
      stopped: { url: null, portFree: true, requestCount: 1, runStatus: runWhileStopped.status },
      startFailure: { code: 'collaboration_port', url: null, runStatus: runWhileBlocked.status },
      restarted: { urlPresent: true, sessionStatus: session.status, ownRequests: 1, runStatus: runAfterRestart.status },
      repeatedCycles: 3,
    },
    notifications: { mode: app.notificationMode, desktopLogExists: existsSync(desktopLog), logRecords: silentNotificationLog(app) },
    subscriptions: { sseStreams: 1, attentionEvents, closed: true },
  }
  t.diagnostic(JSON.stringify(summary))
  console.log(JSON.stringify(summary))
})

function silentNotificationLog(app: { notificationLogPath?: string }) {
  try {
    if (!app.notificationLogPath || !existsSync(app.notificationLogPath)) return 0
    return readFileSync(app.notificationLogPath, 'utf8').split('\n').filter(Boolean).length
  } catch { return 0 }
}
