import { redactText } from './security.ts'
import { ruleSignature, ruleRelation, sameScope } from '../shared/knowledge.ts'
import { configSchemas } from '../shared/schemas.ts'
import type { memorySchema, factDraftSchema, mergeSchema } from '../shared/project-experience-schemas.ts'
import { causeLabels } from '../shared/task-review.ts'
import type { LearningReport } from '../shared/task-quality.ts'
import { taskFocus } from './run/task-focus.ts'
import { promptInstructions, promptTemplateDetail } from './prompts/templates.ts'
import { createHash, randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { z } from 'zod'
import { canArchiveTask } from '../shared/contracts.ts'
import type { ConversationTurn, Project, Run } from '../shared/contracts.ts'
import { apiGuideSourceRestricted, canShareGuide, resourceUse } from '../shared/agent-guides.ts'
import { usesProjectFiles } from '../shared/task-context.ts'
import { experienceRuleSchema } from '../shared/project-experience-schemas.ts'
import type { experienceSourceSchema, experienceUpdateSchema } from '../shared/project-experience-schemas.ts'
import { experiencePromptBudget, experiencePromptLimit, recordedTaskType } from '../shared/project-experiences.ts'
import type { AppliedExperience, ExperienceEntryRef, ExperienceFeedback, ExperienceOrigin, ExperienceRule, ExperienceSource, ProjectExperience, RememberResult, ReviewCorrectionReceipt, ReviewExperienceLink } from '../shared/project-experiences.ts'
import { HttpError } from './errors.ts'
import { object, string } from './rpc.ts'
import type { TextGenerator } from './executors/api/model.ts'
import { resolveGuideFile, resolveGuideScope } from './resources/guide-files.ts'
import type { Store } from './storage/index.ts'
import { parse } from './storage/parse.ts'
import { conversation, conversationTurns } from './run/conversation-branches.ts'

type StoredExperience = Omit<ProjectExperience, 'feedback'> & { awaitingEvidence?: true }
type SourceId = z.infer<typeof experienceSourceSchema>

export function experienceProject(store: Store, id: string, writable = false) {
  const project = store.getConfig('projects', id)
  if (!project) throw HttpError.coded(404, 'project_missing')
  if (writable && project.archivedAt) throw HttpError.coded(409, 'project_archived')
  return project
}

function storedExperiences(store: Store, projectId?: string) {
  return store.db.prepare('SELECT json FROM project_experiences WHERE (? IS NULL OR project_id = ?) ORDER BY updated_at DESC, id')
    .all(projectId ?? null, projectId ?? null).map(parse<StoredExperience>)
}

export function pendingExperienceCount(store: Store): number {
  const row = store.db.prepare(`SELECT COUNT(*) AS count FROM project_experiences
    WHERE json_extract(json, '$.status') = 'pending'`).get()
  return Number(row?.count ?? 0)
}

export function listProjectExperiences(store: Store, projectId?: string): ProjectExperience[] {
  if (projectId) experienceProject(store, projectId)
  const counts = store.db.prepare(`WITH latest_feedback AS (
    SELECT f.experience_id, f.value, ROW_NUMBER() OVER (PARTITION BY f.experience_id, f.run_id ORDER BY f.revision DESC) AS position
    FROM project_experience_feedback f JOIN project_experiences e ON e.id = f.experience_id
    WHERE (? IS NULL OR e.project_id = ?)
      AND f.revision = COALESCE(json_extract(e.json, '$.contentRevision'), json_extract(e.json, '$.revision'))
  ) SELECT experience_id, value, COUNT(*) AS count FROM latest_feedback WHERE position = 1 GROUP BY experience_id, value`).all(projectId ?? null, projectId ?? null)
  const feedback = new Map<string, ProjectExperience['feedback']>()
  for (const row of counts) {
    const id = String(row.experience_id)
    const current = feedback.get(id) ?? { helpful: 0, inapplicable: 0 }
    if (row.value === 'helpful' || row.value === 'inapplicable') current[row.value] = Number(row.count)
    feedback.set(id, current)
  }
  return storedExperiences(store, projectId).map(item => ({ ...item, feedback: feedback.get(item.id) ?? { helpful: 0, inapplicable: 0 } }))
}

function conditions(rule: ExperienceRule) {
  return [rule.module, rule.stageName, rule.trigger, rule.exclude].map(value => value?.normalize('NFKC').toLowerCase().trim() || '')
}

function fingerprint(rule: ExperienceRule) {
  const { text, iterationId, taskType } = rule
  const filters = conditions(rule)
  const normalized = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[。.!！]+$/, '').trim()
  return createHash('sha256').update(JSON.stringify([iterationId ?? '', taskType ?? '', normalized, ...(filters.some(Boolean) ? filters : []), ...(rule.knowledge && rule.knowledge !== 'practice' ? [rule.knowledge] : [])])).digest('hex')
}

type RevisionRecord = Pick<StoredExperience, 'id' | 'revision' | 'projectId' | 'iterationId' | 'text' | 'knowledge' | 'status'>
function recordRevision(store: Store, item: RevisionRecord, changedAt: string) {
  store.db.prepare(`INSERT INTO project_experience_revisions
    (experience_id, revision, project_id, iteration_id, text, knowledge, status, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(experience_id, revision) DO UPDATE SET project_id = excluded.project_id,
      iteration_id = excluded.iteration_id, text = excluded.text, knowledge = excluded.knowledge,
      status = excluded.status, changed_at = excluded.changed_at`)
    .run(item.id, item.revision, item.projectId ?? '', item.iterationId ?? null, item.text,
      item.knowledge ?? 'practice', item.status, changedAt)
}

export class ExperienceDuplicateError extends HttpError {
  readonly existing?: ExperienceEntryRef
  readonly matchedSource: boolean
  constructor(existing?: ExperienceEntryRef, matchedSource = false) {
    super(409, '已有相同记忆，请在记忆库查看或重新启用', 'memory_duplicate')
    this.existing = existing
    this.matchedSource = matchedSource
  }
}

function sameRememberSource(existing: StoredExperience, origin: z.infer<typeof memorySchema>['origin']) {
  if (origin.kind === 'project') return existing.sources.length === 0
  return existing.sources.some(source => source.runId === origin.runId && source.turnId === origin.turnId
    && source.field === origin.field && (origin.field !== 'supplement' || (source.supplement ?? 0) === (origin.supplement ?? 0)))
}

export function entryRef(item: StoredExperience): ExperienceEntryRef {
  return { id: item.id, projectId: item.projectId, iterationId: item.iterationId, revision: item.revision, status: item.status,
    scope: !item.projectId ? 'global' : item.iterationId ? 'iteration' : 'project' }
}

function writeDraftEntry(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[], guideNote?: string,
  status: StoredExperience['status'] = 'pending', awaitingEvidence?: true) {
  const draft: StoredExperience = { ...rule, id: randomUUID(), projectId, status, revision: 1, sources, guideNote, awaitingEvidence }
  const now = new Date().toISOString()
  const result = store.db.prepare(`INSERT INTO project_experiences VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, fingerprint) DO NOTHING`)
    .run(draft.id, projectId, draft.iterationId ?? null, fingerprint(draft), now, JSON.stringify(draft))
  if (Number(result.changes)) recordRevision(store, draft, now)
  return { created: Number(result.changes), item: Number(result.changes) ? draft : undefined }
}

function writeDraft(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[], guideNote?: string,
  status: StoredExperience['status'] = 'pending', awaitingEvidence?: true) {
  return writeDraftEntry(store, projectId, rule, sources, guideNote, status, awaitingEvidence).created
}

function findDraft(store: Store, projectId: string, rule: ExperienceRule) {
  const row = store.db.prepare('SELECT json FROM project_experiences WHERE project_id = ? AND fingerprint = ?').get(projectId, fingerprint(rule))
  return row ? parse<StoredExperience>(row) : undefined
}

export function saveCorrection(store: Store, run: Run, itemId: string, text: string): ReviewCorrectionReceipt {
  const rule = experienceRuleSchema.parse({ text, iterationId: run.iteration?.id,
    taskType: recordedTaskType(run) })
  if (containsSensitiveText(rule.text)) throw HttpError.coded(400, 'correction_secret')
  writableIteration(store, run.project.id, rule.iterationId)
  const source = { runId: run.id, rootId: store.runRootId(run.id) ?? run.id, title: run.title,
    text: rule.text, iterationId: rule.iterationId, taskType: rule.taskType, reviewItemId: itemId }
  const written = writeDraftEntry(store, run.project.id, rule, [source])
  if (written.created && written.item) return { created: true, entry: entryRef(written.item) }
  const existing = findDraft(store, run.project.id, rule)
  const sameSource = existing?.sources.some(item => item.runId === run.id && item.reviewItemId === itemId)
  return { created: false, ...(existing && sameSource && { entry: entryRef(existing) }) }
}

export function reviewExperiences(store: Store, runId: string, itemId?: string): ReviewExperienceLink[] {
  const run = store.getRun(runId)
  if (!run) throw HttpError.coded(404, 'run_missing')
  const rows = store.db.prepare(`SELECT e.json FROM project_experiences e
    WHERE e.project_id = ?
      AND EXISTS (SELECT 1 FROM json_each(e.json, '$.sources') source
        WHERE json_extract(source.value, '$.runId') = ?
          AND (? IS NULL OR json_extract(source.value, '$.reviewItemId') = ?))`)
    .all(run.project.id, runId, itemId ?? null, itemId ?? null)
  const links = new Map<string, ReviewExperienceLink>()
  for (const row of rows) {
    const item = parse<StoredExperience>(row)
    for (const source of item.sources) {
      if (source.runId !== runId || !source.reviewItemId || (itemId && source.reviewItemId !== itemId)) continue
      const key = item.id + ':' + source.reviewItemId
      if (!links.has(key)) links.set(key, { id: item.id, status: item.status, revision: item.revision, text: item.text,
        projectId: item.projectId, iterationId: item.iterationId, factResourceId: item.factResourceId, reviewItemId: source.reviewItemId })
    }
  }
  return [...links.values()]
}

function writableIteration(store: Store, projectId: string, iterationId?: string) {
  if (!iterationId) return
  const iteration = store.getConfig('iterations', iterationId)
  if (iteration?.projectId !== projectId || iteration.archivedAt) throw HttpError.coded(409, 'active_iteration')
}

export function remember(store: Store, { origin, text, trigger, knowledge }: z.infer<typeof memorySchema>): RememberResult {
  if (containsSensitiveText(text) || (trigger && containsSensitiveText(trigger))) {
    throw HttpError.coded(400, 'memory_secret')
  }
  let projectId: string
  let iterationId: string | undefined
  const sources: ExperienceSource[] = []
  let source: RememberResult['source']
  if (origin.kind === 'message') {
    const run = store.getRun(origin.runId)
    if (!run || run.archivedAt) throw HttpError.coded(404, 'source_task_missing')
    const turn = conversationTurns(store, run).find(item => item.id === origin.turnId)
    const supplement = origin.field === 'supplement' ? turn?.supplements?.[origin.supplement ?? 0] : undefined
    if (!turn || (origin.field === 'supplement' ? !supplement?.trim() : !turn[origin.field]?.trim())) {
      throw HttpError.coded(404, 'source_message_missing')
    }
    projectId = run.project.id
    if (origin.scope === 'iteration') {
      if (!run.iteration) throw HttpError.coded(409, 'source_iteration_missing')
      iterationId = run.iteration.id
    }
    source = { runId: run.id, turnId: turn.id, field: origin.field, stage: turn.stage, attempt: turn.attempt, turn: turn.seq,
      ...(origin.field === 'supplement' && { supplement: origin.supplement ?? 0 }) }
    // Keep the confirmed excerpt only. The original message may contain private material.
    sources.push({ runId: run.id, rootId: store.runRootId(run.id) ?? run.id, title: run.title,
      turnId: turn.id, field: origin.field, stage: turn.stage, attempt: turn.attempt, turn: turn.seq,
      ...(origin.field === 'supplement' && { supplement: origin.supplement ?? 0 }), text, iterationId: run.iteration?.id })
  } else projectId = origin.projectId
  experienceProject(store, projectId, true)
  writableIteration(store, projectId, iterationId)
  const status = knowledge === 'fact' ? 'pending' : 'active'
  const rule = { text, trigger, knowledge, iterationId }
  const written = writeDraftEntry(store, projectId, rule, sources, undefined, status)
  if (!written.created || !written.item) {
    const existing = findDraft(store, projectId, rule)
    const visible = existing?.projectId === projectId ? existing : undefined
    throw new ExperienceDuplicateError(visible ? entryRef(visible) : undefined, !!visible && sameRememberSource(visible, origin))
  }
  return { status, entry: entryRef(written.item), ...(source && { source }) }
}

export function saveKnowledgeSuggestion(store: Store, input: {
  projectId: string; iterationId?: string; scope: 'project' | 'iteration'; text: string; trigger?: string
  knowledge: 'practice' | 'preference' | 'fact'; sources: ExperienceSource[]
}) {
  if (containsSensitiveText(input.text) || (input.trigger && containsSensitiveText(input.trigger))) {
    throw HttpError.coded(400, 'memory_secret')
  }
  experienceProject(store, input.projectId, true)
  const iterationId = input.scope === 'iteration' ? input.iterationId : undefined
  if (input.scope === 'iteration' && !iterationId) throw HttpError.coded(409, 'iteration_required')
  writableIteration(store, input.projectId, iterationId)
  const status = input.knowledge === 'fact' ? 'pending' : 'active'
  const rule = { text: input.text.trim(), ...(input.trigger
    ? { trigger: input.trigger.split(/[,，、]/).map(item => item.trim()).filter(Boolean).slice(0, 8).join(',') } : {}),
    knowledge: input.knowledge, ...(iterationId ? { iterationId } : {}) }
  const written = writeDraftEntry(store, input.projectId, rule, input.sources, undefined, status)
  if (!written.created || !written.item) {
    const existing = findDraft(store, input.projectId, rule)
    throw new ExperienceDuplicateError(existing ? entryRef(existing) : undefined, false)
  }
  return { status, entry: entryRef(written.item) }
}

export function updateExperience(store: Store, projectId: string | undefined, id: string, input: z.infer<typeof experienceUpdateSchema>) {
  const row = store.db.prepare('SELECT json FROM project_experiences WHERE (? IS NULL OR project_id = ?) AND id = ?')
    .get(projectId ?? null, projectId ?? null, id)
  if (!row) throw HttpError.coded(404, 'project_experience_missing')
  const current = parse<StoredExperience>(row)
  if (input.revision !== current.revision) throw HttpError.coded(409, 'experience_changed')
  if (current.mergedInto || current.factResourceId) throw HttpError.coded(409, 'suggestion_closed')
  const knowledge = input.knowledge ?? current.knowledge
  if (knowledge === 'fact' && input.status === 'active') throw HttpError.coded(409, 'fact_conversion')
  const target = input.global ? '' : input.projectId ?? current.projectId
  if (!target && knowledge && knowledge !== 'practice') throw HttpError.coded(409, 'memory_scope')
  if ((!target || knowledge === 'decision') && input.status === 'active' && containsSensitiveText(input.text)) throw HttpError.coded(409, 'experience_secret')
  if (conditions(input).some(containsSensitiveText)) throw HttpError.coded(400, 'conditions_secret')
  const iterationId = target ? input.iterationId : undefined
  if (target && (input.status === 'active' || target !== current.projectId || iterationId !== current.iterationId)) {
    experienceProject(store, target, true)
    writableIteration(store, target, iterationId)
  }
  const revision = current.revision + 1
  const preserveVersion = current.status !== 'pending' && input.text === current.text && current.projectId === target
    && current.iterationId === iterationId && current.taskType === input.taskType && fingerprint(current) === fingerprint({ ...input, knowledge })
  const updated: StoredExperience = { ...current, knowledge, text: input.text, status: input.status, projectId: target, iterationId, awaitingEvidence: undefined,
    module: input.module, stageName: input.stageName, trigger: input.trigger, exclude: input.exclude,
    taskType: input.taskType, revision, contentRevision: preserveVersion ? current.contentRevision ?? current.revision : revision }
  if (current.knowledge === 'decision' && current.status === 'active' && input.text !== current.text) {
    updated.previousDecisions = [{ text: current.text, replacedAt: new Date().toISOString() }, ...(current.previousDecisions ?? [])]
  }
  const key = fingerprint(updated)
  if (store.db.prepare('SELECT 1 FROM project_experiences WHERE project_id = ? AND fingerprint = ? AND id <> ?').get(target, key, id)) {
    throw HttpError.coded(409, 'experience_duplicate')
  }
  const now = new Date().toISOString()
  store.db.prepare('UPDATE project_experiences SET project_id = ?, iteration_id = ?, fingerprint = ?, updated_at = ?, json = ? WHERE id = ?')
    .run(target, iterationId ?? null, key, now, JSON.stringify(updated), id)
  recordRevision(store, updated, now)
  return { ok: true }
}

function reviewRecord(store: Store, id: string, revision: number) {
  const row = store.db.prepare('SELECT json FROM project_experiences WHERE id = ?').get(id)
  if (!row) throw HttpError.coded(404, 'experience_missing')
  const item = parse<StoredExperience>(row)
  if (item.revision !== revision || item.mergedInto || item.factResourceId || !['active', 'pending'].includes(item.status)) {
    throw HttpError.coded(409, 'suggestion_changed')
  }
  if (item.projectId) {
    experienceProject(store, item.projectId, true)
    writableIteration(store, item.projectId, item.iterationId)
  }
  return item
}

function persistReview(store: Store, item: StoredExperience) {
  const now = new Date().toISOString()
  store.db.prepare('UPDATE project_experiences SET json = ?, updated_at = ?, fingerprint = ? WHERE id = ?')
    .run(JSON.stringify(item), now, fingerprint(item), item.id)
  recordRevision(store, item, now)
}

export function mergeExperiences(store: Store, id: string, input: z.infer<typeof mergeSchema>) {
  return store.transaction(() => {
    const keep = reviewRecord(store, id, input.revision)
    const other = reviewRecord(store, input.otherId, input.otherRevision)
    if (id === other.id || keep.projectId !== other.projectId || !sameScope(keep, other) || keep.knowledge === 'fact'
      || ruleRelation(ruleSignature(keep.text), ruleSignature(other.text)) !== 'similar') {
      throw HttpError.coded(409, 'merge_incompatible')
    }
    if (containsSensitiveText(input.text)) throw HttpError.coded(400, 'secret_detected')
    const merged = { ...keep, text: input.text, revision: keep.revision + 1, contentRevision: keep.revision + 1,
      awaitingEvidence: undefined, guideNote: [keep.guideNote, other.guideNote].filter(Boolean).join('；') || undefined,
      sources: [...new Map([...keep.sources, ...other.sources].map(source =>
        [JSON.stringify([source.runId, source.seq, source.turnId, source.reviewItemId, source.text]), source])).values()] }
    if (store.db.prepare('SELECT 1 FROM project_experiences WHERE project_id = ? AND fingerprint = ? AND id <> ?')
      .get(keep.projectId, fingerprint(merged), id)) throw HttpError.coded(409, 'merge_duplicate')
    persistReview(store, merged)
    persistReview(store, { ...other, mergedInto: id, revision: other.revision + 1, status: 'disabled', awaitingEvidence: undefined })
    return { ok: true }
  })
}

export function createFactDraft(store: Store, id: string, input: z.infer<typeof factDraftSchema>) {
  return store.transaction(() => {
    const item = reviewRecord(store, id, input.revision)
    if (!item.projectId || item.knowledge !== 'fact' || item.status !== 'pending') throw HttpError.coded(409, 'fact_pending')
    if ([input.text, input.name, input.factKey ?? ''].some(containsSensitiveText)) throw HttpError.coded(400, 'secret_detected')
    const draft = configSchemas.resources.parse({ name: input.name, projectId: item.projectId, iterationId: item.iterationId,
      module: item.module, category: '需求', kind: 'text', value: input.text, prompt: '', fetch: false, accountId: '',
      factStatus: 'pending', factKey: input.factKey, apiShare: 'excluded' })
    const resource = store.saveConfig('resources', draft)
    persistReview(store, { ...item, factResourceId: resource.id, status: 'dismissed', revision: item.revision + 1, awaitingEvidence: undefined })
    return { id: resource.id, projectId: resource.projectId, iterationId: resource.iterationId, status: resource.factStatus }
  })
}

export function deleteExperience(store: Store, id: string, revision: number) {
  const row = store.db.prepare('SELECT json FROM project_experiences WHERE id = ?').get(id)
  if (!row) throw HttpError.coded(404, 'project_experience_missing')
  const current = parse<StoredExperience>(row)
  if (current.status === 'active') throw HttpError.coded(409, 'experience_active')
  if (!['pending', 'dismissed', 'disabled'].includes(current.status) || current.revision !== revision) {
    throw HttpError.coded(409, 'experience_stale')
  }
  const result = store.db.prepare('DELETE FROM project_experiences WHERE id = ? AND json_extract(json, \'$.revision\') = ?').run(id, revision)
  if (!result.changes) throw HttpError.coded(409, 'experience_stale')
  recordRevision(store, { ...current, revision: current.revision + 1, status: 'deleted' as StoredExperience['status'] }, new Date().toISOString())
  return { ok: true }
}

function runSources(store: Store, run: Run): ExperienceSource[] {
  const rootId = store.runRootId(run.id) ?? run.id
  const base = { runId: run.id, rootId, title: run.title, iterationId: run.iteration?.id, taskType: recordedTaskType(run) }
  const events = store.db.prepare(`SELECT seq, COALESCE(json_extract(json, '$.data.turn'), seq) AS turn,
    json_extract(json, '$.data.text') AS text FROM run_events WHERE run_id = ?
    AND json_extract(json, '$.kind') = 'turn' AND (json_extract(json, '$.name') = 'supplement'
      OR (json_extract(json, '$.name') = 'started' AND json_extract(json, '$.data.followup') IS NOT NULL))
    ORDER BY seq DESC LIMIT 30`).all(run.id)
  const sources: ExperienceSource[] = events.flatMap(({ seq, turn, text }) => typeof text === 'string' && text.trim()
    ? [{ ...base, seq: Number(seq), turn: Number(turn), text: text.trim().slice(0, 1600).toWellFormed() }] : [])
  if (run.continuation && run.goal?.trim()) sources.unshift({ ...base, text: run.goal.trim().slice(0, 1600).toWellFormed() })
  return sources
}

function agentSummary(source: string | undefined) {
  if (!source) return ''
  const safe = safeAgentText(source)
  return (safe.length <= 1200 ? safe : `${safe.slice(0, 600)}\n…\n${safe.slice(-596)}`).toWellFormed()
}

function safeAgentText(source: string) {
  return source.split(/(?<=[。！？])|\r?\n/).filter(part => !containsSensitiveText(part)).join('\n').trim()
}

function agentProgress(store: Store, turn: ConversationTurn) {
  if (turn.legacy || turn.seq === undefined || turn.end === undefined) return
  const messages = new Map<unknown, string>()
  const selection = { stage: turn.stage, attempt: turn.attempt, through: turn.end }
  let after = turn.seq
  for (;;) {
    const events = store.history(turn.runId, after, 500, { ...selection, kinds: ['agent_text'] })
    if (!events.length) break
    for (const event of events) {
      const data = object(event.data)
      const id = data.id ?? turn.id
      const text = string(data.text)
      messages.set(id, data.replace ? text : (messages.get(id) ?? '') + text)
    }
    after = events.at(-1)!.seq
  }
  const reply = turn.reply?.trim()
  const progress = [...messages.values()].map(message => {
    // Some engines stream intermediate messages and the final reply under one ID.
    const text = reply && message.trimEnd().endsWith(reply) ? message.trimEnd().slice(0, -reply.length) : message
    return safeAgentText(text.replace(/```[\s\S]*?(?:```|$)/g, ''))
  }).filter(Boolean).join('\n\n')
  return progress.length > 2400 ? `${progress.slice(0, 1198)}\n…\n${progress.slice(-1199)}`.toWellFormed()
    : progress || undefined
}

function hasShareableAgentContext(store: Store, run: Run) {
  const project = store.getConfig('projects', run.project.id)
  if (!project || !usesProjectFiles(project, run) || !usesProjectFiles(run.project, run) || run.apiExcluded?.length) return false
  if (run.attempts.some(attempts => attempts.some(attempt =>
    attempt.projectExperiences?.some(experience => containsSensitiveText(experience.text))))) return false
  const iteration = run.iteration && store.getConfig('iterations', run.iteration.id)
  if ([run.project.agentGuide, project.agentGuide, run.iteration?.agentGuide, iteration?.agentGuide]
    .some(guide => guide && guide.share !== 'shared')) return false
  return ![...run.resources, ...store.listConfig('resources').filter(resource => resource.projectId === project.id
    && (!resource.iterationId || resource.iterationId === run.iteration?.id))].some(resource => apiGuideSourceRestricted(resource, run))
}

function mayShareAgentEvidence(store: Store, run: Run) {
  // A continuation can echo restricted context supplied by an earlier run.
  const seen = new Set<string>()
  let source: Run | undefined = run
  while (source && !seen.has(source.id)) {
    if (!hasShareableAgentContext(store, source)) return false
    seen.add(source.id)
    source = source.continuation ? store.getRun(source.continuation.parentId) : undefined
  }
  return true
}

function agentSources(store: Store, run: Run, external = false, turn?: ConversationTurn, includeProgress = false) {
  if (external && !mayShareAgentEvidence(store, run)) return []
  const turns = includeProgress ? conversationTurns(store, run) : []
  return run.attempts.flatMap((attempts, stageIndex) => {
    if (turn && (turn.stage !== stageIndex || turn.status !== 'succeeded')) return []
    const attempt = turn ? attempts.find(item => item.number === turn.attempt) : attempts.at(-1)
    if (!attempt || attempt.status !== 'succeeded' || !run.stages[stageIndex]?.engine
      || attempt.acceptance?.status === 'failed' || attempt.acceptance?.status === 'blocked') return []
    const stageResult = !turn || turn.legacy || (!!turn.reply &&
      (turn.reply === attempt.output || turn.reply === redactText(attempt.output ?? '')))
    const reported = agentSummary(stageResult ? attempt.handoff?.verification : undefined).split('\n')
      .filter(line => !/未验证|未运行|无法验证|尚未验证|not (?:run|verified|tested)/i.test(line)).join('\n').trim()
    const verification = (stageResult ? attempt.test?.code : turn?.test?.code) === 0 ? 'test'
      : stageResult && attempt.acceptance?.status === 'passed' ? 'acceptance' : reported ? 'reported' : undefined
    if (!verification) return []
    const reply = agentSummary(turn ? turn.reply : attempt.output)
    const changes = agentSummary(stageResult ? attempt.handoff?.changes : undefined)
    if (!reply && !changes) return []
    const text = [changes && changes !== reply && changes.slice(0, 240), reply, reported && `Agent 自报验证：${reported.slice(0, 200)}`]
      .filter(Boolean).join('\n')
    const evidenceTurn = turn ?? turns.findLast(item => item.stage === stageIndex && item.attempt === attempt.number && item.status === 'succeeded')
    const source = { runId: run.id, rootId: store.runRootId(run.id) ?? run.id, title: run.title, text, verification,
      turnId: evidenceTurn?.id, turn: evidenceTurn?.seq, iterationId: run.iteration?.id, taskType: run.taskType || attempt.focus?.type || recordedTaskType(run) } satisfies ExperienceSource
    return [{ ...source, agentProgress: includeProgress && evidenceTurn ? agentProgress(store, evidenceTurn) : undefined }]
  })
}

export function experienceSources(store: Store, runId: string) {
  const run = store.getRun(runId)
  if (!run || run.archivedAt || !canArchiveTask(run)) throw HttpError.coded(404, 'finished_source_missing')
  return { run, sources: runSources(store, run) }
}

function experienceSession(store: Store, run: Run) {
  const session = conversation(store, run.id)
  const branch = session?.branches.find(branch => branch.id === session.activeBranchId)
  const turns = branch?.turns ?? conversationTurns(store, run)
  const sources = new Map([[run.id, run]])
  for (const id of new Set(turns.map(turn => turn.runId))) {
    if (id === run.id) continue
    const source = store.getRun(id)
    if (source && !source.archivedAt && canArchiveTask(source) && source.project.id === run.project.id
      && source.iteration?.id === run.iteration?.id) sources.set(id, source)
  }
  return { sources, turns: turns.filter(turn => sources.has(turn.runId)) }
}

export function experienceTurns(store: Store, runId: string) {
  const { run } = experienceSources(store, runId)
  return experienceSession(store, run).turns.map(({ id, stageName, input }) => ({
    id, label: [stageName, input.replace(/\s+/g, ' ').slice(0, 80)].filter(Boolean).join(' · '),
  }))
}

function extractionSource(store: Store, runId: string, turnId?: string) {
  const { run } = experienceSources(store, runId)
  experienceProject(store, run.project.id, true)
  const session = turnId ? experienceSession(store, run) : undefined
  const selectedTurn = session?.turns.find(turn => turn.id === turnId)
  if (turnId && !selectedTurn) throw HttpError.coded(404, 'round_missing')
  const sourceRun = selectedTurn ? session!.sources.get(selectedTurn.runId)! : run
  const goal = (run.goal ?? run.title).slice(0, 1600).toWellFormed()
  const source: ExperienceSource = { runId: sourceRun.id, rootId: store.runRootId(sourceRun.id) ?? sourceRun.id, title: sourceRun.title,
    text: (selectedTurn?.input ?? goal).slice(0, 1600).toWellFormed(), seq: selectedTurn?.seq,
    turn: selectedTurn?.seq, turnId: selectedTurn?.id, iterationId: sourceRun.iteration?.id, taskType: recordedTaskType(sourceRun) }
  return { run, source, sourceRun, selectedTurn, goal }
}

export async function suggestExperience(store: Store, runId: string, turnId: string | undefined, generate: TextGenerator, external: boolean) {
  const { run, sourceRun, selectedTurn, goal } = extractionSource(store, runId, turnId)
  const selected = selectedTurn ? [selectedTurn] : conversationTurns(store, run)
  const selectedTurns = selected.length > 24 ? [selected[0], ...selected.slice(-23)] : selected
  const shareAgentEvidence = !external || mayShareAgentEvidence(store, sourceRun)
  const turns = selectedTurns.map(turn => ({
    seq: turn.seq, input: turn.input.slice(0, 500), supplements: turn.supplements?.slice(0, 4).map(text => text.slice(0, 400)),
    test: turn.test?.code, agentProgress: shareAgentEvidence ? agentProgress(store, turn) : undefined,
  }))
  const material = { goal: turnId ? undefined : goal, turns,
    agentSummaries: shareAgentEvidence ? agentSources(store, sourceRun, false, selectedTurn).map(({ text, verification }) => ({ text, verification })) : [] }
  if (external && containsSensitiveText(JSON.stringify(material))) throw HttpError.coded(409, 'round_secret')
  const version = promptTemplateDetail(store, 'experience-extract', run.project.id).effective
  const answer = await generate(JSON.stringify(material), promptInstructions('experience-extract', version))
  return parseSuggestion(answer, z.array(experienceRuleSchema.shape.text).max(5)).filter(text => !containsSensitiveText(text))
}

export function submitExperiences(store: Store, runId: string, origin: ExperienceOrigin, texts: string[]) {
  const { run, source } = extractionSource(store, runId, origin.turn)
  if (origin.scope === 'iteration' && !run.iteration) throw HttpError.coded(409, 'task_iteration_missing')
  const iterationId = origin.scope === 'iteration' ? run.iteration?.id : undefined
  writableIteration(store, run.project.id, iterationId)
  return store.transaction(() => {
    const projectId = origin.scope === 'global' ? '' : run.project.id
    let created = 0
    for (const text of texts) {
      if (origin.scope === 'global' && containsSensitiveText(text)) throw HttpError.coded(409, 'experience_secret')
      created += writeDraft(store, projectId, { text, iterationId, taskType: origin.taskType }, [source], undefined, 'active')
    }
    return { created }
  })
}

export async function draftFromSource(store: Store, source: SourceId, text: string) {
  const { run, sources } = experienceSources(store, source.runId)
  const evidence = sources.find(item => item.seq === source.seq)
  if (!evidence) throw HttpError.coded(404, 'followup_missing')
  const project = experienceProject(store, run.project.id, true)
  writableIteration(store, project.id, evidence.iterationId)
  const iteration = evidence.iterationId && store.getConfig('iterations', evidence.iterationId)
  const [projectGuide, iterationGuide] = await Promise.all([
    guideText(project, run.project.directory), iteration ? guideText(iteration, run.project.directory) : '',
  ])
  experienceProject(store, project.id, true)
  writableIteration(store, project.id, evidence.iterationId)
  experienceSources(store, source.runId)
  const covered = [projectGuide.includes(text) && '项目指引', iterationGuide.includes(text) && '迭代指引'].filter(Boolean)
  const guideNote = covered.length ? `${covered.join('和')}已包含相同正文。` : undefined
  return { created: writeDraft(store, project.id, { text, iterationId: evidence.iterationId, taskType: evidence.taskType }, [evidence], guideNote) }
}

async function guideText(project: Pick<Project, 'agentGuide'>, directory: string) {
  const guide = project.agentGuide
  if (guide?.text) return guide.text.slice(0, 6000)
  if (!guide?.path) return ''
  try {
    const { target } = await resolveGuideFile(directory, guide.path)
    const file = await open(target, 'r')
    try {
      const buffer = Buffer.alloc(12_000)
      const { bytesRead } = await file.read(buffer)
      return buffer.subarray(0, bytesRead).toString('utf8').slice(0, 6000)
    } finally { await file.close() }
  } catch { return '' }
}

const evidenceIndex = z.union([z.number(), z.string().trim().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().nonnegative().safe())
const scanSuggestion = experienceRuleSchema.omit({ taskType: true, iterationId: true }).extend({
  evidence: z.array(evidenceIndex).transform(items => [...new Set(items)]).pipe(z.array(z.number()).min(1).max(6)),
  guideNote: z.string().trim().max(300).nullish(),
  assessment: z.enum(['reusable', 'uncertain', 'conflict', 'covered']).catch('uncertain'),
})

function decodeSuggestion(answer: string): unknown {
  const body = answer.trim()
  try { return JSON.parse(body) }
  catch {
    const block = body.match(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/i)
    if (!block) return undefined
    try { return JSON.parse(block[1]) } catch { return undefined }
  }
}

function parseSuggestion<T>(answer: string, schema: z.ZodType<T>) {
  const decoded = decodeSuggestion(answer)
  if (decoded === undefined) throw HttpError.coded(502, 'experience_empty')
  const result = schema.safeParse(decoded)
  if (!result.success) throw HttpError.coded(502, 'experience_format')
  return result.data
}

function scanSuggestions(answer: string, evidence: ExperienceSource[]) {
  const decoded = decodeSuggestion(answer)
  const entries = Array.isArray(decoded) ? decoded : z.object({ experiences: z.array(z.unknown()) }).safeParse(decoded).data?.experiences
  if (!entries) return
  const result = entries.flatMap(entry => {
    const parsed = scanSuggestion.safeParse(entry)
    if (!parsed.success) return []
    const cited = parsed.data.evidence
    return cited.every(index => index < evidence.length) && (cited.length > 1 || parsed.data.knowledge === 'decision' || evidence[cited[0]].verification) ? [parsed.data] : []
  }).slice(0, 8)
  if (result.length || !entries.length) return result
}

export function containsSensitiveText(text: string) {
  return /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk|ghp|github_pat)[-_][A-Za-z0-9_-]{12,}|\b(?:api[_ -]?key|password|secret|token|set-cookie|cookie|authorization)["']?\s*[:=]\s*["']?[^\s"']{4,}|Bearer\s+[A-Za-z0-9_.-]{10,}|cookies\.sqlite|logins\.json|key4\.db|(?:会话|浏览器|cookie|token|鉴权材料).{0,32}(?:导出|提取|获取鉴权|获得鉴权|复制凭据|重放)|(?:导出|提取|复制|重放).{0,24}(?:cookie|token|会话凭据|鉴权材料))/i.test(text)
}

type ScanOptions = {
  iterationId?: string; newRuns?: string[]; since?: string; external?: boolean; automatic?: boolean; current?: () => boolean
}

export async function scanProjectExperiences(store: Store, projectId: string, generate: TextGenerator, options: ScanOptions = {}) {
  const project = experienceProject(store, projectId, true)
  const iterationById = new Map(store.listConfig('iterations').filter(item => item.projectId === projectId && !item.archivedAt).map(item => [item.id, item]))
  const evidenceCounts = new Map<string, number>()
  const recent = store.db.prepare(`SELECT id FROM run_summaries WHERE project_id = ? AND archived = 0
    AND (? IS NULL OR iteration_id = ?) AND updated_at >= ?
    AND status IN ('succeeded', 'failed', 'stopped', 'interrupted') ORDER BY updated_at DESC, id LIMIT 40`)
    .all(projectId, options.iterationId ?? null, options.iterationId ?? null, options.since ?? '').map(row => String(row.id))
  const newIds = new Set(options.newRuns)
  const runs = new Map<string, Run>()
  const evidence = [...new Set([...(options.newRuns ?? []), ...recent])].flatMap(id => {
      const run = store.getRun(id)
      if (!run || !canArchiveTask(run) || (run.iteration && !iterationById.has(run.iteration.id))) return []
      // Collaboration goals and feedback are external material; only an owner can turn them into knowledge.
      if (options.automatic && run.collaboration) return []
      if (run.archivedAt || (options.iterationId && run.iteration?.id !== options.iterationId)) return []
      const tests = run.attempts.flat().flatMap(attempt => attempt.test ? [attempt.test.code] : []).slice(-6)
      const rootId = store.runRootId(run.id) ?? run.id
      const count = evidenceCounts.get(rootId) ?? 0
      if (count >= 6) return []
      const link = run.continuation
      const addition = link?.reviewItemId && store.getRun(link.parentId)?.reviewItems
        ?.some(item => item.id === link.reviewItemId && item.review?.cause === 'addition')
      const corrections = runSources(store, run).filter(source => (!addition || source.seq !== undefined) && !containsSensitiveText(source.text))
        .map(source => ({ ...source, agentProgress: undefined }))
      const summaries = agentSources(store, run, options.external, undefined, true)
      const sources = [...corrections.slice(0, 3), ...summaries, ...corrections.slice(3)].slice(0, Math.min(4, 6 - count))
      evidenceCounts.set(rootId, count + sources.length)
      if (sources.length) runs.set(run.id, run)
      return sources.map(source => ({ ...source, tests }))
    }).slice(0, 36)
  if (new Set(evidence.map(item => item.rootId)).size < 2 && !evidence.some(item => item.verification)) return { created: 0, enoughEvidence: false }
  if (options.newRuns && !evidence.some(item => newIds.has(item.runId))) return { created: 0, enoughEvidence: true }
  const iterations = [...new Set(evidence.flatMap(item => item.iterationId ?? []))].slice(0, 5)
  const guideOwners = [project, ...iterations.map(id => iterationById.get(id)!)]
  const activeResources = options.external ? store.listConfig('resources').filter(item => item.projectId === projectId) : []
  const guides = await Promise.all(guideOwners.map(async (owner, index) => {
    const guide = owner.agentGuide
    if (!guide) return ''
    if (!options.external) return guideText(owner, project.directory)
    const iteration = index ? iterationById.get(owner.id) : undefined
    const relevant = [...runs.values()].filter(run => !iteration || run.iteration?.id === iteration.id)
    const restricted = [...activeResources, ...relevant.flatMap(run => run.resources)].filter(resource =>
      (!resource.iterationId || resource.iterationId === iteration?.id)
      && relevant.some(run => apiGuideSourceRestricted(resource, run)))
    if (!canShareGuide(guide, iteration ? 'iteration' : 'project', restricted, () => true)) return ''
    const { scope } = await resolveGuideScope({ project, iteration }, project.directory, restricted)
    return guideText(iteration ? scope.iteration! : scope.project, project.directory)
  }))
  const guideUnavailable = guideOwners.some((owner, index) => owner.agentGuide && (!guides[index] || guides[index].length > 2200 || containsSensitiveText(guides[index])))
    || evidence.some(item => item.iterationId && !iterations.includes(item.iterationId) && iterationById.get(item.iterationId)?.agentGuide)
  const visibleGuides = guides.map((text, index) => !containsSensitiveText(text) && (!options.external || guideOwners[index].agentGuide?.share === 'shared') ? text.slice(0, 2200) : '')
  const existing = options.external ? [] : storedExperiences(store, projectId).filter(item =>
    !containsSensitiveText(item.text) && !conditions(item).some(containsSensitiveText))
    .slice(0, 30).map(({ text, iterationId, taskType, status, awaitingEvidence, knowledge, module, stageName, trigger, exclude }) =>
      ({ text, iterationId, taskType, status, awaitingEvidence, knowledge, module, stageName, trigger, exclude }))
  if (options.current && !options.current()) return { created: 0, enoughEvidence: true }
  const input = JSON.stringify({ guides: [{ text: visibleGuides[0] }, ...iterations.map((id, index) => ({ iterationId: id, text: visibleGuides[index + 1] }))],
    existing, evidence: evidence.map(({ rootId, iterationId, taskType, text, tests, verification, agentProgress }, index) =>
      ({ rootId, iterationId, taskType, tests, verification, agentProgress, index, text: verification ? text : text.slice(0, 600) })) })
  const version = promptTemplateDetail(store, 'experience-scan', projectId).effective
  const instructions = promptInstructions('experience-scan', version)
  let result = scanSuggestions(await generate(input, instructions), evidence)
  if (!result) {
    if (options.current && !options.current()) return { created: 0, enoughEvidence: true }
    result = scanSuggestions(await generate(input, `${instructions}\n上次结果无法读取。请直接输出有效的 JSON 数组，省略 Markdown 和解释。证据不足时输出 []。`), evidence)
  }
  if (!result) throw HttpError.coded(502, 'experience_retry')
  return store.transaction(() => {
    if (options.current && !options.current()) return { created: 0, enoughEvidence: true }
    experienceProject(store, projectId, true)
    let created = 0
    const stored = storedExperiences(store, projectId)
    const known: ExperienceRule[] = stored.filter(item => item.status === 'pending' || item.status === 'active')
    const restrictedRules = new Set(stored.filter(item => conditions(item).some(Boolean))
      .map(item => fingerprint({ text: item.text, taskType: item.taskType, iterationId: item.iterationId })))
    // Compare the whole batch before activating anything, including later contradictory suggestions.
    const batch = result.map(suggestion => {
      const cited = suggestion.evidence.map(index => evidence[index])
      const iterationId = new Set(cited.map(item => item.iterationId)).size === 1 ? cited[0].iterationId : undefined
      const { text, knowledge, module, stageName, trigger, exclude } = suggestion
      const rule: ExperienceRule = { text, taskType: cited[0].taskType, iterationId, knowledge, module, stageName, trigger, exclude }
      return { suggestion, rule, cited }
    })
    for (const { suggestion, rule, cited } of batch) {
      if ([suggestion.text, suggestion.guideNote ?? '', ...conditions(suggestion)].some(containsSensitiveText)) continue
      const decision = suggestion.knowledge === 'decision'
      const relevant = decision || suggestion.knowledge === 'preference' ? cited.filter(item => !item.verification) : cited
      const independent = [...new Map(relevant.map(item => [item.rootId, item])).values()]
      if (new Set(cited.map(item => item.taskType)).size !== 1) continue
      if (decision ? !independent.length : independent.length < 2 && !cited.some(item => item.verification)) continue
      if (options.newRuns && !cited.some(item => newIds.has(item.runId))) continue
      if (cited.some(item => {
        const run = store.getRun(item.runId)
        const iteration = item.iterationId ? store.getConfig('iterations', item.iterationId) : undefined
        return !run || run.archivedAt || !canArchiveTask(run) || (item.iterationId && (!iteration || iteration.archivedAt))
      })) continue
      const { iterationId, knowledge } = rule
      writableIteration(store, projectId, iterationId)
      const sources = independent.map(({ tests: _tests, agentProgress: _progress, ...source }) => source)
      if (knowledge === 'preference' && independent.length < 2) continue
      // A later scan must not reintroduce an unrestricted copy of a rule narrowed by a reviewer.
      if (restrictedRules.has(fingerprint(rule))) continue
      const covered = guides.some(text => text.includes(rule.text))
      const guideNote = covered ? '现有 Agent 指引包含相同正文。' : suggestion.guideNote ||
        (suggestion.assessment === 'conflict' ? '来源或指引可能存在冲突，请核对后再决定。'
          : suggestion.assessment === 'covered' ? '已有规则可能覆盖这条建议。' : undefined)
      const corroborated = new Set(cited.filter(item => item.verification !== 'reported').map(item => item.rootId)).size >= 2
      const signature = ruleSignature(rule.text)
      const contradictory = batch.some(({ rule: other }) => other !== rule && sameScope(other, rule)
        && ruleRelation(signature, ruleSignature(other.text)) === 'conflict')
      const related = contradictory || known.some(item => sameScope(item, rule) && ruleRelation(signature, ruleSignature(item.text))
        && fingerprint(item) !== fingerprint(rule))
      const active = (!knowledge || knowledge === 'practice') && !related && options.automatic && corroborated && suggestion.assessment === 'reusable' && !guideNote && !guideUnavailable
      const awaiting = !corroborated && !covered && !suggestion.guideNote && ['reusable', 'uncertain'].includes(suggestion.assessment)
      const added = writeDraft(store, projectId, rule, sources, guideNote, active ? 'active' : 'pending', awaiting ? true : undefined)
      if (added) known.push(rule)
      created += added
      const enabled = active && (added || activateCorroboratedExperience(store, projectId, rule, sources))
      if (enabled && !iterationId) created += proposeSharedExperience(store, projectId, rule, sources)
    }
    return { created, enoughEvidence: true }
  })
}

function activateCorroboratedExperience(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[]) {
  const row = store.db.prepare(`SELECT json FROM project_experiences WHERE project_id = ? AND fingerprint = ?
    AND json_extract(json, '$.status') = 'pending' AND json_extract(json, '$.awaitingEvidence') = 1`).get(projectId, fingerprint(rule))
  if (!row) return false
  const current = parse<StoredExperience>(row)
  const updated: StoredExperience = { ...current, status: 'active', revision: current.revision + 1, sources, awaitingEvidence: undefined }
  const now = new Date().toISOString()
  store.db.prepare('UPDATE project_experiences SET json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(updated), now, current.id)
  recordRevision(store, updated, now)
  return true
}

function proposeSharedExperience(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[]) {
  const other = store.db.prepare(`SELECT e.json FROM project_experiences e JOIN configs c ON c.kind = 'projects' AND c.id = e.project_id
    WHERE e.project_id <> ? AND e.fingerprint = ? AND json_extract(e.json, '$.status') = 'active'
    AND json_extract(c.json, '$.archivedAt') IS NULL LIMIT 1`).get(projectId, fingerprint(rule))
  if (!other) return 0
  return writeDraft(store, '', rule, [...sources, ...parse<StoredExperience>(other).sources].slice(0, 12), '多个项目记录了相同规则。共享前请检查是否含项目专用信息。')
}

export function matchingExperiences(store: Store, run: Run, focus = taskFocus(run),
  skipped: Record<string, number> = {}, learning?: LearningReport): AppliedExperience[] {
  const project = store.getConfig('projects', run.project.id)
  if (!project || project.archivedAt) return []
  const iteration = run.iteration && store.getConfig('iterations', run.iteration.id)
  const candidates = store.db.prepare(`SELECT json FROM project_experiences WHERE project_id IN ('', ?)
    AND (iteration_id IS NULL OR iteration_id = ?) AND json_extract(json, '$.status') = 'active'
    ORDER BY updated_at DESC, id`)
    .all(project.id, iteration && !iteration.archivedAt ? iteration.id : null)
    .map(parse<StoredExperience>)
  if (!candidates.length) return []
  const votes = store.db.prepare(`WITH votes AS (
    SELECT f.experience_id, f.value, r.project_id, COALESCE(json_extract(r.json, '$.effectiveTaskType'), NULLIF(json_extract(r.json, '$.taskType'), '')) AS task_type,
      ROW_NUMBER() OVER (PARTITION BY f.experience_id, r.root_id ORDER BY r.updated_at DESC, r.id) AS position
    FROM project_experience_feedback f JOIN run_summaries r ON r.id = f.run_id
    JOIN project_experiences e ON e.id = f.experience_id
    WHERE e.project_id IN ('', ?) AND json_extract(e.json, '$.status') = 'active'
      AND f.revision = COALESCE(json_extract(e.json, '$.contentRevision'), json_extract(e.json, '$.revision'))
  ) SELECT experience_id, project_id, task_type, value, COUNT(*) AS count FROM votes WHERE position = 1
    GROUP BY experience_id, project_id, task_type, value`).all(project.id)
  const weights = new Map<string, { local: number; elsewhere: number; rejected: number }>()
  for (const vote of votes) {
    const id = String(vote.experience_id)
    const weight = weights.get(id) ?? { local: 0, elsewhere: 0, rejected: 0 }
    if (vote.project_id === project.id && vote.task_type === (focus.type || null)) {
      weight.local += Number(vote.count) * (vote.value === 'helpful' ? 1 : -2)
      if (vote.value === 'inapplicable') weight.rejected += Number(vote.count)
    } else if (vote.task_type && vote.task_type === focus.type && vote.value === 'helpful') weight.elsewhere += Number(vote.count) * 0.2
    weights.set(id, weight)
  }
  function score(item: StoredExperience) {
    const weight = weights.get(item.id)
    return Math.min(4, focus.hits(item.text)) + (item.iterationId ? 2 : item.projectId ? 1 : 0) + (item.taskType ? 1 : 0)
      + Math.max(-6, Math.min(6, weight?.local ?? 0)) + Math.min(1, weight?.elsewhere ?? 0)
  }
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase()
  const stage = run.stages[run.stageIndex]
  const target = normalize([run.goal, run.hasCustomTitle && run.title, run.brief, run.details?.scope,
    run.details?.requirements].filter(Boolean).join('\n'))
  const modules = new Set(run.resources.filter(item => item.module && stage &&
    resourceUse(item, run, stage, run) === 'included' &&
    (focus.phrase(item.name) || item.tags?.some(tag => target.includes(normalize(tag))) ||
      run.extraResourceIds?.includes(item.id) || !stage.allResources)).map(item => normalize(item.module!)))
  const containsAny = (words: string) => words.split(/[,，、]/).some(word => word.trim() && target.includes(word.trim()))
  const repeated = new Map(learning?.rules.map(rule => [rule.id + ':' + rule.revision, rule]) ?? [])
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1 }
  const ranked = candidates.flatMap(item => {
    const [module, stageName, trigger, exclude] = conditions(item)
    const mismatch = item.taskType && item.taskType !== focus.type ? '任务类型不同'
      : exclude && containsAny(exclude) ? '命中排除词'
      : trigger && !containsAny(trigger) ? '触发词未命中'
      : stageName && stageName !== normalize(stage?.name ?? '') ? '阶段不同'
      : module && !modules.has(module) && !target.includes(module) ? '业务模块不同' : ''
    if (mismatch) { skip(mismatch); return [] }
    // Unscoped tips can still name a specific scenario. Never override configured triggers.
    const condition = !item.taskType && !trigger && !module && !stageName &&
      item.text.match(/^([^，。；\n]{3,48})时[，,]/)?.[1]
    if (condition && !focus.follow && !focus.retry && !focus.subjectHit(condition) && !focus.aliasHit(condition)
      && !(focus.type === 'design' && /figma|设计稿|还原布局/i.test(condition))
      && /还原|布局|图标|组件|样式|动效|翻译|国际化/.test(condition)) {
      skip('场景不匹配')
      return []
    }
    const revision = item.contentRevision ?? item.revision
    const history = repeated.get(item.id + ':' + revision)
    const weight = weights.get(item.id)
    if (weight && weight.rejected >= 2 && weight.local <= -3) { skip('多次反馈不适用'); return [] }
    const penalty = history && history.repeated >= 2 && history.passed * 2 <= history.first ? 1 : 0
    const relevant = focus.hits(item.text) || focus.aliasHit(item.text)
    const fallback = !item.taskType && !trigger && !module && !stageName && !relevant && !(weight && weight.local > 0)
    const reason = [item.iterationId ? '本迭代' : item.projectId ? '本项目' : '跨项目',
      item.taskType && '任务类型匹配', module && '业务模块匹配', stageName && '阶段匹配', trigger && '触发词命中',
      relevant && '目标相关', fallback && '通用补充', weight && weight.local > 0 && '反馈加权',
      weight && weight.local < 0 && '反馈降权', penalty && history?.cause && '同类任务多次出现「' + causeLabels[history.cause] + '」，降低优先级'].filter(Boolean).join(' · ')
    return [{ item, revision, fallback, reason, score: score(item) + (trigger || module || stageName ? 3 : 0) - penalty }]
  })
  const selected: AppliedExperience[] = []
  const seen = new Set<string>()
  let remaining = experiencePromptBudget
  let general = false
  for (const { item, revision, fallback, reason } of ranked.sort((a, b) => b.score - a.score)) {
    const key = normalize(item.text).replace(/[\s，,。！!]+/g, '')
    if (seen.has(key)) { skip('正文重复'); continue }
    if (fallback && general) { skip('已选通用经验'); continue }
    if (item.text.length > remaining || selected.length >= experiencePromptLimit) { skip('超出经验预算'); continue }
    if (fallback) general = true
    selected.push({ id: item.id, revision, text: item.text, reason })
    seen.add(key)
    remaining -= item.text.length
  }
  return selected
}

export function hasLocalExperienceContext(run: Run) {
  return run.attempts.some(attempts => attempts.some(attempt => attempt.localExperienceContext || attempt.projectExperiences?.length))
}

export function feedbackForRun(store: Store, runId: string) {
  return Object.fromEntries(store.db.prepare('SELECT experience_id, revision, value FROM project_experience_feedback WHERE run_id = ?')
    .all(runId).map(row => [`${row.experience_id}:${row.revision}`, row.value]))
}

export function saveExperienceFeedback(store: Store, run: Run, id: string, revision: number, value: ExperienceFeedback) {
  if (!run.attempts.some(attempts => attempts.some(attempt => attempt.projectExperiences?.some(item => item.id === id && item.revision === revision)))) {
    throw HttpError.coded(404, 'experience_unused')
  }
  if (!store.db.prepare('SELECT 1 FROM project_experiences WHERE id = ?').get(id)) {
    throw HttpError.coded(404, 'experience_removed')
  }
  store.db.prepare(`INSERT INTO project_experience_feedback VALUES (?, ?, ?, ?)
    ON CONFLICT(experience_id, run_id, revision) DO UPDATE SET value = excluded.value`).run(id, run.id, revision, value)
  return { ok: true }
}
