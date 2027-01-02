import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectedOptionValue } from '../support.ts'

test('Cursor MCP overview does not scan by default, excludes archived projects, shows trust and per-service status, and supports filtering and in-place authorization', { timeout: 75_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor Demo', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const projects: Project[] = []
  for (const name of ['Alpha', 'Beta', 'Archived']) {
    const directory = join(h.project, name)
    await mkdir(directory)
    projects.push(await app.api<Project>('/config/projects', 'POST', { name, directory }))
  }
  const [alpha, beta, archived] = projects
  await app.api('/config/projects/' + archived.id, 'PATCH', { action: 'archive' })
  await writeFile(join(beta.directory, 'cursor-untrusted.flag'), '')
  await writeFile(join(alpha.directory, 'mcp-authorized.flag'), '')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(16_000)
  const scans: string[] = []
  page.on('request', req => {
    if (req.url().endsWith('/cursor-default/mcp') && req.method() === 'POST' && req.postDataJSON().checkTrust) {
      scans.push(req.postDataJSON().projectId)
    }
  })
  await page.goto(app.baseUrl + '/#/settings')
  await chooseSelectOption(page.getByRole('combobox', { name: '连接检查目录' }), alpha.id)
  await page.getByRole('button', { name: '管理 MCP', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await chooseSelectOption(dialog.getByRole('combobox', { name: 'MCP 引擎配置' }), 'cursor-default')
  const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
  await click('项目概览')
  const matrix = dialog.getByRole('table')
  const row = (name: string) => matrix.locator('tbody tr').filter({ hasText: name })
  await dialog.getByRole('status').filter({ hasText: '显示最近一次' }).waitFor()
  assert.equal(await row('Archived').count(), 0)
  assert.match(await row('Beta').innerText(), /尚未检查/)
  assert.deepEqual(scans, [])
  const layout = () => matrix.evaluate(el => {
    const rect = el.parentElement!.getBoundingClientRect()
    return [rect.top, rect.height]
  })
  await dialog.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)) })
  const desktop = await layout()
  const blank = await matrix.evaluate(node => node.parentElement!.getBoundingClientRect().height - node.getBoundingClientRect().height)
  assert.ok(blank <= 4, `matrix should not reserve blank space below rows: ${blank}`)
  const gutter = await matrix.evaluate(node => node.parentElement!.getBoundingClientRect().width - node.getBoundingClientRect().width)
  assert.ok(gutter <= 4, `matrix should not reserve a scrollbar gutter: ${gutter}`)
  await click('批量刷新')
  await row('Beta').getByText('需确认信任').waitFor()
  assert.deepEqual(await layout(), desktop)
  assert.deepEqual(scans.sort(), [alpha.id, beta.id].sort())
  await row('Alpha').getByText('已信任').waitFor()
  assert.ok(await matrix.evaluate(node => node.parentElement!.scrollWidth <= node.parentElement!.clientWidth + 1))
  const filterBox = (await dialog.getByLabel('筛选服务').boundingBox())!
  assert.ok(filterBox.width <= 221)
  const alphaTrust = row('Alpha').getByText('已信任', { exact: true })
  const betaTrust = row('Beta').getByText('需确认信任', { exact: true })
  assert.equal(await alphaTrust.getAttribute('data-status'), 'ready')
  assert.equal(await betaTrust.getAttribute('data-status'), 'required')
  assert.notEqual(await betaTrust.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
  const authButton = row('Beta').getByRole('button', { name: '为 Beta 授权 design', exact: true })
  assert.equal(await authButton.getAttribute('data-status'), 'requires_authentication')
  const pendingApproval = row('Beta').getByRole('button', { name: '待批准加载', exact: true })
  assert.equal(await pendingApproval.getAttribute('data-status'), 'unapproved')
  const checkedCell = row('Alpha').locator('th .mcp-checked')
  const checkedText = (await checkedCell.innerText()).trim()
  assert.match(checkedText, /^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
  assert.notEqual(await checkedCell.getAttribute('title'), checkedText)
  const betaName = (await row('Beta').locator('.mcp-project').boundingBox())!
  const betaRefresh = row('Beta').getByRole('button', { name: '检查 Beta', exact: true })
  const betaRefreshBox = (await betaRefresh.boundingBox())!
  assert.ok(betaRefreshBox.x >= betaName.x + betaName.width - 1)
  const betaChecked = (await row('Beta').locator('th .mcp-checked').boundingBox())!
  assert.ok(betaChecked.y >= betaName.y + betaName.height - 1)
  assert.equal(await betaRefresh.getAttribute('title'), '刷新此项目')
  await click('需确认信任')
  await dialog.getByRole('status').filter({ hasText: beta.directory }).waitFor()
  const services = dialog.getByLabel('筛选服务')
  await chooseSelectOption(services, 'design')
  await dialog.getByLabel('仅异常').check()
  assert.equal(await row('Alpha').count(), 0)
  await click('为 Beta 授权 design')
  await dialog.getByRole('status').filter({ hasText: 'design 已就绪' }).waitFor()
  assert.equal(await row('Beta').count(), 0)
  await dialog.getByLabel('仅异常').uncheck()
  await row('Beta').getByText('需确认信任').waitFor()
  await row('Beta').getByText('已就绪').waitFor()
  await page.setViewportSize({ width: 375, height: 780 })
  await dialog.getByLabel('包含归档项目').check()
  await row('Archived').waitFor()
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
  const mobile = await layout()
  await click('检查 Beta')
  await dialog.getByRole('status').filter({ hasText: '显示最近一次' }).waitFor()
  assert.deepEqual(await layout(), mobile)
  assert.equal(scans.length, 3)
  // Hold one check in flight to verify cancellation retains the first completed project.
  await writeFile(join(alpha.directory, 'mcp-failure.flag'), '')
  const gate = Promise.withResolvers<void>()
  await page.route('**/api/engines/cursor-default/mcp', async route => {
    if (route.request().method() === 'POST' && route.request().postDataJSON().projectId === beta.id) {
      await gate.promise
      await route.abort().catch(() => {})
    } else await route.continue()
  })
  await dialog.getByLabel('包含归档项目').uncheck()
  await click('批量刷新')
  try {
    await dialog.getByRole('status').filter({ hasText: '已检查 1 / 2' }).waitFor()
    await click('取消')
    await dialog.getByRole('button', { name: '批量刷新' }).waitFor()
    await row('Beta').getByText('需确认信任').waitFor()
    await row('Alpha').getByText('服务检查失败').waitFor()
    await row('Alpha').getByText('已信任').waitFor()
  } finally { gate.resolve() }
  await page.unroute('**/api/engines/cursor-default/mcp')
  await click('Beta')
  assert.equal(await selectedOptionValue(dialog.getByRole('combobox', { name: '连接检查目录' })), beta.id)
  await click('项目概览')
  await row('Beta').getByText('需确认信任').waitFor()
  assert.equal(scans.length, 5)
  const english = await browser.newPage({ locale: 'en-US', viewport: { width: 375, height: 780 } })
  english.setDefaultTimeout(12_000)
  await english.goto(app.baseUrl + '/#/settings')
  await chooseSelectOption(english.getByRole('combobox', { name: 'Test directory' }), alpha.id)
  await english.getByRole('button', { name: 'Manage MCP', exact: true }).click()
  const enDialog = english.getByRole('dialog')
  await chooseSelectOption(enDialog.getByRole('combobox', { name: 'MCP engine configuration' }), 'cursor-default')
  await enDialog.getByRole('button', { name: 'Project overview' }).click()
  await enDialog.getByRole('button', { name: 'Trust required', exact: true }).waitFor()
  await enDialog.getByText('Trusted', { exact: true }).waitFor()
  assert.equal(await enDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
})

test('project overview authorizes linked directories by their real path and covers 390px loading, empty results, and authorization not ready', { timeout: 75_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor Demo', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const realDirectory = join(h.dir, 'Real Linked Project')
  await mkdir(realDirectory)
  const linkDirectory = join(h.dir, 'linked-project')
  await symlink(realDirectory, linkDirectory, process.platform === 'win32' ? 'junction' : 'dir')
  const actual = await realpath(realDirectory)
  await app.api<Project>('/config/projects', 'POST', { name: 'Linked', directory: linkDirectory })
  const emptyDirectory = join(h.dir, 'Empty Project')
  await mkdir(emptyDirectory)
  await writeFile(join(emptyDirectory, 'mcp-empty.flag'), '')
  const empty = await app.api<Project>('/config/projects', 'POST', { name: 'Empty', directory: emptyDirectory })

  const getGate = Promise.withResolvers<void>()
  const getStarted = Promise.withResolvers<void>()
  let holdGet = true
  const logins: { directory: string; server: string; scope?: string }[] = []
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(16_000)
  await page.route('**/api/engines/cursor-default/mcp', async route => {
    const req = route.request()
    if (req.method() === 'POST') {
      const body = req.postDataJSON()
      if (body.login) logins.push(body.login)
    }
    if (req.method() === 'GET' && holdGet) {
      holdGet = false
      getStarted.resolve()
      await getGate.promise
    }
    await route.continue()
  })
  await page.goto(app.baseUrl + '/#/settings')
  await chooseSelectOption(page.getByRole('combobox', { name: '连接检查目录' }), empty.id)
  await page.getByRole('button', { name: '管理 MCP', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await chooseSelectOption(dialog.getByRole('combobox', { name: 'MCP 引擎配置' }), 'cursor-default')
  await dialog.getByText('此目录未配置 MCP 服务。').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await dialog.getByRole('button', { name: '项目概览' }).click()
  await getStarted.promise
  await dialog.getByRole('status').filter({ hasText: '正在读取 MCP 状态' }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '批量刷新' }).isDisabled(), true)
  getGate.resolve()
  await dialog.getByRole('status').filter({ hasText: '显示最近一次' }).waitFor()
  const matrix = dialog.getByRole('table')
  const row = (name: string) => matrix.locator('tbody tr').filter({ hasText: name })
  await row('Empty').getByText('未发现服务').waitFor()
  await row('Empty').getByRole('button', { name: '检查 Empty', exact: true }).click()
  await dialog.getByRole('status').filter({ hasText: '显示最近一次' }).waitFor()
  await row('Empty').getByText('未发现服务').waitFor()
  await row('Linked').getByRole('button', { name: '检查 Linked', exact: true }).click()
  await dialog.getByRole('status').filter({ hasText: '显示最近一次' }).waitFor()
  await row('Linked').getByText('已信任', { exact: true }).waitFor()
  await row('Linked').getByRole('button', { name: '为 Linked 授权 design', exact: true }).waitFor()
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await row('Linked').getByRole('button', { name: '为 Linked 授权 design', exact: true }).click()
  await dialog.getByRole('status').filter({ hasText: 'design 已就绪' }).waitFor()
  assert.equal(logins.find(item => item.server === 'design')?.directory, actual)
  assert.equal(existsSync(join(realDirectory, 'mcp-authorized.flag')), true)
  await row('Linked').getByRole('button', { name: '为 Linked 授权 calendar', exact: true }).click()
  await dialog.getByRole('status').filter({ hasText: 'calendar 尚未就绪' }).waitFor()
  assert.equal(logins.find(item => item.server === 'calendar')?.directory, actual)
  await row('Empty').getByLabel('未配置').first().waitFor()
  await row('Linked').getByRole('button', { name: 'Linked', exact: true }).click()
  await dialog.getByRole('button', { name: '授权 calendar', exact: true }).waitFor()
  const singlePath = (await dialog.locator('.mcp-directory-path').innerText()).trim()
  assert.ok(singlePath.endsWith('Real Linked Project'))
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
})
