import { tr } from '../i18n/index.ts'
import { promptContextLabels } from '../i18n/labels.ts'

import type { PromptContextItem, PromptContextManifest } from '../../shared/prompt-context.ts'
import { DisclosureSummary } from '../components/ui.tsx'
import { ExternalLink } from 'lucide-react'

const modeLabels: Record<PromptContextManifest['mode'], string> = {
  get fresh() { return tr('run.automaticPrompt') }, get resume() { return tr('run.resumeContext') }, get custom() { return tr('run.useEditedPrompt') },
}

type ContextRow = { id: string; estimated?: PromptContextItem; actual?: PromptContextItem }

function ContextTable({ rows, runId, stage, submitted, showEstimate = false }: {
  rows: ContextRow[]; runId: string; stage: number; submitted: boolean; showEstimate?: boolean
}) {
  return <div className="table-scroll"><table className="scope-table prompt-context-table">
    <thead><tr><th scope="col">{tr('run.resource')}</th><th scope="col">{submitted ? tr('run.howItWasSent') : tr('run.expectedHandling')}</th></tr></thead>
    <tbody>{rows.map(({ id, estimated, actual }) => {
      const item = submitted ? actual : estimated
      const label = (actual ?? estimated)?.label ?? ''
      const openLabel = tr('run.openResource', { name: label })
      return <tr key={id}>
        <td><div className="prompt-context-source"><strong>{label}</strong>
          {item?.link && <a className="prompt-context-open" href={`/api/runs/${encodeURIComponent(runId)}/context/${encodeURIComponent(id)}?stage=${stage}`}
            target="_blank" rel="noreferrer" title={openLabel} aria-label={openLabel}><ExternalLink size={13} aria-hidden="true" /></a>}</div></td>
        <td>
          {item ? promptContextLabels[item.status] : tr('run.missingFromThisSubmission')}
          {item?.detail && <small>{item.detail}</small>}
          {showEstimate && <small>{tr('run.expected')} {estimated ? promptContextLabels[estimated.status] : tr('run.missingFromPreview')}
            {estimated?.detail && estimated.detail !== item?.detail && `（${estimated.detail}）`}</small>}
        </td>
      </tr>
    })}</tbody>
  </table></div>
}

export function PromptContext({ runId, stage, preview, submitted }: {
  runId: string; stage: number; preview?: PromptContextManifest; submitted?: PromptContextManifest
}) {
  const mode = submitted?.mode ?? preview?.mode
  if (!mode) return null
  const before = new Map(preview?.items.map(item => [item.id, item]))
  const after = new Map(submitted?.items.map(item => [item.id, item]))
  const rows = [...new Set([...before.keys(), ...after.keys()])].map(id => ({ id, estimated: before.get(id), actual: after.get(id) }))
  const compare = !!preview && !!submitted
  const changed = compare ? rows.filter(({ estimated, actual }) => estimated?.status !== actual?.status) : []
  const matching = changed.length ? rows.filter(({ estimated, actual }) => estimated?.status === actual?.status) : rows
  const modeChanged = compare && preview.mode !== submitted.mode
  const title = submitted ? tr('run.submittedContext') : tr('run.expectedContext')
  return <details className={`event-item${submitted ? ' event-item--record' : ''}`} open={changed.length > 0 || modeChanged || undefined}>
    <DisclosureSummary><span>{title}{changed.length > 0 && tr('run.differenceCount', { count: changed.length })}</span></DisclosureSummary>
    <div className="scope-body">
      <p><strong>{submitted ? tr('run.thisTurn') : tr('run.expectedDetail')}{modeLabels[mode]}。</strong></p>
      {modeChanged && <p className="caption">{tr('run.originalPreview')}{modeLabels[preview.mode]}。</p>}
      {mode === 'custom' && <p className="caption">{tr('run.customPromptContext')}</p>}
      <p className="caption">{submitted
        ? tr('run.showsWhatWasSentAtThe')
        : tr('run.runtimeContextHint')}</p>
      {changed.length > 0 && <ContextTable rows={changed} runId={runId} stage={stage} submitted showEstimate />}
      {matching.length > 0 && (changed.length > 0
        ? <details className="event-item event-item--record prompt-context-matching"><DisclosureSummary>{tr('run.asExpected')}{matching.length} {tr('run.matchCountEnd')}</DisclosureSummary>
          <ContextTable rows={matching} runId={runId} stage={stage} submitted /></details>
        : <>
          {compare && <p className="caption">{tr('run.resourcesWereHandledAsExpected')}</p>}
          <ContextTable rows={matching} runId={runId} stage={stage} submitted={!!submitted} />
        </>)}
      {rows.length === 0 && <p className="caption">{tr('run.noResourcesListedForThisStage')}</p>}
    </div>
  </details>
}
