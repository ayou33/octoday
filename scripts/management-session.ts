// Trusted local maintenance scripts only. Exchange the one-time code once per process.
export function managementSession(origin: string) {
  let pending: Promise<string> | undefined
  async function pair() {
    const code = process.env.OCTODAY_PAIR_CODE
    delete process.env.OCTODAY_PAIR_CODE
    if (!code) throw new Error('Provide the one-time pairing code shown in the service terminal via OCTODAY_PAIR_CODE')
    const response = await fetch(origin + '/api/session', { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(5000) })
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    if (!response.ok || !cookie) throw new Error('Management session pairing failed')
    return cookie
  }
  return () => pending ??= pair()
}
