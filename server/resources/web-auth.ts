import { isIP } from 'node:net'
import type { Account } from '../../shared/contracts.ts'
import type { HttpErrorCode } from '../../shared/http-errors.ts'
import { isWebLoginAccountType } from '../../shared/web-login.ts'
import { HttpError } from '../errors.ts'

export type WebLoginCode = Extract<HttpErrorCode, `web_login_${string}`>

export function failWebLogin(code: WebLoginCode): never {
  throw HttpError.coded(502, code)
}

export const loginPath = /(?:^|[\/_-])(?:log[_-]?in|sign[_-]?in|sessions?|authenticate|auth)(?:[\/._-]|$)/i
export const otherAction = /register|registration|sign[_-]?up|reset|recover|forgot|change[_-]?password/i
export const forbiddenLoginPath = /(?:^|\/)(?:log[_-]?out|sign[_-]?out|delete|destroy|remove|unsubscribe)(?:\/|$)/i

/** Same-origin HTTPS URL rule shared by static form login, browser login and redirects. */
export function sameOriginHttpsUrl(value: string, base: URL) {
  const url = URL.parse(value, base)
  if (!url || url.origin !== base.origin || url.protocol !== 'https:' || url.username || url.password ||
    url.href.length > 4096 || forbiddenLoginPath.test(url.pathname)) return undefined
  url.hash = ''
  return url
}

/** Common account-configuration validation for static and browser web login. */
export function webLoginSettings(account: Omit<Account, 'id'>, target?: string) {
  const cfg = account.webLogin
  if (!isWebLoginAccountType(account.type) || !cfg?.target || !account.username.trim() || account.credentialSource !== 'saved'
    || (target !== undefined && cfg.target !== target)
    || ![cfg.login, cfg.submit, cfg.target].filter(Boolean).every(value => {
      const url = URL.parse(value)
      return url?.protocol === 'https:' && url.origin === new URL(account.origin).origin
        && !url.username && !url.password && !url.hash && !isIP(url.hostname) && !url.hostname.includes(':')
    })) throw HttpError.coded(400, 'web_login_invalid')
  if (cfg.detailPath && (!/^\/(?:[a-z0-9_-]+\/)+$/i.test(cfg.detailPath)
    || /\/(?:delete|remove|logout|signout|destroy|update|edit|create)\//i.test(cfg.detailPath))) {
    throw HttpError.coded(400, 'web_detail_path')
  }
  if (account.type === 'browser' && cfg.detailPath) throw HttpError.coded(400, 'web_login_rules')
  if (account.type !== 'browser' && cfg.rules) throw HttpError.coded(400, 'web_login_rules')
  return cfg
}

export function authorizedDetail(account: Account, url: URL) {
  const prefix = account.webLogin?.detailPath
  if (!prefix || url.protocol !== 'https:' || url.origin !== account.origin || url.username || url.password || /[?#]/.test(url.href) ||
    !url.pathname.startsWith(prefix)) return false
  return /^(?:\d{1,18}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\/?$/i.test(url.pathname.slice(prefix.length))
}

/**
 * Shared credential version check. The stored password is only read when the caller
 * actually needs it; later verification compares the currently authorized value with
 * the one captured before filling/submitting.
 */
export function readVerifiedCredential(account: Account, readPassword: (account: Account) => string) {
  let secret: string
  try {
    secret = readPassword(account)
  } catch {
    failWebLogin('web_login_revoked')
  }
  if (!secret) failWebLogin('web_login_revoked')
  const verify = () => {
    try {
      if (readPassword(account) === secret) return
    } catch { /* binding changed or revoked */ }
    failWebLogin('web_login_revoked')
  }
  return { secret, verify }
}

export function secretVariants(value: string) {
  return [value, encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)]
}

/** Shared result check: credentials, cookies and CSRF values must not echo into delivered text. */
export function assertNoSecretEcho(content: string, secrets: Iterable<string>) {
  for (const value of secrets) {
    if (!value) continue
    if (secretVariants(value).some(variant => content.includes(variant))) failWebLogin('web_login_secret')
  }
}
