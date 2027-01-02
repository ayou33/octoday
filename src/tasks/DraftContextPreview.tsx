import { Select } from '../components/Select.tsx'
import { tr, currentLocale } from '../i18n/index.ts'
import { promptContextLabels } from '../i18n/labels.ts'
import { useRef, useState } from 'react'

import type { DraftPreview } from '../../shared/prompt-context.ts'
import type { Dispatch, Template } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { DisclosureSummary, ErrorLine, FoldChevron, message } from '../components/ui.tsx'

type PreviewState = { key: string; result?: DraftPreview; error?: string; checking?: boolean }

export function DraftContextPreview({ input, template, hasImages, quiet }: { input: Dispatch; template?: Template; hasImages: boolean; quiet?: boolean }) {
  const stages = template ? template.stages.flatMap((stage, index) => stage.kind === 'agent' || stage.analyzeTest
    ? [{ index, name: stage.name }] : []) : [{ index: 0, name: tr('run.taskExecution') }]
  const [selection, setSelection] = useState<number>()
  const [handling, setHandling] = useState('')
  const [state, setState] = useState<PreviewState>()
  const stage = stages.find(item => item.index === selection)?.index ?? stages[0]?.index
  const body = { ...input, stage }
  const key = JSON.stringify(body)
  const latestKey = useRef(key)
  latestKey.current = key
  const current = state?.key === key ? state : undefined
  const result = current?.result
  const busy = !!current?.checking
  async function preview() {
    setHandling('')
    const requestKey = key
    setState(previous => ({ key: requestKey, checking: true, result: previous?.key === requestKey ? previous.result : undefined }))
    try {
      const result = await request<DraftPreview>('/runs/context-preview', 'POST', body, AbortSignal.timeout(25_000))
      if (latestKey.current !== requestKey) return
      setState(previous => previous?.key === requestKey && previous.checking ? { key: requestKey, result } : previous)
    } catch (error) {
      if (latestKey.current !== requestKey) return
      setState(previous => previous?.key === requestKey && previous.checking ? { key: requestKey, result: previous.result, error: message(error) } : previous)
    }
  }
  if (!stages.length) return null
  const grouped = new Map<DraftPreview['items'][number]['status'], number>()
  for (const item of result?.items ?? []) {
    const label = item.status
    grouped.set(label, (grouped.get(label) ?? 0) + 1)
  }
  const missing = result?.items.filter(item => item.status === 'unavailable').length
  return <details className={`optional-fields${quiet ? ' optional-fields--quiet' : ''}`}>
    <DisclosureSummary>{tr('tasks.contextPreview')}</DisclosureSummary>
    <div className="optional-body" aria-busy={busy || undefined}>
      <div className="action-row task-preview-actions">
        {template && <Select aria-label={tr('tasks.previewStage')} value={stage} onChange={event => setSelection(Number(event.target.value))}>
          {stages.map(item => <option key={item.index} value={item.index}>{item.index + 1} · {item.name}</option>)}
        </Select>}
        <button className="button compact" type="button" disabled={busy || (!input.goal && !hasImages)} aria-busy={busy || undefined} onClick={() => void preview()}>
          {busy ? tr('tasks.previewing') : result ? tr('tasks.refreshPreview') : tr('tasks.previewCurrentStage')}
        </button>
      </div>
      <p className="caption">{tr('tasks.enterAGoalToPreviewContext')}</p>
      <ErrorLine text={current?.error ?? ''} />
      {result && <>
        <strong>{result.api ? tr('common.providerApis') : tr('tasks.localAgent')} · {result.executor} · {result.text.length.toLocaleString(currentLocale().locale)} {tr('tasks.charactersApprox')} {Math.ceil(result.text.length / 3).toLocaleString(currentLocale().locale)} tokens</strong>
        {result.focusHint && <p className="caption">{tr('tasks.taskInterpretation')} {result.focusHint}</p>}
        {!!grouped.size && <Select className="context-fact-filter" aria-label={tr('run.contextExpected')} value={handling}
          onChange={event => setHandling(event.target.value)}>
          <option value="">{tr('run.contextAll')} ({result.items.length})</option>
          {[...grouped].map(([status, count]) => <option key={status} value={status}>
            {promptContextLabels[status]} ({count})
          </option>)}
        </Select>}
        {!!missing && <p className="error-line">{missing} {tr('tasks.resourcesCouldNotBeReadCheck')}</p>}
        {result.items.map((item, i) => (!handling || handling === item.status) && <details key={item.id + i} className="event-item">
          <summary>{[item.source, item.label, promptContextLabels[item.status]].filter(Boolean).join(' · ')}<FoldChevron /></summary>
          {item.reason && <p>{item.reason}</p>}
          {item.detail && <p>{item.detail}</p>}
          {!!item.evidence?.length && <><strong>{tr('tasks.sourceIndex')}</strong>{item.evidence.map(line => <p key={line}>{line}</p>)}</>}
          {item.excerpt ? <><p className="caption">{tr('tasks.content')} {item.chars} {tr('experiences.characters')}{(item.chars ?? 0) > item.excerpt.length && tr('tasks.beginningOnly')}</p>
            <pre className="draft-source">{item.excerpt}</pre></> : <p className="caption">{promptContextLabels[item.status]}</p>}
        </details>)}
        <details className="event-item"><summary>{tr('tasks.previewPrompt')}<FoldChevron /></summary>
          <p className="caption">{tr('tasks.previewLimitations')}</p>
          <pre className="draft-source">{result.text}</pre>
        </details>
      </>}
    </div>
  </details>
}
