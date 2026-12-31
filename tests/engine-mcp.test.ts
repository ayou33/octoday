import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { configSchemas } from '../shared/schemas.ts'
import { engineManagement, engineProviders } from '../shared/engines.ts'
import { HttpError } from '../server/errors.ts'
import { checkMcp, mcpAdapter, mcpOverview } from '../server/executors/local/engine-mcp.ts'
import { cursorAdapter } from '../server/executors/local/cursor-mcp.ts'
import { DirectoryTrustRequired, trustArguments } from '../server/executors/local/directory-trust.ts'

const directory = process.cwd()
const project = { id: 'p', ...configSchemas.projects.parse({ name: 'demo', directory }) }
const engine = { id: 'e', ...configSchemas.engines.parse({
  provider: 'cursor', name: 'demo', executable: process.execPath, model: '', mode: 'agent',
}) }
const signal = new AbortController().signal

test('Unconnected engines have no management entry and cannot use trust requests or launch args of another engine', () => {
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

test('Config, data directory, CLI, and identity environment are isolated; stale checks do not overwrite new results', async t => {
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

test('Identity environment changes invalidate cache; cancelled checks do not write back stale results', async t => {
  const store = {}
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let blocked = false
  t.mock.method(cursorAdapter, 'list', async () => {
    if (blocked) {
      started.resolve()
      await release.promise
      return { directory, servers: [{ id: 'same', status: 'error' }] }
    }
    return { directory, servers: [{ id: 'same', status: 'ready' }] }
  })
  const previous = process.env.OPENAI_API_KEY
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous
  })
  await checkMcp(store, engine, project, directory, [], signal)
  process.env.OPENAI_API_KEY = 'synthetic-openai-identity-fixture'
  assert.deepEqual(await mcpOverview(store, engine, [project], []), [])
  if (previous === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = previous
  const latest = await checkMcp(store, engine, project, directory, [], signal)
  blocked = true
  const controller = new AbortController()
  const cancelled = checkMcp(store, engine, project, directory, [], controller.signal)
  await started.promise
  controller.abort()
  release.resolve()
  await assert.rejects(cancelled, { name: 'AbortError' })
  const overview = await mcpOverview(store, engine, [project], [])
  assert.equal(overview.length, 1)
  assert.equal(overview[0].checkedAt, latest.checkedAt)
  assert.equal(overview[0].servers[0].status, 'ready')
})

test('Home and worktrees do not share snapshots or trust; changing project directory invalidates the old scope', async t => {
  const base = await mkdtemp(join(tmpdir(), 'octoday-engine-mcp-'))
  const main = join(base, 'main')
  const worktree = join(base, 'worktree')
  await mkdir(main)
  await mkdir(worktree)
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }))
  const [realMain, realWorktree] = await Promise.all([realpath(main), realpath(worktree)])
  const store = {}
  t.mock.method(cursorAdapter, 'list', async ({ directory }: { directory: string }) => ({
    directory,
    servers: [{ id: 'same', status: 'ready' }],
    ...(directory === realMain && { trust: { state: 'trusted', checkedAt: 1 } }),
  }))
  const local = { id: 'p', ...configSchemas.projects.parse({ name: 'demo', directory: main }) }
  const mainRow = await checkMcp(store, engine, local, realMain, [], signal)
  assert.equal(mainRow.trust?.state, 'trusted')
  const worktreeRow = await checkMcp(store, engine, local, realWorktree, [], signal)
  assert.equal(worktreeRow.directory, realWorktree)
  assert.equal(worktreeRow.trust, undefined)
  assert.notEqual(worktreeRow.scope, mainRow.scope)
  assert.deepEqual(await mcpOverview(store, engine, [local], []), [])
  const checkedMain = await checkMcp(store, engine, local, realMain, [], signal)
  assert.deepEqual(await mcpOverview(store, engine, [local], []), [checkedMain])
  const relocated = { ...local, directory: worktree }
  assert.deepEqual(await mcpOverview(store, engine, [relocated], []), [])
  const rejected = (login: { server: string; directory: string; scope?: string }) =>
    assert.rejects(checkMcp(store, engine, relocated, realWorktree, [], signal, login),
      error => error instanceof HttpError && error.status === 409)
  await rejected({ server: 'same', directory: mainRow.directory, scope: mainRow.scope })
  await rejected({ server: 'same', directory: realWorktree, scope: mainRow.scope })
  const next = await checkMcp(store, engine, relocated, realWorktree, [], signal)
  assert.deepEqual(await mcpOverview(store, engine, [relocated], []), [next])
  assert.deepEqual(await mcpOverview(store, engine, [local], []), [])
})

test('Engine config changes invalidate cache and old scope', async t => {
  const store = {}
  t.mock.method(cursorAdapter, 'list', async ({ directory }: { directory: string }) => ({
    directory, servers: [{ id: 'same', status: 'ready' }],
  }))
  const checked = await checkMcp(store, engine, project, directory, [], signal)
  const changed = { ...engine, mode: 'ask' as const }
  assert.deepEqual(await mcpOverview(store, changed, [project], []), [])
  await assert.rejects(checkMcp(store, changed, project, directory, [], signal, {
    server: 'same', directory: checked.directory, scope: checked.scope,
  }), error => error instanceof HttpError && error.status === 409)
  const fresh = await checkMcp(store, changed, project, directory, [], signal)
  assert.deepEqual(await mcpOverview(store, changed, [project], []), [fresh])
  assert.deepEqual(await mcpOverview(store, engine, [project], []), [])
})

test('A successful query does not mean authorization succeeded; after authorizing, re-list to confirm state', async t => {
  const base = await mkdtemp(join(tmpdir(), 'octoday-engine-mcp-auth-'))
  const target = join(base, 'project')
  await mkdir(target)
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }))
  const actual = await realpath(target)
  const store = {}
  let ready = false
  let lists = 0
  t.mock.method(cursorAdapter, 'list', async ({ directory }: { directory: string }) => {
    lists++
    return { directory, servers: [{ id: 'same', status: ready ? 'ready' : 'requires_authentication',
      ...(!ready && { authorization: 'automatic' as const }) }] }
  })
  let authorizations = 0
  const originalAuthorize = cursorAdapter.authorize
  t.after(() => { cursorAdapter.authorize = originalAuthorize })
  cursorAdapter.authorize = async () => {
    authorizations++
    if (authorizations === 2) ready = true
  }
  const local = { id: 'p', ...configSchemas.projects.parse({ name: 'demo', directory: target }) }
  const first = await checkMcp(store, engine, local, actual, [], signal)
  assert.equal(first.servers[0].status, 'requires_authentication')
  assert.equal(authorizations, 0)
  const attempts = await checkMcp(store, engine, local, actual, [], signal, {
    server: 'same', directory: actual, scope: first.scope,
  })
  assert.equal(authorizations, 1)
  assert.equal(lists, 3)
  assert.equal(attempts.servers[0].status, 'requires_authentication')
  const signedIn = await checkMcp(store, engine, local, actual, [], signal, {
    server: 'same', directory: actual, scope: attempts.scope,
  })
  assert.equal(authorizations, 2)
  assert.equal(signedIn.servers[0].status, 'ready')
  assert.equal(signedIn.servers[0].authorization, undefined)
  assert.deepEqual(await mcpOverview(store, engine, [local], []), [signedIn])
})

test('Directory trust matching ignores case and symlink representation while rejecting other directories', async t => {
  const base = await mkdtemp(join(tmpdir(), 'octoday-trust-path-'))
  const real = join(base, 'Real Project')
  await mkdir(real)
  const link = join(base, 'linked-project')
  await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }))
  const actual = await realpath(real)
  const linked = new DirectoryTrustRequired('cursor', link, 'required')
  assert.ok(linked.matches('cursor', actual))
  assert.ok(!linked.matches('codex', actual))
  if (process.platform === 'win32') {
    assert.ok(linked.matches('cursor', actual.toUpperCase()))
    assert.deepEqual(trustArguments('cursor', actual.toUpperCase(), actual), ['--trust'])
  }
  assert.deepEqual(trustArguments('cursor', actual, link), ['--trust'])
  assert.deepEqual(trustArguments('cursor', actual, actual + '-other'), [])
  assert.ok(!new DirectoryTrustRequired('cursor', base, 'required').matches('cursor', actual))
  assert.ok(!new DirectoryTrustRequired('cursor', '.', 'required').matches('cursor', actual))
})

test('Linked paths and case-variant directory authorization use the actual directory; the server rejects registered paths', async t => {
  const base = await mkdtemp(join(tmpdir(), 'octoday-engine-mcp-link-'))
  const real = join(base, 'Real Dir')
  await mkdir(real)
  const link = join(base, 'linked-project')
  await symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir')
  const actual = await realpath(real)
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }))
  const store = {}
  let ready = false
  t.mock.method(cursorAdapter, 'list', async ({ directory }: { directory: string }) => ({
    directory, servers: [{ id: 'same', status: ready ? 'ready' : 'requires_authentication',
      ...(!ready && { authorization: 'automatic' as const }) }],
  }))
  const originalAuthorize = cursorAdapter.authorize
  t.after(() => { cursorAdapter.authorize = originalAuthorize })
  let authorizations = 0
  cursorAdapter.authorize = async () => { authorizations++; ready = true }
  const local = { id: 'linked', ...configSchemas.projects.parse({ name: 'demo', directory: link }) }
  const checked = await checkMcp(store, engine, local, actual, [], signal)
  assert.equal(checked.directory, actual)
  assert.notEqual(local.directory, actual)
  assert.ok(checked.scope)
  const rejected = (directory: string, scope: string) =>
    assert.rejects(checkMcp(store, engine, local, actual, [], signal, { server: 'same', directory, scope }),
      error => error instanceof HttpError && error.status === 409)
  await rejected(local.directory, checked.scope)
  assert.equal(authorizations, 0)
  const authorized = await checkMcp(store, engine, local, actual, [], signal, {
    server: 'same', directory: checked.directory, scope: checked.scope,
  })
  assert.equal(authorizations, 1)
  assert.equal(authorized.directory, actual)
  assert.equal(authorized.servers[0].status, 'ready')
  if (process.platform === 'win32') {
    const cased = local.directory.toUpperCase()
    assert.notEqual(cased, actual)
    assert.ok(authorized.scope)
    await rejected(cased, authorized.scope)
  }
})
