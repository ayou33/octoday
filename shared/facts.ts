import type { Resource } from './contracts.ts'

export const factStatuses = ['confirmed', 'pending', 'conflict', 'superseded', 'invalid'] as const
export const factLabels = { confirmed: '已确认', pending: '待确认', conflict: '存在冲突', superseded: '已被替代', invalid: '已失效' }
export function retired(resource: Resource) {
  return resource.factStatus === 'superseded' || resource.factStatus === 'invalid'
}

// Only compare records in the caller's authorized scope. Different wording requires review, never automatic arbitration.
export function factConflicts(resources: Resource[]) {
  const groups = new Map<string, Resource[]>()
  for (const resource of resources) {
    if (!resource.factStatus || retired(resource)) continue
    const key = resource.name.normalize('NFKC').trim().toLowerCase()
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
