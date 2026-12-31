import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Engine, EngineHealth } from '../shared/contracts.ts'
import type { McpSnapshot } from '../shared/engine-mcp.ts'
import { HttpError } from '../server/errors.ts'
import type { EngineRpc } from '../server/rpc.ts'
import { createClaudeAdapter, parseClaudeAcp, parseClaudeList } from '../server/executors/local/claude-mcp.ts'
import { acpTransport } from '../server/executors/local/transports/acp.ts'
import { harness, serve } from './support.ts'

test('Claude CLI directory trust, project-load approval, and auth are independent; unknown output is not treated as an empty list', () => {
  const list = parseClaudeList([
    'Checking MCP server health…', 'a: node secret - √ Connected',
    'plugin:x:y: cmd - ⏸ Pending approval (run claude to approve)',
    'c: https://example.invalid/secret (HTTP) - ⚠ Needs authentication',
    'd: command - × Failed to connect — secret', 'e: path - ⊘ Disabled for this project',
  ].join('\n'))
  assert.deepEqual(list.servers.map(s => s.status), ['ready', 'unapproved', 'requires_authentication', 'error', 'disabled'])
  assert.equal(list.trust.state, 'unknown')
  assert.equal(list.trust.approvalPending, true)
  assert.equal(list.servers[2].authorization, 'manual')
  assert.doesNotMatch(JSON.stringify(list), /secret|https/)
  assert.equal(parseClaudeList('No MCP servers configured.').incomplete, false)
  assert.ok(parseClaudeList('unknown output').incomplete)
  assert.ok(parseClaudeAcp('**MCP servers:** 2\n**Connected**\n- `one`: 1 tool')?.incomplete)
  assert.equal(parseClaudeAcp('unexpected'), undefined)
  assert.deepEqual(parseClaudeAcp('**MCP servers:** 2\n**Connecting**\n- `x`\n**Disabled:** `y`')?.servers
    .map(s => s.status), ['loading', 'disabled'])
})

test('When Claude CLI is missing, project checks keep protocol diagnostics and skip session creation', async t => {
  const h = await harness()
  const app = await serve(h.dir, { FRONT_DAY_FIXTURE_CLAUDE_MCP: '1' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  await app.api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: h.wrappers.claude, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'demo', directory: h.project })
  const health = await app.api<EngineHealth>('/engines/claude-default/health?projectId=' + project.id)
  assert.equal(health.connected, true)
  assert.equal(health.directoryTrust?.error, 'missing')
  assert.equal(health.sessionReady, undefined)
  assert.equal(existsSync(join(h.project, 'opened.flag')), false)
})

test('Claude does not start ACP by default; pending, untrusted, or old sessions are blocked; explicit checks keep differences on both sides', async t => {
  const h = await harness()
  const app = await serve(h.dir, { CLAUDE_CODE_EXECUTABLE: h.wrappers.claude, FRONT_DAY_FIXTURE_CLAUDE_MCP: '1' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: h.wrappers.claude, model: '', mode: 'agent' })
  const { id: projectId } = await api<Project>('/config/projects', 'POST', { name: 'demo', directory: h.project })
  const path = '/engines/claude-default/mcp'
  const check = (compareScope?: string) => api<McpSnapshot>(path, 'POST', { projectId, compareScope, checkTrust: true })
  const initial = await check()
  assert.equal(initial.claude?.acp, 'unchecked')
  const opened = join(h.project, 'opened.flag')
  assert.equal(existsSync(opened), false)
  await assert.rejects(check('0'.repeat(64)), /409/)
  await assert.rejects(api(path, 'POST', { projectId, login: { directory: h.project, server: 'calendar', scope: '0'.repeat(64) } }), /409/)
  for (const flag of ['pending', 'untrusted', 'partial', 'old']) {
    const file = join(h.project, flag + '.flag')
    await writeFile(file, '')
    const result = await check(initial.scope)
    assert.equal(result.claude?.acp, flag === 'old' ? 'unsupported' : 'blocked')
    assert.ok(result.servers.every(item => item.authorization !== 'automatic'))
    if (flag !== 'old') {
      const health = await api<EngineHealth>('/engines/claude-default/health?projectId=' + projectId)
      assert.equal(health.directoryTrust?.state, flag === 'untrusted' ? 'required' : 'unknown')
      assert.equal(!!health.directoryTrust?.approvalPending, flag === 'pending')
      assert.equal(health.sessionReady, undefined)
    }
    assert.equal(existsSync(opened), false)
    await unlink(file)
  }
  const result = await check(initial.scope)
  assert.equal(result.claude?.acp, 'checked')
  assert.equal(result.trust?.state, 'unknown')
  assert.equal(result.servers[0].status, 'ready')
  assert.equal(result.servers[0].acpStatus, 'error')
  assert.equal(result.servers[1].acpStatus, 'absent')
  assert.ok(result.servers[2].acpOnly)
  assert.equal(result.servers[2].tools, 2)
  assert.doesNotMatch(JSON.stringify(await api(path)), /secret-fixture/)
})

test('Claude MCP authorization opens the engine auth URL via a temporary ACP session and rechecks the result', async t => {
  const h = await harness()
  const opened = join(h.dir, 'opened-urls.txt')
  const app = await serve(h.dir, {
    CLAUDE_CODE_EXECUTABLE: h.wrappers.claude, FRONT_DAY_FIXTURE_CLAUDE_MCP: '1', OCTODAY_TEST_OPEN_FILE: opened,
  }, new URL('./fixtures/open-url.ts', import.meta.url))
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: h.wrappers.claude, model: '', mode: 'agent' })
  const { id: projectId } = await api<Project>('/config/projects', 'POST', { name: 'demo', directory: h.project })
  const path = '/engines/claude-default/mcp'
  const initial = await api<McpSnapshot>(path, 'POST', { projectId })
  const calendar = initial.servers.find(item => item.id === 'calendar')!
  assert.equal(calendar.status, 'requires_authentication')
  assert.equal(calendar.authorization, 'automatic')
  assert.equal(initial.servers.find(item => item.id === 'design')?.authorization, undefined)
  const next = await api<McpSnapshot>(path, 'POST', { projectId, login: {
    server: 'calendar', directory: initial.directory, scope: initial.scope,
  } })
  assert.equal(next.servers.find(item => item.id === 'calendar')?.status, 'ready')
  assert.equal(next.servers.find(item => item.id === 'calendar')?.authorization, undefined)
  assert.equal(existsSync(join(h.project, 'claude-mcp-authorized.flag')), true)
  assert.match(readFileSync(opened, 'utf8'), /^https:\/\/example\.invalid\/oauth\?secret-fixture$/m)
  assert.doesNotMatch(JSON.stringify(next), /secret-fixture/)
  assert.doesNotMatch(JSON.stringify(await api(path)), /secret-fixture/)
})

test('Claude MCP authorization rejects unsafe addresses and creates no authorization on version mismatch', async t => {
  const h = await harness()
  const opened = join(h.dir, 'opened-urls.txt')
  const app = await serve(h.dir, {
    CLAUDE_CODE_EXECUTABLE: h.wrappers.claude, FRONT_DAY_FIXTURE_CLAUDE_MCP: '1', OCTODAY_TEST_OPEN_FILE: opened,
  }, new URL('./fixtures/open-url.ts', import.meta.url))
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/claude-default', 'PUT', { name: 'Claude Code', provider: 'claude', executable: h.wrappers.claude, model: '', mode: 'agent' })
  const { id: projectId } = await api<Project>('/config/projects', 'POST', { name: 'demo', directory: h.project })
  const path = '/engines/claude-default/mcp'
  await writeFile(join(h.project, 'claude-mcp-bad-url.flag'), '')
  const initial = await api<McpSnapshot>(path, 'POST', { projectId })
  const login = { server: 'calendar', directory: initial.directory, scope: initial.scope }
  await assert.rejects(api(path, 'POST', { projectId, login }), error =>
    /502/.test(String(error)) && String(error).includes('claude_mcp_login_url') && !String(error).includes('secret-fixture'))
  assert.equal(existsSync(opened), false)
  await unlink(join(h.project, 'claude-mcp-bad-url.flag'))
  await writeFile(join(h.project, 'old.flag'), '')
  const outdated = await api<McpSnapshot>(path, 'POST', { projectId })
  await assert.rejects(api(path, 'POST', { projectId, login: {
    server: 'calendar', directory: outdated.directory, scope: outdated.scope,
  } }), error => /409/.test(String(error)) && String(error).includes('claude_mcp_login_unsupported'))
  assert.equal(existsSync(opened), false)
  assert.equal(existsSync(join(h.project, 'claude-mcp-authorized.flag')), false)
})

test('Claude MCP authorization timeout, version mismatch, and cancellation', async t => {
  const context = (signal: AbortSignal) => ({
    engine: { provider: 'claude', mode: 'agent' } as Engine,
    program: 'fixture', directory: process.cwd(), excludeEnv: [], signal,
  })
  const rpc = (version: string, onPrompt?: () => void) => ({
    done: new Promise(() => {}),
    call: async (method: string) => {
      if (method === 'initialize') return { protocolVersion: 1, agentInfo: { name: '@agentclientprotocol/claude-agent-acp', version } }
      if (method === 'session/new') return { sessionId: 'probe-session' }
      if (method === 'session/prompt') { onPrompt?.(); return { stopReason: 'end_turn' } }
      return {}
    },
    notify() {}, reply() {}, unsupported() {}, close: async () => ({}),
  }) as unknown as EngineRpc
  let current = rpc('0.118.1')
  t.mock.method(acpTransport, 'connect', () => current)
  const adapter = createClaudeAdapter(async () => {}, 30)
  const controller = new AbortController()
  await assert.rejects(adapter.authorize!(context(controller.signal), 'calendar'), error =>
    error instanceof HttpError && error.errorCode === 'claude_mcp_login_timeout')
  current = rpc('0.90.0')
  await assert.rejects(adapter.authorize!(context(new AbortController().signal), 'calendar'), error =>
    error instanceof HttpError && error.errorCode === 'claude_mcp_login_unsupported')
  const abort = new AbortController()
  current = rpc('0.118.1', () => abort.abort())
  await assert.rejects(adapter.authorize!(context(abort.signal), 'calendar'), /aborted/)
})
