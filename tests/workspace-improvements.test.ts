import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { deleteRunData } from '../server/storage/project-cleanup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run } from '../shared/contracts.ts'
import { Store } from '../server/storage/index.ts'
import { initializeSearch } from '../server/storage/history-search.ts'
import { mergeConfig } from '../src/config-merge.ts'
import { draftPrefix, draftPreview, hasDraftChanges, readDrafts, restoreText } from '../src/tasks/task-draft.ts'

function fixture(store: Store): Run {
  const project = store.saveConfig('projects', { name: '示例项目', description: '', directory: process.cwd(), testCommand: null })
  const createdAt = '2026-01-02T00:00:00.000Z'
  return {
    id: 'root', title: '任务标题', project, goal: '修复日历卡片', brief: '背景', details: { scope: '跨月份' },
    templateName: '', stages: [], resources: [], accounts: [], status: 'succeeded', stageIndex: 0, dueDate: '2026-01-05',
    attempts: [[{ number: 1, startedAt: createdAt, status: 'succeeded', output: '输出包含 "Quoted" 文本',
      fileChanges: { coverage: 'workspace', total: 1, files: [{ path: 'src/Plans.tsx', kind: 'modified' }] } }]],
    pending: [], createdAt, updatedAt: createdAt,
  }
}

test('历史搜索保留归并范围，匹配短词、引号、文件和续改，更新删除后清除旧索引', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const run = fixture(store)
  store.saveRun(run)
  const search = (query: string, searchScope: 'all' | 'content' | 'result' | 'files' | 'title' = 'all') =>
    store.runPage({ archived: false, limit: 10, query, searchScope }).records
  assert.equal(search('日历', 'title').length, 0)
  assert.equal(search('示例', 'title').length, 1)
  assert.equal(search('日历', 'content')[0].match?.id, run.id)
  assert.equal(search('跨月份', 'content').length, 1)
  assert.equal(search('"quoted"', 'result')[0].match?.attempt, 1)
  assert.equal(search('plans.tsx', 'files')[0].match?.path, 'src/Plans.tsx')
  assert.equal(search('plans.tsx', 'content').length, 0)
  const child = { ...run, id: 'child', goal: '后续调整布局', continuation: { parentId: run.id, parentTitle: run.title, mode: 'handoff' as const } }
  store.saveRun(child)
  assert.equal(search('调整布局')[0].match?.id, child.id)
  assert.equal(search('跨月份').length, 1)
  assert.equal(store.runPage({ archived: false, limit: 10, query: '调整布局', searchScope: 'all', projectId: 'other' }).records.length, 0)
  run.goal = '新内容'
  store.saveRun(run)
  assert.equal(search('日历卡片').length, 0)
  store.db.exec("DELETE FROM history_text; DELETE FROM settings WHERE key='history-search-v1'")
  initializeSearch(store)
  assert.equal(search('新内容').length, 1)
  deleteRunData(store.db, ['child'])
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM history_fts WHERE history_fts MATCH '调整布局'").get()?.n, 0)
  assert.equal(search('调整布局').length, 0)
})

test('排期摘要缓存随验收、续改、归档和手动排期变化失效', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const run = fixture(store)
  store.saveRun(run)
  assert.equal(store.scheduledTaskBrief()[0]?.status, 'planned')
  const before = store.scheduledTaskBrief()
  assert.equal(store.scheduledTaskBrief(), before)
  run.reviewItems = [{ id: 'one', text: '复查' }]
  store.saveRun(run)
  assert.equal(store.scheduledTaskBrief().length, 1)
  const child = { ...run, id: 'child', createdAt: '2026-01-03T00:00:00.000Z',
    continuation: { parentId: run.id, parentTitle: run.title, mode: 'handoff' as const, reviewItemId: 'one' },
    reviewItems: [{ id: 'one', text: '复查', review: { status: 'passed' as const, note: '', updatedAt: run.createdAt } }] }
  store.saveRun(child)
  assert.equal(store.scheduledTaskBrief()[0]?.status, 'planned')
  assert.equal(store.scheduledTasks({ startDate: '2026-01-01', endDate: '2026-01-31' })[0].complete, true)
  child.archivedAt = run.createdAt
  store.saveRun(child)
  assert.equal(store.scheduledTaskBrief().length, 1)
  store.saveRun({ ...run, taskPlan: { status: 'done' } })
  assert.deepEqual(store.scheduledTaskBrief(), [])
})

test('三方合并保留互不冲突的字段并报告双方修改和删除', () => {
  const base = { name: '甲', description: '原始', schedule: { status: 'done' } }
  const mine = { name: '乙', description: '原始' }
  const current = { name: '丙', description: '最新', schedule: { status: 'pending' } }
  const { merged, conflicts } = mergeConfig(base, mine, current)
  assert.equal(merged.description, '最新')
  assert.deepEqual(conflicts.map(item => item.key), ['name', 'schedule'])
  assert.equal(conflicts[1].mine, undefined)
  assert.equal(mergeConfig(base, mine, mine).conflicts.length, 0)
})

test('任务草稿仅在名称或目标有实质修改时保存', () => {
  const empty = { text: '' }
  const settings = { brief: '', readOnly: true, engineId: 'codex' }
  assert.equal(hasDraftChanges({ text: '  ', settings }, empty), false)
  assert.equal(hasDraftChanges({ text: '分析' }, empty), true)
  assert.equal(hasDraftChanges({ text: '', settings: { brief: '', title: '调查' } }, empty), true)
  const original = { text: '目标', settings: { brief: '', title: '已有' } }
  assert.equal(hasDraftChanges({ text: '目标 ', settings: { ...settings, title: '已有' } }, original), false)
  assert.equal(hasDraftChanges({ text: '新目标', settings }, original), true)
  assert.equal(hasDraftChanges({ text: '', settings }, original), false)
})

test('草稿按保存时间倒序显示，兼容无时间记录的旧草稿，预览为名称点号目标', () => {
  const values = [
    { text: '旧草稿' },
    { text: ' ', settings: { title: '仅有名称' }, savedAt: '2026-12-14T11:12:00.000Z' },
    { text: '第一行\n  第二行', settings: { title: '排版' }, savedAt: '2026-12-15T11:12:00.000Z' },
  ]
  const storage = { length: values.length, key: String, getItem: (key: string) => JSON.stringify(values[Number(key)]) }
  const drafts = readDrafts(storage, '')
  assert.deepEqual(drafts.map(item => draftPreview(item.value)), ['排版 · 第一行 第二行', '仅有名称', '旧草稿'])
  assert.equal(drafts[0].value.text, values[2].text)
  assert.equal(drafts[2].value.savedAt, undefined)
})

test('草稿隔离作用域，忽略损坏项和不应恢复的请求字段，保留现有输入', () => {
  const prefix = draftPrefix('dir', 'project', 'iteration', 'workspace', 'edit')
  const other = draftPrefix('dir', 'project', 'iteration', 'workspace', undefined, 'edit')
  const entries = new Map([[prefix + 'a', JSON.stringify({ text: '已写目标', settings: { brief: '说明', requestId: 'invalid' } })],
    [prefix + 'bad', '{'], [other + 'a', '{"text":"续改"}']])
  const storage = { length: entries.size, key: (i: number) => [...entries.keys()][i], getItem: (key: string) => entries.get(key) } as Storage
  assert.deepEqual(readDrafts(storage, prefix).map(item => item.value), [{ text: '已写目标', settings: { brief: '说明' } }])
  assert.equal(restoreText('', '本次输入', '原有内容'), '本次输入\n\n原有内容')
  assert.equal(restoreText('原目标', '原目标', '修改后'), '修改后')
})

test('配置写入核对旧快照，冲突不覆盖，合并后的重试使用新快照', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const base = store.saveConfig('projects', { name: '原名', description: '', directory: process.cwd(), testCommand: null })
  const changed = store.saveConfig('projects', { ...base, description: '新的背景' }, base.id)
  const mine = { ...base, name: '新名称' }
  const deps = { store: () => store, workflow: () => undefined } as unknown as ApiDeps
  async function put(body: object) {
    const url = new URL('/api/config/projects/' + base.id, 'http://localhost')
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),
      { method: 'PUT', headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage
    let status = 0
    const res = { writeHead(code: number) { status = code }, end() {} } as unknown as ServerResponse
    await api(deps, req, res, url, url.pathname.slice(1).split('/'))
    return status
  }
  assert.equal(await put({ ...mine, expectedConfig: base }), 409)
  assert.deepEqual(store.getConfig('projects', base.id), changed)
  const { merged, conflicts } = mergeConfig(base, mine, changed)
  assert.deepEqual(conflicts, [])
  assert.equal(await put({ ...merged, expectedConfig: changed }), 200)
  assert.deepEqual(store.getConfig('projects', base.id), { ...changed, name: '新名称' })
})
