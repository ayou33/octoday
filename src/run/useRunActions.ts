import { useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Attempt, Conversation, Dispatch as TaskDispatch, Run, RunRecord, RunStatus } from '../../shared/contracts.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'
import type { ReviewItem } from '../../shared/task-review.ts'
import type { RecordData } from './log/run-text.ts'
import { proposalBody } from '../../shared/proposal.ts'
import { splitHandoff } from '../../shared/continuations.ts'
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
  onContinue: (run: Run, reviewItem?: ReviewItem, handoffOnly?: boolean) => void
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
  current?: Attempt
  stageIndex: number
  savedOutput?: string
  needsWrite: boolean
  latestResult: boolean
  hasProposal: boolean
  decision?: 'accepted' | 'rejected'
  nativeProposal?: string
  resumeProposal: boolean
  draftDirty: boolean
}

export function useRunActions({
  id, run, accept, setArchived, back, onContinue, setConversation, setStageOverride, setAttemptOverride, setTab,
  guidanceArea, busy, setBusyAction, title, titleId, canRename, atBranchTip, status, revision, current, stageIndex, savedOutput,
  needsWrite, latestResult, hasProposal, decision, nativeProposal, resumeProposal, draftDirty,
}: RunActionsOptions) {
  const [actionError, setActionError] = useState('')
  const [startError, setStartError] = useState('')
  const actionInFlight = useRef(false)
  const [refreshResources, setRefreshResources] = useState(true)
  const [refreshPromptTemplates, setRefreshPromptTemplates] = useState(false)
  const [retryOpen, setRetryOpen] = useState(false)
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
    if (!next) { setTitleError('请输入任务名称'); return }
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

  async function retryRun(mode?: 'handoff') {
    let error = ''
    const updated = await action('retry', { refreshResources, refreshPromptTemplates, mode }, value => { error = value })
    if (!updated) throw new Error(error || '重试尚未开始')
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
    if (!window.confirm(`永久删除任务「${current.title}」？此操作无法撤销。`)) return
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
        onError('请输入要追加的任务目标')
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
        return '目标已更新，请按开始任务继续'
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
        onError('请输入任务目标')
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
        continuation: { parentId: currentRun.id, mode, write: (implement && needsWrite) || undefined },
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
    if (!latestResult || busy || draftDirty) return
    const instruction = '请按上一轮已确认的方案实施。先核对当前工作区，跳过已经完成的部分，如关键前提发生变化请先说明并等待确认。'
    const goal = resumeProposal && !decision ? instruction : instruction + '\n\n## 已确认的方案\n' + text
    if (goal.length > 100_000) {
      setActionError('方案超出任务目标长度限制，请用「继续修改」指定实施范围。')
      setPreview(undefined)
      return
    }
    setPreview(undefined)
    void quickContinue({ text: goal, images: [] }, resumeProposal ? 'resume' : 'handoff', setActionError, true)
  }

  async function reviewResult() {
    if (busy) return
    if (nativeProposal && !hasProposal) return setPreview({ id, text: nativeProposal })
    if (!savedOutput) return
    let text = savedOutput
    if ((current?.output?.length ?? 0) >= 12_000) {
      try {
        const full = await request<RunRecord>('/runs/' + encodeURIComponent(id))
        if (!('attempts' in full) || full.revision !== run?.revision) throw new Error('任务已变化，请刷新后重试。')
        text = full.attempts[stageIndex]?.at(-1)?.output?.trim() ?? ''
      } catch (error) { setActionError(message(error)); return }
    }
    const body = splitHandoff(text).text
    if (!body) return setActionError('没有可实施的回复正文。')
    setPreview({ id, text: proposalBody(body) ?? body })
  }
  return {
    actionError, setActionError, startError, setStartError,
    retryOpen, setRetryOpen, refreshResources, setRefreshResources, refreshPromptTemplates, setRefreshPromptTemplates,
    titleDraft, setTitleDraft, titleError, setTitleError, preview, setPreview,
    action, saveTitle, retryRun, continueRun, startRun, deleteUnstarted, appendGoalAndStart, quickContinue,
    discuss, implement, reviewResult,
  }
}
