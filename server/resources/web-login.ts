import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { parse, defaultTreeAdapter, type DefaultTreeAdapterMap } from 'parse5'
import { CookieJar } from 'tough-cookie'
import type { Account } from '../../shared/contracts.ts'
import type { HttpErrorCode } from '../../shared/http-errors.ts'
import { HttpError } from '../errors.ts'
import { extractHtmlDocument, type DocumentLink } from './url-document.ts'

type Configuration = Omit<Account, 'id'>
type Element = DefaultTreeAdapterMap['element']
type Reply = { status: number; html: string; json: string; noStore: boolean; cookies: string[]; location?: string }
type Exchange = (url: URL, cookie: string, signal: AbortSignal, body?: string, csrf?: string, referer?: string) => Promise<Reply>

export function loginSettings(account: Configuration, target?: string) {
  const cfg = account.webLogin
  if (account.type !== 'form' || !cfg?.target || !account.username.trim() || account.credentialSource !== 'saved'
    || (target !== undefined && cfg.target !== target)
    || ![cfg.login, cfg.submit, cfg.target].filter(Boolean).every(value => {
      const url = URL.parse(value)
      return url?.protocol === 'https:' && url.origin === new URL(account.origin).origin
        && !url.username && !url.password && !url.hash && !isIP(url.hostname) && !url.hostname.includes(':')
    })) throw HttpError.coded(400, 'web_login_invalid')
  if (cfg.detailPath && (!/^\/(?:[a-z0-9_-]+\/)+$/i.test(cfg.detailPath)
    || /\/(?:delete|remove|logout|signout|destroy|update|edit|create)\//i.test(cfg.detailPath))) throw HttpError.coded(400, 'web_detail_path')
  return cfg
}

export function authorizedDetail(account: Account, url: URL) {
  const prefix = account.webLogin?.detailPath
  if (!prefix || url.protocol !== 'https:' || url.origin !== account.origin || url.username || url.password || /[?#]/.test(url.href) ||
    !url.pathname.startsWith(prefix)) return false
  return /^(?:\d{1,18}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\/?$/i.test(url.pathname.slice(prefix.length))
}

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new Error('Web login unavailable')
}

type LoginCode = Extract<HttpErrorCode, `web_login_${string}`>
function fail(code: LoginCode): never { throw HttpError.coded(502, code) }

// Validate and pin a public address independently for every request.
const exchange: Exchange = async (url, cookie, signal, body, csrf, referer) => {
  const addresses = await lookup(url.hostname, { all: true })
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast')) fail('web_login_scope')
  const { address, family } = addresses[0]
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false, family, signal, lookup: (_host, _opts, done) => done(null, address, family),
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: body ? 'application/json, text/html;q=0.9' : 'text/html', 'Accept-Encoding': 'identity',
        ...(csrf && { 'X-CSRF-Token': csrf, 'X-Requested-With': 'XMLHttpRequest' }),
        ...(referer && { Referer: referer }), ...(cookie && { Cookie: cookie }),
        ...(body && { Origin: url.origin, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }),
      },
    }, res => {
      const chunks: Buffer[] = []
      let length = 0
      res.on('error', reject)
      res.on('data', (chunk: Buffer) => {
        length += chunk.length
        if (length > 8_000_000) res.destroy(HttpError.coded(502, 'web_login_size'))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        const html = /^text\/html\b/i.test(res.headers['content-type'] ?? '') ? Buffer.concat(chunks).toString('utf8') : ''
        const json = /^application\/(?:[\w.-]+\+)?json\b/i.test(res.headers['content-type'] ?? '') ? Buffer.concat(chunks).toString('utf8') : ''
        resolve({ status: res.statusCode ?? 0, html, json, noStore: /no-store/i.test(res.headers['cache-control'] ?? '') || res.headers.vary === '*', location: res.headers.location, cookies: res.headers['set-cookie'] ?? [] })
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}

function elements(root: DefaultTreeAdapterMap['node'], tag: string) {
  const stack = [root], result: Element[] = []
  while (stack.length) {
    const node = stack.pop()!
    if (defaultTreeAdapter.isElementNode(node) && node.tagName === tag) result.push(node)
    if ('childNodes' in node) for (const child of node.childNodes) stack.push(child)
  }
  return result.reverse()
}

const attr = (node: Element, name: string) => node.attrs.find(a => a.name === name)?.value ?? ''
const inputType = (node: Element) => attr(node, 'type').toLowerCase() || 'text'
const challenge = (node: Element) => /captcha|one-time-code|otp|verification_code/i.test(attr(node, 'name') + ' ' + attr(node, 'autocomplete'))

function sameOrigin(value: string, base: URL) {
  const url = URL.parse(value, base)
  if (!url || url.origin !== base.origin || url.protocol !== 'https:' || url.username || url.password ||
    url.href.length > 4096 || /(?:^|\/)(?:log[_-]?out|sign[_-]?out|delete|destroy|remove|unsubscribe)(?:\/|$)/i.test(url.pathname)) fail('web_login_scope')
  url.hash = ''
  return url
}

const loginPath = /(?:^|[\/_-])(?:log[_-]?in|sign[_-]?in|sessions?|authenticate|auth)(?:[\/._-]|$)/i
const otherAction = /register|registration|sign[_-]?up|reset|recover|forgot|change[_-]?password/i
function loginLink(doc: DefaultTreeAdapterMap['document'], base: URL, email: boolean) {
  const candidates = new Map<string, number>()
  for (const link of elements(doc, 'a')) {
    const href = attr(link, 'href')
    const url = URL.parse(href, base)
    if (!href || !url || url.origin !== base.origin || !loginPath.test(url.pathname) || otherAction.test(url.pathname)) continue
    const text = link.childNodes.map(n => defaultTreeAdapter.isTextNode(n) ? n.value : '').join(' ')
    const label = url.pathname + ' ' + text
    if (url.href === base.href || /oauth|sso|扫码|手机|sms|phone/i.test(label)) continue
    const score = /e-?mail|邮箱|邮件/i.test(label) && email ? 3 : /账号|账户|密码|account|password/i.test(label) ? 2 : 1
    candidates.set(url.href, Math.max(score, candidates.get(url.href) ?? 0))
  }
  const sorted = [...candidates].sort((a, b) => b[1] - a[1])
  if (!sorted.length || sorted[0][1] === sorted[1]?.[1]) fail('web_login_entry')
  return sameOrigin(sorted[0][0], base)
}

function loginForm(doc: DefaultTreeAdapterMap['document'], login: URL, configured: string, email: boolean) {
  const forms = elements(doc, 'form').flatMap(form => {
    if (attr(form, 'method').toLowerCase() !== 'post') return []
    const fields = elements(form, 'input').filter(n => !n.attrs.some(a => a.name === 'disabled'))
    const passwords = fields.filter(n => inputType(n) === 'password')
    const users = fields.filter(n => ['email', 'text'].includes(inputType(n)))
    if (passwords.length !== 1 || users.length !== 1 || attr(passwords[0], 'autocomplete') === 'new-password') return []
    const action = attr(form, 'action')
    if (otherAction.test(action)) return []
    const submit = sameOrigin(action || login.href, login)
    if (configured && submit.href !== new URL(configured).href) return []
    if (!configured && !loginPath.test(submit.pathname) && !loginPath.test(login.pathname)) return []
    return [{ fields, submit, userField: users[0], passwordField: passwords[0] }]
  })
  const preferred = forms.filter(f => (inputType(f.userField) === 'email') === email)
  const choices = preferred.length ? preferred : forms
  if (!choices.length) return
  ensure(choices.length === 1 && !elements(doc, 'base').length)
  const { fields, submit, userField, passwordField } = choices[0]
  ensure(!fields.some(n => challenge(n) || attr(n, 'form')))
  const user = attr(userField, 'name'), password = attr(passwordField, 'name')
  ensure(user && password && user !== password)
  const params = new URLSearchParams()
  for (const n of fields) {
    const key = attr(n, 'name')
    if (key && inputType(n) === 'hidden') {
      ensure(key !== user && key !== password && !/^_method$/i.test(key))
      params.append(key, attr(n, 'value'))
    }
  }
  const meta = new Map(elements(doc, 'meta').map(n => [attr(n, 'name').toLowerCase(), attr(n, 'content')]))
  const csrf = meta.get('csrf-token') || meta.get('_csrf')
  const key = meta.get('csrf-param') || meta.get('_csrf_parameter')
  if (csrf && key && !params.has(key)) {
    ensure(key !== user && key !== password && !/^_method$/i.test(key))
    params.set(key, csrf)
  }
  return { params, user, password, submit, csrf }
}

function loginResult(reply: Reply, submit: URL) {
  ensure([200, 201, 204, 302, 303].includes(reply.status))
  let location = reply.location
  if (reply.json) {
    const data = JSON.parse(reply.json)
    ensure(data && (data.success === true || data.ok === true || data.authenticated === true))
    location ??= data.redirect_url ?? data.redirectUrl ?? data.redirect ?? data.target_url ?? data.targetUrl
  }
  if (reply.html) ensure(!elements(parse(reply.html), 'input').some(n => inputType(n) === 'password' || challenge(n)))
  if (typeof location === 'string' && location) return sameOrigin(location, submit)
}

export async function readLoginPage(account: Account, target: string, readPassword: (account: Account) => string,
  parent: AbortSignal, options?: { link?: DocumentLink; detail?: string; onLogin?: () => void }) {
  const cfg = loginSettings(account, target)
  const destination = new URL(options?.detail ?? target)
  if (options?.detail && !authorizedDetail(account, destination)) fail('web_login_scope')
  const signal = AbortSignal.any([parent, AbortSignal.timeout(20_000)])
  const jar = new CookieJar()
  const secrets = new Set<string>()
  let stage: LoginCode = 'web_login_entry'
  let remaining = 10
  async function visit(url: URL, body?: string, csrf?: string, referer?: string) {
    if (--remaining < 0) fail('web_login_scope')
    signal.throwIfAborted()
    const reply = await exchange(url, jar.getCookieStringSync(url.href), signal, body, csrf, referer).catch(error => {
      if (error instanceof HttpError) throw error
      fail('web_login_network')
    })
    signal.throwIfAborted()
    for (const raw of reply.cookies) {
      const cookie = jar.setCookieSync(raw, url.href)
      if (cookie?.value) secrets.add(cookie.value)
    }
    return reply
  }
  // Only GET can follow redirects. Intermediate pages are never delivered as the target.
  async function navigate(start: URL, stopAtTarget = false) {
    let url = start
    const seen = new Set<string>()
    for (;;) {
      if (seen.size >= 5 || seen.has(url.href)) fail('web_login_scope')
      seen.add(url.href)
      const page = await visit(url)
      if (![301, 302, 303, 307, 308].includes(page.status)) return { page, url }
      if (!page.location) fail(stage)
      url = sameOrigin(page.location, url)
      if (stopAtTarget && url.href !== destination.href && loginPath.test(url.pathname)) fail('web_login_session')
    }
  }
  try {
    const { page, url: entry } = await navigate(new URL(cfg.login || target))
    let url = entry
    ensure(page.status === 200 && page.html)
    const email = account.username.includes('@')
    let doc = parse(page.html)
    stage = 'web_login_form'
    let form = loginForm(doc, url, cfg.submit, email)
    if (!form) {
      if (cfg.submit && elements(doc, 'input').some(n => inputType(n) === 'password')) fail('web_login_form')
      const link = loginLink(doc, url, email)
      const next = await navigate(link)
      url = next.url
      ensure(next.page.status === 200 && next.page.html)
      doc = parse(next.page.html)
      form = loginForm(doc, url, cfg.submit, email)
    }
    ensure(form)
    const { params, user, password, submit, csrf } = form
    if (csrf) secrets.add(csrf)
    for (const value of params.values()) if (value.length >= 8) secrets.add(value)
    stage = 'web_login_revoked'
    const secret = readPassword(account)
    ensure(secret)
    const verify = () => {
      try { if (readPassword(account) === secret) return } catch { /* binding changed */ }
      fail('web_login_revoked')
    }
    secrets.add(secret)
    params.set(user, account.username)
    params.set(password, secret)
    stage = 'web_login_auth'
    options?.onLogin?.()
    const auth = await visit(submit, params.toString(), csrf, url.href)
    const landing = loginResult(auth, submit)
    verify()
    stage = 'web_login_session'
    let delivered: Reply | undefined
    if (landing && landing.href !== destination.href) {
      const next = await navigate(landing, true)
      if (next.url.href === destination.href) delivered = next.page
      else ensure(next.page.status >= 200 && next.page.status < 300)
    }
    ensure(jar.getCookieStringSync(destination.href))
    verify()
    stage = 'web_login_target'
    const result = delivered ?? await visit(destination)
    if ([301, 302, 303, 307, 308, 401, 403].includes(result.status)) fail('web_login_session')
    ensure(result.status === 200 && result.html)
    const targetDoc = parse(result.html)
    if (elements(targetDoc, 'input').some(n => inputType(n) === 'password' || challenge(n))) fail('web_login_session')
    const content = extractHtmlDocument(result.html, targetDoc, options?.link)
    if (Buffer.byteLength(content) > 1_000_000) fail('web_login_size')
    ensure(content && (options?.detail || !cfg.marker || content.includes(cfg.marker)))
    if (!cfg.marker && !auth.json && !landing && !auth.cookies.length) fail('web_login_session')
    verify()
    for (const value of secrets) {
      const variants = [value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)]
      if (variants.some(v => content.includes(v))) fail('web_login_secret')
    }
    return { content, noStore: result.noStore }
  } catch (error) {
    parent.throwIfAborted()
    if (signal.aborted) fail('web_login_network')
    if (error instanceof HttpError && error.errorCode?.startsWith('web_login_')) throw error
    fail(stage)
  } finally {
    jar.removeAllCookiesSync()
  }
}
