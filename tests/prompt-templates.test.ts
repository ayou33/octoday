import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { test } from 'node:test'
import { terminalStatuses } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { promptTemplateError, renderPromptTemplate } from '../shared/prompt-templates.ts'
import { dispatchSchema } from '../shared/schemas.ts'
import { promptTemplates } from '../server/prompts/catalog.ts'
import { apiAgentInstructions, promptTemplateDetail, savePromptTemplate } from '../server/prompts/templates.ts'
import { preparePrompts } from '../server/run/workflow-context.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import { harness } from './support.ts'

const fresh = 'task-fresh'

// Chinese prompt bodies, resource content, and error messages stay Chinese to cover localized prompt templates and CJK excerpting.
test('built-in bodies and required variables are usable without double-rendering inserted resources', () => {
  for (const template of promptTemplates) assert.equal(promptTemplateError(template, template.body), undefined, template.id)
  const definition = promptTemplates.find(template => template.id === fresh)!
  assert.match(promptTemplateError(definition, '{{other}}')!, /没有变量/)
  assert.match(promptTemplateError(definition, '{{goal}}')!, /保留/)
  assert.match(promptTemplateError(definition, '{{goal}} {{goal}}')!, /只能插入一次/)
  assert.equal(renderPromptTemplate('{{goal}}\n\n{{missing}}\n\n{{execution}}',
    { goal: 'Input contains {{execution}}', execution: '$& stays as-is' }), 'Input contains {{execution}}\n\n$& stays as-is')
})

test('project overrides and global versions are saved independently; old versions and inheritance can be restored, and stale writes fail', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Project', directory: process.cwd(), description: '', testCommand: null })
  const builtin = promptTemplateDetail(store, 'task-guidance')
  const first = savePromptTemplate(store, 'task-guidance', undefined, { expected: builtin.effective.id, body: '第一版' })
  const override = savePromptTemplate(store, 'task-guidance', project.id, { expected: first.effective.id, body: '项目版' })
  const second = savePromptTemplate(store, 'task-guidance', undefined, { expected: first.effective.id, body: '第二版' })
  assert.equal(promptTemplateDetail(store, 'task-guidance', project.id).effective.id, override.effective.id)
  assert.equal(savePromptTemplate(store, 'task-guidance', project.id,
    { expected: override.effective.id, activate: null }).effective.id, second.effective.id)
  assert.throws(() => savePromptTemplate(store, 'task-guidance', project.id,
    { expected: override.effective.id, body: '过期写入' }), /已更新/)
  assert.equal(savePromptTemplate(store, 'task-guidance', undefined,
    { expected: second.effective.id, activate: first.effective.id }).effective.id, first.effective.id)
  assert.throws(() => promptTemplateDetail(store, 'plan-summary', project.id), /没有对应/)
})

test('prompt records distinguish per stage between online resource previews, actual excerpts, read failures, exclusions, and custom body text', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Resource demo', directory: process.cwd(), description: 'Existing background', testCommand: null })
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture' }, 'fixture-key')
  const resources = Object.fromEntries(['ready', 'blocked', 'private', 'on-demand'].map(key => [key, store.saveConfig('resources', {
    projectId: project.id, name: key, category: '需求', kind: 'url', value: `https://front-day.test/${key}`, prompt: '',
    fetch: true, accountId: '', critical: true, apiShare: key === 'private' ? 'excluded' : key === 'on-demand' ? 'on-demand' : 'auto',
  })]))
  const reads: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    reads.push(url.pathname)
    assert.ok(['/ready', '/blocked'].includes(url.pathname))
    // Chinese body text exercises CJK excerpting in localized prompts.
    return url.pathname === '/ready' ? new Response('资料正文'.repeat(1000), { headers: { 'Content-Type': 'text/plain' } })
      : new Response(null, { status: 503 })
  })
  const draft = async () => {
    const run = await workflow.dispatch(dispatchSchema.parse({
      requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal: '核对资料', start: false,
    }))
    const apiRun = { ...run, stages: run.stages.map(stage => ({
      ...stage, engine: { id: api.id, name: api.name, kind: 'api' as const, provider: api.provider, model: api.model, mode: stage.engine?.mode ?? 'ask' },
    })) }
    store.saveRun(apiRun)
    return apiRun
  }
  const item = (context: Awaited<ReturnType<typeof workflow.previewPrompt>>['context'], key: string) =>
    context.items.find(item => item.id === `resource:${resources[key].id}`)
  const run = await draft()
  const preview = await workflow.previewPrompt(run.id, 0)
  assert.equal(item(preview.context, 'ready')?.status, 'pending')
  assert.equal(item(preview.context, 'private')?.link, undefined)
  assert.deepEqual(reads, [])
  const prepared = await preparePrompts(store, () => 'http://localhost', run, run.stages[0], AbortSignal.timeout(3000))
  const actual = prepared.freshAssembly().context
  assert.equal(item(actual, 'ready')?.status, 'excerpt')
  assert.equal(item(actual, 'blocked')?.status, 'unavailable')
  assert.equal(item(actual, 'private')?.status, 'excluded')
  assert.equal(item(actual, 'on-demand')?.status, 'on-demand')
  const prompt = prepared.freshPrompt()
  assert.match(prompt, /资料正文/)
  assert.match(prompt, /关键资料 · .*"blocked"/)
  assert.match(prompt, /原生工具或 MCP/)
  assert.ok(prompt.includes(resources.blocked.value))
  assert.doesNotMatch(prompt, /front-day\.test\/(private|on-demand)|disposition|关键资料 · .*"private"/)
  assert.equal(item(actual, 'blocked')?.critical, true)
  await assert.rejects(workflow.readContext(run.id, 0, 'resource:' + resources.private.id))
  assert.deepEqual(reads.sort(), ['/blocked', '/ready'])

  const customRun = await draft()
  const custom = workflow.updatePrompt(customRun.id, 0, 'Use custom text only', customRun.revision)
  assert.equal(custom.stages[0].promptOverride, 'Use custom text only')
  const edited = await workflow.previewPrompt(custom.id, 0)
  assert.equal(edited.context.mode, 'custom')
  assert.equal(edited.text, 'Use custom text only')
  assert.equal(item(edited.context, 'ready')?.status, 'omitted')
})

test('versions are fixed at start, default retries reuse them, trials apply once, and old attempts remain viewable after updates', { timeout: 30_000 }, async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const origin = () => 'http://127.0.0.1:4317'
  const workflow = new Workflow(store, () => defaultPreferences, origin)
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'Project', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const run = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: '核对输出格式 FIXTURE_FAIL_TURNS', start: false,
  }))
  const builtin = promptTemplateDetail(store, fresh, project.id)
  // Chinese template bodies and goal exercise prompt versioning in localized prompts.
  const layout = (label: string) => `${label}\n\n${builtin.definition.body}`
  const first = savePromptTemplate(store, fresh, project.id, { expected: builtin.effective.id, body: layout('项目第一版') })
  assert.match((await workflow.previewPrompt(run.id, 0)).text, /项目第一版/)
  await workflow.start(run.id, run.revision)

  async function finished(number: number) {
    for (let check = 0; check < 200; check++) {
      const current = store.getRun(run.id)!
      const attempt = current.attempts[0]?.at(-1)
      if (current.attempts[0]?.length === number && attempt && attempt.status !== 'running') return current
      await setTimeout(20)
    }
    assert.fail('Attempt did not finish')
  }
  const sent = () => store.history(run.id, 0).filter(event => event.kind === 'input')
    .map(event => String((event.data as { text?: string }).text ?? ''))
    .filter(text => text.includes('核对输出格式'))

  const started = await finished(1)
  assert.equal(started.status, 'failed')
  assert.match(sent()[0] ?? '', /^项目第一版/)
  assert.equal(started.attempts[0][0].promptTemplates?.[fresh]?.id, first.effective.id)
  const preview = await workflow.previewTemplate(run.id, 0, 1, fresh, layout('任务草稿'))
  assert.match(preview.text, /^任务草稿[\s\S]+核对输出格式/)
  savePromptTemplate(store, fresh, project.id, { expected: first.effective.id, body: layout('项目第二版') })

  await workflow.retry(run.id, false)
  const retried = await finished(2)
  assert.match(sent()[1] ?? '', /^项目第一版/)
  await workflow.retry(run.id, false, undefined, false,
    { id: fresh, body: layout('这次试用'), revision: retried.revision!, attempt: 2 })
  const tried = await finished(3)
  assert.match(sent()[2] ?? '', /^这次试用/)
  assert.equal(tried.attempts[0][2].promptTemplates?.[fresh]?.source, 'trial')

  await workflow.retry(run.id, false)
  await finished(4)
  assert.match(sent()[3] ?? '', /^项目第一版/)
  await workflow.retry(run.id, false, undefined, true)
  const latest = await finished(5)
  assert.equal(latest.status, 'succeeded')
  assert.match(sent()[4] ?? '', /^项目第二版/)
  assert.equal(latest.attempts[0][0].promptTemplates?.[fresh]?.id, first.effective.id)
})

test('the system protocol lists only tools allowed by the current permissions', () => {
  for (const files of [false, true]) for (const readOnly of [false, true]) {
    const text = apiAgentInstructions(undefined, { files, readOnly })
    const tools = [...text.matchAll(/"tool":"(\w+)"/g)].map(match => match[1])
    assert.deepEqual(tools, ['list_context', 'read_context', ...(files ? ['list_files', 'read_file'] : []),
      ...(files && !readOnly ? ['patch_file', 'write_file'] : [])])
    assert.doesNotMatch(text, /{{protocol}}/)
  }
})

test('long online documents locate a later matching section at execution time while keeping the original page number', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example', directory: process.cwd(), description: '', testCommand: null })
  // Chinese document headings and content exercise CJK heading matching and pagination.
  store.saveConfig('resources', { projectId: project.id, name: '抽奖余额文档', category: '需求', kind: 'url',
    value: 'https://example.invalid/spec', prompt: '', fetch: true, accountId: '' })
  const run = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal: '修复抽奖余额刷新', start: false,
  }))
  const body = Array.from({ length: 12 }, (_, i) => '# 入口' + i + '\n' + '说明'.repeat(650)).join('\n')
    + '\n# 抽奖余额\n必须在结算后刷新余额'
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/plain' } }))
  const prepared = await preparePrompts(store, () => 'http://localhost', run, run.stages[0], AbortSignal.timeout(2000))
  const text = prepared.freshPrompt()
  assert.match(text, /必须在结算后刷新余额/)
  assert.match(text, /"title": "抽奖余额",\s+"page": [2-9]/)
  assert.equal(network.mock.callCount(), 1)
})
