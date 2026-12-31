import assert from 'node:assert/strict'
import { renameSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createBackup } from '../../server/storage/backup.ts'
import { Store } from '../../server/storage/index.ts'
import { savePreferences } from '../../server/preferences.ts'
import { harness, serve } from '../../tests/support.ts'
import { collaborationDefaults } from './collaboration.ts'
import { CollaborationService } from './service.ts'
import { startCollaborationListener } from './listener.ts'
import { createLocalCa, issueServiceCertificate, loadOrCreateServiceTls } from './tls.ts'
import {
  assertCollaborationDirectoryUsable, isDirectoryProtected, migrateDataDirectory, recoverDataDirectoryMigration,
  restoreBackupWithCollaborationScrub, verifyCollaborationIntegrity,
} from './migration.ts'
import { createGuest, httpsRequest, setupCollaboration, solidPng } from './helpers.ts'

async function seedRequest(env: ReturnType<typeof setupCollaboration>, token: string, iterationId: string, title = '待处理请求') {
  const png = await solidPng()
  const upload = await env.service.uploadAttachment(token, iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  return env.service.submitRequest(token, iterationId, {
    type: 'requirement', title, description: '迁移与还原后应完整保留', expectedResult: '数据一致', links: ['https://design.example/a'],
    attachmentIds: [upload.id],
  })
}

test('LAN listener and workbench isolation: reject workbench API/MCP/SSE/source, local entry keeps existing restrictions', async t => {
  const env = setupCollaboration()
  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: 'octoday.local', dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  const listener = await startCollaborationListener({
    service: env.service, certPem: leaf.certPem, keyPem: leaf.keyPem, host: '127.0.0.1', port: 0,
    publicHosts: ['octoday.local', '127.0.0.1'], rateLimit: { sessionPerMinute: 1000, ipPerMinute: 1000 },
  })
  t.after(async () => { await listener.close(); env.cleanup() })
  const request = (path: string) => httpsRequest({
    port: listener.port, path, hostHeader: `127.0.0.1:${listener.port}`, ca: ca.certPem,
  })
  for (const path of [
    '/api/preferences', '/api/runs', '/api/storage', '/mcp/workspace', '/mcp/test-key', '/events', '/api/runs/x/events',
    '/src/App.tsx', '/assets/index.js', '/collab-assets/guest.js.map', '/collab-assets/..%2F..%2Fapi%2Fpreferences',
    '/dist/index.html', '/.env',
  ]) {
    const response = await request(path)
    assert.equal(response.status, 404, `${path} -> ${response.status}`)
    assert.equal(response.json<{ error: string }>().error, 'not_found')
  }
  const asset = await request('/collab-assets/guest.js')
  assert.equal(asset.status, 200)
  assert.match(asset.headers['content-type'] as string, /javascript/)
  assert.doesNotMatch(asset.text, /workbench|local_only|\/api\/preferences|src\/App/)
  assert.match(asset.text, /collab-api/)
  const page = await request('/')
  assert.equal(page.status, 200)
  assert.doesNotMatch(page.text, /\/assets\//)

  // Existing workbench server remains loopback-hosted and rejects non-loopback Host headers.
  const h = await harness()
  const workbench = await serve(h.dir)
  t.after(async () => { await workbench.stop(); await h.cleanup() })
  const prefs = await workbench.managerFetch(`${workbench.baseUrl}/api/preferences`)
  assert.equal(prefs.status, 200)
  const port = new URL(workbench.baseUrl).port
  const hostStatus = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/api/preferences', headers: { Host: `192.168.1.88:${port}` } }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(hostStatus.status, 403)
  assert.match(hostStatus.body, /local_only/)
})

test('Directory migration: migrates business data completely, invalidates old credentials, protects the old directory, and does not copy private keys', async t => {
  const env = setupCollaboration()
  let migratedTarget: Store | undefined
  t.after(() => { try { migratedTarget?.close() } catch {} env.cleanup() })
  const guest = createGuest(env.service, env.iterationId, { name: '设计师', ip: '10.0.0.20' })
  const pendingRequest = await seedRequest(env, guest.sessionToken, env.iterationId)
  const pendingInvite = env.service.createInvitation({ iterationId: env.iterationId })
  const pendingRecovery = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guest.guest.id })
  const tls = loadOrCreateServiceTls({ dataDirectory: env.store.dataDirectory, dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  assert.ok(tls.certPem)
  const targetDir = join(env.dir, 'target')
  mkdirSync(targetDir, { recursive: true })
  const preferencesFile = join(env.dir, 'preferences.json')
  savePreferences(preferencesFile, env.preferences)
  const migrated = migrateDataDirectory({
    sourceStore: env.store, targetDirectory: targetDir, preferencesFile, preferences: env.preferences, now: env.clock.value + 1000,
  })
  migratedTarget = migrated.targetStore
  assert.equal(isDirectoryProtected(env.store.dataDirectory), true)
  assert.equal(isDirectoryProtected(targetDir), false)
  assert.throws(() => assertCollaborationDirectoryUsable(env.store.dataDirectory), /protected/i)
  assert.equal(existsSync(join(targetDir, 'collaboration', 'tls')), false)
  assert.equal(existsSync(join(targetDir, 'collaboration', 'tls', 'ca.key')), false)
  assert.equal(existsSync(join(env.store.dataDirectory, 'collaboration', 'tls', 'ca.key')), true)

  const targetService = new CollaborationService(migrated.targetStore, { now: () => env.clock.value })
  assert.equal(targetService.authenticate(guest.sessionToken), undefined)
  // Product collaboration errors use Chinese messages.
  assert.throws(() => targetService.previewInvitation(pendingInvite.token), /不可访问/)
  assert.throws(() => targetService.previewInvitation(pendingRecovery.token), /不可访问/)
  const guests = targetService.listGuests()
  assert.equal(guests.length, 1)
  assert.equal(guests[0]!.id, guest.guest.id)
  assert.equal(guests[0]!.iterations.includes(env.iterationId), true)
  assert.equal(guests[0]!.requestCount, 1)
  const revocations = targetService.db.prepare('SELECT COUNT(*) AS count FROM collab_invites WHERE revoked_at IS NOT NULL').get() as { count: number }
  assert.ok(Number(revocations.count) >= 2)
  // Old guest reconnects only through a new recovery invite; original request and attachment survive.
  const newRecovery = targetService.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guest.guest.id })
  const recovered = targetService.redeemInvitation(newRecovery.token, { ip: '10.0.0.21' })
  assert.equal(recovered.guest.id, guest.guest.id)
  const restoredRequests = targetService.listOwnRequests(recovered.sessionToken, env.iterationId)
  assert.deepEqual(restoredRequests.map(item => item.id), [pendingRequest.id])
  const attachmentId = restoredRequests[0]!.attachmentIds[0]!
  const attachment = targetService.getAttachment(recovered.sessionToken, attachmentId)
  assert.equal(attachment.mimeType, 'image/png')
  assert.ok(attachment.data.length > 0)
  // New writes land only in the target database.
  targetService.submitRequest(recovered.sessionToken, env.iterationId, { type: 'defect', title: '迁移后新增', description: '只写入目标库' })
  const targetCount = Number((migrated.targetStore.db.prepare('SELECT COUNT(*) AS count FROM collab_requests').get() as { count: number }).count)
  const oldDb = new DatabaseSync(join(env.store.dataDirectory, 'workbench.sqlite'), { readOnly: true })
  try {
    const oldCount = Number((oldDb.prepare('SELECT COUNT(*) AS count FROM collab_requests').get() as { count: number }).count)
    assert.equal(targetCount, 2)
    assert.equal(oldCount, 1)
  } finally { oldDb.close() }
})

test('Directory migration failure and recovery: validation failure keeps the old workbench; after old-db protection, preference failure can complete idempotently; ambiguous state blocks both ends', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '迁移恢复' })
  const pending = await seedRequest(env, guest.sessionToken, env.iterationId)
  const preferencesFile = join(env.dir, 'preferences.json')
  savePreferences(preferencesFile, env.preferences)

  // 1. Failure before source protection (target corruption detected by integrity validation).
  const failedTarget = join(env.dir, 'failed-target')
  mkdirSync(failedTarget, { recursive: true })
  assert.throws(() => migrateDataDirectory({
    sourceStore: env.store, targetDirectory: failedTarget, preferencesFile, preferences: env.preferences, now: env.clock.value,
    hooks: {
      afterCopy() {
        const db = new DatabaseSync(join(failedTarget, 'workbench.sqlite'))
        try { db.prepare("UPDATE collab_attachments SET data = X'00' WHERE state = 'committed'").run() } finally { db.close() }
      },
    },
  }), /Target directory validation failed/)
  assert.equal(isDirectoryProtected(env.store.dataDirectory), false)
  assert.equal(existsSync(join(failedTarget, 'workbench.sqlite')), false)
  assert.equal(existsSync(join(failedTarget, 'collaboration-migration.json')), false)
  assert.ok(env.service.authenticate(guest.sessionToken))
  assert.deepEqual(env.service.listOwnRequests(guest.sessionToken, env.iterationId).map(item => item.id), [pending.id])

  // 2. Failure after old directory protection but before preferences commit: recovery completes switch idempotently.
  const recoverTarget = join(env.dir, 'recover-target')
  mkdirSync(recoverTarget, { recursive: true })
  assert.throws(() => migrateDataDirectory({
    sourceStore: env.store, targetDirectory: recoverTarget, preferencesFile, preferences: env.preferences, now: env.clock.value,
    hooks: { beforePreferences() { throw new Error('simulated preferences save failure') } },
  }), /simulated preferences save failure/)
  assert.equal(isDirectoryProtected(env.store.dataDirectory), true)
  assert.equal(existsSync(join(recoverTarget, 'workbench.sqlite')), true)
  const prefsBefore = JSON.parse(readFileText(preferencesFile)) as { dataDirectory: string }
  assert.equal(prefsBefore.dataDirectory, env.store.dataDirectory)
  const recovered = recoverDataDirectoryMigration({ preferencesFile, defaultDataDirectory: env.store.dataDirectory })
  assert.equal(recovered.status, 'completed')
  assert.equal(recovered.dataDirectory, recoverTarget)
  const prefsAfter = JSON.parse(readFileText(preferencesFile)) as { dataDirectory: string }
  assert.equal(prefsAfter.dataDirectory, recoverTarget)
  assert.equal(recoverDataDirectoryMigration({ preferencesFile, defaultDataDirectory: recoverTarget }).status, 'completed')
  const target = new Store(join(recoverTarget, 'workbench.sqlite'))
  try {
    const service = new CollaborationService(target)
    assert.equal(service.authenticate(guest.sessionToken), undefined)
    assert.equal(service.listGuests().length, 1)
    assert.equal(service.listGuests()[0]!.requestCount, 1)
  } finally { target.close() }

  // 3. Failure when preferences were written but completion marker was not: recovery still validates and completes.
  const env2 = setupCollaboration()
  t.after(() => env2.cleanup())
  const guest2 = createGuest(env2.service, env2.iterationId, { name: 'Interrupted' })
  const prefsFile2 = join(env2.dir, 'preferences.json')
  savePreferences(prefsFile2, env2.preferences)
  const target2 = join(env2.dir, 'late-target')
  mkdirSync(target2, { recursive: true })
  assert.throws(() => migrateDataDirectory({
    sourceStore: env2.store, targetDirectory: target2, preferencesFile: prefsFile2, preferences: env2.preferences,
    hooks: { afterPreferences() { throw new Error('simulated interruption after commit') } },
  }), /simulated interruption after commit/)
  const recovered2 = recoverDataDirectoryMigration({ preferencesFile: prefsFile2, defaultDataDirectory: env2.store.dataDirectory })
  assert.equal(recovered2.status, 'completed')
  assert.equal((JSON.parse(readFileText(prefsFile2)) as { dataDirectory: string }).dataDirectory, target2)
  const targetStore2 = new Store(join(target2, 'workbench.sqlite'))
  try {
    const service2 = new CollaborationService(targetStore2)
    assert.equal(service2.authenticate(guest2.sessionToken), undefined)
  } finally { targetStore2.close() }

  // 4. State unclear and target unusable: both ends remain blocked.
  const env3 = setupCollaboration()
  t.after(() => env3.cleanup())
  createGuest(env3.service, env3.iterationId, { name: '阻断' })
  const prefsFile3 = join(env3.dir, 'preferences.json')
  savePreferences(prefsFile3, env3.preferences)
  const target3 = join(env3.dir, 'blocked-target')
  mkdirSync(target3, { recursive: true })
  assert.throws(() => migrateDataDirectory({
    sourceStore: env3.store, targetDirectory: target3, preferencesFile: prefsFile3, preferences: env3.preferences,
    hooks: { beforePreferences() { throw new Error('interrupted') } },
  }), /interrupted/)
  unlinkSync(join(target3, 'workbench.sqlite'))
  const blocked = recoverDataDirectoryMigration({ preferencesFile: prefsFile3, defaultDataDirectory: env3.store.dataDirectory })
  assert.equal(blocked.status, 'blocked')
  assert.equal(isDirectoryProtected(env3.store.dataDirectory), true)
  assert.equal(isDirectoryProtected(target3), true)
})

test('Backup restore: source sessions are not revoked, private keys are not in the backup, restore keeps business data and invalidates old credentials, and corrupted data is rejected', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '备份协作者' })
  const pending = await seedRequest(env, guest.sessionToken, env.iterationId)
  const invite = env.service.createInvitation({ iterationId: env.iterationId })
  const recovery = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guest.guest.id })
  loadOrCreateServiceTls({ dataDirectory: env.store.dataDirectory, dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  const backupParent = mkdtempSync(join(tmpdir(), 'octoday-backup-parent-'))
  t.after(() => rmSync(backupParent, { recursive: true, force: true }))
  const backup = await createBackup(env.store, backupParent, env.preferences)
  // Backup must not revoke live sessions or consume invites.
  assert.ok(env.service.authenticate(guest.sessionToken))
  assert.equal(env.service.previewInvitation(invite.token).kind, 'invite')
  assert.equal(env.service.previewInvitation(recovery.token).kind, 'recovery')
  const backupEntries = readdirSync(backup.directory)
  assert.equal(backupEntries.includes('collaboration'), false)
  assert.equal(backupEntries.some(name => name === 'ca.key' || name === 'service.key' || name === 'ca.crt' || name === 'service.crt'), false)

  const restoreParent = mkdtempSync(join(tmpdir(), 'octoday-restore-parent-'))
  t.after(() => rmSync(restoreParent, { recursive: true, force: true }))
  const restored = await restoreBackupWithCollaborationScrub(backup.directory, restoreParent, env.clock.value + 5000)
  assert.equal(existsSync(join(restored.directory, 'collaboration', 'tls')), false)
  const target = new Store(join(restored.directory, 'workbench.sqlite'))
  try {
    const integrity = verifyCollaborationIntegrity(target.db, env.clock.value + 5000)
    assert.equal(integrity.ok, true)
    const service = new CollaborationService(target, { now: () => env.clock.value + 5000 })
    assert.equal(service.authenticate(guest.sessionToken), undefined)
    assert.throws(() => service.previewInvitation(invite.token), /不可访问/)
    assert.throws(() => service.previewInvitation(recovery.token), /不可访问/)
    assert.equal(service.listGuests().length, 1)
    assert.equal(service.listGuests()[0]!.requestCount, 1)
    const ownerRecovery = service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guest.guest.id })
    const recovered = service.redeemInvitation(ownerRecovery.token)
    const requests = service.listOwnRequests(recovered.sessionToken, env.iterationId)
    assert.deepEqual(requests.map(item => item.id), [pending.id])
    const attachment = service.getAttachment(recovered.sessionToken, pending.attachmentIds[0]!)
    assert.ok(attachment.data.length > 0)
  } finally { target.close() }

  const envBad = setupCollaboration()
  t.after(() => envBad.cleanup())
  const badGuest = createGuest(envBad.service, envBad.iterationId, { name: '损坏备份' })
  await seedRequest(envBad, badGuest.sessionToken, envBad.iterationId)
  envBad.service.db.prepare("UPDATE collab_attachments SET data = X'00' WHERE state = 'committed'").run()
  // Product backup validation reports this failure in Chinese.
  await assert.rejects(() => createBackup(envBad.store, backupParent, envBad.preferences), /校验值不一致/)
})

function readFileText(path: string) {
  return readFileSync(path, 'utf8')
}

test('After migration the old directory is moved away; repeated recovery does not revoke new target sessions', t => {
  const env = setupCollaboration()
  const source = env.store.dataDirectory
  const targetDirectory = join(env.dir,'after')
  const preferencesFile = join(env.dir,'preferences.json')
  mkdirSync(targetDirectory)
  t.after(()=>env.cleanup())
  const migrated = migrateDataDirectory({sourceStore:env.store,targetDirectory,preferencesFile,preferences:env.preferences})
  migrated.targetStore.close()
  env.store.close()
  renameSync(source,join(env.dir,'former'))
  const target = new Store(join(targetDirectory,'workbench.sqlite'))
  try {
    const s = new CollaborationService(target)
    const guest = createGuest(s,env.iterationId)
    const temp = createGuest(s,env.iterationId,{temporary:true})
    for(let i=0;i<2;i++) assert.equal(recoverDataDirectoryMigration({preferencesFile,defaultDataDirectory:targetDirectory}).status,'completed')
    const restarted = new CollaborationService(target)
    assert.ok(restarted.authenticate(guest.sessionToken))
    assert.equal(restarted.authenticate(temp.sessionToken),undefined)
  } finally {target.close()}
})
