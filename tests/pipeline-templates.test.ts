import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { defaultPreferences } from '../shared/preferences.ts'
import { promptTemplateDetail, runPromptTemplates, savePromptTemplate } from '../server/prompts/templates.ts'
import { buildPrompts } from '../server/run/prompt.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'

// Chinese prompt template text, generated prompts, product errors, and legacy fixture data (whose hash gates the upgrade) stay Chinese.
test('built-in template upgrades update only old default configs, preserving user edits and deletions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'front-day-templates-'))
  const filename = join(directory, 'workbench.sqlite')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new Store(filename)
  const custom = store.saveConfig('templates', {
    ...store.getConfig('templates', 'requirements-brief')!, description: 'User-edited requirements template',
  }, 'requirements-brief')
  store.deleteConfig('templates', 'issue-fix')
  // This reproduces the legacy default template that the upgrade hash recognizes.
  store.saveConfig('templates', {
    name: '前端交付', description: '串联需求分析、实现和测试验证。',
    stages: [
      { name: '需求分析', kind: 'agent', prompt: '阅读提供的需求、设计和接口资料，列出实现步骤、验收条件和待确认问题。此阶段只分析。', engineId: '', mode: 'ask', resourceIds: [], allResources: true, advance: 'manual', testCommand: null, analyzeTest: false },
      { name: '前端开发', kind: 'agent', prompt: '结合上一阶段和资源完成前端开发。遵循项目约定，输出变更摘要和验证情况。', engineId: '', mode: '', resourceIds: [], allResources: true, advance: 'auto', testCommand: null, analyzeTest: false },
      { name: '测试验证', kind: 'test', prompt: '根据真实测试日志总结通过情况和失败原因。', engineId: '', mode: '', resourceIds: [], allResources: false, advance: 'auto', testCommand: null, analyzeTest: false },
    ],
  }, 'frontend-delivery')
  store.close()
  const database = new DatabaseSync(filename)
  try { database.prepare('DELETE FROM settings WHERE key = ?').run('builtin-templates-v2') }
  finally { database.close() }

  const reopened = new Store(filename)
  try {
    const frontend = reopened.getConfig('templates', 'frontend-delivery')!
    assert.deepEqual(frontend.stages.map(stage => stage.name), ['交付范围与验收', '实现与自检', '执行项目测试'])
    assert.equal(frontend.stages[0].advance, 'manual')
    assert.equal(frontend.stages[1].mode, 'agent')
    assert.deepEqual(reopened.getConfig('templates', custom.id), custom)
    assert.equal(reopened.getConfig('templates', 'issue-fix'), undefined)
  } finally { reopened.close() }
})

test('requirements template applies engine mode per stage and hints sub-agent delegation only to local executors', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example project', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Local engine', provider: 'codex', executable: '', model: '', mode: 'ask' })
  const run = await workflow.dispatch({
    requestId: randomUUID(), projectId: project.id, templateId: 'requirements-brief', engineId: engine.id,
    goal: 'Organize registration requirements', taskType: 'requirements', brief: '', start: false,
  })
  assert.deepEqual(run.stages.map(stage => stage.engine?.mode), ['ask', 'agent'])
  // Generated prompts are Chinese product output.
  const analysis = await workflow.previewPrompt(run.id, 0)
  assert.match(analysis.text, /子 Agent 协作/)
  const document = await workflow.previewPrompt(run.id, 1)
  assert.match(document.text, /在任务工作区实际新建或更新 Markdown 开发文档/)
  assert.doesNotMatch(document.text, /子 Agent 协作/)

  const apiStage = { ...run.stages[0], engine: { kind: 'api', id: 'api:openai', name: 'Provider API', provider: 'openai', model: 'test', mode: 'ask' } } as const
  const options = { run, stage: apiStage, sources: [], entries: [], missing: [], origin: '', compareContext: false, original: [] }
  const apiPrompt = buildPrompts(options).freshPrompt()
  const retryMessage = '/fix API_RETRY_ONCE'
  const guided = buildPrompts({ ...options, retryMessage }).freshPrompt()
  assert.ok(guided.startsWith(apiPrompt))
  assert.ok(guided.endsWith(retryMessage))
  const custom = { ...apiStage, promptOverride: 'CUSTOM_BODY' }
  const customPrompt = buildPrompts({ ...options, stage: custom, retryMessage }).freshPrompt()
  assert.ok(customPrompt.includes(custom.promptOverride))
  assert.ok(customPrompt.endsWith(retryMessage))
  assert.equal(buildPrompts(options).freshPrompt(), apiPrompt)
  assert.match(apiPrompt, /梳理需求与证据/)
  assert.doesNotMatch(apiPrompt, /子 Agent 协作/)
})

test('automatic prompts place an explicit title first and the full goal and images last', async t => {
  const store = new Store(':memory:')
  const origin = () => 'http://127.0.0.1:4317'
  const workflow = new Workflow(store, () => defaultPreferences, origin)
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example project', directory: process.cwd(), description: '', testCommand: null })
  const firstLine = 'Check registration rules ' + 'detail '.repeat(28)
  const goal = `${firstLine}\nCheck verification steps`
  const input = { requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal, brief: '', start: false }
  const run = await workflow.dispatch(input)
  const automatic = (await workflow.previewPrompt(run.id, 0)).text
  assert.doesNotMatch(automatic, /^## 任务名称$/m)
  assert.ok(automatic.endsWith(`## 任务目标\n${goal}`))

  const title = run.title
  await workflow.update(run.id, { ...input, title })
  const named = store.getRun(run.id)!
  assert.equal(named.hasCustomTitle, true)
  assert.ok((await workflow.previewPrompt(run.id, 0)).text.startsWith(`## 任务名称\n${title}\n\n`))

  const stage = named.stages[0]
  const image = { id: randomUUID(), offset: firstLine.length }
  const withImage = { ...named, goalImages: [image] }
  const options = { run: withImage, stage, source: { stage, attempt: { number: 1, status: 'succeeded', startedAt: named.createdAt } } as const,
    sources: [], entries: [], missing: [], compareContext: true, original: [], origin: origin() }
  const resume = buildPrompts(options).resumePrompt!
  assert.ok(resume.startsWith(`## 任务名称\n${title}\n\n`))
  assert.ok(resume.endsWith(`## 任务目标\n${firstLine}[图片 1]\nCheck verification steps`))
  assert.equal(resume.split(firstLine).length, 2)
  assert.equal(buildPrompts({ ...options, stage: { ...stage, promptOverride: 'Manual prompt' } }).freshPrompt(), 'Manual prompt')

  await workflow.update(run.id, input)
  assert.doesNotMatch((await workflow.previewPrompt(run.id, 0)).text, /^## 任务名称$/m)
  workflow.rename(run.id, 'Review registration')
  assert.ok((await workflow.previewPrompt(run.id, 0)).text.startsWith('## 任务名称\nReview registration\n\n'))
})

test('image-only prompts use the task type and general guidance, mixed text and images keep their original order across continuation, and new guidance follows the template version', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example', directory: process.cwd(), description: '', testCommand: null })
  const input = { requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', brief: '' }
  const image = { id: randomUUID(), offset: 0 }
  const preview = await workflow.previewNewTask({ ...input, goalImages: [image] }, 0)
  assert.match(preview.text, /任务类型 · 自动判断/)
  assert.match(preview.text, /先确认意图/)
  assert.match(preview.text, /交付方案后等待确认/)
  assert.match(preview.text, /未提交改动/)
  assert.match(preview.text, /未验证项、原因和剩余风险/)
  assert.ok(preview.text.endsWith('## 任务目标\n[图片 1]'))
  const run = await workflow.dispatch({ ...input, goal: 'Assess current state', start: false })
  const text = (await workflow.previewPrompt(run.id, 0)).text
  assert.doesNotMatch(text, /图片任务说明/)
  assert.match(text, /保持代码原样/)
  assert.match(text, /落实前述方案/)
  const stage = run.stages[0]
  const options = { run: { ...run, goal: undefined, taskType: 'design', goalImages: [image] }, stage,
    source: { stage, attempt: { number: 1, status: 'succeeded', startedAt: run.createdAt } } as const,
    entries: [], sources: [], missing: [], original: [], origin: '', compareContext: true }
  const ask = { ...stage, engine: { ...stage.engine!, mode: 'ask' as const } }
  const question = { ...options, run, stage: ask, source: undefined }
  assert.doesNotMatch(buildPrompts(question).freshPrompt(), /octoday-handoff/)
  assert.match(buildPrompts({ ...question, templates: { 'handoff-guidance': {
    id: 'custom', source: 'project', body: '项目交接',
  } } }).freshPrompt(), /项目交接/)
  assert.match(buildPrompts({ ...question, templates: { 'handoff-guidance': {
    id: 'old', source: 'builtin', body: '历史交接',
  } } }).freshPrompt(), /历史交接/)
  const snapshot = runPromptTemplates(store, project.id, 'design')
  const expected = promptTemplateDetail(store, 'image-guidance', project.id).effective.id
  savePromptTemplate(store, 'image-guidance', project.id, { expected, body: '项目图片约定' })
  const original = buildPrompts({ ...options, templates: snapshot }).freshPrompt()
  assert.match(original, /核对目标状态/)
  assert.match(original, /确认设计稿的目标页面/)
  const templates = runPromptTemplates(store, project.id, 'design')
  const current = buildPrompts({ ...options, templates })
  assert.match(current.freshPrompt(), /项目图片约定/)
  assert.match(current.resumePrompt!, /项目图片约定/)
  assert.match(current.resumePrompt!, /最新明确要求/)
  assert.match(current.resumePrompt!, /octoday-handoff/)
  assert.match(current.freshPrompt(), /实际渲染截图/)
  assert.equal(buildPrompts({ ...options, templates, stage: { ...stage, promptOverride: '手写正文' } }).freshPrompt(), '手写正文')
  const { 'image-guidance': removed, ...legacy } = snapshot
  assert.doesNotMatch(buildPrompts({ ...options, templates: legacy }).freshPrompt(), /图片任务说明|任务类型 ·/)
})

test('pipelines explicitly separate the overall fix goal from this round\'s permissions, and log analysis is always read-only', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example', directory: process.cwd(), description: '', testCommand: null })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: 'codex-default',
    templateId: 'issue-fix', taskType: 'bugfix', brief: '', goal: 'Fix page flicker', start: false })
  const first = (await workflow.previewPrompt(run.id, 0)).text
  assert.match(first, /本轮以当前阶段要求和执行权限为准/)
  assert.match(first, /本阶段只读，不修改工作区/)
  assert.match(first, /不提前执行后续工作/)
  assert.match(first, /octoday-handoff/)
  const second = (await workflow.previewPrompt(run.id, 1)).text
  assert.match(second, /开发模式下，改动仅限本阶段/)
  assert.doesNotMatch(second, /本阶段只读|{{mode}}/)
  const stage = run.stages[1]
  const options = { run, entries: [], sources: [], missing: [], original: [], origin: '', compareContext: false }
  assert.match(buildPrompts({ ...options, stage: { ...stage, engine: { ...stage.engine!, mode: 'plan' } } }).freshPrompt(), /本阶段只做规划/)
  const analysis = buildPrompts({ ...options, stage: { ...stage, kind: 'test' }, testLogs: '{"code":1}' }).freshPrompt()
  assert.match(analysis, /本阶段只读/)
  assert.match(analysis, /仅有退出码/)
  assert.doesNotMatch(analysis, /octoday-handoff/)
})
