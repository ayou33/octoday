import { factStatuses } from './facts.ts'
import { z } from 'zod'
import { goalImageTypes, maxGoalImageBytes, maxGoalImages } from './goal-images.ts'

import { approvalModes, engineProviders } from './engines.ts'
import { continuationModes } from './continuations.ts'
import { maxPlanWorkbookBytes, planMarkLabelMax, planMarkStyles, planPostponementNoteMax, planStatuses } from './plans.ts'
import { runFollowupMaxLength } from './contracts.ts'
import { agentGuideModes, agentGuideTextLimit } from './agent-guides.ts'
import { maxOptimizationInput } from './prompt-optimizer.ts'
import { maxProjectIconBytes, normalizeProjectEmoji, projectIconTypes } from './project-icons.ts'
import { maxReviewItems, maxReviewNote, maxReviewRequirement, reviewCauses, reviewStatuses } from './task-review.ts'
import { instructionBodyMaxLength, instructionDescriptionMaxLength, instructionError, instructionNameMaxLength, instructionScopes } from './instructions.ts'
import { browserFieldNamePattern, browserContentSelectorPattern, browserSubmitTextPattern } from './web-login.ts'
const modes = ['agent', 'plan', 'ask'] as const
const name = z.string().trim().min(1, '请输入名称').max(150)
export const runTitleSchema = z.object({ title: name })
export const runFollowupSchema = z.object({
  text: z.string().trim().min(1, '请输入引导指令').max(runFollowupMaxLength),
  delivery: z.enum(['current', 'next']).optional(),
  target: z.object({ stageIndex: z.number().int().nonnegative(), attempt: z.number().int().positive(),
    turn: z.number().int().positive().optional() }).optional(),
})
const id = z.string().min(1).max(100)
const path = z.string().trim().min(1).max(1000).refine(value => !value.includes('\0'))
const notes = z.string().max(100_000)
const agentGuideOptions = {
  mode: z.enum(agentGuideModes),
  share: z.enum(['local', 'shared']).default('shared'),
}
export const agentGuideWriteSchema = z.union([
  z.object({ ...agentGuideOptions, text: z.string().trim().min(1, '请输入 Agent 指引').max(agentGuideTextLimit), path: z.never().optional() }),
  z.object({ ...agentGuideOptions, path, text: z.never().optional() }),
]).nullable()
const agentGuide = agentGuideWriteSchema.optional()
const projectContext = z.object({ scope: notes, conventions: notes, constraints: notes, validation: notes }).partial()
const taskContext = z.object({ scope: notes, requirements: notes, constraints: notes, references: notes, output: notes }).partial()
export const agentPromptWriteSchema = z.object({
  text: z.string().max(500_000).refine(text => !!text.trim(), '请输入提示词').nullable(),
  revision: z.number().int().nonnegative().optional(),
})
const testCommand = z.object({ program: path, args: z.array(z.string().max(4000).refine(value => !value.includes('\0'))).max(100) })
export const planDateSchema = z.iso.date('请输入有效日期').refine(value => !value.startsWith('0000'), '请输入有效日期')
const planDateFields = z.object({ startDate: planDateSchema, endDate: planDateSchema })
export const planDatePatchSchema = planDateFields.partial().refine(dates => dates.startDate || dates.endDate, '请填写要修改的起止日期')
export const planDatesSchema = planDateFields
  .refine(item => item.startDate <= item.endDate, { path: ['endDate'], message: '结束日期不能早于开始日期' })
const postponementNote = z.string().trim().max(planPostponementNoteMax).optional()
const planScheduleFields = { status: z.enum(planStatuses), notes: notes.optional(), postponementNote }
export const planScheduleChangeSchema = planDateFields.extend({ ...planScheduleFields, name }).partial().strict()
export const planScheduleCreateSchema = planDatesSchema.safeExtend({ ...planScheduleFields, projectId: id, expectedStatus: z.enum(planStatuses).optional() }).strict()
export const taskScheduleSnapshotSchema = planDateFields.extend({
  ...planScheduleFields, status: planScheduleFields.status.optional(),
}).strict()
export const taskScheduleCreateSchema = planDatesSchema.safeExtend({
  ...planScheduleFields, status: planScheduleFields.status.optional(), projectId: id, expectedStatus: z.enum(planStatuses).optional(),
}).strict()
export const taskScheduleChangeSchema = planScheduleChangeSchema.extend({ expectedSchedule: taskScheduleSnapshotSchema.optional() })
export const planTaskCandidatesSchema = z.object({
  projectId: id, query: z.string().trim().max(200).optional(),
  cursor: z.string().regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\|[a-z0-9-]{1,100}$/i).optional(),
})
export const iterationWriteSchema = z.object({ projectId: id, name, description: notes.default(''), agentGuide,
  schedule: planDatesSchema.safeExtend(planScheduleFields).nullish(),
})
export const iterationActionSchema = z.enum(['activate', 'archive', 'restore'])
export const projectActionSchema = z.enum(['archive', 'restore'])
export const skillSourceCreateSchema = z.object({ path, projectId: id.nullish() })
export const skillSourceUpdateSchema = z.object({ enabled: z.boolean().optional(), projectId: id.nullish() })
  .refine(input => input.enabled !== undefined || input.projectId !== undefined, '请提供要修改的字段')
export const planReportSchema = planDatesSchema.safeExtend({
  projectId: id.optional(), iterationId: id.optional(), executorId: id.optional(), template: z.string().trim().min(1).max(40_000).optional(),
  summaryPrompt: z.string().trim().max(maxOptimizationInput).optional(),
  workbookTemplate: z.base64().min(4).max(4 * Math.ceil(maxPlanWorkbookBytes / 3)).optional(),
}).refine(input => !input.template || !input.workbookTemplate, '请选择一种任务总结模板')

export const configSchemas = {
  'plan-items': planDatesSchema.safeExtend({ ...planScheduleFields, name, notes: notes.default(''), order: z.number().int().nonnegative().optional() }),
  'plan-day-marks': z.object({ marks: z.array(z.object({
    label: z.string().trim().min(1, '请输入标记名称').max(planMarkLabelMax),
    style: z.enum(planMarkStyles), color: z.string().regex(/^#[0-9a-f]{6}$/i, '请选择有效的标记颜色'), notes: notes.optional(),
  })) }),
  projects: z.object({ name, directory: path, description: notes.default(''), context: projectContext.optional(), apiFiles: z.boolean().optional(),
    historyAccess: z.enum(['off', 'summary', 'records']).optional(), apiHistory: z.boolean().optional(),
    testCommand: testCommand.nullable().default(null), archivedAt: z.iso.datetime().optional(), agentGuide,
    icon: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('emoji'), emoji: z.string().trim().min(1).max(16)
        .transform((value, ctx) => {
          const emoji = normalizeProjectEmoji(value)
          if (!emoji) {
            ctx.addIssue({ code: 'custom', message: '请输入一个表情符号' })
            return z.NEVER
          }
          return emoji
        }) }),
      z.object({ kind: z.literal('image'), mimeType: z.enum(projectIconTypes),
        revision: z.number().int().positive().optional() }),
    ]).nullish() }),
  iterations: iterationWriteSchema.extend({ planStatus: z.enum(planStatuses).optional(), completedAt: z.iso.datetime().optional(), active: z.boolean().optional(), archivedAt: z.iso.datetime().optional() }),
  resources: z.object({
    module: name.optional(), tags: z.array(name).max(20).optional(), relatedIds: z.array(id).max(30).optional(),
    factKey: name.optional(), replacesId: id.optional(),
    factStatus: z.enum(factStatuses).optional(), critical: z.literal(true).optional(),
    projectId: id, iterationId: id.optional(), name, category: name, kind: z.enum(['url', 'text', 'file']),
    value: notes.refine(value => value.trim().length > 0, '请输入资源内容'), prompt: notes,
    fetch: z.boolean(), accountId: z.string(), apiShare: z.enum(['auto', 'on-demand', 'excluded']).optional(),
  }).refine(item => !item.factStatus || item.kind === 'text', '需求事实仅支持文本要素')
    .refine(item => !item.factKey || !!item.factStatus, '事实标识仅用于需求事实')
    .refine(item => !item.replacesId || item.factStatus === 'confirmed', '仅已确认事实可替代其他事实'),
  accounts: z.object({
    name, origin: z.url(), type: z.enum(['bearer', 'basic', 'header', 'form', 'browser']),
    webLogin: z.object({
      login: z.union([z.literal(''), z.url().max(2048)]).default(''),
      submit: z.union([z.literal(''), z.url().max(2048)]).default(''),
      target: z.url().max(4096), marker: z.string().trim().max(160).default(''),
      detailPath: z.string().trim().max(256).optional(),
      rules: z.object({
        usernameField: z.string().trim().max(64).refine(value => browserFieldNamePattern.test(value), '请输入有效的输入框 name').optional(),
        passwordField: z.string().trim().max(64).refine(value => browserFieldNamePattern.test(value), '请输入有效的输入框 name').optional(),
        submitText: z.string().trim().max(80).refine(value => browserSubmitTextPattern.test(value), '请输入提交按钮文字').optional(),
        contentSelector: z.string().trim().max(160).refine(value => browserContentSelectorPattern.test(value), '请输入受限的正文区域选择器').optional(),
      }).optional(),
    }).optional(),
    credentialSource: z.enum(['environment', 'saved']).optional(), secretEnv: z.string().max(100).default(''),
    username: z.string().max(200), header: z.string().max(100), usage: notes.default(''),
  }),
  engines: z.object({
    name, provider: z.enum(engineProviders), executable: z.string().trim().max(1000).refine(value => !value.includes('\0')),
    model: z.string().trim().max(200), effort: z.string().trim().min(1).max(100).optional(), mode: z.enum(modes), approvalMode: z.enum(approvalModes).optional(),
    inferenceLocation: z.enum(['cloud', 'local']).optional(),
  }),
  instructions: z.object({
    name: z.string().trim().min(1, '请输入指令名称').max(instructionNameMaxLength, `指令名称最多 ${instructionNameMaxLength} 个字符`),
    description: z.string().trim().max(instructionDescriptionMaxLength, `指令说明最多 ${instructionDescriptionMaxLength} 个字符`).default(''),
    body: z.string().trim().min(1, '请输入提示词正文').max(instructionBodyMaxLength, `提示词正文最多 ${instructionBodyMaxLength} 个字符`),
    scope: z.enum(instructionScopes),
    projectId: id.optional(),
    enabled: z.boolean().default(true),
    builtin: z.literal(true).optional(),
  }).superRefine((value, ctx) => {
    const error = instructionError(value)
    if (error) ctx.addIssue({ code: 'custom', message: error })
  }),
  templates: z.object({ name, description: notes, stages: z.array(z.object({
    name, kind: z.enum(['agent', 'test']), prompt: notes, engineId: z.string(), mode: z.enum(['', ...modes]).default(''),
    delegate: z.literal(true).optional(),
    resourceIds: z.array(id).max(100), allResources: z.boolean(), advance: z.enum(['auto', 'manual']),
    testCommand: testCommand.nullable(), analyzeTest: z.boolean(), acceptance: z.enum(['changes', 'test']).optional(),
  })).min(1).max(25) }),
}

export const accountWriteSchema = configSchemas.accounts.extend({ password: z.string().min(1).max(4000).optional() })

const projectIconImageContent = z.object({
  mimeType: z.enum(projectIconTypes),
  data: z.string().min(4).max(4 * Math.ceil(maxProjectIconBytes / 3)).base64(),
})
export const projectWriteSchema = configSchemas.projects.extend({ iconImage: projectIconImageContent.optional() })
  .superRefine((value, ctx) => {
    if (value.iconImage && value.icon?.kind !== 'image') {
      ctx.addIssue({ code: 'custom', path: ['icon'], message: '上传图片时请将图标设为图片' })
    }
    if (value.iconImage && value.icon?.kind === 'image' && value.iconImage.mimeType !== value.icon.mimeType) {
      ctx.addIssue({ code: 'custom', path: ['icon', 'mimeType'], message: '图标类型与图片内容不一致' })
    }
  })

const goalImageContentSchema = z.object({ mimeType: z.enum(goalImageTypes),
  data: z.string().min(4).max(4 * Math.ceil(maxGoalImageBytes / 3)).base64() })
const evidencePosition = { stage: z.number().int().nonnegative(), attempt: z.number().int().positive() }
export const taskReviewSchema = z.object({
  cause: z.enum(reviewCauses).optional(), correction: z.string().trim().min(1).max(600).optional(),
  revision: z.number().int().nonnegative(), status: z.enum(reviewStatuses), note: z.string().trim().max(maxReviewNote).optional(),
  evidence: z.discriminatedUnion('kind', [
    z.object({ ...evidencePosition, kind: z.literal('files'), path: z.string().min(1).max(32767) }),
    z.object({ ...evidencePosition, kind: z.literal('test') }),
  ]).optional(),
  screenshot: goalImageContentSchema.nullable().optional(),
})
export type TaskReviewWrite = z.infer<typeof taskReviewSchema>

const dispatchFields = z.object({
  collaborationSource: z.object({id,revision:z.number().int().nonnegative()}).optional(),
  requestId: z.uuid(), projectId: id, iterationId: id.nullish(), goal: notes.trim().min(1).optional(), title: name.optional(),
  workspaceDirectory: path.optional(),
  dueDate: planDateSchema.nullish(), planStartDate: planDateSchema.nullish(),
  goalImages: z.array(z.object({ id: z.uuid(), offset: z.number().int().min(0).max(100_000), content: goalImageContentSchema.optional() }))
    .max(maxGoalImages).refine(images => new Set(images.map(image => image.id)).size === images.length, '图片重复').optional(),
  reviewItems: z.array(z.object({ id: z.uuid(), resourceId: id.optional(), text: z.string().trim().min(1).max(maxReviewRequirement) })).max(maxReviewItems)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, '验收项重复').optional(),
  taskType: z.string().trim().max(100).optional(), details: taskContext.optional(), brief: notes.default(''),
  templateId: id.optional(), engineId: z.string().optional(), approvalMode: z.enum(approvalModes).optional(),
  apiFiles: z.boolean().optional(), apiExcluded: z.array(id).max(1000).optional(), extraResourceIds: z.array(id).max(1000).optional(),
  acceptance: z.enum(['changes', 'test']).optional(),
  readOnly: z.boolean().optional(),
  strongIsolation: z.boolean().optional(),
  firstReadOnly: z.literal(true).optional(),
  continuation: z.object({ parentId: id, mode: z.enum(continuationModes).default('auto'), turn: z.number().int().positive().safe().optional(),
    write: z.literal(true).optional(), implementation: z.literal(true).optional(), proposalId: z.string().min(1).max(160).optional(), reviewItemId: z.uuid().optional(), includeReviewScreenshot: z.literal(true).optional() })
    .refine(value => value.mode === 'fork' ? !!value.turn : !value.turn, { message: '请选择有效的分叉轮次' })
    .refine(value => !value.write || value.mode === 'handoff', { message: '切换为写入模式需要开启新会话' })
    .refine(value => !value.includeReviewScreenshot || !!value.reviewItemId, { message: '请选择截图所属的验收项' }).optional(),
  start: z.boolean().optional(),
})
export const draftSettingsSchema = dispatchFields.pick({
  readOnly: true, strongIsolation: true, brief: true, details: true, engineId: true, templateId: true, approvalMode: true, acceptance: true,
  apiFiles: true, apiExcluded: true, extraResourceIds: true, dueDate: true, planStartDate: true,
}).extend({ title: z.string().optional() })
export const draftPreviewSchema = dispatchFields.omit({ continuation: true, goalImages: true, firstReadOnly: true, start: true })
  .extend({ stage: z.number().int().min(0).max(24),
    goalImages: z.array(z.object({ id: z.uuid(), offset: z.number().int().min(0).max(100_000) })).max(maxGoalImages).optional() })
export const dispatchSchema = dispatchFields.refine(input => input.goal || input.title || input.goalImages?.length, { message: '请输入任务目标' })
export const launchCheckSchema = dispatchFields.pick({ goal: true, requestId: true, projectId: true, iterationId: true, workspaceDirectory: true,
  taskType: true, templateId: true, engineId: true, approvalMode: true, apiFiles: true, apiExcluded: true, extraResourceIds: true, acceptance: true, readOnly: true, strongIsolation: true, firstReadOnly: true })
