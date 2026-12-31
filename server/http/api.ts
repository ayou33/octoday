import { redact } from '../security.ts'
import { deliveryFilters } from '../../shared/task-review.ts'
import { historyParams, historyRoute } from '../project-history/http.ts'
import { changeStrategy } from '../run/strategy.ts'
import { taskQuality } from '../run/quality.ts'
import { applyKnowledgeSuggestion, knowledgeSuggestions } from '../knowledge-suggestions.ts'
import { ignoreKnowledgeMaintenance, knowledgeMaintenancePage } from '../knowledge-maintenance.ts'
import { taskTrail } from '../run/task-trail.ts'
import { isDeepStrictEqual } from 'node:util'
import { promptTemplateError, promptTemplateLimit } from '../../shared/prompt-templates.ts'
import { promptTemplates } from '../prompts/catalog.ts'
import { promptInstructions, promptTemplateDetail, requirePromptTemplate, savePromptTemplate } from '../prompts/templates.ts'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { isApiExecutor, statusLabels } from '../../shared/contracts.ts'
import type { Config, ConfigKind, WorkspaceStatus } from '../../shared/contracts.ts'
import { accountWriteSchema, agentGuideWriteSchema, agentPromptWriteSchema, configSchemas, dispatchSchema, draftPreviewSchema, iterationActionSchema, iterationWriteSchema, launchCheckSchema, planDatePatchSchema, planDateSchema, planDatesSchema, planReportSchema, projectActionSchema, projectWriteSchema, runFollowupSchema, runTitleSchema, skillSourceCreateSchema, skillSourceUpdateSchema } from '../../shared/schemas.ts'
import type { ProjectIcon, ProjectIconImageType } from '../../shared/project-icons.ts'
import { planStatuses } from '../../shared/plans.ts'
import { planScheduleChangeSchema, planScheduleCreateSchema, planTaskCandidatesSchema } from '../../shared/schemas.ts'
import { taskScheduleChangeSchema, taskScheduleCreateSchema, taskScheduleSnapshotSchema } from '../../shared/schemas.ts'
import { approvalModes } from '../../shared/engines.ts'
import { apiModels } from '../executors/api/models.ts'
import { localModels } from '../executors/local/models.ts'
import { modelApiId } from '../../shared/prompt-optimizer.ts'
import { storageApi } from './storage.ts'
import { memorySchema, factDraftSchema, mergeSchema, experienceFeedbackSchema, experienceOriginSchema, experienceRuleSchema, experienceSettingsSchema, experienceUpdateSchema } from '../../shared/project-experience-schemas.ts'
import { browseDirectories, findDroppedPath } from '../directories.ts'
import { checkMcp, mcpOverview, mcpAdapter } from '../executors/local/engine-mcp.ts'
import { inspectEngine, localEngines } from '../executors/local/connections.ts'
import { HttpError } from '../errors.ts'
import { normalizeGuideFile } from '../resources/guide-files.ts'
import { generateLocalText } from '../prompts/local.ts'
import { buildPlanReport } from '../plan-report.ts'
import { libraryUsage, experienceUsagePage } from '../experience-usage.ts'
import { remember, createFactDraft, mergeExperiences, deleteExperience, draftFromSource, ExperienceDuplicateError, experienceProject, experienceSources, experienceTurns, feedbackForRun, listProjectExperiences, pendingExperienceCount, reviewExperiences, saveExperienceFeedback, scanProjectExperiences, submitExperiences, suggestExperience, updateExperience } from '../project-experiences.ts'
import { checkExperienceExecutor, experienceGenerator, experienceSettings, saveExperienceSettings } from '../experience-learning.ts'
import type { ExperienceLearning } from '../experience-learning.ts'
import { agentPromptOptimizerSchema, generateModelText, generateOptimization, inspectModelApi, modelApiProviderSchema, modelApiSettingsSchema, optimizeAgentPrompt, optimizePrompt, optimizerInputSchema, optimizerSettingsSchema } from '../executors/api/model.ts'
import type { TextGenerator } from '../executors/api/model.ts'
import { linkError } from '../../shared/facts.ts'
import { accountOrigin, localPath, projectDirectory, resolveResource, webUrl } from '../resources/index.ts'
import { browserLoginCapability, browserVerificationTimeoutMs, cancelBrowserLogins, cancelBrowserVerification, continueBrowserVerification, listBrowserVerifications, testBrowserLogin } from '../resources/browser-login.ts'
import { browserLoginSettings } from '../resources/browser-admission.ts'
import { isWebLoginAccount, usesSavedPassword } from '../../shared/web-login.ts'
import { object } from '../rpc.ts'
import type { Store } from '../storage/index.ts'
import type { Preferences } from '../../shared/preferences.ts'
import type { TaskNotificationDelivery } from '../task-notification-delivery.ts'
import type { Workflow } from '../run/workflow.ts'
import type { AutomaticWorkspaceMcp } from '../workspace/mcp-setup.ts'
import { guidanceLimit } from '../../shared/workspaces.ts'
import { workspaceGuidance, saveWorkspaceGuidance } from '../workspace/instructions.ts'
import { createWorkspaceConnection, defaultWorkspace, requireActiveProject, revokeWorkspaceConnections, saveWorkspaceSharing } from '../workspace/sharing.ts'
import { workspaceDiagnostics, workspaceSharingWithDiagnostics } from '../workspace/diagnostics.ts'
import { clearWorkspaceCalls, saveWorkspaceUsageSettings, workspaceCalls, workspaceUsage, workspaceUsageSettings } from '../workspace/calls.ts'
import { conversation, conversationTurns } from '../run/conversation-branches.ts'
import { sessionContextUsage } from '../run/session-context-usage.ts'
import { events, json, publicRun, send, taskNoticeEvents, taskRequestLimit } from './respond.ts'
import { taskReviewSchema } from '../../shared/schemas.ts'
import { attentionContinuations, setTaskAttentionResolved, taskAttention } from '../run/task-attention.ts'
import { scanDocsTodos } from '../todos/docs.ts'
import { addManualTodo, readManualTodos, removeManualTodo, updateManualTodo } from '../todos/store.ts'
import { todoCreateSchema, todoUpdateSchema } from '../../shared/todos.ts'
import { defaultSkillCatalog, openWithDefaultApp } from '../skills.ts'
import type { SkillCatalog } from '../skills.ts'

export type ApiDeps = {
  root: string
  store: () => Store
  workflow: () => Workflow
  preferences: () => Preferences
  automaticMcp: AutomaticWorkspaceMcp
  taskNotifications: TaskNotificationDelivery
  eventStreams: Set<ServerResponse>
  refreshWorkspaceMcp: (background?: boolean) => Promise<void>
  workbenchOrigin: () => string
  experienceLearning?: ExperienceLearning
  skills?: SkillCatalog
}

function statusResult<T>(read: () => T) {
  try { return { data: read() } }
  catch (error) {
    console.error('读取工作台状态失败', error)
    return { error: '暂时无法刷新，请稍后重试' }
  }
}

function resolveProjectIcon(
  requested: Config<'projects'>['icon'],
  existing: Config<'projects'>['icon'] | undefined,
  iconImage: { mimeType: ProjectIconImageType; data: string } | undefined,
  projectId: string,
  store: Store,
): ProjectIcon | undefined {
  if (!requested) {
    store.deleteProjectIcon(projectId)
    return undefined
  }
  if (requested.kind === 'emoji') {
    store.deleteProjectIcon(projectId)
    return { kind: 'emoji', emoji: requested.emoji }
  }
  if (iconImage) {
    store.writeProjectIcon(projectId, iconImage)
    return { kind: 'image', mimeType: iconImage.mimeType, revision: Date.now() }
  }
  if (existing?.kind === 'image' && existing.mimeType === requested.mimeType && store.hasProjectIcon(projectId)) {
    return { kind: 'image', mimeType: existing.mimeType, revision: existing.revision ?? 1 }
  }
  throw HttpError.coded(400, 'invalid_icon')
}

function configuredOptimizer(store: Store, expectedExecutorId?: string): TextGenerator {
  const config = store.promptOptimizer()
  const executor = config.enabled ? store.getExecutor(config.executorId, 'optimization') : undefined
  if (!executor) throw HttpError.coded(409, 'optimizer_disabled')
  if (expectedExecutorId && expectedExecutorId !== executor.id) throw HttpError.coded(409, 'optimizer_changed')
  if (isApiExecutor(executor)) {
    const key = store.modelApiKey(executor.id)
    return (input, instructions) => generateModelText(executor, key, input, instructions)
  }
  const excludedEnv = store.listConfig('accounts').map(account => account.secretEnv)
  return (input, instructions) => generateLocalText(executor, excludedEnv, input, instructions)
}

export async function api(deps: ApiDeps, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[]) {
  const store = deps.store()
  const workflow = deps.workflow()
  const skillCatalog = deps.skills ?? defaultSkillCatalog
  const { automaticMcp, taskNotifications, eventStreams } = deps
  const [, section, id, action, requestId] = parts
  if (section === 'todos') {
    const dataDirectory = deps.preferences().dataDirectory
    if (parts.length === 2) {
      if (req.method === 'GET') {
        const [docs, manual] = await Promise.all([scanDocsTodos(deps.root), readManualTodos(dataDirectory)])
        return send(res, { docs, manual })
      }
      if (req.method === 'POST') {
        const input = todoCreateSchema.parse(await json(req, 1024))
        return send(res, await addManualTodo(dataDirectory, input), 201)
      }
      throw HttpError.coded(405, 'method_not_allowed')
    }
    if (parts.length === 3 && id) {
      if (req.method === 'PATCH') {
        const input = todoUpdateSchema.parse(await json(req, 1024))
        return send(res, await updateManualTodo(dataDirectory, id, input))
      }
      if (req.method === 'DELETE') {
        return send(res, await removeManualTodo(dataDirectory, id))
      }
      throw HttpError.coded(405, 'method_not_allowed')
    }
    throw HttpError.coded(404, 'route_missing')
  }
  if (section === 'web-login') {
    if (req.method === 'GET' && id === 'capability' && parts.length === 3) return send(res, browserLoginCapability())
    if (req.method === 'GET' && id === 'verifications' && parts.length === 3) return send(res, listBrowserVerifications())
    if (req.method === 'POST' && id === 'verifications' && parts.length === 5) {
      const verificationId = action
      const operation = requestId
      if (operation === 'continue') {
        if (!continueBrowserVerification(verificationId)) throw HttpError.coded(404, 'session_expired')
        return send(res, { ok: true })
      }
      if (operation === 'cancel') {
        if (!cancelBrowserVerification(verificationId)) throw HttpError.coded(404, 'session_expired')
        return send(res, { ok: true })
      }
      throw HttpError.coded(405, 'method_not_allowed')
    }
    throw HttpError.coded(404, 'route_missing')
  }
  if (section === 'accounts' && id && action === 'test-login' && req.method === 'POST' && parts.length === 4) {
    const account = store.getConfig('accounts', id)
    if (!account) throw HttpError.coded(404, 'config_deleted')
    if (account.type !== 'browser') throw HttpError.coded(400, 'web_login_invalid')
    browserLoginSettings(account)
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    try {
      const result = await testBrowserLogin(account, current => store.readAccountPassword(current),
        AbortSignal.any([controller.signal, AbortSignal.timeout(browserVerificationTimeoutMs() + 30_000)]))
      return send(res, result)
    } finally { res.off('close', cancel) }
  }
  if (section === 'resource-health' && id && parts.length === 3 && req.method === 'POST') {
    const item = store.getConfig('resources', id)
    const project = item && store.getConfig('projects', item.projectId)
    const iteration = item?.iterationId && store.getConfig('iterations', item.iterationId)
    if (!item || !project || project.archivedAt || (item.iterationId && (!iteration || iteration.archivedAt || iteration.projectId !== project.id))) {
      throw HttpError.coded(404, 'resource_missing')
    }
    if (item.kind !== 'file' && !(item.kind === 'url' && item.fetch)) throw HttpError.coded(400, 'resource_read_disabled')
    const itemAccount = item.accountId ? store.getConfig('accounts', item.accountId) : undefined
    const healthTimeout = itemAccount?.type === 'browser' ? browserVerificationTimeoutMs() + 30_000 : 12_000
    try {
      const result = await resolveResource(item, store.listConfig('accounts'), project.directory, AbortSignal.timeout(healthTimeout),
        account => store.readResourcePassword(account, item), store)
      return send(res, { available: !result.readError })
    } catch (error) {
      if (error instanceof HttpError && error.errorCode === 'resource_failure') {
        return send(res, { available: false, code: error.errorCode, params: error.params })
      }
      return send(res, { available: false })
    }
  }
  if (section === 'task-quality' && id === 'strategy' && parts.length === 3 && req.method === 'PUT') {
    const input = z.object({ projectId: z.string().min(1).max(100), mode: z.enum(['baseline', 'adaptive']),
      revision: z.number().int().nonnegative().safe() }).parse(await json(req, 512))
    return send(res, changeStrategy(store, input.projectId, input))
  }
  if (section === 'task-quality' && req.method === 'GET' && parts.length === 2) {
    const query = z.object({ projectId: z.string().min(1), iterationId: z.string().min(1).optional() }).parse(Object.fromEntries(url.searchParams))
    const project = store.getConfig('projects', query.projectId)
    const iteration = query.iterationId && store.getConfig('iterations', query.iterationId)
    if (!project || project.archivedAt || (query.iterationId && (!iteration || iteration.archivedAt || iteration.projectId !== project.id))) {
      throw HttpError.coded(404, 'evaluation_scope')
    }
    return send(res, taskQuality(store, project.id, query.iterationId))
  }
  if (section === 'workspace-status' && req.method === 'GET' && parts.length === 2) {
    const status: WorkspaceStatus = {
      dataDirectory: deps.preferences().dataDirectory,
      activity: statusResult(() => store.activeRunCount()),
      executionReviews: statusResult(() => workflow.executionReviews()),
      experiences: statusResult(() => pendingExperienceCount(store)),
      plans: statusResult(() => {
        const projects = new Set(store.listConfig('projects').filter(project => !project.archivedAt).map(project => project.id))
        const iterations = store.listConfig('iterations').flatMap(({ projectId, archivedAt, schedule }) =>
          projects.has(projectId) && !archivedAt && schedule ? [schedule] : [])
        return {
          items: [...store.listConfig('plan-items'), ...iterations].map(({ endDate, status }) => ({ endDate, status })),
          tasks: store.scheduledTaskBrief(true),
        }
      }),
    }
    return send(res, status)
  }
  if (section === 'storage') return storageApi(deps, req, res, parts)
  if (section === 'plans' && id === 'calendar' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.calendar(planDatesSchema.parse(Object.fromEntries(url.searchParams))))
  }
  if (section === 'plans' && id === 'tasks' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.scheduledTasks(planDatesSchema.parse(Object.fromEntries(url.searchParams))))
  }
  if (section === 'plans' && id === 'task-candidates' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.unscheduledProjectTasks(planTaskCandidatesSchema.parse(Object.fromEntries(url.searchParams))))
  }
  if (section === 'plans' && id === 'task-brief' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.scheduledTaskBrief())
  }
  if (section === 'plans' && id === 'order' && parts.length === 3) {
    if (req.method === 'GET') return send(res, store.calendarPlanOrder(planDatesSchema.parse(Object.fromEntries(url.searchParams))))
    if (req.method === 'POST') {
      const { date, ids } = z.object({ date: planDateSchema, ids: z.array(z.string().min(1).max(120)).min(2).max(1000)
        .refine(ids => new Set(ids).size === ids.length, '计划顺序有重复项') }).parse(await json(req))
      return send(res, { date, ids: store.saveCalendarPlanOrder(date, ids) })
    }
  }
  if (section === 'plans' && action && parts.length === 5 && parts[4] === 'status' && req.method === 'PATCH' && (id === 'tasks' || id === 'iterations')) {
    const { status, expected } = z.object({ status: z.enum(planStatuses), expected: z.enum(planStatuses) }).strict().parse(await json(req))
    workflow.setPlanStatus(id, action, status, expected)
    return send(res, { status })
  }
  if (section === 'plans' && action && parts.length === 4 && req.method === 'POST' && (id === 'tasks' || id === 'iterations')) {
    const input = await json(req)
    if (id === 'tasks') {
      const { projectId, expectedStatus, ...schedule } = taskScheduleCreateSchema.parse(input)
      return send(res, publicRun(workflow.updateTaskPlan(action, schedule, projectId, undefined, expectedStatus)), 201)
    }
    const { projectId, expectedStatus, ...schedule } = planScheduleCreateSchema.parse(input)
    const iteration = store.getConfig('iterations', action)
    if (!iteration) throw HttpError.coded(404, 'iteration_missing')
    if (iteration.projectId !== projectId) throw HttpError.coded(409, 'iteration_moved')
    if (expectedStatus && expectedStatus !== (iteration.planStatus ?? 'planned')) throw HttpError.coded(409, 'schedule_changed')
    if (iteration.schedule) throw HttpError.coded(409, 'iteration_scheduled')
    return send(res, store.saveIteration({ ...iteration, schedule }, action), 201)
  }
  if (section === 'plans' && action && parts.length === 4 && req.method === 'PATCH') {
    if (id === 'tasks') {
      const { expectedSchedule, ...schedule } = taskScheduleChangeSchema.parse(await json(req))
      return send(res, publicRun(workflow.updateTaskPlan(action, schedule, undefined, expectedSchedule)))
    }
    if (id === 'iterations') {
      const { expectedSchedule, ...patch } = planScheduleChangeSchema.extend({
        expectedSchedule: planScheduleChangeSchema.optional(),
      }).parse(await json(req))
      const iteration = store.getConfig('iterations', action)
      if (!iteration?.schedule) throw HttpError.coded(404, 'schedule_missing')
      if (expectedSchedule) {
        const current = { ...iteration.schedule, name: iteration.name, notes: iteration.schedule.notes ?? '' }
        for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
          if (expectedSchedule[key] !== current[key] && patch[key] !== current[key]) throw HttpError.coded(409, 'schedule_changed')
        }
      }
      const { name, ...fields } = patch
      const schedule = { ...iteration.schedule, ...fields }
      planDatesSchema.parse(schedule)
      return send(res, store.saveIteration({ ...iteration, name: name ?? iteration.name, schedule }, action))
    }
  }
  if (section === 'plans' && id === 'tasks' && action && parts.length === 4 && req.method === 'DELETE') {
    const expected = taskScheduleSnapshotSchema.parse(await json(req))
    return send(res, publicRun(workflow.removeTaskPlan(action, expected)))
  }
  if (section === 'plans' && id === 'report' && parts.length === 3 && req.method === 'POST') {
    return send(res, await buildPlanReport(store, planReportSchema.parse(await json(req)), deps.workbenchOrigin()))
  }
  if (req.method === 'GET' && section === 'ping' && parts.length === 2) return send(res, { ready: true })
  if (section === 'task-notifications' && parts.length === 3) {
    if (req.method === 'GET' && id === 'events') return taskNoticeEvents(res, z.uuid().parse(url.searchParams.get('client')), taskNotifications, eventStreams, store)
    if (req.method === 'POST') {
      const client = z.uuid().parse(id)
      const { revision, active, delivered } = z.object({ revision: z.number().int().positive().safe(), active: z.boolean(),
        delivered: z.number().int().positive().safe().optional() }).parse(await json(req, 256))
      return send(res, { accepted: taskNotifications.report(client, revision, active, delivered) })
    }
  }
  if (req.method === 'GET' && section === 'catalog' && parts.length === 2) {
    const catalog = store.catalog()
    const promptOptimizer = store.promptOptimizer()
    const [skillScan, engineAvailability] = await Promise.all([
      skillCatalog.scan(store),
      localEngines(catalog.engines, catalog.accounts.map(account => account.secretEnv)),
    ])
    return send(res, { ...catalog, skills: skillScan.skills, skillSources: skillScan.sources, promptOptimizer, engineAvailability })
  }
  if (section === 'skills') {
    if (req.method === 'GET' && parts.length === 2) {
      const projectId = url.searchParams.get('projectId') ?? undefined
      if (url.searchParams.get('refresh') === '1') skillCatalog.invalidate()
      return send(res, await skillCatalog.scan(store, projectId ? { projectId } : {}))
    }
    if (req.method === 'POST' && id === 'refresh' && parts.length === 3) {
      skillCatalog.invalidate()
      return send(res, await skillCatalog.scan(store))
    }
    if (id === 'sources' && parts.length === 3) {
      if (req.method === 'GET') return send(res, { sources: (await skillCatalog.scan(store)).sources })
      if (req.method === 'POST') {
        const input = skillSourceCreateSchema.parse(await json(req))
        if (!isAbsolute(input.path)) throw HttpError.coded(400, 'absolute_path')
        const source = store.saveManualSkillSource({ path: resolve(input.path), projectId: input.projectId ?? undefined })
        skillCatalog.invalidate()
        return send(res, { source, ...await skillCatalog.scan(store) }, 201)
      }
    }
    if (id === 'sources' && action && parts.length === 4) {
      if (req.method === 'PUT') {
        const patch = skillSourceUpdateSchema.parse(await json(req))
        const source = store.updateManualSkillSource(action, patch)
        skillCatalog.invalidate()
        return send(res, { source, ...await skillCatalog.scan(store) })
      }
      if (req.method === 'DELETE') {
        if (!store.deleteManualSkillSource(action)) throw HttpError.coded(404, 'scan_missing')
        skillCatalog.invalidate()
        return send(res, { removed: true, ...await skillCatalog.scan(store) })
      }
    }
    if (req.method === 'GET' && id && action === 'content' && parts.length === 4) {
      const result = await skillCatalog.content(store, id)
      if (!result) throw HttpError.coded(404, 'skill_file_changed')
      return send(res, { content: result.content })
    }
    if (req.method === 'POST' && id && action === 'open' && parts.length === 4) {
      const skill = await skillCatalog.open(store, id)
      if (!skill) throw HttpError.coded(404, 'skill_file_changed')
      return send(res, { opened: true })
    }
    if (req.method === 'PUT' && id && parts.length === 3) {
      const { enabled } = z.object({ enabled: z.boolean() }).parse(await json(req))
      const scan = await skillCatalog.scan(store)
      const skill = scan.skills.find(item => item.id === id)
      if (!skill) throw HttpError.coded(404, 'skill_changed')
      store.setSkillEnabled(id, enabled)
      return send(res, { ...skill, enabled })
    }
  }
  if (section === 'workspace-guidance' && parts.length === 2) {
    if (req.method === 'GET') return send(res, workspaceGuidance(store))
    if (req.method === 'PUT') {
      const { expected, custom } = z.object({
        expected: z.string().max(guidanceLimit), custom: z.string().max(guidanceLimit).trim(),
      }).strict().parse(await json(req, 64_000))
      return send(res, saveWorkspaceGuidance(store, expected, custom))
    }
  }
  if (section === 'workspaces' && id && !requestId) {
    if (!action && req.method === 'GET') return send(res, await workspaceSharingWithDiagnostics(store, id, automaticMcp.status(id), { origin: deps.workbenchOrigin() }))
    if ((action === 'check' || action === 'diagnose') && (req.method === 'POST' || req.method === 'GET')) {
      const automatic = automaticMcp.status(id)
      return send(res, { diagnostics: await workspaceDiagnostics(store, id, automatic, { origin: deps.workbenchOrigin() }), automatic })
    }
    if (action === 'diagnostics' && req.method === 'GET') return send(res, await workspaceDiagnostics(store, id, automaticMcp.status(id), { origin: deps.workbenchOrigin() }))
    if (action === 'default' && req.method === 'GET') return send(res, await defaultWorkspace(store, id))
    if (!action && req.method === 'PUT') {
      const { directory, iterationId } = z.object({ directory: z.string().min(1).max(1000),
        iterationId: z.string().min(1).max(100).nullish() }).parse(await json(req))
      const automatic = automaticMcp.status(id)
      return send(res, { ...await saveWorkspaceSharing(store, id, directory, iterationId), automatic, diagnostics: await workspaceDiagnostics(store, id, automatic, { origin: deps.workbenchOrigin() }) })
    }
    if (action === 'automatic' && req.method === 'PUT') {
      const { enabled, install } = z.object({ enabled: z.boolean(), install: z.boolean().optional() }).parse(await json(req))
      const project = store.getConfig('projects', id)
      if (!project) throw HttpError.coded(404, 'project_missing')
      if (project.archivedAt) throw HttpError.coded(409, 'project_archived')
      store.saveWorkspaceSettings(id, { ...store.workspaceSettings(id), autoMcp: enabled })
      await deps.refreshWorkspaceMcp()
      return send(res, automaticMcp.status(id, enabled && install))
    }
    if (action === 'connection' && req.method === 'POST') {
      const { directory } = z.object({ directory: z.string().min(1).max(1000) }).parse(await json(req))
      return send(res, await createWorkspaceConnection(store, id, directory, deps.workbenchOrigin()))
    }
    if (action === 'connection' && req.method === 'DELETE') {
      return send(res, revokeWorkspaceConnections(store, id))
    }
  }
  if (section === 'workspace-usage') {
    if (req.method === 'GET' && parts.length === 2) {
      const query = z.object({ range: z.enum(['today', '7d', '30d']).default('30d'), projectId: z.string().min(1).max(100).optional() })
        .parse(Object.fromEntries(url.searchParams))
      return send(res, await workspaceUsage(store, query.range, query.projectId))
    }
    if (req.method === 'PUT' && (parts.length === 2 || parts[2] === 'settings')) {
      const input = z.object({ enabled: z.boolean(), retentionDays: z.number().int().min(1).max(365) }).strict().parse(await json(req, 4096))
      const settings = saveWorkspaceUsageSettings(store, input)
      return send(res, { ...await workspaceUsage(store, '30d'), settings })
    }
    if (req.method === 'POST' && parts[2] === 'clear') {
      z.object({ confirm: z.literal(true) }).parse(await json(req, 1024))
      return send(res, { cleared: clearWorkspaceCalls(store), settings: workspaceUsageSettings(store) })
    }
  }
  if (section === 'workspace-calls') {
    if (req.method === 'GET' && parts.length === 2) {
      const query = z.object({
        projectId: z.string().min(1).max(100).optional(), directory: z.string().min(1).max(1000).optional(),
        tool: z.string().min(1).max(100).optional(), outcome: z.enum(['ok', 'failed', 'timeout', 'cancelled', 'unknown']).optional(),
        source: z.enum(['automatic', 'manual', 'unknown']).optional(), callType: z.enum(['tool', 'hook', 'validation']).optional(),
        from: z.string().max(100).optional(), to: z.string().max(100).optional(), cursor: z.string().max(500).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }).parse(Object.fromEntries(url.searchParams))
      return send(res, workspaceCalls(store, query))
    }
    if (req.method === 'DELETE' && parts.length === 2) {
      z.object({ confirm: z.literal(true) }).parse(await json(req, 1024))
      return send(res, { cleared: clearWorkspaceCalls(store), settings: workspaceUsageSettings(store) })
    }
  }
  if (section === 'knowledge-maintenance') {
    if (req.method === 'GET' && parts.length === 2) {
      const query = z.object({ projectId: z.string().min(1).max(100), iterationId: z.string().min(1).max(100).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(), offset: z.coerce.number().int().min(0).max(1_000_000).optional() })
        .parse(Object.fromEntries(url.searchParams))
      return send(res, knowledgeMaintenancePage(store, query.projectId, query.iterationId, {
        ...(query.limit !== undefined ? { limit: query.limit } : {}), ...(query.offset !== undefined ? { offset: query.offset } : {}),
      }))
    }
    if (req.method === 'POST' && parts.length === 3 && parts[2] === 'ignore') {
      const input = z.object({ projectId: z.string().min(1).max(100), fingerprint: z.string().min(16).max(128) }).parse(await json(req, 2048))
      return send(res, ignoreKnowledgeMaintenance(store, input.projectId, input.fingerprint))
    }
  }
  if (section === 'knowledge-suggestions') {
    if (req.method === 'GET' && parts.length === 2) {
      const query = z.object({ projectId: z.string().min(1).max(100), iterationId: z.string().min(1).max(100).optional(),
        runId: z.string().min(1).max(100).optional() }).parse(Object.fromEntries(url.searchParams))
      return send(res, { suggestions: knowledgeSuggestions(store, query) })
    }
    if (req.method === 'POST' && parts.length === 3 && parts[2] === 'action') {
      const input = z.object({ action: z.enum(['save_project', 'save_iteration', 'update_existing', 'ignore', 'only_once']),
        fingerprint: z.string().min(16).max(128), projectId: z.string().min(1).max(100),
        iterationId: z.string().min(1).max(100).optional(), runId: z.string().min(1).max(100).optional(),
        expectedRevision: z.number().int().positive().safe().optional(),
        expectedExistingId: z.string().min(1).max(100).optional(),
        expectedExistingStatus: z.enum(['pending', 'active', 'dismissed', 'disabled']).optional(),
        expectedExistingIterationId: z.string().min(1).max(100).nullable().optional(),
        targetIterationId: z.string().min(1).max(100).optional(), scopeConfirmed: z.boolean().optional() }).parse(await json(req, 4096))
      return send(res, applyKnowledgeSuggestion(store, input))
    }
  }
  if (section === 'model-options' && parts.length === 3 && req.method === 'POST') {
    if (id === 'api') {
      const input = z.object({ provider: modelApiProviderSchema, profileId: z.string().max(100).optional(),
        apiKey: modelApiSettingsSchema.shape.apiKey }).parse(await json(req))
      const profile = store.modelApis().find(item => item.id === input.profileId && item.provider === input.provider)
      const key = input.apiKey ?? (profile?.hasApiKey ? store.modelApiKey(profile.id) : undefined)
      if (!key) throw HttpError.coded(400, 'model_key_required')
      return send(res, await apiModels(input.provider, key))
    }
    if (id === 'local') {
      const input = configSchemas.engines.pick({ provider: true, executable: true, mode: true, model: true })
        .extend({ engineId: z.string().max(100), projectId: z.string().max(100).optional() }).parse(await json(req))
      const saved = store.getConfig('engines', input.engineId)
      if (input.executable && (saved?.provider !== input.provider || saved.executable !== input.executable)) {
        throw HttpError.coded(400, 'save_cli')
      }
      const project = input.projectId ? store.getConfig('projects', input.projectId) : undefined
      if (input.projectId && !project) throw HttpError.coded(404, 'selected_project_missing')
      const cwd = project ? await projectDirectory(project.directory) : deps.root
      const engine = { ...input, id: input.engineId, name: saved?.name || input.provider }
      return send(res, await localModels(engine, cwd, store.listConfig('accounts').map(account => account.secretEnv)))
    }
  }
  if (section === 'model-apis') {
    if (req.method === 'GET' && parts.length === 2) return send(res, store.modelApis())
    if (req.method === 'POST' && parts.length === 2) {
      const { apiKey, ...config } = modelApiSettingsSchema.extend({ provider: modelApiProviderSchema }).parse(await json(req))
      const initial = modelApiId(config.provider)
      const exists = store.modelApis().some(profile => profile.id === initial)
      return send(res, store.saveModelApi(config, apiKey, exists ? `api:${randomUUID()}` : initial), 201)
    }
    const profile = id && store.modelApis().find(item => item.id === id)
    if (req.method === 'POST' && action === 'health' && parts.length === 4) {
      if (!profile) throw HttpError.coded(404, 'provider_missing')
      if (!profile.hasApiKey) return send(res, { status: 'key', message: '请先保存 API Key', elapsedMs: 0 })
      let key: string
      try { key = store.modelApiKey(profile.id) }
      catch { return send(res, { status: 'key', message: '无法读取保存的密钥，请重新保存', elapsedMs: 0 }) }
      return send(res, await inspectModelApi(profile, key))
    }
    if (req.method === 'PUT' && id && parts.length === 3) {
      if (id.startsWith('api:') && !profile) throw HttpError.coded(404, 'provider_missing')
      const provider = profile ? profile.provider : modelApiProviderSchema.parse(id)
      const { apiKey, ...config } = modelApiSettingsSchema.parse(await json(req))
      return send(res, store.saveModelApi({ provider, ...config }, apiKey, profile ? profile.id : undefined))
    }
    if (req.method === 'DELETE' && id && parts.length === 3) {
      if (id.startsWith('api:') && !profile) throw HttpError.coded(404, 'provider_missing')
      return send(res, store.deleteModelApi(id))
    }
  }
  if (section === 'prompt-templates' && !requestId) {
    if (!id && req.method === 'GET') return send(res, promptTemplates)
    const project = z.string().min(1).max(100).nullable().parse(url.searchParams.get('projectId')) ?? undefined
    if (id && !action && req.method === 'GET') return send(res, promptTemplateDetail(store, id, project))
    if (id && !action && req.method === 'PUT') {
      const expected = z.string().min(1).max(100)
      const input = z.union([z.strictObject({ expected, body: z.string().max(promptTemplateLimit) }),
        z.strictObject({ expected, activate: z.string().min(1).max(100).nullable() })]).parse(await json(req))
      return send(res, savePromptTemplate(store, id, project, input))
    }
    if (id && action === 'suggest' && req.method === 'POST') {
      const { executorId, body, feedback, example } = z.object({ executorId: z.string().max(150).optional(),
        body: z.string().max(promptTemplateLimit), feedback: z.string().trim().min(1).max(2000),
        example: z.string().max(3000).optional() }).parse(await json(req))
      const definition = requirePromptTemplate(id)
      const version = promptTemplateDetail(store, 'optimize-template').effective
      const suggestion = await generateOptimization(configuredOptimizer(store, executorId),
        { body, feedback, example, variables: definition.variables, required: definition.required, contract: definition.contract },
        promptInstructions('optimize-template', version))
      const error = promptTemplateError(definition, suggestion)
      if (error) throw HttpError.coded(502, 'template_validation', { detail: error })
      return send(res, { body: suggestion })
    }
  }
  if (section === 'prompt-optimizer' && parts.length === 2) {
    if (req.method === 'GET') return send(res, store.promptOptimizer())
    if (req.method === 'PUT') {
      return send(res, store.savePromptOptimizer(optimizerSettingsSchema.parse(await json(req))))
    }
    if (req.method === 'POST') {
      const input = optimizerInputSchema.parse(await json(req))
      const version = promptTemplateDetail(store, 'optimize-goal', input.projectId).effective
      return send(res, await optimizePrompt(configuredOptimizer(store, input.executorId), input, promptInstructions('optimize-goal', version)))
    }
  }
  if (section === 'project-experiences' && id && !requestId) {
    if (!action && req.method === 'GET') return send(res, listProjectExperiences(store, id))
    if (action === 'scan' && req.method === 'POST') {
      experienceProject(store, id, true)
      const { engineId, allowExternal } = z.object({ engineId: z.string().min(1).max(100), allowExternal: z.boolean().optional() }).parse(await json(req))
      const engine = store.getConfig('engines', engineId)
      if (!engine) throw HttpError.coded(404, 'engine_missing')
      const { generate, external } = experienceGenerator(store, engine.id)
      if (external && !allowExternal) throw HttpError.coded(409, 'cloud_consent')
      return send(res, await scanProjectExperiences(store, id, generate, { external }))
    }
    if (action && req.method === 'PUT') return send(res, updateExperience(store, id, action, experienceUpdateSchema.parse(await json(req))))
  }
  if (section === 'experiences' && id && parts.length === 4 && req.method === 'POST') {
    if (action === 'merge') return send(res, mergeExperiences(store, z.uuid().parse(id), mergeSchema.parse(await json(req))))
    if (action === 'fact') return send(res, createFactDraft(store, z.uuid().parse(id), factDraftSchema.parse(await json(req))))
  }
  if (section === 'experiences' && id && action === 'usage' && parts.length === 4 && req.method === 'GET') {
    const cursor = z.string().max(220).regex(/^[\dT:.Z+-]+\|[\w-]{1,128}\|\d{1,5}\|\d{1,6}$/).nullable().parse(url.searchParams.get('cursor'))
    return send(res, experienceUsagePage(store, z.uuid().parse(id), cursor ?? undefined))
  }
  if (section === 'experiences' && !action) {
    if (id === 'remember' && req.method === 'POST') {
      try { return send(res, remember(store, memorySchema.parse(await json(req)))) }
      catch (error) {
        if (error instanceof ExperienceDuplicateError) return send(res, { error: error.message, code: error.errorCode, params: error.params,
          ...(error.existing && { existing: error.existing }), matchedSource: error.matchedSource }, error.status)
        throw error
      }
    }
    if (!id && req.method === 'GET') return send(res, libraryUsage(store, listProjectExperiences(store)))
    if (id === 'check-executor' && req.method === 'POST') {
      const { executorId } = z.object({ executorId: z.string().trim().min(1).max(100) }).parse(await json(req, 512))
      return send(res, await checkExperienceExecutor(store, executorId, deps.root))
    }
    if (id === 'scan' && req.method === 'POST' && deps.experienceLearning) {
      return send(res, await deps.experienceLearning.runNow(store))
    }
    if (id === 'pending-count' && req.method === 'GET') return send(res, { pending: pendingExperienceCount(store) })
    if (id === 'settings') {
      if (req.method === 'GET') return send(res, { settings: experienceSettings(store), scan: deps.experienceLearning?.status(store) ?? { running: false } })
      if (req.method === 'PUT') {
        const settings = await saveExperienceSettings(store, experienceSettingsSchema.parse(await json(req)), deps.root)
        deps.experienceLearning?.configurationChanged()
        return send(res, settings)
      }
    } else if (id && req.method === 'PUT') {
      return send(res, updateExperience(store, undefined, z.uuid().parse(id), experienceUpdateSchema.parse(await json(req))))
    } else if (id && req.method === 'DELETE') {
      const { revision } = experienceUpdateSchema.pick({ revision: true }).parse(await json(req, 256))
      return send(res, deleteExperience(store, z.uuid().parse(id), revision))
    }
  }
  if (req.method === 'GET' && section === 'directories' && parts.length === 2) {
    return send(res, await browseDirectories(deps.root, url.searchParams.get('path'), url.searchParams.get('files') === '1'))
  }
  if (req.method === 'POST' && section === 'directories' && id === 'dropped-path' && parts.length === 3) {
    const input = z.object({ name: z.string().min(1).max(255), size: z.number().int().nonnegative().optional(),
      currentDirectory: z.string().max(4096).optional(), projectRoot: z.string().max(4096).optional() }).parse(await json(req))
    return send(res, await findDroppedPath(input))
  }
  if (section === 'config' && id === 'plan-day-marks' && parts.length <= 4) {
    if (req.method === 'GET' && !action) return send(res, store.listConfig(id))
    if (req.method === 'PUT' && action) {
      const date = planDateSchema.parse(action)
      const config = configSchemas[id].parse(await json(req))
      if (config.marks.length) return send(res, store.saveConfig(id, config, date))
      store.deleteConfig(id, date)
      return send(res, { id: date, marks: [] })
    }
    throw HttpError.coded(404, 'route_missing')
  }
  if (section === 'config' && id === 'projects' && action && requestId === 'icon' && parts.length === 5 && req.method === 'GET') {
    const { mimeType, bytes } = store.readProjectIcon(action)
    res.writeHead(200, { 'Content-Type': mimeType, 'Cache-Control': 'no-store' })
    return res.end(bytes)
  }
  if (section === 'config' && id === 'projects' && action && requestId === 'open-directory' && parts.length === 5 && req.method === 'POST') {
    const project = store.getConfig('projects', action)
    if (!project) throw HttpError.coded(404, 'project_missing')
    const directory = await projectDirectory(project.directory)
    try { await openWithDefaultApp(directory) }
    catch (error) { throw HttpError.coded(500, 'project_open', { detail: error instanceof Error ? error.message : String(error) }) }
    return send(res, { opened: true })
  }
  if (section === 'config' && (id === 'projects' || id === 'iterations') && action && requestId === 'agent-guide'
    && parts.length === 5 && req.method === 'PUT') {
    const input = await json(req)
    const snapshot = object(input)
    const guide = agentGuideWriteSchema.parse('expectedGuide' in snapshot ? snapshot.guide : input)
    const owner = id === 'iterations' ? store.getConfig('iterations', action)?.projectId : action
    const project = owner && store.getConfig('projects', owner)
    if (!project) throw HttpError.coded(404, 'guide_project_missing')
    const normalized = await normalizeGuideFile(guide, project.directory)
    if ('expectedGuide' in snapshot && (!isDeepStrictEqual(snapshot.expectedGuide, store.getConfig(id, action)?.agentGuide ?? null)
      || snapshot.expectedDirectory !== store.getConfig('projects', project.id)?.directory)) {
      throw HttpError.coded(409, 'guide_changed')
    }
    return send(res, store.saveAgentGuide(id, action, normalized ?? null))
  }
  if (section === 'config' && id && Object.hasOwn(configSchemas, id) && parts.length <= 4) {
    const kind = id as ConfigKind
    if (kind === 'instructions' && req.method === 'GET' && !action) return send(res, store.listConfig(kind))
    if (kind === 'iterations' && req.method === 'PATCH' && action) {
      const { action: transition } = z.object({ action: iterationActionSchema }).parse(await json(req))
      if (transition === 'archive' && workflow.hasIterationCleanup(action)) throw HttpError.coded(409, 'iteration_busy')
      return send(res, store.changeIteration(action, transition))
    }
    if (kind === 'projects' && req.method === 'PATCH' && action) {
      const { action: transition } = z.object({ action: projectActionSchema }).parse(await json(req))
      if (transition === 'archive' && workflow.hasProjectCleanup(action)) throw HttpError.coded(409, 'project_busy')
      return send(res, store.changeProject(action, transition))
    }
    if (kind === 'plan-items' && req.method === 'GET' && !action) return send(res, store.listConfig(kind))
    if (kind === 'plan-items' && req.method === 'POST' && action === 'reorder') {
      const ids = z.array(z.string().min(1).max(100)).min(2).parse(await json(req))
      return send(res, store.reorderPlans(ids))
    }
    if (kind === 'plan-items' && req.method === 'PATCH' && action) {
      const body = object(await json(req))
      const item = store.getConfig(kind, action)
      if (!item) throw HttpError.coded(404, 'plan_deleted')
      if (body.order !== undefined) {
        return send(res, store.setLegacyPlanOrder(action, z.number().int().nonnegative().parse(body.order)))
      }
      const patch = planDatePatchSchema.parse(body)
      const dates = planDatesSchema.parse({ ...item, ...patch })
      return send(res, store.saveConfig(kind, { ...item, ...dates }, action))
    }
    if (req.method === 'DELETE' && action) {
      if (kind === 'projects') {
        const confirmation = z.object({ name: z.string().min(1).max(150), archivedAt: z.iso.datetime() }).parse(await json(req, 2048))
        if (workflow.hasProjectCleanup(action)) throw HttpError.coded(409, 'project_cleanup')
        store.deleteProject(action, confirmation)
        deps.experienceLearning?.configurationChanged()
        await deps.refreshWorkspaceMcp()
        return send(res, { ok: true })
      }
      if (kind === 'iterations' || kind === 'resources') {
        const item = store.getConfig(kind, action)
        if (item && store.getConfig('projects', item.projectId)?.archivedAt) throw HttpError.coded(409, 'project_archived')
      }
      store.deleteConfig(kind, action)
      if (kind === 'accounts') cancelBrowserLogins({ accountId: action })
      if (kind === 'resources') cancelBrowserLogins({ resourceId: action })
      return send(res, { ok: true })
    }
    if ((req.method === 'POST' && !action) || (req.method === 'PUT' && action)) {
      const body = await json(req, action && kind !== 'accounts' ? 4_000_000 : 2_000_000)
      const expected = object(body).expectedConfig
      // Check again after asynchronous path validation, immediately before the synchronous write.
      const changed = () => {
        if (!action) return false
        const current = store.getConfig(kind, action)
        if (!current) throw HttpError.coded(404, 'config_deleted')
        if (expected === undefined || kind === 'accounts' || isDeepStrictEqual(expected, current)) return false
        send(res, { error: '内容已在别处修改', currentConfig: current }, 409)
        return true
      }
      if (changed()) return
      if (kind === 'iterations') {
        const iteration = iterationWriteSchema.parse(body)
        const project = store.getConfig('projects', iteration.projectId)
        if (project && iteration.agentGuide?.path) iteration.agentGuide = await normalizeGuideFile(iteration.agentGuide, project.directory)
        if (changed()) return
        return send(res, store.saveIteration(iteration, action), action ? 200 : 201)
      }
      if (kind === 'accounts') {
        const { password, ...account } = accountWriteSchema.parse(body)
        if (!isWebLoginAccount(account)) delete account.webLogin
        account.origin = accountOrigin(account)
        if (account.credentialSource === 'saved') {
          if (!usesSavedPassword(account.type)) throw HttpError.coded(400, 'basic_required')
          account.secretEnv = ''
        } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(account.secretEnv)) throw HttpError.coded(400, 'invalid_environment')
        const saved = store.saveAccount(account, password, action)
        cancelBrowserLogins({ accountId: saved.id })
        return send(res, saved, action ? 200 : 201)
      }
      if (kind === 'projects') {
        const { iconImage, ...parsed } = projectWriteSchema.parse(body)
        const project = parsed as Config<'projects'>
        const existing = action ? store.getConfig('projects', action) : undefined
        if (existing?.archivedAt) throw HttpError.coded(409, 'project_archived')
        project.archivedAt = undefined
        if (!existing || existing.directory !== project.directory) await projectDirectory(project.directory)
        if (project.agentGuide?.path) project.agentGuide = await normalizeGuideFile(project.agentGuide, project.directory)
        if (action) {
          const current = requireActiveProject(store, action)
          if (project.agentGuide === undefined) project.agentGuide = current.agentGuide
        }
        const projectId = action ?? randomUUID()
        const nextIcon = resolveProjectIcon(project.icon, existing?.icon, iconImage, projectId, store)
        if (nextIcon) project.icon = nextIcon
        else delete project.icon
        if (changed()) return
        const autoMcp = !action ? z.object({ autoMcp: z.boolean().optional() }).parse(body).autoMcp : undefined
        const saved = autoMcp === undefined ? store.saveConfig('projects', project, projectId) : store.transaction(() => {
          const value = store.saveConfig('projects', project, projectId)
          store.saveWorkspaceSettings(value.id, { ...store.workspaceSettings(value.id), autoMcp })
          return value
        })
        if (existing?.directory !== saved.directory) await deps.refreshWorkspaceMcp()
        return send(res, saved, action ? 200 : 201)
      }
      const config = configSchemas[kind].parse(body)
      if (kind === 'resources') {
        const resource = config as Config<'resources'>
        const project = store.getConfig('projects', resource.projectId)
        if (!project) throw HttpError.coded(400, 'project_required')
        if (project.archivedAt) throw HttpError.coded(409, 'project_archived')
        if (resource.iterationId) {
          const iteration = store.getConfig('iterations', resource.iterationId)
          if (iteration?.projectId !== resource.projectId) throw HttpError.coded(400, 'iteration_required')
          if (iteration.archivedAt) throw HttpError.coded(409, 'iteration_archived')
        }
        if (resource.kind === 'url') {
          const url = webUrl(resource.value)
          if (resource.fetch && resource.accountId) {
            const account = store.getConfig('accounts', resource.accountId)
            if (account && isWebLoginAccount(account) && account.webLogin?.target !== resource.value) throw HttpError.coded(400, 'web_login_invalid')
            if (!account || account.origin !== url.origin) throw HttpError.coded(400, 'account_origin')
          }
        }
        if (resource.kind === 'file' && isAbsolute(resource.value)) {
          const current = action && store.getConfig('resources', action)
          if (!current || current.value !== resource.value || current.projectId !== resource.projectId) {
            resource.value = (await localPath(resource.value, await projectDirectory(project.directory))).path
            const iteration = resource.iterationId ? store.getConfig('iterations', resource.iterationId) : undefined
            if (requireActiveProject(store, project.id).directory !== project.directory
              || (resource.iterationId && (iteration?.projectId !== project.id || iteration.archivedAt))) {
              throw HttpError.coded(409, 'resource_scope_changed')
            }
          }
        }
        const error = linkError({ ...resource, id: action ?? '' }, store.listConfig('resources'))
        if (error) throw new HttpError(400, error)
      }
      if (changed()) return
      if (kind === 'instructions') return send(res, store.saveInstruction(config as Config<'instructions'>, action ?? undefined), action ? 200 : 201)
      const saved = store.saveConfig(kind, config as never, action) as { id?: string }
      if (kind === 'resources' && saved?.id) cancelBrowserLogins({ resourceId: saved.id })
      return send(res, saved, action ? 200 : 201)
    }
  }
  if (section === 'engines' && id && action === 'mcp' && parts.length === 4 && (req.method === 'POST' || req.method === 'GET')) {
    const engine = store.getConfig('engines', id)
    if (!engine) throw HttpError.coded(404, 'engine_config_missing')
    mcpAdapter(engine)
    const exclude = store.listConfig('accounts').map(account => account.secretEnv)
    if (req.method === 'GET') return send(res, await mcpOverview(store, engine, store.listConfig('projects'), exclude))
    const input = z.strictObject({
      projectId: z.string().max(100),
      checkTrust: z.boolean().optional(),
      compareScope: z.string().length(64).optional(),
      login: z.strictObject({ scope: z.string().length(64).optional(), server: z.string().min(1).max(128), directory: z.string().max(4096) }).optional(),
    }).parse(await json(req))
    const project = input.projectId ? store.getConfig('projects', input.projectId) : undefined
    if (input.projectId && !project) throw HttpError.coded(404, 'selected_project_missing')
    const directory = project ? await projectDirectory(project.directory) : deps.root
    const controller = new AbortController()
    const cancel = () => controller.abort()
    res.once('close', cancel)
    try {
      const report = await checkMcp(store, engine, project, directory, exclude, controller.signal, input.login, input.checkTrust, input.compareScope)
      return send(res, report)
    } finally { res.off('close', cancel) }
  }
  if (section === 'engines' && id && action === 'health' && req.method === 'GET') {
    const engine = store.getConfig('engines', id)
    if (!engine) throw HttpError.coded(404, 'engine_config_missing')
    const projectId = url.searchParams.get('projectId')
    const project = projectId ? store.getConfig('projects', projectId) : undefined
    if (projectId && !project) throw HttpError.coded(404, 'selected_project_missing')
    const cwd = project ? await projectDirectory(project.directory) : deps.root
    return send(res, await inspectEngine(engine, cwd, store.listConfig('accounts').map(account => account.secretEnv), project?.id))
  }
  if (section === 'runs') {
    if (req.method === 'GET' && historyRoute(parts)) {
      const { stage, request } = historyParams(parts, url.searchParams)
      const key = req.headers.authorization?.slice(7) ?? ''
      return send(res, workflow.readProjectHistory(id, stage, key, request))
    }
    if (id && action && (req.method === 'PUT' || req.method === 'POST') &&
      !['archive', 'unarchive', 'preview-template'].includes(action)) workflow.requireActiveRun(id)
    if (id && !requestId && action === 'knowledge-suggestions' && req.method === 'GET') {
      const run = store.getRun(id)
      if (!run) throw HttpError.coded(404, 'task_missing')
      return send(res, { suggestions: knowledgeSuggestions(store, { projectId: run.project.id, runId: id }) })
    }
    if (id && !requestId && action === 'attention-resolution' && req.method === 'PUT') {
      const { itemId, revision, resolved } = z.object({ itemId: z.string().min(1).max(300),
        revision: z.number().int().nonnegative().safe(), resolved: z.boolean() }).parse(await json(req))
      return send(res, { revision: setTaskAttentionResolved(store, id, itemId, revision, resolved) })
    }
    if (id && !requestId && action === 'attention-stop' && req.method === 'POST') {
      const { revision } = z.object({ revision: z.number().int().nonnegative().safe() }).parse(await json(req))
      workflow.stopWaiting(id, revision)
      return send(res, { ok: true })
    }
    if (id && !requestId && action === 'experience-extraction') {
      if (req.method === 'GET') return send(res, { turns: experienceTurns(store, id), executorId: experienceSettings(store).executorId })
      if (req.method === 'POST') {
        const { executorId, turn, allowExternal } = z.object({ executorId: z.string().min(1).max(100),
          turn: experienceOriginSchema.shape.turn, allowExternal: z.boolean().optional() }).parse(await json(req))
        const { generate, external } = experienceGenerator(store, executorId)
        if (external && !allowExternal) throw HttpError.coded(409, 'cloud_consent')
        return send(res, await suggestExperience(store, id, turn, generate, external))
      }
      if (req.method === 'PUT') {
        const { texts, ...origin } = experienceOriginSchema.extend({ texts: z.array(experienceRuleSchema.shape.text).min(1).max(5) }).parse(await json(req))
        return send(res, submitExperiences(store, id, origin, texts))
      }
    }
    if (id && !requestId && action === 'experience-sources') {
      if (req.method === 'GET') return send(res, experienceSources(store, id).sources)
      if (req.method === 'POST') {
        const { seq, text } = z.object({ seq: z.number().int().positive().safe().optional(), text: experienceRuleSchema.shape.text }).parse(await json(req))
        return send(res, await draftFromSource(store, { runId: id, seq }, text))
      }
    }
    if (id && !requestId && action === 'experience-feedback') {
      const run = workflow.requireUnarchivedRun(id)
      if (req.method === 'GET') return send(res, feedbackForRun(store, id))
      if (req.method === 'PUT') {
        const { experienceId, revision, value } = z.object({ experienceId: z.uuid(), revision: z.number().int().positive().safe(),
          value: experienceFeedbackSchema }).parse(await json(req))
        return send(res, saveExperienceFeedback(store, run, experienceId, revision, value))
      }
    }
    if (req.method === 'GET' && !action) {
      const params = url.searchParams
      if (id === 'activity') return send(res, { active: store.hasActiveRuns() })
      if (id === 'attention') {
        const query = z.object({ projectId: z.string().min(1).max(100).optional(), iterationId: z.string().min(1).max(100).optional(),
          resolved: z.literal('1').optional() })
          .parse(Object.fromEntries(params))
        return send(res, taskAttention(store, { ...query, resolved: query.resolved === '1', iterationId: query.iterationId === 'unassigned' ? '' : query.iterationId }))
      }
      if (id === 'recent') {
        const query = z.object({ project: z.string().min(1).max(100), iteration: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(30).default(5) }).parse(Object.fromEntries(params))
        return send(res, store.recentRuns(query.project, query.iteration, query.limit))
      }
      if (id === 'recent-groups') {
        if (params.has('scope')) {
          const query = z.object({ scope: z.literal('overview'), limit: z.coerce.number().int().min(1).max(30).default(5) })
            .parse(Object.fromEntries(params))
          return send(res, store.recentProjectTasks(query.limit))
        }
        const query = z.object({ projectId: z.string().min(1).max(100), iterationId: z.string().min(1).max(100).optional(),
          limit: z.coerce.number().int().min(1).max(30).default(5) }).parse(Object.fromEntries(params))
        return send(res, store.recentRunGroups(query.projectId, query.iterationId, query.limit))
      }
      if (id === 'page') {
        const query = z.object({ archived: z.enum(['0', '1']).default('0'), limit: z.coerce.number().int().min(1).max(50).default(20),
          projectId: z.string().min(1).max(100).optional(), iterationId: z.string().min(1).max(100).optional(),
          delivery: z.enum(deliveryFilters).optional(),
          searchScope: z.enum(['title', 'content', 'result', 'files', 'all']).optional(),
          status: z.enum(Object.keys(statusLabels)).optional(), query: z.string().trim().max(200).optional(),
          cursor: z.string().regex(/^[01]\|\d{4}-\d{2}-\d{2}T[\d:.]+Z\|[a-z0-9-]{1,100}$/i).optional(),
        }).parse(Object.fromEntries(params))
        return send(res, store.runPage({ ...query, archived: query.archived === '1' }))
      }
    }
    if (req.method === 'GET' && !id) return send(res, workflow.store.summaries())
    if (req.method === 'POST' && id === 'context-preview' && !action) {
      const { stage, ...input } = draftPreviewSchema.parse(await json(req))
      return send(res, await workflow.previewNewTask(input, stage))
    }
    if (req.method === 'POST' && id === 'launch-check' && !action) {
      return send(res, await workflow.checkNewLaunch({ ...launchCheckSchema.parse(await json(req)), brief: '' }))
    }
    if (req.method === 'POST' && id && action === 'launch-check' && !requestId) return send(res, await workflow.checkSavedLaunch(id))
    if (req.method === 'POST' && !id) return send(res, publicRun(await workflow.dispatch(dispatchSchema.parse(await json(req, taskRequestLimit)))), 201)
    if (id && action === 'images' && requestId && parts.length === 5 && req.method === 'GET') {
      workflow.requireUnarchivedRun(id)
      const { mimeType, bytes } = store.goalImage(id, requestId)
      res.writeHead(200, { 'Content-Type': mimeType, 'Cache-Control': 'no-store' })
      return res.end(bytes)
    }
    if (id && action === 'execution-observation' && parts.length === 4) {
      if (req.method === 'GET') return send(res, workflow.executionObservation(id))
      if (req.method === 'PUT') {
        const turn = z.number().int().positive().safe()
        const change = z.union([z.object({ turn, enabled: z.boolean() }).strict(),
          z.object({ turn, dismiss: z.string().length(43) }).strict()]).parse(await json(req, 1024))
        return send(res, workflow.executionObservation(id, change))
      }
    }
    if (id && req.method === 'GET' && action === 'events') return events(req, res, id, url, { workflow, store, eventStreams })
    if (id && req.method === 'GET' && action === 'file-preview' && parts.length === 4) {
      const run = workflow.requireUnarchivedRun(id)
      const query = z.object({ stage: z.coerce.number().int().nonnegative(), attempt: z.coerce.number().int().positive(),
        path: z.string().min(1).max(32767) }).parse(Object.fromEntries(url.searchParams))
      const attempt = run.attempts[query.stage]?.find(item => item.number === query.attempt)
      const files = attempt?.fileChanges?.files ?? attempt?.acceptance?.files?.map(path => ({ path }))
      if (!files?.some(file => file.path === query.path)) throw HttpError.coded(404, 'file_missing')
      return send(res, store.filePreview(id, query.stage, query.attempt, query.path))
    }
    if (id && req.method === 'GET' && action === 'conversation') {
      const run = workflow.requireUnarchivedRun(id)
      const value = conversation(store, id, url.searchParams.get('compact') === '1')
      if (value && run.reviewItems?.length) value.reviewFollowups = Object.fromEntries(
        attentionContinuations(store, run.id).reverse().flatMap(child =>
          child.continuation?.reviewItemId ? [[child.continuation.reviewItemId, child.id]] : []),
      )
      return send(res, value)
    }
    if (id && req.method === 'GET' && action === 'review-experiences' && parts.length === 4) {
      workflow.requireUnarchivedRun(id)
      return send(res, reviewExperiences(store, id, url.searchParams.get('item') ?? undefined))
    }
    if (id && req.method === 'GET' && action === 'conversation-turn' && parts.length === 4) {
      const run = workflow.requireUnarchivedRun(id)
      const turn = conversationTurns(store, run).find(turn => turn.id === url.searchParams.get('turn'))
      if (!turn) throw HttpError.coded(404, 'turn_missing')
      return send(res, turn)
    }
    if (id && req.method === 'GET' && action === 'related') {
      return send(res, store.relatedRuns(id))
    }
    if (id && req.method === 'GET' && action === 'task-trail') return send(res, taskTrail(store, workflow.requireUnarchivedRun(id)))
    if (id && req.method === 'GET' && action === 'delivery') {
      workflow.requireUnarchivedRun(id)
      return send(res, store.taskDelivery(id) ?? null)
    }
    if (id && req.method === 'GET' && action === 'context-difference') return send(res, workflow.contextDifference(id))
    if (id && req.method === 'GET' && action === 'session-context-usage' && parts.length === 4) {
      return send(res, sessionContextUsage(store, workflow.requireUnarchivedRun(id)))
    }
    if (id && req.method === 'GET' && action === 'desktop-prompt') {
      const stage = z.coerce.number().int().min(0).parse(url.searchParams.get('stage') ?? 0)
      return send(res, await workflow.desktopPrompt(id, stage))
    }
    if (id && req.method === 'POST' && action === 'preview-template' && !requestId) {
      const { stage, attempt, templateId, body } = z.object({ stage: z.number().int().nonnegative(),
        attempt: z.number().int().positive(), templateId: z.string().min(1).max(100),
        body: z.string().max(promptTemplateLimit) }).parse(await json(req))
      return send(res, await workflow.previewTemplate(id, stage, attempt, templateId, body))
    }
    if (id && req.method === 'GET' && action === 'handoff') {
      return send(res, await workflow.handoffExport(id, url.searchParams.get('includeSensitive') === 'true'))
    }
    if (id && req.method === 'PUT' && !action) return send(res, await workflow.update(id, dispatchSchema.parse(await json(req, taskRequestLimit))))
    if (id && !requestId && (action === 'prompt' || action === 'optimize-prompt')) {
      const stage = z.coerce.number().int().min(0).parse(url.searchParams.get('stage') ?? 0)
      if (req.method === 'GET' && action === 'prompt') return send(res, await workflow.previewPrompt(id, stage))
      if (req.method === 'PUT' && action === 'prompt') {
        const { text, revision } = agentPromptWriteSchema.parse(await json(req))
        return send(res, workflow.updatePrompt(id, stage, text, revision))
      }
      if (req.method === 'POST' && action === 'optimize-prompt') {
        const input = agentPromptOptimizerSchema.parse(await json(req))
        const { run } = workflow.requirePromptStage(id, stage)
        const version = promptTemplateDetail(store, 'optimize-agent', run.project.id).effective
        const result = await optimizeAgentPrompt(configuredOptimizer(store, input.executorId), input.text, promptInstructions('optimize-agent', version))
        if (workflow.requirePromptStage(id, stage).run.revision !== run.revision) throw HttpError.coded(409, 'prompt_changed')
        return send(res, result)
      }
    }
    if (id && req.method === 'GET' && action === 'context') {
      const stage = z.coerce.number().int().min(0).parse(url.searchParams.get('stage') ?? 0)
      const page = z.coerce.number().int().min(1).parse(url.searchParams.get('page') ?? 1)
      const resourceId = requestId?.match(/^(?:resource:)?([^:]+)/)?.[1]
      const contextResource = resourceId ? store.getConfig('resources', resourceId) : undefined
      const contextAccount = contextResource?.accountId ? store.getConfig('accounts', contextResource.accountId) : undefined
      const contextSignal = contextAccount?.type === 'browser' ? AbortSignal.timeout(browserVerificationTimeoutMs() + 30_000) : undefined
      const result = !requestId && url.searchParams.get('view') === 'guide'
        ? await workflow.guidedContext(id, stage)
        : await workflow.readContext(id, stage, requestId, contextSignal, undefined, page)
      const key = req.headers.authorization?.slice(7)
      if (key?.startsWith('odt_') && !workflow.acceptsContextKey(id, stage, key)) throw HttpError.coded(401, 'local_only')
      return send(res, redact(result))
    }
    if (id && req.method === 'GET' && !action) {
      const compact = url.searchParams.get('view') === '1'
      const record = publicRun(workflow.requireRun(id), compact)
      return send(res, compact ? { record, cursor: store.eventCursor(id) } : record)
    }
    if (req.method === 'DELETE' && !action && parts.length <= 3) {
      const body = await json(req, 2048)
      if (id && parts.length === 3 && Object.hasOwn(body as object, 'revision') && !Object.hasOwn(body as object, 'archivedAt')) {
        workflow.deleteUnstartedRun(id, z.object({ revision: z.number().int().nonnegative().safe() }).parse(body).revision)
        return send(res, { ok: true })
      }
      const confirmation = z.object({ archivedAt: z.iso.datetime() })
      const selection = id
        ? [{ id, ...confirmation.parse(body) }]
        : z.object({ runs: z.array(confirmation.extend({ id: z.string().min(1).max(100) })).min(1) }).parse(body).runs
      workflow.deleteArchivedConversations(selection)
      return send(res, { ok: true })
    }
    if (id && action === 'review' && requestId && parts.length === 5 && req.method === 'POST') {
      const result = workflow.review(id, requestId, taskReviewSchema.parse(await json(req, taskRequestLimit)))
      return send(res, { ...publicRun(result.run), ...(result.correction && { reviewCorrection: result.correction }) })
    }
    if (id && req.method === 'POST' && action) {
      const body = object(await json(req))
      if (action === 'archive') workflow.requireUnarchivedRun(id)
      if (action === 'run-now' && parts.length === 4) {
        const check = workflow.runNow(id, z.string().length(64).optional().parse(body.confirmation))
        return send(res, check.confirmation ? check : { ...check, run: publicRun(workflow.requireRun(id), true) })
      }
      if (action === 'advance') workflow.advance(id)
      else if (action === 'start') await workflow.start(id, z.number().int().nonnegative().optional().parse(body.revision))
      else if (action === 'stop') workflow.stop(id, z.string().length(43).optional().parse(body.reviewId))
      else if (action === 'reset-session-wait') workflow.resetSessionWait(id, z.uuid().parse(body.requestId))
      else if (action === 'retry') await workflow.retry(id, body.refreshResources !== false, z.enum(['handoff', 'continue']).optional().parse(body.mode),
        body.refreshPromptTemplates === true, z.object({ id: z.string().min(1).max(100), body: z.string().max(promptTemplateLimit),
          revision: z.number().int().nonnegative(), attempt: z.number().int().positive() }).optional().parse(body.promptTrial),
        z.object({ message: runFollowupSchema.shape.text, stage: z.number().int().nonnegative(),
          attempt: z.number().int().positive(), revision: z.number().int().nonnegative() }).strict().optional().parse(body.guidance))
      else if (action === 'rename') workflow.rename(id, runTitleSchema.parse(body).title)
      else if (action === 'archive' || action === 'unarchive') workflow.setArchived(id, action === 'archive')
      else if (action === 'approval') workflow.updateApproval(id, z.enum(approvalModes).optional().parse(body.mode))
      else if (action === 'revoke-followup') workflow.revokeFollowup(id, z.uuid().parse(body.id))
      else if (action === 'followup') {
        const { text, target, delivery } = runFollowupSchema.parse(body)
        await workflow.followup(id, text, target, delivery)
      }
      else if (action === 'interactions' && requestId) await workflow.answer(id, requestId, body)
      else throw HttpError.coded(404, 'action_missing')
      return send(res, publicRun(workflow.requireRun(id)))
    }
  }
  throw HttpError.coded(404, 'route_missing')
}
