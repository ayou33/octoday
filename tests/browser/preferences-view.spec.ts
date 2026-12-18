import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('偏好设置页对齐默认数字字段、收拢语言选择并使用浅色主题选中态', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/preferences`)
  await page.getByRole('heading', { name: '偏好设置', exact: true }).waitFor()

  const timeout = page.getByLabel('会话响应等待时间（秒）', { exact: true })
  const recent = page.getByLabel('最近任务显示数量', { exact: true })
  const timeoutRect = (await timeout.boundingBox())!
  const recentRect = (await recent.boundingBox())!
  assert.ok(Math.abs(timeoutRect.y - recentRect.y) < 3)
  assert.ok(recentRect.x > timeoutRect.x + 100)

  const language = page.getByLabel('界面语言', { exact: true })
  const languageRect = (await language.boundingBox())!
  assert.ok(languageRect.width <= 362)
  const themes = page.locator('.theme-options')
  const themesRect = (await themes.boundingBox())!
  assert.ok(themesRect.y < languageRect.y)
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
