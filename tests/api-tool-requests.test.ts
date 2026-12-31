import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { ApiExecutor } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema } from '../shared/schemas.ts'
import { modelApiSettingsSchema } from '../server/executors/api/model.ts'
import { ModelApiSession } from '../server/executors/api/session.ts'
import type { EngineHooks } from '../server/executors/local/types.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'

function streamResponse(...deltas: string[]) {
  const events = deltas.map(content => ({ choices: [{ delta: { content } }] }))
  const finish = { choices: [{ delta: {}, finish_reason: 'stop' }] }
  const body = [...events, finish].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
}

function session(emit: EngineHooks['emit'], readContext: ConstructorParameters<typeof ModelApiSession>[4], config: Partial<ApiExecutor> = {}) {
  return new ModelApiSession({ id: 'api:deepseek', name: 'DeepSeek', kind: 'api',
    provider: 'deepseek', model: 'deepseek-flash', mode: 'ask', ...config }, 'test', process.cwd(),
  { emit, request: () => assert.fail('unexpected approval'), resolved: () => {} }, readContext,
  { files: true, excluded: [] })
}

test('Vendor API cannot be used as a task executor; both read-only precheck and direct launch are rejected', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'read-only project', directory: process.cwd(), description: '', testCommand: null })
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture' }, 'test-key')
  const input = dispatchSchema.parse({ requestId: randomUUID(), projectId: project.id, engineId: api.id,
    goal: 'inspect project', firstReadOnly: true, start: true, approvalMode: 'auto-approve' })
  await assert.rejects(workflow.checkNewLaunch(input), /仅用于提示词优化/)
  await assert.rejects(workflow.dispatch(input), /仅用于提示词优化/)
  const saved = dispatchSchema.parse({ requestId: randomUUID(), projectId: project.id, engineId: api.id, goal: 'inspect project', start: false })
  await assert.rejects(workflow.dispatch(saved), /仅用于提示词优化/)
})

test('When DeepSeek returns multiple DSML calls without the opening wrapper, they execute in order and continue to the next round', async t => {
  const calls: string[] = []
  const agent = session((kind, name, data) => {
    if (kind === 'agent_item' && name === 'tool_call') calls.push((data as { title: string }).title)
  }, async () => ({ items: ['resource'] }))
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (!calls.length) return streamResponse('I will check the context index and project files first.\n\n<｜｜D', `SML｜｜ invoke name="list_context">

</｜｜DSML｜｜ invoke>
<｜｜DSML｜｜ invoke name="list_files">
<｜｜DSML｜｜ parameter name="path" string="true">.</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`)
    const request = JSON.parse(init.body as string)
    const { history } = JSON.parse(request.messages[1].content)
    assert.deepEqual(calls, ['list_context', 'list_files .'])
    assert.deepEqual(history[1].result, { items: ['resource'] })
    assert.ok(history[2].result && !history[2].result.error)
    return streamResponse('Checked the resources and files.')
  })
  assert.equal(await agent.prompt('check resources'), 'Checked the resources and files.')
  assert.equal(send.mock.callCount(), 2)
})

test('When DeepSeek mixes DSML and JSON, it asks for a resend and continues after receiving a valid call', async t => {
  const responses = [
    '<｜DSML｜invoke name="list_context"></｜DSML｜invoke>',
    `I will check the context and project files to confirm the actual location and constraints of activityRuleList and sort.

<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="read_context","id":"project:name"}</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`,
    '{"tool":"read_context","id":"project:name"}',
    'Read the project name.',
  ]
  const calls: Array<string | undefined> = []
  const agent = session(() => {}, async (_signal, id) => {
    calls.push(id)
    return { received: id ?? 'index' }
  })
  const requests: Array<Array<{ agent?: string; result?: unknown }>> = []
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(init.body as string)
    if (messages[1].content !== 'continue') requests.push(JSON.parse(messages[1].content).history)
    return streamResponse(responses.shift() ?? '')
  })
  assert.equal(await agent.prompt('continue'), 'Read the project name.')
  assert.deepEqual(calls, [undefined, 'project:name'])
  assert.match((requests[1].at(-1)?.result as { error: string }).error, /上一轮工具请求均未执行/)
  assert.deepEqual(requests[2].at(-1)?.result, { received: 'project:name' })
  assert.equal(send.mock.callCount(), 4)
})

test('Compatible with fully wrapped DSML, numeric parameters, and existing JSON tool requests', async t => {
  const pages: Array<[string | undefined, number | undefined]> = []
  const agent = session(() => {}, async (_signal, id, _readLocal, page) => {
    pages.push([id, page])
    return {}
  })
  const responses = [
    `<｜DSML｜function_calls>
<｜DSML｜invoke name="read_context">
<｜DSML｜parameter name="id" string="true">001</｜DSML｜parameter>
<｜DSML｜parameter name="page" string="false">2</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜function_calls>`,
    '```json\n{"tool":"read_context","id":"001","page":3}\n```',
    'Read the resources.',
  ]
  const send = t.mock.method(globalThis, 'fetch', async () => streamResponse(responses.shift() ?? ''))
  assert.equal(await agent.prompt('read resources'), 'Read the resources.')
  assert.deepEqual(pages, [['001', 2], ['001', 3]])
  assert.equal(send.mock.callCount(), 3)
})

test('When resending an unrecognized tool request fails, the entire invalid batch is not executed', async t => {
  const responses = [
    ['<｜DSML｜invoke name="list_context"></｜DSML｜invoke><｜DSML｜invoke name="missing_tool"></｜DSML｜invoke>', /未知工具/],
    ['<｜DSML｜function_calls><｜DSML｜invoke name="list_context"></｜DSML｜invoke>', /无法识别的工具请求/],
    ['{"tool":"read_file"}', /无效参数/],
    ['{"tool": "list_context"', /无法识别的工具请求/],
    ['<tool_call>list_context</tool_call>', /无法识别的工具请求/],
  ] as const
  let reply = ''
  const send = t.mock.method(globalThis, 'fetch', async () => streamResponse(reply))
  for (const [response, error] of responses) {
    reply = response
    const agent = session((kind, name) => {
      assert.notEqual(kind, 'agent_item')
      assert.notEqual(name, 'api/answer')
    }, async () => assert.fail('unexpected tool call'))
    await assert.rejects(agent.prompt('check resources'), error)
  }
  assert.equal(send.mock.callCount(), responses.length * 2)
})

test('When only a plain reply arrives after retrying a tool request, the task still errors', async t => {
  const replies = ['{"tool":"list_files"', 'Done.']
  const agent = session((_kind, name) => assert.notEqual(name, 'api/answer'), async () => assert.fail('unexpected tool call'))
  const send = t.mock.method(globalThis, 'fetch', async () => streamResponse(replies.shift() ?? ''))
  await assert.rejects(agent.prompt('list project files'), /无法识别的工具请求/)
  assert.equal(send.mock.callCount(), 2)
})

test('A task API with limits left empty can exceed the old rounds, total usage, and input limits, and omits the per-round output parameter', async t => {
  let reads = 0
  const agent = session(() => {}, async () => { reads++; return {} })
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    assert.equal(Object.hasOwn(body, 'max_tokens'), false)
    return Response.json({ choices: [{ message: { content: reads < 17 ? '{"tool":"list_context"}' : 'Done.' }, finish_reason: 'stop' }],
      usage: { total_tokens: 120_001 } })
  })
  assert.equal(await agent.prompt('check resources'.repeat(75_000)), 'Done.')
  assert.equal(send.mock.callCount(), 18)
  assert.deepEqual(agent.metrics.executionLimits, {})
})

test('Each request applies the per-round output limit, stops after reaching total usage, and sends no request when input exceeds the limit', async t => {
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).max_tokens, 25)
    return Response.json({ choices: [{ message: { content: '{"tool":"list_context"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 6 } })
  })
  const agent = session(() => {}, async () => ({}), { executionLimits: { totalTokens: 10, inputChars: 9, outputTokens: 25 } })
  await assert.rejects(agent.prompt('123456789'), /累计预算/)
  assert.equal(agent.metrics.totalTokens, 10)
  const oversized = session(() => {}, async () => ({}), { executionLimits: { inputChars: 9 } })
  await assert.rejects(oversized.prompt('1234567890'), /单轮输入超过 9 字符/)
  assert.equal(send.mock.callCount(), 1)
})

test('API limits are saved independently, but vendor APIs cannot create or execute tasks', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'test project', directory: process.cwd(), description: '', testCommand: null })
  const draft = { provider: 'deepseek' as const, model: 'fixture' }
  const api = store.saveModelApi(draft, 'fixture-key')
  const other = store.saveModelApi({ ...draft, executionLimits: { rounds: 7 } }, 'other-key', 'api:other')
  const limits = { rounds: 1, outputTokens: 95 }
  const edit = modelApiSettingsSchema.parse({ model: draft.model, executionLimits: limits })
  store.saveModelApi({ ...edit, provider: draft.provider }, undefined, api.id)
  assert.equal(modelApiSettingsSchema.safeParse({ model: draft.model, executionLimits: { rounds: 0 } }).success, false)
  assert.equal(modelApiSettingsSchema.safeParse({ model: draft.model, executionLimits: { inputChars: 1.5 } }).success, false)
  assert.deepEqual(store.modelApis().find(profile => profile.id === api.id)?.executionLimits, limits)
  assert.deepEqual(store.modelApis().find(profile => profile.id === other.id)?.executionLimits, { rounds: 7 })
  const input = dispatchSchema.parse({ requestId: randomUUID(), projectId: project.id, engineId: api.id, goal: 'check resources', start: false })
  await assert.rejects(workflow.dispatch(input), /仅用于提示词优化/)
  assert.equal(store.getRun(input.requestId), undefined)
})

test('When Anthropic has no per-round output limit configured, it queries the model limit once per attempt', async t => {
  let reads = 0
  const agent = session(() => {}, async () => { reads++; return {} }, { provider: 'anthropic', model: 'claude-fixture' })
  const send = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/models/claude-fixture')) return Response.json({ max_tokens: 46_000 })
    assert.equal(JSON.parse(String(init.body)).max_tokens, 46_000)
    return Response.json({ content: [{ type: 'text', text: reads < 1 ? '{"tool":"list_context"}' : 'Checked.' }], stop_reason: 'end_turn' })
  })
  assert.equal(await agent.prompt('check resources'), 'Checked.')
  assert.equal(send.mock.callCount(), 3)
  assert.equal(agent.metrics.rounds, 2)
})
