import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Attempt, Iteration, Project, Run } from '../shared/contracts.ts'
import type { ReviewItem } from '../shared/task-review.ts'
import { Store } from '../server/storage/index.ts'
import { taskQuality } from '../server/run/quality.ts'
import { listProjectExperiences, remember, saveKnowledgeSuggestion, updateExperience } from '../server/project-experiences.ts'

// Chinese knowledge and supplement text stays Chinese to exercise CJK similarity and repeated-supplement metrics.
function fixture(t: test.TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Metrics project', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Refund iteration', description: '' })
  const otherIteration = store.saveIteration({ projectId: project.id, name: 'Login iteration', description: '' })
  const future = (offset = 5000) => new Date(Date.now() + offset).toISOString()
  function task(id: string, options: {
    createdAt?: string; startedAt?: string | null; iteration?: Iteration; supplements?: string[]
    delivered?: { id: string; revision: number; text?: string }[]; attempts?: Attempt[][]; reviews?: ReviewItem[]
  } = {}) {
    const createdAt = options.createdAt ?? future()
    const targetIteration = options.iteration ?? iteration
    const startedAt = options.startedAt === undefined ? createdAt : options.startedAt
    const attempt = {
      number: 1, status: 'succeeded' as const,
      ...(startedAt === null ? {} : { startedAt }),
      ...(options.delivered ? { projectExperiences: options.delivered.map(item => ({ ...item, text: item.text ?? '' })) } : {}),
    } as unknown as Attempt
    const run = {
      id, title: id, brief: '', goal: '核对退款流程', templateName: '', project: project as Project,
      iteration: targetIteration, createdAt, updatedAt: createdAt, status: 'succeeded' as const,
      started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
      ...(options.reviews ? { reviewItems: options.reviews } : {}),
      attempts: options.attempts ?? [[attempt]],
    }
    store.saveRun(run as unknown as Run)
    for (const text of options.supplements ?? []) store.append(run as unknown as Run, 'turn', 'supplement', { text })
    return run
  }
  const addKnowledge = (text: string, options: { iterationId?: string; scope?: 'project' | 'iteration' } = {}) => saveKnowledgeSuggestion(store, {
    projectId: project.id, text, knowledge: 'preference', scope: options.scope ?? 'project', sources: [],
    ...(options.iterationId ? { iterationId: options.iterationId } : {}),
  }).entry
  const setRevisionTime = (id: string, revision: number, changedAt: string) =>
    store.db.prepare('UPDATE project_experience_revisions SET changed_at = ? WHERE experience_id = ? AND revision = ?')
      .run(changedAt, id, revision)
  return { store, project, iteration, otherIteration, task, addKnowledge, setRevisionTime, future }
}

test('K20 saving knowledge does not rewrite the past: a first mention is not repeated, and only later tasks count as known omissions', t => {
  const f = fixture(t)
  const text = '退款以支付成功时间起算'
  const past = '2020-01-01T00:00:00.000Z'
  f.task('past', { createdAt: past, supplements: [text] })
  let report = taskQuality(f.store, f.project.id)
  assert.equal(report.reuse.repeatedSupplement.numerator, 0)
  assert.equal(report.reuse.repeatedSupplement.denominator, 1)
  assert.equal(report.reuse.repeatedSupplement.categories.new_requirement, 1)
  assert.equal(report.reuse.repeatedSupplement.basis, 'revision_history_as_of_task_start')

  f.addKnowledge(text)
  report = taskQuality(f.store, f.project.id)
  assert.equal(report.reuse.repeatedSupplement.numerator, 0, 'saving later must not turn a past first introduction into a repeated supplement')
  assert.equal(report.reuse.repeatedSupplement.denominator, 1)
  assert.equal(report.reuse.repeatedSupplement.categories.new_requirement, 1)
  assert.equal(report.reuse.repeatedSupplement.categories.known_omission, 0)

  const saved = listProjectExperiences(f.store, f.project.id)[0]
  f.task('future', { supplements: [text], delivered: [{ id: saved.id, revision: saved.revision, text }] })
  report = taskQuality(f.store, f.project.id)
  assert.equal(report.reuse.repeatedSupplement.numerator, 1)
  assert.equal(report.reuse.repeatedSupplement.denominator, 2)
  assert.equal(report.reuse.repeatedSupplement.categories.known_omission, 1, 'delivery alone without acceptance failure evidence stays conservative')
  assert.equal(report.reuse.repeatedSupplement.categories.executor_not_followed, 0)
  assert.equal(report.reuse.repeatedSupplement.reliableEvidence, 1)
})

test('K20 distinguishes control messages, first new requirements, similar candidates, and reliable evidence', t => {
  const f = fixture(t)
  const known = '以后每次退款前核对支付流水并记录摘要'
  const similar = '以后每次退款前核对支付流水并保存摘要'
  const entry = f.addKnowledge(known)
  f.task('control', { supplements: ['继续', '确认', '重试', 'ok'] })
  f.task('new', { supplements: ['新增导出退款明细字段'] })
  f.task('candidate', { supplements: [similar] })
  f.task('known', { supplements: [known] })
  const report = taskQuality(f.store, f.project.id)
  const metric = report.reuse.repeatedSupplement
  assert.equal(metric.excludedControl, 4)
  assert.equal(metric.denominator, 4)
  assert.equal(metric.numerator, 1)
  assert.equal(metric.categories.known_omission, 1)
  assert.equal(metric.categories.new_requirement, 1)
  assert.equal(metric.categories.similar_candidate, 1)
  assert.ok(metric.similarCandidates >= 1, 'loosely similar text is tracked separately')
  assert.equal(metric.reliableEvidence, 1, 'only reliable matches contribute evidence')
  assert.equal(metric.categories.history_unknown, 0)
  assert.ok(entry.id)
})

test('K20 distinguishes executor non-compliance, wrong scope, expired knowledge, and unknown history', t => {
  const f = fixture(t)
  const deliveredText = '提交前核对退款操作日志'
  const delivered = f.addKnowledge(deliveredText)
  f.task('not-followed', { supplements: [deliveredText], delivered: [{ id: delivered.id, revision: delivered.revision, text: deliveredText }],
    reviews: [{ id: 'review-not-followed', text: deliveredText, review: { first: 'failed', status: 'failed', cause: 'missing' } }] })
  f.task('omitted', { supplements: [deliveredText] })

  const scopedText = '本迭代退款先走人工复核'
  f.addKnowledge(scopedText, { iterationId: f.iteration.id, scope: 'iteration' })
  f.task('wrong-scope', { iteration: f.otherIteration, supplements: [scopedText] })

  const expiredText = '退款前核对订单号'
  f.addKnowledge(expiredText)
  const item = listProjectExperiences(f.store, f.project.id).find(entry => entry.text === expiredText)!
  updateExperience(f.store, f.project.id, item.id, { ...item, status: 'disabled' })
  f.task('expired', { supplements: [expiredText] })

  let report = taskQuality(f.store, f.project.id)
  let metric = report.reuse.repeatedSupplement
  assert.equal(metric.categories.executor_not_followed, 1)
  assert.equal(metric.categories.known_omission, 1)
  assert.equal(metric.categories.wrong_scope, 1)
  assert.equal(metric.categories.expired, 1)
  assert.equal(metric.numerator, 2)
  assert.equal(metric.denominator, 4)
  assert.equal(metric.unknown, 0)

  const legacy = new Store(':memory:')
  t.after(() => legacy.close())
  const project = legacy.saveConfig('projects', { name: 'History project', directory: process.cwd(), description: '', testCommand: null })
  const iteration = legacy.saveIteration({ projectId: project.id, name: 'History iteration', description: '' })
  const futureTime = new Date(Date.now() + 5000).toISOString()
  const run = {
    id: 'legacy-run', title: 'legacy', brief: '', goal: '核对历史退款', templateName: '', project, iteration,
    createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z', status: 'succeeded' as const,
    started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [], attempts: [[{ number: 1, status: 'succeeded' as const, startedAt: '2020-01-01T00:00:00.000Z' }]],
  }
  legacy.saveRun(run as unknown as Run)
  legacy.append(run as unknown as Run, 'turn', 'supplement', { text: '退款历史流水核对' })
  const remembered = remember(legacy, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '退款历史流水核对' })
  legacy.db.prepare('DELETE FROM project_experience_revisions WHERE experience_id = ?').run(remembered.entry.id)
  legacy.db.prepare('UPDATE project_experiences SET updated_at = ? WHERE id = ?').run(futureTime, remembered.entry.id)
  const legacyReport = taskQuality(legacy, project.id)
  metric = legacyReport.reuse.repeatedSupplement
  assert.equal(metric.unknown, 1)
  assert.equal(metric.denominator, 0)
  assert.equal(metric.categories.history_unknown, 1)
  assert.ok(legacyReport.reuse.unknowns.includes('historical_experience_state_before_revision_history'))
  void report
})

test('K20 continuations and repeated runs in one chain count by independent task chain; external collaboration is excluded and scope is limited to the queried iteration', t => {
  const f = fixture(t)
  const text = '退款前核对支付流水'
  f.addKnowledge(text)
  const root = f.task('root', { supplements: [text] })
  const child = {
    id: 'child', title: 'child', brief: '', goal: '继续', templateName: '', project: f.project, iteration: f.iteration,
    createdAt: f.future(), updatedAt: f.future(), status: 'succeeded' as const, started: true, stageIndex: 0,
    stages: [], resources: [], accounts: [], pending: [], attempts: [[{ number: 1, status: 'succeeded' as const, startedAt: f.future() }]],
    continuation: { parentId: root.id, mode: 'handoff' as const },
  }
  f.store.saveRun(child as unknown as Run)
  f.store.append(child as unknown as Run, 'turn', 'supplement', { text })
  const external = {
    ...child, id: 'external', title: 'external', continuation: undefined,
    collaboration: { requestId: 'external', version: 1, goalSources: [], explicitInstructions: [] },
  }
  f.store.saveRun(external as unknown as Run)
  f.store.append(external as unknown as Run, 'turn', 'supplement', { text })
  const other = f.task('other-iteration', { iteration: f.otherIteration, supplements: [text] })
  const report = taskQuality(f.store, f.project.id, f.iteration.id)
  assert.equal(report.reuse.repeatedSupplement.denominator, 1)
  assert.equal(report.reuse.repeatedSupplement.numerator, 1)
  assert.equal(report.reuse.repeatedSupplement.totalChains, 2)
  assert.equal(report.reuse.repeatedSupplement.excludedExternal, 1)
  assert.equal(report.tasks, 3, 'iteration query excludes other iteration tasks; collaboration is excluded from reuse denominator')
  void other
})

test('K20 a saved task starting after knowledge was saved is judged by actual execution time, not task creation time', t => {
  const f = fixture(t)
  const text = '退款以支付成功时间起算'
  const entry = f.addKnowledge(text)
  f.task('saved-then-started', {
    createdAt: '2020-01-01T00:00:00.000Z',
    startedAt: f.future(10000),
    supplements: [text],
    delivered: [{ id: entry.id, revision: entry.revision, text }],
  })
  const metric = taskQuality(f.store, f.project.id).reuse.repeatedSupplement
  assert.equal(metric.numerator, 1)
  assert.equal(metric.denominator, 1)
  assert.equal(metric.categories.new_requirement, 0)
  assert.equal(metric.categories.known_omission, 1)
  assert.equal(metric.unknown, 0)
  assert.equal(metric.reliableEvidence, 1)
})

test('K20 start before knowledge was saved: knowledge did not exist at start, and later saves do not rewrite the past', t => {
  const f = fixture(t)
  const text = '退款前核对支付流水'
  const startedAt = '2020-01-02T00:00:00.000Z'
  f.task('started-before-save', { createdAt: '2020-01-01T00:00:00.000Z', startedAt, supplements: [text] })
  let metric = taskQuality(f.store, f.project.id).reuse.repeatedSupplement
  assert.equal(metric.numerator, 0)
  assert.equal(metric.denominator, 1)
  assert.equal(metric.categories.new_requirement, 1)
  assert.equal(metric.categories.known_omission, 0)
  assert.equal(metric.unknown, 0)
  f.addKnowledge(text)
  metric = taskQuality(f.store, f.project.id).reuse.repeatedSupplement
  assert.equal(metric.numerator, 0, 'saving later must not turn a task that started earlier into a repeated supplement')
  assert.equal(metric.denominator, 1)
  assert.equal(metric.categories.new_requirement, 1)
  assert.equal(metric.categories.known_omission, 0)
})

test('K20 delivery only on retry or continuation does not prove first-execution delivery and does not rewrite historical outcomes', t => {
  const f = fixture(t)
  const retryText = '退款前核对退款流水'
  const retryEntry = f.addKnowledge(retryText)
  const chainText = '退款前核对订单号'
  const chainEntry = f.addKnowledge(chainText)
  const lateText = '退款后自动通知用户'
  const lateEntry = f.addKnowledge(lateText)
  const retryStart = f.future(10000)
  const failure = (id: string, text: string): ReviewItem => ({ id, text, review: { first: 'failed', status: 'failed', cause: 'missing' } })
  f.task('retry-only-delivery', {
    createdAt: '2020-01-01T00:00:00.000Z',
    supplements: [retryText],
    reviews: [failure('review-retry', retryText)],
    attempts: [[
      { number: 1, status: 'succeeded', startedAt: retryStart },
      { number: 2, status: 'succeeded', startedAt: f.future(15000),
        projectExperiences: [{ id: retryEntry.id, revision: retryEntry.revision, text: retryText }] },
    ]],
  })
  const root = f.task('continuation-delivery', {
    createdAt: '2020-01-01T00:00:00.000Z',
    startedAt: retryStart,
    supplements: [chainText],
  })
  const child = {
    ...root, id: 'continuation-child', title: 'continuation-child', createdAt: f.future(12000), updatedAt: f.future(12000),
    continuation: { parentId: root.id, mode: 'handoff' as const },
    reviewItems: [failure('review-child', chainText)],
    attempts: [[{ number: 1, status: 'succeeded' as const, startedAt: f.future(16000),
      projectExperiences: [{ id: chainEntry.id, revision: chainEntry.revision, text: chainText }] }]],
  }
  f.store.saveRun(child as unknown as Run)
  f.task('late-retry', {
    createdAt: '2020-01-01T00:00:00.000Z',
    supplements: [lateText],
    reviews: [failure('review-late', lateText)],
    attempts: [[
      { number: 1, status: 'succeeded', startedAt: '2020-01-02T00:00:00.000Z' },
      { number: 2, status: 'succeeded', startedAt: f.future(17000),
        projectExperiences: [{ id: lateEntry.id, revision: lateEntry.revision, text: lateText }] },
    ]],
  })
  const metric = taskQuality(f.store, f.project.id).reuse.repeatedSupplement
  assert.equal(metric.numerator, 2)
  assert.equal(metric.denominator, 3)
  assert.equal(metric.categories.known_omission, 2)
  assert.equal(metric.categories.executor_not_followed, 0, 'later retry or continuation delivery must not prove first-execution delivery')
  assert.equal(metric.categories.new_requirement, 1)
  assert.equal(metric.unknown, 0)
})

test('K20 knowledge revisions are judged at actual execution time, and later edits do not rewrite the past', t => {
  const f = fixture(t)
  const v1 = '退款以支付成功时间起算'
  const v2 = '退款以签收时间起算'
  const entry = f.addKnowledge(v1)
  f.setRevisionTime(entry.id, 1, '2020-01-01T00:00:00.000Z')
  f.task('version-at-start', {
    createdAt: '2020-01-01T00:00:00.000Z',
    startedAt: '2020-01-02T00:00:00.000Z',
    supplements: [v1],
    delivered: [{ id: entry.id, revision: entry.revision, text: v1 }],
  })
  const current = listProjectExperiences(f.store, f.project.id).find(item => item.id === entry.id)!
  updateExperience(f.store, f.project.id, entry.id, { ...current, text: v2 })
  f.setRevisionTime(entry.id, 2, '2020-01-03T00:00:00.000Z')
  const updated = listProjectExperiences(f.store, f.project.id).find(item => item.id === entry.id)!
  f.task('version-after-update', {
    createdAt: '2020-01-03T00:00:00.000Z',
    startedAt: '2020-01-04T00:00:00.000Z',
    supplements: [v2],
    delivered: [{ id: updated.id, revision: updated.revision, text: v2 }],
  })
  const metric = taskQuality(f.store, f.project.id).reuse.repeatedSupplement
  assert.equal(metric.numerator, 2)
  assert.equal(metric.denominator, 2)
  assert.equal(metric.categories.known_omission, 2)
  assert.equal(metric.categories.new_requirement, 0)
  assert.equal(metric.reliableEvidence, 2)
})

test('K20 delivery or supplement alone is not attributed to executor non-compliance; only explicit acceptance failure is', t => {
  const f = fixture(t)
  const text = '退款前核对退款申请'
  const entry = f.addKnowledge(text)
  f.task('delivered-without-acceptance', {
    createdAt: '2020-01-01T00:00:00.000Z',
    startedAt: f.future(10000),
    supplements: [text],
    delivered: [{ id: entry.id, revision: entry.revision, text }],
  })
  f.task('delivered-with-failed-acceptance', {
    createdAt: '2020-01-01T00:00:00.000Z',
    supplements: [text],
    attempts: [[{
      number: 1, status: 'succeeded', startedAt: f.future(11000),
      acceptance: { status: 'failed', message: '验收未通过' },
      projectExperiences: [{ id: entry.id, revision: entry.revision, text }],
    }]],
  })
  const metric = taskQuality(f.store, f.project.id).reuse.repeatedSupplement
  assert.equal(metric.numerator, 2)
  assert.equal(metric.denominator, 2)
  assert.equal(metric.categories.known_omission, 1)
  assert.equal(metric.categories.executor_not_followed, 1)
  assert.equal(metric.reliableEvidence, 2)
})

test('K20 legacy records without actual start time stay unknown rather than inferred from creation time', t => {
  const f = fixture(t)
  const text = '退款前核对支付状态'
  f.addKnowledge(text)
  f.task('missing-start', { createdAt: f.future(10000), startedAt: null, supplements: [text] })
  f.task('empty-start', { createdAt: f.future(10000), startedAt: '', supplements: [text] })
  const report = taskQuality(f.store, f.project.id)
  const metric = report.reuse.repeatedSupplement
  assert.equal(metric.unknown, 2)
  assert.equal(metric.denominator, 0)
  assert.equal(metric.numerator, 0)
  assert.equal(metric.categories.history_unknown, 2)
  assert.equal(metric.categories.new_requirement, 0)
  assert.ok(report.reuse.unknowns.includes('task_execution_start_not_recorded'))
})
