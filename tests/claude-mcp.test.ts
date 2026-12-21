import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, EngineHealth } from '../shared/contracts.ts'
import type { McpSnapshot } from '../shared/engine-mcp.ts'
import { parseClaudeAcp, parseClaudeList } from '../server/executors/local/claude-mcp.ts'
import { harness, serve } from './support.ts'

test('Claude CLI 目录信任、项目加载批准与认证独立，未知输出不作空列表', () => {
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

test('Claude CLI 缺失时项目检查保留协议诊断，跳过建会话', async t => {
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

test('Claude 默认不启动 ACP，阻止待批准、未信任或旧版会话，显式核对保留两侧差异', async t => {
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
  await assert.rejects(api(path, 'POST', { projectId, login: { directory: h.project, server: 'calendar' } }), /409/)
  for (const flag of ['pending', 'untrusted', 'partial', 'old']) {
    const file = join(h.project, flag + '.flag')
    await writeFile(file, '')
    const result = await check(initial.scope)
    assert.equal(result.claude?.acp, flag === 'old' ? 'unsupported' : 'blocked')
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
