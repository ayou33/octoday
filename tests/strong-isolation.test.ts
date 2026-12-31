import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { HttpError } from '../server/errors.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import type { Dispatch } from '../shared/contracts.ts'
import { httpErrors } from '../shared/http-errors.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema } from '../shared/schemas.ts'
import { harness } from './support.ts'

const blockedStrongIsolation = (error: unknown) =>
  error instanceof HttpError && error.errorCode === 'strong_isolation_unavailable' && error.status === 409

test('Strong-isolation tasks can be saved as drafts but cannot start; unsetting the flag restores normal execution', async t => {
  const fixture = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await fixture.cleanup() })
  const project = store.saveConfig('projects', { name: '强隔离样例', directory: fixture.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: fixture.wrappers.cursor, model: '', mode: 'agent', approvalMode: 'manual' })
  const base = (overrides: Partial<Dispatch> = {}): Dispatch => ({
    requestId: randomUUID(), projectId: project.id, iterationId: null, engineId: engine.id, goal: '核对强隔离策略', brief: '', ...overrides,
  })

  const saved = await workflow.dispatch(base({ strongIsolation: true, start: false }))
  assert.equal(saved.status, 'saved')
  assert.equal(saved.strongIsolation, true)
  assert.equal(store.summaries().find(item => item.id === saved.id)?.strongIsolation, true)
  const state = store.history(saved.id, 0).find(event => event.kind === 'state')
  assert.equal((state?.data as { strongIsolation?: boolean } | undefined)?.strongIsolation, true)

  const checked = await workflow.checkSavedLaunch(saved.id)
  assert.ok(checked.blockers?.includes(httpErrors.strong_isolation_unavailable))
  await assert.rejects(workflow.start(saved.id), blockedStrongIsolation)
  assert.equal(workflow.requireRun(saved.id).status, 'saved')

  const cleared = await workflow.update(saved.id, dispatchSchema.parse(base({ requestId: saved.id, strongIsolation: false, start: false })))
  assert.equal(cleared.strongIsolation, undefined)
  assert.ok(!(await workflow.checkSavedLaunch(saved.id)).blockers?.includes(httpErrors.strong_isolation_unavailable))
  await workflow.start(saved.id)
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(saved.id).status, 'succeeded')
})

test('Starting a strong-isolation task directly is rejected without creating a record; normal tasks are unaffected', async t => {
  const fixture = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await fixture.cleanup() })
  const project = store.saveConfig('projects', { name: '强隔离启动样例', directory: fixture.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: fixture.wrappers.cursor, model: '', mode: 'agent', approvalMode: 'manual' })
  const base = (overrides: Partial<Dispatch> = {}): Dispatch => ({
    requestId: randomUUID(), projectId: project.id, iterationId: null, engineId: engine.id, goal: '核对强隔离启动', brief: '', ...overrides,
  })

  const blocked = base({ strongIsolation: true })
  await assert.rejects(workflow.dispatch(blocked), blockedStrongIsolation)
  assert.equal(store.getRun(blocked.requestId), undefined)
  const checked = await workflow.checkNewLaunch({ ...base({ strongIsolation: true }), start: true })
  assert.ok(checked.blockers?.includes(httpErrors.strong_isolation_unavailable))
  const ordinaryCheck = await workflow.checkNewLaunch(base())
  assert.ok(!ordinaryCheck.blockers?.includes(httpErrors.strong_isolation_unavailable))

  const started = await workflow.dispatch(base())
  await workflow.waitForCleanup()
  const run = workflow.requireRun(started.id)
  assert.equal(run.status, 'succeeded', run.error)
  assert.equal(run.strongIsolation, undefined)
})

test('Continuations inherit strong isolation from the source task; retries are also blocked', async t => {
  const fixture = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await fixture.cleanup() })
  const project = store.saveConfig('projects', { name: '强隔离续改样例', directory: fixture.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: fixture.wrappers.cursor, model: '', mode: 'agent', approvalMode: 'manual' })
  const base = (overrides: Partial<Dispatch> = {}): Dispatch => ({
    requestId: randomUUID(), projectId: project.id, iterationId: null, engineId: engine.id, goal: '核对强隔离续改', brief: '', ...overrides,
  })

  const parent = await workflow.dispatch(base())
  await workflow.waitForCleanup()
  const finished = workflow.requireRun(parent.id)
  assert.equal(finished.status, 'succeeded', finished.error)
  // Simulate a previously flagged task whose isolation capability is later withdrawn.
  finished.strongIsolation = true
  store.saveRun(finished)

  const childInput = base({ goal: '继续处理', continuation: { parentId: parent.id, mode: 'handoff' } })
  await assert.rejects(workflow.dispatch(childInput), blockedStrongIsolation)
  assert.equal(store.getRun(childInput.requestId), undefined)

  finished.status = 'stopped'
  store.saveRun(finished)
  await assert.rejects(workflow.retry(finished.id), blockedStrongIsolation)
  assert.equal(workflow.requireRun(finished.id).status, 'stopped')
})
