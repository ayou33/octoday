import { Select } from '../components/Select.tsx'
import { responseError } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import type { Resource } from '../../shared/contracts.ts'
import { effectiveFacts, factConflicts, linkIssue, resourceIssues, retired } from '../../shared/facts.ts'
import { resourceIssueText } from '../i18n/labels.ts'
import type { QualityReport } from '../../shared/task-quality.ts'
import { request, read } from '../api.ts'
import { Check, DisclosureSummary, Field } from '../components/ui.tsx'

function label(item: Resource) {
  return (item.iterationId ? tr('projects.iteration') : tr('projects.project')) + ' · ' + item.name
}

export function ResourceFields({ item, resources, change }: {
  item: Resource; resources: Resource[]; change: (item: Resource) => void
}) {
  const others = resources.filter(other => other.id !== item.id)
  const candidates = others.filter(other => other.factStatus && !retired(other))
  const linked = item.relatedIds ?? []
  const link = linkIssue(item, resources)
  const error = link && resourceIssueText({ item, ...link, severity: 'actionable' })
  const conflicts = item.factStatus && factConflicts(effectiveFacts([...others, item]))
  const options = others.slice().sort((a, b) => Number(!!item.module && b.module === item.module) - Number(!!item.module && a.module === item.module))
  return <>
    {item.factStatus && <Field label={tr('projects.factId')} detail={tr('projects.useTheSameIdForVersions')}>
      <input maxLength={150} value={item.factKey ?? ''} placeholder={tr('projects.eGPaymentTimeout')}
        onChange={e => change({ ...item, factKey: e.target.value || undefined })} />
    </Field>}
    {item.factStatus === 'confirmed' && <Field label={tr('projects.supersedes')} detail={tr('projects.replacementHint')}>
      <Select value={item.replacesId ?? ''} onChange={e => change({ ...item, replacesId: e.target.value || undefined })}>
        <option value="">{tr('projects.noReplacement')}</option>
        {item.replacesId && !candidates.some(other => other.id === item.replacesId) && <option value={item.replacesId}>{tr('projects.originalFactRemovedOrDisabled')}</option>}
        {candidates.map(other => <option key={other.id} value={other.id}>{label(other)} · {other.value.slice(0, 40)}</option>)}
      </Select>
    </Field>}
    {error && <p role="alert" className="scope-conflict">{error}</p>}
    {item.factStatus !== 'conflict' && conflicts && conflicts.has(item.id) && <p className="scope-conflict">{tr('projects.conflictingFacts')}</p>}
    <details className="resource-detail resource-organization">
      <DisclosureSummary>
        <span className="resource-organization-title">{tr('projects.moduleAndLinks')}</span>
        <span className="resource-organization-meta">
          <span title={item.module}>{item.module || tr('projects.noModule')}</span>
          <span>· {linked.length} {tr('projects.links')}</span>
        </span>
      </DisclosureSummary>
      <div className="resource-organization-body">
        <div className="form-columns">
          <Field label={tr('experiences.moduleField')} detail={tr('projects.listSameModuleResourcesFirst')}><input maxLength={150} placeholder={tr('projects.eGRewards')} value={item.module ?? ''}
            onChange={e => change({ ...item, module: e.target.value || undefined })} /></Field>
          <Field label={tr('projects.tags')} detail={tr('projects.upTo20CommaSeparated')}><input value={item.tags?.join('，') ?? ''}
            placeholder={tr('projects.eGCoinsBalance')} onChange={e => change({ ...item, tags: e.target.value.split(/[,，]/) })} /></Field>
        </div>
        <div className="resource-links" role="group" aria-label={tr('projects.relatedResources')}>
          <div className="resource-links-head">
            <strong>{tr('projects.relatedResources')}</strong>
            <span className="chip">{linked.length ? tr('projects.selectedCount', { count: linked.length }) : tr('projects.choiceCount', { count: options.length })}</span>
          </div>
          <p className="caption resource-links-note">{tr('projects.linkPermissionsHint')}</p>
          {options.length ? <ul className="resource-links-list">
            {options.map(other => <li key={other.id}><Check checked={linked.includes(other.id)}
              onChange={on => change({ ...item, relatedIds: on ? [...linked, other.id] : linked.filter(id => id !== other.id) })}>
              {label(other)}{other.module && ' · ' + other.module}
            </Check></li>)}
          </ul> : <p className="caption resource-links-empty">{tr('projects.noOtherResourcesAvailable')}</p>}
          {linked.some(id => !others.some(other => other.id === id)) && <button type="button" className="button compact"
            onClick={() => change({ ...item, relatedIds: linked.filter(id => others.some(other => other.id === id)) })}>{tr('projects.removeInvalidLinks')}</button>}
        </div>
      </div>
    </details>
  </>
}

function Availability({ item }: { item: Resource }) {
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState(false)
  async function check() {
    setChecking(true)
    setStatus(tr('config.checkingProgress'))
    try {
      const result = await request<{ available: boolean } & Parameters<typeof responseError>[0]>('/resource-health/' + encodeURIComponent(item.id), 'POST', {}, AbortSignal.timeout(630000))
      setStatus(result.code ? responseError(result) : result.available ? tr('projects.available') : item.kind === 'file' ? tr('projects.checkTheLocalPath') : tr('projects.checkUrlPermissionsOrAccount'))
    } catch { setStatus(tr('projects.checkFailedTryAgain')) }
    finally { setChecking(false) }
  }
  return <li><strong>{label(item)}</strong><div className="action-row"><button type="button" className="button compact" disabled={checking} onClick={check}>
    {item.kind === 'file' ? tr('projects.checkPath') : tr('projects.testContentAccess')}</button> {status && <span role="status">{status}</span>}</div></li>
}

function RecentUsage({ resources, iterationId }: { resources: Resource[]; iterationId?: string }) {
  const [report, setReport] = useState<QualityReport>()
  const [failed, setFailed] = useState(false)
  const projectId = resources[0].projectId
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ projectId, ...(iterationId && { iterationId }) })
    read<QualityReport>('/task-quality?' + params, controller.signal).then(setReport)
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [projectId, iterationId])
  if (!report?.tracked) return <p>{failed ? tr('projects.couldNotLoadRecentRecords') : report ? tr('projects.noUsageHistory') : tr('projects.checkingRecentRecords')}</p>
  const observed = new Set(report.observed)
  const missing = effectiveFacts(resources).filter(item => !retired(item) && !observed.has(item.id))
  return <p>{tr('experiences.recent')} {report.tasks} {tr('projects.completedRecords')}{report.tracked} {tr('projects.attemptsWithTrackingData')} {missing.length ? tr('projects.missingReadEvidence') + ' ' + missing.map(label).join('、') + '。' : tr('projects.allActiveResourcesHaveRecords')}
    {tr('projects.terminalReadLimit')}</p>
}

export function ResourceHealth({ resources, frozen, iterationId }: { resources: Resource[]; frozen: boolean; iterationId?: string }) {
  const [open, setOpen] = useState(false)
  const issues = open ? resourceIssues(resources) : []
  const checkable = !frozen && open ? resources.filter(item => item.kind === 'file' || (item.kind === 'url' && item.fetch)) : []
  return <details className="project-disclosure resource-health" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('projects.resourceChecks')} {resources.length} {tr('experiences.items')}{iterationId && tr('projects.includingProjectResources')}
      {open && <span className="chip">{issues.length ? issues.length + ' ' + tr('projects.suggestions') : tr('projects.noIssuesFound')}</span>}
    </DisclosureSummary>
    {open && <div className="resource-health-body">
      {!!issues.length && <ul>{issues.map(issue => <li key={issue.item.id + issue.code + (issue.params?.name ?? '')}>
        <strong>{iterationId ? label(issue.item) : issue.item.name}</strong><span>{resourceIssueText(issue)}</span>
      </li>)}</ul>}
      {!!checkable.length && <>
        {checkable.some(item => item.kind === 'url') && <p>{tr('projects.onlineContentIsAccessedOnlyWhen')}</p>}
        <ul>{checkable.map(item => <Availability key={JSON.stringify([item.id, item.value, item.accountId])} item={item} />)}</ul>
      </>}
      {!frozen && <RecentUsage resources={resources} iterationId={iterationId} />}
    </div>}
  </details>
}
