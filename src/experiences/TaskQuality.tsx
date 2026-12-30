import { tr, currentLocale } from '../i18n/index.ts'
import { causeLabels } from '../i18n/labels.ts'
import { StrategyDashboard } from './StrategyDashboard.tsx'
import { reviewCauses } from '../../shared/task-review.ts'
import { RefreshCw } from 'lucide-react'
import { DisclosureSummary } from '../components/ui.tsx'
import { useEffect, useState } from 'react'
import { read } from '../api.ts'
import type { QualityReport, RatioSummary } from '../../shared/task-quality.ts'

function rate(label: string, count: number, total: number) {
  return { label, value: total ? Math.round(count * 100 / total) + '%' : '', sample: count + ' / ' + total }
}

function average(label: string, total: number, count: number, unit: string) {
  return { label, value: count ? Math.round(total / count).toLocaleString(currentLocale().locale) + ' ' + unit : '', sample: count + ' ' + tr('experiences.times') }
}

export function TaskQuality({ projectId, iterationId }: { projectId: string; iterationId?: string }) {
  const [open, setOpen] = useState(false)
  const [version, refresh] = useState(0)
  const [report, setReport] = useState<QualityReport>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setFailed(false)
    setReport(undefined)
    const params = new URLSearchParams({ projectId, ...(iterationId && { iterationId }) })
    read<QualityReport>('/task-quality?' + params, controller.signal)
      .then(value => { if (!controller.signal.aborted) setReport(value) })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [projectId, iterationId, open, version])
  const metrics = report && [
    rate(tr('experiences.typePredictionCoverage'), report.inferred, report.goals),
    rate(tr('experiences.typeAgreement'), report.matched, report.predicted),
    rate(tr('experiences.firstManualPass'), report.firstPassed, report.firstReviewed),
    rate(tr('experiences.manualReviewCoverage'), report.reviewed, report.reviews),
    rate(tr('experiences.testPassRate'), report.passedTests, report.tests),
    rate(tr('experiences.keyContentReturned'), report.read, report.critical),
    average(tr('experiences.averagePreparation'), report.preparationMs, report.measured, tr('experiences.ms')),
    average(tr('experiences.averagePromptLength'), report.promptChars, report.measured, tr('experiences.characters')),
  ]
  const available = metrics?.filter(item => item.value)
  const missing = metrics?.filter(item => !item.value)
  return <details className="panel task-quality" onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{tr('experiences.taskQuality')}</DisclosureSummary>
    <div className="quality-body">
      <div className="quality-toolbar">
        <div className="quality-counts">
          {report?.tasks ? <>
            <span><b>{report.tasks}</b> {tr('experiences.records')}</span>
            <span><b>{report.chains}</b> {tr('experiences.taskChains')}</span>
            <span><b>{report.retries}</b> {tr('experiences.stageRetries')}</span>
            <span><b>{report.followups}</b> {tr('experiences.targetedFollowUps')}</span>
          </> : failed ? <span role="alert">{tr('experiences.failedToLoadAssessment')}</span> : <span role="status">{report ? tr('experiences.noExecutions') : tr('experiences.calculating')}</span>}
        </div>
        <button type="button" className="button compact" disabled={!report && !failed} onClick={() => refresh(n => n + 1)}>
          <RefreshCw size={14} aria-hidden="true" />{tr('experiences.refreshMetrics')} </button>
      </div>
      {!!report?.tasks && <>
        {!!available?.length && <dl className="quality-metrics">
          {available.map(({ label, value, sample }) => <div key={label}>
            <dt>{label}</dt><dd><strong>{value}</strong><span>{sample}</span></dd>
          </div>)}
        </dl>}
        {!!missing?.length && <p className="caption quality-empty">{tr('experiences.sampleUnavailable')} {missing.map(item => item.label).join('、')}</p>}
        {!!report.tracked && <p className="quality-counts">
          <span>{tr('experiences.stageAttempts')} {report.tracked} {tr('experiences.times')}</span><span>{tr('experiences.requirementConflicts')} {report.conflicts} {tr('experiences.times')}</span>
          <span>{tr('config.readFailed')} {report.failed} {tr('experiences.times')}</span><span>{tr('experiences.repeatedPageReads')} {report.repeatedPages} {tr('experiences.times')}</span>
        </p>}
      </>}
      {report?.strategy && <StrategyDashboard projectId={projectId} data={report.strategy} changed={setting =>
        setReport(current => current && { ...current, strategy: { ...current.strategy, setting } })} />}
      {!!report?.tasks && report.reuse && <details className="quality-notes reuse-metrics-details">
        <DisclosureSummary>{tr('experiences.reuseSection')}</DisclosureSummary>
        <div className="learning-results reuse-metrics">
          {([
            [tr('experiences.reuseRepeatedSupplement'), report.reuse.repeatedSupplement],
            [tr('experiences.reuseGoalOnly'), report.reuse.goalOnlyCompletion],
            [tr('experiences.reuseBasisReuse'), report.reuse.basisReuse],
            [tr('experiences.reuseDeliveredNotPassed'), report.reuse.deliveredNotPassed],
            [tr('experiences.reuseCorrectedRetest'), report.reuse.correctedRetest],
          ] as [string, RatioSummary][]).map(([label, metric]) => <div key={label}>
            <strong>{label}</strong>
            <small>{metric.denominator ? Math.round((metric.ratio ?? 0) * 100) + '%' : tr('experiences.reuseNoSample')}
              {' · '}{metric.numerator} / {metric.denominator} · {tr('experiences.reuseUnknownCount', { count: metric.unknown })}</small>
            <small>{tr('experiences.reuseSource', { source: metric.source })}</small>
          </div>)}
          {(() => {
            const metric = report.reuse.repeatedSupplement
            return <div className="reuse-repeated-detail">
              <strong>{tr('experiences.reuseRepeatedBasis')}</strong>
              <small>{tr('experiences.reuseRepeatedBreakdown', {
                known: metric.categories.known_omission, notFollowed: metric.categories.executor_not_followed,
                scope: metric.categories.wrong_scope, expired: metric.categories.expired,
                similar: metric.categories.similar_candidate, newRequirement: metric.categories.new_requirement,
                unknown: metric.categories.history_unknown,
              })}</small>
              <small>{tr('experiences.reuseRepeatedExcluded', { external: metric.excludedExternal, control: metric.excludedControl })}</small>
              <small>{tr('experiences.reuseRepeatedCandidates', { reliable: metric.reliableEvidence, similar: metric.similarCandidates })}</small>
            </div>
          })()}
          <div>
            <strong>{tr('experiences.reusePreparation')}</strong>
            <small>{report.reuse.preparation.measured
              ? tr('experiences.reusePreparationDetail', { meanMs: Math.round(report.reuse.preparation.meanMs ?? 0), meanChars: Math.round(report.reuse.preparation.meanChars ?? 0),
                measured: report.reuse.preparation.measured, attempts: report.reuse.preparation.attempts, unknown: report.reuse.preparation.unknown })
              : tr('experiences.reuseNoSample')}</small>
          </div>
          <div>
            <strong>{tr('experiences.reuseMaintenance')}</strong>
            <small>{tr('experiences.reuseMaintenanceUnknown')}</small>
          </div>
        </div>
        <p className="caption">{tr('experiences.reuseUnknownCount', { count: report.reuse.unknowns.length })} · {report.reuse.unknowns.join('、')}</p>
      </details>}
      {!!report?.tasks && report.outcomes && <details className="quality-notes">
        <DisclosureSummary>{tr('experiences.outcomesEvidenceAndFeedback')}</DisclosureSummary>
        {report.outcomes.linked ? <p>{tr('experiences.of')} {report.outcomes.linked} {tr('experiences.checksWithReferences')}{report.outcomes.delivered} {tr('experiences.receivedTextOrExcerptsAnd')} {report.outcomes.evidence} {tr('experiences.evidenceDeliveryHint')}</p> : <p>{tr('experiences.noChecksWithReferences')}</p>}
        <p>{tr('experiences.lessonFeedbackHelpful')} {report.outcomes.helpful} {tr('experiences.negativeFeedbackCount')} {report.outcomes.inapplicable} {tr('experiences.countedOncePerLessonPerTask')}</p>
        <p>{tr('experiences.manualLabels')} {reviewCauses.filter(key => report.outcomes.causes[key]).map(key =>
          causeLabels[key] + ' ' + report.outcomes.causes[key] + ' ' + tr('experiences.items')).join('、') || tr('experiences.noFailureCauses')}</p>
        {([2, 3] as const).map(version => {
          const group = report.outcomes.versions[version]
          return <p key={version}>{tr('experiences.policyV')}{version} · {group.tasks} {tr('experiences.tasks')}{group.retries} {tr('experiences.retryCount')} {group.first ? tr('experiences.firstReviewPass') + ' ' + group.passed + ' / ' + group.first + ' ' + tr('experiences.items') : tr('experiences.noInitialReviews')}</p>
        })}
        <p>{tr('experiences.policyComparisonHint')}</p>
      </details>}
      {!!report?.tasks && report.learning && <details className="quality-notes">
        <DisclosureSummary>{tr('experiences.learningOutcomes')} {report.learning.rules.length} {tr('experiences.lessonVersions')} {report.learning.materials.length} {tr('experiences.resources')}</DisclosureSummary>
        <p>{tr('experiences.readsAndRepeatedIssuesCountOnce')}</p>
        <div className="learning-results">
          <div><strong>{tr('experiences.failuresAndRetests')}</strong>
            {reviewCauses.map(cause => {
              const row = report.learning.outcomes[cause]
              return row && <div key={cause}>{causeLabels[cause]}<small>{tr('experiences.failedInitially')} {row.failed} {tr('experiences.reviewFollowUps')} {row.followups} {tr('experiences.nowPassing')} {row.corrected} {tr('experiences.items')}</small></div>
            })}
            {!Object.keys(report.learning.outcomes).length && <small>{tr('experiences.noInitialFailuresWithRecordedCauses')}</small>}
          </div>
          <div><strong>{tr('experiences.lessonsAndReviews')}</strong>
            {report.learning.rules.map(row => <div key={row.id + ':' + row.revision}>
              {row.label}<small>{tr('about.version')} {row.revision} · {row.tasks} {tr('experiences.lessonTaskCount')} {row.chains} {tr('experiences.taskChains')} {row.first ? ' ' + tr('experiences.lessonFirstPass') + ' ' + row.passed + ' / ' + row.first + ' ' + tr('experiences.items') : ' ' + tr('experiences.noInitialReview')}
                {row.cause && ' ' + tr('experiences.usedAlone') + causeLabels[row.cause] + tr('experiences.involved') + ' ' + row.repeated + ' ' + tr('experiences.similarChains')}</small>
            </div>)}
            {!report.learning.rules.length && <small>{tr('experiences.noUsageRecords')}</small>}
          </div>
          <div><strong>{tr('experiences.resourceUsage')}</strong>
            {report.learning.materials.map(row => <div key={row.id}>
              {row.label || tr('experiences.removedResource')}<small>{tr('experiences.contentRead')} {row.reads} {tr('experiences.chainsReadAndAccepted')} {row.passed} {tr('experiences.chainsMissed')} {row.missed} {tr('experiences.chains')}</small>
            </div>)}
            {!report.learning.materials.length && <small>{tr('experiences.noContentReadsOrMissedChecks')}</small>}
          </div>
        </div>
      </details>}
      {!!report?.goals && report.replay && <details className="quality-notes">
        <DisclosureSummary>{tr('experiences.replayTitle')}</DisclosureSummary>
        <p>{tr('experiences.classifiableGoalsChangedFrom')} {report.replay.oldInferred} {tr('experiences.to')} {report.inferred} {tr('experiences.outOf')} {report.goals} {tr('experiences.predictionsChangedFor')} {report.replay.changed} {tr('experiences.recordCountEnd')}</p>
        <p>{report.labeled ? <>{tr('experiences.across')} {report.labeled} {tr('experiences.recordsWithAssignedBuiltInTypes')} {report.replay.oldMatched} {tr('experiences.comparisonTo')} {report.matched}{tr('experiences.agreementGained')} {report.replay.gained} {tr('experiences.agreementLost')} {report.replay.lost} {tr('experiences.unclassifiedRecordsAreIncluded')}</> : tr('experiences.noAssignedBuiltInTypes')}</p>
        <p>{report.replay.readItems ? <>{tr('experiences.readSamplePrefix')} {report.replay.rankings} {tr('experiences.attemptsAnd')} {report.replay.readItems} {tr('experiences.resourcesReadTopFiveMatchesBy')} {report.replay.oldTop} {tr('experiences.comparisonTo')} {report.replay.newTop}。</> : tr('experiences.noComparableReads')}</p>
        <p>{tr('experiences.bothVersionsUseTheSameFirst')}</p>
      </details>}
      <details className="quality-notes">
        <DisclosureSummary>{tr('experiences.method')} {iterationId ? tr('experiences.thisIteration') : tr('experiences.projectWithIterations')}{tr('experiences.last100')}</DisclosureSummary>
        <p>{tr('experiences.samplingHint')}</p>
        <p>{tr('experiences.replayUsesTheFirst4000')}{report?.labeled ? tr('experiences.labeledCountPrefix') + ' ' + report.labeled + ' ' + tr('experiences.records') : tr('experiences.labeledCountSuffix')}{tr('experiences.typeAgreementHint')}</p>
        <p>{tr('experiences.reviewSampleHint')}{report?.reviews ? tr('experiences.including') + ' ' + report.passed + ' ' + tr('experiences.passed') : ''}{tr('experiences.passingTestsOnlyMeansExitCode')}</p>
        <p>{tr('experiences.preparationHint')}</p>
        <p>{tr('experiences.readCountingHint')}{report?.critical ? tr('experiences.another') + ' ' + report.sent + ' ' + tr('experiences.wereSentInFullAndMay') : ''}{tr('experiences.usageDisclaimer')}</p>
      </details>
    </div>
  </details>
}
