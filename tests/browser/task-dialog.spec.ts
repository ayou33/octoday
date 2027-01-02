import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Catalog, Iteration, Project, Resource, Template } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption } from '../support.ts'

// Runs under zh-CN: localized selectors, expected Chinese product copy, and Chinese fixture/response values stay unchanged to cover Chinese UI behavior.
test('New task dialog separates configuration and diagnostics accordions and counts filled content', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api<Project>('/config/projects', 'POST', { name: '表单布局项目', directory: h.project })
  await app.api('/model-apis/deepseek', 'PUT', { model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' })
  await app.api('/prompt-optimizer', 'PUT', { enabled: true, executorId: 'api:deepseek' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.baseUrl)
  await page.getByRole('heading', { name: '项目与迭代', exact: true }).waitFor()
  await page.getByRole('button', { name: '表单布局项目', exact: true }).click()
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })

  const projectBar = dialog.locator('.composer-layout .task-project')
  assert.deepEqual(await projectBar.evaluate(node => {
    const style = getComputedStyle(node)
    return { border: style.borderTopWidth, background: style.backgroundColor }
  }), { border: '0px', background: 'rgba(0, 0, 0, 0)' })

  const labelRow = dialog.locator('.field-label-row')
  assert.equal(await labelRow.getByText('任务目标', { exact: true }).count(), 1)
  const optimize = labelRow.getByRole('button', { name: '优化任务目标', exact: true })
  await optimize.waitFor()
  assert.equal(await optimize.isDisabled(), true)
  assert.equal(await dialog.locator('.goal-optimizer > .caption').count(), 0)
  assert.match((await optimize.getAttribute('title')) ?? '', /仅将任务目标和类型发送给.*最多 12000 字符/)

  const diagnostics = dialog.locator('.composer-diagnostics')
  assert.equal(await diagnostics.locator(':scope > details.optional-fields--quiet').count(), 1)
  assert.ok(await diagnostics.evaluate(node => parseFloat(getComputedStyle(node).borderTopWidth) > 0))
  assert.equal(await dialog.locator('.task-context-summary').getByText('执行前资料预览', { exact: true }).count(), 1)
  assert.equal(await diagnostics.getByText('启动前检查', { exact: true }).count(), 1)

  const checklist = dialog.locator('details.optional-fields').filter({ hasText: '验收清单' })
  const checklistSummary = checklist.locator('summary')
  assert.equal((await checklistSummary.innerText()).trim(), '验收清单（可选）')
  await checklistSummary.click()
  await checklist.getByRole('button', { name: '添加验收项', exact: true }).click()
  assert.equal((await checklistSummary.innerText()).trim(), '验收清单（可选）')
  await checklist.getByLabel('验收项 1', { exact: true }).fill('按钮不换行')
  assert.equal((await checklistSummary.innerText()).trim(), '验收清单 · 1 项')
  await checklist.getByLabel('验收项 1', { exact: true }).fill('')
  assert.equal((await checklistSummary.innerText()).trim(), '验收清单（可选）')

  const additional = dialog.locator('details.optional-fields').filter({ hasText: '补充本次任务信息' })
  const additionalSummary = additional.locator('summary')
  assert.equal((await additionalSummary.innerText()).trim(), '补充本次任务信息（可选）')
  await additionalSummary.click()
  await additional.getByLabel('预期输出', { exact: true }).fill('核对边界场景')
  assert.equal((await additionalSummary.innerText()).trim(), '补充本次任务信息（可选） · 已填 1 项')
  await additional.getByLabel('其他补充', { exact: true }).fill('保留现有交互')
  assert.equal((await additionalSummary.innerText()).trim(), '补充本次任务信息（可选） · 已填 2 项')

  await page.setViewportSize({ width: 390, height: 700 })
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  const narrowRow = (await labelRow.boundingBox())!
  const narrowDialog = (await dialog.boundingBox())!
  assert.ok(narrowRow.x >= narrowDialog.x && narrowRow.x + narrowRow.width <= narrowDialog.x + narrowDialog.width + 1)
  assert.deepEqual(errors, [])
})

test('Task entry always shows the same-account process risk notice, and strong isolation blocks startup when the capability is missing', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor 隔离测试', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '强隔离入口项目', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.baseUrl)
  await page.getByRole('button', { name: '强隔离入口项目', exact: true }).click()
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const riskNotice = dialog.getByText('同一系统账户下的其他本机进程不受任务审批、只读模式或强隔离标记约束。', { exact: true })
  await riskNotice.waitFor()
  assert.equal(await riskNotice.isVisible(), true)

  await dialog.getByRole('checkbox', { name: '强隔离', exact: true }).check()
  await dialog.getByText('当前没有可提供操作系统级强隔离的执行器，标记为强隔离的任务无法启动；取消勾选可按普通任务运行。', { exact: true }).waitFor()
  await dialog.getByLabel('任务目标', { exact: true }).fill('核对强隔离阻止启动')
  await dialog.getByRole('button', { name: '开始任务', exact: true }).click()
  await dialog.getByText('当前没有可提供操作系统级强隔离的执行器，无法启动标记为强隔离的任务；取消强隔离标记后可按普通任务运行。', { exact: true }).waitFor()
  assert.equal((await app.api<unknown[]>('/runs')).length, 0)

  await page.setViewportSize({ width: 390, height: 700 })
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.equal(await riskNotice.isVisible(), true)
  assert.deepEqual(errors, [])

  const english = await browser.newPage({ locale: 'en-US', viewport: { width: 390, height: 700 } })
  english.setDefaultTimeout(8_000)
  await english.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await english.getByRole('button', { name: 'New task', exact: true }).click()
  const enDialog = english.getByRole('dialog', { name: 'New task', exact: true })
  await enDialog.getByText('Other local processes under the same OS account are not bound by task approvals, read-only mode or the strong isolation mark.', { exact: true }).waitFor()
  await enDialog.getByRole('checkbox', { name: 'Strong isolation', exact: true }).check()
  await enDialog.getByText('No executor currently provides OS-level strong isolation, so tasks marked Strong isolation cannot start. Clear the mark to run as an ordinary task.', { exact: true }).waitFor()
})

test('Regular tasks show the inherited summary by default, expanding reuses the source table, typing does not trigger a preview, and switching scope leaves no remnants', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  // Long Chinese fixture names verify narrow-screen wrapping; fixture values remain persisted user content.
  const project = await app.api<Project>('/config/projects', 'POST', { name: '退款项目名称很长用于检查窄屏布局', directory: h.project, description: '订单退款业务背景',
    agentGuide: { text: '项目长期规范', mode: 'with-elements', share: 'shared' } })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '十二月退款迭代名称也很长', description: '本期退款期限调整',
    agentGuide: { text: '迭代本期规则', mode: 'guide-first', share: 'shared' } })
  const projectResource = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '退款规范', category: '需求', kind: 'text',
    value: '退款期限为 7 天', prompt: '项目规则', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  await app.api('/config/resources', 'POST', { projectId: project.id, iterationId: iteration.id, name: '退款规范', category: '需求', kind: 'text',
    value: '退款期限为 14 天', prompt: '迭代规则', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  const template = await app.api<Template>('/config/templates', 'POST', { name: '只看项目规则', description: '',
    stages: [{ name: '整理', kind: 'agent', prompt: '', engineId: 'cursor-default', mode: '', resourceIds: [projectResource.id], allResources: false, advance: 'auto', testCommand: null, analyzeTest: false }] })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('/api/runs/context-preview') || request.url().includes('/api/runs/') && request.url().includes('/context/')) requests.push(request.url()) })
  await page.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const summary = dialog.locator('.task-context-summary')
  const summaryText = async () => (await summary.locator(':scope > summary').innerText()).replace(/\s+/g, ' ').trim()
  await summary.waitFor()
  assert.match(await summaryText(), /退款项目名称很长用于检查窄屏布局/)
  assert.match(await summaryText(), /十二月退款迭代名称也很长/)
  assert.match(await summaryText(), /继承项目背景/)
  assert.match(await summaryText(), /项目要素 1 项/)
  assert.match(await summaryText(), /迭代要素 1 项/)
  assert.match(await summaryText(), /资料指引 2 条/)
  assert.match(await summaryText(), /2 项需核对/)

  await dialog.getByLabel('任务目标', { exact: true }).fill('修复退款截止日判断')
  await page.waitForTimeout(300)
  assert.equal(requests.length, 0, 'Typing a goal should not trigger preview or content reads')
  await summary.locator(':scope > summary').click()
  const body = summary.locator('.task-context-summary-body')
  await body.locator('.scope-issue-list').waitFor()
  assert.match(await body.locator('.scope-issue-list').innerText(), /退款规范/)
  assert.equal(await body.locator('.scope-table tbody.scope-group').count(), 2)
  await body.locator('details.optional-fields > summary').click()
  await body.getByRole('button', { name: '预览本阶段', exact: true }).click()
  await page.waitForResponse(response => response.url().includes('/api/runs/context-preview') && response.ok())
  assert.equal(requests.filter(url => url.includes('/api/runs/context-preview')).length, 1)

  const scopeSelect = dialog.getByLabel('任务归属', { exact: true })
  await chooseSelectOption(scopeSelect, '')
  await dialog.locator('.task-context-summary > summary').waitFor()
  const projectOnly = await summaryText()
  assert.match(projectOnly, /项目要素 1 项/)
  assert.doesNotMatch(projectOnly, /十二月退款迭代名称也很长|迭代要素|2 项需核对/)
  await chooseSelectOption(scopeSelect, iteration.id)
  assert.match(await summaryText(), /迭代要素 1 项/)
  assert.match(await summaryText(), /2 项需核对/)

  await dialog.getByText('执行设置（可选）', { exact: true }).click()
  await chooseSelectOption(dialog.getByLabel('流水线模板', { exact: true }), template.id)
  if (!(await summary.evaluate(node => (node as HTMLDetailsElement).open))) await summary.locator(':scope > summary').click()
  await body.getByText('退款规范', { exact: true }).first().waitFor()
  assert.match(await body.innerText(), /已选用/)
  await chooseSelectOption(dialog.getByLabel('流水线模板', { exact: true }), '')
  assert.doesNotMatch(await body.innerText(), /已选用/)
  assert.equal(await body.locator('.scope-table').count(), 1)

  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.ok(await summary.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.equal(await dialog.getByRole('button', { name: '开始任务', exact: true }).isVisible(), true)
  assert.equal(requests.filter(url => url.includes('/context/')).length, 0)
})

test('Returning from a task resource issue opens the original resource editor, cancel leaves the draft unchanged, and save refreshes scope and restores focus', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '来源编辑项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '当前迭代' })
  const original = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '退款规范', category: '需求', kind: 'text',
    value: '退款期限为 7 天', prompt: '项目规则', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  await app.api('/config/resources', 'POST', { projectId: project.id, iterationId: iteration.id, name: '退款规范', category: '需求', kind: 'text',
    value: '退款期限为 14 天', prompt: '迭代规则', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  const empty = await app.api<Project>('/config/projects', 'POST', { name: '空项目', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  let runPosts = 0
  const latestResource = async (id: string) => (await app.api<Catalog>('/catalog')).resources.find(item => item.id === id)!
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/runs') runPosts += 1 })
  await page.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${iteration.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await dialog.getByLabel('任务目标', { exact: true }).fill('修复退款截止日判断')
  const summary = dialog.locator('.task-context-summary')
  await summary.locator(':scope > summary').click()
  const sourceButton = summary.locator('.scope-resource-actions .scope-issue-action').first()
  await sourceButton.click()
  const editor = page.getByRole('dialog', { name: '编辑要素', exact: true })
  await editor.waitFor()
  assert.equal(await dialog.isVisible(), true)
  assert.equal(await dialog.getByLabel('任务目标', { exact: true }).innerText(), '修复退款截止日判断')
  await editor.getByLabel('文本', { exact: true }).fill('已取消的新内容')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await editor.waitFor({ state: 'hidden' })
  assert.equal((await latestResource(original.id)).value, '退款期限为 7 天')
  assert.equal(await dialog.getByLabel('任务目标', { exact: true }).innerText(), '修复退款截止日判断')

  await sourceButton.click()
  await editor.waitFor()
  await editor.getByLabel('文本', { exact: true }).fill('退款期限为 14 天')
  await editor.getByRole('button', { name: '保存配置', exact: true }).click()
  await editor.waitFor({ state: 'hidden' })
  assert.equal((await latestResource(original.id)).value, '退款期限为 14 天')
  assert.match((await summary.locator(':scope > summary').innerText()), /项目要素 1 项/)
  assert.equal(await dialog.getByLabel('任务目标', { exact: true }).innerText(), '修复退款截止日判断')
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.task-context-summary')))
  assert.equal(runPosts, 0)

  await page.route(`**/api/config/resources/${original.id}`, async route => {
    if (route.request().method() === 'PUT') await route.fulfill({ status: 500, json: { error: '模拟保存失败' } })
    else await route.continue()
  }, { times: 1 })
  await summary.locator('.scope-resource-actions button').first().click()
  await editor.waitFor()
  await editor.getByLabel('文本', { exact: true }).fill('失败时保留的修改')
  await editor.getByRole('button', { name: '保存配置', exact: true }).click()
  await editor.getByText('模拟保存失败', { exact: true }).waitFor()
  assert.equal(await dialog.isVisible(), true)
  assert.equal(await editor.getByLabel('文本', { exact: true }).inputValue(), '失败时保留的修改')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await dialog.getByLabel('任务目标', { exact: true }).innerText(), '修复退款截止日判断')
  assert.equal((await latestResource(original.id)).value, '退款期限为 14 天')

  await page.goto(`${app.baseUrl}/#/projects/${empty.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const emptyDialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await emptyDialog.getByLabel('任务目标', { exact: true }).fill('只读检查空项目')
  await emptyDialog.locator('.task-context-summary > summary').click()
  await emptyDialog.getByRole('button', { name: '添加项目要素', exact: true }).click()
  const addEditor = page.getByRole('dialog', { name: '添加要素', exact: true })
  await addEditor.getByLabel('要素名称', { exact: true }).fill('新增背景')
  await addEditor.getByLabel('文本', { exact: true }).fill('新补充的资料正文')
  await addEditor.getByRole('button', { name: '保存配置', exact: true }).click()
  await addEditor.waitFor({ state: 'hidden' })
  await emptyDialog.locator('.scope-table').getByText('新增背景', { exact: true }).waitFor()
  assert.match(await emptyDialog.locator('.task-context-summary > summary').innerText(), /项目要素 1 项/)
  assert.equal(await emptyDialog.getByLabel('任务目标', { exact: true }).innerText(), '只读检查空项目')
  assert.equal(runPosts, 0)
})

test('Pending task edit dialog surfaces resource changes since save and stops refreshing on cancel or close', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '保存对比项目', directory: h.project, description: '初始背景' })
  const resource = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '退款规范', category: '需求', kind: 'text',
    value: '退款期限为 7 天', prompt: '项目规则', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  const created = await app.api<{ id: string }>('/runs', 'POST', { requestId: crypto.randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: '核对退款期限', brief: '', start: false })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('/context-difference')) requests.push(request.url()) })
  await page.goto(`${app.baseUrl}/#/runs/${created.id}`)
  await page.getByRole('button', { name: '编辑任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑任务', exact: true })
  const summary = dialog.locator('.task-context-summary')
  await summary.waitFor()
  assert.match(await summary.locator(':scope > summary').innerText(), /开始时使用最新资料/)
  assert.doesNotMatch(await summary.locator(':scope > summary').innerText(), /保存后资料有变化/)

  await app.api(`/config/resources/${resource.id}`, 'PUT', { ...resource, value: '退款期限为 14 天' })
  await app.api(`/config/projects/${project.id}`, 'PUT', { ...project, description: '更新后的背景' })
  await summary.locator(':scope > summary').filter({ hasText: /保存后资料有变化/ }).waitFor()
  assert.match(await summary.locator(':scope > summary').innerText(), /保存后资料有变化 2 项/)
  if (!(await summary.evaluate(node => (node as HTMLDetailsElement).open))) await summary.locator(':scope > summary').click()
  const changes = summary.locator('.task-context-summary-body > details.event-item').filter({ hasText: '保存后资料有变化' })
  await changes.waitFor()
  await changes.locator('> summary').click()
  const resourceChange = changes.locator('details.resource-detail').filter({ hasText: '退款期限为 14 天' })
  await resourceChange.waitFor()
  await resourceChange.locator('> summary').click()
  assert.match(await resourceChange.innerText(), /项目要素 · 退款规范/)
  assert.match(await resourceChange.innerText(), /保存时/)
  assert.match(await resourceChange.innerText(), /退款期限为 14 天/)
  const projectChange = changes.locator('details.resource-detail').filter({ hasText: '项目背景与配置' })
  await projectChange.locator('> summary').click()
  assert.match(await projectChange.innerText(), /更新后的背景/)
  const before = requests.length
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForTimeout(5600)
  assert.equal(requests.length, before, 'Closing the dialog should stop difference requests')
  const run = await app.api<{ resources: Resource[] }>(`/runs/${created.id}`)
  assert.equal(run.resources.find(item => item.id === resource.id)?.value, '退款期限为 7 天')
})

test('Out-of-order resource difference responses keep the latest scope result without stale overwrite', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '乱序比较项目', directory: h.project, description: '旧背景' })
  await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '退款规范', category: '需求', kind: 'text',
    value: '旧规则', prompt: '', fetch: false, accountId: '', factStatus: 'confirmed' })
  const template = await app.api<Template>('/config/templates', 'POST', { name: '乱序新作用域', description: '',
    stages: [{ name: '核对', kind: 'agent', prompt: '', engineId: 'cursor-default', mode: '', resourceIds: [], allResources: true, advance: 'auto', testCommand: null, analyzeTest: false }] })
  const created = await app.api<{ id: string }>('/runs', 'POST', { requestId: crypto.randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: '核对资料', brief: '', start: false })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  const initialDiff = page.waitForResponse(response => response.url().includes('/context-difference'))
  await page.goto(`${app.baseUrl}/#/runs/${created.id}`)
  await initialDiff
  let holdCalls = 0
  let releaseFirst: (() => void) | undefined
  let firstDone: (() => void) | undefined
  const firstFinished = new Promise<void>(resolve => { firstDone = resolve })
  await page.route('**/api/runs/' + created.id + '/context-difference', async route => {
    holdCalls += 1
    if (holdCalls === 1) {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      await route.fulfill({ json: { changes: [{ id: 'resource:old', label: '旧结果', kind: 'updated', after: '1 项' }] } }).catch(() => {})
      firstDone?.()
      return
    }
    await route.fulfill({ json: { changes: Array.from({ length: 2 }, (_, index) => ({ id: 'resource:new:' + index, label: '新结果 ' + (index + 1), kind: 'updated', after: String(index + 1) })) } })
  })
  await page.getByRole('button', { name: '编辑任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑任务', exact: true })
  const summary = dialog.locator('.task-context-summary')
  await summary.waitFor()
  await dialog.getByText('执行设置（可选）', { exact: true }).click()
  await chooseSelectOption(dialog.getByLabel('流水线模板', { exact: true }), template.id)
  await summary.locator(':scope > summary').filter({ hasText: /保存后资料有变化 2 项/ }).waitFor({ timeout: 9_000 })
  releaseFirst?.()
  await firstFinished
  await page.waitForTimeout(200)
  assert.match(await summary.locator(':scope > summary').innerText(), /保存后资料有变化 2 项/)
  assert.equal(holdCalls >= 2, true)
})

test('A slow resource difference request is not canceled by a fixed interval and its result displays normally', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '慢请求项目', directory: h.project, description: '旧背景' })
  const created = await app.api<{ id: string }>('/runs', 'POST', { requestId: crypto.randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: '核对慢请求', brief: '', start: false })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15_000)
  const initialDiff = page.waitForResponse(response => response.url().includes('/context-difference'))
  await page.goto(`${app.baseUrl}/#/runs/${created.id}`)
  await initialDiff
  await page.route('**/api/runs/' + created.id + '/context-difference', async route => {
    await new Promise(resolve => setTimeout(resolve, 5_800))
    await route.fulfill({ json: { changes: [{ id: 'resource:slow', label: '慢结果', kind: 'updated', after: '1' }] } }).catch(() => {})
  })
  await page.getByRole('button', { name: '编辑任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑任务', exact: true })
  const summary = dialog.locator('.task-context-summary')
  await summary.locator(':scope > summary').filter({ hasText: /保存后资料有变化 1 项/ }).waitFor({ timeout: 10_000 })
})

test('Resource difference requests retry serially and recover after failure, and stop requesting when the dialog closes', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '失败恢复项目', directory: h.project })
  const created = await app.api<{ id: string }>('/runs', 'POST', { requestId: crypto.randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: '核对失败恢复', brief: '', start: false })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15_000)
  const initialDiff = page.waitForResponse(response => response.url().includes('/context-difference'))
  await page.goto(`${app.baseUrl}/#/runs/${created.id}`)
  await initialDiff
  let calls = 0
  await page.route('**/api/runs/' + created.id + '/context-difference', async route => {
    calls += 1
    if (calls === 1) return route.fulfill({ status: 503, json: { error: '模拟资料比较失败' } })
    return route.fulfill({ json: { changes: [{ id: 'resource:recovered', label: '恢复结果', kind: 'updated', after: '2' }] } })
  })
  await page.getByRole('button', { name: '编辑任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '编辑任务', exact: true })
  const summary = dialog.locator('.task-context-summary')
  await summary.locator(':scope > summary').click()
  await summary.getByText('模拟资料比较失败', { exact: true }).waitFor()
  await summary.locator(':scope > summary').filter({ hasText: /保存后资料有变化 1 项/ }).waitFor({ timeout: 9_000 })
  const before = calls
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForTimeout(1200)
  assert.equal(calls, before)
})
