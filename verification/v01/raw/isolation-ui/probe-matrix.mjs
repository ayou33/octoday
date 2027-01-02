import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserHarness } from '../../../../tests/support.ts'

const scenario = process.argv[2] || '390'

const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { h: dirs, app, browser } = h
  const project = await app.api('/config/projects', 'POST', { name: 'Permission check', directory: dirs.project })
  await app.api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: dirs.wrappers.claude, model: '', mode: 'agent' })
  const run = await app.api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'claude-default', goal: 'FIXTURE_PERMISSION_CHECK' })
  const initialViewport = scenario === 'wide' ? { width: 1280, height: 900 } : {}
  const page = await browser.newPage({ locale: 'zh-CN', ...(initialViewport.width ? { viewport: initialViewport } : {}) })
  page.setDefaultTimeout(8500)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const checking = page.getByText(/正在检查权限 · 已等待/)
  await checking.waitFor()
  const initial = await checking.textContent()
  await page.waitForFunction(value => document.querySelector('.transcript-activity')?.textContent !== value, initial)
  if (scenario === 'narrow-tall') await page.setViewportSize({ width: 390, height: 800 })
  else if (scenario !== 'wide') await page.setViewportSize({ width: 390, height: 580 })
  await page.reload()
  await checking.waitFor()
  await writeFile(join(dirs.project, 'finish-check.flag'), 'ready')
  await page.locator('.permission-denial').getByText('Fixture reason', { exact: true }).waitFor()
  await page.getByText('工具与日志', { exact: true }).first().click()
  const summary = page.locator('.event-item summary').filter({ hasText: 'Claude Code 已自动拒绝此操作' }).first()
  await summary.waitFor()
  if (scenario === 'narrow-start') {
    await page.getByRole('button', { name: '跳到输出开头' }).click()
  } else if (scenario === 'narrow-scroll0') {
    await page.locator('.output-viewport').evaluate(el => { el.scrollTop = 0 })
  }
  const data = await page.evaluate(() => {
    const q = sel => document.querySelector(sel)
    const box = el => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), bottom: +r.bottom.toFixed(1) }
    }
    const toolbar = q('.log-toolbar')
    const viewport = q('.output-viewport')
    const sum = [...document.querySelectorAll('.event-item summary')].find(n => n.textContent.includes('Claude Code 已自动拒绝此操作'))
    const sumBox = sum?.getBoundingClientRect()
    const point = sumBox ? { x: sumBox.x + sumBox.width / 2, y: sumBox.y + sumBox.height / 2 } : null
    const hit = point ? document.elementFromPoint(point.x, point.y) : null
    return {
      viewport: { w: innerWidth, h: innerHeight },
      outputViewport: box(viewport), scrollTop: viewport?.scrollTop, scrollHeight: viewport?.scrollHeight, clientHeight: viewport?.clientHeight,
      toolbar: box(toolbar), summary: box(sum),
      hit: hit ? `${hit.tagName}.${String(hit.className || '').split(' ')[0]}` : null,
    }
  })
  let click
  try {
    await summary.click({ timeout: 2500 })
    click = 'ok'
  } catch (e) {
    click = String(e.message).split('\n').slice(0, 6).join(' | ')
  }
  const open = await page.locator('.event-item[open] .console').filter({ hasText: 'Fixture reason' }).count()
  console.log(JSON.stringify({ scenario, data, click, open }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
