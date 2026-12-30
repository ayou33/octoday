import { isPolicyBlock } from '../../shared/result-blocker.ts'
import { failClosedTaskSourcePolicy, type TaskSource, type TaskSourcePolicy } from './task-sources.ts'
import { implementationGoal, isImplementation, proposalBody } from '../../shared/proposal.ts'
import { checkImplementation, linkImplementation, planDigest, PlanEvidence, recordReplyPlan } from './proposal.ts'
import { releaseAuthenticatedPages } from '../resources/authenticated.ts'
import { recordAccess } from '../../shared/task-quality.ts'
import { mayWrite, parallelCheck, scheduling, trackOverlap, type Execution } from './scheduling.ts'
import { previewDraft } from './draft-preview.ts'
import { redact, redactText } from '../security.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { apiAgentInstructions, requirePromptTemplate, runPromptTemplates } from '../prompts/templates.ts'
import { apiHistoryProtocol } from '../prompts/catalog.ts'
import { promptTemplateError } from '../../shared/prompt-templates.ts'
import type { PromptTemplateSnapshot, PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { canArchiveTask, canDeleteUnstartedTask, canEditTask, isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import type { ArchivedRun, Attempt, ContextDifference, ContextSnapshot, Dispatch, FileChange, FileChangePreview, LaunchCheckResult, ParallelCheck, Project, QueuedRunFollowup, Run, RunFollowupDelivery, RunStatus, StageSnapshot } from '../../shared/contracts.ts'
import { parallelFileWarning, retryableVerification, reviewImageId } from '../../shared/task-review.ts'
import { maxGoalImages } from '../../shared/goal-images.ts'
import type { TaskReviewWrite } from '../../shared/schemas.ts'
import { defaultTaskTitle } from '../../shared/context.ts'
import { continueRetrySource, handoffRetrySource, retryGuidanceTarget, sameSessionEngine } from '../../shared/continuations.ts'
import { sharing, usesProjectFiles } from '../../shared/task-context.ts'
import { editablePrompt, readOnlyBlocker, readOnlyWarning, withReadOnlyBoundary } from '../../shared/read-only.ts'
import { taskSupportsStrongIsolation } from '../../shared/strong-isolation.ts'
import { approvalLabels } from '../../shared/engines.ts'
import type { ApprovalMode } from '../../shared/engines.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { planDateError, taskPlanDates, taskPlanSnapshot } from '../../shared/plans.ts'
import type { PlanChange, PlanOwner } from '../storage/plan-state.ts'
import type { PlanStatus, PlanScheduleChange, TaskPlanSnapshot } from '../../shared/plans.ts'
import { findExecutable } from '../executors/local/discovery.ts'
import { compatibleSession, saveHandoff, stamp } from './continuation-context.ts'
import { forkSource } from './conversation-branches.ts'
import { sensitiveToolEvent } from '../executors/local/credential-access.ts'
import { EngineSession } from '../executors/local/session.ts'
import { DirectoryTrustRequired } from '../executors/local/directory-trust.ts'
import { engineGuides, type Provider } from '../../shared/engines.ts'
import type { EngineHooks } from '../executors/local/types.ts'
import { HttpError, errorMessage } from '../errors.ts'
import { changedWorkspaceFiles, workspaceContents } from './file-acceptance.ts'
import { fileChangePreview } from './file-preview.ts'
import { buildHandoffExport } from './handoff-export.ts'
import { checkLaunch, launchBlockers } from './launch-check.ts'
import { checkEngine } from '../executors/local/connections.ts'
import { attentionContinuations } from './task-attention.ts'
import { ModelApiSession } from '../executors/api/session.ts'
import type { ReadLocalContext } from '../executors/api/session.ts'
import { CommandProcess } from '../processes.ts'
import { projectDirectory } from '../resources/index.ts'
import type { JsonObject } from '../rpc.ts'
import { object, string } from '../rpc.ts'
import { Store } from '../storage/index.ts'
import { resolveWorkspace } from '../workspace/directories.ts'
import { requireActiveProject, workspaceIteration } from '../workspace/sharing.ts'
import { defaultSkillCatalog, SkillCatalog } from '../skills.ts'

import { contextDifference as storeContextDifference, contextSnapshot, latestContext, normalizeTask, planRun, requireActiveRun as storeActiveRun, requireEditableRun as storeEditableRun, requireRun as storeRun, requireUnarchivedRun as storeUnarchivedRun, taskIteration as storeTaskIteration } from './workflow-plan.ts'
import { effectiveApiRun, guidedIndex, preparePrompts, readRunContext } from './workflow-context.ts'
import { historyReader } from '../project-history/service.ts'
import { instructionPromptText, instructionSnapshot, taskInstructionSnapshot } from './instructions.ts'
import { observeExecution } from '../execution-efficiency/live.ts'
import type { InstructionSnapshot } from '../../shared/instructions.ts'
import { hasLocalExperienceContext, saveCorrection } from '../project-experiences.ts'
import type { ReviewCorrectionReceipt } from '../../shared/project-experiences.ts'

type Followup = QueuedRunFollowup | { text: string; seq: number; snapshot: InstructionSnapshot; delivered: Promise<boolean> }
type Control = Execution & {
  observation?: ReturnType<typeof observeExecution>
  directoryTrust?: { id: string; resolve: (approved: boolean) => void }
  approvedPlan?: { goal: string; write: boolean; evidence?: PlanEvidence }
  proposalEvidence?: { id: string; evidence: PlanEvidence }
  steering?: Set<Promise<void>>
  abort: AbortController; followups: Followup[]; agent?: EngineSession | ModelApiSession; command?: CommandProcess
  gate?: ReturnType<typeof Promise.withResolvers<'next' | 'followup'>>; done?: Promise<void>; stopTimer?: NodeJS.Timeout; turn?: number
}

const runningStatuses = new Set<RunStatus>(['running', 'waiting_input', 'waiting_approval', 'waiting_stage'])
const time = () => new Date().toISOString()
const maxRecordedFiles = 200
const maxAttemptPreviewBytes = 512 * 1024
function validateTaskPlan(dueDate: string | undefined, startDate?: string | null) {
  if (!dueDate) {
    if (startDate) throw HttpError.coded(400, 'delivery_required')
    return
  }
  const error = planDateError(taskPlanDates(startDate, dueDate))
  if (error) throw new HttpError(400, error)
}

type DispatchBinding = {
  origin: TaskSource
  persist(run:Run):void
  replay(run:Run):Run
}
type BindDispatch = {
  (store:Store,input:Dispatch):DispatchBinding|undefined
  sourcePolicy?: TaskSourcePolicy
}

export class Workflow {
  private contextKeys = new WeakMap<Attempt, string>()

  acceptsContextKey(id: string, stage: number, key: string) {
    const control = this.active.get(id)
    if (!control || control.abort.signal.aborted || control.run.stageIndex !== stage) return false
    const attempt = control.run.attempts[stage]?.at(-1)
    return attempt?.status === 'running' && this.contextKeys.get(attempt) === key
  }

  readProjectHistory(id: string, stage: number, key: string, request: unknown) {
    const control = this.active.get(id)
    if (!control) throw HttpError.coded(401, 'local_only')
    return historyReader(this.store, { run: control.run, api: false,
      active: () => this.acceptsContextKey(id, stage, key) })(request)
  }

  private active = new Map<string, Control>()

  executionReviews() {
    const reviews = []
    for (const [id, control] of this.active) {
      if (control.abort.signal.aborted) continue
      try {
        const item = control.observation?.review()
        if (!item || item.turn !== control.turn) continue
        const run = this.requireActiveRun(id)
        reviews.push({ id, turn: item.turn, reviewId: item.reviewId, title: run.title })
      } catch { /* Archived or no longer available. */ }
    }
    return reviews
  }

  executionObservation(id: string, change?: { turn: number; enabled: boolean } | { turn: number; dismiss: string }) {
    this.requireActiveRun(id)
    const control = this.active.get(id)
    const observation = control?.observation
    if (!observation || control?.abort.signal.aborted) return null
    if (change) {
      if (control?.turn !== change.turn) throw HttpError.coded(409, 'round_changed')
      if ('dismiss' in change) {
        if (!observation.dismiss(change.dismiss)) throw HttpError.coded(409, 'round_changed')
      } else observation.setEnabled(change.enabled)
    }
    return observation.snapshot()
  }
  private closing = false
  readonly store: Store
  private preferences: () => Preferences
  private origin: () => string
  private skills: SkillCatalog
  private bindDispatch?: BindDispatch
  private sourcePolicy: TaskSourcePolicy

  constructor(store: Store, preferences: () => Preferences, origin: () => string, skills?: SkillCatalog, bindDispatch?: BindDispatch, sourcePolicy?: TaskSourcePolicy) {
    this.bindDispatch = bindDispatch
    this.store = store
    this.preferences = preferences
    this.origin = origin
    this.skills = skills ?? defaultSkillCatalog
    this.sourcePolicy = sourcePolicy ?? bindDispatch?.sourcePolicy ?? failClosedTaskSourcePolicy
  }

  private async taskSnapshot(project: Project, text: string | undefined, stages: readonly StageSnapshot[], apiFiles?: boolean,
    images: readonly { offset: number }[] = []) {
    const skills = await this.skills.forProject(this.store, project)
    return taskInstructionSnapshot(this.store, project, text, skills, stages, apiFiles, images)
  }

  private taskSourceSnapshot(source: TaskSource, text: string | undefined, project: Project,
    stages: readonly StageSnapshot[], apiFiles?: boolean, images: readonly { offset: number }[] = []) {
    return this.sourcePolicy.snapshot({ store: this.store, source, text, images, project, stages, apiFiles })
  }

  private async followupSnapshot(run: Run, text: string, stage: StageSnapshot | undefined, apiFiles?: boolean) {
    const project = run.project
    if (run.collaboration) return this.sourcePolicy.followup(text)
    const skills = await this.skills.forProject(this.store, project)
    return instructionSnapshot(this.store, project, text, skills, stage ? [stage] : [], apiFiles)
  }

  hasWork() {
    return [...this.active.values()].some(control => !terminalStatuses.has(control.run.status)) || this.store.hasQueuedRuns()
  }

  async waitForCleanup() { await Promise.allSettled([...this.active.values()].map(control => control.done)) }

  hasProjectCleanup(projectId: string) {
    return [...this.active.values()].some(control => control.run.project.id === projectId)
  }

  hasIterationCleanup(iterationId: string) {
    return [...this.active.values()].some(control => control.run.iteration?.id === iterationId)
  }

  requireRun(id: string) {
    return storeRun(this.store, id)
  }

  requireUnarchivedRun(id: string) {
    return storeUnarchivedRun(this.store, id)
  }

  requireActiveRun(id: string) {
    return storeActiveRun(this.store, id)
  }

  private taskIteration(projectId: string, id?: string) {
    return storeTaskIteration(this.store, projectId, id)
  }

  private requireEditableRun(id: string) {
    return storeEditableRun(this.store, id)
  }

  private requireFailedReview(parent: Run, itemId: string) {
    const item = parent.reviewItems?.find(item => item.id === itemId)
    if (parent.status !== 'succeeded' || item?.review?.status !== 'failed') {
      throw HttpError.coded(409, 'review_changed')
    }
    if (attentionContinuations(this.store, parent.id).some(child => child.continuation?.reviewItemId === itemId)) {
      throw HttpError.coded(409, 'review_continued')
    }
    return { ...item, review: item.review }
  }

  rename(id: string, title: string) {
    const stored = this.requireUnarchivedRun(id)
    const run = this.active.get(id)?.run ?? stored
    if (this.store.getConfig('projects', run.project.id)?.archivedAt) throw HttpError.coded(409, 'project_archived')
    if (run.iteration && this.store.getConfig('iterations', run.iteration.id)?.archivedAt) throw HttpError.coded(409, 'iteration_archived')
    if (title !== run.title) this.store.saveRunTitle(run, title)
  }

  private taskPlanOwner(id: string) {
    const stored = this.requireUnarchivedRun(id)
    const run = this.active.get(id)?.run ?? stored
    if (run.iteration || run.continuation || this.store.runRootId(id) !== id) throw HttpError.coded(409, 'direct_conversation')
    const project = this.store.getConfig('projects', run.project.id)
    if (!project || project.archivedAt) throw HttpError.coded(409, 'task_project_archived')
    return run
  }

  setPlanStatus(kind: PlanOwner, id: string, status: PlanStatus, expected?: PlanStatus, change: PlanChange = { source: 'manual' }) {
    if (kind === 'iterations') {
      const item = this.store.getConfig('iterations', id)
      if (!item) throw HttpError.coded(404, 'iteration_missing')
      const previous = item.planStatus ?? item.schedule?.status ?? 'planned'
      if (expected && previous !== expected) throw HttpError.coded(409, 'schedule_changed')
      if (previous !== status) this.store.saveIteration(item, id, change, status)
    } else {
      const root = this.taskPlanOwner(id)
      const previous = root.planStatus ?? root.taskPlan?.status ?? 'planned'
      if (expected && previous !== expected) throw HttpError.coded(409, 'task_schedule_changed')
      if (previous !== status) {
        const { dueDate, taskPlan, title, hasCustomTitle } = root
        this.store.saveRunPlan(root, { dueDate, taskPlan, title, hasCustomTitle }, status, change)
      }
    }
  }

  private beginPlan(run: Run, source: PlanChange['source']) {
    const rootId = this.store.runRootId(run.id)
    if (!rootId) return
    const root = this.active.get(rootId)?.run ?? this.store.getRun(rootId)
    if (!root || root.archivedAt || run.archivedAt) return
    const project = this.store.getConfig('projects', root.project.id)
    if (!project || project.archivedAt) return
    const change = { source, runId: run.id }
    if (root.iteration) {
      const iteration = this.store.getConfig('iterations', root.iteration.id)
      if (iteration && !iteration.archivedAt) this.setPlanStatus('iterations', iteration.id, 'in-progress', undefined, change)
    } else this.setPlanStatus('tasks', rootId, 'in-progress', undefined, change)
  }

  private requireCurrentTaskPlan(run: Run, expected: TaskPlanSnapshot) {
    const current = taskPlanSnapshot(run)
    if (!current || current.startDate !== expected.startDate || current.endDate !== expected.endDate ||
      current.status !== expected.status || current.notes !== expected.notes || current.postponementNote !== expected.postponementNote) {
      throw HttpError.coded(409, 'task_schedule_changed')
    }
  }

  updateTaskPlan(id: string, patch: PlanScheduleChange, createForProject?: string, expected?: TaskPlanSnapshot, expectedStatus?: PlanStatus) {
    const run = this.taskPlanOwner(id)
    if (expectedStatus && expectedStatus !== (run.planStatus ?? 'planned')) throw HttpError.coded(409, 'task_schedule_changed')
    if (expected) this.requireCurrentTaskPlan(run, expected)
    if (createForProject !== undefined) {
      if (run.project.id !== createForProject) throw HttpError.coded(409, 'task_project_changed')
      if (run.dueDate) throw HttpError.coded(409, 'task_scheduled')
    } else if (!run.dueDate) throw HttpError.coded(409, 'task_schedule_missing')
    const { name, startDate, endDate, ...metadata } = patch
    const selectedStart = startDate ?? run.taskPlan?.startDate ?? (endDate && endDate !== run.dueDate ? run.dueDate : undefined)
    const dueDate = endDate ?? run.dueDate
    if (!dueDate) throw HttpError.coded(400, 'delivery_required')
    const dates = taskPlanDates(selectedStart, dueDate)
    validateTaskPlan(dates.endDate, dates.startDate)
    this.store.saveRunPlan(run, {
      title: name ?? run.title, hasCustomTitle: name ? true : run.hasCustomTitle, dueDate: dates.endDate,
      taskPlan: { ...(createForProject === undefined && run.taskPlan), ...metadata, startDate: selectedStart },
    })
    return run
  }

  removeTaskPlan(id: string, expected: TaskPlanSnapshot) {
    const run = this.taskPlanOwner(id)
    if (!run.dueDate && !run.taskPlan) return run
    this.requireCurrentTaskPlan(run, expected)
    this.store.saveRunPlan(run, { title: run.title, hasCustomTitle: run.hasCustomTitle, dueDate: undefined, taskPlan: undefined })
    return run
  }

  recover() {
    for (const run of this.store.unfinishedRuns()) {
      this.endRun(run, 'interrupted', '服务已重启，可手动重试当前阶段')
    }
  }

  private async dispatchTarget(input: Dispatch, parent?: Run) {
    const project = this.store.getConfig('projects', input.projectId)
    const template = input.templateId ? this.store.getConfig('templates', input.templateId) : undefined
    if (!project) throw HttpError.coded(404, 'selected_project_deleted')
    if (project.archivedAt) throw HttpError.coded(409, 'project_archived')
    if (input.templateId && !template) throw HttpError.coded(404, 'pipeline_deleted')
    const selectedWorkspace = input.workspaceDirectory ?? parent?.workspaceDirectory
    project.directory = selectedWorkspace ? await resolveWorkspace(project, selectedWorkspace) : await projectDirectory(project.directory)
    const iterationId = input.iterationId === undefined && selectedWorkspace && !parent
      ? workspaceIteration(this.store, project.id, project.directory) : input.iterationId ?? undefined
    return { project, template, selectedWorkspace, iteration: this.taskIteration(project.id, iterationId), iterationId }
  }

  async previewNewTask(input: Dispatch, stageIndex: number) {
    const target = await this.dispatchTarget(input)
    const skills = await this.skills.forProject(this.store, target.project)
    return previewDraft(this.store, this.preferences(), this.origin, input, target, stageIndex, skills, this.sourcePolicy)
  }

  async checkNewLaunch(input: Dispatch): Promise<LaunchCheckResult> {
    input = normalizeTask(input)
    const { project, template, iteration, iterationId } = await this.dispatchTarget(input)
    const { catalog, resources, stages, taskType } = await planRun(this.store, this.preferences(), { ...input, iterationId }, project, template)
    if (input.firstReadOnly) {
      const engine = stages[0].engine
      if (!engine || isApiExecutor(engine)) throw HttpError.coded(400, 'readonly_required')
      const status = { firstReadOnlyHealth: await checkEngine(engine, project.directory, catalog.accounts.map(account => account.secretEnv), false, project.id) }
      const warning = readOnlyWarning(engine)
      return { directory: project.directory, ...status, checked: [], skipped: 0, warnings: warning ? [warning] : [],
        stages: [{ name: stages[0].name, executor: engine.name, mode: engine.mode, approval: engine.approvalMode, acceptance: '查看输出' }] }
    }
    return checkLaunch(this.store, { ...input, taskType, project, iteration, stages, resources, accounts: catalog.accounts })
  }

  private async savedLaunchTarget(run: Run) {
    const latest = latestContext(this.store, run)
    if (latest.project.archivedAt) throw HttpError.coded(409, 'project_archived')
    if (latest.iteration?.archivedAt) throw HttpError.coded(409, 'iteration_archived')
    const directory = run.workspaceDirectory ? await resolveWorkspace(this.store.getConfig('projects', run.project.id)!, run.workspaceDirectory)
      : await projectDirectory(latest.project.directory)
    return { latest, project: { ...latest.project, directory } }
  }

  private async requireLaunchReady(stages: StageSnapshot[], strongIsolation = false) {
    if (strongIsolation && !taskSupportsStrongIsolation(stages)) throw HttpError.coded(409, 'strong_isolation_unavailable')
    const blockers = await launchBlockers(this.store, stages)
    if (blockers.length) throw new HttpError(409, blockers)
  }

  async checkSavedLaunch(id: string) {
    const run = this.requireEditableRun(id)
    const { latest, project } = await this.savedLaunchTarget(run)
    return checkLaunch(this.store, { ...run, ...latest, project })
  }

  async dispatch(input: Dispatch) {
    if (this.closing) throw HttpError.coded(503, 'shutdown')
    const link = this.bindDispatch?.(this.store, input)
    if (input.collaborationSource && !link) throw HttpError.coded(409,'continuation_source')
    const existing = this.store.getRun(input.requestId)
    if (existing) return link ? link.replay(existing) : existing
    const parent = input.continuation && this.requireUnarchivedRun(input.continuation.parentId)
    if (parent && input.continuation?.implementation) {
      const attempt = checkImplementation(parent, input)
      if (attempt.implementationRunId) return this.requireRun(attempt.implementationRunId)
      if (!attempt.proposal) {
        const prior = this.store.conversationRuns(this.store.runRootId(parent.id) ?? parent.id)
          .find(item => item.continuation?.parentId === parent.id && isImplementation(item))
        if (prior) return prior
      }
    }
    const { project, template, selectedWorkspace, iteration, iterationId } = await this.dispatchTarget(input, parent)
    if (input.continuation?.write && template) throw HttpError.coded(400, 'write_direct')
    input = normalizeTask({ ...input, iterationId, apiFiles: input.apiFiles ?? parent?.apiFiles,
      strongIsolation: input.strongIsolation ?? parent?.strongIsolation }, parent?.readOnly)
    const { readOnly, strongIsolation } = input
    if (parent && (!['succeeded', 'interrupted', 'stopped'].includes(parent.status) || parent.project.id !== project.id || parent.iteration?.id !== iteration?.id)) {
      throw HttpError.coded(400, 'continuation_source')
    }
    const { catalog, resources, taskType, stages } = await planRun(this.store, this.preferences(), input, project, template, parent)
    if (parent && input.continuation?.mode === 'resume' && (template || !compatibleSession(parent, project.directory, stages[0]))) {
      throw HttpError.coded(400, 'resume_settings')
    }
    if (parent && input.continuation?.mode === 'fork' && (template || !forkSource(this.store, parent, project.directory, stages[0], input.continuation.turn))) {
      throw HttpError.coded(409, 'fork_unavailable')
    }
    if (input.start !== false) await this.requireLaunchReady(stages, strongIsolation)
    const duplicate = this.store.getRun(input.requestId)
    if (duplicate) return duplicate
    if (this.closing) throw HttpError.coded(503, 'shutdown')
    requireActiveProject(this.store, project.id)
    const currentParent = parent && this.requireUnarchivedRun(parent.id)
    let reviewItems: Run['reviewItems'] = input.reviewItems
    let goalImages = input.goalImages
    const reviewItemId = input.continuation?.reviewItemId
    if (reviewItemId) {
      if (!currentParent) throw HttpError.coded(400, 'review_source')
      const item = this.requireFailedReview(currentParent, reviewItemId)
      reviewItems = [{ id: item.id, text: item.text, resourceId: item.resourceId }]
      if (input.continuation?.includeReviewScreenshot) {
        if (!item.review.screenshot) throw HttpError.coded(409, 'screenshot_changed')
        if ((goalImages?.length ?? 0) >= maxGoalImages) throw HttpError.coded(400, 'task_image_limit')
        const { mimeType, bytes } = this.store.goalImage(currentParent.id, reviewImageId(item.id))
        goalImages = [...goalImages ?? [], { id: randomUUID(), offset: input.goal?.length ?? 0, content: { mimeType, data: bytes.toString('base64') } }]
      }
    }
    const dueDate = parent || iterationId ? undefined : input.dueDate ?? undefined
    const planStartDate = parent || iterationId ? undefined : input.planStartDate ?? undefined
    validateTaskPlan(dueDate, planStartDate)
    const apiFiles = input.apiFiles ?? parent?.apiFiles
    const collaboration = link?.origin ?? (parent?.collaboration && this.sourcePolicy.derive(parent.collaboration, input.continuation?.mode === 'fork' ? 'branch' : 'continuation'))
    const instructionSnapshot = collaboration
      ? await this.taskSourceSnapshot(collaboration, input.goal, project, stages, apiFiles, goalImages)
      : await this.taskSnapshot(project, input.goal, stages, apiFiles, goalImages)
    const duplicateAfterSnapshot = this.store.getRun(input.requestId)
    if (duplicateAfterSnapshot) return link ? link.replay(duplicateAfterSnapshot) : duplicateAfterSnapshot
    if (this.closing) throw HttpError.coded(503, 'shutdown')
    const run: Run = {
      id: input.requestId, title: input.title || defaultTaskTitle(input.goal), hasCustomTitle: !!input.title, brief: input.brief,
      dueDate, taskPlan: planStartDate ? { startDate: planStartDate } : undefined,
      goalImages: goalImages?.map(({ id, offset }) => ({ id, offset })), reviewItems,
      goal: input.goal, instructionSnapshot, collaboration,
      taskType, details: input.details, approvalMode: input.approvalMode, project, readOnly,
      strongIsolation: strongIsolation || undefined,
      iteration: this.taskIteration(project.id, iterationId), templateName: template?.name ?? '', templateId: template?.id, stages, resources,
      workspaceDirectory: selectedWorkspace ? project.directory : undefined,
      apiFiles, apiExcluded: input.apiExcluded ?? parent?.apiExcluded,
      extraResourceIds: readOnly ? undefined : input.extraResourceIds ?? parent?.extraResourceIds,
      continuation: parent && input.continuation ? { ...input.continuation, parentTitle: parent.title } : undefined,
      accounts: catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id)),
      started: input.start !== false,
      promptTemplates: input.start !== false ? runPromptTemplates(this.store, project.id, taskType) : undefined,
      status: input.start === false ? 'saved' : 'queued', stageIndex: 0, attempts: stages.map(() => []), pending: [], createdAt: time(), updatedAt: time(),
    }
    if (parent && input.continuation?.implementation) {
      // Reload after the async snapshot so concurrent submissions observe the first claim.
      const claimedParent = this.requireUnarchivedRun(parent.id)
      const attempt = checkImplementation(claimedParent, input)
      if (attempt.implementationRunId) return this.requireRun(attempt.implementationRunId)
      linkImplementation(claimedParent, run)
      this.store.saveImplementation(claimedParent, run)
    } else this.store.saveRun(run, false, false, goalImages, link?.persist)
    if (input.start === false) {
      this.store.append(run, 'system', '任务已保存', { text: '尚未开始执行，可在任务页开始' })
      return this.requireRun(run.id)
    }
    this.pump()
    return this.requireRun(run.id)
  }

  async update(id: string, input: Dispatch) {
    if (this.closing) throw HttpError.coded(503, 'shutdown')
    const run = this.requireEditableRun(id)
    const project = this.store.getConfig('projects', input.projectId)
    if (!project) throw HttpError.coded(404, 'selected_project_deleted')
    if (project.archivedAt) throw HttpError.coded(409, 'project_archived')
    const template = input.templateId ? this.store.getConfig('templates', input.templateId) : undefined
    if (input.templateId && !template) throw HttpError.coded(404, 'pipeline_deleted')
    const iterationId = input.iterationId ?? undefined
    this.taskIteration(project.id, iterationId)
    if (run.continuation && (input.projectId !== run.project.id || iterationId !== run.iteration?.id)) {
      throw HttpError.coded(400, 'continuation_scope')
    }
    const selectedWorkspace = input.workspaceDirectory ?? (project.id === run.project.id ? run.workspaceDirectory : undefined)
    project.directory = selectedWorkspace ? await resolveWorkspace(project, selectedWorkspace) : await projectDirectory(project.directory)
    if (run.continuation?.write && template) throw HttpError.coded(400, 'write_direct')
    if (input.firstReadOnly) throw HttpError.coded(400, 'quick_direct')
    if (input.readOnly && run.continuation?.write) throw HttpError.coded(400, 'write_readonly')
    if (run.continuation && run.readOnly && input.readOnly === false) throw HttpError.coded(400, 'write_session')
    const readOnly = input.readOnly ?? run.readOnly
    const strongIsolation = input.strongIsolation ?? run.strongIsolation
    input = normalizeTask({ ...input, readOnly, continuation: run.continuation,
      approvalMode: input.approvalMode ?? (run.readOnly ? 'manual' : undefined), strongIsolation })
    const parent = run.continuation?.write ? this.requireUnarchivedRun(run.continuation.parentId) : undefined
    const { catalog, resources, taskType, stages } = await planRun(this.store, this.preferences(), { ...input, continuation: parent ? run.continuation : undefined }, project, template, parent)
    if (this.requireEditableRun(id).revision !== run.revision) throw HttpError.coded(409, 'task_status_changed')
    requireActiveProject(this.store, project.id)
    const sameTemplate = run.templateId ? run.templateId === template?.id : run.templateName === (template?.name ?? '')
    if (sameTemplate) for (const [index, stage] of stages.entries()) {
      const prior = run.stages[index]
      if (stage.engine && prior?.kind === stage.kind && (!template || prior.name === stage.name)) stage.promptOverride = prior.promptOverride
    }
    const directPlan = !run.continuation && !iterationId
    const dueDate = directPlan ? (input.dueDate === undefined ? run.dueDate : input.dueDate ?? undefined) : undefined
    const retainedStart = run.taskPlan?.startDate ?? (dueDate !== run.dueDate ? run.dueDate : undefined)
    const planStartDate = directPlan && dueDate
      ? (input.planStartDate === undefined ? retainedStart : input.planStartDate ?? undefined) : undefined
    if (directPlan) validateTaskPlan(dueDate, planStartDate ?? input.planStartDate)
    const taskPlan = dueDate && (run.taskPlan || planStartDate || run.planStatus)
      ? { ...run.taskPlan, startDate: planStartDate, status: run.planStatus ?? run.taskPlan?.status } : undefined
    const collaboration = run.collaboration && (run.goal === input.goal ? run.collaboration :
      this.sourcePolicy.rewrite(run.collaboration, run.goal ?? '', input.goal ?? ''))
    const nextImages = input.goalImages ?? run.goalImages
    const instructionSnapshot = collaboration
      ? await this.taskSourceSnapshot(collaboration, input.goal, project, stages, input.apiFiles, nextImages)
      : await this.taskSnapshot(project, input.goal, stages, input.apiFiles, nextImages)
    if (this.requireEditableRun(id).revision !== run.revision) throw HttpError.coded(409, 'task_status_changed')
    requireActiveProject(this.store, project.id)
    const updated: Run = {
      ...run, readOnly, strongIsolation: strongIsolation || undefined, title: input.title || defaultTaskTitle(input.goal), hasCustomTitle: !!input.title,
      dueDate, taskPlan,
      brief: input.brief, goal: input.goal, instructionSnapshot, collaboration,
      taskType, details: input.details, approvalMode: input.approvalMode,
      goalImages: input.goalImages?.map(({ id, offset }) => ({ id, offset })) ?? run.goalImages,
      reviewItems: run.continuation?.reviewItemId ? run.reviewItems : input.reviewItems ?? run.reviewItems,
      apiFiles: input.apiFiles, apiExcluded: input.apiExcluded, extraResourceIds: readOnly ? undefined : input.extraResourceIds ?? run.extraResourceIds,
      savedContext: run.savedContext ?? contextSnapshot(run),
      project, iteration: this.taskIteration(project.id, iterationId), templateName: template?.name ?? '', templateId: template?.id,
      workspaceDirectory: selectedWorkspace ? project.directory : undefined,
      stages, resources, pending: [], error: undefined,
      accounts: catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id)),
    }
    this.store.saveRun(updated, true, true, input.goalImages)
    this.store.append(updated, 'system', '任务已更新', { text: '任务配置已更新，尚未开始执行' })
    return this.requireRun(updated.id)
  }

  review(id: string, itemId: string, input: TaskReviewWrite) {
    const run = this.requireActiveRun(id)
    if (run.status !== 'succeeded' || input.revision !== (run.revision ?? 0)) {
      throw HttpError.coded(409, 'acceptance_changed')
    }
    const item = run.reviewItems?.find(item => item.id === itemId)
    if (!item) throw HttpError.coded(404, 'review_missing')
    if (attentionContinuations(this.store, run.id).some(child => child.continuation?.reviewItemId === itemId)) {
      throw HttpError.coded(409, 'review_current')
    }
    const evidence = input.evidence
    if (evidence) {
      const attempt = run.attempts[evidence.stage]?.find(attempt => attempt.number === evidence.attempt)
      const valid = evidence.kind === 'test' ? !!attempt?.test
        : attempt?.fileChanges?.files.some(file => file.path === evidence.path) ?? attempt?.acceptance?.files?.includes(evidence.path)
      if (!valid) throw HttpError.coded(400, 'attempt_evidence_missing')
    }
    const screenshot = input.screenshot === null ? undefined : input.screenshot ? true : item.review?.screenshot
    const first = item.review?.first ?? ((!item.review || item.review.status === 'pending') && input.status !== 'pending' ? input.status : undefined)
    if (input.correction && (input.status !== 'failed' || !input.cause || input.cause === 'addition')) {
      throw HttpError.coded(400, 'correction_reason')
    }
    const cause = input.status === 'failed' ? input.cause : item.review?.cause
    item.review = { ...(first && { first }), ...(cause && { cause }), status: input.status, note: input.note, evidence, screenshot }
    const correction = input.correction
    const reviewCorrection = this.store.saveReview(run, itemId, input.screenshot,
      correction ? () => saveCorrection(this.store, run, itemId, correction) : undefined) as ReviewCorrectionReceipt | undefined
    return { run: this.requireRun(run.id), ...(reviewCorrection && { correction: { ...reviewCorrection, reviewItemId: itemId } }) }
  }

  requirePromptStage(id: string, stageIndex: number) {
    const run = this.requireEditableRun(id)
    const stage = run.stages[stageIndex]
    if (!stage) throw HttpError.coded(404, 'stage_missing')
    if (!stage.engine) throw HttpError.coded(409, 'stage_prompt_missing')
    return { run, stage }
  }

  private pendingRetry(run: Run, stageIndex: number) {
    if (stageIndex !== run.stageIndex) return {}
    const previous = run.attempts[stageIndex]?.at(-1)
    if (!previous) return {}
    const resumeAttempt = run.nextRetryResume?.attempt === previous.number ? previous : undefined
    const guidance = run.nextRetryGuidance
    // Older queued continuations stored the message with the resume marker.
    const retryMessage = guidance?.stage === stageIndex && guidance.attempt === previous.number
      ? guidance.message : resumeAttempt ? run.nextRetryResume?.message : undefined
    return { resumeAttempt, retryMessage }
  }

  async previewPrompt(id: string, stageIndex: number) {
    const { run, stage } = this.requirePromptStage(id, stageIndex)
    const latest = latestContext(this.store, run)
    const instructionSnapshot = canEditTask(run)
      ? run.collaboration
        ? await this.taskSourceSnapshot(run.collaboration, run.goal, run.project, run.stages, run.apiFiles, run.goalImages)
        : await this.taskSnapshot({ ...latest.project, directory: run.project.directory }, run.goal, latest.stages, run.apiFiles, run.goalImages)
      : run.instructionSnapshot
    const { resumeAttempt, retryMessage } = this.pendingRetry(run, stageIndex)
    const { freshAssembly, resumePrompt, resumeContext, useResume, parent, shareHandoff } = await preparePrompts(this.store, this.origin,
      { ...run, ...latest, stageIndex, instructionSnapshot }, latest.stages[stageIndex], AbortSignal.timeout(15_000),
      stage.kind === 'test' ? '测试执行后提供结果。' : undefined, true, false, undefined, resumeAttempt, retryMessage,
    )
    if (this.requireEditableRun(id).revision !== run.revision) throw HttpError.coded(409, 'prompt_changed')
    if (!stage.promptOverride && useResume && resumePrompt) return { text: resumePrompt, edited: false, context: resumeContext }
    const result = freshAssembly(parent, shareHandoff)
    return { ...result, text: stage.promptOverride ? withReadOnlyBoundary(run, stage.promptOverride) : result.text, edited: !!stage.promptOverride }
  }

  async desktopPrompt(id: string, stageIndex: number) {
    const run = this.requireUnarchivedRun(id)
    const editable = canEditTask(run)
    const latest = editable ? latestContext(this.store, run) : undefined
    const instructionSnapshot = latest
      ? run.collaboration
        ? await this.taskSourceSnapshot(run.collaboration, run.goal, run.project, run.stages, run.apiFiles, run.goalImages)
        : await this.taskSnapshot({ ...latest.project, directory: run.project.directory }, run.goal, latest.stages, run.apiFiles, run.goalImages)
      : undefined
    const snapshot = latest
      ? { ...run, ...latest, stageIndex, instructionSnapshot }
      : { ...run, stageIndex }
    const stage = snapshot.stages[stageIndex]
    if (!stage) throw HttpError.coded(404, 'stage_missing')
    const { freshPrompt, parent, shareHandoff } = await preparePrompts(this.store, this.origin,
      snapshot, stage, AbortSignal.timeout(15_000), undefined, true, true,
    )
    if (this.requireUnarchivedRun(id).revision !== run.revision && canEditTask(run)) {
      throw HttpError.coded(409, 'copy_changed')
    }
    return { text: freshPrompt(parent, shareHandoff) }
  }

  async previewTemplate(id: string, stageIndex: number, attemptNumber: number, templateId: string, body: string) {
    const run = this.requireUnarchivedRun(id)
    const stage = run.stages[stageIndex]
    const attempt = run.attempts[stageIndex]?.[attemptNumber - 1]
    const version = attempt?.promptTemplates?.[templateId]
    if (!stage?.engine || !attempt || !version) throw HttpError.coded(404, 'attempt_template_missing')
    const error = promptTemplateError(requirePromptTemplate(templateId), body)
    if (error) throw new HttpError(400, error)
    const draft = { ...version, body }
    if (templateId === 'api-agent') {
      const apiRun = effectiveApiRun(this.store, run)
      return { text: apiAgentInstructions(draft, {
        files: usesProjectFiles(apiRun.project, apiRun), readOnly: stage.kind === 'test' || stage.engine.mode !== 'agent',
      }) + '\n' + apiHistoryProtocol }
    }
    const templates = { ...run.promptTemplates, ...attempt.promptTemplates, [templateId]: draft }
    const test = stage.kind === 'test' ? JSON.stringify({ code: attempt.test?.code }) : undefined
    const { freshPrompt, resumePrompt, parent, shareHandoff } = await preparePrompts(this.store, this.origin,
      { ...run, stageIndex }, stage, AbortSignal.timeout(15_000), test, true, false, templates)
    if (this.requireUnarchivedRun(id).revision !== run.revision) throw HttpError.coded(409, 'preview_changed')
    const text = attempt.promptTemplateId === 'task-resume' ? resumePrompt : freshPrompt(parent, shareHandoff)
    if (!text) throw HttpError.coded(409, 'session_changed')
    return { text }
  }

  async handoffExport(id: string, includeSensitive: boolean) {
    const run = this.requireUnarchivedRun(id)
    let context: ContextSnapshot = run
    let source = '任务上下文快照（项目或迭代已删除）'
    try {
      context = latestContext(this.store, run)
      source = '导出时的项目与迭代配置'
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 409) throw error
    }
    const result = await buildHandoffExport(run, context, source, includeSensitive)
    this.requireUnarchivedRun(id)
    return redact(result)
  }

  updatePrompt(id: string, stageIndex: number, text: string | null, revision?: number) {
    const { run, stage } = this.requirePromptStage(id, stageIndex)
    if (revision !== undefined && revision !== (run.revision ?? 0)) throw HttpError.coded(409, 'editor_changed')
    stage.promptOverride = text === null ? undefined : editablePrompt(run, text) || undefined
    this.store.saveRun(run, true)
    return run
  }

  contextDifference(id: string): ContextDifference {
    return storeContextDifference(this.store, id)
  }

  async start(id: string, expectedRevision?: number) {
    const control = this.active.get(id)
    if (control) throw HttpError.coded(409, 'task_running')
    const run = this.requireRun(id)
    if (run.status !== 'saved') throw HttpError.coded(409, 'start_unavailable')
    if (expectedRevision !== undefined && expectedRevision !== run.revision) throw HttpError.coded(409, 'context_changed')
    const { latest, project } = await this.savedLaunchTarget(run)
    await this.requireLaunchReady(latest.stages, run.strongIsolation)
    if (this.requireEditableRun(id).revision !== run.revision || JSON.stringify(latest) !== JSON.stringify(latestContext(this.store, run))) {
      throw HttpError.coded(409, 'materials_changed')
    }
    if (this.closing) throw HttpError.coded(503, 'shutdown')
    const instructionSnapshot = run.collaboration
      ? await this.taskSourceSnapshot(run.collaboration, run.goal, run.project, run.stages, run.apiFiles, run.goalImages)
      : await this.taskSnapshot(project, run.goal, latest.stages, run.apiFiles, run.goalImages)
    if (this.requireEditableRun(id).revision !== run.revision || JSON.stringify(latest) !== JSON.stringify(latestContext(this.store, run))) {
      throw HttpError.coded(409, 'materials_changed')
    }
    if (this.closing) throw HttpError.coded(503, 'shutdown')
    if (run.continuation?.reviewItemId) {
      this.requireFailedReview(this.requireUnarchivedRun(run.continuation.parentId), run.continuation.reviewItemId)
    }
    run.savedContext ??= contextSnapshot(run)
    Object.assign(run, latest, { project })
    run.instructionSnapshot = instructionSnapshot
    run.promptTemplates = runPromptTemplates(this.store, run.project.id, run.taskType)
    run.started = true
    run.status = 'queued'
    this.store.saveRun(run, true)
    this.store.append(run, 'system', '任务已加入队列', { text: '等待可用工作目录后开始' })
    this.pump()
  }

  private launch(run: Run, sessionKey?: string) {
    const control: Control = { run, executionId: randomUUID(), sessionKey, abort: new AbortController(), followups: [] }
    this.active.set(run.id, control)
    const observation = control.observation = observeExecution(run, Date.now, () => this.store.changes.notify('executionReviews'))
    const unsubscribe = this.store.subscribe(run.id, event => {
      if (event.kind === 'agent_item' || event.kind === 'state' || event.kind === 'turn') {
        observation.record(event, !this.store.db.isTransaction)
      }
    })
    control.done = this.execute(control).finally(() => {
      unsubscribe()
      observation.dispose()
      delete control.observation
      this.active.delete(run.id)
      this.pump()
    })
  }

  private pump() {
    if (this.closing) return
    for (const run of this.store.queuedRuns()) {
      if (this.active.has(run.id)) continue
      const { sessionKey, sessionBusy, conflicts } = scheduling(this.store, run, this.active.values())
      if (!sessionBusy && !conflicts.length) this.launch(run, sessionKey)
    }
  }

  runNow(id: string, confirmation?: string): ParallelCheck {
    const run = this.requireUnarchivedRun(id)
    if (this.closing || run.status !== 'queued' || this.active.has(id)) throw HttpError.coded(409, 'queue_removed')
    if (run.strongIsolation && !taskSupportsStrongIsolation(run.stages)) throw HttpError.coded(409, 'strong_isolation_unavailable')
    const { sessionKey, sessionBusy, conflicts } = scheduling(this.store, run, this.active.values())
    if (sessionBusy) throw HttpError.coded(409, 'session_busy')
    if (conflicts.length) {
      const check = parallelCheck(run, conflicts)
      if (confirmation !== check.confirmation) return check
      run.forcedParallel = true
      this.store.append(run, 'system', '手动并行执行', {
        text: '已确认与以下任务并行执行：' + conflicts.map(item => item.run.title).join('、'),
        runIds: conflicts.map(item => item.run.id),
      })
    }
    this.launch(run, sessionKey)
    return { conflicts: [] }
  }

  private save(run: Run, status?: RunStatus) {
    if (status) run.status = status
    this.store.saveRun(run)
  }

  private runDuration(run: Run) {
    const attempts = run.attempts.flat()
    if (!attempts.length) return undefined
    return attempts.reduce((total, attempt) => {
      const end = attempt.endedAt ?? run.updatedAt
      return total + Math.max(0, Date.parse(end) - Date.parse(attempt.startedAt))
    }, 0)
  }

  private endRun(run: Run, status: 'failed' | 'stopped' | 'interrupted', error?: string) {
    if (status === 'interrupted') {
      const followups = [...run.recovery?.followups ?? [], ...run.queuedFollowups ?? []]
      const unconfirmed = [...run.recovery?.unconfirmed ?? []]
      if (run.sendingFollowup) unconfirmed.push(run.sendingFollowup)
      run.recovery = { status: run.status === 'stopping' ? run.recovery?.status ?? run.status : run.status,
        followups, unconfirmed }
    }
    run.durationMs = this.runDuration(run)
    run.error = error && redactText(error)
    run.pending = []
    run.queuedFollowups = undefined
    run.sendingFollowup = undefined
    if (run.sessionWait) run.sessionWait = null
    const attempt = run.attempts[run.stageIndex]?.at(-1)
    if (attempt?.status === 'running') Object.assign(attempt, { status, endedAt: time(), error: run.error })
    this.save(run, status)
    if (error) this.store.append(run, 'system', '执行说明', { text: error })
  }

  private async execute(control: Control) {
    const { run, abort } = control
    run.durationMs = undefined
    try {
      // Never run a test command under a reader's directory exemption, even on a restored snapshot.
      if (run.strongIsolation && !taskSupportsStrongIsolation(run.stages)) throw HttpError.coded(409, 'strong_isolation_unavailable')
      if (run.readOnly) {
        const [stage] = run.stages
        if (run.stages.length !== 1 || stage.kind !== 'agent' || stage.acceptance || stage.testCommand ||
          stage.engine?.mode !== 'ask' || (run.approvalMode ?? stage.engine.approvalMode) !== 'auto-deny') {
          throw HttpError.coded(409, 'readonly_changed')
        }
      }
      let starting = true
      while (run.stageIndex < run.stages.length) {
        abort.signal.throwIfAborted()
        const stage = run.stages[run.stageIndex]
        const attempts = run.attempts[run.stageIndex]
        const { resumeAttempt, retryMessage } = this.pendingRetry(run, run.stageIndex)
        const attempt: Attempt = { number: attempts.length + 1, status: 'running', startedAt: time() }
        const trial = run.nextPromptTrial
        if (stage.engine) {
          run.promptTemplates ??= runPromptTemplates(this.store, run.project.id, run.taskType)
        }
        const templates = { ...run.promptTemplates, ...trial }
        run.nextPromptTrial = undefined
        run.nextRetryGuidance = undefined
        run.nextRetryResume = undefined
        attempts.push(attempt)
        for (const other of trackOverlap(run, attempt, this.active.values())) this.save(other)
        this.save(run, 'running')
        if (starting) {
          this.beginPlan(run, attempts.length > 1 ? 'retry' : run.continuation ? 'continuation' : 'execution')
          starting = false
        }
        this.store.append(run, 'system', '阶段开始', { text: `${stage.name} · 第 ${attempt.number} 次尝试` })
        const compareWorkspace = mayWrite(run) &&
          (stage.kind === 'test' || stage.acceptance === 'test' || !stage.engine || !isApiExecutor(stage.engine))
        const before = compareWorkspace ? await workspaceContents(run.project.directory, abort.signal) : undefined
        try {
          if (stage.kind === 'test') {
            const logs = await this.runTest(control, stage, attempt)
            if (stage.engine) {
              try { attempt.output = await this.runAgent(control, stage, attempt, templates, logs) }
              catch (error) {
                abort.signal.throwIfAborted()
                attempt.analysisError = redactText(errorMessage(error))
                this.store.append(run, 'system', '测试解读失败', { text: attempt.analysisError })
              }
            }
          } else {
            attempt.output = await this.runAgent(control, stage, attempt, templates, undefined, resumeAttempt, retryMessage)
            if (stage.acceptance === 'test') await this.runTest(control, stage, attempt)
          }
          abort.signal.throwIfAborted()
          await this.collectFileChanges(attempt, run.project.directory, before, control.agent, abort.signal)
          this.assessAttempt(stage, attempt)
          const hasNext = run.stageIndex + 1 < run.stages.length
          const needsReview = attempt.acceptance?.status === 'blocked' || attempt.acceptance?.status === 'failed'
            || (!!stage.acceptance && attempt.acceptance?.status === 'unchecked')
          if (hasNext && (stage.advance === 'manual' || needsReview)) {
            const followedUp = await this.waitForGate(control, attempt)
            if (followedUp && stage.acceptance === 'test') await this.runTest(control, stage, attempt)
            if (followedUp || before) {
              await this.collectFileChanges(attempt, run.project.directory, before, control.agent, abort.signal)
              this.assessAttempt(stage, attempt)
            }
          }
          abort.signal.throwIfAborted()
          Object.assign(attempt, { status: 'succeeded', endedAt: time() })
          if (!hasNext) {
            run.durationMs = this.runDuration(run)
            this.save(run, 'succeeded')
            if (control.approvedPlan?.write && attempt.proposal?.state === 'approved') {
              await this.startWriteImplementation(run, control.approvedPlan.goal, attempt.proposal.id)
            }
            return
          }
          this.save(run, 'running')
        } finally {
          this.contextKeys.delete(attempt)
          releaseAuthenticatedPages(attempt)
          const agent = control.agent
          control.agent = undefined
          try { await agent?.close() }
          finally {
            if (attempt.status === 'running' && (!attempt.fileChanges || abort.signal.aborted)) {
              const signal = AbortSignal.timeout(5000)
              await this.collectFileChanges(attempt, run.project.directory, before, agent, signal).catch(() => undefined)
            }
            control.followups = []
          }
        }
        run.stageIndex++
      }
    } catch (error) {
      if (abort.signal.aborted) this.endRun(run, this.closing ? 'interrupted' : 'stopped')
      else this.endRun(run, 'failed', redactText(errorMessage(error)))
    } finally {
      if (control.stopTimer) clearTimeout(control.stopTimer)
    }
  }

  private async startWriteImplementation(parent: Run, goal: string, proposalId: string) {
    try {
      await this.dispatch({ requestId: randomUUID(), projectId: parent.project.id,
        iterationId: parent.iteration?.id, goal, brief: '', taskType: 'development', approvalMode: 'manual',
        continuation: { parentId: parent.id, mode: 'handoff', write: true, implementation: true, proposalId } })
    } catch (error) {
      const current = this.store.getRun(parent.id)
      const attempt = current?.attempts[current.stageIndex].at(-1)
      if (current && attempt?.proposal?.id === proposalId && !attempt.implementationRunId) {
        attempt.proposal.state = 'failed'
        attempt.implementationError = redactText(errorMessage(error))
        this.save(current)
      }
    }
  }

  private async collectFileChanges(attempt: Attempt, directory: string, before: Awaited<ReturnType<typeof workspaceContents>> | undefined, agent: Control['agent'], signal: AbortSignal) {
    const after = before?.files ? await workspaceContents(directory, signal, before) : undefined
    const previews = new Map<string, FileChangePreview>()
    let remaining = maxAttemptPreviewBytes
    const record = (file: FileChange, oldText?: string, newText?: string) => {
      signal.throwIfAborted()
      if (remaining > 0 && oldText !== undefined && newText !== undefined) {
        const preview = fileChangePreview(oldText, newText)
        const bytes = Buffer.byteLength(JSON.stringify(preview))
        if (bytes <= remaining) {
          previews.set(file.path, preview)
          remaining -= bytes
        }
      }
      return file
    }
    if (before?.files && after?.files) {
      const files = changedWorkspaceFiles(before.files, after.files)
      attempt.fileChanges = { coverage: 'workspace', total: files.length, files: files.slice(0, maxRecordedFiles).map(file =>
        record(file, file.kind === 'added' ? '' : before.files.get(file.path)?.text, file.kind === 'deleted' ? '' : after.files.get(file.path)?.text)) }
    } else if (agent instanceof ModelApiSession) {
      const changes = await agent.verifiedChanges(signal)
      attempt.fileChanges = { coverage: 'api', total: changes.length, files: changes.slice(0, maxRecordedFiles)
        .map(({ file, before, after }) => record(file, before, after)) }
    } else {
      attempt.fileChanges = { coverage: 'unavailable', files: [], total: 0, issue: before?.reason
        ? { phase: 'before', reason: before.reason } : after?.reason ? { phase: 'after', reason: after.reason } : undefined }
    }
    this.store.recordFilePreviews(attempt, previews)
  }

  private assessAttempt(stage: StageSnapshot, attempt: Attempt) {
    const changes = attempt.fileChanges
    const files = changes && changes.coverage !== 'unavailable' ? changes : undefined
    const listed = files?.files.slice(0, 100).map(file => file.path)
    if (attempt.acceptance?.status === 'blocked') attempt.acceptance.files = listed
    else if (stage.kind === 'test' || stage.acceptance === 'test') {
      attempt.acceptance = attempt.test?.code === 0 ? { status: 'passed', message: '配置的测试命令成功退出', files: listed }
        : { status: 'failed', message: attempt.test?.error ?? `测试命令退出码 ${attempt.test?.code ?? attempt.test?.signal ?? '未知'}`, files: listed }
    } else if (stage.acceptance === 'changes') {
      const warning = parallelFileWarning(attempt)
      attempt.acceptance = warning ? { status: 'unchecked', message: warning, files: listed }
        : !files ? { status: 'unchecked', message: '工作目录超出可核对范围或文件无法读取' }
        : files.total ? { status: 'passed', message: `已验证 ${files.total} 个文件发生变化`, files: listed }
          : { status: 'failed', message: '未发现符合验收要求的项目文件改动' }
    } else {
      attempt.acceptance = { status: 'unchecked', message: '此阶段未配置自动验收', files: listed }
    }
    if (stage.kind === 'test' && attempt.test?.code !== 0) {
      throw new Error(attempt.test?.error ?? `测试命令退出码 ${attempt.test?.code ?? attempt.test?.signal ?? '未知'}`)
    }
  }

  private excludeEnv(run: Run) {
    return [...run.accounts, ...this.store.listConfig('accounts')].map(account => account.secretEnv)
  }

  private async runTest(control: Control, stage: StageSnapshot, attempt: Attempt) {
    const { run, abort } = control
    const command = stage.testCommand!
    let tail = ''
    this.store.append(run, 'system', '测试命令', { text: [command.program, ...command.args].map(arg => JSON.stringify(arg)).join(' ') })
    const child = new CommandProcess({ ...command, cwd: run.project.directory, excludeEnv: this.excludeEnv(run) }, (stream, text) => {
      text = redactText(text)
      tail = `${tail}[${stream}] ${text}`.slice(-18_000)
      this.store.appendOutput(run, 'test_output', stream, { text })
    })
    control.command = child
    const result = await child.done
    control.command = undefined
    attempt.test = result
    this.store.append(run, 'test_result', '测试结果', result)
    this.save(run)
    abort.signal.throwIfAborted()
    return JSON.stringify({ command, result, recentLogs: tail }, null, 2)
  }

  async guidedContext(id: string, stageIndex: number) {
    const saved = this.requireUnarchivedRun(id)
    const items = await readRunContext(this.store, saved, stageIndex)
    if (!Array.isArray(items)) throw HttpError.coded(404, 'context_missing')
    return guidedIndex(saved, stageIndex, items)
  }

  async readContext(id: string, stageIndex: number, entryId?: string, signal = AbortSignal.timeout(20_000), readLocal?: ReadLocalContext, page?: number) {
    const saved = this.requireUnarchivedRun(id)
    const control = this.active.get(id)
    const active = control?.run
    const attempt = active?.stageIndex === stageIndex ? active.attempts[stageIndex]?.at(-1) : undefined
    const resource = entryId && saved.resources.find(item => 'resource:' + item.id === entryId.split(':detail:')[0])
    const currentAttempt = () => !!control && this.active.get(id) === control && !control.abort.signal.aborted &&
      control.run.stageIndex === stageIndex && attempt?.status === 'running' && control.run.attempts[stageIndex]?.at(-1) === attempt ? attempt : undefined
    let result
    try {
      result = await readRunContext(this.store, saved, stageIndex, entryId, signal, readLocal, page, currentAttempt)
      return result
    } finally {
      // The normal attempt saves persist these counts. Index requests and historical browsing never count.
      if (attempt && resource) recordAccess(attempt, resource, readLocal ? 'tool' : 'http', result, page)
    }
  }

  private async runAgent(control: Control, stage: StageSnapshot, attempt: Attempt, templates: PromptTemplateSnapshot, testLogs?: string, resumeAttempt?: Attempt, retryMessage?: string) {
    const { run, abort } = control
    const engine = { ...stage.engine!, mode: testLogs === undefined ? stage.engine!.mode : 'ask' as const,
      approvalMode: run.approvalMode ?? stage.engine!.approvalMode }
    if (isApiExecutor(engine)) {
      const configured = this.store.getExecutor(engine.id)
      if (!configured || !isApiExecutor(configured)) {
        throw HttpError.coded(409, 'provider_execution', { name: engine.name })
      }
      engine.executionLimits = configured.executionLimits
    }
    attempt.modelSettings = { model: engine.model, effort: engine.effort }
    const executable = isApiExecutor(engine) ? undefined : await findExecutable(engine)
    if (!isApiExecutor(engine) && !executable) throw new Error(`未找到 ${engine.name} 的本地 CLI，请检查引擎设置`)
    const estimated = preparePrompts(this.store, this.origin, run, stage, AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
      testLogs === undefined ? undefined : '测试执行后提供结果。', true, false, templates, resumeAttempt, retryMessage).then(preview =>
        !stage.promptOverride && preview.useResume && preview.resumePrompt ? preview.resumeContext
          : preview.freshAssembly(preview.parent, preview.shareHandoff).context)
      .catch(() => undefined)
    const [estimate, prepared] = await Promise.all([
      estimated, preparePrompts(this.store, this.origin, run, stage, abort.signal, testLogs, false, false, templates, resumeAttempt, retryMessage),
    ])
    abort.signal.throwIfAborted()
    const { freshAssembly, resumePrompt, resumeContext, useResume, parent, source, fork, history, entries, shareHandoff, experiences } = prepared
    this.store.append(run, 'system', isApiExecutor(engine) ? '连接 API' : '连接 Agent', { text: engine.name })
    const hiddenTools = new Set<string>()
    const hooks: EngineHooks = {
      emit: (kind, name, data) => {
        if (kind === 'agent_item') control.approvedPlan?.evidence?.observe(name, data)
        if ((kind === 'native' || kind === 'agent_item') &&
          sensitiveToolEvent(hiddenTools, name, object(data), run.project.directory, this.store.dataDirectory)) return
        if (kind === 'agent_text' || kind === 'agent_item') attempt.historyChars = (attempt.historyChars ?? 0) + (JSON.stringify(data)?.length ?? 0)
        if (name === '写入授权已拒绝' || name === '自动拒绝授权') {
          attempt.acceptance = { status: 'blocked', message: '执行中有授权请求被拒绝，请核对目标完成情况' }
        }
        const chunk = name.endsWith('/outputDelta') || name.endsWith('/delta') || name.endsWith('_chunk') ||
          name === 'stderr' || name === 'session/update' && /_chunk$/.test(string(object(object(data).update).sessionUpdate))
        if (chunk && (kind === 'agent_text' || kind === 'agent_item' || kind === 'native')) this.store.appendOutput(run, kind, name, data)
        else this.store.append(run, kind, name, data)
      },
      request: request => {
        if (abort.signal.aborted) return
        if (request.purpose === 'proposal' && !run.templateName && !run.readOnly && engine.mode === 'agent') {
          control.proposalEvidence = { id: request.id, evidence: new PlanEvidence(run.project.directory, abort.signal) }
        }
        run.pending = [...run.pending.filter(item => item.id !== request.id), redact(request)]
        this.syncWaiting(run)
      },
      resolved: id => {
        if (!run.pending.some(request => request.id === id)) return
        run.pending = run.pending.filter(request => request.id !== id)
        this.syncWaiting(run)
      },
      sessionWait: wait => {
        if (run.sessionWait === wait) return
        run.sessionWait = wait
        this.save(run)
      },
    }
    const apiRun = isApiExecutor(engine) ? effectiveApiRun(this.store, run) : run
    if (run.readOnly) {
      const warning = readOnlyWarning(engine)
      if (warning) this.store.append(run, 'system', '只读权限提醒', { text: warning })
      const reason = readOnlyBlocker(engine, apiRun.project, apiRun)
      if (reason || engine.mode !== 'ask' || engine.approvalMode !== 'auto-deny') {
        throw new HttpError(409, reason ?? '只读任务的执行设置已变更，请重新创建任务')
      }
    }
    const excludedPaths = isApiExecutor(engine) ? await Promise.all(apiRun.resources
      .filter(resource => resource.kind === 'file' && sharing(resource, apiRun, stage) === 'excluded')
      .map(async resource => {
        const path = resolve(run.project.directory, resource.value)
        return { path, actual: await realpath(path).catch(() => path) }
      })) : []
    const sessionWaitSeconds = this.preferences().sessionWaitSeconds
    const files = isApiExecutor(engine) && usesProjectFiles(apiRun.project, apiRun)
    const systemPrompt = isApiExecutor(engine) ? apiAgentInstructions(templates['api-agent'], { files, readOnly: engine.mode !== 'agent' }) : undefined
    let trustedDirectory: string | undefined
    const contextKey = isApiExecutor(engine) ? undefined : 'odt_' + randomBytes(32).toString('hex')
    if (contextKey) this.contextKeys.set(attempt, contextKey)
    const connect = () => isApiExecutor(engine)
      ? new ModelApiSession(engine, this.store.modelApiKey(engine.id), run.project.directory, hooks,
          (signal, id, readLocal, page) => this.readContext(run.id, run.stageIndex, id, signal, readLocal, page),
          { files, excluded: excludedPaths.flatMap(({ path, actual }) => [path, actual]), dataDirectory: this.store.dataDirectory }, systemPrompt,
          historyReader(this.store, { run, api: true, active: () => this.active.get(run.id) === control &&
            !abort.signal.aborted && run.attempts[run.stageIndex]?.at(-1) === attempt && attempt.status === 'running' }))
      : new EngineSession(engine, executable!, trustedDirectory ?? run.project.directory, this.excludeEnv(run), hooks, sessionWaitSeconds, trustedDirectory, this.store.dataDirectory, contextKey)
    let agent = connect()
    control.agent = agent
    let resumed = Boolean(useResume && source?.attempt.sessionId)
    while (true) {
      try {
        if (fork && agent instanceof EngineSession) await agent.start(abort.signal, fork.attempt.sessionId, fork.nativeId)
        else await agent.start(abort.signal, resumed ? source?.attempt.sessionId : undefined)
        break
      } catch (error) {
        abort.signal.throwIfAborted()
        if (error instanceof DirectoryTrustRequired) {
          const directory = await realpath(run.project.directory)
          if (trustedDirectory || isApiExecutor(engine) || !error.matches(engine.provider, directory)) throw error
          const before = await stat(directory)
          await agent.close()
          await this.confirmDirectoryTrust(control, hooks, directory, error.provider)
          const after = await stat(run.project.directory)
          if (await realpath(run.project.directory) !== directory || before.dev !== after.dev || before.ino !== after.ino) throw error
          trustedDirectory = directory
        } else {
          if (resumeAttempt || fork || !resumed || run.continuation?.mode !== 'auto') throw error
          await agent.close()
          this.store.append(run, 'system', '原会话无法恢复，已改用交接摘要', { text: errorMessage(error) })
          resumed = false
        }
        abort.signal.throwIfAborted()
        engine.approvalMode = run.approvalMode ?? stage.engine!.approvalMode
        agent = connect()
        control.agent = agent
      }
    }
    attempt.sessionId = agent.sessionId
    if (agent instanceof EngineSession && agent.model && attempt.modelSettings) attempt.modelSettings.sessionModel = agent.model
    if (agent instanceof ModelApiSession) attempt.apiMetrics = agent.metrics
    attempt.contextStamps = stage.promptOverride ? [] : entries.map(stamp)
    attempt.contextMode = resumed ? (fork ? 'fork' : 'resume') : parent ? 'handoff' : undefined
    if (!isApiExecutor(engine)) {
      if (experiences.length) attempt.projectExperiences = experiences
      if (Object.keys(prepared.experienceSkips).length) attempt.experienceSkips = prepared.experienceSkips
      if (experiences.length || hasLocalExperienceContext(run) || (parent && hasLocalExperienceContext(parent))) attempt.localExperienceContext = true
    }
    const resumeText = !stage.promptOverride && resumed && resumePrompt
    const submitted = resumeText ? { text: resumeText, context: resumeContext } : freshAssembly(parent, shareHandoff)
    const prompt = submitted.text
    const templateId = stage.promptOverride ? undefined : resumeText ? 'task-resume' : testLogs === undefined ? 'task-fresh' : 'task-test'
    const applied = [templateId, templateId === 'task-test' ? 'test-analysis' : undefined, systemPrompt ? 'api-agent' : undefined]
      .filter((id): id is string => !!id)
    if (Object.entries(templates).some(([id, version]) => version?.source === 'trial' && !applied.includes(id))) {
      throw HttpError.coded(409, 'trial_changed')
    }
    attempt.promptTemplates = Object.fromEntries(applied.map(id => [id, templates[id]]))
    if (!stage.promptOverride) attempt.focus = prepared.focusSnapshot
    attempt.preparation = { ms: Math.max(0, Date.now() - Date.parse(attempt.startedAt)), promptChars: prompt.length }
    attempt.materialAccess = []
    attempt.promptContext = { preview: estimate, submitted: submitted.context }
    attempt.promptTemplateId = templateId
    attempt.systemPrompt = systemPrompt
    attempt.historyChars = (attempt.historyChars ?? 0) + prompt.length + (resumed ? history : 0)
    this.save(run)
    this.store.append(run, 'input', run.goal ? '发送给 Agent 的任务上下文' : '阶段输入', { text: prompt })
    const output = await this.promptTurn(control, attempt, prompt, retryMessage || run.goal || run.title)
    abort.signal.throwIfAborted()
    return this.drainFollowups(control, output)
  }

  private async promptTurn(control: Control, attempt: Attempt, prompt: string, text: string, followup?: number) {
    let output = await this.sendTurn(control, attempt, prompt, text, followup)
    while (control.approvedPlan && attempt.proposal?.state === 'approved') {
      const plan = attempt.proposal
      const { goal, write, evidence } = control.approvedPlan
      const result = write ? 'continue' : await evidence?.result() ?? 'uncertain'
      control.abort.signal.throwIfAborted()
      if (write && !control.followups.length) break
      control.approvedPlan = undefined
      if (result === 'executed') {
        plan.state = 'executed'
        delete plan.text
        break
      }
      if (control.followups.length || result === 'uncertain') {
        plan.state = control.followups.length ? 'paused' : 'uncertain'
        this.store.append(control.run, 'system', '暂停自动实施', { text: control.followups.length
          ? '优先处理排队消息，请核对最新要求后再决定是否实施。' : '无法确认方案执行情况，请先核对执行过程和文件变更。' })
        this.save(control.run)
        break
      }
      plan.state = 'implementing'
      const snapshot = await this.followupSnapshot(control.run, goal, control.run.stages[control.run.stageIndex], control.run.apiFiles)
      control.abort.signal.throwIfAborted()
      const seq = this.recordFollowupInput(control.run, attempt, goal, snapshot)
      this.store.append(control.run, 'system', '已批准方案，开始实施', { text: '在原会话中继续实施' })
      this.save(control.run)
      output = await this.sendTurn(control, attempt, instructionPromptText(goal, snapshot), goal, seq)
      if (attempt.proposal === plan) {
        plan.state = 'executed'
        delete plan.text
      }
    }
    if (attempt.proposal?.state !== 'approved') control.approvedPlan = undefined
    return output
  }

  private async sendTurn(control: Control, attempt: Attempt, prompt: string, text: string, followup?: number) {
    const { run, agent, abort } = control
    if (followup !== undefined) this.beginPlan(run, 'followup')
    const turn = this.store.append(run, 'turn', 'started', { text, followup }).seq
    // Keep the approval across the implementation turn and any already queued messages.
    if (!attempt.proposalImplementation) delete attempt.proposalDecision
    control.turn = turn
    try {
      const images = followup === undefined ? run.goalImages?.map(({ id }) => {
        const { mimeType, bytes } = this.store.goalImage(run.id, id)
        return { mimeType, data: bytes.toString('base64') }
      }) : undefined
      const response = await agent!.prompt(prompt, images).finally(() => {
        if (control.steering?.size) return Promise.allSettled(control.steering)
      })
      const output = saveHandoff(attempt, redactText(response))
      if (isPolicyBlock(output)) {
        delete attempt.handoff
        throw new Error(output.trim())
      }
      recordReplyPlan(run, attempt, turn, output)
      this.store.append(run, 'turn', 'finished', { turn, text: output, status: 'succeeded',
        nativeId: agent instanceof EngineSession ? agent.lastNativeTurnId : undefined })
      return output
    } catch (error) {
      this.store.append(run, 'turn', 'finished', { turn, status: abort.signal.aborted ? 'stopped' : 'failed' })
      throw error
    } finally {
      control.turn = undefined
    }
  }

  private saveFollowups(control: Control, followups: Followup[], sending = control.run.sendingFollowup) {
    const previous = control.run.queuedFollowups
    const previousSending = control.run.sendingFollowup
    const queued = followups.filter((item): item is QueuedRunFollowup => 'id' in item)
    control.run.queuedFollowups = queued.length ? queued : undefined
    control.run.sendingFollowup = sending
    try { this.save(control.run) }
    catch (error) { control.run.queuedFollowups = previous; control.run.sendingFollowup = previousSending; throw error }
    control.followups = followups
  }

  private recordFollowupInput(run: Run, attempt: Attempt, text: string, snapshot: InstructionSnapshot) {
    const seq = this.store.append(run, 'input', '补充消息', { text, instructionSnapshot: snapshot }).seq
    attempt.historyChars = (attempt.historyChars ?? 0) + withReadOnlyBoundary(run, snapshot.injected).length
    return seq
  }

  private async drainFollowups(control: Control, output: string) {
    while (control.followups.length) {
      control.abort.signal.throwIfAborted()
      const [followup] = control.followups
      const { run } = control
      const attempt = run.attempts[run.stageIndex].at(-1)!
      let seq: number
      let snapshot: InstructionSnapshot
      if ('id' in followup) {
        snapshot = followup.instructionSnapshot ?? await this.followupSnapshot(run, followup.text, run.stages[run.stageIndex], run.apiFiles)
        control.abort.signal.throwIfAborted()
        // The queued entry is claimed and sent without yielding to a revoke request.
        this.saveFollowups(control, control.followups.slice(1), followup)
        seq = this.recordFollowupInput(run, attempt, followup.text, snapshot)
      } else {
        control.followups.shift()
        if (await followup.delivered) continue
        control.abort.signal.throwIfAborted()
        seq = followup.seq
        snapshot = followup.snapshot
      }
      this.store.append(run, 'system', '已发送补充消息', { text: '同一会话的新轮次' })
      const result = await this.promptTurn(control, attempt, withReadOnlyBoundary(run, instructionPromptText(followup.text, snapshot)), followup.text, seq)
      if ('id' in followup) {
        run.sendingFollowup = undefined
        this.save(run)
      }
      if (result || proposalBody(output)) output = result
    }
    return output
  }

  private syncWaiting(run: Run) {
    if (!runningStatuses.has(run.status) || run.status === 'waiting_stage') return this.save(run)
    this.save(run, run.pending.some(request => request.type === 'approval') ? 'waiting_approval' : run.pending.length ? 'waiting_input' : 'running')
  }

  private async waitForGate(control: Control, attempt: Attempt) {
    let followedUp = false
    for (;;) {
      control.abort.signal.throwIfAborted()
      const gate = Promise.withResolvers<'next' | 'followup'>()
      control.gate = gate
      this.save(control.run, 'waiting_stage')
      if (await gate.promise === 'next') return followedUp
      this.save(control.run, 'running')
      attempt.output = await this.drainFollowups(control, attempt.output ?? '')
      followedUp = true
    }
  }

  advance(id: string) {
    const control = this.active.get(id)
    if (!control?.gate || control.run.status !== 'waiting_stage') throw HttpError.coded(409, 'gate_closed')
    this.store.append(control.run, 'system', '阶段已放行', { text: '继续执行下一阶段' })
    this.releaseGate(control, 'next')
  }

  private releaseGate(control: Control, action: 'next' | 'followup') {
    const gate = control.gate
    control.gate = undefined
    gate?.resolve(action)
  }

  async followup(id: string, text: string, target?: { stageIndex: number; attempt: number; turn?: number }, delivery?: RunFollowupDelivery) {
    const control = this.active.get(id)
    if (!control?.agent?.sessionId || !runningStatuses.has(control.run.status) || (!control.turn && !control.gate)) {
      throw HttpError.coded(409, delivery === 'current' ? 'round_ended' : 'session_unavailable')
    }
    const agent = control.agent
    const attempt = control.run.attempts[control.run.stageIndex].at(-1)!
    if (target && (target.stageIndex !== control.run.stageIndex || target.attempt !== attempt.number)) {
      throw HttpError.coded(409, 'attempt_changed')
    }
    const snapshot = await this.followupSnapshot(control.run, text, control.run.stages[control.run.stageIndex], control.run.apiFiles)
    if (!this.active.has(id) || !control.agent?.sessionId || control.abort.signal.aborted || !runningStatuses.has(control.run.status)
      || (!control.turn && !control.gate)) {
      throw HttpError.coded(409, delivery === 'current' ? 'round_ended' : 'session_unavailable')
    }
    if (delivery === 'next' && !control.gate) {
      this.saveFollowups(control, [...control.followups, { id: randomUUID(), text, instructionSnapshot: snapshot }])
      return
    }
    const turn = control.turn
    const prompt = withReadOnlyBoundary(control.run, instructionPromptText(text, snapshot))
    const recordSteer = (seq: number) => {
      this.store.append(control.run, 'system', '已发送补充消息', { text: '追加到当前轮次' })
      this.store.append(control.run, 'turn', 'supplement', { turn, followup: seq, text })
    }
    if (delivery === 'current') {
      if (!turn || (target?.turn !== undefined && target.turn !== turn)) throw HttpError.coded(409, 'round_changed')
      if (!agent.canSteer) throw HttpError.coded(409, 'append_unavailable')
      const steering = control.steering ??= new Set()
      const pending = agent.steer(prompt).catch(error => {
        throw HttpError.coded(409, 'append_unconfirmed', { detail: errorMessage(error) })
      }).then(sent => {
        if (!sent) throw HttpError.coded(409, 'append_closed')
        recordSteer(this.recordFollowupInput(control.run, attempt, text, snapshot))
      })
      steering.add(pending)
      try { await pending } finally { steering.delete(pending) }
      return
    }
    const seq = this.recordFollowupInput(control.run, attempt, text, snapshot)
    const delivered = delivery === undefined && agent.canSteer ? agent.steer(prompt).then(sent => {
      if (sent) recordSteer(seq)
      return sent
    }).catch(() => false) : Promise.resolve(false)
    control.followups.push({ text, seq, snapshot, delivered })
    if (control.gate) this.releaseGate(control, 'followup')
  }

  revokeFollowup(id: string, followupId: string) {
    const control = this.active.get(id)
    if (!control || control.abort.signal.aborted || !runningStatuses.has(control.run.status)) {
      throw HttpError.coded(409, 'message_unqueued')
    }
    const followups = control.followups.filter(item => !('id' in item && item.id === followupId))
    if (followups.length === control.followups.length) throw HttpError.coded(409, 'message_started')
    this.saveFollowups(control, followups)
  }

  private async confirmDirectoryTrust(control: Control, hooks: EngineHooks, directory: string, provider: Provider) {
    const { signal } = control.abort
    signal.throwIfAborted()
    const id = randomUUID()
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const cancel = () => resolve(false)
    control.directoryTrust = { id, resolve }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      hooks.request({ id, type: 'approval', purpose: 'directoryTrust', trustProvider: provider, title: engineGuides[provider].name + ' 目录信任', detail: directory,
        choices: [{ id: 'trust', label: '信任并继续' }, { id: 'deny', label: '拒绝并停止' }] })
      const approved = await promise
      signal.throwIfAborted()
      if (!approved) this.stopControl(control)
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', cancel)
      control.directoryTrust = undefined
      hooks.resolved(id)
    }
  }

  async answer(id: string, requestId: string, response: JsonObject) {
    const control = this.active.get(id)
    if (!control?.agent || !runningStatuses.has(control.run.status)) throw HttpError.coded(409, 'agent_expired')
    const interaction = control.run.pending.find(item => item.id === requestId && item.type === 'approval')
    if (interaction?.purpose === 'directoryTrust' || interaction?.purpose === 'cursorTrust') {
      if (control.directoryTrust?.id !== requestId || (response.choice !== 'trust' && response.choice !== 'deny')) {
        throw HttpError.coded(409, 'agent_expired')
      }
      control.directoryTrust.resolve(response.choice === 'trust')
      control.directoryTrust = undefined
      return
    }
    const denied = interaction?.choices?.find(choice => choice.id === response.choice)?.label.includes('拒绝')
    const { run } = control
    const approvePlan = interaction?.purpose === 'proposal' && response.choice === 'accepted' && !run.templateName
    const write = !!run.readOnly || run.stages[run.stageIndex].engine?.mode !== 'agent'
    if (approvePlan && !interaction.detail.trim()) throw HttpError.coded(400, 'proposal_empty')
    const goal = approvePlan ? implementationGoal(interaction.detail) : undefined
    if (goal && write && response.write !== true) throw HttpError.coded(409, 'proposal_write')
    if (goal && goal.length > 100_000) throw HttpError.coded(400, 'proposal_limit')
    // The executor can write immediately on reply, before a concurrent snapshot finishes.
    if (goal && control.proposalEvidence?.id === requestId) {
      await control.proposalEvidence.evidence.baseline
      if (control.abort.signal.aborted || !control.agent || !run.pending.some(item => item.id === requestId)) {
        throw HttpError.coded(409, 'proposal_expired')
      }
    }
    control.agent.answer(requestId, response)
    if (interaction?.purpose === 'proposal') {
      const attempt = control.run.attempts[control.run.stageIndex].at(-1)
      if (attempt && (response.choice === 'accepted' || response.choice === 'rejected')) {
        attempt.proposalDecision = response.choice
        const evidence = control.proposalEvidence?.id === requestId ? control.proposalEvidence.evidence : undefined
        control.proposalEvidence = undefined
        control.approvedPlan = goal ? { goal, write, evidence } : undefined
        if (!run.templateName) {
          attempt.proposal = { id: requestId, turn: control.turn!, digest: planDigest(interaction.detail),
            state: goal ? 'approved' : 'rejected', text: goal ? interaction.detail : undefined }
          if (goal) attempt.proposalImplementation = write ? 'handoff' : 'session'
        }
        this.save(control.run)
      }
    } else if (denied) {
      const attempt = control.run.attempts[control.run.stageIndex].at(-1)
      if (attempt) {
        attempt.acceptance = { status: 'blocked', message: '执行中有授权请求被拒绝，请核对目标完成情况' }
        this.save(control.run)
      }
    }
    this.store.append(control.run, 'system', '已回复 Agent', { text: '回复已提交给原会话' })
  }

  resetSessionWait(id: string, requestId: string) {
    const control = this.active.get(id)
    if (!(control?.agent instanceof EngineSession) || control.abort.signal.aborted || !control.agent.resetSessionWait(requestId)) {
      throw HttpError.coded(409, 'session_expired')
    }
  }

  stop(id: string, reviewId?: string) {
    const run = this.requireRun(id)
    const control = this.active.get(id)
    if (reviewId && control?.observation?.review()?.reviewId !== reviewId) throw HttpError.coded(409, 'round_changed')
    if (terminalStatuses.has(run.status) || run.status === 'stopping') return
    if (!control) return this.endRun(run, 'stopped')
    this.stopControl(control)
  }

  stopWaiting(id: string, revision: number) {
    const run = this.requireUnarchivedRun(id)
    if ((run.revision ?? 0) !== revision || !['waiting_approval', 'waiting_input', 'waiting_stage'].includes(run.status)) {
      throw HttpError.coded(409, 'wait_changed')
    }
    this.stop(id)
  }

  private stopControl(control: Control) {
    if (control.abort.signal.aborted || terminalStatuses.has(control.run.status)) return
    if (control.run.sessionWait) control.run.sessionWait = null
    if (this.closing) {
      control.run.recovery = { status: control.run.status, followups: control.run.recovery?.followups ?? [],
        unconfirmed: control.run.recovery?.unconfirmed ?? [] }
    } else control.run.queuedFollowups = undefined
    this.save(control.run, 'stopping')
    control.abort.abort()
    control.command?.stop()
    this.releaseGate(control, 'next')
    if (control.agent) {
      void control.agent.interrupt().catch(() => {})
      control.stopTimer = setTimeout(() => { void control.agent?.close() }, 2500)
    }
  }

  async retry(id: string, refreshContext = true, mode?: 'handoff' | 'continue', refreshTemplates = false, trial?: PromptTemplateTrial,
    guidance?: { message: string; attempt: number; stage: number; revision: number }) {
    const run = this.requireUnarchivedRun(id)
    const verificationFailed = run.status === 'succeeded' && retryableVerification(run.attempts[run.stageIndex]?.at(-1), run.stages[run.stageIndex])
    if (this.closing || (!verificationFailed && !['failed', 'stopped', 'interrupted'].includes(run.status))) {
      throw HttpError.coded(409, 'retry_unavailable')
    }
    const source = mode === 'handoff' ? handoffRetrySource(run) : undefined
    if (mode === 'handoff' && !source) throw HttpError.coded(409, 'handoff_unavailable')
    const continueSource = mode === 'continue' ? continueRetrySource(run) : undefined
    if (guidance && (guidance.attempt !== retryGuidanceTarget(run) || guidance.stage !== run.stageIndex ||
      guidance.revision !== (run.revision ?? 0))) throw HttpError.coded(409, 'task_status_changed')
    if (mode === 'continue' && !continueSource) throw HttpError.coded(409, 'continue_unavailable')
    if (run.strongIsolation && !taskSupportsStrongIsolation(run.stages)) throw HttpError.coded(409, 'strong_isolation_unavailable')
    // A terminal status can arrive while the previous Agent subprocess is still closing.
    await this.active.get(id)?.done
    if (refreshContext) {
      const latest = latestContext(this.store, run)
      const directory = run.workspaceDirectory ? await resolveWorkspace(this.store.getConfig('projects', run.project.id)!, run.workspaceDirectory)
        : await projectDirectory(latest.project.directory)
      if (JSON.stringify(latest) !== JSON.stringify(latestContext(this.store, run))) throw HttpError.coded(409, 'project_data_changed')
      if (latest.stages.slice(run.stageIndex).some(stage => (stage.acceptance === 'test' || stage.kind === 'test') && !stage.testCommand)) {
        throw HttpError.coded(409, 'test_missing')
      }
      Object.assign(run, latest, { project: { ...latest.project, directory } })
    }
    if (guidance && guidance.attempt !== retryGuidanceTarget(run)) throw HttpError.coded(409, 'task_status_changed')
    if (continueSource) {
      const current = continueRetrySource(run)
      if (!current || !sameSessionEngine(continueSource.engine, current.engine)
        || current.attempt.sessionId !== continueSource.attempt.sessionId) throw HttpError.coded(409, 'continue_unavailable')
    }
    if (this.closing || this.active.has(id) || this.requireRun(id).revision !== run.revision) throw HttpError.coded(409, 'task_status_changed')
    if (this.store.getConfig('projects', run.project.id)?.archivedAt) throw HttpError.coded(409, 'project_archived')
    if (run.iteration && this.store.getConfig('iterations', run.iteration.id)?.archivedAt) throw HttpError.coded(409, 'iteration_archived')
    if (run.collaboration) {
      // Revalidate explicit source instructions against current config before retrying.
      const instructionSnapshot = await this.taskSourceSnapshot(run.collaboration, run.goal, run.project, run.stages, run.apiFiles, run.goalImages)
      if (this.closing || this.active.has(id) || this.requireRun(id).revision !== run.revision) throw HttpError.coded(409, 'task_status_changed')
      run.instructionSnapshot = instructionSnapshot
    }
    run.nextPromptTrial = undefined
    run.nextRetryGuidance = guidance ? { stage: guidance.stage, attempt: guidance.attempt, message: guidance.message } : undefined
    run.nextRetryResume = continueSource ? { attempt: continueSource.attempt.number } : undefined
    if (trial) {
      const stage = run.stages[run.stageIndex]
      const latestAttempt = run.attempts[run.stageIndex]?.at(-1)
      if (!stage?.engine || trial.revision !== (run.revision ?? 0) || trial.attempt !== latestAttempt?.number
        || !latestAttempt.promptTemplates?.[trial.id] || (stage.promptOverride && trial.id !== 'api-agent')
        || (trial.id === 'api-agent' && !isApiExecutor(stage.engine))) throw HttpError.coded(409, 'task_prompt_changed')
      const error = promptTemplateError(requirePromptTemplate(trial.id), trial.body)
      if (error) throw new HttpError(400, error)
      run.nextPromptTrial = { [trial.id]: { id: randomUUID(), body: trial.body.trim(), source: 'trial' } }
    }
    if (refreshTemplates || !run.promptTemplates) run.promptTemplates = runPromptTemplates(this.store, run.project.id, run.taskType)
    if (source) run.continuation = { ...source, mode: 'handoff' }
    run.error = undefined
    run.pending = []
    run.started = true
    run.status = 'queued'
    run.forcedParallel = false
    run.durationMs = undefined
    if (run.reviewItems) run.reviewItems = run.reviewItems.map(({ id, text, resourceId }) => ({ id, text, resourceId }))
    this.store.saveRun(run, refreshContext)
    this.pump()
  }

  updateApproval(id: string, mode: ApprovalMode | undefined) {
    const control = this.active.get(id)
    const run = control?.run ?? this.requireRun(id)
    if (run.readOnly) throw HttpError.coded(409, 'readonly_denied')
    if (this.closing || terminalStatuses.has(run.status) || run.status === 'stopping') throw HttpError.coded(409, 'approval_locked')
    run.approvalMode = mode
    const applied = mode ?? run.stages[run.stageIndex]?.engine?.approvalMode ?? 'manual'
    this.save(run)
    this.store.append(run, 'system', '授权模式已更新', { text: approvalLabels[applied] })
    control?.agent?.setApprovalMode(applied)
  }

  setArchived(id: string, archived: boolean) {
    const run = this.requireRun(id)
    if (run.continuation) throw HttpError.coded(409, 'archive_conversation')
    if (!run.archivedAt) this.requireActiveRun(id)
    const targets = this.store.conversationRuns(id)
    if (archived) {
      const blocked = targets.find(candidate => !canArchiveTask(candidate))
      if (blocked) throw HttpError.coded(409, blocked.id === id ? 'archive_pending' : 'archive_continuation')
    }
    this.store.saveConversationArchive(targets.filter(target => archived !== !!target.archivedAt), archived ? time() : undefined)
  }

  deleteArchivedConversations(selection: Pick<ArchivedRun, 'id' | 'archivedAt'>[]) {
    const roots = new Set(selection.map(({ id }) => id))
    if ([...this.active.keys()].some(runId => roots.has(this.store.runRootId(runId) ?? runId))) {
      throw HttpError.coded(409, 'conversation_cleanup')
    }
    this.store.deleteArchivedConversations(selection)
  }

  deleteUnstartedRun(id: string, revision: number) {
    const run = this.requireRun(id)
    if (!canDeleteUnstartedTask(run)) throw HttpError.coded(409, 'delete_unstarted')
    if (this.active.has(id)) throw HttpError.coded(409, 'task_cleanup')
    this.store.deleteUnstartedRun(id, revision)
  }

  async close() {
    this.closing = true
    const controls = [...this.active.values()]
    for (const control of controls) this.stopControl(control)
    await Promise.allSettled(controls.map(control => control.done))
  }
}
