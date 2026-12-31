import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Workflow } from '../server/run/workflow.ts'
import { setTaskAttentionResolved, taskAttention } from '../server/run/task-attention.ts'
import { Store } from '../server/storage/index.ts'
import type { Dispatch, Run, RunState } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { deliveryLabel, deliveryPath, deliverySpansRuns, reviewImageId, showsChainDelivery, taskAttentionPath } from '../shared/task-review.ts'
import { readRoute } from '../src/routes.ts'
import { taskNotificationPath } from '../shared/task-notifications.ts'
import { harness } from './support.ts'

// Fixtures are English, while expected delivery summaries and error regexes
// remain Chinese because they assert localized product output.

const screenshot = { mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq2kAAAAASUVORK5CYII=' } as const

test('Delivery summary omits default copy when manual review is not configured', () => {
  assert.equal(deliveryLabel({ rootId: 'r', items: [], blockers: [] }), '')
  assert.equal(deliveryLabel({
    rootId: 'r', items: [], blockers: [{ runId: 'r', stage: 0, attempt: 1, name: 'Check', message: 'File could not be verified', kind: 'files' }],
  }), '1 个阶段需核对')
  assert.equal(deliveryLabel({
    rootId: 'r', items: [{ id: 'i', text: 'Verify', runId: 'r', runStatus: 'succeeded' }], blockers: [],
  }), '人工验收 · 1 项待处理')
})

test('Task-chain delivery is shown separately only when follow-ups span runs and there are review items or blocked stages', () => {
  const item = { id: 'i', text: 'Verify', runId: 'r', runStatus: 'succeeded' as const }
  const blocker = { runId: 'r', stage: 0, attempt: 1, name: 'Check', message: 'File could not be verified', kind: 'files' as const }
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [item], blockers: [] }, 'r'), false)
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [], blockers: [] }, 'r'), false)
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [item], blockers: [blocker] }, 'r'), false)
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [{ ...item, runId: 'child' }], blockers: [] }, 'r'), true)
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [item], blockers: [] }, 'child'), true)
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [item], blockers: [] }, 'root'), true)
  assert.equal(deliverySpansRuns({ rootId: 'r', items: [], blockers: [{ ...blocker, runId: 'child' }] }, 'r'), true)
  assert.equal(showsChainDelivery({ rootId: 'r', items: [], blockers: [] }, 'child'), false)
  assert.equal(showsChainDelivery({ rootId: 'r', items: [item], blockers: [] }, 'child'), true)
  assert.equal(showsChainDelivery({ rootId: 'r', items: [], blockers: [{ ...blocker, runId: 'child' }] }, 'r'), true)
  assert.equal(showsChainDelivery({ rootId: 'r', items: [item], blockers: [] }, 'r'), false)
})

test('User acceptance spans drafts, prompts, evidence, and item-specific follow-ups, and todos follow the current handling task', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'Acceptance', directory: h.project, description: '',
    testCommand: { program: process.execPath, args: ['-e', 'process.exit(0)'] } })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const layout = { id: randomUUID(), text: 'Verify narrow-screen button position' }
  const toolbar = { id: randomUUID(), text: 'Toolbar keeps its height' }
  const input: Dispatch = { requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal: 'Polish the cards', start: false, acceptance: 'test' }
  const saved = await workflow.dispatch({ ...input, reviewItems: [layout] })
  const updated = await workflow.update(saved.id, { ...input, reviewItems: [layout, toolbar] })
  assert.deepEqual(updated.reviewItems, [layout, toolbar])
  assert.deepEqual(taskAttention(store, {}), [])
  await workflow.start(updated.id, updated.revision)
  await workflow.waitForCleanup()
  const completed = workflow.requireRun(updated.id)
  assert.equal(completed.status, 'succeeded', completed.error)
  assert.match(JSON.stringify(store.history(completed.id, 0).filter(event => event.kind === 'input')), /Verify narrow-screen button position/)
  assert.deepEqual(taskAttention(store, { projectId: project.id }).map(item => item.reviewItemId), [layout.id, toolbar.id])
  const notice = store.listTaskNotices().find(notice => notice.runId === completed.id)!
  assert.equal(taskNotificationPath(notice), `/#/runs/${completed.id}?review=1`)

  const rejected = () => workflow.review(completed.id, layout.id, {
    revision: completed.revision!, status: 'failed', note: 'Move the action button right',
    evidence: { kind: 'test', stage: 0, attempt: 1 }, screenshot,
  })
  assert.throws(() => workflow.review(completed.id, layout.id, { revision: completed.revision!, status: 'failed',
    evidence: { kind: 'files', stage: 0, attempt: 1, path: 'not-recorded.ts' } }), /找不到该次尝试/)
  rejected()
  assert.throws(rejected, /任务已变更/)
  const reviewed = workflow.requireRun(completed.id)
  assert.deepEqual(reviewed.reviewItems?.[0]?.review, { first: 'failed', status: 'failed', note: 'Move the action button right',
    evidence: { kind: 'test', stage: 0, attempt: 1 }, screenshot: true })
  assert.equal(store.goalImage(completed.id, reviewImageId(layout.id)).mimeType, 'image/png')
  const state = store.history(completed.id, 0).findLast(event => event.kind === 'state')?.data as RunState
  assert.deepEqual(state.reviewItems, reviewed.reviewItems)
  workflow.review(reviewed.id, toolbar.id, { revision: reviewed.revision!, status: 'passed' })

  const continuation = { parentId: completed.id, mode: 'handoff', reviewItemId: layout.id } as const
  const draft = await workflow.dispatch({ ...input, requestId: randomUUID(), continuation })
  assert.equal(draft.goalImages, undefined)
  assert.equal(taskAttention(store, {})[0]?.runId, completed.id)
  const child = await workflow.dispatch({ ...input, requestId: randomUUID(), start: true,
    continuation: { ...continuation, includeReviewScreenshot: true } })
  await workflow.waitForCleanup()
  const fixed = workflow.requireRun(child.id)
  assert.equal(fixed.status, 'succeeded', fixed.error)
  assert.deepEqual(fixed.reviewItems, [layout])
  assert.equal(fixed.goalImages?.length, 1)
  assert.equal(store.goalImage(fixed.id, fixed.goalImages![0].id).bytes.toString('base64'), screenshot.data)
  await assert.rejects(workflow.start(draft.id), /已有续改任务/)
  assert.deepEqual(taskAttention(store, {}).map(item => item.runId), [fixed.id])
  assert.throws(() => workflow.review(completed.id, layout.id, {
    revision: workflow.requireRun(completed.id).revision!, status: 'passed',
  }), /在当前续改任务中复验/)
  assert.equal(store.taskDelivery(completed.id)?.items[0].review, undefined)
  workflow.review(fixed.id, layout.id, { revision: fixed.revision!, status: 'passed', evidence: { kind: 'test', stage: 0, attempt: 1 } })
  assert.deepEqual(taskAttention(store, {}), [])
  assert.equal(workflow.requireRun(completed.id).reviewItems?.[0]?.review?.status, 'failed')
  const latest = store.taskDelivery(completed.id)?.items[0]
  assert.equal(latest?.runId, fixed.id)
  assert.equal(latest?.review?.status, 'passed')
  const route = readRoute(deliveryPath(latest!.runId, latest!.id, latest!.review?.evidence))
  assert.equal(route.id, fixed.id)
  assert.equal(route.executionFocus, 'test')
  assert.deepEqual(route.evidence, { stage: 0, attempt: 1, path: undefined })
  assert.equal(store.runPage({ archived: false, limit: 10 }).records[0]?.delivery, '人工验收全部通过')
})

test('Task chains adopt only valid follow-ups for the same item; stage verification blockers and manual passes are kept independently', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-10T00:00:00.000Z'
  const item = { id: randomUUID(), text: 'Verify results' }
  const stage = { name: 'Check', kind: 'agent', engineId: '', engine: null, prompt: '', mode: '', allResources: true,
    resourceIds: [], advance: 'auto', testCommand: null, analyzeTest: false, acceptance: 'changes' } as const
  const root: Run = { id: 'root', title: 'Delivery task', brief: '', templateName: '',
    project: { id: 'p', name: 'Project', directory: process.cwd(), description: '', testCommand: null },
    stages: [{ ...stage, resourceIds: [] }], stageIndex: 0, resources: [], accounts: [], pending: [], status: 'succeeded',
    attempts: [[{ number: 1, status: 'succeeded', startedAt: date, acceptance: { status: 'blocked', message: 'File could not be verified' } }]],
    reviewItems: [{ ...item, review: { status: 'failed' } }], createdAt: date, updatedAt: date }
  store.saveRun(root)
  const first: Run = { ...root, id: 'first', stages: [], attempts: [], status: 'failed', reviewItems: [item],
    continuation: { parentId: root.id, parentTitle: root.title, mode: 'handoff', reviewItemId: item.id } }
  const history = (delivery: import('../shared/task-review.ts').DeliveryFilter) =>
    store.runPage({ archived: false, limit: 1, delivery }).records.map(row => row.source.id)
  assert.deepEqual(history('failed'), ['root'])
  store.saveRun(first)
  assert.deepEqual(history('repair'), ['root'])
  store.saveRun({ ...first, id: 'parallel', status: 'succeeded', reviewItems: undefined,
    continuation: { parentId: root.id, parentTitle: root.title, mode: 'handoff' } })
  assert.equal(store.taskDelivery(root.id)?.items[0].runId, first.id)
  assert.equal(store.taskDelivery(root.id)?.items[0].review, undefined)
  store.saveRun({ ...first, status: 'stopped' })
  assert.deepEqual(history('repair'), [])
  assert.deepEqual(history('failed'), ['root'])
  assert.equal(store.taskDelivery(root.id)?.items[0].runId, root.id)
  assert.ok(taskAttention(store, {}).some(item => item.runId === root.id && item.kind === 'review'))
  const retry = { ...first, id: 'retry', status: 'succeeded' as const, reviewItems: [{ ...item, review: { status: 'failed' as const } }] }
  store.saveRun(retry)
  const followup: Run = { ...first, id: 'followup', status: 'succeeded', reviewItems: [{ ...item, review: { status: 'passed' } }],
    continuation: { parentId: retry.id, parentTitle: retry.title, mode: 'handoff', reviewItemId: item.id } }
  store.saveRun(followup)
  assert.equal(store.taskDelivery(root.id)?.items[0].runId, followup.id)
  assert.equal(store.taskDelivery(followup.id)?.rootId, root.id)
  assert.deepEqual(history('passed'), ['root'])
  assert.deepEqual(history('verification'), ['root'])
  assert.deepEqual(history('failed'), [])
  assert.equal(store.taskDelivery(root.id)?.blockers[0].message, 'File could not be verified')
  assert.equal(store.runPage({ archived: false, limit: 10 }).records[0]?.delivery, '人工验收全部通过 · 1 个阶段需核对')
  store.saveRun({ ...root, id: 'z-no-review', attempts: [], reviewItems: undefined })
  store.saveRun({ ...root, id: 'second', reviewItems: [item] })
  store.saveRun({ ...root, id: 'third', reviewItems: [item] })
  const filter = { archived: false, limit: 1, projectId: 'p', delivery: 'pending' as const, query: 'Delivery', status: 'succeeded' }
  const page = store.runPage(filter)
  assert.deepEqual(page.records.map(row => row.source.id), ['third'])
  assert.ok(page.next)
  assert.deepEqual(store.runPage({ ...filter, cursor: page.next }).records.map(row => row.source.id), ['second'])
})

test('Todos follow current blocking state, approval and interruption links are targeted, and archived runs are removed', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = { id: 'p', name: 'Project', directory: process.cwd(), description: '', testCommand: null }
  const date = '2026-12-10T00:00:00.000Z'
  const run: Run = { id: 'blocked', title: 'Task awaiting approval', brief: '', templateName: '', project, stages: [], resources: [], accounts: [],
    stageIndex: 0, attempts: [], pending: [{ id: 'approval-id', type: 'approval', title: 'Confirm write', detail: '' }],
    status: 'waiting_approval', createdAt: date, updatedAt: date }
  store.saveRun(run)
  const first = taskAttention(store, {})[0]
  assert.equal(first.kind, 'approval')
  assert.equal(first.resolutionRevision, undefined)
  assert.throws(() => setTaskAttentionResolved(store, run.id, first.id, run.revision!, true), /异常事项已变化/)
  assert.equal(taskAttentionPath(first), '#/runs/blocked?interaction=approval-id')
  store.listTaskNotices()
  assert.deepEqual(taskAttention(store, {}), [first])
  store.saveRun({ ...run, status: 'running', pending: [] })
  assert.deepEqual(taskAttention(store, {}), [])
  const interrupted = { ...run, status: 'interrupted' as const, pending: [] }
  store.saveRun(interrupted)
  assert.equal(taskAttentionPath(taskAttention(store, {})[0]), '#/runs/blocked?recover=1')
  store.saveConversationArchive([interrupted], date)
  assert.deepEqual(taskAttention(store, {}), [])
})

test('Manual handling of an attention todo can be undone, and new exceptions from retries re-enter the list', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-11T00:00:00.000Z'
  const project = { id: 'p', name: 'Project', directory: process.cwd(), description: '', testCommand: null }
  const run: Run = { id: 'resolved', title: 'Failed task', brief: '', templateName: '', project, stages: [], resources: [], accounts: [],
    stageIndex: 0, attempts: [], pending: [], status: 'failed', started: true, createdAt: date, updatedAt: date }
  store.saveRun(run)
  const [first] = taskAttention(store, {})
  const handledRevision = first.resolutionRevision!
  assert.equal(first.kind, 'failed')
  assert.equal(setTaskAttentionResolved(store, run.id, first.id, handledRevision, true), handledRevision)
  assert.deepEqual(taskAttention(store, {}), [])
  assert.equal(store.getRun(run.id)?.status, 'failed')
  assert.equal(store.getRun(run.id)?.revision, handledRevision)

  store.saveRunTitle(run, 'Renamed exception task')
  assert.deepEqual(taskAttention(store, { projectId: project.id }), [])
  assert.equal(setTaskAttentionResolved(store, run.id, first.id, run.revision!, true), handledRevision)
  setTaskAttentionResolved(store, run.id, first.id, handledRevision, false)
  assert.equal(taskAttention(store, {})[0]?.title, 'Renamed exception task')
  setTaskAttentionResolved(store, run.id, first.id, run.revision!, true)

  run.status = 'queued'
  store.saveRun(run)
  run.status = 'interrupted'
  store.saveRun(run)
  const [again] = taskAttention(store, {})
  assert.equal(again.kind, 'recovery')
  assert.notEqual(again.resolutionRevision, handledRevision)
  assert.throws(() => setTaskAttentionResolved(store, run.id, again.id, handledRevision, true), /异常事项已变化/)
})

test('Test results and manual acceptance are handled and restored separately, and exceptions from new attempts are listed independently', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-11T00:00:00.000Z'
  const stage = { name: 'Regression test', kind: 'agent', engineId: '', engine: null, prompt: '', mode: '', allResources: true,
    resourceIds: [], advance: 'auto', testCommand: null, analyzeTest: false, acceptance: 'test' } as const
  const firstCheck = { id: randomUUID(), text: 'Check layout', review: { status: 'failed' as const } }
  const secondCheck = { id: randomUUID(), text: 'Check heading' }
  const attempt = { number: 1, status: 'succeeded' as const, startedAt: date, test: { code: 1, signal: null, ms: 12 },
    acceptance: { status: 'failed' as const, message: 'Test exit code is 1' } }
  const run: Run = { id: 'manual', title: 'Finished task', brief: '', templateName: '',
    project: { id: 'p', name: 'Project', directory: process.cwd(), description: '', testCommand: null },
    stages: [{ ...stage, resourceIds: [] }], stageIndex: 0, resources: [], accounts: [], pending: [], status: 'succeeded',
    attempts: [[attempt]], reviewItems: [firstCheck, secondCheck], createdAt: date, updatedAt: date }
  store.saveRun(run)
  const before = store.getRun(run.id)
  const items = taskAttention(store, {})
  const testFailure = items.find(item => item.evidence?.kind === 'test')!
  const review = items.find(item => item.reviewItemId === firstCheck.id)!
  assert.equal(items.length, 3)
  assert.equal(taskAttentionPath(testFailure), '#/runs/manual?execution=test&stage=0&attempt=1')
  setTaskAttentionResolved(store, run.id, testFailure.id, testFailure.resolutionRevision!, true)
  setTaskAttentionResolved(store, run.id, review.id, review.resolutionRevision!, true)
  assert.deepEqual(taskAttention(store, {}).map(item => item.reviewItemId), [secondCheck.id])
  const handled = taskAttention(store, { resolved: true })
  assert.equal(handled.length, 2)
  assert.deepEqual(store.getRun(run.id), before)

  setTaskAttentionResolved(store, run.id, review.id, review.resolutionRevision!, false)
  assert.deepEqual(taskAttention(store, {}).map(item => item.reviewItemId), [firstCheck.id, secondCheck.id])
  run.status = 'queued'
  store.saveRun(run)
  run.status = 'succeeded'
  run.attempts[0].push({ ...attempt, number: 2 })
  store.saveRun(run)
  const newFailure = taskAttention(store, {}).find(item => item.evidence)!
  assert.equal(newFailure.evidence?.attempt, 2)
  assert.notEqual(newFailure.id, testFailure.id)
  assert.throws(() => setTaskAttentionResolved(store, run.id, testFailure.id, testFailure.resolutionRevision!, true), /异常事项已变化/)
})

test('Only a currently waiting execution can be ended from the todo list', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const date = '2026-12-11T00:00:00.000Z'
  const base: Omit<Run, 'status' | 'id'> = { title: 'Waiting task', brief: '', templateName: '',
    project: { id: 'p', name: 'Project', directory: process.cwd(), description: '', testCommand: null },
    stages: [], stageIndex: 0, resources: [], accounts: [], pending: [], attempts: [], createdAt: date, updatedAt: date }
  for (const status of ['waiting_approval', 'waiting_input', 'waiting_stage'] as const) {
    const run = { ...base, status, id: status }
    store.saveRun(run)
    const revision = store.getRun(run.id)!.revision!
    assert.throws(() => workflow.stopWaiting(run.id, revision - 1), /等待状态已变化/)
    workflow.stopWaiting(run.id, revision)
    assert.equal(store.getRun(run.id)?.status, 'stopped')
    assert.throws(() => workflow.stopWaiting(run.id, store.getRun(run.id)!.revision!), /等待状态已变化/)
  }
  assert.deepEqual(taskAttention(store, {}), [])
})
