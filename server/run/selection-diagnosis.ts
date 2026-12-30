import type { PromptContextStatus } from '../../shared/prompt-context.ts'
import type { Resource } from '../../shared/contracts.ts'
import type { ReviewCause, ReviewStatus } from '../../shared/task-review.ts'
import { rankSources, taskFocus } from './task-focus.ts'
import { selectResources } from './resource-selection.ts'

export type SelectionAvailability = 'allowed' | 'unconfigured' | 'scope' | 'revoked' | 'expired'
export type SelectionClassification =
  | 'resource_missing' | 'scope_error' | 'excluded' | 'revoked' | 'removed' | 'content_expired'
  | 'ranking_miss' | 'selected_not_sent' | 'read_failed' | 'not_read' | 'read_unknown'
  | 'delivered_review_failed' | 'new_requirement' | 'reused' | 'insufficient_evidence'
export type ExclusionCode = Exclude<SelectionClassification, 'ranking_miss' | 'reused'>
export type SelectionDataSource = 'historical' | 'resimulated' | 'constructed'
export type SelectionSample = {
  id: string
  root: string
  goal: string
  projectId?: string
  taskType?: string
  requiredId: string
  resources: Resource[]
  corrected?: Resource[]
  availability: SelectionAvailability
  // Optional detailed observation. Legacy `delivered` remains supported, but is not treated as proof of a ranking miss.
  preview?: PromptContextStatus
  submitted?: PromptContextStatus | 'missing'
  read?: 'body' | 'recovered' | 'failed' | 'body_then_failed' | 'mixed' | 'reference' | 'none' | 'unknown'
  selected?: boolean
  delivered?: boolean
  review?: { first?: ReviewStatus; status?: ReviewStatus; cause?: ReviewCause }
  history?: { baseline: string[]; adaptive: string[]; source?: 'historical' | 'resimulated' }
  source?: SelectionDataSource
  prepMs?: number
  sentChars?: number
  // Reliable observation ordering when one chain/resource has multiple rounds or attempts.
  observedAt?: string
  at?: string
  createdAt?: string
  round?: number
  attempt?: number
}

export type RankingMetric = {
  id: 'raw' | 'corrected' | 'baseline' | 'adaptive'
  chains: number
  items: number
  historicalChains: number
  resimulatedChains: number
  constructedChains: number
  unknownChains: number
  hits: number
  gained: number
  lost: number
  irrelevantChars: number
}
export type MeasureSummary = { measured: number; total: number; unknown: number }
export type SelectionCount = { cases: number; chains: number }
export type SelectionDiagnosis = {
  cases: number
  chains: number
  classifications: Record<SelectionClassification, number>
  chainClassifications: Record<SelectionClassification, number>
  exclusions: Record<ExclusionCode, SelectionCount>
  eligible: {
    cases: number
    chains: number
    rankingMissCases: number
    rankingMissChains: number
    metadataResolvedCases: number
    metadataResolvedChains: number
  }
  insufficient: SelectionCount
  observations: { groups: number; ambiguousGroups: number; ambiguousChains: number }
  sampleSources: {
    cases: Record<SelectionDataSource, number>
    chains: Record<SelectionDataSource, number>
  }
  evidence: {
    basis: 'production' | 'synthetic' | 'mixed'
    projects: number
    historicalChains: number
    syntheticChains: number
    productionPilot: boolean
  }
  experiment: { recommendation: 'keep' | 'pilot' }
  cost: {
    candidateChars: MeasureSummary
    sentChars: MeasureSummary
    prepMs: MeasureSummary
  }
  metadataFix?: 'project-elements'
  rankings: RankingMetric[]
  recommendation: 'keep' | 'pilot'
  reasons: ('insufficient_samples' | 'metadata_resolves_misses' | 'no_ranking_defect' | 'ranking_defect'
    | 'synthetic_samples' | 'mixed_samples' | 'insufficient_projects')[]
}

const classifications: SelectionClassification[] = ['resource_missing', 'scope_error', 'excluded', 'revoked', 'removed',
  'content_expired', 'ranking_miss', 'selected_not_sent', 'read_failed', 'not_read', 'read_unknown',
  'delivered_review_failed', 'new_requirement', 'reused', 'insufficient_evidence']
const exclusionCodes: ExclusionCode[] = ['resource_missing', 'scope_error', 'excluded', 'revoked', 'removed',
  'content_expired', 'selected_not_sent', 'read_failed', 'not_read', 'read_unknown', 'delivered_review_failed',
  'new_requirement', 'insufficient_evidence']

export function normalizeResourceId(id: string) {
  return id.startsWith('resource:') ? id.slice('resource:'.length) : id
}

function rankingIds(resources: Resource[], goal: string) {
  if (!resources.length) return []
  const focus = taskFocus({ title: '', brief: '', goal })
  const selection = selectResources(resources, focus, new Set(), false)
  return rankSources(resources.map(item => ({ id: 'resource:' + item.id, name: item.name, category: item.category,
    content: item.value, prompt: item.prompt, reference: false })), focus, new Set(), selection.matches)
    .map(row => normalizeResourceId(row.source.id))
}

function classify(sample: SelectionSample, rawRanking: string[]): SelectionClassification {
  const required = normalizeResourceId(sample.requiredId)
  if (sample.availability === 'unconfigured') return 'resource_missing'
  if (sample.availability === 'scope') return 'scope_error'
  if (sample.availability === 'expired') return 'content_expired'
  if (sample.availability === 'revoked') return 'revoked'
  if (sample.review?.cause === 'addition') return 'new_requirement'
  if (sample.review?.cause === 'outdated') return 'content_expired'
  if (sample.submitted === 'excluded') return 'excluded'
  if (sample.submitted === 'removed') return 'removed'
  if (sample.submitted === 'missing') return 'insufficient_evidence'
  const read = sample.read
  const submitted = sample.submitted
  const hasReadFailure = read === 'failed' || read === 'body_then_failed' || submitted === 'unavailable'
  if (hasReadFailure) return 'read_failed'
  const hasBody = submitted === 'included' || submitted === 'excerpt'
    || read === 'body' || read === 'recovered' || read === 'mixed'
    || (sample.delivered === true && submitted === undefined && read === undefined)
  if (hasBody) return sample.review?.status === 'failed' || sample.review?.first === 'failed' ? 'delivered_review_failed' : 'reused'
  const hasObservation = submitted !== undefined || read !== undefined || sample.preview !== undefined
    || sample.delivered !== undefined || sample.selected !== undefined
  if (!hasObservation) return 'insufficient_evidence'
  if (read === 'unknown') return 'read_unknown'
  const selected = sample.selected ?? (sample.preview === 'included' || sample.preview === 'excerpt')
  if (selected) return 'selected_not_sent'
  if (submitted === 'reference' || read === 'reference' || read === 'none') return 'not_read'
  if (submitted === 'on-demand') return 'read_unknown'
  if (submitted === 'omitted' || submitted === 'pending' || sample.preview === 'omitted') {
    if (rawRanking.includes(required)) return 'selected_not_sent'
    return sample.resources.some(item => normalizeResourceId(item.id) === required) && rawRanking.length
      ? 'ranking_miss' : 'insufficient_evidence'
  }
  if (sample.delivered === false) {
    if (rawRanking.includes(required)) return 'selected_not_sent'
    return sample.resources.some(item => normalizeResourceId(item.id) === required) && rawRanking.length
      ? 'ranking_miss' : 'insufficient_evidence'
  }
  return 'insufficient_evidence'
}

type Classified = { sample: SelectionSample; classification: SelectionClassification; raw: string[]; corrected: string[] }

function observationTime(sample: SelectionSample) {
  const value = sample.observedAt ?? sample.at ?? sample.createdAt
  if (typeof value !== 'string' || !value.trim()) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function observationSignature(item: Classified) {
  const sample = item.sample
  return JSON.stringify({
    classification: item.classification,
    required: normalizeResourceId(sample.requiredId),
    raw: item.raw,
    corrected: item.corrected,
    history: sample.history && { baseline: sample.history.baseline.map(normalizeResourceId),
      adaptive: sample.history.adaptive.map(normalizeResourceId), source: sample.history.source ?? 'historical' },
    source: sample.source ?? 'constructed',
    prepMs: sample.prepMs,
    sentChars: sample.sentChars,
  })
}

function chooseRepresentative(group: Classified[]) {
  if (group.length === 1) return group[0]
  if (new Set(group.map(observationSignature)).size === 1) return group[0]
  let candidates = group
  const times = candidates.map(item => observationTime(item.sample))
  if (times.every(value => value !== undefined)) {
    const latest = Math.max(...times)
    const filtered = candidates.filter((_, index) => times[index] === latest)
    if (filtered.length === 1) return filtered[0]
    candidates = filtered
  }
  if (candidates.every(item => typeof item.sample.round === 'number')) {
    const latest = Math.max(...candidates.map(item => item.sample.round!))
    const filtered = candidates.filter(item => item.sample.round === latest)
    if (filtered.length === 1) return filtered[0]
    candidates = filtered
  }
  if (candidates.every(item => typeof item.sample.attempt === 'number')) {
    const latest = Math.max(...candidates.map(item => item.sample.attempt!))
    const filtered = candidates.filter(item => item.sample.attempt === latest)
    if (filtered.length === 1) return filtered[0]
  }
  // No reliable order: never fall back to case ID dictionary order.
  return undefined
}

export function diagnoseSelection(samples: SelectionSample[]): SelectionDiagnosis {
  const emptyCounts = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map(key => [key, 0])) as Record<K, number>
  const caseCounts = emptyCounts(classifications)
  const chainCounts = emptyCounts(classifications)
  const exclusionRoots = Object.fromEntries(exclusionCodes.map(code => [code, new Set<string>()])) as Record<ExclusionCode, Set<string>>
  const sampleSources = {
    cases: emptyCounts<SelectionDataSource>(['historical', 'resimulated', 'constructed']),
    chains: emptyCounts<SelectionDataSource>(['historical', 'resimulated', 'constructed']),
  }
  const chainCauseSets = new Map<string, Set<SelectionClassification>>()
  const chainSources = new Map<string, Set<SelectionDataSource>>()
  const classified: Classified[] = []
  for (const sample of samples) {
    const raw = rankingIds(sample.resources, sample.goal).slice(0, 5)
    const corrected = rankingIds(sample.corrected ?? sample.resources, sample.goal).slice(0, 5)
    const classification = classify(sample, raw)
    classified.push({ sample, classification, raw, corrected })
    caseCounts[classification]++
    if (classification !== 'ranking_miss' && classification !== 'reused') exclusionRoots[classification as ExclusionCode].add(sample.root)
    const source = sample.source ?? 'constructed'
    sampleSources.cases[source]++
    const causes = chainCauseSets.get(sample.root) ?? new Set<SelectionClassification>()
    causes.add(classification)
    chainCauseSets.set(sample.root, causes)
    const sources = chainSources.get(sample.root) ?? new Set<SelectionDataSource>()
    sources.add(source)
    chainSources.set(sample.root, sources)
  }
  const roots = [...chainCauseSets.keys()]
  for (const root of roots) {
    for (const cause of chainCauseSets.get(root)!) chainCounts[cause]++
    // A chain with multiple source annotations is not silently attributed to one source.
    const sources = [...chainSources.get(root)!]
    if (sources.length === 1) sampleSources.chains[sources[0]]++
  }
  const exclusions = Object.fromEntries(exclusionCodes.map(code => [code,
    { cases: caseCounts[code], chains: exclusionRoots[code].size }])) as Record<ExclusionCode, SelectionCount>

  // Group repeated observations of the same chain/resource and pick the newest reliably ordered one.
  const eligibleClassified = classified.filter(item => item.classification === 'ranking_miss' || item.classification === 'reused')
  const groups = new Map<string, Classified[]>()
  for (const item of eligibleClassified) {
    const key = item.sample.root + '\0' + normalizeResourceId(item.sample.requiredId)
    const list = groups.get(key) ?? []
    list.push(item)
    groups.set(key, list)
  }
  const eligibleItems: Classified[] = []
  const ambiguousGroups: Classified[][] = []
  const ambiguousRoots = new Set<string>()
  for (const group of groups.values()) {
    const selected = chooseRepresentative(group)
    if (selected) eligibleItems.push(selected)
    else {
      ambiguousGroups.push(group)
      ambiguousRoots.add(group[0].sample.root)
    }
  }
  const eligibleRoots = new Set([...eligibleItems.map(item => item.sample.root), ...ambiguousRoots])
  const rankingMissCases = classified.filter(item => item.classification === 'ranking_miss')
  const rankingMissRoots = new Set(rankingMissCases.map(item => item.sample.root))
  const metadataResolvedCases = rankingMissCases.filter(item =>
    !item.raw.includes(normalizeResourceId(item.sample.requiredId)) && item.corrected.includes(normalizeResourceId(item.sample.requiredId)))
  const unresolvedRoots = new Set(rankingMissCases.filter(item =>
    item.raw.includes(normalizeResourceId(item.sample.requiredId)) || !item.corrected.includes(normalizeResourceId(item.sample.requiredId)))
    .map(item => item.sample.root))
  const rankingMissChains = rankingMissRoots.size
  const metadataResolvedChains = [...rankingMissRoots].filter(root => !unresolvedRoots.has(root)).length
  const insufficient = {
    cases: classified.filter(item => item.classification === 'insufficient_evidence').length,
    chains: roots.filter(root => chainCauseSets.get(root)?.has('insufficient_evidence')).length,
  }

  const metricIds: RankingMetric['id'][] = ['raw', 'corrected', 'baseline', 'adaptive']
  const rankings = Object.fromEntries(metricIds.map(id => [id, { id, chains: 0, items: 0, historicalChains: 0, resimulatedChains: 0,
    constructedChains: 0, unknownChains: 0, hits: 0, gained: 0, lost: 0, irrelevantChars: 0 }])) as Record<RankingMetric['id'], RankingMetric>
  const chainItems = new Map<string, Classified[]>()
  for (const item of eligibleItems) {
    const root = item.sample.root
    const list = chainItems.get(root) ?? []
    list.push(item)
    chainItems.set(root, list)
  }
  const topFor = (item: Classified, id: RankingMetric['id']) => {
    if (id === 'raw') return item.raw
    if (id === 'corrected') return item.corrected
    if (!item.sample.history) return undefined
    return (id === 'baseline' ? item.sample.history.baseline : item.sample.history.adaptive).map(normalizeResourceId).slice(0, 5)
  }
  const allChainRoots = new Set([...chainItems.keys(), ...ambiguousRoots])
  for (const root of allChainRoots) {
    if (ambiguousRoots.has(root)) {
      for (const id of metricIds) rankings[id].unknownChains++
      continue
    }
    const items = chainItems.get(root)!
    for (const id of metricIds) {
      const metric = rankings[id]
      const tops = items.map(item => topFor(item, id))
      if (tops.some(top => !top)) { metric.unknownChains++; continue }
      const hits = items.every((item, index) => tops[index]!.includes(normalizeResourceId(item.sample.requiredId)))
      const rawHits = items.every(item => item.raw.includes(normalizeResourceId(item.sample.requiredId)))
      metric.chains++
      metric.items += items.length
      if (hits) metric.hits++
      if (hits && !rawHits) metric.gained++
      if (!hits && rawHits) metric.lost++
      if (id === 'raw' || id === 'corrected') metric.constructedChains++
      else {
        const sources = new Set(items.map(item => item.sample.history!.source ?? 'historical'))
        if (sources.size === 1 && sources.has('resimulated')) metric.resimulatedChains++
        else if (sources.size === 1) metric.historicalChains++
        else metric.constructedChains++
      }
      for (const [index, item] of items.entries()) {
        const required = normalizeResourceId(item.sample.requiredId)
        const resources = id === 'corrected' ? item.sample.corrected ?? item.sample.resources : item.sample.resources
        const byId = new Map(resources.map(resource => [normalizeResourceId(resource.id), resource]))
        metric.irrelevantChars += tops[index]!.filter(topId => topId !== required)
          .reduce((sum, topId) => sum + (byId.get(topId)?.value.length ?? 0), 0)
      }
    }
  }
  const measure = (values: (number | undefined)[]): MeasureSummary => ({ measured: values.filter(value => typeof value === 'number').length,
    total: values.reduce<number>((sum, value) => sum + (typeof value === 'number' ? value : 0), 0),
    unknown: values.filter(value => typeof value !== 'number').length })
  const ambiguousCostItems = ambiguousGroups.flat()
  const cost = {
    candidateChars: measure([...eligibleItems, ...ambiguousCostItems].map(item => item.sample.resources.length
      ? item.sample.resources.reduce((sum, resource) => sum + resource.value.length, 0) : undefined)),
    sentChars: measure([...eligibleItems, ...ambiguousCostItems].map(item => item.sample.sentChars)),
    prepMs: measure([...allChainRoots].map(root => {
      if (ambiguousRoots.has(root)) return undefined
      const values = new Set((chainItems.get(root) ?? []).flatMap(item => typeof item.sample.prepMs === 'number' ? [item.sample.prepMs] : []))
      return values.size === 1 ? [...values][0] : undefined
    })),
  }
  const eligibleSourceList = eligibleItems.map(item => item.sample.source ?? 'constructed')
  const hasHistorical = eligibleSourceList.includes('historical')
  const hasSynthetic = eligibleSourceList.some(source => source !== 'historical')
  const basis = hasHistorical ? (hasSynthetic ? 'mixed' : 'production') : 'synthetic'
  const historicalChains = new Set(eligibleItems.filter(item => (item.sample.source ?? 'constructed') === 'historical').map(item => item.sample.root)).size
  const syntheticChains = new Set(eligibleItems.filter(item => (item.sample.source ?? 'constructed') !== 'historical').map(item => item.sample.root)).size
  const projects = new Set(eligibleItems.map(item => item.sample.projectId).filter((value): value is string => !!value)).size
  const experimentRecommendation = eligibleRoots.size >= 30 && rankingMissChains > metadataResolvedChains ? 'pilot' : 'keep'
  const productionPilot = experimentRecommendation === 'pilot' && basis === 'production' && projects >= 2
  const reasons: SelectionDiagnosis['reasons'] = []
  if (eligibleRoots.size < 30) reasons.push('insufficient_samples')
  if (rankingMissChains === 0) reasons.push('no_ranking_defect')
  if (metadataResolvedChains > 0) reasons.push('metadata_resolves_misses')
  if (rankingMissChains > metadataResolvedChains) reasons.push('ranking_defect')
  if (basis === 'synthetic') reasons.push('synthetic_samples')
  if (basis === 'mixed') reasons.push('mixed_samples')
  if (experimentRecommendation === 'pilot' && basis === 'production' && projects < 2) reasons.push('insufficient_projects')
  return { cases: samples.length, chains: roots.length,
    classifications: caseCounts, chainClassifications: chainCounts, exclusions,
    eligible: { cases: eligibleClassified.length, chains: eligibleRoots.size, rankingMissCases: rankingMissCases.length, rankingMissChains,
      metadataResolvedCases: metadataResolvedCases.length, metadataResolvedChains },
    insufficient,
    observations: { groups: groups.size, ambiguousGroups: ambiguousGroups.length, ambiguousChains: ambiguousRoots.size },
    sampleSources,
    evidence: { basis, projects, historicalChains, syntheticChains, productionPilot },
    experiment: { recommendation: experimentRecommendation },
    cost,
    ...(metadataResolvedCases.length > 0 && { metadataFix: 'project-elements' as const }),
    rankings: Object.values(rankings),
    recommendation: productionPilot ? 'pilot' : 'keep', reasons }
}
