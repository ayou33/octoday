import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('streaming formatted reply renders in its final reply position and only the title changes when it finishes', { timeout: 60000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Reply', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_REPLY_HOLD', start: true,
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 844 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  await page.getByRole('tab', { name: '执行过程', exact: true }).click()
  const title = page.locator('.transcript .agent-reply-title')
  await title.filter({ hasText: '回复中' }).waitFor()
  const reply = page.locator('.transcript > .message-card').filter({ has: page.locator('.agent-reply') })
  const measure = () => reply.evaluate(card => {
    const text = card.querySelector('.markdown')!
    return { top: card.getBoundingClientRect().top, fontSize: getComputedStyle(text).fontSize, lineHeight: getComputedStyle(text).lineHeight }
  })
  const before = await measure()
  assert.equal(await page.locator('.agent-progress-row').count(), 2)
  assert.equal(await page.locator('.agent-progress-row').filter({ hasText: '已修复跳变' }).count(), 0)
  assert.equal(await reply.locator('.result-actions').count(), 0)
  assert.equal(await page.getByText('最终回复', { exact: true }).count(), 0)
  await title.filter({ hasText: '最终回复' }).waitFor({ timeout: 20000 })
  await waitForRun(app.api, run.id, 'succeeded')
  assert.deepEqual(await measure(), before)
  assert.equal(await reply.locator('.result-actions').count(), 1)
  assert.match(await reply.innerText(), /结束后只换标题/)
  assert.equal(await page.locator('.agent-progress-row').count(), 2)
})

test('a single progress item during execution still uses the execution timeline layout', { timeout: 60000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Single progress', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_PROGRESS_HOLD', start: true,
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 844 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  await page.getByRole('tab', { name: '执行过程', exact: true }).click()
  const rows = page.locator('.agent-progress-row')
  await rows.filter({ hasText: '先核对资料索引' }).waitFor()
  assert.equal(await rows.count(), 1)
  assert.equal((await page.locator('.agent-progress-count').innerText()).trim(), '1 条')
  assert.equal(await page.locator('.agent-progress.is-live').count(), 1)
  assert.equal(await page.locator('.transcript > .message-card .result-actions').count(), 1)
  assert.equal(await page.locator('.agent-progress-head .result-actions').count(), 1)
  const top = await page.locator('.agent-progress').evaluate(el => el.getBoundingClientRect().top)
  await page.locator('.agent-reply-title').filter({ hasText: '最终回复' }).waitFor({ timeout: 20000 })
  assert.equal(await rows.count(), 1)
  assert.equal(await page.locator('.agent-progress.is-live').count(), 0)
  assert.equal(await page.locator('.agent-progress').evaluate(el => el.getBoundingClientRect().top), top)
})

test('Cursor progress collapses only earlier entries while keeping full download and final Markdown', { timeout: 60000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Progress', directory: h.project })
  // The fixture streams Chinese transcript text, asserted verbatim as localized execution output.
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_PROGRESS_ROWS LONG_OUTPUT', start: true,
  })
  await waitForRun(app.api, run.id, 'succeeded')
  for (const [width, locale, name] of [[1280, 'zh-CN', '执行过程'], [390, 'en', 'Execution']] as const) {
    const page = await browser.newPage({ locale, viewport: { width, height: 844 } })
    page.setDefaultTimeout(8000)
    await page.goto(app.baseUrl + '/#/runs/' + run.id)
    const executionTab = page.getByRole('tab', { name, exact: true })
    await executionTab.waitFor()
    assert.equal(await executionTab.getAttribute('aria-selected'), 'true')
    assert.deepEqual((await page.locator('.run-toolbar [role="tab"]').allInnerTexts()).slice(0, 2),
      locale === 'zh-CN' ? ['执行过程', '任务概览'] : ['Execution', 'Overview'])
    const finalReply = page.locator('.transcript [data-final-reply]')
    await finalReply.waitFor()
    const anchored = await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>('.output-viewport')!
      const reply = document.querySelector<HTMLElement>('.transcript [data-final-reply]')!
      return { offset: Math.round(reply.getBoundingClientRect().top - viewport.getBoundingClientRect().top), scrollTop: viewport.scrollTop }
    })
    assert.ok(anchored.scrollTop > 0)
    assert.ok(Math.abs(anchored.offset) <= 2, `final reply offset ${anchored.offset}`)
    await executionTab.click()
    const rows = page.locator('.agent-progress-row')
    await rows.first().waitFor()
    assert.equal(await rows.count(), 5)
    const logGroup = page.locator('.system-log-group')
    await logGroup.waitFor()
    assert.equal(await logGroup.evaluate(el => (el as HTMLDetailsElement).open), false)
    const logSummary = await logGroup.locator(':scope > summary').innerText()
    assert.match(logSummary, /Cursor/)
    assert.match(logSummary, /第 1 次尝试/)
    const input = page.locator('.transcript > .transcript-input')
    assert.equal(await input.count(), 1)
    assert.equal(await input.evaluate(el => (el as HTMLDetailsElement).open), false)
    const [inputStyle, logStyle] = await Promise.all([input, logGroup].map(item => item.locator(':scope > summary').evaluate(el => {
      const style = getComputedStyle(el)
      return { background: style.backgroundColor, color: style.color, fontSize: style.fontSize, padding: style.padding }
    })))
    assert.deepEqual(inputStyle, logStyle)
    assert.equal(await input.evaluate(el => getComputedStyle(el).borderTopWidth), '0px')
    await logGroup.locator(':scope > summary').click()
    assert.equal(await logGroup.evaluate(el => (el as HTMLDetailsElement).open), true)
    assert.ok(await logGroup.locator('.system-event').count() >= 3)
    assert.match(await rows.first().innerText(), /核对第3项/)
    const progress = page.locator('.agent-progress')
    assert.equal(await progress.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
    assert.equal(await progress.evaluate(el => getComputedStyle(el).borderTopWidth), '0px')
    assert.equal((await progress.locator('.agent-progress-title').innerText()).trim() !== '', true)
    assert.equal((await progress.locator('.agent-progress-count').innerText()).trim() !== '', true)
    assert.equal(await progress.locator('.agent-progress-node').count(), 5)
    const railAlign = await rows.evaluateAll(nodes => nodes.slice(0, -1).map(row => {
      const node = row.querySelector('.agent-progress-node')!.getBoundingClientRect()
      const box = row.getBoundingClientRect()
      const before = getComputedStyle(row, '::before')
      const shift = before.transform === 'none' ? 0 : new DOMMatrix(before.transform).m41
      const lineCenter = box.left + Number.parseFloat(before.left) + Number.parseFloat(before.width) / 2 + shift
      return Math.abs(lineCenter - (node.left + node.width / 2))
    }))
    assert.ok(railAlign.every(delta => delta <= 0.3), `progress rail offset ${railAlign.join(',')}`)
    const rowColors = await rows.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color))
    assert.equal(rowColors[0], rowColors.at(-1))
    assert.equal(await progress.evaluate(el => el.classList.contains('is-live')), false)
    const nodeShadows = await progress.locator('.agent-progress-node').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).boxShadow))
    assert.deepEqual(new Set(nodeShadows), new Set(['none']))
    for (const title of ['.agent-progress-title', '.agent-reply-title']) {
      const offset = await page.locator('.transcript > .message-card').filter({ has: page.locator(title) }).evaluate((card, selector) => {
        const center = (el: Element) => { const box = el.getBoundingClientRect(); return box.top + box.height / 2 }
        return Math.abs(center(card.querySelector('.message-agent-icon svg')!) - center(card.querySelector(selector)!))
      }, title)
      assert.ok(offset <= 1, `${title} icon offset ${offset}`)
    }
    assert.ok(await rows.first().locator('.markdown').evaluate(el => parseFloat(getComputedStyle(el).fontSize) <= 12.5))
    const stamps = await rows.locator('time').evaluateAll(nodes => nodes.map(node => ({
      text: node.textContent?.trim() ?? '', dot: !!node.querySelector('.agent-progress-dot'),
    })))
    assert.match(stamps[0].text, /^\d{2}:\d{2}(?: [AP]M)?$/)
    let previous = ''
    for (const stamp of stamps) {
      if (stamp.text) {
        assert.notEqual(stamp.text, previous)
        previous = stamp.text
      } else assert.equal(stamp.dot, true)
    }
    const download = page.waitForEvent('download')
    const progressDownload = page.locator('.agent-progress .result-actions button').first()
    const progressCopy = page.locator('.agent-progress .result-actions button').last()
    assert.ok(await progressDownload.getAttribute('title'))
    assert.ok(await progressCopy.getAttribute('title'))
    assert.equal(await progressDownload.locator('svg.lucide-download').count(), 1)
    await progressDownload.click()
    assert.equal(await readFile(await (await download).path(), 'utf8'), Array.from({ length: 7 }, (_, i) => '核对第' + (i + 1) + '项。').join(''))
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(value: string) { document.body.dataset.copied = value },
      } })
    })
    const copyBox = await progressCopy.boundingBox()
    await progressCopy.click()
    assert.equal(await page.locator('body').getAttribute('data-copied'), Array.from({ length: 7 }, (_, i) => '核对第' + (i + 1) + '项。').join(''))
    await progressCopy.locator('svg.lucide-check').waitFor()
    assert.equal((await progressCopy.boundingBox())?.width, copyBox?.width)
    assert.equal((await progressCopy.boundingBox())?.height, copyBox?.height)
    const replyActions = page.locator('.transcript .agent-reply-head .result-actions')
    assert.equal(await replyActions.count(), 1)
    const cards = page.locator('.transcript > .message-card')
    assert.equal(await cards.count(), 2)
    assert.equal(await cards.first().locator('.agent-progress').count(), 1)
    assert.equal(await cards.first().locator('.agent-reply-head').count(), 0)
    assert.equal(await cards.last().locator('.agent-progress').count(), 0)
    assert.equal(await cards.last().locator('.agent-reply-head').count(), 1)
    assert.equal((await page.locator('.transcript .agent-reply-title').innerText()).trim() !== '', true)
    await replyActions.locator('button').last().click()
    const copied = await page.locator('body').getAttribute('data-copied') ?? ''
    assert.match(copied, /阅读结束标记/)
    assert.doesNotMatch(copied, /核对第|front-day-handoff/)
    assert.equal(await page.locator('.transcript .handoff-facts').count(), 1)
    const toggle = page.locator('.agent-progress-toggle')
    assert.equal((await toggle.boundingBox())?.height, 24)
    await toggle.click()
    assert.equal((await toggle.boundingBox())?.height, 24)
    assert.equal(await rows.count(), 7)
    await toggle.click()
    assert.equal(await rows.count(), 5)
    assert.equal(await page.locator('.transcript .agent-result table').count(), 1)
    assert.equal(await page.locator('.transcript .agent-result li').count(), 1)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.close()
  }
})

test('sensitive access records can expand to show the process while preserving redaction boundaries', { timeout: 60000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await api<Project>('/config/projects', 'POST', { name: 'Scope', directory: h.project })
  await api('/config/resources', 'POST', { name: 'Scoped resource', projectId: project.id, kind: 'text',
  // '参考' is the persisted resource category enum value.
    fetch: false, accountId: '', prompt: '', value: 'authorized fixture', category: '参考' })
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    goal: 'CHECK_CONTEXT_SCOPE', start: true, approvalMode: 'auto-approve' })
  const pending = (await waitForRun(api, run.id, 'waiting_approval')).pending[0]
  await api('/runs/' + run.id + '/interactions/' + pending.id, 'POST', { choice: 'one' })
  await waitForRun(api, run.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(6000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  await page.getByRole('tab', { name: '执行过程', exact: true }).click()
  const group = page.locator('.system-log-group').filter({ hasText: '敏感访问记录' })
  const summary = group.locator('summary')
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 844 })
    assert.match(await summary.innerText(), /本次允许/)
    assert.equal(await group.locator('dl').first().isVisible(), false)
    await summary.click()
    const text = await group.innerText()
    assert.match(text, /等待确认.*文件访问.*授权模式/s)
    assert.ok(text.includes(pending.id))
    assert.ok(text.includes('.env.local'))
    assert.doesNotMatch(text, /fixture-never-visible/)
    assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await summary.click()
  }
})
