import { z } from 'zod'

const id = z.string().regex(/^[\w-]{1,128}$/)
const position = z.int().nonnegative().optional()
const detail = { id, offset: position }
const page = { cursor: z.string().min(1).max(512).optional(), limit: z.int().min(1).max(50).optional() }
const date = z.union([z.iso.date(), z.iso.datetime()])

export const historyToolSchemas = [
  z.strictObject({ tool: z.literal('list_project_runs'), ...page, query: z.string().trim().max(200).optional(),
    status: z.array(id).max(20).optional(), iterationId: id.optional(), executor: z.string().max(128).optional(),
    archived: z.boolean().optional(), from: date.optional(), to: date.optional() }),
  z.strictObject({ tool: z.literal('read_project_run'), ...detail }),
  z.strictObject({ tool: z.literal('read_project_run_events'), ...detail, after: position, through: position,
    stageIndex: position, attempt: position, kinds: z.array(z.enum(['state', 'system', 'input', 'turn', 'agent_text',
      'agent_item', 'test_output', 'test_result', 'audit'])).min(1).max(9).optional(), limit: z.int().min(1).max(200).optional() }),
  z.strictObject({ tool: z.literal('list_instructions'), ...page }),
  z.strictObject({ tool: z.literal('read_instruction'), ...detail }),
] as const

export const historyRequest = z.discriminatedUnion('tool', historyToolSchemas)
export type HistoryRequest = z.infer<typeof historyRequest>
export function isHistoryTool(name: string) {
  return historyToolSchemas.some(schema => schema.shape.tool.value === name)
}
