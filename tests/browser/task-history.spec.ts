import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Iteration, Project, Run } from '../../shared/contracts.ts'
import { localPlanDate } from '../../shared/plans.ts'
import { browserHarness, chooseSelectOption } from '../support.ts'

// Runs under zh-CN: localized selectors, expected Chinese product labels, and persisted Chinese fixture values stay unchanged to cover Chinese UI behavior.
test('Task history groups show project icons and open the project or iteration', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', {
    name: '图标项目', directory: h.project, icon: { kind: 'emoji', emoji: '🐙' },
  })
  const iteration = await api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '图标迭代' })
  await api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '分组任务', start: false,
  })

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs`)
  await page.getByRole('heading', { name: '任务记录', exact: true }).waitFor()

  await page.getByRole('button', { name: '按项目', exact: true }).click()
  const projectGroup = page.locator('th.history-group').filter({ has: page.getByRole('link', { name: '图标项目', exact: true }) })
  await projectGroup.getByRole('heading', { name: '图标项目', exact: true }).waitFor()
  assert.equal(await projectGroup.locator('.project-icon-emoji').textContent(), '🐙')
  const projectLink = projectGroup.getByRole('link', { name: '图标项目', exact: true })
  assert.equal(await projectLink.getAttribute('href'), `#/projects/${project.id}`)

  await page.getByRole('button', { name: '按迭代', exact: true }).click()
  const iterationGroup = page.locator('th.history-group').filter({ has: page.getByRole('heading', { name: '图标项目 图标迭代' }) })
  await iterationGroup.waitFor()
  assert.equal(await iterationGroup.locator('.project-icon-emoji').textContent(), '🐙')
  assert.equal(await iterationGroup.getByRole('link', { name: '图标项目', exact: true }).getAttribute('href'), `#/projects/${project.id}`)
  const iterationLink = iterationGroup.getByRole('link', { name: '图标迭代', exact: true })
  const centers = await iterationGroup.locator('h3 .project-icon, h3 .scope-sep, h3 > .scope-path > a').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect()
    return rect.top + rect.height / 2
  }))
  assert.ok(centers.every(center => Math.abs(center - centers[0]) <= 1.5), `group header parts are not aligned: ${centers.join(', ')}`)
  assert.equal(await iterationLink.getAttribute('href'), `#/projects/${project.id}/iterations/${iteration.id}`)
  await iterationLink.click()
  await page.waitForURL(url => url.hash === `#/projects/${project.id}/iterations/${iteration.id}`)

  await page.goto(`${app.baseUrl}/#/runs`)
  await page.getByRole('button', { name: '按项目', exact: true }).click()
  await page.locator('th.history-group').getByRole('link', { name: '图标项目', exact: true }).click()
  await page.waitForURL(url => url.hash === `#/projects/${project.id}`)
})


test('Task type and schedule status use tiered text colors that stay consistent with project schedule display', { timeout: 30_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const { api } = app
  const day = (offset: number) => {
    const date = new Date()
    date.setDate(date.getDate() + offset)
    return localPlanDate(date)
  }
  const yesterday = day(-1)
  const today = day(0)
  const tomorrow = day(1)
  await mkdir(join(h.project, 'empty'))
  const project = await api<Project>('/config/projects', 'POST', { name: '颜色项目', directory: h.project })
  await api<Project>('/config/projects', 'POST', { name: '空排期项目', directory: join(h.project, 'empty') })
  const iteration = (name: string, status: 'planned' | 'in-progress' | 'done', startDate: string, endDate: string) =>
    api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name, schedule: { startDate, endDate, status } })
  const overdue = await iteration('逾期迭代', 'in-progress', yesterday, yesterday)
  const active = await iteration('进行中迭代', 'in-progress', yesterday, tomorrow)
  const planned = await iteration('未开始迭代', 'planned', today, today)
  const done = await iteration('已完成迭代', 'done', yesterday, yesterday)
  const dispatch = (goal: string, iterationId?: string, taskType?: string) => api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, ...(iterationId && { iterationId }),
    engineId: 'cursor-default', goal, ...(taskType && { taskType }), start: false,
  })
  await dispatch('逾期任务', overdue.id)
  await dispatch('进行中任务', active.id)
  await dispatch('未开始任务', planned.id, 'development')
  await dispatch('已完成任务', done.id)
  await api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: '未排期任务', readOnly: true, start: false,
  })
  const preferences = await api<object>('/preferences')
  await api('/preferences', 'PUT', { ...preferences, recentTaskLimit: 2 })

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs`)
  await page.getByRole('heading', { name: '任务记录', exact: true }).waitFor()
  const row = (title: string) => page.locator('tr.history-task-row').filter({
    has: page.getByRole('button', { name: title, exact: true }),
  })
  const taskRows = [
    ['逾期任务', 'overdue', '已逾期'],
    ['进行中任务', 'in-progress', '进行中'],
    ['未开始任务', 'planned', '未开始'],
    ['已完成任务', 'done', '已完成'],
    ['未排期任务', 'planned', '未开始'],
  ] as const
  const statuses: Record<string, { color: string; weight: number }> = {}
  for (const [title, status, label] of taskRows) {
    const element = row(title).locator('.task-schedule-status')
    assert.equal(await element.getAttribute('data-status'), status)
    assert.equal((await element.innerText()).trim(), label)
    const style = await element.evaluate(node => ({ color: getComputedStyle(node).color, weight: Number(getComputedStyle(node).fontWeight) }))
    statuses[status] = style
  }
  assert.equal(new Set(Object.values(statuses).map(item => item.color)).size, 4)
  assert.ok(statuses.overdue.weight > statuses['in-progress'].weight)
  assert.ok(statuses['in-progress'].weight > statuses.planned.weight)
  assert.ok(statuses.planned.weight > statuses.done.weight)
  assert.equal(await row('进行中任务').locator('.ui-select-trigger').count(), 0)
  const direct = row('未排期任务')
  await chooseSelectOption(direct.getByRole('combobox'), 'done')
  await direct.locator('.task-schedule-status[data-status="done"]').waitFor()
  assert.equal(new URL(page.url()).hash, '#/runs')
  const typeColor = async (title: string) => row(title).locator('.task-type-label')
    .evaluate(node => ({ color: getComputedStyle(node).color, kind: node.getAttribute('data-task-type'), text: node.textContent }))
  const autoType = await typeColor('逾期任务')
  const explicitType = await typeColor('未开始任务')
  assert.deepEqual({ kind: autoType.kind, text: autoType.text }, { kind: 'auto', text: '自动判断' })
  assert.deepEqual({ kind: explicitType.kind, text: explicitType.text }, { kind: 'explicit', text: '功能开发' })
  assert.notEqual(autoType.color, explicitType.color)
  assert.equal(autoType.color, await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--muted)'
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }))
  assert.deepEqual(await page.locator('.history-table').evaluate(node => ({
    layout: getComputedStyle(node).tableLayout,
    sessionWrap: getComputedStyle(node.querySelector('.history-session')!).whiteSpace,
  })), { layout: 'fixed', sessionWrap: 'normal' })
  const alignOf = (selector: string) => page.locator(selector).first().evaluate(node => getComputedStyle(node).textAlign)
  for (const selector of ['thead th.history-type', 'thead th.history-status', 'thead th.history-execution']) {
    assert.equal(await alignOf(selector), 'center')
  }
  for (const selector of ['thead th.history-session', 'thead th.history-activity']) {
    assert.equal(await alignOf(selector), 'left')
  }
  assert.equal(await page.locator('thead th.history-duration').count(), 0)
  const stickyHeader = await page.locator('thead th.history-session').evaluate(node => {
    const style = getComputedStyle(node)
    return { position: style.position, zIndex: style.zIndex, top: style.top }
  })
  assert.equal(stickyHeader.position, 'sticky')
  const activeIcon = row('进行中任务').locator('.plan-status-icon-active .plan-status-icon')
  const iconLayer = await activeIcon.evaluate(node => Number(getComputedStyle(node).zIndex))
  assert.ok(Number(stickyHeader.zIndex) > iconLayer, 'Sticky header should cover the in-progress icon')
  const control = direct.locator('.plan-status-control')
  assert.ok(await control.evaluate(node => {
    const box = node.getBoundingClientRect()
    return document.elementFromPoint(box.left + 6, box.top + box.height / 2)?.closest('.ui-select-trigger') !== null
  }))
  assert.equal(stickyHeader.top, '0px')
  const filterChrome = await page.locator('.runs-panel').evaluate(panel => {
    const switcher = panel.querySelector('.history-toolbar .history-switch')!
    const select = panel.querySelector('.history-filters .ui-select-trigger')!
    const switchStyle = getComputedStyle(switcher)
    const selectStyle = getComputedStyle(select)
    return {
      switchHeight: Math.round(switcher.getBoundingClientRect().height),
      selectHeight: Math.round(select.getBoundingClientRect().height),
      switchRadius: switchStyle.borderRadius,
      selectRadius: selectStyle.borderRadius,
      switchBorder: switchStyle.borderTopColor,
      selectBorder: selectStyle.borderTopColor,
    }
  })
  assert.equal(filterChrome.switchHeight, filterChrome.selectHeight)
  assert.equal(filterChrome.switchRadius, filterChrome.selectRadius)
  assert.equal(filterChrome.switchBorder, filterChrome.selectBorder)
  await page.getByRole('button', { name: '按项目', exact: true }).click()
  await page.locator('th.history-group').first().waitFor()
  const borders = await page.locator('.runs-panel').evaluate(panel => {
    const group = panel.querySelector('th.history-group')!
    const cell = panel.querySelector('tr.history-task-row td')!
    const groupStyle = getComputedStyle(group)
    const cellStyle = getComputedStyle(cell)
    return {
      groupTopColor: groupStyle.borderTopColor,
      groupTopWidth: groupStyle.borderTopWidth,
      groupBottomWidth: groupStyle.borderBottomWidth,
      rowTopColor: cellStyle.borderTopColor,
      rowTopWidth: cellStyle.borderTopWidth,
    }
  })
  assert.equal(borders.groupTopColor, borders.rowTopColor)
  assert.equal(borders.groupTopWidth, borders.rowTopWidth)
  assert.equal(borders.groupBottomWidth, '0px')
  const firstRow = page.locator('tr.history-task-row').first()
  for (const selector of ['.history-type', '.history-status', '.history-execution']) {
    assert.equal(await firstRow.locator(selector).evaluate(node => getComputedStyle(node).textAlign), 'center')
  }
  for (const selector of ['.history-session', '.history-activity']) {
    assert.equal(await firstRow.locator(selector).evaluate(node => getComputedStyle(node).textAlign), 'left')
  }
  assert.ok(await firstRow.locator('.history-activity .history-duration').count())
  assert.match(await firstRow.locator('.history-actions').evaluate(node => getComputedStyle(node).justifyContent), /start/)
  const readOnlyCell = row('未排期任务').locator('.history-execution')
  assert.equal(await readOnlyCell.evaluate(node => getComputedStyle(node).textAlign), 'center')
  await readOnlyCell.locator('.read-only-task').waitFor()
  const readOnlyLayout = await readOnlyCell.evaluate(node => {
    const cell = node.getBoundingClientRect()
    const status = node.querySelector('.status')!.getBoundingClientRect()
    const tags = node.querySelector('.history-execution-tags')!.getBoundingClientRect()
    return {
      cellCenter: cell.left + cell.width / 2,
      statusCenter: status.left + status.width / 2,
      statusRight: status.right,
      statusCenterY: status.top + status.height / 2,
      tagsLeft: tags.left,
      tagsCenterY: tags.top + tags.height / 2,
    }
  })
  assert.ok(Math.abs(readOnlyLayout.cellCenter - readOnlyLayout.statusCenter) < 1.5)
  assert.ok(readOnlyLayout.tagsLeft >= readOnlyLayout.statusRight)
  assert.ok(Math.abs(readOnlyLayout.statusCenterY - readOnlyLayout.tagsCenterY) < 1.5)
  assert.equal(await row('逾期任务').locator('.task-type-label').evaluate(node => parseFloat(getComputedStyle(node).fontSize)), 12.5)
  assert.equal(await row('逾期任务').locator('.task-schedule-status').evaluate(node => parseFloat(getComputedStyle(node).fontSize)), 12.5)

  await page.goto(`${app.baseUrl}/#/projects`)
  await page.getByRole('heading', { name: '项目与迭代', exact: true }).waitFor()
  const overview = page.getByRole('region', { name: '项目总览' })
  const overviewRow = (name: string) => overview.locator('li.project-overview-row').filter({
    has: page.getByRole('link', { name, exact: true }),
  })
  const deadlineColor = (name: string) => overviewRow(name).locator('.project-deadline')
    .evaluate(node => ({ priority: node.getAttribute('data-priority'), color: getComputedStyle(node).color }))
  const overdueDeadline = await deadlineColor('颜色项目')
  assert.equal(overdueDeadline.priority, 'overdue')
  assert.equal(overdueDeadline.color, statuses.overdue.color)
  const unscheduledDeadline = await deadlineColor('空排期项目')
  assert.equal(unscheduledDeadline.priority, 'unscheduled')
  assert.notEqual(unscheduledDeadline.color, statuses.overdue.color)
  const overviewTasks = overviewRow('颜色项目').getByRole('list', { name: '颜色项目的最近任务' })
  await overviewTasks.waitFor()
  // Render with defaults before preferences load, then refresh to two items once the configuration applies.
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('li.project-overview-row')]
      .find(item => item.querySelector('a.project-overview-project')?.textContent === '颜色项目')
    return row?.querySelectorAll('.project-overview-activity li').length === 2
  })
  assert.equal(await overviewTasks.locator('li').count(), 2)
  assert.equal(await overviewTasks.locator('a').first().evaluate(node => getComputedStyle(node).textDecorationLine), 'none')
  await page.getByRole('link', { name: /^待处理/ }).first().waitFor()

  await page.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${done.id}`)
  const summary = page.locator('.iteration-summary')
  await summary.waitFor()
  assert.equal(await summary.locator('.task-schedule-status').getAttribute('data-status'), 'done')
  await page.setViewportSize({ width: 390, height: 844 })
  await chooseSelectOption(summary.locator('.plan-status-control .ui-select-trigger'), 'in-progress')
  await summary.locator('.task-schedule-status[data-status="in-progress"]').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${planned.id}`)
  await page.locator('.iteration-summary').waitFor()
  const todayDeadline = page.locator('.iteration-summary .project-deadline')
  assert.equal(await todayDeadline.getAttribute('data-priority'), 'today')
  const todayColor = await todayDeadline.evaluate(node => getComputedStyle(node).color)
  assert.notEqual(todayColor, statuses['in-progress'].color)
  assert.notEqual(todayColor, statuses.planned.color)

  await page.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${active.id}`)
  await page.locator('.iteration-summary').waitFor()
  const tomorrowDeadline = page.locator('.iteration-summary .project-deadline')
  assert.equal(await tomorrowDeadline.getAttribute('data-priority'), 'tomorrow')
  const tomorrowColor = await tomorrowDeadline.evaluate(node => getComputedStyle(node).color)
  assert.notEqual(tomorrowColor, statuses['in-progress'].color)
  assert.notEqual(tomorrowColor, statuses.planned.color)
})
