import { projectFields as projectDefinitions, taskFields as taskDefinitions, taskTypeGroups as typeGroups } from '../../shared/context.ts'
import { presetAssessInstruction, presetFixInstruction, presetReadyInstruction } from '../../shared/instructions.ts'
import { themeOptions as themes } from '../../shared/preferences.ts'
import { tr } from './index.ts'
import type { ResourceIssue } from '../../shared/facts.ts'

export const executionStatusLabels = {
  get saved() { return tr('common.notRun') },
  get queued() { return tr('common.queued') },
  get running() { return tr('common.running') },
  get waiting_input() { return tr('common.awaitingReply') },
  get waiting_approval() { return tr('common.awaitingApproval') },
  get waiting_stage() { return tr('common.awaitingRelease') },
  get stopping() { return tr('common.stopping') },
  get succeeded() { return tr('common.succeeded') },
  get failed() { return tr('common.executionFailed') },
  get stopped() { return tr('common.stopped') },
  get interrupted() { return tr('common.interrupted') }
} as const

export const inheritedArchiveLabels = {
  get project() { return tr('projects.archivedWithProject') },
  get iteration() { return tr('labels.archivedWithIteration') }
} as const

export const statusLabels = {
  get saved() { return tr('common.ready') },
  get queued() { return tr('common.queued') },
  get running() { return tr('common.running') },
  get waiting_input() { return tr('common.awaitingReply') },
  get waiting_approval() { return tr('common.awaitingApproval') },
  get waiting_stage() { return tr('common.awaitingRelease') },
  get stopping() { return tr('common.stopping') },
  get succeeded() { return tr('common.completed') },
  get failed() { return tr('common.failed') },
  get stopped() { return tr('common.stopped') },
  get interrupted() { return tr('common.interrupted') }
} as const

export const agentGuideModeLabels = {
  get 'with-elements'() { return tr('labels.guideAndResourcesAtThisLevel') },
  get 'guide-first'() { return tr('labels.preferGuide') }
} as const

export const attentionLabels = {
  get approval() { return tr('common.awaitingApproval') },
  get reply() { return tr('common.awaitingReply') },
  get advance() { return tr('common.awaitingRelease') },
  get review() { return tr('labels.pendingReview') },
  get recovery() { return tr('labels.recoveryNeeded') },
  get failed() { return tr('common.executionFailed') },
  get blocked() { return tr('common.blocked') }
} as const

export const causeLabels = {
  get missing() { return tr('labels.missingRequirement') },
  get intent() { return tr('labels.misunderstanding') },
  get outdated() { return tr('labels.outdatedReference') },
  get unread() { return tr('labels.keyResourceNotChecked') },
  get scope() { return tr('labels.scopeTooBroad') },
  get verification() { return tr('labels.insufficientVerification') },
  get addition() { return tr('labels.newRequirement') },
  get other() { return tr('labels.otherReason') }
} as const

export const reviewLabels = {
  get pending() { return tr('labels.pending') },
  get passed() { return tr('labels.passed') },
  get failed() { return tr('labels.failed') }
} as const

export const continuationLabels = {
  get auto() { return tr('labels.automatic') },
  get resume() { return tr('labels.continueSession') },
  get handoff() { return tr('labels.startANewSessionWithA') },
  get fork() { return tr('labels.branchFromThisTurn') }
} as const

export const experienceStatusLabels = {
  get pending() { return tr('labels.pending') },
  get active() { return tr('labels.enabled') },
  get dismissed() { return tr('labels.ignored') },
  get disabled() { return tr('labels.disabled') }
} as const

export const knowledgeLabels = {
  get practice() { return tr('labels.executionLessons') },
  get fact() { return tr('labels.businessFacts') },
  get preference() { return tr('labels.userPreferences') },
  get decision() { return tr('labels.pastDecisions') }
} as const

export const approvalLabels = {
  get manual() { return tr('common.askEachTime') },
  get 'auto-approve'() { return tr('common.allowAutomatically') },
  get 'auto-deny'() { return tr('common.denyAutomatically') }
} as const

export const planStatusLabels = {
  get planned() { return tr('common.planned') },
  get 'in-progress'() { return tr('common.active') },
  get done() { return tr('common.completed') }
} as const

export const factDescriptions = {
  get ordinary() { return tr('labels.ordinaryFactHint') },
  get confirmed() { return tr('labels.confirmedFactHint') },
  get pending() { return tr('labels.unconfirmedUseAsAReferenceOnly') },
  get conflict() { return tr('labels.conflictingFactHint') },
  get superseded() { return tr('labels.supersededFactHint') },
  get invalid() { return tr('labels.expiredFactHint') }
} as const

export const factLabels = {
  get confirmed() { return tr('labels.confirmed') },
  get pending() { return tr('labels.pending') },
  get conflict() { return tr('labels.conflicting') },
  get superseded() { return tr('labels.superseded') },
  get invalid() { return tr('labels.expired') }
} as const

export const promptContextLabels = {
  get included() { return tr('labels.contentIncludedInPrompt') },
  get excerpt() { return tr('labels.partialContentIncluded') },
  get reference() { return tr('labels.referenceIncludedInPrompt') },
  get 'on-demand'() { return tr('labels.availableOnDemand') },
  get excluded() { return tr('labels.outsideTaskScope') },
  get pending() { return tr('labels.determinedAtRuntime') },
  get unavailable() { return tr('labels.couldNotReadContent') },
  get inherited() { return tr('labels.inheritedContext') },
  get removed() { return tr('labels.agentNotifiedThatThisResourceIs') },
  get omitted() { return tr('labels.notIncludedInThePrompt') }
} as const

const projectDefinitionsKeys = {
  'scope': { label: 'common.scope', hint: 'common.featuresAndModulesInAndOut' },
  'conventions': { label: 'common.technologyAndConventions', hint: 'common.conventionsHint' },
  'constraints': { label: 'common.constraints', hint: 'common.constraintsHint' },
  'validation': { label: 'common.acceptanceAndVerification', hint: 'common.validationHint' },
} as const

export const projectFields = projectDefinitions.map(item => ({
  ...item,
  get label() { return tr(projectDefinitionsKeys[item.key].label) },
  get hint() { return tr(projectDefinitionsKeys[item.key].hint) },
}))

const taskDefinitionsKeys = {
  'scope': { label: 'tasks.scope', hint: 'tasks.pagesModulesOrApisInvolved' },
  'requirements': { label: 'tasks.requirements', hint: 'tasks.behaviorToImplementOrVerify' },
  'constraints': { label: 'tasks.constraints', hint: 'tasks.constraintsHint' },
  'references': { label: 'tasks.references', hint: 'tasks.linksProjectPathsOrStepsTo' },
  'output': { label: 'tasks.expectedOutput', hint: 'tasks.outputHint' },
} as const

export const taskFields = taskDefinitions.map(item => ({
  ...item,
  get label() { return tr(taskDefinitionsKeys[item.key].label) },
  get hint() { return tr(taskDefinitionsKeys[item.key].hint) },
}))

const themesKeys = {
  'auto': { label: 'common.system', hint: 'common.matchYourDevice' },
  'light': { label: 'common.light', hint: 'common.alwaysLight' },
  'dark': { label: 'common.dark', hint: 'common.alwaysDark' },
} as const

export const themeOptions = themes.map(item => ({
  ...item,
  get label() { return tr(themesKeys[item.value].label) },
  get hint() { return tr(themesKeys[item.value].hint) },
}))

export const taskTypeGroups = [
  { ...typeGroups[0], get label() { return tr('common.planningAndImplementation') } },
  { ...typeGroups[1], get label() { return tr('common.maintenanceAndVerification') } },
]

export const taskTypes = {
  requirements: {
    get label() { return tr('common.requirements') },
    get hint() { return tr('common.requirementsHint') }
  },
  feasibility: {
    get label() { return tr('common.feasibilityStudy') },
    get hint() { return tr('common.feasibilityHint') }
  },
  development: {
    get label() { return tr('common.featureDevelopment') },
    get hint() { return tr('common.buildAPageOrFeature') }
  },
  'business-change': {
    get label() { return tr('common.businessLogicChanges') },
    get hint() { return tr('common.businessChangeHint') }
  },
  design: {
    get label() { return tr('common.designImplementation') },
    get hint() { return tr('common.buildOrAdjustTheUiTo') }
  },
  integration: {
    get label() { return tr('common.apiIntegration') },
    get hint() { return tr('common.connectApisAndCheckDataAnd') }
  },
  migration: {
    get label() { return tr('common.porting') },
    get hint() { return tr('common.adaptFeaturesFromAnotherProject') }
  },
  bugfix: {
    get label() { return tr('common.bugFix') },
    get hint() { return tr('common.identifyAndFixAnIssue') }
  },
  refactor: {
    get label() { return tr('common.refactoring') },
    get hint() { return tr('common.refactorHint') }
  },
  verification: {
    get label() { return tr('common.testing') },
    get hint() { return tr('common.verificationHint') }
  }
} as const

export function taskTypeDefinition(type?: string) {
  return type && Object.hasOwn(taskTypes, type) ? taskTypes[type as keyof typeof taskTypes] : undefined
}
export const categoryLabels: Record<string, string> = {
  get '需求'() { return tr('projects.requirements') },
  get '设计'() { return tr('projects.design') },
  get '模板'() { return tr('projects.template') },
  get '参考'() { return tr('projects.reference') },
  get '接口'() { return tr('projects.api') },
  get '开发约定'() { return tr('projects.conventions') },
  get '规范'() { return tr('projects.standards') },
  get '测试'() { return tr('projects.tests') },
  get '验收'() { return tr('projects.acceptance') },
  get '发布与交付'() { return tr('projects.releaseAndDelivery') },
  get '其他'() { return tr('projects.other') }
}
export const elementTypeHints: Record<string, string | undefined> = {
  get '需求'() { return tr('projects.goalsBusinessRulesAndScope') },
  get '设计'() { return tr('projects.designHint') },
  get '模板'() { return tr('projects.templateHint') },
  get '参考'() { return tr('projects.referenceHint') },
  get '接口'() { return tr('projects.apiContractsUsageAndSampleData') },
  get '开发约定'() { return tr('projects.conventionsHint') },
  get '规范'() { return tr('projects.standardsHint') },
  get '测试'() { return tr('projects.testingHint') },
  get '验收'() { return tr('projects.acceptanceHint') },
  get '发布与交付'() { return tr('projects.releaseHint') }
}
export const categoryGroups = ['projects.requirementsAndDesign', 'projects.developmentAndIntegration', 'projects.verificationAndDelivery', 'projects.other'] as const

const builtinInstructionDescriptions: Record<string, { original: string; get label(): string }> = {
  [presetFixInstruction.name]: { original: presetFixInstruction.description, get label() { return tr('config.fixDescription') } },
  [presetAssessInstruction.name]: { original: presetAssessInstruction.description, get label() { return tr('config.assessDescription') } },
  [presetReadyInstruction.name]: { original: presetReadyInstruction.description, get label() { return tr('config.readyDescription') } },
}

export function instructionDisplayDescription(item: { name: string; description?: string; builtin?: boolean }) {
  const description = item.description ?? ''
  if (!item.builtin || !Object.hasOwn(builtinInstructionDescriptions, item.name)) return description
  const builtin = builtinInstructionDescriptions[item.name]!
  return description === builtin.original ? builtin.label : description
}

export function resourceIssueText(issue: ResourceIssue) {
  switch (issue.code) {
    case 'link_related_missing': return tr('projects.resourceIssueLinkRelatedMissing')
    case 'link_cycle': return tr('projects.resourceIssueLinkCycle')
    case 'link_not_fact': return tr('projects.resourceIssueLinkNotFact')
    case 'critical_retired': return tr('projects.resourceIssueCriticalRetired')
    case 'fact_conflict': return tr('projects.resourceIssueFactConflict')
    case 'missing_classification': return tr('projects.resourceIssueMissingClassification')
    case 'duplicate_content': return tr('projects.resourceIssueDuplicateContent', { name: issue.params?.name ?? '' })
    case 'same_name_different_fact': return tr('projects.resourceIssueSameNameDifferentFact')
    case 'similar_name_different_content': return tr('projects.resourceIssueSimilarNameDifferentContent', { name: issue.params?.name ?? '' })
  }
}

export function factNoteText(item: Pick<import('../../shared/contracts.ts').Resource, 'id' | 'factStatus'>, conflicts: Set<string>) {
  if (!item.factStatus) return ''
  if (conflicts.has(item.id)) return tr('projects.factNoteConflict')
  const status = item.factStatus
  const retired = status === 'superseded' || status === 'invalid'
  return tr('projects.factNotePrefix', { status: factLabels[status] })
    + (retired ? tr('projects.factNoteRetiredSuffix') : status === 'pending' ? tr('projects.factNotePendingSuffix') : '')
}
