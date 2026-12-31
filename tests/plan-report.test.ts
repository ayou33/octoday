import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import ExcelJS from 'exceljs'
import type { PlanCalendarData, PlanItem, PlanTaskCandidatePage, Run, WorkspaceStatus } from '../shared/contracts.ts'
import { deliveryDates, localPlanDate, planReportDates, scheduledPlanStatus } from '../shared/plans.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema, planReportSchema } from '../shared/schemas.ts'
import { buildPlanReport } from '../server/plan-report.ts'
import { Workflow } from '../server/run/workflow.ts'
import { recordPlanChange, planAt } from '../server/storage/plan-state.ts'
import { Store } from '../server/storage/index.ts'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { workspaceContext } from '../server/workspace/context.ts'
import { listWorkspaceTasks, readWorkspaceTask } from '../server/workspace/tasks.ts'

function planRequests(store: Store, workflow: Workflow) {
  const deps = { store: () => store, workflow: () => workflow } as ApiDeps
  return async <T = unknown>(path: string, method: string, value: object = {}): Promise<T> => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(value))]), {
      method, headers: { 'content-type': 'application/json' },
    }) as unknown as IncomingMessage
    let result: T | undefined
    const res = { writeHead() {}, end(body: string) { result = JSON.parse(body) } } as unknown as ServerResponse
    const url = new URL(path, 'http://localhost')
    await api(deps, req, res, url, url.pathname.split('/').filter(Boolean))
    return result!
  }
}

test('summary ranges cover this week through today, the previous week, and the selected month', () => {
  assert.deepEqual(planReportDates('week', '2026-01-02', '2025-12'), { startDate: '2025-12-29', endDate: '2026-01-02' })
  assert.deepEqual(planReportDates('previous-week', '2026-01-02', '2025-12'), { startDate: '2025-12-22', endDate: '2025-12-28' })
  assert.deepEqual(planReportDates('month', '2026-01-02', '2024-02'), { startDate: '2024-02-01', endDate: '2024-02-29' })
})

test('the calendar writes task and iteration planning fields back, and postponement notes and mixed ordering round-trip', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Planning project', directory: process.cwd(), description: '', testCommand: null })
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const dates = { startDate: today, endDate: tomorrow }
  const iteration = store.saveIteration({ projectId: project.id, name: 'old iteration', description: 'iteration content', schedule: { ...dates, status: 'planned' } })
  const task = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, iterationId: null, engineId: 'codex-default', dueDate: tomorrow, goal: 'original task', start: false,
  }))
  const iterationTask = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: 'codex-default', goal: 'iteration task', start: false,
  }))
  const historyEntry = (id: string) => store.runPage({ archived: false, limit: 10 }).records.find(group => group.source.id === id)
  assert.equal(historyEntry(task.id)?.planStatus, 'planned')
  assert.equal(historyEntry(task.id)?.planEndDate, tomorrow)
  assert.equal(historyEntry(iterationTask.id)?.planStatus, 'planned')
  assert.equal(historyEntry(iterationTask.id)?.planEndDate, tomorrow)
  assert.deepEqual(store.scheduledTaskBrief(), [{ projectId: project.id, endDate: tomorrow, status: 'planned' }])
  const request = planRequests(store, workflow)
  await request(`/api/plans/iterations/${iteration.id}`, 'PATCH', {
    name: 'renamed iteration', endDate: tomorrow, status: 'in-progress', postponementNote: 'waiting for review',
  })
  const updatedIteration = store.getConfig('iterations', iteration.id)!
  assert.equal(updatedIteration.name, 'renamed iteration')
  assert.equal(updatedIteration.description, 'iteration content')
  assert.equal(updatedIteration.schedule?.postponementNote, 'waiting for review')
  assert.equal(historyEntry(iterationTask.id)?.planStatus, 'in-progress')
  assert.equal(historyEntry(iterationTask.id)?.runs[0].status, 'saved')
  await request(`/api/plans/tasks/${task.id}`, 'PATCH', {
    startDate: today, name: 'renamed task', status: 'done', postponementNote: 'add verification before completion',
  })
  const updated = workflow.requireRun(task.id)
  assert.equal(updated.title, 'renamed task')
  assert.equal(updated.status, 'saved')
  assert.equal(updated.dueDate, tomorrow)
  assert.equal(updated.taskPlan?.postponementNote, 'add verification before completion')
  const scheduled = store.scheduledTasks({ startDate: today, endDate: today })[0]
  assert.equal(scheduledPlanStatus(scheduled), 'done')
  assert.deepEqual(store.scheduledTaskBrief(), [])
  assert.equal(scheduled.complete, false)
  assert.equal(historyEntry(task.id)?.planStatus, 'done')
  assert.equal(historyEntry(task.id)?.planEndDate, tomorrow)
  assert.equal(historyEntry(task.id)?.runs[0].status, 'saved')
  assert.equal(store.recentRunGroups(project.id, iteration.id, 5)[0]?.planStatus, 'in-progress')
  const manual = store.saveConfig('plan-items', { ...dates, name: 'standalone plan', status: 'in-progress', notes: '', postponementNote: 'waiting for materials' })
  const second = store.saveConfig('plan-items', { startDate: today, endDate: today, name: 'today only', status: 'planned', notes: '' })
  const marks = [{ label: 'marker', style: 'border' as const, color: '#ffffff' }]
  store.saveConfig('plan-day-marks', { marks }, today)
  store.saveConfig('plan-day-marks', { marks }, tomorrow)
  const order = [`task:${task.id}`, manual.id, `iteration:${iteration.id}`, second.id]
  await request('/api/plans/order', 'POST', { date: today, ids: order })
  assert.deepEqual(store.calendarPlanOrder(dates)[today], order)
  assert.throws(() => store.saveCalendarPlanOrder(tomorrow, order), /日期已变化/)
  const view = await request<PlanCalendarData>(`/api/plans/calendar?startDate=${tomorrow}&endDate=${tomorrow}`, 'GET')
  assert.deepEqual(view.items.map(item => item.id), [manual.id])
  assert.deepEqual(view.iterations.map(item => item.id), [iteration.id])
  assert.deepEqual(view.tasks.map(item => item.rootId), [task.id])
  assert.deepEqual(view.marks.map(item => item.id), [tomorrow])
  assert.deepEqual(view.order[today], order)

  const legacy = await request<PlanItem[]>('/api/config/plan-items/reorder', 'POST', [second.id, manual.id])
  assert.deepEqual(legacy.map(item => [item.id, item.order]), [[second.id, 0], [manual.id, 1]])
  assert.deepEqual(store.calendarPlanOrder(dates)[today], [`task:${task.id}`, second.id, `iteration:${iteration.id}`, manual.id])
  const patched = await request<PlanItem>(`/api/config/plan-items/${second.id}`, 'PATCH', { order: 2 })
  assert.equal(patched.order, 2)
  const partial = await request<{ ids: string[] }>('/api/plans/order', 'POST', { date: today, ids: [manual.id, `task:${task.id}`] })
  assert.deepEqual(partial.ids, [manual.id, `task:${task.id}`, `iteration:${iteration.id}`, second.id])
})

test('first calendar linking writes back only unscheduled direct tasks or iterations and rejects overwrites', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Scheduling project', directory: process.cwd(), description: '', testCommand: null })
  const other = store.saveConfig('projects', { ...project, name: 'Other project' })
  const iteration = store.saveIteration({ projectId: project.id, name: 'unscheduled iteration', description: 'keep description' })
  const archived = store.saveIteration({ projectId: project.id, name: 'archived iteration', description: '' })
  store.changeIteration(archived.id, 'archive')
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const dates = { startDate: '2000-01-01', endDate: '2000-01-02' }
  const input = { projectId: project.id, iterationId: null, engineId: 'codex-default', start: false } as const
  const create = (goal: string, overrides: object = {}) => workflow.dispatch(dispatchSchema.parse({
    ...input, ...overrides, goal, requestId: randomUUID(),
  }))
  const task = await create('unscheduled project task')
  const iterationTask = await create('unscheduled iteration task', { iterationId: iteration.id })
  await create('scheduled task', { dueDate: tomorrow })
  await create('other project task', { projectId: other.id })
  const archivedTask = await create('archived task')
  store.writeRun({ ...archivedTask, archivedAt: archivedTask.updatedAt })
  const continuation = { ...task, id: randomUUID(), title: 'follow-up task', continuation: { parentId: task.id, parentTitle: task.title, mode: 'handoff' as const } }
  store.writeRun(continuation)

  const request = planRequests(store, workflow)
  const candidates = `/api/plans/task-candidates?projectId=${project.id}`
  assert.deepEqual((await request<PlanTaskCandidatePage>(candidates, 'GET')).items.map(item => item.id), [task.id])
  for (let index = 0; index < 20; index++) await create(`ordinary draft ${index}`)
  const first = await request<PlanTaskCandidatePage>(candidates, 'GET')
  assert.equal(first.items.length, 20)
  assert.ok(first.next)
  const next = await request<PlanTaskCandidatePage>(`${candidates}&cursor=${encodeURIComponent(first.next)}`, 'GET')
  assert.equal(next.items.length, 1)
  assert.equal(new Set([...first.items, ...next.items].map(item => item.id)).size, 21)
  const matching = `${candidates}&query=${encodeURIComponent('unscheduled')}`
  assert.deepEqual((await request<PlanTaskCandidatePage>(matching, 'GET')).items, [{ id: task.id, title: task.title }])

  const schedule = { ...dates, projectId: project.id, status: 'in-progress', notes: 'note added from calendar' }
  await assert.rejects(request(`/api/plans/tasks/${iterationTask.id}`, 'POST', schedule), /原始会话/)
  await assert.rejects(request(`/api/plans/tasks/${continuation.id}`, 'POST', schedule), /原始会话/)
  await assert.rejects(request(`/api/plans/tasks/${task.id}`, 'POST', { ...schedule, projectId: other.id }), /所属项目/)
  await assert.rejects(request(`/api/plans/iterations/${archived.id}`, 'POST', schedule), /归档迭代/)
  await assert.rejects(request(`/api/plans/iterations/${iteration.id}`, 'POST', { ...schedule, startDate: today }), /早于开始日期/)
  await request(`/api/plans/tasks/${task.id}`, 'POST', schedule)
  await request(`/api/plans/iterations/${iteration.id}`, 'POST', schedule)
  for (const path of [`/api/plans/tasks/${task.id}`, `/api/plans/iterations/${iteration.id}`]) {
    await assert.rejects(request(path, 'POST', { ...schedule, endDate: tomorrow }), /已有排期/)
  }
  const { projectId: _projectId, ...expectedSchedule } = schedule
  assert.deepEqual(store.getConfig('iterations', iteration.id)?.schedule, expectedSchedule)
  assert.equal(store.getConfig('iterations', iteration.id)?.description, 'keep description')
  assert.deepEqual(store.getRun(task.id)?.taskPlan, { startDate: dates.startDate, status: schedule.status, notes: schedule.notes })
  assert.equal(store.getRun(task.id)?.status, 'saved')
  assert.equal(store.getRun(task.id)?.dueDate, dates.endDate)
  assert.equal(store.getRun(task.id)?.title, task.title)
  assert.equal(store.getRun(continuation.id)?.dueDate, undefined)
  assert.deepEqual((await request<PlanTaskCandidatePage>(matching, 'GET')).items, [])
  const calendar = store.calendar(dates)
  assert.deepEqual(calendar.items, [])
  assert.deepEqual(calendar.tasks.map(item => item.rootId), [task.id])
  assert.deepEqual(calendar.iterations.map(item => item.id), [iteration.id])

  const manual = await request<PlanItem>('/api/config/plan-items', 'POST', { ...dates, name: 'legacy standalone plan', status: 'done' })
  const manualPath = `/api/config/plan-items/${manual.id}`
  const moved = await request<PlanItem>(manualPath, 'PATCH', { startDate: '1999-12-31' })
  assert.equal(moved.startDate, '1999-12-31')
  const edited = await request<PlanItem>(manualPath, 'PUT', { ...moved, endDate: dates.startDate })
  assert.equal(edited.endDate, dates.startDate)
  await assert.rejects(request(manualPath, 'PATCH', { endDate: '1999-12-30' }), /早于开始日期/)
})

test('reports use the re-verification as of the end date, while the calendar and MCP read current authorized delivery results', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'sample', directory: process.cwd(), description: '', testCommand: null })
  const context = await workspaceContext(store, project.id, project.directory)
  const wednesday = new Date('2026-02-04T12:00:00').toISOString()
  const thursday = new Date('2026-02-05T12:00:00').toISOString()
  const item = { id: randomUUID(), text: 'recheck layout' }
  const root: Run = { id: 'review-root', planStatus: 'in-progress', taskPlan: { status: 'in-progress' }, title: 'this week delivery', project, dueDate: '2026-02-04', stageIndex: 0, templateName: '',
    stages: [], attempts: [], pending: [], resources: [], accounts: [], brief: '', status: 'succeeded',
    reviewItems: [{ ...item, review: { status: 'failed' } }], createdAt: wednesday, updatedAt: wednesday }
  const write = (run: Run, at: string) => {
    const event = store.writeRun(run)
    store.db.prepare("UPDATE run_events SET json = json_set(json, '$.at', ?) WHERE seq = ?").run(at, event.seq)
  }
  write(root, wednesday)
  const continuation = { parentId: root.id, parentTitle: root.title, mode: 'handoff', reviewItemId: item.id } as const
  const hidden = { ...root, id: 'other-workspace', project: { ...project, directory: `${project.directory}/other-worktree` },
    continuation, reviewItems: [{ ...item, review: { status: 'passed' as const } }] }
  write(hidden, wednesday)
  const scoped = readWorkspaceTask(store, context, root.id, 'http://127.0.0.1:4317')
  assert.equal(scoped.delivery?.remaining, 1)
  assert.equal(scoped.nextStep.action, 'review_acceptance')
  assert.equal(scoped.nextStep.href, `http://127.0.0.1:4317/#/runs/${root.id}?review=${item.id}`)
  assert.doesNotMatch(JSON.stringify(scoped), /other-workspace/)
  assert.throws(() => readWorkspaceTask(store, context, hidden.id), /没有可读取/)
  write({ ...hidden, archivedAt: wednesday }, wednesday)

  const fix = { ...root, id: 'visible-fix', continuation, reviewItems: [item] }
  const dates = { startDate: '2026-02-04', endDate: '2026-02-04' }
  recordPlanChange(store, 'tasks', root.id, 'planned', 'in-progress', { source: 'execution', runId: root.id }, wednesday)
  write(fix, wednesday)
  assert.equal(store.scheduledTasks(dates)[0].complete, false)
  assert.equal(store.runPage({ archived: false, limit: 5 }).records[0]?.planStatus, 'in-progress')
  assert.equal(listWorkspaceTasks(store, context, undefined, 5).tasks[0].delivery?.remaining, 1)
  write({ ...fix, updatedAt: thursday, reviewItems: [{ ...item, review: { status: 'passed' } }] }, thursday)
  assert.equal(store.scheduledTasks(dates)[0].complete, true)
  assert.equal(store.runPage({ archived: false, limit: 5 }).records[0]?.planStatus, 'in-progress')
  assert.equal(readWorkspaceTask(store, context, root.id).delivery?.remaining, 0)
  const template = '{{completed}}\n\n## Blockers\n{{ongoing}}'
  const atWednesday = await buildPlanReport(store, planReportSchema.parse({ ...dates, template }), 'http://localhost')
  assert.match(atWednesday.markdown, /## Blockers[\s\S]+this week delivery.*1 项待处理/)
  assert.doesNotMatch(atWednesday.markdown, /人工验收全部通过/)
  const atThursday = await buildPlanReport(store, planReportSchema.parse({ ...dates, endDate: '2026-02-05', template }), 'http://localhost')
  assert.match(atThursday.markdown, /this week delivery.*人工验收全部通过/)
})

test('delivery quick dates use the calendar Friday and five workdays from tomorrow', () => {
  assert.deepEqual(deliveryDates('2026-12-04'), {
    today: '2026-12-04', tomorrow: '2026-12-05', friday: '2026-12-04', fifthWorkday: '2026-12-11',
  })
  assert.deepEqual(deliveryDates('2026-12-06'), {
    today: '2026-12-06', tomorrow: '2026-12-07', friday: '2026-12-04', fifthWorkday: '2026-12-11',
  })
})

test('only saved direct project tasks can keep, preserve, and clear the due date', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Signup project', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'current iteration', description: '' })
  const input = { requestId: randomUUID(), projectId: project.id, workspaceDirectory: project.directory, iterationId: null,
    engineId: 'codex-default', goal: 'project-level delivery', start: false }
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const range = { startDate: today, endDate: tomorrow }
  const run = await workflow.dispatch(dispatchSchema.parse({ ...input, dueDate: tomorrow }))
  assert.equal(run.iteration, undefined)
  assert.equal(store.scheduledTasks(range)[0].dueDate, tomorrow)
  await workflow.update(run.id, dispatchSchema.parse(input))
  assert.equal(store.getRun(run.id)?.dueDate, tomorrow)
  await workflow.update(run.id, dispatchSchema.parse({ ...input, dueDate: null }))
  assert.equal(store.getRun(run.id)?.dueDate, undefined)
  assert.equal(store.runPage({ archived: false, limit: 10 }).records.find(group => group.source.id === run.id)?.planStatus, 'planned')
  const iterationTask = await workflow.dispatch(dispatchSchema.parse({ ...input, requestId: randomUUID(), iterationId: iteration.id, dueDate: tomorrow }))
  assert.equal(iterationTask.dueDate, undefined)
  assert.deepEqual(store.scheduledTasks(range), [])
})

test('task forms and the calendar share date validation, and date changes preserve schedule metadata', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Scheduling project', directory: process.cwd(), description: '', testCommand: null })
  const input = { requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal: 'schedule verification', start: false }
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const run = await workflow.dispatch(dispatchSchema.parse({ ...input, planStartDate: tomorrow, dueDate: tomorrow }))
  workflow.updateTaskPlan(run.id, { notes: 'pending tests', status: 'planned' })
  await assert.rejects(workflow.update(run.id, dispatchSchema.parse({ ...input, dueDate: today })), /结束日期不能早于开始日期/)
  assert.throws(() => workflow.updateTaskPlan(run.id, { endDate: today }), /结束日期不能早于开始日期/)
  assert.deepEqual(store.getRun(run.id)?.taskPlan, { startDate: tomorrow, notes: 'pending tests', status: 'planned' })
  await workflow.update(run.id, dispatchSchema.parse({ ...input, planStartDate: today, dueDate: today }))
  assert.equal(store.scheduledTasks({ startDate: today, endDate: today })[0]?.plan?.startDate, today)
  assert.equal(store.getRun(run.id)?.taskPlan?.notes, 'pending tests')
  const oldDate = '2000-01-01'
  const historicalInput = { ...input, requestId: randomUUID(), planStartDate: oldDate, dueDate: oldDate }
  const historical = await workflow.dispatch(dispatchSchema.parse(historicalInput))
  assert.equal(historical.dueDate, oldDate)
  await workflow.update(historical.id, dispatchSchema.parse({ ...historicalInput, planStartDate: '1999-12-31' }))
  const moved = workflow.updateTaskPlan(historical.id, { endDate: '2000-01-02' })
  assert.equal(moved.dueDate, '2000-01-02')
  assert.equal(moved.taskPlan?.startDate, '1999-12-31')
})

test('a module that fails to load in workspace status does not block other modules', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  t.mock.method(store, 'scheduledTaskBrief', () => { throw new Error('scheduling query failed') })
  t.mock.method(console, 'error', () => {})
  const deps = { store: () => store, workflow: () => workflow, preferences: () => defaultPreferences } as ApiDeps
  const req = { method: 'GET' } as IncomingMessage
  let response: WorkspaceStatus | undefined
  const res = { writeHead(status: number) { assert.equal(status, 200) }, end(body: string) { response = JSON.parse(body) } } as unknown as ServerResponse
  await api(deps, req, res, new URL('http://localhost/api/workspace-status'), ['api', 'workspace-status'])
  assert.deepEqual(response?.activity, { data: 0 })
  assert.deepEqual(response?.experiences, { data: 0 })
  assert.match(response?.plans.error ?? '', /暂时无法刷新/)
})

test('workspace status returns the number of unfinished tasks and resets to zero when they finish', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'execution count', directory: process.cwd(), description: '', testCommand: null })
  const stage = { ...store.getConfig('templates', 'requirements-brief')!.stages[0], engine: null }
  const at = '2026-03-10T12:00:00.000Z'
  const write = (id: string, status: Run['status']) => {
    const run: Run = {
      id, title: id, brief: '', goal: id, project, templateName: '', stages: [stage], status, stageIndex: 0,
      attempts: [[{ number: 1, status: status === 'succeeded' ? 'succeeded' : 'running', startedAt: at,
        ...(status === 'succeeded' ? { endedAt: at } : {}) }]],
      pending: [], resources: [], accounts: [], createdAt: at, updatedAt: at,
    }
    store.writeRun(run)
    return run
  }
  const queued = write('queued', 'queued')
  const running = write('running', 'running')
  write('done', 'succeeded')
  const deps = { store: () => store, workflow: () => workflow, preferences: () => defaultPreferences } as ApiDeps
  const req = { method: 'GET' } as IncomingMessage
  let response: WorkspaceStatus | undefined
  const res = { writeHead(status: number) { assert.equal(status, 200) }, end(body: string) { response = JSON.parse(body) } } as unknown as ServerResponse
  await api(deps, req, res, new URL('http://localhost/api/workspace-status'), ['api', 'workspace-status'])
  assert.deepEqual(response?.activity, { data: 2 })
  assert.equal(store.activeRunCount(), 2)
  store.writeRun({ ...queued, status: 'succeeded', attempts: [[{ number: 1, status: 'succeeded', startedAt: at, endedAt: at }]] })
  store.writeRun({ ...running, status: 'succeeded', attempts: [[{ number: 1, status: 'succeeded', startedAt: at, endedAt: at }]] })
  assert.equal(store.activeRunCount(), 0)
})

test('date summaries include overlapping iterations and linked sessions, preserving cross-week progress and confirmed verification results', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Signup project', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'cross-week iteration', description: '',
    schedule: { startDate: '2026-03-01', endDate: '2026-03-13', status: 'in-progress' } })
  const unplanned = store.saveIteration({ projectId: project.id, name: 'unscheduled iteration', description: '' })
  const stage = { ...store.getConfig('templates', 'requirements-brief')!.stages[0], engine: null }
  const before = new Date('2026-03-06T12:00:00').toISOString()
  const during = new Date('2026-03-10T12:00:00').toISOString()
  const after = new Date('2026-03-14T12:00:00').toISOString()
  const write = (id: string, title: string, overrides: Partial<Run> = {}) => {
    const run: Run = { id, title, brief: '', goal: title, project, iteration, templateName: '', stages: [stage], status: 'succeeded',
      stageIndex: 0, attempts: [[{ number: 1, status: 'succeeded', startedAt: before, endedAt: during,
        test: { code: 0, signal: null, ms: 50 }, acceptance: { status: 'passed', message: '' } }]], pending: [], resources: [], accounts: [],
      createdAt: before, updatedAt: during, ...overrides }
    store.writeRun(run)
    return run
  }
  const released = store.saveIteration({ projectId: project.id, name: 'delivered iteration', description: '',
    schedule: { startDate: '2026-03-01', endDate: '2026-03-13', status: 'planned' } })
  recordPlanChange(store, 'iterations', released.id, 'in-progress', 'done', { source: 'manual' }, during)
  recordPlanChange(store, 'iterations', iteration.id, 'planned', 'in-progress', { source: 'execution' }, before)
  recordPlanChange(store, 'tasks', 'project-task', 'planned', 'done', { source: 'manual' }, during)
  recordPlanChange(store, 'tasks', 'overlapping', 'planned', 'in-progress', { source: 'execution' }, during)
  recordPlanChange(store, 'tasks', 'project-task', 'done', 'in-progress', { source: 'continuation' }, after)
  assert.equal(planAt(store, 'tasks', 'project-task', after).completedAt, during)
  assert.equal(planAt(store, 'tasks', 'project-task', '2026-03-20').completedAt, undefined)
  write('root', 'signup rules', { iteration: released, dueDate: '2026-03-10' })
  write('follow-up', 'handle remaining edges', { iteration: released, createdAt: during, continuation: { parentId: 'root', mode: 'handoff', parentTitle: 'signup rules' } })
  recordPlanChange(store, 'tasks', 'old', 'planned', 'done', { source: 'manual' }, before)
  write('old', 'completed last week', { iteration: undefined, dueDate: '2026-03-10', updatedAt: before, attempts: [[{ number: 1, status: 'succeeded', startedAt: before, endedAt: before }]] })
  write('unscheduled-complete', 'unscheduled delivery', { iteration: undefined })
  recordPlanChange(store, 'tasks', 'unscheduled-complete', 'planned', 'done', { source: 'manual' }, during)
  write('without-schedule', 'standalone draft', { iteration: unplanned })
  write('archived', 'archived task', { archivedAt: during })
  write('project-task', 'project-level delivery', { iteration: undefined, dueDate: '2026-03-11' })
  write('overlapping', 'cross-range project task', { iteration: undefined, status: 'running', dueDate: '2026-03-14',
    taskPlan: { startDate: '2026-03-11' }, attempts: [[{ number: 1, status: 'running', startedAt: during }]] })
  write('outside', 'outside-range project task', { iteration: undefined, status: 'running', dueDate: '2026-03-14', taskPlan: { startDate: '2026-03-12' } })
  write('after-deadline', 'created after deadline', { iteration: undefined, createdAt: after, updatedAt: after, dueDate: '2026-03-14',
    taskPlan: { startDate: '2026-03-11' } })
  write('ongoing', 'waiting for API confirmation', { status: 'waiting_input', attempts: [[{ number: 1, status: 'running', startedAt: before }]] })
  const later = write('later', 'item completed next week', { updatedAt: after,
    attempts: [[{ number: 1, status: 'succeeded', startedAt: before, endedAt: after }]] })
  store.db.prepare('INSERT INTO run_events (run_id, json) VALUES (?, ?)').run(later.id, JSON.stringify({
    at: during, kind: 'state', data: { status: 'running' },
  }))

  const input = planReportSchema.parse({ startDate: '2026-03-09', endDate: '2026-03-11' })
  assert.deepEqual(Object.fromEntries(store.scheduledTasks(input).map(({ runId, dueDate }) => [runId, dueDate])), {
    old: '2026-03-10', 'project-task': '2026-03-11', overlapping: '2026-03-14', 'after-deadline': '2026-03-14',
  })
  const origin = 'http://127.0.0.1:4317'
  const report = await buildPlanReport(store, input, origin)
  assert.match(report.markdown, /Signup project \/ cross-week iteration/)
  assert.match(report.markdown, /已完成事项及验证结果[\s\S]*signup rules\].*follow-up\).*验收通过.*测试退出码 0/)
  assert.equal(report.markdown.split('signup rules').length, 2)
  assert.match(report.markdown.split('## 进行中与阻塞事项')[0], /unscheduled delivery/)
  assert.match(report.markdown, /project-level delivery\].*2026-03-11 交付/)
  const ongoing = report.markdown.split('## 进行中与阻塞事项')[1].split('## 下一步')[0]
  assert.match(ongoing, /waiting for API confirmation/)
  assert.match(ongoing, /item completed next week/)
  assert.match(ongoing, /cross-range project task.*2026-03-14 交付/)
  assert.doesNotMatch(report.markdown, /completed last week|standalone draft|archived task|outside-range project task|created after deadline/)
  assert.equal(report.format, 'xlsx')
  assert.match(report.filename, /\.xlsx$/)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Uint8Array.from(Buffer.from(report.workbook, 'base64')).buffer)
  assert.equal(workbook.getWorksheet('任务总结')?.getCell('B5').value?.valueOf(), new Date('2026-03-09T00:00:00Z').valueOf())
  assert.equal(workbook.getWorksheet('任务总结')?.getCell('C8').value, 3)
  const taskSheet = workbook.getWorksheet('任务明细')!
  assert.ok(taskSheet.getColumn(2).values.some(value => value && typeof value === 'object' && 'hyperlink' in value && value.hyperlink.endsWith('/project-task')))

  const custom = await buildPlanReport(store, { ...input, template: '# Weekly report\n\n{{completed}}', executorId: 'unavailable' }, origin)
  assert.match(custom.markdown, /^# Weekly report\n\n- \[signup rules\]/)
  assert.equal(custom.format, 'markdown')
  assert.ok(custom.warning)
  const userTemplate = new ExcelJS.Workbook()
  const userSheet = userTemplate.addWorksheet('Weekly report')
  userSheet.getCell('A1').value = '{{range}}'
  userSheet.getCell('A2').value = '{{completed}}'
  userSheet.getCell('A2').font = { bold: true }
  const workbookTemplate = Buffer.from(await userTemplate.xlsx.writeBuffer()).toString('base64')
  const customXlsx = await buildPlanReport(store, planReportSchema.parse({ ...input, workbookTemplate }), origin)
  assert.equal(customXlsx.format, 'xlsx')
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(Uint8Array.from(Buffer.from(customXlsx.workbook, 'base64')).buffer)
  const week = reopened.getWorksheet('Weekly report')!
  assert.equal(week.getCell('A1').value, '2026-03-09 至 2026-03-11')
  assert.match(String(week.getCell('A2').value), /signup rules.*验收通过/)
  assert.equal(week.getCell('A2').font.bold, true)
  await assert.rejects(() => buildPlanReport(store, { ...input, template: 'no placeholders' }, origin), /内容占位符/)
  assert.match((await buildPlanReport(store, { ...input, iterationId: unplanned.id }, origin)).markdown, /本期没有迭代排期/)

  const model = store.saveModelApi({ provider: 'openai', model: 'fixture-model' }, 'fixture-key')
  const requests: { input: string; instructions: string }[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'summary generated per project' }] }] })
  })
  const summaryPrompt = 'summarize outcomes per project and highlight the waiting-for-API-confirmation blocker.'
  const withSummary = await buildPlanReport(store, { ...input, executorId: model.id, summaryPrompt }, origin)
  assert.match(withSummary.markdown, /summary generated per project/)
  assert.match(withSummary.markdown, /验收通过.*测试退出码 0/)
  assert.equal(JSON.parse(requests[0].input).summaryPrompt, summaryPrompt)
  assert.match(requests[0].instructions, /只根据所给事实归纳/)
  await buildPlanReport(store, { ...input, summaryPrompt }, origin)
  assert.equal(requests.length, 1)
})
