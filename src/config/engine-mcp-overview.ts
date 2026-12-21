import { tr } from '../i18n/index.ts'
import type { DirectoryTrust, McpReport, McpServer, McpSnapshot, McpStatus } from '../../shared/engine-mcp.ts'

export const labels = {
  ready: 'config.ready', requires_authentication: 'config.mcpAuthNeeded', unapproved: 'config.mcpApproval',
  disabled: 'config.mcpOff', loading: 'config.mcpLoading', error: 'config.mcpFailed', unknown: 'config.mcpUnknown',
} as const satisfies Record<McpStatus, string>

export function claudeTrustLabel(trust?: DirectoryTrust) {
  return tr(trust?.state === 'required' || trust?.approvalPending ? 'config.claudeTrust' : 'config.claudeUnknown')
}

export function claudeResult(check: NonNullable<McpReport['claude']>) {
  return tr(check.cli === 'missing' ? 'config.claudeMissing' : check.cli === 'unsupported' ? 'config.claudeUnsupported'
    : check.cli === 'failed' ? 'config.mcpListFailed' : check.acp === 'failed' ? 'config.claudeAcpFailed'
    : check.acp === 'unsupported' ? 'config.claudeAcpUnsupported' : check.acp === 'checked' ? 'config.claudeCompared' : 'config.claudeCliOnly')
}

export function acpMismatch(item: McpServer) {
  return item.acpOnly || (item.acpStatus !== undefined && item.acpStatus !== item.status)
}

export function configLabel(trust: DirectoryTrust) {
  return tr(trust.projectConfig === 'skipped' ? 'config.codexSkipped' : trust.projectConfig === 'loaded'
    ? 'config.codexLoaded' : 'config.codexUnverified')
}

export function inventoryLabel(report: McpReport) {
  if (report.listError) return tr('config.mcpListFailed')
  return tr(report.inventory === 'unsupported' ? 'config.codexUnsupported' : report.inventory === 'global'
    ? 'config.codexOnlyGlobal' : report.inventory === 'thread' ? 'config.codexThread' : 'config.codexScopeUnknown')
}

export function loginMessage(issue: NonNullable<McpReport['loginIssue']>) {
  if (issue === 'reload') return tr('config.codexReload')
  return tr(issue === 'timeout' ? 'config.codexLoginTimeout' : issue === 'unsupported' ? 'config.codexLoginUnsupported'
    : 'config.codexLoginFailed') + ' ' + tr('config.codexManual')
}

export function serviceDetails(item: McpServer, locale: string) {
  return [item.auth && item.auth !== 'required' && tr(item.auth === 'none' ? 'config.codexAuthNone' :
    item.auth === 'signed_in' ? 'config.codexSignedIn' : 'config.codexAuthUnknown'),
    item.tools !== undefined && tr('config.codexToolCount', { count: item.tools.toLocaleString(locale) })].filter(Boolean).join(' · ')
}

export function hasMcpIssue(row: McpSnapshot | undefined, server: string) {
  if (!row) return false
  if (row.failed || row.incomplete || row.claude?.acp === 'failed') return true
  if (!server && row.trust && row.trust.state !== 'trusted' && row.trust.state !== 'not_applicable') return true
  return row.servers.some(item => (!server || item.id === server) && (acpMismatch(item) || item.recheck || item.status !== 'ready'))
}

export async function checkInPairs<T>(items: T[], signal: AbortSignal, check: (item: T) => Promise<void>) {
  let next = 0
  async function worker() {
    while (!signal.aborted && next < items.length) await check(items[next++])
  }
  await Promise.all([worker(), worker()])
}
