import { homedir } from 'node:os'
import { parse, resolve } from 'node:path'
import { realpathSync } from 'node:fs'

export type Sensitivity = 'ordinary' | 'restricted' | 'secret'
const normalize = (s: string) => s.replaceAll('\\', '/').toLowerCase().replace(/\/+$/, '')
function canonical(path: string) {
  try { return normalize(realpathSync.native(path)) } catch { return normalize(resolve(path)) }
}

export function classifyPath(path: string, data?: string): Sensitivity {
  if (/^[\\/]{2}/.test(path)) return 'restricted'
  const actual = canonical(path)
  const directory = data && data !== '.' ? canonical(data) : undefined
  const home = normalize(homedir())
  const root = normalize(parse(resolve(path)).root)
  for (const name of [normalize(path), actual]) {
    if (directory && (name === directory || name.startsWith(directory + '/'))) return 'secret'
    if (/(?:^|\/)(?:\.octoday|\.front-day)\.preferences\.json(?:\.|$)|(?:^|\/)workbench\.sqlite\.key(?:\.|$)/.test(name)) return 'secret'
    if (/(?:^|\/)(?:\.octoday|\.front-day|\.aws\/credentials|\.ssh\/id_[^/.]+|\.npmrc|\.netrc|\.git-credentials|\.codex\/auth\.json|\.docker\/config\.json)(?:\/|$)/.test(name)
      || /(?:firefox\/profiles|mozilla\/firefox|user data|chromium|google-chrome|microsoft-edge)\/.*(?:cookies(?:\.sqlite)?|login data|logins\.json|key4\.db|local state)$/.test(name)
      || /\.(?:key|p12|pfx)$/.test(name)) return 'secret'
    if (name === root || name === normalize(resolve(homedir(), '..')) || name === home || [home + '/documents', home + '/desktop', home + '/downloads'].includes(name) || /(?:^|\/)(?:\.env(?:\.(?!example$|sample$)[^/]+)?|\.ssh|\.aws|\.gnupg|\.kube)(?:\/|$)|\.pem$/.test(name)) return 'restricted'
  }
  return 'ordinary'
}

const providerEnv: Record<string, RegExp> = {
  copilot: /^(?:GITHUB|GH|COPILOT)_/, opencode: /^(?:OPENCODE|OPENAI|ANTHROPIC|GEMINI|GOOGLE|OPENROUTER)_/,
  cursor: /^CURSOR_/, claude: /^(?:CLAUDE|ANTHROPIC)_/, codex: /^(?:CODEX|OPENAI)_/,
  antigravity: /^(?:GOOGLE|GEMINI|ANTIGRAVITY)_/,
}
export function childEnvironment(provider?: string, exclude: string[] = [], source = process.env) {
  const denied = new Set(exclude.map(name => name.toUpperCase()))
  return Object.fromEntries(Object.entries(source).filter(([key]) => {
    const name = key.toUpperCase()
    if (denied.has(name) || /^(?:AWS_SESSION_TOKEN|AWS_SECRET_ACCESS_KEY|AZURE_CLIENT_SECRET|DATABASE_URL|REDIS_URL|NPM_CONFIG_.*AUTH.*|DOCKER_AUTH_CONFIG)$/.test(name)) return false
    if (/^(?:OCTODAY|FRONT_DAY)_(?:DATA_DIR|PREFERENCES_FILE|PORT|COLLAB_|ADMIN_|CONTEXT_|MANAGER_|PAIR)/.test(name)) return false
    if (!/(?:^|_)(?:API_?KEY|TOKEN|PASSWORD|PASSWD|SECRET|SECRET_KEY|PRIVATE_KEY|ACCESS_KEY_ID|CREDENTIALS|COOKIE|AUTHORIZATION)(?:_|$)/.test(name)) return true
    return !!provider && !!providerEnv[provider]?.test(name)
  }))
}

export function redactText(text: string) {
  return text.replace(/([?&](?:access_token|api_key|token|signature|secret|password)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/\b(?:od[mt]_[\da-f]{64}|sk-[a-z0-9_-]{20,}|[\da-f]{24})\b/gi, '[REDACTED]')
    .replace(/(-----BEGIN [\w ]*PRIVATE KEY-----)[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/(\b(?:cookie|set-cookie)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:authorization|proxy-authorization|set-cookie|cookie|password|passwd|client_secret|access_token|refresh_token|api[_-]?key)\b["']?\s*[:=]\s*)(?:Bearer\s+|Basic\s+)?(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/gi, '$1[REDACTED]')
    .replace(/(\bBearer\s+)[\w.+/=-]{12,}/gi, '$1[REDACTED]')
}

// Only sanitize untrusted output. Never alter the actual RPC request or reply.
export function redact<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T
  if (Array.isArray(value)) return value.map(redact) as T
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    /^(?:password|passwd|secret|access_?token|refresh_?token|api_?key|cookie|set-cookie|authorization|token|private_?key|client_?secret)$/i.test(key) && typeof item === 'string'
      ? '[REDACTED]' : redact(item)])) as T
}
