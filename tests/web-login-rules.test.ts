import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Account } from '../shared/contracts.ts'
import { accountWriteSchema, configSchemas } from '../shared/schemas.ts'
import { accountCredentialBinding } from '../shared/web-login.ts'
import { browserLoginAdmitted, browserLoginSettings, browserVerificationTimeoutMs, configureBrowserLoginTestPolicy, resetBrowserLoginTestPolicy } from '../server/resources/browser-admission.ts'
import { browserLoginCapability } from '../server/resources/browser-discovery.ts'
import { readBrowserLoginPage } from '../server/resources/browser-login.ts'
import { createOwnedProfile, listOwnedProfiles, sweepStaleProfiles } from '../server/resources/browser-profile.ts'
import { assertNoSecretEcho, readVerifiedCredential, sameOriginHttpsUrl, webLoginSettings } from '../server/resources/web-auth.ts'
import { HttpError } from '../server/errors.ts'

const baseAccount: Omit<Account, 'id'> = {
  name: 'Browser login', origin: 'https://login.example.test', type: 'browser', credentialSource: 'saved',
  username: 'w02-user@example.test', header: '', secretEnv: '', usage: '',
  webLogin: { login: 'https://login.example.test/login', submit: '', target: 'https://login.example.test/report', marker: 'Report' },
}

function withSyntheticEnv<T>(fn: () => T): T {
  const previous = process.env.OCTODAY_BROWSER_LOGIN
  process.env.OCTODAY_BROWSER_LOGIN = 'synthetic'
  configureBrowserLoginTestPolicy({})
  try { return fn() } finally {
    resetBrowserLoginTestPolicy()
    if (previous === undefined) delete process.env.OCTODAY_BROWSER_LOGIN
    else process.env.OCTODAY_BROWSER_LOGIN = previous
  }
}

test('Browser-login accounts accept only restricted declarative rules', () => {
  const parsed = accountWriteSchema.parse({ ...baseAccount, password: 'fixture-password', webLogin: {
    ...baseAccount.webLogin,
    rules: { usernameField: 'login_name', passwordField: 'secret', submitText: 'Sign in', contentSelector: '#content' },
  } })
  assert.equal(parsed.type, 'browser')
  assert.equal(parsed.webLogin?.rules?.usernameField, 'login_name')
  for (const contentSelector of ['main', '.report', '[data-content="report"]', 'section#content']) {
    assert.doesNotThrow(() => configSchemas.accounts.parse({ ...baseAccount, webLogin: { ...baseAccount.webLogin!, rules: { contentSelector } } }))
  }
  for (const contentSelector of ['main > div', 'input[name="password"]', 'script', 'javascript:alert(1)', 'body;drop']) {
    assert.throws(() => configSchemas.accounts.parse({ ...baseAccount, webLogin: { ...baseAccount.webLogin!, rules: { contentSelector } } }))
  }
  for (const usernameField of ['bad name', 'a"b', '1abc', 'a'.repeat(70)]) {
    assert.throws(() => configSchemas.accounts.parse({ ...baseAccount, webLogin: { ...baseAccount.webLogin!, rules: { usernameField } } }))
  }
  assert.throws(() => configSchemas.accounts.parse({ ...baseAccount, webLogin: { ...baseAccount.webLogin!, rules: { submitText: 'bad\nlabel' } } }))
})

test('Account credential binding preserves the old format and distinguishes config from type', () => {
  const basic = { id: 'a', type: 'basic', origin: 'https://example.test', username: 'u', webLogin: undefined }
  assert.equal(accountCredentialBinding(basic), JSON.stringify(['a', 'https://example.test', 'u']))
  const form = { id: 'a', type: 'form', origin: 'https://example.test', username: 'u', webLogin: baseAccount.webLogin }
  assert.equal(accountCredentialBinding(form), JSON.stringify(['a', 'https://example.test', 'u', JSON.stringify(baseAccount.webLogin)]))
  const browser = { ...form, type: 'browser' }
  const browserChanged = { ...browser, webLogin: { ...baseAccount.webLogin, rules: { usernameField: 'account' } } }
  assert.notEqual(accountCredentialBinding(browser), accountCredentialBinding(form))
  assert.notEqual(accountCredentialBinding(browserChanged), accountCredentialBinding(browser))
})

test('Shared web-login validation stays compatible with static forms and restricts browser paths', () => {
  const form = { ...baseAccount, type: 'form' as const, webLogin: { ...baseAccount.webLogin!, detailPath: '/items/' } }
  assert.equal(webLoginSettings(form).detailPath, '/items/')
  assert.throws(() => webLoginSettings({ ...form, webLogin: { ...form.webLogin!, rules: { usernameField: 'user' } } }), { errorCode: 'web_login_rules' })
  assert.throws(() => webLoginSettings({ ...baseAccount, webLogin: { ...baseAccount.webLogin!, detailPath: '/items/' } }), { errorCode: 'web_login_rules' })
  assert.doesNotThrow(() => withSyntheticEnv(() => browserLoginSettings(baseAccount)))
  assert.throws(() => browserLoginSettings(baseAccount), { errorCode: 'web_login_disabled' })
  withSyntheticEnv(() => {
    assert.throws(() => browserLoginSettings({ ...baseAccount, origin: 'https://real.example.com', webLogin: {
      login: 'https://real.example.com/login', submit: '', target: 'https://real.example.com/report', marker: 'Report',
    } }), { errorCode: 'web_login_disabled' })
    assert.throws(() => browserLoginSettings({ ...baseAccount, webLogin: {
      ...baseAccount.webLogin!, rules: { usernameField: 'user', passwordField: 'user' },
    } }), { errorCode: 'web_login_rules' })
    assert.throws(() => browserLoginSettings({ ...baseAccount, webLogin: {
      ...baseAccount.webLogin!, target: 'https://login.example.test/other',
    } }, 'https://login.example.test/report'), { errorCode: 'web_login_invalid' })
  })
})

test('Default admission is off; synthesis mode requires an explicit policy and caps waiting', () => {
  const previous = process.env.OCTODAY_BROWSER_LOGIN
  const previousTimeout = process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS
  try {
    delete process.env.OCTODAY_BROWSER_LOGIN
    resetBrowserLoginTestPolicy()
    assert.equal(browserLoginAdmitted(), false)
    assert.equal(browserLoginCapability().mode, 'off')
    assert.equal(browserLoginCapability().admitted, false)
    process.env.OCTODAY_BROWSER_LOGIN = 'synthetic'
    assert.equal(browserLoginAdmitted(), false)
    configureBrowserLoginTestPolicy({})
    assert.equal(browserLoginAdmitted(), true)
    assert.equal(browserLoginCapability().mode, 'synthetic')
    delete process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS
    assert.equal(browserVerificationTimeoutMs(), 300_000)
    process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS = '9999999'
    assert.equal(browserVerificationTimeoutMs(), 600_000)
    process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS = '700'
    assert.equal(browserVerificationTimeoutMs(), 700)
    configureBrowserLoginTestPolicy({ verificationTimeoutMs: 1200 })
    assert.equal(browserVerificationTimeoutMs(), 1200)
  } finally {
    resetBrowserLoginTestPolicy()
    if (previous === undefined) delete process.env.OCTODAY_BROWSER_LOGIN
    else process.env.OCTODAY_BROWSER_LOGIN = previous
    if (previousTimeout === undefined) delete process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS
    else process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS = previousTimeout
  }
})

test('URL, credential version, and echo checks are shared by both paths', () => {
  const base = new URL('https://login.example.test/app')
  assert.equal(sameOriginHttpsUrl('/session', base)?.href, 'https://login.example.test/session')
  assert.equal(sameOriginHttpsUrl('/session#fragment', base)?.href, 'https://login.example.test/session')
  for (const value of ['http://login.example.test/session', 'https://other.example.test/session', 'https://user:pass@login.example.test/session',
    'https://login.example.test/logout', 'https://login.example.test/items/1/delete']) {
    assert.equal(sameOriginHttpsUrl(value, base), undefined, value)
  }
  const account = { ...baseAccount, id: 'a' } as Account
  let current = 'fixture-secret'
  const credential = readVerifiedCredential(account, () => current)
  assert.equal(credential.secret, 'fixture-secret')
  credential.verify()
  current = 'changed-secret'
  assert.throws(() => credential.verify(), { errorCode: 'web_login_revoked' })
  assert.throws(() => readVerifiedCredential(account, () => { throw new Error('binding changed') }), { errorCode: 'web_login_revoked' })
  const secret = 'fake&=+secret-value'
  assert.throws(() => assertNoSecretEcho('prefix ' + encodeURIComponent(secret), [secret]), { errorCode: 'web_login_secret' })
  assert.throws(() => assertNoSecretEcho('prefix ' + secret, [secret]), { errorCode: 'web_login_secret' })
  assert.doesNotThrow(() => assertNoSecretEcho('business report only', [secret]))
})

test('Self-created temporary profiles only clean expired owned directories and keep active instances and foreign directories', async t => {
  const base = await mkdtemp(join(tmpdir(), 'octoday-w02-profiles-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const active = await createOwnedProfile({ baseDir: base })
  assert.equal(existsSync(active.path), true)
  const staleDir = join(base, 'octoday-web-login-stale')
  await mkdir(staleDir)
  await writeFile(staleDir + '.octoday-owner.json', JSON.stringify({
    kind: 'octoday-browser-login-profile', version: 1, token: 'stale-token', pid: 9_999_999, createdAt: Date.now() - 10_000,
  }))
  const foreignDir = join(base, 'octoday-web-login-foreign')
  await mkdir(foreignDir)
  const userDir = join(base, 'user-browser-profile')
  await mkdir(userDir)
  assert.deepEqual(listOwnedProfiles(base).sort(), [active.path.split(/[\\/]/).at(-1), 'octoday-web-login-stale'].sort())
  const swept = await sweepStaleProfiles({ baseDir: base })
  assert.deepEqual(swept.removed, ['octoday-web-login-stale'])
  assert.equal(existsSync(staleDir), false)
  assert.equal(existsSync(staleDir + '.octoday-owner.json'), false)
  assert.equal(existsSync(active.path), true)
  assert.equal(existsSync(foreignDir), true)
  assert.equal(existsSync(userDir), true)
  assert.equal(await active.release(), true)
  assert.equal(existsSync(active.path), false)
  assert.equal(existsSync(active.path + '.octoday-owner.json'), false)
  const remaining = await sweepStaleProfiles({ baseDir: base })
  assert.equal(remaining.removed.length, 0)
  assert.equal(existsSync(foreignDir), true)
  assert.equal(existsSync(userDir), true)
})

test('Browser discovery and capability endpoints do not leak policy exceptions', () => {
  const capability = browserLoginCapability()
  assert.equal(typeof capability.admitted, 'boolean')
  assert.ok(Array.isArray(capability.browsers))
  assert.ok(capability.browsers.every(browser => browser.name === 'chrome' || browser.name === 'edge'))
  assert.ok(!JSON.stringify(capability).includes('ignoreHTTPSErrors'))
  assert.ok(!JSON.stringify(capability).includes('no-proxy-server'))
})

test('Error codes include browser-login entry and manual-verification classification', () => {
  for (const code of ['web_login_disabled', 'web_login_browser_missing', 'web_login_rules', 'web_login_identity',
    'web_login_verification', 'web_login_verification_timeout', 'web_login_verification_cancelled', 'web_login_browser'] as const) {
    assert.ok(HttpError.coded(502, code).errorCode === code)
  }
})

test('Missing browsers fail fast and reclaim self-created temporary profiles', async () => {
  const previous = process.env.OCTODAY_BROWSER_LOGIN
  process.env.OCTODAY_BROWSER_LOGIN = 'synthetic'
  configureBrowserLoginTestPolicy({ launch: { executablePath: join(tmpdir(), 'octoday-w02-missing-browser.exe') } })
  try {
    const account = { ...baseAccount, id: 'missing-browser' } as Account
    const started = performance.now()
    await assert.rejects(() => readBrowserLoginPage(account, account.webLogin!.target, () => 'fixture-password', new AbortController().signal),
      { errorCode: 'web_login_browser_missing' })
    assert.ok(performance.now() - started < 2000)
  } finally {
    resetBrowserLoginTestPolicy()
    if (previous === undefined) delete process.env.OCTODAY_BROWSER_LOGIN
    else process.env.OCTODAY_BROWSER_LOGIN = previous
  }
})
