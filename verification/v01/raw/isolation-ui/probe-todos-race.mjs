import { browserHarness } from '../../../../tests/support.ts'

const delayMs = Number(process.argv[2] || 0)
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
  const before = await page.locator('.todos-doc').first().locator('.todos-doc-summary').getAttribute('aria-expanded')
  // Same sequence as the test's filter toggle and summary click, executed within one task.
  const sync = await page.evaluate(async delay => {
    const filter = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('只看未完成'))
    const summary = () => document.querySelector('.todos-doc .todos-doc-summary')
    filter.click()
    const afterOn = summary().getAttribute('aria-expanded')
    filter.click()
    const afterOff = summary().getAttribute('aria-expanded')
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    summary().click()
    const afterClick = summary().getAttribute('aria-expanded')
    return { afterOn, afterOff, afterClick }
  }, delayMs)
  await page.waitForTimeout(300)
  const settled = await page.locator('.todos-doc').first().locator('.todos-doc-summary').getAttribute('aria-expanded')
  console.log(JSON.stringify({ delayMs, before, ...sync, settled }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
