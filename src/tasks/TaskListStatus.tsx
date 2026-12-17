import { executionStatusLabels, planStatusLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'

import type { RunStatus } from '../../shared/contracts.ts'
import { isPlanOverdue, localPlanDate } from '../../shared/plans.ts'
import type { PlanStatus } from '../../shared/plans.ts'
import { PlanStatusIcon } from '../components/PlanStatusIcon.tsx'
import { Status } from '../components/ui.tsx'

export function TaskScheduleStatus({ status, endDate, today }: { status?: PlanStatus; endDate?: string; today?: string }) {
  const tone = !status ? undefined : endDate && isPlanOverdue({ status, endDate }, today ?? localPlanDate()) ? 'overdue' : status
  if (!tone) return <span className="task-schedule-status" data-status="unscheduled">{tr('plans.unscheduled')}</span>
  return <span className="task-schedule-status" data-status={tone}>
    <PlanStatusIcon status={tone} />{tone === 'overdue' ? tr('plans.overdue') : planStatusLabels[tone]}
  </span>
}

export function LatestExecutionStatus({ status, blocker, showLabel = false }: { status: RunStatus; blocker?: string; showLabel?: boolean }) {
  const value = <Status blocker={blocker} status={status} label={executionStatusLabels[status]} />
  return showLabel ? <span className="latest-execution-status"><span className="caption">{tr('plans.lastRun')}</span>{value}</span> : value
}
