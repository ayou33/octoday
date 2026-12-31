import type { Run, RunSummary } from '../../shared/contracts.ts'
import type { DeliveryFilter } from '../../shared/task-review.ts'
import { linkedReviews, verificationBlockers } from './task-delivery.ts'

export function historyFacts(run: Pick<Run, 'id' | 'reviewItems' | 'attempts' | 'stages'>, blocked = verificationBlockers(run).length > 0) {
  const reviews = run.reviewItems?.map(item => ({ id: item.id, status: item.review?.status ?? 'pending' }))
  const verification = blocked || run.attempts.some(attempts => {
    const test = attempts.at(-1)?.test
    return test && test.code !== 0
  })
  return reviews?.length || verification ? { reviews, verification } : undefined
}

// Rows arrive newest-created first, the same order used by taskDelivery.
// Resolve review replacements independently from the most recently updated run.
export function matchesDelivery(rootId: string, rows: Pick<RunSummary, 'id' | 'updatedAt' | 'status' | 'archivedAt' | 'continuation' | 'deliveryFacts'>[], filter: DeliveryFilter) {
  const runs = rows.map(row => ({
    ...row, reviewItems: row.deliveryFacts?.reviews?.map(({ id, status }) => ({ id, text: '', review: { status } })),
  }))
  const root = runs.find(row => row.id === rootId)
  if (!root) return false
  const latest = runs.reduce((a, b) => a.updatedAt > b.updatedAt || a.updatedAt === b.updatedAt && a.id > b.id ? a : b)
  const resolve = linkedReviews(runs)
  const items = (root.reviewItems ?? []).map(item => resolve(root, item))
  if (filter === 'repair') return items.some(({ run }) => run.id !== rootId)
  if (filter === 'verification') return !!(root.deliveryFacts?.verification ||
    (!latest.continuation?.reviewItemId && latest.deliveryFacts?.verification) ||
    items.some(({ run }) => run.deliveryFacts?.verification))
  const states = items.map(({ run, current }) => run.status === 'succeeded' ? current.review?.status : undefined)
  return filter === 'passed' ? states.length > 0 && states.every(state => state === 'passed')
    : states.some(state => state === filter)
}
