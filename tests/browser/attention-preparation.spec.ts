import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Iteration, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectedOptionValue, waitForRun } from '../support.ts'

// Chinese selectors and goals exercise localized navigation and constraint extraction.
test('pending sequence skips resolved checks and retains the scope and scroll offset', { timeout: 50000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Navigation', directory: h.project })
  const reviewItems = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), text: 'Check row ' + i }))
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check navigation', reviewItems,
  })
  let latest = await waitForRun(app.api, run.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 650 } })
  page.setDefaultTimeout(7000)
  const url = app.baseUrl + '/#/runs?attention=1&projectId=' + project.id + '&kind=review'
  await page.goto(url)
  const links = page.locator('.task-attention-list a')
  await links.first().waitFor()
  assert.equal(await links.count(), 12)
  assert.equal(await page.locator('.task-attention-body strong').count(), 1)
  assert.match(await page.locator('.attention-heading').innerText(), /待确认交付.*12/)
  await page.setViewportSize({ width: 390, height: 650 })
  const scroll = () => page.locator('.workspace-scroll').evaluate(el => el.scrollTop)
  await links.nth(6).evaluate(el => el.scrollIntoView({ block: 'center' }))
  const top = await scroll()
  assert.ok(top > 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await links.nth(6).click()
  const navigation = page.locator('.attention-return')
  await navigation.getByText('第 7 / 12 项').waitFor()
  const next = navigation.getByText('下一项')
  const position = await next.evaluate(el => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetTop])
  for (const index of [7, 6]) {
    latest = await app.api<Run>('/runs/' + run.id + '/review/' + reviewItems[index].id, 'POST', {
      revision: latest.revision, status: 'passed',
    })
  }
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await navigation.getByText(/剩余 10 项/).waitFor()
  assert.ok(page.url().includes(reviewItems[6].id))
  assert.deepEqual(await next.evaluate(el => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetTop]), position)
  await next.click()
  await page.locator('[data-review-item="' + reviewItems[8].id + '"]:focus').waitFor()
  await page.evaluate(() => {
    const main = document.querySelector('.workspace-scroll') as HTMLElement
    const original = main.scrollTo.bind(main)
    ;(window as any).__restoreHeights = []
    main.scrollTo = ((...args: Parameters<HTMLElement['scrollTo']>) => {
      const toolbar = document.querySelector('.history-toolbar')
      ;(window as any).__restoreHeights.push(toolbar ? toolbar.getBoundingClientRect().height : null)
      return original(...args)
    }) as typeof main.scrollTo
  })
  await navigation.getByText('返回待处理').click()
  await page.waitForURL(url)
  await links.first().waitFor()
  assert.equal(await links.count(), 10)
  const finalToolbarHeight = await page.locator('.history-toolbar').evaluate(el => el.getBoundingClientRect().height)
  const restoreHeights = await page.evaluate(() => (window as any).__restoreHeights as (number | null)[])
  assert.ok(restoreHeights.length > 0)
  // The toolbar must already have its final wrapped layout when scroll restoration runs.
  assert.ok(restoreHeights.every(height => height !== null && Math.abs(height - finalToolbarHeight) < 0.5),
    `restore toolbar heights ${JSON.stringify(restoreHeights)} != ${finalToolbarHeight}`)
  assert.ok(Math.abs(await scroll() - top) < 2)
})

test('task preparation stays advisory and adopts only selected source text', async t => {
  const { app, browser, h } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Preparation', directory: h.project })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 850 } })
  page.setDefaultTimeout(7000)
  await page.goto(app.baseUrl + '/#/projects/' + project.id)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  const goal = dialog.getByLabel('任务目标', { exact: true })
  const text = '只分析首页，保留 App 逻辑，不影响登录流程，完成后运行测试'
  await goal.fill(text)
  await dialog.locator('.composer-diagnostics summary').first().click()
  await dialog.getByText(/当前未开启只读模式/).waitFor()
  await dialog.getByText(/未配置自动测试阶段/).waitFor()
  await dialog.getByText(/可将目标中明确的保护要求/).locator('..').getByRole('button').click()
  const list = dialog.locator('.task-checklist')
  await list.locator('.event-item summary').click()
  await list.getByRole('checkbox', { name: '保留 App 逻辑' }).check()
  await list.getByRole('checkbox', { name: '不影响登录流程' }).check()
  await list.getByRole('button', { name: '添加选中项（2）' }).click()
  assert.deepEqual(await list.locator('.task-review-input input').evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).value)),
    ['保留 App 逻辑', '不影响登录流程'])
  assert.equal(await goal.innerText(), text)
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
})

test('inbox navigation keeps toolbar layout stable across viewports, filters, and loading states', { timeout: 120000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Navigation', directory: h.project })
  const other = await app.api<Project>('/config/projects', 'POST', { name: 'Other', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: 'Iteration One' })
  const itemsA = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), text: 'Check row ' + i }))
  const itemsB = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), text: 'Second row ' + i }))
  const runA = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: 'Check navigation', reviewItems: itemsA,
  })
  let latestA = await waitForRun(app.api, runA.id, 'succeeded')
  const runB = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: 'cursor-default', goal: 'Check second navigation', reviewItems: itemsB,
  })
  let latestB = await waitForRun(app.api, runB.id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 650 } })
  page.setDefaultTimeout(10000)
  const url = app.baseUrl + '/#/runs?attention=1&projectId=' + project.id + '&kind=review'
  const links = page.locator('.task-attention-list a')
  const scroll = () => page.locator('.workspace-scroll').evaluate(el => el.scrollTop)
  const bounds = () => page.locator('.workspace-scroll').evaluate(el => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }))
  const toolbar = () => page.locator('.history-toolbar').evaluate(el => {
    const rect = el.getBoundingClientRect()
    return { height: rect.height, width: rect.width }
  })
  const installRecorder = () => page.evaluate(() => {
    const main = document.querySelector('.workspace-scroll') as HTMLElement & { __scrollRecorder?: boolean }
    const target = window as any
    target.__restoreHeights = []
    if (main.__scrollRecorder) return
    main.__scrollRecorder = true
    const original = main.scrollTo.bind(main)
    main.scrollTo = ((...args: Parameters<HTMLElement['scrollTo']>) => {
      const bar = document.querySelector('.history-toolbar')
      target.__restoreHeights.push(bar ? bar.getBoundingClientRect().height : null)
      return original(...args)
    }) as typeof main.scrollTo
  })
  const resetRecorder = () => page.evaluate(() => { (window as any).__restoreHeights = [] })
  const assertRestoreLayout = async (label: string) => {
    const current = await toolbar()
    const recorded = await page.evaluate(() => (window as any).__restoreHeights as (number | null)[])
    assert.ok(recorded.length > 0, `${label}: expected scroll restoration`)
    assert.ok(recorded.every(height => height !== null && Math.abs(height - current.height) < 0.5),
      `${label}: toolbar height at restore ${JSON.stringify(recorded)} != final ${current.height}`)
  }
  const assertNoOverflow = async (label: string) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: horizontal overflow`)
  }

  for (const [index, viewport] of [{ width: 390, height: 650 }, { width: 390, height: 580 }, { width: 390, height: 800 }, { width: 1280, height: 900 }].entries()) {
    const name = `${viewport.width}x${viewport.height}`
    await page.setViewportSize(viewport)
    if (index === 0) await page.goto(url)
    else await page.reload()
    await links.first().waitFor()
    assert.equal(await links.count(), 24, `${name}: initial count`)
    await assertNoOverflow(name)
    const barBefore = await toolbar()
    await installRecorder()
    await links.nth(11).evaluate(el => el.scrollIntoView({ block: 'center' }))
    const top = await scroll()
    assert.ok(top > 0, `${name}: expected scrollable list`)

    await links.nth(11).click()
    const navigation = page.locator('.attention-return')
    await navigation.getByText('第 12 / 24 项').waitFor()
    const next = navigation.getByText('下一项')
    const position = await next.evaluate(el => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetTop])
    await next.click()
    await navigation.getByText('第 13 / 24 项').waitFor()
    assert.deepEqual(await next.evaluate(el => [(el as HTMLElement).offsetLeft, (el as HTMLElement).offsetTop]), position)

    await page.goBack()
    await navigation.getByText('第 12 / 24 项').waitFor()
    await resetRecorder()
    await page.goBack()
    await page.waitForURL(url)
    await links.first().waitFor()
    assert.equal(await links.count(), 24)
    await assertRestoreLayout(`${name} back`)
    assert.ok(Math.abs(await scroll() - top) < 2, `${name}: browser back restored ${await scroll()} != ${top}`)
    assert.ok(Math.abs((await toolbar()).height - barBefore.height) < 0.5)
    await assertNoOverflow(`${name} back`)

    await page.goForward()
    await navigation.getByText('第 12 / 24 项').waitFor()
    await resetRecorder()
    await page.goBack()
    await page.waitForURL(url)
    await links.first().waitFor()
    await assertRestoreLayout(`${name} back after forward`)
    assert.ok(Math.abs(await scroll() - top) < 2)

    await links.nth(11).click()
    await navigation.getByText('第 12 / 24 项').waitFor()
    await next.click()
    await navigation.getByText('第 13 / 24 项').waitFor()
    await resetRecorder()
    await navigation.getByText('返回待处理').click()
    await page.waitForURL(url)
    await links.first().waitFor()
    await assertRestoreLayout(`${name} link`)
    assert.ok(Math.abs(await scroll() - top) < 2, `${name}: link return restored ${await scroll()} != ${top}`)
    assert.ok(Math.abs((await toolbar()).height - barBefore.height) < 0.5)
  }

  // Filter changes keep the toolbar height stable; empty results replace the list without overflow.
  await page.setViewportSize({ width: 390, height: 650 })
  await page.reload()
  await links.first().waitFor()
  const filterBar = await toolbar()
  const checkToolbar = async (label: string) => {
    const bar = await toolbar()
    assert.ok(Math.abs(bar.height - filterBar.height) < 0.5, `${label}: toolbar height ${bar.height} != ${filterBar.height}`)
    await assertNoOverflow(label)
  }
  const projectSelect = page.getByRole('combobox', { name: '筛选待办项目' })
  const iterationSelect = page.getByRole('combobox', { name: '筛选待办迭代' })
  const kindSelect = page.getByRole('combobox', { name: '筛选待办动作' })
  await chooseSelectOption(projectSelect, other.id)
  assert.equal(await selectedOptionValue(projectSelect), other.id)
  await page.getByText('没有待处理任务').waitFor()
  assert.equal(await links.count(), 0)
  assert.equal(await page.locator('.history-count').innerText(), '0 项待处理')
  await checkToolbar('empty project filter')
  await chooseSelectOption(projectSelect, project.id)
  await links.first().waitFor()
  assert.equal(await links.count(), 24)
  await checkToolbar('project filter restored')
  await chooseSelectOption(iterationSelect, 'unassigned')
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '12 项待处理')
  assert.equal(await links.count(), 12)
  assert.equal(await selectedOptionValue(iterationSelect), 'unassigned')
  await checkToolbar('unassigned iteration filter')
  await chooseSelectOption(iterationSelect, iteration.id)
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '12 项待处理')
  assert.equal(await links.count(), 12)
  await checkToolbar('iteration filter')
  await chooseSelectOption(iterationSelect, '')
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '24 项待处理')
  assert.equal(await links.count(), 24)
  await checkToolbar('all iterations')
  await chooseSelectOption(kindSelect, 'approval')
  await page.getByText('没有待处理任务').waitFor()
  assert.equal(await links.count(), 0)
  assert.equal(await page.locator('.history-count').innerText(), '0 项待处理')
  await checkToolbar('empty kind filter')
  await chooseSelectOption(kindSelect, '')
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '24 项待处理')
  assert.equal(await links.count(), 24)
  await checkToolbar('all actions')
  await chooseSelectOption(kindSelect, 'review')
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '24 项待处理')
  await checkToolbar('review filter restored')

  // Loading, loaded, and count changes keep the same toolbar geometry.
  await page.goto(url)
  await page.reload()
  await links.first().waitFor()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let seen!: () => void
  const seenPromise = new Promise<void>(resolve => { seen = resolve })
  await page.route('**/api/runs/attention*', async route => { seen(); await gate; await route.continue() })
  const reloading = page.reload()
  await seenPromise
  await page.getByText('正在读取待办事项…').waitFor()
  await checkToolbar('loading')
  assert.equal(await page.locator('.history-count').innerText(), '待处理')
  release()
  await reloading
  await links.first().waitFor()
  assert.equal(await links.count(), 24)
  await checkToolbar('loaded')
  await page.unroute('**/api/runs/attention*')

  const resolvedA = new Set<string>()
  const resolvedB = new Set<string>()
  const resolveA = async (id: string) => {
    latestA = await app.api<Run>('/runs/' + runA.id + '/review/' + id, 'POST', { revision: latestA.revision, status: 'passed' })
    resolvedA.add(id)
  }
  const resolveB = async (id: string) => {
    latestB = await app.api<Run>('/runs/' + runB.id + '/review/' + id, 'POST', { revision: latestB.revision, status: 'passed' })
    resolvedB.add(id)
  }
  await resolveA(itemsA[0].id)
  await resolveA(itemsA[1].id)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForFunction(() => document.querySelector('.topbar-inbox .topbar-badge')?.textContent === '22')
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '22 项待处理')
  assert.equal(await links.count(), 22)
  await checkToolbar('count change')
  await links.nth(10).evaluate(el => el.scrollIntoView({ block: 'center' }))
  const partialTop = await scroll()
  assert.ok(partialTop > 0)
  await installRecorder()
  await links.nth(10).click()
  await page.locator('.attention-return').getByText('第 11 / 22 项').waitFor()
  await resetRecorder()
  await page.locator('.attention-return').getByText('返回待处理').click()
  await page.waitForURL(url)
  await links.first().waitFor()
  assert.equal(await links.count(), 22)
  await assertRestoreLayout('partial completion')
  assert.ok(Math.abs(await scroll() - partialTop) < 2)
  await checkToolbar('partial completion restored')

  // Shrink the list below the saved offset and verify the restore clamps to the legal bound.
  await page.setViewportSize({ width: 390, height: 800 })
  await page.reload()
  await links.first().waitFor()
  assert.equal(await links.count(), 22)
  const clampBar = await toolbar()
  await links.nth(10).evaluate(el => el.scrollIntoView({ block: 'center' }))
  const clampTop = await scroll()
  assert.ok(clampTop > 0)
  await installRecorder()
  await links.nth(10).click()
  await page.locator('.attention-return').getByText('第 11 / 22 项').waitFor()
  for (const item of itemsA) if (!resolvedA.has(item.id)) await resolveA(item.id)
  for (const [i, item] of itemsB.entries()) if (i > 2 && !resolvedB.has(item.id)) await resolveB(item.id)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForFunction(() => document.querySelector('.topbar-inbox .topbar-badge')?.textContent === '3')
  await resetRecorder()
  await page.locator('.attention-return').getByText('返回待处理').click()
  await page.waitForURL(url)
  await links.first().waitFor()
  assert.equal(await links.count(), 3)
  const clamped = await bounds()
  assert.ok(clampTop > clamped.max, `expected clamp ${clampTop} > ${clamped.max}`)
  assert.ok(Math.abs(clamped.top - clamped.max) < 2, `clamped scroll ${clamped.top} != ${clamped.max}`)
  await assertRestoreLayout('clamped return')
  assert.ok(Math.abs((await toolbar()).height - clampBar.height) < 0.5)

  // Resolving the remaining items empties the list without toolbar jitter.
  for (const item of itemsB.slice(0, 3)) await resolveB(item.id)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.getByText('没有待处理任务').waitFor()
  await page.waitForFunction(() => document.querySelector('.history-count')?.textContent === '0 项待处理')
  assert.equal(await links.count(), 0)
  const empty = await bounds()
  assert.equal(empty.top, 0)
  assert.ok(empty.max <= 0)
  await checkToolbar('empty after resolution')
})
