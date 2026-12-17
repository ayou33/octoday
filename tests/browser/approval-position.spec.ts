import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

test('长输出中出现授权请求时保持阅读位置，授权卡在消息栏上方', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '授权位置', directory: h.project })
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
  await allow.click()
  await page.getByText('确认资源范围', { exact: true }).first().waitFor()
})
