import type { Store } from '../storage/index.ts'
import { HttpError } from '../errors.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import type { StrategyMode, StrategyReport, StrategyRow, StrategySetting, TrendWindow } from '../../shared/task-quality.ts'

export function projectStrategy(store: Store, projectId: string): StrategySetting {
  const setting = store.db.prepare('SELECT value FROM settings WHERE key = ?').get('learning-strategy:' + projectId)
  return setting ? JSON.parse(String(setting.value)) : { mode: 'adaptive', revision: 0 }
}

export function changeStrategy(store: Store, projectId: string, input: StrategySetting) {
  return store.transaction(() => {
    const project = store.getConfig('projects', projectId)
    if (!project || project.archivedAt) throw HttpError.coded(409, 'restore_project')
    const current = projectStrategy(store, projectId)
    if (input.revision !== current.revision) throw HttpError.coded(409, 'strategy_changed')
    const next = { mode: input.mode, revision: current.revision + 1 }
    store.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('learning-strategy:' + projectId, JSON.stringify(next))
    return next
  })
}

type Chain = { date: string; first: number; passed: number; causes: Set<string> }
type Sample = {
  root: string; created: string; type?: string; reviews: ReviewItem[]; retries: number
  engine?: string; prompt?: string; mode?: StrategyMode
}

function summarize(chains: Chain[]): TrendWindow {
  const seen = new Set<string>()
  const result = { chains: chains.length, first: 0, passed: 0, repeated: 0, classified: 0 }
  for (const chain of chains) {
    result.first += chain.first
    result.passed += chain.passed
    if (chain.causes.size) result.classified++
    if ([...chain.causes].some(cause => seen.has(cause))) result.repeated++
    for (const cause of chain.causes) seen.add(cause)
  }
  return result
}

export function strategyMetrics(setting: StrategySetting) {
  const chains = new Map<string, Chain>()
  const groups = new Map<string, { row: StrategyRow; roots: Set<string> }>()
  const report: StrategyReport = { setting, comparisons: [], groups: [], trend: [summarize([]), summarize([])],
    paired: { attempts: 0, changed: 0, reads: 0, baseline: 0, adaptive: 0, gained: 0, lost: 0 } }
  function add(sample: Sample) {
    const reviews = sample.reviews.flatMap(item => item.review?.first && item.review.cause !== 'addition' ? [item.review] : [])
    const passed = reviews.filter(item => item.first === 'passed').length
    if (reviews.length) {
      const chain = chains.get(sample.root) ?? { date: sample.created, first: 0, passed: 0, causes: new Set<string>() }
      if (sample.created < chain.date) chain.date = sample.created
      chain.first += reviews.length
      chain.passed += passed
      for (const review of reviews) {
        if (sample.type && review.first === 'failed' && review.cause && review.cause !== 'other') {
          chain.causes.add(JSON.stringify([sample.type, review.cause]))
        }
      }
      chains.set(sample.root, chain)
    }
    for (const dimension of ['engine', 'prompt', 'mode'] as const) {
      const label = sample[dimension]
      if (!label) continue
      const key = JSON.stringify([dimension, label, sample.type])
      const group = groups.get(key) ?? { roots: new Set<string>(), row: { dimension, label, type: sample.type,
        tasks: 0, chains: 0, first: 0, passed: 0, retries: 0 } }
      group.roots.add(sample.root)
      group.row.chains = group.roots.size
      group.row.tasks++
      group.row.retries += sample.retries
      group.row.first += reviews.length
      group.row.passed += passed
      groups.set(key, group)
    }
  }
  function finish() {
    const reviewed = [...chains.values()].sort((a, b) => b.date.localeCompare(a.date))
    report.trend = [summarize(reviewed.slice(0, 10)), summarize(reviewed.slice(10, 20))]
    report.groups = [...groups.values()].map(group => group.row).sort((a, b) => b.chains - a.chains)
    return report
  }
  return { report, add, finish }
}
