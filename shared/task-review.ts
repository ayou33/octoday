import type { Attempt, StageSnapshot } from './contracts.ts'

export function parallelFileWarning(attempt?: Attempt) {
  if (attempt?.parallelRunIds?.length && attempt.fileChanges?.coverage === 'workspace') {
    return '并行期间的工作区变化无法确认归属，请人工核对。'
  }
}

export function retryableVerification(attempt: Attempt | undefined, stage: StageSnapshot | undefined) {
  const status = attempt?.acceptance?.status
  return status === 'blocked' || status === 'failed' || (status === 'unchecked' && stage?.acceptance === 'changes' && !!parallelFileWarning(attempt))
}

export const reviewCauses = ['missing', 'intent', 'outdated', 'unread', 'scope', 'verification', 'addition', 'other'] as const
export type ReviewCause = typeof reviewCauses[number]
export const causeLabels: Record<ReviewCause, string> = {
  missing: '遗漏需求', intent: '理解有误', outdated: '依据过期', unread: '未核对关键资料',
  scope: '修改范围过大', verification: '验证不足', addition: '新增需求', other: '其他原因',
}

export const deliveryFilters = ['verification', 'pending', 'failed', 'passed', 'repair'] as const
export type DeliveryFilter = typeof deliveryFilters[number]

export const reviewStatuses = ['pending', 'passed', 'failed'] as const
export type ReviewStatus = typeof reviewStatuses[number]
export const reviewLabels: Record<ReviewStatus, string> = { pending: '待确认', passed: '通过', failed: '未通过' }
export const maxReviewItems = 12
export const maxReviewRequirement = 600
export const maxReviewNote = 2000

export type ReviewEvidence = { stage: number; attempt: number } & ({ kind: 'files'; path: string } | { kind: 'test' })
export type ReviewItem = {
  id: string
  text: string
  resourceId?: string
  review?: { cause?: ReviewCause; first?: 'passed' | 'failed'; status: ReviewStatus; note?: string; evidence?: ReviewEvidence; screenshot?: true }
}

export function reviewImageId(itemId: string) { return `review-${itemId}` }

export type DeliveryItem = ReviewItem & {
  runId: string
  runStatus: import('./contracts.ts').RunStatus
}
export type TaskDelivery = {
  rootId: string
  items: DeliveryItem[]
  blockers: { runId: string; stage: number; attempt: number; name: string; message: string; kind: 'files' | 'test' | 'timeline' }[]
}

export function deliverySpansRuns(delivery: TaskDelivery, runId: string) {
  return delivery.rootId !== runId
    || delivery.items.some(item => item.runId !== runId)
    || delivery.blockers.some(blocker => blocker.runId !== runId)
}

export function showsChainDelivery(delivery: TaskDelivery, runId: string) {
  return (delivery.items.length > 0 || delivery.blockers.length > 0) && deliverySpansRuns(delivery, runId)
}

export function deliveryCounts(delivery: TaskDelivery) {
  return { remaining: delivery.items.filter(item => item.review?.status !== 'passed').length,
    total: delivery.items.length, blockedStages: delivery.blockers.length }
}

export function deliveryLabel(delivery: TaskDelivery) {
  const { remaining, total, blockedStages } = deliveryCounts(delivery)
  return [
    remaining ? `人工验收 · ${remaining} 项待处理` : total ? '人工验收全部通过' : '',
    blockedStages ? `${blockedStages} 个阶段需核对` : '',
  ].filter(Boolean).join(' · ')
}

export function deliveryPath(runId: string, itemId?: string, evidence?: ReviewEvidence | TaskDelivery['blockers'][number]) {
  const params = new URLSearchParams(evidence ? {
    execution: evidence.kind, stage: String(evidence.stage), attempt: String(evidence.attempt),
    ...('path' in evidence && { path: evidence.path }),
  } : { review: itemId ?? '1' })
  return `#/runs/${encodeURIComponent(runId)}?${params}`
}

export type TaskAttentionKind = 'approval' | 'reply' | 'advance' | 'review' | 'recovery' | 'failed' | 'blocked'
export type TaskAttention = {
  id: string
  runId: string
  title: string
  project: string
  projectId: string
  iteration?: string
  iterationId?: string
  stage?: string
  updatedAt: string
  kind: TaskAttentionKind
  detail?: string
  interactionId?: string
  reviewItemId?: string
  evidence?: TaskDelivery['blockers'][number]
  resolutionRevision?: number
  stopRevision?: number
}

export const attentionLabels: Record<TaskAttentionKind, string> = {
  approval: '等待审批', reply: '等待回复', advance: '等待放行', review: '待验收', recovery: '待恢复', failed: '执行失败', blocked: '执行受阻',
}

export function reviewAttentionId(runId: string, itemId: string) { return `${runId}:review:${itemId}` }

export function taskAttentionPath(item: Pick<TaskAttention, 'runId' | 'kind' | 'interactionId' | 'reviewItemId' | 'evidence'>) {
  if (item.kind === 'review' || item.evidence) return deliveryPath(item.runId, item.reviewItemId, item.evidence)
  const query = item.kind === 'recovery' ? 'recover=1'
    : item.kind === 'failed' || item.kind === 'blocked' ? 'execution=timeline' : `interaction=${encodeURIComponent(item.interactionId ?? '')}`
  return `#/runs/${encodeURIComponent(item.runId)}?${query}`
}

export const attentionPriority = { approval: 0, reply: 0, advance: 0, recovery: 1, failed: 1, blocked: 1, review: 2 } as const

export function failedStageCheck(run: import('./contracts.ts').Run) {
  if (run.status !== 'failed') return
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  if (!stage || !attempt || (!(attempt.test && attempt.test.code !== 0) && attempt.acceptance?.status !== 'failed')) return
  const test = attempt.test || stage.kind === 'test' || stage.acceptance === 'test'
  const files = stage.acceptance === 'changes' || attempt.fileChanges || attempt.acceptance?.files?.length
  return { stage: run.stageIndex, attempt: attempt.number, status: 'failed',
    kind: test ? 'test' : files ? 'files' : 'timeline' } as const
}
