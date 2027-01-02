import { Select } from '../components/Select.tsx'
import { deliveryFilters } from '../../shared/task-review.ts'
import type { DeliveryFilter } from '../../shared/task-review.ts'
import { tr } from '../i18n/index.ts'

const deliveryLabels = {
  verification: 'tasks.deliveryVerification', pending: 'tasks.deliveryPending', failed: 'tasks.deliveryFailed',
  passed: 'tasks.deliveryPassed', repair: 'tasks.deliveryRepair',
} as const

export function DeliveryFilterSelect({ value, onChange }: {
  value: DeliveryFilter | ''; onChange: (value: DeliveryFilter | '') => void
}) {
  return <Select aria-label={tr('tasks.deliveryFilter')} value={value}
    onChange={event => onChange(event.target.value as DeliveryFilter | '')}>
    <option value="">{tr('tasks.deliveryAll')}</option>
    {deliveryFilters.map(key => <option key={key} value={key}>{tr(deliveryLabels[key])}</option>)}
  </Select>
}
