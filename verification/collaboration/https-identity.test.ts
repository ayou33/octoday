import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { X509Certificate } from 'node:crypto'
import {
  certificateCovers, certificateFingerprint, createLocalCa, issueServiceCertificate, loadOrCreateServiceTls,
  validateCertificateKeyPair,
} from './tls.ts'
import { startCollaborationListener } from './listener.ts'
import { CollaborationError, CollaborationService } from './service.ts'
import { Store } from '../../server/storage/index.ts'
import { cookieHeader, createGuest, httpsRequest, setupCollaboration, solidPng } from './helpers.ts'
import { collaborationDefaults } from './collaboration.ts'

const csrfName = '__Host-octoday_collab_csrf'
const sessionName = '__Host-octoday_collab_session'

test('Local CA and service certificate support hostname/IP, fingerprint, reissuance, and custom certificate coverage checks', t => {
  const dir = mkdtempSync(join(tmpdir(), 'octoday-tls-verify-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: 'octoday.local', dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1', '::1'] })
  assert.equal(leaf.certificate.verify(ca.certificate.publicKey), true)
  assert.equal(leaf.certificate.checkHost('octoday.local'), 'octoday.local')
  assert.ok(leaf.certificate.checkIP('127.0.0.1'))
  assert.ok(leaf.certificate.checkIP('::1'))
  assert.deepEqual(certificateCovers(leaf.certPem, { dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] }), { ok: true, missing: [] })
  assert.deepEqual(certificateCovers(leaf.certPem, { dnsNames: ['other.local'] }), { ok: false, missing: ['other.local'] })
  assert.equal(certificateFingerprint(leaf.certPem), leaf.fingerprint256)
  assert.match(leaf.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)

  const first = loadOrCreateServiceTls({ dataDirectory: dir, dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  assert.equal(first.createdCa, true)
  assert.equal(first.reissued, true)
  assert.equal(first.coverage.ok, true)
  assert.equal(existsSync(join(dir, 'collaboration', 'tls', 'ca.key')), true)
  assert.equal(existsSync(join(dir, 'collaboration', 'tls', 'service.key')), true)
  const second = loadOrCreateServiceTls({ dataDirectory: dir, dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  assert.equal(second.createdCa, false)
  assert.equal(second.reissued, false)
  assert.equal(second.certPem, first.certPem)
  const changed = loadOrCreateServiceTls({ dataDirectory: dir, dnsNames: ['octoday.local'], ipAddresses: ['192.168.1.20'] })
  assert.equal(changed.createdCa, false)
  assert.equal(changed.reissued, true)
  assert.equal(changed.certPem === first.certPem, false)
  assert.equal(changed.caCertPem, first.caCertPem)
  assert.ok(new X509Certificate(changed.certPem).checkIP('192.168.1.20'))

  const customCa = createLocalCa({ commonName: 'Custom CA' })
  const custom = issueServiceCertificate(customCa, { commonName: 'collab.example', dnsNames: ['collab.example'] })
  const customLoaded = loadOrCreateServiceTls({ dataDirectory: dir, dnsNames: ['collab.example'], ipAddresses: [], custom: { certPem: custom.certPem, keyPem: custom.keyPem } })
  assert.equal(customLoaded.coverage.ok, true)
  assert.equal(customLoaded.fingerprint256, custom.fingerprint256)
  const mismatch = loadOrCreateServiceTls({ dataDirectory: dir, dnsNames: ['collab.example', 'missing.example'], ipAddresses: [], custom: { certPem: custom.certPem, keyPem: custom.keyPem } })
  assert.equal(mismatch.coverage.ok, false)
  assert.deepEqual(mismatch.coverage.missing, ['missing.example'])
  const otherKey = issueServiceCertificate(customCa, { commonName: 'collab.example', dnsNames: ['collab.example'] })
  // Product TLS validation reports this mismatch message in Chinese.
  assert.throws(() => validateCertificateKeyPair(custom.certPem, otherKey.keyPem), /证书与私钥不匹配/)
})

test('HTTPS LAN entry: certificate trust, invitation redemption, temporary/persistent login, screenshot submission, and cross-browser isolation', async t => {
  const env = setupCollaboration({ additionalIteration: { name: '第二迭代' } })
  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: 'octoday.local', dnsNames: ['octoday.local'], ipAddresses: ['127.0.0.1'] })
  const listener = await startCollaborationListener({
    service: env.service, certPem: leaf.certPem, keyPem: leaf.keyPem, host: '127.0.0.1', port: 0,
    publicHosts: ['octoday.local', '127.0.0.1'], rateLimit: { sessionPerMinute: 1000, ipPerMinute: 1000 },
  })
  t.after(async () => { await listener.close(); env.cleanup() })
  const hostHeader = `octoday.local:${listener.port}`
  const call = (options: Omit<Parameters<typeof httpsRequest>[0], 'port' | 'hostHeader' | 'ca'> & { hostHeader?: string; ca?: string }) =>
    httpsRequest({ port: listener.port, hostHeader, servername: 'octoday.local', ca: ca.certPem, ...options })

  // Wrong trust anchor must fail TLS verification.
  const otherCa = createLocalCa({ commonName: 'Other CA' })
  await assert.rejects(() => call({ path: '/', ca: otherCa.certPem }), /self[- ]signed|unable to verify|certificate/i)
  // Hostname mismatch in TLS must fail.
  await assert.rejects(() => call({ path: '/', servername: 'wrong.local', headers: { Host: hostHeader } }), /altname|hostname/i)

  const invitation = env.service.createInvitation({ iterationId: env.iterationId })
  assert.equal(invitation.kind, 'invite')
  assert.ok(invitation.expiresAt > env.clock.value)
  const page = await call({ path: invitation.urlPath })
  assert.equal(page.status, 200)
  assert.match(page.text, /\/collab-assets\/guest\.js/)
  assert.doesNotMatch(page.text, /\/assets\/index-|src\/App|workbench/)
  assert.match(String(page.headers['content-security-policy']), /default-src 'self'/)
  assert.equal(page.headers['x-frame-options'], 'DENY')
  assert.equal(page.headers['referrer-policy'], 'no-referrer')
  const csrfCookie = page.cookies[csrfName]
  assert.ok(csrfCookie)
  const csrfRaw = page.rawCookies.find(cookie => cookie.startsWith(`${csrfName}=`))!
  assert.match(csrfRaw, /Path=\//)
  assert.match(csrfRaw, /Secure/)
  assert.match(csrfRaw, /SameSite=Lax/)
  assert.doesNotMatch(csrfRaw, /HttpOnly/)

  const preview = await call({ path: `/collab-api/invitation/${invitation.token}` })
  assert.equal(preview.status, 200)
  const previewBody = preview.json<{ kind: string; iteration: { id: string; name: string; description: string } }>()
  assert.equal(previewBody.kind, 'invite')
  assert.equal(previewBody.iteration.name, '集卡活动')
  assert.equal(previewBody.iteration.description, '对外说明：奖励展示调整')
  assert.doesNotMatch(preview.text, /内部项目背景|projectDirectory/)
  assert.equal(env.service.previewInvitation(invitation.token).kind, 'invite')

  // CSRF / Origin / Host checks on write.
  const redeemBody = JSON.stringify({ name: '设计师', temporary: false })
  const noCsrf = await call({ path: `/collab-api/invitation/${invitation.token}/redeem`, method: 'POST', body: redeemBody, headers: { 'Content-Type': 'application/json' } })
  assert.equal(noCsrf.status, 403)
  const wrongOrigin = await call({
    path: `/collab-api/invitation/${invitation.token}/redeem`, method: 'POST', body: redeemBody,
    headers: { 'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, Origin: 'https://evil.example', Cookie: `${csrfName}=${csrfCookie}` },
  })
  assert.equal(wrongOrigin.status, 403)
  const wrongHost = await httpsRequest({
    port: listener.port, path: '/collab-api/invitation/anything', hostHeader: 'evil.example:443', servername: 'octoday.local', ca: ca.certPem,
  })
  assert.equal(wrongHost.status, 403)

  const missingName = await call({
    path: `/collab-api/invitation/${invitation.token}/redeem`, method: 'POST', body: JSON.stringify({ temporary: false }),
    headers: { 'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, Cookie: `${csrfName}=${csrfCookie}` },
  })
  assert.equal(missingName.status, 400)
  assert.equal(missingName.json<{ error: string }>().error, 'name_required')
  // Failed attempts must not consume the invite.
  assert.equal(env.service.previewInvitation(invitation.token).kind, 'invite')

  const redeemed = await call({
    path: `/collab-api/invitation/${invitation.token}/redeem`, method: 'POST', body: redeemBody,
    headers: { 'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, Cookie: `${csrfName}=${csrfCookie}` },
  })
  assert.equal(redeemed.status, 200)
  const redeemJson = redeemed.json<{ guest: { id: string; name: string }; iterationId: string; mode: string }>()
  assert.equal(redeemJson.guest.name, '设计师')
  assert.equal(redeemJson.iterationId, env.iterationId)
  assert.equal(redeemJson.mode, 'persistent')
  const sessionToken = redeemed.cookies[sessionName]
  assert.ok(sessionToken)
  const sessionRaw = redeemed.rawCookies.find(cookie => cookie.startsWith(`${sessionName}=`))!
  assert.match(sessionRaw, /HttpOnly/)
  assert.match(sessionRaw, /Secure/)
  assert.match(sessionRaw, /SameSite=Lax/)
  assert.match(sessionRaw, /Path=\//)
  assert.match(sessionRaw, /Max-Age=/)
  const stored = env.service.db.prepare('SELECT token_hash FROM collab_sessions WHERE guest_id = ?').get(redeemJson.guest.id) as { token_hash: string }
  assert.notEqual(stored.token_hash, sessionToken)
  assert.equal(stored.token_hash.length, 64)
  const replay = await call({
    path: `/collab-api/invitation/${invitation.token}/redeem`, method: 'POST', body: redeemBody,
    headers: { 'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, Cookie: `${csrfName}=${csrfCookie}` },
  })
  assert.equal(replay.status, 404)

  const sessionCookie = cookieHeader({ [sessionName]: sessionToken })
  const sessionResponse = await call({ path: '/collab-api/session', headers: { Cookie: sessionCookie, 'X-Forwarded-For': '203.0.113.9' } })
  assert.equal(sessionResponse.status, 200)
  const sessionInfo = sessionResponse.json<{ guest: { id: string; name: string }; iterations: { id: string }[] }>()
  assert.equal(sessionInfo.guest.name, '设计师')
  assert.deepEqual(sessionInfo.iterations.map(item => item.id), [env.iterationId])
  // Session is not bound to IP: changing X-Forwarded-For / source network keeps access.
  const png = await solidPng()
  const created = await call({
    path: `/collab-api/iterations/${env.iterationId}/requests`, method: 'POST',
    body: JSON.stringify({
      clientRequestId: '11111111-1111-4111-8111-111111111111', type: 'requirement', title: '奖励展示调整',
      description: '按新版设计调整奖励展示', expectedResult: '奖励区与设计稿一致', links: ['https://design.example/spec'],
      attachments: [{ mimeType: 'image/png', data: png.toString('base64') }],
    }),
    headers: {
      'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, 'X-Forwarded-For': '198.51.100.7',
      Cookie: cookieHeader({ [csrfName]: csrfCookie, [sessionName]: sessionToken }),
    },
  })
  assert.equal(created.status, 201)
  const request = created.json<{ id: string; status: string; attachmentIds: string[] }>()
  assert.equal(request.status, 'pending')
  assert.equal(request.attachmentIds.length, 1)
  const attachment = await call({ path: `/collab-api/attachments/${request.attachmentIds[0]}`, headers: { Cookie: sessionCookie } })
  assert.equal(attachment.status, 200)
  assert.equal(attachment.headers['content-type'], 'image/png')
  assert.ok(attachment.body.length > 0)
  // Network retry with same clientRequestId creates only one request.
  const retry = await call({
    path: `/collab-api/iterations/${env.iterationId}/requests`, method: 'POST',
    body: JSON.stringify({
      clientRequestId: '11111111-1111-4111-8111-111111111111', type: 'requirement', title: '奖励展示调整',
      description: '按新版设计调整奖励展示', expectedResult: '奖励区与设计稿一致', links: ['https://design.example/spec'],
    }),
    headers: { 'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, Cookie: cookieHeader({ [csrfName]: csrfCookie, [sessionName]: sessionToken }) },
  })
  assert.equal(retry.status, 201)
  assert.equal(retry.json<{ id: string }>().id, request.id)
  const listed = await call({ path: `/collab-api/iterations/${env.iterationId}/requests`, headers: { Cookie: sessionCookie } })
  assert.equal(listed.json<unknown[]>().length, 1)

  // Same IP, another browser: no identity inheritance and uniform 404.
  const anonymousRequest = await call({ path: `/collab-api/requests/${request.id}` })
  assert.equal(anonymousRequest.status, 404)
  assert.deepEqual(anonymousRequest.json(), { error: 'not_found' })
  const anonymousAttachment = await call({ path: `/collab-api/attachments/${request.attachmentIds[0]}` })
  assert.equal(anonymousAttachment.status, 404)
  const secondInvite = env.service.createInvitation({ iterationId: env.iterationId })
  const secondGuest = env.service.redeemInvitation(secondInvite.token, { name: '另一位', ip: '127.0.0.1' })
  const otherCookie = cookieHeader({ [sessionName]: secondGuest.sessionToken })
  const otherList = await call({ path: `/collab-api/iterations/${env.iterationId}/requests`, headers: { Cookie: otherCookie } })
  assert.equal(otherList.status, 200)
  assert.deepEqual(otherList.json<unknown[]>(), [])
  assert.equal((await call({ path: `/collab-api/requests/${request.id}`, headers: { Cookie: otherCookie } })).status, 404)
  assert.equal((await call({ path: `/collab-api/attachments/${request.attachmentIds[0]}`, headers: { Cookie: otherCookie } })).status, 404)
  // Same host:port accepts IP Host header too; cert covers IP SAN.
  const ipHost = await httpsRequest({ port: listener.port, path: '/collab-api/iterations', hostHeader: `127.0.0.1:${listener.port}`, ca: ca.certPem, headers: { Cookie: sessionCookie } })
  assert.equal(ipHost.status, 200)

  // Temporary access uses a non-persistent cookie and shorter idle timeout.
  const tempInvitation = env.service.createInvitation({ iterationId: env.iterationId })
  const tempRedeem = await call({
    path: `/collab-api/invitation/${tempInvitation.token}/redeem`, method: 'POST', body: JSON.stringify({ name: '临时访客', temporary: true }),
    headers: { 'Content-Type': 'application/json', 'X-Collab-CSRF': csrfCookie, Cookie: `${csrfName}=${csrfCookie}` },
  })
  assert.equal(tempRedeem.status, 200)
  assert.equal(tempRedeem.json<{ mode: string }>().mode, 'temporary')
  const tempRaw = tempRedeem.rawCookies.find(cookie => cookie.startsWith(`${sessionName}=`))!
  assert.doesNotMatch(tempRaw, /Max-Age=/)
  const tempToken = tempRedeem.cookies[sessionName]
  assert.ok(env.service.authenticate(tempToken))
  env.clock.advance(collaborationDefaults.temporaryIdleMs + 1)
  assert.equal(env.service.authenticate(tempToken), undefined)
  assert.equal((await call({ path: '/collab-api/session', headers: { Cookie: cookieHeader({ [sessionName]: tempToken }) } })).status, 404)
  assert.ok(env.service.listGuests().some(guest => guest.name === '临时访客' && guest.iterations.includes(env.iterationId)))
})

test('Shared-browser identity confirmation, explicit logout, temporary sessions, and persistent session time limits', () => {
  const env = setupCollaboration({ additionalIteration: { name: '第二迭代' } })
  try {
    const initial = createGuest(env.service, env.iterationId, { name: '设计师' })
    const guest = initial.guest
    const sessionA = initial.sessionToken
    const inviteTwo = env.service.createInvitation({ iterationId: 'iteration-two' })
    const preview = env.service.previewInvitation(inviteTwo.token, { currentToken: sessionA })
    assert.equal(preview.currentGuest?.name, '设计师')
    assert.equal(preview.hasCurrentSession, true)
    assert.throws(() => env.service.redeemInvitation(inviteTwo.token, { currentToken: sessionA }), (error: unknown) =>
      error instanceof CollaborationError && error.code === 'identity_confirmation_required')
    // Confirmation not given: invite is still usable.
    assert.equal(env.service.previewInvitation(inviteTwo.token, { currentToken: sessionA }).kind, 'invite')
    const joined = env.service.redeemInvitation(inviteTwo.token, { currentToken: sessionA, action: 'continue' })
    assert.equal(joined.guest.id, guest.id)
    assert.equal(joined.iterationId, 'iteration-two')
    assert.deepEqual(env.service.authorizedIterations(joined.sessionToken).map(item => item.id), [env.iterationId, 'iteration-two'])
    assert.equal(env.service.switchIteration(joined.sessionToken, env.iterationId).id, env.iterationId)
    assert.equal(env.service.switchIteration(joined.sessionToken, 'iteration-two').id, 'iteration-two')
    // Revoking one authorization hides it without affecting the other.
    env.service.revokeIterationAuthorization(guest.id, 'iteration-two')
    assert.deepEqual(env.service.authorizedIterations(joined.sessionToken).map(item => item.id), [env.iterationId])
    assert.throws(() => env.service.switchIteration(joined.sessionToken, 'iteration-two'), (error: unknown) =>
      error instanceof CollaborationError && error.status === 404)
    assert.equal(env.service.switchIteration(joined.sessionToken, env.iterationId).id, env.iterationId)

    // Shared browser choosing a new identity: requires confirmation + name, keeps invite on failure, revokes current device only.
    const inviteNew = env.service.createInvitation({ iterationId: env.iterationId })
    assert.throws(() => env.service.redeemInvitation(inviteNew.token, { currentToken: joined.sessionToken, action: 'new' }), (error: unknown) =>
      error instanceof CollaborationError && error.code === 'name_required')
    assert.ok(env.service.authenticate(joined.sessionToken))
    assert.equal(env.service.previewInvitation(inviteNew.token).kind, 'invite')
    const other = env.service.redeemInvitation(inviteNew.token, { currentToken: joined.sessionToken, action: 'new', name: '同事乙' })
    assert.notEqual(other.guest.id, guest.id)
    assert.equal(env.service.authenticate(joined.sessionToken), undefined)
    assert.deepEqual(env.service.authorizedIterations(other.sessionToken).map(item => item.id), [env.iterationId])

    // Logout revokes only the current device session.
    const deviceOne = createGuest(env.service, env.iterationId, { name: '多设备' })
    const inviteDeviceTwo = env.service.createInvitation({ iterationId: env.iterationId })
    const deviceTwo = env.service.redeemInvitation(inviteDeviceTwo.token, { currentToken: deviceOne.sessionToken, action: 'continue' })
    assert.equal(deviceTwo.guest.id, deviceOne.guest.id)
    assert.notEqual(deviceTwo.sessionToken, deviceOne.sessionToken)
    assert.equal(env.service.logout(deviceOne.sessionToken), true)
    assert.equal(env.service.authenticate(deviceOne.sessionToken), undefined)
    assert.ok(env.service.authenticate(deviceTwo.sessionToken))

    // Temporary access timeout of 2 hours (injectable clock).
    const temp = createGuest(env.service, env.iterationId, { name: '临时', temporary: true })
    const tempSession = env.service.db.prepare('SELECT mode, idle_expires_at FROM collab_sessions WHERE id = ?').get(temp.session.id) as { mode: string; idle_expires_at: number }
    assert.equal(tempSession.mode, 'temporary')
    assert.equal(Number(tempSession.idle_expires_at), env.clock.value + collaborationDefaults.temporaryIdleMs)
    env.clock.advance(90 * 60000)
    assert.ok(env.service.authenticate(temp.sessionToken))
    env.clock.advance(31 * 60000)
    assert.ok(env.service.authenticate(temp.sessionToken))
    env.clock.advance(collaborationDefaults.temporaryIdleMs + 1)
    assert.equal(env.service.authenticate(temp.sessionToken), undefined)
    assert.ok(env.service.listGuests().some(item => item.id === temp.guest.id))

    // Persistent: 30 day idle sliding window, 90 day absolute cap.
    const persistent = createGuest(env.service, env.iterationId, { name: '长期' })
    let token = persistent.sessionToken
    for (let step = 0; step < 8; step++) {
      env.clock.advance(10 * 24 * 60 * 60 * 1000)
      assert.ok(env.service.authenticate(token), `day ${(step + 1) * 10} should be within absolute cap`)
    }
    env.clock.advance(10 * 24 * 60 * 60 * 1000 + 1)
    assert.equal(env.service.authenticate(token), undefined)
    // Idle timeout test on a fresh persistent session.
    const idle = createGuest(env.service, env.iterationId, { name: '闲置' })
    env.clock.advance(collaborationDefaults.persistentIdleMs + 1)
    assert.equal(env.service.authenticate(idle.sessionToken), undefined)
  } finally { env.cleanup() }
})

test('Owner-verified recovery invitation: 24 hours, replaces old invites, forbids identity merging, revokes old sessions, and does not restore revoked authorization', () => {
  const env = setupCollaboration({ additionalIteration: { name: '第二迭代' } })
  try {
    const first = createGuest(env.service, env.iterationId, { name: '设计师' })
    const guestId = first.guest.id
    const inviteTwo = env.service.createInvitation({ iterationId: 'iteration-two' })
    const session2 = env.service.redeemInvitation(inviteTwo.token, { currentToken: first.sessionToken, action: 'continue' })
    assert.equal(session2.guest.id, guestId)
    const session1 = first.sessionToken
    assert.equal(env.service.listGuests().find(item => item.id === guestId)?.iterations.length, 2)
    const pending = env.service.submitRequest(session2.sessionToken, env.iterationId, {
      type: 'requirement', title: '恢复后仍可见', description: '原请求归属不变',
    })
    const secondGuest = createGuest(env.service, env.iterationId, { name: '其他身份' })

    const recoveryOne = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId })
    assert.equal(recoveryOne.kind, 'recovery')
    assert.equal(recoveryOne.expiresAt - env.clock.value, collaborationDefaults.recoveryInviteTtlMs)
    const recoveryPreview = env.service.previewInvitation(recoveryOne.token, { currentToken: secondGuest.sessionToken })
    assert.equal(recoveryPreview.kind, 'recovery')
    assert.equal(recoveryPreview.currentGuest, undefined)
    assert.equal(recoveryPreview.hasCurrentSession, true)
    assert.throws(() => env.service.redeemInvitation(recoveryOne.token, { currentToken: secondGuest.sessionToken }),
      (error: unknown) => error instanceof CollaborationError && error.code === 'cannot_merge_identity')
    assert.equal(env.service.previewInvitation(recoveryOne.token).kind, 'recovery')

    const recoveryTwo = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId })
    assert.throws(() => env.service.previewInvitation(recoveryOne.token), (error: unknown) =>
      error instanceof CollaborationError && error.status === 404)
    assert.equal(env.service.previewInvitation(recoveryTwo.token).kind, 'recovery')

    env.clock.advance(collaborationDefaults.recoveryInviteTtlMs + 1)
    assert.throws(() => env.service.previewInvitation(recoveryTwo.token), (error: unknown) =>
      error instanceof CollaborationError && error.status === 404)
    env.service.revokeIterationAuthorization(guestId, 'iteration-two')
    const recoveryThree = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId })
    assert.ok(env.service.authenticate(session1))
    assert.ok(env.service.authenticate(session2.sessionToken))
    const recovered = env.service.redeemInvitation(recoveryThree.token, { temporary: false, ip: '10.0.0.99' })
    assert.equal(recovered.guest.id, guestId)
    assert.equal(env.service.authenticate(session1), undefined)
    assert.equal(env.service.authenticate(session2.sessionToken), undefined)
    assert.ok(env.service.authenticate(recovered.sessionToken))
    assert.deepEqual(env.service.authorizedIterations(recovered.sessionToken).map(item => item.id), [env.iterationId])
    assert.deepEqual(env.service.listOwnRequests(recovered.sessionToken, env.iterationId).map(item => item.id), [pending.id])
    assert.throws(() => env.service.listOwnRequests(recovered.sessionToken, 'iteration-two'), (error: unknown) =>
      error instanceof CollaborationError && error.status === 404)
    assert.throws(() => env.service.redeemInvitation(recoveryThree.token), (error: unknown) =>
      error instanceof CollaborationError && error.status === 404)
    const audit = env.service.db.prepare('SELECT action, detail_json FROM collab_audit WHERE guest_id = ? ORDER BY id').all(guestId) as { action: string; detail_json: string }[]
    assert.ok(audit.some(row => row.action === 'recovery_invite_created'))
    assert.ok(audit.some(row => row.action === 'recovery_redeemed'))
    assert.ok(audit.every(row => !row.detail_json.includes(recoveryThree.token)))
  } finally { env.cleanup() }
})

test('Disabling a guest globally: immediately rejects sessions and unredeemed recovery invites, without restoring prior permissions', () => {
  const env = setupCollaboration({ additionalIteration: { name: '第二迭代' } })
  try {
    const guest = createGuest(env.service, env.iterationId, { name: '待停用' })
    const recovery = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guest.guest.id })
    env.service.disableGuest(guest.guest.id)
    assert.equal(env.service.authenticate(guest.sessionToken), undefined)
    assert.throws(() => env.service.previewInvitation(recovery.token), (error: unknown) =>
      error instanceof CollaborationError && error.status === 404)
    assert.throws(() => env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: guest.guest.id }),
      (error: unknown) => error instanceof CollaborationError && error.code === 'guest_disabled')
    const listed = env.service.listGuests().find(item => item.id === guest.guest.id)!
    assert.equal(listed.disabled, true)
    const invite = env.service.createInvitation({ iterationId: env.iterationId })
    const fresh = env.service.redeemInvitation(invite.token, { name: '新身份' })
    assert.notEqual(fresh.guest.id, guest.guest.id)
  } finally { env.cleanup() }
})

test('Legacy collaborator table gets a deletion timestamp column at startup, and existing collaborators list normally', () => {
  const dir = mkdtempSync(join(tmpdir(), 'octoday-collab-schema-'))
  const store = new Store(join(dir, 'data', 'workbench.sqlite'))
  try {
    store.db.exec(`CREATE TABLE collab_guests (id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
      disabled_at INTEGER, last_ip TEXT NOT NULL DEFAULT '', last_seen_at INTEGER NOT NULL)`)
    store.db.prepare("INSERT INTO collab_guests (id, name, created_at, last_seen_at) VALUES ('legacy', '旧协作者', 1, 1)").run()
    const service = new CollaborationService(store)
    assert.deepEqual(service.listGuests().map(item => item.name), ['旧协作者'])
    assert.equal(service.deleteGuest('legacy'), 'removed')
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

test('Deleting a collaborator: removed completely with no submissions; with submissions, must disable and anonymize first while requests remain', () => {
  const env = setupCollaboration()
  try {
    const empty = createGuest(env.service, env.iterationId, { name: '未提交' })
    const recovery = env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: empty.guest.id })
    assert.equal(env.service.deleteGuest(empty.guest.id), 'removed')
    assert.equal(env.service.authenticate(empty.sessionToken), undefined)
    assert.throws(() => env.service.previewInvitation(recovery.token), (error: unknown) => error instanceof CollaborationError && error.status === 404)
    for (const table of ['collab_guests', 'collab_sessions', 'collab_invites', 'collab_authorizations']) {
      const column = table === 'collab_guests' ? 'id' : 'guest_id'
      assert.equal((env.service.db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`).get(empty.guest.id) as { count: number }).count, 0, table)
    }
    assert.throws(() => env.service.deleteGuest(empty.guest.id), (error: unknown) => error instanceof CollaborationError && error.code === 'guest_missing')

    const author = createGuest(env.service, env.iterationId, { name: '提交者', ip: '10.0.0.77' })
    const submitted = env.service.submitRequest(author.sessionToken, env.iterationId, { type: 'requirement', title: '保留的请求', description: '正文' })
    assert.equal(env.service.listGuests().find(item => item.id === author.guest.id)?.requestCount, 1)
    assert.throws(() => env.service.deleteGuest(author.guest.id), (error: unknown) => error instanceof CollaborationError && error.code === 'guest_active')
    env.service.disableGuest(author.guest.id)
    assert.equal(env.service.deleteGuest(author.guest.id), 'anonymized')
    assert.equal(env.service.listGuests().some(item => item.id === author.guest.id), false)
    const row = env.service.db.prepare('SELECT name, note, last_ip, deleted_at FROM collab_guests WHERE id = ?').get(author.guest.id) as Record<string, unknown>
    assert.deepEqual([row.name, row.note, row.last_ip, row.deleted_at != null], ['', '', '', true])
    assert.equal((env.service.db.prepare("SELECT COUNT(*) AS count FROM collab_sessions WHERE guest_id = ? AND ip <> ''").get(author.guest.id) as { count: number }).count, 0)
    assert.equal((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_authorizations WHERE guest_id = ? AND revoked_at IS NULL').get(author.guest.id) as { count: number }).count, 0)
    assert.equal(env.service.requestStatus(submitted.id), 'pending')
    assert.throws(() => env.service.enableGuest(author.guest.id), (error: unknown) => error instanceof CollaborationError && error.code === 'guest_missing')
    assert.throws(() => env.service.createInvitation({ iterationId: env.iterationId, kind: 'recovery', guestId: author.guest.id }),
      (error: unknown) => error instanceof CollaborationError && error.code === 'guest_missing')
    const audit = env.service.db.prepare('SELECT action FROM collab_audit WHERE guest_id IN (?, ?) ORDER BY id').all(empty.guest.id, author.guest.id) as { action: string }[]
    assert.ok(audit.some(item => item.action === 'guest_removed'))
    assert.ok(audit.some(item => item.action === 'guest_anonymized'))
  } finally { env.cleanup() }
})
