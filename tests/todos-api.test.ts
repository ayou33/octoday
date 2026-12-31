import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { ManualTodo, TodoList } from '../shared/todos.ts'
import { harness, serve } from './support.ts'

test('Standalone Todo page and API: auth, live docs, JSON persistence, and restart retention', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => {
    await app.stop()
    await h.cleanup()
  })

  const page = await fetch(app.baseUrl + '/todos')
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Todo · OctoDay/)

  const anonymous = await fetch(app.baseUrl + '/api/todos')
  assert.equal(anonymous.status, 401)

  const initial = await app.api<TodoList>('/todos')
  assert.deepEqual(initial.manual, [])
  assert.ok(initial.docs.length > 0)
  assert.ok(initial.docs.every(item => item.docPath.startsWith('docs/') && item.text))

  const created = await app.api<ManualTodo>('/todos', 'POST', { title: '  买牛奶  ' })
  assert.equal(created.title, '买牛奶')
  assert.ok(existsSync(join(h.dir, 'data', 'todos.json')))

  const invalid = await app.managerFetch(app.baseUrl + '/api/todos', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '   ' }),
  })
  assert.equal(invalid.status, 400)

  const renamed = await app.api<ManualTodo>(`/todos/${created.id}`, 'PATCH', { title: '  买燕麦奶  ' })
  assert.equal(renamed.title, '买燕麦奶')
  assert.equal(renamed.createdAt, created.createdAt)
  const invalidUpdate = await app.managerFetch(app.baseUrl + `/api/todos/${created.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '   ' }),
  })
  assert.equal(invalidUpdate.status, 400)
  const missing = await app.managerFetch(app.baseUrl + '/api/todos/missing-id', { method: 'DELETE' })
  assert.equal(missing.status, 404)

  const listed = await app.api<TodoList>('/todos')
  assert.deepEqual(listed.manual.map(item => item.title), ['买燕麦奶'])

  await app.stop()
  app = await serve(h.dir)
  const restarted = await app.api<TodoList>('/todos')
  assert.deepEqual(restarted.manual.map(item => [item.id, item.title]), [[created.id, '买燕麦奶']])

  const removed = await app.api<ManualTodo>(`/todos/${created.id}`, 'DELETE')
  assert.equal(removed.id, created.id)
  const empty = await app.api<TodoList>('/todos')
  assert.deepEqual(empty.manual, [])
})
