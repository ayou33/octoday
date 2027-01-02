import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserHarness } from '../../../../tests/support.ts'

const matrix = process.argv[2]
  ? JSON.parse(process.argv[2])
  : [
      { width: 390, height: 500 },
      { width: 390, height: 580 },
      { width: 390, height: 700 },
      { width: 390, height: 720 },
      { width: 390, height: 800 },
      { width: 1280, height: 560 },
      { width: 1280, height: 580 },
      { width: 1280, height: 900 },
    ]

const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { h: dirs, app, browser } = h
  const project = await app.api('/config/projects', 'POST', { name: 'Permission check', directory: dirs.project })
  await app.api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: dirs.wrappers.claude, model: '', mode: 'agent' })
  const run = await app.api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'claude-default', goal: 'FIXTURE_PERMISSION_CHECK' })
  const setupPage = await browser.newPage({ locale: 'zh-CN' })
  setupPage.setDefaultTimeout(8500)
  await setupPage.goto(app.baseUrl + '/#/runs/' + run.id)
  await setupPage.getByText(/正在检查权限 · 已等待/).waitFor()
  await writeFile(join(dirs.project, 'finish-check.flag'), 'ready')
  await setupPage.locator('.permission-denial').getByText('Fixture reason', { exact: true }).waitFor()
  await setupPage.close()

  const results = []
  for (const viewport of matrix) {
    const page = await browser.newPage({ locale: 'zh-CN', viewport })
    page.setDefaultTimeout(8500)
    const started = Date.now()
    try {
      await page.goto(app.baseUrl + '/#/runs/' + run.id)
      await page.locator('.permission-denial').getByText('Fixture reason', { exact: true }).waitFor()
      await page.getByText('工具与日志', { exact: true }).first().click()
      const summary = page.locator('.event-item summary').filter({ hasText: 'Claude Code 已自动拒绝此操作' }).first()
      await summary.waitFor()
      const before = await page.evaluate(() => {
        const box = el => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), bottom: +r.bottom.toFixed(1) }
        }
        const viewportEl = document.querySelector('.output-viewport')
        const toolbar = document.querySelector('.log-toolbar')
        const summaryEl = [...document.querySelectorAll('.event-item summary')].find(node => node.textContent.includes('Claude Code 已自动拒绝此操作'))
        const sumBox = summaryEl?.getBoundingClientRect()
        const hit = sumBox ? document.elementFromPoint(sumBox.x + sumBox.width / 2, sumBox.y + sumBox.height / 2) : null
        return {
          outputViewport: box(viewportEl),
          toolbar: box(toolbar),
          toolbarPosition: toolbar ? getComputedStyle(toolbar).position : null,
          scrollTop: viewportEl?.scrollTop,
          scrollHeight: viewportEl?.scrollHeight,
          clientHeight: viewportEl?.clientHeight,
          summary: box(summaryEl),
          hit: hit ? `${hit.tagName}.${String(hit.className || '').split(' ')[0]}` : null,
        }
      })
      let click = 'ok'
      let clickError
      try {
        await summary.click({ timeout: 2500 })
      } catch (error) {
        click = 'failed'
        clickError = String(error.message).split('\n').slice(0, 6).join(' | ')
      }
      let reason = 0
      let overflow = null
      if (click === 'ok') {
        try {
          await page.locator('.event-item[open] .console').filter({ hasText: 'Fixture reason' }).first().waitFor({ timeout: 5000 })
          reason = await page.locator('.event-item[open] .console').filter({ hasText: 'Fixture reason' }).count()
        } catch {
          reason = 0
        }
        overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
      }
      results.push({ viewport, before, click, clickError, reason, overflow, ms: Date.now() - started })
    } catch (error) {
      results.push({ viewport, error: String(error.message).split('\n').slice(0, 8).join(' | '), ms: Date.now() - started })
    } finally {
      await page.close()
    }
  }
  console.log(JSON.stringify({ results }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
