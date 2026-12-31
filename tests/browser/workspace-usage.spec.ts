import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Iteration, Project, Resource } from '../../shared/contracts.ts'
import type { WorkspaceSharing } from '../../shared/workspaces.ts'
import { browserHarness } from '../support.ts'

test('MCP usage, call records, and sharing diagnostics display stably on desktop and narrow screens', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({ USERPROFILE: join(dir, 'user'), HOME: join(dir, 'user'), CLAUDE_CONFIG_DIR: join(dir, 'user', '.claude') }),
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Usage page project', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: 'Interface iteration' })
  const resource = await app.api<Resource>('/config/resources', 'POST', {
  // '接口' is the persisted resource category enum value.
    projectId: project.id, iterationId: iteration.id, name: 'Interface resource', category: '接口', kind: 'text',
    value: 'Interface body must not appear in the call list', prompt: '', fetch: false, accountId: '',
  })
  const route = `/workspaces/${project.id}`
  await app.api(route, 'PUT', { directory: h.project, iterationId: iteration.id })
  const provision = await app.api<{ config: { mcpServers: Record<string, { url: string; headers: Record<string, string> }> } }>(`${route}/connection`, 'POST', { directory: h.project })
  const [settings] = Object.values(provision.config.mcpServers)
  const client = new Client({ name: 'browser-usage', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(settings.url), { requestInit: { headers: settings.headers } }))
  t.after(() => client.close())
  await client.callTool({ name: 'read_workspace_element', arguments: { id: resource.id } })

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/commands`)
  await page.getByRole('tab', { name: 'MCP', exact: true }).click()
  await page.getByRole('tab', { name: '使用说明', exact: true }).waitFor()
  assert.equal(await page.getByRole('tab', { name: '使用说明', exact: true }).getAttribute('aria-selected'), 'true')
  await page.getByRole('tab', { name: '使用情况', exact: true }).click()
  await page.getByRole('heading', { name: '使用情况', exact: true }).waitFor()
  await page.getByText('调用次数').first().waitFor()
  await page.getByText('Usage page project').first().waitFor()
  assert.ok(await page.getByRole('button', { name: '清空调用记录', exact: true }).isVisible())
  await page.getByRole('tab', { name: '调用记录', exact: true }).click()
  await page.locator('.workspace-call code').filter({ hasText: 'read_workspace_element' }).first().waitFor()
  await page.locator('.workspace-call-project').filter({ hasText: 'Usage page project' }).first().waitFor()
  assert.doesNotMatch(await page.locator('.mcp-guide').innerText(), /Interface body must not appear in the call list/)
  await page.locator('.workspace-call > summary').first().click()
  await page.getByText('返回正文').first().waitFor()
  await page.setViewportSize({ width: 390, height: 820 })
  assert.ok(await page.locator('.mcp-guide').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('.workspace-call-details a').filter({ hasText: 'Interface resource' }).click()
  await page.waitForURL(url => url.hash.includes(`/projects/${project.id}/iterations/${iteration.id}?section=elements&resource=${resource.id}`))
  const editor = page.getByRole('dialog', { name: '编辑要素', exact: true })
  await editor.waitFor()
  assert.match(await editor.getByLabel('文本', { exact: true }).inputValue(), /Interface body must not appear in the call list/)
  await editor.getByRole('button', { name: /关闭/ }).click()

  const owner = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  owner.setDefaultTimeout(10_000)
  await owner.goto(`${app.baseUrl}/#/projects/${project.id}`)
  await owner.getByRole('button', { name: '共享上下文', exact: true }).click()
  const dialog = owner.getByRole('dialog', { name: '共享上下文', exact: true })
  await dialog.getByText('接入状态').waitFor()
  await dialog.getByText('外部客户端未验证').waitFor()
  await dialog.getByRole('button', { name: '检查接入', exact: true }).click()
  await dialog.getByText('查看检查明细').click()
  await dialog.getByText('工具清单').waitFor()
  await dialog.getByText('上下文读取').waitFor()
  const diagnostics = await app.api<WorkspaceSharing>(route)
  assert.equal(diagnostics.diagnostics?.[0]?.actual.state, 'called')
  await owner.setViewportSize({ width: 390, height: 820 })
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(errors, [])
})
