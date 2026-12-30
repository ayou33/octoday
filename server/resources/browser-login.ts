import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { BrowserContext, ElementHandle, JSHandle, Page, Response } from 'playwright-core'
import type { Account } from '../../shared/contracts.ts'
import { HttpError } from '../errors.ts'
import {
  browserLoginAdmitted, browserLoginSettings, browserLoginTestPolicy, browserVerificationTimeoutMs,
  type BrowserLaunchOptions,
} from './browser-admission.ts'
import { browserLoginCapability, discoverBrowsers, resolveBrowserExecutable } from './browser-discovery.ts'
import { createOwnedProfile, sweepStaleProfiles, type OwnedProfile } from './browser-profile.ts'
import { assertNoSecretEcho, failWebLogin, readVerifiedCredential, sameOriginHttpsUrl, type WebLoginCode } from './web-auth.ts'
import { extractHtmlDocument, type DocumentLink } from './url-document.ts'

export type BrowserVerificationState = 'waiting' | 'resumed' | 'cancelled' | 'timeout' | 'failed'

export type BrowserVerificationEvent = {
  id: string
  state: BrowserVerificationState
  origin?: string
  path?: string
  expiresAt?: number
  waitedMs?: number
  accountId?: string
  resourceId?: string
}

export type BrowserLoginOptions = {
  link?: DocumentLink
  detail?: string
  onLogin?: () => void
  onVerification?: (event: BrowserVerificationEvent) => void
  sessionOwner?: object
  resourceId?: string
  verificationTimeoutMs?: number
}

type ActiveSession = { controller: AbortController; owner?: object; accountId: string; resourceId?: string }
const activeSessions = new Set<ActiveSession>()

type VerificationRecord = {
  id: string
  state: 'waiting'
  origin: string
  path: string
  accountId?: string
  resourceId?: string
  startedAt: number
  expiresAt: number
  continue: () => void
  cancel: () => void
}
const verifications = new Map<string, VerificationRecord>()

export function cancelBrowserLogins(filter: { accountId?: string; resourceId?: string; owner?: object } = {}) {
  for (const session of activeSessions) {
    if (filter.accountId && session.accountId !== filter.accountId) continue
    if (filter.resourceId && session.resourceId !== filter.resourceId) continue
    if (filter.owner && session.owner !== filter.owner) continue
    session.controller.abort('revoked')
  }
}

export function listBrowserVerifications() {
  return [...verifications.values()].map(({ continue: _continue, cancel: _cancel, ...record }) => ({ ...record }))
}

export function continueBrowserVerification(id: string) {
  const record = verifications.get(id)
  if (!record) return false
  record.continue()
  return true
}

export function cancelBrowserVerification(id: string) {
  const record = verifications.get(id)
  if (!record) return false
  record.cancel()
  return true
}

export function closeAllBrowserLogins() {
  cancelBrowserLogins()
}

/** Lazy startup sweep helper; main server integration calls this on start. */
export async function prepareBrowserLogin() {
  return sweepStaleProfiles()
}

export { browserLoginCapability, discoverBrowsers }
export { browserVerificationTimeoutMs } from './browser-admission.ts'

const maxHtmlBytes = 8_000_000
const maxContentBytes = 1_000_000
const navigationTimeoutMs = 10_000

type FormField = {
  name: string
  type: string
  autocomplete: string
  id: string
  visible: boolean
  disabled: boolean
}
type FormButton = { text: string; type: string; visible: boolean }
type FormDescriptor = {
  index: number
  method: string
  actionAttr: string
  action: string
  target: string
  fields: FormField[]
  buttons: FormButton[]
  hiddenValues: string[]
  hasChallenge: boolean
}
type PageSignals = {
  url: string
  readyState: string
  hasPassword: boolean
  hasChallenge: boolean
  hasError: boolean
  errorText: string
  errorPattern: boolean
  identity: string | null
  bodyText: string
  htmlLength: number
  hasBase: boolean
}

async function inspectForms(page: Page): Promise<{ forms: FormDescriptor[]; hasBase: boolean }> {
  return page.evaluate(() => {
    const isVisible = (element: Element) => {
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false
      const style = getComputedStyle(element)
      return style.visibility !== 'hidden' && style.display !== 'none'
    }
    const challengeInput = (input: HTMLInputElement) =>
      /captcha|one-time-code|otp|verification[_-]?code|mfa|2fa|totp/i.test(
        `${input.name} ${input.id} ${input.autocomplete} ${input.getAttribute('placeholder') ?? ''}`)
    const forms = Array.from(document.forms).map((form, index) => {
      const elements = Array.from(form.elements)
      const inputs = elements.filter((element): element is HTMLInputElement => element instanceof HTMLInputElement)
      const fields = inputs.map(input => {
        const type = (input.getAttribute('type') ?? 'text').toLowerCase()
        return {
          name: input.name,
          type,
          autocomplete: input.autocomplete,
          id: input.id,
          visible: type === 'hidden' ? false : isVisible(input),
          disabled: input.disabled,
        }
      })
      const buttons = elements.filter((element): element is HTMLButtonElement | HTMLInputElement =>
        element instanceof HTMLButtonElement ||
        (element instanceof HTMLInputElement && ['submit', 'image'].includes(element.type)))
        .map(button => {
          const type = button instanceof HTMLButtonElement
            ? (button.getAttribute('type') ?? 'submit').toLowerCase()
            : button.getAttribute('type') ?? 'submit'
          const text = (button instanceof HTMLButtonElement
            ? button.innerText || button.textContent || button.getAttribute('aria-label') || button.title
            : button.value || button.getAttribute('aria-label') || button.title || '') ?? ''
          return { text: text.replace(/\s+/g, ' ').trim(), type, visible: isVisible(button) }
        }).filter(button => button.type !== 'button' && button.type !== 'reset')
      return {
        index,
        method: (form.getAttribute('method') ?? 'get').toLowerCase(),
        actionAttr: form.getAttribute('action') ?? '',
        action: form.action,
        target: (form.getAttribute('target') ?? '').toLowerCase(),
        fields,
        buttons,
        hiddenValues: inputs.filter(input => input.type === 'hidden' && input.value.length >= 8).map(input => input.value),
        hasChallenge: inputs.some(challengeInput),
      }
    })
    return { forms, hasBase: !!document.querySelector('base') }
  })
}

async function inspectPageSignals(page: Page): Promise<PageSignals> {
  return page.evaluate(() => {
    const bodyText = document.body?.innerText ?? ''
    const challengeInputs = Array.from(document.querySelectorAll('input')).filter(input => {
      const type = (input.getAttribute('type') ?? 'text').toLowerCase()
      if (type === 'hidden') return false
      const hint = `${input.name} ${input.id} ${input.getAttribute('autocomplete') ?? ''} ${input.getAttribute('placeholder') ?? ''}`
      return input.autocomplete === 'one-time-code' || /captcha|one-time-code|otp|verification[_-]?code|mfa|2fa|totp/i.test(hint)
    })
    const challengeFrame = Array.from(document.querySelectorAll('iframe')).some(frame =>
      /captcha|recaptcha|hcaptcha|turnstile|challenge|mfa|verify/i.test(`${frame.src} ${frame.id} ${frame.name} ${frame.title}`))
    const hasChallenge = !!document.querySelector('[data-manual-verification], [data-captcha]') || challengeInputs.length > 0 || challengeFrame
    const errorEl = document.querySelector('[data-error]')
    const errorText = (errorEl?.textContent ?? '').replace(/\s+/g, ' ').trim()
    const alertError = Array.from(document.querySelectorAll('[role="alert"]'))
      .map(element => (element.textContent ?? '').replace(/\s+/g, ' ').trim())
      .find(text => /invalid|incorrect|failed|错误|失败|不正确/i.test(text)) ?? ''
    const identityEl = document.querySelector('[data-identity], [data-user], [data-username]')
    const identityAttr = identityEl?.getAttribute('data-identity') ?? identityEl?.getAttribute('data-user') ?? identityEl?.getAttribute('data-username')
    const identity = identityAttr !== null && identityAttr !== undefined
      ? identityAttr.trim()
      : identityEl?.textContent?.trim() || null
    const visiblePassword = Array.from(document.querySelectorAll('input[type="password"]')).some(input => {
      const rect = input.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
    const errorPattern = /(invalid (?:username|password|credentials|login)|incorrect (?:username|password)|authentication failed|用户名或密码错误|密码错误|登录失败)/i
      .test(bodyText.slice(0, 4000))
    return {
      url: location.href,
      readyState: document.readyState,
      hasPassword: visiblePassword || Array.from(document.querySelectorAll('input[type="password"]')).length > 0,
      hasChallenge,
      hasError: !!errorEl || !!alertError,
      errorText: errorText || alertError,
      errorPattern,
      identity,
      bodyText: bodyText.slice(0, 20_000),
      htmlLength: document.documentElement?.outerHTML.length ?? 0,
      hasBase: !!document.querySelector('base'),
    }
  })
}

function challengeGone(signals: PageSignals) {
  return !signals.hasChallenge
}

function normalizedText(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

type SelectedForm = {
  descriptor: FormDescriptor
  userField: string
  passwordField: string
  submitText?: string
  action: URL
  hiddenValues: string[]
}

function pickForm(account: Account, forms: FormDescriptor[], pageUrl: URL, cfg: NonNullable<Account['webLogin']>): SelectedForm {
  const rules = cfg.rules ?? {}
  const emailUser = account.username.includes('@')
  const existingAction = cfg.submit ? new URL(cfg.submit) : undefined
  const valid: SelectedForm[] = []
  const crossOrigin: string[] = []
  for (const form of forms) {
    if (form.method !== 'post') continue
    if (form.target && form.target !== '_self') continue
    if (form.hasChallenge) continue
    const action = sameOriginHttpsUrl(form.action || pageUrl.href, pageUrl)
    if (!action) {
      if (form.fields.some(field => field.type === 'password')) crossOrigin.push(form.action)
      continue
    }
    if (existingAction && action.href !== existingAction.href) continue
    const visible = form.fields.filter(field => field.visible && !field.disabled)
    let passwordFields = visible.filter(field => field.type === 'password')
    if (rules.passwordField) passwordFields = passwordFields.filter(field => field.name === rules.passwordField)
    if (passwordFields.length !== 1) continue
    const passwordField = passwordFields[0]
    if (passwordField.autocomplete === 'new-password') continue
    let userFields = visible.filter(field => field.name && !field.name.startsWith('_') &&
      ['email', 'text', 'search', 'tel'].includes(field.type) && field.name !== passwordField.name)
    if (rules.usernameField) {
      userFields = userFields.filter(field => field.name === rules.usernameField)
      if (userFields.length !== 1) continue
    } else {
      const preferred = userFields.filter(field => field.autocomplete === 'username' ||
        /user|email|login|account|mail|phone|mobile/i.test(field.name + ' ' + field.id))
      if (preferred.length === 1) userFields = preferred
      else if (preferred.length > 1) {
        const byEmail = preferred.filter(field => (field.type === 'email') === emailUser)
        if (byEmail.length === 1) userFields = byEmail
        else continue
      } else {
        const byType = userFields.filter(field => (field.type === 'email') === emailUser)
        if (byType.length === 1) userFields = byType
        else if (userFields.length !== 1) continue
      }
    }
    if (userFields.length !== 1) continue
    const userField = userFields[0]
    if (!userField.name || !passwordField.name || userField.name === passwordField.name) continue
    if (rules.submitText && !form.buttons.some(button => button.visible && normalizedText(button.text) === normalizedText(rules.submitText!))) continue
    valid.push({
      descriptor: form,
      userField: userField.name,
      passwordField: passwordField.name,
      submitText: rules.submitText,
      action,
      hiddenValues: form.hiddenValues,
    })
  }
  if (!valid.length) {
    if (crossOrigin.length && !rules.passwordField && !rules.usernameField) failWebLogin('web_login_scope')
    failWebLogin('web_login_form')
  }
  if (valid.length > 1) failWebLogin('web_login_form')
  return valid[0]
}

function formSignature(descriptor: FormDescriptor) {
  return JSON.stringify({
    method: descriptor.method, action: descriptor.action, actionAttr: descriptor.actionAttr, target: descriptor.target,
    fields: descriptor.fields.map(field => [field.name, field.type, field.autocomplete, field.disabled]),
    buttons: descriptor.buttons.map(button => [button.text, button.type]),
  })
}

async function liveFormState(handle: JSHandle) {
  return handle.evaluate(form => {
    if (!(form instanceof HTMLFormElement)) return null
    const inputs = Array.from(form.elements).filter((element): element is HTMLInputElement => element instanceof HTMLInputElement)
    const isVisible = (element: Element) => {
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false
      const style = getComputedStyle(element)
      return style.visibility !== 'hidden' && style.display !== 'none'
    }
    return {
      connected: form.isConnected,
      method: (form.getAttribute('method') ?? 'get').toLowerCase(),
      actionAttr: form.getAttribute('action') ?? '',
      action: form.action,
      target: (form.getAttribute('target') ?? '').toLowerCase(),
      fields: inputs.map(input => ({
        name: input.name,
        type: (input.getAttribute('type') ?? 'text').toLowerCase(),
        autocomplete: input.autocomplete,
        id: input.id,
        visible: input.type === 'hidden' ? false : isVisible(input),
        disabled: input.disabled,
      })),
      buttons: Array.from(form.elements).filter((element): element is HTMLButtonElement | HTMLInputElement =>
        element instanceof HTMLButtonElement ||
        (element instanceof HTMLInputElement && ['submit', 'image'].includes(element.type)))
        .map(button => {
          const type = button instanceof HTMLButtonElement
            ? (button.getAttribute('type') ?? 'submit').toLowerCase()
            : button.getAttribute('type') ?? 'submit'
          const text = (button instanceof HTMLButtonElement
            ? button.innerText || button.textContent || button.getAttribute('aria-label') || button.title
            : button.value || button.getAttribute('aria-label') || button.title || '') ?? ''
          return { text: text.replace(/\s+/g, ' ').trim(), type, visible: isVisible(button) }
        }).filter(button => button.type !== 'button' && button.type !== 'reset'),
      hiddenValues: inputs.filter(input => input.type === 'hidden' && input.value.length >= 8).map(input => input.value),
    }
  })
}

async function waitFor(page: Page, check: () => Promise<boolean>, timeoutMs: number, intervalMs = 80) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return true
    if (Date.now() >= deadline) return false
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

function assertAbort(signal: AbortSignal, parent: AbortSignal) {
  if (!signal.aborted) return
  if (signal.reason === 'revoked') failWebLogin('web_login_revoked')
  if (parent.aborted) failWebLogin('web_login_network')
  failWebLogin('web_login_verification_cancelled')
}

async function closeSession(context: BrowserContext | undefined, profile: OwnedProfile) {
  let closed = false
  const close = (async () => {
    try {
      if (context) await context.close()
    } catch { /* already closed */ }
    closed = true
  })()
  await Promise.race([close, new Promise(resolve => setTimeout(resolve, 8000))])
  if (!closed) await context?.close().catch(() => {})
  await profile.release()
}

type Runtime = {
  account: Account
  cfg: NonNullable<Account['webLogin']>
  destination: URL
  readPassword: (account: Account) => string
  parent: AbortSignal
  options: BrowserLoginOptions
  session: ActiveSession
  signal: AbortSignal
  state: {
    origin: string
    allowedPostUrl?: string
    postConsumed: boolean
    writeBlocked: boolean
    crossNavigationBlocked: boolean
    manual: boolean
    blocked: string[]
  }
  onVerification?: (event: BrowserVerificationEvent) => void
}

async function waitForManualVerification(runtime: Runtime, page: Page, context: BrowserContext, verifyCredential?: () => void) {
  const { account, session, signal, parent, options } = runtime
  const timeoutMs = Math.min(Math.max(options.verificationTimeoutMs ?? browserVerificationTimeoutMs(), 100), 600_000)
  const startedAt = Date.now()
  const expiresAt = startedAt + timeoutMs
  const id = randomUUID()
  let continueRequested = false
  let cancelRequested = false
  let wake: (() => void) | undefined
  const notify = () => wake?.()
  const record: VerificationRecord = {
    id, state: 'waiting', origin: new URL(account.origin).origin, path: runtime.destination.pathname,
    accountId: account.id, resourceId: options.resourceId, startedAt, expiresAt,
    continue: () => { continueRequested = true; notify() },
    cancel: () => { cancelRequested = true; notify() },
  }
  verifications.set(id, record)
  runtime.state.manual = true
  const emit = (state: BrowserVerificationState, waitedMs?: number) => {
    try {
      options.onVerification?.({
        id, state, origin: record.origin, path: record.path, expiresAt, accountId: account.id,
        resourceId: options.resourceId, ...(waitedMs !== undefined ? { waitedMs } : {}),
      })
    } catch { /* timeline logging must not break cleanup */ }
  }
  emit('waiting')
  let hookPromise: Promise<void> | undefined
  const policy = browserLoginTestPolicy()
  if (policy?.manualVerification) {
    hookPromise = Promise.resolve().then(() => policy.manualVerification!(context, page, { signal })).catch(() => {})
  }
  let state: BrowserVerificationState = 'failed'
  try {
    for (;;) {
      if (cancelRequested) failWebLogin('web_login_verification_cancelled')
      assertAbort(signal, parent)
      if (verifyCredential) verifyCredential()
      else {
        let liveSecret = ''
        try { liveSecret = runtime.readPassword(account) } catch { failWebLogin('web_login_revoked') }
        if (!liveSecret) failWebLogin('web_login_revoked')
      }
      if (page.isClosed()) failWebLogin('web_login_verification')
      if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
      if (runtime.state.writeBlocked) failWebLogin('web_login_scope')
      const signals = await inspectPageSignals(page).catch(() => null)
      if (!signals) {
        if (page.isClosed()) failWebLogin('web_login_verification')
        await new Promise(resolve => setTimeout(resolve, 50))
        continue
      }
      if (challengeGone(signals)) {
        state = 'resumed'
        return
      }
      if (continueRequested) continueRequested = false
      if (Date.now() >= expiresAt) failWebLogin('web_login_verification_timeout')
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { wake = undefined; resolve() }, 50)
        wake = () => { clearTimeout(timer); wake = undefined; resolve() }
      })
    }
  } catch (error) {
    if (error instanceof HttpError && error.errorCode) {
      state = error.errorCode === 'web_login_verification_timeout' ? 'timeout'
        : error.errorCode === 'web_login_verification_cancelled' ? 'cancelled'
        : error.errorCode === 'web_login_revoked' ? 'failed' : 'failed'
    }
    throw error
  } finally {
    verifications.delete(id)
    runtime.state.manual = false
    await Promise.race([hookPromise ?? Promise.resolve(), new Promise(resolve => setTimeout(resolve, 50))])
    emit(state, Date.now() - startedAt)
  }
}

async function readDestinationContent(runtime: Runtime, page: Page, secrets: Set<string>, verify: () => void) {
  const { cfg } = runtime
  const selector = cfg.rules?.contentSelector
  let html: string
  if (selector) {
    const locator = page.locator(selector).first()
    if (await locator.count() === 0) failWebLogin('web_login_target')
    const htmlOrSize = await locator.evaluate((element, max) => {
      const value = element.outerHTML
      return new TextEncoder().encode(value).length > max ? null : value
    }, maxHtmlBytes).catch(() => null)
    if (htmlOrSize === null) failWebLogin('web_login_size')
    html = `<!doctype html><html><body>${htmlOrSize}</body></html>`
  } else {
    const value = await page.evaluate(max => {
      const html = document.documentElement?.outerHTML ?? ''
      const length = new TextEncoder().encode(html).length
      return length > max ? null : html
    }, maxHtmlBytes).catch(() => null)
    if (value === null) failWebLogin('web_login_size')
    html = value
  }
  const content = extractHtmlDocument(html)
  if (Buffer.byteLength(content) > maxContentBytes) failWebLogin('web_login_size')
  if (cfg.marker && !content.includes(cfg.marker)) failWebLogin('web_login_target')
  if (!content.trim()) failWebLogin('web_login_target')
  for (const raw of await page.context().cookies(new URL(runtime.account.origin).href).catch(() => [])) {
    if (raw.value && raw.value.length >= 4) secrets.add(raw.value)
  }
  const storedSecrets = await page.evaluate(() => {
    const values: string[] = []
    for (const storage of [localStorage, sessionStorage]) {
      try {
        for (let index = 0; index < storage.length; index++) {
          const value = storage.getItem(storage.key(index) ?? '')
          if (value && value.length >= 8) values.push(value)
        }
      } catch { /* storage unavailable */ }
    }
    return values
  }).catch(() => [] as string[])
  for (const value of storedSecrets) secrets.add(value)
  assertNoSecretEcho(content, secrets)
  verify()
  return content
}

async function runBrowserLogin(account: Account, target: string, readPassword: (account: Account) => string,
  parent: AbortSignal, options: BrowserLoginOptions = {}) {
  const cfg = browserLoginSettings(account, target)
  if (options.detail) failWebLogin('web_login_scope')
  if (!browserLoginAdmitted()) failWebLogin('web_login_disabled')
  const destination = new URL(target)
  const origin = destination.origin
  const session: ActiveSession = { controller: new AbortController(), owner: options.sessionOwner, accountId: account.id, resourceId: options.resourceId }
  activeSessions.add(session)
  const signal = AbortSignal.any([parent, session.controller.signal])
  const runtime: Runtime = {
    account, cfg, destination, readPassword, parent, options, session, signal,
    state: { origin, postConsumed: false, writeBlocked: false, crossNavigationBlocked: false, manual: false, blocked: [] },
    onVerification: options.onVerification,
  }
  await sweepStaleProfiles().catch(() => {})
  const profile = await createOwnedProfile()
  let context: BrowserContext | undefined
  let closeListener: (() => void) | undefined
  try {
    assertAbort(signal, parent)
    const executablePath = resolveBrowserExecutable()
    if (!existsSync(executablePath)) throw HttpError.coded(502, 'web_login_browser_missing')
    const { chromium } = await import('playwright-core')
    const policy = browserLoginTestPolicy()
    const baseArgs = ['--no-first-run', '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-default-apps', '--disable-extensions', '--disable-features=Translate,MediaRouter']
    const launchOptions = {
      headless: true, acceptDownloads: false, serviceWorkers: 'block' as const, locale: 'zh-CN',
      viewport: { width: 1280, height: 900 }, permissions: [],
      args: baseArgs,
      ...(policy?.launch ? {
        ...policy.launch,
        ...(policy.launch.args ? { args: [...baseArgs, ...policy.launch.args] } : {}),
      } : {}),
    }
    const executableCheck = (launchOptions as { executablePath?: string }).executablePath ?? executablePath
    if (!existsSync(executableCheck)) throw HttpError.coded(502, 'web_login_browser_missing')
    context = await chromium.launchPersistentContext(profile.path, { ...launchOptions, executablePath: executableCheck })
    if (signal.aborted) assertAbort(signal, parent)
    const closeOnAbort = () => { void context?.close().catch(() => {}) }
    signal.addEventListener('abort', closeOnAbort, { once: true })
    closeListener = closeOnAbort
    await context.route('**/*', async route => {
      const request = route.request()
      const raw = request.url()
      if (raw.startsWith('data:') || raw.startsWith('blob:') || raw === 'about:blank' || raw.startsWith('about:')) {
        return route.continue()
      }
      let url: URL
      try { url = new URL(raw) } catch { return route.abort('blockedbyclient') }
      if (url.origin !== origin) {
        runtime.state.blocked.push(request.method() + ' ' + url.origin)
        if (request.isNavigationRequest()) runtime.state.crossNavigationBlocked = true
        return route.abort('blockedbyclient')
      }
      const method = request.method()
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue()
      if (runtime.state.manual) return route.continue()
      if (method === 'POST' && runtime.state.allowedPostUrl && !runtime.state.postConsumed && url.href === runtime.state.allowedPostUrl) {
        runtime.state.postConsumed = true
        return route.continue()
      }
      runtime.state.writeBlocked = true
      runtime.state.blocked.push(method + ' ' + url.pathname)
      return route.abort('blockedbyclient')
    })
    const page = context.pages()[0] ?? await context.newPage()
    page.on('dialog', dialog => void dialog.dismiss().catch(() => {}))
    page.setDefaultTimeout(8000)
    page.setDefaultNavigationTimeout(navigationTimeoutMs)
    const postResponses: Response[] = []
    page.on('response', response => {
      if (response.request().method() === 'POST' && response.request().isNavigationRequest()) postResponses.push(response)
    })
    const run = async () => {
      assertAbort(signal, parent)
      const entry = new URL(cfg.login || target)
      // Validate configured entry/target same-origin even before navigation.
      if (!sameOriginHttpsUrl(entry.href, entry) || entry.origin !== origin) failWebLogin('web_login_scope')
      await page.goto(entry.href, { waitUntil: 'domcontentloaded', timeout: navigationTimeoutMs }).catch(error => {
        if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
        if (signal.aborted) assertAbort(signal, parent)
        failWebLogin('web_login_network')
      })
      assertAbort(signal, parent)
      if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
      let signals = await inspectPageSignals(page)
      if (new URL(page.url()).origin !== origin) failWebLogin('web_login_scope')
      // Wait for a dynamically rendered form or verification challenge.
      await waitFor(page, async () => {
        const current = await inspectPageSignals(page).catch(() => null)
        if (!current) return true
        if (current.hasChallenge || current.hasPassword || current.errorPattern) return true
        const forms = await inspectForms(page).then(result => result.forms.length > 0).catch(() => false)
        return forms
      }, 4000)
      assertAbort(signal, parent)
      signals = await inspectPageSignals(page)
      if (signals.hasChallenge) {
        await waitForManualVerification(runtime, page, context!)
        assertAbort(signal, parent)
        signals = await inspectPageSignals(page)
      }
      if (signals.hasBase) failWebLogin('web_login_form')
      const inspected = await inspectForms(page)
      if (inspected.hasBase) failWebLogin('web_login_form')
      const selected = pickForm(account, inspected.forms, new URL(page.url()), cfg)
      let formHandle = await page.evaluateHandle(index => document.forms[index] ?? null, selected.descriptor.index)
      const expectedSignature = formSignature(selected.descriptor)
      const assertFormBound = async () => {
        const live = await liveFormState(formHandle).catch(() => null)
        if (!live || !live.connected) failWebLogin('web_login_form')
        const liveDescriptor: FormDescriptor = { ...selected.descriptor, ...live }
        if (formSignature(liveDescriptor) !== expectedSignature) failWebLogin('web_login_form')
        const action = sameOriginHttpsUrl(live.action || page.url(), new URL(page.url()))
        if (!action || action.href !== selected.action.href) failWebLogin('web_login_scope')
        const currentOrigin = new URL(page.url()).origin
        if (currentOrigin !== origin) failWebLogin('web_login_scope')
        if (runtime.state.writeBlocked) failWebLogin('web_login_scope')
        if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
        const currentCfg = browserLoginSettings(account, target)
        if (JSON.stringify(currentCfg) !== JSON.stringify(cfg)) failWebLogin('web_login_revoked')
      }
      await assertFormBound()
      assertAbort(signal, parent)
      // Read the password only when about to fill.
      const { secret, verify } = readVerifiedCredential(account, readPassword)
      const secrets = new Set<string>([secret])
      for (const value of selected.hiddenValues) secrets.add(value)
      const formElement = formHandle.asElement() as ElementHandle<HTMLFormElement> | null
      if (!formElement) failWebLogin('web_login_form')
      const fieldHandle = async (name: string) => {
        const handle = await formHandle.evaluateHandle((form, fieldName) => {
          if (!(form instanceof HTMLFormElement)) return null
          const matches = Array.from(form.querySelectorAll('input')).filter(input => input.name === fieldName && input.type !== 'hidden')
          return matches.length === 1 ? matches[0] : null
        }, name)
        const element = handle.asElement() as ElementHandle<HTMLInputElement> | null
        if (!element) failWebLogin('web_login_form')
        return element
      }
      const userElement = await fieldHandle(selected.userField)
      const passwordElement = await fieldHandle(selected.passwordField)
      try {
        await userElement.fill(account.username, { timeout: 3000 })
        await passwordElement.fill(secret, { timeout: 3000 })
      } catch (error) {
        if (signal.aborted) assertAbort(signal, parent)
        if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
        if (error instanceof HttpError) throw error
        failWebLogin('web_login_form')
      }
      const userValue = await userElement.inputValue().catch(() => null)
      const passwordValue = await passwordElement.inputValue().catch(() => null)
      if (userValue !== account.username || passwordValue !== secret) {
        verify()
        failWebLogin('web_login_form')
      }
      await assertFormBound()
      assertAbort(signal, parent)
      verify()
      const currentSignals = await inspectPageSignals(page)
      if (currentSignals.hasChallenge) {
        await waitForManualVerification(runtime, page, context!, verify)
        await assertFormBound()
      }
      await assertFormBound()
      assertAbort(signal, parent)
      verify()
      options.onLogin?.()
      const liveBeforeSubmit = await liveFormState(formHandle).catch(() => null)
      if (!liveBeforeSubmit?.connected || formSignature({ ...selected.descriptor, ...liveBeforeSubmit }) !== expectedSignature) {
        failWebLogin('web_login_form')
      }
      for (const value of liveBeforeSubmit.hiddenValues) if (value.length >= 8) secrets.add(value)
      runtime.state.allowedPostUrl = selected.action.href
      runtime.state.postConsumed = false
      // Locate the submit control inside the same bound form only.
      const submitInfo = await formHandle.evaluate((form, spec) => {
        if (!(form instanceof HTMLFormElement) || !form.isConnected) return null
        const elements = Array.from(form.elements)
        const matches = elements.filter((element): element is HTMLButtonElement | HTMLInputElement =>
          element instanceof HTMLButtonElement ||
          (element instanceof HTMLInputElement && ['submit', 'image'].includes(element.type)))
          .filter(button => {
            const type = button instanceof HTMLButtonElement ? (button.getAttribute('type') ?? 'submit').toLowerCase() : button.type
            if (type === 'button' || type === 'reset') return false
            const rect = button.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) return false
            if (!spec.text) return true
            const text = (button instanceof HTMLButtonElement
              ? button.innerText || button.textContent || button.getAttribute('aria-label') || button.title
              : button.value || button.getAttribute('aria-label') || button.title || '') ?? ''
            return text.replace(/\s+/g, ' ').trim() === spec.text
          })
        if (matches.length > 1) return null
        if (!matches.length) return { kind: 'form' as const }
        return { kind: 'button' as const, index: elements.indexOf(matches[0]) }
      }, { text: selected.submitText ? normalizedText(selected.submitText) : '' }).catch(() => null)
      if (!submitInfo) failWebLogin('web_login_form')
      // Revalidate everything immediately before invoking the submit action.
      await assertFormBound()
      assertAbort(signal, parent)
      verify()
      if (submitInfo.kind === 'form') {
        await formHandle.evaluate(form => { if (form instanceof HTMLFormElement) form.requestSubmit() }).catch(error => {
          if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
          if (signal.aborted) assertAbort(signal, parent)
          if (error instanceof HttpError) throw error
          failWebLogin('web_login_form')
        })
      } else {
        const buttonHandle = await formHandle.evaluateHandle((form, index) => {
          if (!(form instanceof HTMLFormElement)) return null
          return form.elements[index] ?? null
        }, submitInfo.index)
        const buttonElement = buttonHandle.asElement() as ElementHandle<HTMLElement> | null
        if (!buttonElement) failWebLogin('web_login_form')
        await buttonElement.click({ timeout: 4000 }).catch(error => {
          if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
          if (signal.aborted) assertAbort(signal, parent)
          if (error instanceof HttpError) throw error
          failWebLogin('web_login_form')
        })
      }
      // Wait for the login POST response and navigation (bounded).
      const responseDeadline = Date.now() + 10_000
      let postResponse: Response | undefined
      while (Date.now() < responseDeadline) {
        postResponse = postResponses.find(response => response.request().method() === 'POST')
        if (postResponse) break
        if (runtime.state.crossNavigationBlocked || runtime.state.writeBlocked) break
        if (signal.aborted) assertAbort(signal, parent)
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assertAbort(signal, parent)
      if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
      if (runtime.state.writeBlocked) failWebLogin('web_login_scope')
      if (!postResponse) failWebLogin('web_login_auth')
      const locationHeader = postResponse.headers()['location']
      if (locationHeader) {
        const next = sameOriginHttpsUrl(locationHeader, new URL(postResponse.url()))
        if (!next || next.origin !== origin) failWebLogin('web_login_scope')
      }
      if ([401, 403].includes(postResponse.status())) failWebLogin('web_login_session')
      await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {})
      await new Promise(resolve => setTimeout(resolve, 180))
      const settleLogin = async () => {
        const deadline = Date.now() + 6000
        let current = await inspectPageSignals(page)
        while (Date.now() < deadline) {
          if (current.hasChallenge || current.hasPassword || current.hasError || current.errorPattern ||
            current.identity !== null || (cfg.marker && current.bodyText.includes(cfg.marker))) return current
          if (current.readyState === 'complete' && current.bodyText.trim().length > 0) {
            if (!cfg.marker && current.identity === null) return current
          }
          if (runtime.state.crossNavigationBlocked || signal.aborted) return current
          await new Promise(resolve => setTimeout(resolve, 80))
          current = await inspectPageSignals(page)
        }
        return current
      }
      let outcome = await settleLogin()
      let verificationRounds = 0
      while (outcome.hasChallenge) {
        if (++verificationRounds > 3) failWebLogin('web_login_verification')
        await waitForManualVerification(runtime, page, context!, verify)
        assertAbort(signal, parent)
        verify()
        await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {})
        outcome = await settleLogin()
      }
      if (outcome.hasChallenge) failWebLogin('web_login_verification')
      if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
      if (outcome.hasError || outcome.errorPattern) failWebLogin('web_login_auth')
      if (outcome.hasPassword) failWebLogin('web_login_session')
      if (outcome.identity !== null && outcome.identity !== account.username.trim()) failWebLogin('web_login_identity')
      if (new URL(page.url()).origin !== origin) failWebLogin('web_login_scope')
      const cookies = await context!.cookies(origin).catch(() => [])
      const hasStorageSession = cookies.length > 0 || await page.evaluate(() => {
        try { return localStorage.length > 0 || sessionStorage.length > 0 } catch { return false }
      }).catch(() => false)
      if (!hasStorageSession) failWebLogin('web_login_session')
      // Land on the configured target page (single page only).
      if (page.url() !== destination.href) {
        const nav = await page.goto(destination.href, { waitUntil: 'domcontentloaded', timeout: navigationTimeoutMs }).catch(error => {
          if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
          if (signal.aborted) assertAbort(signal, parent)
          if (error instanceof HttpError) throw error
          failWebLogin('web_login_network')
        })
        if (nav && [401, 403].includes(nav.status())) failWebLogin('web_login_session')
        if (nav && nav.status() >= 400) failWebLogin('web_login_target')
        await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {})
        await new Promise(resolve => setTimeout(resolve, 180))
      }
      if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
      if (new URL(page.url()).origin !== origin) failWebLogin('web_login_scope')
      // Wait for dynamic target content and re-check page state before delivery.
      const targetDeadline = Date.now() + 3500
      let targetSignals = await inspectPageSignals(page)
      while (Date.now() < targetDeadline) {
        if (targetSignals.hasChallenge) {
          if (++verificationRounds > 4) failWebLogin('web_login_verification')
          await waitForManualVerification(runtime, page, context!, verify)
          targetSignals = await inspectPageSignals(page)
          continue
        }
        if (targetSignals.hasPassword || targetSignals.hasError || targetSignals.errorPattern) break
        if (targetSignals.identity !== null && targetSignals.identity !== account.username.trim()) break
        if (cfg.marker ? targetSignals.bodyText.includes(cfg.marker) : targetSignals.readyState !== 'loading') break
        if (targetSignals.readyState === 'complete' && targetSignals.bodyText.trim().length > 0) {
          if (!cfg.rules?.contentSelector) break
          if (await page.locator(cfg.rules.contentSelector).count() > 0) break
        }
        if (runtime.state.writeBlocked || runtime.state.crossNavigationBlocked) break
        await new Promise(resolve => setTimeout(resolve, 80))
        targetSignals = await inspectPageSignals(page)
      }
      await new Promise(resolve => setTimeout(resolve, 80))
      if (targetSignals.hasChallenge) failWebLogin('web_login_verification')
      if (targetSignals.hasError || targetSignals.errorPattern) failWebLogin('web_login_auth')
      if (targetSignals.hasPassword) failWebLogin('web_login_session')
      if (targetSignals.identity !== null && targetSignals.identity !== account.username.trim()) failWebLogin('web_login_identity')
      if (runtime.state.crossNavigationBlocked) failWebLogin('web_login_scope')
      if (runtime.state.writeBlocked) failWebLogin('web_login_scope')
      assertAbort(signal, parent)
      verify()
      const content = await readDestinationContent(runtime, page, secrets, verify)
      assertAbort(signal, parent)
      verify()
      return { content }
    }
    const result = await run()
    return result
  } catch (error) {
    if (signal.aborted) assertAbort(signal, parent)
    if (error instanceof HttpError && error.errorCode?.startsWith('web_login_')) throw error
    if (parent.aborted) failWebLogin('web_login_network')
    failWebLogin('web_login_browser')
  } finally {
    if (closeListener) signal.removeEventListener('abort', closeListener)
    activeSessions.delete(session)
    await closeSession(context, profile)
  }
}

export async function readBrowserLoginPage(account: Account, target: string, readPassword: (account: Account) => string,
  parent: AbortSignal, options: BrowserLoginOptions = {}) {
  const result = await runBrowserLogin(account, target, readPassword, parent, options)
  return { content: result.content, noStore: true as const }
}

export async function testBrowserLogin(account: Account, readPassword: (account: Account) => string,
  signal: AbortSignal = new AbortController().signal, options: Omit<BrowserLoginOptions, 'onLogin' | 'link' | 'detail'> = {}) {
  const cfg = browserLoginSettings(account)
  if (!cfg.target) throw HttpError.coded(400, 'web_login_invalid')
  const started = performance.now()
  await runBrowserLogin(account, cfg.target, readPassword, signal, { ...options, resourceId: options.resourceId })
  return { ok: true as const, elapsedMs: Math.round(performance.now() - started), target: new URL(cfg.target).origin }
}

export type { BrowserLaunchOptions }
