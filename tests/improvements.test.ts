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

const mock = new URL('./fixtures/model-fetch.ts', import.meta.url)
const apiId = 'api:deepseek'
const profile = { provider: 'deepseek', model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' }
const context = { kind: 'text', category: '需求', prompt: '', fetch: false, accountId: '' }

test('多种流式协议保留正文增量，并只汇总厂商上报的用量', async () => {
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

test('同厂商独立保存 Key 和用途，手动检查区分认证、模型、配额与网络', async t => {
  const h = await harness()
  const app = await serve(h.dir, {}, mock)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const create = (options: object) => app.api<ModelApiProfile>('/model-apis', 'POST', { ...profile, ...options })
  const main = await create({ name: '开发专用', purpose: 'execution' })
  const alternate = await create({ name: '文案专用', purpose: 'optimization', model: 'fixture-custom-model', apiKey: 'fixture-custom-key' })
  assert.equal(main.id, apiId)
  assert.notEqual(main.id, alternate.id)
  assert.deepEqual((await app.api<ModelApiProfile[]>('/model-apis')).map(item => item.name), ['开发专用', '文案专用'])
  const check = (id: string) => app.api<ModelApiHealth>(`/model-apis/${encodeURIComponent(id)}/health`, 'POST', {})
  assert.equal((await check(main.id)).status, 'ready')
  assert.equal((await check(alternate.id)).status, 'ready')
  for (const [key, result] of [['fixture-quota', 'quota'], ['fixture-permission', 'model'], ['fixture-network', 'network'], ['invalid', 'key']]) {
    const invalid = await create({ name: key, apiKey: key })
    assert.equal((await check(invalid.id)).status, result)
  }
  await assert.rejects(() => app.api('/prompt-optimizer', 'PUT', { enabled: true, executorId: main.id }), /请选择已配置/)
  await app.api('/prompt-optimizer', 'PUT', { enabled: true, executorId: alternate.id })
  await app.api(`/model-apis/${encodeURIComponent(alternate.id)}`, 'PUT', { name: '调整用途后仍保留密钥', model: alternate.model })
  assert.deepEqual(await app.api('/prompt-optimizer', 'POST', { goal: '优化文本' }), { goal: 'API 优化建议' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '项目', directory: h.project })
  const dispatch = () => app.api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: '仅执行', engineId: alternate.id })
  await assert.rejects(dispatch, /仅用于提示词优化/)
  assert.equal((await app.api<{ enabled: boolean }>('/prompt-optimizer')).enabled, true)
  await app.api(`/model-apis/${encodeURIComponent(alternate.id)}`, 'DELETE')
  const afterDelete = await app.api<{ enabled: boolean; executorId: string }>('/prompt-optimizer')
  assert.equal(afterDelete.enabled, false)
  assert.equal(afterDelete.executorId, '')
  assert.equal((await app.api<ModelApiProfile[]>('/model-apis')).some(item => item.id === alternate.id), false)
  await assert.rejects(app.api(`/model-apis/${encodeURIComponent(alternate.id)}`, 'DELETE'), /404/)
})

test('HTTP 接口拒绝厂商 API 创建任务，并保留已有的资料范围预览', async t => {
  const h = await harness()
  const app = await serve(h.dir, {}, mock)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await app.api('/model-apis', 'POST', profile)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '资料范围', directory: h.project, description: '初始描述' })
  await writeFile(join(h.project, 'private.md'), 'FOREIGN_PRIVATE_TEXT')
  await app.api('/config/resources', 'POST', { ...context, kind: 'file', name: '敏感文件', value: 'private.md', projectId: project.id })
  const response = await app.managerFetch(`${app.baseUrl}/api/runs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: randomUUID(), goal: 'FIXTURE_SCOPE', engineId: apiId, projectId: project.id, start: false }),
  })
  assert.equal(response.status, 400)
  assert.match(await response.text(), /仅用于提示词优化/)
  const preferences = await app.api<{ defaultEngineId: string }>('/preferences')
  await assert.rejects(() => app.api('/preferences', 'PUT', { ...preferences, defaultEngineId: apiId }), /执行器/)
})

test('按尝试记录普通 CLI 阶段与失败测试的文件变更，忽略已有改动', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await writeFile(join(h.project, 'modified.ts'), 'export const value = 1\n')
  await writeFile(join(h.project, 'removed.ts'), '旧文件')
  await writeFile(join(h.project, 'existing.ts'), '阶段开始前已有内容')
  await app.api('/config/engines/cursor-default', 'PUT', { provider: 'cursor', name: '测试 Cursor', executable: h.wrappers.cursor,
    model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '文件记录', directory: h.project })
  const task = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default',
    goal: 'FIXTURE_FILE_CHANGES' })
  const completed = await waitForRun(app.api, task.id, 'succeeded')
  assert.equal(completed.attempts[0][0].acceptance?.status, 'unchecked')
  assert.deepEqual(completed.attempts[0][0].fileChanges, { coverage: 'workspace', total: 3, files: [
    { path: 'added.ts', kind: 'added' }, { path: 'modified.ts', kind: 'modified' }, { path: 'removed.ts', kind: 'deleted' },
  ] })
  const template = await app.api<{ id: string }>('/config/templates', 'POST', { name: '测试文件记录', description: '',
    stages: [stage('失败测试', { kind: 'test', testCommand: {
      program: process.execPath, args: ['-e', "require('node:fs').writeFileSync('test-output.txt', 'report'); process.exit(7)"],
    } })] })
  const tested = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, templateId: template.id,
    goal: '核对测试文件' })
  const failed = await waitForRun(app.api, tested.id, 'failed')
  assert.deepEqual(failed.attempts[0][0].fileChanges, { coverage: 'workspace', total: 1, files: [{ path: 'test-output.txt', kind: 'added' }] })
  await app.api(`/runs/${tested.id}/retry`, 'POST', {})
  const retried = await waitForRun(app.api, tested.id, 'failed', run => run.attempts[0].length === 2)
  assert.equal(retried.attempts[0][0].fileChanges?.total, 1)
  assert.deepEqual(retried.attempts[0][1].fileChanges, { coverage: 'workspace', total: 0, files: [] })
})

test('历史按续改链和游标分页，归档、项目、迭代和搜索过滤保留来源', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await app.api('/config/engines/codex-default', 'PUT', { name: '测试 Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '分页主项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { name: '当期迭代', projectId: project.id })
  const dispatch = (title: string, options: object = {}) => app.api<Run>('/runs', 'POST',
    { requestId: randomUUID(), title, projectId: project.id, engineId: 'codex-default', ...options })
  const source = await dispatch('源任务', { iterationId: iteration.id })
  await waitForRun(app.api, source.id, 'succeeded')
  const child = await dispatch('续改甲', { iterationId: iteration.id, continuation: { parentId: source.id, mode: 'handoff' } })
  await waitForRun(app.api, child.id, 'succeeded')
  const other = await dispatch('独立任务', { start: false })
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
  const filtered = await app.api<RunPage>(`${base}&iterationId=${iteration.id}&query=${encodeURIComponent('续改甲')}`)
  assert.equal(filtered.records.length, 0)
  const archivedGroup = (await app.api<RunPage>(`${base}&archived=1`)).records.find(record => record.source.id === source.id)
  assert.ok(archivedGroup)
  assert.deepEqual(new Set(archivedGroup.runs.map(run => run.id)), new Set([source.id, child.id]))
  await app.stop()
  app = await serve(h.dir)
  assert.equal((await app.api<RunGroup>(`/runs/${child.id}/related`)).runs.length, 2)
  assert.equal((await app.api<RunPage>(`${base}&iterationId=unassigned`)).records[0].source.id, other.id)
})
