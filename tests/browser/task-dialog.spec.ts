import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

test('新建任务弹窗区分配置与诊断折叠条，并统计已填写内容', { timeout: 30_000 }, async t => {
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
  assert.equal(await diagnostics.locator(':scope > details.optional-fields--quiet').count(), 2)
  assert.ok(await diagnostics.evaluate(node => parseFloat(getComputedStyle(node).borderTopWidth) > 0))
  assert.equal(await diagnostics.getByText('执行前资料预览', { exact: true }).count(), 1)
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
