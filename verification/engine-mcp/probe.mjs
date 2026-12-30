// Read-only, isolated probe of locally installed engine CLIs and native adapters.
// Uses temporary HOME/config/project directories, strips credential variables and
// never prints raw protocol output, server names from user profiles or auth URLs.
import crossSpawn from 'cross-spawn'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineGuides, engineProviders } from '../../shared/engines.ts'
import { findExecutable } from '../../server/executors/local/discovery.ts'
import { claudeExecutable } from '../../server/executors/local/auth.ts'
import { createClaudeAdapter, parseClaudeAcp, parseClaudeList, claudeList } from '../../server/executors/local/claude-mcp.ts'
import { cursorAdapter, parseCursorMcp } from '../../server/executors/local/cursor-mcp.ts'
import { createCodexAdapter } from '../../server/executors/local/codex-mcp.ts'
import { acpTransport } from '../../server/executors/local/transports/acp.ts'
import { engineLaunch } from '../../server/executors/local/discovery.ts'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const fixture = join(scriptDir, 'mcp-fixture.mjs')
const realEnv = { ...process.env }
const realHome = homedir()
const root = await mkdtemp(join(tmpdir(), 'octoday-engine-mcp-probe-'))
const dirs = {
  home: join(root, 'home'), appdata: join(root, 'appdata'), localappdata: join(root, 'localappdata'),
  codexHome: join(root, 'codex-home'), claudeConfig: join(root, 'claude-config'), cursorConfig: join(root, 'cursor-config'),
  xdgConfig: join(root, 'xdg-config'), xdgData: join(root, 'xdg-data'), xdgState: join(root, 'xdg-state'), xdgCache: join(root, 'xdg-cache'),
  empty: join(root, 'project-empty'), claudeApproval: join(root, 'project-claude-approval'),
  claudeAllowed: join(root, 'project-claude-allowed'), claudeAllEnabled: join(root, 'project-claude-all-enabled'),
  cursor: join(root, 'project-cursor'),
  codexTrusted: join(root, 'project-codex-trusted'), codexUntrusted: join(root, 'project-codex-untrusted'),
}
for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true })

const result = { date: new Date().toISOString(), platform: process.platform, node: process.version, discovery: {}, claude: {}, cursor: {}, codex: {}, acp: {} }

// Discover with the real environment before isolating child processes.
const probeEngine = provider => ({ id: `probe-${provider}`, name: provider, provider, executable: '', model: '', mode: 'agent' })
for (const provider of engineProviders) {
  const found = await findExecutable(probeEngine(provider), true)
  result.discovery[provider] = found ? { found: true, name: found.split(/[\\/]/).pop() } : { found: false }
}
const adapterPath = await findExecutable(probeEngine('claude'), true)
const claudeCli = adapterPath ? await claudeExecutable(adapterPath, []) : null
const cursorCli = await findExecutable(probeEngine('cursor'), true)
const codexCli = await findExecutable(probeEngine('codex'), true)

// Isolate both this process (for native adapter helpers) and spawned CLIs.
const isolated = { ...realEnv }
for (const key of Object.keys(isolated)) {
  if (/(?:API_?KEY|TOKEN|PASSWORD|PASSWD|SECRET|CREDENTIAL|COOKIE|AUTHORIZATION)/i.test(key)) delete isolated[key]
}
Object.assign(isolated, {
  HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.appdata, LOCALAPPDATA: dirs.localappdata,
  XDG_CONFIG_HOME: dirs.xdgConfig, XDG_DATA_HOME: dirs.xdgData, XDG_STATE_HOME: dirs.xdgState, XDG_CACHE_HOME: dirs.xdgCache,
  CODEX_HOME: dirs.codexHome, CLAUDE_CONFIG_DIR: dirs.claudeConfig, CURSOR_CONFIG_DIR: dirs.cursorConfig,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', NO_COLOR: '1', FORCE_COLOR: '0',
  ...(claudeCli ? { CLAUDE_CODE_EXECUTABLE: claudeCli } : {}),
})
for (const key of Object.keys(process.env)) if (!(key in isolated)) delete process.env[key]
Object.assign(process.env, isolated)

const timeoutMs = Number(process.env.PROBE_TIMEOUT_MS ?? 45_000)
function run(program, args, cwd, options = {}) {
  return new Promise(resolve => {
    const started = performance.now()
    const child = crossSpawn(program, args, { cwd, env: options.env ?? isolated, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      if (process.platform === 'win32' && child.pid) crossSpawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      else child.kill('SIGKILL')
    }, options.timeout ?? timeoutMs)
    child.stdout.setEncoding('utf8').on('data', text => { stdout = (stdout + text).slice(-16_000) })
    child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-8_000) })
    child.once('error', error => { clearTimeout(timer); resolve({ code: null, error: error.code ?? 'spawn_error', timedOut, stdout, stderr, ms: Math.round(performance.now() - started) }) })
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, timedOut, stdout, stderr, ms: Math.round(performance.now() - started) }) })
  })
}
const knownIds = new Set(['fixture-safe', 'project-fixture'])
const safeServers = servers => servers.map(item => ({
  id: knownIds.has(item.id) ? item.id : '<other>', status: item.status, auth: item.auth,
  authorization: item.authorization, tools: item.tools, acpStatus: item.acpStatus, acpOnly: item.acpOnly,
}))
const summarizeReport = (report, extra = {}) => ({
  servers: safeServers(report.servers ?? []), incomplete: report.incomplete, inventory: report.inventory,
  listError: report.listError, loginIssue: report.loginIssue,
  trust: report.trust && { state: report.trust.state, evidence: report.trust.evidence, approvalPending: report.trust.approvalPending,
    projectConfig: report.trust.projectConfig, error: report.trust.error },
  claude: report.claude, ...extra,
})
const errorClass = error => {
  const code = error?.errorCode ?? error?.code
  if (code === undefined) return { name: error?.name ?? 'Error' }
  return { code: String(code).slice(0, 80) }
}

// Synthetic project configurations (isolated temporary directories only).
const fixtureServer = { command: process.execPath, args: [fixture] }
await writeFile(join(dirs.claudeApproval, '.mcp.json'), JSON.stringify({ mcpServers: { 'fixture-safe': { type: 'stdio', ...fixtureServer } } }))
await writeFile(join(dirs.claudeAllowed, '.mcp.json'), JSON.stringify({ mcpServers: { 'fixture-safe': { type: 'stdio', ...fixtureServer } } }))
await mkdir(join(dirs.claudeAllowed, '.claude'), { recursive: true })
await writeFile(join(dirs.claudeAllowed, '.claude', 'settings.local.json'), JSON.stringify({ enabledMcpjsonServers: ['fixture-safe'] }))
await writeFile(join(dirs.claudeAllEnabled, '.mcp.json'), JSON.stringify({ mcpServers: { 'fixture-safe': { type: 'stdio', ...fixtureServer } } }))
await mkdir(join(dirs.claudeAllEnabled, '.claude'), { recursive: true })
await writeFile(join(dirs.claudeAllEnabled, '.claude', 'settings.local.json'), JSON.stringify({ enableAllProjectMcpServers: true }))
await mkdir(join(dirs.cursor, '.cursor'), { recursive: true })
await writeFile(join(dirs.cursor, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { 'fixture-safe': fixtureServer } }))
const tomlString = value => JSON.stringify(value)
for (const dir of [dirs.codexTrusted, dirs.codexUntrusted]) {
  await mkdir(join(dir, '.codex'), { recursive: true })
  await writeFile(join(dir, '.codex', 'config.toml'), `[mcp_servers.project-fixture]\ncommand = ${tomlString(process.execPath)}\nargs = [${tomlString(fixture)}]\n`)
}
await writeFile(join(dirs.codexHome, 'config.toml'), [
  `[mcp_servers.fixture-safe]`, `command = ${tomlString(process.execPath)}`, `args = [${tomlString(fixture)}]`, '',
  `[projects.${tomlString(dirs.codexTrusted)}]`, `trust_level = "trusted"`, '',
].join('\n'))

// --- Claude Code ---
if (claudeCli && adapterPath) {
  const version = await run(claudeCli, ['--version'], dirs.empty, { timeout: 20_000 })
  result.claude.version = version.code === 0 ? version.stdout.trim().split(/\r?\n/)[0].slice(0, 80) : { code: version.code, error: version.error }
  const help = await run(claudeCli, ['mcp', 'list', '--help'], dirs.empty, { timeout: 20_000 })
  result.claude.help = { code: help.code, pendingApproval: /Pending\s+approval/i.test(help.stdout), notChecked: /Not\s+checked/i.test(help.stdout) }
  const auth = await run(claudeCli, ['auth', 'status'], dirs.empty, { timeout: 20_000 })
  let loggedIn
  try { loggedIn = JSON.parse(auth.stdout).loggedIn } catch { /* not JSON in this release */ }
  result.claude.authStatus = { code: auth.code, json: loggedIn === true || loggedIn === false, loggedIn: loggedIn === true ? true : loggedIn === false ? false : undefined }
  const emptyList = await claudeList(adapterPath, dirs.empty, []).then(report => summarizeReport(report), error => ({ error: errorClass(error) }))
  result.claude.empty = emptyList
  const approval = await claudeList(adapterPath, dirs.claudeApproval, []).then(report => summarizeReport(report), error => ({ error: errorClass(error) }))
  result.claude.configuredPending = approval
  const allowed = await claudeList(adapterPath, dirs.claudeAllowed, []).then(report => summarizeReport(report), error => ({ error: errorClass(error) }))
  result.claude.configuredAllowed = allowed
  const allEnabled = await claudeList(adapterPath, dirs.claudeAllEnabled, []).then(report => summarizeReport(report), error => ({ error: errorClass(error) }))
  result.claude.configuredAllEnabled = allEnabled
  const rawPreview = await run(claudeCli, ['mcp', 'list'], dirs.empty, { timeout: timeoutMs })
  result.claude.emptyDirect = { code: rawPreview.code, parsed: summarizeReport(parseClaudeList(rawPreview.stdout)) }
} else {
  result.claude.skipped = { adapter: !!adapterPath, cli: !!claudeCli }
}

// --- Cursor ---
if (cursorCli) {
  const version = await run(cursorCli, ['--version'], dirs.empty, { timeout: 20_000 })
  result.cursor.version = version.code === 0 ? version.stdout.trim().split(/\r?\n/)[0].slice(0, 80) : { code: version.code, error: version.error }
  const status = await run(cursorCli, ['status'], dirs.empty, { timeout: 20_000 })
  const statusLines = `${status.stdout}\n${status.stderr}`.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/).map(line => line.trim())
  const ready = status.code === 0 && statusLines.some(line => /^(?:(?:you are(?: currently)? )?(?:logged in|authenticated)\b|login successful\b|(?:status|authentication):\s*(?:authenticated|logged in)\b)/i.test(line))
  const signedOut = statusLines.some(line => /^(?:(?:you are(?: currently)? )?not (?:logged in|authenticated)\b|(?:status:\s*)?unauthenticated\b|(?:log ?in|authentication) required\b)/i.test(line))
  result.cursor.status = { code: status.code, ready, signedOut }
  for (const [name, flag] of [['help', ['mcp', '--help']], ['listHelp', ['mcp', 'list', '--help']], ['loginHelp', ['mcp', 'login', '--help']]]) {
    const out = await run(cursorCli, flag, dirs.empty, { timeout: 20_000 })
    result.cursor[name] = { code: out.code, lines: out.stdout.split(/\r?\n/).filter(Boolean).length }
  }
  const context = directory => ({ engine: { id: 'cursor-probe', name: 'Cursor', provider: 'cursor', executable: cursorCli, model: '', mode: 'agent' }, program: cursorCli, directory, excludeEnv: [], signal: new AbortController().signal })
  result.cursor.empty = await cursorAdapter.list(context(dirs.empty)).then(report => summarizeReport(report), error => ({ error: errorClass(error) }))
  result.cursor.configured = await cursorAdapter.list(context(dirs.cursor)).then(report => summarizeReport(report), error => ({ error: errorClass(error) }))
  const direct = await run(cursorCli, ['mcp', 'list'], dirs.empty, { timeout: timeoutMs })
  result.cursor.emptyDirect = { code: direct.code, parsed: direct.code === 0 ? (() => { try { return parseCursorMcp(direct.stdout).map(item => ({ id: knownIds.has(item.id) ? item.id : '<other>', status: item.status })) } catch (error) { return { error: errorClass(error) } } })() : undefined }
} else result.cursor.skipped = true

// --- Codex ---
if (codexCli) {
  const version = await run(codexCli, ['--version'], dirs.empty, { timeout: 20_000 })
  result.codex.version = version.code === 0 ? version.stdout.trim().split(/\r?\n/)[0].slice(0, 80) : { code: version.code, error: version.error }
  for (const [name, args] of [['mcpHelp', ['mcp', '--help']], ['mcpListHelp', ['mcp', 'list', '--help']], ['loginStatus', ['login', 'status']]]) {
    const out = await run(codexCli, args, dirs.empty, { timeout: 20_000 })
    result.codex[name] = { code: out.code, lines: out.stdout.split(/\r?\n/).filter(Boolean).length, stderrLines: out.stderr.split(/\r?\n/).filter(Boolean).length }
  }
  const cliEmpty = await run(codexCli, ['mcp', 'list'], dirs.empty, { timeout: timeoutMs })
  result.codex.cliEmpty = { code: cliEmpty.code, stdoutLines: cliEmpty.stdout.split(/\r?\n/).filter(Boolean).length, mentionsFixture: cliEmpty.stdout.includes('fixture-safe') }
  const cliTrusted = await run(codexCli, ['mcp', 'list'], dirs.codexTrusted, { timeout: timeoutMs })
  result.codex.cliTrusted = { code: cliTrusted.code, stdoutLines: cliTrusted.stdout.split(/\r?\n/).filter(Boolean).length,
    mentionsFixture: cliTrusted.stdout.includes('fixture-safe'), mentionsProject: cliTrusted.stdout.includes('project-fixture') }
  const engine = { id: 'codex-probe', name: 'Codex', provider: 'codex', executable: codexCli, model: '', mode: 'ask' }
  for (const [name, directory] of [['empty', dirs.empty], ['trusted', dirs.codexTrusted], ['untrusted', dirs.codexUntrusted]]) {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    const adapter = createCodexAdapter(async () => {}, 5_000)
    try {
      const report = await adapter.list({ engine, program: codexCli, directory, excludeEnv: [], signal })
      result.codex[name] = summarizeReport(report)
    } catch (error) {
      result.codex[name] = { error: errorClass(error) }
    } finally {
      controller.abort()
      await adapter.close?.().catch(() => {})
    }
  }
} else result.codex.skipped = true

// --- ACP session probes (no prompt except Claude local /mcp) ---
async function probeAcp(provider, program, directory, { prompt, capabilities = {}, expectAdapter } = {}) {
  const signal = AbortSignal.timeout(35_000)
  let output = ''
  let sessionId = ''
  const rpc = acpTransport.connect(engineLaunch(provider, program, directory, []), engineGuides[provider].args, (method, params, id) => {
    if (id !== undefined) { rpc.unsupported(id); return }
    if (method !== 'session/update' || !sessionId || params.sessionId !== sessionId) return
    const update = params.update && typeof params.update === 'object' ? params.update : {}
    if (update.sessionUpdate === 'agent_message_chunk' && output.length < 64_000) {
      const content = update.content && typeof update.content === 'object' ? update.content : {}
      if (typeof content.text === 'string') output += content.text
    }
  }, () => {})
  const stop = () => { void rpc.close() }
  signal.addEventListener('abort', stop, { once: true })
  const stage = { stage: 'initialize' }
  try {
    const init = await acpTransport.initialize(rpc, engineGuides[provider].name, capabilities)
    const info = init.agentInfo && typeof init.agentInfo === 'object' ? init.agentInfo : {}
    stage.adapter = typeof info.name === 'string' ? { name: info.name, version: typeof info.version === 'string' ? info.version : undefined,
      verified: !expectAdapter || (info.name === expectAdapter.name && info.version === expectAdapter.version) } : { present: false }
    stage.stage = 'session'
    const session = await rpc.call('session/new', { cwd: directory, mcpServers: [] }, 25_000)
    sessionId = typeof session.sessionId === 'string' ? session.sessionId : ''
    if (!sessionId) return { ...stage, sessionId: false }
    if (prompt) {
      stage.stage = 'prompt'
      const end = await rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, 25_000)
      stage.stopReason = typeof end.stopReason === 'string' ? end.stopReason : undefined
      const parsed = provider === 'claude' ? parseClaudeAcp(output) : undefined
      stage.outputLength = output.length
      if (parsed) stage.parsed = { incomplete: parsed.incomplete, servers: safeServers(parsed.servers) }
    }
    stage.ok = true
    return stage
  } catch (error) {
    const code = error?.code ?? error?.errorCode
    const message = typeof error?.message === 'string' ? error.message : ''
    return { ...stage, failedAt: stage.stage, code: code === undefined ? undefined : String(code),
      name: error?.name,
      trustRequired: provider === 'cursor' && code === -32600 && /Workspace Trust Required/i.test(message),
      authRequired: code === -32000 || /Authentication required|needs authentication|not logged in/i.test(message) }
  } finally {
    signal.removeEventListener('abort', stop)
    await rpc.close().catch(() => {})
  }
}
if (cursorCli) result.acp.cursor = await probeAcp('cursor', cursorCli, dirs.empty)
if (claudeCli && adapterPath) {
  result.acp.claude = await probeAcp('claude', adapterPath, dirs.empty,
    { prompt: '/mcp', capabilities: { elicitation: { url: {} } }, expectAdapter: { name: '@agentclientprotocol/claude-agent-acp', version: '0.118.1' } })
  result.acp.claudeConfigured = await probeAcp('claude', adapterPath, dirs.claudeApproval,
    { prompt: '/mcp', capabilities: { elicitation: { url: {} } }, expectAdapter: { name: '@agentclientprotocol/claude-agent-acp', version: '0.118.1' } })
}

console.log(JSON.stringify(result, null, 2))
await rm(root, { recursive: true, force: true, maxRetries: 5 })
