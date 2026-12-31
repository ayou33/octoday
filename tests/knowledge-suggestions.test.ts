import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Dispatch, Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { applyKnowledgeSuggestion, knowledgeSuggestions } from '../server/knowledge-suggestions.ts'
import { listProjectExperiences, matchingExperiences, remember, saveKnowledgeSuggestion, updateExperience } from '../server/project-experiences.ts'
import { harness } from './support.ts'

// Goals, supplements, triggers, knowledge text, and persisted run text remain
// Chinese because suggestion clustering, classification, matching, and trigger
// extraction operate on Chinese keywords and bigrams; localized product errors
// are also Chinese.

async function setup(t: test.TestContext) {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = store.saveConfig('projects', { name: 'Suggestion project', directory: h.project, description: '', testCommand: null })
  const otherProject = store.saveConfig('projects', { name: 'Other project', directory: h.project, description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Refund iteration', description: '' })
  const otherIteration = store.saveIteration({ projectId: project.id, name: 'Login iteration', description: '' })
  async function task(goal: string, options: { supplement?: string; iterationId?: string; collaboration?: boolean; parentId?: string } = {}) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id,
      iterationId: options.iterationId ?? iteration.id, engineId: engine.id, brief: '', goal, start: false,
      ...(options.parentId ? { continuation: { parentId: options.parentId, mode: 'handoff' as const } } : {}) } as Dispatch)
    run.started = true
    run.status = 'succeeded'
    run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt, output: '已完成' }]]
    if (options.collaboration) run.collaboration = { requestId: 'request', version: 1, goalSources: [], explicitInstructions: [] }
    store.saveRun(run)
    const start = store.append(run, 'turn', 'started', { text: goal })
    if (options.supplement) store.append(run, 'turn', 'supplement', { turn: start.seq, text: options.supplement })
    store.append(run, 'turn', 'finished', { turn: start.seq, text: '已完成', status: 'succeeded' })
    return run
  }
  return { store, workflow, project, otherProject, iteration, otherIteration, task }
}

test('Repeated user supplements form reuse suggestions; after confirmation, new standalone tasks receive them automatically and projects stay isolated', async t => {
  const f = await setup(t)
  const supplement = '以支付成功时间起算'
  const a = await f.task('修复退款截止日判断', { supplement })
  const duplicate = await f.task('继续修复退款截止日判断', { supplement, parentId: a.id })
  const b = await f.task('补退款截止日测试')
  const before = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id })
  assert.equal(before.length, 1)
  const suggestion = before[0]
  assert.equal(suggestion.kind, 'related_previous')
  assert.equal(suggestion.text, supplement)
  assert.equal(suggestion.chainCount, 2)
  assert.deepEqual(new Set(suggestion.evidence.map(item => item.rootId)), new Set([a.id, b.id]))
  assert.equal(suggestion.evidence.length, 2)
  assert.equal(suggestion.evidence.filter(item => item.rootId === a.id).length, 1)
  void duplicate
  assert.equal(suggestion.classification, 'reusable_practice')
  assert.equal(suggestion.knowledge, 'practice')
  assert.ok(suggestion.evidence.some(item => item.source === 'goal' && item.runId === b.id))

  const saved = applyKnowledgeSuggestion(f.store, { action: 'save_project', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id })
  assert.ok(saved.entry)
  assert.equal(saved.entry?.scope, 'project')
  assert.equal(saved.entry?.status, 'active')
  const stored = listProjectExperiences(f.store, f.project.id).find(item => item.id === saved.entry?.id)!
  assert.equal(stored.text, supplement)
  assert.match(stored.trigger ?? '', /退款/)
  assert.deepEqual(new Set(stored.sources.map(item => item.rootId)), new Set([a.id, b.id]))

  const c = await f.task('补退款截止日测试')
  assert.ok(matchingExperiences(f.store, c).some(item => item.id === stored.id), 'independent task C receives the confirmed project knowledge')
  const unrelated = await f.task('调整登录按钮样式', { iterationId: f.otherIteration.id })
  assert.ok(!matchingExperiences(f.store, unrelated).some(item => item.id === stored.id))
  const foreign = await f.task('补退款截止日测试', { iterationId: f.otherIteration.id })
  assert.ok(matchingExperiences(f.store, foreign).some(item => item.id === stored.id))

  // Other project does not receive this project's knowledge.
  const otherRun = await f.workflow.dispatch({ requestId: randomUUID(), projectId: f.otherProject.id, engineId: stored.projectId === f.otherProject.id ? '' : (f.store.listConfig('engines')[0]?.id ?? ''), brief: '', goal: '补退款截止日测试', start: false } as Dispatch)
  otherRun.started = true; otherRun.status = 'succeeded'
  otherRun.attempts = [[{ number: 1, status: 'succeeded', startedAt: otherRun.createdAt }]]
  f.store.saveRun(otherRun)
  assert.ok(!matchingExperiences(f.store, otherRun).some(item => item.id === stored.id))

  const afterSave = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id })
  assert.equal(afterSave.length, 0, 'exact active knowledge suppresses meaningless repeated suggestions')
  assert.throws(() => applyKnowledgeSuggestion(f.store, { action: 'save_project', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id }), /建议已处理|已处理/)
})

test('Iteration changes save only to the current iteration without affecting others; repeated chains and external collaboration are not double-counted', async t => {
  const f = await setup(t)
  const text = '本迭代退款列表按提交时间倒序'
  const a = await f.task('调整退款列表排序', { supplement: text })
  const child = await f.task('继续调整退款列表排序', { supplement: text, parentId: a.id })
  const external = await f.task('调整退款列表排序', { supplement: text, collaboration: true })
  const b = await f.task('核对退款列表排序', { iterationId: f.iteration.id })
  assert.ok(!knowledgeSuggestions(f.store, { projectId: f.project.id, runId: external.id }).some(item => item.text === text))
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).find(item => item.text === text)
  assert.ok(suggestion)
  assert.equal(suggestion.classification, 'iteration_change')
  assert.equal(suggestion.knowledge, 'preference')
  assert.equal(suggestion.suggestedScope, 'iteration')
  assert.equal(suggestion.iterationId, f.iteration.id)
  assert.equal(suggestion.chainCount, 2)
  assert.deepEqual(new Set(suggestion.evidence.map(item => item.rootId)), new Set([a.id, b.id]))
  assert.ok(!suggestion.evidence.some(item => item.runId === external.id))
  void child
  const saved = applyKnowledgeSuggestion(f.store, { action: 'save_iteration', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id })
  assert.equal(saved.entry?.scope, 'iteration')
  assert.equal(saved.entry?.iterationId, f.iteration.id)
  const same = await f.task('核对退款列表排序', { iterationId: f.iteration.id })
  assert.ok(matchingExperiences(f.store, same).some(item => item.id === saved.entry?.id))
  const other = await f.task('核对退款列表排序', { iterationId: f.otherIteration.id })
  assert.ok(!matchingExperiences(f.store, other).some(item => item.id === saved.entry?.id))
})

test('Ignore, once, conflict, disabled existing knowledge, updating existing knowledge, and source preservation', async t => {
  const f = await setup(t)
  const ignoredText = '提交前核对操作日志'
  const i1 = await f.task('检查提交操作', { supplement: ignoredText })
  const i2 = await f.task('检查提交操作', { supplement: ignoredText })
  const ignoredSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: i2.id }).find(item => item.text === ignoredText)!
  applyKnowledgeSuggestion(f.store, { action: 'ignore', fingerprint: ignoredSuggestion.fingerprint, projectId: f.project.id, runId: i2.id })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: i2.id }).some(item => item.text === ignoredText), false)
  const i3 = await f.task('检查提交操作', { supplement: ignoredText })
  const changed = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: i3.id }).find(item => item.text === ignoredText)
  assert.ok(changed, 'new evidence creates a new suggestion fingerprint')
  applyKnowledgeSuggestion(f.store, { action: 'only_once', fingerprint: changed.fingerprint, projectId: f.project.id, runId: i3.id })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: i3.id }).some(item => item.text === ignoredText), false)

  const conflict7 = await f.task('核对退款期限', { supplement: '退款期限为 7 天' })
  const conflict14 = await f.task('核对退款期限', { supplement: '退款期限为 14 天' })
  const conflict = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: conflict14.id }).find(item => item.text === '退款期限为 14 天' || item.text === '退款期限为 7 天')
  assert.ok(conflict)
  assert.equal(conflict.kind, 'conflict')
  assert.deepEqual(new Set(conflict.evidence.map(item => item.runId)), new Set([conflict7.id, conflict14.id]))
  assert.throws(() => applyKnowledgeSuggestion(f.store, { action: 'save_project', fingerprint: conflict.fingerprint, projectId: f.project.id, runId: conflict14.id }), /建议已处理/)

  const disabledText = '核对退款前先整理送达记录'
  const active = f.store.saveConfig('projects', { name: 'Temporary', directory: process.cwd(), description: '', testCommand: null })
  void active
  const saved = remember(f.store, { origin: { kind: 'project', projectId: f.project.id }, knowledge: 'preference', text: '以后先整理送达记录' })
  const [experience] = listProjectExperiences(f.store, f.project.id).filter(item => item.id === saved.entry.id)
  updateExperience(f.store, f.project.id, experience.id, { ...experience, status: 'disabled' })
  const d1 = await f.task('处理退款送达', { supplement: disabledText })
  const d2 = await f.task('处理退款送达', { supplement: disabledText })
  assert.ok(d1 && d2)
  const disabledSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: d2.id }).find(item => item.text === disabledText)
  assert.ok(disabledSuggestion)
  assert.equal(disabledSuggestion.kind, 'disabled_existing')
  assert.equal(disabledSuggestion.existing?.status, 'disabled')
  assert.throws(() => applyKnowledgeSuggestion(f.store, { action: 'save_project', fingerprint: disabledSuggestion.fingerprint, projectId: f.project.id, runId: d2.id }), /建议已处理/)
  assert.equal(listProjectExperiences(f.store, f.project.id).find(item => item.id === experience.id)?.status, 'disabled')

  const existingText = '退款以支付成功时间起算'
  const existing = saveKnowledgeSuggestion(f.store, { projectId: f.project.id, scope: 'project', text: existingText,
    knowledge: 'practice', trigger: '退款,支付', sources: [{ runId: d1.id, rootId: f.store.runRootId(d1.id) ?? d1.id, title: d1.title, text: existingText }] })
  const exact1 = await f.task('补退款时间规则', { supplement: existingText })
  const exact2 = await f.task('核对退款时间规则', { supplement: existingText })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: exact2.id }).some(item => item.text === existingText), false)
  assert.ok(exact1 && exact2)
  const changedText = '退款以支付成功时间起算，仅限线上'
  const u1 = await f.task('补退款时间规则', { supplement: changedText })
  const u2 = await f.task('核对退款时间规则', { supplement: changedText })
  const existingSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: u2.id }).find(item => item.text === changedText)
  assert.ok(existingSuggestion)
  assert.equal(existingSuggestion.kind, 'existing_knowledge')
  assert.equal(existingSuggestion.lifecycle, 'content_changed')
  assert.equal(existingSuggestion.existing?.id, existing.entry.id)
  assert.equal(existingSuggestion.existing?.relation, 'similar')
  const updated = applyKnowledgeSuggestion(f.store, { action: 'update_existing', fingerprint: existingSuggestion.fingerprint, projectId: f.project.id, runId: u2.id,
    expectedExistingId: existing.entry.id, expectedRevision: existing.entry.revision })
  assert.equal(updated.updated, true)
  assert.equal(updated.entry?.revision, existing.entry.revision + 1)
  assert.equal(listProjectExperiences(f.store, f.project.id).find(item => item.id === existing.entry.id)?.text, changedText)
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: u2.id }).some(item => item.text === changedText), false)
  void u1
})

test('Suggestion classification distinguishes project rules, current-iteration changes, one-time requirements, business facts, historical decisions, and new requirements', async t => {
  const f = await setup(t)
  const cases: [string, string, string][] = [
    ['以后每次提交前运行退款检查', 'project_rule', 'preference'],
    ['本迭代退款规则按新流程执行', 'iteration_change', 'preference'],
    ['本次先不改退款接口', 'one_time', 'practice'],
    ['退款期限最多 14 天', 'business_fact', 'fact'],
    ['当时决定保留旧退款接口', 'historical_decision', 'practice'],
    ['新增需求：增加退款导出入口', 'new_requirement', 'practice'],
  ]
  for (const [text, classification, knowledge] of cases) {
    const first = await f.task('核对规则', { supplement: text })
    const second = await f.task('核对规则复测', { supplement: text })
    const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: second.id }).find(item => item.text === text)
    assert.ok(suggestion, text)
    assert.equal(suggestion.classification, classification, text)
    assert.equal(suggestion.knowledge, knowledge, text)
    assert.ok(first.id)
  }
  const external = await f.task('核对外部来源', { supplement: '以后按外部要求执行', collaboration: true })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: external.id }).some(item => item.text === '以后按外部要求执行'), false)
})
