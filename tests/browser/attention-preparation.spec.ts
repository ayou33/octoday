import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

// Chinese selectors and goals exercise localized navigation and constraint extraction.
test('pending sequence skips resolved checks and retains the scope and scroll offset', { timeout: 50000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Navigation', directory: h.project })
  const reviewItems = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), text: 'Check row ' + i }))
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check navigation', reviewItems,
  })
  let latest = await waitForRun(app.api, run.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 650 } })
  page.setDefaultTimeout(7000)
  const url = app.baseUrl + '/#/runs?attention=1&projectId=' + project.id + '&kind=review'
  await page.goto(url)
  const links = page.locator('.task-attention-list a')
  await links.first().waitFor()
  assert.equal(await links.count(), 12)
  assert.equal(await page.locator('.task-attention-body strong').count(), 1)
  assert.match(await page.locator('.attention-heading').innerText(), /待确认交付.*12/)
  await page.setViewportSize({ width: 390, height: 650 })
  const scroll = () => page.locator('.workspace-scroll').evaluate(el => el.scrollTop)
  await links.nth(6).evaluate(el => el.scrollIntoView({ block: 'center' }))
  const top = await scroll()
  assert.ok(top > 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await links.nth(6).click()
  const navigation = page.locator('.attention-return')
  await navigation.getByText('第 7 / 12 项').waitFor()
  const next = navigation.getByText('下一项')
  const position = await next.evaluate(el => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetTop])
  for (const index of [7, 6]) {
    latest = await app.api<Run>('/runs/' + run.id + '/review/' + reviewItems[index].id, 'POST', {
      revision: latest.revision, status: 'passed',
    })
  }
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await navigation.getByText(/剩余 10 项/).waitFor()
  assert.ok(page.url().includes(reviewItems[6].id))
  assert.deepEqual(await next.evaluate(el => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetTop]), position)
  await next.click()
  await page.locator('[data-review-item="' + reviewItems[8].id + '"]:focus').waitFor()
  await navigation.getByText('返回待处理').click()
  await page.waitForURL(url)
  await links.first().waitFor()
  assert.equal(await links.count(), 10)
  assert.ok(Math.abs(await scroll() - top) < 2)
})

test('task preparation stays advisory and adopts only selected source text', async t => {
  const { app, browser, h } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Preparation', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 850 } })
  page.setDefaultTimeout(7000)
  await page.goto(app.baseUrl + '/#/projects/' + project.id)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const goal = dialog.getByLabel('任务目标', { exact: true })
  const text = '只分析首页，保留 App 逻辑，不影响登录流程，完成后运行测试'
  await goal.fill(text)
  await dialog.locator('.composer-diagnostics summary').first().click()
  await dialog.getByText(/当前未开启只读模式/).waitFor()
  await dialog.getByText(/未配置自动测试阶段/).waitFor()
  await dialog.getByText(/可将目标中明确的保护要求/).locator('..').getByRole('button').click()
  const list = dialog.locator('.task-checklist')
  await list.locator('.event-item summary').click()
  await list.getByRole('checkbox', { name: '保留 App 逻辑' }).check()
  await list.getByRole('checkbox', { name: '不影响登录流程' }).check()
  await list.getByRole('button', { name: '添加选中项（2）' }).click()
  assert.deepEqual(await list.locator('.task-review-input input').evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).value)),
    ['保留 App 逻辑', '不影响登录流程'])
  assert.equal(await goal.innerText(), text)
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
})
