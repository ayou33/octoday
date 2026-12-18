import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('任务执行栏拆出执行器与任务类型，悬停显示模型配置和类型说明', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({ CODEX_HOME: dir, FRONT_DAY_FIXTURE_EFFORT: 'high' }),
    preload: new URL('../fixtures/model-options-fetch.ts', import.meta.url),
  })
  await app.api('/config/engines/codex-default', 'PUT', {
    name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: 'fixture-model', mode: 'agent', effort: 'high',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '执行栏项目', directory: h.project })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal: '核对执行栏悬停', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded', current => !!current.attempts[0]?.[0]?.modelSettings)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.locator('.event-panel .run-exec-summary').waitFor()
  assert.equal(await page.locator('.event-item.api-usage summary', { hasText: '本次模型配置' }).count(), 0)
  const chips = page.locator('.run-exec-chip')
  await chips.filter({ hasText: 'Codex' }).waitFor()
  await chips.filter({ hasText: '自动判断' }).waitFor()
  assert.equal(await page.locator('.run-exec-meta').textContent().then(text => text?.includes('Codex') || text?.includes('自动判断')), false)

  const executor = page.locator('.run-exec-tip').filter({ has: chips.filter({ hasText: 'Codex' }) })
  await executor.locator('.run-exec-chip').hover()
  const modelTip = executor.locator('.run-exec-tooltip')
  await modelTip.waitFor()
  const modelText = await modelTip.innerText()
  assert.match(modelText, /模型 · fixture-model/)
  assert.match(modelText, /思考强度 · 高/)
  assert.match(modelText, /会话返回的模型 · fixture-model/)

  const taskType = page.locator('.run-exec-tip').filter({ has: chips.filter({ hasText: '自动判断' }) })
  await taskType.locator('.run-exec-chip').hover()
  const typeTip = taskType.locator('.run-exec-tooltip')
  await typeTip.waitFor()
  assert.match(await typeTip.innerText(), /根据目标和上下文判断任务类型/)
})
