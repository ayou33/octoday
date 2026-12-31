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

// Chinese titles, goals, scope, and queries stay Chinese to exercise Chinese
// full-text search tokenization, scoping, and follow-up indexing.
test('History search preserves merged scope, matches short terms, quotes, files, and follow-ups, and clears old indexes after updates and deletes', t => {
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

test('Schedule summary cache invalidates on acceptance, continuation, archiving, and manual scheduling', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const run = fixture(store)
  store.saveRun(run)
  assert.equal(store.scheduledTaskBrief()[0]?.status, 'planned')
  const before = store.scheduledTaskBrief()
  assert.equal(store.scheduledTaskBrief(), before)
  run.reviewItems = [{ id: 'one', text: 'Review' }]
  store.saveRun(run)
  assert.equal(store.scheduledTaskBrief().length, 1)
  const child = { ...run, id: 'child', createdAt: '2026-01-03T00:00:00.000Z',
    continuation: { parentId: run.id, parentTitle: run.title, mode: 'handoff' as const, reviewItemId: 'one' },
    reviewItems: [{ id: 'one', text: 'Review', review: { status: 'passed' as const, note: '', updatedAt: run.createdAt } }] }
  store.saveRun(child)
  assert.equal(store.scheduledTaskBrief()[0]?.status, 'planned')
  assert.equal(store.scheduledTasks({ startDate: '2026-01-01', endDate: '2026-01-31' })[0].complete, true)
  child.archivedAt = run.createdAt
  store.saveRun(child)
  assert.equal(store.scheduledTaskBrief().length, 1)
  store.saveRun({ ...run, taskPlan: { status: 'done' } })
  assert.deepEqual(store.scheduledTaskBrief(), [])
})

test('Three-way merge keeps non-conflicting fields and reports edits and deletes from both sides', () => {
  const base = { name: 'Original', description: 'Original description', schedule: { status: 'done' } }
  const mine = { name: 'Mine', description: 'Original description' }
  const current = { name: 'Current', description: 'Latest description', schedule: { status: 'pending' } }
  const { merged, conflicts } = mergeConfig(base, mine, current)
  assert.equal(merged.description, 'Latest description')
  assert.deepEqual(conflicts.map(item => item.key), ['name', 'schedule'])
  assert.equal(conflicts[1].mine, undefined)
  assert.equal(mergeConfig(base, mine, mine).conflicts.length, 0)
})

test('Task drafts are saved only when the title or goal has substantive changes', () => {
  const empty = { text: '' }
  const settings = { brief: '', readOnly: true, engineId: 'codex' }
  assert.equal(hasDraftChanges({ text: '  ', settings }, empty), false)
  assert.equal(hasDraftChanges({ text: 'Analyze' }, empty), true)
  assert.equal(hasDraftChanges({ text: '', settings: { brief: '', title: 'Investigate' } }, empty), true)
  const original = { text: 'Goal', settings: { brief: '', title: 'Existing' } }
  assert.equal(hasDraftChanges({ text: 'Goal ', settings: { ...settings, title: 'Existing' } }, original), false)
  assert.equal(hasDraftChanges({ text: 'New goal', settings }, original), true)
  assert.equal(hasDraftChanges({ text: '', settings }, original), false)
})

test('Drafts are listed newest first, tolerate legacy drafts without timestamps, and preview as title dot goal', () => {
  const values = [
    { text: 'Old draft' },
    { text: ' ', settings: { title: 'Title only' }, savedAt: '2026-12-14T11:12:00.000Z' },
    { text: 'First line\n  Second line', settings: { title: 'Layout' }, savedAt: '2026-12-15T11:12:00.000Z' },
  ]
  const storage = { length: values.length, key: String, getItem: (key: string) => JSON.stringify(values[Number(key)]) }
  const drafts = readDrafts(storage, '')
  assert.deepEqual(drafts.map(item => draftPreview(item.value)), ['Layout · First line Second line', 'Title only', 'Old draft'])
  assert.equal(drafts[0].value.text, values[2].text)
  assert.equal(drafts[2].value.savedAt, undefined)
})

test('Drafts isolate scopes, ignore corrupt entries and request fields that should not be restored, and keep existing input', () => {
  const prefix = draftPrefix('dir', 'project', 'iteration', 'workspace', 'edit')
  const other = draftPrefix('dir', 'project', 'iteration', 'workspace', undefined, 'edit')
  const entries = new Map([[prefix + 'a', JSON.stringify({ text: 'Written goal', settings: { brief: 'Note', requestId: 'invalid' } })],
    [prefix + 'bad', '{'], [other + 'a', '{"text":"Follow-up"}']])
  const storage = { length: entries.size, key: (i: number) => [...entries.keys()][i], getItem: (key: string) => entries.get(key) } as Storage
  assert.deepEqual(readDrafts(storage, prefix).map(item => item.value), [{ text: 'Written goal', settings: { brief: 'Note' } }])
  assert.equal(restoreText('', 'This input', 'Existing content'), 'This input\n\nExisting content')
  assert.equal(restoreText('Original goal', 'Original goal', 'Modified'), 'Modified')
})

test('Config writes check the old snapshot, conflicts do not overwrite, and a merged retry uses the new snapshot', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const base = store.saveConfig('projects', { name: 'Original name', description: '', directory: process.cwd(), testCommand: null })
  const changed = store.saveConfig('projects', { ...base, description: 'New background' }, base.id)
  const mine = { ...base, name: 'New name' }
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
  assert.deepEqual(store.getConfig('projects', base.id), { ...changed, name: 'New name' })
})
