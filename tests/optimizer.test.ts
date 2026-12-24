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

test('旧提示词优化配置迁移到厂商 API，密钥和优化选择独立保存', async t => {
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
  await assert.rejects(() => app.api('/prompt-optimizer', 'POST', { goal: '优化原始输入', executorId: select.executorId }), /执行器已变更/)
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

test('各厂商适配使用对应 API、模型和密钥，优化只发送目标和类型', async t => {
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
  const content = '核对输入和异常状态并记录结果'
  const responsesResult = { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: content }] }] }
  const payloads = {
    openai: responsesResult,
    xai: responsesResult,
    anthropic: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '推理过程' }, { type: 'text', text: content }] },
    gemini: { candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: '推理过程' }, { text: content }] } }] },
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
      assert.deepEqual(JSON.parse(goal ?? body.contents?.[0].parts[0].text ?? body.messages.at(-1).content),
        { goal: '检查表单输入校验', taskType: '测试验收' })
      assert.equal(String(init?.body).includes(key), false)
      const result = provider === 'openai' || provider === 'xai' || provider === 'anthropic' || provider === 'gemini' || provider === 'mistral'
        ? payloads[provider] : { choices: [{ finish_reason: 'stop', message: { content } }] }
      return Response.json(result)
    } }), { goal: '检查表单输入校验', taskType: 'verification' })
    assert.equal(result.goal, content)
  })
})

test('任务图片按所选模型 API 的图片格式发送', async () => {
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' } as const
  const url = `data:${image.mimeType};base64,${image.data}`
  for (const provider of ['openai', 'xai', 'anthropic', 'gemini', 'qwen'] as const) {
    await generateModelText({ provider, model: 'fixture' }, 'fixture-key', '看图', '任务说明', {
      images: [image], probe: true, send: async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        if (provider === 'gemini') assert.deepEqual(body.contents[0].parts, [{ text: '看图' }, { inlineData: image }])
        else if (provider === 'anthropic') assert.deepEqual(body.messages[0].content, [
          { type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } }, { type: 'text', text: '看图' }])
        else if (provider === 'qwen') assert.deepEqual(body.messages.at(-1).content, [
          { type: 'text', text: '看图' }, { type: 'image_url', image_url: { url } }])
        else assert.deepEqual(body.input.at(-1).content, [
          { type: 'input_text', text: '看图' }, { type: 'input_image', image_url: url }])
        return Response.json({ content: [] })
      },
    })
  }
})

test('优化 Agent 提示词只提交当前正文，并返回建议正文', async () => {
  const text = '核对报名表单。保持接口不变。'
  const suggestion = '逐项验证报名表单，保留现有接口。'
  const config = { provider: 'deepseek', model: 'deepseek-flash' } as const
  const result = await optimizeAgentPrompt((input, instructions) => generateModelText(config, 'fixture-deepseek-key', input, instructions, { send: async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(JSON.parse(body.messages.at(-1).content), { text })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: suggestion } }] })
  } }), text)
  assert.deepEqual(result, { text: suggestion })
})

test('本地引擎与 API 都能优化提示词，但厂商 API 不能执行任务', { timeout: 35_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir, { CODEX_HOME: h.dir }, new URL('./fixtures/model-fetch.ts', import.meta.url))
  t.after(async () => { await app.stop(); await h.cleanup() })
  const config = { model: 'deepseek-flash', apiKey: 'fixture-deepseek-key' }
  const api = await app.api<ModelApiProfile>('/model-apis/deepseek', 'PUT', config)
  const cursor = await app.api('/config/engines/cursor-default', 'PUT',
    { provider: 'cursor', name: '测试 Cursor', executable: h.wrappers.cursor, mode: 'agent', model: '' })
  assert.ok(cursor)
  const select = (executorId: string, enabled = true) => app.api('/prompt-optimizer', 'PUT', { executorId, enabled })
  const optimize = (executorId: string) => app.api('/prompt-optimizer', 'POST', { goal: '整理验收条件', executorId })
  await select('cursor-default')
  assert.deepEqual(await optimize('cursor-default'), { goal: 'Cursor 结果 · 已处理' })
  await select(api.id)
  assert.deepEqual(await optimize(api.id), { goal: 'API 优化建议' })
  await select(api.id, false)
  await assert.rejects(() => optimize(api.id), /启用提示词优化/)
  await select(api.id)

  const prefs = await app.api<Preferences>('/preferences')
  await assert.rejects(() => app.api('/preferences', 'PUT', { ...prefs, defaultEngineId: api.id }), /执行器/)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'API 示例', directory: h.project })
  await assert.rejects(() => app.api('/runs', 'POST', {
    requestId: randomUUID(), title: 'API 任务', goal: '核对资料', projectId: project.id, engineId: api.id,
  }), /仅用于提示词优化/)
  assert.ok(!JSON.stringify(await app.api<Catalog>('/catalog')).includes(config.apiKey))
})
