import * as plans from '../../shared/plans.ts'
import { tr } from './index.ts'

export function planDateError(dates: plans.PlanDates) {
  return plans.planDateError(dates) ? tr('plans.invalidRange') : ''
}

export function planStartBlockedReason(item: { status: plans.PlanStatus }) {
  if (!plans.planStartBlockedReason(item)) return ''
  return item.status === 'done' ? tr('plans.alreadyDone') : tr('plans.alreadyStarted')
}

export function planCompleteBlockedReason(item: { status: plans.PlanStatus }) {
  if (!plans.planCompleteBlockedReason(item)) return ''
  return item.status === 'done' ? tr('plans.alreadyDone') : tr('plans.notStarted')
}
