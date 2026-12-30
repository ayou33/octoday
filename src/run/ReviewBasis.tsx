import { tr } from '../i18n/index.ts'
import { causeLabels, promptContextLabels, reviewLabels } from '../i18n/labels.ts'
import type { Catalog, Run } from '../../shared/contracts.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import { analyzeResourceBasis, type BasisAttempt, type BasisGap, type BasisReadStatus, type BasisSubmittedStatus } from '../../shared/task-evidence.ts'
import { FoldChevron } from '../components/ui.tsx'
import { resourceHash } from '../routes.ts'

function attemptHref(runId: string, stage: number, attempt: number) {
  return `#/runs/${encodeURIComponent(runId)}?stage=${stage}&attempt=${attempt}&execution=context`
}

function resourceHref(run: Run, resourceId: string, resource?: Pick<import('../../shared/contracts.ts').Resource, 'iterationId'>) {
  return resourceHash(run.project.id, resource?.iterationId ?? run.iteration?.id, resourceId)
}

function readLabel(status: BasisReadStatus, submitted?: BasisSubmittedStatus) {
  if (status === 'body') return tr('run.basisReadBody')
  if (status === 'recovered') return tr('run.basisReadRecovered')
  if (status === 'failed') return tr('run.basisReadFailed')
  if (status === 'body_then_failed') return tr('run.basisReadBodyThenFailed')
  if (status === 'mixed') return tr('run.basisReadMixed')
  if (status === 'reference') return tr('run.basisReadReference')
  if (status === 'none') return tr('run.basisReadNone')
  return submitted === 'included' || submitted === 'excerpt' ? tr('run.basisReadNotNeeded') : tr('run.basisReadNoRecord')
}

function submittedLabel(status: BasisSubmittedStatus | undefined, known: boolean) {
  if (!known) return tr('run.basisNoEvidence')
  if (!status || status === 'missing') return tr('run.basisMissingSubmitted')
  if (status === 'mixed') return tr('run.basisSubmittedMixed')
  return promptContextLabels[status]
}

function gapLabel(gap: BasisGap) {
  return gap.code === 'preview_missing' ? tr('run.basisGapPreviewMissing')
    : gap.code === 'read_failed' ? tr('run.basisGapReadFailed')
    : gap.code === 'read_failed_after_body' ? tr('run.basisGapReadFailedAfterBody')
    : gap.code === 'reference_only' ? tr('run.basisGapReferenceOnly')
    : gap.code === 'delivered_review_failed' ? tr('run.basisGapDeliveredReviewFailed')
    : gap.code === 'source_outdated' ? tr('run.basisGapSourceOutdated')
    : gap.code === 'source_retired' ? tr('run.basisGapSourceRetired')
    : tr('run.basisGapSourceMissing')
}

function attemptReadLabel(row: BasisAttempt) {
  const summary = readLabel(row.read, row.submitted?.status)
  if (!row.reads.length) return summary
  const body = row.reads.reduce((sum, item) => sum + item.body, 0)
  const reference = row.reads.reduce((sum, item) => sum + item.reference, 0)
  const failed = row.reads.reduce((sum, item) => sum + item.failed, 0)
  return `${summary} · ${tr('run.basisReadStats', { body, reference, failed })}`
}

export function ReviewBasis({ run, item, catalog }: { run: Run; item: ReviewItem; catalog: Catalog }) {
  if (!item.resourceId) return null
  const resource = catalog.resources.find(entry => entry.id === item.resourceId) ?? null
  const basis = analyzeResourceBasis({ attempts: run.attempts, resourceId: item.resourceId, review: item.review, resource })
  const actionable = basis.gaps.filter(gap => gap.actionable)
  const sourceName = resource ? resource.name : tr('run.basisSourceMissing')
  const review = item.review
  return <div className="review-basis">
    <p className="caption review-basis-summary">
      {tr('run.basisTitle')} · {resource
        ? <a href={resourceHref(run, resource.id, resource)}>{sourceName}</a>
        : <span>{sourceName}</span>} · {submittedLabel(basis.submitted, basis.submittedKnown)} · {readLabel(basis.read, basis.submitted)}
    </p>
    {actionable.map((gap, index) => <p className="scope-note scope-conflict review-basis-gap" key={gap.code + index}>
      {gapLabel(gap)}
      {gap.stage !== undefined && gap.attempt !== undefined && !['delivered_review_failed', 'source_missing', 'source_outdated', 'source_retired'].includes(gap.code) && <>
        {' '}<a href={attemptHref(run.id, gap.stage, gap.attempt)}>{tr('run.basisOpenAttempt')}</a>
      </>}
    </p>)}
    <details className="review-basis-details">
      <summary>{tr('run.basisEvidenceDetails')}<FoldChevron /></summary>
      <div className="review-basis-body">
        {resource && <p className="caption"><a href={resourceHref(run, resource.id)}>{tr('run.basisOpenSource')}</a></p>}
        {basis.attempts.length ? <ul className="review-basis-attempts">
          {basis.attempts.map(row => <li key={`${row.stage}:${row.attempt}`}>
            <strong>{tr('run.basisAttemptLabel', { stage: run.stages[row.stage]?.name ?? row.stage + 1, attempt: row.attempt })}</strong>
            <dl className="review-basis-layers">
              <div><dt>{tr('run.basisLayerPreview')}</dt><dd>{row.preview ? promptContextLabels[row.preview.status]
                : basis.preview === undefined ? tr('run.basisNoEvidence') : tr('run.basisNoPreview')}</dd></div>
              <div><dt>{tr('run.basisLayerSubmitted')}</dt><dd>{row.submitted ? promptContextLabels[row.submitted.status]
                : row.known ? tr('run.basisMissingSubmitted') : tr('run.basisNoEvidence')}</dd></div>
              <div><dt>{tr('run.basisLayerRead')}</dt><dd>{attemptReadLabel(row)}</dd></div>
            </dl>
            <a className="run-evidence-action" href={attemptHref(run.id, row.stage, row.attempt)}>{tr('run.basisOpenAttempt')}</a>
          </li>)}
        </ul> : <p className="caption">{tr('run.basisNoAttempts')}</p>}
        <dl className="review-basis-layers review-basis-outcome">
          <div><dt>{tr('run.basisLayerOutcome')}</dt><dd>
            {review ? `${reviewLabels[review.status]}${review.cause ? ' · ' + causeLabels[review.cause] : ''}` : tr('run.basisNoEvidence')}
          </dd></div>
        </dl>
      </div>
    </details>
  </div>
}
