import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Catalog, Project, Run, Template } from '../shared/contracts.ts'
import type { Preferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { AccountSecrets } from '../server/secrets.ts'
import { generateModelText, optimizeAgentPrompt, optimizePrompt } from '../server/executors/api/model.ts'
import { defaultPromptOptimizer, modelApiId, modelApiName, optimizerProviderOptions, promptOptimizerProviders } from '../shared/prompt-optimizer.ts'
import type { ModelApiProfile } from '../shared/prompt-optimizer.ts'
import { harness, serve, stage, waitForRun } from './support.ts'

// Product error messages and fixture model/agent responses stay Chinese to cover localized behavior.
test('legacy prompt optimizer configuration migrates to provider APIs, with keys and optimizer selection stored independently', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const config = { provider: 'deepseek', model: 'deepseek-v4-pro' } as const
  const openai = { provider: 'openai', model: 'gpt-5.4-nano' } as const
  const select = { enabled: true, executorId: modelApiId(config.provider) }
  const selectOpenAI = { enabled: true, executorId: modelApiId(openai.provider) }
  const key = 'fixture-deepseek-key'
  assert.deepEqual(await app.api('/prompt-optimizer'), defaultPromptOptimizer)
  await assert.rejects(() => app.api('/prompt-optimizer', 'PUT', select), /请选择已配置/)
  await app.stop()
  const database = join(h.dir, 'data', 'workbench.sqlite')
  const legacy = new DatabaseSync(database)
  try {
    const sealed = new AccountSecrets(`${database}.key`).seal(key, 'prompt-optimizer', true)
    legacy.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('prompt-optimizer', JSON.stringify({ ...config, enabled: true, sealed }))
  } finally { legacy.close() }

  app = await serve(h.dir)
  const deepseek = { ...config, id: select.executorId, name: modelApiName(config), hasApiKey: true }
  const options = { ...select, executorName: deepseek.name }
  assert.deepEqual(await app.api('/prompt-optimizer'), options)
  assert.deepEqual(await app.api('/model-apis'), [deepseek])
  await assert.rejects(() => app.api('/prompt-optimizer', 'PUT', selectOpenAI), /请选择已配置/)
  const openAIKey = 'fixture-openai-key'
  const openAIProfile = { ...openai, id: selectOpenAI.executorId, name: modelApiName(openai), hasApiKey: true }
  assert.deepEqual(await app.api('/model-apis/openai', 'PUT', { model: openai.model, apiKey: openAIKey }), openAIProfile)
  assert.deepEqual(await app.api('/prompt-optimizer'), options)
  assert.deepEqual(await app.api('/prompt-optimizer', 'PUT', selectOpenAI), { ...selectOpenAI, executorName: openAIProfile.name })
  await assert.rejects(() => app.api('/prompt-optimizer', 'POST', { goal: 'Optimize the original input', executorId: select.executorId }), /执行器已变更/)
  await app.stop()
  const store = new Store(database)
  try {
    assert.equal(store.modelApiKey('openai'), openAIKey)
    assert.equal(store.modelApiKey('deepseek'), key)
  } finally { store.close() }

  app = await serve(h.dir)
  assert.deepEqual(await app.api('/model-apis'), [deepseek, openAIProfile])
  assert.deepEqual(await app.api('/prompt-optimizer', 'PUT', select), options)
  assert.deepEqual(await app.api('/model-apis/deepseek', 'PUT', { model: config.model, apiKey: null }), { ...deepseek, hasApiKey: false })
  assert.deepEqual(await app.api('/prompt-optimizer'), { ...select, enabled: false })
})

test('provider adapters use their API, model, and key, and optimization sends only the goal and task type', async t => {
  const urls = {
    deepseek: 'https://api.deepseek.com/chat/completions',
    openai: 'https://api.openai.com/v1/responses',
    anthropic: 'https://api.anthropic.com/v1/messages',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
    xai: 'https://api.x.ai/v1/responses',
    mistral: 'https://api.mistral.ai/v1/chat/completions',
    qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    doubao: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    kimi: 'https://api.moonshot.cn/v1/chat/completions',
    glm: 'https://api.z.ai/api/paas/v4/chat/completions',
    minimax: 'https://api.minimax.cn/v1/chat/completions',
  }
  const content = 'Check input and error states and record the results'
  const responsesResult = { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: content }] }] }
  const payloads = {
    openai: responsesResult,
    xai: responsesResult,
    anthropic: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'reasoning' }, { type: 'text', text: content }] },
    gemini: { candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'reasoning' }, { text: content }] } }] },
    mistral: { choices: [{ finish_reason: 'stop', message: { content: [{ type: 'text', text: content }] } }] },
  }
  for (const provider of promptOptimizerProviders) await t.test(provider, async () => {
    const key = `fixture-${provider}-key`
    const config = { provider, model: optimizerProviderOptions[provider].models[0], enabled: true }
    const result = await optimizePrompt((input, instructions) => generateModelText(config, key, input, instructions, { send: async (url, init) => {
      assert.equal(String(url), urls[provider])
      assert.equal(init?.redirect, 'error')
      const headers = new Headers(init?.headers)
      const authHeader = provider === 'anthropic' ? 'x-api-key' : provider === 'gemini' ? 'x-goog-api-key' : 'Authorization'
      assert.equal(headers.get(authHeader), authHeader === 'Authorization' ? `Bearer ${key}` : key)
      const body = JSON.parse(String(init?.body))
      if (provider !== 'gemini') assert.equal(body.model, config.model)
      if (provider === 'openai' || provider === 'xai') assert.equal(body.store, false)
      if (provider === 'anthropic') assert.ok(headers.has('anthropic-version'))
      const goal = Array.isArray(body.input) ? body.input.at(-1).content : body.input
      // Product task type labels stay Chinese; verification maps to its localized label.
      assert.deepEqual(JSON.parse(goal ?? body.contents?.[0].parts[0].text ?? body.messages.at(-1).content),
        { goal: 'Check form input validation', taskType: '测试验收' })
      assert.equal(String(init?.body).includes(key), false)
      const result = provider === 'openai' || provider === 'xai' || provider === 'anthropic' || provider === 'gemini' || provider === 'mistral'
        ? payloads[provider] : { choices: [{ finish_reason: 'stop', message: { content } }] }
      return Response.json(result)
    } }), { goal: 'Check form input validation', taskType: 'verification' })
    assert.equal(result.goal, content)
  })
})

test('task images are sent using each selected model API image format', async () => {
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' } as const
  const url = `data:${image.mimeType};base64,${image.data}`
  for (const provider of ['openai', 'xai', 'anthropic', 'gemini', 'qwen'] as const) {
    await generateModelText({ provider, model: 'fixture' }, 'fixture-key', 'Describe the image', 'Task instructions', {
      images: [image], probe: true, send: async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        if (provider === 'gemini') assert.deepEqual(body.contents[0].parts, [{ text: 'Describe the image' }, { inlineData: image }])
        else if (provider === 'anthropic') assert.deepEqual(body.messages[0].content, [
          { type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } }, { type: 'text', text: 'Describe the image' }])
        else if (provider === 'qwen') assert.deepEqual(body.messages.at(-1).content, [
          { type: 'text', text: 'Describe the image' }, { type: 'image_url', image_url: { url } }])
        else assert.deepEqual(body.input.at(-1).content, [
          { type: 'input_text', text: 'Describe the image' }, { type: 'input_image', image_url: url }])
        return Response.json({ content: [] })
      },
    })
  }
})

test('optimizing an agent prompt submits only the current body and returns the suggested body', async () => {
  const text = 'Check the registration form. Keep the API unchanged.'
  const suggestion = 'Verify the registration form item by item and keep the existing API.'
  const config = { provider: 'deepseek', model: 'deepseek-flash' } as const
  const result = await optimizeAgentPrompt((input, instructions) => generateModelText(config, 'fixture-deepseek-key', input, instructions, { send: async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(JSON.parse(body.messages.at(-1).content), { text })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: suggestion } }] })
  } }), text)
  assert.deepEqual(result, { text: suggestion })
})

test('local engines and provider APIs can both optimize prompts, but provider APIs cannot execute tasks', { timeout: 35_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir, { CODEX_HOME: h.dir }, new URL('./fixtures/model-fetch.ts', import.meta.url))
  t.after(async () => { await app.stop(); await h.cleanup() })
  const config = { model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' }
  const api = await app.api<ModelApiProfile>('/model-apis/deepseek', 'PUT', config)
  const cursor = await app.api('/config/engines/cursor-default', 'PUT',
    { provider: 'cursor', name: 'Test Cursor', executable: h.wrappers.cursor, mode: 'agent', model: '' })
  assert.ok(cursor)
  const select = (executorId: string, enabled = true) => app.api('/prompt-optimizer', 'PUT', { executorId, enabled })
  const optimize = (executorId: string) => app.api('/prompt-optimizer', 'POST', { goal: 'Organize acceptance criteria', executorId })
  await select('cursor-default')
  // Fixture agent and model responses and product error messages are Chinese.
  assert.deepEqual(await optimize('cursor-default'), { goal: 'Cursor 结果 · 已处理' })
  await select(api.id)
  assert.deepEqual(await optimize(api.id), { goal: 'API 优化建议' })
  await select(api.id, false)
  await assert.rejects(() => optimize(api.id), /启用提示词优化/)
  await select(api.id)

  const prefs = await app.api<Preferences>('/preferences')
  await assert.rejects(() => app.api('/preferences', 'PUT', { ...prefs, defaultEngineId: api.id }), /执行器/)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'API example', directory: h.project })
  await assert.rejects(() => app.api('/runs', 'POST', {
    requestId: randomUUID(), title: 'API task', goal: 'Check the resource', projectId: project.id, engineId: api.id,
  }), /仅用于提示词优化/)
  assert.ok(!JSON.stringify(await app.api<Catalog>('/catalog')).includes(config.apiKey))
})
