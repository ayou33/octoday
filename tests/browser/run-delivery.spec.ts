import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Project, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun, chooseSelectOption } from '../support.ts'

test('live facts keep the bar stable and yield to an actionable delivery across widths', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Summary', directory: h.project })
  // Verify both Chinese and English labels at desktop and phone widths.
  for (const [width, locale, button] of [[1280, 'zh-CN', '确认交付'], [390, 'en', 'Review delivery']] as const) {
    const page = await browser.newPage({ locale, viewport: { width, height: 900 } })
    page.setDefaultTimeout(9000)
    const item = randomUUID()
    const run = await app.api<Run>('/runs', 'POST', {
      requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'FIXTURE_REPLY_HOLD',
      reviewItems: [{ id: item, text: 'Check result' }],
    })
    await page.goto(app.baseUrl + '/#/runs/' + run.id)
    const fact = page.locator('.run-fact')
    await fact.filter({ hasText: /输出回复|Reply output/ }).waitFor()
    const bar = page.locator('.run-exec-summary')
    const before = await bar.boundingBox()
    const meta = page.locator('.run-exec-meta')
    const anchor = await meta.boundingBox()
    await page.waitForFunction(label => document.querySelector('.run-fact')?.textContent !== label, await fact.textContent())
    assert.deepEqual(await meta.boundingBox(), anchor)
    await fact.click()
    await page.locator('.run-recent-facts').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    assert.deepEqual(await bar.boundingBox(), before)
    await waitForRun(app.api, run.id, 'succeeded')
    await page.getByRole('button', { name: button, exact: true }).click()
    await page.locator('.run-delivery-conclusion').waitFor()
    await page.locator('[data-review-item="' + item + '"]:focus').waitFor()
    assert.equal(await page.locator('.run-heading .primary').count(), 1)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (locale === 'zh-CN') {
      await page.getByRole('button', { name: '记录验收', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '记录验收结果' })
      await chooseSelectOption(dialog.getByLabel('验收结论'), 'failed')
      await dialog.getByRole('button', { name: '保存验收', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: '修复未通过项', exact: true }).click()
      await page.getByRole('dialog', { name: '继续修改' }).waitFor()
      assert.equal((await app.api<Run>('/runs/' + run.id)).attempts[0].length, 1)
    }
    await page.close()
  }
})

test('a failed automatic check leads to test evidence without retrying the successful agent stage', { timeout: 35_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Evidence', directory: h.project,
    testCommand: { program: process.execPath, args: ['-e', 'process.exit(7)'] } })
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check the project', acceptance: 'test',
    reviewItems: [{ id: randomUUID(), text: 'Review after checking tests' }],
  })
  const done = await waitForRun(app.api, run.id, 'succeeded')
  assert.equal(done.attempts[0][0].test?.code, 7)
  const page = await browser.newPage({ locale: 'en', viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  await page.getByRole('button', { name: 'View tests', exact: true }).click()
  await page.locator('.test-header').filter({ hasText: '7' }).waitFor()
  assert.equal(await page.locator('.run-exec-alert').count(), 1)
  assert.equal(await page.locator('.run-fact').count(), 0)
  await page.getByRole('tab', { name: 'Overview', exact: true }).click()
  const summary = await page.locator('.run-delivery-conclusion').innerText()
  assert.match(summary, /Verification failed/)
  assert.match(summary, /Pending review/)
  assert.equal((await app.api<Run>('/runs/' + run.id)).attempts[0].length, 1)
})
