import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Conversation, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('plain replies do not show a proposal card, while explicitly marked proposals keep the primary implement button and write confirmation', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'Proposal interaction', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  for (const marked of [false, true]) {
    const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
      engineId: 'cursor-default', goal: marked ? 'FIXTURE_PROPOSAL_BODY' : 'Analyze form', readOnly: marked })
    await waitForRun(api, run.id, 'succeeded')
    await page.setViewportSize({ width: marked ? 390 : 1280, height: 844 })
    await page.goto(app.baseUrl + '/#/runs/' + run.id)
    const card = page.getByRole('group', { name: '本轮后续操作' })
    const modify = page.getByRole('group', { name: '任务操作' }).getByRole('button', { name: '继续修改', exact: true })
    await page.getByRole('tab', { name: '执行过程', selected: true }).waitFor()
    await page.getByRole('button', { name: '更多操作' }).click()
    const more = page.getByRole('group', { name: '更多操作' })
    await more.waitFor()
    assert.doesNotMatch(await more.innerText(), /实施/)
    await page.keyboard.press('Escape')
    if (!marked) {
      assert.equal(await card.count(), 0)
      await modify.waitFor()
      continue
    }
    await card.getByRole('button', { name: '继续讨论' }).waitFor()
    const implement = card.getByRole('button', { name: '允许写入并实施' })
    const colors = (element: Element) => {
      const style = getComputedStyle(element)
      return [style.backgroundColor, style.backgroundImage, style.color, style.borderColor]
    }
    assert.equal(await implement.evaluate(element => element.classList.contains('primary')), true)
    assert.equal(await modify.evaluate(element => element.classList.contains('primary')), false)
    assert.notDeepEqual(await implement.evaluate(colors), await modify.evaluate(colors))
    await implement.click()
    await page.waitForURL(url => !url.hash.includes(run.id) && url.hash.startsWith('#/runs/'))
    const child = await waitForRun(api, page.url().split('/').at(-1)!, 'succeeded')
    assert.equal(child.continuation?.implementation, true)
    assert.equal(child.approvalMode, 'manual')
    await page.reload()
    await page.getByRole('button', { name: '继续修改', exact: true }).first().waitFor()
    assert.equal(await card.count(), 0)
    await page.goto(app.baseUrl + '/#/runs/' + run.id)
    const link = page.getByRole('link', { name: '查看方案实施任务' })
    assert.equal(await link.getAttribute('href'), '#/runs/' + child.id)
    assert.equal(await card.count(), 0)
  }
})

test('native proposal approval continues into implementation once, rejection and already-executed cases do not append again, and write handoff queues separately', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'Native proposal', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  for (const scenario of ['approve', 'reject', 'NATIVE_EXECUTES', 'write']) {
    const write = scenario === 'write'
    const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
      engineId: 'cursor-default', goal: 'FIXTURE_NATIVE_PLAN ' + scenario, readOnly: write })
    const pending = await waitForRun(api, run.id, 'waiting_approval')
    await page.goto(app.baseUrl + '/#/runs/' + run.id)
    const card = page.locator('.run-interactions--approval')
    // Fixture plan output and native proposal prompt text are Chinese and matched verbatim.
    await card.getByText('先核对表单，再调整布局').waitFor()
    const box = (await card.boundingBox())!
    assert.ok(box.y + box.height <= (await page.locator('.run-guidance').boundingBox())!.y)
    const path = '/runs/' + run.id + '/interactions/' + encodeURIComponent(pending.pending[0].id)
    if (write) {
      await assert.rejects(api(path, 'POST', { choice: 'accepted' }), /允许写入/)
    }
    await card.getByRole('button', { name: write ? '允许写入并实施' : scenario === 'reject' ? '拒绝方案' : '批准并实施' }).click()
    const finished = await waitForRun(api, run.id, 'succeeded', item => !write || !!item.attempts[0][0].implementationRunId)
    await assert.rejects(api(path, 'POST', { choice: 'accepted' }))
    const conversation = await api<Conversation>('/runs/' + run.id + '/conversation')
    const turns = conversation.branches.flatMap(branch => branch.turns).filter(turn => turn.runId === run.id)
    assert.equal(finished.attempts[0][0].proposalDecision, scenario === 'reject' ? 'rejected' : 'accepted')
    assert.equal(turns.length, scenario === 'approve' ? 2 : 1)
    if (scenario === 'approve') assert.match(turns[1].input, /已确认的方案[\s\S]*先核对表单，再调整布局/)
    if (write) {
      const child = await waitForRun(api, finished.attempts[0][0].implementationRunId!, 'succeeded')
      assert.equal(child.approvalMode, 'manual')
      assert.equal(child.continuation?.write, true)
      assert.equal(child.stages[0].engine?.mode, 'agent')
      await page.getByRole('link', { name: '查看方案实施任务' }).click()
    }
    await page.getByRole('button', { name: '继续修改', exact: true }).first().waitFor()
    assert.equal(await page.locator('.proposal-actions').count(), 0)
  }
})

test('queued messages are handled first, and implementation continues from the card only after reviewing the original proposal', { timeout: 45000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'Queue review', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    engineId: 'cursor-default', goal: 'FIXTURE_NATIVE_PLAN QUEUE', readOnly: true })
  await waitForRun(api, run.id, 'waiting_approval')
  await api('/runs/' + run.id + '/followup', 'POST', { text: 'Check the change scope first', delivery: 'next' })
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  await page.getByText(/已有排队消息/).first().waitFor()
  await page.getByRole('button', { name: '允许写入并实施' }).click()
  await page.getByRole('button', { name: '核对方案', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('先核对表单，再调整布局').waitFor()
  await dialog.getByRole('button', { name: '允许写入并实施' }).click()
  await page.waitForURL(url => !url.hash.includes(run.id) && url.hash.startsWith('#/runs/'))
  const child = await waitForRun(api, page.url().split('/').at(-1)!, 'succeeded')
  assert.equal(child.approvalMode, 'manual')
  assert.equal(child.continuation?.parentId, run.id)
  assert.match(child.goal!, /先核对表单，再调整布局/)
})
