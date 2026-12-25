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

// Allowlisted diagnostic codes: never derived by echoing error text or restricted content.
export const historyRestrictionReasons = [
  'history_summary_only', 'api_history_disabled', 'project_unavailable', 'local_experience_context',
  'guide_restricted', 'no_stage', 'resource_missing', 'resource_removed_from_stage',
  'authentication_required', 'stage_unselected', 'sharing_excluded',
] as const
export type HistoryRestrictionReason = typeof historyRestrictionReasons[number]

export const historyErrorCategories = [
  'stopped', 'timeout', 'auth_failed', 'permission_denied', 'process_start_failed', 'session_error', 'executor_failed',
] as const
export type HistoryErrorCategory = typeof historyErrorCategories[number]

export function classifyHistoryError(error: unknown, status?: string): HistoryErrorCategory {
  if (status === 'stopped' || status === 'interrupted') return 'stopped'
  const text = typeof error === 'string' ? error.slice(0, 4096) : ''
  if (/\b(?:timed?\s*out|timeout|deadline exceeded)\b|超时/i.test(text)) return 'timeout'
  if (/\b(?:401|403|unauthorized|unauthenticated|forbidden|authentication failed|invalid api key|not logged in|login required|sign in required)\b|未登录|认证失败|鉴权失败|登录失效/i.test(text)) return 'auth_failed'
  if (/\b(?:blocked by policy|policy violation|policy_block|permission denied|approval denied|rejected by user|access denied|sandbox denied)\b|权限不足|策略拦截|审批拒绝/i.test(text)) return 'permission_denied'
  if (/\b(?:ENOENT|spawn\s+\S+\s+(?:ENOENT|failed)|command not found|executable not found)\b|找不到可执行文件/i.test(text)) return 'process_start_failed'
  if (/\b(?:session\s+(?:expired|closed|missing|not found|invalid)|failed to (?:resume|load)\s+session|loadSession failed)\b|会话(?:已)?(?:失效|过期|不存在)|恢复会话失败/i.test(text)) return 'session_error'
  return 'executor_failed'
}
