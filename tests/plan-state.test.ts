import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Catalog, Iteration, Project, Run } from '../shared/contracts.ts'
import { Store } from '../server/storage/index.ts'
import { initializePlanState } from '../server/storage/plan-state.ts'
import { harness, serve, stage, waitForRun } from './support.ts'

test('Legacy schedules are finalized once, manual values kept, and missing completion times are not backfilled', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '迁移', directory: process.cwd(), description: '', testCommand: null })
  const at = new Date().toISOString()
  const root: Run = { id: 'root', project, title: '旧任务', status: 'succeeded', createdAt: at, updatedAt: at,
    dueDate: '2026-02-04', templateName: '', stages: [], attempts: [], pending: [], resources: [], accounts: [], brief: '', stageIndex: 0 }
  store.writeRun(root)
  store.writeRun({ ...root, id: 'explicit', taskPlan: { status: 'planned' } })
  store.writeRun({ ...root, id: 'pending', reviewItems: [{ id: 'review', text: '待确认' }] })
  store.writeRun({ ...root, id: 'no-date', dueDate: undefined })
  store.db.exec('DROP TRIGGER clear_task_plan_history; DROP TRIGGER clear_iteration_plan_history; DROP TABLE plan_status_history')
  initializePlanState(store)
  initializePlanState(store)
  assert.equal(store.getRun('root')?.planStatus, 'done')
  assert.equal(store.getRun('root')?.completedAt, undefined)
  assert.equal(store.getRun('explicit')?.planStatus, 'planned')
  assert.equal(store.getRun('pending')?.planStatus, 'in-progress')
  assert.equal(store.getRun('no-date')?.planStatus ?? 'planned', 'planned')
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM plan_status_history').get()?.n, 3)
})

test('Starting, follow-up turns, retries, and continuations reopen the plan; queued and execution results do not modify it', { timeout: 60000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await api<Project>('/config/projects', 'POST', { name: '状态', directory: h.project })
  const template = await api<{ id: string }>('/config/templates', 'POST', { name: '两阶段', description: '',
    stages: [stage('阶段一', { advance: 'manual' }), stage('阶段二', { prompt: 'HOLD_FOR_CANCEL' })] })
  const dispatch = (extra: object) => api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal: '执行', start: true, ...extra,
  })
  const set = (id: string, expected: string, status: string, kind = 'tasks') =>
    api('/plans/' + kind + '/' + id + '/status', 'PATCH', { status, expected })
  const run = await dispatch({ templateId: template.id })
  const gate = await waitForRun(api, run.id, 'waiting_stage')
  assert.equal(gate.planStatus, 'in-progress')
  await set(run.id, 'in-progress', 'done')
  await assert.rejects(set(run.id, 'in-progress', 'planned'), /409/)
  const queued = await dispatch({ goal: '排队' })
  assert.equal((await waitForRun(api, queued.id, 'queued')).planStatus ?? 'planned', 'planned')
  await set(queued.id, 'planned', 'done')
  await api('/runs/' + run.id + '/followup', 'POST', { text: '补充指令', delivery: 'next' })
  const resumed = await waitForRun(api, run.id, 'waiting_stage', item => item.planStatus === 'in-progress')
  assert.equal(resumed.completedAt, undefined)
  await set(run.id, 'in-progress', 'done')
  await api('/runs/' + run.id + '/advance', 'POST', {})
  const second = await waitForRun(api, run.id, 'running', item => item.stageIndex === 1 && !!item.attempts[1][0].sessionId)
  assert.equal(second.planStatus, 'done')
  await api('/runs/' + run.id + '/stop', 'POST', {})
  assert.ok((await waitForRun(api, run.id, 'stopped')).completedAt)
  assert.equal((await waitForRun(api, queued.id, 'succeeded')).planStatus, 'in-progress')
  await api('/runs/' + run.id + '/retry', 'POST', {})
  await waitForRun(api, run.id, 'running', item => item.planStatus === 'in-progress')
  await api('/runs/' + run.id + '/stop', 'POST', {})
  await waitForRun(api, run.id, 'stopped')
  await set(queued.id, 'in-progress', 'done')
  const child = await dispatch({ goal: '续改', continuation: { parentId: queued.id, mode: 'resume' } })
  await waitForRun(api, child.id, 'succeeded')
  assert.equal((await api<Run>('/runs/' + queued.id)).planStatus, 'in-progress')
  const iteration = await api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '未排期' })
  await set(iteration.id, 'planned', 'done', 'iterations')
  const member = await dispatch({ iterationId: iteration.id })
  await waitForRun(api, member.id, 'succeeded')
  const latest = (await api<Catalog>('/catalog')).iterations.find(item => item.id === iteration.id)
  assert.equal(latest?.planStatus, 'in-progress')
  assert.equal(latest?.completedAt, undefined)
})
