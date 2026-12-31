import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { EngineHealth, Project } from '../shared/contracts.ts'
import type { CursorMcpReport } from '../shared/cursor-mcp.ts'
import { parseCursorMcp, parseCursorReport } from '../server/executors/local/cursor-mcp.ts'
import { harness, serve } from './support.ts'

test('Cursor MCP list distinguishes approval and OAuth, keeps service IDs, and strips colors and diagnostic content', () => {
  const list = parseCursorMcp([
    'figma: \x1b[32mready\x1b[0m (tools)', 'plugin-figma: requires_authentication',
    'git: disabled', 'search: loading', 'local: not loaded (needs approval)',
    'bad: Error: https://example.invalid/token', 'future: waiting',
  ].join('\r\n'))
  assert.deepEqual(list.map(item => item.status), ['ready', 'requires_authentication', 'disabled', 'loading', 'unapproved', 'error', 'unknown'])
  assert.equal(list[1].id, 'plugin-figma')
  assert.ok(!JSON.stringify(list).includes('token'))
  assert.deepEqual(parseCursorMcp('No MCP servers configured (expected in .cursor/mcp.json or ~/.cursor/mcp.json)'), [])
  assert.throws(() => parseCursorMcp('Unexpected CLI output'))
  assert.equal(parseCursorMcp('same: ready\nsame: requires_authentication')[0].status, 'unknown')
  const duplicated = parseCursorReport('same: ready\nsame: requires_authentication')
  assert.equal(duplicated.incomplete, true)
  assert.equal(duplicated.servers[0].status, 'unknown')
})

test('Run MCP authorization per project, reject cross-directory, concurrent, and unconfirmed services, and re-query real state', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await api<Project>('/config/projects', 'POST', { name: 'workspace', directory: h.project })
  const subdir = join(h.project, 'subdir')
  await mkdir(subdir)
  const sub = await api<Project>('/config/projects', 'POST', { name: 'nested', directory: subdir })
  const path = '/engines/cursor-default/mcp'
  const check = (projectId: string, server?: string) => api<CursorMcpReport>(path, 'POST', {
    projectId, login: server ? { server, directory: project.directory } : undefined,
  })
  const initial = await check(project.id)
  assert.equal(initial.directory, project.directory)
  assert.equal(initial.servers[0].status, 'requires_authentication')
  assert.ok(!JSON.stringify(initial).includes('secret-fixture'))
  await assert.rejects(check('missing'), /404/)
  await assert.rejects(api('/engines/copilot-default/mcp', 'POST', { projectId: project.id }), /400/)
  await assert.rejects(check(sub.id, 'design'), /409/)
  for (const invalid of ['--help', 'x & echo', 'x\ny', 'foo%PATH%']) await assert.rejects(check(project.id, invalid), /409/)
  for (const id of ['repo', 'plugin-design', 'absent']) await check(project.id, id)
  assert.equal(existsSync(join(h.project, 'mcp-unexpected.flag')), false)
  const failed = await check(project.id, 'calendar')
  assert.equal(failed.servers.find(s => s.id === 'calendar')?.status, 'requires_authentication')
  assert.ok(!JSON.stringify(failed).includes('secret-fixture'))
  const [a, b] = await Promise.allSettled([check(project.id, 'design'), check(project.id, 'design')])
  const denied = a.status === 'rejected' ? a : b
  const ok = a.status === 'fulfilled' ? a : b
  assert.ok(denied.status === 'rejected' && /409/.test(String(denied.reason)))
  assert.ok(ok.status === 'fulfilled')
  assert.equal(ok.value.servers[0].status, 'ready')
  assert.equal((await check(sub.id)).servers[0].status, 'requires_authentication')
  await writeFile(join(subdir, 'mcp-slow.flag'), '')
  const controller = new AbortController()
  const pending = app.managerFetch(app.baseUrl + '/api' + path, {
    method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: sub.id, login: { server: 'design', directory: sub.directory } }),
  })
  const marker = join(subdir, 'mcp-started.flag')
  for (let attempt = 0; attempt < 150 && !existsSync(marker); attempt++) await delay(100)
  assert.ok(existsSync(marker))
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await delay(5300)
  assert.equal(existsSync(join(subdir, 'mcp-authorized.flag')), false)
  const retry = await api<CursorMcpReport>(path, 'POST', {
    projectId: sub.id, login: { server: 'calendar', directory: sub.directory },
  })
  assert.equal(retry.servers[0].status, 'requires_authentication')
  await writeFile(join(subdir, 'mcp-failure.flag'), '')
  await assert.rejects(check(sub.id), error => /502/.test(String(error)) && !String(error).includes('secret-fixture'))
})

test('With Cursor signed out, MCP queries still distinguish service states and directory trust degrades to sign-in required', async t => {
  const h = await harness()
  const app = await serve(h.dir, { FRONT_DAY_FIXTURE_CURSOR_AUTH: 'signed-out', CURSOR_API_KEY: '', CURSOR_AUTH_TOKEN: '' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent',
  })
  const project = await api<Project>('/config/projects', 'POST', { name: 'workspace', directory: h.project })
  const checked = await api<CursorMcpReport>('/engines/cursor-default/mcp', 'POST', { projectId: project.id, checkTrust: true })
  assert.equal(checked.trust?.state, 'unknown')
  assert.equal(checked.trust?.error, 'login')
  const design = checked.servers.find(item => item.id === 'design')
  assert.equal(design?.status, 'requires_authentication')
  assert.equal(design?.authorization, 'automatic')
  const health = await api<EngineHealth>('/engines/cursor-default/health?projectId=' + project.id)
  assert.equal(health.auth, 'required')
  assert.equal(health.directoryTrust?.state, 'unknown')
  assert.equal(health.directoryTrust?.error, 'login')
  assert.equal(health.sessionReady, undefined)
})
