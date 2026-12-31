import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { Dispatch, Project, Resource, Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { conversationTurns } from '../server/run/conversation-branches.ts'
import { createFactDraft, ExperienceDuplicateError, listProjectExperiences, remember, updateExperience } from '../server/project-experiences.ts'
import { harness } from './support.ts'

// Chinese fixture text stays in Chinese to cover CJK prompts, matching, and localized product messages.
const supplement = '以支付成功时间起算'

async function waitUntil(predicate: () => boolean, label: string, timeout = 8000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(20)
  }
  throw new Error('Timed out waiting for: ' + label)
}

function taskPrompt(store: Store, runId: string) {
  const event = store.history(runId, 0).filter(item => item.kind === 'input').at(-1)
  return String((event?.data as { text?: string } | undefined)?.text ?? '')
}

function fixture(t: test.TestContext) {
  const h = harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => {
    await workflow.close()
    store.close()
    await (await h).cleanup()
  })
  return { h }
}

async function setup(t: test.TestContext) {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => {
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const engine = store.saveConfig('engines', { name: 'Test Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = store.saveConfig('projects', { name: 'Refund project', directory: h.project, description: '订单退款业务', testCommand: null })
  const otherProject = store.saveConfig('projects', { name: 'Other project', directory: h.project, description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'December iteration', description: '本期退款期限改为 14 天' })
  const otherIteration = store.saveIteration({ projectId: project.id, name: 'January iteration', description: '' })
  const factBase = { category: '需求', kind: 'text' as const, fetch: false, accountId: '', prompt: '订单退款规则' }
  const projectFact = store.saveConfig('resources', { ...factBase, projectId: project.id, name: '退款期限', value: '退款期限为 7 天', factStatus: 'confirmed', factKey: 'refund.deadline' })
  const iterationFact = store.saveConfig('resources', { ...factBase, projectId: project.id, iterationId: iteration.id, name: '退款期限', value: '退款期限为 14 天',
    factStatus: 'confirmed', factKey: 'refund.deadline', replacesId: projectFact.id })
  const otherFact = store.saveConfig('resources', { ...factBase, projectId: otherProject.id, name: '退款期限', value: '退款期限为 30 天',
    factStatus: 'confirmed', factKey: 'refund.deadline' })
  const linkOnly = store.saveConfig('resources', { ...factBase, projectId: project.id, iterationId: iteration.id, name: '工单入口', category: '参考',
    kind: 'url', value: 'https://example.invalid/tickets', fetch: false, prompt: '需登录后查看工单' })
  const account = store.saveAccount({ name: '工单系统', origin: 'https://example.invalid', type: 'bearer', credentialSource: 'environment',
    secretEnv: 'FRONT_DAY_KNOWLEDGE_REUSE_TOKEN', username: '', header: '', usage: '' })
  const protectedPage = store.saveConfig('resources', { ...factBase, projectId: project.id, iterationId: iteration.id, name: '受保护工单页', category: '参考',
    kind: 'url', value: 'https://example.invalid/tickets/detail', fetch: true, accountId: account.id, prompt: '读取工单详情正文', critical: true })
  function dispatch(goal: string, options: Partial<Dispatch> = {}) {
    return workflow.dispatch({ requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: engine.id, brief: '', goal, ...options })
  }
  async function execute(goal: string, options: Partial<Dispatch> = {}) {
    const run = await dispatch(goal, options)
    await workflow.waitForCleanup()
    return workflow.requireRun(run.id)
  }
  return { h, store, workflow, engine, project, otherProject, iteration, otherIteration, projectFact, iterationFact, otherFact, linkOnly, protectedPage, dispatch, execute }
}

test('A\'s supplement does not reach independent task B until saved; once confirmed, B receives the current version without a continuation chain', async t => {
  const f = await setup(t)
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('must not prefetch a protected page') })

  // A: a one-sentence supplement arrives in the same local session and is actually delivered to the executor.
  const a = await f.dispatch('修复退款截止日判断\nHOLD_FOR_CANCEL')
  await waitUntil(() => !!f.store.getRun(a.id)?.attempts[0]?.[0]?.sessionId
    && f.store.history(a.id, 0).some(event => event.kind === 'turn' && event.name === 'started'), 'A turn started')
  await delay(550)
  await f.workflow.followup(a.id, supplement)
  await waitUntil(() => f.store.history(a.id, 0).some(event => event.kind === 'turn' && event.name === 'supplement' && (event.data as { text?: string }).text === supplement), 'A supplement delivered')
  const aTurnId = conversationTurns(f.store, f.workflow.requireRun(a.id))[0].id
  f.workflow.stop(a.id)
  await f.workflow.waitForCleanup()
  assert.equal(f.store.getRun(a.id)?.status, 'stopped')

  // B0: before the supplement is saved, an independent session only gets the maintained 14-day version.
  const b0 = await f.execute('补退款截止日测试')
  assert.equal(b0.status, 'succeeded', b0.error)
  const prompt0 = taskPrompt(f.store, b0.id)
  assert.equal(b0.continuation, undefined)
  assert.equal(b0.attempts[0][0].promptContext?.submitted.mode, 'fresh')
  assert.match(prompt0, /退款期限为 14 天/)
  assert.doesNotMatch(prompt0, /退款期限为 7 天|退款期限为 30 天/)
  assert.doesNotMatch(prompt0, new RegExp(supplement))
  assert.doesNotMatch(prompt0, /读取工单详情正文|tickets\/detail/)
  assert.equal(network.mock.callCount(), 0)
  assert.equal(b0.attempts[0][0].promptContext?.submitted.items.find(item => item.id === 'resource:' + f.protectedPage.id)?.status, 'on-demand')

  // Save and confirm this business fact through the current-message memory and resource entry.
  const remembered = remember(f.store, { origin: { kind: 'message', runId: a.id, turnId: aTurnId, field: 'input', scope: 'project' },
    text: supplement, knowledge: 'fact' })
  assert.equal(remembered.status, 'pending')
  const pending = listProjectExperiences(f.store, f.project.id).find(item => item.text === supplement)!
  assert.equal(pending.sources[0].turnId, aTurnId)
  const draft = createFactDraft(f.store, pending.id, { revision: pending.revision, name: '退款起算规则', factKey: 'refund.start', text: supplement })
  const resource = f.store.getConfig('resources', draft.id)!
  assert.equal(resource.factStatus, 'pending')
  f.store.saveConfig('resources', { ...resource, factStatus: 'confirmed' }, resource.id)

  // B1: a new independent task receives the fact at the right version without pasting A's conversation.
  const b1 = await f.execute('补退款截止日测试')
  assert.equal(b1.status, 'succeeded', b1.error)
  const prompt1 = taskPrompt(f.store, b1.id)
  assert.equal(b1.continuation, undefined)
  assert.notEqual(b1.id, a.id)
  assert.equal(f.store.runRootId(b1.id) ?? b1.id, b1.id)
  assert.equal(b1.attempts[0][0].promptContext?.submitted.mode, 'fresh')
  assert.doesNotMatch(taskPrompt(f.store, b1.id).split('## 任务目标')[1]?.split('## ')[0] ?? '', new RegExp(supplement), 'the goal itself should not contain the rule being verified')
  assert.match(prompt1, new RegExp(supplement))
  assert.equal(b1.attempts[0][0].promptContext?.submitted.items.find(item => item.id === 'resource:' + draft.id)?.status, 'included')
  assert.match(prompt1, /退款期限为 14 天/)
  assert.doesNotMatch(prompt1, /退款期限为 7 天|退款期限为 30 天/)

  // Control: continuing within the same session reuses the original session rather than verifying through an independent task.
  const continued = await f.execute('继续核对退款边界', { continuation: { parentId: a.id, mode: 'resume' } })
  assert.equal(continued.status, 'succeeded', continued.error)
  assert.equal(continued.continuation?.parentId, a.id)
  assert.equal(f.store.runRootId(continued.id), a.id)
  assert.equal(continued.attempts[0][0].promptContext?.submitted.mode, 'resume')
})

test('cross-iteration, cross-project, disabled memory, and protected resources each keep their boundaries', async t => {
  const f = await setup(t)
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('must not access external pages') })

  const january = await f.execute('补退款截止日测试', { iterationId: f.otherIteration.id })
  assert.equal(january.status, 'succeeded', january.error)
  const januaryPrompt = taskPrompt(f.store, january.id)
  assert.match(januaryPrompt, /退款期限为 7 天/)
  assert.doesNotMatch(januaryPrompt, /退款期限为 14 天|退款期限为 30 天/)
  assert.doesNotMatch(januaryPrompt, new RegExp(supplement))

  const other = await f.execute('补退款截止日测试', { projectId: f.otherProject.id, iterationId: undefined })
  assert.equal(other.status, 'succeeded', other.error)
  const otherPrompt = taskPrompt(f.store, other.id)
  assert.match(otherPrompt, /退款期限为 30 天/)
  assert.doesNotMatch(otherPrompt, /退款期限为 7 天|退款期限为 14 天/)
  assert.doesNotMatch(otherPrompt, new RegExp(supplement))

  const text = '核对退款前先整理送达记录'
  const memoryId = randomUUID()
  f.store.db.prepare('INSERT INTO project_experiences VALUES (?, ?, NULL, ?, ?, ?)').run(memoryId, f.project.id, 'knowledge-reuse-memory',
    new Date().toISOString(), JSON.stringify({ id: memoryId, projectId: f.project.id, text, status: 'active',
      revision: 1, sources: [] }))
  const active = await f.execute('核对退款边界')
  assert.match(taskPrompt(f.store, active.id), new RegExp(text))
  const [memory] = listProjectExperiences(f.store, f.project.id)
  updateExperience(f.store, f.project.id, memory.id, { ...memory, status: 'disabled' })
  const disabled = await f.execute('核对退款边界')
  assert.doesNotMatch(taskPrompt(f.store, disabled.id), new RegExp(text))

  assert.doesNotMatch(taskPrompt(f.store, active.id), /读取工单详情正文|tickets\/detail/)
  assert.equal(active.attempts[0][0].promptContext?.submitted.items.find(item => item.id === 'resource:' + f.protectedPage.id)?.status, 'on-demand')
  assert.equal(network.mock.callCount(), 0)
})

test('saved tasks compare the stored snapshot with the latest resources, distinguishing supersession, scope, redacted removal, and unknown bodies', async t => {
  const f = await setup(t)
  const saved = await f.dispatch('核对退款期限', { start: false })
  assert.equal(f.store.getRun(saved.id)?.status, 'saved')
  assert.deepEqual(f.workflow.contextDifference(saved.id).changes, [])

  // Updating an existing resource counts as a change.
  f.store.saveConfig('resources', { ...f.iterationFact, value: '退款期限为 15 天' }, f.iterationFact.id)
  let difference = f.workflow.contextDifference(saved.id)
  assert.ok(difference.changes.some(change => change.kind === 'updated' && change.label.includes('退款期限')))

  // Explicit replacement is flagged separately, not lumped in with ordinary additions.
  const { id: _iterationId, ...iterationBase } = f.iterationFact
  f.store.saveConfig('resources', { ...iterationBase, name: '退款期限新版',
    value: '退款期限为 14 天', replacesId: f.iterationFact.id })
  difference = f.workflow.contextDifference(saved.id)
  assert.ok(difference.changes.some(change => change.kind === 'superseded' && change.detail?.includes('退款期限')))

  // Removed sources expose neither name nor body; the body version of online resources is unknown.
  f.store.deleteConfig('resources', f.linkOnly.id)
  const { id: _linkId, ...linkBase } = f.linkOnly
  f.store.saveConfig('resources', { ...linkBase, name: '在线规范', kind: 'url', fetch: true, value: 'https://example.invalid/spec' })
  difference = f.workflow.contextDifference(saved.id)
  assert.ok(difference.changes.some(change => change.kind === 'removed' && change.redacted && !change.label && !change.before && !change.after))
  assert.equal(difference.partial, true)

  // Comparison works without modifying the saved record.
  assert.equal(f.store.getRun(saved.id)?.resources.find(resource => resource.id === f.iterationFact.id)?.value, '退款期限为 14 天')

  // Legacy records without snapshot fields only report that comparison is unavailable; changes are not guessed.
  const legacy = { ...f.store.getRun(saved.id)!, id: randomUUID(), resources: undefined as never }
  f.store.saveRun(legacy)
  assert.deepEqual(f.workflow.contextDifference(legacy.id), { changes: [], incomplete: true })
})


test('message memory returns the real entry receipt; duplicate saves create nothing and keep source location', async t => {
  const f = await setup(t)
  const run = await f.execute('核对退款规则')
  const turn = conversationTurns(f.store, run).find(item => item.input.trim())!
  const input = { origin: { kind: 'message' as const, runId: run.id, turnId: turn.id, field: 'input' as const, scope: 'project' as const },
    text: '退款以支付成功时间起算', knowledge: 'fact' as const }
  const result = remember(f.store, input)
  assert.equal(result.status, 'pending')
  assert.equal(result.entry.status, 'pending')
  assert.equal(result.entry.projectId, f.project.id)
  assert.equal(result.entry.scope, 'project')
  assert.equal(result.entry.revision, 1)
  assert.equal(result.source?.runId, run.id)
  assert.equal(result.source?.turnId, turn.id)
  assert.equal(result.source?.attempt, turn.attempt)
  const stored = listProjectExperiences(f.store, f.project.id).find(item => item.id === result.entry.id)!
  assert.equal(stored.text, '退款以支付成功时间起算')
  assert.equal(stored.sources[0].turnId, turn.id)
  assert.throws(() => remember(f.store, input), (error: unknown) =>
    error instanceof ExperienceDuplicateError && error.existing?.id === result.entry.id && error.matchedSource && /相同记忆/.test(error.message))
  assert.equal(listProjectExperiences(f.store, f.project.id).length, 1)
  const otherRun = await f.execute('核对另一条规则')
  const otherTurn = conversationTurns(f.store, otherRun).find(item => item.input.trim())!
  assert.throws(() => remember(f.store, { ...input, origin: { ...input.origin, runId: otherRun.id, turnId: otherTurn.id } }), (error: unknown) =>
    error instanceof ExperienceDuplicateError && error.existing?.id === result.entry.id && !error.matchedSource)
  const current = listProjectExperiences(f.store, f.project.id).find(item => item.id === result.entry.id)!
  updateExperience(f.store, f.project.id, current.id, { ...current, status: 'disabled' })
  assert.throws(() => remember(f.store, input), (error: unknown) =>
    error instanceof ExperienceDuplicateError && error.matchedSource && error.existing?.status === 'disabled' && error.existing?.revision === 2)

  const iterRun = await f.execute('核对退款规则', { iterationId: f.iteration.id })
  const iterTurn = conversationTurns(f.store, iterRun).find(item => item.input.trim())!
  const scoped = remember(f.store, { origin: { kind: 'message', runId: iterRun.id, turnId: iterTurn.id, field: 'input', scope: 'iteration' },
    text: '本迭代退款以签收时间起算', knowledge: 'decision' })
  assert.equal(scoped.status, 'active')
  assert.equal(scoped.entry.scope, 'iteration')
  assert.equal(scoped.entry.iterationId, f.iteration.id)
  assert.throws(() => remember(f.store, { ...input, origin: { ...input.origin, turnId: 'missing' } }), /来源消息/)
})

test('pending facts converted to resources still need explicit confirmation and replacement, and another iteration does not carry the new rule', async t => {
  const f = await setup(t)
  const a = await f.execute('核对退款规则', { iterationId: f.iteration.id })
  const turn = conversationTurns(f.store, a).find(item => item.input.trim())!
  const remembered = remember(f.store, { origin: { kind: 'message', runId: a.id, turnId: turn.id, field: 'input', scope: 'iteration' },
    text: supplement, knowledge: 'fact' })
  assert.equal(remembered.entry.iterationId, f.iteration.id)
  const pending = listProjectExperiences(f.store, f.project.id).find(item => item.id === remembered.entry.id)!
  const draft = createFactDraft(f.store, pending.id, { revision: pending.revision, name: '退款起算规则', factKey: 'refund.start', text: supplement })
  assert.equal(draft.status, 'pending')
  assert.equal(draft.iterationId, f.iteration.id)
  const inIteration = await f.execute('补退款截止日测试', { iterationId: f.iteration.id })
  assert.match(taskPrompt(f.store, inIteration.id), /待确认/)
  assert.match(taskPrompt(f.store, inIteration.id), new RegExp(supplement))
  const inJanuary = await f.execute('补退款截止日测试', { iterationId: f.otherIteration.id })
  assert.doesNotMatch(taskPrompt(f.store, inJanuary.id), new RegExp(supplement))

  const resource = f.store.getConfig('resources', draft.id)!
  f.store.saveConfig('resources', { ...resource, factStatus: 'confirmed', replacesId: f.projectFact.id }, resource.id)
  const confirmed = await f.execute('补退款截止日测试', { iterationId: f.iteration.id })
  const prompt = taskPrompt(f.store, confirmed.id)
  assert.equal(prompt.split(supplement).length - 1, 1)
  assert.doesNotMatch(prompt, /退款期限为 7 天|退款期限为 30 天/)
  assert.ok(listProjectExperiences(f.store, f.project.id).every(item => item.status !== 'active'))
})

test('K23 A–F end-to-end reuse chain: suggestion confirmation, actual prompts, latest revision, scope, archive/restore, and acceptance correction', { timeout: 60_000 }, async t => {
  const f = await setup(t)
  const fetchMock = t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.includes('controlled-doc')) return new Response('受控读取正文', { headers: { 'Content-Type': 'text/plain' } })
    throw new Error('must not prefetch an unauthorized or unread page: ' + url)
  })
  const onDemand = f.store.saveConfig('resources', { projectId: f.project.id, iterationId: f.iteration.id,
    name: '发布检查清单', category: '参考', kind: 'url', value: 'https://example.invalid/controlled-doc',
    fetch: true, prompt: '仅在需要时读取发布清单正文', accountId: '' })

  // A: initial goal plus a user supplement, with the supplement actually delivered to the executor.
  const a = await f.dispatch('修复退款核对流程\nHOLD_FOR_CANCEL')
  await waitUntil(() => !!f.store.getRun(a.id)?.attempts[0]?.[0]?.sessionId
    && f.store.history(a.id, 0).some(event => event.kind === 'turn' && event.name === 'started'), 'A turn started')
  await delay(550)
  const projectRule = '以后退款核对先检查支付流水'
  await f.workflow.followup(a.id, projectRule)
  await waitUntil(() => f.store.history(a.id, 0).some(event => event.kind === 'turn' && event.name === 'supplement'
    && (event.data as { text?: string }).text === projectRule), 'A supplement delivered')
  f.workflow.stop(a.id)
  await f.workflow.waitForCleanup()

  // B: a similar independent task surfaces a suggestion, but the actual prompt excludes unconfirmed knowledge.
  const b = await f.execute('补退款核对流程测试')
  assert.equal(b.status, 'succeeded', b.error)
  assert.doesNotMatch(taskPrompt(f.store, b.id), new RegExp(projectRule))
  const suggestion = (await import('../server/knowledge-suggestions.ts')).knowledgeSuggestions(f.store, { projectId: f.project.id, runId: b.id })
    .find(item => item.text === projectRule)
  assert.ok(suggestion, 'similar independent task B surfaces reusable knowledge suggestion')
  assert.equal(suggestion.applicability, 'project')
  assert.equal(suggestion.classification, 'project_rule')
  assert.equal(suggestion.knowledge, 'preference')
  const savedRule = (await import('../server/knowledge-suggestions.ts')).applyKnowledgeSuggestion(f.store, {
    action: 'save_project', fingerprint: suggestion.fingerprint, projectId: f.project.id, runId: b.id,
  })
  assert.equal(savedRule.entry?.scope, 'project')
  assert.equal(savedRule.entry?.status, 'active')

  // Iteration-scoped requirements are saved separately from project rules; the user decides the scope.
  const iterationRule = '本迭代退款核对先走人工复核'
  const savedIterationRule = (await import('../server/project-experiences.ts')).saveKnowledgeSuggestion(f.store, {
    projectId: f.project.id, iterationId: f.iteration.id, scope: 'iteration', text: iterationRule,
    knowledge: 'preference', sources: [],
  })
  assert.equal(savedIterationRule.entry.scope, 'iteration')

  // C: a new independent task with only a goal actually receives confirmed knowledge, while authorized resources without preloading stay on-demand.
  const c = await f.execute('退款核对流程')
  assert.equal(c.status, 'succeeded', c.error)
  assert.equal(c.continuation, undefined)
  assert.equal(f.store.runRootId(c.id) ?? c.id, c.id)
  const promptC = taskPrompt(f.store, c.id)
  assert.match(promptC, new RegExp(projectRule), 'confirmed project rule delivered in actual submitted prompt')
  assert.match(promptC, new RegExp(iterationRule), 'iteration-scoped rule delivered in the same iteration')
  assert.doesNotMatch(promptC, /受控读取正文/)
  assert.equal(c.attempts[0][0].promptContext?.submitted.items.find(item => item.id === 'resource:' + onDemand.id)?.status, 'on-demand')
  assert.ok(c.attempts[0][0].projectExperiences?.some(item => item.id === savedRule.entry?.id && item.text === projectRule))
  assert.equal(fetchMock.mock.callCount(), 0, 'on-demand document is not prefetched during task preparation')

  // Controlled read: reading on demand at runtime is what produces a body record; the prompt still does not preload the body.
  const reading = await f.dispatch('退款核对流程\nHOLD_FOR_CANCEL')
  await waitUntil(() => !!f.store.getRun(reading.id)?.attempts[0]?.[0]?.sessionId
    && f.store.history(reading.id, 0).some(event => event.kind === 'turn' && event.name === 'started'), 'reading task started')
  await f.workflow.readContext(reading.id, 0, 'resource:' + onDemand.id)
  assert.ok(fetchMock.mock.callCount() >= 1)
  f.workflow.stop(reading.id)
  await f.workflow.waitForCleanup()
  const readingStored = f.store.getRun(reading.id)!
  const access = readingStored.attempts[0][0].materialAccess?.find(item => item.id === 'resource:' + onDemand.id)
  assert.ok(access && access.body === 1 && access.lastResult === 'body', 'controlled read records a body read only for the explicit context request')
  assert.doesNotMatch(taskPrompt(f.store, reading.id), /受控读取正文/)

  // D: after correcting knowledge, a new independent task uses the latest revision rather than the old one.
  const currentRule = listProjectExperiences(f.store, f.project.id).find(item => item.id === savedRule.entry?.id)!
  const newerRule = '以后退款核对先确认订单号与支付流水一致'
  updateExperience(f.store, f.project.id, currentRule.id, { ...currentRule, text: newerRule })
  const d = await f.execute('退款核对流程')
  const promptD = taskPrompt(f.store, d.id)
  assert.match(promptD, new RegExp(newerRule), 'new independent task uses the latest confirmed revision')
  assert.doesNotMatch(promptD, new RegExp(projectRule), 'old revision is no longer current')
  assert.ok(d.attempts[0][0].projectExperiences?.some(item => item.id === savedRule.entry?.id && item.revision === currentRule.revision + 1))

  // E: switching iterations keeps project rules and does not misuse another iteration's scoped requirements.
  const otherIterationRun = await f.execute('退款核对流程', { iterationId: f.otherIteration.id })
  const otherPrompt = taskPrompt(f.store, otherIterationRun.id)
  assert.match(otherPrompt, new RegExp(newerRule))
  assert.doesNotMatch(otherPrompt, new RegExp(iterationRule))
  const otherProject = await f.execute('退款核对流程', { projectId: f.otherProject.id, iterationId: undefined })
  assert.doesNotMatch(taskPrompt(f.store, otherProject.id), new RegExp(newerRule))

  // Acceptance correction: the failure cause creates a pending correction experience that benefits later independent tasks once confirmed; it is not injected before confirmation.
  const reviewItemId = randomUUID()
  const reviewRun = await f.execute('退款核对流程', { reviewItems: [{ id: reviewItemId, text: '核对退款时间' }] })
  assert.equal(reviewRun.status, 'succeeded', reviewRun.error)
  const correctionText = '退款核对时同步确认支付成功时间'
  const reviewed = f.workflow.review(reviewRun.id, reviewItemId, {
    revision: f.store.getRun(reviewRun.id)!.revision!, status: 'failed', cause: 'missing', correction: correctionText,
  })
  assert.equal(reviewed.correction?.created, true)
  const pendingCorrection = listProjectExperiences(f.store, f.project.id).find(item => item.id === reviewed.correction?.entry?.id)!
  assert.equal(pendingCorrection.status, 'pending')
  const beforeCorrection = await f.execute('退款核对流程')
  assert.doesNotMatch(taskPrompt(f.store, beforeCorrection.id), new RegExp(correctionText), 'unconfirmed correction is not injected')
  updateExperience(f.store, f.project.id, pendingCorrection.id, { ...pendingCorrection, status: 'active' })
  const afterCorrection = await f.execute('退款核对流程')
  assert.match(taskPrompt(f.store, afterCorrection.id), new RegExp(correctionText), 'confirmed acceptance correction reaches later independent task')

  // F: after disabling/deleting project rules and archiving/restoring iterations, later tasks and historical evidence both stay correct.
  const latestRule = listProjectExperiences(f.store, f.project.id).find(item => item.id === savedRule.entry?.id)!
  updateExperience(f.store, f.project.id, latestRule.id, { ...latestRule, status: 'disabled' })
  const withoutRule = await f.execute('退款核对流程', { iterationId: f.otherIteration.id })
  assert.doesNotMatch(taskPrompt(f.store, withoutRule.id), new RegExp(newerRule), 'disabled knowledge is not injected into later tasks')
  const historicalD = f.store.getRun(d.id)!
  assert.ok(historicalD.attempts[0][0].projectExperiences?.some(item => item.text === newerRule),
    'historical execution evidence remains unchanged after the knowledge is disabled')

  const disabled = listProjectExperiences(f.store, f.project.id).find(item => item.id === latestRule.id)!
  const { deleteExperience } = await import('../server/project-experiences.ts')
  deleteExperience(f.store, disabled.id, disabled.revision)
  const afterDelete = await f.execute('退款核对流程')
  assert.doesNotMatch(taskPrompt(f.store, afterDelete.id), new RegExp(newerRule))
  assert.ok(storePromptStillContains(f.store, d.id, newerRule), 'deleted knowledge does not rewrite historical task input evidence')

  f.store.changeIteration(f.iteration.id, 'archive')
  const archivedTask = await f.execute('退款核对流程', { iterationId: f.otherIteration.id })
  assert.doesNotMatch(taskPrompt(f.store, archivedTask.id), new RegExp(iterationRule))
  f.store.changeIteration(f.iteration.id, 'restore')
  f.store.changeIteration(f.iteration.id, 'activate')
  const restored = await f.execute('退款核对流程')
  assert.match(taskPrompt(f.store, restored.id), new RegExp(iterationRule), 'restored iteration knowledge is usable again in scope')
  assert.match(taskPrompt(f.store, restored.id), new RegExp(correctionText))
})

function storePromptStillContains(store: Store, runId: string, text: string) {
  return store.history(runId, 0).some(event => event.kind === 'input' && String((event.data as { text?: string })?.text ?? '').includes(text))
}

test('K23 retries, continuations, and branches reuse or refresh knowledge without changing historical records', { timeout: 60_000 }, async t => {
  const f = await setup(t)
  const { saveKnowledgeSuggestion } = await import('../server/project-experiences.ts')
  const { entry } = saveKnowledgeSuggestion(f.store, {
    projectId: f.project.id, scope: 'project', text: '以后退款核对先核对订单号',
    knowledge: 'preference', sources: [],
  })
  void entry
  const initial = listProjectExperiences(f.store, f.project.id).find(item => item.text === '以后退款核对先核对订单号')!

  // Retry: after a failure, updating knowledge makes a context-refreshing retry use the latest revision while the first attempt's historical prompt stays intact.
  const failing = await f.dispatch('退款核对流程 FIXTURE_FAIL_TURNS')
  await f.workflow.waitForCleanup()
  const stopped = f.store.getRun(failing.id)!
  assert.equal(stopped.status, 'failed')
  const historicalPrompt = taskPrompt(f.store, stopped.id)
  assert.match(historicalPrompt, new RegExp(initial.text))
  const revised = '以后退款核对先核对订单号与支付状态'
  updateExperience(f.store, f.project.id, initial.id, { ...initial, text: revised })
  for (let attempt = 0; attempt < 4; attempt++) {
    await f.workflow.retry(stopped.id)
    await f.workflow.waitForCleanup()
  }
  const retried = f.store.getRun(stopped.id)!
  assert.equal(retried.status, 'succeeded', retried.error)
  const inputs = f.store.history(stopped.id, 0).filter(event => event.kind === 'input')
  assert.match(String((inputs[0]?.data as { text?: string })?.text ?? ''), new RegExp(initial.text))
  assert.match(String((inputs.at(-1)?.data as { text?: string })?.text ?? ''), new RegExp(revised))
  assert.ok(retried.attempts[0].at(-1)?.projectExperiences?.some(item => item.text === revised))

  // Continuation: after knowledge changes, a resume in the original session receives the updated experience, not the old text.
  const parent = await f.execute('退款核对流程')
  assert.equal(parent.status, 'succeeded', parent.error)
  const parentPrompt = taskPrompt(f.store, parent.id)
  assert.match(parentPrompt, new RegExp(revised))
  const latest = listProjectExperiences(f.store, f.project.id).find(item => item.id === initial.id)!
  const latestText = '以后退款核对先核对订单号与支付状态并留痕'
  updateExperience(f.store, f.project.id, latest.id, { ...latest, text: latestText })
  const continued = await f.execute('继续核对退款流程', { continuation: { parentId: parent.id, mode: 'resume' } })
  assert.equal(continued.status, 'succeeded', continued.error)
  assert.equal(continued.continuation?.mode, 'resume')
  assert.equal(f.store.runRootId(continued.id), parent.id)
  assert.match(taskPrompt(f.store, continued.id), new RegExp(latestText))
  assert.ok(continued.attempts[0][0].projectExperiences?.some(item => item.text === latestText))
  assert.ok(storePromptStillContains(f.store, parent.id, revised))

  // Branch: a new session forked from a turn uses the currently active knowledge.
  const turn = conversationTurns(f.store, f.store.getRun(parent.id)!).find(item => item.seq)
  assert.ok(turn, 'parent has a forkable turn')
  const branch = await f.execute('分支继续退款核对', { continuation: { parentId: parent.id, mode: 'fork', turn: turn.seq } })
  assert.equal(branch.status, 'succeeded', branch.error)
  assert.equal(branch.continuation?.mode, 'fork')
  assert.match(taskPrompt(f.store, branch.id), new RegExp(latestText))
  assert.ok(branch.attempts[0][0].projectExperiences?.some(item => item.text === latestText))
})
