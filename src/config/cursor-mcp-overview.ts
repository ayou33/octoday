import type { CursorMcpSnapshot, CursorMcpStatus } from '../../shared/cursor-mcp.ts'

export const labels = {
  ready: 'config.ready', requires_authentication: 'config.mcpAuthNeeded', unapproved: 'config.mcpApproval',
  disabled: 'config.mcpOff', loading: 'config.mcpLoading', error: 'config.mcpFailed', unknown: 'config.mcpUnknown',
} as const satisfies Record<CursorMcpStatus, string>

export function hasMcpIssue(row: CursorMcpSnapshot | undefined, server: string) {
  if (!row) return false
  if (row.failed) return true
  if (!server && row.trust && row.trust.state !== 'trusted') return true
  return row.servers.some(item => (!server || item.id === server) && item.status !== 'ready')
}

export async function checkInPairs<T>(items: T[], signal: AbortSignal, check: (item: T) => Promise<void>) {
  let next = 0
  async function worker() {
    while (!signal.aborted && next < items.length) await check(items[next++])
  }
  await Promise.all([worker(), worker()])
}
