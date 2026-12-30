import type { BrowserContext, Page } from 'playwright-core'
import type { Account } from '../../shared/contracts.ts'
import { browserContentSelectorPattern, browserFieldNamePattern, browserSubmitTextPattern } from '../../shared/web-login.ts'
import { HttpError } from '../errors.ts'
import { webLoginSettings } from './web-auth.ts'

export type BrowserLaunchOptions = {
  executablePath?: string
  headless?: boolean
  args?: string[]
  /** Additional Playwright options may only be injected by an explicit test preload. */
  [option: string]: unknown
}

export type BrowserManualVerification = (
  context: BrowserContext, page: Page, control: { signal: AbortSignal },
) => Promise<void> | void

/**
 * Test-only policy registered by an explicit preload fixture in isolated test
 * instances. Production never sets certificate exceptions or proxy bypasses.
 */
export type BrowserLoginTestPolicy = {
  launch?: BrowserLaunchOptions
  executablePath?: string
  browserName?: string
  manualVerification?: BrowserManualVerification
  verificationTimeoutMs?: number
}

let testPolicy: BrowserLoginTestPolicy | undefined

export function configureBrowserLoginTestPolicy(policy: BrowserLoginTestPolicy) {
  testPolicy = policy
}

export function resetBrowserLoginTestPolicy() {
  testPolicy = undefined
}

export function browserLoginTestPolicy() {
  return testPolicy
}

export const defaultVerificationTimeoutMs = 300_000
export const maxVerificationTimeoutMs = 600_000

export function browserVerificationTimeoutMs() {
  const raw = testPolicy?.verificationTimeoutMs ?? Number(process.env.OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS)
  if (!Number.isFinite(raw) || raw <= 0) return defaultVerificationTimeoutMs
  return Math.min(Math.max(Math.round(raw), 100), maxVerificationTimeoutMs)
}

/**
 * Real-password browser auto-login stays disabled unless an isolated test
 * instance explicitly opts into the synthetic mode AND registers a test policy.
 * No port, directory name or user preference is consulted.
 */
export function browserLoginAdmitted() {
  return process.env.OCTODAY_BROWSER_LOGIN === 'synthetic' && !!testPolicy
}

export function assertBrowserLoginAdmitted() {
  if (!browserLoginAdmitted()) throw HttpError.coded(403, 'web_login_disabled')
}

function ensureSyntheticHost(value: string) {
  const hostname = new URL(value).hostname.toLowerCase().replace(/\.$/, '')
  // Synthetic admission is limited to reserved .test names; real sites stay blocked.
  if (!hostname.endsWith('.test') || hostname === '.test' || hostname.length > 253) {
    throw HttpError.coded(403, 'web_login_disabled')
  }
}

export function browserLoginSettings(account: Omit<Account, 'id'>, target?: string) {
  if (account.type !== 'browser') throw HttpError.coded(400, 'web_login_invalid')
  assertBrowserLoginAdmitted()
  const cfg = webLoginSettings(account, target)
  ensureSyntheticHost(account.origin)
  ensureSyntheticHost(cfg.target)
  const rules = cfg.rules
  if (rules) {
    for (const value of [rules.usernameField, rules.passwordField]) {
      if (value !== undefined && !browserFieldNamePattern.test(value)) throw HttpError.coded(400, 'web_login_rules')
    }
    if (rules.usernameField && rules.passwordField && rules.usernameField === rules.passwordField) {
      throw HttpError.coded(400, 'web_login_rules')
    }
    if (rules.submitText !== undefined && !browserSubmitTextPattern.test(rules.submitText)) {
      throw HttpError.coded(400, 'web_login_rules')
    }
    if (rules.contentSelector !== undefined && !browserContentSelectorPattern.test(rules.contentSelector)) {
      throw HttpError.coded(400, 'web_login_rules')
    }
  }
  return cfg
}
