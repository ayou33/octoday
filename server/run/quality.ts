import { taskTypeDefinition } from '../../shared/context.ts'
import { taskFocus } from './task-focus.ts'
import type { Store } from '../storage/index.ts'
import { archivedRunParentSql } from '../storage/run-archive.ts'
import { accessReport } from '../../shared/task-quality.ts'
import type { QualityReport } from '../../shared/task-quality.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import type { Attempt } from '../../shared/contracts.ts'

// Project only the evidence fields. Large answers, system prompts and original resources stay in SQLite.
export function taskQuality(store: Store, projectId: string, iterationId?: string) {
  const report: QualityReport = { tasks: 0, chains: 0, tracked: 0, firstReviewed: 0, firstPassed: 0, reviews: 0,
    reviewed: 0, passed: 0, followups: 0, retries: 0, critical: 0, read: 0, sent: 0, failed: 0, tests: 0,
    passedTests: 0, repeatedPages: 0, conflicts: 0, labeled: 0, predicted: 0, matched: 0,
    goals: 0, inferred: 0, preparationMs: 0, promptChars: 0, measured: 0 }
  const samples = store.db.prepare(`SELECT s.id, s.root_id, json_extract(r.json, '$.reviewItems') reviews,
    json_extract(r.json, '$.continuation.reviewItemId') followup, json_extract(r.json, '$.taskType') type,
    substr(json_extract(r.json, '$.goal'), 1, 4000) goal
    FROM run_summaries s JOIN runs r ON s.id = r.id
    WHERE s.archived = 0 AND s.project_id = ? ${iterationId ? 'AND s.iteration_id = ?' : ''}
    AND s.status IN ('succeeded','failed','interrupted','stopped') AND NOT ${archivedRunParentSql('s')}
    ORDER BY s.updated_at DESC, s.id DESC LIMIT 100`).all(projectId, ...(iterationId ? [iterationId] : []))
  report.tasks = samples.length
  report.chains = new Set(samples.map(row => row.root_id)).size
  const attempts = store.db.prepare(`SELECT json_extract(a.value, '$.materialAccess') reads,
    json_extract(a.value, '$.preparation.ms') ms, json_extract(a.value, '$.preparation.promptChars') chars,
    json_extract(a.value, '$.promptContext.submitted') submitted, json_extract(a.value, '$.test.code') code,
    json_type(a.value, '$.test') tested, a.key position
    FROM runs r, json_each(r.json, '$.attempts') stages, json_each(stages.value) a WHERE r.id = ?`)
  for (const row of samples) {
    if (typeof row.goal === 'string' && row.goal.trim()) {
      report.goals++
      const guess = taskFocus({ title: '', brief: '', goal: row.goal }).type
      if (guess) report.inferred++
      if (typeof row.type === 'string' && taskTypeDefinition(row.type)) {
        report.labeled++
        if (guess) report.predicted++
        if (guess === row.type) report.matched++
      }
    }
    if (row.followup) report.followups++
    for (const { review } of JSON.parse(String(row.reviews ?? '[]')) as ReviewItem[]) {
      report.reviews++
      if (review && review.status !== 'pending') report.reviewed++
      if (review?.status === 'passed') report.passed++
      if (!row.followup && review?.first) {
        report.firstReviewed++
        if (review.first === 'passed') report.firstPassed++
      }
    }
    for (const attempt of attempts.iterate(row.id)) {
      if (typeof attempt.ms === 'number' && typeof attempt.chars === 'number') {
        report.measured++
        report.preparationMs += attempt.ms
        report.promptChars += attempt.chars
      }
      if (attempt.position) report.retries++
      if (attempt.tested === 'object') {
        report.tests++
        if (attempt.code === 0) report.passedTests++
      }
      if (!attempt.reads || !attempt.submitted) continue
      report.tracked++
      const materialAccess: Attempt['materialAccess'] = JSON.parse(String(attempt.reads))
      const submitted = JSON.parse(String(attempt.submitted))
      if (submitted.items.some((item: { conflict?: boolean }) => item.conflict)) report.conflicts++
      for (const { item, reads, hasBody } of accessReport({ materialAccess, promptContext: { submitted } })) {
        if (item.critical) {
          report.critical++
          if (hasBody) report.read++
          if (item.status === 'included') report.sent++
        }
        for (const read of reads) {
          report.failed += read.failed
          if (read.pages.length) report.repeatedPages += read.body - read.pages.length
        }
      }
    }
  }
  return report
}
