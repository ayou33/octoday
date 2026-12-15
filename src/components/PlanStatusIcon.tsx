import { AlertTriangle, Check, CircleDashed, Hammer } from 'lucide-react'
import type { PlanStatus } from '../../shared/plans.ts'

const icons = { planned: CircleDashed, 'in-progress': Hammer, done: Check, overdue: AlertTriangle }

export function PlanStatusIcon({ status, calendarEvent = false }: { status: PlanStatus | 'overdue'; calendarEvent?: boolean }) {
  const Icon = icons[status]
  const icon = <Icon className={`plan-status-icon${calendarEvent ? ' plan-event-icon' : ' plan-status-icon--standalone'}`}
    data-plan-status={status} size={12} aria-hidden="true" />
  if (status !== 'in-progress') return icon
  return <span className="plan-status-icon-active" aria-hidden="true">{icon}</span>
}
