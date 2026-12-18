import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

test('记忆卡片弱化操作与零值反馈、区分类型并分隔知识建议', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '记忆项目', directory: h.project })
  await app.api('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'practice', text: '保留现有组件约定并验证加载状态',
  })
  await app.api('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'decision', text: '支付流程沿用旧版接口并记录原因',
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('heading', { name: '记忆与学习', exact: true }).waitFor()

  const card = page.locator('.experience-card').filter({ hasText: '保留现有组件约定' })
  await card.waitFor()
  const kind = card.locator('.chip.experience-kind')
  assert.equal(await kind.textContent(), '执行经验')
  assert.ok((await kind.getAttribute('class'))?.includes('info'))
  const color = (locator: ReturnType<typeof page.locator>) => locator.evaluate(el => getComputedStyle(el).backgroundColor)
  const neutralColor = await color(card.locator('.experience-card-tags .chip').first())
  const practiceColor = await color(kind)
  assert.notEqual(practiceColor, neutralColor)
  const decisionColor = await color(page.locator('.experience-card').filter({ hasText: '支付流程沿用旧版接口' }).locator('.chip.experience-kind'))
  assert.notEqual(decisionColor, practiceColor)

  const feedback = card.locator('.experience-card-feedback')
  assert.equal(await feedback.getAttribute('data-empty'), 'true')
  assert.ok(Number(await feedback.evaluate(el => getComputedStyle(el).opacity)) < 0.65)
  const edit = card.getByRole('button', { name: '编辑记忆', exact: true })
  const disable = card.getByRole('button', { name: '停用记忆', exact: true })
  assert.ok((await disable.getAttribute('class'))?.includes('warn-icon'))
  assert.ok(Number(await edit.evaluate(el => getComputedStyle(el).opacity)) < 0.65)
  await card.hover()
  await edit.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(Number(await edit.evaluate(el => getComputedStyle(el).opacity)), 1)

  const review = page.locator('.knowledge-review')
  const spacing = await review.evaluate(el => ({
    before: el.getBoundingClientRect().top - el.previousElementSibling!.getBoundingClientRect().bottom,
    after: el.nextElementSibling!.getBoundingClientRect().top - el.getBoundingClientRect().bottom,
    border: Number.parseFloat(getComputedStyle(el).borderTopWidth),
  }))
  assert.ok(spacing.before >= 12)
  assert.ok(spacing.after >= 12)
  assert.ok(spacing.border > 0)

  const configure = page.getByRole('button', { name: '配置自动总结', exact: true })
  const run = page.getByRole('button', { name: '执行', exact: true })
  assert.ok(!(await configure.getAttribute('class'))?.includes('plain'))
  assert.equal(await run.isDisabled(), true)
  const current = await app.api<{ settings: Record<string, unknown> }>('/experiences/settings')
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  await app.api('/experiences/settings', 'PUT', {
    ...current.settings, enabled: true, executorId: 'cursor-default', projects: [{ projectId: project.id, allowApi: true }],
  })
  await page.reload()
  await page.getByRole('heading', { name: '记忆与学习', exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('.panel .action-row .button.plain')?.textContent?.includes('配置自动总结'))
  assert.ok((await configure.getAttribute('class'))?.includes('plain'))
  assert.equal(await run.isDisabled(), false)
  assert.deepEqual(errors, [])
})
