import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { configSchemas, dispatchSchema } from '../shared/schemas.ts'
import { taskQuality } from '../server/run/quality.ts'
import { accessReport, recordAccess } from '../shared/task-quality.ts'
import type { Attempt, Resource } from '../shared/contracts.ts'
import { factConflicts } from '../shared/facts.ts'

const base = { name: '奖励发放', category: '需求', kind: 'text' as const, value: '自动发放', prompt: '产品已确认',
  fetch: false, accountId: '', factStatus: 'confirmed' as const, critical: true as const }

function fixture(t: test.TestContext) {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '项目', directory: process.cwd(), description: '', testCommand: null })
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture' }, 'fixture-key')
  const resource = store.saveConfig('resources', { ...base, projectId: project.id })
  const input = dispatchSchema.parse({ requestId: randomUUID(), goal: '核对发放条件', projectId: project.id, engineId: api.id, start: false })
  return { store, workflow, project, resource, input }
}

test('事实按任务授权和层级比对，不自动采纳冲突或历史结论', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const iteration = store.saveIteration({ projectId: project.id, name: '本期', description: '' })
  input.iterationId = iteration.id
  const other = store.saveConfig('resources', { ...base, name: ' 奖励发放 ', value: '手动领取', projectId: project.id, iterationId: iteration.id })
  assert.equal(configSchemas.resources.parse(resource).critical, true)
  assert.equal(configSchemas.resources.safeParse({ ...resource, kind: 'url' }).success, false)
  assert.equal(factConflicts([resource, other]).size, 2)
  const preview = await workflow.previewNewTask(input, 0)
  assert.match(preview.text, /存在冲突/)
  assert.equal(preview.items.filter(item => item.conflict).length, 2)
  const hidden = await workflow.previewNewTask({ ...input, apiExcluded: [other.id] }, 0)
  assert.doesNotMatch(hidden.text, /手动领取|存在冲突/)
  store.saveConfig('resources', { ...other, factStatus: 'superseded' }, other.id)
  const latest = await workflow.previewNewTask(input, 0)
  assert.doesNotMatch(latest.text, /手动领取|存在冲突/)
  assert.match(latest.text, /已被替代/)
  assert.equal(latest.items.filter(item => item.critical).length, 1)
})

test('记录路径、页码和失败次数，已结束的尝试不受回看影响', () => {
  const resource: Resource = { ...base, id: 'r', projectId: 'p', kind: 'file', factStatus: undefined }
  const attempt: Attempt = { status: 'running', number: 1, startedAt: '', materialAccess: [],
    promptContext: { submitted: { mode: 'fresh', items: [{ id: 'resource:r', label: '文件', status: 'on-demand', critical: true }] } } }
  recordAccess(attempt, resource, 'http', { content: 'private.txt' })
  recordAccess(attempt, resource, 'tool', { local: { files: [] } })
  recordAccess(attempt, resource, 'tool', undefined)
  assert.equal(accessReport(attempt)[0].hasBody, false)
  const url = { ...resource, kind: 'url' as const, fetch: true }
  recordAccess(attempt, url, 'tool', { content: '内容' }, 2)
  recordAccess(attempt, url, 'tool', { content: '内容' }, 2)
  attempt.status = 'succeeded'
  recordAccess(attempt, url, 'tool', { content: '内容' }, 3)
  assert.deepEqual(attempt.materialAccess?.[1], { id: 'resource:r', channel: 'tool', reference: 1, body: 2, failed: 1, pages: [2] })
  assert.doesNotMatch(JSON.stringify(attempt.materialAccess), /private|内容/)
})

test('模拟 API 真实执行，索引与回看不计数，验收修改保留首个明确结论，归档后移出评估', async t => {
  const { workflow, store, resource, input, project } = fixture(t)
  const itemId = randomUUID()
  const id = 'resource:' + resource.id
  const replies = ['{"tool":"list_context"}', JSON.stringify({ tool: 'read_context', id }), '完成']
  const draft = await workflow.dispatch({ ...input, taskType: 'design', goal: '按设计稿还原发放按钮', reviewItems: [{ id: itemId, text: '奖励到账' }] })
  t.mock.method(globalThis, 'fetch', async () => {
    if (replies.length === 3) await workflow.readContext(draft.id, 0, id)
    return Response.json({ choices: [{ message: { content: replies.shift() }, finish_reason: 'stop' }] })
  })
  await workflow.readContext(draft.id, 0, id)
  await workflow.start(draft.id, draft.revision)
  await workflow.waitForCleanup()
  const run = store.getRun(draft.id)!
  assert.equal(run.status, 'succeeded')
  await workflow.readContext(run.id, 0, id)
  assert.deepEqual(run.attempts[0][0].materialAccess?.map(entry => [entry.channel, entry.body]), [['http', 1], ['tool', 1]])
  for (const status of ['failed', 'passed'] as const) {
    workflow.review(run.id, itemId, { status, revision: store.getRun(run.id)!.revision! })
  }
  const report = taskQuality(store, project.id)
  assert.equal(report.goals, 1)
  assert.equal(report.inferred, 1)
  assert.equal(report.matched, 1)
  assert.equal(report.measured, 1)
  assert.ok(report.promptChars > 0)
  assert.equal(report.firstPassed, 0)
  assert.equal(report.firstReviewed, 1)
  assert.equal(report.passed, 1)
  assert.equal(report.read, 1)
  assert.equal(report.critical, 1)
  assert.equal(report.sent, 1)
  assert.equal(taskQuality(store, project.id, 'other').tasks, 0)
  store.saveConfig('projects', { ...project, archivedAt: new Date().toISOString() }, project.id)
  assert.equal(taskQuality(store, project.id).tasks, 0)
})
