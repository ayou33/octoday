import { randomUUID } from 'node:crypto'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Project, Run } from '../../shared/contracts.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('管理会话一次配对，刷新和同一浏览器的新标签保持登录，旧码失效', async t => {
  const { browser, app } = await browserHarness(t)
  for (const [locale, width, name] of [['zh-CN', 360, '连接工作台'], ['en-US', 1280, 'Connect']] as const) {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, locale, viewport: { width, height: 760 } })
    const page = await ctx.newPage()
    page.setDefaultTimeout(8000)
    await page.goto(app.baseUrl + '/#/preferences')
    const button = page.getByRole('button', { name, exact: true })
    await button.waitFor()
    await page.locator('.management-pair').evaluate(async el => {
      await Promise.all(el.getAnimations().map(animation => animation.finished))
    })
    const position = await button.boundingBox()
    const code = app.pairingCode()!
    await page.locator('input[type=password]').fill('invalid')
    await button.click()
    await page.locator('[role=status]').filter({ hasText: /失败|try again/ }).waitFor()
    assert.equal((await button.boundingBox())?.y, position?.y)
    assert.ok(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await page.locator('input[type=password]').fill(code)
    await button.click()
    await button.waitFor({ state: 'hidden' })
    await page.reload()
    const second = await ctx.newPage()
    await second.goto(app.baseUrl)
    for (const tab of [page, second]) {
      assert.equal(await tab.evaluate(async () => (await fetch('/api/preferences')).status), 200)
      assert.ok(!(await tab.evaluate(() => document.cookie)).includes('od_session'))
    }
    assert.equal((await fetch(app.baseUrl + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }) })).status, 401)
    await ctx.close()
  }
})

test('管理空闲后原位确认，保留草稿与选区，续接同一次执行', { timeout: 40_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, { preload: new URL('../fixtures/idle-clock.ts', import.meta.url) })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '恢复', directory: h.project })
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  await writeFile(join(h.project, 'hold-resource.flag'), '')
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: '执行中恢复' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 800 } })
  page.setDefaultTimeout(8000)
  const requests: string[] = []
  page.on('request', request => requests.push(request.url()))
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const field = page.getByRole('textbox', { name: '引导当前执行' })
  await field.fill('保留这段尚未提交的指令')
  const original = await field.elementHandle()
  await field.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 5))
  const initial = requests.length
  await writeFile(join(h.dir, 'data', 'idle.flag'), '')
  await page.waitForFunction(async () => (await fetch('/api/session')).status === 401)
  await page.evaluate(() => {
    const now = Date.now
    Date.now = () => now() + 120_000
  })
  await page.keyboard.press('Shift')
  const button = page.getByRole('button', { name: '确认并继续' })
  await button.waitFor()
  assert.equal(await page.locator('dialog input[type=password]').count(), 0)
  await button.click()
  await button.waitFor({ state: 'hidden' })
  assert.equal(await field.inputValue(), '保留这段尚未提交的指令')
  assert.ok(await original!.evaluate(el => el.isConnected && document.activeElement === el))
  assert.deepEqual(await field.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]), [2, 5])
  const resumed = requests.slice(initial)
  assert.ok(resumed.some(url => url.includes('events?scope=meta&after=')))
  assert.ok(resumed.some(url => url.includes('/task-notifications/events')))
  assert.ok(!resumed.some(url => url.endsWith('?view=1')))
  await unlink(join(h.project, 'hold-resource.flag'))
  await page.getByText(/Cursor 结果 · 已处理/).first().waitFor()
  const state = await page.evaluate(async id => (await fetch('/api/runs/' + id)).json(), run.id)
  assert.equal(state.attempts[0].length, 1)
  assert.equal(state.status, 'succeeded')
})

test('凭证丢失在原页补码，保存只执行一次，其他标签页同步恢复', { timeout: 35_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const ctx = await browser.newContext({ locale: 'zh-CN' })
  const page = await ctx.newPage()
  const other = await ctx.newPage()
  ctx.setDefaultTimeout(8000)
  await Promise.all([page, other].map(tab => tab.goto(app.baseUrl + '/#/preferences')))
  const language = page.getByRole('combobox', { name: '界面语言' })
  const original = await language.elementHandle()
  await language.selectOption('en')
  await other.getByRole('combobox', { name: '界面语言' }).waitFor()
  const statuses: number[] = []
  page.on('response', response => {
    if (response.url().endsWith('/api/preferences') && response.request().method() === 'PUT') statuses.push(response.status())
  })
  await ctx.clearCookies()
  await page.getByRole('button', { name: '保存配置' }).click()
  const confirm = page.getByRole('button', { name: '确认并继续' })
  await confirm.waitFor()
  assert.equal(await original!.inputValue(), 'en')
  await other.keyboard.press('Shift')
  await other.getByRole('button', { name: '确认并继续' }).waitFor()
  await page.locator('dialog input[type=password]').fill(app.pairingCode()!)
  await confirm.click()
  await page.getByRole('heading', { name: 'Preferences' }).waitFor()
  await other.locator('.management-pair').waitFor({ state: 'hidden' })
  assert.ok(await original!.evaluate(el => el.isConnected))
  assert.deepEqual(statuses, [401, 200])
  await ctx.close()
})
