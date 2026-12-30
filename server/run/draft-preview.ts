import { failClosedTaskSourcePolicy, type TaskSourcePolicy } from './task-sources.ts'
import { defaultTaskTitle } from '../../shared/context.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Dispatch, Iteration, Project, Run, Template } from '../../shared/contracts.ts'
import type { Preferences } from '../../shared/preferences.ts'
import type { DraftPreview } from '../../shared/prompt-context.ts'
import type { Skill } from '../../shared/skills.ts'
import { HttpError } from '../errors.ts'
import type { Store } from '../storage/index.ts'
import { preparePrompts } from './workflow-context.ts'
import { taskInstructionSnapshot } from './instructions.ts'
import { planRun } from './workflow-plan.ts'

export async function previewDraft(store: Store, preferences: Preferences, origin: () => string, input: Dispatch,
  { project, iteration, template }: { project: Project; iteration?: Iteration; template?: Template }, stageIndex: number,
  skills: readonly Skill[] = [], sourcePolicy: TaskSourcePolicy = failClosedTaskSourcePolicy): Promise<DraftPreview> {
  const { catalog, resources, taskType, stages } = await planRun(store, preferences, { ...input, iterationId: iteration?.id }, project, template)
  const stage = stages[stageIndex]
  if (!stage?.engine) throw HttpError.coded(400, 'agent_stage')
  const now = new Date().toISOString()
  const saved = store.getRun(input.requestId)
  const parent = input.continuation ? store.getRun(input.continuation.parentId) : undefined
  let collaboration: Run['collaboration'] = undefined
  if (saved?.collaboration) {
    collaboration = saved.goal === input.goal ? saved.collaboration
      : sourcePolicy.rewrite(saved.collaboration, saved.goal ?? '', input.goal ?? '')
  } else if (parent?.collaboration) {
    collaboration = sourcePolicy.derive(parent.collaboration, input.continuation?.mode === 'fork' ? 'branch' : 'continuation')
  } else if (input.collaborationSource) {
    collaboration = sourcePolicy.initial(input.collaborationSource)
  }
  const instructionSnapshot = collaboration
    ? await sourcePolicy.snapshot({ store, source: collaboration, text: input.goal, images: input.goalImages ?? [],
      project, stages, apiFiles: input.apiFiles })
    : taskInstructionSnapshot(store, project, input.goal, skills, stages, input.apiFiles, input.goalImages)
  const run: Run = {
    id: input.requestId, readOnly: input.readOnly, strongIsolation: input.strongIsolation, title: input.title || defaultTaskTitle(input.goal), hasCustomTitle: !!input.title,
    goal: input.goal, collaboration, instructionSnapshot,
    goalImages: input.goalImages, brief: input.brief, details: input.details, reviewItems: input.reviewItems, approvalMode: input.approvalMode,
    apiFiles: input.apiFiles, apiExcluded: input.apiExcluded, extraResourceIds: input.extraResourceIds,
    taskType, project, iteration, templateName: template?.name ?? '', templateId: template?.id, stages, stageIndex, resources,
    accounts: catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id)),
    status: 'saved', pending: [], attempts: stages.map(() => []), createdAt: now, updatedAt: now,
  }
  const { freshAssembly, entries, focusHint, sourceEvidence } = await preparePrompts(store, origin, run, stage, AbortSignal.timeout(15_000),
    stage.kind === 'test' ? '测试执行后提供结果。' : undefined, 'draft')
  const { text, context } = freshAssembly()
  const values = new Map(entries.map(entry => [entry.id, entry.value]))
  const elements = new Map(resources.map(item => ['resource:' + item.id, item]))
  const items = context.items.map(item => {
    const element = elements.get(item.id)
    const source = element ? (element.iterationId ? '迭代要素' : '项目要素') + ' · ' + element.category
      : item.id.startsWith('experience:') ? '本机经验' : item.id.startsWith('iteration:') ? '迭代' : item.id.startsWith('project:') ? '项目' : undefined
    const value = item.status === 'excluded' || item.status === 'unavailable' ? undefined : element?.value ?? values.get(item.id)
    const reason = element ? input.extraResourceIds?.includes(element.id) ? '本次任务追加'
      : stage.allResources ? '阶段默认使用关联要素' : '模板为本阶段选定'
      : item.id.startsWith('experience:') ? '匹配当前项目、迭代或通用经验，仅供本机执行使用' : undefined
    return { ...item, source, reason, evidence: sourceEvidence.get(item.id), excerpt: value?.slice(0, 600), chars: value?.length }
  })
  return { executor: stage.engine.name, api: isApiExecutor(stage.engine), text, items, focusHint }
}
