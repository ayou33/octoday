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

test('任务通知持久化、审批独立显示、审批解决后移除并区分验收失败', async t => {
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

test('任务通知在前台确认后只发站内提醒，后台和关页时走系统通知', t => {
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

test('macOS 优先使用带 OctoDay 图标的专用通知包，未授权或缺失时逐级回退', async () => {
  const brandedBinary = '/cache/OctoDay.app/Contents/MacOS/terminal-notifier'
  const titleArgs = ['-title', 'OctoDay · 等待授权', '-message', '--草稿 <代码> & 引号', '-open', desktopTaskUrl]

  const brandedCalls: Array<[string, string[]]> = []
  const branded = createDesktopNotifier('darwin', async (file, args) => { brandedCalls.push([file, args]); return '' },
    undefined, async () => brandedBinary)
  await branded(desktopNotice, desktopOrigin)
  assert.deepEqual(brandedCalls, [[brandedBinary, titleArgs]])

  // 专用通知包尚未获得通知权限时回退到 terminal-notifier 自身权限投递。
  const fallbackCalls: string[] = []
  const fallback = createDesktopNotifier('darwin', async (file) => {
    fallbackCalls.push(file)
    if (file === brandedBinary) throw Object.assign(new Error('not authorized'), { code: 3 })
    return ''
  }, undefined, async () => brandedBinary)
  await fallback(desktopNotice, desktopOrigin)
  assert.deepEqual(fallbackCalls, [brandedBinary, 'terminal-notifier'])

  // 准备图标包失败时仍可走普通 terminal-notifier。
  const prepareFailed: string[] = []
  const preparedError = createDesktopNotifier('darwin', async (file, args) => { prepareFailed.push(file); return args.join() },
    undefined, async () => { throw new Error('codesign failed') })
  await preparedError(desktopNotice, desktopOrigin)
  assert.deepEqual(prepareFailed, ['terminal-notifier'])

  // 本机没有 terminal-notifier 时使用系统自带 AppleScript。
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

test('Linux 在支持时附加打开任务操作与 OctoDay 图标，旧版 notify-send 仍可显示通知', async () => {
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

  const legacy = createDesktopNotifier('linux', async (_file, args) => { calls.push(args); return '' }, () => assert.fail('旧版不支持通知操作'))
  await legacy(desktopNotice, desktopOrigin)
  assert.deepEqual(calls.at(-1), ['--expire-time=10000', '--', 'OctoDay · 等待授权', '--草稿 &lt;代码&gt; &amp; 引号'])
})

test('执行器正常返回但明确报告任务暂停时，通知、待办、摘要与详情一致', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: '', mode: 'agent', model: '' })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: '实现卡片', brief: '', start: false })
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

test('普通说明、已恢复、引用和未结束的输出不触发受阻提醒', () => {
  for (const text of ['阻塞原因：无', '任务暂停功能已实现', '只读分析结束，未改任何代码', '任务暂停后已恢复', '任务受阻：权限问题已解决', '> 任务暂停', '已完成\n阻塞原因：无', '如果任务受阻，请联系我']) {
    assert.equal(resultBlocker('succeeded', text), undefined)
  }
  assert.equal(resultBlocker('running', '任务暂停'), undefined)
  assert.equal(resultBlocker('succeeded', '执行结果：无法继续实施，缺少权限'), '无法继续实施，缺少权限')
})

test('测试通知模式只由显式实例变量选择，真实测试投递带显著标识，生产默认不变', async () => {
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

test('静默投递保留通知数据与订阅事件，不发送前台弹出、不安排超时回退、不调用桌面', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const desktop: number[] = []
  const events: Array<{ event: string; data: unknown }> = []
  const delivery = new TaskNotificationDelivery(notice => desktop.push(notice.id), { silent: true })
  const close = delivery.connect('tab', (event, data) => {
    if (event === 'delivery') assert.fail('静默实例不应发送前台弹出事件')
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

test('静默实例与模拟投递实例并行互不影响，模拟实例覆盖确认、超时、后台、断开与取消', t => {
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
  assert.ok(existsSync(path), '通知探针未写入环境记录')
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
  const project = await app.api<Project>('/config/projects', 'POST', { name: '通知协作项目', directory })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '通知迭代' })
  const port = await freePort()
  const action = (name: string, body: object = {}) => app.api<any>('/collaboration/' + name, 'POST', { iterationId: iteration.id, ...body })
  await action('start', { host: '127.0.0.1', port, dns: '' })
  await action('open', { title: '公开迭代', description: '公开说明' })
  const { link } = await action('invite')
  const inviteToken = String(link).split('/invite/')[1]
  const cookies: Record<string, string> = {}
  storeCookies(await guestRequest(port, `/invite/${inviteToken}`), cookies)
  const headers = () => ({
    Cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; '),
    'X-Collab-CSRF': cookies['__Host-octoday_collab_csrf'] ?? '',
  })
  const redeemed = await guestRequest(port, `/collab-api/invitation/${inviteToken}/redeem`, {
    method: 'POST', headers: headers(), body: { action: 'new', name: '访客甲' },
  })
  assert.equal(redeemed.status, 200, JSON.stringify(redeemed.json))
  storeCookies(redeemed, cookies)
  const submitted = await guestRequest(port, `/collab-api/iterations/${iteration.id}/requests`, {
    method: 'POST', headers: headers(), body: { type: 'requirement', title, description: '合成内容' },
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

test('静默测试实例与模拟投递实例并行运行：静默零弹出零桌面，模拟实例完整投递且不重复', { timeout: 120_000 }, async t => {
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
  const silentProject = await configureEngineAndProject(silent, silentHarness, '静默项目')
  const silentApproval = await createProject(silent, join(silentHarness.dir, 'silent-approval'), '静默审批项目')
  const silentFailed = await createProject(silent, join(silentHarness.dir, 'silent-failed'), '静默失败项目')
  const recordProject = await configureEngineAndProject(record, recordHarness, '模拟项目')
  const recordApproval = await createProject(record, join(recordHarness.dir, 'record-approval'), '模拟审批项目')
  const recordFailed = await createProject(record, join(recordHarness.dir, 'record-failed'), '模拟失败项目')

  const silentStream = await openNoticeEvents(silent)
  const recordStream = await openNoticeEvents(record)
  await waitUntil(() => silentStream.events.some(event => event.event === 'notices'), 5000, '静默实例未建立通知流')
  await waitUntil(() => recordStream.events.some(event => event.event === 'notices'), 5000, '模拟实例未建立通知流')
  // No foreground client yet: silent stays quiet while the simulated instance records one delivery.
  await runTo(silent, silentProject.id, '静默无客户端完成', 'succeeded')
  await runTo(record, recordProject.id, '模拟无客户端完成', 'succeeded')
  await waitUntil(() => readNotificationLog(record).length === 1, 5000, '模拟实例无客户端通知未记录')
  await delay(500)
  assert.equal(readNotificationLog(record)[0].notice.title, '模拟无客户端完成')
  assert.equal(readNotificationLog(silent).length, 0)
  await silentStream.report(true)
  await runTo(silent, silentProject.id, '静默完成', 'succeeded')
  await silentStream.report(true)
  await runTo(silent, silentApproval.id, '静默审批 REQUEST_INPUT', 'waiting_approval', { approvalMode: 'manual' })
  await silentStream.report(true)
  await runTo(silent, silentFailed.id, '静默失败 FIXTURE_FAIL_TURNS', 'failed')
  await recordStream.report(true)
  await runTo(record, recordProject.id, '模拟完成', 'succeeded')
  await recordStream.report(true)
  await runTo(record, recordApproval.id, '模拟审批 REQUEST_INPUT', 'waiting_approval', { approvalMode: 'manual' })
  await recordStream.report(true)
  await runTo(record, recordFailed.id, '模拟失败 FIXTURE_FAIL_TURNS', 'failed')

  await waitUntil(() => recordStream.events.filter(event => event.event === 'delivery').length >= 3, 5000, '模拟实例未发送前台投递事件')
  await waitUntil(() => silentStream.events.filter(event => event.event === 'notices').some(event => (event.data as TaskNotification[]).length >= 4), 5000, '静默实例未接收完整通知列表')
  const silentNotices = (silentStream.events.filter(event => event.event === 'notices').at(-1)!.data as TaskNotification[]).map(item => item.label).sort()
  assert.deepEqual(silentNotices, ['任务失败', '任务完成', '任务完成', '等待授权'].sort())

  await silentStream.report(true)
  await submitGuestRequest(silent, silentHarness.project, '静默协作请求')
  await submitGuestRequest(record, recordHarness.project, '模拟协作请求')
  const hasAttention = (stream: typeof silentStream) => stream.events.some(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention'))
  await waitUntil(() => hasAttention(silentStream), 5000, '静默实例未收到协作待处理刷新')
  await waitUntil(() => hasAttention(recordStream), 5000, '模拟实例未收到协作待处理刷新')
  await waitUntil(() => readNotificationLog(record).length >= 5, 6000, '模拟实例未记录预期桌面投递')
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

test('默认测试辅助函数启动的实例静默：零前台弹出与零桌面调用，通知数据保持完整', { timeout: 45_000 }, async t => {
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
  const project = await configureEngineAndProject(app, h, '默认助手项目')
  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, '默认实例未建立通知流')
  await stream.report(true)
  await runTo(app, project.id, '默认静默完成', 'succeeded')
  await waitUntil(() => stream.events.some(event => event.event === 'notices'
    && (event.data as TaskNotification[]).some(notice => notice.title === '默认静默完成')), 5000, '默认实例未收到通知数据')
  await delay(2500)
  assert.equal(stream.events.filter(event => event.event === 'delivery').length, 0)
  assert.equal(existsSync(app.notificationLogPath!), false)
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  assert.equal(existsSync(desktopLog), false)
  stream.close()
})

test('模拟投递实例按无客户端、前台确认、后台、超时与断开路径投递且不重复，真实桌面调用为零', { timeout: 120_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  const app = await serve(h.dir, {
    OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog,
  }, desktopProbePreload)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await configureEngineAndProject(app, h, '模拟路径项目')
  const assertNoDesktop = () => {
    assert.deepEqual(readDesktopCalls(desktopLog), [], '模拟投递触发了真实桌面调用')
    assert.equal(existsSync(desktopLog), false)
  }

  // No foreground client: notice falls back to the simulated desktop sink after the initial delay.
  await runTo(app, project.id, '无客户端完成', 'succeeded')
  await waitUntil(() => readNotificationLog(app).length === 1, 5000, '无客户端通知未记录')
  const first = readNotificationLog(app)[0]
  assert.equal(first.source, 'task')
  assert.equal(first.notice.label, '任务完成')
  assert.equal(first.payload.title, 'OctoDay · 任务完成')
  assert.match(first.payload.body, /无客户端完成/)
  assert.match(first.payload.url, /\/#\/runs\//)
  assertNoDesktop()

  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, '未建立通知流')
  await stream.report(true)
  await runTo(app, project.id, '前台确认完成', 'succeeded')
  const delivered = await waitUntil(() => stream.events.find(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === '前台确认完成'), 5000, '未收到前台投递事件')
  const acked = await stream.report(true, (delivered.data as TaskNotification).id)
  assert.equal(acked.accepted, true)
  await delay(2200)
  assert.equal(readNotificationLog(app).length, 1)
  assertNoDesktop()

  await stream.report(false)
  await runTo(app, project.id, '后台完成', 'succeeded')
  await waitUntil(() => readNotificationLog(app).some(item => item.notice.title === '后台完成'), 5000, '后台完成未回退桌面')
  await delay(2000)
  assert.equal(readNotificationLog(app).filter(item => item.notice.title === '后台完成').length, 1)
  assert.equal(stream.events.filter(event => event.event === 'delivery' && (event.data as TaskNotification).title === '后台完成').length, 0)
  assertNoDesktop()

  // Foreground page receives the popup event but never acknowledges: fall back once after the
  // 1800ms timeout window and do not repeat the simulated desktop record.
  await stream.report(true)
  await runTo(app, project.id, '前台超时完成', 'succeeded')
  await waitUntil(() => stream.events.some(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === '前台超时完成'), 5000, '前台超时场景未收到投递事件')
  await waitUntil(() => readNotificationLog(app).some(item => item.notice.title === '前台超时完成'), 6000, '前台未确认未超时回退')
  await delay(1600)
  assert.equal(readNotificationLog(app).filter(item => item.notice.title === '前台超时完成').length, 1)
  assertNoDesktop()

  stream.close()
  await delay(100)
  await runTo(app, project.id, '断开完成', 'succeeded')
  await waitUntil(() => readNotificationLog(app).some(item => item.notice.title === '断开完成'), 5000, '断开完成未回退桌面')
  await delay(2000)
  const records = readNotificationLog(app)
  assert.equal(records.length, 4)
  assert.deepEqual(records.map(item => item.notice.title), ['无客户端完成', '后台完成', '前台超时完成', '断开完成'])
  assert.deepEqual(records.map(item => item.seq), [1, 2, 3, 4])
  assert.equal(new Set(records.map(item => item.notice.id)).size, 4)
  assertNoDesktop()
})

test('保留协作禁用开关：显式禁用只跳过协作桌面提醒，任务模拟投递仍正常', { timeout: 60_000 }, async t => {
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
  const project = await configureEngineAndProject(app, h, '协作开关项目')
  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, '未建立通知流')
  await runTo(app, project.id, '禁用开关任务', 'succeeded')
  await waitUntil(() => readNotificationLog(app).length === 1, 5000, '任务通知未记录')
  await submitGuestRequest(app, h.project, '禁用开关协作')
  await waitUntil(() => stream.events.some(event => event.event === 'workspace'
    && Array.isArray(event.data) && (event.data as string[]).includes('attention')), 5000, '协作待处理刷新缺失')
  await delay(2200)
  const records = readNotificationLog(app)
  assert.equal(records.length, 1)
  assert.equal(records[0].source, 'task')
  assert.deepEqual(readDesktopCalls(desktopLog), [])
  assert.equal(existsSync(desktopLog), false)
  await app.stop()
  assert.deepEqual(noticeMetaKeys(join(h.dir, 'data')), [])
})

test('服务重启与切换数据目录后不补发旧测试通知', { timeout: 90_000 }, async t => {
  const h = await harness()
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  let app = await serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog }, desktopProbePreload)
  let stopped = false
  const stopApp = async () => { if (!stopped) { await app.stop(); stopped = true } }
  t.after(async () => { await stopApp(); await h.cleanup() })
  const project = await configureEngineAndProject(app, h, '重启项目')

  await runTo(app, project.id, '重启前已记录', 'succeeded')
  await waitUntil(() => readNotificationLog(app).length === 1, 5000, '初始通知未记录')

  const stream = await openNoticeEvents(app)
  await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, '未建立通知流')
  await stream.report(true)
  await runTo(app, project.id, '重启前待确认', 'succeeded')
  await waitUntil(() => stream.events.some(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === '重启前待确认'), 5000, '未收到待确认通知')
  stream.close()
  await stopApp()
  assert.equal(readNotificationLog(app).length, 1)

  app = await serve(h.dir, { OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: desktopLog }, desktopProbePreload)
  stopped = false
  const restarted = await openNoticeEvents(app)
  const restored = await waitUntil(() => restarted.events.find(event => event.event === 'notices'), 5000, '重启后未恢复通知列表')
  assert.ok((restored.data as TaskNotification[]).some(notice => notice.title === '重启前待确认'))
  await restarted.report(true)
  await delay(2300)
  assert.equal(readNotificationLog(app).length, 1)
  assert.equal(restarted.events.filter(event => event.event === 'delivery').length, 0)

  await runTo(app, project.id, '切库前待确认', 'succeeded')
  await waitUntil(() => restarted.events.some(event => event.event === 'delivery'
    && (event.data as TaskNotification).title === '切库前待确认'), 5000, '未收到切库前待确认通知')
  const target = join(h.dir, 'after-switch')
  mkdirSync(target)
  const preferences = await app.api<Preferences>('/preferences')
  const updated = await app.api<Preferences>('/preferences', 'PUT', { ...preferences, dataDirectory: target })
  assert.equal(updated.dataDirectory, target)
  restarted.close()
  await delay(2300)
  assert.equal(readNotificationLog(app).length, 1)
  const afterSwitch = await openNoticeEvents(app)
  const switched = await waitUntil(() => afterSwitch.events.find(event => event.event === 'notices'), 5000, '切库后未恢复通知列表')
  assert.ok((switched.data as TaskNotification[]).some(notice => notice.title === '切库前待确认'))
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

test('测试助手省略或显式 undefined 通知字段时子进程静默：超过回退窗口无前台弹出与桌面调用', { timeout: 90_000 }, async t => {
  const cases: Array<[string, NodeJS.ProcessEnv]> = [
    ['省略通知字段', {}],
    ['显式 undefined', {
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
      const project = await configureEngineAndProject(current, h, `${label}项目`)
      const stream = await openNoticeEvents(current)
      await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, `${label}未建立通知流`)
      await stream.report(true)
      const goal = `${label}静默完成`
      await runTo(current, project.id, goal, 'succeeded')
      await waitUntil(() => stream.events.some(event => event.event === 'notices'
        && (event.data as TaskNotification[]).some(notice => notice.title === goal)), 5000, `${label}未收到通知数据`)
      await delay(2600)
      assert.equal(stream.events.filter(event => event.event === 'delivery').length, 0, `${label}出现前台弹出`)
      assert.deepEqual(readDesktopCalls(desktopLog), [], `${label}触发桌面调用`)
      assert.equal(existsSync(desktopLog), false, `${label}写入桌面调用记录`)
      assert.equal(readNotificationLog(current).length, 0, `${label}写入模拟桌面日志`)
      assert.equal(existsSync(join(h.dir, 'test-notifications.jsonl')), false, `${label}创建模拟日志文件`)
      stream.close()
    } finally {
      await app?.stop()
      await h.cleanup()
    }
  }
})

test('父进程通知环境变量不污染普通测试服务：仍保持 silent、默认日志与协作开关', { timeout: 120_000 }, async t => {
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
      assert.equal(current.notificationMode, 'silent', `父环境 ${parentMode}`)
      assert.equal(current.notificationLogPath, join(h.dir, 'test-notifications.jsonl'), `父环境 ${parentMode}`)
      const probe = readEnvProbe(probePath)
      assert.equal(probe.notificationMode, 'silent', `父环境 ${parentMode}`)
      assert.equal(probe.notificationLog, join(h.dir, 'test-notifications.jsonl'), `父环境 ${parentMode}`)
      assert.equal(probe.collabNoticesDisabled, '1', `父环境 ${parentMode}`)
      const project = await configureEngineAndProject(current, h, `父环境${parentMode}项目`)
      const stream = await openNoticeEvents(current)
      await waitUntil(() => stream.events.some(event => event.event === 'notices'), 5000, `${parentMode}未建立通知流`)
      await stream.report(true)
      const goal = `父环境${parentMode}静默完成`
      await runTo(current, project.id, goal, 'succeeded')
      await waitUntil(() => stream.events.some(event => event.event === 'notices'
        && (event.data as TaskNotification[]).some(notice => notice.title === goal)), 5000, `${parentMode}未收到通知数据`)
      await delay(2600)
      assert.equal(stream.events.filter(event => event.event === 'delivery').length, 0, `父环境 ${parentMode}出现前台弹出`)
      assert.deepEqual(readDesktopCalls(desktopLog), [], `父环境 ${parentMode}触发桌面调用`)
      assert.equal(existsSync(desktopLog), false, `父环境 ${parentMode}写入桌面调用记录`)
      assert.equal(existsSync(parentLog), false, `父环境 ${parentMode}使用了父进程日志路径`)
      assert.equal(existsSync(join(h.dir, 'test-notifications.jsonl')), false, `父环境 ${parentMode}写入模拟日志`)
      stream.close()
    } finally {
      await app?.stop()
      await h.cleanup()
    }
  }
})

test('非法通知测试配置在子进程启动前被拒绝', { timeout: 30_000 }, async t => {
  const h = await harness()
  t.after(() => h.cleanup())
  const bootProbe = join(h.dir, 'boot-probe.json')
  const invalids: unknown[] = ['production', '', 'off', 'RECORD', ' silent ', null, 123, true]
  for (const invalid of invalids) {
    await assert.rejects(
      () => serve(h.dir, {
        OCTODAY_TEST_NOTIFICATIONS: invalid as any, OCTODAY_TEST_ENV_PROBE: bootProbe,
      }, desktopProbePreload),
      /OCTODAY_TEST_NOTIFICATIONS 只接受 silent、record 或 real/,
      `应拒绝 ${JSON.stringify(invalid)}`,
    )
    assert.equal(existsSync(bootProbe), false, `${JSON.stringify(invalid)} 仍创建了子进程`)
    assert.equal(existsSync(join(h.dir, 'data')), false, `${JSON.stringify(invalid)} 仍创建了数据目录`)
  }
})

test('通知环境合并顺序：调用方覆盖默认，undefined 回退默认，父环境不覆盖', { timeout: 90_000 }, async t => {
  const scenarios: Array<{
    label: string
    parentMode: string
    parentCollab: string
    envFor: (dir: string) => NodeJS.ProcessEnv
    expected: { mode: string; log: (dir: string) => string | null; collab: string | null }
    task?: string
  }> = [
    {
      label: '调用方显式覆盖日志与协作开关',
      parentMode: 'real', parentCollab: '0',
      envFor: dir => ({
        OCTODAY_TEST_NOTIFICATIONS: 'record',
        OCTODAY_TEST_NOTIFICATIONS_LOG: join(dir, 'custom-notifications.jsonl'),
        OCTODAY_DISABLE_COLLAB_NOTICES: '1',
      }),
      expected: { mode: 'record', log: dir => join(dir, 'custom-notifications.jsonl'), collab: '1' },
      task: '覆盖日志完成',
    },
    {
      label: 'record 下显式 undefined 回退默认日志并忽略父协作开关',
      parentMode: 'real', parentCollab: '0',
      envFor: () => ({
        OCTODAY_TEST_NOTIFICATIONS: 'record',
        OCTODAY_TEST_NOTIFICATIONS_LOG: undefined,
        OCTODAY_DISABLE_COLLAB_NOTICES: undefined,
      }),
      expected: { mode: 'record', log: dir => join(dir, 'test-notifications.jsonl'), collab: null },
    },
    {
      label: 'silent 下保留显式协作开关 0',
      parentMode: 'record', parentCollab: '1',
      envFor: () => ({
        OCTODAY_TEST_NOTIFICATIONS: 'silent',
        OCTODAY_TEST_NOTIFICATIONS_LOG: undefined,
        OCTODAY_DISABLE_COLLAB_NOTICES: '0',
      }),
      expected: { mode: 'silent', log: dir => join(dir, 'test-notifications.jsonl'), collab: '0' },
    },
    {
      label: 'real 不默认分配测试日志',
      parentMode: 'record', parentCollab: '0',
      envFor: () => ({ OCTODAY_TEST_NOTIFICATIONS: 'real', OCTODAY_TEST_NOTIFICATIONS_LOG: undefined }),
      expected: { mode: 'real', log: () => null, collab: null },
    },
    {
      label: '父环境非法值不影响普通 serve',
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
          const project = await configureEngineAndProject(current, h, `${scenario.label}项目`)
          await runTo(current, project.id, scenario.task, 'succeeded')
          await waitUntil(() => readNotificationLog({ notificationLogPath: expectedLog ?? undefined }).length === 1,
            5000, `${scenario.label}未写入模拟日志`)
          assert.equal(readNotificationLog({ notificationLogPath: expectedLog ?? undefined })[0].notice.title, scenario.task)
          assert.equal(existsSync(join(h.dir, 'test-notifications.jsonl')), false, `${scenario.label}写入了默认日志`)
        }
        assert.equal(existsSync(parentLog), false, `${scenario.label}使用了父进程日志`)
        assert.deepEqual(readDesktopCalls(desktopLog), [], `${scenario.label}触发桌面调用`)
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

test('显式 real 测试模式保持显著标识且由预加载拦截，不发送真实系统通知', { timeout: 60_000 }, async t => {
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
  const project = await configureEngineAndProject(app, h, '真机标识项目')
  await runTo(app, project.id, '真机标识完成', 'succeeded')
  await waitUntil(() => readDesktopCalls(desktopLog).length === 1, 6000, 'real 模式未尝试桌面投递')
  await delay(400)
  const calls = readDesktopCalls(desktopLog)
  assert.equal(calls.length, 1)
  assert.ok(['windows-toast', 'notify-send', 'terminal-notifier', 'osascript'].includes(calls[0].kind), `未知桌面调用 ${calls[0].kind}`)
  assert.equal(calls[0].payload.title, `${TEST_NOTIFICATION_MARKER} OctoDay · 任务完成`)
  assert.ok(String(calls[0].payload.body).startsWith(`${TEST_NOTIFICATION_MARKER} `))
  assert.match(String(calls[0].payload.body), /真机标识完成/)
  // notify-send/osascript carry title/body but not the click URL on the command line; Windows toast and
  // terminal-notifier include the task URL in the intercepted payload.
  if (['windows-toast', 'terminal-notifier'].includes(calls[0].kind)) {
    assert.match(String(calls[0].payload.url), /\/#\/runs\//)
  } else {
    assert.equal(calls[0].payload.url ?? '', '')
  }
})
