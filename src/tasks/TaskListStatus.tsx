import { executionStatusLabels } from '../../shared/contracts.ts'
import type { RunStatus } from '../../shared/contracts.ts'
import { isPlanOverdue, localPlanDate, planStatusLabels } from '../../shared/plans.ts'
import type { PlanStatus } from '../../shared/plans.ts'
import { PlanStatusIcon } from '../components/PlanStatusIcon.tsx'
import { Status } from '../components/ui.tsx'

export function TaskScheduleStatus({ status, endDate, today }: { status?: PlanStatus; endDate?: string; today?: string }) {
  const tone = !status ? undefined : endDate && isPlanOverdue({ status, endDate }, today ?? localPlanDate()) ? 'overdue' : status
  if (!tone) return <span className="task-schedule-status" data-status="unscheduled">未排期</span>
  return <span className="task-schedule-status" data-status={tone}>
    <PlanStatusIcon status={tone} />{tone === 'overdue' ? '已逾期' : planStatusLabels[tone]}
  </span>
}

export function LatestExecutionStatus({ status, blocker, showLabel = false }: { status: RunStatus; blocker?: string; showLabel?: boolean }) {
  const value = <Status blocker={blocker} status={status} label={executionStatusLabels[status]} />
  return showLabel ? <span className="latest-execution-status"><span className="caption">最近执行</span>{value}</span> : value
}
