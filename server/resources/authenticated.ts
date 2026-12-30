import { createHash, randomUUID } from 'node:crypto'
import type { Account, Resource } from '../../shared/contracts.ts'
import { HttpError } from '../errors.ts'
import { cacheOwner, resolveResource } from './index.ts'
import { paginateUrlDocument, urlDocumentPage } from './url-document.ts'
import { authorizedDetail } from './web-login.ts'
import { cancelBrowserLogins, type BrowserVerificationEvent } from './browser-login.ts'
import { isWebLoginAccount } from '../../shared/web-login.ts'

type Snapshot = {
  document: Awaited<ReturnType<typeof resolveResource>>
  pagination: ReturnType<typeof paginateUrlDocument>
  fetchedAt: number
}
type Entry = {
  resourceId: string
  version: string
  expires: number
  refs: Map<string, string>
  pending?: Promise<Snapshot>
  snapshot?: Snapshot
}
const attempts = new WeakMap<object, Map<string, Entry>>()
const lifetime = 300_000
const capacity = 12

export function releaseAuthenticatedPages(attempt: object) {
  cancelBrowserLogins({ owner: attempt })
  attempts.get(attempt)?.clear()
  attempts.delete(attempt)
}

export type AccessAudit = {
  method: Account['type']
  source: 'network' | 'snapshot' | 'shared'
  page: number
  detail: boolean
  outcome: 'success' | 'failed'
  loginAttempted: boolean
  cacheMiss?: 'empty' | 'expired' | 'changed' | 'policy'
  storage?: 'allowed' | 'forbidden'
  elapsedMs: number
}

// Bind every reference to a link extracted from this exact document. Clients never pass a URL.
function linkRenderer(resource: Resource, account: Account, refs: Map<string, string>, linked: Map<string, string>, detail: boolean, previous?: Map<string, string>) {
  const existing = new Map(Array.from(previous ?? [], ([id, url]) => [url, id]))
  const byUrl = new Map<string, string>()
  return (href: string) => {
    const url = URL.parse(href, resource.value)
    if (!url || url.origin !== account.origin || url.username || url.password || url.href === resource.value) return ''
    const number = url.pathname.match(/\/(\d{1,18})\/?$/)?.[1]
    const label = number ? '#' + number : ''
    const explicit = linked.get(url.href)
    if (explicit) return [label, '[详情 ' + explicit + ']'].filter(Boolean).join(' ')
    if (detail || account.type !== 'form' || !authorizedDetail(account, url)) return label
    let id = byUrl.get(url.href)
    if (!id && refs.size < 512) {
      id = existing.get(url.href) ?? randomUUID()
      refs.set(id, url.href)
      byUrl.set(url.href, id)
    }
    return id ? [label, '[详情 resource:' + resource.id + ':detail:' + id + ']'].filter(Boolean).join(' ') : label
  }
}

export async function authenticatedPage(options: {
  owner: object; resource: Resource; account: Account; directory: string; signal: AbortSignal
  authorize: () => string; audit: (event: AccessAudit) => void; linked: Map<string, string>
  page?: number; detailId?: string
  onVerification?: (event: BrowserVerificationEvent) => void
}) {
  const { owner, resource, account, directory, signal, authorize, audit, linked, page = 1, detailId, onVerification } = options
  const started = Date.now()
  const event: AccessAudit = { method: account.type, source: 'network', page, detail: !!detailId, outcome: 'failed', loginAttempted: false, elapsedMs: 0 }
  const cache = attempts.get(owner) ?? new Map<string, Entry>()
  attempts.set(owner, cache)
  let miss: AccessAudit['cacheMiss'] = 'empty'
  // A change of credentials invalidates the body and every derived detail reference.
  const fingerprint = () => createHash('sha256').update(JSON.stringify([resource, account, authorize()])).digest('hex')
  try {
    signal.throwIfAborted()
    const invalidate = (version?: string) => {
      for (const [key, entry] of cache) {
        if (entry.resourceId === resource.id && entry.version !== version) {
          miss = 'changed'
          cache.delete(key)
        }
      }
    }
    let root: string
    try { root = fingerprint() }
    catch (error) { invalidate(); throw error }
    invalidate(root)
    const key = detailId ? root + ':' + detailId : root
    for (const [id, entry] of cache) if (entry.expires <= started) {
      if (id === key) miss = 'expired'
      cache.delete(id)
    }
    const parent = cache.get(root)
    const detail = detailId && parent?.refs.get(detailId)
    if (detailId && !detail) throw HttpError.coded(403, 'detail_expired')
    const entry = cache.get(key)
    const verify = () => {
      signal.throwIfAborted()
      if (fingerprint() !== root || attempts.get(owner) !== cache || (detailId && cache.get(root) !== parent)) throw HttpError.coded(403, 'resource_read_disabled')
    }
    let snapshot: Snapshot
    if (entry?.snapshot) {
      event.source = 'snapshot'
      snapshot = entry.snapshot
    } else if (entry?.pending) {
      event.source = 'shared'
      snapshot = await entry.pending
    } else {
      if (cache.size >= capacity && !entry) {
        const oldest = [...cache].find(([id, row]) => !row.pending && id !== root)
        if (!oldest) throw HttpError.coded(429, 'service_busy')
        cache.delete(oldest[0])
      }
      event.cacheMiss = entry ? 'policy' : miss
      const row: Entry = { resourceId: resource.id, version: root, expires: started + lifetime, refs: new Map() }
      cache.set(key, row)
      const link = linkRenderer(resource, account, row.refs, linked, !!detail, entry?.refs)
      row.pending = resolveResource(resource, [account], directory, signal, () => {
        verify()
        return authorize()
      }, undefined, {
        link, detail, onLogin: () => { event.loginAttempted = true },
        onVerification, sessionOwner: owner, resourceId: resource.id,
      }).then(document => {
        verify()
        if (document.readError) throw HttpError.coded(502, 'resource_failure', { name: resource.name, detail: document.readError })
        const value = { document, pagination: paginateUrlDocument(document.content), fetchedAt: Date.now() }
        if (cacheOwner(owner, document)) row.snapshot = value
        event.storage = row.snapshot ? 'allowed' : 'forbidden'
        return value
      })
      try { snapshot = await row.pending }
      catch (error) { if (cache.get(key) === row) cache.delete(key); throw error }
      finally { delete row.pending }
    }
    verify()
    const { document, pagination, fetchedAt } = snapshot
    const section = urlDocumentPage(document.content, page, pagination)
    event.outcome = 'success'
    return { ...document, ...section, access: {
      method: isWebLoginAccount(account) ? 'web-login' : account.type,
      authenticated: isWebLoginAccount(account) ? true : undefined, credentialsApplied: true,
      source: event.source, cacheMiss: event.cacheMiss, storage: event.storage, fetchedAt: new Date(fetchedAt).toISOString(), page, pageCount: pagination.pages.length,
      detail: !!detail,
    } }
  } finally {
    audit({ ...event, elapsedMs: Date.now() - started })
  }
}
