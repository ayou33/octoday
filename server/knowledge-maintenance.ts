import { createHash } from 'node:crypto'
import type { Store } from './storage/index.ts'
import { resourceIssues, type ResourceIssueCode } from '../shared/facts.ts'
import { HttpError } from './errors.ts'
import { listProjectExperiences } from './project-experiences.ts'
import type { ProjectExperience } from '../shared/project-experiences.ts'
import type { KnowledgeMaintenanceItem, KnowledgeMaintenanceMember, KnowledgeMaintenancePage } from '../shared/knowledge-maintenance.ts'
export type { KnowledgeMaintenanceItem } from '../shared/knowledge-maintenance.ts'
import { learningReport } from './run/learning.ts'
import { materialAdvice, ruleRelation, ruleSignature } from '../shared/knowledge.ts'
import type { Resource } from '../shared/contracts.ts'

const issuePriority: Record<ResourceIssueCode, number> = {
  critical_retired: 100, fact_conflict: 95, link_cycle: 90, link_not_fact: 88, link_related_missing: 85,
  duplicate_content: 65, same_name_different_fact: 62, similar_name_different_content: 55, missing_classification: 20,
}

function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function hash32(value: string, salt: number) {
  let result = (2166136261 ^ salt) >>> 0
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619) >>> 0
  }
  return result >>> 0
}

function resourceSnapshot(item: Resource) {
  return {
    id: item.id, projectId: item.projectId, iterationId: item.iterationId ?? '', name: item.name, category: item.category,
    kind: item.kind, value: item.value, prompt: item.prompt, factStatus: item.factStatus ?? '', factKey: item.factKey ?? '',
    critical: !!item.critical, module: item.module ?? '', tags: item.tags ?? [], relatedIds: item.relatedIds ?? [],
    replacesId: item.replacesId ?? '', apiShare: item.apiShare ?? '',
  }
}

function ignored(store: Store, fingerprint: string) {
  return !!store.db.prepare('SELECT 1 FROM knowledge_suggestion_decisions WHERE fingerprint = ?').get(fingerprint)
}

function memberOf(item: ProjectExperience): KnowledgeMaintenanceMember {
  return { id: item.id, revision: item.revision, text: item.text, status: item.status,
    ...(item.iterationId ? { iterationId: item.iterationId } : {}) }
}

function experiencePairItems(store: Store, items: ProjectExperience[], projectId: string): KnowledgeMaintenanceItem[] {
  const active = items.filter(item => !item.factResourceId && !item.mergedInto && (item.status === 'active' || item.status === 'pending'))
  const scopeGroups = new Map<string, ProjectExperience[]>()
  for (const item of active) {
    const key = [item.projectId, item.iterationId ?? '', item.taskType ?? '', item.knowledge ?? 'practice', item.module ?? ''].join('\u0000')
    const group = scopeGroups.get(key) ?? []
    group.push(item)
    scopeGroups.set(key, group)
  }
  const out: KnowledgeMaintenanceItem[] = []
  for (const group of scopeGroups.values()) {
    if (group.length < 2) continue
    type Bucket = { key: string; items: ProjectExperience[]; signature: ReturnType<typeof ruleSignature>; variants: Map<string, ProjectExperience[]> }
    const buckets = new Map<string, Bucket>()
    for (const item of group) {
      const signature = ruleSignature(item.text)
      if (!signature.pairs.size) continue
      const key = [...signature.pairs].sort().join('|')
      const bucket: Bucket = buckets.get(key) ?? { key, items: [], signature, variants: new Map() }
      bucket.items.push(item)
      const variantKey = (signature.negative ? 'n' : 'p') + ':' + signature.numbers
      const variant: ProjectExperience[] = bucket.variants.get(variantKey) ?? []
      variant.push(item)
      bucket.variants.set(variantKey, variant)
      buckets.set(key, bucket)
    }
    if (buckets.size < 2) {
      // Still continue through the component builder; a single bucket may contain variants or duplicates.
    }
    const keys = [...buckets.keys()]
    const parent = new Map<string, string>(keys.map(key => [key, key]))
    function find(key: string): string {
      let current = key
      while (parent.get(current) !== current) current = parent.get(current)!
      while (parent.get(key) !== current) { const next = parent.get(key)!; parent.set(key, current); key = next }
      return current
    }
    function union(left: string, right: string) {
      const a = find(left); const b = find(right)
      if (a !== b) parent.set(b, a)
    }
    if (keys.length > 1) {
      const bands = new Map<string, Set<string>>()
      for (const key of keys) {
        const bucket = buckets.get(key)!
        const pairs = [...bucket.signature.pairs]
        for (let band = 0; band < 8; band++) {
          let minimum = Number.MAX_SAFE_INTEGER
          for (const pair of pairs) minimum = Math.min(minimum, hash32(pair, band + 17))
          const bandKey = band + ':' + minimum
          const set = bands.get(bandKey) ?? new Set<string>()
          set.add(key)
          bands.set(bandKey, set)
        }
      }
      const compare = (leftKey: string, rightKey: string) => {
        if (leftKey === rightKey || find(leftKey) === find(rightKey)) return
        const left = buckets.get(leftKey)!
        const right = buckets.get(rightKey)!
        if (ruleRelation(left.signature, right.signature)) union(leftKey, rightKey)
      }
      for (const bucketKeys of bands.values()) {
        if (bucketKeys.size < 2) continue
        const list = [...bucketKeys].sort()
        if (list.length <= 80) {
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) compare(list[i], list[j])
          }
        } else {
          const sample = new Set<string>([list[0], list[list.length - 1]])
          for (let i = 1; i < 8; i++) sample.add(list[Math.floor(i * (list.length - 1) / 8)])
          const samples = [...sample]
          for (const key of list) for (const representative of samples) compare(key, representative)
        }
      }
    }
    const components = new Map<string, ProjectExperience[]>()
    for (const key of keys) {
      const root = find(key)
      const list = components.get(root) ?? []
      list.push(...buckets.get(key)!.items)
      components.set(root, list)
    }
    for (const component of components.values()) {
      if (component.length < 2) continue
      const variantSet = new Set(component.map(item => {
        const signature = ruleSignature(item.text)
        return (signature.negative ? 'n' : 'p') + ':' + signature.numbers
      }))
      const relation = variantSet.size > 1 ? 'conflict' : 'similar'
      const sortedEvidence = [...component].map(item => [item.id, item.revision, item.status] as const)
        .sort((left, right) => left[0].localeCompare(right[0]))
      const fingerprint = hash(['memory_pair', projectId, relation, sortedEvidence])
      if (ignored(store, fingerprint)) continue
      const first = component[0]
      const opposite = relation === 'conflict'
        ? component.find(item => {
          const a = ruleSignature(item.text); const b = ruleSignature(first.text)
          return a.negative !== b.negative || a.numbers !== b.numbers
        }) ?? component[1]
        : component[1]
      const representatives: ProjectExperience[] = []
      const seenVariants = new Set<string>()
      for (const item of component) {
        const signature = ruleSignature(item.text)
        const variantKey = (signature.negative ? 'n' : 'p') + ':' + signature.numbers
        if (seenVariants.has(variantKey)) continue
        seenVariants.add(variantKey)
        representatives.push(item)
        if (representatives.length >= 6) break
      }
      if (relation === 'similar') {
        for (const item of component.slice(0, 5)) {
          if (!representatives.includes(item)) representatives.push(item)
          if (representatives.length >= 5) break
        }
      }
      const members = representatives.slice(0, 8).map(memberOf)
      out.push({
        fingerprint, kind: 'memory_pair', priority: relation === 'conflict' ? 80 : 58,
        severity: 'actionable', projectId, ...(first.iterationId ? { iterationId: first.iterationId } : {}),
        memoryIds: component.map(item => item.id), baseRevision: first.revision, otherRevision: opposite.revision,
        memoryStatus: first.status, text: first.text, existingText: opposite.text, relation,
        code: relation === 'conflict' ? 'memory_conflict' : 'memory_similar',
        memberCount: component.length, variantCount: variantSet.size, members, count: component.length,
        ...((first.iterationId ?? '') ? { resourceIterationId: first.iterationId } : {}),
      })
    }
  }
  for (const item of active) {
    if (!(item.status === 'active' && item.feedback.inapplicable >= 2 && item.feedback.inapplicable > item.feedback.helpful)) continue
    const fingerprint = hash(['memory_feedback', projectId, item.id, item.revision, item.text,
      item.feedback.helpful, item.feedback.inapplicable, item.iterationId ?? ''])
    if (ignored(store, fingerprint)) continue
    out.push({ fingerprint, kind: 'memory_feedback', priority: 70, severity: 'actionable', projectId,
      ...(item.iterationId ? { iterationId: item.iterationId } : {}), memoryIds: [item.id], baseRevision: item.revision,
      text: item.text, count: item.feedback.inapplicable, code: 'memory_inapplicable', memoryStatus: item.status })
  }
  return out
}

function scopedResources(store: Store, projectId: string, iterationId?: string) {
  return store.listConfig('resources').filter(resource => resource.projectId === projectId && (!iterationId || !resource.iterationId || resource.iterationId === iterationId))
}

function materialItems(store: Store, projectId: string, iterationId?: string): KnowledgeMaintenanceItem[] {
  const resources = scopedResources(store, projectId, iterationId)
  const report = learningReport(store, projectId, iterationId)
  const advice = materialAdvice(resources.filter(resource => resource.projectId === projectId), report)
  const out: KnowledgeMaintenanceItem[] = []
  for (const row of advice) {
    const code = row.code === 'outdated' ? 'material_outdated' : row.code === 'critical' ? 'material_critical' : 'material_related'
    const material = report.materials.find(item => item.id === 'resource:' + row.item.id)
    const params: Record<string, string> = code === 'material_outdated'
      ? { count: String(material?.outdated ?? 0) }
      : code === 'material_critical'
        ? { missed: String(material?.missed ?? 0), passed: String(material?.passed ?? 0) }
        : { relatedId: String(row.change?.relatedIds?.at(-1) ?? '') }
    const fingerprint = hash(['material', projectId, code, row.item.id, resourceSnapshot(row.item), params])
    if (ignored(store, fingerprint)) continue
    out.push({ fingerprint, kind: 'material_advice', priority: code === 'material_outdated' ? 72 : code === 'material_critical' ? 68 : 50,
      severity: code === 'material_related' ? 'suggestion' : 'actionable', projectId,
      ...(row.item.iterationId ? { iterationId: row.item.iterationId } : {}),
      resourceId: row.item.id, ...(row.item.iterationId ? { resourceIterationId: row.item.iterationId } : {}),
      name: row.item.name, code, text: row.detail, params, count: code === 'material_outdated' ? material?.outdated : undefined,
      ...(row.change ? { applyChange: row.change } : {}) })
  }
  return out
}

function maintenanceItems(store: Store, projectId: string, iterationId?: string): KnowledgeMaintenanceItem[] {
  const project = store.getConfig('projects', projectId)
  if (!project) throw HttpError.coded(404, 'project_missing')
  const resources = scopedResources(store, projectId, iterationId)
  const issues = resourceIssues(resources)
  const items: KnowledgeMaintenanceItem[] = []
  for (const issue of issues) {
    if (issue.code === 'missing_classification') continue
    const fingerprint = hash(['resource_issue', projectId, issue.code, resourceSnapshot(issue.item), issue.params ?? {}])
    if (ignored(store, fingerprint)) continue
    items.push({
      fingerprint, kind: 'resource_issue', priority: issuePriority[issue.code] ?? 40, severity: issue.severity,
      projectId, resourceId: issue.item.id, ...(issue.item.iterationId ? { resourceIterationId: issue.item.iterationId } : {}),
      ...(issue.item.iterationId ? { iterationId: issue.item.iterationId } : {}),
      name: issue.item.name, code: issue.code, ...(issue.params ? { params: issue.params } : {}),
      recheckable: issue.item.kind === 'file' || (issue.item.kind === 'url' && issue.item.fetch),
    })
  }
  const experiences = listProjectExperiences(store, projectId)
    .filter(item => !iterationId || !item.iterationId || item.iterationId === iterationId)
  items.push(...experiencePairItems(store, experiences, projectId))
  items.push(...materialItems(store, projectId, iterationId))
  return items.sort((left, right) => Number(right.severity === 'actionable') - Number(left.severity === 'actionable')
    || right.priority - left.priority || (left.name ?? '').localeCompare(right.name ?? '') || left.fingerprint.localeCompare(right.fingerprint))
}

export function knowledgeMaintenancePage(store: Store, projectId: string, iterationId?: string,
  options: { limit?: number; offset?: number } = {}): KnowledgeMaintenancePage {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 40), 1), 100)
  const offset = Math.max(Math.trunc(options.offset ?? 0), 0)
  const all = maintenanceItems(store, projectId, iterationId)
  const items = all.slice(offset, offset + limit)
  const nextOffset = offset + items.length
  return { items, total: all.length, offset, limit, hasMore: nextOffset < all.length,
    ...(nextOffset < all.length ? { nextOffset } : {}) }
}

export function knowledgeMaintenance(store: Store, projectId: string, iterationId?: string,
  options: { limit?: number; offset?: number } = {}) {
  return knowledgeMaintenancePage(store, projectId, iterationId, options).items
}

export function ignoreKnowledgeMaintenance(store: Store, projectId: string, fingerprint: string) {
  if (!store.getConfig('projects', projectId)) throw HttpError.coded(404, 'project_missing')
  store.db.prepare(`INSERT INTO knowledge_suggestion_decisions (fingerprint, project_id, status, updated_at)
    VALUES (?, ?, 'ignored', ?) ON CONFLICT(fingerprint) DO UPDATE SET status = 'ignored', updated_at = excluded.updated_at`)
    .run(fingerprint, projectId, new Date().toISOString())
  return { ignored: true }
}
