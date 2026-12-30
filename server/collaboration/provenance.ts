import { SkillCatalog } from '../skills.ts'
import { skillReadableForStages } from '../run/instructions.ts'
import type { Store } from '../storage/index.ts'
import type { Run, StageSnapshot } from '../../shared/contracts.ts'
import { createHash } from 'node:crypto'
import { collaborationDefaults } from './collaboration.ts'
import { normalizeGoalSources, hasUnknownSource, sourceKindsInRange, summarizeArgsSource } from './provenance-types.ts'
import type { ExplicitInstructionRecord, GoalSourceRange } from './provenance-types.ts'
import { instructionApplies, parseInstructionInvocations } from '../../shared/instructions.ts'
import { snapshotExplicitInstructions } from './explicit-snapshot.ts'
import type { InstructionCandidate, InstructionInvocation, InstructionSnapshot } from '../../shared/instructions.ts'
import { plainInstructionSnapshot, type TaskSourcePolicy, type TaskSourceSnapshotInput } from '../run/task-sources.ts'
import { remapText } from '../../shared/collaboration-sources.ts'

export type ProvenanceCandidate = InstructionCandidate & { id?: string; revisionHash?:string }
export type CollaborationInstructionResult =
  | { ok: true; snapshot: InstructionSnapshot; ranges: GoalSourceRange[]; expandedIds: string[] }
  | { ok: false; issues: string[]; ranges: GoalSourceRange[] }

export function instructionConfigDigest(candidate: ProvenanceCandidate) {
  return createHash('sha256').update(JSON.stringify({
    kind: candidate.kind ?? 'instruction', id: candidate.id ?? '', name: candidate.name,
    scope: candidate.scope, projectId: candidate.projectId ?? '', level: candidate.level ?? '',
    revisionHash:candidate.revisionHash, body: candidate.body ?? '', description: candidate.description ?? '', path: candidate.path ?? '',
  })).digest('hex')
}

export function provenanceCandidateId(candidate: ProvenanceCandidate) {
  return candidate.id ?? (candidate.kind === 'skill' ? `skill:${candidate.path ?? candidate.name}` : `instruction:${candidate.name}`)
}

export function candidateFromInvocation(invocation: InstructionInvocation<ProvenanceCandidate>): ProvenanceCandidate {
  return { ...invocation.instruction, id: invocation.instruction.id, kind: invocation.instruction.kind === 'skill' ? 'skill' : undefined } as ProvenanceCandidate
}

export function explicitRecordFromInvocation(
  invocation: InstructionInvocation<ProvenanceCandidate>,
  ranges: readonly GoalSourceRange[],
  options: { confirmed?: boolean; argsSource?: ExplicitInstructionRecord['argsSource']; argsConfirmed?: boolean } = {},
): ExplicitInstructionRecord {
  const candidate = invocation.instruction
  const start = invocation.start
  const end = invocation.start + 1 + invocation.name.length
  const argsSource = options.argsSource ?? summarizeArgsSource(ranges, invocation.argsStart, invocation.argsEnd)
  return {
    id: invocation.name + ':' + start,
    kind: candidate.kind === 'skill' ? 'skill' : 'instruction',
    instructionId: provenanceCandidateId(candidate),
    name: candidate.name,
    start,
    end,
    argsStart: invocation.argsStart,
    argsEnd: invocation.argsEnd,
    configDigest: instructionConfigDigest(candidate),
    argsSource,
    argsConfirmed: options.argsConfirmed ?? argsSource === 'owner',
    confirmed: options.confirmed ?? true,
  }
}

export function resolveExplicitCandidate(record: ExplicitInstructionRecord, candidates: readonly ProvenanceCandidate[], projectId?: string) {
  return candidates.find(candidate => {
    if ((candidate.kind === 'skill' ? 'skill' : 'instruction') !== record.kind) return false
    if (candidate.name !== record.name) return false
    if (provenanceCandidateId(candidate) !== record.instructionId) return false
    return instructionApplies(candidate, projectId)
  })
}

export function validateCollaborationGoal(input: {
  text: string
  goalSources?: readonly GoalSourceRange[]
  explicitInstructions?: readonly ExplicitInstructionRecord[]
  candidates: readonly ProvenanceCandidate[]
  projectId?: string
  allowUnknownText?:boolean
  imageOffsets?: readonly number[]
}): CollaborationInstructionResult {
  const issues: string[] = []
  const normalized = normalizeGoalSources(input.text.length, input.goalSources)
  if (!normalized.ok) return { ok: false, issues: [normalized.error], ranges: [] }
  const ranges = normalized.ranges
  if (input.goalSources === undefined) issues.push('缺少来源区间')
  if (hasUnknownSource(ranges) && !input.allowUnknownText) issues.push('存在未知来源片段，请核对')
  const records = [...(input.explicitInstructions ?? [])].sort((left, right) => left.start - right.start)
  const seenRanges = new Set<string>()
  const resolved: { record: ExplicitInstructionRecord; candidate: ProvenanceCandidate }[] = []
  for (const record of records) {
    if (!record.confirmed) { issues.push(`指令 /${record.name} 尚未确认`); continue }
    if (!Number.isInteger(record.start) || !Number.isInteger(record.end) || record.start < 0 || record.end <= record.start || record.end > input.text.length) {
      issues.push(`指令 /${record.name} 区间无效`); continue
    }
    const key = `${record.start}:${record.end}`
    if (seenRanges.has(key)) { issues.push(`指令 /${record.name} 重复`); continue }
    seenRanges.add(key)
    if (input.text.slice(record.start, record.end) !== `/${record.name}`) {
      issues.push(`指令 /${record.name} 文本已变化`); continue
    }
    if (!Number.isInteger(record.argsStart) || !Number.isInteger(record.argsEnd)
      || record.argsStart < record.end || record.argsEnd < record.argsStart || record.argsEnd > input.text.length) {
      issues.push(`指令 /${record.name} 参数区间无效`); continue
    }
    const sourceKinds = sourceKindsInRange(ranges, record.start, record.end)
    if (sourceKinds.size !== 1 || !sourceKinds.has('owner')) {
      issues.push(`指令 /${record.name} 不在负责人文字范围`); continue
    }
    const currentArgsSource = summarizeArgsSource(ranges, record.argsStart, record.argsEnd)
    if (record.argsSource !== currentArgsSource) {
      issues.push(`指令 /${record.name} 的参数来源与确认记录不一致，需要重新确认`); continue
    }
    if (currentArgsSource !== 'owner' && !record.argsConfirmed) {
      issues.push(`指令 /${record.name} 的参数包含外部或未知来源，需要重新确认`); continue
    }
    const candidate = resolveExplicitCandidate(record, input.candidates, input.projectId)
    if (!candidate) { issues.push(`指令或技能 /${record.name} 不可用`); continue }
    if (instructionConfigDigest(candidate) !== record.configDigest) {
      issues.push(`指令或技能 /${record.name} 内容已变化，需要重新确认`); continue
    }
    resolved.push({ record, candidate })
  }
  if (issues.length) return { ok: false, issues, ranges }
  const candidatePool = [...new Map(resolved.map(item => [provenanceCandidateId(item.candidate), item.candidate])).values()]
  if (!resolved.length) {
    // No explicit instructions: still return a plain snapshot so callers can use remainingText/injected consistently.
    const snapshot = snapshotExplicitInstructions(input.text, [], input.projectId, input.imageOffsets ?? [], () => false)
    return { ok: true, snapshot, ranges, expandedIds: [] }
  }
  const invocations = parseInstructionInvocations(input.text, candidatePool, input.projectId, input.imageOffsets ?? [])
  const matched = new Set<string>()
  const byKey = new Map(resolved.map(({ record, candidate }) => [`${record.start}:${record.end}`, { record, candidate }]))
  const selector = (invocation: InstructionInvocation<InstructionCandidate>) => {
    const key = `${invocation.start}:${invocation.start + 1 + invocation.name.length}`
    const target = byKey.get(key)
    if (!target || invocation.name !== target.record.name) return false
    if (invocation.argsStart !== target.record.argsStart || invocation.argsEnd !== target.record.argsEnd) return false
    if (invocation.instruction.name !== target.candidate.name) return false
    if (provenanceCandidateId(invocation.instruction as ProvenanceCandidate) !== target.record.instructionId) return false
    matched.add(key)
    return true
  }
  const snapshot = snapshotExplicitInstructions(input.text, candidatePool, input.projectId, input.imageOffsets ?? [], selector)
  if (matched.size !== resolved.length) {
    return { ok: false, issues: ['显式指令与实际文本不匹配，请重新确认'], ranges }
  }
  return { ok: true, snapshot, ranges, expandedIds: resolved.map(item => item.record.id) }
}

/** Server-side revalidation of a client-submitted provenance edit. */
export function validateProvenancePayload(input: {
  text: string
  goalSources?: readonly GoalSourceRange[]
  explicitInstructions?: readonly ExplicitInstructionRecord[]
  candidates: readonly ProvenanceCandidate[]
  projectId?: string
  imageOffsets?: readonly number[]
}) {
  const result = validateCollaborationGoal(input)
  return {
    ok: result.ok,
    issues: result.ok ? [] : result.issues,
    snapshot: result.ok ? result.snapshot : undefined,
    ranges: result.ranges,
    expandedIds: result.ok ? result.expandedIds : [],
  }
}

export function collaborationLimitsForProvenance() {
  return collaborationDefaults
}

/** Re-evaluate only server-approved records. Never rescan an edited goal for implicit commands. */
export async function selectedSkills(store:Store, project:Run['project'], ids:string[], stages:readonly StageSnapshot[]=[],apiFiles?:boolean) {
  if(!ids.length)return []
  const catalog=new SkillCatalog()
  const available=await catalog.forProject(store,project)
  const chosen=available.filter(skill=>skill.enabled && ids.includes(skill.id))
  return Promise.all(chosen.map(async skill=>{
    const data=await catalog.content(store,skill.id)
    if(!data)throw new Error('Skill unavailable')
    return {...skill,revisionHash:createHash('sha256').update(data.content).digest('hex'),
      pathReadable:skillReadableForStages(project,stages,skill,apiFiles)}
  }))
}

/** Validated collaboration instruction snapshot for an explicit source and goal text. */
export async function sourceInstructionSnapshot(input: TaskSourceSnapshotInput) {
  const { store, source, text, images, project, stages, apiFiles } = input
  if (!text) return undefined
  const ids=source.explicitInstructions.filter(r=>r.kind==='skill').map(r=>r.instructionId)
  const skills=await selectedSkills(store,project,ids,stages,apiFiles).catch(()=>[])
  const result = validateCollaborationGoal({
    text, goalSources: source.goalSources, explicitInstructions: source.explicitInstructions,
    allowUnknownText:true,candidates: [...store.listConfig('instructions'),...skills],
    projectId: project.id, imageOffsets: images.map(image=>image.offset),
  })
  return result.ok ? result.snapshot : undefined
}

/** Collaboration implementation of the public task source policy consumed by the run core. */
export const collaborationTaskSourcePolicy: TaskSourcePolicy = {
  snapshot: sourceInstructionSnapshot,
  rewrite(source, before, after) {
    return { ...source, goalSources: remapText(before, after, source.goalSources), explicitInstructions: [] }
  },
  derive(source) {
    return { ...source, goalSources: [], explicitInstructions: [] }
  },
  initial({ id, revision }) {
    return { requestId: id, version: revision, goalSources: [], explicitInstructions: [] }
  },
  followup: plainInstructionSnapshot,
}

export async function reviewedSnapshot(store: Store, run: Run,
  text = run.goal, images: readonly {offset:number}[] = run.goalImages ?? []) {
  if (!run.collaboration || !text || text !== run.goal) return undefined
  return sourceInstructionSnapshot({
    store, source: run.collaboration, text, images: [...images], project: run.project, stages: run.stages, apiFiles: run.apiFiles,
  })
}
