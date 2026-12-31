import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('engine configuration page groups directory selection, distinguishes engine icons, and unifies actions and provider API copy', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/projects', 'POST', { name: 'Connection directory project', directory: h.project })
  for (const [id, name, provider, executable] of [
    ['cursor-default', 'Cursor', 'cursor', h.wrappers.cursor],
    ['codex-default', 'Codex', 'codex', h.wrappers.codex],
    ['claude-default', 'Claude Code', 'claude', h.wrappers.claude],
  ] as const) {
    await app.api(`/config/engines/${id}`, 'PUT', { name, provider, executable, model: '', mode: 'agent' })
  }
  await app.api('/model-apis', 'POST', { provider: 'deepseek', model: 'deepseek-flash', apiKey: 'secret-key' })
  await app.api('/model-apis', 'POST', { provider: 'deepseek', model: 'deepseek-flash', apiKey: 'secret-key', name: 'Custom DeepSeek' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/settings`)
  await page.getByRole('heading', { name: '厂商 API', exact: true }).waitFor()

  const directory = page.getByLabel('连接检查目录', { exact: true })
  const directoryLayout = await directory.evaluate(el => {
    const field = el.closest('.field')!
    const label = field.querySelector('span')!
    const select = el.getBoundingClientRect()
    const text = label.getBoundingClientRect()
    return { width: select.width, selectLeft: select.left, labelRight: text.right, centerDelta: Math.abs(select.top + select.height / 2 - (text.top + text.height / 2)) }
  })
  assert.ok(directoryLayout.width <= 322)
  assert.ok(directoryLayout.selectLeft > directoryLayout.labelRight)
  assert.ok(directoryLayout.centerDelta < 4)
  const directoryHint = await directory.evaluate(el => {
    const field = el.closest('.field')!
    const hint = field.querySelector('small')!.getBoundingClientRect()
    const select = el.getBoundingClientRect()
    return { hintLeft: hint.left, selectRight: select.right }
  })
  assert.ok(directoryHint.hintLeft > directoryHint.selectRight)

  const cursorRow = page.getByRole('article', { name: 'Cursor', exact: true })
  const codexRow = page.getByRole('article', { name: 'Codex', exact: true })
  const claudeRow = page.getByRole('article', { name: 'Claude Code', exact: true })
  const iconClasses = await Promise.all([cursorRow, codexRow, claudeRow].map(row =>
    row.locator('.list-icon svg').getAttribute('class')))
  assert.deepEqual(iconClasses.map(value => value?.match(/lucide-[a-z0-9-]+/)?.[0]),
    ['lucide-mouse-pointer2', 'lucide-bot', 'lucide-sparkles'])
  const idle = codexRow.locator('.engine-badge')
  assert.equal(await idle.textContent(), '尚未检查')
  assert.equal(await idle.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  assert.equal(await idle.evaluate(el => getComputedStyle(el).borderTopColor), 'rgba(0, 0, 0, 0)')

  await cursorRow.getByRole('button', { name: '检查连接', exact: true }).click()
  await cursorRow.locator('.engine-path').first().waitFor()
  const pathStyle = await cursorRow.locator('.engine-path').first().evaluate(el => {
    const style = getComputedStyle(el)
    return { size: style.fontSize, title: el.getAttribute('title') }
  })
  assert.equal(pathStyle.size, '11.5px')
  assert.ok((pathStyle.title ?? '').length > 0)
  const guide = cursorRow.locator('details.engine-guide')
  if (!(await guide.evaluate(el => el.hasAttribute('open')))) await guide.locator('summary').click()
  const command = guide.locator('.engine-command').first()
  await command.waitFor()
  const codeBox = command.locator('.engine-command-code')
  assert.ok(Number.parseFloat(await codeBox.evaluate(el => getComputedStyle(el).borderTopWidth)) > 0)
  const copyCommand = command.getByRole('button', { name: '复制命令', exact: true })
  assert.equal(await copyCommand.locator('svg').count(), 1)
  assert.equal((await copyCommand.textContent())?.trim(), '')

  const apiRow = page.getByRole('article', { name: 'DeepSeek · deepseek-flash', exact: true })
  const customRow = page.getByRole('article', { name: 'Custom DeepSeek', exact: true })
  await apiRow.waitFor()
  assert.equal(await apiRow.locator('.list-description .ellipsis').textContent(), '仅提示词优化')
  assert.equal(await customRow.locator('.list-description .ellipsis').textContent(), 'DeepSeek · deepseek-flash · 仅提示词优化')
  const apiCheck = apiRow.getByRole('button', { name: '检查 API 连接', exact: true })
  assert.equal(await apiCheck.locator('svg').count(), 0)
  assert.equal(await cursorRow.getByRole('button', { name: '检查连接', exact: true }).locator('svg').count(), 0)

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.mouse.move(0, 0)
  const engineEdit = cursorRow.getByRole('button', { name: '编辑Cursor', exact: true })
  await engineEdit.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.ok(Number(await engineEdit.evaluate(el => getComputedStyle(el).opacity)) < 0.6)
  await cursorRow.locator('.engine-row').hover()
  await engineEdit.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(Number(await engineEdit.evaluate(el => getComputedStyle(el).opacity)), 1)
  const apiDelete = apiRow.getByRole('button', { name: '删除 DeepSeek · deepseek-flash API', exact: true })
  assert.ok((await apiDelete.getAttribute('class'))?.includes('danger-icon'))
  await apiDelete.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.ok(Number(await apiDelete.evaluate(el => getComputedStyle(el).opacity)) < 0.6)
  await apiRow.hover()
  await apiDelete.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(Number(await apiDelete.evaluate(el => getComputedStyle(el).opacity)), 1)
  assert.deepEqual(errors, [])
})
