import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Iteration, Project, Run } from '../shared/contracts.ts'
import type { Preferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { harness, serve } from './support.ts'

async function freePort(): Promise<number> {
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = address && typeof address !== 'string' ? address.port : 0
  await new Promise<void>(resolve => server.close(() => resolve()))
  assert.ok(port > 1024)
  return port
}

test('When collaboration init fails, normal projects and tasks still work and collaboration APIs explicitly degrade', { timeout: 30_000 }, async t => {
  const h = await harness()
  mkdirSync(join(h.dir, 'data'), { recursive: true })
  const database = new DatabaseSync(join(h.dir, 'data', 'workbench.sqlite'))
  database.exec('CREATE TABLE collab_meta (bad INTEGER)')
  database.close()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })

  const project = await app.api<Project>('/config/projects', 'POST', { name: '普通项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '普通迭代' })
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: crypto.randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: 'cursor-default', goal: '普通任务', start: false,
  })
  assert.equal((await app.api<Run>(`/runs/${run.id}`)).goal, '普通任务')

  const status = await app.managerFetch(`${app.baseUrl}/api/collaboration/status`)
  assert.equal(status.status, 503)
  assert.equal((await status.json() as { code: string }).code, 'collaboration_unavailable')
  const action = await app.managerFetch(`${app.baseUrl}/api/collaboration/autoStart`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
  })
  assert.equal(action.status, 503)
})

test('When the listen port is taken, release collaboration resources and the database lock before exiting', { timeout: 30_000 }, async t => {
  const h = await harness()
  const blocker = createNetServer()
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject)
    blocker.listen(0, '127.0.0.1', resolve)
  })
  const address = blocker.address()
  assert.ok(address && typeof address !== 'string')
  t.after(async () => {
    await new Promise<void>(resolve => blocker.close(() => resolve()))
    await h.cleanup()
  })
  await assert.rejects(serve(h.dir, { FRONT_DAY_PORT: String(address.port) }), /Test service exited with code 1/)
  const store = new Store(join(h.dir, 'data', 'workbench.sqlite'))
  store.close()
})

test('When a data-directory switch fails, keep old data and restore the original collaboration listener', { timeout: 30_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const port = await freePort()
  await app.api('/collaboration/start', 'POST', { host: '127.0.0.1', port, dns: '' })
  const before = await app.api<{ url?: string }>('/collaboration/status')
  assert.ok(before.url?.endsWith(`:${port}`))
  const project = await app.api<Project>('/config/projects', 'POST', { name: '保留项目', directory: h.project })
  const target = join(h.dir, 'target-directory')
  mkdirSync(target)
  writeFileSync(join(target, 'workbench.sqlite'), 'occupied')
  const preferences = await app.api<Preferences>('/preferences')
  const response = await app.managerFetch(`${app.baseUrl}/api/preferences`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...preferences, dataDirectory: target }),
  })
  assert.equal(response.status, 409)
  const restored = await app.api<{ url?: string }>('/collaboration/status')
  assert.ok(restored.url?.endsWith(`:${port}`))
  assert.ok((await app.api<{ projects: Project[] }>('/catalog')).projects.some(item => item.id === project.id))
  assert.equal((await app.api<Preferences>('/preferences')).dataDirectory, preferences.dataDirectory)
})
