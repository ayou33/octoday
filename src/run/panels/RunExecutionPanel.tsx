import { tr } from '../../i18n/index.ts'
import { executionStatusLabels, approvalLabels } from '../../i18n/labels.ts'
import { resultBlocker } from '../../../shared/result-blocker.ts'
import type { ReactNode } from 'react'
import { useEffect, useId, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { Attempt, Catalog, Run, RunStatus } from '../../../shared/contracts.ts'
import { isApiExecutor } from '../../../shared/contracts.ts'
import { proposalApproval } from '../../../shared/proposal.ts'

import { ApprovalOptions, Dialog, Field, Status } from '../../components/ui.tsx'
import { CopyButton } from '../../components/CopyButton.tsx'
import { OutputReader } from '../OutputReader.tsx'
import { RunAlertBanner } from '../RunAlert.tsx'
import type { runAlert } from '../run-alert.ts'
import { RunMoreActions } from '../RunMoreActions.tsx'
import { DesktopHandoff } from '../DesktopHandoff.tsx'
import { HandoffExportButton } from '../HandoffExport.tsx'
import { ExtractExperience } from '../RunExperiences.tsx'
import type { RunTab } from '../useRunActions.ts'

function ExecMetaTip({ label, lines }: { label: string; lines?: string[] }) {
  const tipId = useId()
  if (!lines?.length) return <span className="run-exec-chip">{label}</span>
  return <span className="run-exec-tip">
    <span className="run-exec-chip" tabIndex={0} aria-describedby={tipId}>{label}</span>
    <span id={tipId} className="run-exec-tooltip" role="tooltip">
      {lines.map(line => <small key={line}>{line}</small>)}
    </span>
  </span>
}

function SessionIdCopy({ id, api }: { id: string; api: boolean }) {
  const [manualCopy, setManualCopy] = useState(false)
  const label = api ? tr('run.runSessionId') : tr('run.agentSessionId')
  const shortId = `#${id.slice(-8)}`

  return <>
    <CopyButton className="run-session-id" text={id} title={id} label={tr('run.copyId', { label: label, id: shortId })} iconSize={12} iconAfter
      onError={() => setManualCopy(true)}><span className="mono">{shortId}</span></CopyButton>
    {manualCopy && <Dialog title={label} note={tr('run.selectTheEntireIdToCopy')} onClose={() => setManualCopy(false)}>
      <div className="dialog-body"><Field label={label}>
        <input autoFocus className="mono" readOnly value={id} onFocus={event => event.currentTarget.select()} />
      </Field></div>
    </Dialog>}
  </>
}

function SessionWaitControl({ deadlineAt, disabled, reset }: { deadlineAt: number; disabled: boolean; reset: () => void }) {
  const [, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000))
  const countdown = tr('run.timeoutSeconds', { seconds: String(seconds).padStart(2, '0') })
  return <button className="button run-session-wait" type="button" disabled={disabled || seconds === 0} onClick={reset}
    aria-label={tr('run.resetWait', { time: countdown })} title={tr('run.resetTimeout')}>
    {countdown}<RotateCcw size={12} aria-hidden="true" />
  </button>
}

export function RunExecutionPanel({
  executionState, stageHeading, stage, current, status, pending, hasProposal, sessionWait, busy, onResetWait,
  executorLabel, modelTipLines, taskTypeLabel, taskTypeTip, metaParts,
  timeTooltip, alert, canChangeApproval, run, liveStage, contextStage,
  desktopAttempt, catalog, selectedTurnId, canExtractExperience, stageIndex, attempt, onSelectAttempt, followOutput,
  focusTurn, activeTab, narrowedTurn, attemptKey, wholeAttempt, onToggleWholeAttempt, visibleTabs, diagnostics,
  onSelectTab, onApproval, children,
}: {
  executionState: RunStatus; stageHeading: string; stage: Run['stages'][number]; current?: Attempt; status: RunStatus
  pending?: Run['pending'][number]; hasProposal: boolean; sessionWait: Run['sessionWait'] | null; busy: boolean
  onResetWait: () => void; executorLabel?: string; modelTipLines?: string[]; taskTypeLabel?: string; taskTypeTip?: string
  metaParts: string[]; timeTooltip: string; alert?: ReturnType<typeof runAlert>
  canChangeApproval: boolean; run: Run; liveStage?: Run['stages'][number]
  contextStage: number; desktopAttempt?: Attempt
  catalog: Catalog; selectedTurnId?: string; canExtractExperience: boolean; stageIndex: number; attempt: number
  onSelectAttempt: (value: number | null) => void; followOutput: boolean; focusTurn?: string; activeTab: RunTab
  narrowedTurn?: number; attemptKey: string; wholeAttempt: string; onToggleWholeAttempt: () => void
  visibleTabs: readonly (readonly [RunTab, string])[]; diagnostics: boolean; onSelectTab: (key: RunTab) => void
  onApproval: (mode: string | undefined) => void; children: ReactNode
}) {
  const blocked = resultBlocker(status, run.attempts[run.stageIndex]?.at(-1)?.output)
  return <section className="panel event-panel" data-execution-state={executionState}>
    <div className="panel-header"><div className="run-exec-summary">
      <div className="run-exec-title">
        <h2>{stageHeading}</h2>
        {stage.engine && current?.sessionId && <SessionIdCopy key={current.sessionId} id={current.sessionId} api={isApiExecutor(stage.engine)} />}
      </div>
      <div className="run-exec-status">
        <Status status={status} blocker={blocked} label={pending && proposalApproval(pending) ? tr('run.proposalPending') : hasProposal ? tr('tasks.proposalReady') : executionStatusLabels[status]} announce />
        {sessionWait && <SessionWaitControl deadlineAt={sessionWait.deadlineAt} disabled={busy} reset={onResetWait} />}
      </div>
      {executorLabel && <ExecMetaTip label={executorLabel} lines={modelTipLines} />}
      {taskTypeLabel && <ExecMetaTip label={taskTypeLabel} lines={taskTypeTip ? [taskTypeTip] : undefined} />}
      {metaParts.length > 0 && <span className="run-exec-meta" title={`${metaParts.join(' · ')}\n${timeTooltip}`}>{metaParts.join(' · ')}</span>}
      <RunAlertBanner alert={alert} />
    </div><div className="action-row">
      {canChangeApproval && <label className="run-approval-mode"><span>{tr('tasks.approvalMode')}</span>
        <select disabled={busy} value={run.approvalMode ?? ''} title={tr('run.currentMode', { mode: approvalLabels[run.approvalMode ?? liveStage?.engine?.approvalMode ?? 'manual'] })}
          onChange={event => onApproval(event.target.value || undefined)}><ApprovalOptions inherit /></select>
      </label>}
      <RunMoreActions>
        <DesktopHandoff key={contextStage} run={run} stageIndex={contextStage} attempt={desktopAttempt} />
        <HandoffExportButton runId={run.id} />
        {canExtractExperience && <ExtractExperience key={run.id} run={run} catalog={catalog} focusTurn={selectedTurnId} />}
      </RunMoreActions>
      {(run.attempts[stageIndex].length > 1 || (!attempt && run.attempts[stageIndex].length > 0)) && <select aria-label={tr('run.attempts')} value={attempt} onChange={event => onSelectAttempt(Number(event.target.value) || null)}>
        {status === 'queued' && stageIndex === run.stageIndex && <option value={0}>{tr('run.queuing')}</option>}
        {run.attempts[stageIndex].map(attempt => <option value={attempt.number} key={attempt.number}>{tr('run.turnPrefix')} {attempt.number} {tr('experiences.times')}</option>)}
      </select>}
    </div></div>
    <OutputReader viewKey={`${stageIndex}:${attempt}:${activeTab}:${focusTurn ?? ''}`} followInitially={followOutput && !focusTurn && (activeTab === 'timeline' || activeTab === 'tools')}
      attemptScope={narrowedTurn && (activeTab === 'timeline' || activeTab === 'tools' || activeTab === 'native') ? {
        expanded: wholeAttempt === attemptKey,
        onToggle: onToggleWholeAttempt,
      } : undefined}
      toolbar={navigation => <><div className="run-toolbar">
        <div className="tabs" role="tablist" aria-label={tr('run.taskExecutionDetails')}>{visibleTabs.map(([key, label]) =>
          <button role="tab" aria-selected={key === activeTab || key === 'tools' && diagnostics} key={key}
            className={key === activeTab || key === 'tools' && diagnostics ? 'active' : ''}
            onClick={() => { if (key !== 'tools' || !diagnostics) onSelectTab(key) }}>{label}</button>)}</div>
        {navigation}
      </div>
        {diagnostics && <div className="action-row run-diagnostic-views" role="group" aria-label={tr('run.diagnostics')}>
          <button type="button" className="button compact" aria-pressed={activeTab === 'tools'} onClick={() => onSelectTab('tools')}>{tr('run.tools')}</button>
          <button type="button" className="button compact" aria-pressed={activeTab === 'native'} onClick={() => onSelectTab('native')}>{tr('run.rawEvents')}</button>
        </div>}
      </>}>
      {children}
    </OutputReader>
  </section>
}
