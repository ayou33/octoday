import { writableRequest } from './request-access.ts'
import { sharing } from '../../shared/task-context.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import { skillReadableForStages } from '../run/instructions.ts'
import { createHash, randomUUID } from 'node:crypto'
import { dispatchSchema } from '../../shared/schemas.ts'
import { defaultPreferences } from '../../shared/preferences.ts'
import type { Preferences } from '../../shared/preferences.ts'
import type { Config, Entity, Project, Resource, Run, StageSnapshot } from '../../shared/contracts.ts'
import { guestStatusForDecision, collaborationDefaults } from './collaboration.ts'
import type { CollaborationRequestStatus } from './collaboration.ts'
import { normalizeTask, planRun } from '../run/workflow-plan.ts'
import { preparePrompts } from '../run/workflow-context.ts'
import type { Store } from '../storage/index.ts'
import { validateCollaborationGoal, type ProvenanceCandidate } from './provenance.ts'
import type { ExplicitInstructionRecord, GoalSourceRange } from './provenance-types.ts'
import { CollaborationError, type CollaborationService } from './service.ts'

export type ReviewElementDraft = {
  id?: string
  name: string
  category: string
  kind: 'text' | 'url'
  value: string
  prompt?: string
  fetch?: boolean
  accountId?: string
  apiShare?: 'auto' | 'on-demand' | 'excluded'
  /** null/undefined defaults to the request iteration; null makes a project-level element. */
  iterationId?: string | null
}

export type ReviewTaskDraft = {
  goal: string
  title?: string
  type?: string
  engineId: string
  templateId?: string
  taskType?: string
  approvalMode?: Run['approvalMode']
  acceptance?: 'changes' | 'test'
  readOnly?: boolean
  apiFiles?: boolean
  apiExcluded?: string[]
  extraResourceIds?: string[]
  details?: Run['details']
  includeAttachmentIds?: string[]
  offsets?:number[]
  reviewedUnknown?:boolean
  goalSources?: readonly GoalSourceRange[]
  explicitInstructions?: readonly ExplicitInstructionRecord[]
  skills?: readonly ProvenanceCandidate[]
}

export type ReviewInput = {
  requestId: string
  version: number
  task?: ReviewTaskDraft
  elements?: readonly ReviewElementDraft[]
  externalNote?: string
  internalNote?: string
  preferences?: Preferences
}

export type PreparedReviewPlan = {
  reviewId: string
  idempotencyKey: string
  requestId: string
  version: number
  guestId: string
  projectId: string
  iterationId: string
  requestType: string
  taskId?: string
  candidates: Entity<'resources'>[]
  preview: {
    resources: { id: string; name: string; kind: string; iterationId?: string }[]
    stages: { name: string; allResources: boolean; resourceIds: string[] }[]
    delivery?: { name:string; text?:string; items:{name:string; selected:boolean; appended:boolean; mode:'auto'|'on-demand'|'excluded'|'local'}[] }[]
    instructionSnapshot?: Run['instructionSnapshot']
    provenanceIssues: string[]
    text?: string
    contextItems?: { id: string; status: string; label?: string }[]
    goalImages: { id: string; offset: number; attachmentId?: string }[]
  }
  fingerprint: string
  taskInput?: ReturnType<typeof dispatchSchema.parse>
  taskRun?: Run
  goalImagesWithContent?: NonNullable<ReturnType<typeof dispatchSchema.parse>['goalImages']>
  normalizedResources: Entity<'resources'>[]
  createdTask: boolean
  createdAt: number
}

export type ReviewCommitResult = {
  reviewId: string
  requestId: string
  version: number
  status: CollaborationRequestStatus
  taskId?: string
  runId?: string
  elementIds: string[]
  created: boolean
  provenanceIssues: string[]
  notifications: { kind: 'task'; taskId: string }[]
}

export type ReviewHooks = {
  afterResources?: () => void
  afterRun?: () => void
  afterReviewRow?: () => void
  beforeCommit?: () => void
  onCommitted?: (result: ReviewCommitResult) => void
}

type ReviewRequestData = {
  request: Record<string, unknown>
  version: Record<string, unknown>
  guestId: string
  projectId: string
  iterationId: string
  versionData: { title: string; description: string; expectedResult: string; links: string[]; attachmentIds: string[] }
}

function loadReviewRequest(service: CollaborationService, requestId: string, version: number): ReviewRequestData {
  const row = service.db.prepare('SELECT * FROM collab_requests WHERE id = ?').get(requestId) as Record<string, unknown> | undefined
  if (!row) throw new CollaborationError('request_missing', 404, '请求不存在')
  const versionRow = service.db.prepare('SELECT * FROM collab_request_versions WHERE request_id = ? AND version = ?').get(requestId, version) as Record<string, unknown> | undefined
  if (!versionRow) throw new CollaborationError('version_missing', 404, '请求版本不存在')
  const parseList = (value: unknown) => { try { return JSON.parse(String(value)) as string[] } catch { return [] } }
  return {
    request: row,
    version: versionRow,
    guestId: String(row.guest_id),
    projectId: String(row.project_id),
    iterationId: String(row.iteration_id),
    versionData: {
      title: String(versionRow.title), description: String(versionRow.description),
      expectedResult: String(versionRow.expected_result ?? ''), links: parseList(versionRow.links_json),
      attachmentIds: parseList(versionRow.attachment_ids_json),
    },
  }
}

function configFingerprint(store: Store, projectId: string, iterationId: string, engineId: string | undefined, templateId: string | undefined) {
  const payload = {
    project: store.getConfig('projects', projectId),
    iteration: store.getConfig('iterations', iterationId),
    resources: store.listConfig('resources').filter(resource => resource.projectId === projectId && (!resource.iterationId || resource.iterationId === iterationId)),
    instructions: store.listConfig('instructions'),
    engine: engineId ? store.getExecutor(engineId) : undefined,
    stageEngines:templateId ? store.getConfig('templates',templateId)?.stages.map(stage=>stage.engineId?store.getExecutor(stage.engineId):null) : [],
    template: templateId ? store.getConfig('templates', templateId) : undefined,
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

function normalizeElements(drafts: readonly ReviewElementDraft[], projectId: string, iterationId: string): Entity<'resources'>[] {
  return drafts.map(draft => {
    const id = draft.id ?? randomUUID()
    const config = dispatchElementConfig(draft, projectId, iterationId)
    return { ...config, id }
  })
}

function dispatchElementConfig(draft: ReviewElementDraft, projectId: string, iterationId: string): Config<'resources'> {
  const targetIterationId = draft.iterationId === null ? undefined : draft.iterationId ?? iterationId
  const config: Config<'resources'> = {
    projectId, ...(targetIterationId ? { iterationId: targetIterationId } : {}),
    name: draft.name.trim(), category: draft.category.trim(), kind: draft.kind, value: draft.value,
    prompt: draft.prompt ?? '', fetch: draft.fetch ?? false, accountId: draft.accountId ?? '',
    ...(draft.apiShare ? { apiShare: draft.apiShare } : {}),
  }
  if (!config.name || !config.category || !config.value.trim()) throw new CollaborationError('element_invalid', 400, '要素名称、分类和内容不能为空')
  return config
}

function buildSyntheticRun(store: Store, input: {
  taskId: string; title: string; goal: string; project: Project; iteration: Entity<'iterations'>; templateId?: string
  templateName: string; taskType?: string; stages: StageSnapshot[]; resources: Resource[]; accounts: Run['accounts']
  instructionSnapshot?: Run['instructionSnapshot']; goalImages?: { id: string; offset: number }[]
  readOnly?: boolean; approvalMode?: Run['approvalMode']; details?: Run['details']; apiFiles?: boolean
  apiExcluded?: string[]; extraResourceIds?: string[]; started?: boolean; status?: Run['status']; now: number
}): Run {
  return {
    id: input.taskId, title: input.title, hasCustomTitle: true, brief: '', goal: input.goal,
    instructionSnapshot: input.instructionSnapshot, goalImages: input.goalImages,
    taskType: input.taskType, details: input.details, project: input.project, iteration: input.iteration,
    templateName: input.templateName, templateId: input.templateId, stages: input.stages, resources: input.resources,
    accounts: input.accounts, readOnly: input.readOnly, approvalMode: input.approvalMode,
    apiFiles: input.apiFiles, apiExcluded: input.apiExcluded, extraResourceIds: input.extraResourceIds,
    status: input.status ?? 'saved', started: input.started ?? false, stageIndex: 0,
    attempts: input.stages.map(() => []), pending: [], createdAt: new Date(input.now).toISOString(), updatedAt: new Date(input.now).toISOString(),
    revision: 0,
  }
}

export async function prepareCombinedReview(service: CollaborationService, input: ReviewInput): Promise<PreparedReviewPlan> {
  const store = service.store
  const now = service.now()
  const data = loadReviewRequest(service, input.requestId, input.version)
  if (data.request.status !== 'pending') {
    throw new CollaborationError('request_locked', 409, '当前请求状态不可处理')
  }
  if (Number(data.request.current_version) !== input.version) {
    throw new CollaborationError('version_conflict', 409, '请求已有新版本，请刷新后核对')
  }
  const project = store.getConfig('projects', data.projectId)
  const iteration = store.getConfig('iterations', data.iterationId)
  if (!project || project.archivedAt) throw new CollaborationError('project_archived', 409, '项目不可用')
  if (!iteration || iteration.projectId !== project.id || iteration.archivedAt) throw new CollaborationError('iteration_archived', 409, '迭代不可用')
  const hasTask = !!input.task
  const candidates = normalizeElements(input.elements ?? [], project.id, iteration.id)
  if (!hasTask && !candidates.length) throw new CollaborationError('review_empty', 400, '至少选择转为任务或保存为要素')
  if (input.task?.readOnly && input.task.extraResourceIds?.length) {
    throw new CollaborationError('readonly_settings', 409, '只读任务不支持追加要素，请取消收录或调整任务配置')
  }
  const preferences = input.preferences ?? { ...defaultPreferences, dataDirectory: store.dataDirectory }
  const createdAt = now
  let taskId: string | undefined
  let taskInput: PreparedReviewPlan['taskInput']
  let taskRun: Run | undefined
  let goalImagesWithContent: PreparedReviewPlan['goalImagesWithContent']
  const goalImages: PreparedReviewPlan['preview']['goalImages'] = []
  let combinedResources: Resource[] = candidates
  let stagesForPreview: StageSnapshot[] = []
  let instructionSnapshot: Run['instructionSnapshot']
  let provenanceIssues: string[] = []
  let previewText: string | undefined
  const stageTexts: (string|undefined)[]=[]
  let contextItems: PreparedReviewPlan['preview']['contextItems']
  let fingerprint: string

  if (hasTask) {
    const task = input.task!
    if (!task.engineId) throw new CollaborationError('engine_required', 400, '请选择执行器')
    if (!store.getExecutor(task.engineId)) throw new CollaborationError('executor_unavailable', 400, '执行器配置不存在')
    taskId = randomUUID()
    const includeIds = [...new Set(task.includeAttachmentIds ?? [])]
    for (const id of includeIds) {
      if (!data.versionData.attachmentIds.includes(id)) throw new CollaborationError('attachment_missing', 400, '所选截图不属于当前请求版本')
    }
    if (includeIds.length > collaborationDefaults.imageMaxCount) throw new CollaborationError('image_count_limit', 400, '截图数量超过上限')
    const goalImagesResolved: NonNullable<typeof goalImagesWithContent> = []
    for (const attachmentId of includeIds) {
      const row = service.db.prepare('SELECT * FROM collab_attachments WHERE id = ?').get(attachmentId) as Record<string, unknown> | undefined
      if (!row || !row.data) throw new CollaborationError('attachment_missing', 400, '截图不可用')
      const imageId = randomUUID()
      const offset = task.offsets?.[goalImages.length] ?? task.goal.length
      goalImages.push({ id: imageId, offset, attachmentId })
      goalImagesResolved.push({ id: imageId, offset, content: { mimeType: String(row.mime) as 'image/png' | 'image/jpeg' | 'image/webp', data: Buffer.from(row.data as Uint8Array).toString('base64') } })
    }
    goalImagesWithContent = goalImagesResolved
    const parsed = dispatchSchema.parse({
      requestId: taskId, projectId: project.id, iterationId: iteration.id, goal: task.goal, title: task.title ?? data.versionData.title,
      taskType: task.taskType, details: task.details, templateId: task.templateId, engineId: task.engineId,
      approvalMode: task.approvalMode, acceptance: task.acceptance, readOnly: task.readOnly, apiFiles: task.apiFiles,
      apiExcluded: task.apiExcluded, extraResourceIds: task.readOnly ? undefined : task.extraResourceIds ?? (candidates.length ? candidates.map(item => item.id) : undefined),
      goalImages: goalImagesResolved, start: false,
    })
    const normalized = normalizeTask(parsed)
    const planned = await planRun(store, preferences, normalized, project, templateFor(store, normalized.templateId), undefined)
    const candidateResources = candidates.filter(item => !planned.resources.some(resource => resource.id === item.id))
    combinedResources = [...planned.resources, ...candidateResources]
    const candidateIds = candidateResources.map(item => item.id)
    stagesForPreview = planned.stages.map(stage => ({
      ...stage,
      resourceIds: stage.allResources ? [...new Set([...stage.resourceIds, ...candidateIds])] : stage.resourceIds,
    }))
    const candidatesForProvenance = provenanceCandidates(store, task.skills?.map(skill=>({...skill,
      pathReadable:skill.path ? skillReadableForStages(project,stagesForPreview,{path:skill.path},task.apiFiles) : false})))
    const provenance = validateCollaborationGoal({
      text: task.goal, allowUnknownText:task.reviewedUnknown, goalSources: task.goalSources, explicitInstructions: task.explicitInstructions,
      candidates: candidatesForProvenance, projectId: project.id, imageOffsets: goalImages.map(image => image.offset),
    })
    if (provenance.ok) instructionSnapshot = provenance.snapshot
    else provenanceIssues = provenance.issues
    taskInput = normalized
    taskRun = buildSyntheticRun(store, {
      taskId, title: task.title ?? data.versionData.title, goal: task.goal, project, iteration,
      templateId: parsed.templateId, templateName: planned.stages.length ? (store.getConfig('templates', parsed.templateId ?? '')?.name ?? '') : '',
      taskType: planned.taskType, stages: stagesForPreview, resources: combinedResources,
      accounts: planned.catalog.accounts.filter(account => combinedResources.some(resource => resource.accountId === account.id)),
      instructionSnapshot, goalImages: goalImages.map(({ id, offset }) => ({ id, offset })), readOnly: normalized.readOnly,
      approvalMode: normalized.approvalMode, details: normalized.details, apiFiles: normalized.apiFiles,
      apiExcluded: normalized.apiExcluded, extraResourceIds: normalized.extraResourceIds, now,
    })
    taskRun.collaboration = { requestId: input.requestId, version: input.version,
      goalSources: task.goalSources ?? [], explicitInstructions: task.explicitInstructions ?? [] }
    const fingerprintData = configFingerprint(store, project.id, iteration.id, task.engineId, parsed.templateId)
    fingerprint = fingerprintData
    try {
      for (const [stageIndex,stage] of stagesForPreview.entries()) {
        if(!stage.engine)continue
        const prepared = await preparePrompts(store, () => 'http://127.0.0.1', {...taskRun,stageIndex}, stage, AbortSignal.timeout(15_000),
          stage.kind === 'test' ? '测试执行后提供结果。' : undefined, 'draft')
        const assembly = prepared.freshAssembly()
        stageTexts[stageIndex]=assembly.text
        previewText ??= assembly.text
        contextItems = assembly.context.items.map(item => ({ id: item.id, status: item.status, label: item.label }))
      }
    } catch {
      previewText = undefined
    }
  } else {
    fingerprint = configFingerprint(store, project.id, iteration.id, undefined, undefined)
  }

  const reviewId = randomUUID()
  const idempotencyKey = `review:${input.requestId}:${input.version}`
  return {
    reviewId, idempotencyKey, requestId: input.requestId, version: input.version, guestId: data.guestId,
    projectId: project.id, iterationId: iteration.id, requestType: String(data.request.type),
    taskId, candidates, normalizedResources: candidates, createdTask: hasTask,
    fingerprint,
    taskInput, taskRun, goalImagesWithContent,
    preview: {
      resources: combinedResources.map(resource => ({ id: resource.id, name: resource.name, kind: resource.kind, ...(resource.iterationId ? { iterationId: resource.iterationId } : {}) })),
      stages: (hasTask ? stagesForPreview : []).map(stage => ({ name: stage.name, allResources: stage.allResources, resourceIds: [...stage.resourceIds] })),
      delivery: stagesForPreview.map((stage,index)=>({name:stage.name,text:stageTexts[index],items:combinedResources.map(item=>{
        const selected=stage.resourceIds.includes(item.id)
        const appended=!!taskRun?.extraResourceIds?.includes(item.id)
        return {name:item.name,selected,appended,mode:!stage.engine || (!selected&&!appended)?'excluded':isApiExecutor(stage.engine)
          ? sharing(item,taskRun!,stage) : 'local'}
      })})),
      instructionSnapshot, provenanceIssues, text: previewText, contextItems, goalImages,
    },
    createdAt: createdAt,
  }
}

function templateFor(store: Store, templateId: string | undefined) {
  return templateId ? store.getConfig('templates', templateId) : undefined
}

function provenanceCandidates(store: Store, skills: readonly ProvenanceCandidate[] | undefined): ProvenanceCandidate[] {
  return [...store.listConfig('instructions') as unknown as ProvenanceCandidate[], ...(skills ?? [])]
}

export function commitCombinedReview(service: CollaborationService, plan: PreparedReviewPlan, options: {
  externalNote?: string; internalNote?: string; hooks?: ReviewHooks; now?: number
} = {}): ReviewCommitResult {
  const store = service.store
  const now = options.now ?? service.now()
  const hooks = options.hooks ?? {}
  hooks.beforeCommit?.()
  const transactionResult = store.transaction(() => {
    const existing = service.db.prepare('SELECT * FROM collab_reviews WHERE idempotency_key = ?').get(plan.idempotencyKey) as Record<string, unknown> | undefined
    if (existing) {
      const payload = JSON.parse(String(existing.payload_json)) as ReviewCommitResult
      return { ...payload, created: false }
    }
    const data = loadReviewRequest(service, plan.requestId, plan.version)
    if (data.request.status !== 'pending') {
      throw new CollaborationError('request_locked', 409, '当前请求状态不可处理')
    }
    if (Number(data.request.current_version) !== plan.version) {
      throw new CollaborationError('version_conflict', 409, '请求已有新版本，请刷新后核对')
    }
    if (String(data.request.guest_id) !== plan.guestId) throw new CollaborationError('request_changed', 409, '请求归属已变化')
    const project = store.getConfig('projects', plan.projectId)
    const iteration = store.getConfig('iterations', plan.iterationId)
    if (!project || !iteration || !writableRequest(store,plan.requestId) || plan.projectId!==data.projectId || plan.iterationId!==data.iterationId) {
      throw new CollaborationError('scope_unavailable', 409, '项目或迭代已归档或删除')
    }
    const fingerprint = configFingerprint(store, plan.projectId, plan.iterationId, plan.taskInput?.engineId, plan.taskInput?.templateId)
    if (fingerprint !== plan.fingerprint) throw new CollaborationError('configuration_changed', 409, '配置已变化，请重新预览确认')
    // Save candidate elements (preallocated stable ids).
    for (const resource of plan.candidates) {
      const { id, ...config } = resource
      store.saveConfig('resources', config as Config<'resources'>, id)
    }
    hooks.afterResources?.()
    let runEventSeq: number | undefined
    if (plan.taskRun) {
      const run = { ...plan.taskRun, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }
      const event = store.writeRun(run, true, true, plan.goalImagesWithContent)
      runEventSeq = store.insertEvent(run, 'system', '任务已保存', { text: '来自协作请求的待开始任务，尚未执行' }).seq
      // Keep a valid event order and persist the final run JSON with saved state (writeRun already wrote it).
      if (event.seq) runEventSeq = Math.max(runEventSeq, event.seq)
      hooks.afterRun?.()
    }
    const hasTask = !!plan.taskRun
    const status: CollaborationRequestStatus = guestStatusForDecision(hasTask)
    const elementIds = plan.candidates.map(item => item.id)
    const updated = service.db.prepare(`UPDATE collab_requests SET status = ?, updated_at = ?, current_version = current_version,
      task_id = ?, element_ids_json = ?, external_note = ?, internal_note = ? WHERE id = ? AND current_version = ? AND status = 'pending'`)
      .run(status, now, plan.taskId ?? null, JSON.stringify(elementIds), options.externalNote ?? String(data.request.external_note ?? ''),
        options.internalNote ?? String(data.request.internal_note ?? ''), plan.requestId, plan.version)
    if (Number(updated.changes) !== 1) throw new CollaborationError('version_conflict', 409, '请求状态已变化')
    for (const resource of plan.candidates) {
      service.db.prepare('INSERT INTO collab_links (request_id, version, kind, target_id, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(plan.requestId, plan.version, 'element', resource.id, now)
    }
    if (plan.taskId) {
      service.db.prepare('INSERT INTO collab_links (request_id, version, kind, target_id, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(plan.requestId, plan.version, 'task', plan.taskId, now)
    }
    const result: ReviewCommitResult = {
      reviewId: plan.reviewId, requestId: plan.requestId, version: plan.version, status,
      taskId: plan.taskId, runId: plan.taskId, elementIds, created: true,
      provenanceIssues: plan.preview.provenanceIssues,
      notifications: plan.taskId ? [{ kind: 'task', taskId: plan.taskId }] : [],
    }
    service.db.prepare(`INSERT INTO collab_reviews (id, request_id, version, decision, idempotency_key, payload_json, created_at)
      VALUES (?, ?, ?, 'approved', ?, ?, ?)`)
      .run(plan.reviewId, plan.requestId, plan.version, plan.idempotencyKey, JSON.stringify(result), now)
    hooks.afterReviewRow?.()
    service.db.prepare('INSERT INTO collab_audit (guest_id, action, detail_json, created_at) VALUES (?, ?, ?, ?)')
      .run(plan.guestId, 'request_reviewed', JSON.stringify({ requestId: plan.requestId, version: plan.version, taskId: plan.taskId, elementIds, runEventSeq }), now)
    return result
  })
  if (transactionResult.created) options.hooks?.onCommitted?.(transactionResult)
  return transactionResult
}

export function currentPlanFingerprint(store: Store, plan: Pick<PreparedReviewPlan, 'projectId' | 'iterationId' | 'taskInput'>) {
  return configFingerprint(store, plan.projectId, plan.iterationId, plan.taskInput?.engineId, plan.taskInput?.templateId)
}
