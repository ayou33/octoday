import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('critical web reads keep the original address after failure and still prompt to check resources after execution succeeds', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    preload: new URL('../fixtures/model-options-fetch.ts', import.meta.url),
  })
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Resource downgrade', directory: h.project })
  // Chinese resource names are user content and cover CJK alert/label rendering.
  const value = 'https://design.example.invalid/page?node-id=947-3467#canvas'
  const resource = await app.api<{ id: string }>('/config/resources', 'POST', {
    projectId: project.id, name: '设计稿', category: '设计', kind: 'url', value, fetch: true, critical: true, prompt: '', accountId: '',
  })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check design draft', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const detail = await app.api<{ content: string; readError: string }>(`/runs/${run.id}/context/resource:${resource.id}?stage=0`)
  assert.equal(detail.content, value)
  assert.match(detail.readError, /网络请求失败/)
  for (const [width, locale, name] of [[1280, 'zh-CN', '关键资料待核对'], [390, 'en', 'Check key materials']] as const) {
    const page = await browser.newPage({ locale, viewport: { width, height: 844 } })
    await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
    const alert = page.getByRole('status', { name, exact: true })
    await alert.waitFor({ timeout: 8000 })
    assert.match(await alert.getAttribute('title') ?? '', /设计稿/)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.close()
  }
})

test('long execution bar warning stays stable at critical widths without oscillating', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    preload: new URL('../fixtures/model-options-fetch.ts', import.meta.url),
  })
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Warning stability', directory: h.project })
  await app.api('/config/resources', 'POST', {
    projectId: project.id, name: '设计稿·接口更新·需求地址', category: '设计', kind: 'url',
    value: 'https://design.example.invalid/page?node-id=947-3467#canvas', fetch: true, critical: true, prompt: '', accountId: '',
  })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check design draft', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1680, height: 844 } })
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.locator('.run-exec-alert').waitFor({ timeout: 8000 })
  for (const width of [1760, 1680, 1672, 1600, 1280, 390] as const) {
    await page.setViewportSize({ width, height: 844 })
    await page.locator('.run-exec-alert').waitFor()
    const samples = await page.evaluate(async () => {
      const alert = document.querySelector('.run-exec-alert')!
      const meta = document.querySelector('.run-exec-meta')
      const rows: { looping: boolean; alertWidth: number; metaWidth: number | null; headerHeight: number }[] = []
      for (let i = 0; i < 20; i++) {
        rows.push({
          looping: !!alert.querySelector('.run-exec-alert-scroll')?.classList.contains('is-looping'),
          alertWidth: Math.round(alert.getBoundingClientRect().width * 10) / 10,
          metaWidth: meta ? Math.round(meta.getBoundingClientRect().width * 10) / 10 : null,
          headerHeight: Math.round(document.querySelector('.event-panel .panel-header')!.getBoundingClientRect().height * 10) / 10,
        })
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      return rows
    })
    assert.equal(new Set(samples.map(row => row.looping)).size, 1, `looping toggled at ${width}`)
    assert.equal(new Set(samples.map(row => row.alertWidth)).size, 1, `alert width changed at ${width}`)
    assert.equal(new Set(samples.map(row => row.metaWidth)).size, 1, `meta width changed at ${width}`)
    assert.equal(new Set(samples.map(row => row.headerHeight)).size, 1, `header height changed at ${width}`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await page.close()
})

test('task execution bar separates executor and task type, and hover shows model configuration and type explanation', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t, {
    env: dir => ({ CODEX_HOME: dir, FRONT_DAY_FIXTURE_EFFORT: 'high' }),
    preload: new URL('../fixtures/model-options-fetch.ts', import.meta.url),
  })
  await app.api('/config/engines/codex-default', 'PUT', {
    name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: 'fixture-model', mode: 'agent', effort: 'high',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Execution bar project', directory: h.project })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal: 'Check execution bar hover', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded', current => !!current.attempts[0]?.[0]?.modelSettings)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(10_000)
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.locator('.event-panel .run-exec-summary').waitFor()
  assert.equal(await page.locator('.event-item.api-usage summary', { hasText: '本次模型配置' }).count(), 0)
  const metaNumeric = await page.locator('.run-exec-meta').evaluate(node => getComputedStyle(node).fontVariantNumeric)
  assert.match(metaNumeric, /tabular-nums/)
  await page.getByRole('tab', { name: '执行过程' }).click()
  const logGroup = page.locator('.transcript .system-log-group').first()
  await logGroup.waitFor()
  assert.equal(await logGroup.evaluate(el => (el as HTMLDetailsElement).open), false)
  await logGroup.locator(':scope > summary').click()
  await page.locator('.transcript .system-event').first().waitFor()
  const systemChrome = await page.locator('.transcript').evaluate(root => {
    const events = [...root.querySelectorAll('.system-event')]
    const first = events[0]
    const style = first ? getComputedStyle(first, '::before') : undefined
    const nextIsSystem = first?.nextElementSibling?.classList.contains('system-event')
    return {
      count: events.length,
      rail: style ? { content: style.content, width: style.width } : null,
      nextIsSystem: !!nextIsSystem,
    }
  })
  assert.ok(systemChrome.count > 0)
  if (systemChrome.nextIsSystem) {
    assert.equal(systemChrome.rail?.content, '""')
    assert.equal(systemChrome.rail?.width, '1px')
  }
  const fold = page.locator('.event-item > summary').first()
  if (await fold.count()) {
    const foldMarker = await fold.evaluate(node => {
      const before = getComputedStyle(node, '::before')
      const after = getComputedStyle(node, '::after')
      return { before: before.content, after: after.content }
    })
    assert.equal(foldMarker.before, 'none')
    assert.equal(foldMarker.after, 'none')
  }
  const chips = page.locator('.run-exec-chip')
  await chips.filter({ hasText: 'Codex' }).waitFor()
  await chips.filter({ hasText: '自动判断' }).waitFor()
  assert.equal(await page.locator('.run-exec-meta').textContent().then(text => text?.includes('Codex') || text?.includes('自动判断')), false)

  const executor = page.locator('.run-exec-tip').filter({ has: chips.filter({ hasText: 'Codex' }) })
  await executor.locator('.run-exec-chip').hover()
  const modelTip = executor.locator('.run-exec-tooltip')
  await modelTip.waitFor()
  const modelText = await modelTip.innerText()
  assert.match(modelText, /模型 · fixture-model/)
  assert.match(modelText, /思考强度 · 高/)
  assert.doesNotMatch(modelText, /会话返回的模型/)

  const taskType = page.locator('.run-exec-tip').filter({ has: chips.filter({ hasText: '自动判断' }) })
  await taskType.locator('.run-exec-chip').hover()
  const typeTip = taskType.locator('.run-exec-tooltip')
  await typeTip.waitFor()
  assert.match(await typeTip.innerText(), /根据目标和上下文判断任务类型/)
})

test('thinking summary shows a plain-text preview when collapsed, becomes a clear card when expanded, and avoids duplicate summaries', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Thought summary project', directory: h.project })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_THOUGHT_SUMMARY organize API conventions', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  // Fixture thought output is Chinese and is matched verbatim as localized execution output.
  await page.getByRole('tab', { name: '工具与日志', exact: true }).click()
  const thought = page.locator('.transcript details.event-thought').filter({ hasText: '思考摘要' })
  await thought.waitFor()
  assert.equal(await thought.locator(':scope > summary svg.lucide-brain').count(), 1)
  assert.equal(await thought.locator(':scope > summary .fold-chevron').count(), 1)
  assert.equal(await thought.locator(':scope > summary code').count(), 0)
  assert.equal(await thought.locator(':scope > summary').evaluate(node => getComputedStyle(node, '::before').content), 'none')
  const preview = thought.locator(':scope > summary .event-summary-text')
  assert.equal(await preview.evaluate(node => node.tagName), 'SPAN')
  assert.match(await preview.innerText(), /先核对接口定义/)
  assert.match(await preview.evaluate(node => getComputedStyle(node).fontFamily), /HarmonyOS Sans/)
  assert.notEqual(await preview.evaluate(node => getComputedStyle(node).display), 'none')
  assert.equal(await preview.evaluate(node => getComputedStyle(node).whiteSpace), 'nowrap')
  assert.equal(await preview.evaluate(node => getComputedStyle(node).overflow), 'hidden')
  assert.equal(await thought.locator(':scope > summary').evaluate(node => getComputedStyle(node).flexWrap), 'nowrap')

  await thought.locator(':scope > summary strong').click()
  const body = thought.locator('.thought-body')
  await body.waitFor()
  assert.equal(await preview.evaluate(node => getComputedStyle(node).display), 'none')
  const tool = page.locator('.transcript details.event-item:not(.event-thought)').first()
  assert.equal(await tool.count(), 1)
  await tool.locator(':scope > summary').click()
  const cardStyle = (node: Element) => {
    const style = getComputedStyle(node)
    return { width: style.borderTopWidth, kind: style.borderTopStyle, color: style.borderTopColor, shadow: style.boxShadow }
  }
  const thoughtStyle = await thought.evaluate(cardStyle)
  assert.equal(thoughtStyle.width, '1px')
  assert.equal(thoughtStyle.kind, 'solid')
  assert.equal(thoughtStyle.shadow, 'none')
  assert.deepEqual(thoughtStyle, await tool.evaluate(cardStyle))
  const bodyPadding = await body.evaluate(node => parseFloat(getComputedStyle(node).paddingLeft))
  assert.ok(bodyPadding >= 14)
  const textStyle = await body.locator('.markdown').evaluate(node => {
    const style = getComputedStyle(node)
    return { fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight) }
  })
  assert.ok(textStyle.fontSize <= 13)
  assert.ok(textStyle.lineHeight / textStyle.fontSize >= 1.6)
  const paragraphs = body.locator('.markdown p')
  assert.equal(await paragraphs.count(), 2)
  assert.match(await paragraphs.first().innerText(), /先核对接口定义，再整理项目规范。/)
  assert.match(await paragraphs.last().innerText(), /确认输出文档结构。/)
  assert.ok(await paragraphs.last().evaluate(node => parseFloat(getComputedStyle(node).marginTop) > 0))

  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('execution process final reply title offers icon download and copy actions on the right', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Reply actions project', directory: h.project })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check reply actions', start: true,
  })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.getByRole('tab', { name: '执行过程', exact: true }).click()
  const actions = page.locator('.transcript .agent-reply-head .result-actions')
  await actions.waitFor()
  assert.equal(await page.locator('.transcript .agent-reply-title').count(), 1)
  const download = actions.getByRole('button', { name: '下载回复', exact: true })
  const copy = actions.getByRole('button', { name: '复制回复', exact: true })
  assert.equal(await download.getAttribute('title'), '下载回复')
  assert.equal(await copy.getAttribute('title'), '复制回复')
  assert.equal((await download.innerText()).trim(), '')
  assert.equal((await copy.innerText()).trim(), '')
  assert.equal(await download.locator('svg.lucide-download').count(), 1)
  assert.equal(await copy.locator('svg.lucide-copy').count(), 1)

  const [fileDownload] = await Promise.all([page.waitForEvent('download'), download.click()])
  assert.equal(fileDownload.suggestedFilename(), '回复.md')
  await copy.click()
  await copy.locator('svg.lucide-check').waitFor()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Cursor 结果 · 已处理/)

  await page.setViewportSize({ width: 390, height: 760 })
  await actions.waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

async function assertInlineReplyActions(result: import('playwright-core').Locator) {
  assert.equal(await result.locator('.agent-reply-head').count(), 0)
  const actions = result.locator(':scope > .result-actions')
  const markdown = result.locator(':scope > .markdown')
  await actions.waitFor()
  assert.equal(await markdown.locator('.result-actions').count(), 0)
  const download = actions.getByRole('button', { name: '下载回复', exact: true })
  const copy = actions.getByRole('button', { name: '复制回复', exact: true })
  assert.equal(await download.getAttribute('title'), '下载回复')
  assert.equal(await copy.getAttribute('title'), '复制回复')
  const [resultBox, actionBox, markdownBox] = await Promise.all([result, actions, markdown].map(item => item.evaluate(el => {
    const box = el.getBoundingClientRect()
    return { top: box.top, right: box.right, bottom: box.bottom }
  })))
  assert.ok(actionBox.top <= markdownBox.top + 2)
  assert.ok(Math.abs(actionBox.right - resultBox.right) <= 2)
  assert.ok(actionBox.bottom <= markdownBox.top + 32)
  const align = await result.evaluate(node => {
    const first = node.querySelector('.markdown > :first-child')
    if (!first) return null
    const range = document.createRange()
    range.selectNodeContents(first)
    const line = range.getClientRects()[0]
    const actions = node.querySelector(':scope > .result-actions')!.getBoundingClientRect()
    const icon = node.closest('.message-card')?.querySelector('.message-agent-icon svg')?.getBoundingClientRect()
    return {
      lineCenter: line ? line.top + line.height / 2 : null,
      actionCenter: actions.top + actions.height / 2,
      iconCenter: icon ? icon.top + icon.height / 2 : null,
    }
  })
  assert.ok(align?.lineCenter != null)
  assert.ok(Math.abs(align.lineCenter - align.actionCenter) <= 2)
  if (align.iconCenter != null) assert.ok(Math.abs(align.iconCenter - align.actionCenter) <= 2)
  return { actions, download, copy }
}

test('Agent output without execution progress styling places download and copy at the top right of the body', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Plain output actions', directory: h.project })
  const created = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_PROGRESS_HOLD', start: true,
  })
  await waitForRun(app.api, created.id, 'running', current => !!current.attempts[0]?.[0]?.sessionId)
  await app.api(`/runs/${created.id}/followup`, 'POST', { text: 'Additional instruction', delivery: 'next' })
  const run = await waitForRun(app.api, created.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`${app.baseUrl}/#/runs/${run.id}`)
  await page.getByRole('tab', { name: '执行过程', exact: true }).click()
  await page.locator('.transcript .agent-reply-head .result-actions').waitFor()
  assert.equal(await page.locator('.transcript .agent-result.has-inline-actions').count(), 0)
  await page.getByRole('button', { name: '整个尝试', exact: true }).click()
  const timelineResult = page.locator('.transcript .agent-result.has-inline-actions').first()
  await timelineResult.waitFor()
  const timelineActions = await assertInlineReplyActions(timelineResult)
  const [fileDownload] = await Promise.all([page.waitForEvent('download'), timelineActions.download.click()])
  assert.equal(fileDownload.suggestedFilename(), '回复.md')
  await timelineActions.copy.click()
  await timelineActions.copy.locator('svg.lucide-check').waitFor()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /核对完成。/)
  assert.equal(await page.locator('.transcript .agent-reply-head .result-actions').count(), 1)

  await page.getByRole('tab', { name: '任务概览', exact: true }).click()
  const overviewResult = page.locator('.conversation-evidence .agent-result.has-inline-actions').first()
  await overviewResult.waitFor()
  await assertInlineReplyActions(overviewResult)

  await page.setViewportSize({ width: 390, height: 760 })
  await overviewResult.locator(':scope > .result-actions').waitFor()
  const narrow = await Promise.all([overviewResult, overviewResult.locator(':scope > .result-actions')].map(item => item.evaluate(el => {
    const box = el.getBoundingClientRect()
    return { right: box.right }
  })))
  assert.ok(Math.abs(narrow[1].right - narrow[0].right) <= 2)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})
