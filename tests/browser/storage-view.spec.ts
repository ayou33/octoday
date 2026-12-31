import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('storage page separates the backup card, moves the analysis button, and highlights cleanup item size and disabled state', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/storage`)
  await page.getByRole('heading', { name: '存储', exact: true }).waitFor()

  const panels = page.locator('.main-content .panel')
  await page.getByRole('heading', { name: '备份与恢复', exact: true }).waitFor()
  assert.deepEqual(await panels.locator('> .panel-header h2').allInnerTexts(), ['数据存储', '存储管理', '备份与恢复'])
  const backup = panels.filter({ has: page.getByRole('heading', { name: '备份与恢复', exact: true }) })
  await backup.getByRole('button', { name: '创建备份', exact: true }).waitFor()
  await backup.getByRole('button', { name: '准备恢复副本', exact: true }).waitFor()

  const management = page.locator('section[aria-labelledby="storage-management-title"]')
  const analyze = management.locator('.panel-header').getByRole('button', { name: '分析项目占用', exact: true })
  await analyze.waitFor()
  const options = management.locator('.storage-cleanup-option')
  await options.first().waitFor()
  assert.equal(await options.count(), 2)
  const first = options.first()
  const second = options.nth(1)
  const container = management.locator('.storage-cleanup-options')
  assert.notEqual(await container.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  assert.ok(Number.parseFloat(await second.evaluate(el => getComputedStyle(el).borderTopWidth)) > 0)
  const size = first.locator('.storage-cleanup-size')
  assert.match((await size.textContent()) ?? '', /^\d+(?:\.\d+)? (?:B|KiB|MiB)$/)
  assert.equal(await size.evaluate(el => getComputedStyle(el).fontVariantNumeric), 'tabular-nums')
  const align = await first.evaluate(el => {
    const row = el.getBoundingClientRect()
    const amount = el.querySelector('.storage-cleanup-size')!.getBoundingClientRect()
    const body = el.querySelector('.storage-cleanup-body')!.getBoundingClientRect()
    return { rightGap: row.right - amount.right, bodyGap: body.right - amount.right }
  })
  assert.ok(align.rightGap < 20)
  assert.ok(align.bodyGap < 2)

  const clear = management.getByRole('button', { name: '清理所选', exact: true })
  assert.equal(await clear.isDisabled(), true)
  const probe = await page.evaluate(() => {
    const node = document.createElement('span')
    node.style.backgroundColor = 'var(--surface-2)'
    node.style.color = 'var(--muted-2)'
    document.body.append(node)
    const style = getComputedStyle(node)
    const value = { background: style.backgroundColor, color: style.color }
    node.remove()
    return value
  })
  assert.equal(await clear.evaluate(el => getComputedStyle(el).backgroundColor), probe.background)
  assert.equal(await clear.evaluate(el => getComputedStyle(el).color), probe.color)

  const save = page.getByRole('button', { name: '保存配置', exact: true })
  assert.equal(await save.isDisabled(), true)
  assert.ok(!(await save.getAttribute('class'))?.includes('primary'))
  const browse = page.getByRole('button', { name: '选择目录', exact: true }).first()
  const [browseRect, saveRect] = [(await browse.boundingBox())!, (await save.boundingBox())!]
  assert.ok(saveRect.x > browseRect.x + browseRect.width)
  assert.ok(Math.abs(browseRect.y - saveRect.y) < 3)
  assert.deepEqual(errors, [])
})
