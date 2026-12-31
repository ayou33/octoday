import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('Cursor directory trust requires manual confirmation and long plans scroll only within the output area', { timeout: 65_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'Cursor', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor,
    model: '', mode: 'agent', approvalMode: 'auto-approve' })
  await writeFile(join(h.project, 'cursor-untrusted.flag'), '')
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    engineId: 'cursor-default', goal: 'FIXTURE_LONG_PLAN' })
  const pending = await waitForRun(api, run.id, 'waiting_approval')
  assert.equal(pending.pending[0].purpose, 'directoryTrust')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 844 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const card = page.getByRole('form', { name: 'Cursor 目录信任' })
  await card.getByText(h.project, { exact: true }).waitFor()
  await card.getByRole('button', { name: '信任并继续' }).click()
  await waitForRun(api, run.id, 'succeeded')
  await page.getByRole('group', { name: '本轮后续操作' }).waitFor()
  for (const [width, height] of [[1920, 1065], [1280, 720], [390, 844], [375, 667]]) {
    await page.setViewportSize({ width, height })
    const metrics = await page.evaluate(async () => {
      const output = document.querySelector<HTMLElement>('.output-viewport')!
      const main = document.querySelector<HTMLElement>('.workspace-scroll')!
      const positions = () => [window.scrollY, main.scrollTop, ...['.sidebar', '.run-heading', '.run-guidance'].map(s => document.querySelector(s)?.getBoundingClientRect().top)]
      output.scrollTop = 0
      const before = positions()
      output.scrollTop = output.scrollHeight
      main.scrollTop = main.scrollHeight
      window.scrollTo(0, document.documentElement.scrollHeight)
      await new Promise(requestAnimationFrame)
      return { before, after: positions(), body: document.documentElement.scrollHeight, main: main.scrollHeight - main.clientHeight,
        output: output.clientHeight, scrolled: output.scrollTop, bottom: document.querySelector('.run-output-column')!.getBoundingClientRect().bottom }
    })
    assert.equal(metrics.body, height, JSON.stringify(metrics))
    assert.equal(metrics.main, 0, JSON.stringify(metrics))
    assert.equal(metrics.before[0], 0)
    assert.equal(metrics.before[1], 0)
    assert.deepEqual(metrics.after, metrics.before)
    assert.ok(metrics.bottom <= height && metrics.output > 80 && metrics.scrolled > 0, JSON.stringify(metrics))
    const area = page.locator('.output-viewport')
    await area.hover()
    await page.mouse.wheel(0, 1200)
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.deepEqual(await page.evaluate(() => [window.scrollY, document.querySelector('.workspace-scroll')!.scrollTop]), [0, 0])
  }
})
