import { randomBytes } from 'node:crypto'
import { createServer } from 'node:https'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { collaborationDefaults } from './collaboration.ts'
import { CollaborationError, type CollaborationService } from './service.ts'

export type CollaborationListenerOptions = {
  service: CollaborationService
  certPem: string
  keyPem: string
  host: string
  port: number
  publicHosts: readonly string[]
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

function asset(res: ServerResponse, contentType: string, body: string) {
  const data = Buffer.from(body, 'utf8')
  res.writeHead(200, { ...responseHeaders, 'Content-Type': contentType, 'Cache-Control': 'no-store', 'Content-Length': data.length })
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

class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>()
  check(key: string, limit: number, now: number) {
    if (!Number.isFinite(limit) || limit <= 0) return true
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

const guestCss = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; padding: 16px; max-width: 720px; margin-inline: auto; }
button { margin: 4px 4px 4px 0; padding: 6px 12px; }
input, textarea, select { display: block; width: 100%; margin: 4px 0 12px; box-sizing: border-box; }
.card { border: 1px solid #8884; border-radius: 8px; padding: 12px; margin: 8px 0; }
`

const guestJs = `(function () {
  var app = document.getElementById('app');
  function csrf() { var m = document.cookie.match(new RegExp('(?:^|; )' + '__Host-octoday_collab_csrf' + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : ''; }
  function el(tag, text) { var n = document.createElement(tag); if (text !== undefined && text !== null) n.textContent = String(text); return n; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  async function api(path, options) {
    options = options || {};
    var method = options.method || 'GET';
    var headers = {};
    if (options.body) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-Collab-CSRF'] = csrf();
    var response = await fetch(path, { method: method, headers: headers, body: options.body ? JSON.stringify(options.body) : undefined, credentials: 'same-origin' });
    var data = null;
    try { data = await response.json(); } catch (e) {}
    if (!response.ok) { var error = new Error((data && data.message) || '请求失败'); error.status = response.status; error.code = data && data.error; throw error; }
    return data;
  }
  function message(text) { clear(app); app.appendChild(el('p', text)); }
  async function renderInvite(token) {
    var preview;
    try { preview = await api('/collab-api/invitation/' + encodeURIComponent(token)); }
    catch (e) { message('邀请不可用或已过期'); return; }
    clear(app);
    app.appendChild(el('h1', preview.iteration.name));
    app.appendChild(el('p', preview.iteration.description || ''));
    if (preview.kind === 'recovery') app.appendChild(el('p', '恢复身份后，旧设备会话将失效。'));
    if (preview.currentGuest) {
      app.appendChild(el('p', '当前身份：' + preview.currentGuest.name));
      var cont = el('button', '以当前身份加入');
      cont.onclick = function () { redeem(token, { action: 'continue' }); };
      app.appendChild(cont);
      var other = el('button', '使用其他身份');
      other.onclick = function () { newIdentity(token, true); };
      app.appendChild(other);
    } else {
      newIdentity(token, false);
    }
  }
  function newIdentity(token, forceNew) {
    clear(app);
    if (forceNew) app.appendChild(el('h1', '使用新身份'));
    var name = document.createElement('input');
    name.placeholder = '称呼';
    app.appendChild(name);
    var label = document.createElement('label');
    var temporary = document.createElement('input');
    temporary.type = 'checkbox';
    label.appendChild(temporary);
    label.appendChild(document.createTextNode(' 临时访问'));
    app.appendChild(label);
    var button = el('button', '确认进入');
    button.onclick = function () { redeem(token, { action: forceNew ? 'new' : undefined, name: name.value, temporary: temporary.checked }); };
    app.appendChild(button);
  }
  async function redeem(token, body) {
    try {
      await api('/collab-api/invitation/' + encodeURIComponent(token) + '/redeem', { method: 'POST', body: body });
      history.replaceState(null, '', '/');
      renderApp();
    } catch (e) { alert(e.message); }
  }
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { var value = String(reader.result || ''); resolve({ mimeType: file.type, data: value.split(',')[1] || '' }); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(file);
    });
  }
  async function renderApp() {
    var session;
    try { session = await api('/collab-api/session'); }
    catch (e) { message('请通过邀请链接进入'); return; }
    clear(app);
    var header = el('div');
    header.appendChild(el('strong', session.guest.name));
    var logout = el('button', '退出当前身份');
    logout.onclick = async function () { await api('/collab-api/logout', { method: 'POST', body: {} }); clear(app); message('已退出当前身份'); };
    header.appendChild(logout);
    app.appendChild(header);
    if (!session.iterations.length) { app.appendChild(el('p', '当前没有可访问的迭代')); return; }
    var select = document.createElement('select');
    session.iterations.forEach(function (iteration) { var option = document.createElement('option'); option.value = iteration.id; option.textContent = iteration.name; select.appendChild(option); });
    app.appendChild(select);
    var list = el('div');
    var form = el('form');
    var title = document.createElement('input'); title.placeholder = '标题'; form.appendChild(title);
    var description = document.createElement('textarea'); description.placeholder = '详细描述'; description.rows = 4; form.appendChild(description);
    var expected = document.createElement('textarea'); expected.placeholder = '期望结果（可选）'; expected.rows = 2; form.appendChild(expected);
    var links = document.createElement('textarea'); links.placeholder = '资料链接（每行一条，可选）'; links.rows = 2; form.appendChild(links);
    var files = document.createElement('input'); files.type = 'file'; files.accept = 'image/png,image/jpeg,image/webp'; files.multiple = true; form.appendChild(files);
    var submit = el('button', '提交请求'); submit.type = 'submit'; form.appendChild(submit);
    app.appendChild(form);
    app.appendChild(list);
    async function load() {
      var iterationId = select.value;
      var requests = await api('/collab-api/iterations/' + encodeURIComponent(iterationId) + '/requests');
      clear(list);
      requests.forEach(function (request) {
        var card = el('div'); card.className = 'card';
        card.appendChild(el('strong', request.title));
        card.appendChild(el('p', request.description));
        card.appendChild(el('small', request.status));
        list.appendChild(card);
      });
    }
    select.onchange = load;
    form.onsubmit = async function (event) {
      event.preventDefault();
      try {
        var attachments = [];
        for (var i = 0; i < Math.min(files.files.length, 3); i++) attachments.push(await readFile(files.files[i]));
        await api('/collab-api/iterations/' + encodeURIComponent(select.value) + '/requests', { method: 'POST', body: {
          clientRequestId: crypto.randomUUID(), type: 'requirement', title: title.value, description: description.value,
          expectedResult: expected.value, links: links.value.split(/\\r?\\n/).filter(Boolean), attachments: attachments
        } });
        form.reset();
        await load();
      } catch (e) { alert(e.message); }
    };
    await load();
  }
  var match = location.pathname.match(new RegExp('^/invite/([^/]+)$'));
  if (match) renderInvite(decodeURIComponent(match[1])); else renderApp();
})();`

const pageHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>OctoDay 协作</title><link rel="stylesheet" href="/collab-assets/guest.css"></head><body><main id="app"></main><script src="/collab-assets/guest.js"></script></body></html>`

/**
 * Independent HTTPS listener for collaboration verification. It rejects all workbench
 * paths and only serves the static guest shell and the permitted collaboration API.
 */
export async function startCollaborationListener(options: CollaborationListenerOptions): Promise<CollaborationListener> {
  const service = options.service
  const limiter = new SlidingWindowLimiter()
  const sessionLimit = options.rateLimit?.sessionPerMinute ?? collaborationDefaults.writePerSessionPerMinute
  const ipLimit = options.rateLimit?.ipPerMinute ?? collaborationDefaults.writePerIpPerMinute
  const server = createServer({ cert: options.certPem, key: options.keyPem }, (req, res) => {
    void handle(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return }
      if (error instanceof CollaborationError) {
        if (error.status === 404) return json(res, 404, { error: 'not_found' })
        return json(res, error.status, { error: error.code, message: error.message })
      }
      if (error instanceof ListenerError) return json(res, error.status, { error: error.code, message: error.message })
      return json(res, 500, { error: 'internal_error' })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => { server.off('error', reject); resolve() })
  })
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
      if (pathname === '/collab-assets/guest.js') return asset(res, 'text/javascript; charset=utf-8', guestJs)
      if (pathname === '/collab-assets/guest.css') return asset(res, 'text/css; charset=utf-8', guestCss)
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
      if (method === 'GET') return json(res, 200, service.listOwnRequests(sessionToken, id, now))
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
            clientRequestId: typeof body.clientRequestId === 'string' ? body.clientRequestId : undefined,
            type: body.type as never, title: String(body.title ?? ''), description: String(body.description ?? ''),
            expectedResult: typeof body.expectedResult === 'string' ? body.expectedResult : undefined,
            links: Array.isArray(body.links) ? body.links.map(String) : undefined, attachmentIds,
          }, now)
          return json(res, 201, request)
        } catch (error) {
          for (const attachmentId of attachmentIds) service.discardAttachment(attachmentId, auth.guest.id)
          throw error
        }
      }
    }
    if (area === 'requests' && id && pathParts.length === 3 && method === 'GET') {
      return json(res, 200, service.getOwnRequest(sessionToken, id, now))
    }
    if (area === 'requests' && id && pathParts.length === 4 && action === 'version' && method === 'POST') {
      csrf(true)
      const auth = service.authenticate(sessionToken, now)
      if (!auth) throw new CollaborationError('not_found', 404, '不可访问')
      writeLimit(auth.session.id)
      const body = await readJson(req, collaborationDefaults.bodyLimitBytes)
      const attachments = Array.isArray(body.attachments) ? body.attachments as Record<string, unknown>[] : []
      const attachmentIds: string[] = []
      try {
        for (const attachment of attachments) {
          if (typeof attachment.data !== 'string') throw new ListenerError(400, 'image_format', '图片内容无效')
          const uploaded = await service.uploadAttachment(sessionToken, service.getOwnRequest(sessionToken, id, now).iterationId, { data: attachment.data }, now)
          attachmentIds.push(uploaded.id)
        }
        const request = service.updateRequest(sessionToken, id, Number(body.expectedVersion), {
          type: body.type as never, title: String(body.title ?? ''), description: String(body.description ?? ''),
          expectedResult: typeof body.expectedResult === 'string' ? body.expectedResult : undefined,
          links: Array.isArray(body.links) ? body.links.map(String) : undefined, attachmentIds,
        }, now)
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

  return {
    server,
    port,
    allowedHosts,
    urls: options.publicHosts.map(host => `https://${hostKey(host, port)}`),
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()))
      server.closeAllConnections()
    },
  }
}
