import { useEffect, useState } from 'react'
import type { Resource } from '../../shared/contracts.ts'
import type { ResourceIssue } from '../../shared/facts.ts'
import type { KnowledgeMaintenanceItem, KnowledgeMaintenancePage } from '../../shared/knowledge-maintenance.ts'
import { request } from '../api.ts'
import { ErrorLine, message } from '../components/ui.tsx'
import { resourceIssueText } from '../i18n/labels.ts'
import { responseError } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { resourceHash } from '../routes.ts'

const labelKeys = {
  memory_conflict: 'experiences.maintenanceMemoryConflict', memory_similar: 'experiences.maintenanceMemorySimilar',
  memory_inapplicable: 'experiences.maintenanceMemoryInapplicable', material_outdated: 'experiences.maintenanceMaterialOutdated',
  material_critical: 'experiences.maintenanceMaterialCritical', material_related: 'experiences.maintenanceMaterialRelated',
} as const

const pageSize = 40

function description(item: KnowledgeMaintenanceItem) {
  if (item.code && item.code in labelKeys) return tr(labelKeys[item.code as keyof typeof labelKeys])
  if (item.kind === 'resource_issue' && item.code) {
    return resourceIssueText({ item: { id: item.resourceId ?? '', name: item.name ?? '' } as Resource,
      code: item.code, message: '', severity: item.severity, ...(item.params ? { params: item.params } : {}) } as ResourceIssue)
  }
  return item.text ?? ''
}

export function KnowledgeMaintenance({ projectId, iterationId, onChanged }: {
  projectId: string; iterationId?: string; onChanged?: () => void
}) {
  const [items, setItems] = useState<KnowledgeMaintenanceItem[]>()
  const [total, setTotal] = useState(0)
  const [nextOffset, setNextOffset] = useState<number>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string>()
  const [loadingMore, setLoadingMore] = useState(false)
  const [checks, setChecks] = useState<Record<string, string>>({})
  function query(offset = 0) {
    return new URLSearchParams({ projectId, limit: String(pageSize), offset: String(offset), ...(iterationId ? { iterationId } : {}) })
  }
  useEffect(() => {
    const controller = new AbortController()
    setItems(undefined); setTotal(0); setNextOffset(undefined); setError('')
    void request<KnowledgeMaintenancePage>('/knowledge-maintenance?' + query(), 'GET', undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        setItems(value.items); setTotal(value.total); setNextOffset(value.hasMore ? value.nextOffset : undefined)
      })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, iterationId])
  async function loadMore() {
    if (loadingMore || nextOffset === undefined) return
    setLoadingMore(true)
    try {
      const value = await request<KnowledgeMaintenancePage>('/knowledge-maintenance?' + query(nextOffset), 'GET')
      setItems(current => {
        const seen = new Set((current ?? []).map(item => item.fingerprint))
        return [...(current ?? []), ...value.items.filter(item => !seen.has(item.fingerprint))]
      })
      setTotal(value.total)
      setNextOffset(value.hasMore ? value.nextOffset : undefined)
    } catch (error) { setError(message(error)) }
    finally { setLoadingMore(false) }
  }
  async function ignore(item: KnowledgeMaintenanceItem) {
    setBusy(item.fingerprint); setError('')
    try {
      await request('/knowledge-maintenance/ignore', 'POST', { projectId, fingerprint: item.fingerprint })
      setItems(current => current?.filter(entry => entry.fingerprint !== item.fingerprint))
      setTotal(current => Math.max(0, current - 1))
      onChanged?.()
    } catch (error) { setError(message(error)) }
    finally { setBusy(undefined) }
  }
  async function recheck(item: KnowledgeMaintenanceItem) {
    if (!item.resourceId) return
    setBusy(item.fingerprint)
    setChecks(current => ({ ...current, [item.fingerprint]: tr('experiences.maintenanceRecheck') + '…' }))
    try {
      const result = await request<{ available: boolean; code?: string }>(`/resource-health/${encodeURIComponent(item.resourceId)}`, 'POST', {}, AbortSignal.timeout(15_000))
      setChecks(current => ({ ...current, [item.fingerprint]: !result.code && result.available ? tr('experiences.maintenanceAvailable')
        : result.code ? responseError(result as Parameters<typeof responseError>[0]) || tr('experiences.maintenanceUnavailable') : tr('experiences.maintenanceUnavailable') }))
    } catch { setChecks(current => ({ ...current, [item.fingerprint]: tr('experiences.maintenanceFailed') })) }
    finally { setBusy(undefined) }
  }
  if (!items?.length && !error) return null
  return <section className="knowledge-maintenance" aria-label={tr('experiences.maintenanceTitle')}>
    <h3>{tr('experiences.maintenanceTitle')}</h3>
    <p className="caption">{tr('experiences.maintenanceHint')}</p>
    {error && <ErrorLine text={error} />}
    {(items ?? []).map(item => <article className="knowledge-item knowledge-maintenance-item" key={item.fingerprint}>
      <div className="knowledge-line">
        <span className={`chip ${item.severity === 'actionable' ? 'warn' : ''}`}>{item.severity === 'actionable' ? tr('projects.suggestions') : tr('experiences.maintenanceSuggestion')}</span>
        <strong>{item.name ?? item.text ?? tr('experiences.maintenanceTitle')}</strong>
        {(item.memberCount ?? 0) > 1 && <span className="caption">{tr('experiences.maintenanceGroupCount', { count: item.memberCount ?? 0 })}</span>}
        {(item.variantCount ?? 0) > 1 && <span className="caption">{tr('experiences.maintenanceVariantCount', { count: item.variantCount ?? 0 })}</span>}
      </div>
      <p className="caption">{description(item)}</p>
      {item.members && item.members.length > 0 && (item.memberCount ?? 0) > 1 && <details className="knowledge-suggestion-sources">
        <summary>{tr('experiences.maintenanceEvidence')}</summary>
        <ul>{item.members.map(member => <li key={member.id + ':' + member.revision}>
          {tr('experiences.maintenanceMemberEvidence', { id: member.id, revision: member.revision, text: member.text.slice(0, 180) })}
        </li>)}</ul>
      </details>}
      {checks[item.fingerprint] && <p className="caption" role="status">{checks[item.fingerprint]}</p>}
      <div className="action-row">
        {item.resourceId && <a className="button compact" href={resourceHash(projectId, item.resourceIterationId ?? iterationId, item.resourceId)}>{tr('experiences.maintenanceViewResource')}</a>}
        {item.kind !== 'resource_issue' && item.memoryIds?.[0] && <a className="button compact" href={`#/experiences/${encodeURIComponent(projectId)}?status=${item.memoryStatus ?? 'active'}&item=${encodeURIComponent(item.memoryIds[0])}`}>{tr('experiences.maintenanceViewMemory')}</a>}
        {item.recheckable && <button type="button" className="button compact" disabled={busy === item.fingerprint} onClick={() => void recheck(item)}>{tr('experiences.maintenanceRecheck')}</button>}
        <button type="button" className="button compact plain" disabled={busy === item.fingerprint} onClick={() => void ignore(item)}>{tr('experiences.maintenanceIgnore')}</button>
      </div>
    </article>)}
    {!!items?.length && <div className="knowledge-maintenance-footer">
      <p className="caption">{tr('experiences.maintenanceTotal', { total, shown: items.length })}</p>
      {nextOffset !== undefined && <button type="button" className="button compact" disabled={loadingMore} onClick={() => void loadMore()}>
        {loadingMore ? tr('experiences.maintenanceLoadingMore') : tr('experiences.maintenanceLoadMore', { remaining: Math.max(0, total - items.length) })}
      </button>}
    </div>}
  </section>
}
