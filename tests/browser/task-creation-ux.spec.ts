import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { writeFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Account, Project, Resource, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun, chooseSelectOption } from '../support.ts'

function assertStable(before: { x: number; y: number; width: number; height: number } | null, after: { x: number; y: number; width: number; height: number } | null) {
  assert.ok(before && after)
  for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(before[key] - after[key]) <= 1, `${key} moved ${before[key]} -> ${after[key]}`)
}

// Runs under zh-CN: localized selectors and expected Chinese product copy stay unchanged to cover Chinese UI behavior; Chinese fixture values remain persisted user content.
test('K22 launch check distinguishes blockers from warnings, warnings do not prevent starting, and loading failure or clearing preserves layout and input', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  await writeFile(join(h.project, 'missing-guide.md'), '项目长期指引')
  const project = await app.api<Project>('/config/projects', 'POST', {
    name: '创建体验项目', directory: h.project, description: '订单退款背景',
    agentGuide: { path: 'missing-guide.md', mode: 'with-elements', share: 'shared' },
  })
  await unlink(join(h.project, 'missing-guide.md'))
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '退款规范', category: '需求', kind: 'text', value: '退款期限为 7 天', prompt: '', fetch: false, accountId: '',
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  let releaseFirst = () => {}
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
  let sawFirst = () => {}
  const firstSeen = new Promise<void>(resolve => { sawFirst = resolve })
  let checkCalls = 0
  await page.route('**/api/runs/launch-check', async route => {
    checkCalls += 1
    if (checkCalls === 1) {
      sawFirst()
      await firstGate
      await route.fulfill({ status: 503, json: { error: '模拟检查失败' } })
      return
    }
    await route.continue()
  })

  await page.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const summary = dialog.locator('.task-context-summary')
  assert.match((await summary.locator(':scope > summary').innerText()).replace(/\s+/g, ' '), /创建体验项目.*项目要素 1 项/)
  const goal = dialog.getByLabel('任务目标', { exact: true })
  await goal.fill('修复退款期限判断')

  const diagnostics = dialog.locator('.composer-diagnostics')
  const check = diagnostics.locator(':scope > details.optional-fields--quiet')
  await check.locator(':scope > summary').click()
  const checkSummary = check.locator(':scope > summary')
  const checkSummaryBefore = await checkSummary.boundingBox()
  const start = dialog.getByRole('button', { name: '开始任务', exact: true })
  const startBefore = await start.boundingBox()
  const dialogBefore = await dialog.boundingBox()
  await check.getByRole('button', { name: '检查本次配置', exact: true }).click()
  const checking = check.getByRole('button', { name: '检查中…', exact: true })
  await checking.waitFor()
  assert.equal(await checking.isDisabled(), true)
  assert.match(await checkSummary.innerText(), /正在检查/)
  assertStable(checkSummaryBefore, await checkSummary.boundingBox())
  assertStable(startBefore, await start.boundingBox())
  assertStable(dialogBefore, await dialog.boundingBox())
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  await firstSeen
  releaseFirst()
  await check.getByText('模拟检查失败', { exact: true }).waitFor()
  assert.match(await checkSummary.innerText(), /检查失败/)
  assert.equal(await check.evaluate(node => (node as HTMLDetailsElement).open), true)
  assert.equal(await start.isDisabled(), false)
  const afterFailure = await checkSummary.boundingBox()
  const dialogAfterFailure = await dialog.boundingBox()
  assert.ok(checkSummaryBefore && dialogBefore && afterFailure && dialogAfterFailure)
  assert.ok(Math.abs((checkSummaryBefore.y - dialogBefore.y) - (afterFailure.y - dialogAfterFailure.y)) <= 1)
  assert.equal(await start.isVisible(), true)

  const checked = page.waitForResponse(response => response.url().includes('/api/runs/launch-check') && response.status() === 200)
  await check.getByRole('button', { name: '重新检查', exact: true }).click()
  await checked
  const warnings = check.locator('.launch-check-warnings')
  await warnings.waitFor()
  assert.equal(await warnings.getAttribute('role'), 'status')
  await warnings.getByText(/项目 Agent 指引的文件当前不可读取/).waitFor()
  assert.equal(await check.locator('.error-line').count(), 0)
  assert.match(await checkSummary.innerText(), /1 项提示/)
  assert.doesNotMatch(await checkSummary.innerText(), /项阻止启动/)
  assert.equal(await check.getByText('配置检查通过，可以直接开始任务。').count(), 0)
  assert.equal(await start.isDisabled(), false)

  await page.setViewportSize({ width: 390, height: 700 })
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.ok(await check.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.ok(await warnings.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.equal(await start.isVisible(), true)

  await goal.fill('核对退款期限的边界')
  assert.match(await goal.innerText(), /核对退款期限的边界/)
  assert.equal(await check.locator('.launch-check-warnings').count(), 0)
  assert.doesNotMatch(await checkSummary.innerText(), /项提示|检查失败|正在检查/)
  assert.equal(await check.evaluate(node => (node as HTMLDetailsElement).open), true)
  assert.equal(await check.getByRole('button', { name: '检查本次配置', exact: true }).isVisible(), true)
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))

  const startedResponse = page.waitForResponse(response => response.url().endsWith('/api/runs') && response.request().method() === 'POST' && response.status() === 201)
  await start.click()
  const run = await (await startedResponse).json() as Run
  await page.waitForURL(/#\/runs\/[0-9a-f-]+/)
  assert.equal((await waitForRun(app.api, run.id, 'succeeded')).status, 'succeeded')
  assert.deepEqual(errors, [])
})

test('K22 preview loading, refresh failure, recovery, and clearing do not overwrite manual entries or explicit selections', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', {
    name: '预览体验项目', directory: h.project,
    agentGuide: { text: '项目长期规范', mode: 'guide-first', share: 'shared' },
  })
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '退款规范', category: '需求', kind: 'text', value: '退款期限为 7 天', prompt: '', fetch: false, accountId: '',
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  let releaseFirst = () => {}
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
  let sawFirst = () => {}
  const firstSeen = new Promise<void>(resolve => { sawFirst = resolve })
  let previewCalls = 0
  await page.route('**/api/runs/context-preview', async route => {
    previewCalls += 1
    if (previewCalls === 1) {
      sawFirst()
      await firstGate
      await route.continue()
      return
    }
    if (previewCalls === 2) return route.fulfill({ status: 503, json: { error: '模拟预览失败' } })
    await route.continue()
  })

  await page.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const goal = dialog.getByLabel('任务目标', { exact: true })
  await goal.fill('预览退款场景')
  await dialog.getByLabel('任务名称（可选）', { exact: true }).fill('手动保留标题')
  const additional = dialog.locator('details.optional-fields').filter({ hasText: '补充本次任务信息' })
  await additional.locator('summary').click()
  await additional.getByLabel('预期输出', { exact: true }).fill('保留手动补充')

  const summary = dialog.locator('.task-context-summary')
  await summary.locator(':scope > summary').click()
  const body = summary.locator('.task-context-summary-body')
  const scopeRow = body.locator('.scope-table tbody.scope-group tr').filter({ hasText: '退款规范' })
  await scopeRow.getByText('按需读取', { exact: true }).waitFor()
  const include = scopeRow.getByRole('checkbox', { name: /本任务追加此要素/ })
  await include.check()
  await scopeRow.getByText('已选用', { exact: true }).waitFor()
  const preview = body.locator('details.optional-fields--quiet').filter({ hasText: '执行前资料预览' })
  await preview.locator(':scope > summary').click()
  const start = dialog.getByRole('button', { name: '开始任务', exact: true })
  const startBefore = await start.boundingBox()

  await preview.getByRole('button', { name: '预览本阶段', exact: true }).click()
  const loading = preview.getByRole('button', { name: '正在预览…', exact: true })
  await loading.waitFor()
  assert.equal(await loading.isDisabled(), true)
  assertStable(startBefore, await start.boundingBox())
  assert.match(await goal.innerText(), /预览退款场景/)
  assert.equal(await dialog.getByLabel('任务名称（可选）', { exact: true }).inputValue(), '手动保留标题')
  assert.equal(await additional.getByLabel('预期输出', { exact: true }).inputValue(), '保留手动补充')
  assert.equal(await include.isChecked(), true)

  const firstResponse = page.waitForResponse(response => response.url().includes('/api/runs/context-preview') && response.status() === 200)
  await firstSeen
  releaseFirst()
  await firstResponse
  await preview.getByText(/本机 Agent · Cursor/).waitFor()
  assert.equal(await include.isChecked(), true)

  // Filter the already loaded Chinese preview without another read.
  const handling = preview.getByLabel('预计处理方式')
  await chooseSelectOption(handling, { index: 1 })
  assert.equal(previewCalls, 1)
  await chooseSelectOption(handling, '')
  const failedResponse = page.waitForResponse(response => response.url().includes('/api/runs/context-preview') && response.status() === 503)
  await preview.getByRole('button', { name: '重新预览', exact: true }).click()
  await failedResponse
  await preview.getByText('模拟预览失败', { exact: true }).waitFor()
  assert.equal(await preview.getByText(/本机 Agent · Cursor/).count(), 1)
  assert.match(await goal.innerText(), /预览退款场景/)
  assert.equal(await dialog.getByLabel('任务名称（可选）', { exact: true }).inputValue(), '手动保留标题')
  assert.equal(await include.isChecked(), true)

  const recoveredResponse = page.waitForResponse(response => response.url().includes('/api/runs/context-preview') && response.status() === 200)
  await preview.getByRole('button', { name: '重新预览', exact: true }).click()
  await recoveredResponse
  await preview.getByText(/本机 Agent · Cursor/).waitFor()
  assert.equal(await preview.getByText('模拟预览失败', { exact: true }).count(), 0)

  await page.setViewportSize({ width: 390, height: 700 })
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.ok(await preview.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.equal(await include.isChecked(), true)
  assert.equal(await dialog.getByLabel('任务名称（可选）', { exact: true }).inputValue(), '手动保留标题')

  await goal.fill('切换预览目标')
  assert.equal(await preview.getByText(/本机 Agent · Cursor/).count(), 0)
  assert.equal(await preview.locator('.error-line').count(), 0)
  assert.equal(await preview.evaluate(node => (node as HTMLDetailsElement).open), true)
  assert.equal(await preview.getByRole('button', { name: '预览本阶段', exact: true }).isVisible(), true)
  assert.match(await goal.innerText(), /切换预览目标/)
  assert.equal(await dialog.getByLabel('任务名称（可选）', { exact: true }).inputValue(), '手动保留标题')
  assert.equal(await additional.getByLabel('预期输出', { exact: true }).inputValue(), '保留手动补充')
  assert.equal(await include.isChecked(), true)

  await goal.fill('')
  assert.equal(await preview.getByRole('button', { name: '预览本阶段', exact: true }).isDisabled(), true)
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.deepEqual(errors, [])
})

test('K22 authenticated online resources stay on-demand and do not prefetch or trigger extra authorization requests', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const sourceHits: string[] = []
  const source = createServer((request, response) => {
    sourceHits.push(request.url ?? '')
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('敏感资料正文')
  })
  source.listen(0, '127.0.0.1')
  await once(source, 'listening')
  t.after(() => source.close())
  const address = source.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const account = await app.api<Account>('/config/accounts', 'POST', {
    name: '内部工单账户', origin, type: 'bearer', credentialSource: 'environment', secretEnv: 'K22_TEST_TOKEN',
    username: '', header: '', usage: '',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '按需资料项目', directory: h.project, description: '项目背景' })
  const resource = await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '内部工单', category: '参考', kind: 'url', value: `${origin}/secret`,
    prompt: '需登录查看工单', fetch: true, accountId: account.id,
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const paths: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/')) paths.push(url.pathname)
  })
  const relevantRequests = (from: number) => paths.slice(from).filter(path =>
    /^\/api\/(runs\/|accounts$|config\/accounts|config\/resources\/)/.test(path))

  await page.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const baseline = paths.length
  const goal = dialog.getByLabel('任务目标', { exact: true })
  await goal.fill('核对内部工单')
  const summary = dialog.locator('.task-context-summary')
  await summary.locator(':scope > summary').click()
  const body = summary.locator('.task-context-summary-body')
  const row = body.locator('.scope-table tbody.scope-group tr').filter({ hasText: '内部工单' })
  await row.getByText('按需读取', { exact: true }).waitFor()
  assert.equal(await row.getByRole('checkbox').count(), 0)
  await page.waitForTimeout(200)
  assert.deepEqual(relevantRequests(baseline), [])

  const preview = body.locator('details.optional-fields--quiet').filter({ hasText: '执行前资料预览' })
  await preview.locator(':scope > summary').click()
  const previewed = page.waitForResponse(response => response.url().includes('/api/runs/context-preview') && response.status() === 200)
  await preview.getByRole('button', { name: '预览本阶段', exact: true }).click()
  await previewed
  await preview.getByText(/本机 Agent · Cursor/).waitFor()
  assert.equal(sourceHits.length, 0)

  const diagnostics = dialog.locator('.composer-diagnostics')
  const check = diagnostics.locator(':scope > details.optional-fields--quiet')
  await check.locator(':scope > summary').click()
  const checked = page.waitForResponse(response => response.url().includes('/api/runs/launch-check') && response.status() === 200)
  await check.getByRole('button', { name: '检查本次配置', exact: true }).click()
  await checked
  await check.getByText('配置检查通过，可以直接开始任务。').waitFor()
  assert.equal(await check.locator('.error-line').count(), 0)
  assert.equal(await check.locator('.launch-check-warnings').count(), 0)
  assert.equal(sourceHits.length, 0)
  assert.deepEqual(relevantRequests(baseline).sort(), ['/api/runs/context-preview', '/api/runs/launch-check'])

  const startedResponse = page.waitForResponse(response => response.url().endsWith('/api/runs') && response.request().method() === 'POST' && response.status() === 201)
  await dialog.getByRole('button', { name: '开始任务', exact: true }).click()
  const run = await (await startedResponse).json() as Run
  const finished = await waitForRun(app.api, run.id, 'succeeded')
  const submitted = finished.attempts[0]?.[0]?.promptContext?.submitted.items.find(item => item.id === 'resource:' + resource.id)
  assert.equal(submitted?.status, 'on-demand')
  assert.equal(sourceHits.length, 0)
  assert.equal(relevantRequests(baseline).some(path => path.startsWith('/api/accounts') || path === '/api/config/accounts'), false)
  assert.deepEqual(errors, [])
})
