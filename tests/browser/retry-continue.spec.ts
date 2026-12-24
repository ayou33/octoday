import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Engine, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('可重试的执行错误可在重试弹窗选择继续重试', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const cursor = await app.api<Engine>('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '继续重试项目', directory: h.project })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: 'FIXTURE_CURSOR_RETRIABLE_ERROR',
  })
  const failed = await waitForRun(app.api, created.id, 'failed')
  assert.ok(failed.attempts[0][0].sessionId)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${failed.id}`)
  await page.getByRole('button', { name: '重试任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '重试任务', exact: true })
  const retry = dialog.getByRole('button', { name: '重试', exact: true })
  const resume = dialog.getByRole('button', { name: '继续', exact: true })
  await retry.waitFor()
  await resume.waitFor()
  await dialog.getByText(/原会话无法恢复时请改用重试/).waitFor()
  await page.setViewportSize({ width: 390, height: 760 })
  for (const button of [retry, resume]) {
    const box = await button.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390)
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await resume.click()
  const done = await waitForRun(app.api, failed.id, 'succeeded')
  assert.equal(done.status, 'succeeded', done.error)
  assert.equal(done.attempts[0][1].sessionId, failed.attempts[0][0].sessionId)
  assert.equal(done.attempts[0][1].contextMode, 'resume')
  assert.deepEqual(errors, [])
})
