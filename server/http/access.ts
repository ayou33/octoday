import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { HttpError } from '../errors.ts'
import { json, send } from './respond.ts'
import { historyRoute } from '../project-history/http.ts'

const idle = 12 * 60 * 60 * 1000
const grace = idle
type Session = { expires: number; proof: string }

export class LocalAccess {
  private code = ''
  private sessions = new Map<string, Session>()

  rotate() {
    this.code = randomBytes(12).toString('hex')
    console.log('OctoDay pairing / 配对码 · ' + this.code)
  }

  // Cookie retention permits confirmation only. It never extends the access deadline by itself.
  private touch(res: ServerResponse, cookie: string, key: string, session: Session) {
    session.expires = Date.now() + idle
    res.setHeader('Set-Cookie', cookie + '=' + key + '; HttpOnly; SameSite=Strict; Path=/api; Max-Age=' + (idle + grace) / 1000)
  }

  private watchStream(res: ServerResponse, key: string) {
    let timer: NodeJS.Timeout
    const check = () => {
      const remaining = (this.sessions.get(key)?.expires ?? 0) - Date.now()
      if (remaining <= 0) {
        if (!res.writableEnded && !res.destroyed) res.end('event: session-expired\ndata: {}\n\n')
        return
      }
      timer = setTimeout(check, remaining)
      timer.unref()
    }
    check()
    res.once('close', () => clearTimeout(timer))
  }

  async authorize(req: IncomingMessage, res: ServerResponse, parts: string[], url: URL,
    task: (id: string, stage: number, value: string) => boolean) {
    const endpoint = parts.length === 2 && parts[1] === 'session'
    const cookie = 'od_session_' + url.port
    res.setHeader('Cache-Control', 'no-store')
    const auth = req.headers.authorization
    const key = auth ? undefined : req.headers.cookie?.split(/; */)
      .find(value => value.startsWith(cookie + '='))?.slice(cookie.length + 1)
    const session = key ? this.sessions.get(key) : undefined
    if (endpoint && req.method === 'POST' && !auth) {
      const body = await json(req, 512) as { code?: unknown; confirm?: unknown; activity?: unknown }
      const now = Date.now()
      if (body?.activity === true) {
        if (session && key && session.expires > now) {
          this.touch(res, cookie, key, session)
          send(res, { paired: true })
          return false
        }
      } else {
        const paired = this.code && body?.code === this.code
        const confirmed = session && session.expires <= now && body?.confirm === session.proof && session.expires + grace > now
        if (!paired && !confirmed) throw HttpError.coded(401, 'local_only')
        if (paired) this.rotate()
        if (key) this.sessions.delete(key)
        for (const [id, entry] of this.sessions) if (entry.expires + grace <= now) this.sessions.delete(id)
        const nextKey = 'odm_' + randomBytes(32).toString('hex')
        const next = { expires: 0, proof: 'odm_' + randomBytes(32).toString('hex') }
        this.sessions.set(nextKey, next)
        this.touch(res, cookie, nextKey, next)
        send(res, { paired: true, proof: next.proof })
        return false
      }
    }
    if (key && session && session.expires > Date.now()) {
      if (endpoint) {
        send(res, { paired: true, proof: session.proof })
        return false
      }
      if (parts.at(-1) === 'events') this.watchStream(res, key)
      return true
    }
    if (auth?.startsWith('Bearer odt_') && req.method === 'GET' && parts[1] === 'runs' &&
      ((parts[3] === 'context' && (parts.length === 4 || parts.length === 5)) ||
        (historyRoute(parts) && /^\d+$/.test(url.searchParams.get('stage') ?? ''))) &&
      task(parts[2], Number(url.searchParams.get('stage') ?? 0), auth.slice(7))) return true
    // Only this rejection, before dispatch, is safe for clients to replay.
    if (!auth) res.setHeader('X-Octoday-Session', session && session.expires + grace > Date.now() ? 'confirm' : 'pair')
    throw HttpError.coded(401, 'local_only')
  }
}
