import { tr } from '../i18n/index.ts'
import { deliveryDates, localPlanDate } from '../../shared/plans.ts'

export function DeliveryShortcuts({ value, earliest, disabled, onSelect }: {
  value?: string | null; earliest?: string; disabled?: boolean; onSelect: (date: string) => void
}) {
  const today = localPlanDate()
  const dates = deliveryDates(today)
  const options = [
    { label: tr('plans.sameDay'), date: dates.today, detail: tr('plans.dueToday') },
    { label: tr('projects.tomorrow'), date: dates.tomorrow, detail: tr('plans.dueTomorrow') },
    { label: tr('common.thisWeek'), date: dates.friday, detail: tr('plans.dueThisFriday') },
    { label: tr('plans.oneWeek'), date: dates.fifthWorkday, detail: tr('plans.dueInFiveWorkingDays') },
  ]
  return <div className="action-row" role="group" aria-label={tr('plans.dueDateShortcuts')}>
    {options.map(({ label, date, detail }) => <button key={label} type="button" className="button compact"
      title={`${detail} · ${date}`} disabled={disabled || (!!earliest && date < earliest)}
      aria-pressed={value === date} onClick={() => onSelect(date)}>{label}</button>)}
  </div>
}
