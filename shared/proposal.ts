import type { Interaction } from './contracts.ts'

// Only a whole, final proposal is actionable. Quoted examples and progress updates stay ordinary text.
export function proposalBody(text?: string) {
  if (!text) return
  const match = /^<(octoday-plan|proposed_plan)>([\s\S]*)<\/\1>$/.exec(text.trim())
  const body = match?.[2].trim()
  if (body && !/<\/?(?:octoday-plan|proposed_plan)>/.test(body)) return body
}

export function proposalApproval(item: Interaction) {
  if (item.type !== 'approval' || !item.detail?.trim()) return false
  if (item.purpose) return item.purpose === 'proposal'
  // Older Cursor snapshots predate the explicit purpose field.
  return item.choices?.length === 2 && item.choices.some(choice => choice.id === 'accepted')
    && item.choices.some(choice => choice.id === 'rejected')
}

export const proposalGuidance = '仅当用户要求先给实施方案并等待确认时，优先使用原生方案审批。没有原生审批时，将最终方案全文放在 <octoday-plan> 和 </octoday-plan> 之间，交接记录另附。普通答疑、进度清单和直接实施的任务不用此标记。'
