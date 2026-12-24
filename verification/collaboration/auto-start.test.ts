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

test('协作重启后自动开启：默认关闭，勾选后重启恢复监听和已开放迭代', async t => {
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
  // 未手动启动也可先勾选自动开启，保存当前表单配置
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

test('协作重启后自动开启：手动停止不清除勾选，取消勾选或手动启动配置持久化正确', async t => {
  const env = setupCollaboration()
  const port = await freePort()
  const prefs = env.preferences
  let owner = new CollaborationOwner(env.store)
  t.after(() => owner.dispose())
  t.after(() => env.cleanup())

  // 手动启动会记录 lastConfig，但未勾选自动开启时重启不自动监听
  await owner.action('start', { host: '127.0.0.1', port, dns: '' }, prefs)
  assert.deepEqual(owner.status().lastConfig, { host: '127.0.0.1', port, dns: '' })
  assert.equal(owner.status().autoStart, false)

  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)

  // 开启自动开启后，手动停止当前监听不影响下次重启自动恢复
  await owner.action('autoStart', { enabled: true, host: '127.0.0.1', port, dns: '' }, prefs)
  await owner.action('stop', {}, prefs)
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().autoStart, true)

  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.ok(owner.status().url?.endsWith(`:${port}`))

  // 取消勾选后重启保持关闭
  await owner.action('autoStart', { enabled: false }, prefs)
  await owner.dispose()
  owner = new CollaborationOwner(env.store)
  await owner.restoreAutoStart()
  assert.equal(owner.status().url, undefined)
  assert.equal(owner.status().autoStart, false)

  // 非本机地址不能用于自动开启配置
  await assert.rejects(owner.action('autoStart', { enabled: true, host: '10.255.255.1', port, dns: '' }, prefs))
  assert.equal(owner.status().autoStart, false)
})

test('协作重启后自动开启：端口占用不阻塞工作台，释放后手动开启并清除错误', async t => {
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

test('协作重启后自动开启：迁移锁定和凭据清理阻止自动监听', async t => {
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
