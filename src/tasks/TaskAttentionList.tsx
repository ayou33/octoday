import { Select } from '../components/Select.tsx'
import { iterationCollaborationHash, useCollaborationPending } from '../Collaboration.tsx'
import { tr } from '../i18n/index.ts'
import { attentionLabels } from '../i18n/labels.ts'
import { BeginAttention } from './AttentionNavigation.tsx'
import { Fragment, useContext, useEffect, useState } from 'react'
import { ArrowRight, Inbox } from 'lucide-react'
import { attentionPriority, taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import type { Catalog } from '../../shared/contracts.ts'
import { read, request } from '../api.ts'
import { ConfirmDialog, dateTime, Empty, ErrorLine, message } from '../components/ui.tsx'
import { ScopePath } from '../components/ScopePath.tsx'
import { pollVisible } from '../poll-visible.ts'
import { attentionHash } from '../routes.ts'
import type { AttentionFilters } from '../routes.ts'

const actionLabels = {
  approval: 'tasks.inboxApproval', reply: 'tasks.inboxReply', advance: 'tasks.inboxAdvance',
  recovery: 'tasks.inboxRecover', failed: 'tasks.inboxFailure', blocked: 'tasks.inboxBlocked', review: 'tasks.inboxReview',
} as const

export function useTaskAttention(dataDirectory: string, enabled: boolean, resolved = false) {
  const [state, setState] = useState<{ directory: string; items?: TaskAttention[]; error?: string }>()
  const [version, refresh] = useState(0)
  useEffect(() => {
    if (!enabled) return
    return pollVisible(async signal => {
      try {
        const items = await read<TaskAttention[]>(resolved ? '/runs/attention?resolved=1' : '/runs/attention', signal)
        if (!signal.aborted) setState({ directory: dataDirectory, items })
      } catch (error) {
        if (!signal.aborted) setState(previous => ({ directory: dataDirectory,
          items: previous?.directory === dataDirectory ? previous.items : undefined, error: message(error) }))
      }
    }, 0, 5000, ['attention', 'runs', 'catalog'])
  }, [dataDirectory, enabled, resolved, version])
  return { ...(state?.directory === dataDirectory ? state : undefined), refresh: () => refresh(value => value + 1) }
}

export function TaskAttentionList({ catalog, dataDirectory, filters, attention }: {
  catalog: Catalog; dataDirectory: string; filters: AttentionFilters; attention?: ReturnType<typeof useTaskAttention>
}) {
  const begin = useContext(BeginAttention)
  const { projectId, iterationId, kind, resolved } = filters
  const resolvedAttention = useTaskAttention(dataDirectory, !!resolved, true)
  const current = resolved ? resolvedAttention : attention
  const [resolving, setResolving] = useState(false)
  const [actionError, setActionError] = useState('')
  const [handled, setHandled] = useState<TaskAttention>()
  const [pendingStop, setPendingStop] = useState<TaskAttention>()
  const projects = new Map(catalog.projects.map(project => [project.id, project.name]))
  const iterations = new Map(catalog.iterations.map(iteration => [iteration.id, { name: iteration.name, projectId: iteration.projectId }]))
  for (const item of current?.items ?? []) {
    if (!projects.has(item.projectId)) projects.set(item.projectId, item.project)
    if (item.iterationId && item.iteration && !iterations.has(item.iterationId)) {
      iterations.set(item.iterationId, { name: item.iteration, projectId: item.projectId })
    }
  }
  const requests = useCollaborationPending().filter(item => !resolved && !kind && (!projectId || projectId === item.projectId)
    && (!iterationId || iterationId === item.iterationId))
  const items = current?.items?.filter(item => (!projectId || item.projectId === projectId)
    && (!iterationId || (item.iterationId ?? 'unassigned') === iterationId) && (!kind || item.kind === kind))
  const groups = ['tasks.inboxDecisions', 'tasks.inboxExceptions', 'tasks.inboxDelivery'] as const
  const counts = groups.map((_, index) => items?.filter(item => attentionPriority[item.kind] === index).length)
  const reviews = new Map<string, number>()
  for (const item of items ?? []) {
    if (item.kind === 'review') reviews.set(item.runId, (reviews.get(item.runId) ?? 0) + 1)
  }
  const filter = (patch: AttentionFilters) => { window.location.hash = attentionHash({ ...filters, ...patch }) }

  async function updateAttention(item: TaskAttention, action: 'resolve' | 'restore' | 'stop') {
    const stopping = action === 'stop'
    const revision = stopping ? item.stopRevision : item.resolutionRevision
    if (resolving || revision === undefined) return
    setPendingStop(undefined)
    setResolving(true)
    setActionError('')
    try {
      const runPath = `/runs/${encodeURIComponent(item.runId)}`
      if (stopping) await request(`${runPath}/attention-stop`, 'POST', { revision })
      else {
        const result = await request<{ revision?: number }>(`${runPath}/attention-resolution`, 'PUT', {
          itemId: item.id, revision, resolved: action === 'resolve',
        })
        setHandled(action === 'resolve' ? { ...item, resolutionRevision: result.revision ?? revision } : undefined)
      }
    } catch (error) { setActionError(message(error)) }
    finally {
      setResolving(false)
      attention?.refresh()
      resolvedAttention.refresh()
    }
  }

  const visibleIterations = [...iterations].filter(([, item]) => !projectId || item.projectId === projectId)
  const iterationGroups = new Map<string, typeof visibleIterations>()
  for (const entry of visibleIterations) iterationGroups.set(entry[1].projectId, [...(iterationGroups.get(entry[1].projectId) ?? []), entry])

  return <>
  <section className="panel runs-panel" aria-label={tr('workspace.inbox')}>
    <div className="panel-header history-toolbar">
      <div className="history-switch" role="group" aria-label={tr('tasks.inboxStatus')}>
        <button type="button" className="button compact" aria-pressed={!resolved} onClick={() => filter({ resolved: undefined })}>{tr('run.pending')}</button>
        <button type="button" className="button compact" aria-pressed={!!resolved} onClick={() => filter({ resolved: true })}>{tr('tasks.resolved')}</button>
      </div>
      <div className="action-row history-filters">
        <Select aria-label={tr('tasks.filterInboxByProject')} value={projectId ?? ''} onChange={event => filter({ projectId: event.target.value, iterationId: undefined })}>
          <option value="">{tr('tasks.allProjects')}</option>
          {projectId && !projects.has(projectId) && <option value={projectId}>{tr('tasks.originalProject')}</option>}
          {[...projects].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select>
        <Select aria-label={tr('tasks.filterInboxByIteration')} value={iterationId ?? ''} onChange={event => filter({ iterationId: event.target.value })}>
          <option value="">{tr('tasks.allIterations')}</option><option value="unassigned">{tr('tasks.noIteration')}</option>
          {iterationId && iterationId !== 'unassigned' && !iterations.has(iterationId) && <option value={iterationId}>{tr('tasks.originalIteration')}</option>}
          {projectId
            ? visibleIterations.map(([id, item]) => <option key={id} value={id}>{item.name}</option>)
            : [...iterationGroups].map(([ownerId, list]) => <optgroup key={ownerId} label={projects.get(ownerId) ?? tr('projects.project')}>
              {list.map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
            </optgroup>)}
        </Select>
        <Select aria-label={tr('tasks.filterActions')} value={kind ?? ''} onChange={event => filter({ kind: event.target.value as AttentionFilters['kind'] })}>
          <option value="">{tr('tasks.allActions')}</option>
          {Object.entries(attentionLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </div>
      <h2 className="history-count">{items ? tr('tasks.actionCount', { count: items.length + requests.length, label: resolved ? tr('tasks.resolved') : tr('run.pending') }) : resolved ? tr('tasks.resolved') : tr('workspace.inbox')}</h2>
    </div>
    <ErrorLine text={actionError || current?.error || ''} />
    {!resolved && handled && <div className="task-attention-feedback">
      <span className="caption" role="status">{tr('tasks.resolvedMessage', { title: handled.title })}</span>
      <button type="button" className="button compact plain" disabled={resolving} onClick={() => void updateAttention(handled, 'restore')}>{tr('run.withdraw')}</button>
    </div>}
    {items?.length || requests.length ? <ul className="task-attention-list">
      {!!requests.length && <li className="attention-heading">{tr('collaboration.requests')} · {requests.length}</li>}
      {requests.map(r =>
      <li key={'collaboration:' + r.id}><a href={iterationCollaborationHash(r.projectId, r.iterationId, 'requests', r.id)}>
        <span className="task-attention-body">
          <strong>{r.title}</strong>
          <small className="caption">{[tr('collaboration.requests'), r.project || r.iteration ? <ScopePath key="scope" items={[r.project, r.iteration]} /> : null,
            r.guestDeleted ? tr('collaboration.deletedGuest') : r.guestName, `v${r.version}`].filter(Boolean)
            .map((part, index) => <Fragment key={index}>{index > 0 && ' · '}{part}</Fragment>)}</small>
        </span>
        <span className="task-attention-state"><strong>{r.phase==='needs_followup'?tr('guest.needsFollowup'):tr('collaboration.pending')}</strong>
          <small className="caption">{dateTime(new Date(r.updatedAt).toISOString())}</small></span>
        <ArrowRight size={15} aria-hidden="true" />
      </a></li>)}{items?.map((item, index) => {
      const previous = items[index - 1]
      const priority = attentionPriority[item.kind]
      const count = reviews.get(item.runId) ?? 0
      const grouped = item.kind === 'review' && count > 1
      const continued = grouped && previous?.runId === item.runId && previous.kind === 'review'
      return <Fragment key={item.id}>
      {!resolved && (!previous || attentionPriority[previous.kind] !== priority) &&
        <li className="attention-heading">{tr(groups[priority])} · {counts[priority]}</li>}
      <li><a href={attentionHash(filters, taskAttentionPath(item))}
        onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) begin(items) }}>
        <span className="task-attention-body">
          {continued ? <span className="attention-hidden-title">{item.title}</span>
            : <strong>{item.title}{grouped && ' · ' + tr('tasks.inboxReviewCount', { count })}</strong>}
          <small className="caption">{[item.project || item.iteration ? <ScopePath key="scope" items={[item.project, item.iteration]} /> : null,
            item.stage, item.evidence && tr('tasks.attemptNumber', { number: item.evidence.attempt })].filter(Boolean)
            .map((part, index) => <Fragment key={index}>{index > 0 && ' · '}{part}</Fragment>)}</small>
          {item.detail && <span>{item.detail}</span>}
        </span>
        <span className="task-attention-state"><strong>{resolved ? attentionLabels[item.kind] : item.evidence?.kind === 'test' ? tr('tasks.inboxTest')
          : item.evidence?.kind === 'files' ? tr('tasks.inboxFiles') : tr(actionLabels[item.kind])}</strong>
          <small className="caption">{dateTime(item.updatedAt)}</small></span>
        <ArrowRight size={15} aria-hidden="true" />
      </a>{item.resolutionRevision !== undefined && <button type="button" className="button compact task-attention-resolve"
        disabled={resolving} aria-label={`${resolved ? tr('tasks.reopen') : tr('tasks.markResolved')} · ${item.title} · ${item.detail ?? attentionLabels[item.kind]}`}
        onClick={() => void updateAttention(item, resolved ? 'restore' : 'resolve')}>{resolved ? tr('tasks.reopen') : tr('tasks.markResolved')}</button>}
      {item.stopRevision !== undefined && <button type="button" className="button compact danger task-attention-resolve"
        disabled={resolving} aria-label={tr('tasks.endTask', { name: item.title })} onClick={() => setPendingStop(item)}>{tr('tasks.endExecution')}</button>}</li></Fragment>
    })}</ul>
      : items ? <Empty icon={Inbox} title={resolved ? tr('tasks.noResolvedItems') : tr('tasks.inboxEmpty')} />
      : !current?.error && <div className="scope-body caption" role="status">{tr('tasks.loadingInbox')}</div>}
  </section>
  {pendingStop && <ConfirmDialog title={tr('tasks.endRun', { name: pendingStop.title })} confirmLabel={tr('tasks.endExecution')} busy={resolving}
    onClose={() => { if (!resolving) setPendingStop(undefined) }} onConfirm={() => void updateAttention(pendingStop, 'stop')} />}
  </>
}
