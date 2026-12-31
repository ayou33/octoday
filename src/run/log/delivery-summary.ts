import type { Run } from '../../../shared/contracts.ts'
import { runEvidence } from './run-summary.ts'

type Check = {
  stage: number
  attempt: number
  kind: 'test' | 'files' | 'timeline'
  status: 'passed' | 'failed' | 'blocked' | 'unchecked'
}

export function deliverySummary(run: Run) {
  const rows = runEvidence(run)
  const checks: Check[] = []
  for (const { stage, index, attempt, test } of rows) {
    const acceptance = attempt.acceptance?.status
    const testCheck = test.state !== 'not-configured'
    if (!testCheck && !stage.acceptance && (!acceptance || acceptance === 'unchecked')) continue
    const status = test.state === 'failed' || acceptance === 'failed' ? 'failed'
      : acceptance === 'blocked' ? 'blocked'
      : test.state === 'missing' || test.state === 'running' ? 'unchecked'
      : acceptance ?? (test.state === 'passed' ? 'passed' : 'unchecked')
    const fileCheck = stage.acceptance === 'changes' || attempt.fileChanges || attempt.acceptance?.files?.length
    checks.push({ stage: index, attempt: attempt.number, kind: testCheck ? 'test' : fileCheck ? 'files' : 'timeline', status })
  }
  const problem = checks.find(check => check.status === 'failed')
    ?? checks.find(check => check.status === 'blocked') ?? checks.find(check => check.status === 'unchecked')
  const items = run.reviewItems ?? []
  const failed = items.filter(item => item.review?.status === 'failed')
  const pending = items.filter(item => !item.review || item.review.status === 'pending')
  const changed = rows.filter(row => row.files.state === 'changed')
  return {
    checks, problem, failed, pending, total: items.length, passed: items.length - failed.length - pending.length,
    missing: run.status === 'succeeded' && rows.length !== run.stages.length,
    completed: rows.filter(row => row.attempt.status === 'succeeded').length,
    changed: changed.length === 1 && changed[0].files.state === 'changed' ? changed[0].files.total : undefined,
    changedStages: changed.length,
  }
}

export type DeliverySummary = ReturnType<typeof deliverySummary>
