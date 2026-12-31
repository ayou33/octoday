import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('pipeline template cards display in two columns, stage icons distinguish modes, and manual gates stand out', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/templates`)
  const cards = page.locator('.template-card')
  await cards.first().waitFor()
  const rects = await cards.evaluateAll(els => els.slice(0, 2).map(el => {
    const { top, left } = el.getBoundingClientRect()
    return { top: Math.round(top), left: Math.round(left) }
  }))
  assert.equal(rects[0].top, rects[1].top)
  assert.ok(rects[1].left > rects[0].left)
  assert.equal(await cards.first().locator('.section-icon').count(), 0)

  const frontend = cards.filter({ hasText: '前端交付' })
  const steps = frontend.locator('.template-step')
  assert.deepEqual(await steps.evaluateAll(els => els.map(el => el.getAttribute('data-tone'))), ['ask', 'agent', 'test'])
  assert.deepEqual(await steps.locator('.list-icon svg').evaluateAll(els => els.map(el => el.getAttribute('class')?.match(/lucide-[a-z-]+/)?.[0])),
    ['lucide-search', 'lucide-wrench', 'lucide-flask-conical'])
  const manual = frontend.locator('.template-gate--manual')
  assert.equal(await manual.count(), 1)
  assert.equal(await manual.textContent(), '人工放行')
  assert.equal(await frontend.locator('.template-gate:not(.template-gate--manual)').textContent(), '自动继续')

  const actions = frontend.locator('.item-actions .icon-button')
  assert.ok(Number(await actions.first().evaluate(el => getComputedStyle(el).opacity)) < 0.6)
  await frontend.hover()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.template-card:hover .item-actions .icon-button')!).opacity === '1')

  await page.setViewportSize({ width: 390, height: 844 })
  const mobileTops = await cards.evaluateAll(els => els.slice(0, 2).map(el => Math.round(el.getBoundingClientRect().top)))
  assert.ok(mobileTops[1] > mobileTops[0])
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true)
  assert.deepEqual(errors, [])
})

test('clicking a stage node card scrolls to and edits the corresponding node', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  await app.api('/config/templates', 'POST', {
    name: 'Clickable node pipeline', description: '', stages: Array.from({ length: 6 }, (_, i) => ({
      name: `Node ${i + 1}`, kind: 'agent', prompt: '', engineId: '', mode: '', resourceIds: [],
      allResources: true, advance: 'auto', testCommand: null, analyzeTest: false,
    })),
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/templates`)
  await page.getByRole('heading', { name: 'Clickable node pipeline', exact: true }).waitFor()
  const card = page.locator('.template-card').filter({ hasText: 'Clickable node pipeline' })
  const steps = card.locator('button.template-step')
  assert.equal(await steps.count(), 6)

  await steps.nth(5).click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  const fieldsets = dialog.locator('fieldset.stage-editor')
  assert.equal(await dialog.locator('fieldset.stage-editor.is-target').count(), 1)
  assert.equal(await fieldsets.evaluateAll(els => els.findIndex(el => el.classList.contains('is-target'))), 5)
  const targetInput = fieldsets.nth(5).locator('input').first()
  assert.equal(await targetInput.evaluate(el => document.activeElement === el), true)
  const geometry = await targetInput.evaluate(el => {
    const rect = el.closest('fieldset')!.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, height: innerHeight }
  })
  assert.ok(geometry.top >= 60 && geometry.bottom <= geometry.height, JSON.stringify(geometry))

  await targetInput.fill('Node 6 changed')
  await dialog.locator('.dialog-footer .button.primary').click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await steps.nth(5).locator('strong').textContent(), 'Node 6 changed')

  await card.hover()
  await card.locator('.panel-header .item-actions .icon-button').first().click()
  await dialog.waitFor()
  assert.equal(await dialog.locator('fieldset.stage-editor.is-target').count(), 0)
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  await steps.nth(2).focus()
  await steps.nth(2).press('Enter')
  await dialog.waitFor()
  assert.equal(await fieldsets.evaluateAll(els => els.findIndex(el => el.classList.contains('is-target'))), 2)
  assert.equal(await fieldsets.nth(2).locator('input').first().evaluate(el => document.activeElement === el), true)
})
