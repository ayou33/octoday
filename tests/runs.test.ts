import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { canArchiveTask } from '../shared/contracts.ts'
import type { Account, AgentPromptPreview, ArchivedRun, Catalog, Conversation, Engine, EngineHealth, HandoffExport, Iteration, Project, Resource, Run, RunSummary, Template } from '../shared/contracts.ts'
import type { Preferences } from '../shared/preferences.ts'
import { engineGuides, engineProviders } from '../shared/engines.ts'
import { Store } from '../server/storage/index.ts'
import { AccountSecrets } from '../server/secrets.ts'
import { optimizePrompt } from '../server/executors/api/model.ts'
import { defaultPromptOptimizer, optimizerProviderOptions, promptOptimizerProviders } from '../shared/prompt-optimizer.ts'
import { harness, serve, stage, waitForRun } from './support.ts'

test('handoff export includes every element in the current scope and completed stage results', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Handoff project', directory: h.project, context: { conventions: 'reuse form components' } })
  const makeIteration = (name: string) => app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name })
  const iteration = await makeIteration('signup iteration')
  const other = await makeIteration('another iteration')
  const resource = (input: Partial<Resource>) => app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, category: '需求', kind: 'text', fetch: false, prompt: '', accountId: '', ...input,
  })
  const linked = await resource({ name: 'linked element', value: 'confirm form constraints' })
  await resource({ name: 'other iteration material', value: 'text outside the scope', iterationId: other.id })
  await resource({ name: 'file reference', category: '接口', kind: 'file', value: 'docs\\api.md' })
  await resource({ name: 'sensitive element', apiShare: 'excluded', value: 'text not exported by default', prompt: 'parse note not exported by default' })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const template = await app.api<Template>('/config/templates', 'POST', { name: 'preliminary analysis', description: '',
    stages: [stage('organize requirements', { prompt: 'LONG_OUTPUT', engineId: engine.id, allResources: false, resourceIds: [linked.id] })] })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), goal: 'organize signup feature', details: { constraints: 'keep API contract' },
    projectId: project.id, iterationId: iteration.id, templateId: template.id })
  await waitForRun(app.api, run.id, 'succeeded')
  const latestText = 'First paragraph\n~~~\n' + 'complete API contract'.repeat(350)
  await resource({ name: 'iteration element updated after task completion', value: latestText, prompt: 'prioritize required fields', iterationId: iteration.id })

  const route = `/runs/${run.id}/handoff`
  const output = await app.api<HandoffExport>(route)
  assert.equal(output.filename, 'organize signup feature-交接.md')
  assert.equal(output.elementCount, 4)
  assert.equal(output.sensitiveCount, 1)
  assert.match(output.body, /linked element\n\n项目要素 · 需求 · 文本 · 阶段已关联/)
  for (const value of ['iteration element updated after task completion', 'prioritize required fields', 'docs/api.md', 'keep API contract', 'reuse form components',
    'sensitive element', '表单保存完成', '表单用例通过', '阅读结束标记', `~~~~\n${latestText}\n~~~~`]) {
    assert.ok(output.body.includes(value), value.slice(0, 40))
  }
  assert.doesNotMatch(output.body, /other iteration material|text outside the scope|not exported by default/)
  const sensitive = await app.api<HandoffExport>(`${route}?includeSensitive=true`)
  assert.match(sensitive.body, /text not exported by default/)
  assert.match(sensitive.body, /parse note not exported by default/)
  await app.api(`/runs/${run.id}/archive`, 'POST', {})
  await assert.rejects(() => app.api(route), /请先恢复归档任务/)
})

test('resource credentials are used by source, stages queue per directory, and failed stages can be retried after restart', async t => {
  const h = await harness()
  const secret = 'fixture-resource-key'
  const source = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.headers.authorization !== `Bearer ${secret}` || req.url !== '/spec') { res.writeHead(404); res.end('{}'); return }
    res.end(JSON.stringify({ summary: 'API example', reflected: secret }))
  })
  source.listen(0, '127.0.0.1')
  await once(source, 'listening')
  t.after(() => source.close())
  const address = source.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  const env = { FRONT_DAY_TEST_TOKEN: secret }
  let app = await serve(h.dir, env)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await assert.rejects(() => serve(h.dir, env), /已有 OctoDay 服务使用此数据目录/)
  const { api } = app
  const engine = await api<Engine>('/config/engines', 'POST', { name: 'fixture', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: 'local project', directory: h.project, description: '', testCommand: {
    program: process.execPath, args: ['-e', "if (process.env.FRONT_DAY_TEST_TOKEN) process.exit(9); console.log('real log'); process.exit(require('fs').existsSync('passed.flag') ? 0 : 7)"],
  } })
  const iteration = await api<Iteration>('/config/iterations', 'POST', { name: 'API iteration', projectId: project.id, description: 'API update' })
  const account = await api<Account>('/config/accounts', 'POST', { name: 'API account', origin, type: 'bearer', secretEnv: 'FRONT_DAY_TEST_TOKEN', username: '', header: '', usage: 'used to read internal API docs' })
  const form = { name: 'API documentation', projectId: project.id, iterationId: iteration.id, category: '接口', kind: 'url', value: `${origin}/missing`, fetch: true, accountId: account.id, prompt: 'extract API fields' }
  // An HTTP error now gives the executor a usable link. Use a missing local file to exercise retry.
  const resource = await api<Resource>('/config/resources', 'POST', {
    ...form, kind: 'file', value: 'missing-spec.md', fetch: false, accountId: '',
  })
  const template = await api<Template>('/config/templates', 'POST', { name: 'stage tests', description: '', stages: [stage('material analysis', { advance: 'manual' }), stage('real test', { kind: 'test' })] })
  const dispatch = () => api<Run>('/runs', 'POST', { requestId: randomUUID(), title: 'resource test', brief: '', templateId: template.id, projectId: project.id, iterationId: iteration.id, engineId: engine.id })
  const first = await dispatch()
  assert.match((await waitForRun(api, first.id, 'failed')).error!, /API documentation.*读取失败/)
  await api(`/config/resources/${resource.id}`, 'PUT', { ...form, value: `${origin}/spec` })
  await api(`/config/projects/${project.id}`, 'PUT', { ...project, description: 'updated project background' })
  await api(`/config/iterations/${iteration.id}`, 'PUT', { ...iteration, description: 'updated iteration background' })
  await writeFile(join(h.project, 'hold-resource.flag'), '')
  await api(`/runs/${first.id}/retry`, 'POST', {})
  await waitForRun(api, first.id, 'running', run => !!run.attempts[0].at(-1)?.promptContext)
  const doc = await api<{ content: string; prompt: string; accountUsage: string }>(`/runs/${first.id}/context/resource%3A${resource.id}?stage=0`)
  assert.match(doc.content, /API example/)
  assert.match(doc.prompt, /extract API fields/)
  assert.match(doc.accountUsage, /used to read internal API docs/)
  assert.ok(!doc.content.includes(secret))
  await unlink(join(h.project, 'hold-resource.flag'))
  const retried = await waitForRun(api, first.id, 'waiting_stage')
  assert.equal(retried.error, undefined)
  assert.match(retried.attempts[0][0].error ?? '', /API documentation.*读取失败/)
  assert.equal(retried.resources[0].value, `${origin}/spec`)
  const events = await app.managerFetch(`${app.baseUrl}/api/runs/${first.id}/events`)
  const reader = events.body!.getReader()
  let payload = ''
  const decoder = new TextDecoder()
  while (!payload.includes('"status":"waiting_stage"')) {
    const next = await reader.read()
    if (next.done) break
    payload += decoder.decode(next.value, { stream: true })
  }
  await reader.cancel()
  const taskInput = payload.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .findLast(event => event.kind === 'input')?.data.text
  assert.ok(taskInput)
  assert.doesNotMatch(taskInput, /API example|extract API fields|used to read internal API docs/)
  assert.match(payload, /updated project background/)
  assert.match(payload, /updated iteration background/)
  assert.doesNotMatch(payload, new RegExp(secret))
  const second = await dispatch()
  assert.equal(second.status, 'queued')
  await api(`/runs/${first.id}/advance`, 'POST', {})
  const failed = await waitForRun(api, first.id, 'failed')
  assert.equal(failed.attempts[1][0].test?.code, 7)
  await waitForRun(api, second.id, 'waiting_stage')
  await app.stop()
  app = await serve(h.dir, env)
  assert.equal((await app.api<Run>(`/runs/${second.id}`)).status, 'interrupted')
  await writeFile(join(h.project, 'passed.flag'), '')
  await app.api(`/runs/${first.id}/retry`, 'POST', {})
  const passed = await waitForRun(app.api, first.id, 'succeeded')
  assert.equal(passed.attempts[1][1].test?.code, 0)
  assert.equal(passed.attempts[0].length, 2)
})

test('legacy records without a start marker can still be archived when completed, failed, or interrupted', () => {
  for (const status of ['succeeded', 'failed', 'interrupted'] as const) assert.equal(canArchiveTask({ status }), true)
  for (const status of ['saved', 'queued', 'running', 'waiting_input', 'waiting_approval', 'waiting_stage', 'stopping'] as const) {
    assert.equal(canArchiveTask({ status, started: true }), false)
  }
  assert.equal(canArchiveTask({ status: 'stopped' }), false)
  assert.equal(canArchiveTask({ status: 'stopped', started: false }), false)
  assert.equal(canArchiveTask({ status: 'stopped', started: true }), true)
})

test('tasks that have not started can be deleted by revision, while started tasks cannot be deleted directly', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'delete project', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { name: 'delete iteration', projectId: project.id })
  const defaults = { projectId: project.id, iterationId: iteration.id, engineId: engine.id }
  const draft = await app.api<Run>('/runs', 'POST', { ...defaults, requestId: randomUUID(), goal: 'can delete directly', start: false })
  await assert.rejects(() => app.api(`/runs/${draft.id}`, 'DELETE', { revision: (draft.revision ?? 0) + 1 }), /任务已变更/)
  assert.equal((await app.api<{ ok: true }>(`/runs/${draft.id}`, 'DELETE', { revision: draft.revision ?? 0 })).ok, true)
  await assert.rejects(() => app.api(`/runs/${draft.id}`), /找不到这条运行记录/)
  const started = await app.api<Run>('/runs', 'POST', { ...defaults, requestId: randomUUID(), goal: 'HOLD_FOR_CANCEL' })
  await waitForRun(app.api, started.id, 'running', current => !!current.attempts[0]?.[0]?.sessionId)
  await assert.rejects(() => app.api(`/runs/${started.id}`, 'DELETE', { revision: started.revision ?? 0 }), /只能删除尚未开始/)
  await app.api(`/runs/${started.id}/stop`, 'POST', {})
  await waitForRun(app.api, started.id, 'stopped')
  await assert.rejects(() => app.api(`/runs/${started.id}`, 'DELETE', { revision: started.revision ?? 0 }), /只能删除尚未开始/)
})

test('started and inactive tasks can be archived, and archived tasks must be restored before operations', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'archive project', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { name: 'archive iteration', projectId: project.id })
  const defaults = { projectId: project.id, iterationId: iteration.id, engineId: engine.id }
  const saved = await app.api<Run>('/runs', 'POST', { ...defaults, requestId: randomUUID(), goal: 'saved task', start: false })
  await assert.rejects(() => app.api(`/runs/${saved.id}/archive`, 'POST', {}), /非活动状态后方可归档/)
  const neverStarted = await app.api<Run>('/runs', 'POST', { ...defaults, requestId: randomUUID(), goal: 'never-started task', start: false })
  await app.api(`/runs/${neverStarted.id}/stop`, 'POST', {})
  await assert.rejects(() => app.api(`/runs/${neverStarted.id}/archive`, 'POST', {}), /非活动状态后方可归档/)
  const active = await app.api<Run>('/runs', 'POST', { ...defaults, requestId: randomUUID(), goal: 'HOLD_FOR_CANCEL' })
  await waitForRun(app.api, active.id, 'running', current => !!current.attempts[0]?.[0]?.sessionId)
  await assert.rejects(() => app.api(`/runs/${active.id}/archive`, 'POST', {}), /非活动状态后方可归档/)
  await assert.rejects(() => app.api(`/runs/${active.id}`, 'PUT', { ...defaults, requestId: active.id, goal: 'edit while running' }), /已保存且未开始/)
  await app.api(`/runs/${saved.id}/start`, 'POST', {})
  await waitForRun(app.api, saved.id, 'queued')
  await assert.rejects(() => app.api(`/runs/${saved.id}/prompt`, 'PUT', { text: 'edit while queued' }), /已保存且未开始/)
  await assert.rejects(() => app.api(`/runs/${saved.id}/archive`, 'POST', {}), /非活动状态后方可归档/)
  await app.api(`/runs/${saved.id}/stop`, 'POST', {})
  const stoppedWhileQueued = await waitForRun(app.api, saved.id, 'stopped')
  assert.equal(stoppedWhileQueued.started, true)
  assert.equal(stoppedWhileQueued.attempts.flat().length, 0)
  assert.ok((await app.api<Run>(`/runs/${saved.id}/archive`, 'POST', {})).archivedAt)
  await app.api(`/runs/${active.id}/stop`, 'POST', {})
  await waitForRun(app.api, active.id, 'stopped')
  assert.ok((await app.api<Run>(`/runs/${active.id}/archive`, 'POST', {})).archivedAt)

  const run = await app.api<Run>('/runs', 'POST', { ...defaults, requestId: randomUUID(), goal: 'archive after completion' })
  const done = await waitForRun(app.api, run.id, 'succeeded')
  const archived = await app.api<ArchivedRun>(`/runs/${run.id}/archive`, 'POST', {})
  assert.ok(archived.archivedAt)
  assert.equal(archived.status, 'succeeded')
  const locked = await app.api<ArchivedRun>(`/runs/${run.id}`)
  assert.deepEqual(locked, archived)
  assert.deepEqual(locked.project, { name: project.name })
  assert.deepEqual(locked.iteration, { name: iteration.name })
  for (const key of ['goal', 'details', 'attempts', 'stages', 'resources', 'accounts', 'pending']) {
    assert.equal(Object.hasOwn(locked, key), false, key)
  }
  assert.deepEqual(await app.api('/runs', 'POST', { ...defaults, requestId: run.id, goal: 'duplicate submission' }), locked)
  for (const action of ['archive', 'start', 'retry', 'stop', 'followup', 'approval', 'advance', 'interactions/fixture']) {
    await assert.rejects(() => app.api(`/runs/${run.id}/${action}`, 'POST', {}), /请先恢复归档任务/)
  }
  await assert.rejects(() => app.api(`/runs/${run.id}/context`), /请先恢复归档任务/)
  await assert.rejects(() => app.api(`/runs/${run.id}/events`), /请先恢复归档任务/)
  await assert.rejects(() => app.api(`/runs/${run.id}/prompt`, 'PUT', { text: 'try editing archived prompt' }), /请先恢复归档任务/)
  await assert.rejects(() => app.api(`/runs/${run.id}/optimize-prompt`, 'POST', { text: 'try optimizing archived prompt' }), /请先恢复归档任务/)
  await assert.rejects(() => app.api(`/runs/${run.id}`, 'PUT', { ...defaults, requestId: run.id, goal: 'try editing archived task' }), /请先恢复归档任务/)
  await assert.rejects(() => app.api('/runs', 'POST', {
    ...defaults, requestId: randomUUID(), goal: 'try continuing archived task', continuation: { parentId: run.id },
  }), /请先恢复归档任务/)
  await app.stop()
  const database = new DatabaseSync(join(h.dir, 'data', 'workbench.sqlite'))
  try {
    database.exec("DELETE FROM settings WHERE key = 'run-started-v1'")
    database.prepare("UPDATE runs SET json = json_remove(json, '$.started') WHERE id IN (?, ?)").run(saved.id, neverStarted.id)
  } finally { database.close() }
  app = await serve(h.dir)
  const summary = (await app.api<RunSummary[]>('/runs')).find(item => item.id === run.id)
  assert.equal(summary?.archivedAt, archived.archivedAt)
  assert.equal(summary?.projectId, project.id)
  assert.equal(summary?.iterationId, iteration.id)
  assert.equal((await app.api<ArchivedRun>(`/runs/${saved.id}`)).started, true)
  assert.equal((await app.api<Run>(`/runs/${neverStarted.id}`)).started, false)
  const restored = await app.api<Run>(`/runs/${run.id}/unarchive`, 'POST', {})
  assert.equal(restored.archivedAt, undefined)
  assert.equal(restored.status, 'succeeded')
  assert.deepEqual(restored.attempts, done.attempts)
  await assert.rejects(() => app.api(`/runs/${run.id}/prompt`, 'PUT', { revision: restored.revision, text: 'edit after restore' }), /已保存且未开始/)
})

test('follow-ups reuse the native session and material diff, or open a new session with a handoff summary', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'continuation project', directory: h.project, description: 'original long project background stays unchanged' })
  const resource = { projectId: project.id, category: '需求', kind: 'text', prompt: '', fetch: false, accountId: '' }
  const stable = await api<Resource>('/config/resources', 'POST', { ...resource, name: 'shared conventions', value: 'retained content'.repeat(300) })
  const change = await api<Resource>('/config/resources', 'POST', { ...resource, name: 'API result', value: 'old API field' })
  const removed = await api<Resource>('/config/resources', 'POST', { ...resource, name: 'material to remove', value: 'old material full text' })

  async function trace(run: Run) {
    const response = await app.managerFetch(`${app.baseUrl}/api/runs/${run.id}/events`)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let contents = ''
    try {
      while (!contents.includes('"status":"succeeded"')) {
        const entry = await reader.read()
        if (entry.done) break
        contents += decoder.decode(entry.value, { stream: true })
      }
    } finally { await reader.cancel() }
    const events = contents.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    return { events, prompt: String(events.find(event => event.kind === 'input')?.data.text ?? '') }
  }

  for (const provider of ['cursor', 'codex'] as const) {
    const engine = await api<Engine>(`/config/engines/${provider}-default`, 'PUT', { name: provider, provider, executable: h.wrappers[provider], model: '', mode: 'agent' })
    const start = (goal: string, continuation?: { parentId: string; mode: string }) => api<Run>('/runs', 'POST', {
      requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal, continuation,
      details: continuation && { output: 'check keyboard focus' },
    })
    const parent = await waitForRun(api, (await start('complete form CONTINUATION_SUMMARY')).id, 'succeeded')
    const firstAttempt = parent.attempts[0][0]
    assert.equal(firstAttempt.handoff?.files, 'src/form.ts')
    assert.match(firstAttempt.output ?? '', /本地预览服务已结束。/)
    assert.doesNotMatch(firstAttempt.output ?? '', /front-day-handoff|"changes":/)
    await api(`/config/resources/${change.id}`, 'PUT', { ...change, value: `current API field ${provider}`, prompt: 'extract current required API fields' })
    if (provider === 'cursor') await api(`/config/resources/${removed.id}`, 'DELETE')
    const child = await waitForRun(api, (await start('focus after adding submit', { parentId: parent.id, mode: 'auto' })).id, 'succeeded')
    assert.equal(child.continuation?.parentId, parent.id)
    assert.equal(child.attempts[0][0].contextMode, 'resume')
    assert.equal(child.attempts[0][0].sessionId, firstAttempt.sessionId)
    const resume = await trace(child)
    assert.ok(resume.prompt.endsWith('## 任务目标\nfocus after adding submit'))
    assert.match(resume.prompt, new RegExp(`current API field ${provider}`))
    assert.match(resume.prompt, /解析要求 · extract current required API fields/)
    assert.match(resume.prompt, /## 本次执行与验收[\s\S]*check keyboard focus/)
    assert.doesNotMatch(resume.prompt, /original long project background|retained content|old API field|old material full text/)
    const desktop = await api<{ text: string }>(`/runs/${child.id}/desktop-prompt`)
    assert.ok(desktop.text.endsWith('## 任务目标\nfocus after adding submit'))
    assert.match(desktop.text, /original long project background/)
    assert.match(desktop.text, /retained content/)
    assert.match(desktop.text, /## 原任务交接摘要/)
    if (provider === 'cursor') assert.match(resume.prompt, /已移除或当前不可用的旧上下文\nmaterial to remove/)
    assert.equal(resume.events.some(event => JSON.stringify(event.data).includes('旧会话回放标记')), false)

    const sibling = await waitForRun(api, (await start('form validation on new branch', { parentId: parent.id, mode: 'auto' })).id, 'succeeded')
    assert.equal(sibling.attempts[0][0].contextMode, 'handoff')
    const handoff = (await trace(sibling)).prompt
    for (const marker of ['表单保存完成', '沿用旧接口', 'src/form.ts', '表单用例通过', '资料索引']) assert.ok(handoff.includes(marker), marker)
    assert.match(handoff, /## 项目背景[\s\S]*## 原任务交接摘要[\s\S]*## 本次执行与验收[\s\S]*## 任务目标\nform validation on new branch$/)
    assert.ok(handoff.length < 5000)
    assert.equal((await api<{ content: string }>(`/runs/${sibling.id}/context/${encodeURIComponent(`resource:${stable.id}`)}`)).content, stable.value)
  }

  const codex = 'codex-default'
  const long = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: codex, goal: 'longer task', brief: 'A'.repeat(25_000) })
  await waitForRun(api, long.id, 'succeeded')
  const condensed = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: codex, goal: 'adjust form labels',
    continuation: { parentId: long.id, mode: 'auto' } })
  assert.equal((await waitForRun(api, condensed.id, 'succeeded')).attempts[0][0].contextMode, 'handoff')
})

test('automatic follow-ups fall back to the handoff summary when the original session is missing', async t => {
  const h = await harness()
  const app = await serve(h.dir, { FRONT_DAY_FIXTURE_RESTORE_FAIL: '1' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const engine = await api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: 'restore fallback project', directory: h.project })
  const start = (goal: string, parentId?: string) => api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal, continuation: parentId && { parentId, mode: 'auto' },
  })
  const parent = await start('original task CONTINUATION_SUMMARY')
  await waitForRun(api, parent.id, 'succeeded')
  const child = await start('continue editing form copy', parent.id)
  const completed = await waitForRun(api, child.id, 'succeeded')
  assert.equal(completed.attempts[0][0].contextMode, 'handoff')
  assert.match(completed.attempts[0][0].output ?? '', /已处理/)
  const conversation = await api<Conversation>(`/runs/${child.id}/conversation`)
  const root = conversation.branches.find(branch => branch.id === parent.id)!
  const next = conversation.branches.find(branch => branch.id === child.id)!
  assert.deepEqual(next.source, { branchId: root.id, turnId: root.turns.at(-1)?.id, kind: 'handoff' })

  const strict = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id,
    goal: 'resume original session only', continuation: { parentId: parent.id, mode: 'resume' } })
  const failed = await waitForRun(api, strict.id, 'failed')
  assert.match(failed.error ?? '', /Session not found/)
  assert.equal(failed.attempts[0][0].sessionId, undefined)
})

test('projects are required, and direct tasks can add type and details and explore missing material on their own', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const engine = await api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: 'empty background project', directory: h.project })
  const simple = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'understand page entry' })
  assert.equal(simple.resources.length, 0)
  await waitForRun(api, simple.id, 'succeeded')
  // Long Chinese descriptions exercise prompt budgeting and reference URLs.
  const projectDescription = `全局报名规则${'a'.repeat(1501)}只在项目说明全文末尾`
  await api(`/config/projects/${project.id}`, 'PUT', { ...project, description: projectDescription })
  const iteration = await api<Iteration>('/config/iterations', 'POST', { name: 'campaign page iteration', projectId: project.id, description: 'this round covers only the signup result page' })
  await api('/config/resources', 'POST', { projectId: project.id, iterationId: iteration.id, name: 'old design', category: '设计', kind: 'file', value: 'missing.md', prompt: '', fetch: false, accountId: '' })
  const resource = { projectId: project.id, category: '需求', kind: 'text', prompt: '', fetch: false, accountId: '' }
  await api('/config/resources', 'POST', { ...resource, iterationId: iteration.id, name: 'iteration signup rules', value: 'this round covers duplicate submissions' })
  const longText = `全局接口说明${'b'.repeat(2100)}只在项目要素全文末尾`
  const longResource = await api<Resource>('/config/resources', 'POST', { ...resource, name: 'project API element', category: '接口', value: longText })
  // The Chinese goal and constraint mention built-in Chinese category keys such as "需求" and "接口" to exercise subject matching.
  const payload = { requestId: randomUUID(), goal: '梳理活动页需求\noutput an acceptable checklist', taskType: 'requirements',
    details: { references: 'check error codes and prompt copy', constraints: '保持现有接口契约', output: 'list abnormal states' } }
  await assert.rejects(() => api('/runs', 'POST', payload), /400/)
  const run = await api<Run>('/runs', 'POST', { ...payload, projectId: project.id, iterationId: iteration.id, engineId: engine.id })
  assert.equal(run.title, '梳理活动页需求')
  assert.equal(run.templateName, '')
  assert.equal(run.stages[0].engine?.id, engine.id)
  assert.equal(run.stages[0].engine?.mode, 'ask')
  await waitForRun(api, run.id, 'succeeded')
  const stream = await app.managerFetch(`${app.baseUrl}/api/runs/${run.id}/events`)
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  let events = ''
  while (!events.includes('发送给 Agent 的任务上下文') || !events.includes('"status":"succeeded"')) {
    const next = await reader.read()
    if (next.done) break
    events += decoder.decode(next.value, { stream: true })
  }
  await reader.cancel()
  assert.doesNotMatch(events, /old design.*读取失败/)
  const guide = await api<{ items: { label: string; path: string }[] }>(`/runs/${run.id}/context?stage=0&view=guide`)
  const design = guide.items.find(item => item.label === 'old design')
  assert.ok(design)
  await assert.rejects(api(design.path.slice('/api'.length)))
  const prompt = events.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .find(event => event.kind === 'input')?.data.text as string
  assert.match(prompt, /从工作目录的说明、配置、实现和测试中补齐/)
  assert.match(prompt, /保持代码原样/)
  assert.ok(prompt.endsWith(`## 任务目标\n${payload.goal}`))
  assert.doesNotMatch(prompt, /^## 任务名称$/m)
  assert.equal(prompt.split('梳理活动页需求').length, 2)
  assert.doesNotMatch(prompt, /^### 完整任务目标$/m)
  let previousIndex = -1
  for (const marker of ['## 项目背景', '全局报名规则', '### 项目要素', 'project API element',
    '## 迭代背景', 'this round covers only the signup result page', '### 迭代要素', 'iteration signup rules',
    '## 本次任务资料', 'check error codes and prompt copy', '## 本次执行与验收', '保持现有接口契约', 'list abnormal states']) {
    const index = prompt.indexOf(marker)
    assert.ok(index > previousIndex, marker)
    previousIndex = index
  }
  assert.doesNotMatch(prompt, /只在项目(?:说明|要素)全文末尾/)
  const longResourceUrl = `/runs/${run.id}/context/${encodeURIComponent(`resource:${longResource.id}`)}?stage=0`
  const projectDescriptionUrl = `/runs/${run.id}/context/${encodeURIComponent('project:description')}?stage=0`
  assert.ok(prompt.includes(longResourceUrl))
  assert.ok(prompt.includes(projectDescriptionUrl))
  assert.equal((await api<{ content: string }>(longResourceUrl)).content, longText)
  assert.equal((await api<{ value: string }>(projectDescriptionUrl)).value, projectDescription)
})


test('bound materials read locally saved account credentials on demand and keep using them after restart', { timeout: 30_000 }, async t => {
  const h = await harness()
  const username = 'iteration account'
  // The password keeps non-ASCII, quote, and backslash characters to exercise credential encoding and redaction.
  const password = '本机保存密码"\\-sample'
  const basic = Buffer.from(`${username}:${password}`).toString('base64')
  let reads = 0
  const source = createServer((req, res) => {
    reads++
    res.setHeader('Content-Type', 'application/json')
    if (req.headers.authorization !== `Basic ${basic}`) { res.writeHead(401); res.end('{}'); return }
    res.end(JSON.stringify({ summary: 'authenticated iteration material', reflected: password, encoded: basic }))
  })
  source.listen(0, '127.0.0.1')
  await once(source, 'listening')
  const address = source.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); source.close(); await h.cleanup() })
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Project', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { name: 'Iteration', projectId: project.id, description: 'read API documentation' })
  const meta = { name: 'API account', origin, type: 'basic', credentialSource: 'saved', username, header: '' }
  await assert.rejects(() => app.api('/config/accounts', 'POST', meta), /请输入要保存的密码/)
  const account = await app.api<Account>('/config/accounts', 'POST', { ...meta, password })
  assert.equal(Object.hasOwn(account, 'password'), false)
  assert.equal(Object.hasOwn((await app.api<Catalog>('/catalog')).accounts[0], 'password'), false)
  await app.api(`/config/accounts/${account.id}`, 'PUT', { ...meta, name: 'update material account name' })
  await assert.rejects(() => app.api(`/config/accounts/${account.id}`, 'PUT', { ...meta, username: 'changed account' }), /请输入要保存的密码/)
  const resourceForm = { projectId: project.id, iterationId: iteration.id, kind: 'url', name: 'account-protected doc', category: '接口',
    value: `${origin}/spec`, prompt: '', fetch: false, accountId: account.id }
  const resource = await app.api<Resource>('/config/resources', 'POST', resourceForm)
  // The Chinese goal matches the built-in "接口" category key during prompt selection.
  const dispatch = (start = true) => app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, goal: '读取接口说明', start })
  const reference = await dispatch()
  await waitForRun(app.api, reference.id, 'succeeded')
  assert.equal(reads, 0)
  const target = join(h.dir, 'moved data')
  await mkdir(target)
  const current = await app.api<Preferences>('/preferences')
  const updated = await app.api<Preferences>('/preferences', 'PUT', { ...current, dataDirectory: target })
  assert.equal(updated.dataDirectory, target)
  assert.equal((await app.api<Run>(`/runs/${reference.id}`)).status, 'succeeded')
  await app.stop()
  const db = new DatabaseSync(join(h.dir, 'data', 'workbench.sqlite'), { readOnly: true })
  try {
    const sealed = db.prepare('SELECT sealed FROM account_secrets WHERE account_id = ?').get(account.id)?.sealed
    assert.equal(typeof sealed, 'string')
    assert.equal(Buffer.from(String(sealed), 'base64').includes(Buffer.from(password)), false)
  } finally { db.close() }
  app = await serve(h.dir)
  assert.equal((await app.api<Preferences>('/preferences')).dataDirectory, target)
  await app.api(`/config/resources/${resource.id}`, 'PUT', { ...resourceForm, fetch: true })
  const fetched = await dispatch(false)
  const preview = await app.api<AgentPromptPreview>(`/runs/${fetched.id}/prompt`)
  assert.ok(preview.text.includes(`/context/${encodeURIComponent(`resource:${resource.id}`)}?stage=0`))
  assert.doesNotMatch(preview.text, /authenticated iteration material/)
  assert.equal(reads, 0)
  await writeFile(join(h.project, 'hold-resource.flag'), '')
  await app.api(`/runs/${fetched.id}/start`, 'POST', {})
  await waitForRun(app.api, fetched.id, 'running', run => !!run.attempts[0].at(-1)?.promptContext)
  assert.equal(reads, 0)
  const doc = await app.api<{ content: string }>(`/runs/${fetched.id}/context/resource%3A${resource.id}?stage=0`)
  assert.match(doc.content, /authenticated iteration material/)
  assert.match(doc.content, /\[REDACTED\]/)
  await unlink(join(h.project, 'hold-resource.flag'))
  await waitForRun(app.api, fetched.id, 'succeeded')
  assert.equal(reads, 1)
  const stream = await app.managerFetch(`${app.baseUrl}/api/runs/${fetched.id}/events`)
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  let payload = ''
  while (!payload.includes('"status":"succeeded"')) {
    const next = await reader.read()
    if (next.done) break
    payload += decoder.decode(next.value, { stream: true })
  }
  await reader.cancel()
  const input = payload.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .find(event => event.kind === 'input')?.data.text as string
  assert.doesNotMatch(input, /authenticated iteration material/)
  assert.equal(input.includes(password) || input.includes(JSON.stringify(password).slice(1, -1)) || input.includes(basic), false)
  assert.equal(Object.hasOwn(fetched.accounts[0], 'password'), false)
})

test('local folder elements are handed to the Agent as project-relative paths', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const engine = await api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: 'folder project', directory: h.project })
  await mkdir(join(h.project, 'assets'))
  await writeFile(join(h.project, 'assets', 'button-guidelines.md'), 'button guidelines')
  const resource = await api<Resource>('/config/resources', 'POST', { projectId: project.id, name: 'assets folder', category: '设计', kind: 'file',
    value: join(h.project, 'assets'), prompt: 'reference assets folder', fetch: false, accountId: '' })
  assert.equal(resource.value, 'assets')
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'read assets folder' })
  await waitForRun(api, run.id, 'succeeded')
  const stream = await app.managerFetch(`${app.baseUrl}/api/runs/${run.id}/events`)
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  let payload = ''
  while (!payload.includes('"status":"succeeded"')) {
    const next = await reader.read()
    if (next.done) break
    payload += decoder.decode(next.value, { stream: true })
  }
  await reader.cancel()
  const input = payload.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .find(event => event.kind === 'input')?.data.text as string
  assert.match(input, /项目文件夹相对路径，请读取该目录中的文件/)
  assert.match(input, /assets/)
})

test('tasks can be saved without running and started after restart', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'saved task project', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'save for later execution', start: false })
  assert.equal(run.status, 'saved')
  assert.equal(run.attempts.flat().length, 0)
  assert.equal((await app.api<RunSummary[]>('/runs')).find(item => item.id === run.id)?.status, 'saved')
  const form = { requestId: run.id, projectId: project.id, engineId: engine.id, goal: 'goal edited after save', start: false, details: { output: 'validate empty data' } }
  const edited = await app.api<Run>(`/runs/${run.id}`, 'PUT', form)
  assert.equal(edited.goal, 'goal edited after save')
  assert.equal(edited.title, 'goal edited after save')
  assert.equal(edited.status, 'saved')
  assert.equal(edited.details?.output, 'validate empty data')
  assert.deepEqual(edited.attempts, run.attempts)
  await assert.rejects(() => app.api(`/runs/${run.id}/context`, 'PUT', { goal: 'this change should not be saved' }), /-> 404/)
  await assert.rejects(() => app.api(`/runs/${run.id}/optimize-context`, 'POST', { goal: 'context optimization entry removed' }), /-> 404/)
  const path = `/runs/${run.id}/prompt`
  const automatic = await app.api<AgentPromptPreview>(path)
  assert.equal(automatic.edited, false)
  assert.match(automatic.text, /validate empty data/)
  const text = 'custom Agent prompt\nvalidate empty data returns one by one'
  const customized = await app.api<Run>(path, 'PUT', { text, revision: edited.revision })
  await assert.rejects(() => app.api(path, 'PUT', { text: 'stale edit', revision: edited.revision }), /任务已变更/)
  const customPreview: AgentPromptPreview = {
    text,
    edited: true,
    context: { mode: 'custom', items: [{ id: 'project:name', label: '项目名称', link: true, status: 'omitted' }] },
  }
  assert.deepEqual(await app.api<AgentPromptPreview>(path), customPreview)
  assert.equal((await app.api<Run>(path, 'PUT', { text: null, revision: customized.revision })).stages[0].promptOverride, undefined)
  assert.deepEqual(await app.api<AgentPromptPreview>(path), automatic)
  await app.api(path, 'PUT', { text })
  await app.stop()
  app = await serve(h.dir)
  assert.equal((await app.api<Run>(`/runs/${run.id}`)).goal, 'goal edited after save')
  assert.deepEqual(await app.api<AgentPromptPreview>(path), customPreview)
  await app.api(`/runs/${run.id}/start`, 'POST', {})
  const done = await waitForRun(app.api, run.id, 'succeeded')
  assert.match(done.goal ?? '', /goal edited after save/)
  assert.equal(done.details?.output, 'validate empty data')
  assert.equal(typeof done.durationMs, 'number')
  assert.ok((done.durationMs ?? 0) >= 0)
  assert.equal(typeof (await app.api<RunSummary[]>('/runs')).find(item => item.id === run.id)?.durationMs, 'number')
  await assert.rejects(() => app.api(`/runs/${run.id}`, 'PUT', { ...form, goal: 'record modified after completion' }), /已保存且未开始/)
  await assert.rejects(() => app.api(path, 'PUT', { text: 'modify prompt after completion' }), /已保存且未开始/)
  await assert.rejects(() => app.api(`/runs/${run.id}/optimize-prompt`, 'POST', { text }), /已保存且未开始/)
  const stream = await app.managerFetch(`${app.baseUrl}/api/runs/${run.id}/events`, { signal: AbortSignal.timeout(5000) })
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  let received = ''
  try {
    while (!received.includes('"status":"succeeded"')) {
      const chunk = await reader.read()
      if (chunk.done) break
      received += decoder.decode(chunk.value, { stream: true })
    }
  } finally { await reader.cancel() }
  const input = received.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(event => event.kind === 'input')
  assert.equal(input?.data.text, text)
})

test('interrupted tasks can continue with follow-ups', async t => {  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'interrupted continuation project', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'HOLD_FOR_CANCEL' })
  await waitForRun(app.api, run.id, 'running')
  await app.stop()
  app = await serve(h.dir)
  assert.equal((await app.api<Run>(`/runs/${run.id}`)).status, 'interrupted')
  const next = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'continue changes from before the interruption',
    continuation: { parentId: run.id, mode: 'handoff' } })
  assert.equal(next.continuation?.parentId, run.id)
  await waitForRun(app.api, next.id, 'running')
  await app.api(`/runs/${next.id}/stop`, 'POST', {})
  await waitForRun(app.api, next.id, 'stopped')
})

test('handoff follow-ups can switch executors while preserving read-only run mode', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'switch executor project', directory: h.project })
  const cursor = await api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const codex = await api<Engine>('/config/engines/codex-default', 'PUT', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const parent = await waitForRun(api, (await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: 'first stage work' })).id, 'succeeded')
  const switched = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: codex.id, goal: 'continue with another executor',
    continuation: { parentId: parent.id, mode: 'handoff' } })
  const completed = await waitForRun(api, switched.id, 'succeeded')
  assert.equal(completed.stages[0].engine?.id, codex.id)
  assert.equal(completed.attempts[0][0].contextMode, 'handoff')
  assert.equal(completed.continuation?.parentId, parent.id)
  await assert.rejects(api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: codex.id, goal: 'direct resume',
    continuation: { parentId: parent.id, mode: 'resume' } }), /续接原会话需要沿用/)

  await api(`/config/engines/cursor-default`, 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'ask' })
  const askParent = await waitForRun(api, (await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: cursor.id, goal: 'read-only analysis' })).id, 'succeeded')
  assert.equal(askParent.stages[0].engine?.mode, 'ask')
  const preserved = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: codex.id, goal: 'switch executor keeping read-only',
    continuation: { parentId: askParent.id, mode: 'handoff' } })
  assert.equal((await waitForRun(api, preserved.id, 'succeeded')).stages[0].engine?.mode, 'ask')
  const writing = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: codex.id, goal: 'switch executor for writing',
    continuation: { parentId: askParent.id, mode: 'handoff', write: true } })
  const written = await waitForRun(api, writing.id, 'succeeded')
  assert.equal(written.stages[0].engine?.mode, 'agent')
  assert.equal(written.approvalMode, 'manual')
})

test('stopped tasks can continue with follow-ups and resume the original session', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'stop and resume project', directory: h.project })
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'HOLD_FOR_CANCEL' })
  await waitForRun(app.api, run.id, 'running', value => !!value.attempts[0]?.[0]?.sessionId)
  await app.api(`/runs/${run.id}/stop`, 'POST', {})
  const stopped = await waitForRun(app.api, run.id, 'stopped')
  const sessionId = stopped.attempts[0][0].sessionId
  assert.ok(sessionId)
  const next = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'continue task with another input',
    continuation: { parentId: run.id, mode: 'resume' } })
  assert.equal(next.continuation?.parentId, run.id)
  const resumed = await waitForRun(app.api, next.id, 'succeeded')
  assert.equal(resumed.attempts[0][0].sessionId, sessionId)
  assert.equal(resumed.attempts[0][0].contextMode, 'resume')
})

test('archiving a root task archives follow-ups with it, and restoring cascades the same way', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const engine = await app.api<Engine>('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'cascade archive project', directory: h.project })
  const first = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'first stage work' })
  await waitForRun(app.api, first.id, 'succeeded')
  const second = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'second stage work',
    continuation: { parentId: first.id, mode: 'handoff' } })
  await waitForRun(app.api, second.id, 'succeeded')
  const third = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: 'third stage work',
    continuation: { parentId: second.id, mode: 'handoff' } })
  await waitForRun(app.api, third.id, 'succeeded')

  await assert.rejects(app.api(`/runs/${second.id}/archive`, 'POST', {}), /整个会话/)
  await app.api(`/runs/${first.id}/archive`, 'POST', {})
  for (const id of [first.id, second.id, third.id]) assert.ok((await app.api<Run>(`/runs/${id}`)).archivedAt, id)
  await app.api(`/runs/${first.id}/unarchive`, 'POST', {})
  for (const id of [first.id, second.id, third.id]) assert.equal((await app.api<Run>(`/runs/${id}`)).archivedAt, undefined, id)
})
