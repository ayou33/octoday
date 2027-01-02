import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Iteration, Project, Resource } from '../../shared/contracts.ts'
import { browserHarness, selectedOptionValue } from '../support.ts'

test('memory cards de-emphasize actions and zero-count feedback, distinguish types, and separate knowledge suggestions', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '记忆项目', directory: h.project })
  await app.api('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'practice', text: '保留现有组件约定并验证加载状态',
  })
  await app.api('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'decision', text: '支付流程沿用旧版接口并记录原因',
  })
  // Runs in zh-CN: UI selectors and expected product copy below stay Chinese to cover localized behavior.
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

test('a pending fact is located from its receipt and converted to a pending-confirmation resource, showing the original source and next step', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '事实转化项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '退款迭代' })
  const existing = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '退款期限', category: '需求', kind: 'text',
    value: '退款期限为 7 天', prompt: '项目现行规则', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  const remembered = await app.api<{ status: string; entry: { id: string } }>('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'fact', text: '退款以支付成功时间起算',
  })
  assert.equal(remembered.status, 'pending')
  // Runs in zh-CN: UI selectors and expected product copy below stay Chinese to cover localized behavior.
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/experiences/${project.id}?status=pending&item=${remembered.entry.id}`)
  const card = page.locator(`[data-experience-id="${remembered.entry.id}"]`)
  await card.waitFor()
  assert.ok((await card.getAttribute('class'))?.includes('is-focused'))
  await card.getByRole('button', { name: '转为待确认要素', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '转为待确认要素', exact: true })
  await dialog.getByText(/将创建到：项目「事实转化项目」/).waitFor()
  assert.match(await dialog.innerText(), /创建后状态为待确认/)
  const source = dialog.locator('.memory-fact-sources li').filter({ hasText: '退款期限' })
  assert.match(await source.getByRole('link', { name: '回源维护' }).getAttribute('href') ?? '', new RegExp(`#/projects/${project.id}\\?section=elements&resource=${existing.id}$`))
  await dialog.getByLabel('要素名称').fill('退款起算规则')
  await dialog.getByLabel('事实标识（可选）').fill('refund.start')
  await dialog.getByRole('button', { name: '创建待确认要素', exact: true }).click()
  await dialog.getByText('已创建待确认要素', { exact: true }).waitFor()
  const openLink = dialog.getByRole('link', { name: '打开待确认要素' })
  const href = await openLink.getAttribute('href')
  assert.match(href ?? '', new RegExp(`#/projects/${project.id}\\?section=elements&resource=`))
  const resourceId = new RegExp('resource=([^&]+)').exec(href ?? '')?.[1]!
  const memory = (await app.api<Array<{ id: string; status: string; factResourceId?: string }>>(`/project-experiences/${project.id}`))[0]
  assert.equal(memory.status, 'dismissed')
  assert.equal(memory.factResourceId, resourceId)
  await openLink.click()
  const editor = page.getByRole('dialog', { name: '编辑要素', exact: true })
  await editor.waitFor()
  assert.equal(await editor.getByLabel('文本', { exact: true }).inputValue(), '退款以支付成功时间起算')
  assert.equal(await selectedOptionValue(editor.getByLabel('需求事实状态')), 'pending')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await page.getByText('退款期限为 7 天').count() > 0, true)
})

test('a memory converted to a resource syncs with the source status and hides active action links after invalidation or deletion', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '来源状态项目', directory: h.project })
  const remembered = await app.api<{ entry: { id: string } }>('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'fact', text: '退款以支付成功时间起算',
  })
  const memory = (await app.api<Array<{ id: string; revision: number }>>(`/project-experiences/${project.id}`))[0]
  const created = await app.api<{ id: string }>(`/experiences/${memory.id}/fact`, 'POST', {
    revision: memory.revision, name: '退款起算规则', factKey: 'refund.start', text: '退款以支付成功时间起算',
  })
  // Runs in zh-CN: UI selectors and expected product copy below stay Chinese to cover localized behavior.
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const url = `${app.baseUrl}/#/experiences/${project.id}?status=dismissed&item=${memory.id}`
  const footer = page.locator(`[data-experience-id="${memory.id}"] footer`)
  async function show() {
    await page.goto(url)
    await page.locator(`[data-experience-id="${memory.id}"]`).waitFor()
  }
  const update = async (patch: Record<string, unknown>) => {
    const resource = (await app.api<{ resources: Resource[] }>('/catalog')).resources.find(item => item.id === created.id)!
    await app.api(`/config/resources/${created.id}`, 'PUT', { ...resource, ...patch })
  }
  await show()
  await footer.getByText('已转为待确认要素 · 查看要素', { exact: true }).waitFor()
  assert.equal(await footer.getByRole('link', { name: '已转为待确认要素 · 查看要素' }).count(), 1)

  await update({ factStatus: 'confirmed' })
  await show()
  await footer.getByText('已转为正式要素 · 查看要素', { exact: true }).waitFor()
  assert.equal(await footer.getByRole('link').count(), 1)

  await update({ factStatus: 'conflict' })
  await show()
  await footer.getByText('已转为存在冲突的要素 · 查看并处理', { exact: true }).waitFor()
  assert.equal(await footer.getByRole('link').count(), 1)

  await update({ factStatus: 'superseded' })
  await show()
  await footer.getByText('已转为已被替代的要素（仅供历史查阅）', { exact: true }).waitFor()
  assert.equal(await footer.getByRole('link').count(), 0)

  await update({ factStatus: 'invalid' })
  await show()
  await footer.getByText('已转为已失效的要素（仅供历史查阅）', { exact: true }).waitFor()
  assert.equal(await footer.getByRole('link').count(), 0)

  await app.api(`/config/resources/${created.id}`, 'DELETE')
  await show()
  await footer.getByText('关联要素已删除或当前不可访问', { exact: true }).waitFor()
  assert.equal(await footer.getByRole('link').count(), 0)
  const items = await app.api<Array<{ id: string; status: string; sources: unknown[] }>>(`/project-experiences/${project.id}`)
  assert.equal(items.find(item => item.id === memory.id)?.status, 'dismissed')
  assert.equal(items.find(item => item.id === memory.id)?.sources.length, 0)
  await page.setViewportSize({ width: 390, height: 760 })
  await footer.getByText('关联要素已删除或当前不可访问', { exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
})
