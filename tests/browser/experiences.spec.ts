import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Engine, Iteration, Project } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectedOptionValue } from '../support.ts'

test('auto-summary configuration selects scanned projects with card buttons that show project icons', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const first = await app.api<Project>('/config/projects', 'POST', {
    name: '项目甲', directory: h.project, icon: { kind: 'emoji', emoji: '🐙' },
  })
  await app.api<Project>('/config/projects', 'POST', {
    name: '项目乙', directory: h.project, icon: { kind: 'emoji', emoji: '📘' },
  })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: first.id, name: '首期迭代' })
  // Runs in zh-CN: UI selectors and expected product copy below stay Chinese to cover localized behavior.
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('heading', { name: '记忆与学习', exact: true }).waitFor()
  await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  const group = dialog.getByRole('group', { name: '参与扫描的项目' })
  const card = (name: string) => group.locator('.scan-project-card').filter({ has: page.getByRole('button', { name, exact: true }) })
  const toggle = (name: string) => card(name).getByRole('button', { name, exact: true })
  const range = (name: string) => card(name).getByRole('combobox', { name: '范围', exact: true })
  await toggle('项目甲').waitFor()
  assert.equal(await toggle('项目甲').getAttribute('aria-pressed'), 'false')
  assert.equal(await card('项目甲').locator('.project-icon-emoji').textContent(), '🐙')
  assert.equal(await card('项目乙').locator('.project-icon-emoji').textContent(), '📘')
  // Unselected cards still show the range dropdown, with its label and the dropdown on the same line.
  await range('项目乙').waitFor()
  // Measure after the dialog entrance animation settles so both boxes share the final transform.
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const rangeLabel = await card('项目甲').locator('.scan-project-range > span:not(.ui-select)').boundingBox()
  const rangeSelect = await range('项目甲').boundingBox()
  assert.ok(rangeLabel && rangeSelect)
  assert.ok(Math.abs((rangeLabel.y + rangeLabel.height / 2) - (rangeSelect.y + rangeSelect.height / 2)) < 2)
  assert.ok(rangeSelect.x >= rangeLabel.x + rangeLabel.width)
  await toggle('项目甲').click()
  assert.equal(await toggle('项目甲').getAttribute('aria-pressed'), 'true')
  await chooseSelectOption(range('项目甲'), { label: '首期迭代' })
  assert.equal(await selectedOptionValue(range('项目甲')), iteration.id)
  await toggle('项目甲').click()
  assert.equal(await toggle('项目甲').getAttribute('aria-pressed'), 'false')
  assert.equal(await range('项目甲').isVisible(), true)
  assert.equal(await selectedOptionValue(range('项目甲')), '')
  // Changing the range of an unselected card also selects the project.
  await chooseSelectOption(range('项目甲'), { label: '首期迭代' })
  assert.equal(await toggle('项目甲').getAttribute('aria-pressed'), 'true')
  assert.equal(await selectedOptionValue(range('项目甲')), iteration.id)
})

test('removing the last scanned project turns off auto-summary and keeps the settings saveable', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api<Engine>('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const first = await app.api<Project>('/config/projects', 'POST', { name: '项目甲', directory: h.project })
  const second = await app.api<Project>('/config/projects', 'POST', { name: '项目乙', directory: h.project })
  const current = await app.api<{ settings: Record<string, unknown> }>('/experiences/settings')
  await app.api('/experiences/settings', 'PUT', { ...current.settings, enabled: true, executorId: 'cursor-default',
    projects: [{ projectId: first.id, allowApi: true }, { projectId: second.id, allowApi: true }] })
  // Runs in zh-CN: UI selectors and expected product copy below stay Chinese to cover localized behavior.
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  const enabled = dialog.getByRole('checkbox', { name: '自动总结记忆', exact: true })
  const save = dialog.getByRole('button', { name: '保存设置', exact: true })
  const group = dialog.getByRole('group', { name: '参与扫描的项目' })
  const toggle = (name: string) => group.locator('.scan-project-card')
    .filter({ has: page.getByRole('button', { name, exact: true }) }).getByRole('button', { name, exact: true })
  await toggle('项目甲').waitFor()
  assert.equal(await enabled.isChecked(), true)
  assert.equal(await save.isEnabled(), true)
  await toggle('项目甲').click()
  assert.equal(await enabled.isChecked(), true)
  assert.equal(await save.isEnabled(), true)
  await toggle('项目乙').click()
  assert.equal(await enabled.isChecked(), false)
  assert.equal(await save.isEnabled(), true)
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  const updated = await app.api<{ settings: { enabled: boolean; projects: unknown[] } }>('/experiences/settings')
  assert.equal(updated.settings.enabled, false)
  assert.deepEqual(updated.settings.projects, [])
})

test('executor check shows progress and result in the button, resets after 3 seconds, and shows the reason on failure', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api<Engine>('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  // Runs in zh-CN: UI selectors and expected product copy below stay Chinese to cover localized behavior.
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  let calls = 0
  let releaseCheck: (() => void) | undefined
  await page.route('**/api/experiences/check-executor', async route => {
    calls += 1
    if (calls === 1) {
      await new Promise<void>(resolve => { releaseCheck = resolve })
      await route.fulfill({ json: { status: 'ready', message: '已连接并通过认证。' } })
    } else {
      await route.fulfill({ status: 409, json: { error: '引擎认证检查超时' } })
    }
  })
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  await chooseSelectOption(dialog.getByRole('combobox', { name: '默认执行器', exact: true }), 'cursor-default')
  const checkButton = dialog.locator('.scan-executor-check')
  await page.waitForFunction(() => !(document.querySelector('.scan-executor-check') as HTMLButtonElement | null)?.disabled)
  await page.waitForTimeout(250) // Wait for the dialog's entrance scale animation to finish before measuring width.
  await checkButton.getByText('检测', { exact: true }).waitFor()
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const width = (await checkButton.boundingBox())!.width
  await checkButton.click()
  await checkButton.getByText('检测中…', { exact: true }).waitFor()
  assert.equal(await checkButton.isDisabled(), true)
  assert.equal((await checkButton.boundingBox())!.width, width)
  releaseCheck?.()
  await page.waitForFunction(() => document.querySelector('.scan-executor-check')?.getAttribute('data-state') === 'passed')
  const checkIcon = checkButton.locator('svg')
  await checkIcon.waitFor()
  assert.equal(await checkButton.getAttribute('title'), '检测通过')
  assert.equal((await checkButton.textContent())?.trim(), '检测通过')
  const okColor = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--ok)'
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  await page.waitForFunction(color => {
    const icon = document.querySelector('.scan-executor-check svg')
    return !!icon && getComputedStyle(icon.parentElement!).color === color
  }, okColor)
  assert.equal(await checkIcon.evaluate(node => getComputedStyle(node.parentElement!).color), okColor)
  assert.equal((await checkButton.boundingBox())!.width, width)
  assert.equal(await dialog.getByRole('status').count(), 0)
  assert.equal(await dialog.getByRole('alert').count(), 0)
  await checkButton.getByText('检测', { exact: true }).waitFor({ timeout: 4_500 })
  assert.equal((await checkButton.boundingBox())!.width, width)
  await checkButton.click()
  await checkButton.getByText('检测失败', { exact: true }).waitFor()
  const failure = dialog.getByRole('alert')
  await failure.getByText('引擎认证检查超时', { exact: true }).waitFor()
  assert.equal((await checkButton.boundingBox())!.width, width)
  await checkButton.getByText('检测', { exact: true }).waitFor({ timeout: 4_500 })
  assert.equal(await failure.isVisible(), true)
})
