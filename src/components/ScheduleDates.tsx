import { tr } from '../i18n/index.ts'
import type { ReactNode } from 'react'
import type { PlanDates } from '../../shared/plans.ts'

export function ScheduleDates({ startDate, endDate, children }: PlanDates & { children?: ReactNode }) {
  return <div className="schedule-dates">
    <span className="caption">{tr('components.schedule')}</span>
    <span><time dateTime={startDate}>{startDate}</time>{startDate !== endDate && <>
      {' ' + tr('components.to') + ' '}<time dateTime={endDate}>{endDate}</time>
    </>}</span>
    {children}
  </div>
}
