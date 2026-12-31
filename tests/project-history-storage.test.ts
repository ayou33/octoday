import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run } from '../shared/contracts.ts'
import { packRunEvents } from '../server/storage/event-blocks.ts'
import { Store } from '../server/storage/index.ts'

const date = '2026-12-08T00:00:00.000Z'
const later = '2026-12-09T00:00:00.000Z'
const project = { id: 'p', name: '项目机密', description: '', directory: '/old', testCommand: null }
function run(id: string, fields: Partial<Run> = {}): Run {
  return { id, title: '任务', goal: '目标机密', brief: '', templateName: '', createdAt: date, updatedAt: date,
    status: 'running', started: true, stageIndex: 0, stages: [], attempts: [], pending: [], resources: [], accounts: [],
    project, ...fields }
}

test('Search across directories, statuses, and archives within a project; project only indexed fields; paginate equal timestamps by ID', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const engine = store.getConfig('engines', 'codex-default')!
  const tasks = [
    run('a', { status: 'saved', started: false }),
    run('b', { project: { ...project, directory: '/new' } }),
    run('c', { status: 'failed', archivedAt: later, title: 'Fix_100%',
      iteration: { id: 'i', projectId: 'p', name: '迭代机密', description: '' },
      stages: [{ engine } as Run['stages'][number]] }),
    run('ID-X', { updatedAt: later, status: 'succeeded' }),
    run('other', { project: { ...project, id: 'q' }, title: 'Fix_100%' }),
  ]
  // Title persistence preserves the supplied activity time, including deliberate ties.
  for (const task of tasks) store.saveRunTitle(task, task.title)
  const first = store.historyRuns('p', { limit: 2 })
  assert.deepEqual(first.items.map(item => item.id), ['ID-X', 'c'])
  assert.deepEqual(first.items[1], { id: 'c', title: 'Fix_100%', status: 'failed', updatedAt: date,
    archived: true, iterationId: 'i', createdAt: date })
  assert.ok(first.nextCursor)
  store.saveRunTitle(run('new', { updatedAt: later }), '新增')
  const second = store.historyRuns('p', { limit: 2, cursor: first.nextCursor })
  assert.deepEqual(second.items.map(item => item.id), ['b', 'a'])
  assert.equal(second.nextCursor, undefined)
  const ids = (filters: Partial<Parameters<Store['historyRuns']>[1]>) =>
    store.historyRuns('p', { limit: 20, ...filters }).items.map(item => item.id)
  assert.deepEqual(ids({ query: 'fiX_' }), ['c'])
  assert.deepEqual(ids({ query: '%' }), ['c'])
  assert.deepEqual(ids({ query: 'id-x' }), ['ID-X'])
  assert.deepEqual(ids({ query: '机密' }), [])
  assert.deepEqual(ids({ archived: false, status: ['saved', 'running'], to: date }), ['b', 'a'])
  assert.deepEqual(ids({ from: later, to: later }), ['new', 'ID-X'])
  assert.deepEqual(ids({ iterationId: 'i', archived: true, executor: 'codex' }), ['c'])
  assert.deepEqual(ids({ executor: engine.id }), ['c'])
  assert.deepEqual(ids({ executor: 'cursor' }), [])
  assert.deepEqual(ids({ cursor: 'malformed' }), [])
  assert.deepEqual(ids({ limit: -1 }), [])
})

test('Fixed event bounds persist first, cover native and displayed compacted blocks, and pagination excludes later events', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const task = run('a')
  const other = run('b')
  store.saveRun(task)
  store.saveRun(other)
  assert.equal(store.historyThrough('missing'), 0)
  const state = store.historyThrough(task.id)
  store.appendOutput(task, 'agent_text', 'chunk', { text: 'pending' })
  const through = store.historyThrough(task.id)
  assert.ok(through > state)
  store.transaction(() => packRunEvents(store.db, task.id))
  assert.equal(store.historyThrough(task.id), through)
  const native = store.append(task, 'native', 'session/update', {})
  store.transaction(() => packRunEvents(store.db, task.id))
  store.appendOutput(other, 'agent_text', 'chunk', {})
  assert.equal(store.historyThrough(task.id), native.seq)
  store.append(task, 'agent_text', 'chunk', { text: 'later' })
  store.transaction(() => packRunEvents(store.db, task.id))
  store.append(task, 'input', 'later', {})
  const page = (after: number) => store.history(task.id, after, 1, { through }).map(event => event.seq)
  assert.deepEqual(page(0), [state])
  assert.deepEqual(page(state), [through])
  assert.deepEqual(page(through), [])
  assert.deepEqual(store.history(task.id, 0, 10, { through }).map(event => event.seq), [state, through])
})
