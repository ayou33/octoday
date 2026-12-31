import { preparePrompts } from '../server/run/workflow-context.ts'
import { stamp } from '../server/run/continuation-context.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Dispatch } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { agentGuideWriteSchema, dispatchSchema } from '../shared/schemas.ts'
import { normalizeGuideFile } from '../server/resources/guide-files.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { readWorkspaceElement, workspaceContext, workspaceOverview } from '../server/workspace/context.ts'

// Chinese fixture content, generated prompts, localized errors, and CJK focus matching stay Chinese; metadata names are English.
function fixture(directory = process.cwd()) {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  const project = store.saveConfig('projects', { name: 'Registration project', directory, description: '持续维护报名流程', testCommand: null,
    agentGuide: { text: '项目长期约定', mode: 'with-elements', share: 'shared' } })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Registration iteration', description: '本期仅更新审核流程',
    agentGuide: { text: '迭代验收规则', mode: 'guide-first', share: 'shared' } })
  const saveElement = (name: string, value: string, iterationId?: string) => store.saveConfig('resources', {
    projectId: project.id, iterationId, name, value, category: '需求', kind: 'text', fetch: false, accountId: '', prompt: '原始资料解析说明',
  })
  const projectElement = saveElement('项目说明补充', '报名状态定义原文')
  const iterationElement = saveElement('迭代原稿', '审核流程原稿全文', iteration.id)
  const engine = store.getConfig('engines', 'codex-default')!
  const dispatch = (options: Partial<Dispatch> = {}) => workflow.dispatch({
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: engine.id,
    goal: '核对报名流程', brief: '', start: false, ...options,
  })
  return { store, workflow, project, iteration, projectElement, iterationElement, dispatch,
    close: async () => { await workflow.close(); store.close() } }
}

test('tasks load agent guides by level, while raw sources are read on demand or explicitly added by the task or stage', async t => {
  const f = fixture()
  t.after(f.close)
  const run = await f.dispatch()
  const prompt = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(prompt, /项目长期约定[\s\S]+迭代验收规则[\s\S]+报名状态定义原文/)
  assert.doesNotMatch(prompt, /迭代原稿/)
  const guide = await f.workflow.guidedContext(run.id, 0)
  assert.ok(guide.items.some(row => row.label === '迭代原稿'))
  assert.doesNotMatch(prompt, /审核流程原稿全文/)
  const original = await f.workflow.readContext(run.id, 0, `resource:${f.iterationElement.id}`)
  assert.ok('content' in original && original.content === f.iterationElement.value)

  const added = await f.dispatch({ extraResourceIds: [f.iterationElement.id] })
  assert.match((await f.workflow.previewPrompt(added.id, 0)).text, /审核流程原稿全文/)
  const stage = f.store.getConfig('templates', 'requirements-brief')!.stages[0]
  const template = f.store.saveConfig('templates', { name: 'Check source', description: '',
    stages: [{ ...stage, allResources: false, resourceIds: [f.iterationElement.id] }] })
  const staged = await f.dispatch({ templateId: template.id })
  const stagePrompt = (await f.workflow.previewPrompt(staged.id, 0)).text
  assert.match(stagePrompt, /审核流程原稿全文/)
  assert.doesNotMatch(stagePrompt, /报名状态定义原文/)

  const newGuide = agentGuideWriteSchema.parse({ text: ' 更新后的迭代验收规则 ', mode: 'guide-first' })
  f.store.saveAgentGuide('iterations', f.iteration.id, newGuide)
  f.store.saveIteration({ projectId: f.project.id, name: 'Updated iteration name', description: '' }, f.iteration.id)
  assert.match((await f.workflow.previewPrompt(run.id, 0)).text, /更新后的迭代验收规则/)
  assert.equal(f.workflow.contextDifference(run.id).changes.some(change => change.after?.includes('更新后的迭代验收规则')), true)
  f.store.saveAgentGuide('iterations', f.iteration.id, null)
  assert.doesNotMatch((await f.workflow.previewPrompt(run.id, 0)).text, /迭代 Agent 指引/)
  assert.match((await f.workflow.previewPrompt(run.id, 0)).text, /审核流程原稿全文/)
})

test('a task can be explicitly project-only, keeping the workspace and skipping default iteration resources', async t => {
  const f = fixture()
  t.after(f.close)
  const input = {
    workspaceDirectory: f.project.directory, projectId: f.project.id, engineId: 'codex-default',
    goal: '核对项目通用约定', start: false,
  }
  const inherited = await f.workflow.dispatch(dispatchSchema.parse({ ...input, requestId: randomUUID() }))
  assert.equal(inherited.iteration?.id, f.iteration.id)

  const projectOnly = await f.workflow.dispatch(dispatchSchema.parse({ ...input, requestId: randomUUID(), iterationId: null }))
  assert.equal(projectOnly.iteration, undefined)
  assert.equal(projectOnly.workspaceDirectory, inherited.workspaceDirectory)
  assert.deepEqual(projectOnly.resources.map(resource => resource.id), [f.projectElement.id])
  const prompt = (await f.workflow.previewPrompt(projectOnly.id, 0)).text
  assert.match(prompt, /项目长期约定/)
  assert.doesNotMatch(prompt, /迭代验收规则|审核流程原稿全文/)

  const edited = await f.workflow.update(projectOnly.id, dispatchSchema.parse({ ...input, requestId: projectOnly.id, goal: '改写项目任务目标' }))
  assert.equal(edited.iteration, undefined)
  assert.deepEqual(edited.resources.map(resource => resource.id), [f.projectElement.id])
})

test('provider API priority guides follow peer resource permissions and fall back to ordinary resources when restricted', async t => {
  const f = fixture()
  t.after(f.close)
  const api = f.store.saveModelApi({ provider: 'openai', model: 'test' }, 'test-key')
  const draft = await f.dispatch()
  const run = { ...draft, stages: draft.stages.map(stage => ({
    ...stage, engine: { id: api.id, name: api.name, kind: 'api' as const, provider: api.provider, model: api.model, mode: stage.engine?.mode ?? 'ask' },
  })) }
  f.store.saveRun(run)
  assert.match((await f.workflow.previewPrompt(run.id, 0)).text, /迭代验收规则/)
  f.store.saveAgentGuide('projects', f.project.id, { ...f.project.agentGuide!, share: 'local' })
  f.store.saveConfig('resources', { ...f.iterationElement, apiShare: 'excluded' }, f.iterationElement.id)
  const another = f.store.saveConfig('resources', { ...f.iterationElement, name: '公开小结', value: '公开补充资料' })
  const prompt = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(prompt, /公开补充资料/)
  assert.doesNotMatch(prompt, /项目长期约定|迭代验收规则|审核流程原稿全文/)
  await assert.rejects(f.workflow.readContext(run.id, 0, 'iteration:agent-guide'), /找不到关联/)
  await assert.rejects(f.workflow.readContext(run.id, 0, `resource:${f.iterationElement.id}`), /找不到关联/)
  const shared = await f.workflow.readContext(run.id, 0, `resource:${another.id}`)
  assert.ok('content' in shared && shared.content === another.value)
})

test('the shared workspace exposes shareable guides and an on-demand index, and revokes reading of restricted guide bodies', async t => {
  const f = fixture()
  t.after(f.close)
  const initial = await workspaceContext(f.store, f.project.id)
  const overview = workspaceOverview(initial)
  assert.deepEqual(overview.agentGuides.map(item => item.id), ['project:agent-guide', 'iteration:agent-guide'])
  assert.equal(overview.elements.find(item => item.id === f.iterationElement.id)?.defaultUse, 'on-demand')
  assert.equal((await readWorkspaceElement(initial, 'iteration:agent-guide', new AbortController().signal)).content, '迭代验收规则')
  f.store.saveConfig('resources', { ...f.iterationElement, apiShare: 'excluded' }, f.iterationElement.id)
  const latest = await workspaceContext(f.store, f.project.id)
  const restricted = workspaceOverview(latest)
  assert.notEqual(restricted.revision, overview.revision)
  assert.deepEqual(restricted.agentGuides.map(item => item.id), ['project:agent-guide'])
  await assert.rejects(readWorkspaceElement(latest, 'iteration:agent-guide', new AbortController().signal), /没有该要素/)
})

test('file guides pass workspace-relative paths, APIs read the latest version on demand, and a missing file falls back to peer resources', async t => {
  const root = await mkdtemp(join(tmpdir(), 'front-day-guide-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(directory)
  const file = join(directory, 'AGENTS.md')
  const outside = join(root, 'outside.md')
  await writeFile(file, '初版文件正文')
  await writeFile(outside, '项目外文件')
  const f = fixture(directory)
  t.after(f.close)
  const guide = agentGuideWriteSchema.parse({ path: file, mode: 'guide-first', share: 'shared' })
  const normalized = await normalizeGuideFile(guide, directory)
  assert.deepEqual(normalized, { path: 'AGENTS.md', mode: 'guide-first', share: 'shared' })
  await assert.rejects(normalizeGuideFile({ ...normalized!, path: outside }, directory), /请选择工作区内/)
  f.store.saveAgentGuide('iterations', f.iteration.id, normalized!)

  const run = await f.dispatch()
  const prompt = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(prompt, /从当前工作目录读取指引文件 "AGENTS.md"/)
  assert.doesNotMatch(prompt, /初版文件正文|审核流程原稿全文/)
  const api = f.store.saveModelApi({ provider: 'openai', model: 'test' }, 'test-key')
  const apiDraft = await f.dispatch()
  const apiRun = { ...apiDraft, stages: apiDraft.stages.map(stage => ({
    ...stage, engine: { id: api.id, name: api.name, kind: 'api' as const, provider: api.provider, model: api.model, mode: stage.engine?.mode ?? 'ask' },
  })) }
  f.store.saveRun(apiRun)
  assert.match((await f.workflow.previewPrompt(apiRun.id, 0)).text, /使用 read_context 读取 iteration:agent-guide/)
  const before = workspaceOverview(await workspaceContext(f.store, f.project.id))
  assert.deepEqual(before.agentGuides.find(item => item.level === 'iteration'),
    { id: 'iteration:agent-guide', label: '迭代 Agent 指引', level: 'iteration', path: 'AGENTS.md', mode: 'guide-first' })

  await writeFile(file, '更新后的最新版文件正文')
  const content = await f.workflow.readContext(apiRun.id, 0, 'iteration:agent-guide', undefined,
    path => readFile(join(directory, path), 'utf8'))
  assert.ok('local' in content && content.local === '更新后的最新版文件正文')
  assert.notEqual(workspaceOverview(await workspaceContext(f.store, f.project.id)).revision, before.revision)
  await rm(file)
  const fallback = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(fallback, /文件当前不可读取/)
  assert.match(fallback, /审核流程原稿全文/)
})

test('changes to on-demand bodies, parsing instructions, URLs, and local files update summaries, while continuation always includes this round\'s index', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-focus-'))
  const f = fixture(directory)
  t.after(async () => { await f.close(); await rm(directory, { recursive: true, force: true }) })
  const file = join(directory, 'rules.txt')
  await writeFile(file, 'before')
  const { id, ...base } = f.iterationElement
  const local = f.store.saveConfig('resources', { ...base, name: '本地规则', kind: 'file', value: 'rules.txt' })
  const web = f.store.saveConfig('resources', { ...base, name: '在线资料', kind: 'url', fetch: true, value: 'https://example.invalid/first' })
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Network access is not allowed') })
  const run = await f.dispatch()
  const prepare = (task: typeof run) => preparePrompts(f.store, () => 'http://localhost', task, task.stages[0], AbortSignal.timeout(3000))
  const first = await prepare(run)
  assert.match(first.freshPrompt(), /正文版本未知/)
  assert.doesNotMatch(first.freshPrompt(), /审核流程原稿全文|example.invalid/)
  run.status = 'succeeded'
  run.started = true
  run.attempts = [[{ number: 1, status: 'succeeded', sessionId: randomUUID(), startedAt: run.createdAt,
    output: '已检查', contextStamps: first.entries.map(stamp) }]]
  f.store.saveRun(run)
  const next = await f.dispatch({ goal: '继续', continuation: { mode: 'resume', parentId: run.id } })
  const unchanged = await prepare(next)
  assert.ok(unchanged.useResume)
  assert.ok(unchanged.resumePrompt?.includes(next.id + '/context?stage=0'))
  assert.doesNotMatch(unchanged.resumePrompt!, /新增或更新的上下文/)
  const element = next.resources.find(item => item.id === id)!
  element.prompt = '新的解析说明'
  assert.match((await prepare(next)).resumePrompt!, /新增或更新的上下文[\s\S]+迭代原稿/)
  element.prompt = base.prompt
  element.value = '新版本审核原文'
  next.resources.find(item => item.id === web.id)!.value = 'https://example.invalid/new'
  await writeFile(file, 'after changes')
  const changed = await prepare(next)
  for (const resource of [element, local, web]) {
    assert.equal(changed.resumeContext.items.find(item => item.id === 'resource:' + resource.id)?.status, 'on-demand')
  }
  assert.doesNotMatch(changed.resumePrompt!, /新版本审核原文|after changes|example.invalid/)
  assert.equal(network.mock.callCount(), 0)
})

test('the pre-execution index resolves only text allowed for direct use, and long text keeps the rule source', async t => {
  const f = fixture()
  t.after(f.close)
  const { id, ...base } = f.projectElement
  f.store.saveConfig('resources', { ...base, value: '# 报名\n' + '背景'.repeat(3000) + '\n必须核对报名状态' }, id)
  const { id: hidden, ...onDemand } = f.iterationElement
  f.store.saveConfig('resources', { ...onDemand, value: '禁止自动发送的审核细节' }, hidden)
  const preview = await f.workflow.previewNewTask(dispatchSchema.parse({
    requestId: randomUUID(), projectId: f.project.id, iterationId: f.iteration.id, engineId: 'codex-default',
    goal: '检查报名状态', start: false,
  }), 0)
  assert.ok(preview.items.find(item => item.id === 'resource:' + id)?.evidence?.some(line => line.includes('第 3 行')))
  assert.equal(preview.items.find(item => item.id === 'resource:' + hidden)?.evidence, undefined)
  assert.match(preview.text, /原文索引（供核对）/)
  assert.doesNotMatch(preview.text, /禁止自动发送的审核细节/)
})
