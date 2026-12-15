import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { projectStorage } from '../server/storage/maintenance.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import type { Run } from '../shared/contracts.ts'
import { projectActions } from '../src/projects/project-actions.ts'
import { draftPreviewSchema } from '../shared/schemas.ts'

const project = { name: '示例', description: '项目背景正文', directory: process.cwd(), testCommand: null }
const dates = { startDate: '2026-01-01', endDate: '2026-01-02', status: 'in-progress' as const }

test('变更通知合并同批写入，仅包含类别，退订后停止', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const messages: string[][] = []
  const unsubscribe = store.changes.subscribe(topics => messages.push(topics))
  store.saveConfig('projects', project)
  store.saveConfig('projects', project)
  store.saveConfig('plan-items', { ...dates, name: '普通计划', notes: '' })
  await wait(360)
  assert.deepEqual(messages, [['catalog', 'plans']])
  unsubscribe()
  store.saveConfig('projects', project)
  await wait(340)
  assert.equal(messages.length, 1)
})

test('草稿预览使用本机经验，API 遵守排除范围，预览不持久化任务或请求在线正文', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const owner = store.saveConfig('projects', project)
  const element = { projectId: owner.id, name: '文本要素', category: '需求', value: '敏感正文样例',
    kind: 'text' as const, prompt: '', accountId: '', fetch: false }
  const resource = store.saveConfig('resources', element)
  store.saveConfig('resources', { ...element, name: '在线要素', kind: 'url', value: 'https://example.invalid/doc', fetch: true })
  store.db.prepare('INSERT INTO project_experiences VALUES (?, ?, NULL, ?, ?, ?)').run('e', owner.id, 'key', dates.endDate,
    JSON.stringify({ id: 'e', text: '仅本机匹配经验', revision: 1, status: 'active', projectId: owner.id }))
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('不能访问网络') })
  const { stage, ...input } = draftPreviewSchema.parse({ stage: 0, projectId: owner.id, requestId: randomUUID(),
    goal: '准备验收', engineId: 'codex-default' })
  const preview = await workflow.previewNewTask(input, stage)
  assert.match(preview.text, /准备验收/)
  assert.match(preview.focusHint!, /测试验收/)
  assert.ok(preview.text.includes(preview.focusHint!))
  assert.match(preview.text, /项目背景正文/)
  assert.match(preview.text, /仅本机匹配经验/)
  assert.ok(preview.items.some(item => item.status === 'pending'))
  const engine = store.saveModelApi({ provider: 'openai', model: 'example' }, 'test-key')
  const api = await workflow.previewNewTask({ ...input, engineId: engine.id, apiExcluded: [resource.id] }, 0)
  assert.ok(api.api)
  assert.doesNotMatch(JSON.stringify(api), /仅本机匹配经验|敏感正文样例/)
  assert.ok(api.items.some(item => item.status === 'excluded' && item.id === 'resource:' + resource.id))
  assert.equal(network.mock.callCount(), 0)
  assert.deepEqual(store.listRuns(), [])
})

test('项目待办遵循归属、逾期与归档规则，直达交互', () => {
  const props = { projectId: 'p', iterations: [{ id: 'i', name: '迭代', description: '', projectId: 'p', schedule: dates },
    { id: 'archived', name: '历史', description: '', projectId: 'p', schedule: dates, archivedAt: dates.endDate }],
    tasks: [{ ...dates, projectId: 'p', runId: 'r' }, { ...dates, projectId: 'other', runId: 'else' }],
    attention: [{ id: 'q', kind: 'reply' as const, runId: 'r', title: '确认', projectId: 'p', project: '示例', interactionId: 'ask', updatedAt: dates.endDate }] }
  const all = projectActions(props, '2026-01-03')
  assert.deepEqual(all.map(([label, rows]) => [label, rows.length]), [['等待回复', 1], ['已逾期', 2]])
  assert.equal(all[0][1][0].href, '#/runs/r?interaction=ask')
  assert.deepEqual(projectActions({ ...props, iterationId: 'i' }, dates.endDate), [])
  assert.equal(projectActions({ ...props, iterationId: 'i' }, '2026-01-03')[0][1].length, 1)
})

test('项目存储统计不重复累加图片和日志，归档续改计作同一任务', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const owner = store.saveConfig('projects', project)
  const run: Run = { id: 'r', project: owner, title: '任务', brief: '', templateName: '', stages: [], stageIndex: 0,
    status: 'succeeded', resources: [], accounts: [], attempts: [], pending: [], createdAt: dates.startDate, updatedAt: dates.endDate }
  store.saveRun(run)
  store.saveRun({ ...run, id: 'child', archivedAt: dates.endDate, continuation: { mode: 'handoff', parentId: 'r', parentTitle: run.title } })
  for (const id of ['a', 'b']) store.db.prepare('INSERT INTO goal_images VALUES (?,?,?,?)').run('r', id, 'image/png', Buffer.alloc(10))
  store.db.prepare('INSERT INTO run_file_previews VALUES (?,?,?,?,?)').run('child', 0, 1, 'a', '中文')
  const [row] = projectStorage(store.db)
  assert.equal(row.tasks, 1)
  assert.equal(row.images, 20)
  assert.equal(row.previews, 6)
  assert.ok(row.logs > 0)
  assert.equal(row.total, row.logs + row.records + 26)
  assert.equal(store.scheduledTaskBrief(true).length, 0)
  store.saveRun({ ...run, dueDate: dates.endDate, taskPlan: { status: 'in-progress' } })
  const linked = store.scheduledTaskBrief(true)
  assert.equal(linked[0].runId, 'r')
  store.append(run, 'agent_text', 'chunk', { text: '输出变化不影响排期' })
  assert.equal(store.scheduledTaskBrief(true), linked)
  store.saveConfig('projects', { ...owner, archivedAt: '2026-01-01T00:00:00.000Z' }, owner.id)
  assert.deepEqual(store.scheduledTaskBrief(true), [])
})
