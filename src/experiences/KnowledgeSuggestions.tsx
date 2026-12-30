import { useEffect, useState } from 'react'
import type { ExperienceEntryRef } from '../../shared/project-experiences.ts'
import type {
  KnowledgeSuggestion, KnowledgeSuggestionActionResult, KnowledgeSuggestionAction, KnowledgeSuggestionClassification,
} from '../../shared/knowledge-suggestions.ts'
import { knowledgeUpdateCompatibility } from '../../shared/knowledge-suggestions.ts'
import { RequestError, request } from '../api.ts'
import { ConfirmDialog, ErrorLine, message } from '../components/ui.tsx'
import { experienceStatusLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'
import { memoryEntryHref, MemoryReceipt } from './MemoryReceipt.tsx'

const classificationKeys = {
  project_rule: 'experiences.suggestionClassificationProjectRule', iteration_change: 'experiences.suggestionClassificationIterationChange',
  reusable_practice: 'experiences.suggestionClassificationReusablePractice', one_time: 'experiences.suggestionClassificationOneTime',
  new_requirement: 'experiences.suggestionClassificationNewRequirement', external: 'experiences.suggestionClassificationExternal',
  historical_decision: 'experiences.suggestionClassificationHistoricalDecision', business_fact: 'experiences.suggestionClassificationBusinessFact',
  unknown: 'experiences.suggestionClassificationUnknown',
} as const satisfies Record<KnowledgeSuggestionClassification, string>
const kindKeys = {
  repeated_requirement: 'experiences.suggestionKindRepeated', related_previous: 'experiences.suggestionKindRelated',
  existing_knowledge: 'experiences.suggestionKindExisting', conflict: 'experiences.suggestionKindConflict',
  disabled_existing: 'experiences.suggestionKindDisabled', cross_iteration: 'experiences.suggestionKindCrossIteration',
  retired_existing: 'experiences.suggestionKindRetired',
} as const satisfies Record<KnowledgeSuggestion['kind'], string>

function sourceHref(runId: string, turnId?: string) {
  return `#/runs/${encodeURIComponent(runId)}${turnId ? `?turn=${encodeURIComponent(turnId)}` : ''}`
}

function sourceKey(source: KnowledgeSuggestion['evidence'][number]['source']) {
  if (source === 'goal') return 'experiences.suggestionSourceGoal'
  if (source === 'followup') return 'experiences.suggestionSourceFollowup'
  if (source === 'correction') return 'experiences.suggestionSourceCorrection'
  if (source === 'review') return 'experiences.suggestionSourceReview'
  return 'experiences.suggestionSourceSupplement'
}

type ActionOptions = { targetIterationId?: string; scopeConfirmed?: boolean }
type ScopeConfirm = { suggestion: KnowledgeSuggestion; kind: 'widen' | 'copy'; targetIterationId?: string }
type StaleConflict = { fingerprint: string; latestText: string; latestRevision: number; latestStatus: string }

export function KnowledgeSuggestions({ runId, projectId, iterationId, onChanged }: {
  runId?: string; projectId: string; iterationId?: string; onChanged?: () => void
}) {
  const [suggestions, setSuggestions] = useState<KnowledgeSuggestion[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [confirm, setConfirm] = useState<KnowledgeSuggestion>()
  const [scopeConfirm, setScopeConfirm] = useState<ScopeConfirm>()
  const [stale, setStale] = useState<StaleConflict>()
  const [receipt, setReceipt] = useState<{ entry: ExperienceEntryRef; message: string }>()
  function suggestionsUrl() {
    return runId
      ? `/runs/${encodeURIComponent(runId)}/knowledge-suggestions`
      : `/knowledge-suggestions?${new URLSearchParams({ projectId, ...(iterationId ? { iterationId } : {}) })}`
  }
  async function loadSuggestions(signal?: AbortSignal) {
    const value = await request<{ suggestions: KnowledgeSuggestion[] }>(suggestionsUrl(), 'GET', undefined, signal)
    return value.suggestions
  }
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setSuggestions(undefined)
    setStale(undefined)
    void loadSuggestions(controller.signal)
      .then(value => { if (!controller.signal.aborted) setSuggestions(value) })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, projectId, iterationId])
  async function act(suggestion: KnowledgeSuggestion, action: KnowledgeSuggestionAction, label: string, options: ActionOptions = {}) {
    if (busy) return
    setBusy(true); setError(''); setReceipt(undefined)
    try {
      const existing = suggestion.existing
      const body: Record<string, unknown> = {
        action, fingerprint: suggestion.fingerprint, projectId: suggestion.projectId,
        ...(suggestion.iterationId ? { iterationId: suggestion.iterationId } : {}), ...(runId ? { runId } : {}),
        ...(options.targetIterationId ? { targetIterationId: options.targetIterationId } : {}),
        ...(options.scopeConfirmed ? { scopeConfirmed: true } : {}),
      }
      if (action === 'update_existing' && existing) {
        body.expectedRevision = existing.revision
        body.expectedExistingId = existing.id
        body.expectedExistingStatus = existing.status
        body.expectedExistingIterationId = existing.iterationId ?? null
      }
      const result = await request<KnowledgeSuggestionActionResult>('/knowledge-suggestions/action', 'POST', body)
      setSuggestions(current => current?.filter(item => item.fingerprint !== suggestion.fingerprint))
      setStale(current => current?.fingerprint === suggestion.fingerprint ? undefined : current)
      if (result.entry) setReceipt({ entry: result.entry, message: label })
      setConfirm(undefined)
      setScopeConfirm(undefined)
      onChanged?.()
    } catch (error) {
      if (error instanceof RequestError && error.data?.code === 'knowledge_version_conflict') {
        const latestText = String(error.data.currentText ?? '')
        const latestRevision = Number(error.data.currentRevision ?? 0)
        const latestStatus = String(error.data.currentStatus ?? '')
        setStale({ fingerprint: suggestion.fingerprint, latestText, latestRevision, latestStatus })
        try {
          const refreshed = await loadSuggestions()
          setSuggestions(refreshed)
          const latest = refreshed.find(item => item.fingerprint === suggestion.fingerprint)
            ?? refreshed.find(item => item.existing?.id === suggestion.existing?.id && item.text === suggestion.text)
          if (latest) setStale({ fingerprint: latest.fingerprint, latestText, latestRevision, latestStatus })
          setConfirm(latest)
        } catch { /* keep conflict details even if refresh fails */ }
        setError('')
      } else {
        if (error instanceof RequestError && error.data?.code === 'knowledge_update_incompatible') setConfirm(undefined)
        setError(message(error))
      }
      setScopeConfirm(undefined)
    }
    finally { setBusy(false) }
  }
  function requestScopeConfirm(suggestion: KnowledgeSuggestion, kind: 'widen' | 'copy') {
    if (kind === 'copy') setScopeConfirm({ suggestion, kind, targetIterationId: suggestion.currentIterationId })
    else setScopeConfirm({ suggestion, kind })
  }
  if (!suggestions && !error) return runId ? null : <p className="caption" role="status">{tr('experiences.suggestionPreparing')}</p>
  if (!error && !suggestions?.length && !receipt) return runId ? null : null
  return <section className="knowledge-suggestions" aria-label={tr('experiences.suggestionTitle')}>
    <h3>{tr('experiences.suggestionTitle')}</h3>
    <p className="caption">{tr('experiences.suggestionHint')}</p>
    {error && <ErrorLine text={error} />}
    {receipt && <MemoryReceipt result={{ status: receipt.entry.status, entry: receipt.entry }} />}
    {(suggestions ?? []).map(suggestion => {
      const existing = suggestion.existing
      const existingEntry: ExperienceEntryRef | undefined = existing && {
        id: existing.id, projectId: suggestion.projectId, ...(existing.iterationId ? { iterationId: existing.iterationId } : {}),
        revision: existing.revision, status: existing.status, scope: existing.scope,
      }
      const isProject = suggestion.applicability === 'project' && suggestion.suggestedScope === 'project'
      const originId = suggestion.applicability === 'iteration' ? suggestion.originIterationId : undefined
      const currentId = suggestion.currentIterationId
      const crossIteration = !!originId && !!currentId && originId !== currentId
      const activeExisting = !!existing && !existing.retired && ['pending', 'active'].includes(existing.status)
      const compatibility = existing ? knowledgeUpdateCompatibility(suggestion, existing) : undefined
      const incompatibleExisting = activeExisting && !!compatibility && !compatibility.compatible
      const canSave = (!existing && suggestion.kind !== 'conflict') || incompatibleExisting
      const canUpdate = activeExisting && !!compatibility?.compatible
      const scopeName = suggestion.applicability === 'iteration'
        ? suggestion.originIterationName ?? suggestion.originIterationId ?? ''
        : suggestion.currentIterationName ?? suggestion.currentIterationId ?? ''
      const iterationTarget = suggestion.applicability === 'iteration'
        ? suggestion.originIterationId
        : suggestion.currentIterationId ?? suggestion.iterationId
      const conflict = stale?.fingerprint === suggestion.fingerprint ? stale : undefined
      return <article className="knowledge-item knowledge-suggestion" key={suggestion.fingerprint}>
        <div className="knowledge-line">
          <span className="chip">{tr(kindKeys[suggestion.kind])}</span>
          <span className="chip">{tr(classificationKeys[suggestion.classification])}</span>
          <span className="caption">{tr('experiences.suggestionChains', { count: suggestion.chainCount })}</span>
        </div>
        <p className="experience-text">{suggestion.text}</p>
        <p className="caption">
          {suggestion.applicability === 'iteration'
            ? tr('experiences.suggestionApplicabilityIteration', { name: suggestion.originIterationName ?? suggestion.originIterationId ?? '' })
            : tr('experiences.suggestionApplicabilityProject')}
          {crossIteration && suggestion.currentIterationName && <> · {tr('experiences.suggestionCurrentIteration', { name: suggestion.currentIterationName })}</>}
        </p>
        {suggestion.kind === 'cross_iteration' && <p className="caption">
          {tr('experiences.suggestionCrossIterationNote', {
            origin: suggestion.originIterationName ?? suggestion.originIterationId ?? '',
            current: suggestion.currentIterationName ?? suggestion.currentIterationId ?? '',
          })}
        </p>}
        {suggestion.kind === 'conflict' && <p className="caption">{tr('experiences.suggestionConflictNote')}</p>}
        {suggestion.kind === 'disabled_existing' && <p className="caption">{tr('experiences.suggestionDisabledNote')}</p>}
        {suggestion.kind === 'retired_existing' && <p className="caption">{tr('experiences.suggestionRetiredNote')}</p>}
        {incompatibleExisting && <p className="caption">{tr('experiences.suggestionUpdateIncompatibleNote')}</p>}
        {suggestion.contentType === 'fact' && <p className="caption">{tr('experiences.suggestionFactNote')}</p>}
        {existing && <div className="knowledge-line">
          <span className="caption">{tr('experiences.suggestionExistingStatus', { status: experienceStatusLabels[existing.status] })}
            {' · '}{tr(existing.relation === 'conflict' ? 'experiences.suggestionRelationConflict' : 'experiences.suggestionRelationSimilar')}</span>
          {existingEntry && <a href={memoryEntryHref(existingEntry)}>{tr('experiences.suggestionViewExisting')}</a>}
          <button type="button" className="button compact" onClick={() => setExpanded(current => ({ ...current, [suggestion.fingerprint]: !current[suggestion.fingerprint] }))}>
            {tr('experiences.suggestionCompare')}
          </button>
        </div>}
        {existing && expanded[suggestion.fingerprint] && <div className="knowledge-suggestion-compare">
          <p className="caption">{tr('experiences.suggestionExistingStatus', { status: experienceStatusLabels[existing.status] })}</p>
          <p>{existing.text}</p>
        </div>}
        {conflict && <div className="knowledge-suggestion-compare" role="alert">
          <p className="caption">{tr('experiences.suggestionConflictVersionNote', { revision: conflict.latestRevision })}</p>
          <p className="caption">{tr('experiences.suggestionLatestExisting')}</p>
          <p>{conflict.latestText}</p>
          <p className="caption">{tr('experiences.suggestionProposed')}</p>
          <p>{suggestion.text}</p>
        </div>}
        <details className="knowledge-suggestion-sources">
          <summary>{tr('experiences.suggestionEvidence')} · {suggestion.evidence.length}</summary>
          <ul>{suggestion.evidence.map((item, index) => <li key={item.runId + ':' + item.source + ':' + index}>
            <a href={sourceHref(item.runId, item.turnId)}>{item.title || item.runId}</a>
            {' · '}{tr(sourceKey(item.source))}
            {item.iterationName && <span className="caption"> · {item.iterationName}</span>}
            <span className="caption"> · {item.text.slice(0, 160)}</span>
          </li>)}</ul>
        </details>
        <div className="action-row knowledge-suggestion-actions">
          {canSave && isProject && <button type="button" className="button compact primary" disabled={busy}
            onClick={() => void act(suggestion, 'save_project', tr('experiences.suggestionSaved'))}>{tr('experiences.suggestionSaveProject')}</button>}
          {canSave && iterationTarget && <button type="button" className={`button compact${isProject ? '' : ' primary'}`} disabled={busy}
            onClick={() => void act(suggestion, 'save_iteration',
              suggestion.applicability === 'iteration' ? tr('experiences.suggestionSavedIteration') : tr('experiences.suggestionSavedIteration'),
              { targetIterationId: iterationTarget })}>
            {suggestion.applicability === 'iteration'
              ? crossIteration ? tr('experiences.suggestionSaveOriginIteration', { name: scopeName }) : tr('experiences.suggestionSaveIteration')
              : tr(suggestion.currentIterationId ? 'experiences.suggestionSaveIteration' : 'experiences.suggestionSaveIterationPlain')}
          </button>}
          {canSave && !isProject && crossIteration && suggestion.currentIterationId && <button type="button" className="button compact" disabled={busy}
            onClick={() => requestScopeConfirm(suggestion, 'copy')}>
            {tr('experiences.suggestionCopyCurrent', { current: suggestion.currentIterationName ?? suggestion.currentIterationId })}
          </button>}
          {canSave && !isProject && <button type="button" className={`button compact${suggestion.applicability === 'iteration' ? '' : ' primary'}`} disabled={busy}
            onClick={() => requestScopeConfirm(suggestion, 'widen')}>
            {tr('experiences.suggestionSaveProject')}
          </button>}
          {canUpdate && <button type="button" className={`button compact${isProject ? '' : ' primary'}`} disabled={busy}
            onClick={() => { setStale(undefined); setConfirm(suggestion) }}>{tr('experiences.suggestionUpdateExisting')}</button>}
          <button type="button" className="button compact plain" disabled={busy}
            onClick={() => void act(suggestion, 'only_once', tr('experiences.suggestionOnce'))}>{tr('experiences.suggestionOnlyOnce')}</button>
          <button type="button" className="button compact plain" disabled={busy}
            onClick={() => void act(suggestion, 'ignore', tr('experiences.suggestionIgnored'))}>{tr('experiences.suggestionIgnore')}</button>
        </div>
      </article>
    })}
    {confirm && <ConfirmDialog title={tr('experiences.suggestionConfirmUpdateTitle')}
      description={tr('experiences.suggestionConfirmDescription', { text: confirm.existing?.text ?? '' })}
      confirmLabel={tr('experiences.suggestionUpdateExisting')} busy={busy}
      onClose={() => { if (!busy) setConfirm(undefined) }}
      onConfirm={() => void act(confirm, 'update_existing', tr('experiences.suggestionUpdated'))} />}
    {scopeConfirm && <ConfirmDialog title={scopeConfirm.kind === 'copy'
      ? tr('experiences.suggestionCopyConfirmTitle') : tr('experiences.suggestionWidenConfirmTitle')}
      description={scopeConfirm.kind === 'copy'
        ? tr('experiences.suggestionCopyConfirmDescription', {
          origin: scopeConfirm.suggestion.originIterationName ?? scopeConfirm.suggestion.originIterationId ?? '',
          current: scopeConfirm.suggestion.currentIterationName ?? scopeConfirm.suggestion.currentIterationId ?? '',
        })
        : tr('experiences.suggestionWidenConfirmDescription', {
          origin: scopeConfirm.suggestion.originIterationName ?? scopeConfirm.suggestion.originIterationId ?? '',
        })}
      confirmLabel={scopeConfirm.kind === 'copy' ? tr('experiences.suggestionCopyCurrent', {
        current: scopeConfirm.suggestion.currentIterationName ?? scopeConfirm.suggestion.currentIterationId ?? '',
      }) : tr('experiences.suggestionSaveProject')} busy={busy}
      onClose={() => { if (!busy) setScopeConfirm(undefined) }}
      onConfirm={() => void act(scopeConfirm.suggestion, scopeConfirm.kind === 'copy' ? 'save_iteration' : 'save_project',
        scopeConfirm.kind === 'copy' ? tr('experiences.suggestionSavedIteration') : tr('experiences.suggestionSaved'),
        scopeConfirm.kind === 'copy'
          ? { targetIterationId: scopeConfirm.targetIterationId, scopeConfirmed: true }
          : { scopeConfirmed: true })} />}
  </section>
}
