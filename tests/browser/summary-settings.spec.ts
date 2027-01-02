import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Engine } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption } from '../support.ts'

test('auto-summary dialog simplifies the cloud explanation, uses a three-column project grid, and tightens executor and numeric input widths', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  for (const name of ['Project 1', 'Project 2', 'Project 3', 'Project 4', 'Project 5', 'Project 6']) {
    await app.api('/config/projects', 'POST', { name, directory: h.project })
  }
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  const executor = dialog.getByRole('combobox', { name: '默认执行器', exact: true })
  await chooseSelectOption(executor, engine.id)
  assert.ok((await executor.boundingBox())!.width <= 402)
  const checkButton = dialog.getByRole('button', { name: '检测', exact: true })
  const [selectRect, buttonRect] = [(await executor.boundingBox())!, (await checkButton.boundingBox())!]
  assert.ok(buttonRect.x - (selectRect.x + selectRect.width) < 16)

  const lookback = dialog.getByLabel('回看范围（天）', { exact: true })
  const interval = dialog.getByLabel('扫描间隔（小时）', { exact: true })
  const lookbackRect = (await lookback.boundingBox())!
  const intervalRect = (await interval.boundingBox())!
  assert.ok(lookbackRect.width <= 182)
  assert.ok(intervalRect.width <= 182)
  assert.ok(Math.abs(lookbackRect.y - intervalRect.y) < 3)

  const group = dialog.getByRole('group', { name: '参与扫描的项目' })
  await dialog.getByText('勾选允许将该项目裁剪后的任务记录发送给所选云端模型。', { exact: true }).waitFor()
  assert.equal(await group.getByText('勾选允许将该项目裁剪后的任务记录发送给所选云端模型。').count(), 0)
  const consent = group.getByText('允许发送至云端模型', { exact: true })
  await consent.first().waitFor()
  assert.equal(await consent.count(), 6)
  assert.equal(await group.getByText('允许将此项目裁剪后的任务记录发送给所选云端模型', { exact: true }).count(), 0)

  const cards = group.locator('.scan-project-card')
  const rects = await cards.evaluateAll(els => els.map(el => {
    const { top, left, width } = el.getBoundingClientRect()
    return { top: Math.round(top), left: Math.round(left), width }
  }))
  assert.equal(rects.length, 6)
  assert.equal(rects[0].top, rects[1].top)
  assert.equal(rects[1].top, rects[2].top)
  assert.ok(rects[3].top > rects[0].top)
  assert.ok(rects[0].width >= 240)

  const probe = await page.evaluate(() => {
    const node = document.createElement('span')
    node.style.borderColor = 'var(--brand-500)'
    document.body.append(node)
    const color = getComputedStyle(node).borderTopColor
    node.remove()
    return color
  })
  const first = cards.first()
  await first.getByRole('button', { name: 'Project 1', exact: true }).click()
  await first.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(await first.getAttribute('data-selected'), 'true')
  assert.equal(await first.evaluate(el => getComputedStyle(el).borderTopColor), probe)
  assert.equal(await cards.nth(1).getAttribute('data-selected'), null)
  assert.equal(await cards.nth(1).evaluate(el => getComputedStyle(el).opacity), '1')
  assert.deepEqual(errors, [])
})
