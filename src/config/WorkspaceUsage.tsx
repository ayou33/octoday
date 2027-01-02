import { Select } from '../components/Select.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type {
  WorkspaceCallOutcome, WorkspaceCallRecord, WorkspaceCallsPage, WorkspaceCallsQuery, WorkspaceCallType,
  WorkspaceLocalCheck, WorkspaceReturnKind, WorkspaceUsageRange, WorkspaceUsageSummary,
} from '../../shared/workspaces.ts'
import { read, request } from '../api.ts'
import { ConfirmDialog, ErrorLine, Field, dateTime, message } from '../components/ui.tsx'
import { resourceHash } from '../routes.ts'
import { currentLocale, tr } from '../i18n/index.ts'

export const dynamicLabel = (key: string) => (tr as unknown as (key: string) => string)(key)
export const returnKindKeys: Record<WorkspaceReturnKind, string> = {
  content: 'config.mcpReturnContent', index: 'config.mcpReturnIndex', reference: 'config.mcpReturnReference',
  restricted: 'config.mcpReturnRestricted', empty: 'config.mcpReturnEmpty', partial: 'config.mcpReturnPartial',
  none: 'config.mcpReturnNone', unknown: 'config.mcpReturnUnknown',
}
export const outcomeKeys: Record<WorkspaceCallOutcome, string> = {
  ok: 'config.mcpOutcomeOk', failed: 'config.mcpOutcomeFailed', timeout: 'config.mcpOutcomeTimeout',
  cancelled: 'config.mcpOutcomeCancelled', unknown: 'config.mcpOutcomeUnknown',
}
export const sourceKeys: Record<string, string> = {
  automatic: 'config.mcpSourceAutomatic', manual: 'config.mcpSourceManual', unknown: 'config.mcpSourceUnknown',
}
export const callTypeKeys: Record<WorkspaceCallType, string> = {
  tool: 'config.mcpCallTypeTool', hook: 'config.mcpCallTypeHook', validation: 'config.mcpCallTypeValidation',
}
const reasonKeys: Record<string, string> = {
  auth_failed: 'config.mcpReasonAuthFailed', request_failed: 'config.mcpReasonRequestFailed',
  workspace_resource: 'config.mcpReasonWorkspaceResource', workspace_changed: 'config.mcpReasonWorkspaceChanged',
  workspace_ambiguous: 'config.mcpReasonWorkspaceAmbiguous', sharing_disabled: 'config.mcpReasonSharingDisabled',
  project_sharing_disabled: 'config.mcpReasonProjectSharingDisabled', local_connection: 'config.mcpReasonLocalConnection',
  timeout: 'config.mcpReasonTimeout', cancelled: 'config.mcpReasonCancelled',
}
export function reasonLabel(reason?: string) {
  if (!reason) return ''
  const key = reasonKeys[reason]
  return key ? dynamicLabel(key) : reason
}
export function checkCodeLabel(code?: string) {
  if (!code) return ''
  const known: Record<string, string> = {
    directory_ready: 'projects.workspaceCodeDirectoryReady', directory_invalid: 'projects.workspaceCodeDirectoryInvalid',
    directory_missing: 'projects.workspaceCodeDirectoryInvalid', project_only: 'projects.workspaceCodeProjectOnly',
    iteration_missing: 'projects.workspaceCodeIterationMissing', fixed_iteration: 'projects.workspaceCodeFixedIteration',
    follow_active: 'projects.workspaceCodeFollowActive', no_active: 'projects.workspaceCodeNoActive',
    configured: 'projects.workspaceCodeConfigured', not_configured: 'projects.workspaceCodeNotConfigured',
    binding_unavailable: 'projects.workspaceCodeBindingUnavailable', automatic_disabled: 'projects.workspaceCodeAutomaticDisabled',
    automatic_issue: 'projects.workspaceCodeAutomaticIssue', automatic_pending: 'projects.workspaceCodeAutomaticPending',
    automatic_ready: 'projects.workspaceCodeAutomaticReady', automatic_unverified: 'projects.workspaceCodeAutomaticUnverified',
    manual_token_configured: 'projects.workspaceCodeManualTokenConfigured',
    manual_not_configured: 'projects.workspaceCodeManualNotConfigured', tools_available: 'projects.workspaceCodeToolsAvailable',
    tools_missing: 'projects.workspaceCodeToolsMissing', context_ready: 'projects.workspaceCodeContextReady',
    context_failed: 'projects.workspaceCodeContextFailed', auth_failed: 'projects.workspaceCodeAuthFailed',
    manual_connection_verified: 'projects.workspaceCodeManualConnectionVerified', service_responded: 'projects.workspaceCodeServiceResponded',
    service_unreachable: 'projects.workspaceCodeServiceUnreachable', service_not_checked: 'projects.workspaceCodeServiceNotChecked',
  }
  return known[code] ? dynamicLabel(known[code]) : tr('projects.workspaceCodeOthers')
}
export function checkStateLabel(state: WorkspaceLocalCheck['state']) {
  return tr(state === 'passed' ? 'projects.workspaceCheckPassed' : state === 'failed' ? 'projects.workspaceCheckFailed'
    : 'projects.workspaceCheckUnverified')
}
export function checkIdLabel(id: WorkspaceLocalCheck['id']) {
  const keys: Record<WorkspaceLocalCheck['id'], Parameters<typeof tr>[0]> = {
    service: 'projects.workspaceCheckService', directory: 'projects.workspaceCheckDirectory',
    binding: 'projects.workspaceCheckBinding', iteration: 'projects.workspaceCheckIteration',
    automatic: 'projects.workspaceCheckAutomatic', manual: 'projects.workspaceCheckManual',
    tools: 'projects.workspaceCheckTools', context: 'projects.workspaceCheckContext',
  }
  return dynamicLabel(keys[id])
}

function rangeButton(range: WorkspaceUsageRange) {
  return range === 'today' ? tr('config.mcpRangeToday') : range === '7d' ? tr('config.mcpRange7d') : tr('config.mcpRange30d')
}
function percent(value?: number) {
  return value === undefined ? tr('config.mcpNoData') : new Intl.NumberFormat(currentLocale().locale, { style: 'percent', maximumFractionDigits: 1 }).format(value)
}
function dayLabel(value: string) {
  return new Intl.DateTimeFormat(currentLocale().locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(value))
}

export function WorkspaceUsageView({ onShowCalls }: { onShowCalls: (filters: WorkspaceCallsQuery) => void }) {
  const [range, setRange] = useState<WorkspaceUsageRange>('30d')
  const [summary, setSummary] = useState<WorkspaceUsageSummary>()
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState(true)
  const [retentionDays, setRetentionDays] = useState(30)
  const [dirty, setDirty] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [load, setLoad] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void read<WorkspaceUsageSummary>(`/workspace-usage?range=${range}`, controller.signal).then(value => {
      if (controller.signal.aborted) return
      setSummary(value)
      if (!dirty) { setEnabled(value.settings.enabled); setRetentionDays(value.settings.retentionDays) }
    }).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [range, load])
  async function saveSettings() {
    setBusy(true); setError(''); setStatus('')
    try {
      const value = await request<WorkspaceUsageSummary>('/workspace-usage', 'PUT', { enabled, retentionDays })
      setSummary(value); setDirty(false); setStatus(tr('config.mcpSettingsSaved'))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  async function clearCalls() {
    setBusy(true); setError(''); setStatus('')
    try {
      await request('/workspace-usage/clear', 'POST', { confirm: true })
      setConfirmClear(false); setStatus(tr('config.mcpCleared')); setLoad(value => value + 1)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  const returns = summary ? (Object.keys(returnKindKeys) as WorkspaceReturnKind[]).map(kind => ({ kind, count: summary.returns[kind] ?? 0 })) : []
  return <section className="panel workspace-usage-panel">
    <div className="panel-header">
      <div><h2>{tr('config.mcpTabUsage')}</h2><p>{tr('config.mcpUsageIntro')}</p></div>
      <div className="action-row">
        <button type="button" className="button compact" disabled={busy} onClick={() => setLoad(value => value + 1)}><RefreshCw size={15} />{tr('tasks.checkAgain')}</button>
      </div>
    </div>
    <div className="workspace-usage-body">
      <div className="action-row workspace-usage-ranges" role="group" aria-label={tr('config.mcpRangeToday')}>
        {(['today', '7d', '30d'] as const).map(item => <button type="button" key={item} disabled={busy}
          className={`button compact${range === item ? ' primary' : ''}`} onClick={() => { setRange(item); setStatus(''); setDirty(false) }}>{rangeButton(item)}</button>)}
      </div>
      {error && <ErrorLine text={error} />}
      {status && <p className="caption" role="status">{status}</p>}
      {!summary && !error && <p role="status">{tr('config.mcpNoData')}</p>}
      {summary && <>
        <dl className="workspace-usage-metrics">
          <div><dt>{tr('config.mcpCalls')}</dt><dd>{summary.totals.calls}</dd></div>
          <div><dt>{tr('config.mcpActiveProjects')}</dt><dd>{summary.totals.activeProjects}</dd></div>
          <div><dt>{tr('config.mcpSuccessRate')}</dt><dd>{percent(summary.totals.successRate)}</dd></div>
          <div><dt>{tr('config.mcpAnomalies')}</dt><dd>{summary.totals.failed + summary.totals.timeouts}</dd></div>
          <div><dt>{tr('config.mcpHooks')}</dt><dd>{summary.hooks}</dd></div>
          <div><dt>{tr('config.mcpValidation')}</dt><dd>{summary.validation}</dd></div>
          <div><dt>{tr('config.mcpAuthFailures')}</dt><dd>{summary.authFailures}</dd></div>
          <div><dt>{tr('config.mcpOutcomeCancelled')}</dt><dd>{summary.totals.cancelled}</dd></div>
        </dl>
        <section className="workspace-usage-section">
          <h3>{tr('config.mcpReturnSummary')}</h3>
          <div className="workspace-usage-chips">{returns.map(item => <span className="chip" key={item.kind}>
            {dynamicLabel(returnKindKeys[item.kind])} · {item.count}</span>)}</div>
        </section>
        <section className="workspace-usage-section">
          <h3>{tr('config.mcpToolDistribution')}</h3>
          {summary.tools.length ? <div className="workspace-usage-list">{summary.tools.map(item => <div className="list-row" key={item.tool}>
            <code>{item.tool}</code>
            <span className="caption">{tr('config.mcpCalls')} · {item.calls} · {tr('config.mcpAnomalies')} · {item.failed + item.timeouts}</span>
            <button type="button" className="button compact" onClick={() => onShowCalls({ tool: item.tool })}>{tr('config.mcpViewCalls')}</button>
          </div>)}</div> : <p className="caption">{tr('config.mcpNoData')}</p>}
        </section>
        <section className="workspace-usage-section">
          <h3>{tr('config.mcpProjectOverview')}</h3>
          {summary.projects.length ? <div className="workspace-usage-list">{summary.projects.map(project => {
            const link = project.deleted ? undefined : `#/projects/${encodeURIComponent(project.projectId)}`
            return <details className="workspace-usage-project" key={project.projectId}>
              <summary>
                <span>{project.name ?? tr('config.mcpProjectDeleted')}{project.archived ? ` · ${tr('common.archived')}` : ''}</span>
                <span className="caption">{tr('config.mcpCalls')} · {project.calls} · {tr('config.mcpAnomalies')} · {project.failures}</span>
                {project.lastCallAt && <span className="caption">{tr('config.mcpLastCall')} · {dateTime(project.lastCallAt)}</span>}
              </summary>
              <div className="workspace-usage-project-body">
                {link && <a href={link}>{tr('projects.sharedContext')}</a>}
                {project.workspaces.map(workspace => <div className="workspace-usage-workspace" key={workspace.directory}>
                  <code>{workspace.directory}</code>
                  <span className="caption">{tr('config.mcpCalls')} · {workspace.calls} · {tr('config.mcpAnomalies')} · {workspace.failures}{workspace.lastCallAt ? ` · ${dateTime(workspace.lastCallAt)}` : ''}</span>
                  <button type="button" className="button compact" onClick={() => onShowCalls({ projectId: project.projectId, directory: workspace.directory })}>{tr('config.mcpViewCalls')}</button>
                </div>)}
              </div>
            </details>
          })}</div> : <p className="caption">{tr('config.mcpNoData')}</p>}
        </section>
        <section className="workspace-usage-section workspace-usage-settings">
          <h3>{tr('config.mcpRecordingSettings')}</h3>
          <label className="checkbox"><input type="checkbox" checked={enabled} disabled={busy}
            onChange={event => { setEnabled(event.target.checked); setDirty(true); setStatus('') }} /><span>{tr('config.mcpRecordingEnabled')}</span></label>
          <Field label={tr('config.mcpRetentionDays')} detail={tr('config.mcpUsageRetentionHint')}>
            <input type="number" min={1} max={365} value={retentionDays} disabled={busy}
              onChange={event => { setRetentionDays(Math.max(1, Math.min(365, Number(event.target.value) || 1))); setDirty(true); setStatus('') }} />
          </Field>
          <div className="action-row">
            <button type="button" className="button primary" disabled={busy || !dirty} onClick={() => void saveSettings()}>{tr('config.mcpSaveUsageSettings')}</button>
            <button type="button" className="button danger" disabled={busy} onClick={() => setConfirmClear(true)}>{tr('config.mcpClearCalls')}</button>
          </div>
        </section>
      </>}
    </div>
    {confirmClear && <ConfirmDialog title={tr('config.mcpClearConfirmTitle')} description={tr('config.mcpClearConfirmDescription')}
      confirmLabel={tr('config.mcpClearConfirm')} busy={busy} onConfirm={() => void clearCalls()} onClose={() => { if (!busy) setConfirmClear(false) }} />}
  </section>
}

function queryString(filters: WorkspaceCallsQuery, cursor?: string) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  if (cursor) params.set('cursor', cursor)
  const text = params.toString()
  return text ? `?${text}` : ''
}

function CallRecord({ record }: { record: WorkspaceCallRecord }) {
  const outcomeClass = record.outcome === 'ok' ? 'ok' : record.outcome === 'failed' || record.outcome === 'timeout' ? 'danger' : 'warn'
  const title = record.projectName ?? (record.projectDeleted ? tr('config.mcpProjectDeleted') : record.projectId ?? '—')
  return <details className="workspace-call">
    <summary>
      <time dateTime={record.at}>{dateTime(record.at)}</time>
      <span className="workspace-call-project">{title}</span>
      <code>{record.tool}</code>
      <span className={`chip ${outcomeClass}`}>{dynamicLabel(outcomeKeys[record.outcome])}</span>
      <span className="caption">{Math.max(0, Math.round(record.durationMs))} ms</span>
    </summary>
    <dl className="workspace-call-details">
      <dt>{tr('config.mcpFilterWorkspace')}</dt><dd><code>{record.directory ?? '—'}</code></dd>
      <dt>{tr('config.mcpCallSource')}</dt><dd>{dynamicLabel(sourceKeys[record.source] ?? 'config.mcpSourceUnknown')}{record.callType !== 'tool' ? ` · ${dynamicLabel(callTypeKeys[record.callType])}` : ''}</dd>
      <dt>{tr('config.mcpCallOutcome')}</dt><dd>{dynamicLabel(outcomeKeys[record.outcome])}{record.reason ? ` · ${reasonLabel(record.reason)}` : ''}</dd>
      {record.returnKind && <><dt>{tr('config.mcpReturnSummary')}</dt><dd>{dynamicLabel(returnKindKeys[record.returnKind])}</dd></>}
      {record.iterationId && <><dt>{tr('projects.sharedIteration')}</dt><dd>{record.iterationName ?? '—'}</dd></>}
      <dt>{tr('config.mcpClient')}</dt><dd>{tr('config.mcpClientUnknown')}</dd>
      {record.objectId && <><dt>{tr('config.mcpObject')}</dt><dd>{record.objectDeleted ? tr('config.mcpObjectDeleted')
        : !record.projectId || record.objectKind === 'background' || record.objectKind === 'other' || !record.objectName ? record.objectName ?? record.objectId
         : <a href={record.objectKind === 'task' ? '#/runs/' + encodeURIComponent(record.objectId) : resourceHash(record.projectId!, record.objectIterationId ?? record.iterationId, record.objectId)}>{record.objectName}</a>}</dd></>}
      {record.page !== undefined && <><dt>{tr('config.mcpPage')}</dt><dd>{record.page}</dd></>}
      {record.count !== undefined && <><dt>{tr('config.mcpCount')}</dt><dd>{record.count}</dd></>}
      {record.hasMore !== undefined && <><dt>{tr('config.mcpHasMore')}</dt><dd>{record.hasMore ? tr('config.mcpYes') : tr('config.mcpNo')}</dd></>}
    </dl>
  </details>
}

export function WorkspaceCallsView({ filters, onFilters }: { filters: WorkspaceCallsQuery; onFilters: (next: WorkspaceCallsQuery) => void }) {
  const [page, setPage] = useState<WorkspaceCallsPage>()
  const [options, setOptions] = useState<WorkspaceUsageSummary>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [datePreset, setDatePreset] = useState<'all' | 'today' | '7d' | '30d'>('all')
  const sequence = useRef(0)
  const controller = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const abort = new AbortController()
    void read<WorkspaceUsageSummary>('/workspace-usage?range=30d', abort.signal).then(setOptions).catch(() => {})
    return () => abort.abort()
  }, [])
  const filterKey = JSON.stringify(filters)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const current = ++sequence.current
    setLoading(true); setError(''); setPage(undefined)
    void read<WorkspaceCallsPage>(`/workspace-calls${queryString(filters)}`, abort.signal).then(value => {
      if (abort.signal.aborted || current !== sequence.current) return
      setPage(value)
    }).catch(error => { if (!abort.signal.aborted && current === sequence.current) setError(message(error)) })
      .finally(() => { if (current === sequence.current && !abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [filterKey, reload])
  async function more() {
    if (!page?.nextCursor || loading) return
    const current = ++sequence.current
    setLoading(true); setError('')
    try {
      const next = await read<WorkspaceCallsPage>(`/workspace-calls${queryString(filters, page.nextCursor)}`)
      if (current !== sequence.current) return
      setPage(previous => previous ? { ...next, items: [...previous.items, ...next.items] } : next)
    } catch (error) { if (current === sequence.current) setError(message(error)) }
    finally { if (current === sequence.current) setLoading(false) }
  }
  const items = page?.items ?? []
  const grouped = useMemo(() => {
    const days: { key: string; label: string; items: WorkspaceCallRecord[] }[] = []
    for (const item of items) {
      const key = item.at.slice(0, 10)
      const last = days.at(-1)
      if (last?.key === key) last.items.push(item)
      else days.push({ key, label: dayLabel(item.at), items: [item] })
    }
    return days
  }, [items])
  const projects = options?.projects ?? []
  const directories = [...new Set(projects.flatMap(project => project.workspaces.map(workspace => workspace.directory)))]
  const tools = [...new Set([...(options?.tools.map(item => item.tool) ?? []), ...(filters.tool ? [filters.tool] : [])])]
  const setDate = (preset: 'all' | 'today' | '7d' | '30d') => {
    setDatePreset(preset)
    if (preset === 'all') return update({ from: undefined, to: undefined })
    const now = new Date()
    const from = preset === 'today' ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
      : new Date(now.getTime() - (preset === '7d' ? 7 : 30) * 86_400_000)
    update({ from: from.toISOString(), to: undefined })
  }
  const update = (change: Partial<WorkspaceCallsQuery>) => {
    const next = { ...filters, ...change }
    for (const [key, value] of Object.entries(next)) if (value === undefined || value === '') delete (next as Record<string, unknown>)[key]
    onFilters(next)
  }
  return <section className="panel workspace-usage-panel">
    <div className="panel-header"><div><h2>{tr('config.mcpTabCalls')}</h2><p>{tr('config.mcpUsageIntro')}</p></div>
      <button type="button" className="button compact" disabled={loading} onClick={() => setReload(value => value + 1)}><RefreshCw size={15} />{tr('tasks.checkAgain')}</button></div>
    <div className="workspace-usage-body">
      <div className="workspace-call-filters">
        <Field label={tr('config.mcpFilterProject')}><Select value={filters.projectId ?? ''} onChange={event => update({ projectId: event.target.value || undefined })}>
          <option value="">{tr('config.mcpFilterAll')}</option>
          {projects.map(project => <option key={project.projectId} value={project.projectId}>{project.name ?? tr('config.mcpProjectDeleted')}</option>)}
        </Select></Field>
        <Field label={tr('config.mcpFilterWorkspace')}><Select value={filters.directory ?? ''} onChange={event => update({ directory: event.target.value || undefined })}>
          <option value="">{tr('config.mcpFilterAll')}</option>
          {directories.map(directory => <option key={directory} value={directory}>{directory}</option>)}
        </Select></Field>
        <Field label={tr('config.mcpFilterTool')}><Select value={filters.tool ?? ''} onChange={event => update({ tool: event.target.value || undefined })}>
          <option value="">{tr('config.mcpFilterAll')}</option>
          {tools.map(tool => <option key={tool} value={tool}>{tool}</option>)}
        </Select></Field>
        <Field label={tr('config.mcpFilterOutcome')}><Select value={filters.outcome ?? ''} onChange={event => update({ outcome: (event.target.value || undefined) as WorkspaceCallOutcome | undefined })}>
          <option value="">{tr('config.mcpFilterAll')}</option>
          {(Object.keys(outcomeKeys) as WorkspaceCallOutcome[]).map(outcome => <option key={outcome} value={outcome}>{dynamicLabel(outcomeKeys[outcome])}</option>)}
        </Select></Field>
        <Field label={tr('config.mcpFilterSource')}><Select value={filters.source ?? ''} onChange={event => update({ source: (event.target.value || undefined) as WorkspaceCallsQuery['source'] })}>
          <option value="">{tr('config.mcpFilterAll')}</option>
          {Object.keys(sourceKeys).map(source => <option key={source} value={source}>{dynamicLabel(sourceKeys[source])}</option>)}
        </Select></Field>
        <Field label={tr('config.mcpFilterDate')}><Select value={datePreset} onChange={event => setDate(event.target.value as typeof datePreset)}>
          <option value="all">{tr('config.mcpFilterAll')}</option>
          {(['today', '7d', '30d'] as const).map(item => <option key={item} value={item}>{tr(item === 'today' ? 'config.mcpRangeToday' : item === '7d' ? 'config.mcpRange7d' : 'config.mcpRange30d')}</option>)}
        </Select></Field>
        <Field label={tr('config.mcpFilterCallType')}><Select value={filters.callType ?? ''} onChange={event => update({ callType: (event.target.value || undefined) as WorkspaceCallType | undefined })}>
          <option value="">{tr('config.mcpFilterAll')}</option>
          {(Object.keys(callTypeKeys) as WorkspaceCallType[]).map(type => <option key={type} value={type}>{dynamicLabel(callTypeKeys[type])}</option>)}
        </Select></Field>
      </div>
      {error && <ErrorLine text={error} />}
      {loading && !page && <p role="status">{tr('config.mcpNoData')}</p>}
      {page && !items.length && !loading && <p className="caption">{tr('config.mcpCallsEmpty')}</p>}
      {grouped.map(day => <section className="workspace-call-day" key={day.key}>
        <h3>{day.label}</h3>
        <div className="workspace-call-list">{day.items.map(record => <CallRecord key={record.id} record={record} />)}</div>
      </section>)}
      {page?.nextCursor && <div className="action-row"><button type="button" className="button" disabled={loading} onClick={() => void more()}>{tr('config.mcpLoadMore')}</button></div>}
    </div>
  </section>
}
