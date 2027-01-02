import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Resource, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun, chooseSelectOption } from '../support.ts'

// Runs under zh-CN: localized selectors and expected Chinese product copy stay unchanged to cover Chinese UI behavior; Chinese fixture values remain persisted user content.
test('Task context de-emphasizes resource entries, compacts read records, and distinguishes record fold levels', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const missingSource = createServer((_, res) => {
    res.writeHead(500)
    res.end()
  })
  missingSource.listen(0, '127.0.0.1')
  await once(missingSource, 'listening')
  t.after(() => missingSource.close())
  const address = missingSource.address()
  assert.ok(address && typeof address !== 'string')
  await app.api('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '上下文布局项目', directory: h.project })
  await mkdir(join(h.project, 'reference'))
  await mkdir(join(h.project, 'missing-dir'))
  await writeFile(join(h.project, 'reference', 'reference.md'), '外部参考正文')
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '外部参考', category: '参考', kind: 'file', value: 'reference/reference.md', fetch: false, accountId: '', prompt: '',
  })
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '设计稿', category: '设计', kind: 'url',
    value: `http://127.0.0.1:${address.port}/design?node-id=1`, fetch: true, critical: true, accountId: '', prompt: '',
  })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_CONTEXT_READS', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.getByRole('tab', { name: '任务上下文', exact: true }).click()

  const accordion = page.locator('.run-context-accordion')
  await accordion.waitFor()
  assert.equal(await page.locator('.run-context-links').count(), 0)
  const contextScope = accordion.locator(':scope > details.event-item').first()
  const contextSummary = contextScope.locator(':scope > summary')
  assert.match(await contextSummary.locator(':scope > span').first().innerText(), /要素来源与适用阶段 · 2 项/)
  assert.equal(await contextSummary.locator('.context-summary-actions').count(), 0)
  await contextSummary.getByText(/要素来源与适用阶段/).click()
  const projectLink = contextScope.locator('.scope-group-row .context-summary-actions').getByRole('link', { name: '打开项目要素', exact: true })
  await projectLink.waitFor()
  assert.match((await projectLink.getAttribute('href')) ?? '', /#\/projects\/.+\?section=elements$/)
  assert.equal(await contextScope.locator('table.scope-table > thead').count(), 1)
  assert.equal(await contextScope.locator('.scope-group-row').count(), 1)
  const resourceRows = contextScope.locator('.scope-group > tr:not(.scope-group-row)')
  assert.equal(await resourceRows.count(), 2)
  const referenceRow = resourceRows.filter({ hasText: '外部参考' })
  assert.equal(await referenceRow.locator('.scope-resource-head').evaluate(node => getComputedStyle(node).display), 'flex')
  assert.deepEqual(await referenceRow.locator('.scope-tag').allInnerTexts(), ['参考'])
  const designRow = resourceRows.filter({ hasText: '设计稿' })
  assert.deepEqual(await designRow.locator('.scope-tag').allInnerTexts(), ['设计', '关键资料'])
  assert.ok(await designRow.locator('.scope-note').count() === 0)
  const defaults = contextScope.locator('.scope-use-default.chip')
  assert.equal(await defaults.count(), 2)
  assert.match(await defaults.first().innerText(), /默认使用/)
  assert.equal(await defaults.first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)')
  assert.equal(await contextScope.locator('.scope-use-included.chip').count(), 0)
  const scopeOpen = await contextScope.evaluate(node => (node as HTMLDetailsElement).open)
  await page.evaluate(() => document.addEventListener('click', event => event.preventDefault(), { once: true, capture: true }))
  await projectLink.click()
  assert.equal(await contextScope.evaluate(node => (node as HTMLDetailsElement).open), scopeOpen)
  assert.equal(await accordion.locator(':scope > details > summary .disclosure-chevron').count(), 0)
  const summaries = await accordion.locator(':scope > details.event-item > summary').evaluateAll(nodes => nodes.map(node => ({
    before: getComputedStyle(node, '::before').content,
    after: getComputedStyle(node, '::after').content,
    chevrons: node.querySelectorAll(':scope > .fold-chevron').length,
    background: getComputedStyle(node).backgroundColor,
    radius: getComputedStyle(node).borderTopLeftRadius,
  })))
  assert.ok(summaries.length >= 3 && summaries.every(item => item.before === 'none' && item.after === 'none' && item.chevrons === 1))
  assert.ok(summaries.every(item => item.background !== 'rgba(0, 0, 0, 0)' && parseFloat(item.radius) > 0))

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
  assert.match(await reference.innerText(), /资料链接/)
  assert.match(await reference.innerText(), /正文 0/)
  assert.match(await reference.innerText(), /路径或目录 1/)
  assert.doesNotMatch(await reference.innerText(), /失败/)
  assert.equal(await reference.locator('.context-read-stat.is-zero').count(), 1)
  assert.equal(await reference.locator('.context-read-stat.is-failed').count(), 0)
  const design = items.filter({ hasText: '设计稿' })
  assert.match(await design.innerText(), /关键资料/)
  assert.match(await design.innerText(), /未能读取正文/)
  assert.match(await design.innerText(), /失败 1/)

  const submitted = page.locator('.run-context details.event-item--record').filter({ hasText: '本次提交的资料明细' })
  await submitted.locator('.prompt-context-open').first().waitFor()
  assert.ok(await submitted.locator('.prompt-context-open').count() >= 2)
  const openReference = submitted.locator('.prompt-context-open[aria-label="打开资料：外部参考"]')
  assert.equal(await openReference.locator('svg').count(), 1)
  assert.equal(await openReference.getAttribute('target'), '_blank')
  assert.match((await openReference.getAttribute('href')) ?? '', /\/api\/runs\/.+\/context\/resource%3A.+\?stage=0$/)
  assert.ok((await submitted.locator('.prompt-context-table').allInnerTexts()).every(text => !text.includes('打开资料')))
  // Check the Chinese evidence filters without requesting resource content.
  const evidenceFilter = submitted.getByLabel('筛选上下文')
  await chooseSelectOption(evidenceFilter, 'reference')
  assert.equal(await submitted.locator('.prompt-context-table tbody tr').count(), 1)
  assert.match(await submitted.locator('.prompt-context-table').innerText(), /外部参考/)
  await chooseSelectOption(evidenceFilter, 'issues')
  assert.match((await submitted.locator('.prompt-context-table').allInnerTexts()).join(' '), /设计稿/)
  await chooseSelectOption(evidenceFilter, 'all')
  const sentPrompt = page.locator('.run-context details.event-item--record').filter({ hasText: '本次发送给 Agent 的提示词' })
  assert.equal(await sentPrompt.count(), 1)
  const sentPromptSummary = sentPrompt.locator(':scope > summary')
  assert.equal(await sentPrompt.evaluate(node => (node as HTMLDetailsElement).open), false)
  assert.equal(await sentPromptSummary.locator('.context-summary-actions button').count() >= 1, true)
  assert.equal(await page.locator('.run-context-improvements').count(), 0)
  await sentPromptSummary.getByText('本次发送给 Agent 的提示词', { exact: true }).click()
  const sentPre = sentPrompt.locator(':scope > pre')
  await sentPre.waitFor()
  const promptStyle = await sentPre.evaluate(node => {
    const style = getComputedStyle(node)
    return { fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight), background: style.backgroundColor, fontFamily: style.fontFamily }
  })
  assert.ok(promptStyle.fontSize <= 12)
  assert.ok(promptStyle.lineHeight / promptStyle.fontSize >= 1.6)
  assert.notEqual(promptStyle.background, 'rgba(0, 0, 0, 0)')
  assert.match(promptStyle.fontFamily, /HarmonyOS Sans/)

  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('Resource read failures emphasize failure counts, and no warning appears when no critical resource gap exists', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '读取失败项目', directory: h.project })
  await mkdir(join(h.project, 'missing-dir'))
  await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, name: '缺失资料', category: '参考', kind: 'url', value: 'http://127.0.0.1:9/missing', fetch: true, accountId: '', prompt: '',
  })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_CONTEXT_FAIL', start: true,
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

test('Review evidence locates the stage and attempt by source, and viewing evidence neither reads content nor rewrites records', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const missingSource = createServer((_, res) => { res.writeHead(500); res.end() })
  missingSource.listen(0, '127.0.0.1')
  await once(missingSource, 'listening')
  t.after(() => missingSource.close())
  const address = missingSource.address()
  assert.ok(address && typeof address !== 'string')
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '依据证据项目', directory: h.project })
  const rule = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '退款规范', category: '需求', kind: 'text',
    value: '退款期限为 14 天', prompt: '', fetch: false, accountId: '' })
  const missing = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '缺失资料', category: '参考', kind: 'url',
    value: `http://127.0.0.1:${address.port}/missing`, prompt: '', fetch: true, critical: true, accountId: '' })
  const itemA = randomUUID(), itemB = randomUUID()
  const created = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: 'FIXTURE_CONTEXT_READS 核对退款规范',
    reviewItems: [{ id: itemA, text: '退款规则符合要求', resourceId: rule.id }, { id: itemB, text: '缺失资料已核对', resourceId: missing.id }] })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  await app.api(`/runs/${run.id}/review/${itemA}`, 'POST', { revision: (await app.api<Run>(`/runs/${run.id}`)).revision!, status: 'failed', cause: 'missing' })
  await app.api(`/runs/${run.id}/review/${itemB}`, 'POST', { revision: (await app.api<Run>(`/runs/${run.id}`)).revision!, status: 'failed', cause: 'unread' })
  const before = await app.api<Run>(`/runs/${run.id}`)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const detailRequests: string[] = []
  page.on('request', request => { if (/\/api\/runs\/[^/]+\/context\//.test(request.url())) detailRequests.push(request.url()) })
  await page.goto(`${app.baseUrl}/#/runs/${run.id}?review=1`)
  const basis = page.locator('.review-basis')
  await basis.first().waitFor()
  const delivered = basis.filter({ hasText: '退款规范' }).first()
  assert.match(await delivered.locator('.review-basis-summary').innerText(), /正文随提示词发送 · 受控读取已返回正文/)
  await delivered.getByText('资料已送达，但验收未通过；请核对交付是否遵循了要求', { exact: true }).waitFor()
  const failed = basis.filter({ hasText: '缺失资料' }).first()
  await failed.getByText(/资料受控读取失败/).waitFor()
  const sourceHref = await delivered.getByRole('link', { name: '退款规范', exact: true }).getAttribute('href')
  assert.equal(sourceHref, `#/projects/${project.id}?section=elements&resource=${rule.id}`)
  await failed.locator('.review-basis-details > summary').click()
  await failed.getByText(/第 1 次尝试/).first().waitFor()
  const failedHref = await failed.getByRole('link', { name: '查看该阶段与尝试的上下文' }).first().getAttribute('href')
  assert.equal(failedHref, `#/runs/${run.id}?stage=0&attempt=1&execution=context`)
  assert.equal(detailRequests.length, 0)
  const after = await app.api<Run>(`/runs/${run.id}`)
  assert.deepEqual(after.attempts[0][0].materialAccess, before.attempts[0][0].materialAccess)
  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await failed.getByRole('link', { name: '查看该阶段与尝试的上下文' }).first().click()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.waitForURL(url => url.hash === `#/runs/${run.id}?stage=0&attempt=1&execution=context`)
  await page.getByRole('tab', { name: '任务上下文', selected: true }).waitFor()
  assert.equal(detailRequests.length, 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
})
