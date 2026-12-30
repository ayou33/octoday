import { z } from 'zod'
import { experienceTextLimit } from './project-experiences.ts'

const id = z.string().min(1).max(100)
const condition = z.string().trim().min(1).max(150).optional()
export const experienceRuleSchema = z.object({
  knowledge: z.enum(['practice', 'fact', 'preference', 'decision']).optional(),
  module: condition, stageName: condition, trigger: condition, exclude: condition,
  text: z.string().trim().min(1, '请输入经验正文').max(experienceTextLimit),
  iterationId: id.optional(),
  taskType: z.string().trim().min(1).max(100).optional(),
})
export const memorySchema = experienceRuleSchema.pick({ text: true, trigger: true }).extend({
  knowledge: experienceRuleSchema.shape.knowledge.unwrap(),
  origin: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('project'), projectId: id }),
    z.object({ kind: z.literal('message'), runId: id, turnId: z.string().min(1).max(160),
      field: z.enum(['input', 'reply', 'supplement']), supplement: z.number().int().nonnegative().safe().optional(),
      scope: z.enum(['project', 'iteration']) }),
  ]),
})
export const experienceStatusSchema = z.enum(['pending', 'active', 'dismissed', 'disabled'])
export const experienceFeedbackSchema = z.enum(['helpful', 'inapplicable'])
export const experienceUpdateSchema = experienceRuleSchema.extend({
  status: experienceStatusSchema, revision: z.number().int().positive().safe(), global: z.boolean().optional(),
  projectId: id.optional(),
})
export const mergeSchema = z.object({
  revision: experienceUpdateSchema.shape.revision, otherId: id, otherRevision: experienceUpdateSchema.shape.revision,
  text: experienceRuleSchema.shape.text,
})
export const factDraftSchema = z.object({
  revision: experienceUpdateSchema.shape.revision, name: z.string().trim().min(1).max(150),
  factKey: condition, text: experienceRuleSchema.shape.text,
})
export const experienceSourceSchema = z.object({ runId: id, seq: z.number().int().positive().safe().optional() })

export const experienceSettingsSchema = z.object({
  enabled: z.boolean(), executorId: z.string().max(100), intervalHours: z.number().int().min(1).max(168),
  lookbackDays: z.number().int().min(1).max(90),
  projects: z.array(z.object({ projectId: id, iterationId: id.optional(), allowApi: z.boolean() })).max(100)
    .refine(items => new Set(items.map(item => item.projectId)).size === items.length, '每个项目只能配置一个扫描范围'),
})

export const experienceOriginSchema = z.object({
  turn: z.string().min(1).max(160).optional(), scope: z.enum(['iteration', 'project', 'global']), taskType: experienceRuleSchema.shape.taskType,
})
