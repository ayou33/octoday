import { browserHarness } from '../../../../tests/support.ts'

const rate = Number(process.argv[2] || 6)
const attempts = Number(process.argv[3] || 3)
const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { h: dirs, app, browser } = h
  const first = await app.api('/config/projects', 'POST', { name: '项目甲', directory: dirs.project, icon: { kind: 'emoji', emoji: '🐙' } })
  await app.api('/config/projects', 'POST', { name: '项目乙', directory: dirs.project, icon: { kind: 'emoji', emoji: '📘' } })
  await app.api('/config/iterations', 'POST', { projectId: first.id, name: '首期迭代' })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(30000)
  await page.goto(`${app.baseUrl}/#/experiences`)
  await page.getByRole('heading', { name: '记忆与学习', exact: true }).waitFor()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate })
  const dialog = page.getByRole('dialog', { name: '配置自动总结', exact: true })
  const group = dialog.getByRole('group', { name: '参与扫描的项目' })
  const card = name => group.locator('.scan-project-card').filter({ has: page.getByRole('button', { name, exact: true }) })
  const range = name => card(name).getByRole('combobox', { name: '范围', exact: true })
  const results = []
  for (let attempt = 0; attempt < attempts; attempt++) {
    await page.getByRole('button', { name: '配置自动总结', exact: true }).click()
    await range('项目乙').waitFor()
    const rangeLabel = await card('项目甲').locator('.scan-project-range > span').boundingBox()
    const rangeSelect = await range('项目甲').boundingBox()
    const diff = (rangeLabel.y + rangeLabel.height / 2) - (rangeSelect.y + rangeSelect.height / 2)
    results.push({ attempt, labelY: +rangeLabel.y.toFixed(2), labelH: +rangeLabel.height.toFixed(2), selectY: +rangeSelect.y.toFixed(2), selectH: +rangeSelect.height.toFixed(2), diff: +diff.toFixed(2), pass: Math.abs(diff) < 2 })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  console.log(JSON.stringify({ rate, results }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
