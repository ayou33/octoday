import { tr } from '../i18n/index.ts'
import { useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Conversation, Dispatch as TaskDispatch, Run, RunRecord, RunStatus } from '../../shared/contracts.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'
import type { ContinueIntent } from '../tasks/continue-intent.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import type { RecordData } from './log/run-text.ts'
import { implementationGoal, implementationInstruction, proposalBody, proposalId } from '../../shared/proposal.ts'
import { continueRetrySource, splitHandoff } from '../../shared/continuations.ts'
import { explicitTaskTitle } from '../../shared/context.ts'
import { mergeGoalAppend, taskGoalPayload } from '../tasks/task-goal.ts'
import { pageHash } from '../routes.ts'
import { request, runAction } from '../api.ts'
import { message } from '../components/ui.tsx'

export type RunTab = 'overview' | 'timeline' | 'context' | 'files' | 'tools' | 'test' | 'native' | null

type RunActionsOptions = {
  id: string
  run: Run | null
  accept: (record: RunRecord) => void
  setArchived: (id: string, archived: boolean) => Promise<RunRecord>
  back: (projectId?: string, iterationId?: string) => void
  onContinue: (run: Run, reviewItem?: ReviewItem, handoffOnly?: boolean, intent?: ContinueIntent) => void
  setConversation: Dispatch<SetStateAction<Conversation | undefined>>
  setStageOverride: Dispatch<SetStateAction<number | null>>
  setAttemptOverride: Dispatch<SetStateAction<number | null>>
  setTab: Dispatch<SetStateAction<RunTab>>
  guidanceArea: RefObject<HTMLDivElement | null>
  busy: boolean
  setBusyAction: Dispatch<SetStateAction<string>>
  title: string
  titleId?: string
  canRename: boolean
  atBranchTip: boolean
  status?: RunStatus
  revision?: number
  stageIndex: number
  needsWrite: boolean
  canImplement: boolean
  resumeProposal: boolean
  draftDirty: boolean
}

export function useRunActions({
  id, run, accept, setArchived, back, onContinue, setConversation, setStageOverride, setAttemptOverride, setTab,
  guidanceArea, busy, setBusyAction, title, titleId, canRename, atBranchTip, status, revision, stageIndex,
  needsWrite, canImplement, resumeProposal, draftDirty,
}: RunActionsOptions) {
  const [actionError, setActionError] = useState('')
  const [startError, setStartError] = useState('')
  const actionInFlight = useRef(false)
  const [refreshResources, setRefreshResources] = useState(true)
  const [refreshPromptTemplates, setRefreshPromptTemplates] = useState(false)
  const [retryOpen, setRetryOpen] = useState(false)
  const continueRetry = !!run && !!continueRetrySource(run)
  const [titleDraft, setTitleDraft] = useState<string | null>(null)
  const [titleError, setTitleError] = useState('')
  const [preview, setPreview] = useState<{ id: string; text: string }>()
  const dispatchFromSavedRun = (run: Run, goal: string, goalImages?: TaskDispatch['goalImages']): TaskDispatch => {
    const engine = run.stages.find(stage => stage.engine)?.engine
    return {
      requestId: run.id,
      projectId: run.project.id,
      iterationId: run.iteration?.id,
      workspaceDirectory: run.workspaceDirectory,
      brief: run.brief ?? '',
      goal: goal || undefined,
      goalImages,
      title: explicitTaskTitle(run),
      taskType: run.taskType,
      details: run.details,
      readOnly: run.readOnly,
      approvalMode: run.approvalMode,
      engineId: engine?.id,
      templateId: run.templateId,
      apiFiles: run.apiFiles,
      apiExcluded: run.apiExcluded,
      extraResourceIds: run.extraResourceIds,
      acceptance: run.stages[0]?.acceptance,
      dueDate: run.dueDate,
      planStartDate: run.taskPlan?.startDate ?? run.dueDate,
      reviewItems: run.reviewItems?.map(({ id, text, resourceId }) => ({ id, text, resourceId })),
      start: false,
    }
  }

  async function action(action: string, body: RecordData = {}, onError: (error: string) => void = setActionError, targetId = id) {
    if (actionInFlight.current) return
    actionInFlight.current = true
    setBusyAction(action)
    setActionError('')
    try {
      const updated = action === 'unarchive' ? await setArchived(id, false) : await runAction(targetId, action, body)
      if (updated.id === id) accept(updated)
      return updated
    }
    catch (error) { onError(message(error)) }
    finally { actionInFlight.current = false; setBusyAction('') }
  }


  async function saveTitle(value: string) {
    if (!canRename || actionInFlight.current) return
    const next = value.trim()
    if (!next) { setTitleError(tr('run.enterATaskName')); return }
    if (next !== title) {
      const updated = await action('rename', { title: next }, setTitleError, titleId)
      if (!updated) return
      setConversation(current => current?.id === updated.id ? { ...current, title: updated.title,
        branches: current.branches.map(branch => branch.id === updated.id ? { ...branch, title: updated.title } : branch),
      } : current)
    }
    setTitleDraft(null)
    setTitleError('')
  }

  async function retryRun(mode?: 'handoff' | 'continue', message?: string) {
    let error = ''
    const guidance = message?.trim() && run ? { message: message.trim(), revision: revision ?? 0,
      stage: run.stageIndex, attempt: run.attempts[run.stageIndex]?.at(-1)?.number } : undefined
    const updated = await action('retry', { refreshResources, refreshPromptTemplates, mode, guidance }, value => { error = value })
    if (!updated) throw new Error(error || tr('run.retryHasNotStarted'))
    setStageOverride(null)
    setAttemptOverride(null)
    setTab('timeline')
    setRetryOpen(false)
  }

  function continueRun(reviewItem?: ReviewItem) {
    setActionError('')
    try { onContinue(run!, reviewItem, !!reviewItem && !atBranchTip) } catch (error) { setActionError(message(error)) }
  }

  async function startRun() {
    setStartError('')
    if (!await action('start', { revision }, setStartError)) return
    setStageOverride(null)
    setAttemptOverride(null)
    setTab('timeline')
  }

  async function deleteUnstarted() {
    const current = run!
    if (actionInFlight.current) return
    actionInFlight.current = true
    setBusyAction('delete')
    setActionError('')
    try {
      await request(`/runs/${encodeURIComponent(current.id)}`, 'DELETE', { revision: current.revision ?? 0 })
      back(current.project.id, current.iteration?.id)
    } catch (error) { setActionError(message(error)) }
    finally {
      actionInFlight.current = false
      setBusyAction('')
    }
  }

  async function appendGoalAndStart(goal: RichTextValue, onError: (error: string) => void) {
    const currentRun = run!
    if (actionInFlight.current) return false
    actionInFlight.current = true
    setBusyAction('start')
    setActionError('')
    setStartError('')
    try {
      const merged = mergeGoalAppend(currentRun, goal)
      if (!merged.text.trim() && !merged.images.length) {
        onError(tr('run.enterAGoalToAppend'))
        return false
      }
      const payload = await taskGoalPayload(merged)
      const updated = await request<Run>(`/runs/${encodeURIComponent(currentRun.id)}`, 'PUT',
        dispatchFromSavedRun(currentRun, payload.goal ?? '', payload.goalImages))
      accept(updated)
      try {
        const started = await runAction(currentRun.id, 'start', { revision: updated.revision })
        accept(started)
        setStageOverride(null)
        setAttemptOverride(null)
        setTab('timeline')
        return true
      } catch (error) {
        setStartError(message(error))
        return tr('run.goalUpdatedSelectStartTaskTo')
      }
    } catch (error) {
      const detail = message(error)
      onError(detail)
      setStartError(detail)
      return false
    } finally {
      actionInFlight.current = false
      setBusyAction('')
    }
  }

  async function quickContinue(goal: RichTextValue, mode: 'resume' | 'handoff', onError: (error: string) => void, implement = false) {
    const currentRun = run!
    if (actionInFlight.current) return false
    actionInFlight.current = true
    setBusyAction('continue')
    setActionError('')
    try {
      if (!goal.text.trim() && !goal.images.length) {
        onError(tr('tasks.enterATaskGoal'))
        return false
      }
      const result = await request<Run>('/runs', 'POST', {
        requestId: crypto.randomUUID(),
        projectId: currentRun.project.id,
        iterationId: currentRun.iteration?.id,
        ...await taskGoalPayload(goal),
        brief: '',
        taskType: implement && (needsWrite || ['feasibility', 'requirements'].includes(currentRun.taskType ?? ''))
          ? 'development' : currentRun.taskType ?? '',
        approvalMode: status === 'interrupted' || (implement && needsWrite) ? 'manual' : currentRun.approvalMode,
        continuation: { parentId: currentRun.id, mode, implementation: implement || undefined,
          proposalId: implement ? proposalId(currentRun, currentRun.attempts[stageIndex].at(-1)!) : undefined, write: (implement && needsWrite) || undefined },
      } satisfies TaskDispatch)
      window.location.hash = pageHash('runs', result.id)
      return true
    } catch (error) {
      onError(message(error))
      return false
    } finally {
      actionInFlight.current = false
      setBusyAction('')
    }
  }

  function discuss() {
    guidanceArea.current?.querySelector<HTMLElement>('.run-guidance [contenteditable="true"], .run-guidance input[type=text]')?.focus()
  }

  function implement(text: string) {
    if (!canImplement || busy || draftDirty) return
    const goal = resumeProposal && !run?.attempts[stageIndex]?.at(-1)?.proposal?.text
      ? implementationInstruction : implementationGoal(text)
    if (goal.length > 100_000) {
      setActionError(tr('run.proposalTooLongUseContinueTo'))
      setPreview(undefined)
      return
    }
    setPreview(undefined)
    void quickContinue({ text: goal, images: [] }, resumeProposal ? 'resume' : 'handoff', setActionError, true)
  }

  async function reviewProposal() {
    if (!canImplement || busy || draftDirty) return
    try {
      const full = await request<RunRecord>('/runs/' + encodeURIComponent(id))
      if (!('attempts' in full) || full.revision !== run?.revision) throw new Error(tr('run.taskChangedRefreshAndTryAgain'))
      const attempt = full.attempts[stageIndex]?.at(-1)
      const text = attempt?.proposal?.text ?? proposalBody(splitHandoff(attempt?.output ?? '').text)
      if (!text) throw new Error(tr('run.missingProposal'))
      if (attempt) setPreview({ id: proposalId(full, attempt), text })
    } catch (error) { setActionError(message(error)) }
  }
  return {
    actionError, setActionError, startError, setStartError,
    retryOpen, setRetryOpen, continueRetry,
    refreshResources, setRefreshResources, refreshPromptTemplates, setRefreshPromptTemplates,
    titleDraft, setTitleDraft, titleError, setTitleError, preview, setPreview,
    action, saveTitle, retryRun, continueRun, startRun, deleteUnstarted, appendGoalAndStart, quickContinue,
    discuss, implement, reviewProposal,
  }
}
