import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('preferences page aligns default fields with the language column, separates the checkbox block, and uses the light-theme selected state', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/preferences`)
  await page.getByRole('heading', { name: '偏好设置', exact: true }).waitFor()

  const defaultsLayout = await page.locator('.preference-default-fields').evaluate(grid => {
    const fields = [...grid.children] as HTMLElement[]
    const labelTops = fields.map(field => field.querySelector('span')!.getBoundingClientRect().top)
    const controlTops = fields.map(field => field.querySelector('input, .ui-select-trigger')!.getBoundingClientRect().top)
    const labelHeights = fields.map(field => field.querySelector('span')!.getBoundingClientRect().height)
    const timeoutInput = fields[2].querySelector('input')!.getBoundingClientRect()
    const timeoutField = fields[2].getBoundingClientRect()
    const checkbox = grid.nextElementSibling as HTMLElement
    const cs = getComputedStyle(checkbox)
    const hintBottom = fields[2].querySelector('small')!.getBoundingClientRect().bottom
    const checkboxRect = checkbox.getBoundingClientRect()
    return {
      labelRows: new Set(labelTops.map(Math.round)).size,
      controlRows: new Set(controlTops.map(Math.round)).size,
      singleLineLabels: labelHeights.every(height => height < 22),
      numberFillsColumn: Math.abs(timeoutInput.width - timeoutField.width) < 2,
      checkboxSpacing: { marginTop: cs.marginTop, paddingTop: cs.paddingTop, borderTopWidth: cs.borderTopWidth },
      gapAboveRule: checkboxRect.top - hintBottom,
    }
  })
  assert.deepEqual({ ...defaultsLayout, gapAboveRule: 0 }, {
    labelRows: 1, controlRows: 1, singleLineLabels: true, numberFillsColumn: true,
    checkboxSpacing: { marginTop: '20px', paddingTop: '16px', borderTopWidth: '1px' },
    gapAboveRule: 0,
  })
  assert.ok(defaultsLayout.gapAboveRule >= 30)

  const language = page.getByLabel('界面语言', { exact: true })
  const languageRect = (await language.boundingBox())!
  const firstThemeRect = (await page.locator('.theme-option').first().boundingBox())!
  const languageFieldRect = (await page.locator('.preference-language-field > .field').boundingBox())!
  assert.ok(Math.abs(languageFieldRect.width - firstThemeRect.width) < 1.5)
  assert.ok(Math.abs(languageRect.x + languageRect.width - (firstThemeRect.x + firstThemeRect.width)) < 1.5)
  const themes = page.locator('.theme-options')
  const themesRect = (await themes.boundingBox())!
  assert.ok(themesRect.y < languageRect.y)

  for (const [width, expectedRows] of [[900, 2], [500, 4]] as const) {
    await page.setViewportSize({ width, height: 900 })
    const rowCount = await page.locator('.preference-default-fields').evaluate(grid =>
      new Set([...grid.children].map(field => Math.round(field.getBoundingClientRect().top))).size)
    assert.equal(rowCount, expectedRows)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  assert.ok((await page.locator('#preferences .panel-header p, .panel-header p').first().textContent())?.includes('界面语言'))

  const probe = await page.evaluate(() => {
    const node = document.createElement('span')
    node.style.backgroundColor = 'var(--brand-tint)'
    node.style.color = 'var(--brand-ink)'
    node.style.borderColor = 'var(--brand-500)'
    document.body.append(node)
    const style = getComputedStyle(node)
    const value = { background: style.backgroundColor, color: style.color, border: style.borderTopColor }
    node.remove()
    return value
  })
  const light = themes.locator('.theme-option').filter({ hasText: '浅色' })
  await light.click()
  assert.equal(await light.getAttribute('aria-checked'), 'true')
  await page.mouse.move(0, 0)
  await light.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(await light.evaluate(el => getComputedStyle(el).backgroundColor), probe.background)
  assert.equal(await light.locator('.theme-copy strong').evaluate(el => getComputedStyle(el).color), probe.color)
  await light.hover()
  await light.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(await light.evaluate(el => getComputedStyle(el).borderTopColor), probe.border)
  assert.deepEqual(errors, [])
})
