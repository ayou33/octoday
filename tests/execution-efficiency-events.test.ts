import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run, RunEvent } from '../shared/contracts.ts'
import { createEventReader, type EventScope } from '../server/execution-efficiency/events.ts'
import { Store } from '../server/storage/index.ts'
import { acp, api, codex, event } from './fixtures/execution-efficiency/events.ts'

const scope: EventScope = { directoryId: 'local', runId: 'task', unitId: 'main', source: 'acp' }

function replay(events: RunEvent[], source: EventScope['source'] = 'acp') {
  const reader = createEventReader({ ...scope, source })
  return [...events.flatMap(e => reader.read(e)), ...reader.finish()]
}

test('Three event sources count only paired tools and emit no titles, IDs, bodies, or error details', () => {
  for (const [source, events, operation, result] of [
    ['acp', acp, 'read', 'completed'], ['api', api, 'read', 'failed'], ['codex', codex, 'execute', 'completed'],
  ] as const) {
    const facts = replay(events, source)
    const seq = events.at(-1)!.seq
    assert.deepEqual(facts.filter(f => f.kind === 'operation'), [
      { kind: 'operation', seq, atMs: seq * 1000, startSeq: 1, startedMs: 1000, operation, result, comparable: false },
    ])
    assert.doesNotMatch(JSON.stringify(facts), /private/)
  }
})

test('Duplicate delivery, replay, and duplicate end do not increase counts; sequence numbers may skip', () => {
  const reader = createEventReader(scope, e => e.seq)
  assert.equal(reader.read(acp[0], 'replay')[0].kind, 'ignored')
  const facts = [...acp, ...acp, { ...acp[3], seq: 9 }].flatMap(e => reader.read(e))
  assert.deepEqual(facts.filter(f => f.kind === 'operation').map(f => f.atMs), [5])
  assert.equal(facts.filter(f => f.kind === 'gap').length, 0)
  assert.deepEqual(reader.finish(), [])
})

test('Missing, out-of-order, unknown-state, and sensitive events cannot be inferred as completion', () => {
  const malformed = event(6, 'tool_call_update', { toolCallId: 'a', status: 'unknown' })
  for (const [events, reason] of [
    [[acp[0]], 'missing-end'], [[acp[3]], 'missing-start'], [[acp[0], malformed], 'unknown-status'],
    [[acp[0], acp[2], acp[1], acp[3]], 'out-of-order'], [[event(1, 'tool_call', null)], 'missing-id'],
    [[acp[0], { ...acp[3], at: 'invalid' }], 'invalid-time'],
    [[acp[0], { ...acp[0], seq: 2 }, acp[3]], 'ambiguous-id'],
  ] as const) {
    const facts = replay([...events])
    assert.ok(facts.some(f => f.kind === 'gap' && f.reason === reason))
    assert.ok(!facts.some(f => f.kind === 'operation'))
  }
  const reader = createEventReader(scope)
  reader.read(acp[0])
  assert.equal(reader.read(acp[1], 'excluded').at(-1)?.kind, 'gap')
  assert.equal(reader.read(acp[3])[0].kind, 'gap')
  assert.equal(reader.read(event(6, 'unknown', null))[0].kind, 'ignored')
  assert.equal(createEventReader({ ...scope, unitId: '' }).read(acp[0])[0].kind, 'gap')
})

test('Stages, attempts, turns, and delivered follow-up messages isolate call identities', () => {
  for (const change of [{ stageIndex: 1 }, { attempt: 2 }]) {
    const facts = replay([acp[0], { ...acp[3], ...change }])
    assert.deepEqual(facts.map(f => f.kind === 'gap' && f.reason), ['missing-end', 'missing-start'])
    const twice = replay([...acp, ...acp.map(e => ({ ...e, ...change, seq: e.seq + 10, at: event(e.seq + 10, '', {}).at }))])
    assert.equal(twice.filter(f => f.kind === 'operation').length, 2)
  }
  for (const boundary of ['started', 'supplement', 'finished']) {
    const facts = replay([acp[0], event(2, boundary, { text: 'private' }, 'turn'), acp[3]])
    assert.deepEqual(facts.map(f => f.kind), ['gap', 'boundary', 'gap'])
  }
})

test('Distinguish queued, running, waiting, pending follow-up delivery, and terminal states', () => {
  const statuses = ['queued', 'running', 'waiting_input', 'waiting_approval', 'waiting_stage', 'running', 'stopped']
  const facts = replay(statuses.map((status, i) => event(i + 1, 'state',
    { status, queuedFollowups: i === 1 ? [{ text: 'private' }] : i === 5 ? undefined : [] }, 'state')))
  assert.deepEqual(facts.map(f => f.kind === 'state' && f.status), statuses)
  assert.deepEqual(facts.map(f => f.kind === 'state' && f.queuedMessages), [0, 1, 0, 0, 0, null, 0])
})

function exampleRun(): Run {
  const date = new Date(0).toISOString()
  return { id: 'task', title: 'example', project: { id: 'p', name: 'example', description: '',
    directory: process.cwd(), testCommand: null }, brief: '', templateName: '', stages: [], resources: [],
    accounts: [], status: 'running', stageIndex: 0, attempts: [], pending: [], createdAt: date, updatedAt: date, started: true }
}

test('When an outer transaction rolls back, uncommitted subscriptions appended directly are not treated as persisted evidence', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const run = exampleRun()
  store.saveRun(run)
  const before = store.historyThrough(run.id)
  const observed: boolean[] = []
  const unsubscribe = store.subscribe(run.id, () => observed.push(store.db.isTransaction))
  assert.throws(() => store.transaction(() => {
    store.append(run, 'agent_item', acp[0].name, acp[0].data)
    throw new Error('rollback')
  }), /rollback/)
  unsubscribe()
  assert.ok(observed.every(inTransaction => inTransaction))
  assert.deepEqual(store.history(run.id, before), [])
})

test('In-memory store matches task subscriptions and batched persistence, terminal compaction, and paged replay', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const run = exampleRun()
  const live: RunEvent[] = []
  const unsubscribe = store.subscribe(run.id, e => {
    assert.equal(store.db.isTransaction, false)
    live.push(e)
  })
  store.saveRun(run)
  store.append(run, 'agent_item', acp[0].name, acp[0].data)
  store.appendOutput(run, 'agent_text', 'agent_message_chunk', { text: 'example' })
  assert.equal(live.length, 2)
  store.append(run, 'agent_item', acp[3].name, acp[3].data)
  run.status = 'succeeded'
  store.saveRun(run)
  unsubscribe()
  assert.ok(store.db.prepare('SELECT 1 FROM run_display_event_blocks WHERE run_id = ?').get(run.id))
  const history: RunEvent[] = []
  while (history.length < live.length) {
    const page = store.history(run.id, history.at(-1)?.seq ?? 0, 2)
    assert.ok(page.length)
    history.push(...page)
  }
  assert.deepEqual(history.map(e => e.seq), live.map(e => e.seq))
  assert.deepEqual(history.map(e => e.kind), ['state', 'agent_item', 'agent_text', 'agent_item', 'state'])
  assert.deepEqual(replay(history), replay(live))
  assert.equal(replay(history).filter(f => f.kind === 'operation').length, 1)
})
