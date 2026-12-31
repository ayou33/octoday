import { tr } from '../../i18n/index.ts'
import { executionStatusLabels } from '../../i18n/labels.ts'
import type { Run } from '../../../shared/contracts.ts'
import type { DeliverySummary } from '../log/delivery-summary.ts'

export function deliveryText(run: Run, summary: DeliverySummary) {
  const { checks, problem, failed, pending, total, passed, changed, changedStages } = summary
  const tests = checks.some(check => check.kind === 'test')
  const files = checks.some(check => check.kind === 'files')
  const verification = problem ? tr(problem.status === 'failed' ? 'run.verificationFailed'
    : problem.status === 'blocked' ? 'run.verificationBlocked' : 'run.manualCheckNeeded')
    : summary.missing ? tr('run.missingEvidence')
    : tests ? tr(files ? 'run.checkBothPassed' : 'run.checkTestsPassed')
    : files ? tr('run.checkFilesPassed') : !run.readOnly && changedStages ? tr('run.automaticVerificationOff') : undefined
  return [
    verification,
    failed.length ? tr('run.reviewFailedCount', { count: failed.length }) : undefined,
    pending.length ? tr('run.reviewPendingCount', { count: pending.length }) : undefined,
    passed ? tr('run.reviewPassedCount', { passed, total }) : undefined,
    changed ? tr('run.changedFiles', { count: changed }) : changedStages ? tr('run.changedStages', { count: changedStages }) : undefined,
    run.stages.length > 1 ? tr('run.outcomeStages', { count: summary.completed, total: run.stages.length }) : undefined,
  ].filter(Boolean).join(' · ')
}

export function DeliveryConclusion({ run, text }: { run: Run; text: string }) {
  return <section className="run-delivery-conclusion" aria-label={tr('run.outcomeTitle')}>
    <strong>{tr('run.outcomeTitle')}</strong>
    <span>{[executionStatusLabels[run.status], text].filter(Boolean).join(' · ')}</span>
  </section>
}
