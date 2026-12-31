import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import type { ExecutionObservation } from '../../shared/execution-efficiency.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('discovers repeated reads across turns during a run without instructions, lets the user decide whether to fill and send, and clearing removes the record', { timeout: 45000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    preload: new URL('../fixtures/execution-efficiency/observation-clock.ts', import.meta.url),
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'C2', directory: h.project })
  await app.api('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const run = await app.api<Run>('/runs', 'POST', { projectId: project.id, engineId: 'cursor-default',
    goal: 'FIXTURE_OBSERVE_READS', requestId: randomUUID() })
  const path = '/runs/' + run.id
  const endpoint = path + '/execution-observation'
  const snapshot = () => app.api<ExecutionObservation | null>(endpoint)
  await waitForRun(app.api, run.id, 'running', r => !!r.attempts[0]?.[0]?.sessionId)
  let value = await snapshot()
  for (let i = 0; i < 50 && !value?.review; i++) {
    await new Promise(resolve => setTimeout(resolve, 80))
    value = await snapshot()
  }
  assert.equal(value?.review, 'reads', JSON.stringify(value))
  assert.equal(value.operations, 15)
  assert.equal(value.repeated, 5)
  assert.doesNotMatch(JSON.stringify(value), /private|observe-|FIXTURE/)
  assert.equal((await fetch(app.baseUrl + '/api' + endpoint)).status, 401)
  await assert.rejects(app.api(endpoint, 'PUT', { turn: value.turn + 1, enabled: false }), /409/)
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(6000)
  const sends: string[] = []
  page.on('request', r => { if (r.url().endsWith('/followup')) sends.push(r.method()) })
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const openReview = async () => {
    await page.getByRole('button', { name: '建议复查 1 个任务' }).click()
    await page.getByRole('dialog').getByRole('link').click()
  }
  await openReview()
  const dialog = page.getByRole('dialog', { name: '执行观察' })
  await dialog.getByText(/5 个读取标题/).waitFor()
  await dialog.getByText(/下一轮处理会新增/).waitFor()
  await dialog.getByRole('button', { name: '填写纠偏草稿' }).click()
  const input = page.getByRole('textbox', { name: '引导当前执行' })
  assert.match(await input.inputValue(), /保留已有成果/)
  await input.fill('Existing draft')
  await page.setViewportSize({ width: 390, height: 844 })
  await openReview()
  assert.equal(await dialog.getByRole('button', { name: '填写纠偏草稿' }).isDisabled(), true)
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await dialog.getByRole('button', { name: '忽略本轮' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await snapshot())?.review, null)
  assert.equal(await input.inputValue(), 'Existing draft')
  await page.getByRole('tab', { name: '工具与日志' }).click()
  await page.getByRole('button', { name: '执行观察', exact: true }).click()
  await dialog.getByRole('button', { name: '关闭本次执行观察' }).click()
  await dialog.getByRole('button', { name: '重新开启观察' }).waitFor()
  assert.equal((await snapshot())?.operations, 0)
  assert.equal((await snapshot())?.enabled, false)
  await dialog.getByRole('button', { name: '重新开启观察' }).click()
  await dialog.getByRole('button', { name: '关闭本次执行观察' }).waitFor()
  assert.equal((await snapshot())?.review, null)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), 'Existing draft')
  assert.deepEqual(sends, [])
  await app.api(path + '/stop', 'POST', {})
  await waitForRun(app.api, run.id, 'stopped')
  assert.equal(await snapshot(), null)
})

for (const provider of ['cursor', 'codex'] as const) {
  test(provider + ' proactive cross-page notice and user correction', { timeout: 45000 }, async t => {
    const { h, app, browser } = await browserHarness(t, {
      preload: new URL('../fixtures/execution-efficiency/observation-clock.ts', import.meta.url),
      env: dir => ({ CODEX_HOME: dir }),
    })
    const project = await app.api<Project>('/config/projects', 'POST', { name: provider, directory: h.project })
    const engineId = provider + '-default'
    await app.api('/config/engines/' + engineId, 'PUT',
      { name: provider, provider, executable: h.wrappers[provider], model: '', mode: 'agent' })
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: provider === 'cursor' ? 390 : 1280, height: 844 } })
    page.setDefaultTimeout(10000)
    await page.goto(app.baseUrl + '/#/projects')
    const inbox = page.locator('.topbar-inbox:not(.review-notice)')
    // The adjacent notification control mounts after preferences load.
    await page.locator('.topbar-actions .task-notifications').waitFor()
    const before = await inbox.boundingBox()
    const goal = provider === 'cursor' ? 'FIXTURE_OBSERVE_READS' : 'FIXTURE_OBSERVE_FAILURES'
    const run = await app.api<Run>('/runs', 'POST', { projectId: project.id, engineId, goal, requestId: randomUUID() })
    const path = '/runs/' + run.id
    const active = await waitForRun(app.api, run.id, 'running', r => !!r.attempts[0]?.[0]?.sessionId)
    const badge = page.getByRole('button', { name: '建议复查 1 个任务' })
    await badge.waitFor()
    const after = await inbox.boundingBox()
    assert.ok(before && after && Math.abs(before.x - after.x) < 2 && Math.abs(before.y - after.y) < 2)
    assert.ok(await badge.evaluate(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth))
    await badge.click()
    await page.getByRole('dialog').getByRole('link').click()
    assert.equal(await page.locator('.run-observation').count(), 0)
    const dialog = page.getByRole('dialog', { name: '执行观察' })
    if (provider === 'codex') {
      await dialog.getByText(/最多有 3 次失败/).waitFor()
      await dialog.getByRole('button', { name: '编辑本轮引导' }).click()
      const input = page.getByRole('textbox', { name: '引导当前执行' })
      assert.match(await input.inputValue(), /保留已有成果/)
      await input.fill('Try a different verification approach')
      await input.press('Enter')
      await page.getByPlaceholder('已追加到当前轮', { exact: true }).waitFor()
      await badge.waitFor({ state: 'hidden' })
      const updated = await app.api<Run>(path)
      assert.equal(updated.status, 'running')
      assert.equal(updated.queuedFollowups?.length ?? 0, 0)
      await app.api(path + '/stop', 'POST', {})
      await waitForRun(app.api, run.id, 'stopped')
    } else {
      await assert.rejects(app.api(path + '/stop', 'POST', { reviewId: 'a'.repeat(43) }), /409/)
      await dialog.getByRole('button', { name: '停止' }).click()
      await page.getByRole('dialog').getByRole('button', { name: '停止', exact: true }).click()
      const retry = page.getByRole('dialog', { name: '重试任务' })
      const extra = retry.getByRole('textbox', { name: '附加消息（可选）' })
      await extra.fill('VERIFY_RESUMED_ONCE')
      assert.ok(await retry.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      assert.equal(await retry.getByRole('button', { name: '重试', exact: true }).isDisabled(), false)
      const guidance = { stage: 0, attempt: 1, revision: 0, message: 'stale' }
      await assert.rejects(app.api(path + '/retry', 'POST', { mode: 'continue', guidance }), /409/)
      await retry.getByRole('button', { name: '继续', exact: true }).click()
      await retry.waitFor({ state: 'hidden' })
      const done = await waitForRun(app.api, run.id, 'succeeded')
      assert.equal(done.goal, goal)
      assert.equal(done.attempts[0].length, 2)
      assert.equal(done.attempts[0][1].sessionId, active.attempts[0][0].sessionId)
      assert.equal(done.attempts[0][1].contextMode, 'resume')
      assert.equal(done.attempts[0][1].output, 'received 1')
      assert.equal(done.nextRetryResume, undefined)
    }
  })
}
