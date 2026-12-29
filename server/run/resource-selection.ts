import { taskFocus, type TaskFocus } from './task-focus.ts'
import type { Run, StageSnapshot, Resource } from '../../shared/contracts.ts'

// Selection only describes current-turn relevance. Never use it to grant or deny access.
export function resourceRecommendations(run: Run, stage: StageSnapshot, items = run.resources) {
  const explicit = new Set(run.extraResourceIds)
  if (!stage.allResources) for (const id of stage.resourceIds) explicit.add(id)
  for (const item of run.reviewItems ?? []) if (item.resourceId) explicit.add(item.resourceId)
  const focus = taskFocus(run.continuation && run.goal?.trim()
    ? { goal: run.goal, title: '', brief: '' } : run)
  const reasons = new Map<string, 'explicit' | 'matched'>()
  for (const item of items) {
    const key = 'resource:' + item.id
    if (explicit.has(item.id)) reasons.set(key, 'explicit')
    else if (focus.issueSource(item.name) || [item.name, item.module, ...(item.tags ?? [])].some(value =>
      value && (focus.phrase(value) || focus.subjectHit(value) || focus.aliasHit(value)))) reasons.set(key, 'matched')
  }
  return reasons
}

export type Match = { score: number; reason: string }

// Callers pass only materials allowed for direct use. Relationships never add a resource to the stage.
export function selectResources(items: Resource[], focus: TaskFocus, pinned: Set<string>, selective: boolean) {
  const matches = new Map<string, Match>()
  const anchors = new Set<string>()
  const modules = new Set<string>()
  const links = new Set<string>()
  const online: { item: Resource; score: number }[] = []
  for (const item of items) {
    const module = item.module && (focus.phrase(item.module) || focus.hits(item.module))
    const tagged = item.tags?.some(tag => focus.phrase(tag) || focus.hits(tag))
    const name = focus.hits(item.name)
    const bodyMatch = item.kind === 'text' && !!item.relatedIds?.length && focus.hits(item.value) >= 2
    const direct = bodyMatch || item.critical || pinned.has(item.id) || module || tagged || name || focus.phrase(item.name)
    if (module || tagged) matches.set('resource:' + item.id, { score: 6, reason: module ? '业务模块匹配' : '业务标签匹配' })
    if (direct) {
      anchors.add(item.id)
      if (item.module) modules.add(item.module)
      for (const id of item.relatedIds ?? []) links.add(id)
    }
  }
  for (const item of items) {
    const linked = links.has(item.id) || item.relatedIds?.some(id => anchors.has(id))
    const sameModule = item.module && modules.has(item.module)
    const key = 'resource:' + item.id
    if (!matches.has(key) && (linked || sameModule)) {
      matches.set(key, linked ? { score: 5, reason: '与优先要素直接关联' } : { score: 2, reason: '同一业务模块' })
    }
    if (item.kind !== 'url' || !item.fetch || item.critical || pinned.has(item.id) || linked) continue
    const score = (matches.get(key)?.score ?? 0) + focus.hits(item.name) * 3 + focus.hits(item.prompt)
      + Number(focus.aliasHit(item.name)) + Number(focus.categories.includes(item.category))
      + Number(focus.stageCategories.includes(item.category))
    online.push({ item, score })
  }
  const deferred = new Set<string>()
  if (selective && online.length > 4) {
    online.sort((a, b) => b.score - a.score)
    for (const { item, score } of online.slice(4)) {
      if (!score) deferred.add(item.id)
    }
  }
  return { matches, deferred }
}

// Limit automatic loading only. Stage visibility and authorization still belong to the context reader.
export function deferUnrelated(run: Run, stage: StageSnapshot, direct: Resource[], focus: TaskFocus,
  selection: ReturnType<typeof selectResources>, parent?: Run) {
  const recommended = resourceRecommendations(run, stage, direct)
  const prior = new Map(parent?.resources.map(item => [item.id, item]))
  for (const item of direct) {
    const id = 'resource:' + item.id
    const before = prior.get(item.id)
    const changedText = item.kind === 'text' && before &&
      (before.value !== item.value || before.prompt !== item.prompt)
    const constrainedText = item.kind === 'text' && item.category.length >= 2 &&
      [run.details?.constraints, run.details?.references].some(value => value?.includes(item.category))
    const guide = (item.iterationId ? run.iteration : run.project)?.agentGuide
    if (item.critical || item.factStatus || recommended.has(id) || selection.matches.has(id) ||
      changedText || constrainedText || guide?.mode === 'with-elements' || focus.subjectHit(item.category) ||
      (run.taskType && focus.categories.includes(item.category)) || focus.stageCategories.includes(item.category) ||
      focus.subjectHit(item.prompt) || (item.kind === 'text' && focus.subjectHit(item.value)) ||
      /规范|约束|约定|指引|规则/.test(item.category) || /通用约定|全局约束/.test(item.name)) continue
    selection.deferred.add(item.id)
  }
}
