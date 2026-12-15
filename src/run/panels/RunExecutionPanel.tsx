import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { Play, RotateCcw } from 'lucide-react'
import type { Attempt, Catalog, Run, RunStatus } from '../../../shared/contracts.ts'
import { executionStatusLabels, isApiExecutor } from '../../../shared/contracts.ts'
import { proposalApproval } from '../../../shared/proposal.ts'
import { approvalLabels } from '../../../shared/engines.ts'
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

function SessionIdCopy({ id, api }: { id: string; api: boolean }) {
  const [manualCopy, setManualCopy] = useState(false)
  const label = api ? '运行会话 ID' : 'Agent 会话 ID'
  const shortId = `#${id.slice(-8)}`

  return <>
    <CopyButton className="run-session-id" text={id} title={id} label={`复制${label} ${shortId}`} iconSize={12} iconAfter
      onError={() => setManualCopy(true)}><span className="mono">{shortId}</span></CopyButton>
    {manualCopy && <Dialog title={label} note="选择完整 ID 后复制。" onClose={() => setManualCopy(false)}>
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
  const countdown = `${String(seconds).padStart(2, '0')}s后超时`
  return <button className="button run-session-wait" type="button" disabled={disabled || seconds === 0} onClick={reset}
    aria-label={`${countdown}，重置等待`} title="重置等待">
    {countdown}<RotateCcw size={12} aria-hidden="true" />
  </button>
}

export function RunExecutionPanel({
  executionState, stageHeading, stage, current, status, pending, hasProposal, sessionWait, busy, onResetWait, metaParts,
  timeTooltip, alert, canChangeApproval, run, liveStage, latestResult, savedOutput, decision, onReviewResult, contextStage,
  desktopAttempt, catalog, selectedTurnId, canExtractExperience, stageIndex, attempt, onSelectAttempt, followOutput,
  focusTurn, activeTab, narrowedTurn, attemptKey, wholeAttempt, onToggleWholeAttempt, visibleTabs, diagnostics,
  onSelectTab, onApproval, children,
}: {
  executionState: RunStatus; stageHeading: string; stage: Run['stages'][number]; current?: Attempt; status: RunStatus
  pending?: Run['pending'][number]; hasProposal: boolean; sessionWait: Run['sessionWait'] | null; busy: boolean
  onResetWait: () => void; metaParts: string[]; timeTooltip: string; alert?: ReturnType<typeof runAlert>
  canChangeApproval: boolean; run: Run; liveStage?: Run['stages'][number]; latestResult: boolean; savedOutput?: string
  decision?: 'accepted' | 'rejected'; onReviewResult: () => void; contextStage: number; desktopAttempt?: Attempt
  catalog: Catalog; selectedTurnId?: string; canExtractExperience: boolean; stageIndex: number; attempt: number
  onSelectAttempt: (value: number | null) => void; followOutput: boolean; focusTurn?: string; activeTab: RunTab
  narrowedTurn?: number; attemptKey: string; wholeAttempt: string; onToggleWholeAttempt: () => void
  visibleTabs: readonly (readonly [RunTab, string])[]; diagnostics: boolean; onSelectTab: (key: RunTab) => void
  onApproval: (mode: string | undefined) => void; children: ReactNode
}) {
  return <section className="panel event-panel" data-execution-state={executionState}>
    <div className="panel-header"><div className="run-exec-summary">
      <div className="run-exec-title">
        <h2>{stageHeading}</h2>
        {stage.engine && current?.sessionId && <SessionIdCopy key={current.sessionId} id={current.sessionId} api={isApiExecutor(stage.engine)} />}
      </div>
      <div className="run-exec-status">
        <Status status={status} label={pending && proposalApproval(pending) ? '方案待确认' : hasProposal ? '已生成方案' : executionStatusLabels[status]} announce />
        {sessionWait && <SessionWaitControl deadlineAt={sessionWait.deadlineAt} disabled={busy} reset={onResetWait} />}
      </div>
      {metaParts.length > 0 && <span className="run-exec-meta" title={`${metaParts.join(' · ')}\n${timeTooltip}`}>{metaParts.join(' · ')}</span>}
      <RunAlertBanner alert={alert} />
    </div><div className="action-row">
      {canChangeApproval && <label className="run-approval-mode"><span>授权模式</span>
        <select disabled={busy} value={run.approvalMode ?? ''} title={`当前模式：${approvalLabels[run.approvalMode ?? liveStage?.engine?.approvalMode ?? 'manual']}`}
          onChange={event => onApproval(event.target.value || undefined)}><ApprovalOptions inherit /></select>
      </label>}
      <RunMoreActions>
        {latestResult && savedOutput && !hasProposal && !decision && <button type="button" className="button" disabled={busy}
          onClick={onReviewResult}><Play size={15} />按最后回复实施</button>}
        <DesktopHandoff key={contextStage} run={run} stageIndex={contextStage} attempt={desktopAttempt} />
        <HandoffExportButton runId={run.id} />
        {canExtractExperience && <ExtractExperience key={run.id} run={run} catalog={catalog} focusTurn={selectedTurnId} />}
      </RunMoreActions>
      {(run.attempts[stageIndex].length > 1 || (!attempt && run.attempts[stageIndex].length > 0)) && <select aria-label="尝试记录" value={attempt} onChange={event => onSelectAttempt(Number(event.target.value) || null)}>
        {status === 'queued' && stageIndex === run.stageIndex && <option value={0}>正在排队</option>}
        {run.attempts[stageIndex].map(attempt => <option value={attempt.number} key={attempt.number}>第 {attempt.number} 次</option>)}
      </select>}
    </div></div>
    <OutputReader viewKey={`${stageIndex}:${attempt}:${activeTab}:${focusTurn ?? ''}`} followInitially={followOutput && !focusTurn && (activeTab === 'timeline' || activeTab === 'tools')}
      attemptScope={narrowedTurn && (activeTab === 'timeline' || activeTab === 'tools' || activeTab === 'native') ? {
        expanded: wholeAttempt === attemptKey,
        onToggle: onToggleWholeAttempt,
      } : undefined}
      toolbar={navigation => <><div className="run-toolbar">
        <div className="tabs" role="tablist" aria-label="任务执行详情">{visibleTabs.map(([key, label]) =>
          <button role="tab" aria-selected={key === activeTab || key === 'tools' && diagnostics} key={key}
            className={key === activeTab || key === 'tools' && diagnostics ? 'active' : ''}
            onClick={() => { if (key !== 'tools' || !diagnostics) onSelectTab(key) }}>{label}</button>)}</div>
        {navigation}
      </div>
        {diagnostics && <div className="action-row run-diagnostic-views" role="group" aria-label="执行诊断视图">
          <button type="button" className="button compact" aria-pressed={activeTab === 'tools'} onClick={() => onSelectTab('tools')}>工具记录</button>
          <button type="button" className="button compact" aria-pressed={activeTab === 'native'} onClick={() => onSelectTab('native')}>原始事件</button>
        </div>}
      </>}>
      {children}
    </OutputReader>
  </section>
}
