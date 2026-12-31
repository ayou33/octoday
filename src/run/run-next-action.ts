import { failedStageCheck } from '../../shared/task-review.ts'
import type { Run } from '../../shared/contracts.ts'
import type { DeliverySummary } from './log/delivery-summary.ts'

// Pending interactions, recovery and proposals already have dedicated controls.
export function nextAction(run: Run, summary: DeliverySummary, followups: Record<string, string> | undefined) {
  if (run.status === 'failed') {
    const check = failedStageCheck(run)
    if (check) return { kind: 'inspect', check } as const
  }
  if (run.status !== 'succeeded') return
  if (summary.problem) return { kind: 'inspect', check: summary.problem } as const
  const first = summary.failed[0] ?? summary.pending[0]
  if (!first) return
  const followup = followups?.[first.id]
  if (summary.failed.length === 1 && followup) return { kind: 'followup', id: followup } as const
  if (summary.failed.length === 1) return { kind: 'fix', item: first } as const
  return { kind: 'review', item: first } as const
}
