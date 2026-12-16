import { offeredProposal, proposalBody, proposalId } from '../../shared/proposal.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ArrowRight, CircleCheck, CircleDashed, FlaskConical, Hourglass, Pencil, Play, Plus } from 'lucide-react'
import { canArchiveTask, canEditTask, isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import { continuationLabels, continuationSession, handoffRetrySource, splitHandoff } from '../../shared/continuations.ts'
import { taskTypeLabel } from '../../shared/context.ts'
import type { Catalog, ContextDifference, Conversation, Run, RunRecord } from '../../shared/contracts.ts'
import { taskPlanSnapshot } from '../../shared/plans.ts'
import type { PlanDates, TaskPlanSnapshot } from '../../shared/plans.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { createTaskSchedule, read, removeTaskSchedule, request, updateTaskSchedule } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { pageHash } from '../routes.ts'
import { engineCapabilities } from '../../shared/engines.ts'
import { effectiveInstructionChoices } from '../rich-text/skill-readability.ts'
import { Check, dateTime, Dialog, EditForm, Empty, ErrorLine, formatDuration, message, Status } from '../components/ui.tsx'
import { ScheduleDates } from '../components/ScheduleDates.tsx'
import { InteractionCard } from './InteractionCard.tsx'
import { FileChanges } from './FileChanges.tsx'
import { branchPath, ExecutionRecords } from './Conversation.tsx'
import { GuidanceComposer } from './GuidanceComposer.tsx'
import type { GuidanceMode } from './GuidanceComposer.tsx'
import { RawEvents } from './RawEvents.tsx'
import { RunContext } from './RunContext.tsx'
import type { PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { RunOverview } from './RunOverview.tsx'
import { ChainDeliverySummary, RunReview } from './RunReview.tsx'
import type { ReviewEvidence, ReviewItem, TaskDelivery } from '../../shared/task-review.ts'
import { RunRecovery } from './RunRecovery.tsx'
import { TaskScheduleDialog } from './TaskScheduleDialog.tsx'
import { LaunchCheck, LaunchSettingsLinks } from '../tasks/LaunchCheck.tsx'
import { ToolLogs } from './ToolLogs.tsx'
import { ProposalContent, Transcript } from './Transcript.tsx'
import { useElapsed } from './useElapsed.ts'
import { runAlert } from './run-alert.ts'
import { details, textOf, transcriptMessages } from './log/run-text.ts'
import type { Frame } from './log/run-text.ts'
import { retryableVerification } from '../../shared/task-review.ts'
import { rawLogEvents, stageLogKey, turnLogKey } from './log/run-log.ts'

import { useExecutionLog } from './useRun.ts'
import { useRunActions } from './useRunActions.ts'
import type { RunTab } from './useRunActions.ts'
import { RunHeader } from './panels/RunHeader.tsx'
import { RunExecutionPanel } from './panels/RunExecutionPanel.tsx'

const emptyFrames: Frame[] = []

function RawLog({ chunk }: { chunk: Parameters<typeof rawLogEvents>[0] }) {
  return <RawEvents events={useMemo(() => rawLogEvents(chunk), [chunk])} />
}

export type RunViewProps = {
  id: string; back: (projectId?: string, iterationId?: string) => void; followOutput: boolean
  setArchived: (id: string, archived: boolean) => Promise<RunRecord>
  onNewTask: (run: Run) => void
  onContinue: (run: Run, reviewItem?: ReviewItem, handoffOnly?: boolean) => void
  onEdit: (run: Run) => void
  onScheduleSaved: () => void
  optimizer?: PromptOptimizerSettings
  catalog: Catalog
  focusTurn?: string; executionFocus?: string; focusOverview?: boolean; focusInteraction?: string; focusReview?: boolean; focusRecovery?: boolean
  reviewItemId?: string; evidence?: { stage: number; attempt: number; path?: string }
}
export function RunDetail({ id, back, followOutput, setArchived, onContinue, onNewTask, onEdit, onScheduleSaved, optimizer, catalog, focusTurn, executionFocus, focusOverview, focusInteraction, focusReview, reviewItemId, evidence, focusRecovery, run, turnRevision, connected, accept }: RunViewProps & {
  run: Run; turnRevision?: number; connected: boolean; accept: (record: RunRecord) => void
}) {
  const instructions = useMemo(() => effectiveInstructionChoices(catalog.instructions, catalog.skills, run.project, {
    engine: run.stages[run.stageIndex]?.engine ?? run.stages.find(stage => stage.engine)?.engine,
    apiFiles: run.apiFiles, directory: run.project.directory,
  }), [catalog.instructions, catalog.skills, run.project, run.stages, run.stageIndex, run.apiFiles])
  const [stageOverride, setStageOverride] = useState<number | null>(null)
  const [attemptOverride, setAttemptOverride] = useState<number | null>(null)
  const [evidencePath, setEvidencePath] = useState<string>()
  const [tab, setTab] = useState<RunTab>(null)
  const [defaultTab, setDefaultTab] = useState<'overview' | 'timeline' | 'context'>()
  const [draftDirty, setDraftDirty] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const busy = !!busyAction
  const renaming = busyAction === 'rename'
  const [pendingId, setPendingId] = useState('')
  const guidanceArea = useRef<HTMLDivElement>(null)
  const pendingCard = useRef<HTMLDivElement>(null)
  const stageGate = useRef<HTMLElement>(null)
  const [difference, setDifference] = useState<ContextDifference>()
  const [conversation, setConversation] = useState<Conversation>()
  const [scheduleEditor, setScheduleEditor] = useState<{ id: string; schedule: TaskPlanSnapshot | null }>()
  const [scheduleVersion, setScheduleVersion] = useState(0)
  const [delivery, setDelivery] = useState<TaskDelivery | null>()
  const [conversationLoaded, setConversationLoaded] = useState(false)
  const [wholeAttempt, setWholeAttempt] = useState('')
  const unarchived = true
  const savedRevision = run?.status === 'saved' ? run.revision : undefined
  useEffect(() => {
    if (!unarchived || renaming) return
    let active = true
    void request<Conversation>(`/runs/${id}/conversation?compact=1`)
      .then(result => { if (active) setConversation(result) }).catch(() => {})
      .finally(() => { if (active) setConversationLoaded(true) })
    return () => { active = false }
  }, [id, unarchived, run?.status, run?.title, savedRevision, turnRevision, renaming, scheduleVersion])
  const deliveryRevision = run?.reviewItems?.length ? run.revision : undefined
  const showDelivery = !!run && (tab === 'overview' || !tab && terminalStatuses.has(run.status))
  useEffect(() => {
    if (!showDelivery) return
    return pollVisible(async signal => {
      try {
        const result = await request<TaskDelivery | null>(`/runs/${encodeURIComponent(id)}/delivery`, 'GET', undefined, signal)
        if (!signal.aborted) setDelivery(result)
      } catch { /* A later refresh can recover the summary. */ }
    })
  }, [id, showDelivery, deliveryRevision])
  const branch = conversation?.branches.find(item => item.id === conversation.activeBranchId)
  const turns = conversation && branch ? branchPath(conversation, branch) : undefined
  const selectedTurn = branch?.turns.find(turn => turn.runId === id && turn.id === focusTurn)
  const latestRunTurn = branch?.turns.findLast(turn => turn.runId === id)
  const overviewTurn = selectedTurn ?? latestRunTurn
  const focusStage = selectedTurn?.stage
  const focusAttempt = selectedTurn?.attempt
  const evidenceAttempt = evidence && run?.attempts[evidence.stage]?.some(item => item.number === evidence.attempt) ? evidence.attempt : undefined
  const evidenceStage = evidenceAttempt ? evidence?.stage : undefined
  useEffect(() => {
    setStageOverride(evidenceStage ?? focusStage ?? null)
    setAttemptOverride(evidenceAttempt ?? (focusAttempt || null))
    setEvidencePath(evidence?.path)
  }, [focusStage, focusAttempt, focusTurn, evidenceStage, evidenceAttempt, evidence?.path])
  useEffect(() => {
    if (executionFocus) {
      setTab(executionFocus === 'files' || executionFocus === 'test' || executionFocus === 'tools' || executionFocus === 'native' ? executionFocus : 'timeline')
    } else {
      setTab(focusTurn || focusOverview ? 'overview' : null)
    }
  }, [focusTurn, executionFocus, focusOverview])
  const liveStatus = run?.status
  const statusTab = liveStatus === 'saved' ? 'context' : liveStatus && terminalStatuses.has(liveStatus) ? 'overview' : 'timeline'
  const targetInteraction = run?.pending.find(item => item.id === focusInteraction)?.id
  useEffect(() => {
    const atGate = focusInteraction === '' && liveStatus === 'waiting_stage'
    if (!atGate && !targetInteraction) return
    if (targetInteraction) setPendingId(targetInteraction)
    const frame = requestAnimationFrame(() => {
      const target = atGate ? stageGate.current : pendingCard.current
      target?.scrollIntoView({ block: 'nearest' })
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusInteraction, targetInteraction, liveStatus])
  const previousStatus = useRef<Run['status'] | undefined>(undefined)
  useEffect(() => {
    if (!liveStatus) return
    const previous = previousStatus.current
    previousStatus.current = liveStatus
    if (!previous) {
      setDefaultTab(statusTab)
      return
    }
    if (previous === liveStatus || terminalStatuses.has(liveStatus) || focusTurn || executionFocus || focusOverview) return
    if (previous === 'saved' || terminalStatuses.has(previous)) {
      setStageOverride(null)
      setAttemptOverride(null)
      setDefaultTab('timeline')
      setTab('timeline')
    }
  }, [liveStatus, statusTab, focusTurn, executionFocus, focusOverview])
  const iterationArchived = !!run?.iteration && catalog.iterations.some(item => item.id === run.iteration?.id && item.archivedAt)
  const projectArchived = !!run && catalog.projects.some(item => item.id === run.project.id && item.archivedAt)
  const editable = !!run && !iterationArchived && !projectArchived && canEditTask(run)
  const revision = run?.revision
  useEffect(() => {
    if (!editable) { setDifference(undefined); return }
    return pollVisible(async signal => {
      try {
        const value = await read<ContextDifference>(`/runs/${id}/context-difference`, signal)
        if (!signal.aborted) setDifference(value)
      } catch (error) {
        if (!signal.aborted) setDifference({ changes: [], unavailable: message(error) })
      }
    }, 0, 5000, ['catalog', 'experiences', 'runs'])
  }, [editable, id, revision])
  const stageIndex = stageOverride ?? run?.stageIndex ?? 0
  const attempt = attemptOverride ?? (run?.status === 'queued' && stageIndex === run.stageIndex ? 0 : run?.attempts[stageIndex]?.length ?? 0)
  const currentTurns = branch?.turns.filter(turn => turn.runId === id && turn.stage === stageIndex && turn.attempt === attempt && !turn.legacy) ?? []
  const latestTurn = currentTurns.at(-1)
  const scopedTurn = selectedTurn && currentTurns.includes(selectedTurn) ? selectedTurn : undefined
  const preferredTab = tab ?? defaultTab ?? statusTab
  const preferredScope = preferredTab === 'timeline' || preferredTab === 'context' || preferredTab === 'tools'
    || preferredTab === 'test' || preferredTab === 'native' ? preferredTab : undefined
  const attemptKey = `${stageIndex}:${attempt}`
  const narrowedTurn = scopedTurn?.seq ?? (currentTurns.length > 1 && !executionFocus ? latestTurn?.seq : undefined)
  const selectedTurnSeq = wholeAttempt === attemptKey || preferredScope === 'context' || preferredScope === 'test' ? undefined : narrowedTurn
  const history = useExecutionLog(id, run && conversationLoaded ? preferredScope : undefined, stageIndex, attempt, selectedTurnSeq,
    !!liveStatus && terminalStatuses.has(liveStatus))
  const stageLog = history?.log?.logs.get(stageLogKey(stageIndex, attempt))
  const selectedLog = selectedTurnSeq === undefined ? stageLog : history?.log?.logs.get(turnLogKey(selectedTurnSeq))
  const frames = selectedLog?.frames ?? emptyFrames
  const toolFrames = useMemo(() => frames.filter(frame => frame.kind === 'agent_item' || frame.kind === 'test_output'), [frames])
  const messageFrames = useMemo(() => transcriptMessages(frames), [frames])
  const elapsed = useElapsed(run)

  const status = run.status
  const inheritedArchive = projectArchived ? 'project' : iterationArchived ? 'iteration' : undefined
  const stage = run.stages[stageIndex]
  const current = run.attempts[stageIndex]?.[attempt - 1]
  const apiLimits = current?.apiMetrics?.executionLimits
  const saved = status === 'saved'
  const actionable = !terminalStatuses.has(status) && status !== 'stopping' && !saved
  const sessionWait = actionable ? run.sessionWait : null
  const acceptanceFailed = status === 'succeeded' && retryableVerification(run.attempts[run.stageIndex]?.at(-1), run.stages[run.stageIndex])
  const retry = !iterationArchived && !projectArchived && (['failed', 'stopped', 'interrupted'].includes(status)
    || acceptanceFailed)
  const retryWithHandoff = retry && !!handoffRetrySource(run)
  const retryLabel = run.templateName ? '重试当前阶段' : '重试任务'
  const atBranchTip = !branch || branch.latestRunId === id
  const canContinue = !iterationArchived && !projectArchived && atBranchTip && (status === 'succeeded' || status === 'interrupted')
  const savedOutput = current?.output?.trim()
  function inspect(index: number, selected: 'files' | 'test' | 'timeline', attemptNumber: number | null = null, path?: string) {
    setStageOverride(index)
    setAttemptOverride(attemptNumber)
    setEvidencePath(path)
    setTab(selected)
  }
  function inspectReview(evidence: ReviewEvidence) {
    inspect(evidence.stage, evidence.kind, evidence.attempt, evidence.kind === 'files' ? evidence.path : undefined)
  }
  const visibleTabs = ([['overview', '任务概览'], ['timeline', '执行过程'], ['context', '任务上下文'], ['files', '文件变更'], ['test', '测试结果'], ['tools', '工具与日志']] as const)
    .filter(([key]) => (key !== 'test' || current?.test || stage.kind === 'test' || stage.acceptance === 'test') && (key !== 'files' || current))
  const activeTab = preferredTab === 'native' || visibleTabs.some(([key]) => key === preferredTab) ? preferredTab : 'timeline'
  const diagnostics = activeTab === 'tools' || activeTab === 'native'
  const liveStage = run.stages[run.stageIndex]
  const liveAttempt = status === 'queued' ? undefined : run.attempts[run.stageIndex]?.at(-1)
  const activity = status === 'running' && liveAttempt?.status === 'running' && stageIndex === run.stageIndex
    && attempt === liveAttempt.number && (!focusTurn || (latestTurn && !latestTurn.end && selectedTurnSeq === latestTurn.seq))
    ? (connected && stageLog?.activity) || 'executing' : undefined
  const viewingLiveAttempt = (!focusTurn || scopedTurn?.seq === latestTurn?.seq)
    && stageIndex === run.stageIndex && !!liveAttempt && attempt === liveAttempt.number
  const guidanceTarget = liveAttempt?.sessionId && viewingLiveAttempt ? { stageIndex, attempt } : undefined
  const activeTurn = guidanceTarget && actionable && latestTurn && !latestTurn.end ? latestTurn.seq : undefined
  const nextGuidanceAvailable = !!guidanceTarget && actionable && (status === 'waiting_stage' || activeTurn !== undefined)
  const currentGuidanceUnavailable = !guidanceTarget ? '请切回当前执行轮次后再追加。'
    : !activeTurn ? '当前没有执行中的轮次。'
    : !liveStage.engine || isApiExecutor(liveStage.engine) || !engineCapabilities(liveStage.engine.provider).steer ? '当前执行器不支持追加到本轮，可使用「下一轮处理」。' : undefined
  const continueSource = continuationSession(run)
  const canQuickResume = !!continueSource && !isApiExecutor(continueSource.engine)
  const continueBlocked = projectArchived || iterationArchived ? '请先恢复归档的项目或迭代。'
    : !atBranchTip ? '请先打开本分支最新任务。'
    : undefined
  const executionState = acceptanceFailed ? 'failed' : status
  const pending = run.pending.find(item => item.id === pendingId) ?? run.pending[0]
  const plan = liveAttempt?.proposal
  const reviewReason = plan?.state === 'paused' ? '已优先处理排队消息，请核对方案是否仍适用'
    : plan?.state === 'uncertain' ? '无法确认实施情况，请先核对执行过程和文件变更'
    : plan?.state === 'failed' ? '实施任务未启动，可核对后重试' : undefined
  const eligibleResult = status === 'succeeded' && !run.templateName && offeredProposal(run, liveAttempt)
  const proposal = eligibleResult ? proposalBody(liveAttempt?.output) : undefined
  const hasProposal = !!proposal || (eligibleResult && !!liveAttempt?.proposalTruncated)
  const canImplement = (hasProposal || (!!reviewReason && !!plan?.text)) && status === 'succeeded' && canContinue && viewingLiveAttempt
    && conversationLoaded && branch?.latestRunId === id && !acceptanceFailed
  const needsWrite = !!run.readOnly || (!!liveStage.engine && liveStage.engine.mode !== 'agent')
  const resumeProposal = canQuickResume && !needsWrite
  const needsReply = pending?.type === 'question' || pending?.type === 'form'
  const canExtractExperience = (run.started || run.attempts.some(attempts => attempts.length > 0)) && canArchiveTask(run)
    && catalog.projects.some(project => project.id === run.project.id && !project.archivedAt)
    && (!run.iteration || catalog.iterations.some(iteration => iteration.id === run.iteration?.id && !iteration.archivedAt))
  const canChangeApproval = actionable && !run.readOnly && run.stages.slice(run.stageIndex).some(item => item.engine)
  const historical = stageIndex < run.stageIndex || (attempt > 0 && (status === 'queued' || attempt !== run.attempts[stageIndex]?.length))
  const sentPrompt = textOf(details(stageLog?.firstInput?.data).text)
  const logMessage = history?.failed ? '执行记录连接中断，正在重连…' : '正在加载此范围的执行记录…'
  const handoffStage = stage.engine ? stageIndex : run.stages.findLastIndex((item, index) => item.engine && index < stageIndex)
  const contextStage = handoffStage < 0 ? stageIndex : handoffStage
  const desktopAttempt = contextStage === stageIndex ? current : run.attempts[contextStage]?.at(-1)
  const stageHeading = run.templateName ? stage.name : '任务执行'
  const stageSubtitle = stage.kind === 'test' ? '测试命令' : stage.engine?.name
  const isRunning = !terminalStatuses.has(status) && status !== 'saved'
  const title = run.continuation ? conversation?.title ?? run.title : run.title
  const titleId = run.continuation ? conversation?.id : id
  const canRename = !!titleId && !projectArchived && !iterationArchived
  const taskSchedule = run.iteration ? undefined : run.continuation ? conversation?.taskSchedule : taskPlanSnapshot(run)
  const canManageSchedule = !!titleId && taskSchedule !== undefined
    && catalog.projects.some(project => project.id === run.project.id && !project.archivedAt)
  const editedSchedule = scheduleEditor?.schedule

  const {
    actionError, setActionError, startError, retryOpen, setRetryOpen,
    refreshResources, setRefreshResources, refreshPromptTemplates, setRefreshPromptTemplates,
    titleDraft, setTitleDraft, titleError, setTitleError, preview, setPreview,
    action, saveTitle, retryRun, continueRun, startRun, deleteUnstarted, appendGoalAndStart,
    quickContinue, discuss, implement, reviewProposal,
  } = useRunActions({
    id, run, accept, setArchived, back, onContinue, setConversation, setStageOverride, setAttemptOverride, setTab,
    guidanceArea, busy, setBusyAction, title, titleId, canRename, atBranchTip, status, revision,
    stageIndex, needsWrite, canImplement, resumeProposal, draftDirty,
  })
  const alert = runAlert({ run, attempt: current, actionError })
  const metaParts = [
    stageSubtitle,
    run.goal && taskTypeLabel(run.taskType),
    run.templateName,
    liveStage?.name && liveStage.name !== stageHeading && `当前阶段：${liveStage.name}`,
    liveAttempt && liveAttempt.number > 1 && `第 ${liveAttempt.number} 次尝试`,
    isRunning && elapsed !== undefined && (elapsed > 0 || liveAttempt) ? `已执行 ${formatDuration(elapsed, 'clock')}` : undefined,
    !isRunning && run.durationMs !== undefined ? `耗时 ${formatDuration(run.durationMs, 'clock')}` : undefined,
    dateTime(run.createdAt, 'fixed'),
    alert?.kind === 'info' && alert.label,
  ].filter(Boolean) as string[]
  const timeTooltip = `开始于 ${dateTime(run.createdAt, 'fixed')}${liveAttempt?.endedAt ? ` · 结束于 ${dateTime(liveAttempt.endedAt, 'fixed')}` : ''}`
  async function changeSchedule(change: () => Promise<Run>) {
    try {
      const updated = await change()
      if (updated.id === id) accept(updated)
      else setConversation(current => current?.id === updated.id
        ? { ...current, taskSchedule: taskPlanSnapshot(updated) } : current)
      onScheduleSaved()
    } finally {
      if (run?.continuation) setScheduleVersion(version => version + 1)
    }
  }

  async function saveSchedule(sourceId: string, projectId: string, previous: TaskPlanSnapshot | null, dates: PlanDates) {
    if (!previous) return changeSchedule(() => createTaskSchedule(sourceId, projectId, dates))
    const changes = {
      ...(dates.startDate !== previous.startDate && { startDate: dates.startDate }),
      ...(dates.endDate !== previous.endDate && { endDate: dates.endDate }),
    }
    if (changes.startDate || changes.endDate) await changeSchedule(() => updateTaskSchedule(sourceId, changes, previous))
  }

  function openScheduleEditor() {
    if (titleId && taskSchedule !== undefined) setScheduleEditor({ id: titleId, schedule: taskSchedule })
  }

  const guidanceMode: GuidanceMode = (() => {
    if (projectArchived || iterationArchived) {
      return { kind: 'idle', reason: '恢复项目或迭代后可在此追加消息。' }
    }
    if (saved) {
      return {
        kind: 'start',
        unavailable: busy ? '请等待当前操作完成。' : undefined,
        onSend: appendGoalAndStart,
      }
    }
    if (actionable || status === 'stopping') {
      return {
        kind: 'followup',
        currentUnavailable: status === 'stopping' ? '正在停止任务。' : currentGuidanceUnavailable,
        nextAvailable: status !== 'stopping' && nextGuidanceAvailable,
        waitingForGate: status === 'waiting_stage',
        running: status === 'running',
        queuedFollowups: run.queuedFollowups,
        onRevoke: async (id, onError) => !!await action('revoke-followup', { id }, onError),
        onSend: async (text, delivery, onError) => {
          if (!guidanceTarget) {
            onError('请切回当前执行轮次后再追加')
            return false
          }
          const from = window.location.hash
          const updated = await action('followup', {
            text, delivery, target: { ...guidanceTarget, turn: delivery === 'current' ? activeTurn : undefined },
          }, onError)
          if (!updated) return false
          if (delivery === 'next') {
            setStageOverride(null)
            setAttemptOverride(null)
            setTab('timeline')
            if (focusTurn && window.location.hash === from) {
              const [path, query] = from.split('?')
              const params = new URLSearchParams(query)
              params.delete('turn')
              params.set('execution', 'timeline')
              window.location.hash = `${path}?${params}`
            }
          }
          return true
        },
      }
    }
    if (terminalStatuses.has(status)) {
      if (continueBlocked) return { kind: 'idle', reason: continueBlocked }
      return {
        kind: 'continue',
        canResume: canQuickResume,
        unavailable: busy ? '请等待当前操作完成。' : undefined,
        onSend: quickContinue,
      }
    }
    return { kind: 'idle', reason: '当前状态暂不可追加消息。' }
  })()

  return <div className={`run-detail${status === 'waiting_stage' ? ' has-docked-interactions' : ''}`}>
    <RunHeader
      run={run}
      title={title}
      canRename={canRename}
      titleDraft={titleDraft}
      titleError={titleError}
      renaming={renaming}
      busy={busy}
      busyAction={busyAction}
      status={status}
      atBranchTip={atBranchTip}
      branchLatestRunId={branch?.latestRunId}
      inheritedArchive={inheritedArchive}
      iterationArchived={iterationArchived}
      projectArchived={projectArchived}
      editable={editable}
      canContinue={canContinue}
      retry={retry}
      retryLabel={retryLabel}
      actionable={actionable}
      pending={!!pending}
      needsReply={needsReply}
      onStart={() => void startRun()}
      onPending={() => {
        pendingCard.current?.scrollIntoView({ block: 'nearest' })
        pendingCard.current?.focus({ preventScroll: true })
      }}
      onContinue={() => continueRun()}
      onNewTask={onNewTask}
      onEdit={onEdit}
      onDelete={() => void deleteUnstarted()}
      onStop={() => void action('stop')}
      onRetry={() => setRetryOpen(true)}
      onTitleBegin={() => setTitleDraft(title)}
      onTitleChange={value => { setTitleDraft(value); setTitleError('') }}
      onTitleCancel={() => { setTitleDraft(null); setTitleError('') }}
      onTitleSave={saveTitle}
      onError={setActionError}
      accept={accept}
    />
    {retry && retryOpen && <Dialog title={retryLabel} onClose={() => { if (!busy) setRetryOpen(false) }}
      note={status === 'interrupted' ? '重试会重新执行当前阶段。请先核对工作区已有改动。' : undefined}>
      <EditForm onClose={() => setRetryOpen(false)} submitLabel="确认重试" onSubmit={() => retryRun()}
        onSave={retryWithHandoff ? () => retryRun('handoff') : undefined} saveLabel={continuationLabels.handoff}>
        <Check checked={refreshResources} onChange={setRefreshResources} disabled={busy}>使用最新项目、迭代和要素</Check>
        <Check checked={refreshPromptTemplates} onChange={setRefreshPromptTemplates} disabled={busy}>使用最新提示词模板</Check>
      </EditForm>
    </Dialog>}
    <ErrorLine text={titleError} />
    {saved && startError && <div className="stack"><ErrorLine text={startError} />
      <LaunchSettingsLinks projectId={run.project.id} templateId={run.templateId} /></div>}
    {saved && !iterationArchived && !projectArchived && <LaunchCheck key={revision} path={`/runs/${id}/launch-check`} />}
    {(status === 'interrupted' || !!run.recovery?.followups.length || !!run.recovery?.unconfirmed.length) &&
      <RunRecovery run={run} busy={busy} focus={focusRecovery} onResume={canContinue && status === 'interrupted' ? () => continueRun() : undefined} onInspect={inspect} />}
    {inheritedArchive && <section className="acceptance-note">
      <span>可查看历史。恢复{inheritedArchive === 'project' ? '项目' : '迭代'}后可继续操作。</span>
      <a className="button compact" href={pageHash('projects', run.project.id, inheritedArchive === 'iteration' ? run.iteration?.id : undefined)}>
        前往恢复{inheritedArchive === 'project' ? '项目' : '迭代'}
      </a>
    </section>}
    {stage.engine && isApiExecutor(stage.engine) && <details className="event-item api-usage"><summary>API 用量与执行限制</summary>
      <div className="scope-body">
        {current?.apiMetrics && <p>已调用 {current.apiMetrics.rounds}{apiLimits?.rounds !== undefined ? ` / ${apiLimits.rounds}` : ''} 轮 · 厂商请求累计 {current.apiMetrics.elapsedMs.toLocaleString()} ms
          {current.apiMetrics.inputTokens !== undefined && ` · 输入 ${current.apiMetrics.inputTokens.toLocaleString()} tokens`}
          {current.apiMetrics.outputTokens !== undefined && ` · 输出 ${current.apiMetrics.outputTokens.toLocaleString()} tokens`}
          {current.apiMetrics.totalTokens !== undefined && ` · 总计 ${current.apiMetrics.totalTokens.toLocaleString()} tokens`}</p>}
        {current?.apiMetrics && current.apiMetrics.measuredRounds < current.apiMetrics.rounds && <p className="caption">部分调用未收到厂商 token 统计。</p>}
        {apiLimits ? <p className="caption">轮次上限 {apiLimits.rounds?.toLocaleString() ?? '不限'} · 累计 token 预算 {apiLimits.totalTokens?.toLocaleString() ?? '不限'} · 单轮输入上限 {apiLimits.inputChars === undefined ? '不限' : `${apiLimits.inputChars.toLocaleString()} 字符`} · 单轮输出上限 {apiLimits.outputTokens === undefined ? '由厂商和模型决定' : `${apiLimits.outputTokens.toLocaleString()} tokens`}</p>
          : current?.apiMetrics && <p className="caption">这次尝试未记录 API 限制配置。</p>}
        <p className="caption">文件上限 2 MB，每次读取 16 KB，整文件写入 40 KB，单次补丁 8 KB。</p>
      </div>
    </details>}
    {status === 'waiting_stage' && <div className="run-interactions">
      <section className="gate panel" ref={stageGate} tabIndex={-1}><Hourglass size={21} /><div><h3>等待人工放行</h3><p>
        「{liveStage.name}」已完成，请核对验收结果后继续。</p></div><button className="button primary" disabled={busy} onClick={() => { setStageOverride(null); setAttemptOverride(null); setTab('timeline'); void action('advance') }}>放行下一阶段<ArrowRight size={16} /></button></section>
    </div>}
    <div className={`run-layout${run.templateName ? '' : ' direct-task'}`}>
      {run.templateName && <aside className="panel run-stages"><div className="panel-header"><div><h2>阶段</h2><p className="mono path" title={run.project.directory}>{run.project.directory}</p></div></div>
        {run.stages.map((stage, index) => {
          const last = run.attempts[index].at(-1)
          const Icon = last?.status === 'succeeded' ? CircleCheck : index === run.stageIndex && actionable ? Activity : CircleDashed
          return <button key={index} className={`run-stage ${stageIndex === index ? 'active' : ''}`} onClick={() => {
            setStageOverride(index === run.stageIndex ? null : index)
            setAttemptOverride(null)
            setTab(currentTab => currentTab === 'files' ? 'files' : saved ? 'context' : 'timeline')
          }}>
            <Icon size={17} /><div><strong>{stage.name}</strong><small>{stage.engine?.name || '本地测试命令'}</small></div>{index === run.stageIndex && <i />}
          </button>
        })}
      </aside>}
      <div className="run-output-column" ref={guidanceArea}>
        <RunExecutionPanel
          executionState={executionState}
          stageHeading={stageHeading}
          stage={stage}
          current={current}
          status={status}
          pending={pending}
          hasProposal={hasProposal}
          sessionWait={sessionWait}
          busy={busy}
          onResetWait={() => void action('reset-session-wait', { requestId: sessionWait!.requestId })}
          metaParts={metaParts}
          timeTooltip={timeTooltip}
          alert={alert}
          canChangeApproval={canChangeApproval}
          run={run}
          liveStage={liveStage}
          contextStage={contextStage}
          desktopAttempt={desktopAttempt}
          catalog={catalog}
          selectedTurnId={selectedTurn?.id}
          canExtractExperience={canExtractExperience}
          stageIndex={stageIndex}
          attempt={attempt}
          onSelectAttempt={value => setAttemptOverride(value)}
          followOutput={followOutput}
          focusTurn={focusTurn}
          activeTab={activeTab}
          narrowedTurn={narrowedTurn}
          attemptKey={attemptKey}
          wholeAttempt={wholeAttempt}
          onToggleWholeAttempt={() => setWholeAttempt(current => current === attemptKey ? '' : attemptKey)}
          visibleTabs={visibleTabs}
          diagnostics={diagnostics}
          onSelectTab={key => setTab(key)}
          onApproval={mode => void action('approval', { mode })}
        >
            {activeTab === 'overview' && <section className="run-overview-page" aria-label="任务概览">
              {taskSchedule && <ScheduleDates {...taskSchedule}>
                {canManageSchedule && <button type="button" className="button compact"
                  onClick={openScheduleEditor}><Pencil size={14} aria-hidden="true" />编辑排期</button>}
              </ScheduleDates>}
              {taskSchedule === null && <div className="schedule-dates">
                <span className="caption">未排期</span>
                {canManageSchedule && <button type="button" className="button compact"
                  onClick={openScheduleEditor}><Plus size={14} aria-hidden="true" />设置排期</button>}
              </div>}
              {scheduleEditor && canManageSchedule && <TaskScheduleDialog dates={scheduleEditor.schedule}
                close={() => setScheduleEditor(undefined)}
                save={dates => saveSchedule(scheduleEditor.id, run.project.id, scheduleEditor.schedule, dates)}
                remove={editedSchedule ? () => changeSchedule(() => removeTaskSchedule(scheduleEditor.id, editedSchedule)) : undefined} />}
              {delivery && <ChainDeliverySummary delivery={delivery} runId={id} />}
              <RunReview run={run} focus={focusReview} reviewItemId={reviewItemId} followups={conversation?.reviewFollowups} editable={status === 'succeeded' && !projectArchived && !iterationArchived} onSaved={accept}
                onInspect={inspectReview} onContinue={status === 'succeeded' && !projectArchived && !iterationArchived ? continueRun : undefined} />
              <RunOverview run={run} onInspect={inspect} focus={focusReview && !run.reviewItems?.length} />
              {conversation && branch && turns && <ExecutionRecords hasIteration={!!run.iteration} conversation={conversation} branch={branch} turns={turns}
                activeTurnId={overviewTurn?.id} focus={focusTurn} />}
            </section>}
            {history?.failed && <p className="caption" role="status">{logMessage}</p>}
            {activeTab === 'timeline' && (messageFrames.length || activity
              ? <Transcript frames={messageFrames} activity={activity} compact />
              : !history?.ready ? <p role="status">{logMessage}</p>
              : <Empty icon={Activity} title="暂无执行消息">开始执行后将在这里显示进度。</Empty>)}
            {activeTab === 'context' && <RunContext run={run} stageIndex={stageIndex} sentPrompt={sentPrompt} handoff={current?.handoff ?? (savedOutput ? splitHandoff(savedOutput).handoff : undefined)} historical={historical} optimizer={optimizer}
              onSaved={accept} difference={difference} catalog={catalog} experiences={current?.projectExperiences} promptAttempt={current}
              trial={retry && !busy && stageIndex === run.stageIndex && current === run.attempts[stageIndex]?.at(-1) ? async (promptTrial: PromptTemplateTrial) => {
                let failure = ''
                const updated = await action('retry', { refreshResources, refreshPromptTemplates: false, promptTrial }, error => { failure = error })
                if (!updated) throw new Error(failure || '重试尚未开始')
                setAttemptOverride(null)
              } : undefined} />}
            {activeTab === 'files' && current && <FileChanges key={`${run.id}:${stageIndex}:${current.number}:${evidencePath ?? ''}`}
              attempt={current} runId={run.id} stage={stageIndex} initialPath={evidencePath} />}
            {activeTab === 'tools' && (history?.ready || toolFrames.length ? <ToolLogs frames={toolFrames} /> : <p role="status">{logMessage}</p>)}
            {activeTab === 'test' && (current?.test ? <div className="test-detail"><div className="test-header"><Status status={current.test.code === 0 ? 'succeeded' : 'failed'} />
              <span>退出码 {current.test.code ?? '—'}</span><span>{current.test.ms} ms</span>{current.test.signal && <span>{current.test.signal}</span>}</div>
              <ErrorLine text={current.test.error ?? current.analysisError ?? ''} /><Transcript frames={(stageLog?.frames ?? emptyFrames).filter(frame => frame.kind === 'test_output')} />
            </div> : <Empty icon={FlaskConical} title="暂无测试结果">测试命令结束后会在这里记录结果。</Empty>)}
            {activeTab === 'native' && (history?.ready || selectedLog?.raw ? <RawLog chunk={selectedLog?.raw} /> : <p role="status">{logMessage}</p>)}
        </RunExecutionPanel>
        {viewingLiveAttempt && liveAttempt?.implementationRunId && <a className="button compact" href={pageHash('runs', liveAttempt.implementationRunId)}>查看方案实施任务</a>}
        {viewingLiveAttempt && liveAttempt?.implementationError && <ErrorLine text={'方案实施任务未能启动。' + liveAttempt.implementationError} />}
        {canImplement && <div className="proposal-actions run-interactions--approval" role="group" aria-label="本轮后续操作">
          <strong>{reviewReason ?? (needsWrite ? '已生成方案 · 实施将新建手动授权的普通任务' : '已生成方案 · 本轮已结束')}</strong>
          <button type="button" className="button compact" disabled={busy} onClick={discuss}>继续讨论</button>
          <button type="button"
            className="button compact primary" disabled={busy || draftDirty}
            title={draftDirty ? '请先发送或清空已输入的内容' : undefined}
            onClick={() => proposal ? implement(proposal) : void reviewProposal()}>
            <Play size={14} />{reviewReason ? '核对方案' : !proposal ? '查看完整方案' : needsWrite ? '允许写入并实施' : '开始实施'}
          </button>
        </div>}
        {canImplement && liveAttempt && preview?.id === proposalId(run, liveAttempt) && <Dialog title="确认实施内容" onClose={() => setPreview(undefined)}>
          <div className="dialog-body">
            <div className="proposal-preview"><ProposalContent text={preview.text} /></div>
            <p className="caption">{resumeProposal ? '将在原会话中请求实施以上方案，跳过已完成的部分。' : '将把以上正文作为任务目标交给当前执行器，在新会话中实施。'}
              {needsWrite && '将允许写入工作区，使用手动授权并按普通任务排队。'}</p>
            {draftDirty && <p role="alert">请先发送或清空已输入的内容。</p>}
          </div>
          <div className="dialog-footer">
            <button type="button" className="button" onClick={() => setPreview(undefined)}>取消</button>
            <button type="button" className="button primary" disabled={busy || draftDirty} onClick={() => implement(preview.text)}>
              {needsWrite ? '允许写入并实施' : '确认实施'}</button>
          </div>
        </Dialog>}
        {viewingLiveAttempt && plan?.state === 'approved' && status === 'succeeded' && <p role="status">已批准，正在创建实施任务…</p>}
        {pending && <div className={`run-interactions ${needsReply ? 'run-interactions--reply' : 'run-interactions--approval'}`} aria-label="待处理的交互">
          {pending.purpose === 'proposal' && !!run.queuedFollowups?.length &&
            <p className="caption">已有排队消息。系统会优先处理消息并暂停自动实施，之后请核对方案。</p>}
          {run.pending.length > 1 && <label className="pending-select">待处理请求 <select value={pending?.id} onChange={event => setPendingId(event.target.value)}>
            {run.pending.map((item, index) => <option value={item.id} key={item.id}>{index + 1} / {run.pending.length} · {item.title}</option>)}
          </select></label>}
          {run.pending.map(item => {
            const selected = item.id === pending?.id
            const path = `interactions/${encodeURIComponent(item.id)}`
            return <div className="pending-card" key={item.id} ref={selected ? pendingCard : undefined} hidden={!selected} tabIndex={-1}>
              <InteractionCard interaction={item} implementation={run.templateName ? undefined : needsWrite ? 'handoff' : 'session'}
                disabled={busy || !actionable} submitting={busyAction === path}
                onAnswer={(body, onError) => void action(path, body, onError)} />
            </div>
          })}
        </div>}
        <GuidanceComposer onDraftChange={setDraftDirty} key={`${run.id}:${guidanceMode.kind}`} mode={guidanceMode} disabled={busy}
          instructions={instructions} projectId={run.project.id}
          submitting={busyAction === 'followup' || busyAction === 'start' || busyAction === 'continue'} />
      </div>
    </div>
  </div>
}
