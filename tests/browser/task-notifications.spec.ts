import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

// Runs under zh-CN: localized selectors and expected Chinese product copy stay unchanged to cover Chinese UI behavior; Chinese fixture values remain persisted user content.
const desktopProbePreload = new URL('../fixtures/desktop-notification-probe.ts', import.meta.url)

async function completedRun(app: { api: <T>(path: string, method?: string, body?: unknown) => Promise<T> }, projectId: string, goal: string) {
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId, goal, engineId: 'cursor-default', start: true,
  })
  await waitForRun(app.api, run.id, 'succeeded')
}

async function prepare(t: Parameters<typeof browserHarness>[0]) {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '通知项目', directory: h.project })
  await completedRun(app, project.id, '通知一')
  await completedRun(app, project.id, '通知二')
  await completedRun(app, project.id, '通知三')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  return { app, page }
}

const openBell = (page: Awaited<ReturnType<typeof prepare>>['page']) => page.locator('.task-notifications > details > summary').click()

test('Task notification popover is flat, prioritizes unread items, and supports single and mark-all read', { timeout: 45_000 }, async t => {
  const { app, page } = await prepare(t)
  await page.goto(app.baseUrl)
  const badge = page.locator('.task-notice-badge')
  await badge.waitFor()
  assert.equal(await badge.textContent(), '3')
  assert.equal(await page.locator('.inbox-count-badge').count(), 0)
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  const readAll = page.getByRole('button', { name: '全部标为已读', exact: true })
  assert.equal(await readAll.isEnabled(), true)
  const unread = list.locator('.task-notice--unread')
  await unread.first().waitFor()
  assert.deepEqual(await unread.locator('strong + span').allTextContents(), ['通知三', '通知二', '通知一'])
  const notices = list.locator('.task-notice')
  assert.equal(await list.locator('details, h3').count(), 0)
  // Clicking the newest item marks only that item read and moves it after unread items.
  await unread.filter({ hasText: '通知三' }).click()
  await page.waitForURL(url => url.hash.startsWith('#/runs/'))
  await openBell(page)
  await list.waitFor()
  assert.equal(await list.locator('.task-notice--unread').count(), 2)
  assert.deepEqual(await notices.locator('strong + span').allTextContents(), ['通知二', '通知一', '通知三'])
  assert.equal(await notices.last().evaluate(node => node.classList.contains('task-notice--unread')), false)
  assert.equal(await notices.last().isVisible(), true)
  // After marking all as read, items are ordered newest-first and the button is disabled.
  await readAll.click()
  await page.waitForFunction(() => document.querySelectorAll('.task-notice-list .task-notice--unread').length === 0)
  assert.deepEqual(await notices.locator('strong + span').allTextContents(), ['通知三', '通知二', '通知一'])
  assert.equal(await readAll.isDisabled(), true)
  assert.equal(await page.locator('.task-notice-badge').count(), 0)
  await page.reload()
  await openBell(page)
  await notices.nth(2).waitFor()
  assert.equal(await list.locator('.task-notice--unread').count(), 0)
  assert.equal(await notices.count(), 3)
  const stored = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.startsWith('octoday-task-notices-read:'))
    return key ? localStorage.getItem(key) : null
  })
  assert.ok(stored)
  assert.equal((JSON.parse(stored) as number[]).length, 3)
})

test('Legacy read timestamp migrates to per-item read state', { timeout: 30_000 }, async t => {
  const { app, page } = await prepare(t)
  await page.goto(app.baseUrl)
  await page.locator('.task-notice-badge').waitFor()
  // Write the legacy timestamp format under the actual storage key loaded by the page.
  const storageKey = await page.evaluate(async () => {
    const preferences = await fetch('/api/preferences').then(response => response.json()) as { dataDirectory: string }
    return `octoday-task-notices-read:${preferences.dataDirectory}`
  })
  await page.evaluate(name => localStorage.setItem(name, '2'), storageKey)
  await page.reload()
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  assert.equal(await list.locator('.task-notice--unread').count(), 1)
  assert.equal(await list.locator('.task-notice--unread strong + span').textContent(), '通知三')
  assert.deepEqual(await list.locator('.task-notice:not(.task-notice--unread) strong + span').allTextContents(), ['通知二', '通知一'])
  const stored = await page.evaluate(name => localStorage.getItem(name), storageKey)
  assert.deepEqual(JSON.parse(stored ?? '[]'), [1, 2])
})

test('Pending notifications remain in the list and bell count after marking all as read', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '待处理通知项目', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'REQUEST_INPUT', approvalMode: 'manual',
  })
  await waitForRun(app.api, run.id, 'waiting_approval')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(app.baseUrl)
  await page.locator('.task-notice-badge').waitFor()
  assert.equal(await page.locator('.task-notice-badge').textContent(), '1')
  const inboxBadge = page.locator('.inbox-count-badge')
  await inboxBadge.waitFor()
  assert.equal(await inboxBadge.textContent(), '1')
  const inboxStyle = await page.evaluate(() => {
    const badge = document.querySelector<HTMLElement>('.inbox-count-badge')!
    const probe = document.createElement('span')
    probe.style.backgroundColor = 'var(--alert)'
    document.body.append(probe)
    const alert = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { position: getComputedStyle(badge).position, background: getComputedStyle(badge).backgroundColor, alert }
  })
  assert.equal(inboxStyle.position, 'absolute')
  assert.equal(inboxStyle.background, inboxStyle.alert)
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  const pending = list.locator('.task-notice--action')
  assert.equal(await pending.count(), 1)
  assert.equal(await list.locator('h3').count(), 0)
  const readAll = page.getByRole('button', { name: '全部标为已读', exact: true })
  await readAll.click()
  await page.waitForFunction(() => document.querySelector('.task-notice-read-all')?.hasAttribute('disabled'))
  assert.equal(await pending.count(), 1)
  assert.equal(await list.locator('.task-notice--unread').count(), 0)
  assert.equal(await page.locator('.task-notice-badge').textContent(), '1')
})

test('Default browser tests stay silent: no proactive toast, bell/list/unread stay available, and nothing is sent after the fallback delay', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({ OCTODAY_TEST_DESKTOP_LOG: join(dir, 'desktop-calls.jsonl') }),
    preload: desktopProbePreload,
  })
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '静默通知项目', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const presence = page.waitForResponse(response => response.url().includes('/api/task-notifications/')
    && !response.url().includes('/events') && response.request().method() === 'POST')
  await page.goto(app.baseUrl)
  await presence
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: '静默完成', start: true,
  })
  await waitForRun(app.api, run.id, 'succeeded')
  await page.locator('.task-notice-badge').waitFor()
  assert.equal(await page.locator('.task-notice-badge').textContent(), '1')
  await page.waitForTimeout(2400)
  assert.equal(await page.locator('.task-notice-toast').count(), 0)
  assert.equal(existsSync(app.notificationLogPath!), false)
  assert.equal(existsSync(desktopLog), false)
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  assert.equal(await list.locator('.task-notice').count(), 1)
  assert.equal(await list.locator('.task-notice--unread strong + span').textContent(), '静默完成')
  assert.equal(await list.locator('.task-notice--unread').count(), 1)
})

test('Explicit undefined notification configuration stays silent: bell and unread remain, with no toast or desktop call after the fallback delay', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({
      OCTODAY_TEST_NOTIFICATIONS: undefined,
      OCTODAY_TEST_DESKTOP_LOG: join(dir, 'desktop-calls.jsonl'),
    }),
    preload: desktopProbePreload,
  })
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '显式 undefined 通知项目', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const presence = page.waitForResponse(response => response.url().includes('/api/task-notifications/')
    && !response.url().includes('/events') && response.request().method() === 'POST')
  await page.goto(app.baseUrl)
  await presence
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: '显式 undefined 静默完成', start: true,
  })
  await waitForRun(app.api, run.id, 'succeeded')
  await page.locator('.task-notice-badge').waitFor()
  assert.equal(await page.locator('.task-notice-badge').textContent(), '1')
  await page.waitForTimeout(2600)
  assert.equal(await page.locator('.task-notice-toast').count(), 0)
  assert.equal(existsSync(app.notificationLogPath!), false)
  assert.equal(existsSync(desktopLog), false)
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  assert.equal(await list.locator('.task-notice').count(), 1)
  assert.equal(await list.locator('.task-notice--unread strong + span').textContent(), '显式 undefined 静默完成')
  assert.equal(await list.locator('.task-notice--unread').count(), 1)
})

test('Notification-specific simulated delivery: foreground page receives a toast and writes no desktop record', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({ OCTODAY_TEST_NOTIFICATIONS: 'record', OCTODAY_TEST_DESKTOP_LOG: join(dir, 'desktop-calls.jsonl') }),
    preload: desktopProbePreload,
  })
  const desktopLog = join(h.dir, 'desktop-calls.jsonl')
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '模拟通知项目', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const presence = page.waitForResponse(response => response.url().includes('/api/task-notifications/')
    && !response.url().includes('/events') && response.request().method() === 'POST')
  await page.goto(app.baseUrl)
  const presenceResponse = await presence
  const active = (JSON.parse(presenceResponse.request().postData() ?? '{}') as { active?: boolean }).active
  assert.equal(active, true, 'Browser test page must be foregrounded to verify the foreground toast path')
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: '模拟弹出', start: true,
  })
  await waitForRun(app.api, run.id, 'succeeded')
  const toast = page.locator('.task-notice-toast')
  await toast.waitFor()
  assert.match(await toast.innerText(), /模拟弹出/)
  assert.equal(await page.locator('.task-notice-badge').textContent(), '1')
  await page.waitForTimeout(2300)
  assert.equal(existsSync(app.notificationLogPath!), false)
  assert.equal(existsSync(desktopLog), false)
  assert.equal(await toast.count(), 1)
})
