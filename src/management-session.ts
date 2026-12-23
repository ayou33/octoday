// One barrier per page. Keep the confirmation proof in memory, outside URLs and application state.
let proof = ''
let generation = 0
let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined
let probe: Promise<void> | undefined
const streams = new Set<() => void>()

export async function sessionRequest(body?: object, signal?: AbortSignal) {
  const response = await fetch('/api/session', {
    signal, cache: 'no-store',
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (response.ok) {
    const session = await response.json()
    if (session.proof && !signal?.aborted) proof = session.proof
  }
  return response
}

function pause(response: Response, version: number) {
  const reason = response.headers.get('X-Octoday-Session')
  if (response.status !== 401 || !reason || version !== generation) return
  if (!pending) {
    pending = Promise.withResolvers<void>()
    window.dispatchEvent(new CustomEvent('octoday-expired', { detail: reason === 'confirm' && !!proof }))
  }
}

export function restored() {
  generation++
  const waiting = pending
  pending = undefined
  waiting?.resolve()
  for (const reconnect of streams) reconnect()
}

export function confirmSession() {
  return sessionRequest({ confirm: proof })
}

export async function reportActivity() {
  if (pending) return
  const version = generation
  pause(await sessionRequest({ activity: true }), version)
}

async function ready(signal?: AbortSignal | null) {
  if (!pending) return
  if (!signal) return pending.promise
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<void>()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try { await Promise.race([pending.promise, cancelled.promise]) }
  finally { signal.removeEventListener('abort', abort) }
}

export async function managementFetch(path: string, options?: RequestInit, timeout?: number) {
  const send = () => {
    if (!timeout) return fetch(path, options)
    const limit = AbortSignal.timeout(timeout)
    return fetch(path, { ...options, signal: options?.signal ? AbortSignal.any([options.signal, limit]) : limit })
  }
  if (pending) await ready(options?.signal)
  const version = generation
  const response = await send()
  if (response.status !== 401 || !response.headers.has('X-Octoday-Session')) return response
  pause(response, version)
  await ready(options?.signal)
  // The server rejected this request before dispatch. Never replay transport or application failures.
  return send()
}

export function checkStreamSession() {
  if (pending || probe) return
  const version = generation
  probe = sessionRequest().then(response => pause(response, version)).catch(() => {}).finally(() => { probe = undefined })
}

// Preserve the caller's log, cursor and pending animation frame across a new connection.
export function managedStream(open: () => EventSource) {
  let current: EventSource | undefined
  let retry: number | undefined
  function connect() {
    window.clearTimeout(retry)
    current?.close()
    current = open()
    const source = current
    const check = () => {
      if (source !== current) return
      checkStreamSession()
      // A closed EventSource cannot recover by itself if the probe was offline or another tab already paired.
      if (source.readyState === EventSource.CLOSED) {
        window.clearTimeout(retry)
        retry = window.setTimeout(() => { if (!pending && current === source) connect() }, 5000)
      }
    }
    source.addEventListener('session-expired', () => {
      source.close()
      check()
    })
    source.addEventListener('error', check)
  }
  streams.add(connect)
  if (!pending) connect()
  return () => {
    streams.delete(connect)
    window.clearTimeout(retry)
    current?.close()
    current = undefined
  }
}
