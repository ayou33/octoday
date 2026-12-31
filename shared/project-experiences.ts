import type { Run } from './contracts.ts'
import type { z } from 'zod'
import type { experienceFeedbackSchema, experienceRuleSchema, experienceSourceSchema, experienceStatusSchema } from './project-experience-schemas.ts'

export const experienceTextLimit = 600
export const experiencePromptBudget = 1800
export const experiencePromptLimit = 8

export type ExperienceRule = z.infer<typeof experienceRuleSchema>
export type ExperienceStatus = z.infer<typeof experienceStatusSchema>
export type ExperienceFeedback = z.infer<typeof experienceFeedbackSchema>
export type ExperienceSource = z.infer<typeof experienceSourceSchema> & {
  title: string; text: string; rootId: string; iterationId?: string; taskType?: string; turn?: number; turnId?: string
  field?: 'input' | 'reply' | 'supplement'
  stage?: number; attempt?: number; supplement?: number
  reviewItemId?: string
  verification?: 'test' | 'acceptance' | 'reported'
}
export type ExperienceEntryRef = {
  id: string; projectId: string; iterationId?: string; revision: number; status: ExperienceStatus
  scope: 'project' | 'iteration' | 'global'
}
export type RememberResult = {
  status: ExperienceStatus
  entry: ExperienceEntryRef
  source?: { runId: string; turnId: string; field: 'input' | 'reply' | 'supplement'; stage?: number; attempt?: number; turn?: number; supplement?: number }
}
export type RememberConflict = { duplicate: true; existing: ExperienceEntryRef }
export type ReviewCorrectionReceipt = { created: boolean; entry?: ExperienceEntryRef; reviewItemId?: string }
export type ReviewExperienceLink = Pick<ProjectExperience, 'id' | 'status' | 'revision' | 'text' | 'projectId' | 'iterationId' | 'factResourceId'> & { reviewItemId: string }
export function recordedTaskType(run: Pick<Run, 'taskType' | 'attempts'>) {
  return run.taskType || run.attempts.flat().findLast(attempt => attempt.focus?.type)?.focus?.type || undefined
}

export type AppliedExperience = Pick<ExperienceRule, 'text'> & { id: string; revision: number; reason?: string }
export type ExperienceUse = {
  runId: string; title: string; revision: number; stage: number; attempt: number; at: string
  handling: import('./prompt-context.ts').PromptContextStatus | 'unknown'
  status: Run['status']; archived: boolean; feedback?: ExperienceFeedback
}
export type ExperienceUsePage = { items: ExperienceUse[]; next?: string }
export type LibraryExperience = ProjectExperience & {
  usage: { matched: number; sent: number; lastSent?: string; unavailableSource: boolean; records: number }
}
export type ProjectExperience = ExperienceRule & AppliedExperience & {
  projectId: string; sources: ExperienceSource[]; status: ExperienceStatus
  previousDecisions?: { text: string; replacedAt: string }[]
  removedSource?: true
  mergedInto?: string; factResourceId?: string
  guideNote?: string
  contentRevision?: number
  feedback: Record<ExperienceFeedback, number>
}

export type ExperienceSettings = {
  enabled: boolean; executorId: string; intervalHours: number; lookbackDays: number
  projects: { projectId: string; iterationId?: string; allowApi: boolean }[]
}
export type ExperienceScanState = {
  running: boolean; lastScan?: string; nextScan?: string; error?: string
}
export type ExperienceScanResult = { runs: number; created: number; more: boolean }
export type ExperiencePendingCount = { pending: number }
export type ExperienceOrigin = { turn?: string; scope: 'iteration' | 'project' | 'global'; taskType?: string }

export const knowledgeLabels = { practice: '执行经验', fact: '业务事实', preference: '用户偏好', decision: '历史决策' }

export const experienceStatusLabels: Record<ExperienceStatus, string> = {
  pending: '待确认', active: '已启用', dismissed: '已忽略', disabled: '已停用',
}
