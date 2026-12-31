import assert from 'node:assert/strict'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { HttpError } from '../server/errors.ts'
import { ModelApiSession } from '../server/executors/api/session.ts'
import type { HistoryReader } from '../server/project-history/service.ts'

function fixture(t: TestContext, replies: object[], readHistory?: HistoryReader) {
  const requests: { instructions: string; input: string }[] = []
  const events: unknown[] = []
  const session = new ModelApiSession({
    id: 'api:deepseek', name: 'DeepSeek', kind: 'api', provider: 'deepseek', model: 'fixture', mode: 'ask',
  }, 'test', process.cwd(), {
    emit: (kind, name, data) => { events.push({ kind, name, data }) },
    request: () => assert.fail('History queries must not request file approval'), resolved: () => {},
  }, async () => ({ items: [] }), { files: false, excluded: [] }, undefined, readHistory)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body))
    requests.push({ instructions: messages[0].content, input: messages[1].content })
    const content = replies.length ? JSON.stringify(replies.shift()) : '完成'
    const chunk = { choices: [{ delta: { content }, finish_reason: 'stop' }] }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  })
  const result = (round: number) => JSON.parse(requests[round].input).history.at(-1).result
  return { session, requests, events, result }
}

test('With file access disabled, five read-only history tools remain callable; params are validated and forwarded; tool logs omit query content', async t => {
  const tools = [
    { tool: 'list_project_runs', query: '复查审批', status: ['failed'], limit: 2 },
    { tool: 'read_project_run', id: 'run-1', offset: 10 },
    { tool: 'read_project_run_events', id: 'run-1', after: 2, through: 5, stageIndex: 0, limit: 1 },
    { tool: 'list_instructions' },
    { tool: 'read_instruction', id: 'instruction-1', offset: 5 },
  ]
  const calls: unknown[] = []
  const { session, requests, events, result } = fixture(t, [...tools, { tool: 'list_files', path: '.' }], (request: unknown) => {
    calls.push(request)
    return { page: calls.length, password: '隐藏字段' }
  })
  assert.equal(await session.prompt('复盘'), '完成')
  assert.equal(calls.length, tools.length)
  tools.forEach((tool, index) => assert.partialDeepStrictEqual(calls[index], tool))
  for (const [index, { tool }] of tools.entries()) {
    assert.ok(requests[0].instructions.includes(`"tool":"${tool}"`))
    assert.deepEqual(result(index + 1), { page: index + 1, password: '[REDACTED]' })
  }
  assert.ok(result(6).error)
  assert.doesNotMatch(requests[0].instructions, /list_files|read_file|OCTODAY_CONTEXT_TOKEN/)
  assert.doesNotMatch(JSON.stringify(events), /复查审批|隐藏字段/)
})

test('After revocation, prior history pages are not resent; after restoration, queries must run again; credentials in errors and results are not sent out', async t => {
  const tool = { tool: 'read_project_run', id: 'run-1' }
  const secret = 'odt_' + 'a'.repeat(64)
  let reads = 0
  const { session, requests, events, result } = fixture(t, [tool, { tool: 'list_context' }, tool, tool], () => {
    reads++
    if (reads === 2) throw new HttpError(403, `访问已关闭 ${secret}`)
    return { text: `${reads === 1 ? '旧记录' : '新记录'} ${secret}` }
  })
  await session.prompt('复盘')
  assert.equal(reads, 3)
  assert.match(result(1).text, /旧记录/)
  assert.match(result(3).error, /访问已关闭/)
  assert.match(result(4).text, /新记录/)
  assert.doesNotMatch(JSON.stringify(requests.slice(2)), /旧记录/)
  assert.ok(!JSON.stringify({ requests, events }).includes(secret))
})

test('Invalid history params require a resend; without an injected reader it rejects and does not fall back to resource reads', async t => {
  const { session, requests, result } = fixture(t, [
    { tool: 'read_project_run_events', id: 'run-1', offset: -1 },
    { tool: 'read_project_run_events', id: 'run-1' },
  ])
  await session.prompt('复盘')
  assert.doesNotMatch(requests[0].instructions, /read_project_run_events/)
  assert.match(result(1).error, /无效参数/)
  assert.match(result(2).error, /不可用/)
})
