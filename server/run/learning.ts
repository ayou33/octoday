import { taskTypeLabel } from '../../shared/context.ts'
import { causeLabels } from '../../shared/task-review.ts'
import type { Attempt, Run, RunSummary } from '../../shared/contracts.ts'
import type { ReviewCause } from '../../shared/task-review.ts'
import type { LearningReport } from '../../shared/task-quality.ts'
import type { Store } from '../storage/index.ts'
import { archivedRunParentSql } from '../storage/run-archive.ts'
import { linkedReviews } from './task-delivery.ts'

type Evidence = Pick<Run, 'id' | 'status' | 'reviewItems' | 'continuation'> & {
  root: string; type?: string; reads: string[]; rules: { id: string; revision: number; label: string }[]
}

const cache = new WeakMap<Store, Map<string, Evidence>>()
export function invalidateEvidence(store: Store, id: string) {
  cache.get(store)?.delete(id)
}

// Keep only small, local signals. Do not load agent output, attachments or prompt bodies.
function history(store: Store, project: string, iteration?: string): Evidence[] {
  // Bound the sample by update time, then resolve competing continuations in creation order like taskDelivery.
  const rows = store.db.prepare(`SELECT * FROM (SELECT s.id, s.root_id, s.json, s.created_at, s.rowid AS position
    FROM run_summaries s WHERE s.project_id = ?
    AND s.archived = 0 AND NOT ${archivedRunParentSql('s')} ${iteration ? 'AND s.iteration_id = ?' : ''}
    AND s.status IN ('succeeded','failed','interrupted','stopped') ORDER BY s.updated_at DESC, s.id DESC LIMIT 100) ORDER BY created_at DESC, position DESC`)
    .all(project, ...(iteration ? [iteration] : []))
  const recent = cache.get(store) ?? new Map<string, Evidence>()
  cache.set(store, recent)
  const projection = store.db.prepare(`SELECT json_extract(r.json,'$.reviewItems') reviews,
    (SELECT json_group_array(json_object('focus',json_extract(a.value,'$.focus'),
      'materialAccess',json_extract(a.value,'$.materialAccess'),
      'projectExperiences',json_extract(a.value,'$.projectExperiences')))
     FROM json_each(r.json,'$.attempts') stages, json_each(stages.value) a) signals FROM runs r WHERE r.id = ?`)
  return rows.map(row => {
    const id = String(row.id)
    const saved = recent.get(id)
    if (saved) return saved
    const { status, continuation, taskType } = JSON.parse(String(row.json)) as RunSummary
    const data = projection.get(id)!
    const signals = JSON.parse(String(data.signals)) as Attempt[]
    const reads = signals.flatMap(a => a.materialAccess?.filter(r => r.body > 0).map(r => r.id) ?? [])
    const rules = signals.flatMap(a => a.projectExperiences ?? [])
    const record: Evidence = { id, root: String(row.root_id), status, continuation,
      type: taskType || signals.findLast(a => a.focus?.type)?.focus?.type,
      reviewItems: data.reviews ? JSON.parse(String(data.reviews)) : [],
      reads: [...new Set(reads)],
      rules: [...new Map(rules.map(({ id, revision, text }) => [id + ':' + revision, { id, revision, label: text.slice(0, 64) }])).values()] }
    if (recent.size >= 300) recent.delete(recent.keys().next().value!)
    recent.set(id, record)
    return record
  })
}

type Filter = { type: string; excludeRoot: string }
export function learningReport(store: Store, project: string, iteration?: string, filter?: Filter): LearningReport {
  const records = history(store, project, iteration)
  const latest = linkedReviews(records)
  const rules = new Map<string, LearningReport['rules'][number]>()
  const materials = new Map<string, LearningReport['materials'][number]>()
  const pairs = new Map<string, LearningReport['pairs'][number]>()
  const outcomes: LearningReport['outcomes'] = {}
  const seen = new Set<string>()
  const failures = new Map<string, Set<string>>()
  function material(id: string) {
    const item = materials.get(id) ?? { id, reads: 0, passed: 0, missed: 0 }
    materials.set(id, item)
    return item
  }
  for (const run of records) {
    if (filter && (run.root === filter.excludeRoot || run.type !== filter.type)) continue
    // Large bulk reads give little evidence of a specific relationship.
    if (!filter && run.reads.length <= 12) {
      const ids = [...run.reads].sort()
      ids.forEach((left, index) => {
        for (const right of ids.slice(index + 1)) {
          const key = JSON.stringify([left, right])
          if (seen.has(run.root + key)) continue
          seen.add(run.root + key)
          const pair = pairs.get(key) ?? { left, right, chains: 0 }
          pair.chains++
          pairs.set(key, pair)
        }
      })
    }
    for (const id of run.reads) {
      const key = 'read:' + run.root + ':' + id
      if (!seen.has(key)) material(id).reads++
      seen.add(key)
    }
    const reviews = run.continuation?.reviewItemId || run.status !== 'succeeded' ? [] :
      (run.reviewItems ?? []).filter(item => item.review?.first && item.review.cause !== 'addition')
    const causes = new Set<ReviewCause>()
    for (const item of reviews) {
      const { first, cause } = item.review!
      const { run: end, current } = latest(run, item)
      const fixed = end.status === 'succeeded' && current.review?.status === 'passed'
      if (first === 'failed' && cause) {
        const count = outcomes[cause] ??= { failed: 0, corrected: 0, followups: 0 }
        count.failed++
        if (fixed) count.corrected++
        if (end.id !== run.id) count.followups++
        if (cause !== 'other') causes.add(cause)
      }
      if (item.resourceId) {
        const id = 'resource:' + item.resourceId
        const count = (metric: 'missed' | 'passed' | 'outdated') => {
          const key = metric + ':' + run.root + ':' + id
          if (!seen.has(key)) material(id)[metric] = (material(id)[metric] ?? 0) + 1
          seen.add(key)
        }
        if (cause === 'outdated' && first === 'failed') count('outdated')
        if (cause === 'unread' && first === 'failed') count('missed')
        if (fixed && (run.reads.includes(id) || end.reads.includes(id))) count('passed')
      }
    }
    for (const rule of run.rules) {
      const key = rule.id + ':' + rule.revision
      const entry: LearningReport['rules'][number] = rules.get(key) ?? { ...rule, tasks: 0, chains: 0, first: 0, passed: 0, repeated: 0 }
      rules.set(key, entry)
      entry.tasks++
      const chain = key + ':' + run.root
      if (!seen.has(chain)) entry.chains++
      seen.add(chain)
      entry.first += reviews.length
      entry.passed += reviews.filter(item => item.review?.first === 'passed').length
      // Multiple rules make attribution ambiguous. Count each independent chain once per cause.
      if (run.rules.length !== 1) continue
      for (const cause of causes) {
        const group = JSON.stringify([key, run.type, cause])
        const roots = failures.get(group) ?? new Set<string>()
        roots.add(run.root)
        failures.set(group, roots)
        if (roots.size >= 2 && roots.size > entry.repeated) {
          entry.repeated = roots.size
          entry.cause = cause
        }
      }
    }
  }
  return { pairs: [...pairs.values()].filter(pair => pair.chains >= 2).sort((a, b) => b.chains - a.chains),
    rules: [...rules.values()], materials: [...materials.values()], outcomes }
}

const advice: Partial<Record<ReviewCause, string>> = {
  missing: '将每条要求写成独立验收项，再核对覆盖范围。',
  intent: '先核对需求事实和边界，确认分歧后再实施。',
  outdated: '先核对资料版本，确认哪些要求已被替代。',
  unread: '将关键资料关联到验收项，并在交付时核对读取记录。',
  scope: '写明允许修改的范围，验收时检查关联模块是否受影响。',
  verification: '补充可复现的验证步骤，必要时配置测试阶段。',
}

export function executionGuidance(store: Store, project: string, iteration: string | undefined, type: string) {
  const counts = new Map<ReviewCause, Set<string>>()
  for (const run of history(store, project, iteration)) {
    if (run.type !== type || run.status !== 'succeeded' || run.continuation?.reviewItemId) continue
    for (const { review } of run.reviewItems ?? []) {
      if (review?.first !== 'failed' || !review.cause || !advice[review.cause]) continue
      const roots = counts.get(review.cause) ?? new Set<string>()
      roots.add(run.root)
      counts.set(review.cause, roots)
    }
  }
  return [...counts].filter(([, roots]) => roots.size >= 2).sort((a, b) => b[1].size - a[1].size)
    .slice(0, 2).map(([cause, roots]) => `${taskTypeLabel(type)}有 ${roots.size} 条任务链曾因「${causeLabels[cause]}」未通过。${advice[cause]}`)
}
