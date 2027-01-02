import { browserHarness } from '../../../../tests/support.ts'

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
  const firstSummary = page.locator('.todos-doc .todos-doc-summary').first()
  const filter = page.getByRole('button', { name: '只看未完成' })
  const expandedSummaries = () => page.locator('.todos-doc-summary[aria-expanded="true"]').count()
  const record = []

  async function waitFirst(state) {
    await page.waitForFunction(value => document.querySelector('.todos-doc .todos-doc-summary')?.getAttribute('aria-expanded') === value, state)
  }
  async function waitAllExpanded(expected) {
    await page.waitForFunction(value => {
      const summaries = [...document.querySelectorAll('.todos-doc-summary')]
      return summaries.length > 0 && summaries.every(node => node.getAttribute('aria-expanded') === String(value))
    }, expected)
  }

  // 1. Filter-driven expansion, toggle off, collapse and re-expand through the summary control.
  await filter.click()
  await waitFirst('true')
  record.push({ step: 'filter-on-expanded', expanded: await expandedSummaries(), allSummaries: await page.locator('.todos-doc-summary').count() })
  await filter.click()
  await firstSummary.click()
  await waitFirst('false')
  record.push({ step: 'filter-off-summary-collapse', state: await firstSummary.getAttribute('aria-expanded') })
  await firstSummary.click()
  await waitFirst('true')
  record.push({ step: 'summary-re-expand', state: await firstSummary.getAttribute('aria-expanded') })

  // 2. Rapid summary toggles keep parity with the real clicks.
  for (let index = 0; index < 4; index += 1) await firstSummary.click()
  await waitFirst('true')
  record.push({ step: 'rapid-summary-toggles', state: await firstSummary.getAttribute('aria-expanded') })

  // 3. Search filter expansion and clearing keeps the expanded state; collapse/re-expand still works.
  await page.getByRole('searchbox', { name: '筛选文档待办' }).fill('Technical verification')
  await page.locator('.todos-strong', { hasText: 'Technical verification' }).first().waitFor()
  await waitAllExpanded(true)
  record.push({ step: 'search-filter-expanded', expanded: await expandedSummaries() })
  await page.getByRole('button', { name: '清空搜索' }).click()
  await page.locator('.todos-doc').first().waitFor()
  const beforeSearchClearToggle = await firstSummary.getAttribute('aria-expanded')
  await firstSummary.click()
  await waitFirst(beforeSearchClearToggle === 'true' ? 'false' : 'true')
  await firstSummary.click()
  await waitFirst(beforeSearchClearToggle)
  record.push({ step: 'search-clear-collapse-expand', before: beforeSearchClearToggle, after: await firstSummary.getAttribute('aria-expanded') })

  // 4. Document chip filter change expands matched docs and keeps them expanded after clearing the chip.
  const chip = page.locator('.todos-chip').nth(1)
  await chip.click()
  await waitAllExpanded(true)
  const activeChipExpanded = await expandedSummaries()
  await page.locator('.todos-chip').first().click()
  await page.locator('.todos-doc').first().waitFor()
  record.push({ step: 'doc-chip-filter', activeChipExpanded, afterClearExpanded: await expandedSummaries() })

  // 5. Collapse all and expand all remain deterministic after filter operations.
  await page.getByRole('button', { name: '全部展开' }).click()
  await waitAllExpanded(true)
  await page.getByRole('button', { name: '全部折叠' }).click()
  await waitAllExpanded(false)
  const collapsed = await expandedSummaries()
  await page.getByRole('button', { name: '全部展开' }).click()
  await waitAllExpanded(true)
  record.push({ step: 'collapse-expand-all', collapsed, expanded: await expandedSummaries() })

  console.log(JSON.stringify({ record }, null, 1))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
