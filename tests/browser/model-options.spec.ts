import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Catalog } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectedOptionValue } from '../support.ts'

test('configuration dialog fetches models, resets model and effort, and still allows manual entry when fetching fails', { timeout: 60_000 }, async t => {
  const { app, h, browser } = await browserHarness(t, { env: dir => ({ CODEX_HOME: dir }) })
  await app.api('/config/engines/codex-default', 'PUT', { name: 'Test engine', provider: 'codex',
    executable: h.wrappers.codex, model: '', mode: 'agent' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 420, height: 850 } })
  page.setDefaultTimeout(10_000)
  await page.goto(app.baseUrl + '/#/settings')
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  const model = dialog.getByRole('combobox', { name: '模型', exact: true })
  const effort = dialog.getByRole('combobox', { name: '思考强度', exact: true })
  await click('编辑Test engine')
  for (const width of [1280, 420]) {
    await page.setViewportSize({ width, height: 850 })
    const positions = await dialog.locator('.model-fields').evaluate(el => {
      const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
      const adjacent = (left: DOMRect, right: DOMRect) => right.left >= left.right && right.left - left.right <= 8
        && Math.abs(left.top + left.height / 2 - right.top - right.height / 2) < 2
      return {
        fetch: adjacent(rect('label'), rect('span button')),
        reset: adjacent(rect('.model-effort-control .ui-select'), rect('.model-effort-control .icon-button')),
        aligned: Math.abs(rect('.model-fields .field > .ui-select').top - rect('.model-effort-control .ui-select').top) < 2,
        iconOnly: [...el.querySelectorAll('.icon-button')].every(button => !button.textContent && !!button.getAttribute('title')),
      }
    })
    assert.deepEqual(positions, { fetch: true, reset: true, aligned: width === 1280, iconOnly: true })
  }
  await click('获取模型')
  await chooseSelectOption(model, 'fixture-model')
  await chooseSelectOption(effort, 'high')
  await click('保存配置')
  await dialog.waitFor({ state: 'hidden' })
  await click('编辑Test engine')
  assert.equal(await selectedOptionValue(effort), 'high')
  await click('重置模型和思考强度')
  assert.equal(await selectedOptionValue(effort), '')
  assert.equal(await selectedOptionValue(model), '')
  assert.ok(await dialog.getByRole('button', { name: '重置模型和思考强度' }).isDisabled())
  await click('保存配置')
  await dialog.waitFor({ state: 'hidden' })
  const saved = (await app.api<Catalog>('/catalog')).engines.find(engine => engine.id === 'codex-default')
  assert.equal(saved?.model, '')
  assert.equal(saved?.effort, undefined)

  await click('配置厂商 API')
  await chooseSelectOption(dialog.getByRole('combobox', { name: '厂商', exact: true }), 'openai')
  await dialog.getByLabel('OpenAI API Key').fill('draft-key')
  const status = dialog.locator('.model-fields button + [role="status"]')
  const positions = () => dialog.locator('.model-fields').evaluate(el => {
    const { top, height } = el.getBoundingClientRect()
    return [top, height, ...[...el.querySelectorAll('.ui-select')].map(control => control.getBoundingClientRect().top)]
  })
  // Measure after the dialog's entrance transition has settled.
  await dialog.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished))
  })
  const initial = await positions()
  const gate = Promise.withResolvers<void>()
  let calls = 0
  await page.route('**/api/model-options/api', async route => {
    await gate.promise
    assert.deepEqual(route.request().postDataJSON(), { provider: 'openai', apiKey: 'draft-key' })
    return ++calls === 1 ? route.fulfill({ json: { models: [{ id: 'dynamic', name: 'Dynamic' }] } })
      : route.fulfill({ status: 502, json: { error: 'fixture unavailable' } })
  })
  await click('获取模型')
  try {
    await status.filter({ hasText: '正在获取模型…' }).waitFor()
    assert.deepEqual(await positions(), initial)
  } finally { gate.resolve() }
  await status.filter({ hasText: '已获取 1 个模型。' }).waitFor()
  assert.deepEqual(await positions(), initial)
  await chooseSelectOption(effort, 'high')
  await chooseSelectOption(model, 'dynamic')
  assert.equal(await selectedOptionValue(effort), '')
  await click('获取模型')
  await status.filter({ hasText: 'fixture unavailable' }).waitFor()
  assert.deepEqual(await positions(), initial)
  assert.equal(await selectedOptionValue(model), 'dynamic')
  await chooseSelectOption(model, '')
  await dialog.getByRole('textbox', { name: '自定义模型 ID', exact: true }).fill('custom')
  await click('重置模型和思考强度')
  assert.deepEqual(await positions(), initial)
  assert.equal(await selectedOptionValue(model), 'gpt-5.4-mini')
  assert.equal(await dialog.getByLabel('OpenAI API Key').inputValue(), 'draft-key')
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
})
