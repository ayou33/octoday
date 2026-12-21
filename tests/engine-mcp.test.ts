import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configSchemas } from '../shared/schemas.ts'
import { engineManagement, engineProviders } from '../shared/engines.ts'
import { checkMcp, mcpAdapter, mcpOverview } from '../server/executors/local/engine-mcp.ts'
import { cursorAdapter } from '../server/executors/local/cursor-mcp.ts'
import { DirectoryTrustRequired, trustArguments } from '../server/executors/local/directory-trust.ts'

const directory = process.cwd()
const project = { id: 'p', ...configSchemas.projects.parse({ name: 'demo', directory }) }
const engine = { id: 'e', ...configSchemas.engines.parse({
  provider: 'cursor', name: 'demo', executable: process.execPath, model: '', mode: 'agent',
}) }
const signal = new AbortController().signal

test('未接入的引擎没有管理入口，也不能使用其他引擎的信任请求或启动参数', () => {
  const request = new DirectoryTrustRequired('cursor', directory, 'required')
  assert.ok(request.matches('cursor', directory))
  assert.ok(!new DirectoryTrustRequired('cursor', '.', 'required').matches('cursor', directory))
  assert.deepEqual(trustArguments('cursor', directory, directory), ['--trust'])
  assert.deepEqual(trustArguments('cursor', directory, directory + '-other'), [])
  for (const provider of engineProviders.filter(item => item !== 'cursor')) {
    if (provider === 'codex' || provider === 'claude') assert.equal(engineManagement(provider).list, 'automatic')
    else {
      assert.equal(engineManagement(provider).list, 'unsupported')
      assert.throws(() => mcpAdapter({ ...engine, provider }))
    }
    assert.ok(!request.matches(provider, directory))
    assert.deepEqual(trustArguments(provider, directory, directory), [])
  }
})

test('配置、数据目录、CLI 和身份环境隔离，旧检查不覆盖新结果', async t => {
  const store = {}
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  t.mock.method(cursorAdapter, 'list', async () => {
    const first = calls++ === 0
    if (first) {
      started.resolve()
      await release.promise
    }
    return { directory, servers: [{ id: 'same', status: first ? 'error' : 'ready' }] }
  })
  const check = () => checkMcp(store, engine, project, directory, [], signal)
  const old = check()
  await started.promise
  const latest = await check()
  release.resolve()
  await old
  assert.deepEqual(await mcpOverview(store, engine, [project], []), [latest])
  assert.deepEqual(await mcpOverview({}, engine, [project], []), [])
  assert.deepEqual(await mcpOverview(store, { ...engine, id: 'other' }, [project], []), [])
  assert.deepEqual(await mcpOverview(store, { ...engine, executable: directory }, [project], []), [])
  const previous = process.env.CURSOR_CONFIG_DIR
  t.after(() => {
    if (previous === undefined) delete process.env.CURSOR_CONFIG_DIR
    else process.env.CURSOR_CONFIG_DIR = previous
  })
  await check()
  process.env.CURSOR_CONFIG_DIR = 'private-profile-fixture'
  assert.deepEqual(await mcpOverview(store, engine, [project], []), [])
  assert.ok(!JSON.stringify(await check()).includes('private-profile-fixture'))
  await assert.rejects(checkMcp(store, engine, project, directory, [], signal, {
    directory, server: 'same', scope: latest.scope,
  }))
})
