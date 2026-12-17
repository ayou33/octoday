import { tr } from '../i18n/index.ts'
import type { PlanDates } from '../../shared/plans.ts'
import { Field } from '../components/ui.tsx'
import { DeliveryShortcuts } from './DeliveryShortcuts.tsx'
import { earliestDate, latestDate } from './plan-calendar.ts'

export function PlanDateFields({ startDate, endDate, endLabel = tr('components.endDate'), disabled, onStartChange, onEndChange }: PlanDates & {
  endLabel?: string; disabled?: boolean; onStartChange: (date: string) => void; onEndChange: (date: string) => void
}) {
  return <>
    <div className="form-columns">
      <Field label={tr('components.startDate')}><input type="date" value={startDate} onChange={event => onStartChange(event.target.value)}
        required min={earliestDate} max={latestDate} disabled={disabled} /></Field>
      <Field label={endLabel}><input type="date" value={endDate} onChange={event => onEndChange(event.target.value)}
        required min={startDate || earliestDate} max={latestDate} disabled={disabled} /></Field>
    </div>
    <DeliveryShortcuts value={endDate} earliest={startDate} disabled={disabled} onSelect={onEndChange} />
  </>
}
