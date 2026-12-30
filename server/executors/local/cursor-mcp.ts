import { stripVTControlCharacters } from 'node:util'
import type { McpReport, McpServer, McpStatus } from '../../../shared/engine-mcp.ts'
import type { McpAdapter } from './engine-mcp.ts'
import { HttpError } from '../../errors.ts'
import { capture } from '../../processes.ts'
import { engineLaunch } from './discovery.ts'

// Only portable identifiers may be passed through Windows CLI wrappers.
const cursorMcpIdentifier = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,127}$/u

function status(value: string): McpStatus {
  if (/^ready(?: \(.*\))?$/.test(value)) return 'ready'
  if (value === 'not loaded (needs approval)' || value === 'unapproved') return 'unapproved'
  if (value === 'requires_authentication' || value === 'disabled' || value === 'loading') return value
  if (/^error(:|$)/i.test(value)) return 'error'
  return 'unknown'
}

export function parseCursorReport(output: string): Pick<McpReport, 'servers' | 'incomplete'> {
  const result = new Map<string, McpStatus>()
  let incomplete = false
  const text = stripVTControlCharacters(output).trim()
  if (/^No MCP servers configured(?: \(.*\))?\.?$/i.test(text)) return { servers: [] }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^([^:\r\n]{1,180}):\s+(.+)$/.exec(line.trim())
    if (!match) { incomplete = true; continue }
    const [, id, value] = match
    const state = status(value.trim())
    if (state === 'unknown' && !/^[a-z_]+$/.test(value)) { incomplete = true; continue }
    if (result.has(id)) incomplete = true
    result.set(id, result.has(id) ? 'unknown' : state)
  }
  if (!result.size) throw HttpError.coded(502, 'cursor_mcp_list')
  return { servers: Array.from(result, ([id, status]) => ({ id, status })), ...(incomplete && { incomplete }) }
}

export function parseCursorMcp(output: string): McpServer[] {
  return parseCursorReport(output).servers
}

export const cursorAdapter: McpAdapter = {
  async list({ program, directory, excludeEnv, signal }): Promise<McpReport> {
    const launch = engineLaunch('cursor', program, directory, excludeEnv)
    const result = await capture({ ...launch, args: ['mcp', 'list'] }, 45_000, signal)
    signal.throwIfAborted()
    if (result.code !== 0 || result.stdout.length >= 16_000) throw HttpError.coded(502, 'cursor_mcp_list')
    const report = parseCursorReport(result.stdout)
    for (const server of report.servers) {
      if (server.status === 'requires_authentication') {
        server.authorization = cursorMcpIdentifier.test(server.id) ? 'automatic' : 'manual'
      }
    }
    return { directory, ...report }
  },
  validServer: id => cursorMcpIdentifier.test(id),
  async authorize({ program, directory, excludeEnv, signal }, server) {
    const launch = engineLaunch('cursor', program, directory, excludeEnv)
    await capture({ ...launch, args: ['mcp', 'login', server] }, 180_000, signal)
  },
}
