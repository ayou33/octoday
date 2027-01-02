import { browserHarness } from '../../../../tests/support.ts'

const rate = Number(process.argv[2] || 6)
const attempts = Number(process.argv[3] || 5)
const cleanups = []
const fakeT = { after: fn => cleanups.push(fn) }
const h = await browserHarness(fakeT)
try {
  const { app, browser } = h
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/todos')
  await page.getByRole('heading', { name: '待办', exact: true }).waitFor()
  await page.locator('.todos-doc').first().waitFor()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate })
  const results = []
  for (let attempt = 0; attempt < attempts; attempt++) {
    await page.reload()
    await page.locator('.todos-doc').first().waitFor()
    const firstDoc = page.locator('.todos-doc').first()
    const before = await firstDoc.locator('.todos-doc-summary').getAttribute('aria-expanded')
    await page.getByRole('button', { name: '只看未完成' }).click()
    const afterFilterOn = await firstDoc.locator('.todos-doc-summary').getAttribute('aria-expanded')
    await page.getByRole('button', { name: '只看未完成' }).click()
    const afterFilterOff = await firstDoc.locator('.todos-doc-summary').getAttribute('aria-expanded')
    await firstDoc.locator('.todos-doc-summary').click()
    const afterClick = await firstDoc.locator('.todos-doc-summary').getAttribute('aria-expanded')
    results.push({ attempt, before, afterFilterOn, afterFilterOff, afterClick, pass: afterClick === 'false' })
  }
  console.log(JSON.stringify({ rate, results }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
