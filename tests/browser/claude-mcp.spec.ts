import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption } from '../support.ts'

test('Claude MCP authorization, manual instructions, ACP reconfirmation, overview differences, and narrow-screen pending approval', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({
      CLAUDE_CODE_EXECUTABLE: join(dir, process.platform === 'win32' ? 'claude-agent-acp.cmd' : 'claude-agent-acp'),
      FRONT_DAY_FIXTURE_CLAUDE_MCP: '1',
      OCTODAY_TEST_OPEN_FILE: join(dir, 'opened-urls.txt'),
    }),
    preload: new URL('../fixtures/open-url.ts', import.meta.url),
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Demo', directory: h.project })
  await app.api('/config/engines/claude-default', 'PUT', {
    provider: 'claude', name: 'Claude Code', executable: h.wrappers.claude, model: '', mode: 'agent',
  })
  const open = async (locale: string, width: number) => {
    const page = await browser.newPage({ locale, viewport: { width, height: 800 } })
    page.setDefaultTimeout(10000)
    await page.goto(app.baseUrl + '/#/settings')
    await chooseSelectOption(page.getByLabel(locale === 'en' ? 'Test directory' : '连接检查目录'), project.id)
    await page.getByRole('button', { name: locale === 'en' ? 'Manage MCP' : '管理 MCP', exact: true }).click()
    await chooseSelectOption(page.getByRole('dialog').getByRole('combobox', { name: locale === 'en' ? 'MCP engine configuration' : 'MCP 引擎配置' }), 'claude-default')
    return page
  }
  const page = await open('zh-CN', 1280)
  const dialog = page.getByRole('dialog')
  const compare = dialog.getByRole('button', { name: '核对 ACP' })
  await compare.waitFor()
  assert.match(await dialog.innerText(), /\/mcp/)
  const authorize = dialog.getByRole('button', { name: '授权 calendar' })
  await authorize.waitFor()
  await authorize.click()
  await dialog.getByRole('status').filter({ hasText: 'calendar 已就绪' }).waitFor()
  assert.equal(await authorize.count(), 0)
  assert.equal(existsSync(join(h.project, 'claude-mcp-authorized.flag')), true)
  assert.match(readFileSync(join(h.dir, 'opened-urls.txt'), 'utf8'), /^https:\/\/example\.invalid\/oauth\?secret-fixture$/m)
  assert.doesNotMatch(await dialog.innerText(), /secret-fixture/)
  await unlink(join(h.project, 'opened.flag'))
  const confirmCompare = page.getByRole('dialog', { name: '核对 ACP' })
  await compare.click()
  await confirmCompare.getByRole('button', { name: '取消' }).click()
  await confirmCompare.waitFor({ state: 'detached' })
  assert.equal(existsSync(join(h.project, 'opened.flag')), false)
  await compare.click()
  await confirmCompare.getByRole('button', { name: '核对 ACP' }).click()
  await dialog.getByText('已核对临时 ACP 会话').waitFor()
  await dialog.getByRole('button', { name: '项目概览' }).click()
  await dialog.getByText('CLI 与 ACP 不一致').first().waitFor()
  await writeFile(join(h.project, 'pending.flag'), '')
  await unlink(join(h.project, 'claude-mcp-authorized.flag'))
  const english = await open('en', 375)
  const mobile = english.getByRole('dialog')
  const button = mobile.getByRole('button', { name: 'Compare ACP' })
  await button.waitFor()
  assert.ok(await button.isDisabled())
  assert.match(await mobile.innerText(), /\.mcp\.json/)
  assert.equal(await mobile.getByRole('button', { name: 'Authorize calendar' }).count(), 0)
  assert.match(await mobile.innerText(), /engine CLI in this directory/)
  assert.ok(await mobile.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
})
