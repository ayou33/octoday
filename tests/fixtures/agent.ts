import { createInterface } from 'node:readline'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import { engineGuides } from '../../shared/engines.ts'
import type { Provider } from '../../shared/engines.ts'

const [provider, command, ...args] = process.argv.slice(2) as [Provider, string | undefined, ...string[]]
function terminalCommand() {
  if (provider === 'cursor' && command === 'mcp') {
    if (args[0] === 'list') {
      if (existsSync('mcp-empty.flag')) {
        console.log('No MCP servers configured (expected in .cursor/mcp.json or ~/.cursor/mcp.json)')
        return true
      }
      if (existsSync('mcp-failure.flag')) {
        console.error('secret-fixture-diagnostic')
        process.exitCode = 1
        return true
      }
      console.log('design: ' + (existsSync('mcp-authorized.flag') ? 'ready' : 'requires_authentication'))
      console.log('plugin-design: not loaded (needs approval)')
      console.log('repo: ready (allowed)')
      console.log('calendar: requires_authentication')
      console.log('internal: Error: secret-fixture-diagnostic')
    } else if (args[0] === 'login' && args.length === 2) {
      console.log('https://example.invalid/oauth?secret=secret-fixture-diagnostic')
      if (args[1] === 'design') {
        writeFileSync('mcp-started.flag', 'started')
        const slow = existsSync('mcp-slow.flag')
        const timer = setTimeout(() => {
          writeFileSync('mcp-authorized.flag', 'ready')
          if (slow) process.stdin.pause()
        }, slow ? 5000 : 450)
        if (slow) {
          process.stdin.once('end', () => clearTimeout(timer))
          process.stdin.resume()
        }
      } else if (args[1] === 'calendar') process.exitCode = 1
      else writeFileSync('mcp-unexpected.flag', 'unexpected')
    } else process.exitCode = 2
    return true
  }
  if (provider === 'claude' && command === 'mcp' && args[0] === 'list') {
    if (args.includes('--help')) console.log('Pending approval and Not checked')
    else {
      console.log('design: https://example.invalid/secret-fixture (HTTP) - √ Connected')
      console.log('calendar: https://example.invalid/secret-fixture (HTTP) - ' +
        (existsSync('claude-mcp-authorized.flag') ? '√ Connected' : '⚠ Needs authentication'))
      if (existsSync('partial.flag')) console.log('unrecognized format')
      if (existsSync('untrusted.flag')) console.log('user: secret-fixture - - Not checked (folder not trusted; run claude here)')
      if (existsSync('pending.flag')) console.log('project: secret-fixture - ⏸ Pending approval')
    }
    return true
  }
  if (command === '--version') { console.log(`fixture-${provider} 1.0`); return true }
  if (command === 'status') {
    const value = process.env.FRONT_DAY_FIXTURE_CURSOR_AUTH
    if (value === 'mixed') console.error('For more help, see authentication required when there is no saved session')
    console.log(value === 'signed-out' ? 'Not logged in' : 'Logged in')
    return true
  }
  if (provider === 'opencode' && command === 'auth' && args[0] === 'list') {
    console.log('1 credential')
    return true
  }
  if (provider === 'cursor' && command === 'acp' && args.length === 1 && args[0] === '--trust') return false
  if (JSON.stringify([command, ...args].filter(Boolean)) === JSON.stringify(engineGuides[provider].args)) return false
  process.exitCode = 2
  return true
}
const acp = provider !== 'codex'
const cursor = provider === 'cursor'
const sessionPrefix = `${provider}-session`
let sessionId = process.env[`FRONT_DAY_FIXTURE_UNIQUE_${provider.toUpperCase()}_SESSIONS`] ? `${sessionPrefix}-${process.pid}` : sessionPrefix
let turn = 0
let mode = ''
let model = 'fixture-model'
let current: { request: number; prompt: string; id: string; cancelled?: boolean } | undefined
const textReplies = new Map<string, string>()
const send = (message: object) => process.stdout.write(`${JSON.stringify(acp ? { jsonrpc: '2.0', ...message } : message)}\n`)
const result = (id: number, data: object) => send({ id, result: data })
const update = (data: object) => send({ method: 'session/update', params: { sessionId, update: data } })

function complete() {
  if (!current) return
  const { request, prompt, id, cancelled } = current
  current = undefined
  if (!cancelled && prompt.includes('FIXTURE_FILE_CHANGES')) {
    writeFileSync('added.ts', 'export const added = true\n')
    writeFileSync('modified.ts', 'export const value = 2\n')
    unlinkSync('removed.ts')
  }
  const longOutput = prompt.includes('LONG_OUTPUT')
  const handoff = longOutput || prompt.includes('CONTINUATION_SUMMARY')
    ? '\n<front-day-handoff>{"changes":"表单保存完成","constraints":"沿用旧接口","files":"src/form.ts","verification":"表单用例通过"}</front-day-handoff>本地预览服务已结束。'
    : ''
  if (acp) {
    if (!cancelled) {
      if (prompt.includes('FIXTURE_POLICY_BLOCK') && !existsSync('policy-recovered.flag')) {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Request blocked by the safety policy.' } })
        result(request, { stopReason: 'end_turn' })
        return
      }
      if (cursor && prompt.includes('FIXTURE_CURSOR_RETRIABLE_ERROR')) {
        const recovered = existsSync('cursor-recovered.flag')
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: recovered ? '已处理。先前的错误记录：\n\n```text\n' : '\n\n' } })
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Error: RetriableError: [resource_exhausted] Error' + (recovered ? '\n```' : '') } })
        result(request, { stopReason: 'end_turn' })
        return
      }
      if (prompt.includes('FIXTURE_PROGRESS_HOLD')) {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先核对资料索引。' } })
        setTimeout(() => {
          update({ sessionUpdate: 'tool_call', toolCallId: 'hold-progress', title: '检查', status: 'completed' })
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '核对完成。' } })
          result(request, { stopReason: 'end_turn' })
        }, 6000)
        return
      }
      if (prompt.includes('FIXTURE_REPLY_HOLD')) {
        for (const [index, step] of ['核对样式。', '核对布局。'].entries()) {
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step } })
          update({ sessionUpdate: 'tool_call', toolCallId: 'hold-' + index, title: '检查', status: 'completed' })
        }
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已修复跳变。\n\n**结论**\n- 回复原位更新' } })
        setTimeout(() => {
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n- 结束后只换标题' } })
          result(request, { stopReason: 'end_turn' })
        }, 6000)
        return
      }
      if (prompt.includes('FIXTURE_PROGRESS_ROWS')) {
        for (let i = 1; i <= 7; i++) {
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '核对第' + i + '项。' } })
          update({ sessionUpdate: 'tool_call', toolCallId: 'step-' + i, title: '检查', status: 'completed' })
        }
      }
      if (prompt.includes('FIXTURE_THOUGHT_SUMMARY')) {
        update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先核对接口定义，再整理项目规范。' } })
        update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '\n\n确认输出文档结构。' } })
      }
      update({ sessionUpdate: 'tool_call_update', toolCallId: `tool-${turn}`, status: 'completed' })
      const activeModel = cursor && model === 'default[]' ? ' · Auto' : ''
      const text = `${engineGuides[provider].name} 结果 · ${prompt.includes('补充指令') ? '已补充' : '已处理'}${!cursor && mode ? ` · ${mode}` : ''}${activeModel}`
      const paragraphs = Array.from({ length: 55 }, (_, i) => `第 ${i + 1} 段执行说明。`)
      const output = prompt.includes('FIXTURE_REVISED_PLAN') && prompt.includes('请按上一轮已确认的方案实施')
        ? '<octoday-plan>改用新的表单方案</octoday-plan>'
        : prompt.includes('FIXTURE_LONG_PLAN') ? '<octoday-plan>' + paragraphs.join('\n\n') + '</octoday-plan>'
        : prompt.includes('FIXTURE_PROPOSAL_BODY') ? '<octoday-plan>先核对表单，再调整布局</octoday-plan>'
        : longOutput ? [text, '| 检查项 | 结果 |\n| --- | --- |\n| 表单校验 | 通过 |', '- [x] 已检查表单校验', ...paragraphs, '阅读结束标记'].join('\n\n') : text
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: output + handoff } })
    }
    result(request, { stopReason: cancelled ? 'cancelled' : 'end_turn' })
  } else {
    const text = `Codex 结果 · ${prompt.includes('补充指令') ? '已补充' : '已处理'}${handoff}`
    if (!cancelled) {
      send({ method: 'item/commandExecution/outputDelta', params: { threadId: sessionId, turnId: id, itemId: `tool-${turn}`, delta: '命令输出\n' } })
      send({ method: 'item/agentMessage/delta', params: { threadId: sessionId, turnId: id, itemId: `message-${turn}`, delta: text } })
      send({ method: 'item/completed', params: { threadId: sessionId, turnId: id, item: { type: 'agentMessage', id: `message-${turn}`, phase: 'final_answer', text } } })
    }
    send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id, status: cancelled ? 'interrupted' : 'completed' } } })
  }
}

if (!terminalCommand()) createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  const { method, id, params } = message
  if (!method && id === 'mcp-oauth') {
    if (message.result?.action === 'accept' && !existsSync('claude-mcp-bad-url.flag')) {
      writeFileSync('claude-mcp-authorized.flag', 'ok')
      send({ method: 'elicitation/complete', params: { elicitationId: 'mcp-oauth-fixture' } })
    } else writeFileSync('claude-mcp-declined.flag', String(message.result?.action))
    return
  }
  if (!method && current) {
    if (id === 'restricted-fixture') {
      current.cancelled = message.result?.outcome?.optionId !== 'one'
      complete()
      return
    }
    if (id === 'private-storage') {
      current.cancelled = message.result?.outcome?.optionId !== 'deny-once'
      complete()
      return
    }
    if (id === 'proposal') {
      if (current.prompt.includes('UNTRACKED_WRITE')) writeFileSync('changed.ts', 'export const changed = true')
      if (current.prompt.includes('ONLY_READ')) {
        update({ sessionUpdate: 'tool_call', toolCallId: 'read', kind: 'read', title: '读取资料', status: 'completed' })
      }
      if (current.prompt.includes('UPDATE_EDIT')) {
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', kind: 'edit', title: '写入文件', status: 'completed' })
      }
      if (current.prompt.includes('UNKNOWN_EXEC')) {
        update({ sessionUpdate: 'tool_call', toolCallId: 'exec', kind: 'execute', title: '执行命令', status: 'completed' })
      }
      if (message.result?.outcome?.outcome === 'accepted' && current.prompt.includes('NATIVE_EXECUTES')) {
        update({ sessionUpdate: 'tool_call', toolCallId: 'build', title: '实施方案', kind: 'edit', status: 'completed' })
      }
      complete()
      return
    }
    if (id === 'approval') {
      const allowed = cursor ? message.result?.outcome?.optionId === 'allow-once' : message.result?.decision === 'accept'
      if (!allowed) { current.cancelled = true; complete(); return }
      send(cursor ? { id: 'question', method: 'cursor/ask_question', params: { questions: [{ id: 'scope', prompt: '确认资源范围', options: [{ id: 'full', label: '全部资源' }] }] } }
        : { id: 'question', method: 'item/tool/requestUserInput', params: { questions: [{ id: 'scope', question: '确认资源范围', options: [{ label: '全部资源' }] }] } })
    } else if (id === 'question') {
      const answered = cursor ? message.result?.outcome?.answers?.[0]?.selectedOptionIds?.includes('full') : message.result?.answers?.scope?.answers?.includes('全部资源')
      if (!answered) current.cancelled = true
      complete()
    } else if (id === 'details' || id === 'secret') {
      textReplies.set(id, message.result?.answers?.[id]?.answers?.[0])
      if (textReplies.size === 2) {
        current.cancelled = textReplies.get('details') !== '先处理报名页\n再验证结果页' || textReplies.get('secret') !== 'fixture-reply'
        textReplies.clear()
        complete()
      }
    }
    return
  }
  if (provider === 'claude' && process.env.FRONT_DAY_FIXTURE_CLAUDE_MCP && method === 'initialize') {
    result(id, { protocolVersion: 1, agentCapabilities: {}, agentInfo: {
      name: '@agentclientprotocol/claude-agent-acp', version: existsSync('old.flag') ? '0.90.0' : '0.118.1',
    } })
    return
  }
  if (provider === 'claude' && process.env.FRONT_DAY_FIXTURE_CLAUDE_MCP && method === 'session/new') writeFileSync('opened.flag', '')
  if (method === 'initialize') result(id, acp ? { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } : { userAgent: 'fixture' })
  if (provider === 'codex' && method === 'config/read') {
    const skipped = existsSync('codex-skipped.flag')
    const cwd = process.cwd()
    result(id, { config: { projects: { [cwd]: { trust_level: skipped ? 'untrusted' : 'trusted' } } },
      layers: [{ name: { type: 'project', dotCodexFolder: cwd + '/.codex' },
        disabledReason: skipped ? 'untrusted secret-fixture' : undefined, config: { mcp_servers: { design: {} } } }] })
    return
  }
  if (provider === 'codex' && method === 'mcpServerStatus/list') {
    const design = { name: 'design', runtimeStatus: 'authenticationRequired', authStatus: 'notLoggedIn', tools: {} }
    const repo = { name: 'repo', runtimeStatus: 'connected', authStatus: 'unsupported', tools: { read: {} },
      httpUrl: 'https://example.invalid/?token=secret-fixture' }
    result(id, { data: !params.threadId || existsSync('codex-skipped.flag') ? [repo] : [design, repo] })
    return
  }
  if (provider === 'codex' && method === 'mcpServer/oauth/login') {
    send({ id, error: { code: -32601, message: 'unsupported secret-fixture' } })
    return
  }
  if (method === 'model/list') {
    result(id, { data: [{ model: 'fixture-model', displayName: 'Fixture',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low' }] })
    return
  }
  if (method === 'account/read') {
    const profile = process.env.FRONT_DAY_FIXTURE_CODEX_PROFILE
    const account = existsSync('codex-signed-out.flag') || (profile && profile !== process.env.CODEX_HOME) ? null : { type: 'chatgpt' }
    result(id, process.env.FRONT_DAY_FIXTURE_CODEX_AUTH === 'unknown' ? { account: null } : { requiresOpenaiAuth: true, account })
  }
  if (method === 'session/new' || method === 'session/load') {
    if (cursor && existsSync('cursor-untrusted.flag') && (!args.includes('--trust') || existsSync('cursor-repeat.flag'))) {
      const directory = existsSync('cursor-other.flag') ? process.cwd() + '/other' : process.cwd()
      send({ id, error: { code: -32600, message: 'Invalid request: Workspace Trust Required: ' + directory + ' is not trusted. Run agent interactively.' } })
      return
    }
    const projectMarker = process.env.FRONT_DAY_FIXTURE_PROJECT_CWD
    if (projectMarker && (relative(projectMarker, process.cwd()) || relative(projectMarker, params.cwd))) {
      send({ id, error: { code: -32602, message: 'Unexpected project workspace' } })
      return
    }
    if ((provider === 'copilot' && process.env.FRONT_DAY_FIXTURE_COPILOT_AUTH === 'signed-out')
      || (provider === 'antigravity' && existsSync('antigravity-signed-out.flag'))) {
      send({ id, error: { code: -32000, message: 'Authentication required' } })
    } else {
      if (method === 'session/load') {
        if (process.env.FRONT_DAY_FIXTURE_RESTORE_FAIL) { send({ id, error: { code: -32002, message: 'Session not found' } }); return }
        sessionId = params.sessionId
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '旧会话回放标记' } })
        if (process.env.FRONT_DAY_FIXTURE_RESTORE_STALL) return
      }
      const supportedMode = process.env.FRONT_DAY_FIXTURE_MODE
      const modeOptions = provider === 'antigravity' ? { currentValue: 'auto', options: [
        { value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }, { value: 'plan', name: 'Plan' },
      ] } : supportedMode ? { currentValue: 'agent', options: [{ value: 'agent', name: 'Agent' }, { value: supportedMode, name: 'Read Only' }] } : {}
      result(id, { ...(method === 'session/new' && { sessionId }), configOptions: [{ id: 'mode', category: 'mode',
        ...modeOptions }, {
        id: 'model', category: 'model', currentValue: 'fixture-model',
        options: [{ group: 'routing', name: '路由', options: [{ value: 'default[]', name: 'Auto' }] }, { value: 'fixture-model', name: 'Fixture' }],
      }] })
    }
  }
  if (method === 'session/set_config_option') {
    if (params.configId === 'mode') {
      const supportedMode = process.env.FRONT_DAY_FIXTURE_MODE
      if (supportedMode && params.value !== supportedMode) {
        send({ id, error: { code: -32602, message: 'Expected the advertised mode' } })
        return
      }
      mode = params.value
    }
    if (params.configId === 'model') {
      if (!['default[]', 'fixture-model'].includes(params.value)) {
        send({ id, error: { code: -32602, message: 'Expected the advertised model ID' } })
        return
      }
      model = params.value
    }
    result(id, {})
  }
  if (method === 'thread/start') {
    if (existsSync('codex-read-only.flag') && (params.sandbox !== 'read-only' || params.approvalPolicy !== 'never')) {
      send({ id, error: { code: -32602, message: 'Expected a read-only sandbox with no escalation' } })
      return
    }
    if (process.env.FRONT_DAY_FIXTURE_PROBE_ONLY && params.ephemeral !== true) {
      send({ id, error: { code: -32602, message: 'Expected an ephemeral probe' } })
      return
    }
    result(id, { thread: { id: sessionId }, model: 'fixture-model' })
  }
  if (method === 'thread/resume') {
    if (params.excludeTurns !== true) { send({ id, error: { code: -32602, message: 'Full history requested' } }); return }
    sessionId = params.threadId
    result(id, { thread: { id: sessionId }, model: 'fixture-model' })
  }
  if (method === 'thread/fork') {
    if (params.excludeTurns !== true || !params.threadId || !params.lastTurnId) {
      send({ id, error: { code: -32602, message: 'Expected a source thread and an exact fork turn' } })
      return
    }
    sessionId = `fork-${params.lastTurnId}`
    result(id, { thread: { id: sessionId, forkedFromId: params.threadId }, model: 'fixture-model' })
  }
  if (method === 'turn/start' && process.env.FRONT_DAY_FIXTURE_EFFORT && params.effort !== process.env.FRONT_DAY_FIXTURE_EFFORT) {
    send({ id, error: { code: -32602, message: 'Unexpected reasoning effort' } })
    return
  }
  if (provider === 'claude' && method === 'session/prompt' && params.prompt[0]?.text === '/mcp') {
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text',
      text: '**MCP servers:** 2 (1 connected)\n\n**Failed**\n- `design`: secret-fixture\n\n**Connected**\n- `repo`: 2 tools' } })
    result(id, { stopReason: 'end_turn' })
    return
  }
  if (provider === 'claude' && process.env.FRONT_DAY_FIXTURE_CLAUDE_MCP && method === 'session/prompt'
    && String(params.prompt[0]?.text).startsWith('/mcp reconnect ')) {
    const name = String(params.prompt[0]?.text).slice('/mcp reconnect '.length).trim()
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text',
      text: name === 'calendar' && existsSync('claude-mcp-authorized.flag')
        ? '- Reconnected `calendar`' : `- Couldn't reconnect \`${name}\`: Server status: needs-auth` } })
    result(id, { stopReason: 'end_turn' })
    if (name === 'calendar' && !existsSync('claude-mcp-silent.flag')) {
      setTimeout(() => send({ id: 'mcp-oauth', method: 'elicitation/create', params: {
        mode: 'url', sessionId, elicitationId: 'mcp-oauth-fixture',
        message: 'Authenticate with MCP server calendar',
        url: existsSync('claude-mcp-bad-url.flag') ? 'http://example.invalid/oauth?secret-fixture'
          : 'https://example.invalid/oauth?secret-fixture',
      } }), 20)
    }
    return
  }
  if (method === 'session/prompt' || method === 'turn/start') {
    const prompt = String((params.prompt ?? params.input)[0].text)
    if (prompt.includes('FIXTURE_FAIL_TURNS')) {
      const file = '.fixture-turn-count'
      const count = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0
      writeFileSync(file, String(count + 1))
      if (count < 4) { send({ id, error: { code: -32000, message: 'Fixture turn failed' } }); return }
    }
    if (prompt.includes('FIXTURE_GOAL_IMAGE')) {
      const image = (params.prompt ?? params.input)[1]
      if (image?.type !== 'image' || !(acp ? image.mimeType === 'image/png' && image.data.startsWith('iVBORw0KGgo')
        : image.url.startsWith('data:image/png;base64,iVBORw0KGgo'))) throw new Error('Expected a pasted PNG')
    }
    current = { request: id, prompt, id: `turn-${process.pid}-${++turn}` }
    if (prompt.includes('FIXTURE_CONTEXT_READS') || prompt.includes('FIXTURE_CONTEXT_FAIL')) {
      void (async () => {
        const address = prompt.match(/http:\/\/127\.0\.0\.1:\d+\/api\/runs\/[\w-]+\/context/)?.[0]
        if (!address || !process.env.OCTODAY_CONTEXT_TOKEN) throw new Error('Missing context address')
        const headers = { Authorization: 'Bearer ' + process.env.OCTODAY_CONTEXT_TOKEN }
        const index = await fetch(address, { headers }).then(response => response.json()) as { id: string }[]
        for (const entry of index) await fetch(address + '/' + encodeURIComponent(entry.id), { headers })
        complete()
      })()
      return
    }
    if (provider === 'claude' && prompt.includes('FIXTURE_PERMISSION_CHECK')) {
      const toolCallId = 'permission-tool'
      update({ sessionUpdate: 'tool_call', toolCallId, title: 'Terminal', status: 'pending' })
      const check = (status: string) => console.error('Unexpected case: ' + JSON.stringify({
        type: 'system', subtype: 'permission_check_status', session_id: sessionId, tool_use_id: toolCallId, status,
      }))
      check('checking')
      const timer = setInterval(() => {
        if (!existsSync('finish-check.flag')) return
        clearInterval(timer)
        check('done')
        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
        update({ sessionUpdate: 'tool_call_update', toolCallId,
          rawOutput: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: Fixture reason' })
        result(id, { stopReason: 'end_turn' })
      }, 50)
      return
    }
    // A resumed prompt can quote the previous goal in its task history.
    const holdForCancel = /^HOLD_FOR_CANCEL$/m.test(prompt)
    if (!acp && holdForCancel) {
      const turnId = current.id
      setTimeout(() => result(id, { turn: { id: turnId, status: 'inProgress' } }), 400)
      return
    }
    if (!acp) result(id, { turn: { id: current.id, status: 'inProgress' } })
    if (cursor && prompt.includes('FIXTURE_NATIVE_PLAN') && !prompt.includes('请按上一轮已确认的方案实施')) {
      send({ id: 'proposal', method: 'cursor/create_plan', params: { sessionId, name: '表单改版', plan: '先核对表单，再调整布局' } })
      return
    }
    if (cursor && prompt.includes('CHECK_CONTEXT_SCOPE')) {
      void (async () => {
        const address = prompt.match(/http:\/\/127\.0\.0\.1:\d+\/api\/runs\/[\w-]+\/context/)?.[0]
        if (!address || !process.env.OCTODAY_CONTEXT_TOKEN || process.env.UNRELATED_API_KEY || process.env.OPENAI_API_KEY) throw new Error('Fixture scope')
        const headers = { Authorization: 'Bearer ' + process.env.OCTODAY_CONTEXT_TOKEN }
        const index = await fetch(address, { headers })
        const records = await index.json() as { id: string; label: string }[]
        const entry = records.find(row => row.label === 'Scoped resource')!
        const guide = await fetch(address + '?stage=0&view=guide', { headers })
        const { items: paths } = await guide.json() as { items: { id: string; path: string }[] }
        if (paths.length !== records.length || !paths.every(item => records.some(row => row.id === item.id))) throw new Error('Index scope changed')
        const path = paths.find(row => row.id === entry.id)!.path
        const data = await fetch(new URL(path, address), { headers })
        if (!(await data.text()).includes('authorized fixture')) throw new Error('Missing body')
        const base = new URL(address).origin
        const root = address.slice(0, -'/context'.length)
        const own = root.split('/').at(-1)!
        const list = await fetch(root + '/project-runs?stage=0', { headers })
        const items = (await list.json() as { items: { id: string }[] }).items
        if (!items.some(item => item.id === own)) throw new Error('History index missing')
        for (const suffix of ['project-runs/' + own, 'project-runs/' + own + '/events', 'instructions']) {
          if (!(await fetch(root + '/' + suffix + '?stage=0', { headers })).ok) throw new Error('History unavailable')
        }
        for (const target of [base + '/api/preferences', base + '/api/config/accounts', address + '?stage=1',
          root + '/project-runs', root + '/instructions?stage=1', root + '/project-runs/' + own + '/export?stage=0',
          base + '/api/runs/other/project-runs?stage=0',
          base + '/api/runs/other/context']) {
          if ((await fetch(target, { headers })).status !== 401) throw new Error('Unexpected access')
        }
        send({ id: 'restricted-fixture', method: 'session/request_permission', params: { sessionId,
          toolCall: { title: 'Read', rawInput: { path: '.env.local', password: 'fixture-never-visible' } },
          options: [{ optionId: 'one', kind: 'allow_once' }, { optionId: 'all', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }] } })
      })()
      return
    }
    if (cursor && existsSync('hold-resource.flag')) {
      const timer = setInterval(() => {
        if (existsSync('hold-resource.flag')) return
        clearInterval(timer)
        if (prompt.includes('CHECK_AUTH_SCOPE')) {
          const endpoint = prompt.match(/http:\/\/127\.0\.0\.1:\d+\/api\/runs\/[\w-]+\/context\/resource%3A[\w-]+\?stage=0/)?.[0]
          if (!endpoint) throw new Error('Missing bound resource')
          void fetch(endpoint, { headers: { Authorization: 'Bearer ' + process.env.OCTODAY_CONTEXT_TOKEN } })
            .then(response => response.json()).then((doc: { content: string; access: { source: string } }) => {
              if (!doc.content.includes('Private report 231') || doc.access.source !== 'snapshot') throw new Error('Missing authenticated snapshot')
              complete()
            })
        } else if (existsSync('check-private-storage.flag')) requestPrivateStorage()
        else complete()
      }, 30)
      return
    }
    if (cursor && existsSync('check-private-storage.flag')) { requestPrivateStorage(); return }
    function requestPrivateStorage() {
      send({ id: 'private-storage', method: 'session/request_permission', params: { sessionId,
        toolCall: { title: 'Fixture', rawInput: { path: '.octoday/workbench.sqlite.key' } },
        options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'deny-once', kind: 'reject_once' }] } })
      return
    }
    if (cursor && prompt.includes('CANCEL_APPROVAL')) {
      send({ id: 'approval', method: 'session/request_permission', params: { sessionId,
        toolCall: { title: '等待撤回的授权' }, options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }] } })
      setTimeout(() => send({ method: '$/cancel_request', params: { requestId: 'approval' } }), 1000)
      return
    }
    if (!acp && prompt.includes('FIXTURE_OBSERVE_FAILURES')) {
      for (let i = 0; i < 3; i++) {
        const item = { id: 'observe-' + i + '-0', type: 'commandExecution', command: 'node check.js' }
        send({ method: 'item/started', params: { threadId: sessionId, item: { ...item, status: 'inProgress' } } })
        send({ method: 'item/completed', params: { threadId: sessionId, item: { ...item, status: 'failed' } } })
      }
      return
    }
    if (cursor && prompt.includes('FIXTURE_OBSERVE_READS') && prompt.includes('VERIFY_RESUMED_ONCE')) {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text',
        text: 'received ' + (prompt.split('VERIFY_RESUMED_ONCE').length - 1) } })
      result(id, { stopReason: 'end_turn' })
      return
    }
    if (cursor && prompt.includes('FIXTURE_OBSERVE_READS')) {
      for (let round = 0; round < 3; round++) {
        for (let n = 0; n < 5; n++) {
          const toolCallId = 'observe-' + round + '-' + n
          update({ sessionUpdate: 'tool_call', toolCallId, title: 'Read private-' + n, kind: 'read', status: 'pending' })
          update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' })
        }
      }
      return
    }
    if (holdForCancel) return
    if (!acp && prompt.includes('FIXTURE_TEXT_CONFIRMATION')) {
      send({ id: 'details', method: 'item/tool/requestUserInput', params: { title: '确认处理范围',
        questions: [{ id: 'details', question: '怎样安排页面处理顺序？', isOther: true, options: [{ label: '处理全部页面' }] }] } })
      send({ id: 'secret', method: 'item/tool/requestUserInput', params: { title: '确认测试口令',
        questions: [{ id: 'secret', question: '请输入测试口令', isSecret: true, options: [] }] } })
      return
    }
    if (prompt.includes('REQUEST_INPUT')) {
      if (cursor) {
        if (prompt.includes('FIXTURE_SCROLL_APPROVAL')) {
          update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text:
            Array.from({ length: 100 }, (_, i) => '授权前输出第 ' + i + ' 段。').join('\n\n') } })
          const timer = setInterval(() => {
            if (!existsSync('show-approval.flag')) return
            clearInterval(timer)
            requestApproval()
          }, 50)
        } else requestApproval()
        function requestApproval() {
          update({ sessionUpdate: 'tool_call', toolCallId: `tool-${turn}`, title: '读取项目资源', kind: 'read', status: 'pending' })
          send({ id: 'approval', method: 'session/request_permission', params: { sessionId, toolCall: { title: '读取项目资源' }, options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }] } })
        }
      } else {
        send({ method: 'item/started', params: { threadId: sessionId, item: { id: `tool-${turn}`, type: 'commandExecution', command: 'node --version', status: 'inProgress' } } })
        send({ id: 'approval', method: 'item/commandExecution/requestApproval', params: { threadId: sessionId, itemId: `tool-${turn}`, command: 'node --version', availableDecisions: ['accept', 'decline'] } })
      }
    } else complete()
  }
  if (method === 'turn/steer' && current) { current.prompt += params.input[0].text; result(id, { turnId: current.id }) }
  if (method === 'turn/interrupt' || method === 'session/cancel') {
    if (!acp) result(id, {})
    if (current) { current.cancelled = true; complete() }
  }
})
