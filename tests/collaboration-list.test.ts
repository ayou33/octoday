import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { CollaborationOwner } from '../server/collaboration/owner.ts'
import { CollaborationNotices, type CollaborationNoticeMode } from '../server/collaboration/notices.ts'
import { advance } from '../server/collaboration/progress.ts'
import { startCollaborationListener } from '../server/collaboration/listener.ts'
import { taskNoticeEvents } from '../server/http/respond.ts'
import type { TaskNotification } from '../shared/task-notifications.ts'
import { createLocalCa, issueServiceCertificate } from '../verification/collaboration/tls.ts'
import { createGuest, httpsRequest, setupCollaboration } from '../verification/collaboration/helpers.ts'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Chinese fixture text stays Chinese to keep serialized payload byte baselines
// stable and to exercise localized collaboration errors and notes.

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

function measure<T>(fn: () => T) {
  const started = performance.now()
  const value = fn()
  return { value, ms: Number((performance.now() - started).toFixed(2)), bytes: bytes(value) }
}

function setMetaValue(db: DatabaseSync, key: string, value: string) {
  db.prepare('INSERT OR REPLACE INTO collab_meta (key, value) VALUES (?, ?)').run(key, value)
}

function insertProgress(db: DatabaseSync, requestId: string, revision: number, state: string, action = 'update', round = 0) {
  db.prepare(`INSERT INTO collab_progress_events
    (request_id,revision,round,state,action,note,instructions,links_json,attachment_ids_json,created_at,operation)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(requestId, revision, round, state, action, `说明 ${revision}`, '', '[]', '[]', Date.now() + revision, `op-${requestId}-${revision}`)
}

type ListFixture = ReturnType<typeof buildListFixture>

function buildListFixture(options: { requestsA?: number; requestsB?: number; requestsC?: number } = {}) {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store, { now: () => env.clock.value })
  const service = owner.service
  const db = service.db
  const queries = instrumentQueries(db)
  const project2 = env.store.saveConfig('projects', {
    name: '第二项目', directory: env.projectDirectory, description: '内部背景', testCommand: null,
  })
  const iteration2 = env.store.saveConfig('iterations', {
    projectId: project2.id, name: '第二迭代', description: '第二个迭代', active: true,
  })
  service.openIteration(iteration2.id, '第二迭代', '第二个迭代')
  env.clock.advance(1000)
  const guestA = createGuest(service, env.iterationId, { name: '协作者甲' })
  env.clock.advance(1000)
  const guestB = createGuest(service, env.iterationId, { name: '协作者乙' })
  env.clock.advance(1000)
  const guestC = createGuest(service, iteration2.id, { name: '协作者丙' })
  env.clock.advance(1000)
  const sameName = createGuest(service, iteration2.id, { name: '协作者甲' })

  const resource = env.store.saveConfig('resources', {
    projectId: env.project.id, iterationId: env.iterationId, name: '需求依据', value: '参考资料', category: '需求', kind: 'text',
    fetch: false, accountId: '', prompt: '',
  })

  const submit = (token: string, iterationId: string, title: string, index: number) => {
    env.clock.advance(10)
    return service.submitRequest(token, iterationId, {
      type: index % 2 ? 'defect' : 'requirement', title,
      description: `${title} 的详细描述`.repeat(4), expectedResult: '期望结果',
      links: [`https://example.com/${index}`], clientRequestId: `${title}-${index}`,
    })
  }

  const countA = options.requestsA ?? 60
  const countB = options.requestsB ?? 20
  const countC = options.requestsC ?? 12
  const requestsA = Array.from({ length: countA }, (_, index) => submit(guestA.sessionToken, env.iterationId, `甲请求 ${index}`, index))
  const requestsB = Array.from({ length: countB }, (_, index) => submit(guestB.sessionToken, env.iterationId, `乙请求 ${index}`, index))
  const requestsC = Array.from({ length: countC }, (_, index) => submit(guestC.sessionToken, iteration2.id, `丙请求 ${index}`, index))
  const sameNameRequest = submit(sameName.sessionToken, iteration2.id, '同名甲请求', 1000)

  let heavyId: string | undefined
  const processedCount = Math.min(35, countA)
  for (let index = 0; index < countA; index++) {
    const request = requestsA[index]!
    if (index < processedCount) {
      db.prepare("UPDATE collab_requests SET status='rejected', external_note='已拒绝' WHERE id=?").run(request.id)
    }
  }
  if (countA > 40) {
    const heavy = requestsA[40]!
    heavyId = heavy.id
    db.prepare("UPDATE collab_requests SET status='approved', element_ids_json=?, updated_at=updated_at+50 WHERE id=?")
      .run(JSON.stringify([resource.id]), heavy.id)
    db.prepare('UPDATE collab_requests SET current_version=4 WHERE id=?').run(heavy.id)
    for (let version = 2; version <= 4; version++) {
      env.clock.advance(10)
      db.prepare(`INSERT INTO collab_request_versions
        (request_id,version,title,description,expected_result,links_json,attachment_ids_json,created_at)
        VALUES (?,?,?,?,?,?,?,?)`)
        .run(heavy.id, version, `甲请求历史 ${version}`, '历史描述', '历史期望', '[]', '[]', env.clock.value)
    }
    for (let revision = 1; revision <= 40; revision++) {
      insertProgress(db, heavy.id, revision, revision === 40 ? 'needs_followup' : revision % 2 ? 'processing' : 'needs_followup', revision === 40 ? 'feedback' : 'update')
    }
    setMetaValue(db, `cleaned:${heavy.id}:1`, '1700000000000')
  }
  for (let index = 35; index < Math.min(40, countA); index++) {
    const request = requestsA[index]!
    db.prepare("UPDATE collab_requests SET status='approved' WHERE id=?").run(request.id)
    insertProgress(db, request.id, 1, 'needs_followup', 'feedback')
  }
  if (countA > 41) {
    setMetaValue(db, `previous:${requestsA[10]!.id}`, requestsA[0]!.id)
  }
  queries.reset()
  return {
    env, owner, service, db, queries, iteration2, guestA, guestB, guestC, sameName, resource,
    requestsA, requestsB, requestsC, sameNameRequest, heavyId, processedCount,
  }
}

function disposeFixture(fixture: ListFixture) {
  return fixture.owner.dispose().finally(() => fixture.env.cleanup())
}

function legacyListOwnRequests(fixture: ListFixture, token: string | undefined, iterationId: string) {
  const { service, db } = fixture
  const access = service.requireAccess(token, iterationId)
  const ids = db.prepare('SELECT id FROM collab_requests WHERE guest_id = ? AND iteration_id = ? ORDER BY updated_at DESC, created_at DESC')
    .all(access.guest.id, iterationId) as { id: string }[]
  return ids.map(({ id }) => {
    const row = db.prepare('SELECT * FROM collab_requests WHERE id = ?').get(id) as Record<string, unknown>
    const version = db.prepare('SELECT * FROM collab_request_versions WHERE request_id = ? AND version = ?')
      .get(id, Number(row.current_version)) as Record<string, unknown>
    const previous = db.prepare('SELECT value FROM collab_meta WHERE key = ?').get('previous:' + id) as { value: string } | undefined
    const cleaned = db.prepare('SELECT value FROM collab_meta WHERE key = ?').get('cleaned:' + id + ':' + row.current_version) as { value: string } | undefined
    return {
      previousId: previous?.value, id: String(row.id), iterationId: String(row.iteration_id), type: row.type as 'requirement' | 'defect',
      cleaned: !!cleaned?.value, status: row.status as 'pending', currentVersion: Number(row.current_version),
      title: String(version.title), description: String(version.description), expectedResult: String(version.expected_result ?? ''),
      links: JSON.parse(String(version.links_json)) as string[], attachmentIds: JSON.parse(String(version.attachment_ids_json)) as string[],
      externalNote: String(row.external_note ?? ''), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    }
  })
}

function legacyPending(fixture: ListFixture) {
  const { service, db } = fixture
  const store = service.store
  return db.prepare(`SELECT r.id,r.phase,r.iteration_id,r.current_version,r.updated_at,v.title,g.name AS guest_name,g.deleted_at AS guest_deleted_at
    FROM collab_inbox r JOIN collab_request_versions v ON v.request_id=r.id AND v.version=r.current_version
    LEFT JOIN collab_guests g ON g.id=r.guest_id WHERE r.phase IN ('pending','needs_followup') ORDER BY r.updated_at DESC`).all().flatMap(row => {
    const i = store.getConfig('iterations', String(row.iteration_id))
    const project = i && store.getConfig('projects', i.projectId)
    return i && !i.archivedAt && project && !project.archivedAt ? [{
      id: String(row.id), iterationId: i.id, iteration: i.name, project: project.name, projectId: i.projectId,
      phase: String(row.phase), title: String(row.title), version: Number(row.current_version),
      guestName: String(row.guest_name ?? ''), guestDeleted: row.guest_deleted_at != null, updatedAt: Number(row.updated_at),
    }] : []
  })
}

function legacyListGuests(fixture: ListFixture, iterationId?: string) {
  const { service, db } = fixture
  const rows = db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM collab_requests r WHERE r.guest_id = g.id) AS request_count,
    (SELECT COUNT(*) FROM collab_attachments a WHERE a.guest_id = g.id) AS attachment_count
    FROM collab_guests g WHERE g.deleted_at IS NULL ORDER BY g.created_at`).all() as Record<string, unknown>[]
  return rows.map(row => {
    const authorizations = db.prepare('SELECT iteration_id FROM collab_authorizations WHERE guest_id = ? AND revoked_at IS NULL')
      .all(String(row.id)) as Record<string, unknown>[]
    return {
      id: String(row.id), name: String(row.name), note: String(row.note ?? ''), disabled: row.disabled_at != null,
      lastIp: String(row.last_ip ?? ''), lastSeenAt: Number(row.last_seen_at), createdAt: Number(row.created_at),
      iterations: authorizations.map(item => String(item.iteration_id)), requestCount: Number(row.request_count ?? 0),
      attachmentCount: Number(row.attachment_count ?? 0),
    }
  }).filter(guest => !iterationId || guest.iterations.includes(iterationId))
}

test('4A list queries: legacy query comparison, stable pagination order, identity and project/iteration isolation, and query count baselines', async t => {
  const fixture = buildListFixture()
  t.after(() => disposeFixture(fixture))
  const { env, owner, service, queries, guestA, guestB, guestC, sameName, requestsA, requestsB, requestsC, heavyId } = fixture
  const iteration1 = env.iterationId
  const iteration2 = fixture.iteration2.id

  // Legacy sequential query comparison: same fields, bounded query count after batching.
  queries.reset()
  const legacyList = measure(() => legacyListOwnRequests(fixture, guestA.sessionToken, iteration1))
  const legacyListQueries = queries.count()
  queries.reset()
  const list = measure(() => service.listOwnRequests(guestA.sessionToken, iteration1))
  const listQueries = queries.count()
  assert.deepEqual(list.value, legacyList.value)
  assert.equal(list.value.length, requestsA.length)
  assert.ok(listQueries <= 15, `listOwnRequests queries ${listQueries}`)
  assert.ok(legacyListQueries >= requestsA.length * 4, `legacy list queries ${legacyListQueries}`)
  assert.ok(list.bytes === legacyList.bytes)

  // Identity / project / iteration isolation.
  assert.deepEqual(service.listOwnRequests(guestB.sessionToken, iteration1).map(item => item.id).sort(), requestsB.map(item => item.id).sort())
  assert.deepEqual(service.listOwnRequests(guestC.sessionToken, iteration2).map(item => item.id).sort(), requestsC.map(item => item.id).sort())
  assert.deepEqual(service.listOwnRequests(sameName.sessionToken, iteration2).map(item => item.id), [fixture.sameNameRequest.id])
  assert.throws(() => service.listOwnRequests(guestA.sessionToken, iteration2), /不可访问/)
  assert.throws(() => service.listOwnRequests(guestC.sessionToken, iteration1), /不可访问/)
  assert.throws(() => service.getOwnRequest(guestA.sessionToken, requestsB[0]!.id), /不可访问/)
  assert.throws(() => service.getOwnRequest(sameName.sessionToken, requestsC[0]!.id), /不可访问/)

  // Guests are filtered by iteration/project without leaking other collaborators or fetching all rows first.
  queries.reset()
  const guestsAll = service.listGuests()
  const allGuestQueries = queries.count()
  assert.deepEqual(guestsAll, legacyListGuests(fixture))
  assert.ok(allGuestQueries <= 3, `listGuests queries ${allGuestQueries}`)
  queries.reset()
  const guestsIteration1 = service.listGuests(iteration1)
  const iterationGuestQueries = queries.count()
  assert.deepEqual(guestsIteration1, legacyListGuests(fixture, iteration1))
  assert.deepEqual(guestsIteration1.map(item => item.id).sort(), [guestA.guest.id, guestB.guest.id].sort())
  assert.ok(iterationGuestQueries <= 3)
  assert.deepEqual(service.listGuests(iteration2).map(item => item.id).sort(), [guestC.guest.id, sameName.guest.id].sort())

  // Stable pagination: pages are disjoint, ordered and cover the full legacy result.
  const pages: string[] = []
  let pageBytes = 0
  for (let offset = 0; ; offset += 17) {
    const page = service.listOwnRequests(guestA.sessionToken, iteration1, undefined, { limit: 17, offset })
    if (!page.length) break
    assert.ok(page.length <= 17)
    pages.push(...page.map(item => item.id))
    pageBytes += bytes(page)
  }
  assert.deepEqual(pages, list.value.map(item => item.id))
  assert.equal(new Set(pages).size, pages.length)
  assert.ok(pageBytes < list.bytes * 2)
  queries.reset()
  const paged = measure(() => service.listOwnRequests(guestA.sessionToken, iteration1, undefined, { limit: 25, offset: 25 }))
  const pagedQueries = queries.count()
  assert.equal(paged.value.length, 25)
  assert.ok(pagedQueries <= 15)
  assert.ok(paged.bytes < list.bytes)

  // Equal timestamps still order deterministically by id and paginate without loss or duplicates.
  const tiedIds = requestsA.slice(0, 6).map(item => item.id)
  fixture.db.prepare(`UPDATE collab_requests SET updated_at = 123456, created_at = 123456 WHERE id IN (${tiedIds.map(() => '?').join(',')})`).run(...tiedIds)
  const fullOrder = service.listOwnRequests(guestA.sessionToken, iteration1).map(item => item.id)
  const tiedOrder = fullOrder.filter(id => tiedIds.includes(id))
  assert.deepEqual(tiedOrder, [...tiedIds].sort().reverse())
  const tiedPages: string[] = []
  for (let offset = 0; offset < fullOrder.length; offset += 7) {
    tiedPages.push(...service.listOwnRequests(guestA.sessionToken, iteration1, undefined, { limit: 7, offset }).map(item => item.id))
  }
  assert.deepEqual(tiedPages, fullOrder)
  assert.equal(new Set(tiedPages).size, tiedPages.length)

  // Owner status default pagination and stable ordering.
  queries.reset()
  const statusFull = measure(() => owner.status(iteration1))
  const statusFullQueries = queries.count()
  assert.equal(statusFull.value.requestCount, requestsA.length + requestsB.length)
  assert.ok(statusFullQueries <= 30, `status default queries ${statusFullQueries}`)
  const statusIds = statusFull.value.requests.map(item => item.id)
  const statusPages: string[] = []
  for (let offset = 0; offset < statusIds.length; offset += 13) {
    const response = owner.status(iteration1, new URLSearchParams(`limit=13&offset=${offset}`))
    statusPages.push(...response.requests.map(item => item.id))
  }
  assert.deepEqual(statusPages, statusIds)
  assert.equal(new Set(statusPages).size, statusPages.length)
  queries.reset()
  const statusPage = measure(() => owner.status(iteration1, new URLSearchParams('limit=13&offset=13')))
  const statusPageQueries = queries.count()
  assert.deepEqual(statusPage.value.requests.map(item => item.id), statusIds.slice(13, 26))
  assert.ok(statusPage.bytes < statusFull.bytes)
  assert.ok(statusPageQueries <= 30)
  assert.deepEqual(statusFull.value.requests.find(item => item.id === requestsA[10]!.id)?.previousId, requestsA[0]!.id)

  // Owner view=list pagination: waiting/ongoing remain complete, processed pages disjoint and count stays synced.
  queries.reset()
  const listPage0 = measure(() => owner.status(iteration1, new URLSearchParams('view=list&page=0')))
  const listPageQueries = queries.count()
  assert.ok(listPageQueries <= 30, `status list queries ${listPageQueries}`)
  const listPage1 = owner.status(iteration1, new URLSearchParams('view=list&page=1'))
  const listPage2 = owner.status(iteration1, new URLSearchParams('view=list&page=2'))
  const clamped = owner.status(iteration1, new URLSearchParams('view=list&page=99'))
  assert.equal(listPage0.value.requestCount, requestsA.length + requestsB.length)
  assert.equal(listPage0.value.processedCount, fixture.processedCount)
  assert.equal(listPage0.value.lastPage, 2)
  assert.equal(clamped.page, 2)
  const done = new Set(['completed', 'closed', 'rejected', 'collected', 'withdrawn'])
  const processedFromPages = [listPage0.value, listPage1, listPage2]
    .flatMap(page => page.requests.filter(item => done.has(item.phase)))
    .map(item => item.id)
  assert.equal(processedFromPages.length, fixture.processedCount)
  assert.equal(new Set(processedFromPages).size, processedFromPages.length)
  const rejectedIds = requestsA.slice(0, fixture.processedCount).map(item => item.id)
  assert.deepEqual(processedFromPages.slice().sort(), rejectedIds.slice().sort())
  const pendingCount = listPage0.value.iterations[0]!.pending
  assert.equal(owner.pending().filter(item => item.iterationId === iteration1).length, pendingCount)
  assert.equal(listPage0.value.requests.filter(item => item.phase === 'pending' || item.phase === 'needs_followup').length, pendingCount)

  // Detail with long history/versions loads in bounded queries and keeps all events.
  assert.ok(heavyId)
  queries.reset()
  const detail = measure(() => owner.status(iteration1, new URLSearchParams(`view=detail&requestId=${heavyId}`)))
  const detailQueries = queries.count()
  const heavy = detail.value.requests[0]!
  assert.equal(heavy.events.length, 40)
  assert.equal(heavy.versions.length, 4)
  assert.equal(heavy.versions[0]!.cleaned, true)
  assert.equal(heavy.versions[0]!.version, 1)
  assert.deepEqual(heavy.elementNames, ['需求依据'])
  assert.ok(detailQueries <= 25, `detail queries ${detailQueries}`)
  assert.equal(listPage0.value.requests.find(item => item.id === heavyId)?.events.length, 0)

  // Pending list batching keeps exact legacy result and bounded queries.
  queries.reset()
  const legacyPendingResult = measure(() => legacyPending(fixture))
  const legacyPendingQueries = queries.count()
  queries.reset()
  const pendingResult = measure(() => owner.pending())
  const pendingQueries = queries.count()
  assert.deepEqual(pendingResult.value, legacyPendingResult.value)
  assert.ok(pendingQueries <= 10, `pending queries ${pendingQueries}`)
  assert.ok(legacyPendingQueries >= pendingResult.value.length * 2)

  // Status summary and list queries stay bounded compared with the legacy N+1 behavior.
  queries.reset()
  const summary = measure(() => owner.status(iteration1, new URLSearchParams('view=summary')))
  const summaryQueries = queries.count()
  assert.deepEqual(summary.value.requests, [])
  assert.ok(summaryQueries <= 25)

  console.log(JSON.stringify({
    scene: '4A-list-baseline',
    dataset: {
      requestsIteration1: requestsA.length + requestsB.length,
      requestsIteration2: requestsC.length + 1,
      progressEvents: 40 + 5,
    },
    legacyList: { queries: legacyListQueries, bytes: legacyList.bytes, ms: legacyList.ms },
    optimizedList: { queries: listQueries, bytes: list.bytes, ms: list.ms },
    optimizedListPage: { queries: pagedQueries, bytes: paged.bytes, ms: paged.ms },
    legacyPending: { queries: legacyPendingQueries, bytes: legacyPendingResult.bytes, ms: legacyPendingResult.ms },
    optimizedPending: { queries: pendingQueries, bytes: pendingResult.bytes, ms: pendingResult.ms },
    statusListPage0: { queries: listPageQueries, bytes: listPage0.bytes, ms: listPage0.ms },
    statusSummary: { queries: summaryQueries, bytes: summary.bytes, ms: summary.ms },
    statusDetailHeavy: { queries: detailQueries, bytes: detail.bytes, ms: detail.ms },
    statusDefault: { queries: statusFullQueries, bytes: statusFull.bytes, ms: statusFull.ms },
    statusDefaultPage: { queries: statusPageQueries, bytes: statusPage.bytes, ms: statusPage.ms },
  }))
})

test('Collaborator pagination and reconnect: reconnecting loses no pages and duplicates none, identities and iterations stay isolated, and revocation/disable take effect immediately', async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store, { now: () => env.clock.value })
  t.after(async () => { await owner.dispose(); env.cleanup() })
  const service = owner.service
  const guestA = createGuest(service, env.iterationId, { name: '分页甲' })
  const guestB = createGuest(service, env.iterationId, { name: '分页乙' })
  const submittedA = Array.from({ length: 9 }, (_, index) => service.submitRequest(guestA.sessionToken, env.iterationId, {
    type: 'requirement', title: `分页甲 ${index}`, description: '内容', clientRequestId: `page-a-${index}`,
  }))
  const submittedB = Array.from({ length: 4 }, (_, index) => service.submitRequest(guestB.sessionToken, env.iterationId, {
    type: 'defect', title: `分页乙 ${index}`, description: '内容', clientRequestId: `page-b-${index}`,
  }))

  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: 'octoday.local', dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  const listener = await startCollaborationListener({
    service, certPem: leaf.certPem, keyPem: leaf.keyPem, host: '127.0.0.1', port: 0,
    publicHosts: ['octoday.local', '127.0.0.1'], rateLimit: { sessionPerMinute: 10000, ipPerMinute: 10000 },
  })
  t.after(async () => { await listener.close() })
  const hostHeader = `octoday.local:${listener.port}`
  const call = (token: string, path: string) => httpsRequest({
    port: listener.port, hostHeader, servername: 'octoday.local', ca: ca.certPem, path,
    headers: { Cookie: `__Host-octoday_collab_session=${token}` },
  })
  const fetchPage = async (token: string, iterationId: string, limit: number, offset: number) => {
    const response = await call(token, `/collab-api/iterations/${encodeURIComponent(iterationId)}/requests?limit=${limit}&offset=${offset}`)
    return { status: response.status, body: response.status === 200 ? response.json<Array<{ id: string; phase: string; revision: number; round: number }>>() : [] }
  }
  const fullA = service.listOwnRequests(guestA.sessionToken, env.iterationId)
  const collected: string[] = []
  for (const offset of [0, 4, 8]) {
    const page = await fetchPage(guestA.sessionToken, env.iterationId, 4, offset)
    assert.equal(page.status, 200)
    assert.ok(page.body.every(item => item.phase === 'pending' && item.round === 0 && item.revision === 0))
    collected.push(...page.body.map(item => item.id))
  }
  assert.deepEqual(collected, fullA.map(item => item.id))
  assert.equal(new Set(collected).size, 9)
  // Reconnect (fresh request after drop) returns the same page without loss or duplicates.
  const reconnected = await fetchPage(guestA.sessionToken, env.iterationId, 4, 0)
  assert.deepEqual(reconnected.body.map(item => item.id), fullA.slice(0, 4).map(item => item.id))
  const oversized = await fetchPage(guestA.sessionToken, env.iterationId, 999, 2)
  assert.equal(oversized.status, 200)
  assert.equal(oversized.body.length, 7)

  const fullB = service.listOwnRequests(guestB.sessionToken, env.iterationId)
  const pageB = await fetchPage(guestB.sessionToken, env.iterationId, 10, 0)
  assert.deepEqual(pageB.body.map(item => item.id), fullB.map(item => item.id))
  assert.ok(pageB.body.every(item => !collected.includes(item.id)))
  const otherGuestRequest = await call(guestA.sessionToken, `/collab-api/requests/${submittedB[0]!.id}`)
  assert.equal(otherGuestRequest.status, 404)
  const otherIteration = env.store.saveConfig('iterations', { projectId: env.project.id, name: '其他迭代', description: '', active: false })
  service.openIteration(otherIteration.id, '其他迭代', '')
  const guestOther = createGuest(service, otherIteration.id, { name: '其他迭代协作者' })
  assert.equal((await fetchPage(guestOther.sessionToken, env.iterationId, 10, 0)).status, 404)
  assert.equal((await fetchPage(guestA.sessionToken, otherIteration.id, 10, 0)).status, 404)

  // Revocation denies the old session immediately for this iteration.
  service.revokeIterationAuthorization(guestA.guest.id, env.iterationId)
  assert.equal((await fetchPage(guestA.sessionToken, env.iterationId, 4, 0)).status, 404)
  assert.equal((await call(guestA.sessionToken, `/collab-api/requests/${submittedA[0]!.id}`)).status, 404)

  // Disabling blocks access and recovery invites; re-enabling allows recovery with data intact.
  service.disableGuest(guestB.guest.id)
  assert.equal((await fetchPage(guestB.sessionToken, env.iterationId, 10, 0)).status, 404)
  assert.throws(() => service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guestB.guest.id }), /已停用/)
  service.enableGuest(guestB.guest.id)
  const recovery = service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guestB.guest.id })
  const recovered = service.redeemInvitation(recovery.token, { ip: '10.0.0.99' })
  const recoveredList = service.listOwnRequests(recovered.sessionToken, env.iterationId)
  assert.deepEqual(recoveredList.map(item => item.id).sort(), submittedB.map(item => item.id).sort())
  service.revokeIterationAuthorization(guestB.guest.id, env.iterationId)
  assert.throws(() => service.listOwnRequests(recovered.sessionToken, env.iterationId), /不可访问/)
})

test('Pending counts stay in sync with the current page after handling, withdrawal, disabling, and archiving', async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store, { now: () => env.clock.value })
  t.after(async () => { await owner.dispose(); env.cleanup() })
  const service = owner.service
  const guest = createGuest(service, env.iterationId, { name: '计数协作者' })
  const requests = Array.from({ length: 3 }, (_, index) => service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: `计数 ${index}`, description: '内容', clientRequestId: `count-${index}`,
  }))
  const countPending = () => {
    const status = owner.status(env.iterationId, new URLSearchParams('view=list&page=0'))
    const waiting = status.requests.filter(item => item.phase === 'pending' || item.phase === 'needs_followup').length
    const listed = owner.pending().filter(item => item.iterationId === env.iterationId).length
    assert.equal(status.iterations[0]?.pending, listed)
    assert.equal(waiting, listed)
    return listed
  }
  assert.equal(countPending(), 3)
  assert.deepEqual(owner.pending().map(item => item.id).sort(), requests.map(item => item.id).sort())

  await owner.action('needs_info', { requestId: requests[0]!.id, version: 1, externalNote: '请补充', internalNote: '' }, env.preferences)
  assert.equal(countPending(), 2)
  assert.equal(owner.status(env.iterationId, new URLSearchParams('view=list&page=0')).requests.some(item => item.id === requests[0]!.id && item.phase === 'needs_info'), true)

  service.withdrawRequest(guest.sessionToken, requests[1]!.id, 1)
  assert.equal(countPending(), 1)
  const afterWithdraw = owner.status(env.iterationId, new URLSearchParams('view=list&page=0'))
  assert.equal(afterWithdraw.processedCount, 1)
  assert.ok(afterWithdraw.requests.some(item => item.id === requests[1]!.id && item.phase === 'withdrawn'))

  await owner.action('rejected', { requestId: requests[2]!.id, version: 1, externalNote: '不采纳', internalNote: '' }, env.preferences)
  assert.equal(countPending(), 0)
  assert.equal(owner.pending().length, 0)
  assert.equal(owner.status(env.iterationId, new URLSearchParams('view=list&page=0')).processedCount, 2)

  service.submitRequest(guest.sessionToken, env.iterationId, { type: 'defect', title: '新请求', description: '内容', clientRequestId: 'count-new' })
  assert.equal(countPending(), 1)
  service.disableGuest(guest.guest.id)
  assert.equal(countPending(), 1)
  env.store.changeIteration(env.iterationId, 'archive')
  assert.equal(owner.pending().filter(item => item.iterationId === env.iterationId).length, 0)
  assert.equal(owner.status(env.iterationId, new URLSearchParams('view=list&page=0')).iterations.length, 0)
})

class FakeResponse extends EventEmitter {
  writableEnded = false
  destroyed = false
  writableLength = 0
  chunks: string[] = []
  writeHead() { return this }
  flushHeaders() { return this }
  write(chunk: string) {
    if (this.writableEnded || this.destroyed) return false
    this.chunks.push(String(chunk))
    return true
  }
  end() { this.writableEnded = true; return this }
}

test('Targeted event sync coalesces duplicate and late events, progress replay triggers no refresh, and closed subscriptions receive no more events', async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store, { now: () => env.clock.value })
  t.after(async () => { await owner.dispose(); env.cleanup() })
  const service = owner.service
  const guest = createGuest(service, env.iterationId, { name: '事件协作者' })
  const first = service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: '通知一', description: '内容', clientRequestId: 'event-1',
  })
  const second = service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: '通知二', description: '内容', clientRequestId: 'event-2',
  })
  fixtureSetApproved(service.db, second.id)
  const deliveries: TaskNotification[] = []
  const mode = { value: 'silent' as CollaborationNoticeMode }
  const notices = new CollaborationNotices({
    mode: () => mode.value, language: () => 'zh-CN', deliver: notice => { deliveries.push(notice) },
    now: () => 1_700_000_000_000,
  })
  t.after(() => notices.dispose())
  notices.attach(owner)
  const emitted: string[][] = []
  const unsubscribe = env.store.changes.subscribe(topics => { emitted.push([...topics]) })
  t.after(() => unsubscribe())
  const emitPending = (requestId: string, version: number, phase = 'pending') => {
    ;(owner as unknown as { emitPending: (iterationId: string, requestId: string, version: number, phase?: string) => void })
      .emitPending(env.iterationId, requestId, version, phase)
  }
  const settle = () => delay(350)

  emitPending(first.id, 1)
  emitPending(first.id, 1)
  await settle()
  assert.deepEqual(emitted, [['attention']])
  assert.deepEqual(deliveries, [])

  // Same owner duplicate after the window still produces no second event.
  emitPending(first.id, 1)
  await settle()
  assert.deepEqual(emitted, [['attention']])

  // Late versions and stale phases are ignored.
  emitPending(first.id, 99)
  emitPending(first.id, 1, 'completed')
  await settle()
  assert.deepEqual(emitted, [['attention']])

  // Progress delivery creates one event; idempotent replay creates none.
  const delivered = await advance(service, second.id, {
    action: 'deliver', revision: 0, operation: randomUUID(), note: '首次交付',
  }, { owner: true })
  assert.equal(delivered.created, true)
  await settle()
  assert.deepEqual(emitted, [['attention'], ['attention']])
  const feedback = { action: 'feedback', revision: 1, operation: randomUUID(), note: '需要补充' }
  const firstFeedback = await advance(service, second.id, feedback, { token: guest.sessionToken })
  assert.equal(firstFeedback.created, true)
  await settle()
  assert.deepEqual(emitted, [['attention'], ['attention'], ['attention']])
  const replay = await advance(service, second.id, feedback, { token: guest.sessionToken })
  assert.equal(replay.created, false)
  await settle()
  assert.deepEqual(emitted, [['attention'], ['attention'], ['attention']])

  // Withdrawn request: old pending callback no longer triggers attention.
  service.withdrawRequest(guest.sessionToken, first.id, 1)
  await settle()
  assert.equal(emitted.length, 4)
  emitPending(first.id, 1)
  await settle()
  assert.equal(emitted.length, 4)

  // Realtime workspace SSE subscription releases on disconnect and reconnects cleanly.
  const fakeStream = new FakeResponse()
  const eventStreams = new Set<ServerResponse>()
  let disconnects = 0
  let connected = 0
  const taskNotifications = {
    connect: () => { connected++; return () => { disconnects++ } },
  } as unknown as Parameters<typeof taskNoticeEvents>[2]
  taskNoticeEvents(fakeStream as unknown as ServerResponse, 'client-a', taskNotifications, eventStreams, env.store)
  assert.equal(connected, 1)
  assert.equal(eventStreams.size, 1)
  fakeStream.emit('close')
  assert.equal(disconnects, 1)
  assert.equal(eventStreams.size, 0)
  const beforeClose = fakeStream.chunks.join('')
  env.store.changes.notify('attention')
  await settle()
  assert.equal(fakeStream.chunks.join(''), beforeClose)
  assert.doesNotMatch(beforeClose, /event: workspace/)

  const reconnected = new FakeResponse()
  taskNoticeEvents(reconnected as unknown as ServerResponse, 'client-b', taskNotifications, eventStreams, env.store)
  assert.equal(eventStreams.size, 1)
  env.store.changes.notify('attention')
  await settle()
  assert.match(reconnected.chunks.join(''), /event: workspace\ndata: \["attention"\]/)
  reconnected.emit('close')
  assert.equal(eventStreams.size, 0)
  assert.equal(disconnects, 2)
})

function fixtureSetApproved(db: DatabaseSync, requestId: string) {
  db.prepare("UPDATE collab_requests SET status='approved' WHERE id=?").run(requestId)
}
