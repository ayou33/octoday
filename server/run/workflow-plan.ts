import { createHash } from 'node:crypto'
import { readOnlyBlocker } from '../../shared/read-only.ts'
import { canEditTask } from '../../shared/contracts.ts'
import type { ContextDifference, ContextSnapshot, Dispatch, Engine, Project, Run, Stage, StageSnapshot, Template } from '../../shared/contracts.ts'
import { taskElements, taskTypeLabel } from '../../shared/context.ts'
import { continuationSession } from '../../shared/continuations.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { checkEngine } from '../executors/local/connections.ts'
import { HttpError } from '../errors.ts'
import type { Store } from '../storage/index.ts'

export function requireRun(store: Store, id: string) {
  const run = store.getRun(id)
  if (!run) throw HttpError.coded(404, 'run_missing')
  return run
}

export function requireUnarchivedRun(store: Store, id: string) {
  const run = requireRun(store, id)
  if (run.archivedAt) throw HttpError.coded(409, 'task_archived')
  return run
}

export function requireActiveRun(store: Store, id: string) {
  const run = requireUnarchivedRun(store, id)
  const inherited = store.runArchiveParent(run)
  if (inherited) throw HttpError.coded(409, inherited.kind === 'project' ? 'project_archived' : 'iteration_archived')
  return run
}

export function requireEditableRun(store: Store, id: string) {
  const run = requireActiveRun(store, id)
  if (!canEditTask(run)) throw HttpError.coded(409, 'task_locked')
  return run
}

export function taskIteration(store: Store, projectId: string, id?: string) {
  if (!id) return
  const iteration = store.getConfig('iterations', id)
  if (iteration?.projectId !== projectId) throw HttpError.coded(400, 'iteration_required')
  if (iteration.archivedAt) throw HttpError.coded(409, 'iteration_archived')
  return iteration
}

export async function defaultEngine(engines: Engine[], cwd: string, excludeEnv: string[], probe = checkEngine) {
  const controller = new AbortController()
  const pending = engines.map(async engine => {
    try { return { engine, health: await probe(engine, cwd, excludeEnv, false, undefined, undefined, controller.signal) } }
    catch { return { engine, health: { installed: false, auth: 'unknown' as const, connected: false, sessionReady: false } } }
  })
  const checks: Awaited<(typeof pending)[number]>[] = []
  for (const result of pending) {
    const check = await result
    if (check.health.connected && check.health.auth === 'ready') {
      controller.abort()
      return check.engine
    }
    checks.push(check)
  }
  const connected = checks.find(({ health }) => health.sessionReady && health.auth === 'unknown')
  if (connected) return connected.engine
  const installed = checks.filter(({ health }) => health.installed)
  const names = installed.map(({ engine, health }) => `${engine.name}（${health.auth === 'required' ? '需要认证' : health.connected ? '认证待确认' : '连接失败'}）`).join('、')
  throw installed.length ? HttpError.coded(400, 'engine_auto', { names }) : HttpError.coded(400, 'cli_install')
}

// The original quick-start flag is a request option, never an execution mode on a stored Run.
export function normalizeTask(input: Dispatch, inheritedReadOnly = false): Dispatch {
  if (input.firstReadOnly && (input.templateId || input.continuation || input.acceptance || input.start === false || input.extraResourceIds?.length)) {
    throw HttpError.coded(400, 'readonly_direct')
  }
  if (input.firstReadOnly || input.readOnly || (inheritedReadOnly && !input.continuation?.write)) {
    return { ...input, readOnly: true, approvalMode: 'auto-deny' }
  }
  if (input.continuation?.write && !input.approvalMode) return { ...input, approvalMode: 'manual' }
  return input
}

export async function planRun(store: Store, preferences: Preferences, input: Dispatch, project: Project, template: Template | undefined, parent?: Run) {
  const catalog = store.catalog()
  const resources = taskElements(catalog.resources, project.id, input.iterationId ?? undefined)
  if (!input.continuation?.reviewItemId && input.reviewItems?.some(item =>
    item.resourceId && !resources.some(resource => resource.id === item.resourceId))) {
    throw HttpError.coded(400, 'evidence_scope')
  }
  const taskType = input.taskType ?? preferences.defaultTaskType
  const previousExecutor = parent && (continuationSession(parent)?.engine ?? parent.stages[parent.stageIndex]?.engine)
  const reuseMode = input.continuation?.mode === 'resume' || input.continuation?.mode === 'fork'
  const taskEngine = (id: string | undefined) => {
    if (!id) return undefined
    if (id.startsWith('api:')) {
      throw HttpError.coded(400, 'provider_execution', { name: store.modelApis().find(api => api.id === id)?.name ?? id })
    }
    return store.getExecutor(id)
  }
  const requestedExecutor = input.engineId || previousExecutor?.id
  if (!requestedExecutor && preferences.defaultEngineId?.startsWith('api:')) preferences = { ...preferences, defaultEngineId: '' }
  const configured = taskEngine(requestedExecutor || preferences.defaultEngineId)
  const readOnly = input.readOnly
  if (readOnly) {
    if (!configured || (!parent && configured.id !== input.engineId)) throw HttpError.coded(400, 'readonly_executor')
    if (template || input.acceptance || input.continuation?.write || input.extraResourceIds?.length) {
      throw HttpError.coded(400, 'readonly_settings')
    }
    const reason = readOnlyBlocker(configured, project, input)
    if (reason) throw new HttpError(400, reason)
  }
  const defaultMode = taskType === 'requirements' || taskType === 'feasibility' ? 'ask' : ''
  const keepReadOnlyMode = !!parent && !!previousExecutor && previousExecutor.mode !== 'agent' && !input.continuation?.write
  if (!readOnly && keepReadOnlyMode && configured) {
    const reason = readOnlyBlocker(configured, project, input)
    if (reason) throw new HttpError(400, reason)
  }
  const resumeMode = parent?.status === 'interrupted' && parent.stages[parent.stageIndex]?.kind === 'test'
    ? 'ask' : (reuseMode || parent?.status === 'interrupted' || keepReadOnlyMode) ? previousExecutor?.mode : undefined
  const directStage: Stage = {
    name: taskType ? taskTypeLabel(taskType) : '任务执行', kind: 'agent', prompt: '', engineId: '',
    mode: readOnly ? 'ask' : input.continuation?.write ? 'agent' : resumeMode ?? defaultMode,
    resourceIds: [], allResources: !readOnly,
    advance: 'auto', testCommand: null, analyzeTest: false, acceptance: input.acceptance,
  }
  const planned = template?.stages ?? [directStage]
  const needsPrimary = planned.some(stage => (stage.kind === 'agent' || stage.analyzeTest) && !stage.engineId)
  const primary = configured ?? (input.engineId || !needsPrimary ? undefined : await defaultEngine(catalog.engines, project.directory, catalog.accounts.map(account => account.secretEnv)))
  const stages: StageSnapshot[] = planned.map(stage => {
    const usesEngine = stage.kind === 'agent' || stage.analyzeTest
    const engine = usesEngine ? (stage.engineId ? taskEngine(stage.engineId) : primary) : null
    const testCommand = stage.kind === 'test' || stage.acceptance === 'test' ? stage.testCommand ?? project.testCommand : null
    if (usesEngine && !engine) throw HttpError.coded(400, 'stage_engine', { stage: stage.name })
    if ((stage.kind === 'test' || stage.acceptance === 'test') && !testCommand) throw HttpError.coded(400, 'stage_test', { stage: stage.name })
    const resourceIds = stage.allResources ? resources.map(resource => resource.id)
      : stage.resourceIds.filter(resourceId => resources.some(resource => resource.id === resourceId))
    return { ...stage, engine: engine ? { ...engine, mode: stage.mode || engine.mode,
      ...(readOnly && { approvalMode: 'auto-deny' as const }) } : null, resourceIds, testCommand,
      projectTest: testCommand && !stage.testCommand ? true : undefined }
  })
  return { catalog, resources, taskType, stages }
}

export function contextSnapshot({ project, iteration, resources, accounts, stages }: Run): ContextSnapshot {
  return { project, iteration, resources, accounts, stages }
}

export function latestContext(store: Store, run: Run): ContextSnapshot {
  const catalog = store.catalog()
  const project = catalog.projects.find(item => item.id === run.project.id)
  if (!project) throw HttpError.coded(409, 'project_materials_deleted')
  const iteration = catalog.iterations.find(item => item.id === run.iteration?.id && item.projectId === project.id)
  if (run.iteration && !iteration) throw HttpError.coded(409, 'iteration_materials_deleted')
  const resources = taskElements(catalog.resources, project.id, iteration?.id)
  const ids = resources.map(resource => resource.id)
  const stages = run.stages.map((stage, index) => index < run.stageIndex ? stage : {
    ...stage, resourceIds: stage.allResources ? ids : stage.resourceIds.filter(id => ids.includes(id)),
    testCommand: stage.projectTest ? project.testCommand : stage.testCommand,
  })
  const accounts = catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id))
  return { project: run.workspaceDirectory ? { ...project, directory: run.workspaceDirectory } : project, iteration, resources, accounts, stages }
}

export function contextDifference(store: Store, id: string): ContextDifference {
  const run = requireEditableRun(store, id)
  try {
    const latest = latestContext(store, run)
    const entries = (snapshot: ContextSnapshot) => new Map<string, { label: string; value: unknown }>([
      ['project', { label: '项目背景与配置', value: snapshot.project }],
      ['iteration', { label: '迭代说明', value: snapshot.iteration }],
      ...snapshot.resources.map(resource => [`resource:${resource.id}`,
        { label: `${resource.iterationId ? '迭代' : '项目'}要素 · ${resource.name}`, value: resource }] as const),
      ...snapshot.accounts.map(account => [`account:${account.id}`, { label: `资料账户 · ${account.name}`, value: account }] as const),
    ] as const)
    const before = entries(run)
    const after = entries(latest)
    const changes: ContextDifference['changes'] = []
    const display = (value: unknown) => {
      const text = JSON.stringify(value, null, 2)
      return text && (text.length > 2400 ? text.slice(0, 2400) + '\n… 已截取' : text)
    }
    for (const [id, item] of after) {
      const prior = before.get(id)
      if (!prior) changes.push({ label: item.label, kind: 'added', after: display(item.value) })
      else if (JSON.stringify(prior.value) !== JSON.stringify(item.value)) {
        changes.push({ label: item.label, kind: 'updated', before: display(prior.value), after: display(item.value) })
      }
    }
    for (const [id, item] of before) if (!after.has(id)) changes.push({ label: item.label, kind: 'removed', before: display(item.value) })
    return { changes, version: createHash('sha256').update(JSON.stringify(latest)).digest('hex') }
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    return { changes: [], unavailable: error.message }
  }
}
