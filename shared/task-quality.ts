import type { Attempt, Resource } from './contracts.ts'

export type MaterialAccess = {
  id: string
  channel: 'http' | 'tool'
  body: number
  reference: number
  failed: number
  pages: number[]
}

export function recordAccess(attempt: Attempt, resource: Resource, channel: MaterialAccess['channel'], result: unknown, page = 1) {
  if (!attempt.materialAccess || attempt.status !== 'running') return
  const id = 'resource:' + resource.id
  const item = attempt.promptContext?.submitted.items.find(row => row.id === id)
  if (!item || item.status === 'excluded' || item.status === 'removed') return
  let entry = attempt.materialAccess.find(row => row.id === id && row.channel === channel)
  if (!entry) {
    entry = { id, channel, body: 0, reference: 0, failed: 0, pages: [] }
    attempt.materialAccess.push(entry)
  }
  const data = result as { readError?: string; content?: unknown; local?: { content?: unknown } } | undefined
  const content = resource.kind === 'file' ? data?.local?.content : data?.content
  if (!data || data.readError) entry.failed++
  else if ((resource.kind === 'url' && !resource.fetch) || typeof content !== 'string' || !content.length) entry.reference++
  else {
    entry.body++
    if (resource.kind === 'url' && !entry.pages.includes(page) && entry.pages.length < 128) entry.pages.push(page)
  }
}

export function accessReport(attempt: Pick<Attempt, 'promptContext' | 'materialAccess'>) {
  if (!attempt.materialAccess) return []
  const records = attempt.materialAccess
  return (attempt.promptContext?.submitted.items ?? []).flatMap(item => {
    if (!item.id.startsWith('resource:') || item.status === 'excluded' || item.status === 'removed') return []
    const reads = records.filter(entry => entry.id === item.id)
    if (!item.critical && !reads.length) return []
    return [{ item, reads, hasBody: reads.some(entry => entry.body > 0) }]
  })
}

export type StrategyReplay = {
  oldInferred: number; oldMatched: number; changed: number; gained: number; lost: number
  rankings: number; readItems: number; oldTop: number; newTop: number
}

export type OutcomeGroup = { tasks: number; first: number; passed: number; retries: number }

export type LearningReport = {
  rules: { id: string; revision: number; label: string; tasks: number; chains: number; first: number; passed: number; repeated: number; cause?: import('./task-review.ts').ReviewCause }[]
  pairs: { left: string; right: string; chains: number }[]
  materials: { id: string; reads: number; passed: number; missed: number; outdated?: number; label?: string }[]
  outcomes: Partial<Record<import('./task-review.ts').ReviewCause, { failed: number; corrected: number; followups: number }>>
}

export type StrategyMode = 'baseline' | 'adaptive'
export type StrategySetting = { mode: StrategyMode; revision: number }
export type RankingSnapshot = { baseline: string[]; adaptive: string[] }
export type StrategyRow = OutcomeGroup & { dimension: 'engine' | 'prompt' | 'mode'; label: string; type?: string; chains: number }
export type TrendWindow = {
  chains: number; first: number; passed: number; repeated: number; classified: number
}
export type StrategyReport = {
  setting: StrategySetting
  groups: StrategyRow[]
  trend: [TrendWindow, TrendWindow]
  comparisons: { id: string; title: string; expected?: string; oldType?: string; newType?: string }[]
  paired: { attempts: number; changed: number; reads: number; baseline: number; adaptive: number; gained: number; lost: number }
}

export type QualityReport = {
  strategy: StrategyReport
  learning: LearningReport
  outcomes: {
    versions: Record<2 | 3, OutcomeGroup>
    causes: Partial<Record<import('./task-review.ts').ReviewCause, number>>
    linked: number; delivered: number; evidence: number
    helpful: number; inapplicable: number
  }
  replay: StrategyReplay
  observed: string[]
  tasks: number; chains: number; tracked: number; firstReviewed: number; firstPassed: number
  reviews: number; reviewed: number; passed: number; followups: number; retries: number
  critical: number; read: number; sent: number; failed: number; tests: number; passedTests: number
  repeatedPages: number; conflicts: number; labeled: number; predicted: number; matched: number
  goals: number; inferred: number; preparationMs: number; promptChars: number; measured: number
}
