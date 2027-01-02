import { Select } from '../components/Select.tsx'
import { executionStatusLabels, inheritedArchiveLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useMemo, useState } from 'react'
import { Activity, Archive, ArchiveRestore, ArrowRight, ChevronRight, Search, Trash2 } from 'lucide-react'
import { ExecutionBadge, RunNow } from './RunNow.tsx'
import { DeliveryFilterSelect } from './DeliveryFilterSelect.tsx'
import { deliveryFilters } from '../../shared/task-review.ts'
import type { DeliveryFilter } from '../../shared/task-review.ts'
import { canArchiveTask } from '../../shared/contracts.ts'
import type { Catalog, InheritedArchive, RunPage, RunStatus, RunSummary } from '../../shared/contracts.ts'
import { read, request } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { attentionHash, pageHash, taskHistoryHash } from '../routes.ts'
import type { AttentionFilters, TaskHistoryScope } from '../routes.ts'
import { ConfirmDialog, dateTime, displayTaskType, Empty, ErrorLine, formatDuration, message, SectionHeading } from '../components/ui.tsx'
import { ScopePath } from '../components/ScopePath.tsx'
import { ProjectIcon } from '../projects/ProjectIcon.tsx'
import { TaskAttentionList } from './TaskAttentionList.tsx'
import type { useTaskAttention } from './TaskAttentionList.tsx'
import { LatestExecutionStatus, PlanStatusControl, TaskScheduleStatus } from './TaskListStatus.tsx'
import { readStored, storageKeys, writeStored } from '../storage.ts'
import type { StorageKey } from '../storage.ts'

const searchScopes = { get title() { return tr('tasks.titleAndProject') }, get content() { return tr('tasks.taskContent') }, get result() { return tr('tasks.results') }, get files() { return tr('tasks.filePath') }, get all() { return tr('tasks.allFields') } }
const viewModes = { get list() { return tr('tasks.list') }, get project() { return tr('tasks.byProject') }, get iteration() { return tr('tasks.byIteration') } } as const
type ViewMode = keyof typeof viewModes
type HistoryToolbar = {
  delivery: DeliveryFilter | ''
  searchScope: keyof typeof searchScopes; query: string; status: RunStatus | 'all'; projectId: string; iterationId: string; mode: ViewMode; archived: boolean
}

const defaultToolbar: HistoryToolbar = { delivery: '', searchScope: 'title', query: '', status: 'all', projectId: '', iterationId: '', mode: 'list', archived: false }
const validFilterId = /^[a-z0-9-]{1,100}$/i

function readToolbar(key: StorageKey): HistoryToolbar {
  try {
    const saved = JSON.parse(readStored(key) ?? 'null') as Partial<HistoryToolbar> | null
    if (!saved) return defaultToolbar
    return {
      delivery: saved.delivery && deliveryFilters.includes(saved.delivery) ? saved.delivery : '',
      searchScope: saved.searchScope && Object.hasOwn(searchScopes, saved.searchScope) ? saved.searchScope : 'title',
      query: typeof saved.query === 'string' ? saved.query.slice(0, 200) : '',
      status: typeof saved.status === 'string' && Object.hasOwn(executionStatusLabels, saved.status) ? saved.status : 'all',
      projectId: typeof saved.projectId === 'string' && validFilterId.test(saved.projectId) ? saved.projectId : '',
      iterationId: typeof saved.iterationId === 'string' && validFilterId.test(saved.iterationId) ? saved.iterationId : '',
      mode: typeof saved.mode === 'string' && Object.hasOwn(viewModes, saved.mode) ? saved.mode : 'list',
      archived: saved.archived === true,
    }
  } catch { return defaultToolbar }
}

export function TaskHistory({ visible, dataDirectory, catalog, projects, open, setArchived, initialScope, attentionFilters, attentionState }: {
  visible: boolean; dataDirectory: string; catalog: Catalog; projects: () => void; open: (id: string) => void
  setArchived: (id: string, archived: boolean) => Promise<unknown>
  initialScope?: TaskHistoryScope
  attentionFilters?: AttentionFilters
  attentionState?: ReturnType<typeof useTaskAttention>
}) {
  const storageKey = useMemo(() => storageKeys.historyToolbar(dataDirectory), [dataDirectory])
  const [toolbar, setToolbar] = useState(() => {
    const saved = readToolbar(storageKey)
    return initialScope ? { ...defaultToolbar, mode: saved.mode, projectId: initialScope.projectId, iterationId: initialScope.iterationId ?? '',
      archived: !!initialScope.archived } : saved
  })
  const { searchScope, query, status, projectId, iterationId, mode, archived } = toolbar
  useEffect(() => {
    if (initialScope) return
    writeStored(storageKey, JSON.stringify(toolbar))
  }, [initialScope, storageKey, toolbar])
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(() => new Map<string, string>())
  const [pendingDelete, setPendingDelete] = useState<{ selection: Map<string, string>; target: string }>()
  const attention = !!attentionFilters
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState<{ key: string; text: string }>()
  const [version, refreshPage] = useState(0)
  const [page, setPage] = useState<{ key: string; value: RunPage }>()
  const [pages, setPages] = useState<{ filter: string; cursors: string[] }>({ filter: '', cursors: [] })
  function updateToolbar(patch: Partial<HistoryToolbar>) {
    if (Object.keys(patch).some(key => key !== 'mode')) {
      setPages({ filter: '', cursors: [] })
      setSelected(new Map())
    }
    setToolbar(previous => ({ ...previous, ...patch }))
  }
  const initialProject = initialScope?.projectId ?? ''
  const initialIteration = initialScope?.iterationId ?? ''
  const initialArchived = !!initialScope?.archived
  const filtersChanged = !!toolbar.delivery || searchScope !== 'title' || !!query || status !== 'all' || archived !== initialArchived || projectId !== initialProject || iterationId !== initialIteration
  const filter = new URLSearchParams({ archived: archived ? '1' : '0', ...(projectId && { projectId }), ...(iterationId && { iterationId }),
    ...(toolbar.delivery && { delivery: toolbar.delivery }),
    ...(status !== 'all' && { status }), ...(query.trim() && { query: query.trim(), searchScope }) }).toString()
  const cursors = pages.filter === filter ? pages.cursors : []
  const cursor = cursors.at(-1)
  const key = filter + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
  useEffect(() => {
    if (!visible || attention) return
    return pollVisible(async signal => {
      try {
        const value = await read<RunPage>(`/runs/page?${key}`, signal)
        if (signal.aborted) return
        setPage({ key, value })
        setLoadError(undefined)
      } catch (error) {
        if (!signal.aborted) setLoadError({ key, text: message(error) })
      }
    }, 120)
  }, [key, version, visible, attention])
  const current = page?.key === key ? page.value : undefined
  const currentError = loadError?.key === key ? loadError.text : ''
  useEffect(() => {
    if (!current) return
    // Deleted projects and iterations can still appear in historical records.
    const matchProject = !projectId || projectId === initialProject || [...catalog.projects, ...current.projects].some(item => item.id === projectId)
    const matchIteration = !iterationId || iterationId === 'unassigned' || [...catalog.iterations, ...current.iterations]
      .some(item => item.id === iterationId && (!projectId || item.projectId === projectId))
    const explicitIteration = !!initialIteration && iterationId === initialIteration && projectId === initialProject
    if (!matchProject || (!matchIteration && !explicitIteration)) {
      setPages({ filter: '', cursors: [] })
      setSelected(new Map())
      setToolbar(previous => ({ ...previous, projectId: matchProject ? projectId : initialProject,
        iterationId: matchProject && matchIteration ? iterationId : projectId === initialProject ? initialIteration : '' }))
    }
  }, [current, catalog.projects, catalog.iterations, projectId, iterationId, initialProject, initialIteration])
  useEffect(() => {
    if (current && cursor && !current.records.length) setPages({ filter, cursors: cursors.slice(0, -1) })
  }, [current, cursor, filter, cursors])
  if (!visible) return null
  const projectNames = new Map([...(page?.value.projects ?? []), ...catalog.projects].map(item => [item.id, item.name]))
  const projectIcons = new Map(catalog.projects.map(item => [item.id, item]))
  const iterations = new Map([...(page?.value.iterations ?? []), ...catalog.iterations].map(item => [item.id, item]))
  const iterationNames = new Map([...iterations].map(([id, item]) => [id, item.name]))
  const projectName = (run: RunSummary) => projectNames.get(run.projectId) ?? run.projectName
  const iterationName = (run: RunSummary) => iterationNames.get(run.iterationId ?? '') ?? run.iterationName
  const iterationItems = [...iterations.values()].filter(item => !projectId || item.projectId === projectId)
  const iterationChoices = iterationItems.map(item => [item.id, item.name] as const)
  const iterationGroups = new Map<string, typeof iterationItems>()
  for (const item of iterationItems) iterationGroups.set(item.projectId, [...(iterationGroups.get(item.projectId) ?? []), item])
  const matchedRecords = (current?.records ?? []).map(({ match, source, runs, inheritedArchive, forkCount, delivery, planStatus, planEndDate }) => {
    const run = runs.find(item => item.id === source.id) ?? runs[0]
    return { match, source, run, latest: runs[0], inheritedArchive, forkCount, delivery, planStatus, planEndDate }
  })
  const pageSources = matchedRecords.map(({ source }) => source).filter(source => source.archivedAt)
  const checkedCount = pageSources.filter(({ id }) => selected.has(id)).length
  const allChecked = pageSources.length > 0 && checkedCount === pageSources.length
  const groups = new Map<string, { projectId: string; iterationId?: string; records: typeof matchedRecords }>()
  for (const record of matchedRecords) {
    const { run } = record
    const key = mode === 'list' ? '' : mode === 'project' ? run.projectId : `${run.projectId}/${run.iterationId ?? ''}`
    const existing = groups.get(key)
    if (existing) { existing.records.push(record); continue }
    groups.set(key, { projectId: run.projectId, iterationId: mode === 'iteration' ? run.iterationId : undefined, records: [record] })
  }

  async function toggleArchive(run: RunSummary) {
    setBusy(true)
    setError('')
    try {
      await setArchived(run.id, !run.archivedAt)
      updateSelection([run], false)
      refreshPage(value => value + 1)
    }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function updateSelection(runs: RunSummary[], checked: boolean) {
    setSelected(previous => {
      const next = new Map(previous)
      for (const { id, archivedAt } of runs) {
        if (checked && archivedAt) next.set(id, archivedAt)
        else next.delete(id)
      }
      return next
    })
  }

  async function deleteArchived(selection: Map<string, string>, title?: string) {
    if (busy || !selection.size) return
    const target = title ? `「${title}」` : tr('tasks.selectedConversations', { total: selection.size })
    setPendingDelete({ selection, target })
  }

  async function confirmDeleteArchived() {
    const pending = pendingDelete
    if (!pending || busy) return
    setPendingDelete(undefined)
    setBusy(true)
    setError('')
    try {
      const runs = [...pending.selection].map(([id, archivedAt]) => ({ id, archivedAt }))
      await request('/runs', 'DELETE', { runs })
      setSelected(previous => new Map([...previous].filter(([id]) => !pending.selection.has(id))))
      refreshPage(value => value + 1)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function parentRestorePath(source: RunSummary, inherited: InheritedArchive) {
    return pageHash('projects', source.projectId, inherited.kind === 'iteration' ? source.iterationId : undefined)
  }

  function groupParentRestore(records: typeof matchedRecords) {
    if (!archived || mode === 'list') return
    const targets = new Map<string, { kind: InheritedArchive['kind']; path: string }>()
    for (const { source, inheritedArchive } of records) {
      if (!inheritedArchive) continue
      const path = parentRestorePath(source, inheritedArchive)
      targets.set(`${inheritedArchive.kind}:${path}`, { kind: inheritedArchive.kind, path })
    }
    if (targets.size !== 1) return
    return [...targets.values()][0]
  }

  function renderRow({ match, source, run, latest, inheritedArchive, forkCount, delivery, planStatus, planEndDate }: (typeof matchedRecords)[number],
    options?: { hideParentRestore?: boolean }) {
    const { id, archivedAt } = source
    const target = match && new URLSearchParams(match.kind === 'content' ? { records: '1' } : {
      stage: String(match.stage), attempt: String(match.attempt), execution: match.kind === 'files' ? 'files' : 'timeline',
      ...(match.path && { path: match.path }),
    })
    const snippet = match && searchScopes[match.kind] + ' · ' + match.text
    const parentPath = inheritedArchive && parentRestorePath(source, inheritedArchive)
    const inheritHint = inheritedArchive?.kind === 'project' ? tr('tasks.restoreWithProject') : tr('tasks.restoreWithIteration')
    return <tr key={source.id} className={source.archivedAt ? undefined : 'history-task-row'}
      onClick={source.archivedAt ? undefined : event => {
        if (event.target instanceof Element && !event.target.closest('button, a, dialog, select, .plan-status-control')) open(latest.id)
      }}>
      {archived && <td className="history-select">
        {archivedAt ? <input type="checkbox" aria-label={tr('common.select', { name: source.title })} disabled={busy} checked={selected.has(id)}
          onChange={event => updateSelection([source], event.target.checked)} />
          : inheritedArchive ? <input type="checkbox" disabled checked={false} aria-label={inheritHint} title={inheritHint} />
          : null}
      </td>}
      <td className="history-session">{source.archivedAt ? <strong>{source.title}</strong> : <button className="row-link" onClick={() => open(latest.id)}>{source.title}</button>}
        {match && <small className="history-match">{archivedAt ? snippet :
          <a href={pageHash('runs', match.id) + '?' + target}>{snippet}</a>}</small>}
        {mode === 'list' && <small><ScopePath items={[projectName(run), iterationName(run)]} /></small>}
        {mode === 'project' && iterationName(run) && <small>{iterationName(run)}</small>}
        {(latest.id !== source.id || !!forkCount) && <small>{[latest.id !== source.id && tr('common.latestActivity', { name: latest.title }), forkCount ? tr('common.branches', { total: forkCount }) : ''].filter(Boolean).join(' · ')}</small>}
      </td>
      <td className="history-type"><span className="task-type-label" data-task-type={run.taskType ? 'explicit' : 'auto'}>{displayTaskType(run.taskType)}</span></td>
      <td className="history-status">
        {!archived && !source.iterationId && !archivedAt && !inheritedArchive && planStatus
          ? <PlanStatusControl kind="tasks" id={source.id} name={source.title} status={planStatus} endDate={planEndDate}
            refresh={() => refreshPage(value => value + 1)} />
          : <TaskScheduleStatus status={planStatus} endDate={planEndDate} />}
        {planStatus && <small>{source.iterationId ? tr('tasks.iterationSchedule') : tr('tasks.projectTaskSchedule')}</small>}</td>
      <td className="history-execution"><div className="history-execution-line">
        <LatestExecutionStatus status={latest.status} blocker={latest.resultBlocker} />
        {(latest.readOnly || latest.strongIsolation || latest.forcedParallel || latest.hasProposal) && <div className="history-execution-tags">
          <ExecutionBadge run={latest} />
          {latest.hasProposal && <span className="chip">{tr('tasks.proposalReady')}</span>}
        </div>}
        </div>
        {delivery && <small>{delivery}</small>}</td>
      <td className="date-cell history-activity">{dateTime(latest.updatedAt)}
        <small className="history-duration">{formatDuration(latest.durationMs) || '—'}</small>
        {archivedAt && <small>{tr('tasks.archivedOn')} {dateTime(archivedAt)}</small>}
        {inheritedArchive && <small>{inheritedArchiveLabels[inheritedArchive.kind]}</small>}</td>
      <td><div className="action-row history-actions">
        {!archivedAt && latest.status === 'queued' && <RunNow key={latest.id} run={latest} disabled={busy}
          onStart={() => refreshPage(value => value + 1)} onError={setError} />}
        {!inheritedArchive && (archivedAt || canArchiveTask(source) && canArchiveTask(latest)) && <button type="button" className="icon-button history-archive" disabled={busy}
          aria-label={tr('common.actionTarget', { action: source.archivedAt ? tr('tasks.restore') : tr('tasks.archive'), target: source.title })}
          title={source.archivedAt ? tr('tasks.restore') : tr('tasks.archive')}
          onClick={() => void toggleArchive(source)}>{source.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}</button>}
        {archivedAt && <button type="button" className="button compact history-delete" disabled={busy} aria-label={tr('common.delete', { name: source.title })}
          onClick={() => void deleteArchived(new Map([[id, archivedAt]]), source.title)}><Trash2 size={15} />{tr('tasks.delete')}</button>}
        {inheritedArchive && parentPath && !options?.hideParentRestore && <a className="button compact" href={parentPath}>
          {inheritedArchive.kind === 'project' ? tr('tasks.restoreProject') : tr('tasks.restoreIteration')}</a>}
        {!source.archivedAt && <button className="icon-button" aria-label={tr('common.view', { name: source.title })} onClick={() => open(latest.id)}><ChevronRight size={17} /></button>}
      </div></td>
    </tr>
  }

  return <>
    <SectionHeading title={tr('tasks.history')} description={tr('tasks.reviewTaskSchedulesAndTheLatest')}>
      <div className="history-switch" role="group" aria-label={tr('tasks.taskView')}>
        <button type="button" className="button compact" aria-pressed={!attention}
          onClick={() => { if (attention) window.location.hash = initialScope ? taskHistoryHash(initialScope) : '#/runs' }}>{tr('tasks.allTasks')}</button>
        <button type="button" className="button compact" aria-pressed={attention}
          onClick={() => { if (!attention) window.location.hash = attentionHash({ projectId, iterationId, returnScope: initialScope }) }}>{tr('workspace.inbox')}</button>
      </div>
      <button className="button compact" onClick={projects}>{tr('tasks.projects')}<ArrowRight size={15} /></button>
    </SectionHeading>
    {attentionFilters ? <TaskAttentionList catalog={catalog} dataDirectory={dataDirectory} filters={attentionFilters} attention={attentionState} /> : <>
    <ErrorLine text={error || currentError} />
    <section className="panel runs-panel">
      <div className="panel-header history-toolbar">
        <div className="history-switch" role="group" aria-label={tr('tasks.archiveFilter')}>
          <button type="button" className="button compact" aria-pressed={!archived} onClick={() => updateToolbar({ archived: false })}>{tr('tasks.open')}</button>
          <button type="button" className="button compact" aria-pressed={archived} onClick={() => updateToolbar({ archived: true })}><Archive size={14} />{tr('common.archived')}</button>
        </div>
        <div className="history-switch" role="group" aria-label={tr('tasks.view')}>
          {Object.entries(viewModes).map(([value, label]) => <button type="button" key={value} className="button compact" aria-pressed={value === mode}
            onClick={() => updateToolbar({ mode: value as ViewMode })}>{label}</button>)}
        </div>
        <div className="action-row history-filters">
          <Select aria-label={tr('tasks.searchIn')} value={searchScope} onChange={event => updateToolbar({ searchScope: event.target.value as keyof typeof searchScopes })}>
            {Object.entries(searchScopes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
          <label className="search"><Search size={17} /><input aria-label={tr('tasks.searchTasks')} placeholder={searchScope === 'title' ? tr('tasks.searchTasksProjectsOrIterations') : tr('common.actionTarget', { action: tr('tasks.search'), target: searchScopes[searchScope] })} maxLength={200} value={query} onChange={event => updateToolbar({ query: event.target.value })} /></label>
          <Select aria-label={tr('tasks.filterProjects')} value={projectId} onChange={event => updateToolbar({ projectId: event.target.value, iterationId: '' })}>
            {projectId && !projectNames.has(projectId) && <option value={projectId}>{tr('tasks.selectedProject')}</option>}
            <option value="">{tr('tasks.allProjects')}</option>{[...projectNames].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
          <Select aria-label={tr('tasks.filterIterations')} value={iterationId} onChange={event => updateToolbar({ iterationId: event.target.value })}>
            <option value="">{tr('tasks.allIterations')}</option><option value="unassigned">{tr('tasks.noIteration')}</option>
            {iterationId && iterationId !== 'unassigned' && !iterationChoices.some(([id]) => id === iterationId)
              && <option value={iterationId}>{tr('tasks.selectedIteration')}</option>}
            {projectId ? iterationChoices.map(([id, name]) => <option key={id} value={id}>{name}</option>)
              : [...iterationGroups].map(([ownerId, items]) => <optgroup key={ownerId} label={projectNames.get(ownerId) ?? tr('projects.project')}>
                {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </optgroup>)}
          </Select>
          <Select aria-label={tr('tasks.filterByLatestExecution')} value={status} onChange={event => updateToolbar({ status: event.target.value as HistoryToolbar['status'] })}><option value="all">{tr('tasks.allStatuses')}</option>
            {Object.entries(executionStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select>
          <DeliveryFilterSelect value={toolbar.delivery} onChange={delivery => updateToolbar({ delivery })} />
          {filtersChanged && <button type="button" className="button compact"
            onClick={() => updateToolbar({ delivery: '', searchScope: 'title', query: '', status: 'all', archived: initialArchived, projectId: initialProject, iterationId: initialIteration })}>{tr('tasks.reset')}</button>}
        </div>
        {current && <h2 className="history-count">{matchedRecords.length} {tr('tasks.tasks')}</h2>}
        {archived && selected.size > 0 && <div className="action-row">
          <button type="button" className="button compact danger" disabled={busy} onClick={() => void deleteArchived(selected)}>
            <Trash2 size={15} />{tr('tasks.deleteSelected', { total: selected.size })}
          </button>
          <button type="button" className="button compact" disabled={busy} onClick={() => setSelected(new Map())}>{tr('tasks.clearSelection')}</button>
        </div>}
      </div>
      {matchedRecords.length ? <div className="table-scroll"><table className={`history-table${archived ? ' is-archived' : ''}`}>
        <colgroup>
          {archived && <col className="history-col-select" />}
          <col className="history-col-session" />
          <col className="history-col-type" />
          <col className="history-col-status" />
          <col className="history-col-execution" />
          <col className="history-col-activity" />
          <col className="history-col-actions" />
        </colgroup>
        <thead><tr>
        {archived && <th className="history-select" scope="col">
          {pageSources.length > 0 && <input type="checkbox" aria-label={tr('tasks.selectArchivedTasksOnThisPage')} disabled={busy} checked={allChecked}
            ref={input => { if (input) input.indeterminate = checkedCount > 0 && !allChecked }}
            onChange={event => updateSelection(pageSources, event.target.checked)} />}
        </th>}
        <th className="history-session">{tr('tasks.conversation')}</th><th className="history-type">{tr('tasks.type')}</th><th className="history-status">{tr('tasks.schedule')}</th><th className="history-execution">{tr('tasks.latestExecution')}</th><th className="history-activity">{tr('tasks.lastActivity')}</th><th aria-label={tr('tasks.actions')} /></tr></thead>
        {[...groups].map(([key, group]) => {
          const parentRestore = groupParentRestore(group.records)
          return <tbody key={key}>
          {mode !== 'list' && <tr><th colSpan={archived ? 7 : 6} scope="rowgroup" className="history-group"><div className="history-group-row">
            <h3><ScopePath items={[
              <a key="project" className="history-group-project" href={pageHash('projects', group.projectId)}>
                <ProjectIcon project={projectIcons.get(group.projectId)} />
                {projectNames.get(group.projectId) ?? tr('projects.project')}
              </a>,
              mode === 'iteration' && (group.iterationId
                ? <a key="iteration" href={pageHash('projects', group.projectId, group.iterationId)}>{iterationNames.get(group.iterationId) ?? tr('projects.iteration')}</a>
                : <span key="iteration">{tr('tasks.noIteration')}</span>),
            ]} /></h3>
            {parentRestore && <a className="button compact history-group-restore" href={parentRestore.path}>
              {parentRestore.kind === 'project' ? tr('tasks.restoreProject') : tr('tasks.restoreIteration')}
            </a>}
          </div></th></tr>}
          {group.records.map(record => renderRow(record, { hideParentRestore: !!parentRestore }))}
        </tbody>
        })}
      </table></div> : current ? <Empty icon={archived ? Archive : Activity}
        title={current.scopeHasRuns ? tr('tasks.noMatchingTasks') : archived ? tr('tasks.noArchivedTasksYet') : tr('tasks.noActiveTasksYet')} />
        : !currentError && <div className="scope-body caption" role="status">{tr('tasks.loadingTasks')}</div>}
      {(cursors.length > 0 || current?.next) && <div className="scope-body history-pages">
        <button className="button compact" disabled={!cursors.length} onClick={() => setPages({ filter, cursors: cursors.slice(0, -1) })}>{tr('tasks.previous')}</button>
        <span className="caption">{tr('tasks.page', { number: cursors.length + 1 })}</span>
        <button className="button compact" disabled={!current?.next} onClick={() => {
          if (current?.next) setPages({ filter, cursors: [...cursors, current.next] })
        }}>{tr('tasks.next')}</button>
      </div>}
    </section>
    </>}
    {pendingDelete && <ConfirmDialog title={tr('common.confirmConversationDeletion', { target: pendingDelete.target })} confirmLabel={tr('common.deleteAction')} busy={busy}
      onClose={() => { if (!busy) setPendingDelete(undefined) }} onConfirm={() => void confirmDeleteArchived()} />}
  </>
}
