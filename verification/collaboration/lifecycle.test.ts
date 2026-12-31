import assert from 'node:assert/strict'
import { createServer as createNetServer, type Server } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Store } from '../../server/storage/index.ts'
import { savePreferences } from '../../server/preferences.ts'
import { CollaborationOwner, tryCreateCollaborationOwner } from '../../server/collaboration/owner.ts'
import { CollaborationError } from '../../server/collaboration/service.ts'
import { migrationLock, transfer } from '../../server/collaboration/migration.ts'
import { createGuest, httpsRequest, setupCollaboration, solidPng } from './helpers.ts'
import { commitCombinedReview, prepareCombinedReview } from './review.ts'
import type { CollaborationService } from './service.ts'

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

async function occupy(port: number): Promise<Server> {
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return server
}

const closeNet = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()))

async function assertPortFree(port: number) {
  const probe = await occupy(port)
  await closeNet(probe)
}

function tableCounts(service: CollaborationService) {
  const count = (table: string) => Number((service.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count)
  return {
    requests: count('collab_requests'), versions: count('collab_request_versions'),
    links: count('collab_links'), attachments: count('collab_attachments'),
    guests: count('collab_guests'), audit: count('collab_audit'),
  }
}

test('Single-instance lifecycle: repeated initialization is rejected, rebuild works after disposal, operations fail after disposal, and repeated disposal is idempotent', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  let owner = new CollaborationOwner(env.store)
  t.after(async () => { await owner.dispose(); env.cleanup() })

  assert.throws(() => new CollaborationOwner(env.store), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'collaboration_initialized')
  assert.equal(owner.status().iterations.length, 1)

  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port}`))
  assert.equal(owner.noticeSent('notice:missing'), false)
  owner.recordNotice('notice:persisted')
  assert.equal(owner.noticeSent('notice:persisted'), true)

  await Promise.all([owner.stop(), owner.stop()])
  assert.equal(owner.status().url, undefined)
  await assertPortFree(port)
  await Promise.all([owner.dispose(), owner.dispose()])

  assert.equal(owner.noticeSent('notice:persisted'), false)
  assert.doesNotThrow(() => owner.recordNotice('notice:after-dispose'))
  assert.equal(owner.noticeCurrent('missing', 'pending', 1), false)
  await assert.rejects(owner.action('progress', { requestId: 'missing' }, env.preferences), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'collaboration_stopped')
  await assert.rejects(owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'collaboration_stopped')
  await assert.doesNotReject(owner.restoreAutoStart())

  owner = new CollaborationOwner(env.store)
  assert.equal(owner.status().autoStart, false)
  assert.ok(env.store.getConfig('projects', env.project.id))
})

test('Initialization failure returns an error without occupying the singleton; later attempts can still diagnose and dispose', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'octoday-collab-broken-'))
  const store = new Store(join(dir, 'workbench.sqlite'))
  t.after(() => { try { store.close() } catch {} rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })
  store.db.exec('CREATE TABLE collab_meta (bad INTEGER)')
  const first = tryCreateCollaborationOwner(store)
  assert.equal(first.ok, false)
  if (!first.ok) assert.ok(first.error.length > 0)
  const second = tryCreateCollaborationOwner(store)
  assert.equal(second.ok, false)
  // Product initialization error includes the Chinese text for "already initialized".
  if (!second.ok) assert.equal(second.error.includes('已初始化'), false)
})

test('Port occupation makes startup fail without leaving listener state, and retry works after release', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const blocker = await occupy(port)
  const owner = new CollaborationOwner(env.store)
  t.after(async () => { await owner.dispose(); await closeNet(blocker).catch(() => {}); env.cleanup() })

  await assert.rejects(owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'collaboration_port')
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().lastConfig, undefined)

  await closeNet(blocker)
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port}`))
})

test('An in-flight start interrupted by stop or disposal leaks no listener, and restart works after rebuild', async t => {
  for (const mode of ['stop', 'dispose'] as const) {
    const env = setupCollaboration()
    const port = await freePort()
    let owner = new CollaborationOwner(env.store)
    t.after(async () => { await owner.dispose(); env.cleanup() })

    const starting = owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
    const halting = mode === 'stop' ? owner.stop() : owner.dispose()
    await assert.rejects(starting, (error: unknown) =>
      error instanceof CollaborationError && error.code === 'collaboration_stopped')
    await halting
    assert.equal(owner.status().url, undefined)
    await assertPortFree(port)

    if (mode === 'dispose') owner = new CollaborationOwner(env.store)
    await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
    assert.ok(owner.status().url?.endsWith(`:${port}`))
    await owner.dispose()
    await assertPortFree(port)
  }
})

test('Replacing the pending handler after listener start still works through a stable delegate', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const owner = new CollaborationOwner(env.store)
  t.after(async () => { await owner.dispose(); env.cleanup() })
  const oldCalls: string[] = []
  const newCalls: string[] = []
  owner.onPending = (_iterationId, requestId) => { oldCalls.push(requestId) }
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  owner.setPendingHandler((_iterationId, requestId, version, phase) => { newCalls.push(`${requestId}:${version}:${phase ?? 'pending'}`) })
  const guest = createGuest(owner.service, env.iterationId, { name: '委托协作者' })
  const status = owner.status()
  const response = await httpsRequest({
    port, hostHeader: `127.0.0.1:${port}`, ca: status.tls!.certificate,
    path: `/collab-api/iterations/${env.iterationId}/requests`, method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-Collab-CSRF': 'csrf-token',
      Cookie: `__Host-octoday_collab_session=${guest.sessionToken}; __Host-octoday_collab_csrf=csrf-token`,
    },
    body: JSON.stringify({ title: '委托请求', description: '委托验证内容', type: 'defect' }),
  })
  assert.equal(response.status, 201, response.text)
  const created = response.json<{ id: string }>()
  assert.deepEqual(oldCalls, [])
  assert.deepEqual(newCalls, [`${created.id}:1:pending`])

  // The legacy property remains supported for direct callers after startup.
  oldCalls.length = 0
  owner.setPendingHandler(undefined)
  owner.onPending = (_iterationId, requestId) => { oldCalls.push(requestId) }
  const second = await httpsRequest({
    port, hostHeader: `127.0.0.1:${port}`, ca: status.tls!.certificate,
    path: `/collab-api/iterations/${env.iterationId}/requests`, method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-Collab-CSRF': 'csrf-token',
      Cookie: `__Host-octoday_collab_session=${guest.sessionToken}; __Host-octoday_collab_csrf=csrf-token`,
    },
    body: JSON.stringify({ title: '旧入口请求', description: '旧入口验证内容', type: 'defect' }),
  })
  assert.equal(second.status, 201, second.text)
  assert.deepEqual(oldCalls, [second.json<{ id: string }>().id])
})

test('Disposal cancels workspace subscription and clears the timer, and old handlers are no longer called', async t => {
  const env = setupCollaboration()
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const intervals = new Set<unknown>()
  const cleared = new Set<unknown>()
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const handle = originalSetInterval(...args)
    intervals.add(handle)
    return handle
  }) as typeof setInterval
  globalThis.clearInterval = ((handle: unknown) => {
    if (intervals.has(handle)) cleared.add(handle)
    return originalClearInterval(handle as never)
  }) as typeof clearInterval
  let owner: CollaborationOwner | undefined
  try {
    const listeners = (env.store.changes as unknown as { listeners: Set<unknown> }).listeners
    const baseline = listeners.size
    owner = new CollaborationOwner(env.store)
    assert.equal(intervals.size, 1)
    assert.equal(listeners.size, baseline + 1)
    owner.onPending = () => { throw new Error('Pending handler must not be called after disposal') }
    await owner.dispose()
    assert.equal(cleared.size, 1)
    assert.equal(listeners.size, baseline)
    assert.doesNotThrow(() => (owner as unknown as { emitPending: (...args: unknown[]) => void }).emitPending('i', 'r', 1))
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
    await owner?.dispose()
    env.cleanup()
  }
})

test('Disable and re-enable keeps requests, attachments, task links, and notice records; temporary sessions expire while persistent identities remain', async t => {
  const env = setupCollaboration()
  let owner = new CollaborationOwner(env.store)
  t.after(async () => { await owner.dispose(); env.cleanup() })
  const guest = createGuest(owner.service, env.iterationId, { name: '保留协作者' })
  const temporary = createGuest(owner.service, env.iterationId, { name: '临时协作者', temporary: true })
  const png = await solidPng(6, 4)
  const upload = await owner.service.uploadAttachment(guest.sessionToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const request = owner.service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: '保留请求', description: '保留请求的详细描述', attachmentIds: [upload.id],
  })
  const plan = await prepareCombinedReview(owner.service, {
    requestId: request.id, version: 1,
    task: { goal: request.description, goalSources: [{ start: 0, end: request.description.length, kind: 'external' }], engineId: env.engineId, includeAttachmentIds: [] },
    elements: [{ name: '规则资料', category: '参考', kind: 'text', value: '规则内容' }],
    preferences: env.preferences,
  })
  const committed = commitCombinedReview(owner.service, plan)
  owner.recordNotice('notice:retained')
  const before = tableCounts(owner.service)

  await owner.dispose()
  owner = new CollaborationOwner(env.store)

  assert.deepEqual(tableCounts(owner.service), before)
  assert.equal(owner.noticeSent('notice:retained'), true)
  assert.ok(owner.service.authenticate(guest.sessionToken))
  assert.equal(owner.service.authenticate(temporary.sessionToken), undefined)
  assert.deepEqual(owner.service.listOwnRequests(guest.sessionToken, env.iterationId).map(item => item.id), [request.id])
  assert.ok(owner.service.getAttachment(guest.sessionToken, upload.id).data.length > 0)
  assert.equal(owner.source(committed.taskId)?.id, request.id)
  assert.equal(owner.snapshot(request.id)?.tasks.length, 1)

  const next = owner.service.submitRequest(guest.sessionToken, env.iterationId, { type: 'defect', title: '再次启用后的请求', description: '新内容' })
  assert.deepEqual(new Set(owner.service.listOwnRequests(guest.sessionToken, env.iterationId).map(item => item.id)), new Set([request.id, next.id]))
  assert.equal(tableCounts(owner.service).requests, before.requests + 1)
})

test('Data directory switching releases the old listener and database reference; new database history is readable without duplicate records', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  let owner = new CollaborationOwner(env.store)
  let target: Store | undefined
  t.after(async () => {
    await owner.dispose()
    try { target?.close() } catch {}
    env.cleanup()
  })
  const guest = createGuest(owner.service, env.iterationId, { name: '迁移协作者' })
  const png = await solidPng(6, 4)
  const upload = await owner.service.uploadAttachment(guest.sessionToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const request = owner.service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: '迁移请求', description: '迁移请求的详细描述', attachmentIds: [upload.id],
  })
  owner.recordNotice('notice:migrate')
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  assert.ok(owner.status().url?.endsWith(`:${port}`))
  const before = tableCounts(owner.service)

  // Mirror the service entry switch order: detach listener, dispose owner, then transfer.
  await owner.stop()
  await owner.dispose()
  await assertPortFree(port)
  await assert.rejects(owner.action('progress', { requestId: request.id }, env.preferences), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'collaboration_stopped')

  const targetDirectory = join(env.dir, 'next-data')
  mkdirSync(targetDirectory, { recursive: true })
  const preferencesFile = join(env.dir, 'switched-preferences.json')
  target = transfer(env.store, targetDirectory, preferencesFile + '.transfer',
    () => savePreferences(preferencesFile, { ...env.preferences, dataDirectory: targetDirectory }))
  assert.ok(migrationLock(env.store))
  env.store.close()
  owner = new CollaborationOwner(target)

  assert.equal(owner.noticeSent('notice:migrate'), true)
  assert.deepEqual(tableCounts(owner.service), before)
  assert.equal(owner.service.authenticate(guest.sessionToken), undefined)
  assert.equal(owner.service.requestVersions(request.id)[0]?.title, '迁移请求')
  const recovered = createGuest(owner.service, env.iterationId, { name: '迁移协作者', kind: 'recovery', guestId: guest.guest.id })
  assert.ok(owner.service.getAttachment(recovered.sessionToken, upload.id).data.length > 0)
  assert.equal(owner.service.listOwnRequests(recovered.sessionToken, env.iterationId).length, 1)

  const next = owner.service.submitRequest(recovered.sessionToken, env.iterationId, { type: 'defect', title: '切换后请求', description: '新内容' })
  assert.deepEqual(new Set(owner.service.listOwnRequests(recovered.sessionToken, env.iterationId).map(item => item.id)), new Set([request.id, next.id]))
  assert.equal(tableCounts(owner.service).requests, before.requests + 1)
  assert.equal(tableCounts(owner.service).versions, before.versions + 1)
})
