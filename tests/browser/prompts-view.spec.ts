import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Engine } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

test('prompts page consolidates executor selection, integrates the preview area, and labels the source and save scope', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  await app.api('/prompt-optimizer', 'PUT', { enabled: true, executorId: engine.id })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/prompts`)
  await page.getByRole('heading', { name: '提示词', exact: true }).waitFor()

  const executor = page.getByRole('combobox', { name: '优化执行器', exact: true })
  await executor.waitFor()
  assert.ok((await executor.boundingBox())!.width <= 402)

  const preview = page.locator('details.prompt-template-preview')
  const source = preview.locator('.prompt-template-source')
  await source.waitFor()
  assert.equal(await source.textContent(), '系统默认')
  const summaryText = await preview.locator(':scope > summary').innerText()
  assert.ok(summaryText.includes('当前模板预览'))
  assert.ok(summaryText.includes('系统默认'))
  assert.equal(await page.getByText('当前使用 系统默认 提示词').count(), 0)
  const styles = await preview.evaluate(el => ({
    border: Number.parseFloat(getComputedStyle(el).borderTopWidth),
    background: getComputedStyle(el).backgroundColor,
    preBackground: getComputedStyle(el.querySelector('pre')!).backgroundColor,
  }))
  assert.ok(styles.border > 0)
  assert.notEqual(styles.background, styles.preBackground)
  const pre = preview.locator('pre')
  assert.ok((await pre.textContent())!.length > 0)
  await preview.locator('summary').click()
  await pre.waitFor({ state: 'hidden' })
  assert.equal(await source.isVisible(), true)
  await preview.locator('summary').click()
  await pre.waitFor()

  const probe = await page.evaluate(() => {
    const node = document.createElement('span')
    node.style.backgroundColor = 'var(--brand-tint)'
    node.style.color = 'var(--brand-ink)'
    document.body.append(node)
    const style = getComputedStyle(node)
    const value = { background: style.backgroundColor, color: style.color }
    node.remove()
    return value
  })
  const edit = page.getByRole('button', { name: '编辑提示词', exact: true })
  assert.equal(await edit.evaluate(el => getComputedStyle(el).backgroundColor), probe.background)
  assert.equal(await edit.evaluate(el => getComputedStyle(el).color), probe.color)
  assert.equal(await page.getByRole('button', { name: '保存优化设置', exact: true }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '保存提示词配置', exact: true }).count(), 0)
  assert.deepEqual(errors, [])
})
