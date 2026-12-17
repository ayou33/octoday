import { tr } from './index.ts'
import zh from './zh-CN/index.ts'
import type { TranslationKey } from './index.ts'

const prompts: Record<string, Extract<TranslationKey, `config.prompt${string}` | `config.variable${string}`>> = {
  'task-fresh': 'config.promptTaskFresh',
  'task-test': 'config.promptTaskTest',
  'task-resume': 'config.promptTaskResume',
  'task-guidance': 'config.promptTaskGuidance',
  'stage-guidance': 'config.promptStageGuidance',
  'image-guidance': 'config.promptImageGuidance',
  'task-delegation': 'config.promptTaskDelegation',
  'guide-precedence': 'config.promptGuidePrecedence',
  'experience-use': 'config.promptExperienceUse',
  'resource-guidance': 'config.promptResourceGuidance',
  'saved-output': 'config.promptSavedOutput',
  'resume-guidance': 'config.promptResumeGuidance',
  'type-custom': 'config.promptTypeCustom',
  'type-auto': 'config.promptTypeAuto',
  'handoff-guidance': 'config.promptHandoffGuidance',
  'api-agent': 'config.promptApiAgent',
  'test-analysis': 'config.promptTestAnalysis',
  'optimize-goal': 'config.promptOptimizeGoal',
  'optimize-agent': 'config.promptOptimizeAgent',
  'optimize-template': 'config.promptOptimizeTemplate',
  'plan-summary': 'config.promptPlanSummary',
  'experience-extract': 'config.promptExperienceExtract',
  'experience-scan': 'config.promptExperienceScan',
  'api-context-index': 'config.promptApiContextIndex',
  'local-context-index': 'config.promptLocalContextIndex',
  'api-guide-file': 'config.promptApiGuideFile',
  'local-guide-file': 'config.promptLocalGuideFile',
  'type-requirements': 'config.promptTypeRequirements',
  'type-development': 'config.promptTypeDevelopment',
  'type-business-change': 'config.promptTypeBusinessChange',
  'type-design': 'config.promptTypeDesign',
  'type-integration': 'config.promptTypeIntegration',
  'type-migration': 'config.promptTypeMigration',
  'type-bugfix': 'config.promptTypeBugfix',
  'type-refactor': 'config.promptTypeRefactor',
  'type-verification': 'config.promptTypeVerification',
  'type-feasibility': 'config.promptTypeFeasibility',
}

const variables: Record<string, Extract<TranslationKey, `config.prompt${string}` | `config.variable${string}`>> = {
  title: 'config.variableTitle',
  guides: 'config.variableGuides',
  experiences: 'config.variableExperiences',
  resourceGuide: 'config.variableResourceGuide',
  project: 'config.variableProject',
  iteration: 'config.variableIteration',
  index: 'config.variableIndex',
  evidence: 'config.variableEvidence',
  handoff: 'config.variableHandoff',
  artifacts: 'config.variableArtifacts',
  custom: 'config.variableCustom',
  previous: 'config.variablePrevious',
  missing: 'config.variableMissing',
  tests: 'config.variableTests',
  guidance: 'config.variableGuidance',
  execution: 'config.variableExecution',
  goal: 'config.variableGoal',
  analysis: 'config.variableAnalysis',
  resume: 'config.variableResume',
  delta: 'config.variableDelta',
  mode: 'config.variableMode',
  protocol: 'config.variableProtocol',
  stage: 'config.variableStage',
  path: 'config.variablePath',
  id: 'config.variableId',
}

export function promptLabel(item: { id: string; label: string }) {
  return Object.hasOwn(prompts, item.id) ? tr(prompts[item.id]) : item.label
}

export function promptVariables(fields: Record<string, string> = {}) {
  return Object.fromEntries(Object.entries(fields).map(([id, label]) =>
    [id, Object.hasOwn(variables, id) ? tr(variables[id]) : label]))
}

const pipelines = {
  'frontend-delivery': ['config.frontendDeliveryTitle', 'config.frontendDeliverySummary', 'config.frontendDeliveryScope', 'config.frontendDeliveryImplementation', 'config.frontendDeliveryTest'],
  'requirements-brief': ['config.requirementsBriefTitle', 'config.requirementsBriefSummary', 'config.requirementsBriefScope', 'config.requirementsBriefDelivery'],
  'issue-overview': ['config.issueOverviewTitle', 'config.issueOverviewSummary', 'config.issueOverviewScope', 'config.issueOverviewDelivery'],
  'issue-fix': ['config.issueFixTitle', 'config.issueFixSummary', 'config.issueFixScope', 'config.issueFixDelivery'],
  'issue-triage': ['config.issueTriageTitle', 'config.issueTriageSummary', 'config.issueTriageScope', 'config.issueTriageDelivery'],
  'implementation-plan': ['config.implementationPlanTitle', 'config.implementationPlanSummary', 'config.implementationPlanScope', 'config.implementationPlanDelivery'],
} as const

// Seeded templates are editable. Preserve renamed fields and user-authored stage names.
export function pipelineLabel(id: string, value: string, field: 'title' | 'summary' | number = 'title') {
  if (!Object.hasOwn(pipelines, id)) return value
  const keys = pipelines[id as keyof typeof pipelines]
  const key = keys[typeof field === 'number' ? field + 2 : field === 'title' ? 0 : 1]
  if (!key) return value
  const base = zh.config
  return value === base[key.slice(7) as keyof typeof base] ? tr(key) : value
}
