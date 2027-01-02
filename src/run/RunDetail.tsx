import { Select } from '../components/Select.tsx'
import { tr, currentLocale } from '../i18n/index.ts'
import { continuationLabels, taskTypeDefinition } from '../i18n/labels.ts'
import { offeredProposal, proposalBody, proposalId } from '../../shared/proposal.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Activity, ArrowRight, CircleCheck, CircleDashed, FileDiff, FlaskConical, Hourglass, Pencil, Play, Plus } from 'lucide-react'
import { canArchiveTask, canEditTask, isApiExecutor, terminalStatuses, runFollowupMaxLength } from '../../shared/contracts.ts'
import { continuationSession, handoffRetrySource, retryGuidanceTarget, splitHandoff } from '../../shared/continuations.ts'
import { displayTaskType } from '../components/ui.tsx'
import type { Catalog, ContextDifference, Conversation, Run, RunRecord } from '../../shared/contracts.ts'
import { taskPlanSnapshot } from '../../shared/plans.ts'
import type { PlanDates, TaskPlanSnapshot } from '../../shared/plans.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { createTaskSchedule, read, removeTaskSchedule, request, updateTaskSchedule } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { pageHash } from '../routes.ts'
import { effortLabel } from '../i18n/effort.ts'
import { engineCapabilities } from '../../shared/engines.ts'
import { effectiveInstructionChoices } from '../rich-text/skill-readability.ts'
import { Check, dateTime, Dialog, EditForm, Empty, ErrorLine, Field, FoldChevron, formatDuration, message, Status } from '../components/ui.tsx'
import { ApiLogo, EngineLogo } from '../components/BrandLogo.tsx'
import { TaskScheduleStatus } from '../tasks/TaskListStatus.tsx'
import { ScheduleDates } from '../components/ScheduleDates.tsx'
import { InteractionCard } from './InteractionCard.tsx'
import { FileChanges } from './FileChanges.tsx'
import { branchPath, ExecutionRecords } from './Conversation.tsx'
import { GuidanceComposer } from './GuidanceComposer.tsx'
import type { GuidanceMode } from './GuidanceComposer.tsx'
import { RawEvents } from './RawEvents.tsx'
import { RunContext } from './RunContext.tsx'
import { KnowledgeSuggestions } from '../experiences/KnowledgeSuggestions.tsx'
import type { PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { deliverySummary } from './log/delivery-summary.ts'
import { ExecutionActivity } from './panels/ExecutionActivity.tsx'
import { DeliveryConclusion, deliveryText } from './panels/DeliverySummary.tsx'
import { nextAction } from './run-next-action.ts'
import { RunOverview } from './RunOverview.tsx'
import { ChainDeliverySummary, RunReview } from './RunReview.tsx'
import type { ReviewEvidence, ReviewItem, TaskDelivery } from '../../shared/task-review.ts'
import type { ContinueIntent } from '../tasks/continue-intent.ts'
import { RunRecovery } from './RunRecovery.tsx'
import { TaskScheduleDialog } from './TaskScheduleDialog.tsx'
import { LaunchCheck, LaunchSettingsLinks } from '../tasks/LaunchCheck.tsx'
import { ToolLogs } from './ToolLogs.tsx'
import { ProposalContent, Transcript } from './Transcript.tsx'
import { useElapsed } from './useElapsed.ts'
import { runAlert } from './run-alert.ts'
import { details, readable, textOf, transcriptMessages } from './log/run-text.ts'
import type { Frame } from './log/run-text.ts'
import { retryableVerification, showsChainDelivery } from '../../shared/task-review.ts'
import { rawLogEvents, stageLogKey, turnLogKey } from './log/run-log.ts'

import { useExecutionLog } from './useRun.ts'
import { useRunActions } from './useRunActions.ts'
import type { RunTab } from './useRunActions.ts'
import { RunHeader } from './panels/RunHeader.tsx'
import { RunExecutionPanel } from './panels/RunExecutionPanel.tsx'

const emptyFrames: Frame[] = []

function RawLog({ chunk, viewSwitch }: { chunk: Parameters<typeof rawLogEvents>[0]; viewSwitch?: ReactNode }) {
  return <RawEvents events={useMemo(() => rawLogEvents(chunk), [chunk])} viewSwitch={viewSwitch} />
}

function LogViewSwitch({ activeTab, onSelect }: { activeTab: RunTab; onSelect: (tab: RunTab) => void }) {
  return <div className="history-switch log-view-switch" role="group" aria-label={tr('run.diagnostics')}>
    <button type="button" className="button" aria-pressed={activeTab === 'tools'} onClick={() => onSelect('tools')}>{tr('run.tools')}</button>
    <button type="button" className="button" aria-pressed={activeTab === 'native'} onClick={() => onSelect('native')}>{tr('run.rawEvents')}</button>
  </div>
}

export type RunViewProps = {
  id: string; back: (projectId?: string, iterationId?: string) => void; followOutput: boolean
  setArchived: (id: string, archived: boolean) => Promise<RunRecord>
  onNewTask: (run: Run) => void
  onContinue: (run: Run, reviewItem?: ReviewItem, handoffOnly?: boolean, intent?: ContinueIntent) => void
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
  const [observationTurn, setObservationTurn] = useState<number>()
  const [tab, setTab] = useState<RunTab>(null)
  const [defaultTab, setDefaultTab] = useState<'overview' | 'timeline' | 'context'>()
  const [draftDirty, setDraftDirty] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [retryMessage, setRetryMessage] = useState('')
  const [resumeAfterStop, setResumeAfterStop] = useState<number>()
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
  const liveStatus = run?.status
  const statusTab = liveStatus === 'saved' ? 'context' : 'timeline'
  const deliveryRevision = run?.reviewItems?.length ? run.revision : undefined
  const showDelivery = !!run && (tab ?? defaultTab ?? statusTab) === 'overview'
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
      setTab(executionFocus === 'context' || executionFocus === 'files' || executionFocus === 'test' || executionFocus === 'tools' || executionFocus === 'native' ? executionFocus : 'timeline')
    } else {
      setTab(focusTurn || focusOverview ? 'overview' : null)
    }
  }, [focusTurn, executionFocus, focusOverview])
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
    let disposed = false
    let sequence = 0
    const stop = pollVisible(async signal => {
      const current = ++sequence
      try {
        const value = await read<ContextDifference>(`/runs/${id}/context-difference`, signal)
        if (!disposed && !signal.aborted && current === sequence) setDifference(value)
      } catch (error) {
        if (!disposed && !signal.aborted && current === sequence) setDifference({ changes: [], unavailable: message(error) })
      }
    }, 0, 5000, ['catalog', 'experiences', 'runs'])
    return () => {
      disposed = true
      sequence++
      stop()
    }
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
  const initialInput = selectedTurnSeq === undefined ? run.goal || run.title : undefined
  const userInput = selectedLog?.input ?? (initialInput ? { text: initialInput, goal: true } : undefined)
  const toolFrames = useMemo(() => frames.filter(frame => frame.kind === 'agent_item' || frame.kind === 'test_output'), [frames])
  const messageFrames = useMemo(() => transcriptMessages(frames), [frames])
  const testFrames = useMemo(() => frames.filter(frame => frame.kind === 'test_output'), [frames])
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
  const guidanceAttempt = retryGuidanceTarget(run)
  const retryWithHandoff = retry && !!handoffRetrySource(run)
  const retryLabel = run.templateName ? tr('run.retryStage') : tr('run.retryTask')
  const atBranchTip = !branch || branch.latestRunId === id
  const canContinue = !iterationArchived && !projectArchived && atBranchTip && (status === 'succeeded' || status === 'interrupted' || status === 'stopped')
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
  const runsTests = (item: Run['stages'][number]) => item.kind === 'test' || item.acceptance === 'test'
  const runHasAttempts = run.attempts.some(attempts => attempts.length > 0)
  const runHasTestTab = run.stages.some((item, index) => runsTests(item) || run.attempts[index]?.some(attempt => attempt.test))
  const testStageWithResults = run.stages.findLastIndex((_, index) => run.attempts[index]?.some(attempt => attempt.test))
  const testStageIndex = testStageWithResults >= 0 ? testStageWithResults : run.stages.findIndex(runsTests)
  const filesStageWithChanges = run.stages.findLastIndex((_, index) => run.attempts[index]?.some(attempt =>
    (attempt.fileChanges?.files.length ?? 0) > 0 || (attempt.fileChanges?.total ?? 0) > 0 || !!attempt.acceptance?.files?.length))
  const filesStageIndex = filesStageWithChanges >= 0 ? filesStageWithChanges : run.attempts.findLastIndex(attempts => attempts.length > 0)
  const visibleTabs = ([['timeline', tr('run.execution')], ['overview', tr('run.overview')], ['context', tr('run.context')], ['files', tr('run.fileChanges')], ['test', tr('run.testResults')], ['tools', tr('run.toolsAndLogs')]] as const)
    .filter(([key]) => (key !== 'test' || runHasTestTab) && (key !== 'files' || runHasAttempts))
  const activeTab = preferredTab === 'native' || visibleTabs.some(([key]) => key === preferredTab) ? preferredTab : 'timeline'
  const anchorFinalReply = activeTab === 'timeline' && !!liveStatus && terminalStatuses.has(liveStatus)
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
  const currentGuidanceUnavailable = !guidanceTarget ? tr('run.returnToTheActiveTurnTo')
    : !activeTurn ? tr('run.noActiveTurn')
    : !liveStage.engine || isApiExecutor(liveStage.engine) || !engineCapabilities(liveStage.engine.provider).steer ? tr('run.guidanceUnsupported') : undefined
  const continueSource = continuationSession(run)
  const canQuickResume = !!continueSource && !isApiExecutor(continueSource.engine)
  const continueBlocked = projectArchived || iterationArchived ? tr('run.restoreScopeRequired')
    : !atBranchTip ? tr('run.openTheLatestTaskOnThis')
    : undefined
  const executionState = acceptanceFailed ? 'failed' : status
  const pending = run.pending.find(item => item.id === pendingId) ?? run.pending[0]
  const plan = liveAttempt?.proposal
  const reviewReason = plan?.state === 'paused' ? tr('run.queuedBeforeImplementation')
    : plan?.state === 'uncertain' ? tr('run.implementationUnknown')
    : plan?.state === 'failed' ? tr('run.implementationFailed') : undefined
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
  const logMessage = history?.failed ? tr('run.connectionLostReconnecting') : tr('run.loadingExecutionRecords')
  const handoffStage = stage.engine ? stageIndex : run.stages.findLastIndex((item, index) => item.engine && index < stageIndex)
  const contextStage = handoffStage < 0 ? stageIndex : handoffStage
  const desktopAttempt = contextStage === stageIndex ? current : run.attempts[contextStage]?.at(-1)
  const stageHeading = run.templateName ? stage.name : tr('run.taskExecution')
  const stageSubtitle = stage.kind === 'test' ? tr('projects.testCommand') : stage.engine?.name
  const isRunning = !terminalStatuses.has(status) && status !== 'saved'
  const title = run.continuation ? conversation?.title ?? run.title : run.title
  const titleId = run.continuation ? conversation?.id : id
  const canRename = !!titleId && !projectArchived && !iterationArchived
  const taskSchedule = run.iteration ? undefined : run.continuation ? conversation?.taskSchedule : taskPlanSnapshot(run)
  const currentIteration = run.iteration && catalog.iterations.find(item => item.id === run.iteration?.id)
  const planStatus = run.continuation ? conversation?.planStatus : run.planStatus ?? run.taskPlan?.status ?? 'planned'
  const canManageSchedule = !!titleId && taskSchedule !== undefined
    && catalog.projects.some(project => project.id === run.project.id && !project.archivedAt)
  const editedSchedule = scheduleEditor?.schedule

  const {
    actionError, setActionError, startError, retryOpen, setRetryOpen, continueRetry,
    refreshResources, setRefreshResources, refreshPromptTemplates, setRefreshPromptTemplates,
    titleDraft, setTitleDraft, titleError, setTitleError, preview, setPreview,
    action, saveTitle, retryRun, continueRun, startRun, deleteUnstarted, appendGoalAndStart,
    quickContinue, discuss, implement, reviewProposal,
  } = useRunActions({
    id, run, accept, setArchived, back, onContinue, setConversation, setStageOverride, setAttemptOverride, setTab,
    guidanceArea, busy, setBusyAction, title, titleId, canRename, atBranchTip, status, revision,
    stageIndex, needsWrite, canImplement, resumeProposal, draftDirty,
  })
  async function submitRetry(mode?: 'continue' | 'handoff') {
    await retryRun(mode, guidanceAttempt ? retryMessage : undefined)
    setRetryMessage('')
  }
  useEffect(() => setRetryMessage(''), [id, run.stageIndex, guidanceAttempt])
  const summary = useMemo(() => terminalStatuses.has(run.status) ? deliverySummary(run) : undefined, [run])
  const outcome = summary ? deliveryText(run, summary) : ''
  const recommendation = summary && (canContinue || retry) && branch?.latestRunId === id && conversation
    ? nextAction(run, summary, conversation.reviewFollowups) : undefined
  const [reviewTarget, setReviewTarget] = useState<{ id: string }>()
  useEffect(() => { if (activeTab !== 'overview') setReviewTarget(undefined) }, [activeTab, id])
  const alert = runAlert({ run, attempt: current, actionError })
  useEffect(() => {
    if (!retry) { setRetryOpen(false); setRetryMessage('') }
  }, [retry, setRetryOpen])
  useEffect(() => {
    if (resumeAfterStop === undefined || status === 'stopping' || status === 'running') return
    if (status === 'stopped' && continueRetry && resumeAfterStop === liveAttempt?.number) setRetryOpen(true)
    setResumeAfterStop(undefined)
  }, [resumeAfterStop, status, continueRetry, liveAttempt?.number, setRetryOpen])
  const modelSettings = current?.modelSettings
  const modelTipLines = modelSettings ? [
    `${tr('config.model')} · ${modelSettings.model || tr('config.cliDefaultModel')}`,
    `${tr('config.effort')} · ${effortLabel(modelSettings.effort)}`,
  ] : undefined
  const taskTypeLabel = run.goal ? displayTaskType(run.taskType) : undefined
  const taskTypeTip = run.goal
    ? taskTypeDefinition(run.taskType)?.hint ?? (!run.taskType ? tr('tasks.automaticHint') : undefined)
    : undefined
  const metaParts = [
    run.templateName,
    run.templateName && liveStage?.name && liveStage.name !== stage.name && tr('run.currentStage', { stage: liveStage.name }),
    liveAttempt && liveAttempt.number > 1 && tr('tasks.attemptNumber', { number: liveAttempt.number }),
    isRunning && elapsed !== undefined && (elapsed > 0 || liveAttempt) ? tr('run.elapsed', { time: formatDuration(elapsed, 'clock') }) : undefined,
    !isRunning && run.durationMs !== undefined ? tr('run.duration', { time: formatDuration(run.durationMs, 'clock') }) : undefined,
    dateTime(run.createdAt, 'fixed'),
    alert?.kind === 'info' && !summary && alert.label,
  ].filter(Boolean) as string[]
  const timeTooltip = tr('run.startedAt', { time: dateTime(run.createdAt, 'fixed'), end: liveAttempt?.endedAt ? tr('run.endedAt', { time: dateTime(liveAttempt.endedAt, 'fixed') }) : '' })
  async function changeSchedule(change: () => Promise<Run>) {
    try {
      const updated = await change()
      if (updated.id === id) accept(updated)
      else setConversation(current => current?.id === updated.id
        ? { ...current, planStatus: updated.planStatus ?? 'planned', taskSchedule: taskPlanSnapshot(updated) } : current)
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
      return { kind: 'idle', reason: tr('run.restoreTheProjectOrIterationTo') }
    }
    if (saved) {
      return {
        kind: 'start',
        unavailable: busy ? tr('run.waitForTheCurrentActionTo') : undefined,
        onSend: appendGoalAndStart,
      }
    }
    if (actionable || status === 'stopping') {
      return {
        kind: 'followup',
        observation: connected && activeTurn && status === 'running' && !run.queuedFollowups?.length && !pending && !sessionWait
          ? { id, stage: stageIndex, attempt, turn: activeTurn, manual: observationTurn === activeTurn, close: () => setObservationTurn(undefined), title: run.title, tools: () => setTab('tools'),
              stop: async reviewId => {
                const result = await action('stop', { reviewId })
                if (result && currentGuidanceUnavailable) setResumeAfterStop(attempt)
              } } : undefined,
        currentUnavailable: status === 'stopping' ? tr('run.stoppingTask') : currentGuidanceUnavailable,
        nextAvailable: status !== 'stopping' && nextGuidanceAvailable,
        waitingForGate: status === 'waiting_stage',
        running: status === 'running',
        queuedFollowups: run.queuedFollowups,
        onRevoke: async (id, onError) => !!await action('revoke-followup', { id }, onError),
        onSend: async (text, delivery, onError) => {
          if (!guidanceTarget) {
            onError(tr('run.returnToCurrentTurn'))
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
      if (continueBlocked) {
        if (!atBranchTip && branch?.latestRunId) {
          return { kind: 'idle', reason: continueBlocked, action: {
            label: tr('run.goToLatestBranch'),
            href: `#/runs/${encodeURIComponent(branch.latestRunId)}`,
          } }
        }
        return { kind: 'idle', reason: continueBlocked }
      }
      return {
        kind: 'continue',
        canResume: canQuickResume,
        unavailable: busy ? tr('run.waitForTheCurrentActionTo') : undefined,
        onSend: async (goal, mode, onError) => {
          if (mode === 'resume') return quickContinue(goal, mode, onError)
          try {
            onContinue(run!, undefined, false, { goal, step: 'handoff' })
            return false
          } catch (error) {
            onError(message(error))
            return false
          }
        },
      }
    }
    return { kind: 'idle', reason: tr('run.messagesAreUnavailableRightNow') }
  })()
  const observation = guidanceMode.kind === 'followup' ? guidanceMode.observation : undefined
  const logViewSwitch = <>
    <LogViewSwitch activeTab={activeTab} onSelect={setTab} />
    {observation && <button type="button" className="button compact" onClick={() => setObservationTurn(observation.turn)}>
      {tr('run.observationTitle')}
    </button>}
  </>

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
      permission={pending?.purpose === 'permission'}
      proposalPrimary={canImplement && !recommendation}
      recommendation={recommendation}
      onRecommended={() => {
        if (recommendation?.kind === 'inspect') {
          const { stage, kind, attempt } = recommendation.check
          inspect(stage, kind, attempt)
        } else if (recommendation?.kind === 'fix') continueRun(recommendation.item)
        else if (recommendation?.kind === 'review') {
          setReviewTarget({ id: recommendation.item.id })
          setTab('overview')
        }
      }}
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
    {retry && retryOpen && <Dialog title={retryLabel} onClose={() => { if (!busy) { setRetryOpen(false); setRetryMessage('') } }}
      note={tr('run.retryRunsThisStageAgainReview')}>
      <EditForm onClose={() => { setRetryOpen(false); setRetryMessage('') }} submitLabel={tr('run.confirmRetry')}
        onSubmit={() => submitRetry()}
        onSave={continueRetry ? () => submitRetry('continue') : retryWithHandoff ? () => submitRetry('handoff') : undefined}
        saveLabel={continueRetry ? tr('run.retryContinue') : continuationLabels.handoff}>
        <Check checked={refreshResources} onChange={setRefreshResources} disabled={busy}>{tr('run.useLatestContext')}</Check>
        <Check checked={refreshPromptTemplates} onChange={setRefreshPromptTemplates} disabled={busy}>{tr('run.useLatestPromptTemplate')}</Check>
        {guidanceAttempt !== undefined && <>
          <Field label={tr('run.resumeMessage')}>
            <textarea rows={3} maxLength={runFollowupMaxLength} value={retryMessage}
              disabled={busy} onChange={e => setRetryMessage(e.target.value)} />
          </Field>
          <p className="caption">{tr(continueRetry ? 'run.retryContinueHint' : 'run.retryMessageHint')}</p>
        </>}
      </EditForm>
    </Dialog>}
    <ErrorLine text={titleError} />
    {saved && startError && <div className="stack"><ErrorLine text={startError} />
      <LaunchSettingsLinks projectId={run.project.id} templateId={run.templateId} /></div>}
    {saved && !iterationArchived && !projectArchived && <LaunchCheck key={revision} path={`/runs/${id}/launch-check`} />}
    {(status === 'interrupted' || !!run.recovery?.followups.length || !!run.recovery?.unconfirmed.length) &&
      <RunRecovery run={run} busy={busy} focus={focusRecovery} onResume={canContinue && status === 'interrupted' ? () => continueRun() : undefined} onInspect={inspect} />}
    {inheritedArchive && <section className="acceptance-note">
      <span>{inheritedArchive === 'project' ? tr('run.restoreProjectHint') : tr('run.restoreIterationHint')}</span>
      <a className="button compact" href={pageHash('projects', run.project.id, inheritedArchive === 'iteration' ? run.iteration?.id : undefined)}>
        {inheritedArchive === 'project' ? tr('projects.restoreProject') : tr('projects.restoreIteration')}
      </a>
    </section>}
    {stage.engine && isApiExecutor(stage.engine) && <details className="event-item api-usage"><summary>{tr('run.apiUsageAndLimits')}<FoldChevron /></summary>
      <div className="scope-body">
        {current?.apiMetrics && <p>{tr('run.used')} {current.apiMetrics.rounds}{apiLimits?.rounds !== undefined ? ` / ${apiLimits.rounds}` : ''} {tr('run.roundsTotalProviderRequests')} {current.apiMetrics.elapsedMs.toLocaleString(currentLocale().locale)} ms
          {current.apiMetrics.inputTokens !== undefined && tr('run.inputTokens', { tokens: current.apiMetrics.inputTokens.toLocaleString(currentLocale().locale) })}
          {current.apiMetrics.outputTokens !== undefined && tr('run.outputTokens', { tokens: current.apiMetrics.outputTokens.toLocaleString(currentLocale().locale) })}
          {current.apiMetrics.totalTokens !== undefined && tr('run.totalTokens', { tokens: current.apiMetrics.totalTokens.toLocaleString(currentLocale().locale) })}</p>}
        {current?.apiMetrics && current.apiMetrics.measuredRounds < current.apiMetrics.rounds && <p className="caption">{tr('run.missingTokenUsage')}</p>}
        {apiLimits ? <p className="caption">{tr('run.roundLimit')} {apiLimits.rounds?.toLocaleString(currentLocale().locale) ?? tr('config.unlimited')} {tr('run.tokenBudget')} {apiLimits.totalTokens?.toLocaleString(currentLocale().locale) ?? tr('config.unlimited')} {tr('run.inputLimitPerRound')} {apiLimits.inputChars === undefined ? tr('config.unlimited') : tr('run.characterCount', { count: apiLimits.inputChars.toLocaleString(currentLocale().locale) })} {tr('run.outputLimitPerRound')} {apiLimits.outputTokens === undefined ? tr('run.setByProviderAndModel') : `${apiLimits.outputTokens.toLocaleString(currentLocale().locale)} tokens`}</p>
          : current?.apiMetrics && <p className="caption">{tr('run.noApiLimitsRecordedForThis')}</p>}
        <p className="caption">{tr('run.fileLimit2MbReads16')}</p>
      </div>
    </details>}
    {status === 'waiting_stage' && <div className="run-interactions">
      <section className="gate panel" ref={stageGate} tabIndex={-1}><Hourglass size={20} /><div><h3>{tr('config.waitForApproval')}</h3><p>
        {tr('run.stageCompleted', { name: liveStage.name })}</p></div><button className="button primary" disabled={busy} onClick={() => { setStageOverride(null); setAttemptOverride(null); setTab('timeline'); void action('advance') }}>{tr('run.releaseNextStage')}<ArrowRight size={15} /></button></section>
    </div>}
    <KnowledgeSuggestions key={run.id} runId={run.id} projectId={run.project.id} iterationId={run.iteration?.id} />
    <div className={`run-layout${run.templateName ? '' : ' direct-task'}`}>
      {run.templateName && <aside className="panel run-stages"><div className="panel-header"><div><h2>{tr('config.stage')}</h2><p className="mono path" title={run.project.directory}>{run.project.directory}</p></div></div>
        {run.stages.map((stage, index) => {
          const last = run.attempts[index].at(-1)
          const Icon = last?.status === 'succeeded' ? CircleCheck : index === run.stageIndex && actionable ? Activity : CircleDashed
          return <button key={index} className={`run-stage ${stageIndex === index ? 'active' : ''}`}
            aria-current={stageIndex === index ? 'step' : undefined} onClick={() => {
              setStageOverride(index === run.stageIndex ? null : index)
              setAttemptOverride(null)
              if (activeTab === 'overview') setTab(saved ? 'context' : 'timeline')
            }}>
            <Icon size={17} /><div><strong>{stage.name}</strong><small>{stage.engine && (isApiExecutor(stage.engine)
              ? <ApiLogo provider={stage.engine.provider} size={12} />
              : <EngineLogo provider={stage.engine.provider} size={12} />)}{stage.engine?.name || tr('run.localTestCommand')}</small></div>{isRunning && index === run.stageIndex && <i aria-hidden="true" />}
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
          executorLabel={stageSubtitle}
          modelTipLines={modelTipLines}
          taskTypeLabel={taskTypeLabel}
          taskTypeTip={taskTypeTip}
          summarySlot={status === 'running' && !pending && !sessionWait && !alert
            ? <ExecutionActivity run={run} historical={!!liveAttempt && !viewingLiveAttempt}
              offline={!connected || !!history?.failed}
              recent={viewingLiveAttempt && history?.ready && stageLog?.latestTurn?.name === 'started'
                && (!latestTurn || latestTurn.seq === stageLog.latestTurn.seq) ? stageLog.recent : undefined}
              onReturn={() => {
                if (focusTurn || executionFocus) window.location.hash = '/runs/' + encodeURIComponent(id)
                else inspect(run.stageIndex, 'timeline')
              }} />
            : summary && !historical && activeTab !== 'overview' && (!alert || alert.kind === 'info')
            ? <button type="button" className="run-fact" title={outcome || tr('run.outcomeTitle')}
              onClick={() => setTab('overview')}>{outcome || tr('run.outcomeTitle')}</button> : null}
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
          anchorFinalReply={anchorFinalReply}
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
            {activeTab === 'overview' && <section className="run-overview-page" aria-label={tr('run.overview')}>
              {scheduleEditor && canManageSchedule && <TaskScheduleDialog dates={scheduleEditor.schedule}
                close={() => setScheduleEditor(undefined)}
                save={dates => saveSchedule(scheduleEditor.id, run.project.id, scheduleEditor.schedule, dates)}
                remove={editedSchedule ? () => changeSchedule(() => removeTaskSchedule(scheduleEditor.id, editedSchedule)) : undefined} />}
              {summary && <DeliveryConclusion run={run} text={outcome} />}
              {delivery && showsChainDelivery(delivery, id) && <ChainDeliverySummary delivery={delivery} runId={id} />}
              <RunReview run={run} catalog={catalog} connected={connected} focus={focusReview} target={reviewTarget} reviewItemId={reviewItemId} followups={conversation?.reviewFollowups} editable={status === 'succeeded' && !projectArchived && !iterationArchived} onSaved={accept}
                onInspect={inspectReview} onContinue={status === 'succeeded' && !projectArchived && !iterationArchived ? continueRun : undefined} />
              <RunOverview run={run} onInspect={inspect} focus={focusReview && !run.reviewItems?.length} schedule={currentIteration?.schedule
                ? <ScheduleDates startDate={currentIteration.schedule.startDate} endDate={currentIteration.schedule.endDate}>
                  <TaskScheduleStatus status={currentIteration.planStatus ?? currentIteration.schedule.status} endDate={currentIteration.schedule.endDate} />
                </ScheduleDates>
                : currentIteration ? <div className="schedule-dates">
                  <span className="caption">{tr('tasks.iterationSchedule')}</span>
                  <TaskScheduleStatus status={currentIteration.planStatus ?? currentIteration.schedule?.status ?? 'planned'} endDate={currentIteration.schedule?.endDate} />
                </div>
                : taskSchedule ? <ScheduleDates {...taskSchedule}>
                  <TaskScheduleStatus status={planStatus} endDate={taskSchedule.endDate} />
                  {canManageSchedule && <button type="button" className="icon-button" aria-label={tr('run.editSchedule')} title={tr('run.editSchedule')}
                    onClick={openScheduleEditor}><Pencil size={14} aria-hidden="true" /></button>}
                </ScheduleDates>
                : taskSchedule === null ? <div className="schedule-dates">
                  <span className="caption">{tr('components.schedule')}</span>
                  <span className="caption">{tr('plans.unscheduled')}</span>
                  <TaskScheduleStatus status={planStatus} />
                  {canManageSchedule && <button type="button" className="run-evidence-action"
                    onClick={openScheduleEditor}><Plus size={15} aria-hidden="true" />{tr('run.scheduleTask')}</button>}
                </div> : undefined} />
              {conversation && branch && turns && <ExecutionRecords hasIteration={!!run.iteration} conversation={conversation} branch={branch} turns={turns}
                activeTurnId={overviewTurn?.id} focus={focusTurn} projectName={run.project.name} iterationName={run.iteration?.name} runTitle={run.title} projectId={run.project.id} iterationId={run.iteration?.id} />}
            </section>}
            {history?.failed && <p className="caption" role="status">{logMessage}</p>}
            {activeTab === 'timeline' && (userInput || messageFrames.length || activity
              ? <Transcript frames={messageFrames} activity={activity} compact
                checkingTime={connected && !pending && stageLog?.checkingSince
                  ? formatDuration(Math.max(0, Date.now() - Date.parse(stageLog.checkingSince)), 'clock') : undefined}
                  input={userInput && { text: userInput.text, runId: run.id, goalImages: userInput.goal ? run.goalImages : undefined }} />
              : !history?.ready ? <p role="status">{logMessage}</p>
              : <Empty icon={Activity} title={tr('run.noMessagesYet')}>{tr('run.emptyProgressHint')}</Empty>)}
            {activeTab === 'context' && <RunContext run={run} stageIndex={stageIndex} sentPrompt={sentPrompt} handoff={current?.handoff ?? (savedOutput ? splitHandoff(savedOutput).handoff : undefined)} historical={historical} optimizer={optimizer}
              onSaved={accept} difference={difference} catalog={catalog} experiences={current?.projectExperiences} promptAttempt={current}
              trial={retry && !busy && stageIndex === run.stageIndex && current === run.attempts[stageIndex]?.at(-1) ? async (promptTrial: PromptTemplateTrial) => {
                let failure = ''
                const updated = await action('retry', { refreshResources, refreshPromptTemplates: false, promptTrial }, error => { failure = error })
                if (!updated) throw new Error(failure || tr('run.retryHasNotStarted'))
                setAttemptOverride(null)
              } : undefined} />}
            {activeTab === 'files' && (current
              ? <FileChanges key={`${run.id}:${stageIndex}:${current.number}:${evidencePath ?? ''}`}
                  attempt={current} runId={run.id} stage={stageIndex} initialPath={evidencePath} />
              : <Empty icon={FileDiff} title={tr('run.stageNotStarted')}
                  action={filesStageIndex >= 0 && filesStageIndex !== stageIndex && (
                    <button type="button" className="button compact" onClick={() => inspect(filesStageIndex, 'files')}>
                      {tr('run.openStageResults', { stage: run.stages[filesStageIndex].name })}
                    </button>)}>
                  {tr('run.stageFilesHint')}
                </Empty>)}
            {activeTab === 'tools' && (history?.ready || toolFrames.length
              ? <ToolLogs frames={toolFrames} viewSwitch={logViewSwitch} />
              : <div className="log-view"><div className="log-toolbar">{logViewSwitch}</div><p role="status">{logMessage}</p></div>)}
            {activeTab === 'test' && (current?.test ? <div className="test-detail">
              <section className="output-card test-result-card">
                <div className="test-header"><Status status={current.test.code === 0 ? 'succeeded' : 'failed'} />
                  <span>{tr('run.exitCode')} {current.test.code ?? '—'}</span><span>{current.test.ms} ms</span>{current.test.signal && <span>{current.test.signal}</span>}</div>
                <ErrorLine text={current.test.error ?? current.analysisError ?? ''} />
                {testFrames.map(frame => <div className="test-output" key={frame.id}>
                  <span className="test-output-title">{frame.title}</span>
                  <pre className="console">{readable(frame.text ?? '')}</pre>
                </div>)}
              </section>
            </div> : <Empty icon={FlaskConical} title={tr('run.noTestResults')}
              action={testStageIndex >= 0 && testStageIndex !== stageIndex && (
                <button type="button" className="button compact" onClick={() => inspect(testStageIndex, 'test')}>
                  {tr('run.openStageResults', { stage: run.stages[testStageIndex].name })}
                </button>)}>
              {runsTests(stage) ? tr('run.emptyTestsHint') : tr('run.stageNoTestsHint')}
            </Empty>)}
            {activeTab === 'native' && (history?.ready || selectedLog?.raw
              ? <RawLog chunk={selectedLog?.raw} viewSwitch={logViewSwitch} />
              : <div className="log-view"><div className="log-toolbar">{logViewSwitch}</div><p role="status">{logMessage}</p></div>)}
        </RunExecutionPanel>
        {viewingLiveAttempt && liveAttempt?.implementationRunId && <a className="button compact" href={pageHash('runs', liveAttempt.implementationRunId)}>{tr('run.viewImplementationTask')}</a>}
        {viewingLiveAttempt && liveAttempt?.implementationError && <ErrorLine text={tr('run.couldNotStartImplementation') + liveAttempt.implementationError} />}
        {canImplement && <div className="proposal-actions run-interactions--approval" role="group" aria-label={tr('run.nextSteps')}>
          <strong>{reviewReason ?? (needsWrite ? tr('run.implementationTaskNotice') : tr('run.proposalReadyTurnEnded'))}</strong>
          <button type="button" className="button compact" disabled={busy} onClick={discuss}>{tr('run.continueDiscussion')}</button>
          <button type="button"
            className={recommendation ? 'button compact' : 'button compact primary'} disabled={busy || draftDirty}
            title={draftDirty ? tr('run.sendOrClearTheCurrentInput') : undefined}
            onClick={() => proposal ? implement(proposal) : void reviewProposal()}>
            <Play size={14} />{reviewReason ? tr('run.reviewPlan') : !proposal ? tr('run.fullProposal') : needsWrite ? tr('run.allowWritesAndImplement') : tr('run.implement')}
          </button>
        </div>}
        {canImplement && liveAttempt && preview?.id === proposalId(run, liveAttempt) && <Dialog title={tr('run.confirmImplementationScope')} onClose={() => setPreview(undefined)}>
          <div className="dialog-body">
            <div className="proposal-preview"><ProposalContent text={preview.text} /></div>
            <p className="caption">{resumeProposal ? tr('run.resumeImplementationHint') : tr('run.useTheTextAboveAsThe')}
              {needsWrite && tr('run.writeQueueNotice')}</p>
            {draftDirty && <p role="alert">{tr('run.dirtyInputWarning')}</p>}
          </div>
          <div className="dialog-footer">
            <button type="button" className="button" onClick={() => setPreview(undefined)}>{tr('common.cancel')}</button>
            <button type="button" className="button primary" disabled={busy || draftDirty} onClick={() => implement(preview.text)}>
              {needsWrite ? tr('run.allowWritesAndImplement') : tr('run.confirmImplementation')}</button>
          </div>
        </Dialog>}
        {viewingLiveAttempt && plan?.state === 'approved' && status === 'succeeded' && <p role="status">{tr('run.approvedCreatingTask')}</p>}
        {pending && <div className={`run-interactions ${needsReply ? 'run-interactions--reply' : 'run-interactions--approval'}`} aria-label={tr('run.pendingInteractions')}>
          {pending.purpose === 'proposal' && !!run.queuedFollowups?.length &&
            <p className="caption">{tr('run.queuedMessageWarning')}</p>}
          {run.pending.length > 1 && <label className="pending-select">{tr('run.pendingRequest')} <Select value={pending?.id} onChange={event => setPendingId(event.target.value)}>
            {run.pending.map((item, index) => <option value={item.id} key={item.id}>{index + 1} / {run.pending.length} · {item.title}</option>)}
          </Select></label>}
          {run.pending.map(item => {
            const selected = item.id === pending?.id
            const path = `interactions/${encodeURIComponent(item.id)}`
            return <div className={item.purpose === 'permission' ? 'pending-card permission-request' : 'pending-card'} key={item.id} ref={selected ? pendingCard : undefined} hidden={!selected} tabIndex={-1}>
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
