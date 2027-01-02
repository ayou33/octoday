import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

test('approval request during long output keeps reading position and places the card above the composer', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Approval position', directory: h.project })
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    engineId: 'cursor-default', goal: 'REQUEST_INPUT FIXTURE_SCROLL_APPROVAL', approvalMode: 'manual' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8500)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const viewport = page.getByRole('region', { name: '执行输出' })
  await viewport.getByText('授权前输出第 99 段。').first().waitFor()
  await page.getByRole('button', { name: '跳到输出开头' }).click()
  await viewport.evaluate(el => { el.scrollTop = 500; el.focus() })
  const position = () => viewport.evaluate(el => ({ y: el.getBoundingClientRect().top, scroll: el.scrollTop }))
  const before = await position()
  assert.equal(before.scroll, 500)
  const composer = page.locator('.run-guidance')
  const initialY = (await composer.boundingBox())!.y
  await writeFile(join(h.project, 'show-approval.flag'), 'ready')
  const allow = page.getByRole('button', { name: '本次允许', exact: true })
  await allow.waitFor()
  assert.deepEqual(await position(), before)
  assert.ok(await viewport.evaluate(el => document.activeElement === el))
  const card = (await page.locator('.run-interactions--approval').boundingBox())!
  const output = (await viewport.boundingBox())!
  assert.ok(card.y >= output.y + output.height && card.y + card.height <= initialY)
  assert.equal((await composer.boundingBox())!.y, initialY)
  await page.setViewportSize({ width: 390, height: 580 })
  const button = (await allow.boundingBox())!
  assert.ok(button.y >= 0 && button.y + button.height <= 580)
  await page.getByRole('button', { name: '处理授权', exact: true }).click()
  assert.ok(await page.locator('.permission-request').evaluate(el => document.activeElement === el))
  await allow.click()
  await page.getByText('确认资源范围', { exact: true }).first().waitFor()
})

test('Claude permission check keeps timing after reload and auto-deny shows its reason', { timeout: 35000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Permission check', directory: h.project })
  await app.api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: h.wrappers.claude, model: '', mode: 'agent' })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    engineId: 'claude-default', goal: 'FIXTURE_PERMISSION_CHECK' })
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(8500)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const checking = page.getByText(/正在检查权限 · 已等待/)
  await checking.waitFor()
  const initial = await checking.textContent()
  await page.waitForFunction(value => document.querySelector('.transcript-activity')?.textContent !== value, initial)
  await page.setViewportSize({ width: 390, height: 580 })
  await page.reload()
  await checking.waitFor()
  assert.equal(await page.locator('.permission-request').count(), 0)
  await writeFile(join(h.project, 'finish-check.flag'), 'ready')
  await page.locator('.permission-denial').getByText('Fixture reason', { exact: true }).waitFor()
  assert.equal(await checking.count(), 0)
  await page.getByText('工具与日志', { exact: true }).first().click()
  const deniedSummary = () => page.locator('.event-item summary').filter({ hasText: 'Claude Code 已自动拒绝此操作' }).first()
  await deniedSummary().click()
  await page.locator('.event-item[open] .console').filter({ hasText: 'Fixture reason' }).first().waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  // The log toolbar must not hide the auto-deny summary around the short-output boundary and at desktop sizes.
  for (const viewport of [
    { width: 390, height: 700 },
    { width: 390, height: 720 },
    { width: 390, height: 800 },
    { width: 1280, height: 560 },
    { width: 1280, height: 580 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport)
    await page.reload()
    await page.locator('.permission-denial').getByText('Fixture reason', { exact: true }).waitFor()
    await page.getByText('工具与日志', { exact: true }).first().click()
    assert.equal(await page.locator('.log-toolbar').isVisible(), true)
    await deniedSummary().click()
    await page.locator('.event-item[open] .console').filter({ hasText: 'Fixture reason' }).first().waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
})
