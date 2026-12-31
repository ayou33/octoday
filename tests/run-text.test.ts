import assert from 'node:assert/strict'
import { test } from 'node:test'
import { permissionCheckReader } from '../server/executors/local/permission-check.ts'
import type { RunEvent } from '../shared/contracts.ts'
import { createRunLog, stageLogKey, turnLogKey } from '../src/run/log/run-log.ts'
import { approvalDetail, createTimeline, groupSystemLogs, placeReplies, progressParts, systemLogSummary, timeline, transcriptMessages } from '../src/run/log/run-text.ts'

function event(seq: number, kind: RunEvent['kind'], data: unknown, name = ''): RunEvent {
  return { seq, kind, data, stageIndex: 0, attempt: 1, at: '', name }
}

test('permission check signals are isolated per session and tool across chunking, duplicates, and parallel tools', () => {
  const log = createRunLog()
  const append = (e: RunEvent) => log.append([e]).logs.get(stageLogKey(0, 1))?.checkingSince
  append(event(1, 'turn', {}, 'started'))
  let seq = 1
  const times: (string | undefined)[] = []
  const read = permissionCheckReader((toolCallId, status) => {
    times.push(append({ ...event(++seq, 'system', { toolCallId, status }, 'permission_check_status'), at: String(seq) }))
  })
  const line = (id: string, status = 'checking') => 'Unexpected case: ' + JSON.stringify({
    type: 'system', subtype: 'permission_check_status', session_id: 's', tool_use_id: id, status,
  }) + '\n'
  read(line('x'), 'other')
  read('permission_check_status bad\n' + line('a').slice(0, 15), 's')
  read(line('a').slice(15) + line('a') + line('b') + line('a', 'done'), 's')
  assert.deepEqual(times, ['2', '2', '2', '4'])
  assert.equal(append(event(++seq, 'agent_item', { toolCallId: 'b', status: 'failed' }, 'tool_call_update')), undefined)
  read(line('c'), 's')
  assert.equal(append(event(++seq, 'turn', { turn: 1 }, 'finished')), undefined)
})

test('the current turn switches thinking and output signals by event and clears them after the turn ends', () => {
  const log = createRunLog()
  const key = stageLogKey(0, 1)
  const append = (update: RunEvent) => log.append([update]).logs.get(key)?.activity

  assert.equal(append(event(1, 'turn', {}, 'started')), 'thinking')
  assert.equal(append(event(2, 'agent_text', { id: 'message', text: 'start checking' }, 'api/delta')), 'output')
  assert.equal(append(event(3, 'agent_item', { type: 'reasoning' }, 'item/started')), 'thinking')
  assert.equal(append(event(4, 'agent_item', { status: 'in_progress' }, 'tool_call')), 'executing')
  assert.equal(append(event(5, 'agent_item', { content: { text: 'verify result' } }, 'agent_thought_chunk')), 'thinking')
  assert.equal(append(event(6, 'agent_text', { id: 'result', text: 'completed' }, 'agent_message_chunk')), 'output')
  assert.equal(append(event(7, 'agent_item', {}, 'usage_update')), 'output')
  assert.equal(append(event(8, 'turn', { turn: 1 }, 'finished')), undefined)
  assert.equal(append(event(9, 'agent_text', { id: 'result', text: 'late event' })), undefined)
  assert.equal(append(event(10, 'turn', {}, 'started')), 'thinking')
  assert.equal(append(event(11, 'agent_text', { text: 'new turn' })), 'output')
  assert.equal(append({ ...event(12, 'turn', {}, 'started'), attempt: 2 }), 'output')
  assert.equal(log.append([]).logs.get(stageLogKey(0, 2))?.activity, 'thinking')
})

test('Cursor approval plans remain reviewable per turn after the reply', () => {
  const log = createRunLog()
  const first = { id: 'number:5', type: 'approval', title: 'Implementation plan', detail: '# Original plan text',
    choices: [{ id: 'accepted' }, { id: 'rejected' }] }
  const second = { ...first, id: 'number:6', title: 'Follow-up plan', detail: '# Follow-up content' }
  const ordinary = { ...first, id: 'number:4', title: 'Ordinary approval', choices: [{ id: 'allow_once' }] }
  log.append([event(1, 'turn', {}, 'started'), event(2, 'state', { pending: [ordinary, first] })])
  const recorded = log.append([
    event(3, 'state', { pending: [ordinary, first] }),
    event(4, 'state', { pending: [first, second] }),
    event(5, 'state', { pending: [] }),
    event(6, 'turn', { turn: 1 }, 'finished'),
    event(7, 'turn', {}, 'started'),
    event(8, 'agent_text', { text: 'subsequent execution' }),
  ])
  for (const key of [stageLogKey(0, 1), turnLogKey(1)]) {
    const messages = transcriptMessages(recorded.logs.get(key)?.frames ?? [])
    assert.deepEqual(messages.filter(frame => frame.kind === 'cursor_plan').map(({ id, title, text }) => [id, title, text]), [
      [2, 'Implementation plan', '# Original plan text'], [4, 'Follow-up plan', '# Follow-up content'],
    ])
  }
  assert.deepEqual(recorded.logs.get(turnLogKey(7))?.frames.map(frame => frame.kind), ['agent_text'])
})

test('history session responses show only the existing summary while keeping segmentation diagnostics in the event', () => {
  // The Chinese summary text mirrors product history-log output; diagnostics stay in event data.
  const data = {
    method: 'session/load', elapsedMs: 4935, historyUpdates: 421, lastUpdateMs: 4935,
    dispatchedMs: 4, stdinWrittenMs: 4, firstStdoutMs: 4851, firstUpdateMs: 4855,
    text: 'session/load · 4.93 秒 · 提交给进程管理器 4 ms · 确认写入 Agent stdin 4 ms',
  }
  const [frame] = timeline([event(1, 'system', data, 'Agent 会话请求已响应')])
  assert.equal(frame.text, 'session/load · 4.93 秒 · 历史回放 421 条更新 · 最后一条在第 4.93 秒')
  assert.equal(frame.data.historyUpdates, 421)
  assert.equal(frame.data.firstStdoutMs, undefined)
  assert.equal(frame.data.text, frame.text)
  assert.equal(data.firstStdoutMs, 4851)
})

test('streaming chunks merge by message and the final message replaces chunks with the same id', () => {
  const frames = timeline([
    event(11, 'agent_text', { id: 'progress', text: 'checking' }),
    event(12, 'agent_text', { id: 'final', text: 'signup form' }),
    event(13, 'system', { text: 'check finished' }),
    event(14, 'agent_text', { id: 'final', text: 'completed' }),
    event(15, 'agent_text', { id: 'final', text: 'signup form completed', replace: true }),
  ])
  assert.deepEqual(frames.map(frame => frame.id), [11, 12, 13, 14])
  assert.equal(frames[1].text, 'signup form')
  assert.equal(frames[3].text, 'signup form completed')
})

test('routine connection system logs merge into expandable groups and abnormal results are marked expanded', () => {
  // Chinese log labels and duration text mirror the product system-log output that grouping parses.
  const frames = timeline([
    event(1, 'system', { text: '任务执行 · 第 1 次尝试' }, '阶段开始'),
    event(2, 'system', { text: 'Cursor' }, '连接 Agent'),
    event(3, 'system', { method: 'session/load', text: 'Cursor · session/load · 上限 60 秒' }, '等待 Agent 会话响应'),
    event(4, 'system', { method: 'session/load', elapsedMs: 1200, text: '首条更新在第 1.20 秒到达' }, '收到 Agent 历史回放'),
    event(5, 'system', { method: 'session/load', elapsedMs: 4610, historyUpdates: 374, text: 'session/load · 4.61 秒' }, 'Agent 会话请求已响应'),
    event(6, 'input', { text: '任务' }, '发送给 Agent 的任务上下文'),
    event(7, 'system', { text: 'Cursor 权限请求', detail: '运行构建', fields: [{ label: '命令', value: 'pnpm build', code: true }] }, '自动允许授权'),
    event(8, 'system', { text: 'Codex 权限请求', detail: '读取资料' }, '自动允许授权'),
    event(9, 'system', { text: '停止' }, '自动拒绝授权'),
  ])
  const views = groupSystemLogs(frames)
  assert.deepEqual(views.map(view => view.kind), ['system-log', 'frame', 'system-log', 'frame'])
  const connection = views[0]
  assert.ok(connection.kind === 'system-log' && !connection.abnormal && connection.logKind === undefined)
  assert.equal(connection.frames.length, 5)
  assert.deepEqual(systemLogSummary(connection.frames), {
    stage: '任务执行 · 第 1 次尝试', engine: 'Cursor', outcome: '已响应', elapsedMs: 4610, historyUpdates: 374, waiting: false, approvals: 0,
  })
  const approvals = views[2]
  assert.ok(approvals.kind === 'system-log' && !approvals.abnormal && approvals.logKind === 'approval')
  assert.deepEqual(systemLogSummary(approvals.frames), { waiting: false, approvals: 2 })
  assert.deepEqual(approvalDetail(approvals.frames[0]), { detail: '运行构建', fields: [{ label: '命令', value: 'pnpm build', code: true }] })
  const legacy = groupSystemLogs(transcriptMessages(timeline([
    event(20, 'system', { text: 'Cursor 权限请求' }, '自动允许授权'),
    event(21, 'system', { text: 'Cursor 权限请求' }, '自动允许授权'),
  ])))
  assert.deepEqual(legacy.map(view => view.kind), ['frame'])
  assert.ok(legacy[0].kind === 'frame' && legacy[0].frame.occurrences === 2 && !approvalDetail(legacy[0].frame))
  const distinct = transcriptMessages(timeline([
    event(22, 'system', { text: 'Cursor 权限请求', detail: '运行构建' }, '自动允许授权'),
    event(23, 'system', { text: 'Cursor 权限请求', detail: '读取文件' }, '自动允许授权'),
  ]))
  assert.equal(distinct.length, 2)
  const [failed] = groupSystemLogs(timeline([
    event(9, 'system', { method: 'session/load', elapsedMs: 5000, text: 'session/load · 5.00 秒' }, 'Agent 会话请求超时'),
  ]))
  assert.ok(failed.kind === 'system-log' && failed.abnormal)
  assert.equal(systemLogSummary(failed.frames).outcome, '超时')
  const [waiting] = groupSystemLogs(timeline([
    event(10, 'system', { text: 'Cursor' }, '连接 Agent'),
    event(11, 'system', { text: 'Cursor · session/new · 上限 60 秒' }, '等待 Agent 会话响应'),
  ]))
  assert.ok(waiting.kind === 'system-log' && !waiting.abnormal)
  assert.equal(systemLogSummary(waiting.frames).waiting, true)
  const stageOnly = groupSystemLogs(timeline([
    event(12, 'system', { text: '自动验证 · 第 1 次尝试' }, '阶段开始'),
    event(13, 'system', { text: 'pnpm test' }, '执行测试命令'),
    event(14, 'system', { text: '任务执行 · 第 2 次尝试' }, '阶段开始'),
    event(15, 'system', { text: 'Cursor' }, '连接 Agent'),
  ]))
  assert.deepEqual(stageOnly.map(view => view.kind), ['frame', 'frame', 'system-log'])
  const retry = stageOnly[2]
  assert.ok(retry.kind === 'system-log')
  assert.equal(systemLogSummary(retry.frames).stage, '任务执行 · 第 2 次尝试')
})

test('auto-approval records stay in the timeline and a single Agent message stays continuous', () => {
  const frames = timeline([
    event(1, 'agent_text', { id: 'turn-1', text: 'F' }, 'agent_message_chunk'),
    event(2, 'system', { text: 'Cursor 权限请求' }, '自动允许授权'),
    event(3, 'agent_text', { id: 'turn-1', text: 'igma' }, 'agent_message_chunk'),
    event(4, 'system', { text: 'Cursor 权限请求' }, '自动拒绝授权'),
    event(5, 'agent_text', { id: 'turn-1', text: ' MCP ready.' }, 'agent_message_chunk'),
    event(6, 'agent_item', { toolCallId: 't1' }, 'tool_call'),
    event(7, 'agent_text', { id: 'turn-1', text: 'output after tool call' }, 'agent_message_chunk'),
    event(8, 'turn', {}, 'started'),
    event(9, 'agent_text', { id: 'turn-1', text: 'new turn output' }, 'agent_message_chunk'),
  ])
  assert.deepEqual(frames.map(frame => frame.id), [1, 2, 4, 6, 7, 9])
  assert.equal(frames[0].text, 'Figma MCP ready.')
  assert.equal(frames[1].title, '自动允许授权')
  assert.equal(frames[2].title, '自动拒绝授权')
})

test('live execution merges identical messages into the first entry, updates counts in real time, and keeps distinct messages', () => {
  const projection = createTimeline()
  const approval = (seq: number) => event(seq, 'system', { text: 'Cursor 权限请求', requestId: seq }, '自动允许授权')
  projection.append(approval(1))
  projection.append(event(2, 'agent_text', { id: 'first', text: 'checking' }))
  projection.append(approval(3))
  const before = transcriptMessages(projection.read())
  projection.append(event(4, 'system', { text: 'Codex 权限请求' }, '自动允许授权'))
  projection.append(event(5, 'system', { text: 'Cursor 权限请求' }, '自动拒绝授权'))
  projection.append(approval(6))
  projection.append(event(7, 'agent_text', { id: 'second', text: 'check' }))
  projection.append(event(8, 'agent_text', { id: 'second', text: 'ing' }))
  projection.append(event(9, 'test_result', { code: 0 }, '测试结果'))
  projection.append(event(10, 'test_result', { code: 1 }, '测试结果'))

  const original = projection.read()
  const messages = transcriptMessages(original)
  assert.deepEqual(messages.map(({ id, occurrences }) => [id, occurrences]), [
    [1, 3], [2, 2], [4, undefined], [5, undefined], [9, undefined], [10, undefined],
  ])
  assert.equal(before[0].occurrences, 2)
  assert.equal(original.length, 9)
  assert.ok(original.every(frame => frame.occurrences === undefined))
})

test('consecutive thought chunks merge into one thought summary and split in order across tool calls', () => {
  const frames = timeline([
    event(1, 'agent_item', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'First ' } }, 'agent_thought_chunk'),
    event(2, 'agent_item', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'inspect directory structure' } }, 'agent_thought_chunk'),
    event(3, 'agent_item', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'List files', status: 'in_progress' }, 'tool_call'),
    event(4, 'agent_item', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }, 'tool_call_update'),
    event(5, 'agent_item', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'then check tests' } }, 'agent_thought_chunk'),
  ])
  assert.equal(frames.length, 3)
  assert.equal(frames[0].text, 'First inspect directory structure')
  assert.equal(frames[1].data.title, 'List files')
  assert.equal(frames[1].data.status, 'completed')
  assert.equal(frames[1].data.sessionUpdate, 'tool_call')
  assert.equal(frames[2].text, 'then check tests')
})

test('streaming command output chunks merge into their tool item without duplicate live output cards', () => {
  const frames = timeline([
    event(1, 'agent_item', { id: 'cmd-1', type: 'commandExecution', command: 'pnpm build', status: 'inProgress' }, 'item/started'),
    event(2, 'agent_item', { itemId: 'cmd-1', delta: 'tsc ' }, 'item/commandExecution/outputDelta'),
    event(3, 'agent_item', { itemId: 'cmd-1', delta: 'ok\n' }, 'item/commandExecution/outputDelta'),
    event(4, 'agent_item', { id: 'cmd-1', type: 'commandExecution', status: 'completed', aggregatedOutput: 'tsc ok\n' }, 'item/completed'),
  ])
  assert.equal(frames.length, 1)
  assert.equal(frames[0].text, 'tsc ok\n')
  assert.equal(frames[0].data.command, 'pnpm build')
  assert.equal(frames[0].data.status, 'completed')
})

test('filter no-op ACP session metadata updates and merge duplicate plan and diff snapshots', () => {
  const frames = timeline([
    event(1, 'agent_item', { sessionUpdate: 'available_commands_update', availableCommands: [] }, 'available_commands_update'),
    event(2, 'agent_item', { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } }, 'user_message_chunk'),
    event(3, 'agent_item', { sessionUpdate: 'plan', entries: [{ content: 'First step', status: 'in_progress' }] }, 'plan'),
    event(4, 'agent_item', { sessionUpdate: 'plan', entries: [{ content: 'First step', status: 'completed' }] }, 'plan'),
    event(5, 'agent_item', { diff: 'diff v1' }, 'turn/diff/updated'),
    event(6, 'agent_item', { diff: 'diff v2' }, 'turn/diff/updated'),
    event(7, 'agent_item', { sessionUpdate: 'tool_call_update', toolCallId: 't-only', status: 'completed' }, 'tool_call_update'),
  ])
  assert.equal(frames.length, 3)
  assert.deepEqual(frames[0].data.entries, [{ content: 'First step', status: 'completed' }])
  assert.equal(frames[1].data.diff, 'diff v2')
  assert.equal(frames[2].title, 'tool_call_update')
})

test('log projection records each turn user input for display at the start of execution', () => {
  const log = createRunLog()
  const first = log.append([
    event(1, 'turn', { text: 'first goal' }, 'started'),
    event(2, 'agent_text', { text: 'start processing' }),
  ])
  assert.deepEqual(first.logs.get(stageLogKey(0, 1))?.input, { text: 'first goal', goal: true })
  assert.deepEqual(first.logs.get(turnLogKey(1))?.input, { text: 'first goal', goal: true })
  const second = log.append([
    event(3, 'turn', { turn: 1 }, 'finished'),
    event(4, 'turn', { text: 'follow-up request', followup: 12 }, 'started'),
    event(5, 'agent_text', { text: 'continue processing' }),
  ])
  assert.deepEqual(second.logs.get(stageLogKey(0, 1))?.input, { text: 'first goal', goal: true })
  assert.deepEqual(second.logs.get(turnLogKey(4))?.input, { text: 'follow-up request', goal: false })
  assert.deepEqual(second.logs.get(turnLogKey(4))?.frames.map(frame => frame.kind), ['agent_text'])
})

test('final replies of finished turns move after that turn approval records while progress stays in place', () => {
  // Chinese sentences exercise progress and reply splitting around approval records.
  const chunk = (seq: number, text: string, afterTool = false) => ({
    ...event(seq, 'agent_text', { id: 'turn-1', text, ...(afterTool && { afterTool: true }) }, 'agent_message_chunk'), at: new Date(seq * 1000).toISOString(),
  })
  const approval = (seq: number) => event(seq, 'system', { text: 'Cursor 权限请求' }, '自动允许授权')
  const events = [event(1, 'turn', {}, 'started'), chunk(2, '先读代码。'), approval(3), chunk(4, '再核对样式。', true), approval(5), chunk(6, '全部完成。', true)]
  assert.deepEqual(placeReplies(timeline(events)).map(frame => [frame.kind, frame.segment]), [
    ['agent_text', undefined], ['system', undefined], ['system', undefined],
  ])
  const done = placeReplies(timeline([...events, event(7, 'turn', { text: '全部完成。' }, 'finished')]))
  assert.deepEqual(done.map(frame => [frame.kind, frame.segment, frame.text]), [
    ['agent_text', 'progress', '先读代码。再核对样式。'],
    ['system', undefined, 'Cursor 权限请求'],
    ['system', undefined, 'Cursor 权限请求'],
    ['agent_text', 'reply', '全部完成。'],
  ])
  assert.deepEqual(progressParts(done[0])?.rows.map(row => row.text), ['先读代码。', '再核对样式。'])
  assert.equal(progressParts(done[3]), undefined)
  const whole = placeReplies(timeline([event(1, 'turn', {}, 'started'), chunk(2, '直接回复。'), approval(3), event(4, 'turn', { text: '直接回复。' }, 'finished')]))
  assert.deepEqual(whole.map(frame => [frame.kind, frame.segment]), [['system', undefined], ['agent_text', 'reply']])
  const writing = [...events, chunk(7, '\n\n**结论**\n- 已修复')]
  const live = placeReplies(timeline(writing), 2)
  assert.deepEqual(live.map(frame => [frame.kind, frame.segment, frame.text]), [
    ['agent_text', 'progress', '先读代码。再核对样式。'],
    ['system', undefined, 'Cursor 权限请求'],
    ['system', undefined, 'Cursor 权限请求'],
    ['agent_text', 'reply', '全部完成。\n\n**结论**\n- 已修复'],
  ])
  const settled = placeReplies(timeline([...writing, event(8, 'turn', { text: '全部完成。\n\n**结论**\n- 已修复' }, 'finished')]))
  assert.deepEqual(settled.map(frame => [frame.segment, frame.text]), live.map(frame => [frame.segment, frame.text]))
  assert.deepEqual(placeReplies(timeline(events), 2).map(frame => frame.segment), [undefined, undefined, undefined])
  assert.deepEqual(placeReplies(timeline(writing)).map(frame => frame.segment), [undefined, undefined, undefined])
  const api = placeReplies(timeline([event(1, 'agent_text', { id: 'm1', text: 'done' }, 'api/delta'), approval(2)]))
  assert.deepEqual(api.map(frame => frame.kind), ['agent_text', 'system'])
})

test('ACP splits only at pauses after complete sentences, and final replies stay intact per turn and stage', () => {
  // Chinese full stops exercise ACP sentence-boundary splitting and progress/reply separation.
  const log = createRunLog()
  const chunk = (seq: number, text: string) => ({
    ...event(seq, 'agent_text', { id: 'turn-1', text }, 'agent_message_chunk'), at: new Date(seq * 6000).toISOString(),
  })
  const before = log.append([event(1, 'turn', {}, 'started'), chunk(2, 'F'), chunk(3, 'igma。'), chunk(4, '检查完成。')])
  const parts = progressParts(before.logs.get(turnLogKey(1))!.frames[0])
  assert.deepEqual(parts?.rows.map(row => row.text), ['Figma。', '检查完成。'])
  const reply = '第一句。第二句。'
  const done = log.append([chunk(5, '第一句。'), chunk(6, '第二句。'), event(7, 'turn', { turn: 1, text: reply }, 'finished')])
  for (const key of [turnLogKey(1), stageLogKey(0, 1)]) {
    const result = progressParts(done.logs.get(key)!.frames[0])
    assert.equal(result?.reply, reply)
    assert.equal(result?.progress, 'Figma。检查完成。')
  }
  for (const prefix of ['# 标题。', '- 列表。', '三行\n正文。', '```ts\n// 代码。', '**强调。', '看`代码。']) {
    assert.equal(progressParts(timeline([chunk(1, prefix), chunk(2, '继续。')])[0]), undefined)
  }
  assert.equal(progressParts(timeline([chunk(1, '第一句。'), chunk(2, '第二句。'), event(3, 'turn', { text: reply }, 'finished')])[0]), undefined)
  const first = timeline([event(1, 'turn', {}, 'started'), chunk(2, '先核对资料索引。')])[0]
  assert.equal(progressParts(first), undefined)
  assert.deepEqual(progressParts(first, true)?.rows.map(row => row.text), ['先核对资料索引。'])
  assert.equal(progressParts(first, true)?.reply, '')
})

test('sensitive access keeps every decision and only folds consecutive records for the same request', () => {
  // Chinese approval-log labels mirror the product timeline text that grouping parses.
  const access = (id: number, requestId: string, decision: string) =>
    event(id, 'system', { requestId, decision }, 'sensitive_access')
  const frames = transcriptMessages(timeline([
    access(1, 'a', 'confirm'), access(2, 'a', 'allow-once'), access(3, 'b', 'deny'),
    event(4, 'system', { text: 'Cursor 权限请求', detail: '构建' }, '自动允许授权'),
    access(5, 'c', 'deny'),
  ]))
  const views = groupSystemLogs(frames)
  assert.deepEqual(views.map(view => view.kind === 'system-log' && view.frames.map(row => row.id)),
    [[1, 2], [3], [4], [5]])
  assert.deepEqual(views.map(view => view.kind === 'system-log' && view.logKind),
    ['sensitive', 'sensitive', 'approval', 'sensitive'])
})

test('recent facts are bounded, coalesced, isolated by turn and free of tool payloads', () => {
  const log = createRunLog()
  const append = (...events: RunEvent[]) => log.append(events).logs.get(stageLogKey(0, 1))?.recent
  append(event(1, 'turn', {}, 'started'))
  for (let seq = 2; seq < 10; seq++) append(event(seq, 'agent_item', {
    kind: seq % 2 ? 'read' : 'edit', title: 'private',
  }, 'tool_call'))
  const facts = append(event(10, 'agent_text', { text: 'private' }), event(11, 'agent_text', { text: 'private' }))
  assert.deepEqual(facts?.map(item => item.seq), [11, 9, 8, 7])
  assert.equal(JSON.stringify(facts).includes('private'), false)
  assert.deepEqual(append(event(12, 'turn', { turn: 1 }, 'finished')), [])
  assert.deepEqual(append(event(13, 'turn', {}, 'started')), [])
})
