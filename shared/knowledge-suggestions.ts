import type { ExperienceStatus } from './project-experiences.ts'

export type KnowledgeScope = 'project' | 'iteration'
export type KnowledgeStoredType = 'practice' | 'preference' | 'fact' | 'decision'
export type KnowledgeSuggestedType = 'practice' | 'preference' | 'fact'

export type KnowledgeSuggestionClassification =
  | 'project_rule' | 'iteration_change' | 'reusable_practice' | 'one_time' | 'new_requirement'
  | 'external' | 'historical_decision' | 'business_fact' | 'unknown'

export type KnowledgeSuggestionKind =
  | 'repeated_requirement' | 'related_previous' | 'existing_knowledge' | 'conflict'
  | 'disabled_existing' | 'cross_iteration' | 'retired_existing'

export type KnowledgeSuggestionLifecycle =
  | 'first_seen' | 'existing_knowledge' | 'content_changed' | 'conflict' | 'handled'
  | 'only_once' | 'disabled' | 'retired' | 'scope_migration'

export type KnowledgeSuggestionScopeTransition =
  | 'project_wide' | 'same_iteration' | 'original_iteration' | 'cross_iteration' | 'to_project' | 'to_iteration'

export type KnowledgeSuggestionEvidence = {
  runId: string
  rootId: string
  title: string
  source: 'supplement' | 'followup' | 'goal' | 'correction' | 'review'
  text: string
  iterationId?: string
  iterationName?: string
  taskType?: string
  turnId?: string
  turnSeq?: number
  supplement?: number
  reviewItemId?: string
}

export type KnowledgeSuggestionExisting = {
  id: string
  text: string
  status: ExperienceStatus
  scope: 'project' | 'iteration' | 'global'
  knowledge: KnowledgeStoredType
  iterationId?: string
  iterationName?: string
  revision: number
  relation: 'similar' | 'conflict'
  retired?: true
  unavailableReason?: 'archived_iteration' | 'retired_fact' | 'missing_iteration'
}

export type KnowledgeSuggestion = {
  id: string
  fingerprint: string
  projectId: string
  iterationId?: string
  text: string
  trigger?: string
  kind: KnowledgeSuggestionKind
  classification: KnowledgeSuggestionClassification
  contentType: 'rule' | 'practice' | 'fact' | 'preference' | 'one_time' | 'new_requirement' | 'decision' | 'unknown'
  knowledge: KnowledgeSuggestedType
  suggestedScope: KnowledgeScope
  applicability: KnowledgeScope
  evidenceIterationIds: string[]
  originIterationId?: string
  originIterationName?: string
  currentIterationId?: string
  currentIterationName?: string
  targetIterationId?: string
  targetIterationName?: string
  requiresScopeConfirmation?: true
  scopeTransition: KnowledgeSuggestionScopeTransition
  lifecycle: KnowledgeSuggestionLifecycle
  evidence: KnowledgeSuggestionEvidence[]
  chainCount: number
  existing?: KnowledgeSuggestionExisting
  reason: string
}

export type KnowledgeSuggestionAction = 'save_project' | 'save_iteration' | 'update_existing' | 'ignore' | 'only_once'
export type KnowledgeSuggestionActionInput = {
  action: KnowledgeSuggestionAction
  fingerprint: string
  projectId: string
  iterationId?: string
  runId?: string
  expectedRevision?: number
  expectedExistingId?: string
  expectedExistingStatus?: ExperienceStatus
  expectedExistingIterationId?: string | null
  targetIterationId?: string
  scopeConfirmed?: boolean
}
export type KnowledgeSuggestionActionResult = {
  recorded?: true
  entry?: import('./project-experiences.ts').ExperienceEntryRef
  updated?: true
}

// Business facts are confirmed through the fact lifecycle; other knowledge types are active directly.
export function knowledgeClass(knowledge?: KnowledgeStoredType): 'fact' | 'active' {
  return knowledge === 'fact' ? 'fact' : 'active'
}

export function knowledgeTypesCompatible(existing: KnowledgeStoredType | undefined, suggested: KnowledgeSuggestedType) {
  return knowledgeClass(existing) === knowledgeClass(suggested)
}

export function suggestionContentScope(suggestion: Pick<KnowledgeSuggestion,
  'applicability' | 'originIterationId' | 'targetIterationId' | 'iterationId'>): { scope: KnowledgeScope; iterationId?: string } {
  if (suggestion.applicability === 'project') return { scope: 'project' }
  const iterationId = suggestion.originIterationId ?? suggestion.targetIterationId ?? suggestion.iterationId
  return { scope: 'iteration', ...(iterationId ? { iterationId } : {}) }
}

export function suggestedIterationTarget(suggestion: Pick<KnowledgeSuggestion,
  'applicability' | 'originIterationId' | 'targetIterationId' | 'iterationId' | 'currentIterationId'>) {
  return suggestion.applicability === 'iteration'
    ? suggestion.originIterationId ?? suggestion.targetIterationId ?? suggestion.iterationId
    : suggestion.currentIterationId ?? suggestion.iterationId
}

export type KnowledgeUpdateCompatibility = {
  compatible: boolean
  scopeCompatible: boolean
  typeCompatible: boolean
  existingScope: KnowledgeSuggestionExisting['scope']
  suggestedScope: KnowledgeScope
  existingKnowledge: KnowledgeStoredType
  suggestedKnowledge: KnowledgeSuggestedType
  existingIterationId?: string
  suggestedIterationId?: string
}

// Update only same-scope, same-kind knowledge. Widening, copying or changing knowledge kind uses explicit save paths.
export function knowledgeUpdateCompatibility(
  suggestion: Pick<KnowledgeSuggestion, 'applicability' | 'knowledge' | 'originIterationId' | 'targetIterationId' | 'iterationId'>,
  existing: Pick<KnowledgeSuggestionExisting, 'scope' | 'knowledge' | 'iterationId'>,
): KnowledgeUpdateCompatibility {
  const content = suggestionContentScope(suggestion)
  const scopeCompatible = existing.scope === content.scope
    && (content.scope === 'project' || (!!content.iterationId && existing.iterationId === content.iterationId))
  const typeCompatible = knowledgeTypesCompatible(existing.knowledge, suggestion.knowledge)
  return {
    compatible: scopeCompatible && typeCompatible,
    scopeCompatible, typeCompatible,
    existingScope: existing.scope, suggestedScope: content.scope,
    existingKnowledge: existing.knowledge, suggestedKnowledge: suggestion.knowledge,
    ...(existing.iterationId ? { existingIterationId: existing.iterationId } : {}),
    ...(content.iterationId ? { suggestedIterationId: content.iterationId } : {}),
  }
}

// Saving or copying iteration-limited content to another iteration or project-wide always needs explicit confirmation.
export function knowledgeScopeConfirmationRequired(
  suggestion: Pick<KnowledgeSuggestion, 'applicability' | 'originIterationId' | 'currentIterationId' | 'evidenceIterationIds'>,
  target: { scope: KnowledgeScope; iterationId?: string },
) {
  if (target.scope === 'project') return suggestion.applicability === 'iteration'
  if (!target.iterationId) return false
  if (suggestion.applicability === 'iteration') return target.iterationId !== suggestion.originIterationId
  return !!suggestion.currentIterationId && target.iterationId !== suggestion.currentIterationId
    && !suggestion.evidenceIterationIds.includes(target.iterationId)
}
