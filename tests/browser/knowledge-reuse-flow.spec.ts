import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { LibraryExperience } from '../../shared/project-experiences.ts'
import type { Iteration, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun, chooseSelectOption } from '../support.ts'

// Pages run under zh-CN; Chinese selectors, expected labels, and fixtures below exercise the localized Chinese UI and preserved user content.

test('K14 UI reuse suggestion: A supplements, B gets a similar-task hint, and after confirmation C receives it automatically from its goal alone with scope isolation', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '复用流程项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '退款迭代' })
  const otherIteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '登录迭代' })
  const otherProject = await app.api<Project>('/config/projects', 'POST', { name: '其他复用项目', directory: h.project })
  const otherProjectIteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: otherProject.id, name: '其他项目迭代' })
  const supplement = '以支付成功时间起算'

  async function start(goal: string, options: { projectId?: string; iterationId?: string; hold?: boolean; supplement?: string } = {}) {
    const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: options.projectId ?? project.id,
      iterationId: options.iterationId ?? iteration.id, engineId: 'cursor-default',
      goal: goal + (options.hold ? '\nFIXTURE_PROGRESS_HOLD' : ''), start: true })
    if (!options.supplement) return waitForRun(app.api, run.id, 'succeeded')
    await waitForRun(app.api, run.id, 'running', current => !!current.attempts[0]?.[0]?.sessionId)
    let sent = false
    for (let attempt = 0; attempt < 8 && !sent; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250))
      try {
        await app.api(`/runs/${run.id}/followup`, 'POST', { text: options.supplement })
        sent = true
      } catch { /* wait for the turn to accept a supplement */ }
    }
    assert.ok(sent, 'supplement accepted by running fixture turn')
    const finished = await waitForRun(app.api, run.id, 'succeeded')
    return finished
  }

  const a = await start('修复退款截止日判断', { hold: true, supplement })
  const b = await start('补退款截止日测试')
  assert.equal(a.status, 'succeeded')
  assert.equal(b.status, 'succeeded')

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${b.id}`)
  const panel = page.getByRole('region', { name: '复用建议', exact: true })
  await panel.getByText(supplement, { exact: true }).waitFor()
  await panel.getByText(/2 条独立任务链/).waitFor()
  await panel.locator('.knowledge-suggestion-sources summary').first().click()
  await panel.getByRole('link', { name: new RegExp('修复退款截止日判断') }).first().waitFor()
  void a
  await panel.getByRole('button', { name: '保存为项目知识', exact: true }).click()
  await panel.locator('.memory-receipt').getByRole('link', { name: '查看已保存条目', exact: true }).waitFor()
  assert.equal(await panel.getByRole('button', { name: '保存为项目知识', exact: true }).count(), 0)

  const c = await start('补退款截止日测试')
  assert.ok(c.attempts?.[0]?.[0]?.projectExperiences?.some(item => item.text === supplement), 'C receives the confirmed project knowledge')
  const unrelated = await start('调整登录按钮样式', { iterationId: otherIteration.id })
  assert.ok(!unrelated.attempts?.[0]?.[0]?.projectExperiences?.some(item => item.text === supplement), 'unrelated iteration goal is not polluted')
  const foreign = await start('补退款截止日测试', { projectId: otherProject.id, iterationId: otherProjectIteration.id })
  assert.ok(!foreign.attempts?.[0]?.[0]?.projectExperiences?.some(item => item.text === supplement), 'other project is not polluted')
  const memory = c.attempts[0][0].projectExperiences!.find(item => item.text === supplement)!
  await page.goto(app.baseUrl + '/#/experiences?item=' + memory.id)
  const card = page.locator('[data-experience-id="' + memory.id + '"].is-focused')
  await card.locator('summary').filter({ hasText: '使用记录' }).click()
  const backlink = card.locator('a[href*="' + c.id + '?execution=context&stage=0&attempt=1"]')
  await backlink.waitFor()
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await app.api('/runs/' + c.id + '/experience-feedback', 'PUT', { experienceId: memory.id, revision: memory.revision, value: 'helpful' })
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await card.locator('.experience-source').filter({ hasText: '有帮助' }).waitFor()
  await backlink.click()
  const negative = page.getByRole('button', { name: '不适用', exact: true }).first()
  await negative.click()
  await page.locator('button[aria-pressed=true]').filter({ hasText: '不适用' }).first().waitFor()
  await page.getByRole('link', { name: '查看记忆', exact: true }).first().click()
  await card.waitFor()
  const maintenance = page.getByLabel('筛选记忆维护情况')
  await chooseSelectOption(maintenance, 'feedback')
  await card.waitFor()
  await chooseSelectOption(maintenance, 'unsent')
  await card.waitFor({ state: 'detached' })
  const memories = () => app.api<LibraryExperience[]>('/experiences').then(items => items.find(item => item.id === memory.id)!)
  const path = '/experiences/' + memory.id
  await app.api(path, 'PUT', { ...await memories(), status: 'disabled' })
  await page.reload()
  await card.waitFor()
  assert.equal((await memories()).usage.sent, 1)
  await app.api(path, 'DELETE', { revision: (await memories()).revision })
  await page.reload()
  await page.getByText('这条记忆已不可用，任务快照仍保留。').waitFor()
  assert.ok((await app.api<Run>('/runs/' + c.id)).attempts[0][0].projectExperiences?.some(item => item.id === memory.id))
  assert.deepEqual(errors, [])
})

test('K15 Knowledge maintenance suggestions show impact, viewing the original resource opens it, and ignoring keeps evidence unchanged without duplicates', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '维护流程项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '维护迭代' })
  const add = (fields: Partial<import('../../shared/contracts.ts').Resource>) => app.api<import('../../shared/contracts.ts').Resource>('/config/resources', 'POST', {
    projectId: project.id, iterationId: iteration.id, name: '资料', category: '需求', kind: 'text', value: '内容',
    prompt: '', fetch: false, accountId: '', ...fields,
  })
  await add({ name: '重复资料甲', value: '相同内容' })
  await add({ name: '重复资料乙', value: '相同内容' })
  const critical = await add({ name: '过期关键规则', value: '旧规则', factStatus: 'superseded', critical: true, factKey: 'old.rule' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  await page.goto(`${app.baseUrl}/#/experiences/${project.id}`)
  const review = page.locator('.knowledge-review')
  await review.locator(':scope > summary').click()
  const maintenance = page.getByRole('region', { name: '知识维护建议', exact: true })
  await maintenance.getByText('过期关键规则').waitFor()
  const items = maintenance.locator('.knowledge-maintenance-item')
  assert.match(await items.first().innerText(), /过期关键规则/)
  assert.match(await items.nth(1).innerText(), /重复资料乙/)
  const duplicate = items.filter({ hasText: '重复资料乙' })
  await duplicate.getByRole('button', { name: '忽略', exact: true }).click()
  await duplicate.waitFor({ state: 'detached' })
  await page.reload()
  await page.locator('.knowledge-review').locator(':scope > summary').click()
  await page.getByRole('region', { name: '知识维护建议', exact: true }).getByText('过期关键规则').waitFor()
  assert.equal(await page.getByRole('region', { name: '知识维护建议', exact: true }).getByText('重复资料乙').count(), 0)
  const criticalItem = page.getByRole('region', { name: '知识维护建议', exact: true }).locator('.knowledge-maintenance-item').filter({ hasText: '过期关键规则' })
  await criticalItem.getByRole('link', { name: '查看并修订', exact: true }).click()
  await page.waitForURL(url => url.hash.includes(`/projects/${project.id}/iterations/${iteration.id}?section=elements&resource=${critical.id}`))
  const editor = page.getByRole('dialog', { name: '编辑要素', exact: true })
  await editor.waitFor()
  assert.equal(await editor.getByLabel('文本', { exact: true }).inputValue(), '旧规则')
})
