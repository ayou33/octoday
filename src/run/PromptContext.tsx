import { Select } from '../components/Select.tsx'
import { useState } from 'react'
import type { MaterialAccess } from '../../shared/task-quality.ts'
import { contextEvidence, contextFilters } from './log/context-evidence.ts'
import type { ContextFilter } from './log/context-evidence.ts'
import { tr } from '../i18n/index.ts'
import { promptContextLabels } from '../i18n/labels.ts'

import type { PromptContextItem, PromptContextManifest } from '../../shared/prompt-context.ts'
import { ArrowUpRight } from 'lucide-react'
import { FoldChevron } from '../components/ui.tsx'

const modeLabels: Record<PromptContextManifest['mode'], string> = {
  get fresh() { return tr('run.automaticPrompt') }, get resume() { return tr('run.resumeContext') }, get custom() { return tr('run.useEditedPrompt') },
}

type ContextRow = { evidence: ReturnType<typeof contextEvidence>; id: string; estimated?: PromptContextItem; actual?: PromptContextItem }

function ContextTable({ rows, runId, stage, submitted, showEstimate = false }: {
  rows: ContextRow[]; runId: string; stage: number; submitted: boolean; showEstimate?: boolean
}) {
  return <div className="table-scroll"><table className="scope-table prompt-context-table">
    <thead><tr><th scope="col">{tr('run.resource')}</th><th scope="col">{submitted ? tr('run.howItWasSent') : tr('run.expectedHandling')}</th></tr></thead>
    <tbody>{rows.map(({ id, estimated, actual, evidence }) => {
      const item = submitted ? actual : estimated
      const label = (actual ?? estimated)?.label ?? ''
      const openLabel = tr('run.openResource', { name: label })
      return <tr key={id}>
        <td><div className="prompt-context-source"><strong>{label}</strong>
          {item?.link && <a className="prompt-context-open" href={`/api/runs/${encodeURIComponent(runId)}/context/${encodeURIComponent(id)}?stage=${stage}`}
            target="_blank" rel="noreferrer" title={openLabel} aria-label={openLabel}><ArrowUpRight size={14} aria-hidden="true" /></a>}</div></td>
        <td>
          {item ? promptContextLabels[item.status] : tr('run.missingFromThisSubmission')}
          {submitted && evidence.receipt && <small>{tr(evidence.receipt)}{evidence.error && ' · ' + tr('run.contextFailedRead')}</small>}
          {item?.detail && <small>{item.detail}</small>}
          {showEstimate && <small>{tr('run.expected')} {estimated ? promptContextLabels[estimated.status] : tr('run.missingFromPreview')}
            {estimated?.detail && estimated.detail !== item?.detail && `（${estimated.detail}）`}</small>}
        </td>
      </tr>
    })}</tbody>
  </table></div>
}

export function PromptContext({ runId, stage, preview, submitted, access }: {
  access?: MaterialAccess[]; runId: string; stage: number; preview?: PromptContextManifest; submitted?: PromptContextManifest
}) {
  const [filter, setFilter] = useState<ContextFilter>('all')
  const mode = submitted?.mode ?? preview?.mode
  if (!mode) return null
  const before = new Map(preview?.items.map(item => [item.id, item]))
  const after = new Map(submitted?.items.map(item => [item.id, item]))
  const reads = Map.groupBy(access ?? [], row => row.id)
  const all = [...new Set([...before.keys(), ...after.keys()])].map(id => ({
    id, estimated: before.get(id), actual: after.get(id),
    evidence: contextEvidence(after.get(id), access ? reads.get(id) ?? [] : undefined),
  }))
  const rows = all.filter(row => row.evidence.flags[filter])
  const compare = !!preview && !!submitted
  const differences = compare ? all.filter(({ estimated, actual }) => estimated?.status !== actual?.status) : []
  const changed = differences.filter(row => row.evidence.flags[filter])
  const matching = changed.length ? rows.filter(({ estimated, actual }) => estimated?.status === actual?.status) : rows
  const modeChanged = compare && preview.mode !== submitted.mode
  const title = submitted ? tr('run.submittedContext') : tr('run.expectedContext')
  return <details className={`event-item${submitted ? ' event-item--record' : ''}`} open={differences.length > 0 || modeChanged || undefined}>
    <summary><span>{title}{differences.length > 0 && tr('run.differenceCount', { count: differences.length })}</span><FoldChevron /></summary>
    <div className="scope-body">
      <p><strong>{submitted ? tr('run.thisTurn') : tr('run.expectedDetail')}{modeLabels[mode]}。</strong></p>
      {modeChanged && <p className="caption">{tr('run.originalPreview')}{modeLabels[preview.mode]}。</p>}
      {mode === 'custom' && <p className="caption">{tr('run.customPromptContext')}</p>}
      <p className="caption">{submitted
        ? tr('run.showsWhatWasSentAtThe')
        : tr('run.runtimeContextHint')}</p>
      {submitted && all.length > 0 && <>
        <Select className="context-fact-filter" aria-label={tr('run.contextFilter')} value={filter}
          onChange={event => setFilter(event.target.value as ContextFilter)}>
          {(Object.keys(contextFilters) as ContextFilter[]).map(key => <option key={key} value={key}>
            {tr(contextFilters[key])} ({all.filter(row => row.evidence.flags[key]).length})
          </option>)}
        </Select>
        <p className="caption">{tr('run.contextEvidenceHint')}</p>
      </>}
      {changed.length > 0 && <ContextTable rows={changed} runId={runId} stage={stage} submitted showEstimate />}
      {matching.length > 0 && (changed.length > 0
        ? <details className="event-item event-item--record prompt-context-matching"><summary>{tr('run.asExpected')}{matching.length} {tr('run.matchCountEnd')}<FoldChevron /></summary>
          <ContextTable rows={matching} runId={runId} stage={stage} submitted /></details>
        : <>
          {compare && !differences.length && <p className="caption">{tr('run.resourcesWereHandledAsExpected')}</p>}
          <ContextTable rows={matching} runId={runId} stage={stage} submitted={!!submitted} />
        </>)}
      {rows.length === 0 && <p className="caption">{tr(all.length ? 'run.contextEmpty' : 'run.noResourcesListedForThisStage')}</p>}
    </div>
  </details>
}
