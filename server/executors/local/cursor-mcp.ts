import { stripVTControlCharacters } from 'node:util'
import type { Engine, Project } from '../../../shared/contracts.ts'
import { cursorMcpIdentifier } from '../../../shared/cursor-mcp.ts'
import type { CursorMcpSnapshot, CursorMcpReport, CursorMcpServer, CursorMcpStatus } from '../../../shared/cursor-mcp.ts'
import { HttpError } from '../../errors.ts'
import { checkEngine } from './connections.ts'
import { capture } from '../../processes.ts'
import { engineLaunch, findExecutable } from './discovery.ts'

const pending = new Set<string>()

// Each data store owns its own last observations. No CLI output or OAuth material is retained.
const snapshots = new WeakMap<object, Map<string, CursorMcpSnapshot>>()
const cacheKey = (engine: Engine, project: Project) =>
  JSON.stringify([engine.id, engine.executable, project.id, project.directory])

export function cursorMcpOverview(store: object, engine: Engine, projects: Project[]) {
  const cache = snapshots.get(store)
  if (!cache) return []
  return projects.flatMap(project => cache.get(cacheKey(engine, project)) ?? [])
}

export async function checkProjectMcp(store: object, engine: Engine, project: Project, directory: string,
  excludeEnv: string[], signal: AbortSignal, login?: { server: string; directory: string }, checkTrust = false) {
  const key = cacheKey(engine, project)
  const cache = snapshots.get(store) ?? new Map<string, CursorMcpSnapshot>()
  snapshots.set(store, cache)
  const previous = cache.get(key)
  let trust = previous?.directory === directory ? previous.trust : undefined
  if (checkTrust) {
    // Use the regular ACP probe without granting trust or changing model settings.
    const probe: Engine = { ...engine, mode: 'agent', model: '', effort: undefined }
    const health = await checkEngine(probe, directory, excludeEnv, false, project.id, undefined, signal)
    signal.throwIfAborted()
    trust = { state: health.cursorTrust ?? 'unknown', checkedAt: Date.now() }
  }
  let result: CursorMcpReport
  try {
    result = await cursorMcp(engine, directory, excludeEnv, signal, login)
  } catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof HttpError) || !['cursor_mcp_list', 'cli_missing'].includes(error.errorCode ?? '')) throw error
    const failed: CursorMcpSnapshot = { directory, projectId: project.id, servers: [], failed: true, checkedAt: Date.now(), trust }
    cache.set(key, failed)
    if (checkTrust) return failed
    throw error
  }
  signal.throwIfAborted()
  const snapshot: CursorMcpSnapshot = { ...result, projectId: project.id, checkedAt: Date.now(), trust }
  cache.set(key, snapshot)
  return snapshot
}

function status(value: string): CursorMcpStatus {
  if (/^ready(?: \(.*\))?$/.test(value)) return 'ready'
  if (value === 'not loaded (needs approval)' || value === 'unapproved') return 'unapproved'
  if (value === 'requires_authentication' || value === 'disabled' || value === 'loading') return value
  if (/^error(:|$)/i.test(value)) return 'error'
  return 'unknown'
}

export function parseCursorMcp(output: string): CursorMcpServer[] {
  const result = new Map<string, CursorMcpStatus>()
  const text = stripVTControlCharacters(output).trim()
  if (/^No MCP servers configured(?: \(.*\))?\.?$/i.test(text)) return []
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^:\r\n]{1,180}):\s+(.+)$/.exec(line.trim())
    if (!match) continue
    const [, id, value] = match
    const state = status(value.trim())
    if (state === 'unknown' && !/^[a-z_]+$/.test(value)) continue
    result.set(id, result.has(id) ? 'unknown' : state)
  }
  if (!result.size) throw HttpError.coded(502, 'cursor_mcp_list')
  return Array.from(result, ([id, status]) => ({ id, status }))
}

export async function cursorMcp(engine: Engine, directory: string, excludeEnv: string[], signal: AbortSignal,
  login?: { server: string; directory: string }): Promise<CursorMcpReport> {
  if (engine.provider !== 'cursor') throw HttpError.coded(400, 'cursor_mcp_engine')
  if (login && (login.directory !== directory || !cursorMcpIdentifier.test(login.server))) {
    throw HttpError.coded(409, 'cursor_mcp_changed')
  }
  const program = await findExecutable(engine, true, signal)
  if (!program) throw HttpError.coded(409, 'cli_missing', { engine: engine.name })
  const launch = engineLaunch('cursor', program, directory, excludeEnv)
  async function list() {
    const result = await capture({ ...launch, args: ['mcp', 'list'] }, 45_000, signal)
    signal.throwIfAborted()
    if (result.code !== 0 || result.stdout.length >= 16_000) throw HttpError.coded(502, 'cursor_mcp_list')
    return { directory, servers: parseCursorMcp(result.stdout) }
  }
  if (!login) return list()
  const key = process.platform === 'win32' ? directory.toLowerCase() : directory
  if (pending.has(key)) throw HttpError.coded(409, 'cursor_mcp_busy')
  pending.add(key)
  try {
    const current = await list()
    const target = current.servers.find(item => item.id === login.server)
    if (target?.status !== 'requires_authentication') return current
    // Cursor owns the browser, OAuth callback and credentials. Never expose CLI output.
    await capture({ ...launch, args: ['mcp', 'login', target.id] }, 180_000, signal)
    signal.throwIfAborted()
    return await list()
  } finally {
    pending.delete(key)
  }
}
