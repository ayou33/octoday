import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Engine, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('viewing a task that is not the latest on its branch shows the reason and a link to the new branch', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const codex = await app.api<Engine>('/config/engines/codex-default', 'PUT',
    { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Branch composer project', directory: h.project })
  const initial = await waitForRun(app.api, (await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: codex.id, goal: 'First round task',
  })).id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${initial.id}`)
  await page.getByRole('button', { name: '继续修改', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '继续修改', exact: true })
  await dialog.getByRole('textbox', { name: '任务目标', exact: true }).fill('Second round task')
  const before = new URL(page.url()).hash
  await dialog.getByRole('button', { name: '继续当前会话', exact: true }).click()
  await page.waitForURL(url => url.hash !== before)
  const newerId = new URL(page.url()).hash.split('/').at(-1)!
  await waitForRun(app.api, newerId, 'succeeded')
  await page.goto(`${app.baseUrl}/#/runs/${initial.id}`)
  const blocked = page.locator('.run-guidance--blocked')
  await blocked.getByText('当前任务不是本分支的最新任务，无法追加消息。', { exact: true }).waitFor()
  assert.equal(await page.locator('.run-guidance form').count(), 0)
  const latest = blocked.getByRole('link', { name: '前往新分支', exact: true })
  assert.equal(await latest.getAttribute('href'), `#/runs/${newerId}`)
  await latest.click()
  await page.waitForURL(url => url.hash === `#/runs/${newerId}`)
  await page.getByRole('button', { name: '继续修改', exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${app.baseUrl}/#/runs/${initial.id}`)
  await blocked.getByText('当前任务不是本分支的最新任务，无法追加消息。', { exact: true }).waitFor()
  await blocked.getByRole('link', { name: '前往新分支', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true)
  assert.deepEqual(errors, [])
})
