import { useContext, useEffect, useRef, useState } from 'react'
import { ReviewContext } from './ReviewNotice.tsx'
import type { ExecutionObservation } from '../../shared/execution-efficiency.ts'
import { request } from '../api.ts'
import { ConfirmDialog, Dialog } from '../components/ui.tsx'
import { tr, currentLocale } from '../i18n/index.ts'

export type ObservationTarget = { id: string; stage: number; attempt: number; turn: number; tools: () => void
  manual: boolean; close: () => void; title: string; stop: (reviewId: string) => Promise<void> }

export function ObservationDialog({ target, onDraft, nextOnly }: {
  target: ObservationTarget; onDraft?: (text: string) => void; nextOnly: boolean
}) {
  const { id, stage, attempt, turn } = target
  const path = '/runs/' + id + '/execution-observation'
  const [data, setData] = useState<ExecutionObservation | null>()
  const notice = useContext(ReviewContext)
  const [selected, setSelected] = useState<string>()
  useEffect(() => {
    if (notice.selected && notice.selected === notice.current) {
      setSelected(notice.selected)
      notice.clear?.()
    }
  }, [notice.selected, notice.current, notice.clear])
  const open = target.manual || (!!selected && selected === notice.current)
  function close() {
    setSelected(undefined)
    target.close()
  }
  const [stopping, setStopping] = useState<string>()
  const [saving, setSaving] = useState(false)
  const version = useRef(0)
  useEffect(() => {
    if (!open || saving) return
    setData(undefined)
    const controller = new AbortController()
    async function refresh() {
      if (document.hidden) return
      const token = ++version.current
      try {
        const value = await request<ExecutionObservation | null>(path, 'GET', undefined, controller.signal, 8000)
        if (token === version.current) setData(value?.turn === turn && value.stage === stage && value.attempt === attempt ? value : null)
      } catch {
        if (token === version.current) setData(null)
      }
    }
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      version.current++
      controller.abort()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [path, turn, stage, attempt, saving, open, notice.current])

  const fmt = (value: number) => value.toLocaleString(currentLocale().locale)
  const review = data?.review
  async function toggle(dismiss = false) {
    if (!data || saving) return
    version.current++
    setSaving(true)
    try {
      const value = await request<ExecutionObservation | null>(path, 'PUT', dismiss
        ? { turn, dismiss: data.reviewId } : { turn, enabled: !data.enabled })
      setData(value?.turn === turn ? value : null)
      if (dismiss) close()
      notice.refresh()
    } catch { setData(null) }
    finally { setSaving(false) }
  }
  return <>
    {stopping && <ConfirmDialog title={tr('run.confirmStop', { name: target.title })} confirmLabel={tr('run.stop')}
      description={nextOnly ? tr('run.stopResumeHint') : undefined} onClose={() => setStopping(undefined)}
      onConfirm={() => { setStopping(undefined); void target.stop(stopping).then(() => notice.refresh()) }} />}
    {open && <Dialog title={tr('run.observationTitle')} onClose={close}>
      <div className="dialog-body stack">
        {!data ? <p role="status">{data === undefined ? tr('run.loadingExecutionRecords') : tr('run.observationUnavailable')}</p>
          : data.enabled ? <>
            <p>{tr('run.observationCounts', { total: fmt(data.operations), reads: fmt(data.reads),
              edits: fmt(data.edits), failures: fmt(data.failures) })}</p>
            <p className="caption">{tr('run.observationWindow')}</p>
            {data.limited && <p className="caption">{tr('run.observationGap')}</p>}
            {review && <>
              <p>{review === 'reads' ? tr('run.observationReads') : review === 'failures'
                ? tr('run.observationFailures') : tr('run.observationPlan')}</p>
              <strong>{review === 'plan' && data.overlap
                ? tr('run.observationOverlap', { shared: fmt(data.overlap.shared), total: fmt(data.overlap.total) })
                : review === 'reads' ? tr('run.observationReadEvidence', { count: fmt(data.repeated) })
                : tr('run.observationFailEvidence', { count: fmt(data.matchingFailures) })}</strong>
              <p>{tr('run.observationCheck')}</p>
              <p className="caption">{nextOnly ? tr('run.observationNextOnly') : tr('run.observationManual')}</p>
              {!onDraft && <p className="caption">{tr('run.observationDraftBusy')}</p>}
            </>}
          </> : <p>{tr('run.observationPaused')}</p>}
        <div className="action-row">
          <button type="button" className="button" onClick={() => { close(); target.tools() }}>{tr('run.toolsAndLogs')}</button>
          {data && <button type="button" className="button plain" disabled={saving} onClick={() => void toggle()}>
            {data.enabled ? tr('run.observationDisable') : tr('run.observationEnable')}
          </button>}
        </div>
      </div>
      {review && <div className="dialog-footer action-row">
        <button className="button" type="button" disabled={saving} onClick={() => void toggle(true)}>{tr('run.observationIgnore')}</button>
        <button className="button danger" type="button" disabled={saving || !data?.reviewId}
          onClick={() => { close(); setStopping(data!.reviewId) }}>{tr('run.stop')}</button>
        <button className="button primary" type="button" disabled={!onDraft || saving}
          onClick={() => { onDraft?.(tr('run.observationDraft')); close() }}>{nextOnly ? tr('run.observationPrepare') : tr('run.guideNow')}</button>
      </div>}
    </Dialog>}
  </>
}
