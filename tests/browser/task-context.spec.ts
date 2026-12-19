import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Resource, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('任务上下文弱化资料入口、压缩读取记录并区分记录折叠层级', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    preload: new URL('../fixtures/model-fetch.ts', import.meta.url),
  })
  const missingSource = createServer((_, res) => {
    res.writeHead(500)
    res.end()
  })
  missingSource.listen(0, '127.0.0.1')
  await once(missingSource, 'listening')
  t.after(() => missingSource.close())
  const address = missingSource.address()
  assert.ok(address && typeof address !== 'string')
  await app.api('/model-apis/deepseek', 'PUT', { model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '上下文布局项目', directory: h.project })
  await mkdir(join(h.project, 'reference'))
  await mkdir(join(h.project, 'missing-dir'))
  await writeFile(join(h.project, 'reference', 'reference.md'), '外部参考正文')
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '外部参考', category: '参考', kind: 'file', value: 'reference', fetch: false, accountId: '', prompt: '',
  })
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '设计稿', category: '设计', kind: 'url',
    value: `http://127.0.0.1:${address.port}/design?node-id=1`, fetch: true, critical: true, accountId: '', prompt: '',
  })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'api:deepseek', goal: 'FIXTURE_LINKED_RESOURCE', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.getByRole('tab', { name: '任务上下文', exact: true }).click()

  const links = page.locator('.run-context-links')
  await links.getByRole('link', { name: '打开项目要素', exact: true }).waitFor()
  assert.ok(['flex-end', 'flow-end'].includes(await links.evaluate(node => getComputedStyle(node).justifyContent)))
  assert.equal(await links.locator('a.button.plain').count(), 1)

  const reads = page.locator('.run-context details.event-item--record').filter({ hasText: '资料读取记录' })
  const readsSummary = reads.locator('> summary')
  await readsSummary.waitFor()
  assert.match(await readsSummary.innerText(), /资料读取记录/)
  assert.match(await readsSummary.innerText(), /1 项关键资料无正文读取记录/)
  assert.equal(await readsSummary.locator('.context-read-dot').count(), 1)
  await readsSummary.click()
  const hint = reads.locator('.context-reads-hint')
  assert.ok(await hint.evaluate(node => parseFloat(getComputedStyle(node).fontSize) <= 11.5))
  assert.ok(await reads.locator('.context-reads').evaluate(node => parseFloat(getComputedStyle(node).paddingLeft) > 0))
  const items = reads.locator('.context-read-item')
  assert.equal(await items.count(), 2)
  assert.ok(await items.first().evaluate(node => parseFloat(getComputedStyle(node).borderBottomWidth) > 0))
  assert.equal(await items.last().evaluate(node => getComputedStyle(node).borderBottomWidth), '0px')
  const reference = items.filter({ hasText: '外部参考' })
  assert.match(await reference.innerText(), /厂商 API 工具/)
  assert.match(await reference.innerText(), /正文 1/)
  assert.match(await reference.innerText(), /路径或目录 0/)
  assert.doesNotMatch(await reference.innerText(), /失败/)
  assert.equal(await reference.locator('.context-read-stat.is-zero').count(), 1)
  assert.equal(await reference.locator('.context-read-stat.is-failed').count(), 0)
  const design = items.filter({ hasText: '设计稿' })
  assert.match(await design.innerText(), /关键资料/)
  assert.match(await design.innerText(), /未能读取正文/)
  assert.match(await design.innerText(), /无详情请求记录/)

  const submitted = page.locator('.run-context details.event-item--record').filter({ hasText: '本次提交的资料明细' })
  await submitted.locator('.prompt-context-open').first().waitFor()
  assert.ok(await submitted.locator('.prompt-context-open').count() >= 2)
  const openReference = submitted.locator('.prompt-context-open[aria-label="打开资料：外部参考"]')
  assert.equal(await openReference.locator('svg').count(), 1)
  assert.equal(await openReference.getAttribute('target'), '_blank')
  assert.match((await openReference.getAttribute('href')) ?? '', /\/api\/runs\/.+\/context\/resource%3A.+\?stage=0$/)
  assert.ok((await submitted.locator('.prompt-context-table').allInnerTexts()).every(text => !text.includes('打开资料')))
  const sentPrompt = page.locator('.run-context details.event-item--record').filter({ hasText: '本次发送给 Agent 的提示词' })
  assert.equal(await sentPrompt.count(), 1)

  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('资料读取失败时突出失败次数，无关键资料缺口时不显示告警', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    preload: new URL('../fixtures/model-fetch.ts', import.meta.url),
  })
  await app.api('/model-apis/deepseek', 'PUT', { model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '读取失败项目', directory: h.project })
  await mkdir(join(h.project, 'missing-dir'))
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '缺失资料', category: '参考', kind: 'file', value: 'missing-dir', fetch: false, accountId: '', prompt: '',
  })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'api:deepseek', goal: 'FIXTURE_CONTEXT_FAIL', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.getByRole('tab', { name: '任务上下文', exact: true }).click()
  const reads = page.locator('.run-context details.event-item--record').filter({ hasText: '资料读取记录' })
  const summary = reads.locator('> summary')
  await summary.waitFor()
  assert.equal((await summary.innerText()).trim(), '资料读取记录')
  assert.equal(await reads.locator('.context-read-warning').count(), 0)
  await summary.click()
  const item = reads.locator('.context-read-item').filter({ hasText: '缺失资料' })
  const failed = item.locator('.context-read-stat.is-failed')
  await failed.waitFor()
  assert.equal((await failed.innerText()).trim(), '失败 1')
  assert.match(await item.innerText(), /正文 0/)
  assert.match(await item.innerText(), /路径或目录 0/)
})
