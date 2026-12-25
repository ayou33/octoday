import type { Run, RunEvent } from '../../shared/contracts.ts'
import { apiGuideSourceRestricted, hasHiddenGuides, sharedGuideScope } from '../../shared/agent-guides.ts'
import { effectiveInstructions } from '../../shared/instructions.ts'
import { historyRequest, historyRestrictionReasons, type HistoryRequest, type HistoryRestrictionReason } from '../../shared/project-history.ts'
import { requiresAuthentication, sharing } from '../../shared/task-context.ts'
import { HttpError } from '../errors.ts'
import { hasLocalExperienceContext } from '../project-experiences.ts'
import { redact } from '../security.ts'
import type { Store } from '../storage/index.ts'
import { projectEvent, projectRun } from './projections.ts'

export type HistoryReader = (request: unknown) => unknown
type Caller = { run: Run; api: boolean; active: () => boolean }
const maxBytes = 256 * 1024
const size = (data: unknown) => Buffer.byteLength(JSON.stringify(data))

// Old free text has no reliable per-span attribution. When a source cannot be
// shared, withhold free text for the whole run, not just its input events.
// Conservatively keep free text withheld and expose only allowlisted reason codes.
export function sourceTextRestrictionReasons(store: Store, caller: Caller, target: Run): HistoryRestrictionReason[] {
  const { run, api } = caller
  const stage = run.stages[run.stageIndex]
  const current = new Map(store.listConfig('resources').filter(r => r.projectId === run.project.id).map(r => [r.id, r]))
  const found = new Set<HistoryRestrictionReason>()
  if (api) {
    const project = store.getConfig('projects', run.project.id)
    const iteration = target.iteration && store.getConfig('iterations', target.iteration.id)
    if (!project) found.add('project_unavailable')
    if (hasLocalExperienceContext(target)) found.add('local_experience_context')
    if (project && hasHiddenGuides(target,
      sharedGuideScope(target, [...target.resources, ...current.values()],
        source => apiGuideSourceRestricted(source, target) || apiGuideSourceRestricted(source, run),
        { project, iteration }))) found.add('guide_restricted')
  }
  if (!stage) found.add('no_stage')
  for (const source of target.resources) {
    const live = current.get(source.id)
    const selected = run.resources.find(r => r.id === source.id)
    if (!live) found.add('resource_missing')
    if (!selected) found.add('resource_removed_from_stage')
    if (requiresAuthentication(source) || (live && requiresAuthentication(live)) || (selected && requiresAuthentication(selected))) found.add('authentication_required')
    if (stage && !stage.allResources && !stage.resourceIds.includes(source.id) && !run.extraResourceIds?.includes(source.id)) found.add('stage_unselected')
    if (api && (sharing(source, target) === 'excluded' || (selected && sharing(selected, run, stage) === 'excluded')
      || (live && sharing(live, run, stage) === 'excluded'))) found.add('sharing_excluded')
  }
  return historyRestrictionReasons.filter(reason => found.has(reason))
}

// Split only after the full projection has been sanitized. Offset is measured
// in UTF-16 code units of the JSON representation, never in original bytes.
function segment(data: object, offset = 0) {
  const json = JSON.stringify(data)
  if (!offset && Buffer.byteLength(json) <= maxBytes - 2048) return data
  if (offset >= json.length) throw new HttpError(400, 'Invalid history offset')
  const end = Math.min(json.length, offset + 40000)
  return { encoding: 'json', offset, fragment: json.slice(offset, end), nextOffset: end < json.length ? end : undefined }
}

type Events = Extract<HistoryRequest, { tool: 'read_project_run_events' }>
function matches(event: RunEvent, query: Events) {
  if (query.stageIndex !== undefined && event.stageIndex !== query.stageIndex) return false
  if (query.attempt !== undefined && event.attempt !== query.attempt) return false
  if (event.name === 'project_history_access') return !!query.kinds?.includes('audit')
  return event.kind !== 'native' && (!query.kinds || query.kinds.includes(event.kind))
}

function eventPage(store: Store, query: Events, body: boolean) {
  const through = Math.min(query.through ?? Infinity, store.historyThrough(query.id))
  const limit = query.limit ?? 100
  let after = query.after ?? 0
  let bytes = 0
  let more = false
  const events: unknown[] = []
  // Bound work even when a sparse filter matches no events on this page.
  const kinds: RunEvent['kind'][] = query.kinds?.map(kind => kind === 'audit' ? 'system' as const : kind)
    ?? ['state', 'system', 'input', 'turn', 'agent_text', 'agent_item', 'test_output', 'test_result']
  const rows = store.history(query.id, after, 201, { through, kinds })
  for (const [index, row] of rows.entries()) {
    if (events.length === limit || index === 200) { more = true; break }
    if (matches(row, query)) {
      const item = redact(projectEvent(row, body))
      const length = size(item) + 1
      if (events.length && bytes + length > maxBytes - 2048) { more = true; break }
      if (length > maxBytes - 2048 || (!events.length && query.offset)) {
        const part = segment(item, query.offset) as { nextOffset?: number }
        return { events: [part], through, nextOffset: part.nextOffset,
          nextAfter: part.nextOffset ? after : row.seq, hasMore: !!part.nextOffset || row.seq < through }
      }
      events.push(item)
      bytes += length
    }
    after = row.seq
  }
  return { events, through, nextAfter: after, hasMore: more }
}

function read(store: Store, caller: Caller, query: HistoryRequest) {
  const projectId = caller.run.project.id
  const project = store.getConfig('projects', projectId)
  if (!project || project.historyAccess === 'off') throw new HttpError(403, 'Project history disabled')
  const body = project.historyAccess === 'records' && (!caller.api || project.apiHistory === true)
  const policyReason: HistoryRestrictionReason | undefined = body ? undefined
    : project.historyAccess !== 'records' ? 'history_summary_only'
      : caller.api && project.apiHistory !== true ? 'api_history_disabled' : 'project_unavailable'
  if (query.tool === 'list_project_runs') {
    const to = query.to?.length === 10 ? `${query.to}T23:59:59.999Z` : query.to
    const page = store.historyRuns(projectId, { ...query, to, limit: query.limit ?? 20 })
    return { data: page, count: page.items.length, body, reasons: policyReason ? [policyReason] : [] }
  }
  if (query.tool === 'read_instruction' || query.tool === 'list_instructions') {
    const all = store.listConfig('instructions').filter(i => i.scope === 'global' ||
      (i.scope === 'project' && i.projectId === projectId)).sort((a, b) => a.id.localeCompare(b.id))
    const active = new Set(effectiveInstructions(all, projectId).map(i => i.id))
    const index = (i: typeof all[number]) => ({ id: i.id, name: i.name, enabled: i.enabled, scope: i.scope,
      builtin: !!i.builtin, effective: active.has(i.id), description: body ? i.description : undefined })
    if (query.tool === 'list_instructions') {
      const start = query.cursor ? all.findIndex(i => i.id === query.cursor) + 1 : 0
      if (query.cursor && !start) throw new HttpError(400, 'Invalid history cursor')
      const items = all.slice(start, start + (query.limit ?? 20)).map(index)
      return { data: { items, nextCursor: start + items.length < all.length ? items.at(-1)?.id : undefined }, count: items.length, body, reasons: policyReason ? [policyReason] : [] }
    }
    const item = all.find(i => i.id === query.id)
    if (!item) throw HttpError.coded(404, 'run_missing')
    return { data: segment(redact({ ...index(item), body: body ? item.body : undefined }), query.offset), count: 1, body, reasons: policyReason ? [policyReason] : [] }
  }
  const target = store.getRun(query.id)
  if (!target || target.project.id !== projectId) throw HttpError.coded(404, 'run_missing')
  const sourceReasons = sourceTextRestrictionReasons(store, caller, target)
  const text = body && sourceReasons.length === 0
  const reasons = text ? [] : policyReason ? [policyReason] : sourceReasons
  if (query.tool === 'read_project_run') {
    return { data: segment(redact(projectRun(target, text)), query.offset), count: 1, body: text, reasons }
  }
  const data = eventPage(store, query, text)
  return { data, count: data.events.length, body: text, reasons }
}

export function historyReader(store: Store, caller: Caller): HistoryReader {
  return request => {
    if (!caller.active()) throw HttpError.coded(401, 'local_only')
    const query = historyRequest.parse(request)
    const audit = { operation: query.tool, executor: caller.api ? 'api' : 'local',
      stageIndex: caller.run.stageIndex, attempt: caller.run.attempts[caller.run.stageIndex]?.at(-1)?.number,
      after: 'after' in query ? query.after : undefined, offset: 'offset' in query ? query.offset : undefined }
    let result
    try {
      result = read(store, caller, query)
    } catch (error) {
      store.append(caller.run, 'system', 'project_history_access', { ...audit, decision: 'denied', count: 0,
        bytes: 0, reason: error instanceof HttpError ? error.status : 500 })
      throw error
    }
    const data = redact({ ...result.data, access: result.body ? 'records' : 'summary',
      ...(!result.body && { limitation: 'policy_or_source_restriction', restrictionReasons: result.reasons }) })
    const bytes = size(data)
    if (bytes > maxBytes) throw new HttpError(413, 'History page too large')
    if (!caller.active()) throw HttpError.coded(401, 'local_only')
    store.append(caller.run, 'system', 'project_history_access', { ...audit,
      targetId: 'id' in query ? query.id : undefined, count: result.count, bytes,
      decision: result.body ? 'allowed' : 'partial' })
    if (!caller.active()) throw HttpError.coded(401, 'local_only')
    return data
  }
}
