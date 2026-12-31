import { resultBlocker } from '../shared/result-blocker.ts'
import { taskAttention, setTaskAttentionResolved } from '../server/run/task-attention.ts'
import { runAlert } from '../src/run/run-alert.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  createDesktopNotifier, desktopPayload, desktopTestMarker, resolveNotificationMode, TEST_NOTIFICATION_MARKER,
} from '../server/desktop-notifications.ts'
import { Store } from '../server/storage/index.ts'
import { TaskNotificationDelivery } from '../server/task-notification-delivery.ts'
import { Workflow } from '../server/run/workflow.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import type { Preferences } from '../shared/preferences.ts'
import { taskNotificationPath } from '../shared/task-notifications.ts'
import type { TaskNotification } from '../shared/task-notifications.ts'
import type { Iteration, Project, Run } from '../shared/contracts.ts'
import { harness, serve, waitForRun } from './support.ts'

// Chinese fixture text and expected labels cover localized notification copy,
// result-blocker parsing, Unicode payload escaping, and preserved user content.
test('Task notifications persist, approvals display independently, clear after resolution, and distinguish acceptance failures', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: '', mode: 'agent', model: '' })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: '整理报名', brief: '', start: false })
  assert.deepEqual(store.listTaskNotices(), [])
  run.status = 'waiting_approval'
  run.pending = [{ id: 'approve:1', type: 'approval', title: '授权', detail: '内部请求内容' }]
  store.saveRun(run)
  const [approval] = store.listTaskNotices()
  assert.equal(approval.label, '等待授权')
  assert.equal(approval.detail, undefined)
  assert.match(taskNotificationPath(approval), /interaction=approve%3A1$/)
  run.pending.push({ id: 'approve:2', type: 'approval', title: '授权', detail: '' })
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(item => item.interactionId), ['approve:2', 'approve:1'])
  run.pending = []
  run.status = 'waiting_stage'
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(item => item.label), ['等待放行'])

  run.status = 'succeeded'
  run.attempts[0] = [{ number: 1, status: 'succeeded', startedAt: run.createdAt, acceptance: { status: 'failed', message: '测试失败' } }]
  store.saveRun(run)
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(({ kind, label }) => ({ kind, label })), [{ kind: 'failed', label: '执行结束，验收需处理' }])
  run.attempts[0].push({ number: 2, status: 'succeeded', startedAt: run.createdAt, acceptance: { status: 'passed', message: '' } })
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(item => item.kind), ['completed', 'failed'])

  run.status = 'failed'
  run.error = 'Agent 请求超时 · session/load'
  run.attempts[0].push({ number: 3, status: 'failed', startedAt: run.createdAt })
  store.saveRun(run)
  const [failure] = store.listTaskNotices()
  assert.equal(failure.label, '任务失败')
  assert.equal(failure.detail, run.error)
  assert.match(taskNotificationPath(failure), /execution=timeline$/)
})

test('Task notifications send only an in-app notice after foreground acknowledgment, and use system notifications in the background or after the page closes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const desktop: number[] = []
  const received: number[] = []
  const delivery = new TaskNotificationDelivery(notice => desktop.push(notice.id))
  const close = delivery.connect('tab', (event, notice) => {
    if (event === 'delivery' && !Array.isArray(notice)) received.push(notice.id)
    return true
  })
  const notice: TaskNotification = { id: 1, runId: randomUUID(), at: '', title: '任务', label: '等待授权', kind: 'action' }
  delivery.report('tab', 1, true)
  delivery.publish([notice], [notice])
  t.mock.timers.tick(250)
  assert.deepEqual(received, [1])
  assert.equal(delivery.report('tab', 2, true, 1), true)
  t.mock.timers.tick(1800)
  assert.deepEqual(desktop, [])

  delivery.report('tab', 4, false)
  delivery.report('tab', 3, true)
  const background = { ...notice, id: 2 }
  delivery.publish([background], [background])
  t.mock.timers.tick(250)
  delivery.report('tab', 5, true)
  const closed = { ...notice, id: 3 }
  delivery.publish([closed], [closed])
  close()
  t.mock.timers.tick(250)
  assert.deepEqual(desktop, [2, 3])

  delivery.connect('stale', () => true)
  delivery.report('stale', 1, true)
  const missingAck = { ...notice, id: 4 }
  delivery.publish([missingAck], [missingAck])
  t.mock.timers.tick(250)
  t.mock.timers.tick(1800)
  assert.deepEqual(desktop, [2, 3, 4])
  const resolved = { ...notice, id: 5 }
  delivery.publish([resolved], [resolved])
  delivery.publish([])
  t.mock.timers.tick(2500)
  assert.deepEqual(desktop, [2, 3, 4])
})

const desktopNotice: TaskNotification = { id: 1, at: '', runId: 'task-1', title: '--草稿 <代码> & 引号\0', label: '等待授权', kind: 'action', interactionId: 'approve:1' }
const desktopOrigin = 'http://127.0.0.1:4317'
const desktopTaskUrl = `${desktopOrigin}/#/runs/task-1?interaction=approve%3A1`

test('macOS prefers the dedicated notification bundle with the OctoDay icon and falls back step by step when unauthorized or missing', async () => {
  const brandedBinary = '/cache/OctoDay.app/Contents/MacOS/terminal-notifier'
  const titleArgs = ['-title', 'OctoDay · 等待授权', '-message', '--草稿 <代码> & 引号', '-open', desktopTaskUrl]

  const brandedCalls: Array<[string, string[]]> = []
  const branded = createDesktopNotifier('darwin', async (file, args) => { brandedCalls.push([file, args]); return '' },
    undefined, async () => brandedBinary)
  await branded(desktopNotice, desktopOrigin)
  assert.deepEqual(brandedCalls, [[brandedBinary, titleArgs]])

  // When the dedicated bundle has not yet been granted notification permission, fall back to terminal-notifier's own permission.
  const fallbackCalls: string[] = []
  const fallback = createDesktopNotifier('darwin', async (file) => {
    fallbackCalls.push(file)
    if (file === brandedBinary) throw Object.assign(new Error('not authorized'), { code: 3 })
    return ''
  }, undefined, async () => brandedBinary)
  await fallback(desktopNotice, desktopOrigin)
  assert.deepEqual(fallbackCalls, [brandedBinary, 'terminal-notifier'])

  // When preparing the icon bundle fails, plain terminal-notifier still works.
  const prepareFailed: string[] = []
  const preparedError = createDesktopNotifier('darwin', async (file, args) => { prepareFailed.push(file); return args.join() },
    undefined, async () => { throw new Error('codesign failed') })
  await preparedError(desktopNotice, desktopOrigin)
  assert.deepEqual(prepareFailed, ['terminal-notifier'])

  // Without a local terminal-notifier, use the system AppleScript.
  const calls: Array<[string, string[]]> = []
  const builtIn = createDesktopNotifier('darwin', async (file, args) => {
    if (file === 'terminal-notifier') throw Object.assign(new Error(), { code: 'ENOENT' })
    calls.push([file, args])
    return ''
  }, undefined, async () => undefined)
  await builtIn(desktopNotice, desktopOrigin)
  const [program, args] = calls[0]
  assert.equal(program, '/usr/bin/osascript')
  assert.match(args[1], /display notification \(item 2 of argv\)/)
  assert.deepEqual(args.slice(2), ['--', 'OctoDay · 等待授权', '--草稿 <代码> & 引号'])
})

test('Linux attaches an open-task action and OctoDay icon when supported, while older notify-send can still show notifications', async () => {
  const calls: string[][] = []
  const opened: string[] = []
  const modern = createDesktopNotifier('linux', async (file, args) => {
    assert.equal(file, 'notify-send')
    calls.push(args)
    return args[0] === '--help' ? '  -A, --action=TEXT\n  -a, --app-name=NAME\n  -i, --icon=ICON' : 'octoday-open\n'
  }, url => opened.push(url), undefined, { linux: '/cache/octoday.png' })
  await Promise.all([modern(desktopNotice, desktopOrigin), modern(desktopNotice, desktopOrigin)])
  assert.deepEqual(calls, [['--help'], ...Array.from({ length: 2 }, () => [
    '--expire-time=10000', '--app-name=OctoDay', '--icon=/cache/octoday.png', '--action=octoday-open=打开任务', '--', 'OctoDay · 等待授权', '--草稿 &lt;代码&gt; &amp; 引号',
  ])])
  assert.deepEqual(opened, [desktopTaskUrl, desktopTaskUrl])

  const legacy = createDesktopNotifier('linux', async (_file, args) => { calls.push(args); return '' }, () => assert.fail('Legacy version does not support notification actions'))
  await legacy(desktopNotice, desktopOrigin)
  assert.deepEqual(calls.at(-1), ['--expire-time=10000', '--', 'OctoDay · 等待授权', '--草稿 &lt;代码&gt; &amp; 引号'])
})

test('When an executor returns normally but explicitly reports a paused task, notifications, todos, summaries, and details agree', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: '', mode: 'agent', model: '' })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'Implement card', brief: '', start: false })
  const reason = '任务暂停：Figma MCP 未就绪'
  run.status = 'succeeded'
  run.attempts[0] = [{ number: 1, status: 'succeeded', startedAt: run.createdAt, output: '## **' + reason + '**\n\n未改任何代码。' }]
  store.saveRun(run)
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(n => [n.kind, n.label, n.detail]), [['failed', '执行受阻，请查看结果', reason]])
  assert.equal(store.summaries()[0].resultBlocker, reason)
  assert.equal(store.getRun(run.id)?.status, 'succeeded')
  assert.equal(runAlert({ run, attempt: run.attempts[0][0] })?.text, reason)
  const [item] = taskAttention(store, {})
  assert.equal(item.kind, 'blocked')
  setTaskAttentionResolved(store, run.id, item.id, item.resolutionRevision!, true)
  assert.deepEqual(taskAttention(store, {}), [])
})

test('Ordinary statements, recovered status, quotes, and unfinished output do not trigger blocked reminders', () => {
  for (const text of ['阻塞原因：无', '任务暂停功能已实现', '只读分析结束，未改任何代码', '任务暂停后已恢复', '任务受阻：权限问题已解决', '> 任务暂停', '已完成\n阻塞原因：无', '如果任务受阻，请联系我']) {
    assert.equal(resultBlocker('succeeded', text), undefined)
  }
  assert.equal(resultBlocker('running', '任务暂停'), undefined)
  assert.equal(resultBlocker('succeeded', '执行结果：无法继续实施，缺少权限'), '无法继续实施，缺少权限')
})

test('Test notification mode is selected only by explicit instance variables, real test deliveries carry a prominent marker, and the production default stays unchanged', async () => {
  assert.equal(resolveNotificationMode({}), 'production')
  assert.equal(resolveNotificationMode({ OCTODAY_DISABLE_COLLAB_NOTICES: '1' }), 'production')
  assert.equal(resolveNotificationMode({ OCTODAY_TEST_NOTIFICATIONS: 'silent' }), 'silent')
  assert.equal(resolveNotificationMode({ OCTODAY_TEST_NOTIFICATIONS: 'record' }), 'record')
  assert.equal(resolveNotificationMode({ OCTODAY_TEST_NOTIFICATIONS: 'real' }), 'real')
  assert.throws(() => resolveNotificationMode({ OCTODAY_TEST_NOTIFICATIONS: 'off' }), /只接受/)
  assert.equal(desktopTestMarker('production'), '')
  assert.equal(desktopTestMarker('silent'), '')
  assert.equal(desktopTestMarker('record'), '')
  assert.equal(desktopTestMarker('real'), `${TEST_NOTIFICATION_MARKER} `)
  const plain = desktopPayload(desktopNotice, desktopOrigin)
  assert.deepEqual(plain, { title: 'OctoDay · 等待授权', body: '--草稿 <代码> & 引号', url: desktopTaskUrl })
  const marked = desktopPayload(desktopNotice, desktopOrigin, desktopTestMarker('real'))
  assert.equal(marked.title, `${TEST_NOTIFICATION_MARKER} OctoDay · 等待授权`)
  assert.equal(marked.body, `${TEST_NOTIFICATION_MARKER} --草稿 <代码> & 引号`)
  assert.equal(marked.url, desktopTaskUrl)

  const calls: string[][] = []
  const notifier = createDesktopNotifier('linux', async (_file, args) => { calls.push(args); return '' },
    () => {}, undefined, {}, { testMarker: desktopTestMarker('real') })
  await notifier(desktopNotice, desktopOrigin)
  assert.deepEqual(calls.at(-1)?.slice(-2), [
    `${TEST_NOTIFICATION_MARKER} OctoDay · 等待授权`, `${TEST_NOTIFICATION_MARKER} --草稿 &lt;代码&gt; &amp; 引号`,
  ])
})

test('Silent delivery keeps notification data and subscription events without foreground popups, timeout fallbacks, or desktop calls', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const desktop: number[] = []
  const events: Array<{ event: string; data: unknown }> = []
  const delivery = new TaskNotificationDelivery(notice => desktop.push(notice.id), { silent: true })
  const close = delivery.connect('tab', (event, data) => {
    if (event === 'delivery') assert.fail('Silent instance must not send foreground popup events')
    events.push({ event, data })
    return true
  })
  delivery.report('tab', 1, true)
  const notice: TaskNotification = { id: 9, runId: randomUUID(), at: '', title: '静默任务', label: '任务完成', kind: 'completed' }
  delivery.publish([notice], [notice])
  assert.equal(delivery.report('tab', 2, true, 9), false)
  t.mock.timers.tick(250)
  t.mock.timers.tick(1800)
  t.mock.timers.tick(3000)
  assert.deepEqual(desktop, [])
  const noticesEvents = events.filter(event => event.event === 'notices')
  assert.equal(noticesEvents.length, 2)
  assert.deepEqual((noticesEvents.at(-1)!.data as TaskNotification[]).map(item => item.id), [9])
  close()
  const updated = { ...notice, id: 10, title: '静默更新' }
  delivery.publish([updated, notice], [updated])
  t.mock.timers.tick(5000)
  assert.deepEqual(desktop, [])
  assert.equal(events.filter(event => event.event === 'delivery').length, 0)
})

test('Silent and simulated-delivery instances run in parallel without affecting each other; the simulated instance covers ack, timeout, background, disconnect, and cancel', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const silentDesktop: number[] = []
  const silentDeliveries: number[] = []
  const silent = new TaskNotificationDelivery(notice => silentDesktop.push(notice.id), { silent: true })
  const silentClose = silent.connect('silent-tab', (event, data) => {
    if (event === 'delivery' && !Array.isArray(data)) silentDeliveries.push(data.id)
    return true
  })
  const recorded: number[] = []
  const deliveries: number[] = []
  const recordedDelivery = new TaskNotificationDelivery(notice => recorded.push(notice.id))
  const close = recordedDelivery.connect('tab', (event, data) => {
    if (event === 'delivery' && !Array.isArray(data)) deliveries.push(data.id)
    return true
  })
  silent.report('silent-tab', 1, true)
  recordedDelivery.report('tab', 1, true)
  const notice = (id: number): TaskNotification => ({ id, runId: randomUUID(), at: '', title: `任务 ${id}`, label: '任务完成', kind: 'completed' })
  const one = notice(1), two = notice(2)
  silent.publish([one], [one])
  recordedDelivery.publish([two], [two])
  t.mock.timers.tick(250)
  assert.deepEqual(deliveries, [2])
  assert.deepEqual(silentDeliveries, [])
  assert.equal(recordedDelivery.report('tab', 2, true, 2), true)
  t.mock.timers.tick(1800)
  assert.deepEqual(recorded, [])
  recordedDelivery.report('tab', 3, true)
  const three = notice(3)
  recordedDelivery.publish([three, two], [three])
  t.mock.timers.tick(250)
  assert.deepEqual(deliveries, [2, 3])
  t.mock.timers.tick(1800)
  assert.deepEqual(recorded, [3])
  recordedDelivery.report('tab', 4, false)
  const four = notice(4)
  recordedDelivery.publish([four, three, two], [four])
  t.mock.timers.tick(250)
  assert.deepEqual(recorded, [3, 4])
  close()
  const five = notice(5)
  recordedDelivery.publish([five, four, three, two], [five])
  t.mock.timers.tick(250)
  assert.deepEqual(recorded, [3, 4, 5])
  const six = notice(6)
  recordedDelivery.publish([six, five, four, three, two], [six])
  recordedDelivery.publish([five, four, three, two], [])
  t.mock.timers.tick(2500)
  assert.deepEqual(recorded, [3, 4, 5])
  assert.deepEqual(silentDeliveries, [])
  assert.deepEqual(silentDesktop, [])
  silentClose()
})

type ServeApp = Awaited<ReturnType<typeof serve>>
type StreamEvent = { event: string; data: any }

function delay(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)) }

async function waitUntil<T>(check: () => T | undefined | false, timeout: number, message: string): Promise<T> {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = check()
    if (value) return value
    await delay(30)
  }
  throw new Error(message)
}

function readNotificationLog(app: { notificationLogPath?: string }) {
  if (!app.notificationLogPath || !existsSync(app.notificationLogPath)) return [] as Array<Record<string, any>>
  return readFileSync(app.notificationLogPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, any>)
}

const desktopProbePreload = new URL('./fixtures/desktop-notification-probe.ts', import.meta.url)

function readDesktopCalls(path: string) {
  if (!existsSync(path)) return [] as Array<Record<string, any>>
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, any>)
}

function readEnvProbe(path: string) {
  assert.ok(existsSync(path), 'Notification probe did not write env record')
  return JSON.parse(readFileSync(path, 'utf8').trim()) as {
    pid: number
    notificationMode: string | null
    notificationLog: string | null
    collabNoticesDisabled: string | null
  }
}

async function openNoticeEvents(app: ServeApp) {
  const client = randomUUID()
  const controller = new AbortController()
  const events: StreamEvent[] = []
  const response = await app.managerFetch(`${app.baseUrl}/api/task-notifications/events?client=${client}`, { signal: controller.signal })
  assert.equal(response.status, 200)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let revision = 0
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
    } catch {
      // Stream ended by the test teardown or service shutdown.
    }
  })()
  return {
    client,
    events,
    async report(active: boolean, delivered?: number) {
      return app.api<{ accepted: boolean }>(`/task-notifications/${client}`, 'POST', {
        revision: ++revision, active, ...(delivered === undefined ? {} : { delivered }),
      })
    },
    close() {
      controller.abort()
      void reader.cancel().catch(() => {})
    },
  }
}

async function freePort() {
  const probe = createNetServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = (probe.address() as { port: number }).port
  await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()))
  return port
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
      host: '127.0.0.1', port, path, method: options.method ?? 'GET', rejectUnauthorized: false, headers,
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json: any
        try { json = text ? JSON.parse(text) : undefined } catch { json = text }
        const raw = response.headers['set-cookie']
        resolve({ status: response.statusCode ?? 0, json, setCookies: Array.isArray(raw) ? raw : raw ? [raw] : [] })
      })
    })
    request.on('error', reject)
    if (body !== undefined) request.write(body)
    request.end()
  })
}

function storeCookies(response: { setCookies: string[] }, cookies: Record<string, string>) {
  for (const raw of response.setCookies) {
    const first = raw.split(';')[0] ?? ''
    const index = first.indexOf('=')
    if (index > 0) cookies[first.slice(0, index).trim()] = decodeURIComponent(first.slice(index + 1).trim())
  }
}

async function submitGuestRequest(app: ServeApp, projectDirectory: string, title: string) {
  const directory = join(projectDirectory, 'collab-project')
  mkdirSync(directory, { recursive: true })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Notification collaboration project', directory })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: 'Notification iteration' })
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
    method: 'POST', headers: headers(), body: { action: 'new', name: 'Guest A' },
  })
  assert.equal(redeemed.status, 200, JSON.stringify(redeemed.json))
  storeCookies(redeemed, cookies)
  const submitted = await guestRequest(port, `/collab-api/iterations/${iteration.id}/requests`, {
    method: 'POST', headers: headers(), body: { type: 'requirement', title, description: 'Synthetic content' },
  })
  assert.equal(submitted.status, 201, JSON.stringify(submitted.json))
  return submitted.json.id as string
}

function noticeMetaKeys(dataDirectory: string) {
  const db = new DatabaseSync(join(dataDirectory, 'workbench.sqlite'), { readOnly: true })
  try {
    return (db.prepare("SELECT key FROM collab_meta WHERE key LIKE 'notice:%' ORDER BY key").all() as { key: string }[]).map(row => row.key)
  } finally { db.close() }
}

async function createProject(app: ServeApp, directory: string, name: string) {
  mkdirSync(directory, { recursive: true })
  return app.api<Project>('/config/projects', 'POST', { name, directory })
}

async function configureEngineAndProject(app: ServeApp, h: Awaited<ReturnType<typeof harness>>, name: string) {
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  return createProject(app, h.project, name)
}

async function runTo(app: ServeApp, projectId: string, goal: string, status: 'succeeded' | 'waiting_approval' | 'failed', extra: object = {}) {
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId, engineId: 'cursor-default', goal, start: true, ...extra,
  })
  return waitForRun(app.api, run.id, status)
}

test('Silent and simulated-delivery test instances run in parallel: silent has zero popups and desktop calls, simulated delivers completely without duplicates', { timeout: 120_000 }, async t => {
  const silentHarness = await harness()
  const recordHarness = await harness()
  const silentDesktopLog = join(silentHarness.dir, 'desktop-calls.jsonl')
  const recordDesktopLog = join(recordHarness.dir, 'desktop-calls.jsonl')
  const silentProbe = join(silentHarness.dir, 'env-probe.json')
  const recordProbe = join(recordHarness.dir, 'env-probe.json')
  const silent = await serve(silentHarness.dir, {
    OCTODAY_DISABLE_COLLAB_NOTICES: '0', OCTODAY_TEST_DESKTOP_LOG: silentDesktopLog, OCTODAY_TEST_ENV_PROBE: silentProbe,
  }, desktopProbePreload)
  const record = await serve(recordHarness.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: recordDesktopLog, OCTODAY_TEST_ENV_PROBE: recordProbe,
  }, desktopProbePreload)
  t.after(async () => {
    await silent.stop(); await record.stop()
    await silentHarness.cleanup(); await recordHarness.cleanup()
  })
  assert.equal(silent.notificationMode, 'silent')
  assert.equal(record.notificationMode, 'record')
  const silentEnv = readEnvProbe(silentProbe)
  assert.equal(silentEnv.notificationMode, 'silent')
  assert.equal(silentEnv.notificationLog, join(silentHarness.dir, 'test-notifications.jsonl'))
  assert.equal(silentEnv.collabNoticesDisabled, '0')
  const recordEnv = readEnvProbe(recordProbe)
  assert.equal(recordEnv.notificationMode, 'record')
  assert.equal(recordEnv.notificationLog, join(recordHarness.dir, 'test-notifications.jsonl'))
  assert.equal(recordEnv.collabNoticesDisabled, null)
  const silentProject = await configureEngineAndProject(silent, silentHarness, 'Silent project')
  const silentApproval = await createProject(silent, join(silentHarness.dir, 'silent-approval'), 'Silent approval project')
  const silentFailed = await createProject(silent, join(silentHarness.dir, 'silent-failed'), 'Silent failure project')
  const recordProject = await configureEngineAndProject(record, recordHarness, 'Record project')
  const recordApproval = await createProject(record, join(recordHarness.dir, 'record-approval'), 'Record approval project')
  const recordFailed = await createProject(record, join(recordHarness.dir, 'record-failed'), 'Record failure project')

  const silentStream = await openNoticeEvents(silent)
  const recordStream = await openNoticeEvents(record)
  await waitUntil(() => silentStream.events.some(event => event.event === 'notices'), 5000, 'Silent instance did not establish notification stream')
  await waitUntil(() => recordStream.events.some(event => event.event === 'notices'), 5000, 'Record instance did not establish notification stream')
  // No foreground client yet: silent stays quiet while the simulated instance records one delivery.
  await runTo(silent, silentProject.id, 'Silent completion without client', 'succeeded')
  await runTo(record, recordProject.id, 'Record completion without client', 'succeeded')
  await waitUntil(() => readNotificationLog(record).length === 1, 5000, 'Record instance did not record notification without client')
  await delay(500)
  assert.equal(readNotificationLog(record)[0].notice.title, 'Record completion without client')
  assert.equal(readNotificationLog(silent).length, 0)
  await silentStream.report(true)
  await runTo(silent, silentProject.id, 'Silent completion', 'succeeded')
  await silentStream.report(true)
  await runTo(silent, silentApproval.id, 'Silent approval REQUEST_INPUT', 'waiting_approval', { approvalMode: 'manual' })
  await silentStream.report(true)
  await runTo(silent, silentFailed.id, 'Silent failure FIXTURE_FAIL_TURNS', 'failed')
  await recordStream.report(true)
  await runTo(record, recordProject.id, 'Record completion', 'succeeded')
  await recordStream.report(true)
  await runTo(record, recordApproval.id, 'Record approval REQUEST_INPUT', 'waiting_approval', { approvalMode: 'manual' })
  await recordStream.report(true)
  await runTo(record, recordFailed.id, 'Record failure FIXTURE_FAIL_TURNS', 'failed')

  await waitUntil(() => recordStream.events.filter(event => event.event === 'delivery').length >= 3, 5000, 'Record instance did not send foreground delivery events')
  await waitUntil(() => silentStream.events.filter(event => event.event === 'notices').some(event => (event.data as TaskNotification[]).length >= 4), 5000, 'Silent instance did not receive the full notification list')
  const silentNotices = (silentStream.events.filter(event => event.event === 'notices').at(-1)!.data as TaskNotification[]).map(item => item.label).sort()
  assert.deepEqual(silentNotices, ['任务失败', '任务完成', '任务完成', '等待授权'].sort())

  await silentStream.report(true)
  await submitGuestRequest(silent, silentHarness.project, 'Silent collaboration request')
  await submitGuestRequest(record, recordHarness.project, 'Record collaboration request')
  const hasAttention = (stream: typeof silentStream) => stream.events.some(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention'))
  await waitUntil(() => hasAttention(silentStream), 5000, 'Silent instance did not receive collaboration pending refresh')
  await waitUntil(() => hasAttention(recordStream), 5000, 'Record instance did not receive collaboration pending refresh')
  await waitUntil(() => readNotificationLog(record).length >= 5, 6000, 'Record instance did not record expected desktop deliveries')
  await delay(600)
  const records = readNotificationLog(record)
  assert.equal(records.length, 5)
  assert.deepEqual(records.map(item => item.seq), [1, 2, 3, 4, 5])
  assert.deepEqual(records.map(item => item.notice.label).sort(), ['任务失败', '任务完成', '任务完成', '协作请求待处理', '等待授权'].sort())
  assert.equal(new Set(records.map(item => item.notice.id)).size, 5)
  assert.equal(records.filter(item => item.source === 'task').length, 4)
  assert.equal(records.filter(item => item.source === 'collaboration').length, 1)
  const collaborationRecord = records.find(item => item.source === 'collaboration')!
  assert.match(collaborationRecord.payload.url, /collaboration=requests&request=/)
  for (const item of records.filter(entry => entry.source === 'task')) {
    assert.match(item.payload.title, /^OctoDay · /)
    assert.match(item.payload.url, /\/#\/runs\//)
  }
  assert.equal(recordStream.events.filter(event => event.event === 'delivery').length, 3)
  assert.equal(silentStream.events.filter(event => event.event === 'delivery').length, 0)
  assert.equal(readNotificationLog(silent).length, 0)
  assert.equal(existsSync(silent.notificationLogPath!), false)
  await delay(1500)
  assert.equal(readNotificationLog(silent).length, 0)
  assert.equal(readNotificationLog(record).length, 5)
  assert.deepEqual(readDesktopCalls(silentDesktopLog), [])
  assert.deepEqual(readDesktopCalls(recordDesktopLog), [])
  assert.equal(existsSync(silentDesktopLog), false)
  assert.equal(existsSync(recordDesktopLog), false)

  await silent.stop(); await record.stop()
  assert.deepEqual(noticeMetaKeys(join(silentHarness.dir, 'data')), [])
  assert.equal(noticeMetaKeys(join(recordHarness.dir, 'data')).length, 1)
})

test('Instances started by default test helpers are silent: zero foreground popups and zero desktop calls while notification data stays complete', { timeout: 45_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const probePath = join(h.dir, 'env-probe.json')
  const app = await serve(h.dir, { OCTODAY_TEST_DESKTOP_LOG: desktopLog, OCTODAY_TEST_ENV_PROBE: probePath }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  assert.equal(app.notificationMode, 'silent')
  assert.ok(app.notificationLogPath)
  const probe = readEnvProbe(probePath)
  assert.equal(probe.notificationMode, 'silent')
  assert.equal(probe.notificationLog, join(h.dir, 'test-notifications.jsonl'))
  assert.equal(probe.collabNoticesDisabled, '1')
  const project = await configureEngineAndProject(app, h, 'Default helper project')
  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, 'Default instance did not establish notification stream')
  await stream.report(true)
  await runTo(app, project.id, 'Default silent completion', 'succeeded')
  await waitUntil(() => stream.events.some(event => event.event === 'notices'
    && (event.data as TaskNotification[]).some(notice => notice.title === 'Default silent completion')), 5000, 'Default instance did not receive notification data')
  await delay(2500)
  assert.equal(stream.events.filter(event => event.event === 'delivery').length, 0)
  assert.equal(existsSync(app.notificationLogPath!), false)
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  assert.equal(existsSync(desktopLog), false)
  stream.close()
})

test('Record-mode instances deliver once across no-client, foreground ack, background, timeout, and disconnect paths, with zero real desktop calls', { timeout: 120_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await configureEngineAndProject(app, h, 'Record path project')
  const assertNoDesktop = () => {
    assert.deepEqual(readDesktopCalls(desktopLog), [], 'Simulated delivery triggered a real desktop call')
    assert.equal(existsSync(desktopLog), false)
  }

  // No foreground client: notice falls back to the simulated desktop sink after the initial delay.
  await runTo(app, project.id, 'No-client completion', 'succeeded')
  await waitUntil(() => readNotificationLog(app).length === 1, 5000, 'Notification without client was not recorded')
  const first = readNotificationLog(app)[0]
  assert.equal(first.source, 'task')
  assert.equal(first.notice.label, '任务完成')
  assert.equal(first.payload.title, 'OctoDay · 任务完成')
  assert.match(first.payload.body, /No-client completion/)
  assert.match(first.payload.url, /\/#\/runs\//)
  assertNoDesktop()

  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, 'notification stream was not established')
  await stream.report(true)
  await runTo(app, project.id, 'Foreground ack completion', 'succeeded')
  const delivered = await waitUntil(() => stream.events.find(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === 'Foreground ack completion'), 5000, 'Foreground delivery event was not received')
  const acked = await stream.report(true, (delivered.data as TaskNotification).id)
  assert.equal(acked.accepted, true)
  await delay(2200)
  assert.equal(readNotificationLog(app).length, 1)
  assertNoDesktop()

  await stream.report(false)
  await runTo(app, project.id, 'Background completion', 'succeeded')
  await waitUntil(() => readNotificationLog(app).some(item => item.notice.title === 'Background completion'), 5000, 'Background completion did not fall back to desktop')
  await delay(2000)
  assert.equal(readNotificationLog(app).filter(item => item.notice.title === 'Background completion').length, 1)
  assert.equal(stream.events.filter(event => event.event === 'delivery' && (event.data as TaskNotification).title === 'Background completion').length, 0)
  assertNoDesktop()

  // Foreground page receives the popup event but never acknowledges: fall back once after the
  // 1800ms timeout window and do not repeat the simulated desktop record.
  await stream.report(true)
  await runTo(app, project.id, 'Foreground timeout completion', 'succeeded')
  await waitUntil(() => stream.events.some(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === 'Foreground timeout completion'), 5000, 'Foreground timeout scenario did not receive delivery event')
  await waitUntil(() => readNotificationLog(app).some(item => item.notice.title === 'Foreground timeout completion'), 6000, 'Unacknowledged foreground notice did not fall back after timeout')
  await delay(1600)
  assert.equal(readNotificationLog(app).filter(item => item.notice.title === 'Foreground timeout completion').length, 1)
  assertNoDesktop()

  stream.close()
  await delay(100)
  await runTo(app, project.id, 'Disconnect completion', 'succeeded')
  await waitUntil(() => readNotificationLog(app).some(item => item.notice.title === 'Disconnect completion'), 5000, 'Disconnect completion did not fall back to desktop')
  await delay(2000)
  const records = readNotificationLog(app)
  assert.equal(records.length, 4)
  assert.deepEqual(records.map(item => item.notice.title), ['No-client completion', 'Background completion', 'Foreground timeout completion', 'Disconnect completion'])
  assert.deepEqual(records.map(item => item.seq), [1, 2, 3, 4])
  assert.equal(new Set(records.map(item => item.notice.id)).size, 4)
  assertNoDesktop()
})

test('Collaboration disable switch stays effective: explicit disable skips only collaboration desktop reminders, while task simulated delivery still works', { timeout: 60_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const probePath = join(h.dir, 'env-probe.json')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_DISABLE_COLLAB_NOTICES: '1',
    OCTODAY_TEST_DESKTOP_LOG: desktopLog, OCTODAY_TEST_ENV_PROBE: probePath,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const probe = readEnvProbe(probePath)
  assert.equal(probe.notificationMode, 'record')
  assert.equal(probe.collabNoticesDisabled, '1')
  const project = await configureEngineAndProject(app, h, 'Collaboration switch project')
  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, 'notification stream was not established')
  await runTo(app, project.id, 'Disable switch task', 'succeeded')
  await waitUntil(() => readNotificationLog(app).length === 1, 5000, 'Task notification was not recorded')
  await submitGuestRequest(app, h.project, 'Disable switch collaboration')
  await waitUntil(() => stream.events.some(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention')), 5000, 'collaboration pending refresh is missing')
  await delay(2200)
  const records = readNotificationLog(app)
  assert.equal(records.length, 1)
  assert.equal(records[0].source, 'task')
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  assert.equal(existsSync(desktopLog), false)
  await app.stop()
  assert.deepEqual(noticeMetaKeys(join(h.dir, 'data')), [])
})

test('Service restarts and data directory switches do not resend old test notifications', { timeout: 90_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  let app = await serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog }, desktopProbePreload)
  let stopped = false
  const stopApp = async () => { if (!stopped) { await app.stop(); stopped = true } }
  t.after(async () => { await stopApp(); await h.cleanup() })
  const project = await configureEngineAndProject(app, h, 'Restart project')

  await runTo(app, project.id, 'Recorded before restart', 'succeeded')
  await waitUntil(() => readNotificationLog(app).length === 1, 5000, 'Initial notification was not recorded')

  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, 'notification stream was not established')
  await stream.report(true)
  await runTo(app, project.id, 'Pending before restart', 'succeeded')
  await waitUntil(() => stream.events.some(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === 'Pending before restart'), 5000, 'Pending notification was not received')
  stream.close()
  await stopApp()
  assert.equal(readNotificationLog(app).length, 1)

  app = await serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog }, desktopProbePreload)
  stopped = false
  const restarted = await openNoticeEvents(app)
  const restored = await waitUntil(() => restarted.events.find(event => event.event === 'notices'), 5000, 'Notification list was not restored after restart')
  assert.ok((restored.data as TaskNotification[]).some(notice => notice.title === 'Pending before restart'))
  await restarted.report(true)
  await delay(2300)
  assert.equal(readNotificationLog(app).length, 1)
  assert.equal(restarted.events.filter(event => event.event === 'delivery').length, 0)

  await runTo(app, project.id, 'Pending before database switch', 'succeeded')
  await waitUntil(() => restarted.events.some(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === 'Pending before database switch'), 5000, 'Pending notification before database switch was not received')
  const target = join(h.dir, 'after-switch')
  mkdirSync(target)
  const preferences = await app.api<Preferences>('/preferences')
  const updated = await app.api<Preferences>('/preferences', 'PUT', { ...preferences, dataDirectory: target })
  assert.equal(updated.dataDirectory, target)
  restarted.close()
  await delay(2300)
  assert.equal(readNotificationLog(app).length, 1)
  const afterSwitch = await openNoticeEvents(app)
  const switched = await waitUntil(() => afterSwitch.events.find(event => event.event === 'notices'), 5000, 'Notification list was not restored after database switch')
  assert.ok((switched.data as TaskNotification[]).some(notice => notice.title === 'Pending before database switch'))
  await afterSwitch.report(true)
  await delay(2300)
  assert.equal(readNotificationLog(app).length, 1)
  assert.equal(afterSwitch.events.filter(event => event.event === 'delivery').length, 0)
  afterSwitch.close()
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  assert.equal(existsSync(desktopLog), false)
})

async function withParentNotificationEnv<T>(values: Record<string, string | undefined>, action: () => Promise<T>) {
  const keys = ['OCTODAY_TEST_NOTIFICATIONS', 'OCTODAY_TEST_NOTIFICATIONS_LOG', 'OCTODAY_DISABLE_COLLAB_NOTICES']
  const saved = keys.map(key => [key, process.env[key]] as const)
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await action()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('Child processes stay silent when test helpers omit or explicitly pass undefined notification fields: no foreground popup or desktop call beyond the fallback window', { timeout: 90_000 }, async t => {
  const cases: Array<[string, NodeJS.ProcessEnv]> = [
    ['omitted notification fields', {}],
    ['explicit undefined', {
      OCTODAY_TEST_NOTIFICATIONS: undefined,
      OCTODAY_TEST_NOTIFICATIONS_LOG: undefined,
      OCTODAY_DISABLE_COLLAB_NOTICES: undefined,
    }],
  ]
  for (const [label, notificationEnv] of cases) {
    const h = await harness()
    const desktopLog = join(h.dir, 'desktop-calls.jsonl')
    const probePath = join(h.dir, 'env-probe.json')
    let app: ServeApp | undefined
    try {
      app = await serve(h.dir, {
        ...notificationEnv, OCTODAY_TEST_DESKTOP_LOG: desktopLog, OCTODAY_TEST_ENV_PROBE: probePath,
      }, desktopProbePreload)
      const current = app
      assert.equal(current.notificationMode, 'silent', label)
      assert.equal(current.notificationLogPath, join(h.dir, 'test-notifications.jsonl'), label)
      const probe = readEnvProbe(probePath)
      assert.equal(probe.notificationMode, 'silent', label)
      assert.equal(probe.notificationLog, join(h.dir, 'test-notifications.jsonl'), label)
      assert.equal(probe.collabNoticesDisabled, '1', label)
      const project = await configureEngineAndProject(current, h, `${label} project`)
      const stream = await openNoticeEvents(current)
      await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, `${label} did not establish notification stream`)
      await stream.report(true)
      const goal = `${label} silent completion`
      await runTo(current, project.id, goal, 'succeeded')
      await waitUntil(() => stream.events.some(event => event.event === 'notices'
        && (event.data as TaskNotification[]).some(notice => notice.title === goal)), 5000, `${label} did not receive notification data`)
      await delay(2600)
      assert.equal(stream.events.filter(event => event.event === 'delivery').length, 0, `${label} sent a foreground popup`)
      assert.deepEqual(readDesktopCalls(desktopLog), [], `${label} triggered a desktop call`)
      assert.equal(existsSync(desktopLog), false, `${label} wrote a desktop call record`)
      assert.equal(readNotificationLog(current).length, 0, `${label} wrote a simulated desktop log`)
      assert.equal(existsSync(join(h.dir, 'test-notifications.jsonl')), false, `${label} created a simulated log file`)
      stream.close()
    } finally {
      await app?.stop()
      await h.cleanup()
    }
  }
})

test('Parent process notification environment variables do not pollute normal test services: silent mode, default log, and collaboration switch stay intact', { timeout: 120_000 }, async t => {
  for (const parentMode of ['record', 'real', 'silent']) {
    const h = await harness()
    const desktopLog = join(h.dir, 'desktop-calls.jsonl')
    const probePath = join(h.dir, 'env-probe.json')
    const parentLog = join(h.dir, 'parent-notifications.jsonl')
    let app: ServeApp | undefined
    try {
      await withParentNotificationEnv({
        OCTODAY_TEST_NOTIFICATIONS: parentMode,
        OCTODAY_TEST_NOTIFICATIONS_LOG: parentLog,
        OCTODAY_DISABLE_COLLAB_NOTICES: '0',
      }, async () => {
        app = await serve(h.dir, {
          OCTODAY_TEST_DESKTOP_LOG: desktopLog, OCTODAY_TEST_ENV_PROBE: probePath,
        }, desktopProbePreload)
      })
      const current = app!
      assert.equal(current.notificationMode, 'silent', `parent env ${parentMode}`)
      assert.equal(current.notificationLogPath, join(h.dir, 'test-notifications.jsonl'), `parent env ${parentMode}`)
      const probe = readEnvProbe(probePath)
      assert.equal(probe.notificationMode, 'silent', `parent env ${parentMode}`)
      assert.equal(probe.notificationLog, join(h.dir, 'test-notifications.jsonl'), `parent env ${parentMode}`)
      assert.equal(probe.collabNoticesDisabled, '1', `parent env ${parentMode}`)
      const project = await configureEngineAndProject(current, h, `parent env ${parentMode} project`)
      const stream = await openNoticeEvents(current)
      await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, `${parentMode} did not establish notification stream`)
      await stream.report(true)
      const goal = `parent env ${parentMode} silent completion`
      await runTo(current, project.id, goal, 'succeeded')
      await waitUntil(() => stream.events.some(event => event.event === 'notices'
        && (event.data as TaskNotification[]).some(notice => notice.title === goal)), 5000, `${parentMode} did not receive notification data`)
      await delay(2600)
      assert.equal(stream.events.filter(event => event.event === 'delivery').length, 0, `parent env ${parentMode} sent a foreground popup`)
      assert.deepEqual(readDesktopCalls(desktopLog), [], `parent env ${parentMode} triggered a desktop call`)
      assert.equal(existsSync(desktopLog), false, `parent env ${parentMode} wrote a desktop call record`)
      assert.equal(existsSync(parentLog), false, `parent env ${parentMode} used the parent process log path`)
      assert.equal(existsSync(join(h.dir, 'test-notifications.jsonl')), false, `parent env ${parentMode} wrote a simulated log`)
      stream.close()
    } finally {
      await app?.stop()
      await h.cleanup()
    }
  }
})

test('Invalid notification test configuration is rejected before the child process starts', { timeout: 30_000 }, async t => {
  const h = await harness()
  t.after(() => h.cleanup())
  const bootProbe = join(h.dir, 'boot-probe.json')
  const invalids: unknown[] = ['production', '', 'off', 'RECORD', ' silent ', null, 123, true]
  for (const invalid of invalids) {
    await assert.rejects(
      () => serve(h.dir, {
        OCTODAY_TEST_NOTIFICATIONS: invalid as any, OCTODAY_TEST_ENV_PROBE: bootProbe,
      }, desktopProbePreload),
      /OCTODAY_TEST_NOTIFICATIONS accepts only silent, record, or real/,
      `should reject ${JSON.stringify(invalid)}`,
    )
    assert.equal(existsSync(bootProbe), false, `${JSON.stringify(invalid)} still created a child process`)
    assert.equal(existsSync(join(h.dir, 'data')), false, `${JSON.stringify(invalid)} still created a data directory`)
  }
})

test('Notification environment merge order: caller overrides defaults, undefined falls back to defaults, and parent environment does not override', { timeout: 90_000 }, async t => {
  const scenarios: Array<{
    label: string
    parentMode: string
    parentCollab: string
    envFor: (dir: string) => NodeJS.ProcessEnv
    expected: { mode: string; log: (dir: string) => string | null; collab: string | null }
    task?: string
  }> = [
    {
      label: 'caller explicitly overrides log and collaboration switch',
      parentMode: 'real', parentCollab: '0',
      envFor: dir => ({
        OCTODAY_TEST_NOTIFICATIONS: 'record',
        OCTODAY_TEST_NOTIFICATIONS_LOG: join(dir, 'custom-notifications.jsonl'),
        OCTODAY_DISABLE_COLLAB_NOTICES: '1',
      }),
      expected: { mode: 'record', log: dir => join(dir, 'custom-notifications.jsonl'), collab: '1' },
      task: 'Override log completion',
    },
    {
      label: 'explicit undefined under record falls back to the default log and ignores parent collaboration switch',
      parentMode: 'real', parentCollab: '0',
      envFor: () => ({
        OCTODAY_TEST_NOTIFICATIONS: 'record',
        OCTODAY_TEST_NOTIFICATIONS_LOG: undefined,
        OCTODAY_DISABLE_COLLAB_NOTICES: undefined,
      }),
      expected: { mode: 'record', log: dir => join(dir, 'test-notifications.jsonl'), collab: null },
    },
    {
      label: 'silent keeps explicit collaboration switch 0',
      parentMode: 'record', parentCollab: '1',
      envFor: () => ({
        OCTODAY_TEST_NOTIFICATIONS: 'silent',
        OCTODAY_TEST_NOTIFICATIONS_LOG: undefined,
        OCTODAY_DISABLE_COLLAB_NOTICES: '0',
      }),
      expected: { mode: 'silent', log: dir => join(dir, 'test-notifications.jsonl'), collab: '0' },
    },
    {
      label: 'real does not assign a test log by default',
      parentMode: 'record', parentCollab: '0',
      envFor: () => ({ OCTODAY_TEST_NOTIFICATIONS: 'real', OCTODAY_TEST_NOTIFICATIONS_LOG: undefined }),
      expected: { mode: 'real', log: () => null, collab: null },
    },
    {
      label: 'invalid parent environment does not affect normal serve',
      parentMode: 'not-a-mode', parentCollab: '0',
      envFor: () => ({}),
      expected: { mode: 'silent', log: dir => join(dir, 'test-notifications.jsonl'), collab: '1' },
    },
  ]
  const keys = ['OCTODAY_TEST_NOTIFICATIONS', 'OCTODAY_TEST_NOTIFICATIONS_LOG', 'OCTODAY_DISABLE_COLLAB_NOTICES'] as const
  const saved = keys.map(key => [key, process.env[key]] as const)
  try {
    for (const scenario of scenarios) {
      const h = await harness()
      const parentLog = join(h.dir, 'parent-notifications.jsonl')
      const desktopLog = join(h.dir, 'desktop-calls.jsonl')
      const probePath = join(h.dir, 'env-probe.json')
      process.env.OCTODAY_TEST_NOTIFICATIONS = scenario.parentMode
      process.env.OCTODAY_TEST_NOTIFICATIONS_LOG = parentLog
      process.env.OCTODAY_DISABLE_COLLAB_NOTICES = scenario.parentCollab
      let app: ServeApp | undefined
      try {
        app = await serve(h.dir, {
          ...scenario.envFor(h.dir), OCTODAY_TEST_DESKTOP_LOG: desktopLog, OCTODAY_TEST_ENV_PROBE: probePath,
        }, desktopProbePreload)
        const current = app
        const probe = readEnvProbe(probePath)
        assert.equal(probe.notificationMode, scenario.expected.mode, scenario.label)
        const expectedLog = scenario.expected.log(h.dir)
        assert.equal(probe.notificationLog, expectedLog, scenario.label)
        assert.equal(probe.collabNoticesDisabled, scenario.expected.collab, scenario.label)
        if (scenario.task) {
          const project = await configureEngineAndProject(current, h, `${scenario.label} project`)
          await runTo(current, project.id, scenario.task, 'succeeded')
          await waitUntil(() => readNotificationLog({ notificationLogPath: expectedLog ?? undefined }).length === 1,
            5000, `${scenario.label} did not write a simulated log`)
          assert.equal(readNotificationLog({ notificationLogPath: expectedLog ?? undefined })[0].notice.title, scenario.task)
          assert.equal(existsSync(join(h.dir, 'test-notifications.jsonl')), false, `${scenario.label} wrote the default log`)
        }
        assert.equal(existsSync(parentLog), false, `${scenario.label} used the parent process log`)
        assert.deepEqual(readDesktopCalls(desktopLog), [], `${scenario.label} triggered a desktop call`)
      } finally {
        await app?.stop()
        await h.cleanup()
      }
    }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('Explicit real test mode keeps the prominent marker, is intercepted by preload, and sends no real system notifications', { timeout: 60_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const probePath = join(h.dir, 'env-probe.json')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'real', OCTODAY_TEST_DESKTOP_LOG: desktopLog, OCTODAY_TEST_ENV_PROBE: probePath,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const probe = readEnvProbe(probePath)
  assert.equal(probe.notificationMode, 'real')
  assert.equal(probe.notificationLog, null)
  assert.equal(probe.collabNoticesDisabled, null)
  const project = await configureEngineAndProject(app, h, 'Real-mode marker project')
  await runTo(app, project.id, 'Real-mode marker completion', 'succeeded')
  await waitUntil(() => readDesktopCalls(desktopLog).length === 1, 6000, 'real mode did not attempt desktop delivery')
  await delay(400)
  const calls = readDesktopCalls(desktopLog)
  assert.equal(calls.length, 1)
  assert.ok(['windows-toast', 'notify-send', 'terminal-notifier', 'osascript'].includes(calls[0].kind), `Unknown desktop call ${calls[0].kind}`)
  assert.equal(calls[0].payload.title, `${TEST_NOTIFICATION_MARKER} OctoDay · 任务完成`)
  assert.ok(String(calls[0].payload.body).startsWith(`${TEST_NOTIFICATION_MARKER} `))
  assert.match(String(calls[0].payload.body), /Real-mode marker completion/)
  // notify-send/osascript carry title/body but not the click URL on the command line; Windows toast and
  // terminal-notifier include the task URL in the intercepted payload.
  if (['windows-toast', 'terminal-notifier'].includes(calls[0].kind)) {
    assert.match(String(calls[0].payload.url), /\/#\/runs\//)
  } else {
    assert.equal(calls[0].payload.url ?? '', '')
  }
})
