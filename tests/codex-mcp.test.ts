import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { codexInventory, createCodexAdapter, readCodexConfig } from '../server/executors/local/codex-mcp.ts'
import { codexTransport } from '../server/executors/local/transports/codex.ts'
import { RpcError, type EngineRpc, type Receiver } from '../server/rpc.ts'
import type { Engine, Project, EngineHealth } from '../shared/contracts.ts'
import type { McpSnapshot } from '../shared/engine-mcp.ts'
import { harness, serve } from './support.ts'

const directory = process.cwd()
const signal = new AbortController().signal
const service = { name: 'design', authStatus: 'notLoggedIn', runtimeStatus: 'authenticationRequired',
  httpUrl: 'https://example.invalid/?secret-fixture', tools: {} }
const rpcWith = (call: EngineRpc['call']) => ({ call } as EngineRpc)

test('Codex project sessions may skip project config even when they can be established, keeping global tools and isolating auth errors', async t => {
  const h = await harness()
  const app = await serve(h.dir, { CODEX_HOME: h.dir, FRONT_DAY_FIXTURE_CODEX_PROFILE: h.dir, FRONT_DAY_FIXTURE_PROBE_ONLY: '1' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/codex-default', 'PUT', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: 'test', directory: h.project })
  const path = '/engines/codex-default/mcp'
  const projectId = project.id
  const check = (login?: object) => api<McpSnapshot>(path, 'POST', { projectId, login, checkTrust: true })
  const current = await check()
  assert.equal(current.inventory, 'thread')
  assert.equal(current.trust?.projectConfig, 'loaded')
  assert.equal(current.servers[0].authorization, 'automatic')
  const login = { directory: current.directory, server: 'design' }
  await assert.rejects(check(login), /409/)
  const unsupported = await check({ ...login, scope: current.scope })
  assert.equal(unsupported.loginIssue, 'unsupported')
  assert.equal(unsupported.servers[0].authorization, 'manual')
  await writeFile(join(h.project, 'codex-skipped.flag'), '')
  const health = await api<EngineHealth>('/engines/codex-default/health?projectId=' + projectId)
  assert.equal(health.sessionReady, true)
  assert.equal(health.directoryTrust?.state, 'required')
  assert.equal(health.directoryTrust?.projectConfig, 'skipped')
  const skipped = await check()
  assert.equal(skipped.incomplete, true)
  assert.equal(skipped.trust?.state, 'required')
  assert.deepEqual(skipped.servers, [{ id: 'repo', auth: 'none', status: 'ready', tools: 1 }])
  assert.doesNotMatch(JSON.stringify([skipped, current, await api(path)]), /secret-fixture|authorizationUrl|httpUrl/)
})

test('Codex recognizes directory trust and incomplete project config from real project-level prompts', async () => {
  const folder = join(directory, '.codex')
  const layer = (projects: object, disabledReason?: string) => rpcWith(async () => ({
    config: { projects },
    layers: [{ name: { type: 'project', dotCodexFolder: folder }, ...(disabledReason === undefined && { config: { mcp_servers: { local: {} } } }), disabledReason }],
  }))
  const untrusted = await readCodexConfig(layer({}, 'To load project-local config, hooks, and exec policies, add '
    + directory + ' as a trusted project in C:\\Users\\demo\\.codex\\config.toml.'), directory)
  assert.equal(untrusted.trust.state, 'required')
  assert.equal(untrusted.trust.evidence, 'configuration')
  assert.equal(untrusted.trust.projectConfig, 'skipped')
  assert.deepEqual([...untrusted.local], [])
  const mismatched = await readCodexConfig(layer({ [directory.replaceAll('\\', '/')]: { trust_level: 'trusted' } },
    'To load project-local config, hooks, and exec policies, add ' + directory + ' as a trusted project.'), directory)
  assert.equal(mismatched.trust.state, 'required')
  assert.equal(mismatched.trust.projectConfig, 'skipped')
  const loaded = await readCodexConfig(layer({ [directory]: { trust_level: 'trusted' } }), directory)
  assert.equal(loaded.trust.state, 'trusted')
  assert.equal(loaded.trust.projectConfig, 'loaded')
  assert.deepEqual([...loaded.local], ['local'])
})

test('Codex distinguishes credentials from actual tools page by page; interrupted pagination and old protocols are not inferred as unconfigured', async () => {
  const config = await readCodexConfig(rpcWith(async () => ({})), directory)
  assert.equal(config.trust.state, 'unknown')
  const inventory = (call: EngineRpc['call']) => codexInventory(rpcWith(call), directory, 'thread', config, signal)
  const result = await inventory(async (_, params) => params?.cursor
    ? { data: [{ name: 'empty', authStatus: 'oAuth', tools: {} },
      { name: 'broken', authStatus: 'bearerToken', toolsError: 'secret-fixture', tools: { a: {} } }] }
    : { data: [service], nextCursor: 'page2' })
  assert.deepEqual(result.servers.map(s => [s.status, s.auth]), [
    ['requires_authentication', 'required'], ['unknown', 'signed_in'], ['error', 'signed_in'],
  ])
  assert.doesNotMatch(JSON.stringify(result), /secret-fixture/)
  const partial = await inventory(async (_, params) => {
    if (params?.cursor) throw new Error('unavailable')
    return { data: [service], nextCursor: 'next' }
  })
  assert.equal(partial.incomplete, true)
  assert.equal(partial.servers[0].authorization, 'manual')
  const global = await inventory(async (_, params) => {
    if (params?.threadId) throw new RpcError('old', -32602)
    return { data: [service] }
  })
  assert.equal(global.inventory, 'global')
  assert.equal(global.servers[0].authorization, 'manual')
  assert.equal((await inventory(async () => { throw new RpcError('old', -32601) })).inventory, 'unsupported')
})

for (const mode of ['ready', 'empty', 'failed', 'timeout', 'abort', 'reload', 'unsafe']) {
  test('Codex OAuth same-connection matching, reload, and recheck · ' + mode, async t => {
    let receive: Receiver
    let connections = 0
    let reloads = 0
    let threads = 0
    const controller = new AbortController()
    const context = { engine: { provider: 'codex', mode: 'agent' } as Engine, program: 'fixture',
      directory, excludeEnv: [], signal: controller.signal }
    const rpc = rpcWith(async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 't' + ++threads } }
      if (method === 'mcpServerStatus/list') return { data: [!reloads ? service : {
        name: 'design', authStatus: 'oAuth', runtimeStatus: 'connected', tools: mode === 'empty' ? {} : { read: {} },
      }] }
      if (method === 'mcpServer/oauth/login') {
        assert.equal(params?.threadId, 't1')
        const emit = (name: string, loginId: string, success: boolean) =>
          receive('mcpServer/oauthLogin/completed', { name, loginId, success, threadId: 't1' })
        emit('other', 'ok', false)
        emit('design', 'wrong', false)
        if (mode !== 'timeout') emit('design', 'ok', mode !== 'failed')
        return { authorizationUrl: mode === 'unsafe' ? 'file:///sensitive' : 'https://example.invalid/secret-fixture', loginId: 'ok' }
      }
      if (method === 'config/mcpServer/reload') {
        reloads++
        if (mode === 'reload') throw new RpcError('old', -32601)
      }
      return {}
    })
    Object.assign(rpc, { notify() {}, done: new Promise(() => {}), close: async () => ({}) })
    t.mock.method(codexTransport, 'connect', (_launch: unknown, _args: unknown, handler: Receiver) => {
      connections++
      receive = handler
      return rpc
    })
    let opens = 0
    const adapter = createCodexAdapter(async () => { opens++; if (mode === 'abort') controller.abort() }, 30)
    const keepAlive = setTimeout(() => {}, 1000)
    t.after(async () => { clearTimeout(keepAlive); await adapter.close?.() })
    await adapter.list(context)
    await adapter.authorize!(context, 'design')
    assert.equal(opens, mode === 'unsafe' ? 0 : 1)
    if (mode === 'abort') { assert.ok(controller.signal.aborted); return }
    await adapter.reload!(context)
    const report = await adapter.list(context)
    assert.equal(connections, 1)
    assert.equal(reloads, ['ready', 'empty', 'reload'].includes(mode) ? 1 : 0)
    assert.equal(threads, 1 + reloads)
    assert.equal(report.loginIssue, mode === 'unsafe' ? 'failed' : ['ready', 'empty'].includes(mode) ? undefined : mode)
    assert.equal(report.servers[0].status, mode === 'empty' ? 'unknown' : reloads ? 'ready' : 'requires_authentication')
    assert.doesNotMatch(JSON.stringify(report), /secret-fixture/)
  })
}
