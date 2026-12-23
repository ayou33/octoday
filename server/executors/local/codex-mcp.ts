import { childEnvironment } from '../../security.ts'
import { spawn } from 'node:child_process'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { engineGuides } from '../../../shared/engines.ts'
import type { DirectoryTrust, McpReport, McpServer } from '../../../shared/engine-mcp.ts'
import { array, object, RpcError, string, type EngineRpc, type JsonObject } from '../../rpc.ts'
import { engineLaunch } from './discovery.ts'
import type { Context, McpAdapter } from './engine-mcp.ts'
import { codexTransport } from './transports/codex.ts'

const unsupported = (error: unknown) => error instanceof RpcError && error.code === -32601
const validServer = (name: string) => /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,127}$/u.test(name)

export async function readCodexConfig(rpc: EngineRpc, cwd: string) {
  const trust: DirectoryTrust = { state: 'unknown', checkedAt: Date.now(), projectConfig: 'unknown' }
  const disabled = new Set<string>()
  const local = new Set<string>()
  try {
    const result = await rpc.call('config/read', { cwd, includeLayers: true }, 6000)
    const config = object(result.config)
    const entry = Object.entries(object(config.projects)).find(([path]) => isAbsolute(path) && !relative(path, cwd))
    const level = object(entry?.[1]).trust_level
    if (level === 'trusted' || level === 'untrusted') {
      trust.state = level === 'trusted' ? 'trusted' : 'required'
      trust.evidence = 'configuration'
    }
    for (const value of array(result.layers)) {
      const layer = object(value)
      const name = object(layer.name)
      if (name.type !== 'project') continue
      const folder = string(name.dotCodexFolder)
      if (!isAbsolute(folder)) continue
      const path = relative(resolve(folder, '..'), cwd)
      if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) continue
      if (string(layer.disabledReason)) {
        trust.projectConfig = 'skipped'
        if (/untrusted|not trusted|trust setting/i.test(string(layer.disabledReason))) {
          trust.state = 'required'
          trust.evidence = 'configuration'
        }
      } else if (layer.disabledReason == null && layer.config != null) {
        if (trust.projectConfig !== 'skipped') trust.projectConfig = 'loaded'
        for (const id of Object.keys(object(object(layer.config).mcp_servers))) local.add(id)
      }
    }
    for (const [id, value] of Object.entries(object(config.mcp_servers))) {
      if (object(value).enabled === false) disabled.add(id)
    }
  } catch { trust.error = 'probe' }
  return { trust, disabled, local }
}

function server(item: JsonObject): McpServer {
  const id = string(item.name)
  const runtime = item.runtimeStatus
  const tools = Object.keys(object(item.tools)).length
  const auth = item.authStatus === 'notLoggedIn' || runtime === 'authenticationRequired' ? 'required'
    : item.authStatus === 'oAuth' || item.authStatus === 'bearerToken' ? 'signed_in'
    : item.authStatus === 'unsupported' ? 'none' : 'unknown'
  const status = runtime === 'disabled' ? 'disabled' : auth === 'required' ? 'requires_authentication'
    : item.toolsError || runtime === 'failed' || runtime === 'cancelled' ? 'error'
    : runtime === 'starting' || runtime === 'notStarted' ? 'loading'
    : tools > 0 ? 'ready' : 'unknown'
  return { id, auth, status, tools }
}

export async function codexInventory(rpc: EngineRpc, directory: string, threadId: string | undefined,
  config: Awaited<ReturnType<typeof readCodexConfig>>, signal: AbortSignal): Promise<McpReport> {
  const { trust, disabled, local } = config
  const rows = new Map<string, McpServer>()
  const cursors = new Set<string>()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
  let cursor: string | undefined
  let incomplete = trust.projectConfig === 'skipped'
  let scoped = false
  let interrupted = false
  do {
    try {
      const result = await rpc.call('mcpServerStatus/list', { threadId, cursor, limit: 50 }, deadline)
      if (!Array.isArray(result.data)) throw new Error()
      for (const value of result.data) {
        const item = object(value)
        const row = server(item)
        if (!row.id || row.id.length > 180 || /[\x00-\x1f]/.test(row.id)) { incomplete = true; continue }
        if (item.runtimeStatus != null || local.has(row.id)) scoped = true
        if (rows.has(row.id)) {
          rows.set(row.id, { id: row.id, status: 'unknown' })
          incomplete = true
        } else rows.set(row.id, row)
      }
      cursor = string(result.nextCursor)
      if (result.nextCursor != null && (!cursor || cursors.has(cursor) || cursors.size >= 99)) throw new Error()
      if (cursor) cursors.add(cursor)
    } catch (error) {
      signal.throwIfAborted()
      if (!cursor && error instanceof RpcError && error.code === -32602 && threadId) {
        return codexInventory(rpc, directory, undefined, config, signal)
      }
      if (!cursor && unsupported(error)) return { directory, trust, servers: [], incomplete: true, inventory: 'unsupported' }
      interrupted = true
      incomplete = true
      break
    }
  } while (cursor)
  const inventory = !threadId ? 'global' : scoped ? 'thread' : 'unknown'
  for (const id of disabled) rows.set(id, { id, status: 'disabled' })
  if (inventory !== 'thread' || [...local].some(id => !rows.has(id))) incomplete = true
  for (const row of rows.values()) {
    if (row.status === 'requires_authentication') {
      row.authorization = inventory === 'thread' && !interrupted && trust.projectConfig !== 'skipped' && validServer(row.id)
        ? 'automatic' : 'manual'
    }
  }
  return { directory, trust, inventory, servers: [...rows.values()], ...(incomplete && { incomplete }),
    ...(interrupted && { listError: true }) }
}

// Keep the authorization URL out of API responses, diagnostics and snapshots.
async function openLogin(url: URL) {
  const windows = process.platform === 'win32'
  const program = windows ? join(process.env.SystemRoot!, 'System32', 'rundll32.exe')
    : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open'
  const args = windows ? ['url.dll,FileProtocolHandler', url.href] : [url.href]
  await new Promise<void>((ok, fail) => {
    const child = spawn(program, args, { env: childEnvironment(), stdio: 'ignore', windowsHide: true })
    child.once('error', fail)
    child.once('spawn', () => { child.unref(); ok() })
  })
}

export function createCodexAdapter(open = openLogin, timeoutMs = 180_000): McpAdapter {
  let rpc: EngineRpc | undefined
  let init: JsonObject
  let threadId: string | undefined
  let completed: ((params: JsonObject) => void) | undefined
  let loginTarget: string | undefined
  let issue: McpReport['loginIssue']
  let previous: McpReport | undefined
  let signal: AbortSignal
  const stop = () => { void rpc?.close() }
  async function connect(context: Context) {
    const { program, directory, excludeEnv } = context
    signal = context.signal
    signal.throwIfAborted()
    rpc = codexTransport.connect(engineLaunch('codex', program, directory, excludeEnv), engineGuides.codex.args,
      (method, params, id) => {
        if (id !== undefined) rpc?.unsupported(id)
        else if (method === 'mcpServer/oauthLogin/completed') completed?.(params)
      }, () => {})
    signal.addEventListener('abort', stop, { once: true })
    init = await codexTransport.initialize(rpc, 'Codex')
    return rpc
  }
  return {
    validServer, diagnosesDirectory: true,
    async list(context) {
      const { directory, engine } = context
      if (issue && previous && issue !== 'reload') {
        return { ...previous, loginIssue: issue, servers: previous.servers.map(row =>
          issue === 'unsupported' && row.id === loginTarget ? { ...row, authorization: 'manual' as const } : row) }
      }
      try {
        const connection = rpc ?? await connect(context)
        const config = await readCodexConfig(connection, directory)
        try {
          const session = await codexTransport.open(connection, { ...engine, model: '', mode: 'ask' }, directory, init, { probe: true })
          threadId = session.id
        } catch { threadId = undefined }
        context.signal.throwIfAborted()
        previous = await codexInventory(connection, directory, threadId, config, context.signal)
        return { ...previous, loginIssue: issue }
      } catch {
        context.signal.throwIfAborted()
        return { directory, servers: [], incomplete: true, inventory: 'unknown', listError: true, loginIssue: issue }
      }
    },
    async authorize(context, name) {
      if (!rpc || !threadId) throw new Error('Missing Codex session')
      loginTarget = name
      const deadline = AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)])
      const result = Promise.withResolvers<boolean>()
      const cancel = () => result.resolve(false)
      deadline.addEventListener('abort', cancel, { once: true })
      let loginId: string | undefined
      const early: JsonObject[] = []
      completed = params => {
        if (params.name !== name || (params.threadId != null && params.threadId !== threadId)) return
        if (loginId === undefined) {
          if (early.length < 8) early.push({ loginId: params.loginId, name, success: params.success })
          return
        }
        if (!loginId || params.loginId === loginId) result.resolve(params.success === true)
      }
      try {
        const login = await rpc.call('mcpServer/oauth/login', { name, threadId, timeoutSecs: 180 }, deadline)
        loginId = string(login.loginId)
        const url = new URL(string(login.authorizationUrl))
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error()
        deadline.throwIfAborted()
        await open(url)
        for (const params of early) completed(params)
        if (!await Promise.race([result.promise, rpc.done.then(() => false)])) issue = deadline.aborted ? 'timeout' : 'failed'
      } catch (error) {
        context.signal.throwIfAborted()
        issue = unsupported(error) ? 'unsupported' : deadline.aborted ? 'timeout' : 'failed'
      } finally {
        completed = undefined
        deadline.removeEventListener('abort', cancel)
      }
    },
    async reload() {
      if (issue) return
      try { await rpc!.call('config/mcpServer/reload', {}) }
      catch { issue = 'reload' }
    },
    async close() {
      signal?.removeEventListener('abort', stop)
      await rpc?.close()
    },
  }
}
