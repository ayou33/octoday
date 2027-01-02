import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectedOptionValue } from '../support.ts'

test('project history: new and old defaults, provider content authorization, and reauthorization after downgrade', { timeout: 60_000 }, async t => {
  const { app, h, browser } = await browserHarness(t)
  const input = { name: 'Review project', directory: h.project }
  const project = await app.api<Project>('/config/projects', 'POST', input)
  assert.equal(project.historyAccess, 'records')
  assert.equal(project.apiHistory, false)
  const path = `/config/projects/${project.id}`
  const update = (patch: Partial<Project>) => app.api<Project>(path, 'PUT', { ...input, ...patch })
  await assert.rejects(app.api(path, 'PUT', { ...input, historyAccess: 'all' }), /400/)
  await assert.rejects(app.api(path, 'PUT', { ...input, apiHistory: 'false' }), /400/)

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(12_000)
  const url = `${app.baseUrl}/#/projects/${project.id}`
  await page.goto(url, { timeout: 30_000 })
  const edit = () => page.getByRole('button', { name: `编辑${input.name}`, exact: true }).click()
  const access = page.getByRole('combobox', { name: '任务可查阅的项目历史' })
  const api = page.getByRole('checkbox', { name: '允许厂商 API 读取历史正文' })
  const save = async () => {
    await page.getByRole('button', { name: '保存配置' }).click()
    await access.waitFor({ state: 'hidden' })
  }
  await edit()
  assert.equal(await selectedOptionValue(access), 'records')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  assert.equal(await api.isChecked(), false)
  await api.check()
  await save()
  assert.equal((await update({})).apiHistory, true)
  await page.reload()
  await edit()
  assert.equal(await api.isChecked(), true)
  await chooseSelectOption(access, 'off')
  assert.equal(await api.isDisabled(), true)
  assert.equal(await api.isChecked(), false)
  await save()
  assert.equal((await update({})).historyAccess, 'off')
  assert.equal((await update({ historyAccess: 'summary', apiHistory: true })).apiHistory, false)
  assert.equal((await update({ historyAccess: 'records' })).apiHistory, false)

  // Reproduce an unmigrated row without passing through the new-project defaults.
  const db = new DatabaseSync(join(h.dir, 'data', 'workbench.sqlite'))
  try {
    const result = db.prepare(`UPDATE configs SET json = json_remove(json, '$.historyAccess', '$.apiHistory')
      WHERE kind = 'projects' AND id = ?`).run(project.id)
    assert.equal(result.changes, 1)
  } finally { db.close() }
  const narrow = await browser.newPage({ locale: 'en-US', viewport: { width: 390, height: 844 } })
  narrow.setDefaultTimeout(12_000)
  await narrow.goto(url)
  await narrow.getByRole('button', { name: `Edit ${input.name}`, exact: true }).click()
  const level = narrow.getByRole('combobox', { name: 'Project history available to tasks' })
  assert.equal(await selectedOptionValue(level), 'summary')
  assert.equal(await narrow.getByRole('checkbox', { name: 'Allow provider APIs to read history content' }).isDisabled(), true)
  assert.ok(await narrow.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  assert.equal((await update({})).historyAccess, 'summary')
})
