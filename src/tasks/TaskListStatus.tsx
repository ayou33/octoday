import { Select } from '../components/Select.tsx'
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { request } from '../api.ts'
import { message } from '../components/ui.tsx'
import { executionStatusLabels, planStatusLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'

import type { RunStatus } from '../../shared/contracts.ts'
import { planStatuses, isPlanOverdue, localPlanDate } from '../../shared/plans.ts'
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

export function PlanStatusControl({ kind, id, name, status, endDate, refresh }: {
  kind: 'tasks' | 'iterations'; id: string; name: string; status: PlanStatus; endDate?: string; refresh: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function change(next: PlanStatus) {
    if (busy || next === status) return
    setBusy(true)
    setError('')
    try {
      await request(`/plans/${kind}/${encodeURIComponent(id)}/status`, 'PATCH', { status: next, expected: status })
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false); refresh() }
  }
  return <div>
    <span className="plan-status-control" aria-busy={busy}>
      <Select aria-label={tr('tasks.changePlanStatus', { name })} value={status} disabled={busy}
        onValueChange={value => void change(value as PlanStatus)}
        trigger={<><TaskScheduleStatus status={status} endDate={endDate} /><ChevronDown size={14} aria-hidden="true" /></>}
        options={planStatuses.map(value => ({ value, label: planStatusLabels[value] }))} />
    </span>
    {error && <small role="alert">{error}</small>}
  </div>
}

export function LatestExecutionStatus({ status, blocker, showLabel = false }: { status: RunStatus; blocker?: string; showLabel?: boolean }) {
  const value = <Status blocker={blocker} status={status} label={executionStatusLabels[status]} />
  return showLabel ? <span className="latest-execution-status"><span className="caption">{tr('plans.lastRun')}</span>{value}</span> : value
}
