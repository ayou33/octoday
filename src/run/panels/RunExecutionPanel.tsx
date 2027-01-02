import { Select } from '../../components/Select.tsx'
import { tr } from '../../i18n/index.ts'
import { executionStatusLabels, approvalLabels } from '../../i18n/labels.ts'
import { resultBlocker } from '../../../shared/result-blocker.ts'
import type { ReactNode } from 'react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { Attempt, Catalog, Run, RunStatus } from '../../../shared/contracts.ts'
import { isApiExecutor } from '../../../shared/contracts.ts'
import { proposalApproval } from '../../../shared/proposal.ts'

import { ApiLogo, EngineLogo } from '../../components/BrandLogo.tsx'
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

function ExecMetaTip({ label, lines, logo }: { label: string; lines?: string[]; logo?: ReactNode }) {
  const tipId = useId()
  const content = logo ? <>{logo}<span className="u-visually-hidden">{label}</span></> : label
  if (!lines?.length) return <span className="run-exec-chip" title={logo ? label : undefined}>{content}</span>
  return <span className="run-exec-tip">
    <span className="run-exec-chip" tabIndex={0} aria-describedby={tipId}>{content}</span>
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

function ExecutionTabs({ tabs, activeTab, diagnostics, onSelectTab }: {
  tabs: readonly (readonly [RunTab, string])[]; activeTab: RunTab; diagnostics: boolean; onSelectTab: (key: RunTab) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState({ left: false, right: false })
  const labels = tabs.map(([key, label]) => `${key}:${label}`).join('|')

  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    const update = () => {
      const left = element.scrollLeft > 1
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1
      setFade(previous => previous.left === left && previous.right === right ? previous : { left, right })
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(element)
    for (const tab of element.querySelectorAll('[role="tab"]')) observer?.observe(tab)
    return () => {
      element.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [labels])

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTab, diagnostics, labels])

  return <div ref={list} role="tablist" aria-label={tr('run.taskExecutionDetails')}
    className={`tabs${fade.left ? ' can-scroll-left' : ''}${fade.right ? ' can-scroll-right' : ''}`}>
    {tabs.map(([key, label]) => {
      const selected = key === activeTab || key === 'tools' && diagnostics
      return <button role="tab" aria-selected={selected} key={key} className={selected ? 'active' : ''}
        onClick={() => onSelectTab(key)}>{label}</button>
    })}
  </div>
}

export function RunExecutionPanel({
  executionState, stageHeading, stage, current, status, pending, hasProposal, sessionWait, busy, onResetWait,
  executorLabel, modelTipLines, taskTypeLabel, taskTypeTip, metaParts, summarySlot,
  timeTooltip, alert, canChangeApproval, run, liveStage, contextStage,
  desktopAttempt, catalog, selectedTurnId, canExtractExperience, stageIndex, attempt, onSelectAttempt, followOutput,
  anchorFinalReply, focusTurn, activeTab, narrowedTurn, attemptKey, wholeAttempt, onToggleWholeAttempt, visibleTabs, diagnostics,
  onSelectTab, onApproval, children,
}: {
  executionState: RunStatus; stageHeading: string; stage: Run['stages'][number]; current?: Attempt; status: RunStatus
  pending?: Run['pending'][number]; hasProposal: boolean; sessionWait: Run['sessionWait'] | null; busy: boolean
  onResetWait: () => void; executorLabel?: string; modelTipLines?: string[]; taskTypeLabel?: string; taskTypeTip?: string
  summarySlot: ReactNode; metaParts: string[]; timeTooltip: string; alert?: ReturnType<typeof runAlert>
  canChangeApproval: boolean; run: Run; liveStage?: Run['stages'][number]
  contextStage: number; desktopAttempt?: Attempt
  catalog: Catalog; selectedTurnId?: string; canExtractExperience: boolean; stageIndex: number; attempt: number
  onSelectAttempt: (value: number | null) => void; followOutput: boolean; anchorFinalReply?: boolean; focusTurn?: string; activeTab: RunTab
  narrowedTurn?: number; attemptKey: string; wholeAttempt: string; onToggleWholeAttempt: () => void
  visibleTabs: readonly (readonly [RunTab, string])[]; diagnostics: boolean; onSelectTab: (key: RunTab) => void
  onApproval: (mode: string | undefined) => void; children: ReactNode
}) {
  const blocked = resultBlocker(status, run.attempts[run.stageIndex]?.at(-1)?.output)
  const executorLogo = stage.engine && (isApiExecutor(stage.engine)
    ? <ApiLogo provider={stage.engine.provider} size={14} />
    : <EngineLogo provider={stage.engine.provider} size={14} />)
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
      {executorLabel && <ExecMetaTip label={executorLabel} logo={executorLogo}
        lines={executorLogo ? [`${tr('tasks.executor')} · ${executorLabel}`, ...(modelTipLines ?? [])] : modelTipLines} />}
      {taskTypeLabel && <ExecMetaTip label={taskTypeLabel} lines={taskTypeTip ? [taskTypeTip] : undefined} />}
      {metaParts.length > 0 && <span className="run-exec-meta" title={`${metaParts.join(' · ')}\n${timeTooltip}`}>{metaParts.join(' · ')}</span>}
      {summarySlot}
      <RunAlertBanner alert={alert} />
    </div><div className="action-row">
      {canChangeApproval && <label className="run-approval-mode"><span>{tr('tasks.approvalMode')}</span>
        <Select disabled={busy} value={run.approvalMode ?? ''} title={tr('run.currentMode', { mode: approvalLabels[run.approvalMode ?? liveStage?.engine?.approvalMode ?? 'manual'] })}
          onChange={event => onApproval(event.target.value || undefined)}><ApprovalOptions inherit /></Select>
      </label>}
      <RunMoreActions>
        <DesktopHandoff key={contextStage} run={run} stageIndex={contextStage} attempt={desktopAttempt} />
        <HandoffExportButton runId={run.id} />
        {canExtractExperience && <ExtractExperience key={run.id} run={run} catalog={catalog} focusTurn={selectedTurnId} />}
      </RunMoreActions>
      {(run.attempts[stageIndex].length > 1 || (!attempt && run.attempts[stageIndex].length > 0)) && <Select aria-label={tr('run.attempts')} value={attempt} onChange={event => onSelectAttempt(Number(event.target.value) || null)}>
        {status === 'queued' && stageIndex === run.stageIndex && <option value={0}>{tr('run.queuing')}</option>}
        {run.attempts[stageIndex].map(attempt => <option value={attempt.number} key={attempt.number}>{tr('run.turnPrefix')} {attempt.number} {tr('experiences.times')}</option>)}
      </Select>}
    </div></div>
    <OutputReader viewKey={`${stageIndex}:${attempt}:${activeTab}:${focusTurn ?? ''}`} followInitially={followOutput && !focusTurn && (activeTab === 'timeline' || activeTab === 'tools')}
      initialAnchor={anchorFinalReply ? '[data-final-reply]' : undefined}
      attemptScope={narrowedTurn && (activeTab === 'timeline' || activeTab === 'tools' || activeTab === 'native') ? {
        expanded: wholeAttempt === attemptKey,
        onToggle: onToggleWholeAttempt,
      } : undefined}
      toolbar={navigation => <div className="run-toolbar">
        <ExecutionTabs tabs={visibleTabs} activeTab={activeTab} diagnostics={diagnostics} onSelectTab={onSelectTab} />
        {navigation}
      </div>}>
      {children}
    </OutputReader>
  </section>
}
