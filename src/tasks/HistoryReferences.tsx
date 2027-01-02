import { Select } from '../components/Select.tsx'
import { useEffect, useState } from 'react'
import type { Project, RunPage } from '../../shared/contracts.ts'
import { terminalStatuses } from '../../shared/contracts.ts'
import { DeliveryFilterSelect } from './DeliveryFilterSelect.tsx'
import type { DeliveryFilter } from '../../shared/task-review.ts'
import { read } from '../api.ts'
import { tr } from '../i18n/index.ts'
import { executionStatusLabels } from '../i18n/labels.ts'
import { dateTime, DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'

const scopes = {
  goal: 'tasks.historyGoal', reply: 'tasks.historyReply', review: 'tasks.historyReview',
  files: 'tasks.historyFiles', tests: 'tasks.historyTests',
} as const
type Scope = keyof typeof scopes

// Store only a readable pointer in the existing editable references field.
// Full records are resolved through project history under the requesting attempt's policy.
export function HistoryReferences({ project, value, onChange, exclude }: {
  project: Project; value: string; onChange: (text: string) => void; exclude?: string
}) {
  const [open, setOpen] = useState(false)
  const [delivery, setDelivery] = useState<DeliveryFilter | ''>('')
  const [query, setQuery] = useState('')
  const [archived, setArchived] = useState(false)
  const [cursors, setCursors] = useState<string[]>([])
  const [result, setResult] = useState<{ key: string; page?: RunPage; error?: string }>()
  const [selected, setSelected] = useState('')
  const [focus, setFocus] = useState('')
  const [scope, setScope] = useState<Scope[]>(['review', 'tests'])
  const cursor = cursors.at(-1)
  const key = new URLSearchParams({ projectId: project.id, archived: archived ? '1' : '0', limit: '10',
    ...(delivery && { delivery }), ...(query.trim() && { query: query.trim(), searchScope: 'all' }), ...(cursor && { cursor }) }).toString()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const page = await read<RunPage>('/runs/page?' + key, controller.signal)
        if (!controller.signal.aborted) setResult({ key, page })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ key, error: message(error) })
      }
    }, 200)
    return () => { clearTimeout(timer); controller.abort() }
  }, [key, open, retry])

  const current = result?.key === key ? result : undefined
  const lines = value.split('\n')
  const references = lines.filter(line => /^\[project-runs\/[a-z0-9_-]+\] /i.test(line))
  const choices = current?.page?.records.flatMap(group => group.runs.filter(run =>
    run.id !== exclude && run.projectId === project.id && terminalStatuses.has(run.status))) ?? []
  const source = choices.find(run => run.id === selected)
  const full = project.historyAccess === 'records'
  const allowed = (Object.keys(scopes) as Scope[]).filter(name => full || (name !== 'goal' && name !== 'reply'))
  const requested = allowed.filter(name => scope.includes(name)).map(name => tr(scopes[name]))
  const prefix = '[project-runs/' + selected + '] '
  const addition = prefix + tr('tasks.historyRequest', { scope: requested.join(' / ') }) + (focus.trim() ? ' · ' + focus.trim() : '')
  const next = (value && !value.endsWith('\n') ? value + '\n' : value) + addition
  return <details className="optional-fields history-reference" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('tasks.historyPicker')}{references.length ? ' · ' + tr('tasks.historySelected', { count: references.length }) : ''}</DisclosureSummary>
    {open && <div className="optional-body">
      <p className="caption">{tr('tasks.historyHint')} {!full && tr('tasks.historyLimited')}</p>
      {references.map((line, index) => {
        const id = line.slice('[project-runs/'.length, line.indexOf(']'))
        const title = choices.find(run => run.id === id)?.title
        return <div className="action-row" key={index}>
          <a href={'#/runs/' + id} target="_blank" rel="noreferrer" title={line}>{title || id.slice(0, 8)} · {line.slice(line.indexOf(']') + 2)}</a>
          <button type="button" className="button compact" onClick={() => onChange(lines.filter(item => item !== line).join('\n'))}>{tr('tasks.historyRemove')}</button>
        </div>
      })}
      <div className="action-row">
        <input type="search" maxLength={200} aria-label={tr('tasks.historyFind')} placeholder={tr('tasks.historyFind')}
          value={query} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
          onChange={event => { setQuery(event.target.value); setCursors([]); setSelected('') }} />
        <DeliveryFilterSelect value={delivery} onChange={value => { setDelivery(value); setCursors([]); setSelected('') }} />
        <label><input type="checkbox" checked={archived} onChange={event => {
          setArchived(event.target.checked); setCursors([]); setSelected('')
        }} /> {tr('common.archived')}</label>
      </div>
      <Select aria-label={tr('tasks.historySource')} value={source?.id ?? ''} disabled={!choices.length}
        onChange={event => setSelected(event.target.value)}>
        <option value="">{!open || current?.error ? tr('tasks.historySource') : !current ? tr('tasks.historyLoading')
          : choices.length ? tr('tasks.historySource') : tr('tasks.historyEmpty')}</option>
        {choices.map(run => <option key={run.id} value={run.id}>{run.title} · {executionStatusLabels[run.status]} · {dateTime(run.updatedAt)} · {run.id.slice(0, 8)}</option>)}
      </Select>
      <div className="action-row">
        <button type="button" className="button compact" disabled={!cursor} onClick={() => { setCursors(cursors.slice(0, -1)); setSelected('') }}>{tr('tasks.historyPrev')}</button>
        <button type="button" className="button compact" disabled={!current?.page?.next} onClick={() => {
          if (current?.page?.next) { setCursors([...cursors, current.page.next]); setSelected('') }
        }}>{tr('tasks.historyMore')}</button>
        {current?.error && <button type="button" className="button compact" onClick={() => { setResult(undefined); setRetry(retry + 1) }}>{tr('tasks.historySearch')}</button>}
      </div>
      <div className="action-row" role="group" aria-label={tr('tasks.historyScope')}>
        {allowed.map(name => <label key={name}><input type="checkbox" checked={scope.includes(name)}
          onChange={event => setScope(event.target.checked ? [...scope, name] : scope.filter(key => key !== name))} /> {tr(scopes[name])}</label>)}
      </div>
      <input onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} value={focus} maxLength={300} aria-label={tr('tasks.historyExcerpt')} placeholder={tr('tasks.historyExcerpt')} onChange={event => setFocus(event.target.value)} />
      <ErrorLine text={current?.error ?? (next.length > 100000 ? tr('tasks.historyFull') : '')} />
      <button type="button" className="button compact" disabled={!source || !requested.length || next.length > 100000 || references.some(line => line.startsWith(prefix))}
        onClick={() => { onChange(next); setSelected(''); setFocus('') }}>{tr('tasks.historyAdd')}</button>
    </div>}
  </details>
}
