import assert from 'node:assert/strict'
import { createServer as createNetServer, type Server } from 'node:net'
import { test } from 'node:test'
import { CollaborationOwner } from '../../server/collaboration/owner.ts'
import { scrubCollaborationCredentials } from '../../server/collaboration/integrity.ts'
import { getMeta, setMeta } from '../../server/collaboration/schema.ts'
import { createGuest, httpsRequest, setupCollaboration } from './helpers.ts'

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

async function occupy(port: number): Promise<Server> {
  const server = createNetServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return server
}

const closeNet = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()))

test('Auto-start after collaboration restart: disabled by default; checking it restores listener and opened iterations after restart', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const prefs = env.preferences
  let owner = new CollaborationOwner(env.store)
  const dispose = () => owner.dispose()
  t.after(dispose)
  t.after(() => env.cleanup())

  await owner.restoreAutoStart()
  assert.equal(owner.status().autoStart, false)
  assert.equal(owner.status().url, undefined)

  const guest = createGuest(owner.service, env.iterationId)
  // Auto-start can be checked before manually starting; it saves the current form configuration.
  await owner.action('autoStart', { enabled: true, host: '127.0.0.1', port, dns: '' }, prefs)
  assert.equal(owner.status().autoStart, true)
  assert.equal(owner.status().url, undefined)
  assert.deepEqual(owner.status().lastConfig, { host: '127.0.0.1', port, dns: '' })

  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  const status = owner.status()
  assert.ok(status.url?.endsWith(`:${port}`))
  assert.equal(status.autoStartError, '')
  assert.equal(status.iterations.find(i => i.id === env.iterationId)?.open, true)
  assert.ok(owner.service.authorizedIterations(guest.sessionToken).some(i => i.id === env.iterationId))

  const page = await httpsRequest({
    port, path: '/check', hostHeader: `127.0.0.1:${port}`, ca: status.tls!.certificate,
  })
  assert.equal(page.status, 200)
})

test('Auto-start after collaboration restart: manual stop keeps the checkbox; unchecking and manual-start configuration persist correctly', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const prefs = env.preferences
  let owner = new CollaborationOwner(env.store)
  t.after(() => owner.dispose())
  t.after(() => env.cleanup())

  // Manual start records lastConfig, but restart does not auto-listen unless auto-start is checked.
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, prefs)
  assert.deepEqual(owner.status().lastConfig, { host: '127.0.0.1', port, dns: '' })
  assert.equal(owner.status().autoStart, false)

  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)

  // After enabling auto-start, manually stopping the current listener does not prevent automatic recovery on the next restart.
  await owner.action('autoStart', { enabled: true, host: '127.0.0.1', port, dns: '' }, prefs)
  await owner.action('stop', {}, prefs)
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().autoStart, true)

  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.ok(owner.status().url?.endsWith(`:${port}`))

  // Restart stays stopped after unchecking auto-start.
  await owner.action('autoStart', { enabled: false }, prefs)
  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().autoStart, false)

  // Non-loopback hosts are rejected for auto-start configuration.
  await assert.rejects(owner.action('autoStart', { enabled: true, host: '10.255.255.1', port, dns: '' }, prefs))
  assert.equal(owner.status().autoStart, false)
})

test('Auto-start after collaboration restart: a busy port does not block the workbench; after release, manual start succeeds and clears the error', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const blocker = await occupy(port)
  const prefs = env.preferences
  let owner = new CollaborationOwner(env.store)
  t.after(() => owner.dispose())
  t.after(() => closeNet(blocker))
  t.after(() => env.cleanup())

  await owner.action('autoStart', { enabled: true, host: '127.0.0.1', port, dns: '' }, prefs)
  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().autoStart, true)
  assert.ok(owner.status().autoStartError)
  assert.ok(env.store.listConfig('projects').length > 0)

  await closeNet(blocker)
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, prefs)
  assert.ok(owner.status().url?.endsWith(`:${port}`))
  assert.equal(owner.status().autoStartError, '')
})

test('Auto-start after collaboration restart: migration lock and credential cleanup block auto-listening', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const prefs = env.preferences
  let owner = new CollaborationOwner(env.store)
  t.after(() => owner.dispose())
  t.after(() => env.cleanup())

  await owner.action('autoStart', { enabled: true, host: '127.0.0.1', port, dns: '' }, prefs)
  await owner.dispose()
  owner = new CollaborationOwner(env.store)

  setMeta(env.store.db, 'migration.protected', joinTarget())
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)
  env.store.db.prepare("DELETE FROM collab_meta WHERE key = 'migration.protected'").run()

  scrubCollaborationCredentials(env.store.db)
  assert.equal(getMeta(env.store.db, 'service.autoStart'), undefined)
  assert.equal(getMeta(env.store.db, 'service.lastConfig'), undefined)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().autoStart, false)

  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)
})

function joinTarget() {
  return process.platform === 'win32' ? 'C:\\octoday-target' : '/tmp/octoday-target'
}
