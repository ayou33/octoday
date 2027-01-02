import { browserHarness } from '../../../../tests/support.ts'

const stallMs = Number(process.argv[2] || 80)
const attempts = Number(process.argv[3] || 4)
const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { h: dirs, app, browser } = h
  const first = await app.api('/config/projects', 'POST', { name: '项目甲', directory: dirs.project, icon: { kind: 'emoji', emoji: '🐙' } })
  await app.api('/config/projects', 'POST', { name: '项目乙', directory: dirs.project, icon: { kind: 'emoji', emoji: '📘' } })
  await app.api('/config/iterations', 'POST', { projectId: first.id, name: '首期迭代' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('heading', { name: '记忆与学习', exact: true }).waitFor()
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  const group = dialog.getByRole('group', { name: '参与扫描的项目' })
  const card = name => group.locator('.scan-project-card').filter({ has: page.getByRole('button', { name, exact: true }) })
  const range = name => card(name).getByRole('combobox', { name: '范围', exact: true })
  const open = async () => {
    await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
    await range('项目乙').waitFor()
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const results = []
  for (let attempt = 0; attempt < attempts; attempt++) {
    await open()
    const rangeLabel = await card('项目甲').locator('.scan-project-range > span').boundingBox()
    if (stallMs > 0) await page.evaluate(ms => { const end = performance.now() + ms; while (performance.now() < end) {} }, stallMs)
    const animBefore = await dialog.evaluate(el => el.getAnimations().map(a => ({ state: a.playState, time: Math.round(Number(a.currentTime)) })))
    const rangeSelect = await range('项目甲').boundingBox()
    const diff = (rangeLabel.y + rangeLabel.height / 2) - (rangeSelect.y + rangeSelect.height / 2)
    // Atomic snapshot of both boxes in one frame.
    const atomic = await card('项目甲').evaluate(cardEl => {
      const l = cardEl.querySelector('.scan-project-range > span').getBoundingClientRect()
      const s = cardEl.querySelector('.scan-project-range > select').getBoundingClientRect()
      return (l.y + l.height / 2) - (s.y + s.height / 2)
    })
    results.push({ attempt, stallMs, labelCenter: +(rangeLabel.y + rangeLabel.height / 2).toFixed(2), selectCenter: +(rangeSelect.y + rangeSelect.height / 2).toFixed(2), diff: +diff.toFixed(2), pass: Math.abs(diff) < 2, atomicDiff: +atomic.toFixed(3), animBefore })
    await close()
  }
  // After waiting for animation completion, separate calls agree.
  await open()
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
  const l2 = await card('项目甲').locator('.scan-project-range > span').boundingBox()
  if (stallMs > 0) await page.evaluate(ms => { const end = performance.now() + ms; while (performance.now() < end) {} }, stallMs)
  const s2 = await range('项目甲').boundingBox()
  results.push({ attempt: 'after-animation', stallMs, diff: +((l2.y + l2.height / 2) - (s2.y + s2.height / 2)).toFixed(3), pass: Math.abs((l2.y + l2.height / 2) - (s2.y + s2.height / 2)) < 2 })
  await close()
  console.log(JSON.stringify({ results }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
