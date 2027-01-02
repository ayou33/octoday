import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Catalog, Iteration, Project, Resource, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun, chooseSelectOption } from '../support.ts'

// Chinese fixtures and expected strings below are persisted user content or localized zh-CN product output, so they stay in Chinese.
const supplement = '以支付成功时间起算'

async function actualPrompt(baseUrl: string, managerFetch: (url: string, init?: RequestInit) => Promise<Response>, runId: string) {
  const response = await managerFetch(`${baseUrl}/api/runs/${encodeURIComponent(runId)}/events?scope=context&stage=0&attempt=1`)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let payload = ''
  while (!payload.includes('event: ready')) {
    const chunk = await reader.read()
    if (chunk.done) break
    payload += decoder.decode(chunk.value, { stream: true })
  }
  await reader.cancel()
  const inputs = payload.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .filter(event => event.kind === 'input')
  return String(inputs.at(-1)?.data?.text ?? '')
}

function goalSection(prompt: string) {
  // The task goal heading in the assembled prompt is localized Chinese output; parse that literal heading.
  const start = prompt.indexOf('## 任务目标')
  if (start < 0) return ''
  return prompt.slice(start + '## 任务目标'.length).split(/\n## /)[0]
}

test('Initial knowledge reuse end to end: after A supplements and the rule is confirmed, independent task B receives the current version from its goal alone', { timeout: 120_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '订单退款', directory: h.project, description: '订单退款业务' })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '十二月迭代', description: '本期退款期限调整' })
  const otherIteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '一月迭代' })
  const otherProject = await app.api<Project>('/config/projects', 'POST', { name: '其他项目', directory: h.project })
  const fact = (projectId: string, input: Partial<Resource>) => app.api<Resource>('/config/resources', 'POST', {
    projectId, name: '退款期限', category: '需求', kind: 'text', prompt: '订单退款规则', fetch: false, accountId: '',
    factStatus: 'confirmed', factKey: 'refund.deadline', ...input,
  })
  const projectFact = await fact(project.id, { value: '退款期限为 7 天' })
  await fact(project.id, { iterationId: iteration.id, value: '退款期限为 14 天', replacesId: projectFact.id })
  await fact(otherProject.id, { value: '退款期限为 30 天' })
  await app.api('/config/resources', 'POST', { projectId: project.id, iterationId: iteration.id, name: '工单入口', category: '参考',
    kind: 'url', value: 'https://example.invalid/tickets', prompt: '需登录查看工单', fetch: false, accountId: '' })

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))

  // A: create through the normal new-task entry and add a supplement in the original conversation.
  await page.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${iteration.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await dialog.getByLabel('任务目标', { exact: true }).fill('修复退款截止日判断 FIXTURE_PROGRESS_HOLD')
  await dialog.getByRole('button', { name: '开始任务', exact: true }).click()
  await page.waitForURL(/#\/runs\/[0-9a-f-]+/)
  const aId = new URL(page.url()).hash.split('/')[2].split('?')[0]
  const guidance = page.getByRole('textbox', { name: '引导当前执行', exact: true })
  await guidance.fill(supplement)
  await page.locator('button[value="next"]').click()
  const a = await waitForRun(app.api, aId, 'succeeded')
  assert.equal(a.status, 'succeeded', a.error)

  // Save the supplement from A's second message turn as a business fact.
  await page.goto(`${app.baseUrl}/#/runs/${aId}`)
  await page.getByRole('tab', { name: '任务概览' }).click()
  const turn = page.locator('.conversation-turn').filter({ hasText: supplement }).last()
  await turn.waitFor()
  const toggle = turn.locator('.conversation-turn-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await turn.getByRole('button', { name: '记住这条目标', exact: true }).click()
  const memoryDialog = page.getByRole('dialog', { name: '记住这条', exact: true })
  assert.equal(await memoryDialog.locator('.memory-original-text').innerText(), supplement)
  await chooseSelectOption(memoryDialog.getByLabel('记忆类型'), 'fact')
  await memoryDialog.getByLabel('确认摘录').fill(supplement)
  await memoryDialog.getByRole('button', { name: '保存到待确认', exact: true }).click()
  await memoryDialog.waitFor({ state: 'hidden' })
  const receipt = turn.locator('.memory-receipt')
  await receipt.waitFor()
  assert.match(await receipt.innerText(), /已保存到项目「订单退款」/)
  await receipt.getByRole('link', { name: '查看已保存条目' }).click()

  // Convert the pending fact into a pending resource, then explicitly confirm it in the resource.
  const card = page.locator('.experience-card.is-focused')
  await card.getByText(supplement, { exact: true }).first().waitFor()
  await card.getByRole('button', { name: '转为待确认要素', exact: true }).click()
  const factDialog = page.getByRole('dialog', { name: '转为待确认要素', exact: true })
  await factDialog.getByLabel('要素名称').fill('退款起算规则')
  await factDialog.getByLabel('事实标识（可选）').fill('refund.start')
  await factDialog.getByRole('button', { name: '创建待确认要素', exact: true }).click()
  await factDialog.getByText('已创建待确认要素', { exact: true }).waitFor()
  await factDialog.getByRole('link', { name: '打开待确认要素' }).click()
  const resourceEditor = page.getByRole('dialog', { name: '编辑要素', exact: true })
  await resourceEditor.waitFor()
  assert.equal(await resourceEditor.getByLabel('文本', { exact: true }).inputValue(), supplement)
  await chooseSelectOption(resourceEditor.getByLabel('需求事实状态'), 'confirmed')
  await resourceEditor.getByRole('button', { name: '保存配置', exact: true }).click()
  await resourceEditor.waitFor({ state: 'hidden' })
  const catalog = await app.api<Catalog>('/catalog')
  const confirmed = catalog.resources.find(resource => resource.name === '退款起算规则')!
  assert.equal(confirmed.factStatus, 'confirmed')

  // B: a normal new task writes only its goal and does not paste A's conversation.
  await page.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${iteration.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const bDialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await bDialog.getByLabel('任务目标', { exact: true }).fill('补退款截止日测试')
  await bDialog.getByRole('button', { name: '开始任务', exact: true }).click()
  await page.waitForURL(/#\/runs\/[0-9a-f-]+/)
  const bId = new URL(page.url()).hash.split('/')[2].split('?')[0]
  const b = await waitForRun(app.api, bId, 'succeeded')
  assert.equal(b.status, 'succeeded', b.error)
  assert.notEqual(b.id, a.id)
  assert.equal(b.continuation, undefined)
  assert.equal(b.attempts[0][0].promptContext?.submitted.mode, 'fresh')
  const prompt = await actualPrompt(app.baseUrl, app.managerFetch, b.id)
  assert.doesNotMatch(goalSection(prompt), new RegExp(supplement))
  assert.match(goalSection(prompt), /补退款截止日测试/)
  assert.match(prompt, new RegExp(supplement))
  assert.match(prompt, /退款期限为 14 天/)
  assert.doesNotMatch(prompt, /退款期限为 7 天|退款期限为 30 天/)
  assert.equal(b.attempts[0][0].promptContext?.submitted.items.find(item => item.id === 'resource:' + confirmed.id)?.status, 'included')

  // Switch iterations: the 14-day rule does not leak, while the project-level rule still applies.
  const january = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: otherIteration.id,
    engineId: 'cursor-default', goal: '补退款截止日测试', start: true })
  assert.equal((await waitForRun(app.api, january.id, 'succeeded')).status, 'succeeded')
  const januaryPrompt = await actualPrompt(app.baseUrl, app.managerFetch, january.id)
  assert.match(januaryPrompt, /退款期限为 7 天/)
  assert.match(januaryPrompt, new RegExp(supplement))
  assert.doesNotMatch(januaryPrompt, /退款期限为 14 天|退款期限为 30 天/)

  // Another project: resources with the same name are not shared.
  const foreign = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: otherProject.id,
    engineId: 'cursor-default', goal: '补退款截止日测试', start: true })
  assert.equal((await waitForRun(app.api, foreign.id, 'succeeded')).status, 'succeeded')
  const foreignPrompt = await actualPrompt(app.baseUrl, app.managerFetch, foreign.id)
  assert.match(foreignPrompt, /退款期限为 30 天/)
  assert.doesNotMatch(foreignPrompt, /退款期限为 7 天|退款期限为 14 天/)
  assert.doesNotMatch(foreignPrompt, new RegExp(supplement))

  // After disabling the memory, new tasks no longer use it while old run records stay unchanged.
  const preferenceText = '核对退款前先确认送达记录'
  const preference = await app.api<{ status: string; entry: { id: string } }>('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: preferenceText,
  })
  const withMemory = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '核对退款送达', start: true })
  await waitForRun(app.api, withMemory.id, 'succeeded')
  assert.match(await actualPrompt(app.baseUrl, app.managerFetch, withMemory.id), new RegExp(preferenceText))
  const stored = (await app.api<Array<Record<string, unknown> & { id: string }>>(`/project-experiences/${project.id}`)).find(item => item.id === preference.entry.id)!
  await app.api(`/experiences/${preference.entry.id}`, 'PUT', { ...stored, iterationId: stored.iterationId || undefined,
    module: undefined, stageName: undefined, trigger: undefined, exclude: undefined, status: 'disabled' })
  const withoutMemory = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '核对退款送达', start: true })
  await waitForRun(app.api, withoutMemory.id, 'succeeded')
  assert.doesNotMatch(await actualPrompt(app.baseUrl, app.managerFetch, withoutMemory.id), new RegExp(preferenceText))
  assert.equal(preference.status, 'active')

  // After removing the confirmed resource, new requests no longer receive the rule while the old run keeps its version and records.
  await app.api(`/config/resources/${confirmed.id}`, 'DELETE')
  const afterRemoval = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '补退款截止日测试', start: true })
  await waitForRun(app.api, afterRemoval.id, 'succeeded')
  assert.doesNotMatch(await actualPrompt(app.baseUrl, app.managerFetch, afterRemoval.id), new RegExp(supplement))
  const oldRun = await app.api<Run>(`/runs/${b.id}`)
  assert.equal(oldRun.resources.find(resource => resource.id === confirmed.id)?.value, supplement)
  assert.match(await actualPrompt(app.baseUrl, app.managerFetch, b.id), new RegExp(supplement))

  // After archiving the project, new tasks are rejected while existing records remain viewable.
  for (let attempt = 0; ; attempt++) {
    try { await app.api(`/config/projects/${project.id}`, 'PATCH', { action: 'archive' }); break }
    catch (error) {
      if (attempt >= 20 || !String(error).includes('project_busy')) throw error
      await new Promise(resolve => setTimeout(resolve, 150))
    }
  }
  await assert.rejects(() => app.api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: '再建任务', start: true }))
  assert.equal((await app.api<Run>(`/runs/${b.id}`)).id, b.id)
  assert.deepEqual(errors, [])
})

test('Initial regression: draft restore, narrow-screen primary button, preserving input on weak network, and double-click submitting only once', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  // Pin the default executor so the weak-network submit path does not wait for auto-discovery to probe local CLIs (which shares the page's 8s wait budget).
  const preferences = await app.api<Record<string, unknown>>('/preferences')
  await app.api('/preferences', 'PUT', { ...preferences, defaultEngineId: 'cursor-default' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '回归项目', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await dialog.getByLabel('任务目标', { exact: true }).fill('弱网下的任务目标')
  await page.waitForTimeout(500)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const draft = dialog.locator('.task-draft')
  await draft.waitFor()
  assert.match(await draft.innerText(), /弱网下的任务目标/)
  await draft.getByRole('button', { name: '恢复草稿', exact: true }).click()
  assert.equal(await dialog.getByLabel('任务目标', { exact: true }).innerText(), '弱网下的任务目标')

  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  const start = dialog.getByRole('button', { name: '开始任务', exact: true })
  assert.equal(await start.isVisible(), true)
  const box = (await start.boundingBox())!
  assert.ok(box.x >= 0 && box.x + box.width <= 390)

  let posts = 0
  await page.route('**/api/runs', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    posts += 1
    if (posts === 1) return route.fulfill({ status: 503, json: { error: '模拟网络中断' } })
    await new Promise(resolve => setTimeout(resolve, 350))
    return route.continue()
  })
  await start.click()
  await dialog.getByText('模拟网络中断', { exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('任务目标', { exact: true }).innerText(), '弱网下的任务目标')
  assert.equal(posts, 1)
  assert.deepEqual(await app.api<Array<{ id: string }>>('/runs'), [])
  await start.dblclick()
  await page.waitForURL(/#\/runs\/[0-9a-f-]+/)
  assert.equal(posts, 2)
  const runId = new URL(page.url()).hash.split('/')[2].split('?')[0]
  const created = await app.api<Array<{ id: string; projectId: string }>>('/runs')
  assert.deepEqual(created.map(({ id, projectId }) => ({ id, projectId })), [{ id: runId, projectId: project.id }])
  await waitForRun(app.api, runId, 'succeeded')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
})
