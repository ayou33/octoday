import { tr } from '../i18n/index.ts'
import { statusLabels } from '../i18n/labels.ts'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, FileDiff, FlaskConical, History } from 'lucide-react'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Run } from '../../shared/contracts.ts'
import { parallelFileWarning } from '../../shared/task-review.ts'
import { interruptedSession } from '../../shared/continuations.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { DisclosureSummary } from '../components/ui.tsx'
import { fileCheckIssue } from './log/run-summary.ts'

export function RunRecovery({ run, onResume, onInspect, busy, focus }: {
  run: Run; onResume?: () => void; onInspect: (stage: number, tab: 'files' | 'test') => void; busy: boolean; focus?: boolean
}) {
  const [manualCopy, setManualCopy] = useState('')
  const region = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!focus) return
    region.current?.scrollIntoView({ block: 'nearest' })
    region.current?.focus({ preventScroll: true })
  }, [focus])
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  const files = attempt?.fileChanges
  const source = interruptedSession(run)
  const drafts = run.recovery?.followups ?? []
  const unconfirmed = run.recovery?.unconfirmed ?? []
  const interrupted = run.status === 'interrupted'
  return <section ref={region} tabIndex={-1} className="run-recovery-card" aria-label={tr('run.recovery')}>
    <header className="run-recovery-header">
      <span className="run-recovery-icon" aria-hidden="true"><History size={15} /></span>
      <div className="run-recovery-heading">
        <h3>{interrupted ? tr('run.recoverTask') : tr('run.messagesFromInterruptedRun')}</h3>
        {interrupted && <p>{[stage?.name, attempt && tr('tasks.attemptNumber', { number: attempt.number }), run.recovery && tr('run.interruptedStatus', { status: statusLabels[run.recovery.status] })].filter(Boolean).join(' · ')}</p>}
      </div>
      {onResume && <button type="button" className="button compact primary run-recovery-resume" disabled={busy}
        onClick={onResume}>{tr('run.continueTask')}<ArrowRight size={14} aria-hidden="true" /></button>}
      {interrupted && <div className="run-recovery-context">
        <p>{source && !isApiExecutor(source.engine) ? tr('run.resumeTheSessionOrStartWith') : tr('run.startANewSessionWithA')}</p>
        <div className="run-recovery-evidence">
          {files && files.coverage !== 'unavailable'
            ? <button type="button" onClick={() => onInspect(run.stageIndex, 'files')}><FileDiff size={14} aria-hidden="true" />{files.total} {tr('run.changedFileCount')}{parallelFileWarning(attempt) && ' ' + tr('run.ownershipUnclear')}</button>
            : <span>{fileCheckIssue(files?.issue) ?? tr('run.changesNotChecked')}</span>}
          {attempt?.test && <button type="button" onClick={() => onInspect(run.stageIndex, 'test')}><FlaskConical size={14} aria-hidden="true" />{tr('run.testExitCode')} {attempt.test.code ?? tr('run.unknown')}</button>}
        </div>
      </div>}
    </header>
    {(!!drafts.length || !!unconfirmed.length) && <div className="run-recovery-messages">
      {!!drafts.length && <details>
        <DisclosureSummary>{drafts.length} {tr('run.unsentMessages')}</DisclosureSummary>
        <div className="run-recovery-message-body">{drafts.map(item => <div key={item.id} className="recovery-draft">
          <p>{item.text}</p>
          <CopyButton text={item.text} className="button compact" label={tr('run.copyFollowUp')} onError={() => setManualCopy(item.id)}>{tr('run.copy')}</CopyButton>
          {manualCopy === item.id && <textarea className="mono" aria-label={tr('run.copyManually')} value={item.text} readOnly autoFocus onFocus={event => event.currentTarget.select()} />}
        </div>)}</div>
      </details>}
      {!!unconfirmed.length && <details>
        <DisclosureSummary>{unconfirmed.length} {tr('run.uncertainMessages')}</DisclosureSummary>
        <div className="run-recovery-message-body">
          <p className="caption">{tr('run.resendHint')}</p>
          {unconfirmed.map(item => <p key={item.id}>{item.text}</p>)}
        </div>
      </details>}
    </div>}
  </section>
}
