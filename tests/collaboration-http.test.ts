import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { test } from 'node:test'
import { CollaborationOwner } from '../server/collaboration/owner.ts'
import { CollaborationError } from '../server/collaboration/service.ts'
import { registerCollaborationHttp, type CollaborationHttpRequest } from '../server/collaboration/http.ts'
import { createGuest, setupCollaboration, solidPng } from '../verification/collaboration/helpers.ts'
import { harness, serve } from './support.ts'

function fakeResponse() {
  const headers = new Map<string, unknown>()
  let status = 200
  let body: unknown
  const res = {
    setHeader(name: string, value: unknown) { headers.set(name.toLowerCase(), value) },
    getHeader(name: string) { return headers.get(name.toLowerCase()) },
    writeHead(code: number, values?: Record<string, unknown>) {
      status = code
      if (values) for (const [name, value] of Object.entries(values)) headers.set(name.toLowerCase(), value)
      return res
    },
    end(chunk?: unknown) { body = chunk ?? '' },
  }
  return {
    res: res as unknown as ServerResponse,
    state: () => ({ status, headers, body }),
    json<T = unknown>() { return JSON.parse(String(body)) as T },
  }
}

function request(owner: CollaborationOwner, base: Omit<CollaborationHttpRequest, 'res' | 'owner' | 'preferences' | 'readJson' | 'url'> & {
  query?: string; res?: ServerResponse
}, limits: number[] = []): CollaborationHttpRequest {
  return {
    ...base,
    owner,
    preferences: {} as CollaborationHttpRequest['preferences'],
    url: new URL(`http://127.0.0.1/api/collaboration/${base.action}${base.query ?? ''}`),
    res: base.res ?? fakeResponse().res,
    readJson: async limit => { limits.push(limit ?? -1); return base.action === 'progress' ? { requestId: 'missing' } : { enabled: false } },
  }
}

test('Collaboration HTTP namespace: duplicate registration is rejected, release is idempotent, and re-registration works after release', async () => {
  const namespace = registerCollaborationHttp()
  try {
    assert.throws(() => registerCollaborationHttp(), /重复注册/)
    assert.equal(namespace.released, false)
    namespace.release()
    namespace.release()
    assert.equal(namespace.released, true)
    await assert.rejects(() => namespace.handle(request({} as never, { method: 'GET', action: 'status' })), /已释放/)
    const again = registerCollaborationHttp()
    assert.notEqual(again, namespace)
    assert.equal(again.released, false)
    again.release()
  } finally {
    namespace.release()
  }
})

test('Collaboration GET routes: snapshot/candidates/storage/sources/pending/status/image serve committed attachments read-only; unknown paths fall back', async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store)
  const namespace = registerCollaborationHttp()
  t.after(async () => { namespace.release(); await owner.dispose(); env.cleanup() })
  const guest = createGuest(owner.service, env.iterationId, { name: '路由协作者' })
  const png = await solidPng(8, 4)
  const upload = await owner.service.uploadAttachment(guest.sessionToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const temporary = await owner.service.uploadAttachment(guest.sessionToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const submitted = owner.service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: '路由请求', description: '路由验证内容', attachmentIds: [upload.id],
  })

  const call = async (action: string, query = '') => {
    const response = fakeResponse()
    const handled = await namespace.handle(request(owner, { method: 'GET', action, query, res: response.res }))
    return { handled, ...response.state(), json: response.json }
  }

  const snapshot = await call('snapshot', `?requestId=${submitted.id}`)
  assert.equal(snapshot.handled, true)
  assert.equal(snapshot.status, 200)
  assert.equal(snapshot.headers.get('cache-control'), 'no-store')
  assert.equal((snapshot.json() as { phase: string }).phase, 'pending')

  for (const action of ['candidates', 'storage', 'source', 'pending', 'status']) {
    const query = action === 'candidates' || action === 'snapshot' ? `?requestId=${submitted.id}` : action === 'source' ? '?taskId=missing' : ''
    const result = await call(action, query)
    assert.equal(result.handled, true, action)
    assert.equal(result.status, 200, action)
    assert.equal(result.headers.get('cache-control'), 'no-store', action)
  }

  const committed = await call('image', `?id=${upload.id}`)
  assert.equal(committed.handled, true)
  assert.equal(committed.status, 200)
  assert.equal(committed.headers.get('content-type'), 'image/png')
  assert.ok((committed.body as Uint8Array).length > 0)

  const uncommitted = await call('image', `?id=${temporary.id}`)
  assert.equal(uncommitted.handled, true)
  assert.equal(uncommitted.status, 404)
  assert.deepEqual(uncommitted.json(), {})

  const missing = await call('image', '?id=missing')
  assert.equal(missing.status, 404)

  const unknown = await call('unknown-path')
  assert.equal(unknown.handled, false)
  assert.equal(unknown.body, undefined)
})

test('Collaboration POST routes: read body by action and cap progress body size; callers map errors', async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store)
  const namespace = registerCollaborationHttp()
  t.after(async () => { namespace.release(); await owner.dispose(); env.cleanup() })

  const limits: number[] = []
  const autoStart = fakeResponse()
  const handled = await namespace.handle({
    method: 'POST', action: 'autoStart', url: new URL('http://127.0.0.1/api/collaboration/autoStart'),
    res: autoStart.res, owner, preferences: env.preferences,
    readJson: async limit => { limits.push(limit ?? -1); return { enabled: false } },
  })
  assert.equal(handled, true)
  assert.equal(autoStart.state().status, 200)
  assert.deepEqual(limits, [-1])

  const progressLimits: number[] = []
  const progress = fakeResponse()
  await assert.rejects(
    () => namespace.handle({
      method: 'POST', action: 'progress', url: new URL('http://127.0.0.1/api/collaboration/progress'),
      res: progress.res, owner, preferences: env.preferences,
      readJson: async limit => { progressLimits.push(limit ?? -1); return { requestId: 'missing' } },
    }),
    error => error instanceof CollaborationError && error.code === 'invalid_progress',
  )
  assert.deepEqual(progressLimits, [16 * 1024 * 1024])
  assert.equal(progress.state().body, undefined)

  const unknown = fakeResponse()
  await assert.rejects(
    () => namespace.handle({
      method: 'POST', action: 'unknown', url: new URL('http://127.0.0.1/api/collaboration/unknown'),
      res: unknown.res, owner, preferences: env.preferences,
      readJson: async () => ({}),
    }),
    error => error instanceof CollaborationError && error.code === 'configuration_changed',
  )
  assert.equal(unknown.state().body, undefined)
})

test('The server entry keeps the collaboration route matrix, error shapes, and body limits; unknown GET falls back to standard API', { timeout: 60_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })

  const status = await app.managerFetch(`${app.baseUrl}/api/collaboration/status`)
  assert.equal(status.status, 200)
  assert.equal(status.headers.get('cache-control'), 'no-store')
  assert.equal((await status.json() as { url?: string }).url, undefined)

  const unknownGet = await app.managerFetch(`${app.baseUrl}/api/collaboration/unknown`)
  assert.equal(unknownGet.status, 404)
  assert.equal((await unknownGet.json() as { code: string }).code, 'route_missing')

  const unknownPost = await app.managerFetch(`${app.baseUrl}/api/collaboration/unknown`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  assert.equal(unknownPost.status, 409)
  assert.deepEqual(await unknownPost.json(), { error: '状态已变化，请刷新后重新确认', code: 'configuration_changed' })

  const oversized = await app.managerFetch(`${app.baseUrl}/api/collaboration/progress`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(16 * 1024 * 1024 + 1024),
  })
  assert.equal(oversized.status, 413)
  assert.equal((await oversized.json() as { code: string }).code, 'body_limit')
})
