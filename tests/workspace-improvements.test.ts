import { deleteRunData } from '../server/storage/project-cleanup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run } from '../shared/contracts.ts'
import { Store } from '../server/storage/index.ts'
import { initializeSearch } from '../server/storage/history-search.ts'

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
  assert.deepEqual(store.scheduledTaskBrief(), [])
  const before = store.scheduledTaskBrief()
  assert.equal(store.scheduledTaskBrief(), before)
  run.reviewItems = [{ id: 'one', text: '复查' }]
  store.saveRun(run)
  assert.equal(store.scheduledTaskBrief().length, 1)
  const child = { ...run, id: 'child', createdAt: '2026-01-03T00:00:00.000Z',
    continuation: { parentId: run.id, parentTitle: run.title, mode: 'handoff' as const, reviewItemId: 'one' },
    reviewItems: [{ id: 'one', text: '复查', review: { status: 'passed' as const, note: '', updatedAt: run.createdAt } }] }
  store.saveRun(child)
  assert.deepEqual(store.scheduledTaskBrief(), [])
  assert.equal(store.scheduledTasks({ startDate: '2026-01-01', endDate: '2026-01-31' })[0].complete, true)
  child.archivedAt = run.createdAt
  store.saveRun(child)
  assert.equal(store.scheduledTaskBrief().length, 1)
  store.saveRun({ ...run, taskPlan: { status: 'done' } })
  assert.deepEqual(store.scheduledTaskBrief(), [])
})
