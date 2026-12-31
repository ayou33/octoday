import assert from 'node:assert/strict'
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Project } from '../shared/contracts.ts'
import type { CursorMcpSnapshot } from '../shared/cursor-mcp.ts'
import { checkInPairs, hasMcpIssue } from '../src/config/engine-mcp-overview.ts'
import { harness, serve } from './support.ts'

test('Batch refresh checks at most two directories at once and dispatches no more after cancellation', async () => {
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

test('Only exceptions distinguish unchecked, unconfigured, trust-required, and specific service errors', () => {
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

test('MCP overview caches by engine and directory; directory trust and service authorization are independent; errors are not inferred as untrusted', async t => {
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
  await assert.rejects(api(path, 'POST', { projectId, login: {
    server: 'design', directory: login.directory, scope: login.scope,
  } }), /409/)
  const moved = await api<CursorMcpSnapshot>(path, 'POST', { projectId })
  assert.equal(moved.directory, await realpath(other))
  assert.notEqual(moved.scope, login.scope)
  await assert.rejects(api(path, 'POST', { projectId, login: {
    server: 'design', directory: moved.directory, scope: login.scope,
  } }), /409/)
  const movedLogin = await api<CursorMcpSnapshot>(path, 'POST', { projectId, login: {
    server: 'design', directory: moved.directory, scope: moved.scope,
  } })
  assert.equal(movedLogin.servers[0].status, 'ready')
})

test('Linked directories and case variants check authorization by actual directory; the server rejects registered paths', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const path = '/engines/cursor-default/mcp'
  const real = join(h.dir, 'Real Link Dir')
  await mkdir(real)
  const link = join(h.dir, 'linked-dir')
  await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
  const actual = await realpath(real)
  const linked = await api<Project>('/config/projects', 'POST', { name: 'linked', directory: link })
  assert.equal(linked.directory, link)
  const checked = await api<CursorMcpSnapshot>(path, 'POST', { projectId: linked.id, checkTrust: true })
  assert.equal(checked.directory, actual)
  const cached = await api<CursorMcpSnapshot[]>(path)
  assert.equal(cached.find(row => row.projectId === linked.id)?.directory, actual)
  await assert.rejects(api(path, 'POST', { projectId: linked.id, login: {
    server: 'design', directory: linked.directory, scope: checked.scope,
  } }), /409/)
  const authorized = await api<CursorMcpSnapshot>(path, 'POST', { projectId: linked.id, login: {
    server: 'design', directory: checked.directory, scope: checked.scope,
  } })
  assert.equal(authorized.servers[0].status, 'ready')

  if (process.platform === 'win32') {
    const caseReal = join(h.dir, 'Case Project')
    await mkdir(caseReal)
    const caseActual = await realpath(caseReal)
    const different = caseActual.toUpperCase()
    assert.notEqual(different, caseActual)
    const cased = await api<Project>('/config/projects', 'POST', { name: 'cased', directory: different })
    const caseChecked = await api<CursorMcpSnapshot>(path, 'POST', { projectId: cased.id })
    assert.equal(caseChecked.directory, caseActual)
    await assert.rejects(api(path, 'POST', { projectId: cased.id, login: {
      server: 'design', directory: cased.directory, scope: caseChecked.scope,
    } }), /409/)
    const caseAuthorized = await api<CursorMcpSnapshot>(path, 'POST', { projectId: cased.id, login: {
      server: 'design', directory: caseChecked.directory, scope: caseChecked.scope,
    } })
    assert.equal(caseAuthorized.servers[0].status, 'ready')
  }
})
