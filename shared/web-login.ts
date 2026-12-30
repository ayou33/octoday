// Shared auth-type capabilities and credential binding for the static form path
// and the local-browser path. Deliberately small: no generic auth framework.

export const webLoginAccountTypes = ['form', 'browser'] as const
export type WebLoginAccountType = typeof webLoginAccountTypes[number]

export function isWebLoginAccountType(type: string): type is WebLoginAccountType {
  return (webLoginAccountTypes as readonly string[]).includes(type)
}

export function isWebLoginAccount(account: { type: string }) {
  return isWebLoginAccountType(account.type)
}

/** Types that may store a locally encrypted password. */
export function usesSavedPassword(type: string) {
  return type === 'basic' || isWebLoginAccountType(type)
}

export type BrowserLoginRules = {
  usernameField?: string
  passwordField?: string
  submitText?: string
  contentSelector?: string
}

export const browserFieldNamePattern = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/
export const browserSubmitTextPattern = /^[^\u0000-\u001f]{1,80}$/
const contentTags = 'main|article|section|div|table|tbody|thead|tfoot|tr|td|ul|ol|li|dl|dt|dd|figure|figcaption|pre|blockquote|span|p'
export const browserContentSelectorPattern =
  new RegExp(`^(?:#[A-Za-z_][A-Za-z0-9_-]{0,63}|\\.[A-Za-z_][A-Za-z0-9_-]{0,63}|(?:${contentTags})(?:#[A-Za-z_][A-Za-z0-9_-]{0,63}|\\.[A-Za-z_][A-Za-z0-9_-]{0,63})?|\\[data-[a-z0-9-]{1,40}="[A-Za-z0-9 _.:-]{1,64}"\\])$`)

export function isBrowserFieldName(value: string) {
  return browserFieldNamePattern.test(value)
}

export function isBrowserContentSelector(value: string) {
  return browserContentSelectorPattern.test(value)
}

/**
 * Fingerprint used to seal and verify locally saved passwords.
 * Keep the exact legacy shape for existing account types so stored secrets keep opening.
 */
export function accountCredentialBinding(account: {
  id: string; type: string; origin: string; username: string; webLogin?: unknown
}) {
  const binding: unknown[] = [account.id, account.origin, account.username]
  if (account.type === 'browser') binding.push('browser', JSON.stringify(account.webLogin ?? null))
  else if (account.type === 'form') binding.push(JSON.stringify(account.webLogin))
  return JSON.stringify(binding)
}
