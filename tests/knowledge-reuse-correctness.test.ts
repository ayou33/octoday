import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Dispatch, Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { applyKnowledgeSuggestion, knowledgeSuggestions } from '../server/knowledge-suggestions.ts'
import { createFactDraft, deleteExperience, listProjectExperiences, matchingExperiences, remember, saveKnowledgeSuggestion, updateExperience } from '../server/project-experiences.ts'
import { preparePrompts } from '../server/run/workflow-context.ts'
import { harness } from './support.ts'

// Chinese fixture text stays in Chinese to cover CJK prompts, matching, and localized errors.
async function setup(t: test.TestContext) {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = store.saveConfig('projects', { name: 'Correctness project', directory: h.project, description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Refund iteration', description: '' })
  const otherIteration = store.saveIteration({ projectId: project.id, name: 'Login iteration', description: '' })
  async function task(goal: string, options: { supplement?: string; supplements?: string[]; iterationId?: string; parentId?: string; collaboration?: boolean } = {}) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id,
      iterationId: options.iterationId ?? iteration.id, engineId: engine.id, brief: '', goal, start: false,
      ...(options.parentId ? { continuation: { parentId: options.parentId, mode: 'handoff' as const } } : {}) } as Dispatch)
    run.started = true
    run.status = 'succeeded'
    run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt, output: '已完成' }]]
    if (options.collaboration) run.collaboration = { requestId: 'request', version: 1, goalSources: [], explicitInstructions: [] }
    store.saveRun(run)
    const start = store.append(run, 'turn', 'started', { text: goal })
    for (const text of options.supplements ?? (options.supplement ? [options.supplement] : [])) {
      store.append(run, 'turn', 'supplement', { turn: start.seq, text })
    }
    store.append(run, 'turn', 'finished', { turn: start.seq, text: '已完成', status: 'succeeded' })
    return run
  }
  return { store, workflow, project, iteration, otherIteration, task }
}

function errorCode(code: string) {
  return (error: unknown) => (error as { errorCode?: string }).errorCode === code
}

test('K19.1 iteration-scoped rules do not silently apply to other iterations, and migration requires explicit confirmation', async t => {
  const f = await setup(t)
  const rule = '本迭代退款流程先走人工复核'
  const a1 = await f.task('核对退款流程', { supplement: rule, iterationId: f.iteration.id })
  const a2 = await f.task('检查退款流程', { supplement: rule, iterationId: f.iteration.id })
  const b = await f.task('核对退款流程', { iterationId: f.otherIteration.id })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).find(item => item.text === rule)
  assert.ok(suggestion, 'cross-iteration scoped rule is surfaced for explicit decision')
  assert.equal(suggestion.kind, 'cross_iteration')
  assert.equal(suggestion.applicability, 'iteration')
  assert.equal(suggestion.scopeTransition, 'cross_iteration')
  assert.equal(suggestion.lifecycle, 'scope_migration')
  assert.equal(suggestion.originIterationId, f.iteration.id)
  assert.equal(suggestion.currentIterationId, f.otherIteration.id)
  assert.equal(suggestion.targetIterationId, f.iteration.id)
  assert.equal(suggestion.requiresScopeConfirmation, true)
  assert.ok(suggestion.evidence.every(item => item.iterationId === f.iteration.id))
  assert.ok(!suggestion.evidence.some(item => item.runId === b.id), 'current task is context, not original evidence')
  assert.deepEqual(new Set(suggestion.evidence.map(item => item.rootId)), new Set([a1.id, a2.id]))

  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'save_project', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id,
  })), errorCode('scope_confirmation_required'))
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', targetIterationId: f.otherIteration.id, fingerprint: suggestion.fingerprint,
    projectId: f.project.id, runId: b.id,
  })), errorCode('scope_confirmation_required'))
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', targetIterationId: 'missing-iteration', fingerprint: suggestion.fingerprint,
    projectId: f.project.id, runId: b.id, scopeConfirmed: true,
  })), errorCode('knowledge_target_unavailable'))

  const originSave = applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id,
  })
  assert.equal(originSave.entry?.scope, 'iteration')
  assert.equal(originSave.entry?.iterationId, f.iteration.id, 'default save keeps original iteration and never silently widens')
  const inA = await f.task('核对退款流程', { iterationId: f.iteration.id })
  const inB = await f.task('核对退款流程', { iterationId: f.otherIteration.id })
  assert.ok(matchingExperiences(f.store, inA).some(item => item.id === originSave.entry?.id))
  assert.ok(!matchingExperiences(f.store, inB).some(item => item.id === originSave.entry?.id))
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).some(item => item.text === rule), false,
    'after saving in original scope the cross-iteration suggestion is resolved')
})

test('K19.1 explicit cross-iteration copy and explicit scope widening each take effect independently, while business facts stay pending', async t => {
  const f = await setup(t)
  const rule = '本迭代退款流程先走人工复核'
  await f.task('核对退款流程', { supplement: rule })
  await f.task('检查退款流程', { supplement: rule })
  const b = await f.task('核对退款流程', { iterationId: f.otherIteration.id })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).find(item => item.text === rule)!
  const copied = applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', targetIterationId: f.otherIteration.id, scopeConfirmed: true,
    fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id,
  })
  assert.equal(copied.entry?.iterationId, f.otherIteration.id)
  const nextA = await f.task('核对退款流程')
  const nextB = await f.task('核对退款流程', { iterationId: f.otherIteration.id })
  assert.ok(!matchingExperiences(f.store, nextA).some(item => item.id === copied.entry?.id),
    'explicit copy only creates knowledge in the target iteration')
  assert.ok(matchingExperiences(f.store, nextB).some(item => item.id === copied.entry?.id))

  const fact = '本迭代退款期限为 14 天'
  await f.task('核对退款期限', { supplement: fact })
  await f.task('检查退款期限', { supplement: fact })
  const b2 = await f.task('核对退款期限', { iterationId: f.otherIteration.id })
  const factSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b2.id }).find(item => item.text === fact)!
  assert.equal(factSuggestion.contentType, 'fact')
  assert.equal(factSuggestion.knowledge, 'fact')
  assert.equal(factSuggestion.applicability, 'iteration')
  const savedFact = applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', fingerprint: factSuggestion.fingerprint, projectId: f.project.id, runId: b2.id,
  })
  assert.equal(savedFact.entry?.status, 'pending')
  const storedFact = listProjectExperiences(f.store, f.project.id).find(item => item.id === savedFact.entry?.id)!
  assert.equal(storedFact.status, 'pending')
  assert.equal(storedFact.iterationId, f.iteration.id)

  const widenedRule = '以后提交退款前先核对支付流水'
  await f.task('提交退款核对', { supplement: widenedRule })
  await f.task('检查提交退款核对', { supplement: widenedRule })
  const c = await f.task('提交退款核对')
  const wideSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: c.id }).find(item => item.text === widenedRule)!
  assert.equal(wideSuggestion.applicability, 'project')
  const wide = applyKnowledgeSuggestion(f.store, {
    action: 'save_project', fingerprint: wideSuggestion.fingerprint, projectId: f.project.id, runId: c.id,
  })
  assert.equal(wide.entry?.scope, 'project')
  const otherIterationRun = await f.task('提交退款核对', { iterationId: f.otherIteration.id })
  assert.ok(matchingExperiences(f.store, otherIterationRun).some(item => item.id === wide.entry?.id))
})

test('K19.2 a stale-window suggestion cannot overwrite an existing knowledge update; the server returns a structured conflict and allows reconfirmation', async t => {
  const f = await setup(t)
  const base = '退款以支付成功时间起算'
  const remembered = remember(f.store, { origin: { kind: 'project', projectId: f.project.id }, knowledge: 'preference', text: base })
  const changed = '退款以支付成功时间起算，仅限线上'
  await f.task('核对退款时间规则', { supplement: changed })
  const q = await f.task('检查退款时间规则', { supplement: changed })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: q.id }).find(item => item.text === changed)!
  assert.equal(suggestion.existing?.id, remembered.entry.id)
  const initialRevision = suggestion.existing!.revision
  assert.equal(initialRevision, 1)

  const item = listProjectExperiences(f.store, f.project.id).find(entry => entry.id === remembered.entry.id)!
  const otherWindowText = '退款以支付成功时间起算，仅限线上并保留凭证'
  updateExperience(f.store, f.project.id, item.id, { ...item, text: otherWindowText })
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: q.id,
    expectedExistingId: item.id, expectedRevision: initialRevision, expectedExistingStatus: 'active',
  })), (error: unknown) => {
    const value = error as { errorCode?: string; params?: Record<string, string> }
    assert.equal(value.errorCode, 'knowledge_version_conflict')
    assert.equal(Number(value.params?.currentRevision), 2)
    assert.equal(value.params?.currentText, otherWindowText)
    return true
  })
  const stillLatest = listProjectExperiences(f.store, f.project.id).find(entry => entry.id === item.id)!
  assert.equal(stillLatest.text, otherWindowText, 'stale suggestion must not overwrite the latest edit')
  assert.equal(stillLatest.revision, 2)

  const refreshed = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: q.id }).find(candidate =>
    candidate.existing?.id === item.id && candidate.text === changed)
  assert.ok(refreshed, 'latest content remains available for deliberate reconfirmation')
  assert.equal(refreshed.existing?.revision, 2)
  const updated = applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: refreshed.fingerprint, projectId: f.project.id, runId: q.id,
    expectedExistingId: item.id, expectedRevision: refreshed.existing?.revision,
    expectedExistingStatus: refreshed.existing?.status,
  })
  assert.equal(updated.updated, true)
  assert.equal(updated.entry?.revision, 3)
  assert.equal(listProjectExperiences(f.store, f.project.id).find(entry => entry.id === item.id)?.text, changed)

  // A late duplicate response after the first success is rejected with the current revision.
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: refreshed.fingerprint, projectId: f.project.id, runId: q.id,
    expectedExistingId: item.id, expectedRevision: 2,
  })), errorCode('knowledge_version_conflict'))
})

test('K19.2 disabling or deleting the target, or archiving and restoring iterations, never silently overwrites or revives it', async t => {
  const f = await setup(t)
  const base = '退款以支付成功时间起算'
  const remembered = remember(f.store, { origin: { kind: 'project', projectId: f.project.id }, knowledge: 'preference', text: base })
  const changed = '退款以支付成功时间起算，仅限线上'
  await f.task('核对退款时间规则', { supplement: changed })
  const q = await f.task('检查退款时间规则', { supplement: changed })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: q.id }).find(item => item.text === changed)!
  const item = listProjectExperiences(f.store, f.project.id).find(entry => entry.id === remembered.entry.id)!
  updateExperience(f.store, f.project.id, item.id, { ...item, status: 'disabled' })
  const disabled = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: q.id }).find(candidate => candidate.existing?.id === item.id)!
  assert.equal(disabled.kind, 'disabled_existing')
  assert.throws(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: disabled.fingerprint, projectId: f.project.id, runId: q.id,
    expectedExistingId: item.id, expectedRevision: disabled.existing?.revision,
  }), /已处理|变更/)

  const second = remember(f.store, { origin: { kind: 'project', projectId: f.project.id }, knowledge: 'preference', text: '退款需先核对订单号' })
  const secondChanged = '退款需先核对订单号并记录原因'
  await f.task('核对退款订单', { supplement: secondChanged })
  const q2 = await f.task('检查退款订单', { supplement: secondChanged })
  const stale = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: q2.id }).find(item => item.text === secondChanged)!
  const secondItem = listProjectExperiences(f.store, f.project.id).find(entry => entry.id === second.entry.id)!
  updateExperience(f.store, f.project.id, secondItem.id, { ...secondItem, status: 'disabled' })
  deleteExperience(f.store, secondItem.id, secondItem.revision + 1)
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: stale.fingerprint, projectId: f.project.id, runId: q2.id,
    expectedExistingId: secondItem.id, expectedRevision: secondItem.revision + 1,
  })), (error: unknown) => {
    const value = error as { errorCode?: string; params?: Record<string, string> }
    assert.equal(value.errorCode, 'knowledge_version_conflict')
    assert.equal(value.params?.currentStatus, 'deleted')
    return true
  })

  const scopedText = '本迭代退款流程按新流程执行'
  await f.task('核对退款流程', { supplement: scopedText, iterationId: f.otherIteration.id })
  await f.task('检查退款流程', { supplement: scopedText, iterationId: f.otherIteration.id })
  const current = await f.task('核对退款流程', { iterationId: f.iteration.id })
  const scoped = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: current.id }).find(item => item.text === scopedText)!
  assert.ok(scoped)
  f.store.changeIteration(f.otherIteration.id, 'archive')
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: current.id }).some(item => item.text === scopedText), false,
    'archived source iteration knowledge is not recommended')
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', targetIterationId: f.otherIteration.id, scopeConfirmed: true,
    fingerprint: scoped.fingerprint, projectId: f.project.id, runId: current.id,
  })))
  f.store.changeIteration(f.otherIteration.id, 'restore')
  const restored = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: current.id }).find(item => item.text === scopedText)
  assert.ok(restored, 'restoring the iteration makes eligible evidence available again')
  assert.equal(restored.fingerprint, scoped.fingerprint)
})

test('K19.3 ignore and only-once semantics are distinct, no repeat reminder before real evidence changes, source indexes are accurate, and continuations are not double-counted', async t => {
  const f = await setup(t)
  const text = '退款前先核对支付流水'
  const initialA = await f.task('核对退款流程', { supplement: text })
  const repeated = await f.task('检查退款流程', { supplement: text })
  const ignored = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: repeated.id }).find(item => item.text === text)!
  assert.equal(ignored.kind, 'repeated_requirement')
  applyKnowledgeSuggestion(f.store, { action: 'ignore', fingerprint: ignored.fingerprint, projectId: f.project.id, runId: repeated.id })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: repeated.id }).some(item => item.text === text), false)
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, iterationId: f.iteration.id }).some(item => item.text === text), false,
    'ignored same content and evidence stays hidden in project view')

  const onceText = '退款接口返回后记录摘要'
  const o1 = await f.task('调整退款接口', { supplement: onceText })
  const o2 = await f.task('核对退款接口', { supplement: onceText })
  const once = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: o2.id }).find(item => item.text === onceText)!
  applyKnowledgeSuggestion(f.store, { action: 'only_once', fingerprint: once.fingerprint, projectId: f.project.id, runId: o2.id })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: o2.id }).some(item => item.text === onceText), false)
  const o3 = await f.task('验证退款接口', { supplement: onceText })
  assert.ok(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: o3.id }).some(item => item.text === onceText),
    'only-once applies to that task view; new independent task evidence can be reviewed again')
  void o1

  const rawText = '退款流水需核对交易号'
  const noisy = await f.task('核对退款流水', { supplements: [
    '继续',
    'api_key: sk-abcdefghijklmnopqrstuvwxyz123456',
    '长'.repeat(700),
    rawText,
  ] })
  const noisy2 = await f.task('检查退款流水', { supplement: rawText })
  const indexed = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: noisy2.id }).find(item => item.text === rawText)!
  const source = indexed.evidence.find(item => item.runId === noisy.id)
  assert.ok(source)
  assert.equal(source.source, 'supplement')
  assert.equal(source.supplement, 3, 'filtered control, sensitive and too-long supplements still advance raw source index')
  assert.ok(indexed.evidence.every(item => !/sk-abcdef/.test(item.text) && item.text.length <= 600))

  const continuation = await f.task('继续退款流水核对', { supplement: rawText, parentId: noisy.id })
  assert.equal(f.store.runRootId(continuation.id), noisy.id)
  const chainSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: noisy2.id }).find(item => item.text === rawText)!
  assert.equal(chainSuggestion.chainCount, 2)
  assert.equal(chainSuggestion.evidence.filter(item => item.rootId === noisy.id).length, 1, 'continuation does not count as a second independent chain')
  assert.ok(chainSuggestion.evidence.some(item => item.rootId === noisy.id && item.turnId))
  void initialA
})

test('K19.3 matching existing active knowledge suppresses save suggestions, and disabling or content changes have a clear lifecycle', async t => {
  const f = await setup(t)
  const text = '退款前先核对支付流水'
  const a = await f.task('核对退款流程', { supplement: text })
  const b = await f.task('检查退款流程', { supplement: text })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).find(item => item.text === text)!
  assert.equal(suggestion.lifecycle, 'first_seen')
  const saved = applyKnowledgeSuggestion(f.store, {
    action: 'save_project', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id,
  })
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).some(item => item.text === text), false)
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: a.id }).some(item => item.text === text), false,
    'exact active knowledge suppresses repeated suggestions across task views')
  const item = listProjectExperiences(f.store, f.project.id).find(entry => entry.id === saved.entry?.id)!
  updateExperience(f.store, f.project.id, item.id, { ...item, status: 'disabled' })
  const disabled = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id }).find(candidate => candidate.existing?.id === item.id)!
  assert.equal(disabled.lifecycle, 'disabled')
  assert.equal(disabled.kind, 'disabled_existing')
  assert.throws(() => applyKnowledgeSuggestion(f.store, {
    action: 'save_project', fingerprint: disabled.fingerprint, projectId: f.project.id, runId: b.id,
  }), /已处理/)

  const changedText = '退款前先核对支付流水和订单号'
  await f.task('核对退款流程', { supplement: changedText })
  const changedRun = await f.task('检查退款流程', { supplement: changedText })
  const changed = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: changedRun.id }).find(candidate => candidate.text === changedText)
  assert.ok(changed)
  assert.equal(changed.lifecycle, 'disabled')
  assert.equal(changed.kind, 'disabled_existing')
  assert.equal(changed.existing?.id, item.id)
  assert.equal(changed.existing?.status, 'disabled', 'disabled knowledge is not silently re-enabled by content-change suggestion')
  assert.throws(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: changed.fingerprint, projectId: f.project.id, runId: changedRun.id,
    expectedExistingId: item.id, expectedRevision: changed.existing?.revision,
  }), /已处理/)
})

test('K19.3 knowledge in an archived iteration is no longer suggested and does not affect new suggestions in other iterations', async t => {
  const f = await setup(t)
  const text = '本迭代退款对账先核对流水'
  const saved = applyKnowledgeSuggestion(f.store, { action: 'ignore',
    fingerprint: 'f'.repeat(64), projectId: f.project.id })
  void saved
  const run = await f.task('核对退款对账', { supplement: text })
  const second = await f.task('检查退款对账', { supplement: text })
  const current = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: second.id }).find(item => item.text === text)!
  const entry = applyKnowledgeSuggestion(f.store, { action: 'save_iteration', fingerprint: current.fingerprint, projectId: f.project.id, runId: second.id })
  assert.equal(entry.entry?.iterationId, f.iteration.id)
  f.store.changeIteration(f.iteration.id, 'archive')
  assert.equal(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: second.id }).length, 0)
  f.store.changeIteration(f.iteration.id, 'restore')
  const restored = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: second.id })
  assert.equal(restored.some(item => item.existing?.id === entry.entry?.id), false, 'restored active knowledge suppresses exact suggestion again')
  void run
})

test('K19 incompatible updates keep the original project preference; iteration facts are saved separately as pending knowledge and only take effect in the right scope after confirmation', async t => {
  const f = await setup(t)
  const base = '退款以支付成功时间起算'
  const remembered = remember(f.store, { origin: { kind: 'project', projectId: f.project.id }, knowledge: 'preference', text: base })
  const fact = '本迭代退款以支付成功时间起算，期限为 14 天'
  await f.task('核对退款规则', { supplement: fact, iterationId: f.iteration.id })
  const query = await f.task('核对退款规则', { iterationId: f.otherIteration.id })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: query.id }).find(item => item.text === fact)
  assert.ok(suggestion, 'iteration-limited fact suggestion is surfaced against the project preference')
  assert.equal(suggestion.applicability, 'iteration')
  assert.equal(suggestion.knowledge, 'fact')
  assert.equal(suggestion.originIterationId, f.iteration.id)
  assert.equal(suggestion.existing?.id, remembered.entry.id)
  assert.equal(suggestion.existing?.scope, 'project')
  assert.equal(suggestion.existing?.knowledge, 'preference')

  const before = listProjectExperiences(f.store, f.project.id).find(item => item.id === remembered.entry.id)!
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: query.id,
    expectedExistingId: remembered.entry.id, expectedRevision: before.revision, expectedExistingStatus: before.status,
    expectedExistingIterationId: null,
  })), (error: unknown) => {
    const value = error as { errorCode?: string; params?: Record<string, string> }
    assert.equal(value.errorCode, 'knowledge_update_incompatible')
    assert.equal(value.params?.existingScope, 'project')
    assert.equal(value.params?.suggestedScope, 'iteration')
    assert.equal(value.params?.existingKnowledge, 'preference')
    assert.equal(value.params?.suggestedKnowledge, 'fact')
    assert.equal(value.params?.suggestedIterationId, f.iteration.id)
    return true
  })
  const after = listProjectExperiences(f.store, f.project.id).find(item => item.id === remembered.entry.id)!
  assert.equal(after.text, base, 'rejected update preserves original text')
  assert.equal(after.revision, before.revision, 'rejected update preserves original revision')
  assert.equal(after.status, 'active', 'rejected update preserves original status')
  assert.equal(after.iterationId, undefined, 'rejected update does not change scope')
  assert.equal(after.knowledge, 'preference')
  assert.ok(knowledgeSuggestions(f.store, { projectId: f.project.id, runId: query.id })
    .some(item => item.fingerprint === suggestion.fingerprint), 'rejected update does not record a handled decision')

  const saved = applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: query.id,
  })
  assert.equal(saved.entry?.scope, 'iteration')
  assert.equal(saved.entry?.iterationId, f.iteration.id)
  assert.equal(saved.entry?.status, 'pending')
  const pending = listProjectExperiences(f.store, f.project.id).find(item => item.id === saved.entry?.id)!
  assert.equal(pending.knowledge, 'fact')
  assert.equal(pending.status, 'pending')

  const beforeConfirm = await f.task('补退款截止日测试', { iterationId: f.iteration.id })
  assert.equal(matchingExperiences(f.store, beforeConfirm).some(item => item.id === pending.id), false,
    'pending fact experience is not injected as confirmed knowledge')
  const pendingPrompt = (await preparePrompts(f.store, () => 'http://127.0.0.1:4317',
    beforeConfirm, beforeConfirm.stages[0], AbortSignal.timeout(5000))).freshPrompt()
  assert.doesNotMatch(pendingPrompt, /14 天/, 'pending fact does not enter task context before confirmation')

  const draft = createFactDraft(f.store, pending.id, {
    revision: pending.revision, name: '退款期限', factKey: 'refund.deadline', text: fact,
  })
  const resource = f.store.getConfig('resources', draft.id)!
  assert.equal(resource.factStatus, 'pending')
  assert.equal(resource.iterationId, f.iteration.id)
  f.store.saveConfig('resources', { ...resource, factStatus: 'confirmed' }, resource.id)

  const runA = await f.task('补退款截止日测试', { iterationId: f.iteration.id })
  const runB = await f.task('补退款截止日测试', { iterationId: f.otherIteration.id })
  assert.ok(runA.resources.some(item => item.id === resource.id), 'confirmed fact reaches its iteration')
  assert.ok(!runB.resources.some(item => item.id === resource.id), 'confirmed fact does not leak to another iteration')
  const promptA = (await preparePrompts(f.store, () => 'http://127.0.0.1:4317',
    runA, runA.stages[0], AbortSignal.timeout(5000))).freshPrompt()
  const promptB = (await preparePrompts(f.store, () => 'http://127.0.0.1:4317',
    runB, runB.stages[0], AbortSignal.timeout(5000))).freshPrompt()
  assert.match(promptA, /14 天/, 'confirmed fact is reused in the matching iteration')
  assert.doesNotMatch(promptB, /14 天/, 'confirmed iteration fact is not reused in other iterations')
})

test('K19 an iteration rule cannot update another iteration\'s rule, and a project preference cannot absorb a project-level business fact', async t => {
  const f = await setup(t)
  const ruleB = '本迭代登录流程先走人工复核'
  const savedB = saveKnowledgeSuggestion(f.store, { projectId: f.project.id, scope: 'iteration',
    iterationId: f.otherIteration.id, text: ruleB, knowledge: 'preference', sources: [] })
  const ruleA = '本迭代登录流程先走人工复核并记录'
  await f.task('核对登录流程', { supplement: ruleA, iterationId: f.iteration.id })
  const queryB = await f.task('核对登录流程', { iterationId: f.otherIteration.id })
  const crossRule = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: queryB.id }).find(item => item.text === ruleA)
  assert.ok(crossRule)
  assert.equal(crossRule.originIterationId, f.iteration.id)
  assert.equal(crossRule.existing?.id, savedB.entry.id)
  assert.equal(crossRule.existing?.iterationId, f.otherIteration.id)
  assert.equal(crossRule.existing?.knowledge, 'preference')
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: crossRule.fingerprint, projectId: f.project.id, runId: queryB.id,
    expectedExistingId: savedB.entry.id, expectedRevision: savedB.entry.revision,
    expectedExistingStatus: savedB.entry.status, expectedExistingIterationId: f.otherIteration.id,
  })), (error: unknown) => {
    const value = error as { errorCode?: string; params?: Record<string, string> }
    assert.equal(value.errorCode, 'knowledge_update_incompatible')
    assert.equal(value.params?.existingScope, 'iteration')
    assert.equal(value.params?.suggestedScope, 'iteration')
    assert.equal(value.params?.existingIterationId, f.otherIteration.id)
    assert.equal(value.params?.suggestedIterationId, f.iteration.id)
    return true
  })
  const preservedB = listProjectExperiences(f.store, f.project.id).find(item => item.id === savedB.entry.id)!
  assert.equal(preservedB.text, ruleB)
  assert.equal(preservedB.revision, savedB.entry.revision)
  assert.equal(preservedB.status, 'active')
  assert.equal(preservedB.iterationId, f.otherIteration.id)
  const savedA = applyKnowledgeSuggestion(f.store, {
    action: 'save_iteration', fingerprint: crossRule.fingerprint, projectId: f.project.id, runId: queryB.id,
  })
  assert.equal(savedA.entry?.iterationId, f.iteration.id)
  assert.equal(savedA.entry?.status, 'active')
  const runA = await f.task('核对登录流程', { iterationId: f.iteration.id })
  assert.ok(matchingExperiences(f.store, runA).some(item => item.id === savedA.entry?.id))
  assert.ok(!matchingExperiences(f.store, runA).some(item => item.id === savedB.entry.id))

  const preferenceText = '退款期限最多 14 天'
  const preference = saveKnowledgeSuggestion(f.store, { projectId: f.project.id, scope: 'project',
    text: preferenceText, knowledge: 'preference', sources: [] })
  const factText = '退款期限最多为 14 天'
  await f.task('核对退款期限', { supplement: factText, iterationId: f.iteration.id })
  const factQuery = await f.task('检查退款期限', { supplement: factText, iterationId: f.iteration.id })
  const factSuggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: factQuery.id })
    .find(item => item.text === factText)
  assert.ok(factSuggestion)
  assert.equal(factSuggestion.applicability, 'project')
  assert.equal(factSuggestion.knowledge, 'fact')
  assert.equal(factSuggestion.existing?.id, preference.entry.id)
  assert.equal(factSuggestion.existing?.knowledge, 'preference')
  await assert.rejects(() => Promise.resolve().then(() => applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: factSuggestion.fingerprint, projectId: f.project.id, runId: factQuery.id,
    expectedExistingId: preference.entry.id, expectedRevision: preference.entry.revision,
    expectedExistingStatus: preference.entry.status, expectedExistingIterationId: null,
  })), (error: unknown) => {
    const value = error as { errorCode?: string; params?: Record<string, string> }
    assert.equal(value.errorCode, 'knowledge_update_incompatible')
    assert.equal(value.params?.existingScope, 'project')
    assert.equal(value.params?.suggestedScope, 'project')
    assert.equal(value.params?.existingKnowledge, 'preference')
    assert.equal(value.params?.suggestedKnowledge, 'fact')
    assert.equal(value.params?.existingIterationId, undefined)
    assert.equal(value.params?.suggestedIterationId, undefined)
    return true
  })
  const preservedPreference = listProjectExperiences(f.store, f.project.id).find(item => item.id === preference.entry.id)!
  assert.equal(preservedPreference.text, preferenceText)
  assert.equal(preservedPreference.revision, preference.entry.revision)
  assert.equal(preservedPreference.status, 'active')
  assert.equal(preservedPreference.knowledge, 'preference')
  const pendingFact = applyKnowledgeSuggestion(f.store, {
    action: 'save_project', fingerprint: factSuggestion.fingerprint, projectId: f.project.id, runId: factQuery.id,
  })
  assert.equal(pendingFact.entry?.scope, 'project')
  assert.equal(pendingFact.entry?.status, 'pending')
  assert.ok(!matchingExperiences(f.store, factQuery).some(item => item.id === pendingFact.entry?.id),
    'pending project fact is not automatically reused before confirmation')
})

test('K19 iteration knowledge of the same scope and type can be updated directly', async t => {
  const f = await setup(t)
  const original = '本迭代退款流程先走人工复核'
  const saved = saveKnowledgeSuggestion(f.store, { projectId: f.project.id, scope: 'iteration',
    iterationId: f.iteration.id, text: original, knowledge: 'preference', sources: [] })
  const changed = '本迭代退款流程先走人工复核并记录'
  await f.task('核对退款流程', { supplement: changed, iterationId: f.iteration.id })
  const query = await f.task('检查退款流程', { supplement: changed, iterationId: f.iteration.id })
  const suggestion = knowledgeSuggestions(f.store, { projectId: f.project.id, runId: query.id })
    .find(item => item.text === changed)
  assert.ok(suggestion)
  assert.equal(suggestion.applicability, 'iteration')
  assert.equal(suggestion.knowledge, 'preference')
  assert.equal(suggestion.existing?.id, saved.entry.id)
  assert.equal(suggestion.existing?.scope, 'iteration')
  assert.equal(suggestion.existing?.iterationId, f.iteration.id)
  assert.equal(suggestion.existing?.knowledge, 'preference')

  const updated = applyKnowledgeSuggestion(f.store, {
    action: 'update_existing', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: query.id,
    expectedExistingId: saved.entry.id, expectedRevision: saved.entry.revision,
    expectedExistingStatus: saved.entry.status, expectedExistingIterationId: f.iteration.id,
  })
  assert.equal(updated.updated, true)
  assert.equal(updated.entry?.revision, saved.entry.revision + 1)
  const finalItem = listProjectExperiences(f.store, f.project.id).find(item => item.id === saved.entry.id)!
  assert.equal(finalItem.text, changed)
  assert.equal(finalItem.revision, saved.entry.revision + 1)
  assert.equal(finalItem.status, 'active')
  assert.equal(finalItem.iterationId, f.iteration.id)
  assert.equal(finalItem.knowledge, 'preference')
})
