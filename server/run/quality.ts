import { projectStrategy, strategyMetrics } from './strategy.ts'
import { learningReport } from './learning.ts'
import { taskTypeDefinition } from '../../shared/context.ts'
import { legacyNameScore, legacyType, rankSources, taskFocus } from './task-focus.ts'
import type { Store } from '../storage/index.ts'
import { archivedRunParentSql } from '../storage/run-archive.ts'
import { accessReport } from '../../shared/task-quality.ts'
import type { QualityReport, StrategyReplay } from '../../shared/task-quality.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import type { Attempt } from '../../shared/contracts.ts'

// Both strategies see exactly the same historical names, without resolving resources or reusing their bodies.
function compareNames(replay: StrategyReplay, goal: string, submitted: NonNullable<Attempt['promptContext']>['submitted'],
  reads: NonNullable<Attempt['materialAccess']>) {
  if (submitted.mode === 'custom') return
  const opened = new Set(reads.filter(read => read.body > 0).map(read => read.id))
  if (!opened.size) return
  const rows = submitted.items.filter(item => item.id.startsWith('resource:') &&
    !['excluded', 'removed', 'unavailable', 'omitted'].includes(item.status))
  if (rows.length <= 5) return
  const sample = rows.filter(item => opened.has(item.id)).length
  if (!sample) return
  const old = legacyNameScore(goal)
  const baseline = rows.map(item => ({ id: item.id, score: old(item.label) })).sort((a, b) => b.score - a.score)
  const current = rankSources(rows.map(item => ({ id: item.id, name: item.label, category: '',
    content: '', prompt: '', reference: true })), taskFocus({ title: '', brief: '', goal }), new Set())
  replay.rankings++
  replay.readItems += sample
  replay.oldTop += baseline.slice(0, 5).filter(row => opened.has(row.id)).length
  replay.newTop += current.slice(0, 5).filter(row => opened.has(row.source.id)).length
}

// Project only the evidence fields. Large answers, system prompts and original resources stay in SQLite.
export function taskQuality(store: Store, projectId: string, iterationId?: string) {
  const replay: StrategyReplay = { oldInferred: 0, oldMatched: 0, changed: 0, gained: 0, lost: 0,
    rankings: 0, readItems: 0, oldTop: 0, newTop: 0 }
  const observed = new Set<string>()
  const group = () => ({ tasks: 0, first: 0, passed: 0, retries: 0 })
  const outcomes: QualityReport['outcomes'] = { versions: { 2: group(), 3: group() }, causes: {},
    linked: 0, delivered: 0, evidence: 0, helpful: 0, inapplicable: 0 }
  const learning = learningReport(store, projectId, iterationId)
  if (learning.materials.length) {
    const names = store.db.prepare(`SELECT id, json_extract(json, '$.name') name FROM configs
      WHERE kind = 'resources' AND json_extract(json, '$.projectId') = ?`).all(projectId)
    const labels = new Map(names.map(row => ['resource:' + row.id, String(row.name)]))
    for (const item of learning.materials) item.label = labels.get(item.id)
  }
  const metrics = strategyMetrics(projectStrategy(store, projectId))
  const report: QualityReport = { strategy: metrics.report, learning, outcomes, observed: [], replay, tasks: 0, chains: 0, tracked: 0, firstReviewed: 0, firstPassed: 0, reviews: 0,
    reviewed: 0, passed: 0, followups: 0, retries: 0, critical: 0, read: 0, sent: 0, failed: 0, tests: 0,
    passedTests: 0, repeatedPages: 0, conflicts: 0, labeled: 0, predicted: 0, matched: 0,
    goals: 0, inferred: 0, preparationMs: 0, promptChars: 0, measured: 0 }
  const samples = store.db.prepare(`SELECT s.id, s.root_id, s.created_at, json_extract(s.json,'$.title') title, json_extract(r.json, '$.reviewItems') reviews,
    json_extract(r.json, '$.continuation.reviewItemId') followup, json_extract(r.json, '$.taskType') type,
    substr(json_extract(r.json, '$.goal'), 1, 4000) goal
    FROM run_summaries s JOIN runs r ON s.id = r.id
    WHERE s.archived = 0 AND s.project_id = ? ${iterationId ? 'AND s.iteration_id = ?' : ''}
    AND s.status IN ('succeeded','failed','interrupted','stopped') AND NOT ${archivedRunParentSql('s')}
    ORDER BY s.updated_at DESC, s.id DESC LIMIT 100`).all(projectId, ...(iterationId ? [iterationId] : []))
  report.tasks = samples.length
  report.chains = new Set(samples.map(row => row.root_id)).size
  const attempts = store.db.prepare(`SELECT json_extract(a.value, '$.materialAccess') reads,
    json_extract(a.value, '$.preparation.ms') ms, json_extract(a.value, '$.preparation.promptChars') chars,
    json_extract(a.value, '$.promptContext.submitted') submitted, json_extract(a.value, '$.test.code') code,
    json_extract(a.value, '$.focus.version') strategy, json_extract(a.value, '$.focus.type') effective_type,
    json_extract(a.value, '$.focus.mode') mode, json_extract(a.value, '$.focus.ranking') ranking,
    json_extract(r.json, '$.stages[' || stages.key || '].engine.name') engine,
    json_extract(r.json, '$.stages[' || stages.key || '].engine.provider') provider,
    json_extract(r.json, '$.stages[' || stages.key || '].engine.model') model,
    json_extract(a.value, '$.promptTemplateId') prompt,
    json_extract(a.value, '$.promptTemplates."' || json_extract(a.value,'$.promptTemplateId') || '".id') template,
    json_type(a.value, '$.test') tested, a.key position
    FROM runs r, json_each(r.json, '$.attempts') stages, json_each(stages.value) a WHERE r.id = ?`)
  const feedback = store.db.prepare('SELECT value, COUNT(*) total FROM project_experience_feedback WHERE run_id = ? GROUP BY value')
  for (const row of samples) {
    if (typeof row.goal === 'string' && row.goal.trim()) {
      report.goals++
      const guess = taskFocus({ title: '', brief: '', goal: row.goal }).type
      const baseline = legacyType(row.goal.trim())
      if (baseline) replay.oldInferred++
      if (baseline !== guess) {
        replay.changed++
        report.strategy.comparisons.push({ id: String(row.id), title: String(row.title), oldType: baseline, newType: guess,
          expected: typeof row.type === 'string' && taskTypeDefinition(row.type) ? row.type : undefined })
      }
      if (guess) report.inferred++
      if (typeof row.type === 'string' && taskTypeDefinition(row.type)) {
        report.labeled++
        if (baseline === row.type) replay.oldMatched++
        if (baseline !== row.type && guess === row.type) replay.gained++
        if (baseline === row.type && guess !== row.type) replay.lost++
        if (guess) report.predicted++
        if (guess === row.type) report.matched++
      }
    }
    if (row.followup) report.followups++
    const reviews = JSON.parse(String(row.reviews ?? '[]')) as ReviewItem[]
    const delivered = new Set<string>()
    const versions = new Set<2 | 3>()
    const engines = new Set<string>()
    const prompts = new Set<string>()
    const modes = new Set<string>()
    const types = new Set<string>()
    let retries = 0
    for (const vote of feedback.iterate(row.id)) {
      if (vote.value === 'helpful' || vote.value === 'inapplicable') outcomes[vote.value] += Number(vote.total)
    }
    for (const { review } of reviews) {
      if (review?.cause) outcomes.causes[review.cause] = (outcomes.causes[review.cause] ?? 0) + 1
      report.reviews++
      if (review && review.status !== 'pending') report.reviewed++
      if (review?.status === 'passed') report.passed++
      if (!row.followup && review?.first && review.cause !== 'addition') {
        report.firstReviewed++
        if (review.first === 'passed') report.firstPassed++
      }
    }
    for (const attempt of attempts.iterate(row.id)) {
      if (typeof attempt.ms === 'number' && typeof attempt.chars === 'number') {
        report.measured++
        report.preparationMs += attempt.ms
        report.promptChars += attempt.chars
      }
      if (attempt.submitted || attempt.prompt || attempt.strategy) {
        engines.add(attempt.engine ? [attempt.engine, attempt.provider, attempt.model].filter(Boolean).join(' · ') : '')
        prompts.add(attempt.prompt && attempt.template ? attempt.prompt + ' · ' + attempt.template : '')
        modes.add(String(attempt.mode ?? ''))
        types.add(String(row.type || attempt.effective_type || ''))
      }
      if (attempt.strategy === 2 || attempt.strategy === 3) versions.add(attempt.strategy)
      if (attempt.position) {
        report.retries++
        retries++
      }
      if (attempt.tested === 'object') {
        report.tests++
        if (attempt.code === 0) report.passedTests++
      }
      if (!attempt.reads || !attempt.submitted) continue
      report.tracked++
      const materialAccess: Attempt['materialAccess'] = JSON.parse(String(attempt.reads))
      const submitted: NonNullable<Attempt['promptContext']>['submitted'] = JSON.parse(String(attempt.submitted))
      if (materialAccess && attempt.ranking && submitted.mode === 'fresh') {
        const { baseline, adaptive } = JSON.parse(String(attempt.ranking)) as import('../../shared/task-quality.ts').RankingSnapshot
        const allowed = new Set(submitted.items.filter(item => item.id.startsWith('resource:') &&
          ['included', 'excerpt', 'reference', 'on-demand'].includes(item.status)).map(item => item.id))
        const opened = new Set(materialAccess.filter(read => read.body > 0 && allowed.has(read.id)).map(read => read.id))
        if (opened.size && [...baseline, ...adaptive].every(id => allowed.has(id))) {
          const paired = report.strategy.paired
          paired.attempts++
          paired.reads += opened.size
          if (baseline.some((id, index) => adaptive[index] !== id)) paired.changed++
          for (const id of opened) {
            const before = baseline.includes(id)
            const after = adaptive.includes(id)
            if (before) paired.baseline++
            if (after) paired.adaptive++
            if (!before && after) paired.gained++
            if (before && !after) paired.lost++
          }
        }
      }
      for (const item of submitted.items) {
        if (!item.id.startsWith('resource:') || ['excluded', 'removed', 'omitted'].includes(item.status)) continue
        if (['included', 'excerpt'].includes(item.status) ||
          materialAccess?.some(read => read.id === item.id && read.body)) delivered.add(item.id.slice(9))
        if (['included', 'excerpt', 'inherited'].includes(item.status) ||
          materialAccess?.some(read => read.id === item.id && (read.body || read.reference))) observed.add(item.id.slice(9))
      }
      if (typeof row.goal === 'string' && row.goal.trim() && materialAccess) compareNames(replay, row.goal, submitted, materialAccess)
      if (submitted.items.some((item: { conflict?: boolean }) => item.conflict)) report.conflicts++
      for (const { item, reads, hasBody } of accessReport({ materialAccess, promptContext: { submitted } })) {
        if (item.critical) {
          report.critical++
          if (hasBody) report.read++
          if (item.status === 'included') report.sent++
        }
        for (const read of reads) {
          report.failed += read.failed
          if (read.pages.length) report.repeatedPages += read.body - read.pages.length
        }
      }
    }
    if (!row.followup) {
      const only = (values: Set<string>) => values.size === 1 ? [...values][0] || undefined : undefined
      const mode = only(modes)
      metrics.add({ root: String(row.root_id), created: String(row.created_at), retries, reviews,
        engine: only(engines), prompt: only(prompts), type: only(types) || (typeof row.type === 'string' ? row.type || undefined : undefined),
        mode: mode === 'baseline' || mode === 'adaptive' ? mode : undefined })
    }
    const version = versions.size === 1 ? [...versions][0] : undefined
    const cohort = version && !row.followup ? outcomes.versions[version] : undefined
    if (cohort) {
      cohort.tasks++
      cohort.retries += retries
    }
    for (const item of reviews) {
      if (item.resourceId) {
        outcomes.linked++
        if (delivered.has(item.resourceId)) outcomes.delivered++
        if (item.review?.evidence) outcomes.evidence++
      }
      if (cohort && item.review?.first && item.review.cause !== 'addition') {
        cohort.first++
        if (item.review.first === 'passed') cohort.passed++
      }
    }
  }
  metrics.finish()
  report.observed = [...observed]
  return report
}
