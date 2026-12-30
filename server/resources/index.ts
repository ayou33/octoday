import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Account, Resource } from '../../shared/contracts.ts'
import { HttpError, errorMessage } from '../errors.ts'
import type { DocumentLink } from './url-document.ts'
import { loginSettings, readLoginPage } from './web-login.ts'
import { browserLoginSettings } from './browser-admission.ts'
import { readBrowserLoginPage, type BrowserLoginOptions } from './browser-login.ts'
import { isWebLoginAccount } from '../../shared/web-login.ts'
import { indexedResource } from './knowledge.ts'
import { extractHtmlDocument, paginateUrlDocument, urlDocumentPage } from './url-document.ts'

const maxBytes = 1_000_000
const allowedHeader = /^(authorization|cookie|api-key|x-[a-z0-9-]+)$/i
class UnavailableUrlBody extends Error {}

export async function projectDirectory(path: string) {
  if (!isAbsolute(path)) throw HttpError.coded(400, 'project_path')
  const directory = await realpath(path).catch(() => undefined)
  if (!directory || !(await stat(directory).catch(() => undefined))?.isDirectory()) throw HttpError.coded(400, 'project_access', { path })
  return directory
}

export function webUrl(value: string): URL {
  let url: URL
  try { url = new URL(value) }
  catch { throw HttpError.coded(400, 'url_required') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw HttpError.coded(400, 'resource_url')
  }
  return url
}

export function accountOrigin(account: Omit<Account, 'id'>) {
  const url = webUrl(account.origin)
  if (url.pathname !== '/' || url.search || url.hash) throw HttpError.coded(400, 'origin_format')
  if (account.type === 'header' && !allowedHeader.test(account.header)) throw HttpError.coded(400, 'header_format')
  if (account.type === 'basic' && (!account.username.trim() || account.username.includes(':'))) throw HttpError.coded(400, 'basic_username')
  if (account.type === 'form') loginSettings(account)
  else if (account.type === 'browser') browserLoginSettings(account)
  return url.origin
}

type ReadPassword = (account: Account) => string

function authHeaders(url: URL, account: Account | undefined, readPassword: ReadPassword): { headers: Record<string, string>; redact: string[] } {
  if (account && isWebLoginAccount(account)) throw HttpError.coded(400, 'web_login_invalid')
  if (!account) return { headers: {}, redact: [] }
  if (url.origin !== account.origin) throw new Error(`URL 来源与账户「${account.name}」不匹配`)
  const secret = account.credentialSource === 'saved' ? readPassword(account) : process.env[account.secretEnv]
  if (!secret) throw new Error(`缺少账户「${account.name}」的环境变量 ${account.secretEnv}`)
  if (account.type === 'basic') {
    const encoded = Buffer.from(`${account.username}:${secret}`).toString('base64')
    return { headers: { Authorization: `Basic ${encoded}` }, redact: [secret, JSON.stringify(secret).slice(1, -1), encoded] }
  }
  if (account.type === 'header') return { headers: { [account.header]: secret }, redact: [secret] }
  return { headers: { Authorization: `Bearer ${secret}` }, redact: [secret] }
}

type CachedBody = { etag: string; text: string }
const transient = new WeakSet<object>()
export function cacheOwner(owner: object, resolved: object) {
  return transient.has(resolved) ? undefined : owner
}

const validators = new WeakMap<object, Map<string, CachedBody>>()

async function fetchText(url: URL, { headers, redact }: ReturnType<typeof authHeaders>, signal: AbortSignal,
  owner?: object, resource?: Resource, link?: DocumentLink) {
  // Revalidate even on hits. Never use a previous body on error or after a credential change.
  const cache = owner && (validators.get(owner) ?? new Map<string, CachedBody>())
  if (owner && cache) validators.set(owner, cache)
  const key = createHash('sha256').update(JSON.stringify([resource?.projectId, resource?.iterationId, resource?.id,
    resource?.accountId, url.href, headers])).digest('hex')
  const previous = cache?.get(key)
  const response = await fetch(url, {
    headers: previous ? { ...headers, 'If-None-Match': previous.etag } : headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  })
  const noStore = /no-store/i.test(response.headers.get('cache-control') ?? '') || response.headers.get('vary') === '*'
  if (response.status === 304 && previous) {
    if (noStore) cache?.delete(key)
    return { content: previous.text, noStore }
  }
  cache?.delete(key)
  if (!response.ok) {
    await response.body?.cancel()
    throw new UnavailableUrlBody(`HTTP ${response.status}`)
  }
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? ''
  const html = type === 'text/html' || type === 'application/xhtml+xml'
  if (!(html || type.startsWith('text/') || type === 'application/json' || type.endsWith('+json'))) {
    await response.body?.cancel()
    throw new UnavailableUrlBody('当前响应格式无法作为文本读取')
  }
  const reader = response.body?.getReader()
  let size = 0
  let text = ''
  const decoder = new TextDecoder()
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) throw new UnavailableUrlBody('响应超过 1 MB，请使用文档的正文地址或导出文件')
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally { await reader?.cancel().catch(() => {}) }
  const secrets = [...new Set(redact)].sort((a, b) => b.length - a.length)
  for (const secret of secrets) text = text.replaceAll(secret, '[REDACTED]')
  if (html) {
    text = extractHtmlDocument(text, undefined, link)
    if (!text) throw new UnavailableUrlBody('网页响应中没有可读取的正文，请使用文档的正文地址或导出文件')
    for (const secret of secrets) text = text.replaceAll(secret, '[REDACTED]')
  }
  if (!text.trim()) throw new UnavailableUrlBody('响应中没有可读取的正文')
  const etag = response.headers.get('etag')
  if (cache && etag && !noStore) {
    cache.set(key, { etag, text })
    if (cache.size > 12) cache.delete(cache.keys().next().value!)
  }
  return { content: text, noStore }
}

export function withinDirectory(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function localPath(value: string, directory: string) {
  const absolute = isAbsolute(value)
  const target = await realpath(absolute ? value : resolve(directory, value)).catch(() => undefined)
  const stats = target ? await stat(target).catch(() => undefined) : undefined
  if (!target || (!absolute && !withinDirectory(directory, target)) || !(stats?.isFile() || stats?.isDirectory())) {
    throw HttpError.coded(400, 'resource_unreadable')
  }
  return { path: withinDirectory(directory, target) ? relative(directory, target) : target, folder: !!stats?.isDirectory() }
}

export async function resolveResource(resource: Resource, accounts: Account[], directory: string, signal: AbortSignal, readPassword: ReadPassword, owner?: object, options?: BrowserLoginOptions) {
  try {
    signal.throwIfAborted()
    let noStore = false
    let content = resource.value
    let source = '文本'
    let accountUsage = ''
    let readError: string | undefined
    if (resource.kind === 'file') {
      const local = await localPath(resource.value, directory)
      content = local.path
      source = local.folder
        ? (isAbsolute(content) ? '本机文件夹绝对路径，请读取该目录中的文件作为参考' : '项目文件夹相对路径，请读取该目录中的文件')
        : (isAbsolute(content) ? '本机文件绝对路径，请读取此文件作为参考' : '项目文件相对路径，请读取该文件')
    }
    if (resource.kind === 'url') {
      const url = webUrl(resource.value)
      source = 'URL 引用'
      if (resource.fetch) {
        const account = accounts.find(candidate => candidate.id === resource.accountId)
        if (resource.accountId && !account) throw new Error('所选 HTTP 账户已删除')
        const auth = account && isWebLoginAccount(account) ? undefined : authHeaders(url, account, readPassword)
        signal.throwIfAborted()
        try {
          const fetched = auth ? await fetchText(url, auth, signal, owner, resource, options?.link)
            : account?.type === 'browser'
              ? await readBrowserLoginPage(account, resource.value, readPassword, signal, { ...options, resourceId: options?.resourceId ?? resource.id })
              : await readLoginPage(account!, resource.value, readPassword, signal, options)
          content = fetched.content
          noStore = fetched.noStore || (!!account && isWebLoginAccount(account) && (!options || account.type === 'browser'))
          accountUsage = account?.usage?.trim() ?? ''
          source = options?.detail ? '已授权的关联详情' : `从 ${url.origin}${url.pathname} 读取的原始资料`
        } catch (error) {
          signal.throwIfAborted()
          // Transport errors can include request details. Only expose known, safe reasons.
          // Do not invite the agent to work around a rejected sign-in via the URL fallback.
          if (account && isWebLoginAccount(account)) {
            if (error instanceof HttpError && error.errorCode?.startsWith('web_login_')) throw error
            throw HttpError.coded(502, 'web_login_auth')
          }
          const reason = error instanceof UnavailableUrlBody ? error.message
            : error instanceof Error && error.name === 'TimeoutError' ? '读取超时' : '网络请求失败'
          readError = `资源「${resource.name}」读取失败 · ${reason}`
        }
      }
    }
    const result = { name: resource.name, category: resource.category, source, content, prompt: resource.prompt,
      ...(resource.kind === 'url' && resource.fetch && !readError && !options?.detail && { url: resource.value }),
      ...(accountUsage ? { accountUsage } : {}), ...(readError ? { readError } : {}) }
    if (noStore) transient.add(result)
    return result
  } catch (error) {
    if (error instanceof HttpError && error.errorCode?.startsWith('web_login_')) {
      if (['web_login_dns', 'web_login_address', 'web_login_proxy'].includes(error.errorCode)) throw error
      throw HttpError.coded(502, 'resource_failure', { name: resource.name, detail: error.message })
    }
    throw new Error(`资源「${resource.name}」读取失败 · ${errorMessage(error)}`)
  }
}

type PageSnapshot = {
  expires: number
  resource: Awaited<ReturnType<typeof resolveResource>>
  pagination: ReturnType<typeof paginateUrlDocument>
}
const pageSnapshots = new WeakMap<object, Map<string, PageSnapshot>>()

export async function resolveResourcePage(owner: object, scope: string, resource: Resource, accounts: Account[],
  directory: string, signal: AbortSignal, readPassword: ReadPassword, page = 1) {
  if (resource.kind !== 'url' || !resource.fetch) return resolveResource(resource, accounts, directory, signal, readPassword, owner)
  signal.throwIfAborted()
  const account = accounts.find(item => item.id === resource.accountId)
  if (account && isWebLoginAccount(account)) {
    const result = await resolveResource(resource, accounts, directory, signal, readPassword, owner)
    return result.readError ? result : { ...result, ...urlDocumentPage(result.content, page) }
  }
  // Recheck credential access on every page. Only a digest is used as part of the cache key.
  let key: string
  try {
    if (resource.accountId && !account) throw new Error('所选 HTTP 账户已删除')
    const { headers } = authHeaders(webUrl(resource.value), account, readPassword)
    key = createHash('sha256').update(JSON.stringify([scope, directory, resource, account, headers])).digest('hex')
  } catch {
    return resolveResource(resource, accounts, directory, signal, readPassword, owner)
  }
  const cache = pageSnapshots.get(owner) ?? new Map<string, PageSnapshot>()
  pageSnapshots.set(owner, cache)
  const now = Date.now()
  for (const [id, snapshot] of cache) if (snapshot.expires <= now) cache.delete(id)
  let snapshot = page > 1 ? cache.get(key) : undefined
  if (!snapshot) {
    cache.delete(key)
    const resolved = await resolveResource(resource, accounts, directory, signal, readPassword, owner)
    if (resolved.readError) return resolved
    if (!cacheOwner(owner, resolved)) return { ...resolved, ...urlDocumentPage(resolved.content, page) }
    snapshot = { resource: resolved, pagination: indexedResource(owner, resource, resolved.content).pagination!, expires: Date.now() + 30_000 }
    cache.set(key, snapshot)
    while (cache.size > 16) cache.delete(cache.keys().next().value!)
  }
  return { ...snapshot.resource, ...urlDocumentPage(snapshot.resource.content, page, snapshot.pagination) }
}
