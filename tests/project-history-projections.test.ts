import assert from 'node:assert/strict'
import test from 'node:test'
import type { Run, RunEvent } from '../shared/contracts.ts'
import { projectEvent, projectRun } from '../server/project-history/projections.ts'

const at = '2026-12-23T13:00:00Z'
const hidden = 'NEVER_FORWARD'
const message = '消息 password=NEVER_FORWARD'
const snapshot = {
  original: message, section: hidden, injected: hidden, remainingText: hidden,
  instructions: [{ name: 'fix', scope: 'project', source: 'custom', args: '参数', body: message,
    command: hidden, path: hidden, unknown: hidden }],
}

function clean(value: unknown) {
  const json = JSON.stringify(value)
  assert.ok(!json.includes(hidden))
  return JSON.parse(json)
}

function event(kind: RunEvent['kind'], name: string, data: unknown, body = true) {
  const meta = { seq: 17, attempt: 2, stageIndex: 1, at, kind, name }
  const result = clean(projectEvent({ ...meta, data }, body))
  const { disclosure, data: projected, ...identity } = result
  assert.deepEqual(identity, meta)
  return { disclosure, data: projected }
}

test('summary keeps run, continuation and attempt facts; body adds only task inputs and instruction evidence', () => {
  const run = {
    id: 'r', project: { id: 'p', directory: hidden }, iteration: { id: 'i', context: hidden },
    title: message, goal: message, brief: message, details: { constraints: message, extra: hidden },
    instructionSnapshot: snapshot, status: 'failed', stageIndex: 0, archivedAt: at,
    continuation: { parentId: 'parent', mode: 'fork', turn: 3, parentTitle: hidden },
    accounts: [hidden], resources: [hidden], goalImages: [hidden], error: hidden,
    stages: [{ kind: 'agent', name: message, prompt: hidden, promptOverride: hidden, engine: hidden }],
    attempts: [[{ number: 1, status: 'failed', sessionId: hidden, output: hidden, systemPrompt: hidden,
      test: { code: 1, ms: 10, error: hidden }, acceptance: { status: 'failed', message: hidden },
      fileChanges: { total: 1, files: [hidden] }, proposal: { state: 'paused', text: hidden } }]],
  } as unknown as Run
  const summary = clean(projectRun(run, false))
  assert.doesNotMatch(JSON.stringify(summary), /消息|参数|fix/)
  assert.equal(summary.archivedAt, at)
  assert.equal(summary.iterationId, 'i')
  assert.deepEqual(summary.continuation, { parentId: 'parent', mode: 'fork', turn: 3 })
  assert.deepEqual(summary.attempts[0][0].test, { code: 1, ms: 10, hasError: true })
  assert.equal(summary.attempts[0][0].changedFiles, 1)
  const body = clean(projectRun(run, true))
  assert.equal(body.goal, '消息 password=[REDACTED]')
  assert.equal(body.details.constraints, body.goal)
  assert.equal(body.instructionSnapshot.instructions[0].body, body.goal)
  assert.equal(run.goal, message)
})

test('native, prompt, command, unknown and malformed events preserve only citation metadata', () => {
  for (const [kind, name] of [
    ['native', 'session/update'], ['input', '阶段输入'], ['input', '发送给 Agent 的任务上下文'],
    ['system', '测试命令'], ['agent_item', 'item/commandExecution/outputDelta'], ['agent_item', 'agent_thought_chunk'],
    ['turn', 'unknown'], ['agent_text', 'unknown'], ['test_output', 'unknown'],
    ['agent_text', 'api/delta'], ['agent_text', 'agent_message_chunk'], ['agent_text', 'item/agentMessage/delta'],
  ] as const) {
    for (const body of [true, false]) {
      assert.deepEqual(event(kind, name, { text: hidden, status: 'completed' }, body), { disclosure: 'filtered', data: undefined })
    }
  }
  assert.equal(event('turn', 'finished', { text: { nested: hidden }, status: hidden }).disclosure, 'filtered')
  assert.equal(event('input', '补充消息', null).disclosure, 'filtered')
})

test('user messages, agent results and test output require body and never include protocol data', () => {
  for (const [kind, name] of [
    ['turn', 'started'], ['turn', 'supplement'], ['turn', 'finished'], ['input', '补充消息'],
    ['agent_text', 'item/completed'], ['agent_text', 'api/answer'],
    ['test_output', 'stdout'], ['test_output', 'stderr'],
  ] as const) {
    const data = { text: message, nativeId: hidden, command: hidden, instructionSnapshot: snapshot, turn: 4 }
    const summary = event(kind, name, data, false)
    assert.doesNotMatch(JSON.stringify(summary), /消息|参数|fix/)
    if (kind === 'turn') assert.equal(summary.data.turn, 4)
    const result = event(kind, name, data)
    assert.equal(result.disclosure, 'body')
    assert.equal(result.data.text, '消息 password=[REDACTED]')
    if (kind === 'input') assert.equal(result.data.instructionSnapshot.instructions[0].name, 'fix')
  }
  assert.deepEqual(event('test_result', '测试结果', { code: 0, ms: 52, error: hidden }).data,
    { code: 0, ms: 52, hasError: true })
})

test('state, approvals and tool activity expose only structured facts in both modes', () => {
  const unsafe = { title: hidden, text: hidden, raw: hidden, detail: hidden, command: hidden, error: hidden }
  for (const body of [true, false]) {
    const state = event('state', '执行状态', {
      status: 'waiting_approval', attempts: [hidden], context: hidden, queuedFollowups: [hidden],
      pending: [{ ...unsafe, type: 'approval', sensitive: { operation: 'command', allow: hidden } }],
    }, body)
    assert.deepEqual(state.data, { status: 'waiting_approval', pending: [{ type: 'approval', operation: 'command' }] })
    assert.deepEqual(event('system', 'sensitive_access', { ...unsafe, decision: 'deny', mode: hidden }, body),
      { disclosure: 'summary', data: { decision: 'deny' } })
    assert.deepEqual(event('system', 'resource_access', { ...unsafe, account: hidden, source: 'network', outcome: 'failed', elapsedMs: 0 }, body).data,
      { source: 'network', outcome: 'failed', elapsedMs: 0 })
    assert.deepEqual(event('system', '自动允许授权', unsafe, body).data, { decision: 'allow' })
    assert.deepEqual(event('system', 'permission_denied', unsafe, body).data, { decision: 'deny' })
    assert.deepEqual(event('system', 'permission_check_status', { ...unsafe, status: 'done' }, body).data, { status: 'done' })
    assert.deepEqual(event('agent_item', 'tool_call_update', { ...unsafe, kind: 'execute', status: 'failed' }, body).data,
      { kind: 'execute', status: 'failed' })
    assert.deepEqual(event('agent_item', 'item/completed', { ...unsafe, type: 'commandExecution', exitCode: 1 }, body).data,
      { type: 'commandExecution', exitCode: 1 })
  }
})
