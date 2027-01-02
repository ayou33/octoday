import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption } from '../support.ts'

test('Codex single-directory and project overview distinguish authorization, available tools, and skipped configuration', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, { env: dir => ({ CODEX_HOME: dir }) })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Demo', directory: h.project })
  await app.api('/config/engines/codex-default', 'PUT', {
    name: 'Codex Demo', provider: 'codex', executable: h.wrappers.codex, mode: 'agent', model: '',
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(9000)
  await page.goto(app.baseUrl + '/#/settings')
  await chooseSelectOption(page.getByLabel('连接检查目录'), project.id)
  await page.getByRole('button', { name: '管理 MCP', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await chooseSelectOption(dialog.getByRole('combobox', { name: 'MCP 引擎配置' }), 'codex-default')
  await dialog.getByText('无需 OAuth', { exact: false }).waitFor()
  await dialog.getByText(/项目配置已加载/).waitFor()
  await dialog.getByRole('button', { name: '授权 design' }).click()
  await dialog.getByRole('status').filter({ hasText: 'codex mcp login' }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /secret-fixture/)
  await writeFile(join(h.project, 'codex-skipped.flag'), '')
  await page.setViewportSize({ width: 375, height: 800 })
  await dialog.getByRole('button', { name: '项目概览' }).click()
  await dialog.getByRole('button', { name: '检查 Demo' }).click()
  await dialog.getByText('项目配置已跳过').waitFor()
  await dialog.getByRole('button', { name: '需确认信任' }).click()
  await dialog.getByRole('status').filter({ hasText: '启动 Codex' }).waitFor()
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  const english = await browser.newPage({ locale: 'en-US', viewport: { width: 390, height: 844 } })
  english.setDefaultTimeout(9000)
  await english.goto(app.baseUrl + '/#/settings')
  await chooseSelectOption(english.getByLabel('Test directory'), project.id)
  await english.getByRole('button', { name: 'Manage MCP', exact: true }).click()
  await chooseSelectOption(english.getByRole('dialog').getByRole('combobox', { name: 'MCP engine configuration' }), 'codex-default')
  await english.getByRole('dialog').getByText(/Project configuration skipped/).waitFor()
})
