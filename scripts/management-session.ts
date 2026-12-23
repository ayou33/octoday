// Trusted local maintenance scripts only. Exchange the one-time code once per process.
export function managementSession(origin: string) {
  let pending: Promise<string> | undefined
  async function pair() {
    const code = process.env.OCTODAY_PAIR_CODE
    delete process.env.OCTODAY_PAIR_CODE
    if (!code) throw new Error('请通过 OCTODAY_PAIR_CODE 提供服务终端显示的一次性配对码')
    const response = await fetch(origin + '/api/session', { method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(5000) })
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    if (!response.ok || !cookie) throw new Error('管理会话配对失败')
    return cookie
  }
  return () => pending ??= pair()
}
