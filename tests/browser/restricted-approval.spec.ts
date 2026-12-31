import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('restricted resource approval card groups the description, same-account risk, and single action in one card', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Restricted approval', directory: h.project })
  await app.api('/config/resources', 'POST', { name: 'Scoped resource', projectId: project.id, kind: 'text',
  // '参考' is the persisted resource category enum value.
    fetch: false, accountId: '', prompt: '', value: 'authorized fixture', category: '参考' })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    goal: 'CHECK_CONTEXT_SCOPE', start: true, approvalMode: 'auto-approve' })
  await waitForRun(app.api, run.id, 'waiting_approval')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const form = page.getByRole('form', { name: '受限资源访问' })
  await form.waitFor()
  assert.ok(await form.evaluate(el => el.classList.contains('interaction--sensitive')))
  assert.match(await form.locator('.interaction-description').innerText(), /请求访问敏感配置或个人目录/)
  const note = form.locator('.interaction-risk-note')
  assert.match(await note.innerText(), /同一系统账户下的其他本机进程不受任务审批、只读模式或强隔离标记约束/)
  assert.equal(await note.evaluate(el => el.parentElement?.classList.contains('interaction-sensitive-footer')
    && !!el.parentElement.querySelector('.interaction-actions')), true)
  assert.deepEqual(await form.locator('.interaction-actions button').allInnerTexts(), ['拒绝', '本次允许'])
  assert.equal(await form.getByRole('button', { name: '本次允许', exact: true }).evaluate(el => el.classList.contains('primary')), true)
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
})
