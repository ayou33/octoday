import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Iteration, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

// Pages run under zh-CN; Chinese selectors, expected labels, and fixture resources below verify the localized Chinese UI and preserved user content.

test('K21 Maintenance suggestions paginate by default, load more keeps aggregation, and narrow layout stays stable', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '维护分页项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '维护分页迭代' })
  const add = (name: string, value: string) => app.api('/config/resources', 'POST', {
    projectId: project.id, iterationId: iteration.id, name, category: '需求', kind: 'text', value,
    prompt: '', fetch: false, accountId: '',
  })
  for (let i = 0; i < 45; i++) {
    await add('重复资料甲' + i, '相同内容' + i)
    await add('重复资料乙' + i, '相同内容' + i)
  }
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const started = performance.now()
  await page.goto(`${app.baseUrl}/#/experiences/${project.id}`)
  await page.locator('.knowledge-review').locator(':scope > summary').click()
  const region = page.getByRole('region', { name: '知识维护建议', exact: true })
  await region.getByText('共 45 条建议，当前显示 40 条').waitFor()
  const renderMs = Math.round((performance.now() - started) * 10) / 10
  assert.equal(await region.locator('.knowledge-maintenance-item').count(), 40)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), '390px narrow screen has no horizontal overflow')
  const loadMore = region.getByRole('button', { name: /加载更多维护建议（剩余 5 条）/ })
  await loadMore.click()
  await region.getByText('共 45 条建议，当前显示 45 条').waitFor()
  assert.equal(await region.locator('.knowledge-maintenance-item').count(), 45)
  assert.equal(await loadMore.count(), 0)
  t.diagnostic(JSON.stringify({ viewport: 390, initialRenderMs: renderMs, initialItems: 40, afterLoadMore: 45 }))
  assert.deepEqual(errors, [])
})

test('K19 Cross-iteration scoped rule clearly shows source and current iteration in the UI, and copying requires confirmation', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '跨迭代建议项目', directory: h.project })
  const refund = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '退款迭代' })
  const login = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '登录迭代' })
  const supplement = '本迭代退款流程先走人工复核'
  async function start(goal: string, iterationId: string, withSupplement = false) {
    const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId,
      engineId: 'cursor-default', goal: goal + (withSupplement ? '\nFIXTURE_PROGRESS_HOLD' : ''), start: true })
    if (!withSupplement) return waitForRun(app.api, run.id, 'succeeded')
    await waitForRun(app.api, run.id, 'running', current => !!current.attempts?.[0]?.[0]?.sessionId)
    let sent = false
    for (let attempt = 0; attempt < 12 && !sent; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250))
      try {
        await app.api(`/runs/${run.id}/followup`, 'POST', { text: supplement })
        sent = true
      } catch { /* wait for running turn */ }
    }
    assert.ok(sent)
    return waitForRun(app.api, run.id, 'succeeded')
  }
  const a = await start('核对退款流程', refund.id, true)
  assert.equal(a.status, 'succeeded')
  const b = await start('核对退款流程', login.id)
  assert.equal(b.status, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${b.id}`)
  const panel = page.getByRole('region', { name: '复用建议', exact: true })
  await panel.getByText(supplement, { exact: true }).waitFor()
  await panel.getByText('其他迭代的限定规则', { exact: true }).waitFor()
  await panel.getByText(/适用范围：仅迭代「退款迭代」/).waitFor()
  await panel.getByText(/不会自动改写适用范围/).waitFor()
  await panel.getByRole('button', { name: '保存到原迭代「退款迭代」', exact: true }).waitFor()
  await panel.getByRole('button', { name: '复制到当前迭代「登录迭代」', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/创建一条迭代限定知识，不修改原知识/).waitFor()
  await dialog.getByRole('button', { name: '复制到当前迭代「登录迭代」', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  const items = await app.api<{ text: string; iterationId?: string }[]>('/project-experiences/' + project.id)
  assert.ok(items.some(item => item.text === supplement && item.iterationId === login.id))
  assert.ok(!items.some(item => item.text === supplement && item.iterationId === refund.id), 'copy does not modify or auto-save into original iteration')
  assert.deepEqual(errors, [])
})
