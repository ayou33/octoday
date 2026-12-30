import { createHash } from 'node:crypto'
import type { Store } from './storage/index.ts'
import { archivedRunParentSql } from './storage/run-archive.ts'
import { HttpError } from './errors.ts'
import {
  isControlKnowledgeMessage, normalizeKnowledgeText, reliableKnowledgeMatch, ruleRelation, ruleSignature,
} from '../shared/knowledge.ts'
import type {
  KnowledgeSuggestion, KnowledgeSuggestionActionResult, KnowledgeSuggestionActionInput, KnowledgeSuggestionClassification,
  KnowledgeSuggestionEvidence, KnowledgeSuggestionExisting, KnowledgeSuggestionScopeTransition,
} from '../shared/knowledge-suggestions.ts'
import {
  knowledgeScopeConfirmationRequired, knowledgeUpdateCompatibility, suggestedIterationTarget,
} from '../shared/knowledge-suggestions.ts'
import { containsSensitiveText, entryRef, listProjectExperiences, saveKnowledgeSuggestion, updateExperience } from './project-experiences.ts'
import type { ExperienceEntryRef, ExperienceSource, ProjectExperience } from '../shared/project-experiences.ts'
import { conversationTurns } from './run/conversation-branches.ts'
import type { Run } from '../shared/contracts.ts'

type Obs = KnowledgeSuggestionEvidence & {
  goal: string
  at: string
  order: number
}

type Cluster = {
  relation: 'similar' | 'conflict'
  members: Obs[]
  rootIds: Set<string>
  applicability: 'project' | 'iteration'
  iterationId?: string
  scopeTransition: KnowledgeSuggestionScopeTransition
}

type ExistingMatch = {
  item: ProjectExperience
  relation: 'similar' | 'conflict'
  exact: boolean
  retired?: true
  unavailableReason?: KnowledgeSuggestionExisting['unavailableReason']
}

function normalizeText(value: string) {
  return normalizeKnowledgeText(value)
}

function relationOf(left: string, right: string): 'similar' | 'conflict' | undefined {
  const a = normalizeText(left)
  const b = normalizeText(right)
  if (!a || !b) return
  if (a === b) return 'similar'
  return ruleRelation(ruleSignature(left), ruleSignature(right))
}

const stopGoals = new Set(['任务', '测试', '修复', '判断', '继续', '实现', '检查', '核对', '问题', '需求', '功能', '调整',
  '修改', '新增', '目标', '处理', '支持', '确认', '页面', '查看', '完成', '补', '完成测试', '字段', '数据', '系统'])

function goalTerms(text: string) {
  const terms = new Set<string>()
  for (const token of text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z][a-z0-9_]{2,}/gu) ?? []) {
    if (/^[a-z]/.test(token)) { terms.add(token); continue }
    if (token.length <= 2) { if (!stopGoals.has(token)) terms.add(token); continue }
    for (let index = 0; index < token.length - 1; index++) {
      const pair = token.slice(index, index + 2)
      if (!stopGoals.has(pair)) terms.add(pair)
    }
  }
  return terms
}

function similarGoal(left: string, right: string) {
  const a = normalizeText(left)
  const b = normalizeText(right)
  if (!a || !b) return false
  if (a.includes(b) || b.includes(a)) return true
  const A = goalTerms(left)
  const B = goalTerms(right)
  let common = 0
  for (const term of A) if (B.has(term)) common++
  return common >= 2
}

function triggerFor(evidence: KnowledgeSuggestionEvidence[]) {
  const terms = new Map<string, { roots: Set<string>; at: number }>()
  for (const item of evidence) {
    const title = (item.title || '').normalize('NFKC').toLowerCase()
    for (const term of goalTerms(item.title || '')) {
      const entry = terms.get(term) ?? { roots: new Set<string>(), at: title.indexOf(term) }
      entry.roots.add(item.rootId)
      entry.at = Math.min(entry.at, title.indexOf(term))
      terms.set(term, entry)
    }
  }
  // Prefer the earliest non-overlapping terms so Chinese bigrams do not all come from one phrase,
  // and break ties by code unit so triggers do not depend on the runtime locale.
  const ranked = [...terms.entries()].filter(([, entry]) => entry.roots.size >= 2)
    .sort(([leftTerm, left], [rightTerm, right]) => right.roots.size - left.roots.size || left.at - right.at
      || (leftTerm < rightTerm ? -1 : leftTerm > rightTerm ? 1 : 0))
  const chosen: { term: string; at: number }[] = []
  for (const [term, entry] of ranked) {
    if (chosen.some(item => entry.at <= item.at + item.term.length - 1 && item.at <= entry.at + term.length - 1)) continue
    chosen.push({ term, at: entry.at })
    if (chosen.length >= 3) break
  }
  return chosen.length ? chosen.map(item => item.term).join(',') : undefined
}

function isIterationScopedText(text: string) {
  return /本迭代|本期|这一期|当前迭代|本次迭代/.test(text)
}

function classifyContent(text: string, iterationScoped: boolean): {
  classification: KnowledgeSuggestionClassification
  contentType: KnowledgeSuggestion['contentType']
  knowledge: KnowledgeSuggestion['knowledge']
} {
  if (/新增需求|新增功能|增加.{0,12}功能/.test(text)) return { classification: 'new_requirement', contentType: 'new_requirement', knowledge: 'practice' }
  if (/仅本次|只需这次|这次|暂时|先不|一次性/.test(text) && !/每(?:次|日|周|月)|以后|必须|禁止/.test(text)) {
    return { classification: 'one_time', contentType: 'one_time', knowledge: 'practice' }
  }
  if (/\d+\s*(?:天|日|小时|分钟|秒|元|%|个|次|ms|kb|mb)|金额|价格|上限|比例|版本号|接口返回/i.test(text)) {
    return { classification: 'business_fact', contentType: 'fact', knowledge: 'fact' }
  }
  if (/历史|当时决定|之前决定|已经决定/.test(text)) return { classification: 'historical_decision', contentType: 'decision', knowledge: 'practice' }
  if (iterationScoped) return { classification: 'iteration_change', contentType: 'rule', knowledge: 'preference' }
  if (/以后|每次|必须|禁止|不得|不要|一律|统一|始终|优先/.test(text)) {
    return { classification: 'project_rule', contentType: 'rule', knowledge: 'preference' }
  }
  return { classification: 'reusable_practice', contentType: 'practice', knowledge: 'practice' }
}

function scopeInfo(existing: ProjectExperience): 'project' | 'iteration' | 'global' {
  return existing.iterationId ? 'iteration' : existing.projectId ? 'project' : 'global'
}

function checkDecision(store: Store, fingerprint: string, runId?: string) {
  if (store.db.prepare('SELECT 1 FROM knowledge_suggestion_decisions WHERE fingerprint = ?').get(fingerprint)) return true
  if (store.db.prepare('SELECT 1 FROM knowledge_suggestion_decisions WHERE fingerprint = ?').get('once:global:' + fingerprint)) return true
  if (runId && store.db.prepare('SELECT 1 FROM knowledge_suggestion_decisions WHERE fingerprint = ?').get('once:' + runId + ':' + fingerprint)) return true
  return false
}

function recordDecision(store: Store, projectId: string, fingerprint: string, status: 'ignored' | 'once' | 'handled', runId?: string) {
  const key = status === 'once' ? `once:${runId ?? 'global'}:${fingerprint}` : fingerprint
  store.db.prepare(`INSERT INTO knowledge_suggestion_decisions (fingerprint, project_id, status, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(fingerprint) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`)
    .run(key, projectId, status, new Date().toISOString())
}

function suggestionId(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function sourcesFor(suggestion: KnowledgeSuggestion): ExperienceSource[] {
  return suggestion.evidence.slice(0, 12).map(item => ({
    runId: item.runId, rootId: item.rootId, title: item.title,
    text: item.source === 'supplement' || item.source === 'followup' ? item.text : suggestion.text,
    ...(item.iterationId ? { iterationId: item.iterationId } : {}),
    ...(item.taskType ? { taskType: item.taskType } : {}),
    ...(item.turnId ? { turnId: item.turnId } : {}),
    ...(item.turnSeq !== undefined ? { turn: item.turnSeq } : {}),
    ...(item.reviewItemId ? { reviewItemId: item.reviewItemId } : {}),
    ...(item.source === 'supplement' ? { field: 'supplement' as const, supplement: item.supplement ?? 0 } : { field: 'input' as const }),
  }))
}

function loadObservations(store: Store, projectId: string, iterations: Map<string, { id: string; name: string; archivedAt?: string }>) {
  const rows = store.db.prepare(`SELECT s.id, s.root_id, s.iteration_id, s.updated_at, s.status,
    json_extract(r.json, '$.goal') goal, json_extract(r.json, '$.title') title, json_extract(r.json, '$.taskType') task_type,
    json_extract(r.json, '$.collaboration') collaboration
    FROM run_summaries s JOIN runs r ON r.id = s.id
    WHERE s.project_id = ? AND s.archived = 0 AND NOT ${archivedRunParentSql('s')}
      AND s.status IN ('succeeded','failed','stopped','interrupted')
    ORDER BY s.updated_at DESC, s.id DESC LIMIT 100`).all(projectId) as {
    id: string; root_id: string; iteration_id: string | null; updated_at: string; status: string
    goal: string | null; title: string | null; task_type: string | null; collaboration: string | null
  }[]
  const runs = new Map<string, { run: Run; goal: string; title: string; iterationId?: string; iterationName?: string; at: string; order: number }>()
  rows.forEach((row, index) => {
    if (row.collaboration) return
    if (row.iteration_id) {
      const iteration = iterations.get(String(row.iteration_id))
      if (!iteration || iteration.archivedAt) return
    }
    const run = store.getRun(String(row.id))
    if (!run) return
    const iterationId = run.iteration?.id ?? (row.iteration_id ? String(row.iteration_id) : undefined)
    const iteration = iterationId ? iterations.get(iterationId) : undefined
    runs.set(String(row.id), { run, goal: String(row.goal ?? run.goal ?? ''), title: String(row.title ?? run.title ?? ''),
      ...(iterationId ? { iterationId } : {}), ...(iteration ? { iterationName: iteration.name } : {}),
      at: String(row.updated_at), order: index })
  })
  const runIds = [...runs.keys()]
  if (!runIds.length) return { rows, runs, observations: [] as Obs[] }
  const placeholders = runIds.map(() => '?').join(',')
  const events = store.db.prepare(`SELECT e.run_id, e.seq, json_extract(e.json, '$.name') name,
      json_extract(e.json, '$.data.text') text, json_extract(e.json, '$.data.turn') turn
    FROM run_events e WHERE e.run_id IN (${placeholders})
      AND json_extract(e.json, '$.kind') = 'turn'
      AND (json_extract(e.json, '$.name') = 'supplement'
        OR (json_extract(e.json, '$.name') = 'started' AND json_extract(e.json, '$.data.followup') IS NOT NULL))
    ORDER BY e.run_id, e.seq`).all(...runIds) as { run_id: string; seq: number; name: string; text: string | null; turn: number | null }[]
  const observations: Obs[] = []
  const indexByTurn = new Map<string, number>()
  for (const event of events) {
    const meta = runs.get(String(event.run_id))
    if (!meta) continue
    if (event.name === 'supplement') {
      const turnSeq = Number(event.turn ?? 0) || undefined
      const key = event.run_id + ':' + (turnSeq ?? 0)
      const rawIndex = indexByTurn.get(key) ?? 0
      indexByTurn.set(key, rawIndex + 1)
      const text = String(event.text ?? '').trim()
      if (!text || text.length > 600 || containsSensitiveText(text) || isControlKnowledgeMessage(text)) continue
      const rowMeta = rows.find(item => item.id === event.run_id)!
      observations.push({
        runId: meta.run.id, rootId: String(rowMeta.root_id), title: meta.title || meta.run.title,
        source: 'supplement', text,
        ...(meta.iterationId ? { iterationId: meta.iterationId } : {}),
        ...(meta.iterationName ? { iterationName: meta.iterationName } : {}),
        ...(meta.run.taskType ? { taskType: meta.run.taskType } : {}),
        ...(turnSeq ? { turnId: `${meta.run.id}-${turnSeq}`, turnSeq } : {}), supplement: rawIndex,
        goal: meta.goal, at: meta.at, order: Number(event.seq),
      })
      continue
    }
    const text = String(event.text ?? '').trim()
    if (!text || text.length > 600 || containsSensitiveText(text) || isControlKnowledgeMessage(text)) continue
    const rowMeta = rows.find(item => item.id === event.run_id)!
    observations.push({
      runId: meta.run.id, rootId: String(rowMeta.root_id), title: meta.title || meta.run.title,
      source: 'followup', text, turnId: `${meta.run.id}-${event.seq}`, turnSeq: Number(event.seq),
      ...(meta.iterationId ? { iterationId: meta.iterationId } : {}),
      ...(meta.iterationName ? { iterationName: meta.iterationName } : {}),
      ...(meta.run.taskType ? { taskType: meta.run.taskType } : {}),
      goal: meta.goal, at: meta.at, order: Number(event.seq),
    })
  }
  return { rows, runs, observations }
}

function clusterObservations(observations: Obs[]) {
  const partitioned = new Map<string, Cluster[]>()
  for (const obs of observations) {
    const scoped = isIterationScopedText(obs.text)
    const partKey = scoped ? 'iteration:' + (obs.iterationId ?? '') : 'project'
    const clusters = partitioned.get(partKey) ?? []
    let target: Cluster | undefined
    for (const cluster of clusters) {
      const relation = relationOf(obs.text, cluster.members[0].text)
      if (!relation) continue
      target = cluster
      if (relation === 'conflict') target.relation = 'conflict'
      break
    }
    if (!target) {
      target = { relation: 'similar', members: [], rootIds: new Set(), applicability: scoped ? 'iteration' : 'project',
        ...(scoped && obs.iterationId ? { iterationId: obs.iterationId } : {}),
        scopeTransition: scoped ? 'original_iteration' : 'project_wide' }
      clusters.push(target)
    }
    const sameRoot = target.members.some(item => item.rootId === obs.rootId && (item.source === 'supplement' || item.source === 'followup')
      && normalizeText(item.text) === normalizeText(obs.text))
    if (!sameRoot) target.members.push(obs)
    target.rootIds.add(obs.rootId)
    partitioned.set(partKey, clusters)
  }
  return [...partitioned.values()].flat()
}

type PreparedExisting = { item: ProjectExperience; normalized: string; signature: ReturnType<typeof ruleSignature> }

function prepareExisting(experiences: ProjectExperience[]): PreparedExisting[] {
  return experiences.map(item => ({ item, normalized: normalizeText(item.text), signature: ruleSignature(item.text) }))
}

function findExisting(store: Store, projectId: string, experiences: PreparedExisting[], iterations: Map<string, { id: string; name: string; archivedAt?: string }>,
  resources: Map<string, { id: string; factStatus?: string; iterationId?: string }>, text: string, applicability: 'project' | 'iteration',
  originIterationId: string | undefined, currentIterationId: string | undefined,
  evidenceIterationIds: string[]) {
  const matches: ExistingMatch[] = []
  const normalizedText = normalizeText(text)
  const textSignature = ruleSignature(text)
  for (const prepared of experiences) {
    const item = prepared.item
    if (item.mergedInto) continue
    const relation = normalizedText === prepared.normalized ? 'similar' : ruleRelation(textSignature, prepared.signature)
    if (!relation) continue
    const exact = normalizedText === prepared.normalized
    if (item.factResourceId) {
      const resource = resources.get(item.factResourceId)
      if (!resource || resource.factStatus === 'superseded' || resource.factStatus === 'invalid') {
        matches.push({ item, relation, exact, retired: true, unavailableReason: 'retired_fact' })
      }
      continue
    }
    if (item.iterationId) {
      const iteration = iterations.get(item.iterationId)
      if (!iteration || iteration.archivedAt) {
        matches.push({ item, relation, exact, retired: true,
          unavailableReason: iteration ? 'archived_iteration' : 'missing_iteration' })
        continue
      }
      const comparable = applicability === 'iteration'
        ? item.iterationId === originIterationId || item.iterationId === currentIterationId
        : item.iterationId === (currentIterationId ?? (evidenceIterationIds.length === 1 ? evidenceIterationIds[0] : undefined))
      if (!comparable) continue
    }
    matches.push({ item, relation, exact })
  }
  const active = matches.filter(match => !match.retired && (match.item.status === 'active' || match.item.status === 'pending'))
  if (active.some(match => match.exact)) return { suppress: true as const }
  if (active.length) {
    return { match: active.sort((left, right) => Number(right.relation === 'conflict') - Number(left.relation === 'conflict')
      || Number(right.item.status === 'active') - Number(left.item.status === 'active'))[0] }
  }
  const disabled = matches.filter(match => !match.retired && (match.item.status === 'disabled' || match.item.status === 'dismissed'))
  if (disabled.length) return { match: disabled[0] }
  if (matches.some(match => match.retired)) return { match: matches.find(match => match.retired)! }
  return { match: undefined }
}

type QueryRun = { run: Run; goal: string; title: string; rootId: string; turnId?: string; at: string; iterationId?: string; iterationName?: string }

function buildSuggestion(store: Store, projectId: string, cluster: Cluster, existingItems: PreparedExisting[],
  iterations: Map<string, { id: string; name: string; archivedAt?: string }>,
  resources: Map<string, { id: string; factStatus?: string; iterationId?: string }>, queryRun?: QueryRun,
  context?: { iterationId?: string; iterationName?: string }): KnowledgeSuggestion | undefined {
  const members = [...cluster.members]
  const directRoots = new Set(members.map(item => item.rootId))
  let kind: KnowledgeSuggestion['kind'] = 'repeated_requirement'
  let crossIteration = false
  const currentIterationId = queryRun?.iterationId ?? context?.iterationId
  if (queryRun) {
    const currentRoot = queryRun.rootId
    if (cluster.applicability === 'iteration' && cluster.iterationId && currentIterationId && cluster.iterationId !== currentIterationId) {
      const matching = members.some(item => reliableKnowledgeMatch(item.text, queryRun.goal) || similarGoal(item.goal, queryRun.goal))
      if (!matching) return
      crossIteration = true
      kind = 'cross_iteration'
    } else if (!directRoots.has(currentRoot)) {
      const matching = members.some(item => reliableKnowledgeMatch(item.text, queryRun.goal) || similarGoal(item.goal, queryRun.goal))
      if (!matching) return
      members.push({ runId: queryRun.run.id, rootId: currentRoot, title: queryRun.title || queryRun.run.title,
        source: 'goal', text: queryRun.goal.slice(0, 240),
        ...(queryRun.iterationId ? { iterationId: queryRun.iterationId } : {}),
        ...(queryRun.iterationName ? { iterationName: queryRun.iterationName } : {}),
        ...(queryRun.run.taskType ? { taskType: queryRun.run.taskType } : {}),
        ...(queryRun.turnId ? { turnId: queryRun.turnId, turnSeq: conversationTurns(store, queryRun.run)[0]?.seq } : {}),
        goal: queryRun.goal, at: queryRun.at, order: Number.MAX_SAFE_INTEGER })
      directRoots.add(currentRoot)
      kind = 'related_previous'
    }
  }
  if (!crossIteration) {
    if (cluster.relation === 'similar' && directRoots.size < 2) return
    if (cluster.relation === 'conflict' && new Set(members.map(item => item.rootId)).size < 2) return
  }
  const textPool = kind === 'related_previous' || crossIteration
    ? members.filter(item => item.source === 'supplement' || item.source === 'followup')
    : members
  const latest = [...textPool].sort((left, right) => right.at.localeCompare(left.at) || right.order - left.order)[0]
  const text = latest?.text.trim()
  if (!text || text.length > 600 || containsSensitiveText(text)) return
  const iterationScoped = cluster.applicability === 'iteration'
  const decomposed = classifyContent(text, iterationScoped)
  const classification = decomposed.classification
  const contentType = decomposed.contentType
  const knowledge = decomposed.knowledge
  const applicability = cluster.applicability
  const evidenceByRoot = new Map<string, Obs>()
  for (const item of [...members].sort((left, right) => right.at.localeCompare(left.at) || right.order - left.order)) {
    if (!evidenceByRoot.has(item.rootId)) evidenceByRoot.set(item.rootId, item)
  }
  const evidence = [...evidenceByRoot.values()].slice(0, 12)
    .map(({ goal: _goal, at: _at, order: _order, ...item }) => item)
  const evidenceIterationIds = [...new Set(evidence.map(item => item.iterationId).filter((value): value is string => !!value))]
  const originIterationId = applicability === 'iteration' ? (cluster.iterationId ?? evidenceIterationIds[0]) : undefined
  const originIteration = originIterationId ? iterations.get(originIterationId) : undefined
  const currentIteration = currentIterationId
    ? iterations.get(currentIterationId) ?? (context?.iterationName ? { id: currentIterationId, name: context.iterationName } : undefined)
    : undefined
  const targetIterationId = applicability === 'iteration' ? originIterationId : undefined
  const existingMatch = findExisting(store, projectId, existingItems, iterations, resources, text, applicability,
    originIterationId, currentIterationId, evidenceIterationIds)
  if ('suppress' in existingMatch) return
  const existing = existingMatch.match
  let suggestionKind: KnowledgeSuggestion['kind'] = crossIteration ? 'cross_iteration' : cluster.relation === 'conflict' ? 'conflict' : kind
  let lifecycle: KnowledgeSuggestion['lifecycle'] = crossIteration ? 'scope_migration' : cluster.relation === 'conflict' ? 'conflict' : 'first_seen'
  let existingOut: KnowledgeSuggestionExisting | undefined
  if (existing) {
    const iterationName = existing.item.iterationId ? iterations.get(existing.item.iterationId)?.name : undefined
    existingOut = {
      id: existing.item.id, text: existing.item.text, status: existing.item.status, scope: scopeInfo(existing.item),
      knowledge: existing.item.knowledge ?? 'practice',
      ...(existing.item.iterationId ? { iterationId: existing.item.iterationId } : {}), ...(iterationName ? { iterationName } : {}),
      revision: existing.item.revision, relation: existing.relation,
      ...(existing.retired ? { retired: true as const } : {}), ...(existing.unavailableReason ? { unavailableReason: existing.unavailableReason } : {}),
    }
    if (existing.retired) { suggestionKind = 'retired_existing'; lifecycle = 'retired' }
    else if (existing.item.status === 'disabled' || existing.item.status === 'dismissed') { suggestionKind = 'disabled_existing'; lifecycle = 'disabled' }
    else if (existing.relation === 'conflict') { suggestionKind = 'conflict'; lifecycle = 'conflict' }
    else { suggestionKind = 'existing_knowledge'; lifecycle = 'content_changed' }
  }
  const rootIds = [...new Set(evidence.map(item => item.rootId))].sort()
  const trigger = triggerFor(evidence)
  const currentIterationIdResolved = currentIterationId ?? evidenceIterationIds[0]
  const scopeTransition: KnowledgeSuggestionScopeTransition = applicability === 'project'
    ? 'project_wide'
    : crossIteration ? 'cross_iteration' : (queryRun || context?.iterationId) ? 'same_iteration' : 'original_iteration'
  const requiresScopeConfirmation = applicability === 'iteration' && (crossIteration || (!!currentIterationId && currentIterationId !== originIterationId))
  const fingerprint = suggestionId({
    projectId, kind: suggestionKind, classification, text: normalizeText(text), applicability,
    originIterationId: originIterationId ?? '', targetIterationId: targetIterationId ?? '',
    currentIterationId: currentIterationId ?? '', scopeTransition, rootIds,
    existing: existingOut ? [existingOut.id, existingOut.status, existingOut.relation, existingOut.retired ?? false, existingOut.unavailableReason ?? ''] : [],
    trigger: trigger ?? '',
  })
  if (checkDecision(store, fingerprint, queryRun?.run.id)) return
  return {
    id: fingerprint, fingerprint, projectId,
    ...(applicability === 'project' && currentIterationIdResolved ? { iterationId: currentIterationIdResolved } : {}),
    ...(applicability === 'iteration' && originIterationId ? { iterationId: originIterationId } : {}),
    text, ...(trigger ? { trigger } : {}), kind: suggestionKind, classification, contentType, knowledge,
    suggestedScope: applicability, applicability, evidenceIterationIds,
    ...(originIterationId ? { originIterationId } : {}), ...(originIteration ? { originIterationName: originIteration.name } : {}),
    ...(currentIterationId ? { currentIterationId } : {}), ...(currentIteration ? { currentIterationName: currentIteration.name } : {}),
    ...(targetIterationId ? { targetIterationId } : {}), ...(originIteration && targetIterationId ? { targetIterationName: originIteration.name } : {}),
    ...(requiresScopeConfirmation ? { requiresScopeConfirmation: true as const } : {}),
    scopeTransition, lifecycle, evidence, chainCount: rootIds.length,
    ...(existingOut ? { existing: existingOut } : {}),
    reason: existingOut?.unavailableReason ?? existingOut?.status ?? (crossIteration ? 'cross_iteration' : cluster.relation === 'conflict' ? 'conflict' : 'repeated'),
  }
}

export function knowledgeSuggestions(store: Store, options: { projectId: string; iterationId?: string; runId?: string }): KnowledgeSuggestion[] {
  const project = store.getConfig('projects', options.projectId)
  if (!project) throw HttpError.coded(404, 'project_missing')
  if (project.archivedAt) return []
  const iterations = new Map(store.listConfig('iterations').filter(item => item.projectId === project.id)
    .map(item => [item.id, { id: item.id, name: item.name, ...(item.archivedAt ? { archivedAt: item.archivedAt } : {}) }]))
  const resources = new Map(store.listConfig('resources').filter(item => item.projectId === project.id)
    .map(item => [item.id, { id: item.id, ...(item.factStatus ? { factStatus: item.factStatus } : {}), ...(item.iterationId ? { iterationId: item.iterationId } : {}) }]))
  const { rows, runs, observations } = loadObservations(store, project.id, iterations)
  let queryRun: QueryRun | undefined
  if (options.runId) {
    const meta = rows.find(row => row.id === options.runId)
    const run = store.getRun(options.runId)
    const info = runs.get(options.runId)
    if (meta && run && info && !meta.collaboration) {
      const turn = conversationTurns(store, run).find(item => item.seq)
      queryRun = { run, goal: info.goal, title: info.title, rootId: String(meta.root_id),
        ...(turn ? { turnId: turn.id } : {}), at: info.at,
        ...(info.iterationId ? { iterationId: info.iterationId } : {}), ...(info.iterationName ? { iterationName: info.iterationName } : {}) }
    }
  }
  const scopedObservations = queryRun
    ? observations
    : options.iterationId
      ? observations.filter(item => !item.iterationId || item.iterationId === options.iterationId)
      : observations
  const clusters = clusterObservations(scopedObservations)
  const existingItems = prepareExisting(listProjectExperiences(store, project.id))
  const panelIteration = !queryRun && options.iterationId ? iterations.get(options.iterationId) : undefined
  const context = !queryRun && options.iterationId
    ? { iterationId: options.iterationId, ...(panelIteration ? { iterationName: panelIteration.name } : {}) }
    : undefined
  const suggestions: KnowledgeSuggestion[] = []
  for (const cluster of clusters) {
    const suggestion = buildSuggestion(store, project.id, cluster, existingItems, iterations, resources, queryRun, context)
    if (!suggestion) continue
    if (!queryRun && options.iterationId) {
      if (suggestion.applicability === 'iteration' && suggestion.originIterationId !== options.iterationId) continue
    }
    suggestions.push(suggestion)
  }
  return suggestions.sort((left, right) => {
    const weight = (item: KnowledgeSuggestion) => item.kind === 'conflict' ? 4 : item.kind === 'cross_iteration' || item.kind === 'existing_knowledge' ? 3
      : item.kind === 'disabled_existing' || item.kind === 'retired_existing' ? 2 : 1
    return weight(right) - weight(left) || right.chainCount - left.chainCount || left.id.localeCompare(right.id)
  })
}


function writableTargetIteration(store: Store, projectId: string, iterationId: string) {
  const iteration = store.getConfig('iterations', iterationId)
  if (!iteration || iteration.projectId !== projectId || iteration.archivedAt) {
    throw HttpError.coded(409, 'knowledge_target_unavailable', { iterationId })
  }
  return iteration
}

export function applyKnowledgeSuggestion(store: Store, input: KnowledgeSuggestionActionInput): KnowledgeSuggestionActionResult {
  if (input.action === 'ignore' || input.action === 'only_once') {
    recordDecision(store, input.projectId, input.fingerprint, input.action === 'ignore' ? 'ignored' : 'once',
      input.action === 'only_once' ? input.runId : undefined)
    return { recorded: true }
  }
  return store.transaction(() => {
    const suggestions = knowledgeSuggestions(store, { projectId: input.projectId, iterationId: input.iterationId, runId: input.runId })
    const suggestion = suggestions.find(item => item.fingerprint === input.fingerprint)
    if (!suggestion) {
      if (input.action === 'update_existing') {
        const current = input.expectedExistingId
          ? listProjectExperiences(store, input.projectId).find(item => item.id === input.expectedExistingId)
          : undefined
        throw HttpError.coded(409, 'knowledge_version_conflict', {
          currentRevision: current?.revision ?? 0, currentText: current?.text ?? '', currentStatus: current?.status ?? 'deleted',
          currentIterationId: current?.iterationId ?? '',
        })
      }
      throw HttpError.coded(409, 'suggestion_changed')
    }
    if (input.action === 'update_existing') {
      if (!suggestion.existing || suggestion.existing.retired) throw HttpError.coded(409, 'suggestion_closed')
      if (!input.expectedExistingId || input.expectedRevision === undefined) {
        throw HttpError.coded(409, 'knowledge_version_conflict', {
          currentRevision: suggestion.existing.revision, currentText: suggestion.existing.text,
          currentStatus: suggestion.existing.status, currentIterationId: suggestion.existing.iterationId ?? '',
        })
      }
      if (input.expectedExistingId !== suggestion.existing.id) {
        throw HttpError.coded(409, 'knowledge_version_conflict', {
          currentRevision: suggestion.existing.revision, currentText: suggestion.existing.text,
          currentStatus: suggestion.existing.status, currentIterationId: suggestion.existing.iterationId ?? '',
        })
      }
      const current = listProjectExperiences(store, input.projectId).find(item => item.id === input.expectedExistingId)
      if (!current) {
        throw HttpError.coded(409, 'knowledge_version_conflict', {
          currentRevision: 0, currentText: '', currentStatus: 'deleted', currentIterationId: '',
        })
      }
      if (current.iterationId) {
        const iteration = store.getConfig('iterations', current.iterationId)
        if (!iteration || iteration.archivedAt) throw HttpError.coded(409, 'suggestion_closed')
      }
      const statusChanged = input.expectedExistingStatus !== undefined && current.status !== input.expectedExistingStatus
      const iterationChanged = input.expectedExistingIterationId !== undefined && (current.iterationId ?? null) !== input.expectedExistingIterationId
      if (current.revision !== input.expectedRevision || statusChanged || iterationChanged || current.factResourceId || current.mergedInto) {
        throw HttpError.coded(409, 'knowledge_version_conflict', {
          currentRevision: current.revision, currentText: current.text, currentStatus: current.status,
          currentIterationId: current.iterationId ?? '',
        })
      }
      if (!current.projectId) throw HttpError.coded(409, 'suggestion_closed')
      if (!['pending', 'active'].includes(current.status) || !['pending', 'active'].includes(suggestion.existing.status)) {
        throw HttpError.coded(409, 'suggestion_closed')
      }
      const compatibility = knowledgeUpdateCompatibility(suggestion, {
        scope: scopeInfo(current), knowledge: current.knowledge ?? 'practice',
        ...(current.iterationId ? { iterationId: current.iterationId } : {}),
      })
      if (!compatibility.compatible) {
        throw HttpError.coded(409, 'knowledge_update_incompatible', {
          existingScope: compatibility.existingScope, suggestedScope: compatibility.suggestedScope,
          existingKnowledge: compatibility.existingKnowledge, suggestedKnowledge: compatibility.suggestedKnowledge,
          ...(compatibility.existingIterationId ? { existingIterationId: compatibility.existingIterationId } : {}),
          ...(compatibility.suggestedIterationId ? { suggestedIterationId: compatibility.suggestedIterationId } : {}),
        })
      }
      updateExperience(store, current.projectId, current.id, {
        text: suggestion.text,
        ...(suggestion.trigger ? { trigger: suggestion.trigger } : {}),
        knowledge: current.knowledge,
        status: current.status === 'pending' ? 'pending' : 'active',
        revision: input.expectedRevision,
        projectId: current.projectId,
        ...(current.iterationId ? { iterationId: current.iterationId } : {}),
        ...(current.taskType ? { taskType: current.taskType } : {}),
        ...(current.module ? { module: current.module } : {}),
        ...(current.stageName ? { stageName: current.stageName } : {}),
        ...(current.exclude ? { exclude: current.exclude } : {}),
      })
      recordDecision(store, input.projectId, suggestion.fingerprint, 'handled', input.runId)
      const updatedItem = listProjectExperiences(store, input.projectId).find(item => item.id === current.id)
      return { updated: true, ...(updatedItem ? { entry: entryRef(updatedItem) } : {}) }
    }
    if (suggestion.existing) {
      const existingSupportsSave = !suggestion.existing.retired && ['pending', 'active'].includes(suggestion.existing.status)
        && !knowledgeUpdateCompatibility(suggestion, suggestion.existing).compatible
      if (!existingSupportsSave) throw HttpError.coded(409, 'suggestion_closed')
    } else if (suggestion.kind === 'conflict') {
      throw HttpError.coded(409, 'suggestion_closed')
    }
    const scope = input.action === 'save_project' ? 'project' : 'iteration'
    let targetIterationId: string | undefined
    if (scope === 'iteration') {
      targetIterationId = input.targetIterationId ?? suggestedIterationTarget(suggestion)
      if (!targetIterationId) throw HttpError.coded(409, 'iteration_required')
      writableTargetIteration(store, input.projectId, targetIterationId)
    }
    if (input.scopeConfirmed !== true
      && knowledgeScopeConfirmationRequired(suggestion, { scope, ...(targetIterationId ? { iterationId: targetIterationId } : {}) })) {
      if (scope === 'project' || suggestion.applicability === 'iteration') {
        throw HttpError.coded(409, 'scope_confirmation_required', {
          origin: suggestion.originIterationName ?? suggestion.originIterationId ?? '',
          current: suggestion.currentIterationName ?? suggestion.currentIterationId ?? '',
        })
      }
      throw HttpError.coded(409, 'scope_confirmation_required', {
        origin: suggestion.currentIterationName ?? suggestion.currentIterationId ?? '',
        current: targetIterationId ?? '',
      })
    }
    const saved = saveKnowledgeSuggestion(store, {
      projectId: input.projectId,
      ...(targetIterationId ? { iterationId: targetIterationId } : {}),
      scope, text: suggestion.text,
      ...(suggestion.trigger ? { trigger: suggestion.trigger } : {}),
      knowledge: suggestion.knowledge,
      sources: sourcesFor(suggestion),
    })
    recordDecision(store, input.projectId, suggestion.fingerprint, 'handled', input.runId)
    return { entry: saved.entry, recorded: true }
  })
}
