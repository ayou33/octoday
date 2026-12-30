import { projectStrategy, strategyMetrics } from './strategy.ts'
import { learningReport } from './learning.ts'
import { taskTypeDefinition } from '../../shared/context.ts'
import { legacyNameScore, legacyType, rankSources, taskFocus } from './task-focus.ts'
import type { Store } from '../storage/index.ts'
import { archivedRunParentSql } from '../storage/run-archive.ts'
import { accessReport } from '../../shared/task-quality.ts'
import { isControlKnowledgeMessage, normalizeKnowledgeText, ruleRelation, ruleSignature } from '../../shared/knowledge.ts'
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
    goals: 0, inferred: 0, preparationMs: 0, promptChars: 0, measured: 0,
    reuse: { repeatedSupplement: { numerator: 0, denominator: 0, unknown: 0, excludedExternal: 0, totalChains: 0,
      excludedControl: 0, reliableEvidence: 0, similarCandidates: 0, basis: 'revision_history_as_of_task_start',
      categories: { known_omission: 0, executor_not_followed: 0, wrong_scope: 0, expired: 0, similar_candidate: 0,
        new_requirement: 0, history_unknown: 0 },
      source: 'user_supplements_repeated_against_applicable_active_knowledge_at_task_start' },
    goalOnlyCompletion: { numerator: 0, denominator: 0, unknown: 0, source: 'first_review_without_supplement_or_targeted_followup' },
    basisReuse: { numerator: 0, denominator: 0, unknown: 0, source: 'linked_review_items_delivered_and_first_passed' },
    deliveredNotPassed: { numerator: 0, denominator: 0, unknown: 0, source: 'delivered_linked_items_first_failed_not_addition' },
    correctedRetest: { numerator: 0, denominator: 0, unknown: 0, source: 'learning_outcomes_failed_items_corrected_after_followup' },
    preparation: { attempts: 0, measured: 0, unknown: 0 }, maintenance: { measured: false, reason: 'not_collected' },
    unknowns: ['user_maintenance_time_not_collected', 'real_user_feedback_sample_not_collected'] } }
  const samples = store.db.prepare(`SELECT s.id, s.root_id, s.iteration_id, s.created_at, json_extract(s.json,'$.title') title, json_extract(r.json, '$.reviewItems') reviews,
    json_extract(r.json, '$.continuation.reviewItemId') followup, json_extract(r.json, '$.taskType') type,
    json_extract(r.json, '$.collaboration') collaboration,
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
  const sampleIds = samples.map(row => String(row.id))
  const sampleRoots = new Set(samples.map(row => String(row.root_id)))
  const collabRoots = new Set(samples.filter(row => row.collaboration).map(row => String(row.root_id)))
  const followupRoots = new Set(samples.filter(row => row.followup).map(row => String(row.root_id)))
  // Actual first execution is the root chain's first stage first attempt, not task creation or a later retry/continuation.
  type RootExecution = { startedAt?: string; delivered: Set<string>; acceptanceFailed: boolean }
  const roots = new Map<string, RootExecution>()
  const rootIteration = new Map<string, string>()
  if (sampleRoots.size) {
    const rootIds = [...sampleRoots]
    const placeholders = rootIds.map(() => '?').join(',')
    const rootRows = store.db.prepare(`SELECT id,
      json_extract(json, '$.attempts[0][0].startedAt') started_at,
      json_extract(json, '$.attempts[0][0].projectExperiences') experiences,
      json_extract(json, '$.attempts[0][0].acceptance.status') acceptance,
      json_extract(json, '$.iteration.id') iteration_id
      FROM runs WHERE id IN (${placeholders})`).all(...rootIds) as {
      id: string; started_at: string | null; experiences: string | null; acceptance: string | null; iteration_id: string | null
    }[]
    for (const row of rootRows) {
      const root = String(row.id)
      const delivered = new Set<string>()
      if (row.experiences) {
        let list: { id?: string; revision?: number }[] = []
        try { list = JSON.parse(String(row.experiences)) as { id?: string; revision?: number }[] } catch { list = [] }
        if (Array.isArray(list)) for (const item of list) {
          if (!item?.id) continue
          delivered.add(item.revision === undefined || item.revision === null ? String(item.id) : `${item.id}:${item.revision}`)
        }
      }
      const started = typeof row.started_at === 'string' && row.started_at.trim() && Number.isFinite(Date.parse(row.started_at))
        ? row.started_at : undefined
      roots.set(root, { ...(started ? { startedAt: started } : {}), delivered, acceptanceFailed: row.acceptance === 'failed' })
      if (row.iteration_id) rootIteration.set(root, String(row.iteration_id))
    }
  }
  for (const row of samples) {
    const root = String(row.root_id)
    if (!rootIteration.has(root) && row.iteration_id) rootIteration.set(root, String(row.iteration_id))
  }
  const explicitFailureRoots = new Set<string>()
  for (const row of samples) {
    const root = String(row.root_id)
    const reviews = JSON.parse(String(row.reviews ?? '[]')) as ReviewItem[]
    if (Array.isArray(reviews) && reviews.some(item =>
      item.review && (item.review.first === 'failed' || item.review.status === 'failed') && item.review.cause !== 'addition')) {
      explicitFailureRoots.add(root)
    }
  }
  for (const [root, execution] of roots) if (execution.acceptanceFailed) explicitFailureRoots.add(root)
  const supplementsByRoot = new Map<string, string[]>()
  let excludedControl = 0
  if (sampleIds.length) {
    const placeholders = sampleIds.map(() => '?').join(',')
    const supplementRows = store.db.prepare(`SELECT s.root_id, s.project_id, json_extract(e.json, '$.data.text') text
      FROM run_events e JOIN run_summaries s ON s.id = e.run_id
      WHERE e.run_id IN (${placeholders})
        AND json_extract(e.json, '$.kind') = 'turn' AND json_extract(e.json, '$.name') = 'supplement'`)
      .all(...sampleIds) as { root_id: string; project_id: string; text: string | null }[]
    for (const row of supplementRows) {
      const root = String(row.root_id)
      if (!sampleRoots.has(root) || collabRoots.has(root)) continue
      const text = String(row.text ?? '').trim()
      if (!text) continue
      if (isControlKnowledgeMessage(text)) { excludedControl++; continue }
      const list = supplementsByRoot.get(root) ?? []
      list.push(text)
      supplementsByRoot.set(root, list)
    }
  }
  type KnowledgeState = { id: string; revision: number; text: string; status: string; iterationId?: string; changedAt: string }
  type KnowledgeTimeline = { rows: KnowledgeState[]; legacy?: KnowledgeState; incompleteBefore?: string }
  const timelines = new Map<string, KnowledgeTimeline>()
  for (const row of store.db.prepare(`SELECT experience_id, revision, iteration_id, text, status, changed_at
    FROM project_experience_revisions WHERE project_id = ? ORDER BY experience_id, changed_at, revision`).all(projectId) as {
    experience_id: string; revision: number; iteration_id: string | null; text: string; status: string; changed_at: string
  }[]) {
    const id = String(row.experience_id)
    const timeline = timelines.get(id) ?? { rows: [] }
    timeline.rows.push({ id, revision: Number(row.revision), text: String(row.text), status: String(row.status),
      ...(row.iteration_id ? { iterationId: String(row.iteration_id) } : {}), changedAt: String(row.changed_at) })
    timelines.set(id, timeline)
  }
  function compareTimes(left: string, right: string) {
    const a = Date.parse(left), b = Date.parse(right)
    return Number.isFinite(a) && Number.isFinite(b) ? a - b : left.localeCompare(right)
  }
  function atOrBefore(left: string, right: string) {
    const a = Date.parse(left), b = Date.parse(right)
    return Number.isFinite(a) && Number.isFinite(b) ? a <= b : left <= right
  }
  for (const timeline of timelines.values()) {
    timeline.rows.sort((left, right) => compareTimes(left.changedAt, right.changedAt) || left.revision - right.revision)
    if (timeline.rows[0] && timeline.rows[0].revision > 1) timeline.incompleteBefore = timeline.rows[0].changedAt
  }
  for (const row of store.db.prepare(`SELECT id, iteration_id, updated_at, json_extract(json, '$.revision') revision,
    json_extract(json, '$.text') text, json_extract(json, '$.status') status
    FROM project_experiences WHERE project_id = ?`).all(projectId) as {
    id: string; iteration_id: string | null; updated_at: string; revision: number | null; text: string | null; status: string | null
  }[]) {
    const id = String(row.id)
    if (timelines.has(id)) continue
    timelines.set(id, { rows: [], legacy: { id, revision: Number(row.revision ?? 1), text: String(row.text ?? ''),
      status: String(row.status ?? ''), ...(row.iteration_id ? { iterationId: String(row.iteration_id) } : {}),
      changedAt: String(row.updated_at) } })
  }
  function statesAt(time: string) {
    const states: KnowledgeState[] = []
    let historyUnknown = false
    for (const timeline of timelines.values()) {
      if (timeline.rows.length) {
        let chosen: KnowledgeState | undefined
        for (const row of timeline.rows) {
          if (atOrBefore(row.changedAt, time)) chosen = row
          else break
        }
        if (chosen) states.push(chosen)
        else if (timeline.incompleteBefore && compareTimes(time, timeline.incompleteBefore) < 0) historyUnknown = true
      } else if (timeline.legacy) {
        if (atOrBefore(timeline.legacy.changedAt, time)) states.push(timeline.legacy)
        else historyUnknown = true
      }
    }
    return { states, historyUnknown }
  }
  function reliableKnowledgeMatch(left: string, right: string) {
    const a = normalizeKnowledgeText(left)
    const b = normalizeKnowledgeText(right)
    if (!a || !b) return false
    if (a === b) return true
    const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
    return shorter.length >= 8 && longer.includes(shorter) && shorter.length / longer.length >= 0.8
  }
  const categories: import('../../shared/task-quality.ts').RepeatedSupplementCategory[] = [
    'known_omission', 'executor_not_followed', 'wrong_scope', 'expired', 'similar_candidate', 'new_requirement', 'history_unknown',
  ]
  const repeatedCategories = Object.fromEntries(categories.map(key => [key, 0])) as Record<typeof categories[number], number>
  const eligibleRoots = [...sampleRoots].filter(root => !collabRoots.has(root))
  let repeatedRoots = 0, unknownHistoryRoots = 0, unknownStartRoots = 0, revisionUnknownRoots = 0, similarCandidates = 0, reliableEvidence = 0
  for (const root of eligibleRoots) {
    const texts = supplementsByRoot.get(root) ?? []
    if (!texts.length) continue
    const execution = roots.get(root)
    if (!execution?.startedAt) { unknownStartRoots++; unknownHistoryRoots++; repeatedCategories.history_unknown++; continue }
    const { states, historyUnknown } = statesAt(execution.startedAt)
    if (historyUnknown) { revisionUnknownRoots++; unknownHistoryRoots++; repeatedCategories.history_unknown++; continue }
    const iterationId = rootIteration.get(root)
    const activeApplicable = states.filter(item => item.status === 'active' && (!item.iterationId || item.iterationId === iterationId))
    const activeOtherScope = states.filter(item => item.status === 'active' && item.iterationId && item.iterationId !== iterationId)
    const inactive = states.filter(item => item.status !== 'active')
    const delivered = execution.delivered
    const explicitFailure = explicitFailureRoots.has(root)
    let repeated = false
    let category: typeof categories[number] = 'new_requirement'
    let candidateSeen = false
    for (const text of texts) {
      const reliableActive = activeApplicable.find(item => reliableKnowledgeMatch(item.text, text))
      if (reliableActive) {
        reliableEvidence++
        repeated = true
        const wasDelivered = delivered.has(`${reliableActive.id}:${reliableActive.revision}`) || delivered.has(reliableActive.id)
        // Delivery alone does not show the executor understood or failed; require explicit acceptance failure evidence.
        category = wasDelivered && explicitFailure ? 'executor_not_followed' : 'known_omission'
        break
      }
      if (activeOtherScope.some(item => reliableKnowledgeMatch(item.text, text))) {
        reliableEvidence++
        if (category === 'new_requirement' || category === 'similar_candidate') category = 'wrong_scope'
        continue
      }
      if (inactive.some(item => reliableKnowledgeMatch(item.text, text))) {
        reliableEvidence++
        if (category === 'new_requirement' || category === 'similar_candidate') category = 'expired'
        continue
      }
      if (states.some(item => ruleRelation(ruleSignature(item.text), ruleSignature(text)) !== undefined)) {
        similarCandidates++
        candidateSeen = true
        if (category === 'new_requirement') category = 'similar_candidate'
      }
    }
    if (repeated) repeatedRoots++
    if (category === 'new_requirement' && candidateSeen) category = 'similar_candidate'
    repeatedCategories[category]++
  }
  const evaluatedRoots = eligibleRoots.length - unknownHistoryRoots
  report.reuse.repeatedSupplement = {
    numerator: repeatedRoots, denominator: evaluatedRoots,
    ...(evaluatedRoots ? { ratio: repeatedRoots / evaluatedRoots } : {}),
    unknown: unknownHistoryRoots, excludedExternal: collabRoots.size, totalChains: sampleRoots.size,
    excludedControl, categories: repeatedCategories, similarCandidates, reliableEvidence,
    basis: 'revision_history_as_of_task_start',
    source: 'user_supplements_repeated_against_applicable_active_knowledge_at_task_start',
  }
  if (revisionUnknownRoots) report.reuse.unknowns.push('historical_experience_state_before_revision_history')
  if (unknownStartRoots) report.reuse.unknowns.push('task_execution_start_not_recorded')
  let goalOnlyDenominator = 0, goalOnlyPassed = 0, goalOnlyUnknown = 0
  const seenGoalRoots = new Set<string>()
  for (const row of samples) {
    const root = String(row.root_id)
    if (row.followup || seenGoalRoots.has(root) || collabRoots.has(root) || followupRoots.has(root) || supplementsByRoot.has(root)) continue
    seenGoalRoots.add(root)
    const allReviews = JSON.parse(String(row.reviews ?? '[]')) as ReviewItem[]
    if (allReviews.length && allReviews.every(item => item.review?.cause === 'addition')) continue
    const reviews = allReviews.filter(item => item.review?.first && item.review.cause !== 'addition')
    if (!reviews.length) { goalOnlyUnknown++; continue }
    goalOnlyDenominator++
    if (reviews.every(item => item.review?.first === 'passed')) goalOnlyPassed++
  }
  report.reuse.goalOnlyCompletion = {
    numerator: goalOnlyPassed, denominator: goalOnlyDenominator,
    ...(goalOnlyDenominator ? { ratio: goalOnlyPassed / goalOnlyDenominator } : {}),
    unknown: goalOnlyUnknown, source: 'first_review_without_supplement_or_targeted_followup',
  }
  let linkedConcluded = 0, deliveredPassed = 0, deliveredTotal = 0, deliveredFailed = 0, linkedUnknown = 0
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
    for (const item of reviews) {
      if (!item.resourceId) continue
      const first = item.review?.first
      if (!first) { linkedUnknown++; continue }
      if (item.review?.cause === 'addition') continue
      linkedConcluded++
      if (delivered.has(item.resourceId)) {
        deliveredTotal++
        if (first === 'passed') deliveredPassed++
        else if (first === 'failed') deliveredFailed++
      }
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
  report.reuse.basisReuse = { numerator: deliveredPassed, denominator: linkedConcluded,
    ...(linkedConcluded ? { ratio: deliveredPassed / linkedConcluded } : {}), unknown: linkedUnknown,
    source: 'linked_review_items_delivered_and_first_passed' }
  report.reuse.deliveredNotPassed = { numerator: deliveredFailed, denominator: deliveredTotal,
    ...(deliveredTotal ? { ratio: deliveredFailed / deliveredTotal } : {}), unknown: 0,
    source: 'delivered_linked_items_first_failed_not_addition' }
  let failedOutcomes = 0, correctedOutcomes = 0
  for (const row of Object.values(learning.outcomes)) { failedOutcomes += row?.failed ?? 0; correctedOutcomes += row?.corrected ?? 0 }
  report.reuse.correctedRetest = { numerator: correctedOutcomes, denominator: failedOutcomes,
    ...(failedOutcomes ? { ratio: correctedOutcomes / failedOutcomes } : {}), unknown: 0,
    source: 'learning_outcomes_failed_items_corrected_after_followup' }
  report.reuse.preparation = { attempts: report.tracked, measured: report.measured, unknown: Math.max(0, report.tracked - report.measured),
    ...(report.measured ? { meanMs: report.preparationMs / report.measured, meanChars: report.promptChars / report.measured } : {}) }
  return report
}
