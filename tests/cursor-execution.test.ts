import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { conversationTurns } from '../server/run/conversation-branches.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { continueRetrySource } from '../shared/continuations.ts'
import { isRetryableExecutionError } from '../shared/execution-errors.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { harness } from './support.ts'

const cursorError = 'Error: RetriableError: [resource_exhausted] Error'

test('When Cursor returns an execution error as a normal reply, the task fails and can be retried', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '测试项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const { id } = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id,
    goal: 'FIXTURE_CURSOR_RETRIABLE_ERROR', brief: '' })
  await workflow.waitForCleanup()

  const failed = workflow.requireRun(id)
  assert.equal(failed.status, 'failed', failed.error)
  assert.equal(failed.error, cursorError)
  assert.equal(failed.attempts[0][0].status, 'failed')
  assert.equal(failed.attempts[0][0].error, cursorError)
  assert.equal(failed.attempts[0][0].output, undefined)
  assert.ok(store.history(id, 0).some(event => event.kind === 'agent_text' && JSON.stringify(event.data).includes(cursorError)))
  assert.equal((store.conversationEvents(id).at(-1)?.data as { status?: string })?.status, 'failed')

  const guidance = { message: '/fix RETRY_ONCE', stage: 0, attempt: 1, revision: failed.revision ?? 0 }
  for (const stale of [{ stage: 1 }, { attempt: 2 }, { revision: guidance.revision + 1 }]) {
    await assert.rejects(workflow.retry(id, true, undefined, false, undefined, { ...guidance, ...stale }), { status: 409 })
  }
  await workflow.retry(id, true, undefined, false, undefined, guidance)
  await workflow.waitForCleanup()
  const again = workflow.requireRun(id)
  assert.equal(again.status, 'failed')
  assert.equal(again.goal, failed.goal)
  assert.equal(again.nextRetryGuidance, undefined)
  assert.equal(again.nextRetryResume, undefined)
  const lastPrompt = () => (store.history(id, 0).findLast(event => event.kind === 'input')?.data as { text: string }).text
  assert.ok(lastPrompt().includes(failed.goal!))
  assert.ok(lastPrompt().endsWith(guidance.message))
  assert.equal(lastPrompt().split('RETRY_ONCE').length, 2)

  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await workflow.retry(id)
  await workflow.waitForCleanup()

  const retried = workflow.requireRun(id)
  assert.equal(retried.status, 'succeeded', retried.error)
  assert.equal(retried.error, undefined)
  assert.deepEqual(retried.attempts[0].map(attempt => attempt.status), ['failed', 'failed', 'succeeded'])
  assert.ok(retried.attempts[0][2].output?.includes(cursorError))
  assert.equal(retried.goal, failed.goal)
  assert.doesNotMatch(lastPrompt(), /RETRY_ONCE/)
})

test('Pipeline retry extra messages apply only to this attempt; the next stage still follows the original goal', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '流水线', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const goal = 'FIXTURE_CURSOR_RETRIABLE_ERROR'
  const { id } = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id,
    templateId: 'requirements-brief', goal, brief: '' })
  await workflow.waitForCleanup()
  const failed = workflow.requireRun(id)
  assert.equal(failed.status, 'failed')
  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await workflow.retry(id, false, undefined, false, undefined, {
    stage: 0, attempt: 1, revision: failed.revision ?? 0, message: 'FIRST_STAGE_ONLY',
  })
  await workflow.waitForCleanup()
  const done = workflow.requireRun(id)
  assert.equal(done.status, 'succeeded', done.error)
  assert.equal(done.goal, goal)
  const prompts = store.history(id, 0).filter(e => e.kind === 'input').map(e => (e.data as { text: string }).text)
  assert.equal(prompts.length, 3)
  assert.match(prompts[1], /FIRST_STAGE_ONLY/)
  assert.doesNotMatch(prompts[2], /FIRST_STAGE_ONLY/)
  assert.ok(prompts[2].includes(goal))
})

test('Retryable execution errors can be retried in the original session', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const uniqueSessions = 'FRONT_DAY_FIXTURE_UNIQUE_CURSOR_SESSIONS'
  const previous = process.env[uniqueSessions]
  process.env[uniqueSessions] = '1'
  t.after(async () => {
    if (previous === undefined) delete process.env[uniqueSessions]
    else process.env[uniqueSessions] = previous
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '测试项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const { id } = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id,
    goal: 'FIXTURE_CURSOR_RETRIABLE_ERROR', brief: '' })
  await workflow.waitForCleanup()

  const failed = workflow.requireRun(id)
  const first = failed.attempts[0][0]
  assert.equal(failed.status, 'failed')
  assert.ok(first.sessionId)
  assert.equal(isRetryableExecutionError(first.error), true)
  assert.equal(continueRetrySource(failed)?.attempt.number, 1)

  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await workflow.retry(id, false, 'continue')
  await workflow.waitForCleanup()

  const retried = workflow.requireRun(id)
  assert.equal(retried.status, 'succeeded', retried.error)
  assert.deepEqual(retried.attempts[0].map(attempt => attempt.status), ['failed', 'succeeded'])
  const resumed = retried.attempts[0][1]
  assert.equal(resumed.sessionId, first.sessionId)
  assert.equal(resumed.contextMode, 'resume')
  assert.equal(resumed.promptTemplateId, 'task-resume')
  assert.equal(resumed.promptContext?.submitted.mode, 'resume')
  const events = store.history(id, 0)
  const prompt = events.filter(event => event.kind === 'input').at(-1)?.data as { text: string }
  assert.match(prompt.text, /上一轮尝试因执行器或后端错误中断/)
  const connected = events.filter(event => event.name === 'Agent 会话请求已响应').at(-1)?.data as Record<string, unknown>
  assert.equal(connected?.method, 'session/load')
})

test('Opening the database repairs legacy Cursor error tasks and restores retry', async t => {
  const h = await harness()
  const database = join(h.dir, 'workbench.sqlite')
  let store = new Store(database)
  let workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '测试项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  async function legacyRun(output: string, engineId = engine.id) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId,
      goal: 'FIXTURE_CURSOR_RETRIABLE_ERROR', brief: '', start: false })
    run.started = true
    run.attempts[0].push({ number: 1, status: 'succeeded', startedAt: run.createdAt, endedAt: run.createdAt, output,
      acceptance: { status: 'unchecked', message: '此阶段未配置自动验收' } })
    store.saveRun(run)
    const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
    store.append(run, 'agent_text', 'agent_message_chunk', { id: 'turn-1', text: `\n\n${output}` })
    store.append(run, 'native', 'session/prompt:result', { stopReason: 'end_turn' })
    store.append(run, 'turn', 'finished', { turn, text: output, status: 'succeeded' })
    run.status = 'succeeded'
    store.saveRun(run)
    return run
  }
  const erroneous = await legacyRun(cursorError)
  const quoted = await legacyRun(`已处理。此前的错误记录：\n\n\`\`\`text\n${cursorError}\n\`\`\``)
  const otherEngine = await legacyRun(cursorError, 'codex-default')
  store.close()
  const legacy = new DatabaseSync(database)
  try { legacy.prepare('DELETE FROM settings WHERE key = ?').run('cursor-execution-errors-v1') }
  finally { legacy.close() }

  store = new Store(database)
  const repaired = store.getRun(erroneous.id)!
  assert.equal(repaired.status, 'failed')
  assert.equal(repaired.error, cursorError)
  assert.equal(repaired.updatedAt, erroneous.updatedAt)
  assert.deepEqual(repaired.attempts[0][0], { number: 1, status: 'failed', startedAt: erroneous.createdAt,
    endedAt: erroneous.createdAt, error: cursorError })
  assert.equal(store.summaries().find(item => item.id === repaired.id)?.status, 'failed')
  assert.equal(conversationTurns(store, repaired).at(-1)?.status, 'failed')
  const events = store.history(repaired.id, 0)
  assert.ok(events.some(event => event.kind === 'agent_text' && JSON.stringify(event.data).includes(cursorError)))
  assert.equal(store.getRun(quoted.id)?.status, 'succeeded')
  assert.equal(store.getRun(otherEngine.id)?.status, 'succeeded')

  store.close()
  store = new Store(database)
  assert.deepEqual(store.history(repaired.id, 0), events)
  workflow = new Workflow(store, () => defaultPreferences, () => '')
  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await workflow.retry(repaired.id)
  await workflow.waitForCleanup()
  const retried = workflow.requireRun(repaired.id)
  assert.equal(retried.status, 'succeeded', retried.error)
  assert.deepEqual(retried.attempts[0].map(attempt => attempt.status), ['failed', 'succeeded'])
})
