import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('Cursor 进度仅折叠早期条目，保留完整下载和最终 Markdown', { timeout: 60000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '进度', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_PROGRESS_ROWS LONG_OUTPUT', start: true,
  })
  await waitForRun(app.api, run.id, 'succeeded')
  for (const [width, locale, name] of [[1280, 'zh-CN', '执行过程'], [390, 'en', 'Execution']] as const) {
    const page = await browser.newPage({ locale, viewport: { width, height: 844 } })
    page.setDefaultTimeout(8000)
    await page.goto(app.baseUrl + '/#/runs/' + run.id)
    await page.getByRole('tab', { name, exact: true }).click()
    const rows = page.locator('.agent-progress-row')
    await rows.first().waitFor()
    assert.equal(await rows.count(), 5)
    assert.match(await rows.first().innerText(), /核对第3项/)
    const progress = page.locator('.agent-progress')
    assert.notEqual(await progress.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
    assert.ok(parseFloat(await progress.evaluate(el => getComputedStyle(el).borderTopWidth)) > 0)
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
    await page.locator('.agent-progress .result-actions button').first().click()
    assert.equal(await readFile(await (await download).path(), 'utf8'), Array.from({ length: 7 }, (_, i) => '核对第' + (i + 1) + '项。').join(''))
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(value: string) { document.body.dataset.copied = value },
      } })
    })
    await page.locator('.agent-progress .result-actions button').last().click()
    assert.equal(await page.locator('body').getAttribute('data-copied'), Array.from({ length: 7 }, (_, i) => '核对第' + (i + 1) + '项。').join(''))
    await page.locator('.transcript .agent-result > .agent-result .result-actions button').last().click()
    const copied = await page.locator('body').getAttribute('data-copied') ?? ''
    assert.match(copied, /阅读结束标记/)
    assert.doesNotMatch(copied, /核对第|front-day-handoff/)
    assert.equal(await page.locator('.transcript .handoff-facts').count(), 1)
    const toggle = page.locator('.agent-progress > button')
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
