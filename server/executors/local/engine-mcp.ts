import { createHmac, randomBytes } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Engine, Project } from '../../../shared/contracts.ts'
import type { McpLogin, McpReport, McpSnapshot } from '../../../shared/engine-mcp.ts'
import { engineManagement, type Provider } from '../../../shared/engines.ts'
import { HttpError } from '../../errors.ts'
import { checkEngine } from './connections.ts'
import { claudeExecutable } from './auth.ts'
import { claudeAdapter } from './claude-mcp.ts'
import { cursorAdapter } from './cursor-mcp.ts'
import { createCodexAdapter } from './codex-mcp.ts'
import { findExecutable } from './discovery.ts'

export type Context = { compareAcp?: boolean; engine: Engine; program: string; directory: string; excludeEnv: string[]; signal: AbortSignal }
export type McpAdapter = {
  list: (context: Context) => Promise<McpReport>
  validServer: (id: string) => boolean
  authorize?: (context: Context, id: string) => Promise<void>
  reload?: (context: Context) => Promise<void>
  diagnosesDirectory?: boolean
  close?: () => Promise<void>
}
const adapters: Partial<Record<Provider, () => McpAdapter>> = { cursor: () => cursorAdapter, claude: () => claudeAdapter, codex: createCodexAdapter }
export function mcpAdapter(engine: Engine) {
  const adapter = adapters[engine.provider]
  if (!adapter || engineManagement(engine.provider).list !== 'automatic') throw HttpError.coded(400, 'cursor_mcp_engine')
  return adapter()
}

// Only the latest observation per configuration/project survives. Never cache the environment or CLI output.
type Slot = { profile?: string; sequence: number; committed: number; snapshot?: McpSnapshot }
const stores = new WeakMap<object, Map<string, Slot>>()
const pending = new Set<string>()
const key = randomBytes(32)
const digest = (data: unknown) => createHmac('sha256', key).update(JSON.stringify(data)).digest('hex')
const slotId = (engine: Engine, project: Project) => JSON.stringify([engine.id, project.id])
const canonical = (path: string) => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)

async function identity(engine: Engine, exclude: string[], signal?: AbortSignal) {
  const program = await findExecutable(engine, true, signal)
  const executable = program && await realpath(program).catch(() => program)
  const info = executable ? await stat(executable).catch(() => undefined) : undefined
  const omitted = new Set(exclude.map(name => name.toUpperCase()))
  const environment = Object.entries(process.env).filter(([name]) => !omitted.has(name.toUpperCase()) &&
    /^(HOME|USER|USERNAME|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_CONFIG_HOME|CURSOR_.*|CODEX_.*|OPENAI_.*|CLAUDE_.*|ANTHROPIC_.*)$/i.test(name))
  const cli = program && engine.provider === 'claude' ? await claudeExecutable(program, exclude, signal) : null
  const cliInfo = cli ? await stat(cli).catch(() => undefined) : undefined
  const profile = digest([engine.provider, cli, cliInfo?.mtimeMs, executable, info?.mtimeMs, info?.size, environment])
  return { program, profile, config: digest([engine, program, profile]) }
}

const scopeId = (config: string, project: Project | undefined, cwd: string) =>
  digest([config, project?.id, project?.directory, canonical(cwd)])

export async function mcpOverview(store: object, engine: Engine, projects: Project[], exclude: string[]) {
  mcpAdapter(engine)
  const cache = stores.get(store)
  if (!cache) return []
  const { config } = await identity(engine, exclude)
  const rows = await Promise.all(projects.map(async project => {
    const slot = cache.get(slotId(engine, project))
    const row = slot?.snapshot
    if (!row) return
    const cwd = await realpath(project.directory).catch(() => undefined)
    if (cwd && row.scope === scopeId(config, project, cwd)) return row
    if (slot.snapshot === row) slot.snapshot = undefined
  }))
  return rows.filter(row => !!row)
}

async function inspectServices(adapter: McpAdapter, context: Context, profile: string, engine: Engine, login?: McpLogin) {
  if (!login) return adapter.list(context)
  const { signal, directory } = context
  const capabilities = engineManagement(engine.provider)
  if (login.directory !== directory || !adapter.validServer(login.server) ||
      capabilities.authorize !== 'automatic' || !adapter.authorize) throw HttpError.coded(409, 'cursor_mcp_changed')
  const lock = digest([profile, engine.provider === 'codex' ? login.server : canonical(directory)])
  if (pending.has(lock)) throw HttpError.coded(409, 'cursor_mcp_busy')
  pending.add(lock)
  try {
    const current = await adapter.list(context)
    const target = current.servers.find(item => item.id === login.server)
    if (target?.status !== 'requires_authentication') return current
    if (target.authorization !== 'automatic' || await realpath(directory) !== directory) throw HttpError.coded(409, 'cursor_mcp_changed')
    signal.throwIfAborted()
    await adapter.authorize(context, target.id)
    signal.throwIfAborted()
    if (capabilities.reload === 'automatic') await adapter.reload?.(context)
    return await adapter.list(context)
  } finally { pending.delete(lock) }
}

export async function checkMcp(store: object, engine: Engine, project: Project | undefined, directory: string,
  excludeEnv: string[], signal: AbortSignal, login?: McpLogin, checkTrust = false, compareScope?: string) {
  const adapter = mcpAdapter(engine)
  const cache = stores.get(store) ?? new Map<string, Slot>()
  stores.set(store, cache)
  const id = project && slotId(engine, project)
  const slot: Slot = (id && cache.get(id)) || { sequence: 0, committed: 0 }
  if (id) cache.set(id, slot)
  const request = ++slot.sequence
  const { program, profile, config } = await identity(engine, excludeEnv, signal)
  signal.throwIfAborted()
  const scope = scopeId(config, project, directory)
  if (compareScope && (engine.provider !== 'claude' || compareScope !== scope || login)) throw HttpError.coded(409, 'cursor_mcp_changed')
  if (login && (login.scope || engine.provider === 'codex') && login.scope !== scope) throw HttpError.coded(409, 'cursor_mcp_changed')
  let trust = slot.snapshot?.scope === scope ? slot.snapshot.trust : undefined
  if (checkTrust && project && !adapter.diagnosesDirectory && engineManagement(engine.provider).directoryCheck === 'automatic') {
    const probe: Engine = { ...engine, mode: 'agent', model: '', effort: undefined }
    try {
      trust = (await checkEngine(probe, directory, excludeEnv, false, project.id, Promise.resolve(program), signal)).directoryTrust
    } catch {
      trust = { state: 'unknown', checkedAt: Date.now(), error: 'probe' }
    }
    signal.throwIfAborted()
  }
  let result: McpReport
  let failure: HttpError | undefined
  try {
    if (!program) throw HttpError.coded(409, 'cli_missing', { engine: engine.name })
    result = await inspectServices(adapter, { engine, program, directory, excludeEnv, signal, compareAcp: !!compareScope }, profile, engine, login)
  } catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof HttpError) || !['cursor_mcp_list', 'cli_missing'].includes(error.errorCode ?? '')) throw error
    failure = error
    result = { directory, servers: [] }
  } finally { await adapter.close?.() }
  signal.throwIfAborted()
  const row: McpSnapshot = { ...result, scope, projectId: project?.id ?? '', checkedAt: Date.now(), trust: result.trust ?? trust,
    ...(failure && { failed: true, error: program ? 'list' : 'missing' }) }
  if (request > slot.committed) {
    slot.committed = request
    if (!result.trust && !checkTrust && slot.snapshot?.scope === scope) row.trust = slot.snapshot.trust
    slot.profile = profile
    slot.snapshot = row
    if (login && engine.provider === 'codex' && !row.loginIssue &&
        row.servers.some(item => item.id === login.server && item.auth === 'signed_in')) {
      for (const other of cache.values()) {
        if (other === slot || other.profile !== profile) continue
        const affected = other.snapshot?.servers.find(item => item.id === login.server)
        if (affected) affected.recheck = true
      }
    }
  }
  if (failure && !checkTrust) throw failure
  return row
}
