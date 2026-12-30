import type { Resource } from './contracts.ts'

export const factStatuses = ['confirmed', 'pending', 'conflict', 'superseded', 'invalid'] as const
export const factLabels = { confirmed: '已确认', pending: '待确认', conflict: '存在冲突', superseded: '已被替代', invalid: '已失效' }
export const factDescriptions = {
  ordinary: '背景资料或示例选「普通要素」。如果写的是具体要求，请选择它现在的状态。',
  confirmed: '这条要求已经定下来，可以按它执行。若有旧版本，可在下方选择要替代的旧要求。',
  pending: '这条要求还没定，任务中只能作为参考，不能当作已确认的要求。',
  conflict: '同一件事有不同说法。先核对来源，再决定以哪一条为准。',
  superseded: '已有新要求取代了这条。旧内容只留作查阅，所有任务都不再把它当作当前要求。',
  invalid: '这条要求已经取消或不再适用。内容只留作查阅，不再用于指导任务。',
}

export function retired(resource: Resource) {
  return resource.factStatus === 'superseded' || resource.factStatus === 'invalid'
}

// Only compare records in the caller's authorized scope. Different wording requires review, never automatic arbitration.
export function factConflicts(resources: Resource[]) {
  const groups = new Map<string, Resource[]>()
  for (const resource of resources) {
    if (!resource.factStatus || retired(resource)) continue
    const key = factGroup(resource)
    const group = groups.get(key) ?? []
    group.push(resource)
    groups.set(key, group)
  }
  const ids = new Set<string>()
  for (const group of groups.values()) {
    if (group.some(item => item.factStatus === 'conflict') || new Set(group.map(item => item.value.trim())).size > 1) {
      for (const item of group) ids.add(item.id)
    }
  }
  return ids
}

export function factNote(item: Resource, conflicts: Set<string>) {
  if (!item.factStatus) return ''
  if (conflicts.has(item.id)) return '需求事实存在冲突或同名表述不同，核对依据后再决定，不自行选用'
  return '需求事实 · ' + factLabels[item.factStatus] + (retired(item) ? '，仅供历史查阅，禁止作为当前要求'
    : item.factStatus === 'pending' ? '，不可当作已确认要求' : '')
}

function normalized(value: string) {
  return value.normalize('NFKC').trim().toLowerCase()
}

function factGroup(item: Resource) {
  return item.factKey ? 'key:' + normalized(item.factKey)
    : JSON.stringify([normalized(item.module ?? ''), normalized(item.name)])
}

export type LinkIssueCode = 'link_related_missing' | 'link_cycle' | 'link_not_fact'
export type ResourceIssueCode = LinkIssueCode | 'critical_retired' | 'fact_conflict' | 'missing_classification'
  | 'duplicate_content' | 'same_name_different_fact' | 'similar_name_different_content'
export type ResourceIssue = {
  item: Resource; code: ResourceIssueCode; message: string
  severity: 'actionable' | 'suggestion'; params?: Record<string, string>
}

export function linkIssue(item: Resource, resources: Resource[]): { code: LinkIssueCode; message: string } | undefined {
  if (!item.replacesId && !item.relatedIds?.length) return
  const targets = new Map(resources.filter(other => other.projectId === item.projectId &&
    (!other.iterationId || other.iterationId === item.iterationId)).map(other => [other.id, other]))
  for (const id of item.relatedIds ?? []) {
    if (id === item.id || !targets.has(id)) {
      return { code: 'link_related_missing', message: '关联要素必须来自同项目或当前迭代，且不能关联自身' }
    }
  }
  let id = item.replacesId
  const seen = new Set([item.id])
  while (id) {
    if (seen.has(id)) return { code: 'link_cycle', message: '事实替代关系不能形成循环' }
    seen.add(id)
    const target = targets.get(id)
    if (!target?.factStatus) return { code: 'link_not_fact', message: '被替代项必须是同项目或当前迭代的需求事实' }
    id = target.replacesId
  }
}

export function linkError(item: Resource, resources: Resource[]) {
  return linkIssue(item, resources)?.message
}

// Resolve only after filtering to the authorized scope. Never mutate the saved project default.
export function effectiveFacts(resources: Resource[], eligible: (item: Resource) => boolean = () => true) {
  const replaced = new Set<string>()
  if (!resources.some(item => item.replacesId)) return resources
  const allowed = resources.filter(item => item.factStatus && eligible(item))
  for (const item of allowed) {
    if (item.factStatus === 'confirmed' && item.replacesId && !linkError({ ...item, relatedIds: [] }, allowed)) {
      replaced.add(item.replacesId)
    }
  }
  return resources.map(item => replaced.has(item.id) && !retired(item) ? { ...item, factStatus: 'superseded' as const } : item)
}

export function resourceIssues(resources: Resource[]): ResourceIssue[] {
  const effective = effectiveFacts(resources)
  const conflicts = factConflicts(effective)
  const byContent = new Map<string, Resource>()
  const similar = new Map<string, Resource>()
  const defaults = new Map<string, Resource>()
  const issues: ResourceIssue[] = []
  for (const item of effective) {
    const warn = (code: ResourceIssueCode, message: string, params?: Record<string, string>, severity: ResourceIssue['severity'] = 'actionable') =>
      issues.push({ item, code, message, severity, ...(params && { params }) })
    const link = linkIssue(item, resources)
    if (link) warn(link.code, link.message)
    if (item.critical && retired(item)) warn('critical_retired', '关键资料已失效或被替代，请核对新的关键资料')
    if (retired(item)) continue
    if (conflicts.has(item.id)) warn('fact_conflict', '需求事实存在冲突，请核对依据')
    if (!item.module && !item.tags?.length && !item.relatedIds?.length) {
      warn('missing_classification', '未设置模块、标签或关联，建议补充分类', undefined, 'suggestion')
    }
    const key = item.kind + ':' + item.value.trim()
    const duplicate = byContent.get(key)
    if (duplicate) warn('duplicate_content', '与「' + duplicate.name + '」内容或地址相同，建议统一维护', { name: duplicate.name })
    else byContent.set(key, item)
    if (!item.factStatus) continue
    const name = normalized(item.name)
    const previous = defaults.get(name)
    if (previous && previous.value.trim() !== item.value.trim() && !conflicts.has(item.id) &&
      (!previous.module || !item.module) && factGroup(previous) !== factGroup(item)) {
      warn('same_name_different_fact', '同名事实的标识或模块不同，请确认是否属于同一事项')
    }
    defaults.set(name, item)
    const alias = normalized(item.name).replace(/[\s_-]/g, '').replace(/超时(?:时间|时长)$/, '超时').replace(/(?:时间|时长|限制|要求|规则)$/, '')
    const group = JSON.stringify([normalized(item.module ?? ''), alias])
    const other = similar.get(group)
    if (other && other.value.trim() !== item.value.trim() && !conflicts.has(item.id)) {
      warn('similar_name_different_content', '与「' + other.name + '」名称相近但内容不同，请核对事实标识', { name: other.name })
    } else similar.set(group, item)
  }
  return issues
}
