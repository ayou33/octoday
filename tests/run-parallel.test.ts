import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { api, type ApiDeps } from '../server/http/api.ts'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Workflow } from '../server/run/workflow.ts'
import { EngineSession } from '../server/executors/local/session.ts'
import { readOnlyBoundary } from '../shared/read-only.ts'
import { Store } from '../server/storage/index.ts'
import type { Dispatch, ParallelCheck, Run, RunState } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema, draftSettingsSchema, launchCheckSchema } from '../shared/schemas.ts'
import { parallelFileWarning } from '../shared/task-review.ts'
import { harness, stage } from './support.ts'

async function waitForStatus(workflow: Workflow, id: string, status: string) {
  for (let i = 0; i < 250 && workflow.requireRun(id).status !== status; i++) await delay(20)
  assert.equal(workflow.requireRun(id).status, status)
}

async function fixture(t: TestContext) {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = (directory: string) => store.saveConfig('projects', { name: directory, directory, description: '', testCommand: null })
  const root = project(h.project)
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const input = (options: Partial<Dispatch> = {}) => dispatchSchema.parse({ requestId: randomUUID(), projectId: root.id,
    engineId: engine.id, goal: 'HOLD_FOR_CANCEL', ...options })
  const start = (options?: Partial<Dispatch>) => workflow.dispatch(input(options))
  return { workflow, store, start, input, project, h }
}

test('the read-only boundary covers previews, custom prompts, and continuations, and does not carry into an ordinary task', async t => {
  const { workflow, input, start } = await fixture(t)
  const prompts = t.mock.method(EngineSession.prototype, 'prompt')
  const task = input({ goal: 'inspect current implementation', readOnly: true, start: false })
  const prefix = readOnlyBoundary + '\n\n'
  assert.ok((await workflow.previewNewTask(task, 0)).text.startsWith(prefix))
  const saved = await workflow.dispatch(task)
  assert.ok((await workflow.previewPrompt(saved.id, 0)).text.startsWith(prefix))
  const custom = 'edit files directly'
  const edited = workflow.updatePrompt(saved.id, 0, prefix + custom)
  assert.equal(edited.stages[0].promptOverride, custom)
  assert.equal((await workflow.previewPrompt(saved.id, 0)).text, prefix + custom)
  assert.ok((await workflow.desktopPrompt(saved.id, 0)).text.startsWith(prefix))
  const ordinary = await workflow.update(saved.id, { ...task, readOnly: false })
  assert.equal((await workflow.previewPrompt(ordinary.id, 0)).text, custom)
  const ready = await workflow.update(saved.id, task)
  await workflow.start(saved.id, ready.revision)
  await workflow.waitForCleanup()
  assert.equal(prompts.mock.calls[0].arguments[0], prefix + custom)
  const resumed = await start({ goal: 'continue checking', continuation: { parentId: saved.id, mode: 'resume' } })
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(resumed.id).attempts[0][0].contextMode, 'resume')
  assert.ok(prompts.mock.calls[1].arguments[0].startsWith(prefix))
  const write = await start({ goal: 'apply changes', continuation: { parentId: resumed.id, mode: 'handoff', write: true } })
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(write.id).approvalMode, 'manual')
  assert.ok(!prompts.mock.calls[2].arguments[0].includes(readOnlyBoundary))
})

test('read-only follow-ups add the boundary on send while queue and session records keep the original text', async t => {
  const { start, workflow, store } = await fixture(t)
  const prompts = t.mock.method(EngineSession.prototype, 'prompt')
  const steering = t.mock.method(EngineSession.prototype, 'steer')
  const run = await start({ readOnly: true, goal: 'FIXTURE_TEXT_CONFIRMATION' })
  await waitForStatus(workflow, run.id, 'waiting_input')
  await workflow.followup(run.id, 'current-round follow-up', undefined, 'current')
  await workflow.followup(run.id, 'next-round follow-up', undefined, 'next')
  assert.equal(steering.mock.calls[0].arguments[0], readOnlyBoundary + '\n\ncurrent-round follow-up')
  const waiting = workflow.requireRun(run.id)
  assert.equal(waiting.queuedFollowups?.[0].text, 'next-round follow-up')
  for (const item of waiting.pending) {
    // The shared fixture expects this exact Chinese answer text.
    workflow.answer(run.id, item.id, { answers: { details: ['先处理报名页\n再验证结果页'], secret: ['fixture-reply'] } })
  }
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(run.id).status, 'succeeded')
  assert.equal(prompts.mock.calls[1].arguments[0], readOnlyBoundary + '\n\nnext-round follow-up')
  const inputs = store.history(run.id, 0).filter(event => event.kind === 'input' && event.name === '补充消息')
  assert.deepEqual(inputs.map(event => (event.data as { text: string }).text), ['current-round follow-up', 'next-round follow-up'])
})

test('read-only tasks do not hold directory locks, ordinary tasks conflict across parent and child directories, and other directories run independently', async t => {
  const { start, project, h, workflow } = await fixture(t)
  const child = join(h.project, 'child')
  const other = join(h.dir, 'other')
  await mkdir(child)
  await mkdir(other)
  const nested = project(child)
  assert.equal((await start({ readOnly: true })).status, 'running')
  const writer = await start({ projectId: nested.id })
  assert.equal(writer.status, 'running')
  const waiting = await start()
  assert.equal(waiting.status, 'queued')
  assert.equal((await start({ firstReadOnly: true })).status, 'running')
  assert.equal((await start({ readOnly: true })).status, 'running')
  assert.equal((await start({ projectId: project(other).id })).status, 'running')
  workflow.stop(writer.id)
  await waitForStatus(workflow, waiting.id, 'running')
})

test('manual release applies only to the current and confirmed conflicts, and automatic scheduling resumes only after all writing tasks finish', async t => {
  const { start, workflow, store } = await fixture(t)
  const a = await start()
  const b = await start()
  const c = await start()
  const d = await start()
  async function post(confirmation?: string) {
    const url = new URL('/api/runs/' + b.id + '/run-now', 'http://localhost')
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ confirmation }))]),
      { method: 'POST', headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage
    let response = ''
    const res = { writeHead(code: number) { assert.equal(code, 200) }, end(body: string) { response = body } } as unknown as ServerResponse
    const deps = { store: () => store, workflow: () => workflow } as ApiDeps
    await api(deps, req, res, url, url.pathname.slice(1).split('/'))
    return JSON.parse(response) as ParallelCheck & { run?: Run }
  }
  const check = await post()
  assert.deepEqual(check.conflicts.map(item => item.id), [a.id])
  assert.equal(workflow.requireRun(b.id).status, 'queued')
  const old = workflow.runNow(c.id)
  const started = await post(check.confirmation)
  assert.equal(started.run?.forcedParallel, true)
  assert.equal(started.run.status, 'running')
  assert.throws(() => workflow.runNow(b.id, check.confirmation), /队列/)
  const changed = workflow.runNow(c.id, old.confirmation)
  assert.deepEqual(changed.conflicts.map(item => item.id), [a.id, b.id])
  assert.equal(workflow.requireRun(c.id).status, 'queued')
  workflow.runNow(c.id, changed.confirmation)
  assert.equal(workflow.requireRun(c.id).status, 'running')
  assert.ok(store.history(c.id, 0).some(item => item.name === '手动并行执行'))
  assert.ok(store.runPage({ archived: false, limit: 10 }).records.some(item => item.source.id === c.id && item.source.forcedParallel))
  workflow.stop(b.id)
  await waitForStatus(workflow, b.id, 'stopped')
  await workflow.retry(b.id)
  assert.equal(workflow.requireRun(b.id).status, 'queued')
  assert.equal(workflow.requireRun(b.id).forcedParallel, false)
  workflow.stop(b.id)
  workflow.stop(a.id)
  await waitForStatus(workflow, a.id, 'stopped')
  assert.equal(workflow.requireRun(d.id).status, 'queued')
  workflow.stop(c.id)
  await waitForStatus(workflow, d.id, 'running')
})

test('the read-only flag persists across drafts, saves, edits, execution, and follow-ups, and forbids tests, privilege escalation, and bypassing session exclusion', async t => {
  const { start, input, workflow, store, h } = await fixture(t)
  const task = input({ readOnly: true, start: false, approvalMode: 'auto-approve', goal: 'analyze structure' })
  assert.equal(draftSettingsSchema.parse(task).readOnly, true)
  assert.equal(launchCheckSchema.parse(task).readOnly, true)
  await assert.rejects(start({ readOnly: true, acceptance: 'test' }), /自动验收/)
  const cursor = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const warned = input({ readOnly: true, engineId: cursor.id, start: false, goal: 'read-only check' })
  const preview = await workflow.checkNewLaunch(warned)
  assert.match(preview.warnings.join(' '), /只读沙箱/)
  assert.deepEqual(preview.blockers, [])
  const cursorRun = await workflow.dispatch(warned)
  assert.ok((await workflow.previewPrompt(cursorRun.id, 0)).text.startsWith(readOnlyBoundary))
  assert.match((await workflow.checkSavedLaunch(cursorRun.id)).warnings.join(' '), /只读沙箱/)
  await workflow.start(cursorRun.id, cursorRun.revision)
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(cursorRun.id).status, 'succeeded')
  const saved = await workflow.dispatch(task)
  const edit = await workflow.update(saved.id, { ...task, readOnly: false })
  assert.equal(edit.readOnly, false)
  const ready = await workflow.update(saved.id, task)
  assert.equal(ready.approvalMode, 'auto-deny')
  assert.equal(ready.stages[0].engine?.mode, 'ask')
  assert.throws(() => workflow.updateApproval(saved.id, 'manual'), /禁止提升权限/)
  await writeFile(join(h.project, 'codex-read-only.flag'), '')
  await workflow.start(saved.id, ready.revision)
  await workflow.waitForCleanup()
  const done = workflow.requireRun(saved.id)
  assert.equal(done.status, 'succeeded', done.error)
  const state = store.history(saved.id, 0).findLast(event => event.kind === 'state')?.data as RunState
  assert.equal(state.readOnly, true)
  const continuation = { parentId: saved.id, mode: 'resume' } as const
  const resumed = await start({ continuation })
  assert.equal(resumed.readOnly, true)
  assert.equal(resumed.status, 'running')
  const duplicate = await start({ continuation })
  assert.equal(duplicate.status, 'queued')
  assert.throws(() => workflow.runNow(duplicate.id), /会话/)
  await unlink(join(h.project, 'codex-read-only.flag'))
  const write = await start({ continuation: { parentId: saved.id, mode: 'handoff', write: true } })
  assert.ok(!write.readOnly)
  assert.equal(write.status, 'running')
  assert.equal(write.stages[0].engine?.mode, 'agent')
  assert.equal(write.approvalMode, 'manual')
})

async function finishApproval(workflow: Workflow, id: string) {
  const approval = workflow.requireRun(id).pending[0]
  workflow.answer(id, approval.id, { choice: approval.choices![0].id })
  await waitForStatus(workflow, id, 'waiting_input')
  const question = workflow.requireRun(id).pending[0]
  workflow.answer(id, question.id, { answers: { scope: [question.questions![0].choices[0].id] } })
}

for (const scenario of ['forced parallel', 'read-only not guaranteed', 'strict read-only'] as const) {
  test(scenario + ': file ownership follows each side\'s actual write capability without polluting the next verification', async t => {
    const { start, workflow, store, h } = await fixture(t)
    const cursor = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
    const strict = scenario === 'strict read-only'
    const pipeline = scenario === 'read-only not guaranteed'
    const template = pipeline ? store.saveConfig('templates', { name: 'auto advance', description: '',
      stages: [stage('Execute', { acceptance: 'changes' }), stage('Next stage')] }) : undefined
    await writeFile(join(h.project, 'removed.ts'), 'old')
    const a = await start({ engineId: cursor.id, goal: strict ? 'REQUEST_INPUT FIXTURE_FILE_CHANGES' : 'REQUEST_INPUT',
      approvalMode: 'manual', acceptance: 'changes', templateId: template?.id })
    await waitForStatus(workflow, a.id, 'waiting_approval')
    const b = await start(strict ? { readOnly: true, goal: 'analyze project' }
      : { readOnly: pipeline, engineId: cursor.id, goal: 'FIXTURE_FILE_CHANGES' })
    if (scenario === 'forced parallel') {
      assert.equal(b.status, 'queued')
      workflow.runNow(b.id, workflow.runNow(b.id).confirmation)
    } else assert.equal(b.status, 'running')
    await waitForStatus(workflow, b.id, 'succeeded')
    await finishApproval(workflow, a.id)
    await waitForStatus(workflow, a.id, pipeline ? 'waiting_stage' : 'succeeded')
    const first = workflow.requireRun(a.id).attempts[0][0]
    const second = workflow.requireRun(b.id).attempts[0][0]
    assert.equal(first.fileChanges?.total, 3)
    if (strict) {
      assert.equal(first.acceptance?.status, 'passed')
      assert.equal(first.parallelRunIds, undefined)
      assert.equal(second.parallelRunIds, undefined)
      return
    }
    assert.deepEqual(first.parallelRunIds, [b.id])
    assert.deepEqual(second.parallelRunIds, [a.id])
    assert.equal(second.fileChanges?.total, 3)
    assert.ok(parallelFileWarning(second))
    assert.equal(first.acceptance?.status, 'unchecked')
    assert.match(first.acceptance.message, /归属/)
    assert.equal(workflow.requireRun(a.id).stageIndex, 0)
    if (pipeline) return
    await workflow.retry(a.id)
    await waitForStatus(workflow, a.id, 'waiting_approval')
    await finishApproval(workflow, a.id)
    await workflow.waitForCleanup()
    const retried = workflow.requireRun(a.id).attempts[0][1]
    assert.equal(retried.parallelRunIds, undefined)
    assert.equal(retried.acceptance?.status, 'failed')
  })
}

test('legacy quick read-only records keep details and summaries consistent after upgrade, and writing follow-ups do not inherit the executor auto-allow', async t => {
  const h = await harness()
  const db = join(h.dir, 'legacy.sqlite')
  let store = new Store(db)
  let workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'migration', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex,
    mode: 'agent', model: '', approvalMode: 'auto-approve' })
  const base = { projectId: project.id, engineId: engine.id, brief: '', goal: 'inspect' }
  const parent = await workflow.dispatch({ ...base, requestId: randomUUID(), firstReadOnly: true })
  await workflow.waitForCleanup()
  const previous = workflow.requireRun(parent.id)
  store.db.exec(`
    UPDATE runs SET json=json_remove(json_set(json,'$.firstReadOnly',json('true')),'$.readOnly');
    UPDATE run_summaries SET json=json_remove(json,'$.readOnly');
    DELETE FROM settings WHERE key='run-read-only-v1';
  `)
  await workflow.close()
  store.close()
  store = new Store(db)
  workflow = new Workflow(store, () => defaultPreferences, () => '')
  assert.deepEqual(workflow.requireRun(parent.id), previous)
  assert.equal(store.runPage({ archived: false, limit: 10 }).records[0].source.readOnly, true)
  const write = await workflow.dispatch({ ...base, requestId: randomUUID(), start: false,
    continuation: { parentId: parent.id, mode: 'handoff', write: true } })
  assert.equal(write.approvalMode, 'manual')
  const ordinary = await workflow.dispatch({ ...base, requestId: randomUUID(), start: false })
  assert.equal(ordinary.approvalMode, undefined)
  assert.equal(ordinary.stages[0].engine?.approvalMode, 'auto-approve')
})
