import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Engine, Project, Run } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectedOptionValue, selectMenu, waitForRun } from '../support.ts'

// Browser pages in this suite run under zh-CN. Chinese selectors, expected labels, and fixture goals below verify the localized UI and preserved user input.

test('Handoff step in follow-up modification lets the user choose an executor and keeps the entered goal', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const cursor = await app.api<Engine>('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const codex = await app.api<Engine>('/config/engines/codex-default', 'PUT',
    { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '交接执行器项目', directory: h.project })
  const parent = await waitForRun(app.api, (await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: '原任务',
  })).id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${parent.id}`)
  const before = page.url()
  await page.getByRole('button', { name: '继续修改', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '继续修改', exact: true })
  await dialog.getByRole('textbox', { name: '任务目标', exact: true }).fill('换执行器继续')
  await dialog.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const handoff = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  await handoff.locator('.handoff-goal').getByText('换执行器继续', { exact: true }).waitFor()
  const executor = handoff.getByRole('combobox', { name: '执行器', exact: true })
  assert.equal(await selectedOptionValue(executor), cursor.id)
  await handoff.getByText('原执行器：Cursor', { exact: true }).waitFor()
  await handoff.getByText('原任务和当前会话保持不变。', { exact: false }).waitFor()
  assert.equal(page.url(), before)
  await page.keyboard.press('Escape')
  const returned = page.getByRole('dialog', { name: '继续修改', exact: true })
  await returned.getByRole('textbox', { name: '任务目标', exact: true }).waitFor()
  assert.equal(page.url(), before)
  await returned.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const switched = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  await chooseSelectOption(switched.getByRole('combobox', { name: '执行器', exact: true }), codex.id)
  await switched.getByText('已更换执行器，新会话将由所选执行器执行，不会保留原会话上下文。', { exact: true }).waitFor()
  await switched.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  await page.waitForURL(url => url.hash !== new URL(before).hash)
  const nextId = new URL(page.url()).hash.split('/').at(-1)!
  const next = await waitForRun(app.api, nextId, 'succeeded')
  assert.equal(next.continuation?.parentId, parent.id)
  assert.equal(next.continuation?.mode, 'handoff')
  assert.equal(next.stages[0].engine?.id, codex.id)
  assert.equal(next.attempts[0][0].contextMode, 'handoff')
  assert.equal(next.goal, '换执行器继续')
  assert.deepEqual(errors, [])
})

test('Quick follow-up choosing handoff opens the executor step and preserves input', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const cursor = await app.api<Engine>('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const codex = await app.api<Engine>('/config/engines/codex-default', 'PUT',
    { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '快捷交接项目', directory: h.project })
  const parent = await waitForRun(app.api, (await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: '原快捷任务',
  })).id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${parent.id}`)
  const before = page.url()
  const guidance = page.locator('.run-guidance')
  const goal = guidance.getByRole('textbox', { name: '继续修改', exact: true })
  await goal.fill('从快捷入口换执行器')
  await guidance.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const handoff = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  await handoff.locator('.handoff-goal').getByText('从快捷入口换执行器', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  const stepOne = page.getByRole('dialog', { name: '继续修改', exact: true })
  await stepOne.getByRole('textbox', { name: '任务目标', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(page.url(), before)
  assert.equal((await goal.innerText()).trim(), '从快捷入口换执行器')
  await guidance.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const retry = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  await chooseSelectOption(retry.getByRole('combobox', { name: '执行器', exact: true }), codex.id)
  await retry.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  await page.waitForURL(url => url.hash !== new URL(before).hash)
  const nextId = new URL(page.url()).hash.split('/').at(-1)!
  const next = await waitForRun(app.api, nextId, 'succeeded')
  assert.equal(next.continuation?.parentId, parent.id)
  assert.equal(next.continuation?.mode, 'handoff')
  assert.equal(next.stages[0].engine?.id, codex.id)
  assert.equal(next.goal, '从快捷入口换执行器')
  assert.deepEqual(errors, [])
})

test('Handoff step in follow-up modification and going back preserve pasted images', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const cursor = await app.api<Engine>('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '交接图片项目', directory: h.project })
  const parent = await waitForRun(app.api, (await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: '原任务',
  })).id, 'succeeded')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${parent.id}`)
  await page.getByRole('button', { name: '继续修改', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '继续修改', exact: true })
  const goal = dialog.getByRole('textbox', { name: '任务目标', exact: true })
  await goal.fill('FIXTURE_GOAL_IMAGE')
  await goal.evaluate(async field => {
    const canvas = document.createElement('canvas')
    canvas.width = 4
    canvas.height = 4
    const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([png], 'image.png', { type: 'image/png' }))
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  const editorImage = goal.getByRole('img', { name: '任务图片', exact: true })
  assert.equal(await editorImage.evaluate(async img => {
    await (img as HTMLImageElement).decode()
    return (img as HTMLImageElement).naturalWidth > 0
  }), true)
  await dialog.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const handoff = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  const handoffImage = handoff.locator('.handoff-goal').getByRole('img', { name: '任务图片', exact: true })
  assert.equal(await handoffImage.evaluate(async img => {
    await (img as HTMLImageElement).decode()
    return (img as HTMLImageElement).naturalWidth > 0
  }), true)
  await page.keyboard.press('Escape')
  const returned = page.getByRole('dialog', { name: '继续修改', exact: true })
  const restoredGoal = returned.getByRole('textbox', { name: '任务目标', exact: true })
  assert.equal(await restoredGoal.getByRole('img', { name: '任务图片', exact: true }).evaluate(async img => {
    await (img as HTMLImageElement).decode()
    return (img as HTMLImageElement).naturalWidth > 0
  }), true)
  assert.equal(await restoredGoal.getByText('FIXTURE_GOAL_IMAGE', { exact: true }).count(), 1)
  await returned.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const switched = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  const before = page.url()
  await switched.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  await page.waitForURL(url => url.hash !== new URL(before).hash)
  const nextId = new URL(page.url()).hash.split('/').at(-1)!
  const next = await waitForRun(app.api, nextId, 'succeeded')
  assert.equal(next.continuation?.parentId, parent.id)
  assert.equal(next.goal, 'FIXTURE_GOAL_IMAGE')
  assert.equal(next.goalImages?.length, 1)
  assert.deepEqual(errors, [])
})

test('Read-only follow-up handoff step restricts executors until workspace writes are allowed', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const cursor = await app.api<Engine>('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'ask' })
  await app.api<Engine>('/config/engines/codex-default', 'PUT',
    { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '只读交接项目', directory: h.project })
  const parent = await waitForRun(app.api, (await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: '只读分析',
  })).id, 'succeeded')
  assert.equal(parent.stages[0].engine?.mode, 'ask')
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  await page.goto(`${app.baseUrl}/#/runs/${parent.id}`)
  await page.getByRole('button', { name: '继续修改', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '继续修改', exact: true })
  await dialog.getByRole('textbox', { name: '任务目标', exact: true }).fill('只读交接')
  await dialog.getByRole('button', { name: '用交接摘要开启新会话', exact: true }).click()
  const handoff = page.getByRole('dialog', { name: '用交接摘要开启新会话', exact: true })
  const executor = handoff.getByRole('combobox', { name: '执行器', exact: true })
  assert.equal(await selectedOptionValue(executor), cursor.id)
  const menuOptions = () => selectMenu(executor).locator('[role="option"]').allTextContents()
  const readOnlyOptions = await menuOptions()
  assert.ok(readOnlyOptions.some(text => text.includes('Cursor') && text.includes('无法保证只读')), readOnlyOptions.join(' | '))
  assert.ok(readOnlyOptions.some(text => text.includes('Codex') && !text.includes('无法保证只读')), readOnlyOptions.join(' | '))
  await handoff.getByRole('checkbox', { name: '允许写入工作区' }).check()
  const writeOptions = await menuOptions()
  assert.equal(writeOptions.some(text => text.includes('无法保证只读')), false)
  assert.equal(await handoff.getByRole('button', { name: '开启写入会话', exact: true }).count(), 1)
})
