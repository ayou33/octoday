import { tr } from '../i18n/index.ts'
import { executionStatusLabels } from '../i18n/labels.ts'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Play } from 'lucide-react'
import { terminalStatuses } from '../../shared/contracts.ts'
import type { ParallelCheck, Run, RunSummary } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Dialog, ErrorLine, message } from '../components/ui.tsx'

export function ExecutionBadge({ run }: { run: Pick<Run, 'readOnly' | 'strongIsolation' | 'forcedParallel'> }) {
  const isolation = run.strongIsolation ? <span className="chip warn">{tr('tasks.strongIsolation')}</span> : null
  if (run.readOnly) return <>{isolation}<span className="chip read-only-task">{tr('tasks.readOnly')}</span></>
  if (isolation) return isolation
  return run.forcedParallel ? <span className="chip warn">{tr('tasks.manualParallelRun')}</span> : null
}

export function RunNow({ run, disabled, onStart, onError }: {
  run: Pick<RunSummary, 'id' | 'title'>; disabled: boolean; onStart: (updated: Run) => void; onError: (error: string) => void
}) {
  const [check, setCheck] = useState<ParallelCheck>()
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState(false)
  const close = () => { if (!busy) setCheck(undefined) }

  async function start(confirmation?: string) {
    setBusy(true)
    onError('')
    try {
      const result = await request<ParallelCheck & { run?: Run }>(`/runs/${encodeURIComponent(run.id)}/run-now`, 'POST', { confirmation })
      if (result.run) {
        setCheck(undefined)
        onStart(result.run)
      } else {
        setChanged(!!confirmation)
        setCheck(result)
      }
    } catch (error) {
      setCheck(undefined)
      onError(message(error))
    } finally { setBusy(false) }
  }

  return <>
    <button type="button" className="button compact primary" disabled={busy || disabled}
      onClick={() => void start()}><Play size={14} />{tr('tasks.runNow')}</button>
    {check && createPortal(<Dialog title={tr('tasks.runInParallel')} onClose={close}>
      <div className="dialog-body parallel-confirmation">
        <ErrorLine text={changed ? tr('tasks.conflictsChanged') : ''} />
        <p>「{run.title}{tr('tasks.overlappingDirectories')}</p>
        <ul>{check.conflicts.map(item => <li key={item.id}>{item.title} · {terminalStatuses.has(item.status)
          ? tr('tasks.finishing') : executionStatusLabels[item.status]}</li>)}</ul>
        <p>{tr('tasks.parallelWarning')}</p>
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" disabled={busy} onClick={close}>{tr('common.cancel')}</button>
        <button type="button" className="button primary" disabled={busy || disabled}
          onClick={() => void start(check.confirmation)}>{tr('tasks.runInParallelAnyway')}</button>
      </div>
    </Dialog>, document.body)}
  </>
}
