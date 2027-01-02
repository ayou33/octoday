import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { browserHarness } from '../../../../tests/support.ts'

const mode = process.argv[2] || '390'

const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { h: dirs, app, browser } = h
  const project = await app.api('/config/projects', 'POST', { name: 'Permission check', directory: dirs.project })
  await app.api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: dirs.wrappers.claude, model: '', mode: 'agent' })
  const run = await app.api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'claude-default', goal: 'FIXTURE_PERMISSION_CHECK' })
  const page = await browser.newPage({ locale: 'zh-CN', ...(mode === '390' ? {} : { viewport: { width: 1280, height: 900 } }) })
  page.setDefaultTimeout(8500)
  await page.goto(app.baseUrl + '/#/runs/' + run.id)
  const checking = page.getByText(/正在检查权限 · 已等待/)
  await checking.waitFor()
  const initial = await checking.textContent()
  await page.waitForFunction(value => document.querySelector('.transcript-activity')?.textContent !== value, initial)
  await page.setViewportSize({ width: 390, height: 580 })
  await page.reload()
  await checking.waitFor()
  await writeFile(join(dirs.project, 'finish-check.flag'), 'ready')
  await page.locator('.permission-denial').getByText('Fixture reason', { exact: true }).waitFor()
  await page.getByText('工具与日志', { exact: true }).first().click()
  const summary = page.locator('.event-item summary').filter({ hasText: 'Claude Code 已自动拒绝此操作' }).first()
  await summary.waitFor()
  const geom = async label => {
    const data = await page.evaluate(() => {
      const q = sel => document.querySelector(sel)
      const box = el => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), bottom: +r.bottom.toFixed(1) }
      }
      const chain = el => {
        const out = []
        for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
          const s = getComputedStyle(n)
          out.push({ tag: n.tagName, cls: n.className && String(n.className).slice(0, 60), overflowY: s.overflowY, position: s.position, top: s.top, z: s.zIndex, box: box(n), scrollTop: n.scrollTop, scrollHeight: n.scrollHeight, clientHeight: n.clientHeight })
        }
        return out
      }
      const toolbar = q('.log-toolbar')
      const sum = [...document.querySelectorAll('.event-item summary')].find(n => n.textContent.includes('Claude Code 已自动拒绝此操作'))
      const sumBox = sum?.getBoundingClientRect()
      const point = sumBox ? { x: sumBox.x + sumBox.width / 2, y: sumBox.y + sumBox.height / 2 } : null
      const hit = point ? document.elementFromPoint(point.x, point.y) : null
      return {
        viewport: { w: innerWidth, h: innerHeight },
        doc: { scrollTop: document.scrollingElement.scrollTop, scrollHeight: document.scrollingElement.scrollHeight, clientHeight: document.scrollingElement.clientHeight },
        toolbar: box(toolbar),
        summary: box(sum),
        hit: hit ? { tag: hit.tagName, cls: String(hit.className || '').slice(0, 80) } : null,
        toolbarChain: chain(toolbar),
        summaryChain: chain(sum),
        activeTabs: [...document.querySelectorAll('[role=tab][aria-selected=true]')].map(n => n.textContent.trim()),
      }
    })
    console.log('=== ' + label + ' ===')
    console.log(JSON.stringify(data, null, 1))
    return data
  }
  await geom('before any scroll/click')
  try {
    await summary.click({ timeout: 2500 })
    console.log('click succeeded')
  } catch (e) {
    console.log('click failed: ' + String(e.message).split('\n').slice(0, 12).join('\n'))
  }
  await geom('after click attempt')
  if (mode !== '390') {
    // also try narrow after wide click worked
  }
  const open = await page.locator('.event-item[open] .console').filter({ hasText: 'Fixture reason' }).count()
  console.log('open consoles with Fixture reason: ' + open)
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
