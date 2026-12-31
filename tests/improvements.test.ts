import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Iteration, Project, Run, RunGroup, RunPage } from '../shared/contracts.ts'
import type { ModelApiHealth, ModelApiProfile } from '../shared/prompt-optimizer.ts'
import { readModelStream } from '../server/executors/api/stream.ts'
import { apiTransports } from '../server/executors/api/transports/index.ts'
import { harness, serve, stage, waitForRun } from './support.ts'

// Chinese streaming deltas verify multi-byte UTF-8 handling across chunk
// boundaries. Localized product values and errors plus the mock response keep
// their original Chinese values.

const mock = new URL('./fixtures/model-fetch.ts', import.meta.url)
const apiId = 'api:deepseek'
const profile = { provider: 'deepseek', model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' }
const context = { kind: 'text', category: '需求', prompt: '', fetch: false, accountId: '' }

test('Multiple streaming protocols preserve text deltas and aggregate only provider-reported usage', async () => {
  const cases = {
    openai: [{ type: 'response.output_text.delta', delta: '答' }, { type: 'response.output_text.delta', delta: '复' },
      { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } } }],
    anthropic: [{ type: 'message_start', message: { usage: { input_tokens: 3 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '不展示的推理' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '答' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '复' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }, { type: 'message_stop' }],
    gemini: [{ candidates: [{ content: { parts: [{ text: '答' }] } }] },
      { candidates: [{ content: { parts: [{ text: '复' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 } }],
  } as const
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
    const data = new TextEncoder().encode(cases[provider].map(item => `data: ${JSON.stringify(item)}\r\n\r\n`).join(''))
    const chunks: string[] = []
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      for (let index = 0; index < data.length; index += 7) controller.enqueue(data.subarray(index, index + 7))
      controller.close()
    } })
    assert.deepEqual(await readModelStream(apiTransports[provider], body, text => chunks.push(text)),
      { text: '答复', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } })
    assert.deepEqual(chunks, ['答', '复'])
  }
})

test('The same provider stores keys and purposes independently; manual checks distinguish authentication, model, quota, and network failures', async t => {
  const h = await harness()
  const app = await serve(h.dir, {}, mock)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const create = (options: object) => app.api<ModelApiProfile>('/model-apis', 'POST', { ...profile, ...options })
  const main = await create({ name: 'Development only', purpose: 'execution' })
  const alternate = await create({ name: 'Copywriting only', purpose: 'optimization', model: 'fixture-custom-model', apiKey: 'fixture-custom-key' })
  assert.equal(main.id, apiId)
  assert.notEqual(main.id, alternate.id)
  assert.deepEqual((await app.api<ModelApiProfile[]>('/model-apis')).map(item => item.name), ['Development only', 'Copywriting only'])
  const check = (id: string) => app.api<ModelApiHealth>(`/model-apis/${encodeURIComponent(id)}/health`, 'POST', {})
  assert.equal((await check(main.id)).status, 'ready')
  assert.equal((await check(alternate.id)).status, 'ready')
  for (const [key, result] of [['fixture-quota', 'quota'], ['fixture-permission', 'model'], ['fixture-network', 'network'], ['invalid', 'key']]) {
    const invalid = await create({ name: key, apiKey: key })
    assert.equal((await check(invalid.id)).status, result)
  }
  await assert.rejects(() => app.api('/prompt-optimizer', 'PUT', { enabled: true, executorId: main.id }), /请选择已配置/)
  await app.api('/prompt-optimizer', 'PUT', { enabled: true, executorId: alternate.id })
  await app.api(`/model-apis/${encodeURIComponent(alternate.id)}`, 'PUT', { name: 'Keep key after purpose change', model: alternate.model })
  assert.deepEqual(await app.api('/prompt-optimizer', 'POST', { goal: 'Polish the text' }), { goal: 'API 优化建议' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Project', directory: h.project })
  const dispatch = () => app.api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'Execute only', engineId: alternate.id })
  await assert.rejects(dispatch, /仅用于提示词优化/)
  assert.equal((await app.api<{ enabled: boolean }>('/prompt-optimizer')).enabled, true)
  await app.api(`/model-apis/${encodeURIComponent(alternate.id)}`, 'DELETE')
  const afterDelete = await app.api<{ enabled: boolean; executorId: string }>('/prompt-optimizer')
  assert.equal(afterDelete.enabled, false)
  assert.equal(afterDelete.executorId, '')
  assert.equal((await app.api<ModelApiProfile[]>('/model-apis')).some(item => item.id === alternate.id), false)
  await assert.rejects(app.api(`/model-apis/${encodeURIComponent(alternate.id)}`, 'DELETE'), /404/)
})

test('HTTP API rejects task creation with provider APIs while preserving the existing resource-scope preview', async t => {
  const h = await harness()
  const app = await serve(h.dir, {}, mock)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await app.api('/model-apis', 'POST', profile)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Resource scope', directory: h.project, description: 'Initial description' })
  await writeFile(join(h.project, 'private.md'), 'FOREIGN_PRIVATE_TEXT')
  await app.api('/config/resources', 'POST', { ...context, kind: 'file', name: 'Sensitive file', value: 'private.md', projectId: project.id })
  const response = await app.managerFetch(`${app.baseUrl}/api/runs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: randomUUID(), goal: 'FIXTURE_SCOPE', engineId: apiId, projectId: project.id, start: false }),
  })
  assert.equal(response.status, 400)
  assert.match(await response.text(), /仅用于提示词优化/)
  const preferences = await app.api<{ defaultEngineId: string }>('/preferences')
  await assert.rejects(() => app.api('/preferences', 'PUT', { ...preferences, defaultEngineId: apiId }), /执行器/)
})

test('Per-attempt file changes are recorded for ordinary CLI stages and failed tests, ignoring pre-existing edits', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await writeFile(join(h.project, 'modified.ts'), 'export const value = 1\n')
  await writeFile(join(h.project, 'removed.ts'), 'Old file')
  await writeFile(join(h.project, 'existing.ts'), 'Content present before stage start')
  await app.api('/config/engines/cursor-default', 'PUT', { provider: 'cursor', name: 'Test Cursor', executable: h.wrappers.cursor,
    model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'File changes', directory: h.project })
  const task = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: 'FIXTURE_FILE_CHANGES' })
  const completed = await waitForRun(app.api, task.id, 'succeeded')
  assert.equal(completed.attempts[0][0].acceptance?.status, 'unchecked')
  assert.deepEqual(completed.attempts[0][0].fileChanges, { coverage: 'workspace', total: 3, files: [
    { path: 'added.ts', kind: 'added' }, { path: 'modified.ts', kind: 'modified' }, { path: 'removed.ts', kind: 'deleted' },
  ] })
  const template = await app.api<{ id: string }>('/config/templates', 'POST', { name: 'Test file changes', description: '',
    stages: [stage('Failing test', { kind: 'test', testCommand: {
      program: process.execPath, args: ['-e', "require('node:fs').writeFileSync('test-output.txt', 'report'); process.exit(7)"],
    } })] })
  const tested = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, templateId: template.id,
    goal: 'Verify test files' })
  const failed = await waitForRun(app.api, tested.id, 'failed')
  assert.deepEqual(failed.attempts[0][0].fileChanges, { coverage: 'workspace', total: 1, files: [{ path: 'test-output.txt', kind: 'added' }] })
  await app.api(`/runs/${tested.id}/retry`, 'POST', {})
  const retried = await waitForRun(app.api, tested.id, 'failed', run => run.attempts[0].length === 2)
  assert.equal(retried.attempts[0][0].fileChanges?.total, 1)
  assert.deepEqual(retried.attempts[0][1].fileChanges, { coverage: 'workspace', total: 0, files: [] })
})

test('History groups by follow-up chains with cursor pagination; archive, project, iteration, and search filters preserve sources', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await app.api('/config/engines/codex-default', 'PUT', { name: 'Test Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Pagination main project', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { name: 'Current iteration', projectId: project.id })
  const dispatch = (title: string, options: object = {}) => app.api<Run>('/runs', 'POST',
    { requestId: randomUUID(), title, projectId: project.id, engineId: 'codex-default', ...options })
  const source = await dispatch('Source task', { iterationId: iteration.id })
  await waitForRun(app.api, source.id, 'succeeded')
  const child = await dispatch('Follow-up A', { iterationId: iteration.id, continuation: { parentId: source.id, mode: 'handoff' } })
  await waitForRun(app.api, child.id, 'succeeded')
  const other = await dispatch('Standalone task', { start: false })
  const base = `/runs/page?projectId=${project.id}&limit=1`
  const first = await app.api<RunPage>(base)
  assert.equal(first.records.length, 1)
  assert.equal(first.records[0].source.id, other.id)
  assert.ok(first.next)
  const second = await app.api<RunPage>(`${base}&cursor=${encodeURIComponent(first.next!)}`)
  assert.equal(second.records.length, 1)
  assert.deepEqual(new Set([first.records[0].source.id, second.records[0].source.id]), new Set([source.id, other.id]))
  assert.equal(second.next, undefined)
  await app.api(`/runs/${source.id}/archive`, 'POST', {})
  const filtered = await app.api<RunPage>(`${base}&iterationId=${iteration.id}&query=${encodeURIComponent('Follow-up A')}`)
  assert.equal(filtered.records.length, 0)
  const archivedGroup = (await app.api<RunPage>(`${base}&archived=1`)).records.find(record => record.source.id === source.id)
  assert.ok(archivedGroup)
  assert.deepEqual(new Set(archivedGroup.runs.map(run => run.id)), new Set([source.id, child.id]))
  await app.stop()
  app = await serve(h.dir)
  assert.equal((await app.api<RunGroup>(`/runs/${child.id}/related`)).runs.length, 2)
  assert.equal((await app.api<RunPage>(`${base}&iterationId=unassigned`)).records[0].source.id, other.id)
})
