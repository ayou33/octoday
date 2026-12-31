import assert from 'node:assert/strict'
import { test } from 'node:test'
import { observeExecution } from '../server/execution-efficiency/live.ts'
import { event, sampleRun } from './fixtures/execution-efficiency/events.ts'

function session() {
  const run = sampleRun()
  run.attempts = [[{ number: 1, status: 'running', startedAt: run.createdAt }]]
  let time = 0
  let seq = 0
  const monitor = observeExecution(run, () => time)
  function emit(name: string, data: unknown = {}, kind: 'turn' | 'agent_item' | 'state' = 'agent_item', committed = true) {
    monitor.record({ ...event(++seq, name, data, kind), at: new Date(time).toISOString() }, committed)
  }
  emit('started', {}, 'turn')
  function call(title: string, kind = 'read', status = 'completed') {
    const toolCallId = 'private-' + seq
    emit('tool_call', { toolCallId, title, kind, status: 'pending' })
    if (status) emit('tool_call_update', { toolCallId, status })
  }
  const at = (minutes: number) => { time = minutes * 60000 }
  function batch(minutes: number, prefix = 'private') {
    at(minutes)
    for (let i = 0; i < 5; i++) call(prefix + i)
  }
  return { run, emit, call, batch, at, ...monitor }
}

test('Cross-period repeats, edits, waiting, appends, plan changes, transaction rollbacks, and unpaired calls all withdraw hints', () => {
  for (const boundary of ['edit', 'wait', 'supplement', 'plan', 'rollback', 'missing', 'pending', 'disable']) {
    const s = session()
    for (const t of [0, 4, 8]) s.batch(t)
    assert.equal(s.snapshot()?.review, null)
    s.batch(10)
    assert.equal(s.snapshot()?.review, 'reads')
    assert.doesNotMatch(JSON.stringify(s.snapshot()), /private/)
    if (boundary === 'edit') s.call('patch', 'edit')
    if (boundary === 'wait') {
      s.run.status = 'waiting_stage'
      s.emit('waiting', {}, 'state')
      s.run.status = 'running'
    }
    if (boundary === 'supplement') s.emit('supplement', {}, 'turn')
    if (boundary === 'plan') s.emit('plan', { entries: [{ content: 'new', status: 'completed' }] })
    if (boundary === 'rollback') s.emit('tool_call', {}, 'agent_item', false)
    if (boundary === 'missing') s.emit('tool_call_update', { toolCallId: 'lost', status: 'completed' })
    if (boundary === 'pending') s.call('slow', 'execute', '')
    if (boundary === 'disable') { s.setEnabled(false); s.setEnabled(true) }
    assert.equal(s.snapshot()?.review, null, boundary)
    s.emit('finished', {}, 'turn')
    assert.equal(s.snapshot(), null)
  }
})

test('Normal long tasks, single sampling, different targets, a few retests, and silence do not trigger', () => {
  const s = session()
  for (let i = 0; i <= 60; i++) {
    s.batch(i, 'new-' + i + '-')
    s.call('sample')
    if (i % 5 === 0) s.batch(i)
    assert.equal(s.snapshot()?.review, null)
  }
  const repeated = session()
  for (const t of [0, 5, 10]) repeated.batch(t)
  repeated.at(12)
  assert.equal(repeated.snapshot()?.review, null)
  repeated.at(13)
  repeated.call('different')
  assert.equal(repeated.snapshot()?.review, null)
  repeated.at(30)
  assert.equal(repeated.snapshot()?.operations, 0)
})

test('Same-name failures must span periods; successful retests and new turns clear failure evidence', () => {
  const s = session()
  for (const t of [0, 5, 10]) {
    s.at(t)
    s.call('verify', 'execute', 'failed')
  }
  assert.equal(s.snapshot()?.review, 'failures')
  s.call('verify', 'execute')
  assert.equal(s.snapshot()?.review, null)
  s.emit('started', {}, 'turn')
  assert.equal(s.snapshot()?.operations, 0)
})

test('Missing ends do not lock observation forever; old calls are not new evidence', () => {
  const s = session()
  s.call('lost', 'execute', '')
  for (const t of [16, 21, 26]) s.batch(t)
  assert.equal(s.snapshot()?.limited, true)
  assert.equal(s.snapshot()?.operations, 15)
  assert.equal(s.snapshot()?.review, 'reads')
})

test('Plan stagnation requires independent snapshots and two substantially overlapping segments; missing search terminal state is not failure; waiting and project writes cut evidence', () => {
  for (const variant of ['same', 'readonly', 'changed', 'edit', 'different', 'waiting', 'inflight', 'partials']) {
    const s = session()
    s.run.readOnly = variant === 'readonly'
    const plan = (toolCallId: string) => {
      s.emit('tool_call', { toolCallId, kind: 'other' })
      for (let i = 0; i < 3; i++) {
        const content = variant === 'changed' ? toolCallId : 'check'
        s.emit('tool_call_update', { toolCallId, rawInput: { todos: [{ id: 'x', content, status: 'in_progress', updatedAt: i }] } })
      }
      s.emit('tool_call_update', { toolCallId, status: 'completed' })
    }
    const reads = (prefix: string, suffix: string) => {
      for (let i = 0; i < 10; i++) {
        const toolCallId = prefix + i
        s.emit('tool_call', { toolCallId, kind: 'read', rawInput: { path: process.cwd() + '/' + suffix + i } })
        s.emit('tool_call_update', { toolCallId, status: 'completed' })
      }
    }
    s.at(1)
    s.call('lost', 'search', '')
    s.at(3)
    plan('first')
    s.at(5)
    reads('a', 'private')
    s.at(8)
    if (variant !== 'partials') plan('second')
    if (variant === 'waiting') {
      s.run.status = 'waiting_approval'
      s.emit('wait', {}, 'state')
      s.run.status = 'running'
    }
    if (variant === 'edit') s.call('edit', 'edit')
    if (variant === 'inflight') s.call('build', 'execute', '')
    s.at(11)
    reads('b', variant === 'different' ? 'other' : 'private')
    if (variant !== 'same') {
      assert.equal(s.review(), undefined, variant)
      continue
    }
    const notice = s.review()
    assert.equal(notice?.review, 'plan')
    assert.equal(s.snapshot()?.failures, 0)
    assert.doesNotMatch(JSON.stringify(notice), /private/)
    assert.equal(s.dismiss('wrong'), false)
    assert.equal(s.dismiss(notice!.reviewId), true)
    assert.equal(s.snapshot()?.review, null)
    s.at(12)
    reads('c', 'private')
    assert.equal(s.review(), undefined)
  }
})

test('Background publication needs no snapshot read; successful retest withdraws; repeated failures do not spam; completion releases', () => {
  const run = sampleRun()
  run.attempts = [[{ number: 1, status: 'running', startedAt: run.createdAt }]]
  let now = 0, seq = 0, changes = 0
  const observer = observeExecution(run, () => now, () => changes++)
  const emit = (name: string, data: unknown) => observer.record({
    ...event(++seq, name, data, name === 'started' ? 'turn' : 'agent_item'), at: new Date(now).toISOString(),
  })
  emit('started', {})
  for (const min of [0, 5, 10, 11, 12, 17, 22]) {
    now = min * 60000
    const toolCallId = String(min)
    emit('tool_call', { toolCallId, kind: 'execute', title: 'check' })
    emit('tool_call_update', { toolCallId, status: min === 11 ? 'completed' : 'failed' })
    if (min === 10) assert.equal(changes, 1)
  }
  assert.equal(changes, 2)
  assert.equal(observer.review(), undefined)
  observer.dispose()
  observer.dispose()
})
