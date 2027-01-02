import { Select } from '../components/Select.tsx'
import type { PlanStatus } from '../../shared/plans.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import type { Catalog, PlanTaskCandidatePage } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { ErrorLine, Field, message } from '../components/ui.tsx'

export type PlanLinkKind = 'tasks' | 'iterations'
export type PlanLinkTarget = { kind: PlanLinkKind; projectId: string; id: string; status: PlanStatus }

export function PlanLinkPicker({ catalog, kind, disabled, onSelect }: {
  catalog: Catalog; kind: PlanLinkKind; disabled: boolean; onSelect: (target?: PlanLinkTarget) => void
}) {
  const [projectId, setProjectId] = useState('')
  const project = catalog.projects.find(item => item.id === projectId && !item.archivedAt)
  const [iterationId, setIterationId] = useState('')
  const iterations = catalog.iterations.filter(item => item.projectId === project?.id && !item.schedule && !item.archivedAt)
  const select = (id: string, status: PlanStatus = 'planned') => onSelect(id && project ? { kind, projectId: project.id, id, status } : undefined)

  return <>
    <Field label={tr('experiences.project')}><Select required value={project?.id ?? ''} disabled={disabled} onChange={event => {
      setProjectId(event.target.value)
      setIterationId('')
      onSelect()
    }}>
      <option value="">{tr('plans.chooseAProject')}</option>
      {catalog.projects.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </Select></Field>
    {project && (kind === 'tasks' ? <TaskOptions key={project.id} projectId={project.id} disabled={disabled} onSelect={select} />
      : <Field label={tr('plans.existingIteration')}><Select required value={iterations.some(item => item.id === iterationId) ? iterationId : ''}
          disabled={disabled} onChange={event => { setIterationId(event.target.value); select(event.target.value, iterations.find(item => item.id === event.target.value)?.planStatus) }}>
          <option value="">{iterations.length ? tr('plans.chooseAnUnscheduledIteration') : tr('plans.noEligibleIterations')}</option>
          {iterations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select></Field>)}
  </>
}

function TaskOptions({ projectId, disabled, onSelect }: {
  projectId: string; disabled: boolean; onSelect: (id: string, status?: PlanStatus) => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string>()
  const [reload, setReload] = useState(0)
  const [page, setPage] = useState<PlanTaskCandidatePage>()
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams({ projectId, query, ...(cursor && { cursor }) })
    const timer = window.setTimeout(() => {
      void read<PlanTaskCandidatePage>(`/plans/task-candidates?${params}`, signal).then(result => {
        if (signal.aborted) return
        setPage(previous => cursor && previous ? { items: [...previous.items, ...result.items], next: result.next } : result)
      }).catch(failure => { if (!signal.aborted) setError(message(failure)) })
        .finally(() => { if (!signal.aborted) setLoading(false) })
    }, query && !cursor ? 200 : 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [projectId, query, cursor, reload])

  function startLoading() {
    setLoading(true)
    setError('')
  }

  return <>
    <Field label={tr('plans.searchProjectTasks')}><input type="search" maxLength={200} placeholder={tr('plans.taskNameOrKeyword')} value={query} disabled={disabled}
      onChange={event => {
        setQuery(event.target.value)
        setCursor(undefined)
        setPage(undefined)
        setSelected('')
        onSelect('')
        startLoading()
      }} /></Field>
    <Field label={tr('plans.existingProjectTask')}><Select required value={selected} disabled={disabled}
      onChange={event => { setSelected(event.target.value); onSelect(event.target.value, page?.items.find(item => item.id === event.target.value)?.planStatus) }}>
      <option value="">{page?.items.length ? tr('plans.chooseAnUnscheduledTask') : loading ? tr('plans.loadingProjectTasks') : tr('plans.noEligibleProjectTasks')}</option>
      {page?.items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </Select></Field>
    <ErrorLine text={error} />
    {error ? <button type="button" className="button compact" disabled={disabled} onClick={() => {
      startLoading(); setReload(value => value + 1)
    }}>{tr('plans.retryLoadingTasks')}</button> : page?.next && <button type="button" className="button compact" disabled={disabled || loading} onClick={() => {
      startLoading(); setCursor(page.next)
    }}>{loading ? tr('plans.loading') : tr('plans.loadMoreTasks')}</button>}
  </>
}
