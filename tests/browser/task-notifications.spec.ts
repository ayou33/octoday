import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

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

test('任务通知弹窗显示未读优先、单条已读与全部标为已读，已读分组按状态折叠', { timeout: 45_000 }, async t => {
  const { app, page } = await prepare(t)
  await page.goto(app.baseUrl)
  const badge = page.locator('.task-notice-badge')
  await badge.waitFor()
  assert.equal(await badge.textContent(), '3')
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  const readAll = page.getByRole('button', { name: '全部标为已读', exact: true })
  assert.equal(await readAll.isEnabled(), true)
  const unread = list.locator('.task-notice--unread')
  await unread.first().waitFor()
  assert.deepEqual(await unread.locator('strong + span').allTextContents(), ['通知三', '通知二', '通知一'])
  assert.equal(await list.locator('.task-notice-read-group').count(), 0)
  // 点击最旧一条只标记该条为已读
  await unread.filter({ hasText: '通知一' }).click()
  await page.waitForURL(url => url.hash.startsWith('#/runs/'))
  await openBell(page)
  await list.waitFor()
  assert.equal(await list.locator('.task-notice--unread').count(), 2)
  const readGroup = list.locator('.task-notice-read-group')
  assert.equal(await readGroup.count(), 1)
  assert.equal(await readGroup.evaluate(node => (node as HTMLDetailsElement).open), false)
  assert.equal(await readGroup.locator('.task-notice').count(), 1)
  assert.equal(await readGroup.locator('.task-notice').textContent().then(text => text?.includes('通知一')), true)
  // 全部标为已读后，已读分组自动展开且按钮禁用
  await readAll.click()
  await page.waitForFunction(() => document.querySelectorAll('.task-notice-list .task-notice--unread').length === 0)
  assert.equal(await readGroup.evaluate(node => (node as HTMLDetailsElement).open), true)
  assert.equal(await readGroup.locator('.task-notice').count(), 3)
  assert.equal(await readAll.isDisabled(), true)
  assert.equal(await page.locator('.task-notice-badge').count(), 0)
  await page.reload()
  await openBell(page)
  await list.waitFor()
  assert.equal(await list.locator('.task-notice--unread').count(), 0)
  assert.equal(await readGroup.evaluate(node => (node as HTMLDetailsElement).open), true)
  const stored = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.startsWith('octoday-task-notices-read:'))
    return key ? localStorage.getItem(key) : null
  })
  assert.ok(stored)
  assert.equal((JSON.parse(stored) as number[]).length, 3)
})

test('旧版已读时间点迁移为逐条已读状态', { timeout: 30_000 }, async t => {
  const { app, page } = await prepare(t)
  await page.goto(app.baseUrl)
  await page.locator('.task-notice-badge').waitFor()
  // 通过加载后的实际存储键写入旧版时间点格式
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
  const readGroup = list.locator('.task-notice-read-group')
  assert.equal(await readGroup.evaluate(node => (node as HTMLDetailsElement).open), false)
  assert.deepEqual(await readGroup.locator('strong + span').allTextContents(), ['通知二', '通知一'])
  const stored = await page.evaluate(name => localStorage.getItem(name), storageKey)
  assert.deepEqual(JSON.parse(stored ?? '[]'), [1, 2])
})

test('待处理通知固定展示且在全部标为已读后仍保留待处理和铃铛计数', { timeout: 30_000 }, async t => {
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
  await openBell(page)
  const list = page.locator('.task-notice-list')
  await list.waitFor()
  const pending = list.locator('.task-notice--action')
  assert.equal(await pending.count(), 1)
  assert.equal(await list.locator('.task-notice-group-title').first().textContent(), '待处理1')
  const readAll = page.getByRole('button', { name: '全部标为已读', exact: true })
  await readAll.click()
  await page.waitForFunction(() => document.querySelector('.task-notice-read-all')?.hasAttribute('disabled'))
  assert.equal(await pending.count(), 1)
  assert.equal(await list.locator('.task-notice--unread').count(), 0)
  assert.equal(await page.locator('.task-notice-badge').textContent(), '1')
})
