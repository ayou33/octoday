import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { Iteration, Project } from '../shared/contracts.ts'
import type { TaskNotification } from '../shared/task-notifications.ts'
import { CollaborationOwner } from '../server/collaboration/owner.ts'
import {
  CollaborationNotices, collaborationNoticeLabel, type CollaborationNoticeMode,
} from '../server/collaboration/notices.ts'
import { createGuest, httpsRequest, setupCollaboration, type TestEnvironment } from '../verification/collaboration/helpers.ts'
import { harness, serve } from './support.ts'
import { savePreferences } from '../server/preferences.ts'
import { migrateDataDirectory } from '../verification/collaboration/migration.ts'

// Remaining Chinese strings are expected localized product output and
// collaboration helper fixture names used by localized notifications.
const desktopProbePreload = new URL('./fixtures/desktop-notification-probe.ts', import.meta.url)

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor<T>(check: () => T | undefined | false, timeout = 2000, message = 'Timed out waiting for condition'): Promise<T> {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = check()
    if (value) return value
    await delay(5)
  }
  throw new Error(message)
}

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

function emitPending(owner: CollaborationOwner, iterationId: string, requestId: string, version: number, phase: string) {
  (owner as unknown as { emitPending: (iterationId: string, requestId: string, version: number, phase?: string) => void })
    .emitPending(iterationId, requestId, version, phase)
}

type NoticesHarness = {
  env: TestEnvironment
  owner: CollaborationOwner
  guest: ReturnType<typeof createGuest>
  request: { id: string; currentVersion: number }
  notices: CollaborationNotices
  deliveries: TaskNotification[]
  topics: string[]
  errors: unknown[]
  mode: { value: CollaborationNoticeMode }
  language: { value: string }
  envVars: NodeJS.ProcessEnv
  emit(overrides?: { iterationId?: string; requestId?: string; version?: number; phase?: string }): void
  key: string
}

function setupNotices(t: TestContext, overrides: {
  mode?: CollaborationNoticeMode
  language?: string
  envVars?: NodeJS.ProcessEnv
  deliver?: (notice: TaskNotification) => Promise<void> | void
  queue?: (task: () => Promise<void>) => Promise<void>
  maxRetries?: number
  retryDelayMs?: (attempt: number) => number
} = {}): NoticesHarness {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store)
  const guest = createGuest(owner.service, env.iterationId, { name: 'Notification collaborator' })
  const request = owner.service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: 'Notification request', description: 'Notification verification content',
  })
  const deliveries: TaskNotification[] = []
  const topics: string[] = []
  const errors: unknown[] = []
  const changes = env.store.changes as unknown as { notify: (topic: string) => void }
  const originalNotify = changes.notify
  changes.notify = topic => { topics.push(topic) }
  const mode = { value: overrides.mode ?? 'record' as CollaborationNoticeMode }
  const language = { value: overrides.language ?? 'zh-CN' }
  const envVars = overrides.envVars ?? {}
  const notices = new CollaborationNotices({
    mode: () => mode.value,
    language: () => language.value,
    environment: () => envVars,
    deliver: notice => { deliveries.push(notice); return overrides.deliver?.(notice) },
    queue: overrides.queue,
    maxRetries: overrides.maxRetries ?? 2,
    retryDelayMs: overrides.retryDelayMs ?? (() => 1),
    now: () => 1_700_000_000_000,
    onError: error => errors.push(error),
  })
  notices.attach(owner)
  t.after(async () => {
    notices.dispose()
    changes.notify = originalNotify
    await owner.dispose()
    env.cleanup()
  })
  const key = `notice:${request.id}:pending:${request.currentVersion}`
  return {
    env, owner, guest, request, notices, deliveries, topics, errors, mode, language, envVars, key,
    emit(overrides2 = {}) {
      emitPending(owner, overrides2.iterationId ?? env.iterationId, overrides2.requestId ?? request.id,
        overrides2.version ?? request.currentVersion, overrides2.phase ?? 'pending')
    },
  }
}

test('Collaboration notification labels stay unchanged in Chinese and English', () => {
  assert.equal(collaborationNoticeLabel('pending', false), '协作请求待处理')
  assert.equal(collaborationNoticeLabel('completed', false), '协作请求已完成')
  assert.equal(collaborationNoticeLabel('needs_followup', false), '协作请求待跟进')
  assert.equal(collaborationNoticeLabel('pending', true), 'Collaboration request')
  assert.equal(collaborationNoticeLabel('completed', true), 'Verification passed')
  assert.equal(collaborationNoticeLabel('needs_followup', true), 'Follow-up needed')
})

test('Static and disabled switches: attention refreshes still happen, but no desktop notification is sent or recorded as sent', async t => {
  const silent = setupNotices(t, { mode: 'silent' })
  silent.emit()
  await delay(20)
  assert.deepEqual(silent.topics, ['attention'])
  assert.deepEqual(silent.deliveries, [])
  assert.equal(silent.owner.noticeSent(silent.key), false)
  assert.deepEqual(silent.errors, [])

  const disabled = setupNotices(t, { mode: 'record', envVars: { OCTODAY_DISABLE_COLLAB_NOTICES: '1' } })
  disabled.emit()
  await delay(20)
  assert.deepEqual(disabled.topics, ['attention'])
  assert.deepEqual(disabled.deliveries, [])
  assert.equal(disabled.owner.noticeSent(disabled.key), false)
  assert.deepEqual(disabled.errors, [])
})

test('record mode notifies after commit: successful records, duplicates, and stale events do not notify twice', async t => {
  const h = setupNotices(t, { language: 'en' })
  h.emit()
  await waitFor(() => h.owner.noticeSent(h.key))
  assert.equal(h.deliveries.length, 1)
  const notice = h.deliveries[0]!
  assert.equal(notice.kind, 'action')
  assert.equal(notice.runId, '')
  assert.equal(notice.title, '集卡活动')
  assert.equal(notice.label, 'Collaboration request')
  assert.equal(notice.collaboration?.iterationId, h.env.iterationId)
  assert.equal(notice.collaboration?.projectId, h.env.project.id)
  assert.equal(notice.collaboration?.requestId, h.request.id)
  assert.equal(notice.id, 1_700_000_000_000)
  assert.equal(notice.at, new Date(1_700_000_000_000).toISOString())
  assert.deepEqual(h.topics, ['attention'])

  h.emit()
  h.emit({ phase: 'completed' })
  h.emit({ version: 99 })
  await delay(20)
  assert.equal(h.deliveries.length, 1)
  assert.deepEqual(h.topics, ['attention'])
})

test('The same in-progress notification is delivered once, and late versions or missing iterations do not trigger false reminders', async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const h = setupNotices(t, { deliver: () => gate })
  h.emit()
  h.emit()
  await waitFor(() => h.deliveries.length === 1)
  assert.equal(h.deliveries.length, 1)
  assert.equal(h.owner.noticeSent(h.key), false)
  release()
  await waitFor(() => h.owner.noticeSent(h.key))
  assert.equal(h.deliveries.length, 1)
  assert.deepEqual(h.topics, ['attention'])

  const late = setupNotices(t)
  late.emit({ version: 99 })
  late.emit({ phase: 'completed' })
  await delay(10)
  assert.deepEqual(late.topics, [])
  assert.equal(late.deliveries.length, 0)
  late.emit({ iterationId: 'missing-iteration' })
  await delay(10)
  assert.deepEqual(late.topics, ['attention'])
  assert.equal(late.deliveries.length, 0)
})

test('Delivery failures write no sent record; bounded retries succeed or wait for a later callback to compensate', async t => {
  let calls = 0
  const recovered = setupNotices(t, {
    maxRetries: 2,
    retryDelayMs: () => 2,
    deliver: () => { calls++; if (calls <= 2) throw new Error('simulated delivery failure') },
  })
  recovered.emit()
  await waitFor(() => recovered.owner.noticeSent(recovered.key))
  assert.equal(calls, 3)
  assert.deepEqual(recovered.topics, ['attention'])
  assert.equal(recovered.errors.length, 2)

  let attempts = 0
  let fail = true
  const exhausted = setupNotices(t, {
    maxRetries: 1,
    retryDelayMs: () => 2,
    deliver: () => { attempts++; if (fail) return Promise.reject(new Error('persistent failure')) },
  })
  exhausted.emit()
  await waitFor(() => attempts === 2)
  await waitFor(() => exhausted.notices.pendingDeliveries === 0)
  assert.equal(exhausted.owner.noticeSent(exhausted.key), false)
  assert.equal(exhausted.errors.length, 2)
  assert.deepEqual(exhausted.topics, ['attention'])
  fail = false
  exhausted.emit()
  await waitFor(() => exhausted.owner.noticeSent(exhausted.key))
  assert.equal(attempts, 3)
  assert.deepEqual(exhausted.topics, ['attention'])
})

test('Queue throws or synchronous callback errors do not propagate to the submitter, and later compensation still works', async t => {
  let queueCalls = 0
  const h = setupNotices(t, {
    maxRetries: 1,
    retryDelayMs: () => 2,
    queue: task => { queueCalls++; if (queueCalls === 1) throw new Error('queue failure'); return task() },
  })
  assert.doesNotThrow(() => h.emit())
  await waitFor(() => h.owner.noticeSent(h.key))
  assert.equal(h.deliveries.length, 1)
  assert.equal(h.errors.length, 1)

  const broken = setupNotices(t)
  const changes = broken.env.store.changes as unknown as { notify: (topic: string) => void }
  changes.notify = () => { throw new Error('refresh failure') }
  assert.doesNotThrow(() => broken.emit())
  await delay(10)
  assert.equal(broken.deliveries.length, 0)
  assert.equal(broken.errors.length, 1)
})

test('Release/database switch clears in-flight and retry timers, old owners stop firing, and new owners deliver normally', async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const h = setupNotices(t, { deliver: () => gate })
  h.emit()
  await waitFor(() => h.deliveries.length === 1)
  h.notices.detach(h.owner)
  release()
  await delay(15)
  assert.equal(h.owner.noticeSent(h.key), false)
  assert.equal(h.notices.pendingDeliveries, 0)
  assert.deepEqual(h.topics, ['attention'])
  h.emit()
  await delay(10)
  assert.equal(h.deliveries.length, 1)

  let attempts = 0
  const retrying = setupNotices(t, {
    maxRetries: 3,
    retryDelayMs: () => 40,
    deliver: () => { attempts++; throw new Error('retry failure') },
  })
  retrying.emit()
  await waitFor(() => attempts === 1)
  retrying.notices.detach(retrying.owner)
  await delay(80)
  assert.equal(attempts, 1)
  retrying.notices.dispose()
  assert.throws(() => retrying.notices.attach(retrying.owner), /已释放/)

  const second = setupCollaboration()
  const secondOwner = new CollaborationOwner(second.store)
  t.after(async () => { await secondOwner.dispose(); second.cleanup() })
  const secondGuest = createGuest(secondOwner.service, second.iterationId)
  const secondRequest = secondOwner.service.submitRequest(secondGuest.sessionToken, second.iterationId, {
    type: 'defect', title: 'Request after switch', description: 'Switch verification',
  })
  h.notices.attach(secondOwner)
  h.emit()
  emitPending(secondOwner, second.iterationId, secondRequest.id, secondRequest.currentVersion, 'pending')
  await waitFor(() => h.deliveries.some(notice => notice.collaboration?.requestId === secondRequest.id))
  assert.equal(h.deliveries.filter(notice => notice.collaboration?.requestId === h.request.id).length, 1)
})

test('Listener callback errors do not affect committed responses, idempotent replay does not repeat callbacks, and transaction rollback sends no notifications', { timeout: 30_000 }, async t => {
  const env = setupCollaboration()
  const owner = new CollaborationOwner(env.store)
  const port = await freePort()
  t.after(async () => { await owner.dispose(); env.cleanup() })
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, env.preferences)
  const certificate = owner.status().tls!.certificate
  const guest = createGuest(owner.service, env.iterationId, { name: 'Listener collaborator' })
  const csrf = 'csrf-token'
  const headers = (token: string) => ({
    'Content-Type': 'application/json', 'X-Collab-CSRF': csrf,
    Cookie: `__Host-octoday_collab_session=${token}; __Host-octoday_collab_csrf=${csrf}`,
  })
  const post = (path: string, body: unknown, token = guest.sessionToken) => httpsRequest({
    port, hostHeader: `127.0.0.1:${port}`, ca: certificate, path, method: 'POST', headers: headers(token), body: JSON.stringify(body),
  })

  owner.setPendingHandler(() => { throw new Error('callback failure') })
  const submitted = await post(`/collab-api/iterations/${env.iterationId}/requests`, {
    type: 'requirement', title: 'Still submitted after callback failure', description: 'Content',
  })
  assert.equal(submitted.status, 201, submitted.text)
  assert.ok(owner.service.listOwnRequests(guest.sessionToken, env.iterationId).some(item => item.title === 'Still submitted after callback failure'))

  const calls: string[] = []
  owner.setPendingHandler((iterationId, requestId, version, phase) => {
    calls.push(`${iterationId}:${requestId}:${version}:${phase}`)
  })
  const request = env.service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'requirement', title: 'Progress replay request', description: 'Content',
  })
  env.service.db.prepare("UPDATE collab_requests SET status='approved' WHERE id=?").run(request.id)
  env.service.db.prepare(`INSERT INTO collab_progress_events
    (request_id,revision,round,state,action,note,instructions,links_json,attachment_ids_json,created_at,operation)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(request.id, 1, 1, 'awaiting_verification', 'deliver', 'Delivered', '', '[]', '[]', Date.now(), crypto.randomUUID())
  const operation = crypto.randomUUID()
  const progress = { action: 'feedback', revision: 1, operation, note: 'Feedback content', instructions: '', links: [], attachments: [] }
  const first = await post(`/collab-api/requests/${request.id}/progress`, progress)
  assert.equal(first.status, 200, first.text)
  const second = await post(`/collab-api/requests/${request.id}/progress`, progress)
  assert.equal(second.status, 200, second.text)
  assert.equal(JSON.parse(first.text).created, true)
  assert.equal(JSON.parse(second.text).created, false)
  assert.equal(calls.length, 1)

  calls.length = 0
  const countBefore = Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_requests').get() as { count: number }).count)
  env.service.db.exec(`CREATE TRIGGER fail_collab_version BEFORE INSERT ON collab_request_versions
    BEGIN SELECT RAISE(ABORT, 'simulated commit failure'); END`)
  const rolledBack = await post(`/collab-api/iterations/${env.iterationId}/requests`, {
    type: 'requirement', title: 'Rollback request', description: 'Content',
  })
  env.service.db.exec('DROP TRIGGER fail_collab_version')
  assert.equal(rolledBack.status, 500, rolledBack.text)
  assert.equal(calls.length, 0)
  assert.equal(Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_requests').get() as { count: number }).count), countBefore)
})

async function openNoticeEvents(app: Awaited<ReturnType<typeof serve>>) {
  const client = crypto.randomUUID()
  const controller = new AbortController()
  const events: Array<{ event: string; data: any }> = []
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
  return new Promise<{ status: number; json: any; setCookies: string[] }>((resolve, reject) => {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body)
    const headers: Record<string, string | number> = { Host: `127.0.0.1:${port}`, ...options.headers }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(body)
    }
    const request = httpsRequest({
      port, hostHeader: `127.0.0.1:${port}`, path, method: options.method ?? 'GET', rejectUnauthorized: false, headers,
      ca: '', ...(body === undefined ? {} : { body }),
    })
    request.then(response => {
      let json: any
      try { json = response.text ? JSON.parse(response.text) : undefined } catch { json = response.text }
      const raw = response.headers['set-cookie']
      resolve({ status: response.status, json, setCookies: Array.isArray(raw) ? raw : raw ? [raw] : [] })
    }, reject)
  })
}

function storeCookies(response: { setCookies: string[] }, cookies: Record<string, string>) {
  for (const raw of response.setCookies) {
    const first = raw.split(';')[0] ?? ''
    const index = first.indexOf('=')
    if (index > 0) cookies[first.slice(0, index).trim()] = decodeURIComponent(first.slice(index + 1).trim())
  }
}

async function collaborationContext(app: Awaited<ReturnType<typeof serve>>, h: Awaited<ReturnType<typeof harness>>, label: string) {
  const directory = join(h.dir, `${label}-project`)
  mkdirSync(directory, { recursive: true })
  const project = await app.api<Project>('/config/projects', 'POST', { name: `${label} project`, directory })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: `${label} iteration` })
  const port = await freePort()
  const action = (name: string, body: object = {}) => app.api<any>('/collaboration/' + name, 'POST', { iterationId: iteration.id, ...body })
  await action('start', { host: '127.0.0.1', port, dns: '' })
  await action('open', { title: 'Public iteration', description: 'Public description' })
  const { link } = await action('invite')
  const inviteToken = String(link).split('/invite/')[1]
  const cookies: Record<string, string> = {}
  storeCookies(await guestRequest(port, `/invite/${inviteToken}`), cookies)
  const headers = () => ({
    Cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; '),
    'X-Collab-CSRF': cookies['__Host-octoday_collab_csrf'] ?? '',
  })
  const redeemed = await guestRequest(port, `/collab-api/invitation/${inviteToken}/redeem`, {
    method: 'POST', headers: headers(), body: { action: 'new', name: `${label} collaborator` },
  })
  assert.equal(redeemed.status, 200, JSON.stringify(redeemed.json))
  storeCookies(redeemed, cookies)
  return {
    iterationId: iteration.id, port, action,
    submit: (body: object) => guestRequest(port, `/collab-api/iterations/${iteration.id}/requests`, { method: 'POST', headers: headers(), body }),
  }
}

function readNotificationLog(app: { notificationLogPath?: string }) {
  if (!app.notificationLogPath || !existsSync(app.notificationLogPath)) return [] as Array<Record<string, any>>
  return readFileSync(app.notificationLogPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, any>)
}

function readDesktopCalls(path: string) {
  if (!existsSync(path)) return [] as Array<Record<string, any>>
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, any>)
}

function noticeMetaKeys(dataDirectory: string) {
  if (!existsSync(join(dataDirectory, 'workbench.sqlite'))) return [] as string[]
  const db = new DatabaseSync(join(dataDirectory, 'workbench.sqlite'), { readOnly: true })
  try {
    return (db.prepare("SELECT key FROM collab_meta WHERE key LIKE 'notice:%' ORDER BY key").all() as { key: string }[]).map(row => row.key)
  } finally { db.close() }
}

test('Silent process: submitting a collaboration request triggers an attention refresh with zero real desktop calls and zero simulated delivery records', { timeout: 60_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, {
    OCTODAY_DISABLE_COLLAB_NOTICES: '0', OCTODAY_TEST_DESKTOP_LOG: desktopLog,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const stream = await openNoticeEvents(app)
  await waitFor(() => stream.events.some(event => event.event === 'notices'), 5000, 'notification stream was not established')
  const context = await collaborationContext(app, h, 'silent')
  const submitted = await context.submit({ type: 'requirement', title: 'Silent collaboration request', description: 'Content' })
  assert.equal(submitted.status, 201, JSON.stringify(submitted.json))
  await waitFor(() => stream.events.some(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention')), 5000, 'collaboration pending refresh was not received')
  await delay(400)
  assert.equal(readNotificationLog(app).length, 0)
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  assert.equal(existsSync(desktopLog), false)
  assert.deepEqual(noticeMetaKeys(join(h.dir, 'data')), [])
  stream.close()
})

test('record-mode process: duplicate collaboration submissions record one desktop delivery and one sent record', { timeout: 60_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const context = await collaborationContext(app, h, 'record')
  const body = { type: 'requirement', title: 'Duplicate collaboration request', description: 'Content', clientRequestId: 'duplicate-request-1' }
  const first = await context.submit(body)
  assert.equal(first.status, 201, JSON.stringify(first.json))
  const second = await context.submit(body)
  assert.equal(second.status, 201, JSON.stringify(second.json))
  assert.equal(second.json.id, first.json.id)
  await waitFor(() => readNotificationLog(app).some(item => item.source === 'collaboration'), 5000, 'collaboration notification was not recorded')
  await delay(400)
  const records = readNotificationLog(app).filter(item => item.source === 'collaboration')
  assert.equal(records.length, 1)
  const record = records[0]!
  assert.equal(record.notice.label, '协作请求待处理')
  assert.equal(record.notice.title, 'record iteration')
  assert.equal(record.notice.collaboration?.requestId, first.json.id)
  assert.match(record.payload.url, /collaboration=requests&request=/)
  assert.equal(noticeMetaKeys(join(h.dir, 'data')).length, 1)
  assert.deepEqual(readDesktopCalls(desktopLog), [])
})

test('Collaboration notification delivery failure still returns 201 and persists data, writes no sent record, and leaves the service usable after retries are exhausted', { timeout: 60_000 }, async t => {
  const h = await harness()
  const blockedLog = join(h.dir, 'blocked-notification-log')
  mkdirSync(blockedLog)
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_NOTIFICATIONS_LOG: blockedLog,
    OCTODAY_TEST_DESKTOP_LOG: desktopLog,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const context = await collaborationContext(app, h, 'failure')
  const submitted = await context.submit({ type: 'requirement', title: 'Failed-delivery collaboration', description: 'Content' })
  assert.equal(submitted.status, 201, JSON.stringify(submitted.json))
  await delay(1600)
  const pending = await app.api<Array<{ id: string }>>('/collaboration/pending')
  assert.ok(pending.some(item => item.id === submitted.json.id))
  assert.deepEqual(noticeMetaKeys(join(h.dir, 'data')), [])
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  const status = await app.managerFetch(`${app.baseUrl}/api/collaboration/status`)
  assert.equal(status.status, 200)
})

test('After switching data directories, old listeners close, old notifications are not re-sent, and sent records follow the new database', { timeout: 60_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const context = await collaborationContext(app, h, 'switch')
  const submitted = await context.submit({ type: 'requirement', title: 'Request before switch', description: 'Content' })
  assert.equal(submitted.status, 201, JSON.stringify(submitted.json))
  await waitFor(() => readNotificationLog(app).some(item => item.source === 'collaboration'), 5000, 'collaboration notification was not recorded')
  const target = join(h.dir, 'switched-data')
  mkdirSync(target)
  const preferences = await app.api<{ dataDirectory: string }>('/preferences')
  const updated = await app.api<{ dataDirectory: string }>('/preferences', 'PUT', { ...preferences, dataDirectory: target })
  assert.equal(updated.dataDirectory, target)
  await delay(600)
  const status = await app.api<{ url?: string }>('/collaboration/status')
  assert.equal(status.url, undefined)
  assert.equal(readNotificationLog(app).filter(item => item.source === 'collaboration').length, 1)
  assert.equal(noticeMetaKeys(target).length, 1)
  const pending = await app.api<Array<{ id: string }>>('/collaboration/pending')
  assert.ok(pending.some(item => item.id === submitted.json.id))
  await assert.rejects(() => guestRequest(context.port, '/check'), /ECONNREFUSED|connect/i)
  assert.deepEqual(readDesktopCalls(desktopLog), [])
})


test('Release and database switch: seen sets are isolated by data owner, migrated copies refresh once on first run, and duplicate events from the same owner stay deduplicated', async t => {
  const source = setupCollaboration()
  const sourceOwner = new CollaborationOwner(source.store)
  let targetStore: typeof source.store | undefined
  let sourceDisposed = false
  let targetOwnerDisposed = false
  let targetClosed = false
  const deliveries: TaskNotification[] = []
  const errors: unknown[] = []
  const mode = { value: 'silent' as CollaborationNoticeMode }
  const notices = new CollaborationNotices({
    mode: () => mode.value,
    language: () => 'zh-CN',
    deliver: notice => { deliveries.push(notice) },
    now: () => 1_700_000_000_000,
    onError: error => errors.push(error),
  })
  t.after(async () => {
    notices.dispose()
    if (!sourceDisposed) { try { await sourceOwner.dispose() } catch {} }
    if (!targetOwnerDisposed) { try { await targetOwner.dispose() } catch {} }
    try { targetStore?.close() } catch {}
    source.cleanup()
  })

  const sourceTopics: string[] = []
  const sourceChanges = source.store.changes as unknown as { notify: (topic: string) => void }
  sourceChanges.notify = topic => { sourceTopics.push(topic) }
  const guest = createGuest(sourceOwner.service, source.iterationId, { name: 'Migration notification collaborator' })
  const request = sourceOwner.service.submitRequest(guest.sessionToken, source.iterationId, {
    type: 'requirement', title: 'Cross-owner notification', description: 'Content',
  })
  notices.attach(sourceOwner)
  emitPending(sourceOwner, source.iterationId, request.id, request.currentVersion, 'pending')
  await delay(20)
  assert.deepEqual(sourceTopics, ['attention'])
  assert.equal(sourceOwner.noticeSent(`notice:${request.id}:pending:${request.currentVersion}`), false)

  const targetDir = join(source.dir, 'notified-target')
  mkdirSync(targetDir, { recursive: true })
  const preferencesFile = join(source.dir, 'notified-preferences.json')
  savePreferences(preferencesFile, source.preferences)
  const migrated = migrateDataDirectory({
    sourceStore: source.store, targetDirectory: targetDir, preferencesFile, preferences: source.preferences,
    now: source.clock.value + 1000,
  })
  targetStore = migrated.targetStore
  const targetOwner = new CollaborationOwner(targetStore)
  const targetTopics: string[] = []
  const targetChanges = targetStore.changes as unknown as { notify: (topic: string) => void }
  targetChanges.notify = topic => { targetTopics.push(topic) }
  const migratedRow = targetStore.db.prepare('SELECT id,current_version FROM collab_requests WHERE id=?').get(request.id)
  assert.ok(migratedRow)

  // Same request key in a migrated copy must refresh target attention once instead of being
  // suppressed by the previous owner's seen set.
  notices.attach(targetOwner)
  emitPending(targetOwner, source.iterationId, request.id, request.currentVersion, 'pending')
  await delay(20)
  assert.deepEqual(targetTopics, ['attention'])
  assert.deepEqual(deliveries, [])

  // Repeated callbacks from the same data owner stay deduplicated.
  emitPending(targetOwner, source.iterationId, request.id, request.currentVersion, 'pending')
  await delay(20)
  assert.deepEqual(targetTopics, ['attention'])

  // Detach/reattach of the same owner keeps its seen set.
  notices.detach(targetOwner)
  notices.attach(targetOwner)
  emitPending(targetOwner, source.iterationId, request.id, request.currentVersion, 'pending')
  await delay(20)
  assert.deepEqual(targetTopics, ['attention'])

  // Record mode still delivers and records once after a silent first refresh.
  mode.value = 'record'
  emitPending(targetOwner, source.iterationId, request.id, request.currentVersion, 'pending')
  await waitFor(() => targetOwner.noticeSent(`notice:${request.id}:pending:${request.currentVersion}`))
  assert.equal(deliveries.length, 1)
  assert.deepEqual(targetTopics, ['attention'])
  emitPending(targetOwner, source.iterationId, request.id, request.currentVersion, 'pending')
  await delay(20)
  assert.equal(deliveries.length, 1)
  assert.deepEqual(targetTopics, ['attention'])

  await targetOwner.dispose()
  targetOwnerDisposed = true
  targetStore.close()
  targetClosed = true
  await sourceOwner.dispose()
  sourceDisposed = true
  assert.deepEqual(errors, [])
})
