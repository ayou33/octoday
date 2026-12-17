import { tr } from '../i18n/index.ts'
import { Activity, AlertTriangle, CalendarClock } from 'lucide-react'
import type { PlanBriefing } from './plan-summary.ts'

const buckets = [
  { key: 'today', get label() { return tr('plans.today') }, get hint() { return tr('plans.today') } },
  { key: 'tomorrow', get label() { return tr('common.tomorrow') }, get hint() { return tr('common.tomorrow') } },
  { key: 'week', get label() { return tr('common.thisWeek') }, get hint() { return tr('common.thisWeek') } },
  { key: 'fiveWorkdays', get label() { return tr('common.period5Workdays') }, get hint() { return tr('common.withinFiveWorkingDays') } },
] as const

export function PlanBrief({ briefing }: { briefing: PlanBriefing }) {
  return <div className="plan-brief" aria-label={tr('common.scheduleOverview')}>
    <div className="plan-brief-group">
      <span className="plan-brief-label"><CalendarClock size={14} aria-hidden="true" />{tr('common.due')}</span>
      {buckets.map(({ key, label, hint }) => {
        const count = briefing.pending[key]
        return <a key={key} href="#/plans" className={`plan-brief-item${count ? ' has-items' : ''}`}
          title={tr('plans.dueCount', { hint: hint, total: count })}><span>{label}</span><b>{count}</b></a>
      })}
    </div>
    <span className="plan-brief-sep" aria-hidden="true" />
    <a href="#/plans" className={`plan-brief-item plan-brief-active${briefing.active ? ' has-items' : ''}`} title={tr('plans.activeCount', { total: briefing.active })}>
      <span className="plan-brief-label"><Activity size={14} aria-hidden="true" />{tr('common.active')}</span><b>{briefing.active}</b>
    </a>
    <a href="#/plans" className={`plan-brief-item plan-brief-overdue${briefing.overdue ? ' has-items' : ''}`} title={tr('plans.overdueCount', { total: briefing.overdue })}>
      <span className="plan-brief-label"><AlertTriangle size={14} aria-hidden="true" />{tr('common.overdue')}</span><b>{briefing.overdue}</b>
    </a>
  </div>
}
