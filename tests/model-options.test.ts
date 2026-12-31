import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Engine, Project, Run } from '../shared/contracts.ts'
import { sameSessionEngine } from '../shared/continuations.ts'
import type { ModelList } from '../shared/model-options.ts'
import type { EngineRpc } from '../server/rpc.ts'
import { apiModels } from '../server/executors/api/models.ts'
import { apiTransports } from '../server/executors/api/transports/index.ts'
import { acpModels, configureAcp } from '../server/executors/local/transports/acp.ts'
import { harness, serve, waitForRun } from './support.ts'

test('Fetch models page per vendor, filter non-generation models, and hide credentials and upstream errors', async () => {
  const key = 'secret-test-credential'
  const calls: string[] = []
  const list = await apiModels('gemini', key, async (url, init) => {
    calls.push(String(url))
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), key)
    assert.equal(init?.redirect, 'error')
    return Response.json({ models: [{ name: 'models/gemini-test', displayName: 'Test' },
      { name: 'models/other', supportedGenerationMethods: ['countTokens'] }, { name: key }],
      nextPageToken: calls.length === 1 ? 'a&b' : undefined })
  })
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[1]).searchParams.get('pageToken'), 'a&b')
  assert.ok(!calls.join('').includes(key))
  assert.deepEqual(list.models, [{ id: 'gemini-test', name: 'Test' }])
  await assert.rejects(apiModels('openai', key, async () => { throw Error(key) }), error => !String(error).includes(key))
})

test('Model strength is sent per protocol and unset keeps prior behavior', () => {
  function body(provider: keyof typeof apiTransports, model: string, effort?: string) {
    return apiTransports[provider].request({ config: { provider, model, effort }, apiKey: 'fake',
      input: 'hello', instructions: '', images: [], stream: false, maxOutputTokens: 100 }).body
  }
  assert.partialDeepStrictEqual(body('openai', 'gpt-5.4-mini', 'high'), { reasoning: { effort: 'high' } })
  assert.equal('reasoning' in body('openai', 'gpt-5.4-mini'), false)
  assert.partialDeepStrictEqual(body('anthropic', 'claude-opus-4-6', 'max'), { thinking: { type: 'adaptive' }, output_config: { effort: 'max' } })
  assert.partialDeepStrictEqual(body('gemini', 'gemini-3-flash', 'low'), { generationConfig: { maxOutputTokens: 100, thinkingConfig: { thinkingLevel: 'LOW' } } })
  assert.partialDeepStrictEqual(body('deepseek', 'deepseek-flash', 'high'), { thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  assert.partialDeepStrictEqual(body('deepseek', 'deepseek-flash'), { thinking: { type: 'disabled' } })
  assert.partialDeepStrictEqual(body('qwen', 'qwen-plus', 'enabled'), { enable_thinking: true })
})

test('ACP parses groups and legacy models and uses the latest strength options after switching', async () => {
  const model = { id: 'model', category: 'model', currentValue: 'old', options: [{ options: [{ value: 'new', name: 'New' }] }] }
  const session = { configOptions: [model] }
  assert.equal(acpModels(session).models[0].id, 'new')
  assert.equal(acpModels({ models: { availableModels: [{ modelId: 'legacy' }] } }).models[0].id, 'legacy')
  const calls: string[] = []
  const rpc = { call: async (_: string, params: {value: string}) => {
    calls.push(params.value)
    return { configOptions: [{ ...model, currentValue: 'new' },
      { id: 'level', category: 'thought_level', currentValue: 'low', options: [{ value: 'high' }] }] }
  } } as unknown as EngineRpc
  const engine = { mode: 'agent', provider: 'cursor', model: 'new', effort: 'high' } as Engine
  await configureAcp(rpc, engine, session, 'session')
  assert.deepEqual(calls, ['new', 'high'])
  assert.deepEqual(acpModels(session).models[0].efforts, ['high'])
  await assert.rejects(configureAcp(rpc, { ...engine, effort: 'unknown' }, session, 'session'))
})

test('Fetch models via a mock CLI, execute with the specified strength, and save and reset config independently', async t => {
  const h = await harness()
  const app = await serve(h.dir, { CODEX_HOME: h.dir, FRONT_DAY_FIXTURE_EFFORT: 'high' }, new URL('./fixtures/model-options-fetch.ts', import.meta.url))
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const config = { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: 'fixture-model', mode: 'agent', effort: 'high' }
  const path = '/config/engines/codex-default'
  const engine = await api<Engine>(path, 'PUT', config)
  assert.equal(sameSessionEngine(engine, { ...engine, effort: undefined }), false)
  assert.equal(sameSessionEngine(engine, { ...engine, effort: 'low' }), true)
  const request = { ...engine, engineId: engine.id }
  await assert.rejects(api('/model-options/local', 'POST', { ...request, executable: 'unsaved-cli' }))
  const list = await api<ModelList>('/model-options/local', 'POST', request)
  assert.deepEqual(list.models[0], { id: 'fixture-model', name: 'Fixture', efforts: ['low', 'high'], defaultEffort: 'low' })
  const cursor = await api<Engine>('/config/engines/cursor-default', 'PUT', { ...config, provider: 'cursor', name: 'Cursor',
    model: 'fixture-model', executable: h.wrappers.cursor, effort: undefined })
  const options = await api<ModelList>('/model-options/local', 'POST', { ...cursor, engineId: cursor.id })
  assert.equal(options.current, 'fixture-model')
  assert.ok(options.models.some(item => item.name === 'Auto'))
  const project = await api<Project>('/config/projects', 'POST', { name: '测试', directory: h.project })
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: '完成原任务' })
  const finished = await waitForRun(api, run.id, 'succeeded')
  assert.deepEqual(finished.attempts[0][0].modelSettings, { model: 'fixture-model', sessionModel: 'fixture-model', effort: 'high' })
  const reset = await api<Engine>(path, 'PUT', { ...config, model: '', effort: undefined })
  assert.equal(reset.effort, undefined)
  assert.equal(reset.model, '')
  const profile = { model: 'gpt-5.4-mini', effort: 'high', apiKey: 'secret-test' }
  const saved = await api('/model-apis/openai', 'PUT', profile)
  assert.partialDeepStrictEqual(saved, { effort: 'high', hasApiKey: true })
  const lookup = (apiKey?: string) => api<ModelList>('/model-options/api', 'POST', { profileId: 'api:openai', provider: 'openai', apiKey })
  assert.equal((await lookup('secret-draft')).models[0].id, 'draft')
  assert.equal((await lookup()).models[0].id, 'saved')
  const mismatch = await app.managerFetch(app.baseUrl + '/api/model-options/api', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId: 'api:openai', provider: 'gemini' }) })
  assert.equal(mismatch.status, 400)
  await mismatch.body?.cancel()
  await assert.rejects(api('/model-apis/openai', 'PUT', { model: 'custom', effort: 'high' }))
  await api('/model-apis/openai', 'PUT', { model: profile.model })
  const [updated] = await api<Record<string, unknown>[]>('/model-apis')
  assert.equal(updated.effort, undefined)
  assert.equal(updated.hasApiKey, true)
})
