import { stripVTControlCharacters } from 'node:util'
import type { DirectoryTrust, McpReport, McpServer, McpStatus } from '../../../shared/engine-mcp.ts'
import { engineGuides } from '../../../shared/engines.ts'
import { HttpError } from '../../errors.ts'
import { capture } from '../../processes.ts'
import { object, string, type EngineRpc, type JsonObject, type RpcId } from '../../rpc.ts'
import { claudeExecutable } from './auth.ts'
import { engineLaunch } from './discovery.ts'
import type { Context, McpAdapter } from './engine-mcp.ts'
import { openUrl } from './open-url.ts'
import { acpTransport } from './transports/acp.ts'

type List = Pick<McpReport, 'servers' | 'incomplete'>
type Check = NonNullable<McpReport['claude']>
const identifier = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,179}$/u
const adapterName = '@agentclientprotocol/claude-agent-acp'
const adapterVersion = '0.118.1'
const lines = (text: string) => stripVTControlCharacters(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean)

function verifiedAdapter(init: JsonObject) {
  const info = object(init.agentInfo)
  return info.name === adapterName && info.version === adapterVersion
}

function add(rows: Map<string, McpServer>, id: string, status: McpStatus, tools?: number) {
  if (!identifier.test(id)) return false
  if (rows.has(id)) {
    rows.set(id, { id, status: 'unknown' })
    return false
  }
  rows.set(id, { id, status, ...(tools !== undefined && { tools }),
    ...(status === 'requires_authentication' && { authorization: 'manual' }) })
  return true
}

// Command lines and endpoints can contain secrets. Keep only the identifier and recognized state.
export function parseClaudeList(output: string): List & { trust: DirectoryTrust } {
  const rows = new Map<string, McpServer>()
  const trust: DirectoryTrust = { state: 'unknown', evidence: 'claude_cli', checkedAt: Date.now() }
  let empty = false
  let incomplete = false
  for (const line of lines(output)) {
    if (/^Checking MCP server health/.test(line)) continue
    if (/^No MCP servers configured\./.test(line)) { empty = true; continue }
    const match = /^([^\s]+):\s+.* -\s+([^\r\n]+)$/.exec(line)
    if (!match) { incomplete = true; continue }
    const state = match[2].replace(/^[^a-z]+/i, '')
    let status: McpStatus = 'unknown'
    if (/^Not checked \(folder not trusted\b/i.test(state)) trust.state = 'required'
    else if (/^Pending approval\b/i.test(state)) { status = 'unapproved'; trust.approvalPending = true }
    else if (/^Disabled\b/i.test(state)) status = 'disabled'
    else if (/^Connected$/i.test(state)) status = 'ready'
    else if (/^Needs authentication\b/i.test(state)) status = 'requires_authentication'
    else if (/^Failed to connect\b/i.test(state)) status = 'error'
    else incomplete = true
    if (!add(rows, match[1], status)) incomplete = true
  }
  return { servers: [...rows.values()], trust, incomplete: incomplete || (!empty && !rows.size) }
}

export async function claudeList(program: string, directory: string, excludeEnv: string[], signal?: AbortSignal): Promise<McpReport> {
  const cli = await claudeExecutable(program, excludeEnv, signal)
  const unavailable = (reason: Check['cli']): McpReport => ({
    directory, servers: [], incomplete: true, claude: { cli: reason, acp: 'blocked' },
    trust: { state: 'unknown', checkedAt: Date.now(), error: reason === 'missing' ? 'missing' : 'probe' },
  })
  if (!cli) return unavailable('missing')
  const launch = engineLaunch('claude', cli, directory, excludeEnv)
  const help = await capture({ ...launch, args: ['mcp', 'list', '--help'] }, 8000, signal)
  signal?.throwIfAborted()
  // Legacy CLIs can start unapproved local commands even for a status query.
  if (help.code !== 0 || !/Pending\s+approval/i.test(help.stdout) || !/Not\s+checked/i.test(help.stdout)) {
    return unavailable('unsupported')
  }
  const result = await capture({ ...launch, args: ['mcp', 'list'] }, 45_000, signal)
  signal?.throwIfAborted()
  if (result.code !== 0 || result.stdout.length >= 16_000) return unavailable('failed')
  const report = parseClaudeList(result.stdout)
  const blocked = report.incomplete || report.trust.approvalPending || report.trust.state === 'required'
  return { directory, ...report, claude: { cli: 'checked', acp: blocked ? 'blocked' : 'unchecked' } }
}

const groups = new Map<string, McpStatus>([
  ['Connected', 'ready'], ['Failed', 'error'], ['Needs authentication', 'requires_authentication'], ['Connecting', 'loading'],
])

export function parseClaudeAcp(output: string): List | undefined {
  const [header, ...body] = lines(output)
  if (header === 'No MCP servers are configured.') return { servers: [] }
  const count = /^\*\*MCP servers:\*\* (\d+)\b/.exec(header ?? '')
  if (!count) return
  const rows = new Map<string, McpServer>()
  let group: McpStatus | undefined
  let incomplete = false
  for (const line of body) {
    const heading = /^\*\*(.+)\*\*$/.exec(line)
    if (heading) { group = groups.get(heading[1]); continue }
    if (line.startsWith('**Disabled:** ')) {
      for (const match of line.matchAll(/`([^`]+)`/g)) if (!add(rows, match[1], 'disabled')) incomplete = true
      continue
    }
    const entry = /^- `([^`]+)`(?:$|: )/.exec(line)
    if (!entry || !group) continue
    const tools = group === 'ready' && /: (\d+) tools?$/.exec(line)
    if (!add(rows, entry[1], group, tools ? Number(tools[1]) : undefined)) incomplete = true
  }
  return { servers: [...rows.values()], incomplete: incomplete || rows.size !== Number(count[1]) }
}

async function compare(context: Context, report: McpReport, check: Check) {
  const { program, directory, excludeEnv, signal } = context
  const launch = engineLaunch('claude', program, directory, excludeEnv)
  let output = ''
  let sessionId = ''
  const rpc = acpTransport.connect(launch, engineGuides.claude.args, (method, params, id) => {
    if (id !== undefined) { rpc.unsupported(id); return }
    if (method !== 'session/update' || !sessionId || params.sessionId !== sessionId) return
    const update = object(params.update)
    if (update.sessionUpdate === 'agent_message_chunk' && output.length < 64_000) {
      output += string(object(update.content).text)
    }
  }, () => {})
  const stop = () => { void rpc.close() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const init = await acpTransport.initialize(rpc, 'Claude Code')
    // Only this verified adapter handles /mcp as a local status command.
    if (!verifiedAdapter(init)) {
      check.acp = 'unsupported'
      return
    }
    const session = await rpc.call('session/new', { cwd: directory, mcpServers: [] }, 25_000)
    sessionId = string(session.sessionId)
    if (!sessionId) return
    const end = await rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/mcp' }] }, 20_000)
    if (end.stopReason !== 'end_turn' || output.length >= 64_000) return
    const list = parseClaudeAcp(output)
    if (!list || list.incomplete) return
    const actual = new Map(list.servers.map(item => [item.id, item]))
    for (const item of report.servers) {
      const loaded = actual.get(item.id)
      item.acpStatus = loaded?.status ?? 'absent'
      item.tools = loaded?.tools
      actual.delete(item.id)
    }
    for (const item of actual.values()) report.servers.push({ ...item, acpOnly: true, acpStatus: item.status })
    check.acp = 'checked'
  } finally {
    signal.removeEventListener('abort', stop)
    await rpc.close()
  }
}

function authUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192) return
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url : undefined
  } catch { return undefined }
}

async function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw signal.reason ?? new Error('aborted')
  const abort = Promise.withResolvers<never>()
  const listener = () => abort.reject(signal.reason ?? new Error('aborted'))
  signal.addEventListener('abort', listener, { once: true })
  try { return await Promise.race([promise, abort.promise]) }
  finally { signal.removeEventListener('abort', listener) }
}

async function authorizeClaude(context: Context, server: string, open: (url: URL) => Promise<void>, timeoutMs: number) {
  const { program, directory, excludeEnv, signal } = context
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const launch = engineLaunch('claude', program, directory, excludeEnv)
  let rpc: EngineRpc | undefined
  let sessionId = ''
  let answered = false
  let activeId = ''
  const accepted = Promise.withResolvers<HttpError | undefined>()
  const completed = Promise.withResolvers<void>()
  const receive = (method: string, params: JsonObject, id?: RpcId) => {
    if (id !== undefined) {
      if (method !== 'elicitation/create') { rpc?.unsupported(id); return }
      const url = authUrl(params.url)
      const elicitationId = string(params.elicitationId)
      if (answered || params.mode !== 'url' || string(params.sessionId) !== sessionId || !elicitationId || !url) {
        rpc?.reply(id, { action: 'decline' })
        if (!answered) accepted.resolve(HttpError.coded(502, 'claude_mcp_login_url'))
        answered = true
        return
      }
      answered = true
      activeId = elicitationId
      void open(url).then(() => {
        rpc?.reply(id, { action: 'accept' })
        accepted.resolve(undefined)
      }, () => {
        rpc?.reply(id, { action: 'decline' })
        accepted.resolve(HttpError.coded(502, 'claude_mcp_login_failed'))
      })
      return
    }
    if (method === 'elicitation/complete' && activeId && string(params.elicitationId) === activeId) completed.resolve()
  }
  try {
    signal.throwIfAborted()
    rpc = acpTransport.connect(launch, engineGuides.claude.args, receive, () => {})
    const init = await acpTransport.initialize(rpc, 'Claude Code', { elicitation: { url: {} } })
    if (!verifiedAdapter(init)) throw HttpError.coded(409, 'claude_mcp_login_unsupported')
    const session = await rpc.call('session/new', { cwd: directory, mcpServers: [] }, AbortSignal.any([deadline, AbortSignal.timeout(25_000)]))
    sessionId = string(session.sessionId)
    if (!sessionId) throw HttpError.coded(502, 'claude_mcp_login_failed')
    signal.throwIfAborted()
    const prompt = await rpc.call('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: `/mcp reconnect ${server}` }],
    }, AbortSignal.any([deadline, AbortSignal.timeout(45_000)]))
    if (prompt.stopReason !== 'end_turn') throw HttpError.coded(502, 'claude_mcp_login_failed')
    const error = await until(accepted.promise, deadline)
    if (error) throw error
    await until(completed.promise, deadline)
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted()
    if (error instanceof HttpError) throw error
    if (deadline.aborted) throw HttpError.coded(504, 'claude_mcp_login_timeout')
    throw HttpError.coded(502, 'claude_mcp_login_failed')
  } finally {
    if (rpc) await rpc.close().catch(() => {})
  }
}

export function createClaudeAdapter(open: (url: URL) => Promise<void> = openUrl, timeoutMs = 180_000): McpAdapter {
  return {
    diagnosesDirectory: true,
    validServer: id => identifier.test(id),
    async list(context) {
      const report = await claudeList(context.program, context.directory, context.excludeEnv, context.signal)
      const check = report.claude!
      if (context.compareAcp && check.acp === 'unchecked') {
        check.acp = 'failed'
        try { await compare(context, report, check) } catch { context.signal.throwIfAborted() }
      }
      if (check.acp !== 'blocked' && check.acp !== 'unsupported') {
        for (const server of report.servers) {
          if (server.status === 'requires_authentication' && !server.acpOnly && identifier.test(server.id)) {
            server.authorization = 'automatic'
          }
        }
      }
      return report
    },
    async authorize(context, id) {
      await authorizeClaude(context, id, open, timeoutMs)
    },
  }
}

export const claudeAdapter: McpAdapter = createClaudeAdapter()
