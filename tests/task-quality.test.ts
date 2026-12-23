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
import type { Attempt, Resource } from '../shared/contracts.ts'
import { preparePrompts } from '../server/run/workflow-context.ts'
import { effectiveFacts, linkError, resourceIssues, factConflicts } from '../shared/facts.ts'

const base = { name: '奖励发放', category: '需求', kind: 'text' as const, value: '自动发放', prompt: '产品已确认',
  fetch: false, accountId: '', factStatus: 'confirmed' as const, critical: true as const }

function fixture(t: test.TestContext) {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '项目', directory: process.cwd(), description: '', testCommand: null })
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture' }, 'fixture-key')
  const resource = store.saveConfig('resources', { ...base, projectId: project.id })
  const input = dispatchSchema.parse({ requestId: randomUUID(), goal: '核对发放条件', projectId: project.id, engineId: api.id, start: false })
  return { store, workflow, project, resource, input }
}

test('指定业务调整后，任务预览包含新旧规则对照和边界验证指引', async t => {
  const { workflow, input } = fixture(t)
  const preview = await workflow.previewNewTask({ ...input, taskType: 'business-change' }, 0)
  assert.match(preview.text, /任务类型 · 业务调整/)
  assert.match(preview.text, /原规则、新规则/)
  assert.match(preview.text, /生效边界/)
})

test('事实按任务授权和层级比对，不自动采纳冲突或历史结论', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const iteration = store.saveIteration({ projectId: project.id, name: '本期', description: '' })
  input.iterationId = iteration.id
  const other = store.saveConfig('resources', { ...base, name: ' 奖励发放 ', value: '手动领取', projectId: project.id, iterationId: iteration.id })
  assert.equal(configSchemas.resources.parse(resource).critical, true)
  assert.equal(configSchemas.resources.safeParse({ ...resource, kind: 'url' }).success, false)
  assert.equal(factConflicts([resource, other]).size, 2)
  const preview = await workflow.previewNewTask(input, 0)
  assert.match(preview.text, /存在冲突/)
  assert.equal(preview.items.filter(item => item.conflict).length, 2)
  const hidden = await workflow.previewNewTask({ ...input, apiExcluded: [other.id] }, 0)
  assert.doesNotMatch(hidden.text, /手动领取|存在冲突/)
  store.saveConfig('resources', { ...other, factStatus: 'superseded' }, other.id)
  const latest = await workflow.previewNewTask(input, 0)
  assert.doesNotMatch(latest.text, /手动领取|存在冲突/)
  assert.match(latest.text, /已被替代/)
  assert.equal(latest.items.filter(item => item.critical).length, 1)
})

test('记录路径、页码和失败次数，已结束的尝试不受回看影响', () => {
  const resource: Resource = { ...base, id: 'r', projectId: 'p', kind: 'file', factStatus: undefined }
  const attempt: Attempt = { status: 'running', number: 1, startedAt: '', materialAccess: [],
    promptContext: { submitted: { mode: 'fresh', items: [{ id: 'resource:r', label: '文件', status: 'on-demand', critical: true }] } } }
  recordAccess(attempt, resource, 'http', { content: 'private.txt' })
  recordAccess(attempt, resource, 'tool', { local: { files: [] } })
  recordAccess(attempt, resource, 'tool', undefined)
  assert.equal(accessReport(attempt)[0].hasBody, false)
  const url = { ...resource, kind: 'url' as const, fetch: true }
  recordAccess(attempt, url, 'tool', { content: '内容' }, 2)
  recordAccess(attempt, url, 'tool', { content: '内容' }, 2)
  attempt.status = 'succeeded'
  recordAccess(attempt, url, 'tool', { content: '内容' }, 3)
  assert.deepEqual(attempt.materialAccess?.[1], { id: 'resource:r', channel: 'tool', reference: 1, body: 2, failed: 1, pages: [2] })
  assert.doesNotMatch(JSON.stringify(attempt.materialAccess), /private|内容/)
})

test('认证资料按本轮目标推荐，保留无关入口，明确指定优先', async t => {
  const { workflow, input, store, project } = fixture(t)
  const doc = store.saveConfig('resources', { projectId: project.id, name: '缺陷清单', category: '需求',
    kind: 'url', value: 'https://docs.example.invalid/issues', prompt: '', fetch: true, accountId: '', critical: true,
    tags: ['崩溃报告'] })
  const run = await workflow.dispatch({ ...input, goal: '排查集卡活动的预载策略' })
  const entry = run.resources.find(item => item.id === doc.id)!
  entry.accountId = 'fixture-account'
  const prepare = async () => (await preparePrompts(store, () => '', run, run.stages[0], AbortSignal.timeout(2000))).freshAssembly()
  const first = await prepare()
  assert.ok(first.text.includes('resource:' + doc.id))
  assert.equal(first.context.items.find(item => item.id === 'resource:' + doc.id)?.status, 'on-demand')
  assert.doesNotMatch(first.text, /关键资料 · .*缺陷清单|"缺陷清单" · resource:|docs.example.invalid/)
  run.goal = '核对崩溃报告'
  assert.match((await prepare()).text, /关键资料 · .*缺陷清单/)
  run.goal = '调整预载资源清单'
  const parent = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: '核对缺陷清单' })
  run.continuation = { parentId: parent.id, mode: 'handoff', parentTitle: '核对缺陷清单' }
  assert.doesNotMatch((await prepare()).text, /关键资料 · .*缺陷清单|"缺陷清单" · resource:/)
  run.extraResourceIds = [doc.id]
  assert.match((await prepare()).text, /关键资料 · .*缺陷清单/)
})

test('按需关键链接仅在工具请求后返回，降级计入失败且不算已读正文', async t => {
  const { workflow, store, input, project } = fixture(t)
  const value = 'https://docs.example.invalid/design?node-id=947-3467#canvas'
  const resource = store.saveConfig('resources', { ...base, projectId: project.id, name: '设计节点',
    kind: 'url', value, fetch: true, apiShare: 'on-demand', critical: true })
  const id = 'resource:' + resource.id
  const requests: string[] = []
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (String(url) === value) {
      reads++
      throw new TypeError('fetch failed')
    }
    requests.push(String(init.body))
    const content = requests.length === 1 ? JSON.stringify({ tool: 'read_context', id }) : '完成'
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
  })
  const draft = await workflow.dispatch({ ...input, goal: '核对设计节点' })
  await workflow.start(draft.id, draft.revision)
  await workflow.waitForCleanup()
  const run = store.getRun(draft.id)!
  assert.equal(run.status, 'succeeded')
  assert.equal(reads, 1)
  assert.equal(requests.length, 2)
  assert.ok(!requests[0].includes(value))
  assert.ok(requests[1].includes(value))
  assert.match(requests[1], /网络请求失败/)
  assert.deepEqual(run.attempts[0][0].materialAccess, [{ id, channel: 'tool', body: 0, reference: 0, failed: 1, pages: [] }])
})

test('模拟 API 真实执行，索引与回看不计数，验收修改保留首个明确结论，归档后移出评估', async t => {
  const { workflow, store, resource, input, project } = fixture(t)
  const itemId = randomUUID()
  const id = 'resource:' + resource.id
  const replies = ['{"tool":"list_context"}', JSON.stringify({ tool: 'read_context', id }), '完成']
  const draft = await workflow.dispatch({ ...input, taskType: 'design', goal: '按设计稿还原发放按钮', reviewItems: [{ id: itemId, text: '奖励到账' }] })
  t.mock.method(globalThis, 'fetch', async () => {
    if (replies.length === 3) await workflow.readContext(draft.id, 0, id)
    return Response.json({ choices: [{ message: { content: replies.shift() }, finish_reason: 'stop' }] })
  })
  await workflow.readContext(draft.id, 0, id)
  await workflow.start(draft.id, draft.revision)
  await workflow.waitForCleanup()
  const run = store.getRun(draft.id)!
  assert.equal(run.status, 'succeeded')
  assert.equal(run.attempts[0][0].focus?.version, 3)
  assert.equal(run.attempts[0][0].focus?.type, 'design')
  await workflow.readContext(run.id, 0, id)
  assert.deepEqual(run.attempts[0][0].materialAccess?.map(entry => [entry.channel, entry.body]), [['http', 1], ['tool', 1]])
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

test('同样本离线回放统计新增一致和名称前五，排除越权资料并按尝试去重', async t => {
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

test('事实标识与显式替代按授权生效，原项目事实不变，拒绝循环或越界引用', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const iteration = store.saveIteration({ projectId: project.id, name: '特例', description: '' })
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
  const hidden = await workflow.previewNewTask({ ...current, apiExcluded: [other.id] }, 0)
  assert.match(hidden.text, /自动发放/)
  assert.doesNotMatch(hidden.text, /已被替代|改为手动/)
  assert.equal(store.getConfig('resources', original.id)?.factStatus, 'confirmed')
  assert.ok(resourceIssues([original, { ...other, replacesId: undefined, value: original.value }]).some(row => row.message.includes('相同')))
})

test('仅预取授权的高相关网页，关键与关联资料保留，低相关资料可按需读取', async t => {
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

test('单项检查仅返回可用状态，文件缺失、链接未启用抓取或归档均不能误报', async t => {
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

test('验收依据不扩大授权，按实际送达和人工结论分组，新增需求不作为策略失败', async t => {
  const { store, workflow, project, resource, input } = fixture(t)
  const item = { id: randomUUID(), text: '核对结果', resourceId: resource.id }
  const task = { ...input, reviewItems: [item] }
  const preview = await workflow.previewNewTask(task, 0)
  assert.ok(preview.text.includes('验收依据'))
  const hidden = await workflow.previewNewTask({ ...task, apiExcluded: [resource.id] }, 0)
  assert.ok(!hidden.text.includes(resource.id))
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

test('离线比较沿用执行时的两套排序，回退保留历史且阻止过期修改', async t => {
  const { store, workflow, project, input } = fixture(t)
  const local = store.saveConfig('engines', { name: '本机测试', provider: 'codex', mode: 'ask', model: 'test', executable: '' })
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
  assert.match(strategy.groups.find(row => row.dimension === 'engine')!.label, /本机测试/)
  assert.doesNotMatch(JSON.stringify(strategy), /不输出模板正文/)
  changeStrategy(store, project.id, { mode: 'adaptive', revision: setting.revision })
  assert.equal(projectStrategy(store, project.id).mode, 'adaptive')
})

test('趋势窗口按不同任务链拆分，新增需求、同链重复失败和不同类型不制造重复问题', () => {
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
