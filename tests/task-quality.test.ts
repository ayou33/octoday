import { projectStrategy, changeStrategy, strategyMetrics } from '../server/run/strategy.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { configSchemas, dispatchSchema } from '../shared/schemas.ts'
import { taskQuality } from '../server/run/quality.ts'
import { accessReport, recordAccess } from '../shared/task-quality.ts'
import { analyzeResourceBasis } from '../shared/task-evidence.ts'
import { diagnoseSelection, normalizeResourceId } from '../server/run/selection-diagnosis.ts'
import type { Attempt, Resource, Run } from '../shared/contracts.ts'
import { preparePrompts } from '../server/run/workflow-context.ts'
import { effectiveFacts, linkError, resourceIssues, factConflicts } from '../shared/facts.ts'

// Goals, resource names, categories, labels, and prompt/snapshot text remain
// Chinese because task-focus inference, resource ranking, fact matching, and
// selection diagnosis operate on Chinese text, and assertions expect localized
// Chinese product output.

const base = { name: '奖励发放', category: '需求', kind: 'text' as const, value: '自动发放', prompt: '产品已确认',
  fetch: false, accountId: '', factStatus: 'confirmed' as const, critical: true as const }

function fixture(t: test.TestContext) {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Project', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.getConfig('engines', 'codex-default')!
  const resource = store.saveConfig('resources', { ...base, projectId: project.id })
  const input = dispatchSchema.parse({ requestId: randomUUID(), goal: '核对发放条件', projectId: project.id, engineId: engine.id, start: false })
  return { store, workflow, project, resource, input }
}

test('After selecting business change, the task preview includes a new-vs-old rule comparison and boundary verification guidance', async t => {
  const { workflow, input } = fixture(t)
  const preview = await workflow.previewNewTask({ ...input, taskType: 'business-change' }, 0)
  assert.match(preview.text, /任务类型 · 业务调整/)
  assert.match(preview.text, /原规则、新规则/)
  assert.match(preview.text, /生效边界/)
})

test('Facts are compared by task authorization and level without automatically adopting conflicts or historical conclusions', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const iteration = store.saveIteration({ projectId: project.id, name: 'Current iteration', description: '' })
  input.iterationId = iteration.id
  const other = store.saveConfig('resources', { ...base, name: ' 奖励发放 ', value: '手动领取', projectId: project.id, iterationId: iteration.id })
  assert.equal(configSchemas.resources.parse(resource).critical, true)
  assert.equal(configSchemas.resources.safeParse({ ...resource, kind: 'url' }).success, false)
  assert.equal(factConflicts([resource, other]).size, 2)
  const preview = await workflow.previewNewTask(input, 0)
  assert.match(preview.text, /存在冲突/)
  assert.equal(preview.items.filter(item => item.conflict).length, 2)
  store.saveConfig('resources', { ...other, factStatus: 'superseded' }, other.id)
  const latest = await workflow.previewNewTask(input, 0)
  assert.doesNotMatch(latest.text, /手动领取|存在冲突/)
  assert.match(latest.text, /已被替代/)
  assert.equal(latest.items.filter(item => item.critical).length, 1)
})

test('Record paths, page numbers, and failure counts; finished attempts are unaffected by re-reading', () => {
  const resource: Resource = { ...base, id: 'r', projectId: 'p', kind: 'file', factStatus: undefined }
  const attempt: Attempt = { status: 'running', number: 1, startedAt: '', materialAccess: [],
    promptContext: { submitted: { mode: 'fresh', items: [{ id: 'resource:r', label: '文件', status: 'on-demand', critical: true }] } } }
  recordAccess(attempt, resource, 'http', { content: 'private.txt' })
  recordAccess(attempt, resource, 'tool', { local: { files: [] } })
  recordAccess(attempt, resource, 'tool', undefined)
  assert.equal(accessReport(attempt)[0].hasBody, false)
  // A Chinese body marker cannot collide with English JSON field names when checking leakage.
  const url = { ...resource, kind: 'url' as const, fetch: true }
  recordAccess(attempt, url, 'tool', { content: '内容' }, 2)
  recordAccess(attempt, url, 'tool', { content: '内容' }, 2)
  attempt.status = 'succeeded'
  recordAccess(attempt, url, 'tool', { content: '内容' }, 3)
  assert.deepEqual(attempt.materialAccess?.[1], { id: 'resource:r', channel: 'tool', reference: 1, body: 2, failed: 1, pages: [2], recovered: true, lastResult: 'body', lastSeq: 3 })
  assert.doesNotMatch(JSON.stringify(attempt.materialAccess), /private|内容/)
})

test('Authenticated resources are recommended by the current goal, unrelated entries are preserved, and explicit selections take precedence', async t => {
  const { workflow, input, store, project } = fixture(t)
  const doc = store.saveConfig('resources', { projectId: project.id, name: '缺陷清单', category: '需求',
    kind: 'url', value: 'https://docs.example.invalid/issues', prompt: '', fetch: true, accountId: '', critical: true,
    tags: ['崩溃报告'] })
  const run = await workflow.dispatch({ ...input, goal: '排查集卡活动的预载策略' })
  run.stages[0].engine = { id: 'api:test', name: 'API', kind: 'api', provider: 'openai', model: 'test', mode: 'ask' }
  const entry = run.resources.find(item => item.id === doc.id)!
  entry.accountId = 'fixture-account'
  const prepare = async () => (await preparePrompts(store, () => '', run, run.stages[0], AbortSignal.timeout(2000))).freshAssembly()
  const first = await prepare()
  assert.ok(first.text.includes('resource:' + doc.id))
  assert.equal(first.context.items.find(item => item.id === 'resource:' + doc.id)?.status, 'on-demand')
  assert.doesNotMatch(first.text, /关键资料 · .*缺陷清单|"缺陷清单" · resource:|docs.example.invalid/)
  run.goal = '核对崩溃报告'
  assert.match((await prepare()).text, /关键资料 · .*缺陷清单/)
  run.goal = '输出对应的 issue ID'
  assert.match((await prepare()).text, /"缺陷清单" · resource:/)
  run.goal = '继续处理以下问题\n3 修改开关'
  assert.match((await prepare()).text, /"缺陷清单" · resource:/)
  run.goal = '调整预载资源清单'
  const parent = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: '核对缺陷清单' })
  run.continuation = { parentId: parent.id, mode: 'handoff', parentTitle: '核对缺陷清单' }
  assert.doesNotMatch((await prepare()).text, /关键资料 · .*缺陷清单|"缺陷清单" · resource:/)
  run.extraResourceIds = [doc.id]
  assert.match((await prepare()).text, /关键资料 · .*缺陷清单/)
})

test('Provider API tasks cannot start, while executed records remain measurable and archivable', async t => {
  const { store, workflow, resource, input, project } = fixture(t)
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture' }, 'fixture-key')
  await assert.rejects(workflow.dispatch({ ...input, requestId: randomUUID(), engineId: api.id, goal: '核对发放条件' }), /仅用于提示词优化/)
  const itemId = randomUUID()
  const run = await workflow.dispatch({ ...input, taskType: 'design', goal: '按设计稿还原发放按钮', reviewItems: [{ id: itemId, text: '奖励到账' }] })
  run.status = 'succeeded'
  run.started = true
  run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt,
    preparation: { ms: 1, promptChars: 10 },
    focus: { type: 'design', version: 3, stage: '实现', secondary: [], specified: false },
    materialAccess: [{ id: 'resource:' + resource.id, channel: 'http', body: 1, reference: 0, failed: 0, pages: [] }],
    promptContext: { submitted: { mode: 'fresh', items: [{ id: 'resource:' + resource.id, label: '规则', status: 'included', critical: true }] } } }]]
  store.saveRun(run)
  for (const status of ['failed', 'passed'] as const) {
    workflow.review(run.id, itemId, { status, revision: store.getRun(run.id)!.revision! })
  }
  const report = taskQuality(store, project.id)
  assert.equal(report.goals, 1)
  assert.equal(report.inferred, 1)
  assert.equal(report.matched, 1)
  assert.equal(report.measured, 1)
  assert.ok(report.promptChars > 0)
  assert.equal(report.firstPassed, 0)
  assert.equal(report.firstReviewed, 1)
  assert.equal(report.passed, 1)
  assert.equal(report.read, 1)
  assert.equal(report.critical, 1)
  assert.equal(report.sent, 1)
  assert.deepEqual(report.observed, [resource.id])
  assert.equal(taskQuality(store, project.id, 'other').tasks, 0)
  store.saveConfig('projects', { ...project, archivedAt: new Date().toISOString() }, project.id)
  assert.equal(taskQuality(store, project.id).tasks, 0)
})

test('Offline replay on the same sample counts newly consistent top-five names, excludes unauthorized resources, and deduplicates by attempt', async t => {
  const { store, workflow, project, input } = fixture(t)
  const run = await workflow.dispatch({ ...input, taskType: 'verification', goal: '只验证金币，不要修复' })
  run.status = 'succeeded'
  run.started = true
  const items = ['甲', '乙', '丙', '丁', '戊', '资产', '金币'].map((label, i) => ({
    label, id: 'resource:' + i, status: i === 6 ? 'excluded' as const : 'on-demand' as const,
  }))
  run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt,
    promptContext: { submitted: { mode: 'fresh', items } },
    materialAccess: [5, 5, 6].map(i => ({ id: 'resource:' + i, channel: 'tool', body: 1, reference: 0, failed: 0, pages: [] })) }]]
  store.saveRun(run)
  const { replay } = taskQuality(store, project.id)
  assert.deepEqual(replay, { oldInferred: 1, oldMatched: 0, changed: 1, gained: 1, lost: 0,
    rankings: 1, readItems: 1, oldTop: 0, newTop: 1 })
})

test('Fact keys and explicit replacements apply within authorization, original project facts stay unchanged, and cyclic or out-of-scope references are rejected', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const iteration = store.saveIteration({ projectId: project.id, name: 'Special case', description: '' })
  const original = store.saveConfig('resources', { ...resource, factKey: 'reward.mode' }, resource.id)
  const other = store.saveConfig('resources', { ...base, projectId: project.id, iterationId: iteration.id,
    name: '领取方式', factKey: 'REWARD.MODE', value: '改为手动', replacesId: original.id })
  assert.equal(factConflicts([original, other]).size, 2)
  assert.equal(factConflicts(effectiveFacts([original, other])).size, 0)
  assert.ok(linkError({ ...original, relatedIds: [other.id] }, [other]))
  assert.ok(linkError({ ...original, replacesId: other.id }, [{ ...other, iterationId: undefined }]))
  assert.ok(linkError({ ...original, relatedIds: ['bad'] }, [{ ...other, id: 'bad', projectId: 'other' }]))
  assert.equal(configSchemas.resources.safeParse({ ...other, factStatus: 'pending' }).success, false)
  const current = { ...input, iterationId: iteration.id }
  const preview = await workflow.previewNewTask(current, 0)
  assert.match(preview.text, /改为手动/)
  assert.doesNotMatch(preview.text, /自动发放|存在冲突/)
  assert.match(preview.text, /已被替代/)
  assert.equal(store.getConfig('resources', original.id)?.factStatus, 'confirmed')
  assert.ok(resourceIssues([original, { ...other, replacesId: undefined, value: original.value }]).some(row => row.message.includes('相同')))
})

test('Local default tasks provide necessary information first, ordered indexes only locate resources, and bodies load only when reading an unrecommended page', async t => {
  const { store, workflow, project, input } = fixture(t)
  const add = (name: string, kind: 'text' | 'url', value: string) => store.saveConfig('resources', {
    projectId: project.id, name, kind, value, fetch: kind === 'url', category: '其他', prompt: '', accountId: '',
  })
  const other = add('运营看板', 'url', 'https://example.invalid/dashboard')
  const matched = add('报名规则', 'text', '报名仅允许一次')
  const pinned = add('必查', 'text', '明确指定的资料')
  const network = t.mock.method(globalThis, 'fetch', async () => new Response('看板正文', { headers: { 'Content-Type': 'text/plain' } }))
  const run = await workflow.dispatch({ ...input, goal: '核对报名规则', extraResourceIds: [pinned.id] })
  const prepared = await preparePrompts(store, () => 'http://localhost', run, run.stages[0], AbortSignal.timeout(2000))
  const { text, context } = prepared.freshAssembly()
  assert.match(text, /报名仅允许一次/)
  assert.match(text, /明确指定的资料/)
  assert.match(text, /context\?stage=0&view=guide/)
  assert.doesNotMatch(text, /运营看板|看板正文|example.invalid|project-runs/)
  assert.equal(context.items.find(i => i.id === 'resource:' + other.id)?.status, 'on-demand')
  const guide = await workflow.guidedContext(run.id, 0)
  assert.deepEqual(guide.items.slice(0, 2).map(row => row.id), [pinned, matched].map(item => 'resource:' + item.id))
  const entry = guide.items.find(row => row.id === 'resource:' + other.id)!
  assert.equal(entry.path, '/api/runs/' + run.id + '/context/' + encodeURIComponent(entry.id) + '?stage=0')
  assert.doesNotMatch(JSON.stringify(guide), /报名仅允许一次|看板正文|example.invalid/)
  assert.equal(network.mock.callCount(), 0)
  const detail = await workflow.readContext(run.id, 0, entry.id)
  assert.ok('content' in detail && detail.content === '看板正文')
  assert.equal(network.mock.callCount(), 1)
})

test('Only prefetch authorized highly relevant pages; critical and related resources are kept, and low-relevance resources remain on-demand', async t => {
  const { store, workflow, project, input, resource } = fixture(t)
  const urls = Array.from({ length: 10 }, (_, i) => store.saveConfig('resources', {
    projectId: project.id, name: '文档' + i, kind: 'url', value: 'https://example.invalid/' + i,
    prompt: '', fetch: true, accountId: '', category: '其他', critical: i === 6 ? true : undefined,
    apiShare: i === 7 ? 'excluded' : i === 8 ? 'on-demand' : 'auto', tags: i === 9 ? ['卡册'] : undefined,
  }))
  store.saveConfig('resources', { ...resource, relatedIds: [urls[5].id, urls[7].id] }, resource.id)
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    const path = new URL(url instanceof Request ? url.url : url).pathname
    seen.push(path)
    return new Response('模拟正文' + path, { headers: { 'Content-Type': 'text/plain' } })
  })
  const task = { ...input, goal: '修复卡册' }
  const preview = await workflow.previewNewTask(task, 0)
  assert.equal(seen.length, 0)
  assert.match(preview.items.find(item => item.id === 'resource:' + urls[9].id)?.detail ?? '', /标签/)
  const run = await workflow.dispatch(task)
  run.stages[0].engine = { id: 'api:test', name: 'API', kind: 'api', provider: 'openai', model: 'test', mode: 'ask' }
  const prepared = await preparePrompts(store, () => 'http://localhost', run, run.stages[0], AbortSignal.timeout(2000))
  assert.ok(['/5', '/6', '/9'].every(path => seen.includes(path)))
  assert.ok(!seen.includes('/7') && !seen.includes('/8'))
  assert.equal(seen.length, 6)
  const delayed = urls.slice(0, 5).find(item => !seen.includes(new URL(item.value).pathname))!
  const id = 'resource:' + delayed.id
  assert.equal(prepared.freshAssembly().context.items.find(item => item.id === id)?.status, 'on-demand')
  await workflow.readContext(run.id, 0, id)
  assert.ok(seen.includes(new URL(delayed.value).pathname))
})

test('Single-item checks return only availability status; missing files, links without fetching enabled, or archived projects do not report false positives', async t => {
  const { api } = await import('../server/http/api.ts')
  const { store, project, workflow } = fixture(t)
  const deps = { store: () => store, workflow: () => workflow } as Parameters<typeof api>[0]
  async function check(id: string) {
    const url = new URL('http://localhost/api/resource-health/' + id)
    let body = ''
    const res = { writeHead() {}, end(value: string) { body = value } }
    await api(deps, { method: 'POST' } as Parameters<typeof api>[1], res as unknown as Parameters<typeof api>[2], url, url.pathname.split('/').filter(Boolean))
    return JSON.parse(body)
  }
  const config = { projectId: project.id, name: '示例', category: '参考', kind: 'file' as const,
    value: 'package.json', accountId: '', prompt: '', fetch: false }
  const file = store.saveConfig('resources', config)
  assert.deepEqual(await check(file.id), { available: true })
  store.saveConfig('resources', { ...config, value: 'not-found-' + randomUUID() }, file.id)
  assert.deepEqual(await check(file.id), { available: false })
  const online = store.saveConfig('resources', { ...config, kind: 'url', value: 'https://example.invalid/doc' })
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('内部资料', { headers: { 'content-type': 'text/plain' } }))
  await assert.rejects(check(online.id), /未启用/)
  assert.equal(fetch.mock.callCount(), 0)
  store.saveConfig('resources', { ...online, fetch: true }, online.id)
  assert.deepEqual(await check(online.id), { available: true })
  store.saveConfig('projects', { ...project, archivedAt: new Date().toISOString() }, project.id)
  await assert.rejects(check(online.id), /已归档/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('Acceptance basis does not expand authorization and groups by actual delivery and manual conclusions; new requirements are not counted as strategy failures', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const item = { id: randomUUID(), text: '核对结果', resourceId: resource.id }
  const task = { ...input, reviewItems: [item] }
  const preview = await workflow.previewNewTask(task, 0)
  assert.ok(preview.text.includes('验收依据'))
  await assert.rejects(workflow.dispatch({ ...task, reviewItems: [{ ...item, resourceId: 'outside' }] }), /验收依据/)
  const run = await workflow.dispatch(task)
  run.status = 'succeeded'
  run.started = true
  run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt, materialAccess: [],
    focus: { type: 'verification', version: 3, stage: '检查', secondary: [], specified: false },
    promptContext: { submitted: { mode: 'fresh', items: [{ id: 'resource:' + resource.id, label: '规则', status: 'included' }] } } }]]
  store.saveRun(run)
  workflow.review(run.id, item.id, { revision: store.getRun(run.id)!.revision!, status: 'failed', cause: 'addition' })
  const { outcomes } = taskQuality(store, project.id)
  assert.equal(store.taskDelivery(run.id)?.items[0].resourceId, resource.id)
  assert.equal(outcomes.linked, 1)
  assert.equal(outcomes.delivered, 1)
  assert.equal(outcomes.causes.addition, 1)
  assert.deepEqual(outcomes.versions[3], { tasks: 1, retries: 0, first: 0, passed: 0 })
})

test('Offline comparison follows both rankings from execution time; rollback keeps history and rejects stale updates', async t => {
  const { store, workflow, project, input } = fixture(t)
  const local = store.saveConfig('engines', { name: 'Local test', provider: 'codex', mode: 'ask', model: 'test', executable: '' })
  for (let i = 0; i < 6; i++) store.saveConfig('resources', { ...base, name: '资料' + i, projectId: project.id, critical: undefined })
  const create = () => workflow.dispatch({ ...input, requestId: randomUUID(), taskType: 'verification', engineId: local.id })
  const current = await create()
  const prepare = () => preparePrompts(store, () => '', current, current.stages[0], AbortSignal.timeout(3000))
  const initial = (await prepare()).focusSnapshot.ranking!
  const last = current.resources.find(item => !initial.baseline.includes('resource:' + item.id))!
  const id = 'resource:' + last.id
  const read = { id, channel: 'http' as const, body: 1, reference: 0, failed: 0, pages: [1] }
  for (let i = 0; i < 2; i++) {
    const previous = await create()
    previous.status = 'succeeded'
    previous.started = true
    previous.attempts = [[{ number: 1, status: 'succeeded', startedAt: previous.createdAt, materialAccess: [read] }]]
    previous.reviewItems = [{ id: randomUUID(), text: '核对', review: { first: 'failed', status: 'failed', cause: 'verification' } }]
    store.saveRun(previous)
  }
  const prepared = await prepare()
  const ranking = prepared.focusSnapshot.ranking!
  assert.ok(!ranking.baseline.includes(id) && ranking.adaptive.includes(id))
  const guidance = await workflow.checkNewLaunch({ ...input, taskType: 'verification' })
  assert.match(guidance.guidance![0], /2 条任务链.*验证不足/)
  assert.deepEqual((await workflow.checkNewLaunch({ ...input, taskType: 'design' })).guidance, [])
  const original = projectStrategy(store, project.id)
  assert.equal(original.mode, 'adaptive')
  const setting = changeStrategy(store, project.id, { mode: 'baseline', revision: 0 })
  assert.throws(() => changeStrategy(store, project.id, original), /已变更/)
  const reverted = await prepare()
  assert.equal(reverted.focusSnapshot.mode, 'baseline')
  assert.equal(reverted.focusSnapshot.ranking, undefined)
  assert.doesNotMatch(reverted.freshAssembly(undefined, false).context.items.find(item => item.id === id)?.detail ?? '', /同类任务/)
  current.status = 'succeeded'
  current.started = true
  current.attempts = [[{ number: 1, status: 'succeeded', startedAt: current.createdAt, materialAccess: [read, read],
    focus: prepared.focusSnapshot, promptContext: { submitted: prepared.freshAssembly(undefined, false).context },
    promptTemplateId: 'task-fresh', promptTemplates: { 'task-fresh': { id: 'v1', source: 'project', body: '不输出模板正文' } } }]]
  store.saveRun(current)
  const { strategy } = taskQuality(store, project.id)
  assert.deepEqual(strategy.paired, { attempts: 1, changed: 1, reads: 1, baseline: 0, adaptive: 1, gained: 1, lost: 0 })
  assert.deepEqual(strategy.trend[0], { chains: 2, classified: 2, first: 2, passed: 0, repeated: 1 })
  assert.equal(strategy.setting.mode, 'baseline')
  assert.equal(strategy.groups.find(row => row.dimension === 'mode')?.label, 'adaptive')
  assert.equal(strategy.groups.find(row => row.dimension === 'prompt')?.label, 'task-fresh · v1')
  assert.match(strategy.groups.find(row => row.dimension === 'engine')!.label, /Local test/)
  assert.doesNotMatch(JSON.stringify(strategy), /不输出模板正文/)
  changeStrategy(store, project.id, { mode: 'adaptive', revision: setting.revision })
  assert.equal(projectStrategy(store, project.id).mode, 'adaptive')
})

test('Trend windows split by distinct task chains; new requirements, repeated failures in one chain, and different types do not create duplicate issues', () => {
  const metrics = strategyMetrics({ mode: 'adaptive', revision: 0 })
  const failed = { id: '1', text: '核对', review: { status: 'failed', first: 'failed', cause: 'missing' } } as const
  const sample = { root: 'a', created: '2026-12-01', retries: 0, reviews: [failed], type: 'design' }
  metrics.add(sample)
  metrics.add(sample)
  metrics.add({ ...sample, root: 'b', type: 'verification' })
  metrics.add({ ...sample, root: 'new', reviews: [{ ...failed, review: { ...failed.review, cause: 'addition' } }] })
  for (let i = 10; i < 20; i++) metrics.add({ ...sample, root: String(i), created: '2026-12-' + i })
  const [recent, prior] = metrics.finish().trend
  assert.equal(recent.chains, 10)
  assert.equal(recent.repeated, 9)
  assert.equal(prior.chains, 2)
  assert.equal(prior.repeated, 0)
})


test('Acceptance basis independently represents preview, submission, reading, and review; old records and out-of-order accumulation remain unknown', () => {
  const attempt = (number: number, promptContext?: Attempt['promptContext'], materialAccess?: Attempt['materialAccess']): Attempt =>
    ({ number, status: 'succeeded', startedAt: '', ...(promptContext && { promptContext }), ...(materialAccess && { materialAccess }) })
  const item = (id: string, status: any, label = '同标题') => ({ id, label, status })
  const preview = { mode: 'fresh' as const, items: [item('resource:r', 'included')] }
  const first = attempt(1, { preview, submitted: { mode: 'fresh', items: [item('resource:r', 'omitted')] } })
  const firstMissing = analyzeResourceBasis({ attempts: [[first]], resourceId: 'r' })
  assert.deepEqual(firstMissing.gaps.map(gap => [gap.code, gap.stage, gap.attempt]), [['preview_missing', 0, 1]])
  assert.equal(firstMissing.preview, 'included')
  assert.equal(firstMissing.submitted, 'omitted')
  const absent = attempt(1, { preview, submitted: { mode: 'fresh', items: [] } })
  const absentMissing = analyzeResourceBasis({ attempts: [[absent]], resourceId: 'r' })
  assert.equal(absentMissing.submitted, 'missing')
  assert.deepEqual(absentMissing.gaps.map(gap => [gap.code, gap.stage, gap.attempt]), [['preview_missing', 0, 1]])
  const retried = attempt(2, { preview, submitted: { mode: 'fresh', items: [item('resource:r', 'included')] } })
  const resolved = analyzeResourceBasis({ attempts: [[first, retried]], resourceId: 'r' })
  assert.equal(resolved.attempts.length, 2)
  assert.equal(resolved.gaps.length, 0)

  const reference = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'reference')] } })
  const referenceOnly = analyzeResourceBasis({ attempts: [[reference]], resourceId: 'r', review: { status: 'failed', cause: 'unread' } })
  assert.equal(referenceOnly.submitted, 'reference')
  assert.equal(referenceOnly.read, 'unknown')
  assert.ok(referenceOnly.gaps.some(gap => gap.code === 'reference_only' && gap.actionable))
  assert.equal(referenceOnly.readRecorded, false)

  const excerpt = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'excerpt')] } })
  assert.equal(analyzeResourceBasis({ attempts: [[excerpt]], resourceId: 'r' }).submitted, 'excerpt')

  // On-demand body read must not keep a contradictory missing-read gap.
  const onDemandRead = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } },
    [{ id: 'resource:r', channel: 'tool', body: 1, reference: 0, failed: 0, pages: [1] }])
  const readBody = analyzeResourceBasis({ attempts: [[onDemandRead]], resourceId: 'r' })
  assert.equal(readBody.submitted, 'on-demand')
  assert.equal(readBody.read, 'body')
  assert.equal(readBody.gaps.length, 0)

  const failedRead = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } },
    [{ id: 'resource:r', channel: 'tool', body: 0, reference: 0, failed: 1, pages: [] }])
  const recoveredRead = attempt(2, { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } },
    [{ id: 'resource:r', channel: 'tool', body: 1, reference: 0, failed: 0, pages: [1, 2] }])
  const recovered = analyzeResourceBasis({ attempts: [[failedRead, recoveredRead]], resourceId: 'r' })
  assert.equal(recovered.read, 'recovered')
  assert.equal(recovered.recovered, true)
  assert.equal(recovered.readRecorded, true)
  assert.equal(recovered.gaps.filter(gap => gap.code === 'read_failed' || gap.code === 'read_failed_after_body').length, 0)

  const recoveredInSameEntry = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } },
    [{ id: 'resource:r', channel: 'tool', body: 1, reference: 0, failed: 1, pages: [1], recovered: true }])
  assert.equal(analyzeResourceBasis({ attempts: [[recoveredInSameEntry]], resourceId: 'r' }).read, 'recovered')
  const failedAfterBody = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } },
    [{ id: 'resource:r', channel: 'tool', body: 1, reference: 0, failed: 1, pages: [1], failedAfterBody: true }])
  const regressed = analyzeResourceBasis({ attempts: [[failedAfterBody]], resourceId: 'r' })
  assert.equal(regressed.read, 'body_then_failed')
  assert.equal(regressed.recovered, false)
  assert.ok(regressed.gaps.some(gap => gap.code === 'read_failed_after_body'))
  const legacyCumulative = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } },
    [{ id: 'resource:r', channel: 'tool', body: 1, reference: 0, failed: 1, pages: [1] }])
  const mixed = analyzeResourceBasis({ attempts: [[legacyCumulative]], resourceId: 'r' })
  assert.equal(mixed.read, 'mixed')
  assert.equal(mixed.recovered, false)
  assert.equal(mixed.gaps.some(gap => gap.code === 'read_failed'), false)

  // Repeated alternating reads keep the latest result across channels, pages, stages and attempts.
  const liveResource: Resource = { id: 'r', projectId: 'p', name: '按需资料', category: '需求', kind: 'url', value: 'https://example.test/doc', prompt: '', fetch: true, accountId: '', factStatus: undefined }
  const sequence = (steps: { ok: boolean; channel?: 'http' | 'tool'; page?: number }[]) => {
    const live: Attempt = { number: 1, status: 'running', startedAt: '', materialAccess: [],
      promptContext: { submitted: { mode: 'fresh', items: [item('resource:r', 'on-demand')] } } }
    for (const step of steps) recordAccess(live, liveResource, step.channel ?? 'tool', step.ok ? { content: '正文' } : undefined, step.page ?? 1)
    live.status = 'succeeded'
    return live
  }
  const fail = { ok: false }, ok = { ok: true }
  const failedAgain = sequence([fail, ok, fail])
  const failedAgainBasis = analyzeResourceBasis({ attempts: [[failedAgain]], resourceId: 'r' })
  assert.equal(failedAgain.materialAccess?.[0].lastResult, 'failed')
  assert.equal(failedAgainBasis.attempts[0].read, 'body_then_failed')
  assert.equal(failedAgainBasis.read, 'body_then_failed')
  assert.equal(failedAgainBasis.recovered, false)
  assert.ok(failedAgainBasis.gaps.some(gap => gap.code === 'read_failed_after_body'))
  const recoveredTwice = sequence([ok, fail, ok])
  const recoveredTwiceBasis = analyzeResourceBasis({ attempts: [[recoveredTwice]], resourceId: 'r' })
  assert.equal(recoveredTwice.materialAccess?.[0].lastResult, 'body')
  assert.equal(recoveredTwiceBasis.attempts[0].read, 'recovered')
  assert.equal(recoveredTwiceBasis.read, 'recovered')
  assert.equal(recoveredTwiceBasis.recovered, true)
  assert.equal(recoveredTwiceBasis.gaps.some(gap => gap.code === 'read_failed_after_body' || gap.code === 'read_failed'), false)
  assert.equal(analyzeResourceBasis({ attempts: [[sequence([fail, ok, fail, ok])]], resourceId: 'r' }).read, 'recovered')
  assert.equal(analyzeResourceBasis({ attempts: [[sequence([ok, fail, ok, fail])]], resourceId: 'r' }).read, 'body_then_failed')
  const channels = sequence([{ ok: false, channel: 'http' }, { ok: true, channel: 'tool' }, { ok: false, channel: 'http' }])
  assert.equal(analyzeResourceBasis({ attempts: [[channels]], resourceId: 'r' }).read, 'body_then_failed')
  assert.equal(channels.materialAccess?.length, 2)
  const channelRecovered = sequence([{ ok: false, channel: 'http' }, { ok: true, channel: 'tool' }, { ok: false, channel: 'http' }, { ok: true, channel: 'tool' }])
  assert.equal(analyzeResourceBasis({ attempts: [[channelRecovered]], resourceId: 'r' }).read, 'recovered')
  const paged = sequence([{ ok: true, page: 1 }, { ok: true, page: 2 }, { ok: false, page: 3 }])
  const pagedBasis = analyzeResourceBasis({ attempts: [[paged]], resourceId: 'r' })
  assert.equal(pagedBasis.read, 'body_then_failed')
  assert.deepEqual(paged.materialAccess?.[0].pages, [1, 2])
  const acrossAttempts = analyzeResourceBasis({ attempts: [[sequence([ok, fail, ok]), sequence([fail])]], resourceId: 'r' })
  assert.equal(acrossAttempts.attempts[0].read, 'recovered')
  assert.equal(acrossAttempts.attempts[1].read, 'failed')
  assert.equal(acrossAttempts.read, 'body_then_failed')
  const acrossStages = analyzeResourceBasis({ attempts: [[sequence([ok])], [sequence([fail]), sequence([ok])]], resourceId: 'r' })
  assert.equal(acrossStages.read, 'recovered')
  assert.equal(acrossStages.attempts[2].read, 'body')

  const inherited = attempt(1, { submitted: { mode: 'resume', items: [item('resource:r', 'inherited')] } })
  assert.equal(analyzeResourceBasis({ attempts: [[inherited]], resourceId: 'r' }).submitted, 'inherited')

  const old = attempt(1)
  const unknown = analyzeResourceBasis({ attempts: [[old]], resourceId: 'r' })
  assert.equal(unknown.submitted, undefined)
  assert.equal(unknown.submittedKnown, false)
  assert.equal(unknown.read, 'unknown')
  assert.equal(unknown.readRecorded, false)
  assert.deepEqual(unknown.gaps, [])

  const unrelated = attempt(1, { submitted: { mode: 'fresh', items: [item('resource:other', 'included')] } })
  assert.equal(analyzeResourceBasis({ attempts: [[unrelated]], resourceId: 'r' }).submitted, 'missing')
  assert.ok(analyzeResourceBasis({ attempts: [[]] , resourceId: 'r', resource: null }).gaps.some(gap => gap.code === 'source_missing'))
  assert.ok(analyzeResourceBasis({ attempts: [[excerpt]], resourceId: 'r', resource: { factStatus: 'superseded' } })
    .gaps.some(gap => gap.code === 'source_retired'))
  assert.ok(analyzeResourceBasis({ attempts: [[excerpt]], resourceId: 'r', review: { status: 'failed', cause: 'missing' } })
    .gaps.some(gap => gap.code === 'delivered_review_failed'))
  const addition = analyzeResourceBasis({ attempts: [[excerpt]], resourceId: 'r', review: { status: 'failed', cause: 'addition' } })
  assert.equal(addition.gaps.some(gap => gap.code === 'delivered_review_failed'), false)
  const outdated = analyzeResourceBasis({ attempts: [[excerpt]], resourceId: 'r', review: { status: 'failed', cause: 'outdated' } })
  assert.ok(outdated.gaps.some(gap => gap.code === 'source_outdated'))
  assert.equal(outdated.gaps.some(gap => gap.code === 'delivered_review_failed'), false)
})

test('Selection diagnosis counts by distinct chains and real attribution; duplicate cases and ordering do not change conclusions', () => {
  const resource = (id: string, name: string, value: string, extra: Partial<Resource> = {}): Resource => ({
    id, projectId: 'p', name, category: '需求', kind: 'text', value, prompt: '', fetch: false, accountId: '', ...extra,
  })
  const decoys = Array.from({ length: 7 }, (_, index) => resource('d' + index, '退款规则' + index, '退款说明'))
  const target = resource('target', '订单说明', '以支付成功时间起算', { category: '其他' })
  const correctedTarget = { ...target, tags: ['退款', '截止日'] }
  const candidates = [...decoys, target]
  const correctedCandidates = [...decoys, correctedTarget]
  const rule = resource('rule', '退款期限', '退款期限为 14 天')
  const refund = [
    { id: 'a', root: 'rootA', goal: '补退款截止日测试', requiredId: rule.id, resources: [rule], availability: 'allowed' as const,
      delivered: true, review: { first: 'passed' as const, status: 'passed' as const }, prepMs: 100, sentChars: 40 },
    { id: 'b', root: 'rootB', goal: '补退款截止日测试', requiredId: target.id, resources: candidates, corrected: correctedCandidates,
      availability: 'allowed' as const, delivered: false },
    { id: 'c', root: 'rootC', goal: '补退款截止日测试', requiredId: target.id, resources: candidates, corrected: correctedCandidates,
      availability: 'allowed' as const, delivered: false, prepMs: 120, sentChars: 60 },
  ]
  const report = diagnoseSelection(refund)
  assert.equal(report.cases, 3)
  assert.equal(report.chains, 3)
  assert.equal(report.eligible.cases, 3)
  assert.equal(report.eligible.chains, 3)
  assert.equal(report.eligible.rankingMissCases, 2)
  assert.equal(report.eligible.rankingMissChains, 2)
  assert.equal(report.eligible.metadataResolvedCases, 2)
  assert.equal(report.eligible.metadataResolvedChains, 2)
  const raw = report.rankings.find(item => item.id === 'raw')!
  const correctedReport = report.rankings.find(item => item.id === 'corrected')!
  const baseline = report.rankings.find(item => item.id === 'baseline')!
  const adaptive = report.rankings.find(item => item.id === 'adaptive')!
  assert.equal(raw.hits, 1)
  assert.equal(raw.chains, 3)
  assert.equal(correctedReport.hits, 3)
  assert.equal(correctedReport.gained, 2)
  assert.equal(correctedReport.lost, 0)
  assert.ok(raw.irrelevantChars > correctedReport.irrelevantChars)
  assert.equal(baseline.chains, 0)
  assert.equal(baseline.unknownChains, 3)
  assert.equal(adaptive.chains, 0)
  assert.equal(adaptive.unknownChains, 3)
  assert.equal(report.cost.candidateChars.measured, 3)
  assert.equal(report.cost.sentChars.measured, 2)
  assert.equal(report.cost.sentChars.total, 100)
  assert.equal(report.cost.sentChars.unknown, 1)
  assert.equal(report.cost.prepMs.measured, 2)
  assert.equal(report.cost.prepMs.total, 220)
  assert.equal(report.cost.prepMs.unknown, 1)
  assert.equal('prepMs' in raw, false)
  assert.equal(report.metadataFix, 'project-elements')
  assert.equal(report.recommendation, 'keep')
  assert.deepEqual(report.reasons, ['insufficient_samples', 'metadata_resolves_misses', 'synthetic_samples'])
  assert.deepEqual(diagnoseSelection([...refund].reverse()), report)

  const pilotSamples = Array.from({ length: 30 }, (_, index) => ({
    id: 'p' + index, root: 'rootP' + index, goal: '补退款截止日测试', requiredId: target.id,
    resources: candidates, availability: 'allowed' as const, delivered: false,
  }))
  const pilot = diagnoseSelection(pilotSamples)
  assert.equal(pilot.experiment.recommendation, 'pilot')
  assert.equal(pilot.recommendation, 'keep')
  assert.equal(pilot.evidence.basis, 'synthetic')
  assert.equal(pilot.evidence.productionPilot, false)
  assert.ok(pilot.reasons.includes('synthetic_samples'))
  assert.equal(pilot.eligible.chains, 30)
  assert.equal(pilot.eligible.rankingMissChains, 30)
  assert.equal(pilot.eligible.metadataResolvedChains, 0)
  const duplicated = diagnoseSelection([...pilotSamples, { ...pilotSamples[0], id: 'duplicate' }])
  assert.equal(duplicated.experiment.recommendation, 'pilot')
  assert.equal(duplicated.recommendation, 'keep')
  assert.equal(duplicated.eligible.chains, 30)
  assert.equal(duplicated.eligible.rankingMissChains, 30)
  assert.equal(duplicated.eligible.metadataResolvedChains, 0)
  assert.deepEqual(diagnoseSelection([...pilotSamples].reverse()).eligible, pilot.eligible)
  const productionPilot = diagnoseSelection(Array.from({ length: 30 }, (_, index) => ({
    ...pilotSamples[index], id: 'prod-' + index, projectId: index % 2 ? 'project-a' : 'project-b',
    source: 'historical' as const,
  })))
  assert.equal(productionPilot.experiment.recommendation, 'pilot')
  assert.equal(productionPilot.recommendation, 'pilot')
  assert.equal(productionPilot.evidence.basis, 'production')
  assert.equal(productionPilot.evidence.projects, 2)
  assert.equal(productionPilot.evidence.productionPilot, true)
  const singleProject = diagnoseSelection(Array.from({ length: 30 }, (_, index) => ({
    ...pilotSamples[index], id: 'one-' + index, projectId: 'project-a', source: 'historical' as const,
  })))
  assert.equal(singleProject.experiment.recommendation, 'pilot')
  assert.equal(singleProject.recommendation, 'keep')
  assert.ok(singleProject.reasons.includes('insufficient_projects'))
  const blocked = diagnoseSelection(Array.from({ length: 30 }, (_, index) => ({
    ...pilotSamples[index], id: 'ex-' + index, root: 'ex-root-' + index, submitted: 'excluded' as const,
    source: 'historical' as const, projectId: index % 2 ? 'p' : 'q',
  })))
  assert.equal(blocked.classifications.excluded, 30)
  assert.equal(blocked.classifications.ranking_miss, 0)
  assert.equal(blocked.eligible.chains, 0)
  assert.equal(blocked.experiment.recommendation, 'keep')
  assert.equal(blocked.recommendation, 'keep')
  const removed = diagnoseSelection(Array.from({ length: 30 }, (_, index) => ({
    ...pilotSamples[index], id: 'rm-' + index, root: 'rm-root-' + index, submitted: 'removed' as const,
    source: 'historical' as const, projectId: index % 2 ? 'p' : 'q',
  })))
  assert.equal(removed.classifications.removed, 30)
  assert.equal(removed.eligible.chains, 0)
  assert.equal(removed.experiment.recommendation, 'keep')
  const missingEmpty = diagnoseSelection(Array.from({ length: 30 }, (_, index) => ({
    ...pilotSamples[index], id: 'ms-' + index, root: 'ms-root-' + index, resources: [], submitted: 'missing' as const,
    source: 'historical' as const, projectId: index % 2 ? 'p' : 'q',
  })))
  assert.equal(missingEmpty.classifications.insufficient_evidence, 30)
  assert.equal(missingEmpty.eligible.chains, 0)
  assert.equal(missingEmpty.experiment.recommendation, 'keep')

  const topNotSent = diagnoseSelection(Array.from({ length: 30 }, (_, index) => ({
    id: 's' + index, root: 'rootS' + index, goal: '补退款截止日测试', requiredId: target.id,
    resources: [target], availability: 'allowed' as const, delivered: false,
  })))
  assert.equal(topNotSent.classifications.selected_not_sent, 30)
  assert.equal(topNotSent.classifications.ranking_miss, 0)
  assert.equal(topNotSent.eligible.chains, 0)
  assert.equal(topNotSent.recommendation, 'keep')
  assert.ok(topNotSent.reasons.includes('no_ranking_defect'))

  const base = { goal: '补退款截止日测试', requiredId: target.id, resources: candidates, availability: 'allowed' as const }
  const categories = diagnoseSelection([
    { ...base, id: 'missing', root: 'r1', availability: 'unconfigured', delivered: false },
    { ...base, id: 'scope', root: 'r2', availability: 'scope', delivered: false },
    { ...base, id: 'revoked', root: 'r3', availability: 'revoked', delivered: false },
    { ...base, id: 'expired', root: 'r4', availability: 'expired', delivered: false },
    { ...base, id: 'addition', root: 'r5', delivered: true, review: { first: 'failed' as const, cause: 'addition' as const } },
    { ...base, id: 'outdated', root: 'r6', delivered: true, review: { first: 'failed' as const, cause: 'outdated' as const } },
    { ...base, id: 'failed', root: 'r7', submitted: 'on-demand' as const, read: 'failed' as const },
    { ...base, id: 'notread', root: 'r8', submitted: 'on-demand' as const, read: 'none' as const },
    { ...base, id: 'readunknown', root: 'r13', submitted: 'on-demand' as const, read: 'unknown' as const },
    { ...base, id: 'excluded', root: 'r14', submitted: 'excluded' as const },
    { ...base, id: 'removed', root: 'r15', submitted: 'removed' as const },
    { ...base, id: 'missing', root: 'r16', resources: [], submitted: 'missing' as const },
    { ...base, id: 'selected', root: 'r9', preview: 'included' as const, submitted: 'omitted' as const },
    { ...base, id: 'delivered', root: 'r10', submitted: 'included' as const, review: { first: 'failed' as const, status: 'failed' as const, cause: 'missing' as const } },
    { ...base, id: 'reused', root: 'r11', submitted: 'included' as const, review: { first: 'passed' as const, status: 'passed' as const } },
    { ...base, id: 'unknown', root: 'r12' },
  ])
  assert.equal(categories.classifications.resource_missing, 1)
  assert.equal(categories.classifications.scope_error, 1)
  assert.equal(categories.classifications.revoked, 1)
  assert.equal(categories.classifications.content_expired, 2)
  assert.equal(categories.classifications.new_requirement, 1)
  assert.equal(categories.classifications.read_failed, 1)
  assert.equal(categories.classifications.not_read, 1)
  assert.equal(categories.classifications.read_unknown, 1)
  assert.equal(categories.classifications.excluded, 1)
  assert.equal(categories.classifications.removed, 1)
  assert.equal(categories.classifications.selected_not_sent, 1)
  assert.equal(categories.classifications.delivered_review_failed, 1)
  assert.equal(categories.classifications.reused, 1)
  assert.equal(categories.classifications.insufficient_evidence, 2)
  assert.equal(categories.insufficient.cases, 2)
  assert.ok(categories.reasons.includes('no_ranking_defect'))
  assert.equal(categories.recommendation, 'keep')
  const crossProject = diagnoseSelection([
    { ...base, id: 'cross-a', root: 'cross-a', projectId: 'p1', taskType: 'verification', submitted: 'included' as const,
      review: { first: 'passed' as const, status: 'passed' as const } },
    { ...base, id: 'cross-b', root: 'cross-b', projectId: 'p2', taskType: 'bugfix', submitted: 'included' as const,
      review: { first: 'passed' as const, status: 'passed' as const } },
  ])
  assert.equal(crossProject.classifications.reused, 2)
  assert.equal(crossProject.recommendation, 'keep')
  assert.deepEqual(crossProject.reasons, ['insufficient_samples', 'no_ranking_defect', 'synthetic_samples'])
})

test('Latest observation for the same chain and resource is chosen by reliable round or time, never by case ID sorting', () => {
  const resource = (id: string, name: string, value: string, extra: Partial<Resource> = {}): Resource => ({
    id, projectId: 'p', name, category: '需求', kind: 'text', value, prompt: '', fetch: false, accountId: '', ...extra,
  })
  const target = resource('target', '订单说明', '支付成功时间起算')
  const candidates = [...Array.from({ length: 7 }, (_, index) => resource('d' + index, '退款规则' + index, '退款说明')), target]
  const miss = { goal: '补退款截止日测试', requiredId: target.id, resources: candidates, availability: 'allowed' as const,
    delivered: false, source: 'historical' as const, projectId: 'p' }
  const hit = { ...miss, resources: [target], delivered: true, review: { first: 'passed' as const, status: 'passed' as const } }
  const byRound = diagnoseSelection([
    { ...miss, id: 'a', root: 'chain', round: 1, prepMs: 10 },
    { ...hit, id: 'z', root: 'chain', round: 2, prepMs: 90 },
  ])
  assert.equal(byRound.cases, 2)
  assert.equal(byRound.chains, 1)
  assert.equal(byRound.eligible.chains, 1)
  assert.equal(byRound.rankings.find(item => item.id === 'raw')!.hits, 1)
  assert.equal(byRound.cost.prepMs.total, 90)
  assert.equal(byRound.cost.prepMs.measured, 1)
  const byRoundReversedIds = diagnoseSelection([
    { ...hit, id: 'a', root: 'chain', round: 2, prepMs: 90 },
    { ...miss, id: 'z', root: 'chain', round: 1, prepMs: 10 },
  ])
  assert.equal(byRoundReversedIds.rankings.find(item => item.id === 'raw')!.hits, 1)
  assert.equal(byRoundReversedIds.cost.prepMs.total, 90)
  const byTime = diagnoseSelection([
    { ...miss, id: 'a', root: 'chain', observedAt: '2026-12-01T00:00:00Z', prepMs: 10 },
    { ...hit, id: 'z', root: 'chain', observedAt: '2026-12-02T00:00:00Z', prepMs: 90 },
  ])
  assert.equal(byTime.rankings.find(item => item.id === 'raw')!.hits, 1)
  assert.equal(byTime.cost.prepMs.total, 90)
  const ambiguousA = diagnoseSelection([
    { ...miss, id: 'a', root: 'chain', prepMs: 10 },
    { ...hit, id: 'z', root: 'chain', prepMs: 90 },
  ])
  const ambiguousZ = diagnoseSelection([
    { ...hit, id: 'z', root: 'chain', prepMs: 90 },
    { ...miss, id: 'a', root: 'chain', prepMs: 10 },
  ])
  assert.equal(ambiguousA.observations.ambiguousGroups, 1)
  assert.equal(ambiguousA.observations.ambiguousChains, 1)
  assert.equal(ambiguousA.rankings.find(item => item.id === 'raw')!.unknownChains, 1)
  assert.equal(ambiguousA.cost.prepMs.measured, 0)
  assert.deepEqual(ambiguousA.rankings, ambiguousZ.rankings)
  assert.deepEqual(ambiguousA.cost, ambiguousZ.cost)
  assert.deepEqual(ambiguousA.eligible, ambiguousZ.eligible)
})

test('Production ranking snapshots support the resource prefix and distinguish historical, resimulated, and constructed samples', async t => {
  const { store, workflow, project, input } = fixture(t)
  const local = store.saveConfig('engines', { name: 'Local test', provider: 'codex', mode: 'ask', model: 'test', executable: '' })
  for (let i = 0; i < 6; i++) store.saveConfig('resources', { ...base, name: '资料' + i, projectId: project.id, critical: undefined })
  const create = () => workflow.dispatch({ ...input, requestId: randomUUID(), taskType: 'verification', engineId: local.id })
  const current = await create()
  const prepare = () => preparePrompts(store, () => '', current, current.stages[0], AbortSignal.timeout(3000))
  const initial = (await prepare()).focusSnapshot.ranking!
  const last = current.resources.find(item => !initial.baseline.includes('resource:' + item.id))!
  const id = 'resource:' + last.id
  const read = { id, channel: 'http' as const, body: 1, reference: 0, failed: 0, pages: [1] }
  for (let i = 0; i < 2; i++) {
    const previous = await create()
    previous.status = 'succeeded'
    previous.started = true
    previous.attempts = [[{ number: 1, status: 'succeeded', startedAt: previous.createdAt, materialAccess: [read] }]]
    previous.reviewItems = [{ id: randomUUID(), text: '核对', review: { first: 'failed', status: 'failed', cause: 'verification' } }]
    store.saveRun(previous)
  }
  const ranking = (await prepare()).focusSnapshot.ranking!
  assert.ok(ranking.baseline.every(item => item.startsWith('resource:')))
  assert.ok(ranking.adaptive.includes(id) && !ranking.baseline.includes(id))
  const sample = {
    id: 'production', root: 'production-chain', projectId: project.id, taskType: 'verification',
    goal: current.goal ?? current.title, requiredId: normalizeResourceId(id), resources: current.resources,
    availability: 'allowed' as const, submitted: 'included' as const,
    review: { first: 'passed' as const, status: 'passed' as const },
    history: { baseline: ranking.baseline, adaptive: ranking.adaptive },
    source: 'historical' as const, prepMs: 40, sentChars: 80,
  }
  const report = diagnoseSelection([sample])
  const baseline = report.rankings.find(item => item.id === 'baseline')!
  const adaptive = report.rankings.find(item => item.id === 'adaptive')!
  assert.equal(baseline.historicalChains, 1)
  assert.equal(adaptive.historicalChains, 1)
  assert.equal(baseline.hits, 0)
  assert.equal(adaptive.hits, 1)
  assert.equal(adaptive.gained, 1)
  assert.equal(report.sampleSources.cases.historical, 1)
  assert.equal(report.cost.prepMs.total, 40)
  const noHistory = diagnoseSelection([{ ...sample, history: undefined, source: 'constructed' as const }])
  assert.equal(noHistory.rankings.find(item => item.id === 'baseline')!.unknownChains, 1)
  assert.equal(noHistory.rankings.find(item => item.id === 'adaptive')!.unknownChains, 1)
  assert.equal(noHistory.sampleSources.cases.constructed, 1)
  const resimulated = diagnoseSelection([{ ...sample, history: { ...sample.history, source: 'resimulated' as const } }])
  assert.equal(resimulated.rankings.find(item => item.id === 'adaptive')!.resimulatedChains, 1)
  assert.equal(resimulated.rankings.find(item => item.id === 'adaptive')!.historicalChains, 0)
})

test('Knowledge reuse metrics report sources, denominators, exclusions, and unknowns', async t => {
  const { store, project, iteration, resource } = (() => {
    const store = new Store(':memory:')
    const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
    t.after(async () => { await workflow.close(); store.close() })
    const project = store.saveConfig('projects', { name: 'Metrics project', directory: process.cwd(), description: '', testCommand: null })
    const iteration = store.saveIteration({ projectId: project.id, name: 'Metrics iteration', description: '' })
    const resource = store.saveConfig('resources', { ...base, projectId: project.id, iterationId: iteration.id }, 'metric-resource')
    return { store, project, iteration, resource }
  })()
  const at = '2026-12-20T00:00:00.000Z'
  const makeRun = (id: string, fields: {
    reviews?: unknown[]; body?: boolean; continuation?: unknown; collaboration?: unknown; preparation?: { ms: number; promptChars: number }
  } = {}) => {
    const run = {
      id, title: id, brief: '', goal: '核对发放条件', templateName: '', project, iteration, createdAt: at, updatedAt: at,
      status: 'succeeded' as const, started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
      ...(fields.continuation ? { continuation: fields.continuation } : {}),
      ...(fields.collaboration ? { collaboration: fields.collaboration } : {}),
      ...(fields.reviews ? { reviewItems: fields.reviews } : {}),
      attempts: [[{ number: 1, status: 'succeeded' as const, startedAt: at,
        ...(fields.preparation ? { preparation: fields.preparation } : {}),
        materialAccess: [{ id: 'resource:' + resource.id, channel: 'tool' as const, body: fields.body === false ? 0 : 1, reference: 0, failed: 0, pages: [1] }],
        promptContext: { submitted: { mode: 'fresh' as const, items: [{ id: 'resource:' + resource.id, label: resource.name, status: 'included' as const }] } } }]],
    }
    store.saveRun(run as unknown as Run)
    return run
  }
  const passed = makeRun('passed', { body: true, preparation: { ms: 10, promptChars: 100 },
    reviews: [{ id: 'i1', text: '发放', resourceId: resource.id, review: { first: 'passed', status: 'passed' } }] })
  store.append(passed as unknown as Run, 'turn', 'supplement', { text: '以支付成功时间起算' })
  const failed = makeRun('failed', { body: true, preparation: { ms: 30, promptChars: 300 },
    reviews: [{ id: 'i2', text: '到账', resourceId: resource.id, review: { first: 'failed', status: 'failed', cause: 'missing' } }] })
  store.append(failed as unknown as Run, 'turn', 'supplement', { text: '以支付成功时间起算' })
  const addition = makeRun('addition', { body: true, reviews: [{ id: 'i3', text: '新增', resourceId: resource.id, review: { first: 'failed', status: 'failed', cause: 'addition' } }] })
  const pending = makeRun('pending', { body: false, reviews: [{ id: 'i4', text: '待验收', resourceId: resource.id }] })
  const goalOnly = makeRun('goal-only', { body: true, reviews: [{ id: 'i5', text: '目标', review: { first: 'passed', status: 'passed' } }] })
  const goalFail = makeRun('goal-fail', { body: true, reviews: [{ id: 'i6', text: '目标', review: { first: 'failed', status: 'failed', cause: 'scope' } }] })
  const noReview = makeRun('no-review')
  const foreign = makeRun('foreign', { reviews: [{ id: 'i7', text: '外部', review: { first: 'passed', status: 'passed' } }],
    collaboration: { requestId: 'external', version: 1, goalSources: [], explicitInstructions: [] } })
  store.append(foreign as unknown as Run, 'turn', 'supplement', { text: '以支付成功时间起算' })
  const report = taskQuality(store, project.id, iteration.id)
  assert.equal(report.reuse.repeatedSupplement.numerator, 0)
  assert.equal(report.reuse.repeatedSupplement.denominator, 7)
  assert.equal(report.reuse.repeatedSupplement.excludedExternal, 1)
  assert.equal(report.reuse.repeatedSupplement.ratio, 0)
  assert.equal(report.reuse.repeatedSupplement.categories.new_requirement, 2)
  assert.equal(report.reuse.repeatedSupplement.basis, 'revision_history_as_of_task_start')
  assert.equal(report.reuse.goalOnlyCompletion.numerator, 1)
  assert.equal(report.reuse.goalOnlyCompletion.denominator, 2)
  assert.equal(report.reuse.goalOnlyCompletion.unknown, 2)
  assert.equal(report.reuse.basisReuse.numerator, 1)
  assert.equal(report.reuse.basisReuse.denominator, 2)
  assert.equal(report.reuse.basisReuse.unknown, 1)
  assert.equal(report.reuse.deliveredNotPassed.numerator, 1)
  assert.equal(report.reuse.deliveredNotPassed.denominator, 2)
  assert.equal(report.reuse.correctedRetest.denominator, 2)
  assert.equal(report.reuse.preparation.measured, 2)
  assert.equal(report.reuse.preparation.meanMs, 20)
  assert.equal(report.reuse.preparation.meanChars, 200)
  assert.equal(report.reuse.maintenance.measured, false)
  assert.ok(report.reuse.maintenance.reason)
  assert.ok(report.reuse.unknowns.length > 0)
  for (const key of ['repeatedSupplement', 'goalOnlyCompletion', 'basisReuse', 'deliveredNotPassed', 'correctedRetest'] as const) {
    assert.ok(report.reuse[key].source.length > 0)
  }
  void addition; void pending; void goalOnly; void goalFail; void noReview
})
