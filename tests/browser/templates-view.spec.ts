import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('流水线模板卡片双列展示、阶段图标区分模式并突出人工放行', { timeout: 45_000 }, async t => {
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
