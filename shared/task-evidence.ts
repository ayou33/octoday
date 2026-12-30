import type { Attempt, Resource } from './contracts.ts'
import type { PromptContextItem, PromptContextStatus } from './prompt-context.ts'
import type { ReviewItem } from './task-review.ts'
import type { MaterialAccess } from './task-quality.ts'

export type BasisPreviewStatus = PromptContextStatus | 'mixed'
export type BasisSubmittedStatus = PromptContextStatus | 'mixed' | 'missing'
export type BasisReadStatus = 'body' | 'recovered' | 'failed' | 'body_then_failed' | 'mixed' | 'reference' | 'none' | 'unknown'
export type BasisGapCode = 'preview_missing' | 'read_failed' | 'read_failed_after_body' | 'reference_only'
  | 'delivered_review_failed' | 'source_outdated' | 'source_retired' | 'source_missing'
export type BasisGap = { code: BasisGapCode; actionable: boolean; stage?: number; attempt?: number }
export type BasisAttempt = {
  stage: number; attempt: number; preview?: PromptContextItem; submitted?: PromptContextItem; reads: MaterialAccess[]
  known: boolean; body: boolean; failed: number; reference: number; read: BasisReadStatus
}
export type BasisSummary = {
  resourceId?: string
  preview?: BasisPreviewStatus
  submitted?: BasisSubmittedStatus
  submittedKnown: boolean
  read: BasisReadStatus
  readRecorded: boolean
  recovered: boolean
  attempts: BasisAttempt[]
  gaps: BasisGap[]
}

function aggregateStatus<T extends string>(values: T[]): T | 'mixed' | undefined {
  if (!values.length) return undefined
  return values.every(value => value === values[0]) ? values[0] : 'mixed'
}

function classifyRead(reads: MaterialAccess[]): BasisReadStatus {
  const body = reads.reduce((sum, item) => sum + item.body, 0)
  const failed = reads.reduce((sum, item) => sum + item.failed, 0)
  const reference = reads.reduce((sum, item) => sum + item.reference, 0)
  if (body > 0 && failed > 0) {
    const ordered = reads.filter(item => item.lastResult && typeof item.lastSeq === 'number')
      .sort((a, b) => b.lastSeq! - a.lastSeq!)
    if (ordered.length) return ordered[0].lastResult === 'body' ? 'recovered' : 'body_then_failed'
    const recovered = reads.some(item => item.recovered)
    const failedAfterBody = reads.some(item => item.failedAfterBody)
    if (recovered && failedAfterBody) return 'mixed'
    if (recovered) return 'recovered'
    if (failedAfterBody) return 'body_then_failed'
    // Legacy cumulative counters cannot establish which outcome came first.
    return 'mixed'
  }
  if (body > 0) return 'body'
  if (failed > 0) return 'failed'
  if (reference > 0) return 'reference'
  if (reads.length) return 'none'
  return 'unknown'
}

function readState(reads: MaterialAccess[]) {
  return classifyRead(reads)
}

function aggregateRead(rows: BasisAttempt[]): BasisReadStatus {
  let seenBody = false, seenFailure = false
  let last: 'body' | 'failed' | undefined
  let recorded = false, referenced = false
  for (const row of rows) {
    if (row.reads.length) recorded = true
    if (row.read === 'reference') referenced = true
    if (row.read === 'body') { seenBody = true; last = 'body' }
    else if (row.read === 'failed') { seenFailure = true; last = 'failed' }
    else if (row.read === 'recovered') { seenBody = true; seenFailure = true; last = 'body' }
    else if (row.read === 'body_then_failed') { seenBody = true; seenFailure = true; last = 'failed' }
    else if (row.read === 'mixed') { seenBody = true; seenFailure = true; last = undefined }
  }
  if (seenBody && seenFailure) {
    if (last === 'body') return 'recovered'
    if (last === 'failed') return 'body_then_failed'
    return 'mixed'
  }
  if (seenBody) return 'body'
  if (seenFailure) return 'failed'
  if (referenced) return 'reference'
  if (recorded) return 'none'
  return 'unknown'
}
export function analyzeResourceBasis({ attempts, resourceId, review, resource }: {
  attempts: Attempt[][]
  resourceId?: string
  review?: ReviewItem['review']
  // null means the source no longer exists or is not visible in the current catalog.
  resource?: Pick<Resource, 'factStatus'> | null
}): BasisSummary {
  if (!resourceId) return {
    submittedKnown: false, read: 'unknown', readRecorded: false, recovered: false, attempts: [], gaps: [],
    preview: undefined, submitted: undefined,
  }
  const key = 'resource:' + resourceId
  const rows: BasisAttempt[] = []
  const previewStatuses: PromptContextStatus[] = []
  const submittedStatuses: PromptContextStatus[] = []
  let submittedKnown = false
  attempts.forEach((stageAttempts, stage) => {
    stageAttempts.forEach((attempt, index) => {
      const number = attempt.number ?? index + 1
      const preview = attempt.promptContext?.preview?.items.find(item => item.id === key)
      const submitted = attempt.promptContext?.submitted.items.find(item => item.id === key)
      const reads = (attempt.materialAccess ?? []).filter(item => item.id === key)
      const known = !!attempt.promptContext || reads.length > 0
      if (attempt.promptContext) submittedKnown = true
      if (preview) previewStatuses.push(preview.status)
      if (submitted) submittedStatuses.push(submitted.status)
      rows.push({ stage, attempt: number, preview, submitted, reads, known,
        body: reads.some(item => item.body > 0), failed: reads.reduce((sum, item) => sum + item.failed, 0),
        reference: reads.reduce((sum, item) => sum + item.reference, 0), read: readState(reads) })
    })
  })
  const read = aggregateRead(rows)
  const recovered = read === 'recovered'
  const preview = aggregateStatus(previewStatuses)
  const submitted = submittedKnown
    ? submittedStatuses.length ? aggregateStatus(submittedStatuses) : 'missing'
    : undefined
  const gaps: BasisGap[] = []
  const latestByStage = new Map<number, BasisAttempt>()
  for (const row of rows) latestByStage.set(row.stage, row)
  for (const row of latestByStage.values()) {
    if (row.preview && ['included', 'excerpt', 'reference', 'on-demand'].includes(row.preview.status)
      && (!row.submitted || ['omitted', 'excluded', 'removed'].includes(row.submitted.status))) {
      gaps.push({ code: 'preview_missing', actionable: true, stage: row.stage, attempt: row.attempt })
    }
  }
  if (read === 'failed') {
    const last = [...rows].reverse().find(row => row.failed > 0)
    gaps.push({ code: 'read_failed', actionable: true, ...(last && { stage: last.stage, attempt: last.attempt }) })
  } else if (read === 'body_then_failed') {
    const last = [...rows].reverse().find(row => row.failed > 0)
    gaps.push({ code: 'read_failed_after_body', actionable: true, ...(last && { stage: last.stage, attempt: last.attempt }) })
  }
  const hasSubmittedBody = submittedStatuses.some(status => status === 'included' || status === 'excerpt')
  const hasBody = ['body', 'recovered', 'body_then_failed', 'mixed'].includes(read)
  const submittedReference = submittedStatuses.some(status => status === 'reference' || status === 'on-demand')
  if (resource === null) gaps.push({ code: 'source_missing', actionable: true })
  else if (resource && (resource.factStatus === 'superseded' || resource.factStatus === 'invalid')) {
    gaps.push({ code: 'source_retired', actionable: true })
  }
  if (review?.status === 'failed') {
    if (review.cause === 'outdated') gaps.push({ code: 'source_outdated', actionable: true })
    else if (review.cause === 'unread' && !hasBody && read === 'failed') {
      // Keep the explicit read failure; do not add a second contradictory reference-only gap.
    } else if (review.cause === 'unread' && !hasBody && submittedReference) {
      gaps.push({ code: 'reference_only', actionable: true })
    } else if (review.cause !== 'addition' && (hasSubmittedBody || hasBody)) {
      gaps.push({ code: 'delivered_review_failed', actionable: true })
    }
  }
  return { resourceId, preview, submitted, submittedKnown, read, readRecorded: rows.some(row => row.reads.length > 0), recovered, attempts: rows, gaps }
}
