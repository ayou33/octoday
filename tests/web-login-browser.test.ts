import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { createLocalCa, issueServiceCertificate } from '../server/collaboration/tls.ts'
import { discoverBrowsers } from '../server/resources/browser-discovery.ts'
import { inspectOwnedProfile, listOwnedProfiles } from '../server/resources/browser-profile.ts'
import type { Account, Project, Resource, Run } from '../shared/contracts.ts'
import { harness, serve, waitForRun } from './support.ts'

const HOST = 'login.example.test'
const USER = 'w02-user@example.test'
const OTHER = 'w02-other@example.test'
const PASSWORD = 'W02-SYNTH-PASS-7b2d'
const REPORT_MARKER = 'W02-REPORT-947'
const OTP = 'W02-OTP-000000'
const browserAvailable = discoverBrowsers().some(browser => browser.available)

function delay(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)) }

function formHtml(mode: string, options: { user?: string; pass?: string; action?: string; button?: string } = {}) {
  return `<form method="post" action="${options.action ?? '/session'}">` +
    `<input type="hidden" name="mode" value="${mode}">` +
    `<input type="email" name="${options.user ?? 'username'}" autocomplete="username">` +
    `<input type="password" name="${options.pass ?? 'password'}" autocomplete="current-password">` +
    `<button type="submit">${options.button ?? 'Sign in'}</button></form>`
}

function loginPage(message: string, withError = true) {
  return `<!doctype html><html><body><h1>Sign in</h1>${withError ? `<p data-error>${message}</p>` : ''}${formHtml('ok')}</body></html>`
}

function dynamicShell(mode: string) {
  return `<!doctype html><html><body><div id="app">Loading…</div><script src="/app.js?mode=${encodeURIComponent(mode)}"></script></body></html>`
}

function reportShell(identity: string, options: { leak?: string; writeTrigger?: boolean } = {}) {
  const query = new URLSearchParams({ identity, ...(options.leak ? { leak: options.leak } : {}), ...(options.writeTrigger ? { write: '1' } : {}) })
  return `<!doctype html><html><body><div id="root">Loading…</div><script src="/report.js?${query}"></script></body></html>`
}

async function startSite() {
  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: HOST, dnsNames: [HOST] })
  const hits = { posts: 0, reports: 0, cross: 0, verifies: 0, writes: 0, otherPosts: 0, postedUser: '' }
  const sessions = new Map<string, { verified: boolean; leak?: string; writeTrigger?: boolean }>()
  let sessionSeq = 0
  let port = 0
  const origin = () => `https://${HOST}:${port}`
  const cookiesOf = (header: string | undefined) => Object.fromEntries((header ?? '').split(';').map(part => part.trim().split('='))
    .filter(part => part.length === 2).map(([key, value]) => [key, value]))
  const sessionOf = (header: string | undefined) => {
    const sid = cookiesOf(header).w02_session
    return sid ? { sid, session: sessions.get(sid) } : undefined
  }
  const reply = (res: import('node:http').ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
    res.end(body)
  }
  const server: Server = createServer({ cert: leaf.certPem, key: leaf.keyPem }, async (req, res) => {
    const url = new URL(req.url ?? '/', origin())
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end() }
    if (url.pathname === '/app') return reply(res, 200, dynamicShell(url.searchParams.get('mode') ?? 'ok'))
    if (url.pathname === '/app.js') {
      const mode = url.searchParams.get('mode') ?? 'ok'
      let html = ''
      let after = ''
      if (mode === 'ambiguous') html = `<h2>Sign in</h2>${formHtml('ok')}${formHtml('ok')}`
      else if (mode === 'crossform') html = formHtml('ok', { action: `http://127.0.0.1:${port}/session` })
      else if (mode === 'sameNameOther') html = `<form method="post" action="/other"><input type="text" name="username"><input type="hidden" name="newsletter" value="1"><button type="submit">Subscribe</button></form>${formHtml('ok')}`
      else if (mode === 'multi') html = `${formHtml('multi-a', { button: 'Sign in A' })}${formHtml('multi', { user: 'account', pass: 'pass2', button: 'Sign in B' })}`
      else if (mode === 'replace') {
        html = formHtml('replace')
        after = `;document.querySelector('#app input[name="username"]')?.addEventListener('input', () => { document.getElementById('app').innerHTML = ${JSON.stringify(formHtml('ok'))} }, { once: true })`
      } else html = formHtml(mode)
      const script = `setTimeout(() => { document.getElementById('app').innerHTML = ${JSON.stringify(html)}${after} }, ${mode === 'lateform' ? 700 : 120})`
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(script)
    }
    if (url.pathname === '/report.js') {
      const identity = url.searchParams.get('identity') || USER
      const leak = url.searchParams.get('leak') ?? ''
      const writeTrigger = url.searchParams.get('write') === '1'
      const session = sessionOf(req.headers.cookie)
      const leakText = leak === 'password' ? `<p>Echo ${PASSWORD}</p>` : leak === 'session' ? `<p>Echo ${session?.sid ?? ''}</p>` : ''
      const content = `<main id="report" data-report data-success="W02-SUCCESS" data-identity="${identity}">` +
        `<h1>Signed in as ${identity}</h1>` +
        `<section id="content"><p>${REPORT_MARKER} synthetic business content</p></section>` +
        `<section id="decoy"><p>DECOY-TEXT</p></section>` +
        `${leakText}` +
        `<script>window.__fixture_secret=${JSON.stringify(PASSWORD)}</script>` +
        `<form method="post" action="/write"><input type="hidden" name="form_secret" value="${PASSWORD}"><input type="text" value="${PASSWORD}"><button type="submit">Write</button></form>` +
        `<div hidden>${PASSWORD} HIDDEN-TEXT</div>` +
        `<a href="https://${HOST}:${port}/report?token=${session?.sid ?? ''}">Item link</a>` +
        `</main>`
      const script = `setTimeout(() => { document.getElementById('root').innerHTML = ${JSON.stringify(content)}${writeTrigger ? ";fetch('/write', { method: 'POST' })" : ''} }, 150)`
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(script)
    }
    if (url.pathname === '/report') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session?.verified) return reply(res, 200, loginPage('Sign in to continue', false))
      hits.reports++
      return reply(res, 200, reportShell(USER, current.session))
    }
    if (url.pathname === '/identity-mismatch') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session?.verified) return reply(res, 200, loginPage('Sign in to continue', false))
      return reply(res, 200, reportShell(OTHER))
    }
    if (url.pathname === '/challenge') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session) return reply(res, 200, loginPage('Sign in to continue', false))
      return reply(res, 200, '<!doctype html><html><body><section data-manual-verification>' +
        '<h2>Manual verification required</h2><input name="verification_code" autocomplete="one-time-code"><button type="button">Waiting for user</button></section>' +
        `<script>const t = setInterval(async () => { const r = await fetch('/challenge-status'); const d = await r.json(); if (d.verified) { clearInterval(t); location.href = '/report' } }, 100)</script></body></html>`)
    }
    if (url.pathname === '/challenge-status') {
      const current = sessionOf(req.headers.cookie)
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return res.end(JSON.stringify({ verified: current?.session?.verified ?? false }))
    }
    if (url.pathname === '/challenge-ui') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session) return reply(res, 200, loginPage('Sign in to continue', false))
      return reply(res, 200, '<!doctype html><html><body><form method="post" action="/challenge-verify">' +
        '<input name="verification_code" autocomplete="one-time-code"><button type="submit">Verify</button></form></body></html>')
    }
    if (url.pathname === '/challenge-verify' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      const current = sessionOf(req.headers.cookie)
      const code = new URLSearchParams(body).get('verification_code')
      if (!current?.session || code !== OTP) return reply(res, 200, '<p data-error>Invalid synthetic code</p>')
      hits.verifies++
      current.session.verified = true
      return reply(res, 200, '<p data-verified>Verified</p>')
    }
    if (url.pathname === '/session' && req.method === 'POST') {
      hits.posts++
      let body = ''
      for await (const chunk of req) body += chunk
      const data = new URLSearchParams(body)
      const mode = data.get('mode') || 'ok'
      const username = data.get('username') ?? data.get('account') ?? ''
      const password = data.get('password') ?? data.get('pass2') ?? ''
      hits.postedUser = username
      const ok = username === USER && password === PASSWORD && !mode.startsWith('multi-a')
      if (!ok) return reply(res, 200, loginPage('Invalid username or password'))
      if (mode === 'login200') return reply(res, 200, loginPage('Please sign in again', false))
      if (mode === 'error200') return reply(res, 200, '<!doctype html><html><body><main data-error>Invalid username or password</main></body></html>')
      if (mode === 'crossredirect') {
        res.writeHead(303, { Location: `http://127.0.0.1:${port}/cross-destination`, 'Cache-Control': 'no-store' })
        return res.end()
      }
      if (mode === 'slow') await delay(600)
      const sid = `W02-SESSION-${++sessionSeq}-c4f1`
      const isChallenge = mode === 'challenge' || mode === 'challenge-wait'
      sessions.set(sid, {
        verified: !isChallenge, ...(mode === 'echo' ? { leak: 'password' } : {}),
        ...(mode === 'write' ? { writeTrigger: true } : {}),
      })
      const location = isChallenge ? `/challenge?${mode === 'challenge' ? 'auto=1' : 'wait=1'}` : mode === 'identity' ? '/identity-mismatch' : '/report'
      res.writeHead(303, {
        Location: location, 'Cache-Control': 'no-store',
        'Set-Cookie': `w02_session=${sid}; Secure; HttpOnly; SameSite=Lax; Path=/`,
      })
      return res.end()
    }
    if (url.pathname === '/cross-destination') {
      hits.cross++
      return reply(res, 200, '<main>cross origin destination</main>')
    }
    if (url.pathname === '/write' && req.method === 'POST') {
      hits.writes++
      return reply(res, 200, '<p>written</p>')
    }
    if (url.pathname === '/other' && req.method === 'POST') {
      hits.otherPosts++
      return reply(res, 200, '<p>other form submitted</p>')
    }
    reply(res, 404, '<main>not found</main>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  return { server, hits, sessions, origin: origin(), stop: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

async function ownedProfilesForPid(pid: number) {
  const base = tmpdir()
  const result: string[] = []
  for (const name of listOwnedProfiles(base)) {
    const info = await inspectOwnedProfile(join(base, name)).catch(() => undefined)
    if (info?.pid === pid && info.directoryExists) result.push(name)
  }
  return result
}

async function rawJson(app: Awaited<ReturnType<typeof serve>>, path: string, method = 'GET', body?: unknown) {
  const response = await app.managerFetch(app.baseUrl + '/api' + path, {
    method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

async function readEventsUntil(app: Awaited<ReturnType<typeof serve>>, runId: string, done: (text: string) => boolean, signal?: AbortSignal) {
  const response = await app.managerFetch(app.baseUrl + '/api/runs/' + runId + '/events', { signal: AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(20_000)]) })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  try {
    while (!done(text)) {
      const next = await reader.read()
      if (next.done) break
      text += next.value
    }
  } finally { await reader.cancel().catch(() => {}) }
  return text
}

test('Default instances do not expose browser login; static form saves stay unchanged', { timeout: 30000 }, async t => {
  const h = await harness()
  let app: Awaited<ReturnType<typeof serve>> | undefined
  t.after(async () => { await app?.stop(); await h.cleanup() })
  app = await serve(h.dir)
  const capability = await rawJson(app, '/web-login/capability')
  assert.equal(capability.status, 200)
  assert.equal(capability.body.admitted, false)
  assert.equal(capability.body.mode, 'off')
  const origin = 'https://login.example.test'
  const rejected = await rawJson(app, '/config/accounts', 'POST', {
    name: 'Browser', origin, type: 'browser', credentialSource: 'saved', username: USER, header: '', usage: '',
    password: PASSWORD, webLogin: { login: origin + '/login', submit: '', target: origin + '/report', marker: REPORT_MARKER },
  })
  assert.equal(rejected.status, 403)
  assert.equal(rejected.body.code, 'web_login_disabled')
  const form = await rawJson(app, '/config/accounts', 'POST', {
    name: 'Form', origin, type: 'form', credentialSource: 'saved', username: USER, header: '', usage: '',
    password: PASSWORD, webLogin: { login: origin + '/login', submit: '', target: origin + '/report', marker: REPORT_MARKER },
  })
  assert.equal(form.status, 201)
})

test('Browser login v1: bound form, restricted rules, denied paths, manual verification, and read isolation', { timeout: 180000, skip: !browserAvailable ? 'Chrome/Edge not installed' : false }, async t => {
  const h = await harness()
  const site = await startSite()
  let app: Awaited<ReturnType<typeof serve>> | undefined
  t.after(async () => {
    await app?.stop()
    await site.stop()
    await h.cleanup()
  })
  app = await serve(h.dir, { OCTODAY_BROWSER_LOGIN: 'synthetic', OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS: '1200' },
    new URL('./fixtures/web-login-browser.ts', import.meta.url))
  const origin = site.origin
  const target = origin + '/report'
  const accountBase = { origin, type: 'browser', credentialSource: 'saved', username: USER, header: '', usage: '' }
  async function createAccount(name: string, loginMode: string, options: {
    password?: string; username?: string; marker?: string; rules?: Record<string, string>; webLoginLogin?: string
  } = {}) {
    const webLogin = {
      login: options.webLoginLogin ?? `${origin}/app?mode=${encodeURIComponent(loginMode)}`,
      submit: '', target, marker: options.marker ?? REPORT_MARKER,
      ...(options.rules ? { rules: options.rules } : {}),
    }
    return app!.api<Account>('/config/accounts', 'POST', {
      ...accountBase, name, username: options.username ?? USER, webLogin, password: options.password ?? PASSWORD,
    })
  }
  async function loginCheck(account: Account) {
    const result = await rawJson(app!, '/accounts/' + account.id + '/test-login', 'POST', {})
    return result
  }
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'browser site', directory: h.project })
  const baseAccount = await createAccount('OK', 'ok')
  const resourceDraft = { projectId: project.id, kind: 'url', name: 'report', category: 'test', value: target, prompt: '', fetch: true, accountId: baseAccount.id }
  const resource = await app.api<Resource>('/config/resources', 'POST', resourceDraft)
  const health = (resourceId: string) => app!.api<{ available: boolean; code?: string; params?: { detail: string } }>('/resource-health/' + resourceId, 'POST', {})

  // A stale self-owned profile from an abnormal exit is swept on the next start.
  const staleProfileName = 'octoday-web-login-stale-w02-' + randomUUID().slice(0, 8)
  const staleProfileDir = join(tmpdir(), staleProfileName)
  await mkdir(staleProfileDir, { recursive: true })
  await writeFile(staleProfileDir + '.octoday-owner.json', JSON.stringify({
    kind: 'octoday-browser-login-profile', version: 1, token: 'stale-w02', pid: 9_999_999, createdAt: Date.now() - 10_000,
  }))
  t.after(() => rm(staleProfileDir, { recursive: true, force: true }).catch(() => {}))

  // Success and capability.
  assert.deepEqual(await health(resource.id), { available: true })
  assert.equal(existsSync(staleProfileDir), false)
  const okTest = await loginCheck(baseAccount)
  assert.equal(okTest.status, 200)
  assert.equal(okTest.body.ok, true)
  assert.equal(typeof okTest.body.elapsedMs, 'number')
  const okBody = JSON.stringify(okTest.body)
  for (const secret of [PASSWORD, REPORT_MARKER, 'W02-SESSION']) assert.ok(!okBody.includes(secret))

  const expectFailure = async (account: Account, code: string, extra?: (result: Record<string, unknown>) => void) => {
    const result = await loginCheck(account)
    assert.equal(result.status, 502, JSON.stringify(result.body))
    assert.equal(result.body.code, code, JSON.stringify(result.body))
    extra?.(result.body)
    return result
  }

  // Refuse login page 200, error page 200 and wrong password.
  await expectFailure(await createAccount('Login200', 'login200'), 'web_login_session')
  await expectFailure(await createAccount('Error200', 'error200'), 'web_login_auth')
  await expectFailure(await createAccount('WrongPassword', 'ok', { password: 'W02-WRONG-PASS' }), 'web_login_auth')
  // Ambiguous and cross-origin forms stop before any POST.
  const beforeFormChecks = site.hits.posts
  await expectFailure(await createAccount('Ambiguous', 'ambiguous'), 'web_login_form')
  await expectFailure(await createAccount('CrossForm', 'crossform'), 'web_login_scope')
  assert.equal(site.hits.posts, beforeFormChecks)
  await expectFailure(await createAccount('CrossRedirect', 'crossredirect'), 'web_login_scope')
  assert.equal(site.hits.cross, 0)
  await expectFailure(await createAccount('Identity', 'identity'), 'web_login_identity')
  await expectFailure(await createAccount('Echo', 'echo'), 'web_login_secret')
  await expectFailure(await createAccount('WriteTarget', 'write'), 'web_login_scope')
  assert.equal(site.hits.writes, 0)
  await expectFailure(await createAccount('MarkerMissing', 'ok', { marker: 'NOT-THERE' }), 'web_login_target')

  // Dynamic replacement after input must not submit the stale form.
  const beforeReplace = site.hits.posts
  await expectFailure(await createAccount('Replace', 'replace'), 'web_login_form')
  assert.equal(site.hits.posts, beforeReplace)

  // Same-named inputs in another form are never filled or submitted.
  const otherAccount = await createAccount('SameNameOther', 'sameNameOther')
  const otherResult = await loginCheck(otherAccount)
  assert.equal(otherResult.status, 200, JSON.stringify(otherResult.body))
  assert.equal(site.hits.postedUser, USER)
  assert.equal(site.hits.otherPosts, 0)

  // Multiple forms require a unique restricted rule match.
  await expectFailure(await createAccount('MultiAmbiguous', 'multi'), 'web_login_form')
  const multiAccount = await createAccount('MultiRules', 'multi', {
    rules: { usernameField: 'account', passwordField: 'pass2', submitText: 'Sign in B', contentSelector: '#content' },
  })
  const multiResult = await loginCheck(multiAccount)
  assert.equal(multiResult.status, 200, JSON.stringify(multiResult.body))

  // Manual verification auto-resume, cancel and timeout.
  const autoAccount = await createAccount('ChallengeAuto', 'challenge')
  const autoResult = await loginCheck(autoAccount)
  assert.equal(autoResult.status, 200, JSON.stringify(autoResult.body))
  assert.ok(site.hits.verifies >= 1)
  const waitAccount = await createAccount('ChallengeWait', 'challenge-wait')
  const waitingPromise = loginCheck(waitAccount)
  let verificationId = ''
  for (let attempt = 0; attempt < 60 && !verificationId; attempt++) {
    const list = await rawJson(app, '/web-login/verifications')
    assert.equal(list.status, 200)
    const rows = list.body as unknown as { id: string; state: string; origin: string; path: string; expiresAt: number; resourceId?: string }[]
    if (rows.length) {
      verificationId = rows[0].id
      assert.equal(rows[0].state, 'waiting')
      assert.equal(rows[0].origin, origin)
      assert.equal(rows[0].path, '/report')
      assert.ok(rows[0].expiresAt > Date.now())
      assert.ok(!JSON.stringify(rows[0]).includes(PASSWORD))
      assert.ok(!JSON.stringify(rows[0]).includes('W02-SESSION'))
    } else await delay(50)
  }
  assert.ok(verificationId, 'expected a waiting verification record')
  const continued = await rawJson(app, '/web-login/verifications/' + verificationId + '/continue', 'POST', {})
  assert.equal(continued.status, 200)
  const cancel = await rawJson(app, '/web-login/verifications/' + verificationId + '/cancel', 'POST', {})
  assert.equal(cancel.status, 200)
  const cancelled = await waitingPromise
  assert.equal(cancelled.status, 502)
  assert.equal(cancelled.body.code, 'web_login_verification_cancelled')
  assert.deepEqual((await rawJson(app, '/web-login/verifications')).body, [])
  assert.deepEqual(await ownedProfilesForPid(app.pid ?? 0), [])
  const timeoutStart = Date.now()
  await expectFailure(await createAccount('ChallengeTimeout', 'challenge-wait'), 'web_login_verification_timeout')
  assert.ok(Date.now() - timeoutStart >= 1000)
  assert.deepEqual((await rawJson(app, '/web-login/verifications')).body, [])
  assert.deepEqual(await ownedProfilesForPid(app.pid ?? 0), [])
  const postsBeforeLate = site.hits.posts
  const lateAccount = await createAccount('LateForm', 'lateform')
  const lateLogin = loginCheck(lateAccount)
  await delay(200)
  const lateUpdate = await rawJson(app, '/config/accounts/' + lateAccount.id, 'PUT', {
    name: lateAccount.name, origin, type: 'browser', credentialSource: 'saved', username: USER, header: '', usage: '',
    webLogin: lateAccount.webLogin,
  })
  assert.equal(lateUpdate.status, 200, JSON.stringify(lateUpdate.body))
  const lateRevoked = await lateLogin
  assert.equal(lateRevoked.status, 502)
  assert.equal(lateRevoked.body.code, 'web_login_revoked')
  assert.equal(site.hits.posts, postsBeforeLate)
  assert.deepEqual(await ownedProfilesForPid(app.pid ?? 0), [])

  // Account change during an in-flight slow sign-in revokes and cancels it.
  const slowAccount = await createAccount('SlowRevoke', 'slow')
  const slowPromise = loginCheck(slowAccount)
  await delay(150)
  const update = await rawJson(app, '/config/accounts/' + slowAccount.id, 'PUT', {
    name: slowAccount.name, origin, type: 'browser', credentialSource: 'saved', username: USER, header: '', usage: '',
    webLogin: slowAccount.webLogin,
  })
  assert.equal(update.status, 200, JSON.stringify(update.body))
  const revoked = await slowPromise
  assert.equal(revoked.status, 502)
  assert.equal(revoked.body.code, 'web_login_revoked')

  // Resource change during in-flight health read cancels and does not deliver content.
  const slowResourceAccount = await createAccount('SlowResource', 'slow')
  const slowResource = await app.api<Resource>('/config/resources', 'POST', {
    ...resourceDraft, name: 'slow report', accountId: slowResourceAccount.id,
  })
  const healthPromise = health(slowResource.id)
  await delay(150)
  await app.api('/config/resources/' + slowResource.id, 'PUT', { ...resourceDraft, name: 'slow report', accountId: '', fetch: false })
  const failedHealth = await healthPromise
  assert.equal(failedHealth.available, false)
  assert.match(failedHealth.params?.detail ?? '', /授权|changed|revoked/i)

  // Task context: concurrent reads merge, extraction drops secrets/DOM and rules pick region,
  // manual verification appears in the timeline and can be cancelled.
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const regionAccount = await createAccount('RegionRules', 'ok', { rules: { contentSelector: '#content' } })
  const regionResource = await app.api<Resource>('/config/resources', 'POST', {
    ...resourceDraft, name: 'region report', accountId: regionAccount.id,
  })
  const challengeResourceAccount = await createAccount('TimelineChallenge', 'challenge-wait')
  const challengeResource = await app.api<Resource>('/config/resources', 'POST', {
    ...resourceDraft, name: 'timeline challenge', accountId: challengeResourceAccount.id,
  })
  await writeFile(join(h.project, 'hold-resource.flag'), '')
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'read browser report CHECK_W02', start: true })
  await waitForRun(app.api, run.id, 'running', value => !!value.attempts[0][0]?.promptContext)
  const context = '/runs/' + run.id + '/context/'
  const postsBeforeConcurrent = site.hits.posts
  const uri = context + 'resource%3A' + resource.id
  const [first, second] = await Promise.all([
    app.api<{ content: string; access: { method: string; authenticated: boolean } }>(uri),
    app.api<{ content: string; access: { method: string; authenticated: boolean } }>(uri),
  ])
  assert.equal(site.hits.posts - postsBeforeConcurrent, 1)
  for (const doc of [first, second]) {
    assert.equal(doc.access.method, 'web-login')
    assert.equal(doc.access.authenticated, true)
    assert.ok(doc.content.includes(REPORT_MARKER))
    for (const forbidden of [PASSWORD, 'W02-SESSION', 'W02-OTP', 'window.__fixture_secret', 'form_secret', 'HIDDEN-TEXT', 'http://127.0.0.1', 'token=']) {
      assert.ok(!doc.content.includes(forbidden), `leaked ${forbidden}`)
    }
  }
  const regionDoc = await app.api<{ content: string }>(context + 'resource%3A' + regionResource.id)
  assert.ok(regionDoc.content.includes(REPORT_MARKER))
  assert.ok(!regionDoc.content.includes('DECOY-TEXT'))
  for (const forbidden of [PASSWORD, 'W02-SESSION', 'HIDDEN-TEXT']) assert.ok(!regionDoc.content.includes(forbidden))

  // Timeline manual verification waiting + cancel.
  const challengeUri = context + 'resource%3A' + challengeResource.id
  const challengeRead = rawJson(app, '/runs/' + run.id + '/context/resource%3A' + challengeResource.id + '?stage=0', 'GET')
  let timelineVerification = ''
  for (let attempt = 0; attempt < 80 && !timelineVerification; attempt++) {
    const list = await rawJson(app, '/web-login/verifications')
    const rows = list.body as unknown as { id: string; resourceId?: string }[]
    const match = rows.find(row => row.resourceId === challengeResource.id)
    if (match) timelineVerification = match.id
    else await delay(50)
  }
  assert.ok(timelineVerification, 'expected manual verification for task resource')
  const timelineEvents = await readEventsUntil(app, run.id, text => text.includes('"web_login_verification"') && text.includes('"waiting"'))
  assert.ok(timelineEvents.includes('"web_login_verification"'))
  assert.ok(timelineEvents.includes('"waiting"'))
  assert.ok(timelineEvents.includes(challengeResource.id))
  assert.ok(!timelineEvents.includes(PASSWORD) && !timelineEvents.includes('W02-SESSION'))
  await rawJson(app, '/web-login/verifications/' + timelineVerification + '/cancel', 'POST', {})
  const cancelledRead = await challengeRead
  assert.equal(cancelledRead.status, 502)
  assert.ok(!JSON.stringify(cancelledRead.body).includes(REPORT_MARKER))

  // Finish the run and check history and SSE for secret leakage.
  await unlink(join(h.project, 'hold-resource.flag'))
  await waitForRun(app.api, run.id, 'succeeded')
  const snapshot = JSON.stringify(await app.api('/runs/' + run.id))
  const events = await readEventsUntil(app, run.id, text => text.includes('"status":"succeeded"'))
  assert.ok(events.includes('"resource_access"') && events.includes('"loginAttempted":true'))
  for (const forbidden of [PASSWORD, 'W02-SESSION', 'W02-OTP', 'HIDDEN-TEXT', 'window.__fixture_secret']) {
    assert.ok(!snapshot.includes(forbidden), `snapshot leaked ${forbidden}`)
    assert.ok(!events.includes(forbidden), `events leaked ${forbidden}`)
  }
  assert.deepEqual(await ownedProfilesForPid(app.pid ?? 0), [])
})
