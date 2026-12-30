import { advance, history } from './progress.ts'
import { guestCss } from './guest-styles.ts'
import { guestFontCss, readGuestFontAsset } from './guest-fonts.ts'
import { guestJs } from './guest-client.ts'
import { pageHtml } from './guest-page.ts'
import { guestThemeJs } from './guest-theme.ts'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { collaborationDefaults } from './collaboration.ts'
import { CollaborationError, type CollaborationService } from './service.ts'
import { errorMessage } from '../errors.ts'

export type CollaborationPendingHandler = (iterationId:string, requestId:string, version:number, phase?:string)=>void

// Pending notifications run after the business transaction has committed. A failing callback
// must never turn a committed write into an HTTP error.
function notifyPending(options: CollaborationListenerOptions, iterationId: string, requestId: string, version: number, phase?: string) {
  try { options.onPending?.(iterationId, requestId, version, phase) }
  catch (error) { console.error(`协作待处理通知失败 · ${errorMessage(error)}`) }
}

export type CollaborationListenerOptions = {
  service: CollaborationService
  certPem: string
  keyPem: string
  host: string
  port: number
  publicHosts: readonly string[]
  onPending?: CollaborationPendingHandler
  rateLimit?: { sessionPerMinute?: number; ipPerMinute?: number }
}

export type CollaborationListener = {
  server: Server
  port: number
  allowedHosts: string[]
  urls: string[]
  close: () => Promise<void>
}

class ListenerError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
}

const sessionCookieName = '__Host-octoday_collab_session'
const csrfCookieName = '__Host-octoday_collab_csrf'
const responseHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}

function pageNumber(value: string | null, min: number, max: number) {
  if (value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}

function chunks<T>(items: readonly T[], size = 200): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}

function parseCookies(header: string | undefined) {
  const cookies: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index < 1) continue
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return cookies
}

function appendCookie(res: ServerResponse, cookie: string) {
  const existing = res.getHeader('Set-Cookie')
  if (!existing) res.setHeader('Set-Cookie', cookie)
  else if (Array.isArray(existing)) res.setHeader('Set-Cookie', [...existing, cookie])
  else res.setHeader('Set-Cookie', [String(existing), cookie])
}

function sessionCookie(token: string, persistent: boolean) {
  const maxAge = persistent ? `; Max-Age=${Math.floor(collaborationDefaults.persistentAbsoluteMs / 1000)}` : ''
  return `${sessionCookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax${maxAge}`
}

function clearedSessionCookie() {
  return `${sessionCookieName}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
}

function csrfCookie(token: string) {
  return `${csrfCookieName}=${token}; Path=/; Secure; SameSite=Lax`
}

function ensureCsrfCookie(req: IncomingMessage, res: ServerResponse) {
  const cookies = parseCookies(req.headers.cookie)
  if (cookies[csrfCookieName]) return cookies[csrfCookieName]!
  const token = randomBytes(24).toString('base64url')
  appendCookie(res, csrfCookie(token))
  return token
}

function json(res: ServerResponse, status: number, body: unknown) {
  if (res.writableEnded) return
  const data = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, { ...responseHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': data.length })
  res.end(data)
}

function html(res: ServerResponse, body: string) {
  const data = Buffer.from(body, 'utf8')
  res.writeHead(200, { ...responseHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': data.length })
  res.end(data)
}

function asset(res: ServerResponse, contentType: string, body: string | Buffer, cacheControl = 'no-store') {
  const data = typeof body === 'string' ? Buffer.from(body, 'utf8') : body
  res.writeHead(200, { ...responseHeaders, 'Content-Type': contentType, 'Cache-Control': cacheControl, 'Content-Length': data.length })
  res.end(data)
}

async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) throw new ListenerError(415, 'json_required', '需要 JSON 请求')
  const parts: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    bytes += buffer.length
    if (bytes > limit) throw new ListenerError(413, 'body_limit', '请求内容超过上限')
    parts.push(buffer)
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('object required')
    return value as Record<string, unknown>
  } catch { throw new ListenerError(400, 'invalid_json', '请求格式无效') }
}

function hostKey(host: string, port: number) {
  const lower = host.toLowerCase()
  return lower.includes(':') && !lower.startsWith('[') ? `[${lower}]:${port}` : `${lower}:${port}`
}

export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>()
  private lastSweep = -Infinity
  /** Number of tracked keys; exposed for capacity checks and diagnostics. */
  get size() { return this.buckets.size }
  private sweep(now: number) {
    if (now - this.lastSweep < 60_000) return
    this.lastSweep = now
    const cutoff = now - 60_000
    for (const [key, times] of this.buckets) {
      const last = times[times.length - 1]
      if (last === undefined || last <= cutoff) this.buckets.delete(key)
    }
  }
  check(key: string, limit: number, now: number) {
    if (!Number.isFinite(limit) || limit <= 0) return true
    // Session and IP buckets are long-lived across a listener's lifetime. Once the table
    // grows, drop keys whose last write is outside the window so stale sessions cannot grow it forever.
    if (this.buckets.size >= 1024) this.sweep(now)
    const recent = (this.buckets.get(key) ?? []).filter(time => time > now - 60_000)
    if (recent.length >= limit) {
      this.buckets.set(key, recent)
      return false
    }
    recent.push(now)
    this.buckets.set(key, recent)
    return true
  }
}

/**
 * Independent HTTPS listener for collaboration verification. It rejects all workbench
 * paths and only serves the static guest shell and the permitted collaboration API.
 */
export async function startCollaborationListener(options: CollaborationListenerOptions): Promise<CollaborationListener> {
  const service = options.service
  const limiter = new SlidingWindowLimiter()
  const sessionLimit = options.rateLimit?.sessionPerMinute ?? collaborationDefaults.writePerSessionPerMinute
  const ipLimit = options.rateLimit?.ipPerMinute ?? collaborationDefaults.writePerIpPerMinute
  const active = new Set<Promise<void>>()
  const server = createServer({ cert: options.certPem, key: options.keyPem }, (req, res) => {
    const pending = handle(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return }
      if (error instanceof CollaborationError) {
        if (error.status === 404) return json(res, 404, { error: 'not_found' })
        return json(res, error.status, { error: error.code, message: error.message })
      }
      if (error instanceof ListenerError) return json(res, error.status, { error: error.code, message: error.message })
      return json(res, 500, { error: 'internal_error' })
    })
    active.add(pending)
    void pending.finally(() => active.delete(pending))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => { server.off('listening', onListening); reject(error) }
      const onListening = () => { server.off('error', onError); resolve() }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(options.port, options.host)
    })
  } catch (error) {
    server.removeAllListeners('error')
    server.removeAllListeners('listening')
    try {
      if (server.listening) {
        const closed = new Promise<void>(resolve => server.close(() => resolve()))
        server.closeAllConnections()
        await closed
      }
    } catch { /* The failed listener must not keep resources alive. */ }
    throw error
  }
  const address = server.address()
  const port = address && typeof address !== 'string' ? address.port : options.port
  const allowedHosts = [...new Set(options.publicHosts.flatMap(host => {
    const key = hostKey(host, port)
    return port === 443 ? [key, host.toLowerCase()] : [key]
  }))]

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host?.toLowerCase()
    if (!host || !allowedHosts.includes(host)) return json(res, 403, { error: 'forbidden' })
    if (req.headers.origin && req.headers.origin.toLowerCase() !== `https://${host}`) return json(res, 403, { error: 'forbidden' })
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) return json(res, 400, { error: 'invalid_path' })
    let url: URL
    try { url = new URL(req.url, `https://${host}`) } catch { return json(res, 400, { error: 'invalid_path' }) }
    const pathname = url.pathname
    const pathParts = pathname.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part) } catch { throw new ListenerError(400, 'invalid_path', '路径无效') } })
    const method = req.method ?? 'GET'
    const cookies = parseCookies(req.headers.cookie)
    const sessionToken = cookies[sessionCookieName]
    const ip = req.socket.remoteAddress ?? ''
    const now = service.now()
    const csrf = (write = false) => {
      const token = ensureCsrfCookie(req, res)
      if (!write) return token
      const header = req.headers['x-collab-csrf']
      if (!cookies[csrfCookieName] || !header || String(header) !== cookies[csrfCookieName]) {
        throw new ListenerError(403, 'forbidden', '缺少或无效的防伪令牌')
      }
      return token
    }
    const writeLimit = (authSessionId?: string) => {
      if (!limiter.check(`ip:${ip}`, ipLimit, now)) throw new ListenerError(429, 'rate_limited', '请求过于频繁')
      if (authSessionId && !limiter.check(`session:${authSessionId}`, sessionLimit, now)) {
        throw new ListenerError(429, 'rate_limited', '请求过于频繁')
      }
    }

    // Static guest shell and assets only. No workbench build, Vite middleware or source maps.
    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/collab-assets/guest-theme.js') return asset(res, 'text/javascript; charset=utf-8', guestThemeJs)
      if (pathname === '/collab-assets/guest.js') return asset(res, 'text/javascript; charset=utf-8', guestJs)
      if (pathname === '/collab-assets/guest.css') return asset(res, 'text/css; charset=utf-8', guestCss)
      if (pathname === '/collab-assets/fonts.css') {
        return asset(res, 'text/css; charset=utf-8', await guestFontCss(), 'private, max-age=86400')
      }
      if (pathParts[0] === 'collab-assets' && pathParts[1] === 'fonts' && pathParts.length === 3 && pathParts[2]) {
        const font = await readGuestFontAsset(pathParts[2])
        if (!font) return json(res, 404, { error: 'not_found' })
        return asset(res, font.mime, font.data, 'private, max-age=86400')
      }
      if (pathname === '/check') return html(res, pageHtml)
      if (pathname === '/' || /^\/invite\/[^/]+$/.test(pathname)) {
        ensureCsrfCookie(req, res)
        return html(res, pageHtml)
      }
      if (pathname === '/collab-api/invitation' || pathParts[0] === 'collab-api') {
        // fall through to API handling below
      } else {
        return json(res, 404, { error: 'not_found' })
      }
    }

    if (pathParts[0] !== 'collab-api') return json(res, 404, { error: 'not_found' })
    const [, area, id, action] = pathParts

    if (area === 'invitation' && id && method === 'GET' && pathParts.length === 3) {
      const preview = service.previewInvitation(id, { currentToken: sessionToken, now })
      ensureCsrfCookie(req, res)
      return json(res, 200, preview)
    }
    if (area === 'invitation' && id && pathParts.length === 4 && action === 'redeem' && method === 'POST') {
      csrf(true)
      writeLimit()
      const body = await readJson(req, 64_000)
      const temporary = body.temporary === true
      const actionValue = body.action === 'continue' || body.action === 'new' ? body.action : undefined
      const result = service.redeemInvitation(id, {
        name: typeof body.name === 'string' ? body.name : undefined,
        action: actionValue,
        temporary,
        currentToken: sessionToken,
        ip,
        now,
      })
      appendCookie(res, sessionCookie(result.sessionToken, result.session.mode === 'persistent'))
      ensureCsrfCookie(req, res)
      return json(res, 200, { guest: { id: result.guest.id, name: result.guest.name }, iterationId: result.iterationId, mode: result.session.mode })
    }
    if (area === 'session' && pathParts.length === 2 && method === 'GET') {
      const auth = service.requireAccess(sessionToken, undefined, now)
      const iterations = service.authorizedIterations(sessionToken, now)
      ensureCsrfCookie(req, res)
      return json(res, 200, { guest: { id: auth.guest.id, name: auth.guest.name }, mode: auth.session.mode, iterations })
    }
    const expectedGuest = req.headers['x-collab-identity']
    if (expectedGuest && service.authenticate(sessionToken, now)?.guest.id !== expectedGuest) {
      return json(res, 409, { error: 'identity_changed' })
    }
    if (area === 'logout' && pathParts.length === 2 && method === 'POST') {
      csrf(true)
      service.logout(sessionToken, now)
      appendCookie(res, clearedSessionCookie())
      return json(res, 200, { ok: true })
    }
    if (area === 'iterations' && pathParts.length === 2 && method === 'GET') {
      return json(res, 200, service.authorizedIterations(sessionToken, now))
    }
    if (area === 'iterations' && id && action === 'requests' && pathParts.length === 4) {
      if (method === 'GET') {
        const limit = pageNumber(url.searchParams.get('limit'), 1, 200)
        const offset = pageNumber(url.searchParams.get('offset'), 0, 1_000_000_000) ?? 0
        const requests = service.listOwnRequests(sessionToken, id, now, { limit, offset })
        const states = new Map<string, Record<string, unknown>>()
        for (const group of chunks(requests.map(request => request.id))) {
          if (!group.length) continue
          const rows = service.db.prepare(`SELECT id,phase,revision,round FROM collab_inbox WHERE id IN (${group.map(() => '?').join(',')})`)
            .all(...group) as Record<string, unknown>[]
          for (const row of rows) states.set(String(row.id), { phase: row.phase, revision: row.revision, round: row.round })
        }
        return json(res, 200, requests.map(request => ({ ...request, ...(states.get(request.id) ?? {}) })))
      }
      if (method === 'POST') {
        csrf(true)
        const auth = service.authenticate(sessionToken, now)
        if (!auth) throw new CollaborationError('not_found', 404, '不可访问')
        writeLimit(auth.session.id)
        const body = await readJson(req, collaborationDefaults.bodyLimitBytes)
        const attachments = Array.isArray(body.attachments) ? body.attachments as Record<string, unknown>[] : []
        if (attachments.length > collaborationDefaults.imageMaxCount) throw new ListenerError(400, 'image_count_limit', '截图数量超过上限')
        const attachmentIds: string[] = []
        try {
          for (const attachment of attachments) {
            if (typeof attachment.data !== 'string') throw new ListenerError(400, 'image_format', '图片内容无效')
            const uploaded = await service.uploadAttachment(sessionToken, id, { data: attachment.data, mimeType: typeof attachment.mimeType === 'string' ? attachment.mimeType : undefined }, now)
            attachmentIds.push(uploaded.id)
          }
          const request = service.submitRequest(sessionToken, id, {
            previousId:typeof body.previousId==='string'?body.previousId:undefined,
            clientRequestId: typeof body.clientRequestId === 'string' ? body.clientRequestId : undefined,
            type: body.type as never, title: String(body.title ?? ''), description: String(body.description ?? ''),
            expectedResult: typeof body.expectedResult === 'string' ? body.expectedResult : undefined,
            links: Array.isArray(body.links) ? body.links.map(String) : undefined, attachmentIds:body.attachments===undefined?undefined:attachmentIds,
          }, service.now())
          notifyPending(options,request.iterationId,request.id,request.currentVersion)
        return json(res, 201, request)
        } catch (error) {
          for (const attachmentId of attachmentIds) service.discardAttachment(attachmentId, auth.guest.id)
          throw error
        }
      }
    }
    if (area === 'requests' && id && pathParts.length === 3 && method === 'GET') {
      return json(res, 200, {...service.getOwnRequest(sessionToken, id, now),events:history(service.db,id)})
    }
    if(area==='requests' && id && pathParts.length===4 && action==='progress' && method==='POST'){
      csrf(true)
      const auth=service.requireAccess(sessionToken,undefined,now)
      writeLimit(auth.session.id)
      const result=await advance(service,id,await readJson(req,collaborationDefaults.bodyLimitBytes),{token:sessionToken!})
      // Idempotent replays (created:false) are already committed and must not notify again.
      if(result.created && result.iterationId && result.revision)notifyPending(options,result.iterationId,id,result.revision,result.state)
      return json(res,200,result)
    }
    if (area === 'requests' && id && pathParts.length === 4 && action === 'version' && method === 'POST') {
      csrf(true)
      const auth = service.authenticate(sessionToken, now)
      if (!auth) throw new CollaborationError('not_found', 404, '不可访问')
      writeLimit(auth.session.id)
      const body = await readJson(req, collaborationDefaults.bodyLimitBytes)
      const attachments = Array.isArray(body.attachments) ? body.attachments as Record<string, unknown>[] : []
      const current = service.getOwnRequest(sessionToken, id)
      const retained = Array.isArray(body.retain) ? body.retain.map(String) : []
      if (retained.some(key => !current.attachmentIds.includes(key)) || retained.length + attachments.length > collaborationDefaults.imageMaxCount) throw new ListenerError(400,'image_count_limit','截图无效')
      const attachmentIds: string[] = []
      try {
        for (const attachment of attachments) {
          if (typeof attachment.data !== 'string') throw new ListenerError(400, 'image_format', '图片内容无效')
          const uploaded = await service.uploadAttachment(sessionToken, service.getOwnRequest(sessionToken, id, now).iterationId, { data: attachment.data }, now)
          attachmentIds.push(uploaded.id)
        }
        const request = service.updateRequest(sessionToken, id, Number(body.expectedVersion), {
          clientRequestId:typeof body.clientRequestId==='string'?body.clientRequestId:undefined,
          type: body.type as never, title: String(body.title ?? ''), description: String(body.description ?? ''),
          expectedResult: typeof body.expectedResult === 'string' ? body.expectedResult : undefined,
          links: Array.isArray(body.links) ? body.links.map(String) : undefined, attachmentIds: [...retained,...attachmentIds],
        }, service.now())
        notifyPending(options,request.iterationId,request.id,request.currentVersion)
        return json(res, 200, request)
      } catch (error) {
        for (const attachmentId of attachmentIds) service.discardAttachment(attachmentId, auth.guest.id)
        throw error
      }
    }
    if (area === 'requests' && id && pathParts.length === 4 && action === 'withdraw' && method === 'POST') {
      csrf(true)
      const auth = service.authenticate(sessionToken, now)
      if (!auth) throw new CollaborationError('not_found', 404, '不可访问')
      writeLimit(auth.session.id)
      const body = await readJson(req, 8_000)
      return json(res, 200, service.withdrawRequest(sessionToken, id, body.expectedVersion === undefined ? undefined : Number(body.expectedVersion), now))
    }
    if (area === 'attachments' && id && pathParts.length === 3 && method === 'GET') {
      const attachment = service.getAttachment(sessionToken, id, now)
      res.writeHead(200, {
        ...responseHeaders, 'Content-Type': attachment.mimeType, 'Content-Length': attachment.data.length,
        'Cache-Control': 'no-store',
      })
      res.end(attachment.data)
      return
    }
    return json(res, 404, { error: 'not_found' })
  }

  let closing: Promise<void> | undefined
  return {
    server,
    port,
    allowedHosts,
    urls: options.publicHosts.map(host => `https://${hostKey(host, port)}`),
    close() {
      if (closing) return closing
      closing = (async () => {
        const closed = new Promise<void>(resolve => {
          if (!server.listening) { resolve(); return }
          server.close(() => resolve())
        })
        server.closeAllConnections()
        await closed
        await Promise.allSettled(active)
      })()
      return closing
    },
  }
}
