import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Project } from '../shared/contracts.ts'
import type { CursorMcpSnapshot } from '../shared/cursor-mcp.ts'
import { checkInPairs, hasMcpIssue } from '../src/config/engine-mcp-overview.ts'
import { harness, serve } from './support.ts'

test('批量刷新最多同时检查两个目录，取消后不再派发', async () => {
  let running = 0
  let peak = 0
  const controller = new AbortController()
  const started: number[] = []
  await checkInPairs([1, 2, 3, 4, 5], controller.signal, async id => {
    started.push(id)
    peak = Math.max(peak, ++running)
    if (id === 3) controller.abort()
    await delay(10)
    running--
  })
  assert.deepEqual(started, [1, 2, 3])
  assert.equal(peak, 2)
  assert.equal(running, 0)
})

test('仅异常区分未检查、未配置、需信任和指定服务异常', () => {
  const row: CursorMcpSnapshot = { projectId: '1', directory: '/path', checkedAt: 0, servers: [] }
  assert.ok(!hasMcpIssue(undefined, ''))
  assert.ok(!hasMcpIssue(row, ''))
  assert.ok(hasMcpIssue({ ...row, failed: true }, 'design'))
  row.trust = { state: 'required', checkedAt: 0 }
  row.servers = [{ id: 'design', status: 'ready' }]
  assert.ok(hasMcpIssue(row, ''))
  assert.ok(!hasMcpIssue(row, 'design'))
  assert.ok(!hasMcpIssue(row, 'absent'))
  row.servers.push({ id: 'plugin-design', status: 'requires_authentication' })
  assert.ok(hasMcpIssue(row, 'plugin-design'))
  assert.ok(!hasMcpIssue(row, 'design'))
})

test('MCP 概览按引擎和目录缓存，目录信任与服务授权独立，异常不推断为未信任', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const engine = { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' }
  await api('/config/engines/cursor-default', 'PUT', engine)
  const project = await api<Project>('/config/projects', 'POST', { name: 'test', directory: h.project })
  const projectId = project.id
  const path = '/engines/cursor-default/mcp'
  const check = () => api<CursorMcpSnapshot>(path, 'POST', { projectId, checkTrust: true })
  assert.deepEqual(await api(path), [])
  await assert.rejects(api('/engines/copilot-default/mcp'), /400/)
  await api(path, 'POST', { projectId })
  assert.equal((await api<CursorMcpSnapshot[]>(path))[0].trust, undefined)
  const first = await check()
  assert.equal(first.trust?.state, 'trusted')
  assert.equal(first.trust?.evidence, 'session')
  assert.equal(first.servers[0].authorization, 'automatic')
  assert.equal(first.servers[0].status, 'requires_authentication')
  await writeFile(join(h.project, 'cursor-untrusted.flag'), '')
  const second = await check()
  assert.equal(second.trust?.state, 'required')
  assert.equal(second.trust?.evidence, 'request')
  await assert.rejects(api(path, 'POST', { projectId, login: {
    server: 'design', directory: h.project, scope: '0'.repeat(64),
  } }), /409/)
  const login = await api<CursorMcpSnapshot>(path, 'POST', { projectId, login: { server: 'design', directory: h.project } })
  assert.deepEqual(login.trust, second.trust)
  assert.equal(login.servers[0].status, 'ready')
  assert.deepEqual(await api(path), [login])
  const otherEngine = await api<{ id: string }>('/config/engines', 'POST', { ...engine, name: 'other' })
  assert.deepEqual(await api('/engines/' + otherEngine.id + '/mcp'), [])
  await writeFile(join(h.project, 'cursor-other.flag'), '')
  const partial = await check()
  assert.equal(partial.trust?.error, 'probe')
  assert.equal(partial.servers[0].status, 'ready')
  await writeFile(join(h.project, 'mcp-failure.flag'), '')
  const failed = await check()
  assert.equal(failed.failed, true)
  assert.equal(failed.error, 'list')
  assert.equal(failed.trust?.state, 'unknown')
  assert.ok(!JSON.stringify(failed).includes('secret-fixture'))
  const other = join(h.dir, 'different')
  await mkdir(other)
  await api('/config/projects/' + project.id, 'PUT', { ...project, directory: other })
  assert.deepEqual(await api(path), [])
})
