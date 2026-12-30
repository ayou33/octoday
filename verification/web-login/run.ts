// W01 technical verification for the dynamic web-login path.
// Self-contained: synthetic HTTPS site, synthetic credentials, isolated temporary browser profile,
// random loopback port and no production code path. Run: node verification/web-login/run.ts
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type BrowserServer, type Page } from 'playwright-core'
import { createLocalCa, issueServiceCertificate } from '../../server/collaboration/tls.ts'

const HOST = 'login.example.test'
const USER = 'w01-user@example.test'
const MISMATCH_USER = 'w01-other@example.test'
const PASSWORD = 'W01-SYNTH-PASS-9f3a'
const REPORT_MARKER = 'W01-REPORT-42'
const OTP = 'W01-OTP-000000'
const BROWSERS: Record<string, string> = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
}

type Failure = { code: string; message: string }
class LoginFailure extends Error {
  code: string
  constructor(code: string, message = code) { super(message); this.code = code }
}

function delay(ms: number) { return new Promise(resolve => setTimeout(resolve, ms)) }
function originOf(value: string) { try { return new URL(value).origin } catch { return '' } }

export function formHtml(mode: string, action = '/session') {
  return `<form method="post" action="${action}">` +
    `<input type="hidden" name="mode" value="${mode}">` +
    '<input type="email" name="username" autocomplete="username">' +
    '<input type="password" name="password" autocomplete="current-password">' +
    '<button type="submit">Sign in</button></form>'
}

function loginPage(message: string) {
  return `<!doctype html><html><body><h1>Sign in</h1><p data-error>${message}</p>${formHtml('ok')}</body></html>`
}

function dynamicShell(mode: string) {
  return `<!doctype html><html><body><div id="app">Loading…</div><script src="/app.js?mode=${mode}"></script></body></html>`
}

function reportShell(identity: string) {
  return `<!doctype html><html><body><div id="root">Loading…</div>` +
    `<script src="/report.js?identity=${encodeURIComponent(identity)}"></script></body></html>`
}

type Fixture = Awaited<ReturnType<typeof startFixture>>

async function startFixture() {
  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: HOST, dnsNames: [HOST] })
  const hits = { posts: 0, reports: 0, cross: 0, verifies: 0, challengePages: 0 }
  const sessions = new Map<string, { verified: boolean }>()
  let sessionSeq = 0
  let port = 0
  const absoluteOrigin = () => `https://${HOST}:${port}`
  const cookiesOf = (header: string | undefined) => Object.fromEntries((header ?? '').split(';').map(part => part.trim().split('='))
    .filter(part => part.length === 2).map(([key, value]) => [key, value]))
  const reply = (res: import('node:http').ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
    res.end(body)
  }
  const sessionOf = (header: string | undefined) => {
    const sid = cookiesOf(header).w01_session
    return sid ? { sid, session: sessions.get(sid) } : undefined
  }

  const server: Server = createServer({ cert: leaf.certPem, key: leaf.keyPem }, async (req, res) => {
    const url = new URL(req.url ?? '/', absoluteOrigin())
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end() }
    if (url.pathname === '/static') return reply(res, 200, `<!doctype html><html><body>${formHtml('ok')}</body></html>`)
    if (url.pathname === '/dynamic') return reply(res, 200, dynamicShell(url.searchParams.get('mode') ?? 'ok'))
    if (url.pathname === '/app.js') {
      const mode = url.searchParams.get('mode') ?? 'ok'
      const action = mode === 'crossform' ? `http://127.0.0.1:${port}/session` : '/session'
      const script = mode === 'ambiguous'
        ? `setTimeout(() => { document.getElementById('app').innerHTML = ${JSON.stringify('<h2>Sign in</h2>' + formHtml('ok') + formHtml('ok'))} }, 120)`
        : `setTimeout(() => { document.getElementById('app').innerHTML = ${JSON.stringify('<h2>Sign in</h2>' + formHtml(mode, action))} }, 120)`
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(script)
    }
    if (url.pathname === '/report.js') {
      const identity = url.searchParams.get('identity') || USER
      const script = `setTimeout(() => { document.getElementById('root').innerHTML = ` +
        `${JSON.stringify(`<main id="report" data-report data-success="W01-SUCCESS" data-identity="${identity}"><h1>Signed in as ${identity}</h1><p>${REPORT_MARKER} synthetic business content</p></main>`)} }, 150)`
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(script)
    }
    if (url.pathname === '/report') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session?.verified) return reply(res, 200, loginPage('Sign in to continue'))
      hits.reports++
      return reply(res, 200, reportShell(USER))
    }
    if (url.pathname === '/identity-mismatch') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session?.verified) return reply(res, 200, loginPage('Sign in to continue'))
      return reply(res, 200, reportShell(MISMATCH_USER))
    }
    if (url.pathname === '/challenge') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session) return reply(res, 200, loginPage('Sign in to continue'))
      hits.challengePages++
      return reply(res, 200, '<!doctype html><html><body><section data-manual-verification>' +
        '<h2>Manual verification required</h2><p>Enter the code sent to your synthetic device.</p>' +
        `<input name="verification_code" autocomplete="one-time-code"><button type="button">Waiting for user</button></section>` +
        `<script>const t = setInterval(async () => { const r = await fetch('/challenge-status'); const d = await r.json(); if (d.verified) { clearInterval(t); location.href = '/report' } }, 100)</script></body></html>`)
    }
    if (url.pathname === '/challenge-status') {
      const current = sessionOf(req.headers.cookie)
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      return res.end(JSON.stringify({ verified: current?.session?.verified ?? false }))
    }
    if (url.pathname === '/challenge-ui') {
      const current = sessionOf(req.headers.cookie)
      if (!current?.session) return reply(res, 200, loginPage('Sign in to continue'))
      return reply(res, 200, '<!doctype html><html><body><h1>Synthetic user verification</h1>' +
        '<form method="post" action="/challenge-verify"><input name="verification_code" autocomplete="one-time-code"><button type="submit">Verify</button></form></body></html>')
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
      const ok = data.get('username') === USER && data.get('password') === PASSWORD
      if (!ok) return reply(res, 200, loginPage('Invalid username or password'))
      if (mode === 'cross') {
        res.writeHead(303, { Location: `http://127.0.0.1:${port}/cross-destination`, 'Cache-Control': 'no-store' })
        return res.end()
      }
      if (mode === 'login200') return reply(res, 200, loginPage('Please sign in again'))
      if (mode === 'error200') return reply(res, 200, '<!doctype html><html><body><main data-error>Invalid username or password</main></body></html>')
      const sid = `W01-SESSION-${++sessionSeq}-7c1e`
      sessions.set(sid, { verified: mode !== 'challenge' })
      const location = mode === 'identity' ? '/identity-mismatch' : mode === 'challenge' ? '/challenge' : '/report'
      res.writeHead(303, {
        Location: location, 'Cache-Control': 'no-store',
        'Set-Cookie': `w01_session=${sid}; Secure; HttpOnly; SameSite=Lax; Path=/`,
      })
      return res.end()
    }
    if (url.pathname === '/cross-destination') {
      hits.cross++
      return reply(res, 200, '<main>cross origin destination</main>')
    }
    reply(res, 404, '<main>not found</main>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  return {
    server, hits, port, origin: absoluteOrigin(),
    rawDynamicShell: dynamicShell('ok'),
    stop: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

type Outcome = {
  url: string
  hasPassword: boolean
  hasManual: boolean
  hasError: boolean
  errorText: string
  identity: string | null
  identityText: string
  reportText: string
}

async function readOutcome(page: Page): Promise<Outcome> {
  return page.evaluate(() => {
    const identityElement = document.querySelector('[data-identity]')
    const reportElement = document.querySelector('[data-report]')
    return {
      url: location.href,
      hasPassword: !!document.querySelector('input[type="password"]'),
      hasManual: !!document.querySelector('[data-manual-verification]'),
      hasError: !!document.querySelector('[data-error]'),
      errorText: document.querySelector('[data-error]')?.textContent?.trim() ?? '',
      identity: identityElement?.getAttribute('data-identity') ?? null,
      identityText: identityElement?.textContent?.trim() ?? '',
      reportText: reportElement?.textContent?.trim() ?? '',
    }
  })
}

type FormInfo = {
  method: string
  action: string
  passwords: { name: string; autocomplete: string }[]
  users: { name: string; type: string }[]
  challenge: boolean
  hidden: { name: string; value: string }[]
}

async function readForms(page: Page): Promise<{ forms: FormInfo[]; manual: boolean }> {
  return page.evaluate(() => {
    const forms = Array.from(document.querySelectorAll('form')).map(form => {
      const inputs = Array.from(form.querySelectorAll('input')) as HTMLInputElement[]
      const passwords = inputs.filter(input => input.type === 'password')
      const users = inputs.filter(input => input.type === 'email' || input.type === 'text')
      return {
        method: (form.getAttribute('method') ?? 'get').toLowerCase(),
        action: (form as HTMLFormElement).action,
        passwords: passwords.map(input => ({ name: input.name, autocomplete: input.autocomplete })),
        users: users.map(input => ({ name: input.name, type: input.type })),
        challenge: inputs.some(input => /captcha|one-time-code|otp|verification_code/i.test(input.name + ' ' + input.autocomplete)),
        hidden: inputs.filter(input => input.type === 'hidden').map(input => ({ name: input.name, value: input.value })),
      }
    })
    return { forms, manual: !!document.querySelector('[data-manual-verification]') }
  })
}

type ReadOptions = {
  target: string
  origin: string
  username: string
  password: string
  authorize: () => boolean
  signal?: AbortSignal
  challengeTimeoutMs?: number
  simulateManualVerify?: (context: BrowserContext, page: Page) => Promise<void>
  onState?: (state: string, data?: Record<string, unknown>) => void
  onProbe?: (state: string) => Promise<void>
  keepOpen?: boolean
}

type ReadSuccess = {
  text: string
  identity: string
  elapsedMs: number
  states: string[]
  blockedRequests: string[]
  context?: BrowserContext
}

async function browserLogin(browser: Browser, options: ReadOptions): Promise<ReadSuccess> {
  const { target, origin, username, password, authorize, signal } = options
  const challengeTimeoutMs = options.challengeTimeoutMs ?? 120_000
  const states: string[] = []
  const blockedRequests: string[] = []
  const started = performance.now()
  let context: BrowserContext | undefined
  let closing: Promise<void> | undefined
  let succeeded = false
  const emit = (state: string, data?: Record<string, unknown>) => { states.push(state); options.onState?.(state, data) }
  const ensureAuthorized = () => {
    if (signal?.aborted) throw new LoginFailure('cancelled')
    if (!authorize()) throw new LoginFailure('revoked')
  }
  const closeContext = () => {
    if (!context) return Promise.resolve()
    closing ??= context.close().catch(() => {})
    return closing
  }
  const onAbort = () => { void closeContext() }
  signal?.addEventListener('abort', onAbort, { once: true })
  ensureAuthorized()
  try {
    context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block', acceptDownloads: false, locale: 'en-US' })
    emit('context_created')
    await context.route('**/*', route => {
      const raw = route.request().url()
      if (raw.startsWith('data:') || raw.startsWith('blob:') || raw === 'about:blank') return route.continue()
      if (originOf(raw) !== origin) {
        blockedRequests.push(route.request().method() + ' ' + raw)
        return route.abort('blockedbyclient')
      }
      return route.continue()
    })
    const page = await context.newPage()
    page.on('dialog', dialog => void dialog.dismiss().catch(() => {}))
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 8000 })
    emit('page_loaded')
    await options.onProbe?.('page_loaded')
    await page.waitForFunction(() => !!document.querySelector('form'), { timeout: 5000 }).catch(() => {})
    let inspected = await readForms(page)
    if (inspected.manual) {
      // A captcha or other challenge before submitting credentials is outside the automated fill path.
      throw new LoginFailure('verification_required_before_login')
    }
    const forms = inspected.forms
    const valid = forms.filter(form => form.method === 'post' && form.passwords.length === 1 && form.users.length === 1 &&
      !form.challenge && form.passwords[0].autocomplete !== 'new-password' && originOf(form.action) === origin)
    if (!valid.length) {
      const crossForm = forms.some(form => form.passwords.length === 1 && originOf(form.action) !== origin)
      throw new LoginFailure(crossForm ? 'cross_origin_form' : 'form_not_found')
    }
    if (valid.length > 1) throw new LoginFailure('ambiguous_form')
    const form = valid[0]
    const userField = form.users[0].name
    const passwordField = form.passwords[0].name
    ensureAuthorized()
    await page.locator(`input[name="${userField}"]`).first().fill(username)
    await page.locator(`input[name="${passwordField}"]`).first().fill(password)
    assert.equal(await page.locator(`input[name="${userField}"]`).first().inputValue(), username)
    assert.equal(await page.locator(`input[name="${passwordField}"]`).first().inputValue(), password)
    emit('filled')
    ensureAuthorized()
    emit('submitting')
    const navigation = page.waitForEvent('domcontentloaded', { timeout: 6000 }).catch(() => null)
    const responsePromise = page.waitForResponse(response => response.request().isNavigationRequest() && response.request().method() === 'POST', { timeout: 8000 }).catch(() => null)
    await page.locator('form button[type="submit"], form input[type="submit"]').first().click()
    const postResponse = await responsePromise
    const locationHeader = postResponse?.headers()['location']
    if (locationHeader && originOf(new URL(locationHeader, postResponse!.url()).href) !== origin) {
      throw new LoginFailure('cross_origin_navigation')
    }
    await navigation
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {})
    emit('submitted', { status: postResponse?.status() ?? 0 })
    await options.onProbe?.('submitted')
    if (page.url().startsWith('chrome-error://')) throw new LoginFailure('navigation_failed')
    if (originOf(page.url()) !== origin) throw new LoginFailure('cross_origin_navigation')
    await page.waitForFunction(() => document.readyState !== 'loading' && !!document.querySelector(
      '[data-manual-verification], [data-identity], [data-report], input[type="password"], [data-error]'), { timeout: 5000 }).catch(() => {})
    let outcome = await readOutcome(page)
    if (outcome.hasManual) {
      emit('waiting_user_verification')
      const waitStart = performance.now()
      if (options.simulateManualVerify) {
        const simulate = options.simulateManualVerify(context, page)
        void simulate.catch(() => {})
      }
      let closedEarly = false
      page.once('close', () => { closedEarly = true })
      for (;;) {
        if (signal?.aborted) throw new LoginFailure('cancelled')
        if (!authorize()) throw new LoginFailure('revoked')
        if (closedEarly || page.isClosed()) throw new LoginFailure('window_closed')
        const current = await readOutcome(page).catch(() => null)
        if (current && !current.hasManual && (current.hasPassword || current.hasError || current.identity !== null || current.reportText)) {
          outcome = current
          emit('manual_verification_completed', { waitedMs: Math.round(performance.now() - waitStart) })
          break
        }
        if (performance.now() - waitStart >= challengeTimeoutMs) throw new LoginFailure('manual_verification_timeout')
        await delay(50)
      }
    }
    if (originOf(page.url()) !== origin) throw new LoginFailure('cross_origin_navigation')
    if (outcome.hasPassword) throw new LoginFailure('login_form_or_page_200')
    if (outcome.hasError) throw new LoginFailure('error_page_200')
    if (outcome.identity === null) throw new LoginFailure('missing_identity')
    if (outcome.identity !== username) throw new LoginFailure('identity_mismatch')
    if (!outcome.reportText) {
      await page.waitForFunction(() => (document.querySelector('[data-report]')?.textContent ?? '').trim().length > 0, { timeout: 5000 }).catch(() => {})
      outcome = await readOutcome(page)
    }
    if (!outcome.reportText) throw new LoginFailure('missing_business_content')
    if (outcome.identity !== username) throw new LoginFailure('identity_mismatch')
    const cookieValue = (await context.cookies()).find(cookie => cookie.name === 'w01_session')?.value ?? ''
    if (outcome.reportText.includes(password) || (cookieValue && outcome.reportText.includes(cookieValue))) {
      throw new LoginFailure('secret_echo')
    }
    ensureAuthorized()
    emit('delivering')
    await options.onProbe?.('delivering')
    succeeded = true
    return {
      text: outcome.reportText, identity: outcome.identity, elapsedMs: performance.now() - started,
      states, blockedRequests, context: options.keepOpen ? context : undefined,
    }
  } catch (error) {
    if (signal?.aborted) throw new LoginFailure('cancelled')
    if (!authorize()) throw new LoginFailure('revoked')
    if (error instanceof LoginFailure) throw error
    throw new LoginFailure('browser_error', error instanceof Error ? error.message : String(error))
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (!options.keepOpen || !succeeded) await closeContext()
  }
}

// Process and resource helpers (Windows PowerShell). Only read-only snapshots and owned-process cleanup.
type BrowserProcess = { ProcessId: number; ParentProcessId: number; Name: string; WorkingSetSize: number; CommandLine?: string }

function listProcesses(name: 'chrome.exe' | 'msedge.exe'): BrowserProcess[] {
  const script = `Get-CimInstance Win32_Process -Filter "Name='${name}'" | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Compress`
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 10000 }).trim()
  if (!out) return []
  const parsed = JSON.parse(out)
  return Array.isArray(parsed) ? parsed : [parsed]
}

function sampleTree(rootPid: number, name: 'chrome.exe' | 'msedge.exe') {
  const processes = listProcesses(name)
  const children = new Map<number, BrowserProcess[]>()
  for (const process of processes) {
    const list = children.get(process.ParentProcessId) ?? []
    list.push(process)
    children.set(process.ParentProcessId, list)
  }
  const seen = new Set<number>()
  const stack = [rootPid]
  while (stack.length) {
    const pid = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    for (const child of children.get(pid) ?? []) stack.push(child.ProcessId)
  }
  const tree = processes.filter(process => seen.has(process.ProcessId))
  return {
    count: tree.length,
    workingSetBytes: tree.reduce((sum, process) => sum + Number(process.WorkingSetSize || 0), 0),
    pids: tree.map(process => process.ProcessId),
  }
}

function pidAlive(pid: number) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

async function waitPidGone(pid: number, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true
    await delay(100)
  }
  return !pidAlive(pid)
}

function killOwnedProcessTree(pid: number, marker: string, name: 'chrome.exe' | 'msedge.exe') {
  if (pidAlive(pid)) {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 8000 })
  }
  const escaped = marker.replace(/'/g, "''")
  const script = `Get-CimInstance Win32_Process -Filter "Name='${name}'" | Where-Object { $_.CommandLine -like '*${escaped}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore', timeout: 10000 })
}

type BrowserHandle = {
  server: BrowserServer
  browser: Browser
  pid: number
  version: string
  launchMs: number
  userDataDir: string
  close: () => Promise<void>
}

async function launchBrowser(executablePath: string): Promise<BrowserHandle> {
  const started = performance.now()
  const server = await chromium.launchServer({
    executablePath, headless: true,
    args: ['--no-first-run', '--no-proxy-server', '--disable-background-networking', '--disable-component-update',
      `--host-resolver-rules=MAP ${HOST} 127.0.0.1`],
  })
  const browser = await chromium.connect(server.wsEndpoint())
  const launchMs = performance.now() - started
  const version = browser.version()
  const pid = server.process().pid ?? 0
  const userDataDir = server.process().spawnargs.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ?? ''
  return {
    server, browser, pid, version, launchMs, userDataDir,
    close: async () => {
      await browser.close().catch(() => {})
      await server.close().catch(() => {})
      await waitPidGone(pid, 3000)
    },
  }
}

type ScenarioResult = { name: string; outcome: 'pass' | 'fail'; detail: string }

async function expectFailure(run: () => Promise<unknown>, expected: string[]): Promise<{ code: string; detail: string }> {
  try {
    await run()
  } catch (error) {
    if (error instanceof LoginFailure && expected.includes(error.code)) return { code: error.code, detail: error.message }
    throw error
  }
  throw new Error('expected failure but read succeeded')
}

async function runSuite(name: string, executablePath: string) {
  const fixture = await startFixture()
  const scenarios: ScenarioResult[] = []
  const record = async (scenarioName: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn()
      scenarios.push({ name: scenarioName, outcome: 'pass', detail })
      console.log(`  PASS ${scenarioName}: ${detail}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      scenarios.push({ name: scenarioName, outcome: 'fail', detail: message })
      console.error(`  FAIL ${scenarioName}: ${message}`)
      throw error
    }
  }
  let handle: BrowserHandle | undefined
  const summary: Record<string, unknown> = { browser: name, executablePath }
  try {
    if (!existsSync(executablePath)) throw new Error(`browser missing: ${executablePath}`)
    // Launch failure path before the main browser handle.
    const launchFailureStart = performance.now()
    let launchFailureMs = 0
    let launchFailureMessage = ''
    try {
      const missing = await chromium.launchServer({ executablePath: join(tmpdir(), 'octoday-w01-missing-browser.exe'), headless: true })
      await missing.close()
      throw new Error('missing browser unexpectedly launched')
    } catch (error) {
      launchFailureMs = performance.now() - launchFailureStart
      launchFailureMessage = error instanceof Error ? error.message.split('\n')[0].slice(0, 120) : String(error)
    }
    await record('launch_failure', async () => {
      assert.ok(launchFailureMs < 3000, `launch failure took ${Math.round(launchFailureMs)}ms`)
      return `rejected in ${Math.round(launchFailureMs)}ms: ${launchFailureMessage}`
    })

    handle = await launchBrowser(executablePath)
    summary.version = handle.version
    summary.launchMs = Math.round(handle.launchMs)
    summary.tempProfile = {
      outsideProject: !handle.userDataDir.toLowerCase().startsWith('z:'),
      playwrightTempProfile: /playwright_/i.test(handle.userDataDir),
    }
    const baseTarget = `${fixture.origin}/dynamic?mode=ok`
    const targetFor = (mode: string) => `${fixture.origin}/dynamic?mode=${mode}`
    const allowed = () => true

    await record('dynamic_requires_js', async () => {
      assert.ok(!fixture.rawDynamicShell.includes('<form') && fixture.rawDynamicShell.includes('<script'))
      const login = await browserLogin(handle!.browser, { target: baseTarget, origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed })
      assert.ok(login.text.includes(REPORT_MARKER))
      return 'raw HTML has no form or report; rendered page has login form and report'
    })

    const timing: number[] = []
    await record('dynamic_login_success', async () => {
      for (let index = 0; index < 3; index++) {
        const login = await browserLogin(handle!.browser, { target: baseTarget, origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed })
        assert.ok(login.text.includes(REPORT_MARKER) && login.identity === USER)
        assert.ok(!login.text.includes(PASSWORD) && !login.text.includes('W01-SESSION'))
        timing.push(Math.round(login.elapsedMs))
      }
      return `3 reads ok; text=${REPORT_MARKER}; identity=${USER}; elapsedMs=${timing.join(',')}`
    })
    summary.readMs = timing

    await record('static_login_200_not_success', async () => {
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: targetFor('login200'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed }), ['login_form_or_page_200'])
      return `rejected: ${failure.code}; contexts=${handle!.browser.contexts().length}`
    })
    await record('error_page_200_not_success', async () => {
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: targetFor('error200'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed }), ['error_page_200'])
      return `rejected: ${failure.code}`
    })
    await record('wrong_password_rejected', async () => {
      const before = fixture.hits.posts
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: baseTarget, origin: fixture.origin, username: USER, password: 'W01-WRONG-PASS', authorize: allowed }), ['error_page_200', 'login_form_or_page_200'])
      assert.ok(fixture.hits.posts > before)
      return `rejected: ${failure.code}; posts=${fixture.hits.posts - before}`
    })
    await record('cross_origin_redirect_rejected', async () => {
      const crossBefore = fixture.hits.cross
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: targetFor('cross'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed }), ['cross_origin_navigation', 'navigation_failed'])
      assert.equal(fixture.hits.cross, crossBefore, 'cross-origin destination was reached')
      return `rejected: ${failure.code}; crossDestinationHits=${fixture.hits.cross - crossBefore}`
    })
    await record('cross_origin_form_rejected', async () => {
      const postsBefore = fixture.hits.posts
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: targetFor('crossform'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed }), ['cross_origin_form'])
      assert.equal(fixture.hits.posts, postsBefore)
      return `rejected before fill/submit: ${failure.code}; postsUnchanged=true`
    })
    await record('ambiguous_form_rejected', async () => {
      const postsBefore = fixture.hits.posts
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: targetFor('ambiguous'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed }), ['ambiguous_form'])
      assert.equal(fixture.hits.posts, postsBefore)
      return `rejected: ${failure.code}; postsUnchanged=true`
    })
    await record('identity_mismatch_rejected', async () => {
      const failure = await expectFailure(() => browserLogin(handle!.browser, { target: targetFor('identity'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed }), ['identity_mismatch'])
      return `success marker present but rejected: ${failure.code}`
    })
    await record('manual_verification_success', async () => {
      let waitedMs = 0
      const states: string[] = []
      const login = await browserLogin(handle!.browser, {
        target: targetFor('challenge'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed,
        challengeTimeoutMs: 5000,
        onState: (state, data) => { states.push(state); if (state === 'manual_verification_completed') waitedMs = Number(data?.waitedMs ?? 0) },
        simulateManualVerify: async (context) => {
          await delay(250)
          const userPage = await context.newPage()
          await userPage.goto(`${fixture.origin}/challenge-ui`, { waitUntil: 'domcontentloaded' })
          await userPage.locator('input[name="verification_code"]').fill(OTP)
          await Promise.all([
            userPage.waitForResponse(response => response.url().endsWith('/challenge-verify')),
            userPage.locator('button[type="submit"]').click(),
          ])
          await userPage.close()
        },
      })
      assert.ok(login.text.includes(REPORT_MARKER))
      assert.ok(states.includes('waiting_user_verification') && states.includes('manual_verification_completed'))
      assert.ok(fixture.hits.verifies >= 1)
      return `resumed after user verification; waitedMs=${waitedMs}; states=${states.filter(s => s !== 'filled' && s !== 'submitting').join('>')}`
    })
    await record('manual_verification_timeout', async () => {
      let waitingAt = 0
      const failure = await expectFailure(() => browserLogin(handle!.browser, {
        target: targetFor('challenge'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed,
        challengeTimeoutMs: 700,
        onState: state => { if (state === 'waiting_user_verification') waitingAt = performance.now() },
      }), ['manual_verification_timeout'])
      const elapsed = Math.round(performance.now() - waitingAt)
      assert.ok(elapsed >= 650 && elapsed < 2500, `timeout elapsed ${elapsed}ms`)
      assert.equal(handle!.browser.contexts().length, 0)
      return `rejected: ${failure.code}; timeoutMeasuredMs=${elapsed}; contexts=0`
    })
    await record('manual_verification_cancel', async () => {
      const controller = new AbortController()
      let waitingAt = 0
      const result = expectFailure(() => browserLogin(handle!.browser, {
        target: targetFor('challenge'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed,
        challengeTimeoutMs: 5000, signal: controller.signal,
        onState: state => { if (state === 'waiting_user_verification') { waitingAt = performance.now(); setTimeout(() => controller.abort(), 300) } },
      }), ['cancelled'])
      const failure = await result
      const elapsed = Math.round(performance.now() - waitingAt)
      assert.ok(elapsed < 2000, `cancel elapsed ${elapsed}ms`)
      assert.equal(handle!.browser.contexts().length, 0)
      return `cancelled: ${failure.code}; cancelLatencyMs=${elapsed}; contexts=0`
    })
    await record('manual_verification_window_closed', async () => {
      let waitingAt = 0
      const failure = await expectFailure(() => browserLogin(handle!.browser, {
        target: targetFor('challenge'), origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed,
        challengeTimeoutMs: 5000,
        onState: state => { if (state === 'waiting_user_verification') waitingAt = performance.now() },
        simulateManualVerify: async (_context, page) => {
          await delay(250)
          await page.close()
        },
      }), ['window_closed'])
      const elapsed = Math.round(performance.now() - waitingAt)
      assert.equal(handle!.browser.contexts().length, 0)
      return `rejected: ${failure.code}; detectMs=${elapsed}; contexts=0`
    })
    await record('permission_revoke_before_submit', async () => {
      let allowedNow = true
      const postsBefore = fixture.hits.posts
      const failure = await expectFailure(() => browserLogin(handle!.browser, {
        target: baseTarget, origin: fixture.origin, username: USER, password: PASSWORD,
        authorize: () => allowedNow,
        onState: state => { if (state === 'filled') allowedNow = false },
      }), ['revoked'])
      assert.equal(fixture.hits.posts, postsBefore)
      assert.equal(handle!.browser.contexts().length, 0)
      return `rejected: ${failure.code}; postsUnchanged=true; contexts=0`
    })
    await record('session_isolation_between_contexts', async () => {
      const first = await browserLogin(handle!.browser, {
        target: baseTarget, origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed, keepOpen: true,
      })
      const contextA = first.context!
      try {
        const cookiesA = await contextA.cookies()
        assert.ok(cookiesA.some(cookie => cookie.name === 'w01_session'))
        const httpContext = await handle!.browser.newContext({ ignoreHTTPSErrors: true })
        try {
          const cookiesBefore = await httpContext.cookies()
          assert.equal(cookiesBefore.length, 0)
          const otherPage = await httpContext.newPage()
          await otherPage.goto(`${fixture.origin}/report`, { waitUntil: 'domcontentloaded' })
          const body = await otherPage.locator('body').innerText()
          assert.ok(!body.includes(REPORT_MARKER))
          assert.ok(await otherPage.locator('input[type="password"]').count() === 1)
          return `context B cookies=0; /report returned login page; context A session stayed isolated`
        } finally {
          await httpContext.close()
        }
      } finally {
        await contextA.close()
      }
    })

    // Resource probe: sample the browser process tree at launch, during login and after cleanup.
    const processName = name === 'edge' ? 'msedge.exe' : 'chrome.exe'
    let launchSample = sampleTree(handle.pid, processName)
    const samples: { state: string; count: number; workingSetMB: number }[] = [
      { state: 'after_launch', count: launchSample.count, workingSetMB: Math.round(launchSample.workingSetBytes / 1048576 * 10) / 10 },
    ]
    const probe = await browserLogin(handle.browser, {
      target: baseTarget, origin: fixture.origin, username: USER, password: PASSWORD, authorize: allowed,
      onProbe: async state => {
        const sample = sampleTree(handle!.pid, processName)
        samples.push({ state, count: sample.count, workingSetMB: Math.round(sample.workingSetBytes / 1048576 * 10) / 10 })
      },
    })
    assert.ok(probe.text.includes(REPORT_MARKER))
    const idleSample = sampleTree(handle.pid, processName)
    samples.push({ state: 'after_context_close', count: idleSample.count, workingSetMB: Math.round(idleSample.workingSetBytes / 1048576 * 10) / 10 })
    summary.resources = {
      samples,
      peakProcesses: Math.max(...samples.map(sample => sample.count)),
      peakWorkingSetMB: Math.max(...samples.map(sample => sample.workingSetMB)),
    }
  } finally {
    let residualBeforeClose: Record<string, unknown> = {}
    if (handle) {
      const processName = name === 'edge' ? 'msedge.exe' : 'chrome.exe'
      residualBeforeClose = {
        treeBeforeClose: sampleTree(handle.pid, processName).count,
        contextsBeforeClose: handle.browser.contexts().length,
      }
      await handle.close()
      const gone = !pidAlive(handle.pid)
      let removed = !handle.userDataDir || !existsSync(handle.userDataDir)
      for (let attempt = 0; !removed && attempt < 10; attempt++) {
        await delay(200)
        removed = !handle.userDataDir || !existsSync(handle.userDataDir)
      }
      summary.cleanup = {
        rootPidGone: gone,
        userDataDirRemoved: removed,
        browserConnectedAfterClose: handle.browser.isConnected(),
        ...residualBeforeClose,
      }
      if (!gone || !removed) {
        // Only our own launched browser/profile are cleaned here.
        killOwnedProcessTree(handle.pid, handle.userDataDir, processName)
        if (handle.userDataDir && existsSync(handle.userDataDir)) await rm(handle.userDataDir, { recursive: true, force: true }).catch(() => {})
        summary.cleanup.manualCleanupApplied = true
      }
    }
    await fixture.stop()
  }
  summary.scenarios = scenarios
  return summary
}

// Abrupt parent exit check: child launches a browser, records pid/profile, exits without closing.
async function abruptExitCheck(executablePath: string) {
  const dir = await mkdtemp(join(tmpdir(), 'octoday-w01-'))
  const recordPath = join(dir, 'child.json')
  let pid = 0
  let userDataDir = ''
  try {
    const child = spawn(process.execPath, [import.meta.filename, '--child-exit', executablePath, recordPath], { stdio: 'ignore' })
    await new Promise<void>((resolve, reject) => {
      child.once('exit', () => resolve())
      child.once('error', reject)
    })
    await delay(1500)
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as { pid: number; userDataDir: string }
    pid = record.pid
    userDataDir = record.userDataDir
    const alive = pidAlive(pid)
    const profileExists = userDataDir ? existsSync(userDataDir) : false
    const processName = executablePath.toLowerCase().includes('msedge') ? 'msedge.exe' : 'chrome.exe'
    const commandLineAlive = listProcesses(processName).filter(process => (process.CommandLine ?? '').includes(userDataDir)).length
    return { pid, aliveAfterExit: alive, profileExistsAfterExit: profileExists, matchingProcesses: commandLineAlive }
  } finally {
    if (pid || userDataDir) {
      const processName = executablePath.toLowerCase().includes('msedge') ? 'msedge.exe' : 'chrome.exe'
      killOwnedProcessTree(pid, userDataDir, processName)
      await delay(300)
      if (userDataDir && existsSync(userDataDir)) await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
    }
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function childExitMode(executablePath: string, recordPath: string) {
  const server = await chromium.launchServer({
    executablePath, headless: true,
    args: ['--no-first-run', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`],
  })
  await chromium.connect(server.wsEndpoint())
  const userDataDir = server.process().spawnargs.find(arg => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ?? ''
  await writeFile(recordPath, JSON.stringify({ pid: server.process().pid ?? 0, userDataDir }))
  process.exit(0)
}

if (process.argv.includes('--child-exit')) {
  const index = process.argv.indexOf('--child-exit')
  const executablePath = process.argv[index + 1]
  const recordPath = process.argv[index + 2]
  await childExitMode(executablePath, recordPath)
} else {
  const only = process.argv.find(arg => arg.startsWith('--browser='))?.split('=')[1]
  const names = only ? [only] : ['chrome', 'edge']
  const report: Record<string, unknown> = { environment: { platform: process.platform, node: process.version, playwrightCore: JSON.parse(await readFile(new URL('../../node_modules/playwright-core/package.json', import.meta.url), 'utf8')).version }, suites: [] as unknown[] }
  for (const name of names) {
    console.log(`== ${name} ==`)
    try {
      report.suites.push(await runSuite(name, BROWSERS[name]))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`suite ${name} failed: ${message}`)
      report.suites.push({ browser: name, error: message })
      process.exitCode = 1
    }
  }
  if (!only || only === 'chrome') {
    console.log('== abrupt parent exit ==')
    report.abruptParentExit = await abruptExitCheck(BROWSERS.chrome)
    console.log(JSON.stringify(report.abruptParentExit))
  }
  console.log('== summary ==')
  console.log(JSON.stringify(report, null, 2))
}
