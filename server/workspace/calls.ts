import { randomUUID } from 'node:crypto'
import type { Store } from '../storage/index.ts'
import type {
  WorkspaceCallInput, WorkspaceCallOutcome, WorkspaceCallRecord, WorkspaceCallSource, WorkspaceCallType,
  WorkspaceCallsPage, WorkspaceCallsQuery, WorkspaceReturnKind, WorkspaceUsageRange, WorkspaceUsageSettings,
  WorkspaceUsageSummary,
} from '../../shared/workspaces.ts'
import { workspaceSharing } from './sharing.ts'

const settingsKey = 'workspace-mcp-usage'
const defaultSettings: WorkspaceUsageSettings = { enabled: true, retentionDays: 30 }
const outcomes: WorkspaceCallOutcome[] = ['ok', 'failed', 'timeout', 'cancelled', 'unknown']
const returnKinds: WorkspaceReturnKind[] = ['content', 'index', 'reference', 'restricted', 'empty', 'partial', 'none', 'unknown']

export function workspaceUsageSettings(store: Store): WorkspaceUsageSettings {
  const row = store.db.prepare('SELECT value FROM settings WHERE key = ?').get(settingsKey) as { value?: string } | undefined
  if (!row?.value) return { ...defaultSettings }
  try {
    const parsed = JSON.parse(row.value) as Partial<WorkspaceUsageSettings>
    return {
      enabled: parsed.enabled !== false,
      retentionDays: Number.isInteger(parsed.retentionDays) && parsed.retentionDays! >= 1 && parsed.retentionDays! <= 365
        ? parsed.retentionDays! : defaultSettings.retentionDays,
    }
  } catch { return { ...defaultSettings } }
}

export function saveWorkspaceUsageSettings(store: Store, next: WorkspaceUsageSettings) {
  const settings = {
    enabled: next.enabled !== false,
    retentionDays: Number.isInteger(next.retentionDays) && next.retentionDays >= 1 && next.retentionDays <= 365
      ? next.retentionDays : defaultSettings.retentionDays,
  }
  store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(settingsKey, JSON.stringify(settings))
  return settings
}

export function pruneWorkspaceCalls(store: Store, now = new Date()) {
  const { retentionDays } = workspaceUsageSettings(store)
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString()
  return Number(store.db.prepare('DELETE FROM workspace_mcp_calls WHERE at < ?').run(cutoff).changes)
}

export function recordWorkspaceCall(store: Store, input: WorkspaceCallInput) {
  try {
    if (!workspaceUsageSettings(store).enabled) return false
    const at = input.at ?? new Date().toISOString()
    store.db.prepare(`INSERT INTO workspace_mcp_calls
      (id, at, duration_ms, project_id, directory, iteration_id, tool, source, call_type, outcome, return_kind, reason,
       object_id, object_kind, page, count, has_more, auth_failure)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      randomUUID(), at, Math.max(0, Math.round(input.durationMs)), input.projectId ?? null, input.directory ?? null,
      input.iterationId ?? null, input.tool, input.source, input.callType, input.outcome, input.returnKind ?? null,
      input.reason ?? null, input.objectId ?? null, input.objectKind ?? null, input.page ?? null, input.count ?? null,
      input.hasMore === undefined ? null : Number(input.hasMore), Number(input.authFailure ?? false),
    )
    pruneWorkspaceCalls(store)
    return true
  } catch {
    // Recording must never break a tool call.
    return false
  }
}

type CallRow = {
  id: string; at: string; duration_ms: number; project_id: string | null; directory: string | null; iteration_id: string | null
  tool: string; source: string; call_type: string; outcome: string; return_kind: string | null; reason: string | null
  object_id: string | null; object_kind: string | null; page: number | null; count: number | null; has_more: number | null
  auth_failure: number
}

function resolveCalls(store: Store, rows: CallRow[]): WorkspaceCallRecord[] {
  const projects = new Map(store.listConfig('projects').map(project => [project.id, project]))
  const iterations = new Map(store.listConfig('iterations').map(iteration => [iteration.id, iteration]))
  const resources = new Map(store.listConfig('resources').map(resource => [resource.id, resource]))
  return rows.map(row => {
    const project = row.project_id ? projects.get(row.project_id) : undefined
    const iteration = row.iteration_id ? iterations.get(row.iteration_id) : undefined
    let objectName: string | undefined
    let objectDeleted = false
    let objectIterationId: string | undefined
    if (row.object_id && (row.object_kind === 'resource' || row.object_kind === 'task')) {
      if (row.object_kind === 'resource') {
        const resource = resources.get(row.object_id)
        objectName = resource?.name
        objectIterationId = resource?.iterationId
        objectDeleted = !resource
      } else {
        const run = store.getRun(row.object_id)
        objectName = run?.title || run?.goal
        objectDeleted = !run
      }
    }
    return {
      id: row.id, at: row.at, durationMs: row.duration_ms,
      ...(row.project_id ? { projectId: row.project_id } : {}),
      ...(row.directory ? { directory: row.directory } : {}),
      ...(row.iteration_id ? { iterationId: row.iteration_id } : {}),
      tool: row.tool, source: row.source as WorkspaceCallSource, callType: row.call_type as WorkspaceCallType,
      outcome: row.outcome as WorkspaceCallOutcome,
      ...(row.return_kind ? { returnKind: row.return_kind as WorkspaceReturnKind } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
      ...(row.object_id ? { objectId: row.object_id } : {}),
      ...(row.object_kind ? { objectKind: row.object_kind as WorkspaceCallInput['objectKind'] } : {}),
      ...(row.object_id && row.object_kind !== 'background' && row.object_kind !== 'other' ? { objectName, objectDeleted } : {}),
      ...(row.page !== null ? { page: row.page } : {}),
      ...(row.count !== null ? { count: row.count } : {}),
      ...(row.has_more !== null ? { hasMore: Boolean(row.has_more) } : {}),
      ...(row.auth_failure ? { authFailure: true } : {}),
      ...(objectIterationId ? { objectIterationId } : {}),
      ...(row.project_id ? { projectName: project?.name, projectDeleted: !project } : {}),
      ...(row.iteration_id ? { iterationName: iteration?.name } : {}),
    }
  })
}

function cursorValue(record: Pick<CallRow, 'at' | 'id'>) {
  return Buffer.from(JSON.stringify([record.at, record.id])).toString('base64url')
}

function parseCursor(value?: string) {
  if (!value) return
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown
    if (Array.isArray(parsed) && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') return { at: parsed[0], id: parsed[1] }
  } catch { /* Invalid cursors are ignored. */ }
}

export function workspaceCalls(store: Store, query: WorkspaceCallsQuery = {}): WorkspaceCallsPage {
  const retentionCleared = pruneWorkspaceCalls(store)
  const where: string[] = []
  const params: (string | number)[] = []
  if (query.projectId) { where.push('project_id = ?'); params.push(query.projectId) }
  if (query.directory) { where.push('directory = ?'); params.push(query.directory) }
  if (query.tool) { where.push('tool = ?'); params.push(query.tool) }
  if (query.outcome) { where.push('outcome = ?'); params.push(query.outcome) }
  if (query.source) { where.push('source = ?'); params.push(query.source) }
  if (query.callType) { where.push('call_type = ?'); params.push(query.callType) }
  if (query.from) { where.push('at >= ?'); params.push(query.from) }
  if (query.to) { where.push('at <= ?'); params.push(query.to) }
  const cursor = parseCursor(query.cursor)
  if (cursor) {
    where.push('(at < ? OR (at = ? AND id < ?))')
    params.push(cursor.at, cursor.at, cursor.id)
  }
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 100)
  const sql = `SELECT * FROM workspace_mcp_calls ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY at DESC, id DESC LIMIT ?`
  const rows = store.db.prepare(sql).all(...params, limit + 1) as unknown as CallRow[]
  const page = rows.slice(0, limit)
  return {
    items: resolveCalls(store, page),
    ...(rows.length > limit ? { nextCursor: cursorValue(page.at(-1)!) } : {}),
    settings: workspaceUsageSettings(store),
    ...(retentionCleared ? { retentionCleared } : {}),
  }
}

export function latestWorkspaceCall(store: Store, projectId: string, directory: string, source?: WorkspaceCallSource, outcome?: string) {
  try {
    pruneWorkspaceCalls(store)
    const row = store.db.prepare(`SELECT * FROM workspace_mcp_calls
      WHERE project_id = ? AND directory = ? AND call_type = 'tool' AND auth_failure = 0${source ? ' AND source = ?' : ''}${outcome ? ' AND outcome = ?' : ''}
      ORDER BY at DESC, id DESC LIMIT 1`).get(projectId, directory, ...(source ? [source] : []), ...(outcome ? [outcome] : [])) as unknown as CallRow | undefined
    return row ? resolveCalls(store, [row])[0] : undefined
  } catch { return undefined }
}

export function clearWorkspaceCalls(store: Store) {
  return Number(store.db.prepare('DELETE FROM workspace_mcp_calls').run().changes)
}

export function rangeStart(range: WorkspaceUsageRange, now = new Date()) {
  if (range === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
  return new Date(now.getTime() - (range === '7d' ? 7 : 30) * 86_400_000).toISOString()
}

function rawCalls(store: Store, range: WorkspaceUsageRange, projectId?: string) {
  pruneWorkspaceCalls(store)
  const since = rangeStart(range)
  const sql = `SELECT * FROM workspace_mcp_calls WHERE at >= ?${projectId ? ' AND project_id = ?' : ''} ORDER BY at DESC, id DESC`
  return store.db.prepare(sql).all(since, ...(projectId ? [projectId] : [])) as unknown as CallRow[]
}

export async function workspaceUsage(store: Store, range: WorkspaceUsageRange, projectId?: string): Promise<WorkspaceUsageSummary> {
  const rows = rawCalls(store, range, projectId)
  const returns = Object.fromEntries(returnKinds.map(kind => [kind, 0])) as Record<WorkspaceReturnKind, number>
  const tools = new Map<string, { tool: string; calls: number; failed: number; timeouts: number; cancelled: number }>()
  const normal = rows.filter(row => row.call_type === 'tool' && !row.auth_failure)
  let ok = 0, failed = 0, timeouts = 0, cancelled = 0, unknown = 0
  for (const row of normal) {
    if (row.outcome === 'ok') { ok++; if (row.return_kind && row.return_kind in returns) returns[row.return_kind as WorkspaceReturnKind]++ }
    else if (row.outcome === 'failed') failed++
    else if (row.outcome === 'timeout') timeouts++
    else if (row.outcome === 'cancelled') cancelled++
    else unknown++
    const entry = tools.get(row.tool) ?? { tool: row.tool, calls: 0, failed: 0, timeouts: 0, cancelled: 0 }
    entry.calls++
    if (row.outcome === 'failed') entry.failed++
    if (row.outcome === 'timeout') entry.timeouts++
    if (row.outcome === 'cancelled') entry.cancelled++
    tools.set(row.tool, entry)
  }
  const denominator = ok + failed + timeouts
  const projects = new Map<string, {
    projectId: string; name?: string; archived?: boolean; deleted?: boolean; enabled: boolean; calls: number; failures: number
    lastCallAt?: string; workspaces: Map<string, { directory: string; calls: number; failures: number; lastCallAt?: string }>
  }>()
  for (const project of store.listConfig('projects')) {
    if (projectId && project.id !== projectId) continue
    const settings = store.workspaceSettings(project.id)
    const projectRows = normal.filter(row => row.project_id === project.id)
    const mayShare = !!settings.directory || settings.tokenHashes.length > 0 || settings.autoMcp !== false || projectRows.length > 0
    if (!mayShare) continue
    let sharing: Awaited<ReturnType<typeof workspaceSharing>> | undefined
    if (!!settings.directory || settings.tokenHashes.length > 0) {
      try { sharing = await workspaceSharing(store, project.id) } catch { /* An unreadable directory still keeps the project visible. */ }
    }
    const enabled = !!sharing?.enabled || settings.autoMcp === true
    if (!enabled && !projectRows.length) continue
    const workspaces = new Map<string, { directory: string; calls: number; failures: number; lastCallAt?: string }>()
    for (const option of sharing?.workspaces ?? []) workspaces.set(option.directory, { directory: option.directory, calls: 0, failures: 0 })
    projects.set(project.id, {
      projectId: project.id, name: project.name, ...(project.archivedAt ? { archived: true } : {}), enabled,
      calls: 0, failures: 0, workspaces,
    })
  }
  for (const row of normal) {
    if (!row.project_id || projects.has(row.project_id)) continue
    projects.set(row.project_id, { projectId: row.project_id, deleted: true, enabled: false, calls: 0, failures: 0,
      workspaces: new Map() })
  }
  for (const row of normal) {
    const project = row.project_id ? projects.get(row.project_id) : undefined
    if (!project) continue
    project.calls++
    if (row.outcome === 'failed' || row.outcome === 'timeout') project.failures++
    if (!project.lastCallAt || row.at > project.lastCallAt) project.lastCallAt = row.at
    if (row.directory) {
      const entry = project.workspaces.get(row.directory) ?? { directory: row.directory, calls: 0, failures: 0 }
      entry.calls++
      if (row.outcome === 'failed' || row.outcome === 'timeout') entry.failures++
      if (!entry.lastCallAt || row.at > entry.lastCallAt) entry.lastCallAt = row.at
      project.workspaces.set(row.directory, entry)
    }
  }
  return {
    range, ...(projectId ? { projectId } : {}), settings: workspaceUsageSettings(store),
    totals: {
      calls: normal.length, ok, failed, timeouts, cancelled, unknown,
      ...(denominator ? { successRate: ok / denominator } : {}),
      activeProjects: new Set(normal.map(row => row.project_id).filter(Boolean)).size,
    },
    hooks: rows.filter(row => row.call_type === 'hook').length,
    validation: rows.filter(row => row.call_type === 'validation').length,
    authFailures: rows.filter(row => row.auth_failure === 1).length,
    returns,
    tools: [...tools.values()].sort((left, right) => right.calls - left.calls || left.tool.localeCompare(right.tool)),
    projects: [...projects.values()].map(project => ({
      ...project, workspaces: [...project.workspaces.values()].sort((left, right) => left.directory.localeCompare(right.directory)),
    })).sort((left, right) => (right.lastCallAt ?? '').localeCompare(left.lastCallAt ?? '') || (left.name ?? '').localeCompare(right.name ?? '')),
  }
}
