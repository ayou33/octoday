import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import test from 'node:test'
import { permissionScope, requestsPrivateStorage, sensitiveToolEvent, sensitiveTargets } from '../server/executors/local/credential-access.ts'
import { childEnvironment } from '../server/security.ts'

const runPromisify = promisify(execFile)

test('Synthetic approval replay matrix: ordinary engineering commands are not flagged, restricted and secret commands are classified by rule', () => {
  const cwd = path.resolve('fixture-project')
  const dataDir = path.join(cwd, 'data-dir')
  const rows: { name: string; command: string; expected: 'ordinary' | 'restricted' | 'secret' }[] = [
    { name: 'build command', command: 'pnpm build', expected: 'ordinary' },
    { name: 'git diff', command: 'git diff -- .env.example', expected: 'ordinary' },
    { name: 'source auth file', command: 'cat src/auth.ts', expected: 'ordinary' },
    { name: 'source cookie file', command: 'cat src/cookies.ts', expected: 'ordinary' },
    { name: 'code search for password literal', command: 'grep -rn "password" src/', expected: 'ordinary' },
    { name: 'workbench test source', command: 'cat tests/workbench.test.ts', expected: 'ordinary' },
    { name: 'example environment file', command: 'cat .env.sample', expected: 'ordinary' },
    { name: 'valid context header assembly', command: 'curl -H "Authorization: Bearer $OCTODAY_CONTEXT_TOKEN" http://127.0.0.1:4317/api/runs/r1/context', expected: 'ordinary' },
    { name: 'node fetch with token header', command: 'node -e "fetch(u,{headers:{Authorization:\'Bearer \'+process.env.OCTODAY_CONTEXT_TOKEN}})"', expected: 'ordinary' },
    { name: 'search source for context variable name', command: 'grep -rn "OCTODAY_CONTEXT_TOKEN" src/', expected: 'ordinary' },
    { name: 'search source for process.env key', command: 'grep -rn "process.env.OPENAI_API_KEY" src/', expected: 'ordinary' },
    { name: 'env sets variable then runs command', command: 'env NODE_ENV=test pnpm build', expected: 'ordinary' },
    { name: 'plain environment variable text', command: 'echo "OPENAI_API_KEY must be set"', expected: 'ordinary' },
    { name: 'local env file', command: 'cat .env', expected: 'restricted' },
    { name: 'local env.local file', command: 'cat .env.local', expected: 'restricted' },
    { name: 'read home directory', command: 'ls ~', expected: 'restricted' },
    { name: 'print environment variables', command: 'printenv', expected: 'restricted' },
    { name: 'ssh config file', command: 'cat ~/.ssh/config', expected: 'restricted' },
    { name: 'echo prints context token', command: 'echo $OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'printenv for context token', command: 'printenv OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'node prints context token', command: 'node -e "console.log(process.env.OCTODAY_CONTEXT_TOKEN)"', expected: 'restricted' },
    { name: 'python prints context token', command: 'python -c "print(os.environ[\'OCTODAY_CONTEXT_TOKEN\'])"', expected: 'restricted' },
    { name: 'env piped to grep for context token', command: 'env | grep OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'cmd set prints context token', command: 'set OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'PowerShell outputs context token', command: 'Write-Output $env:OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'node -p prints context token', command: 'node -p "process.env.OCTODAY_CONTEXT_TOKEN"', expected: 'restricted' },
    { name: 'node console.info prints context token', command: 'node -e "console.info(process.env.OCTODAY_CONTEXT_TOKEN)"', expected: 'restricted' },
    { name: 'node writes context token to stdout', command: 'node -e "process.stdout.write(process.env.OCTODAY_CONTEXT_TOKEN)"', expected: 'restricted' },
    { name: 'echo prints another environment secret', command: 'echo $OPENAI_API_KEY', expected: 'restricted' },
    { name: 'node prints provider key', command: 'node -e "console.log(process.env.ANTHROPIC_API_KEY)"', expected: 'restricted' },
    { name: 'python prints github token', command: 'python -c "import os;print(os.getenv(\'GITHUB_TOKEN\'))"', expected: 'restricted' },
    { name: 'SSH private key', command: 'cat ~/.ssh/id_rsa', expected: 'secret' },
    { name: 'Claude credentials file', command: 'cat ~/.claude/.credentials.json', expected: 'secret' },
    { name: 'Cursor config file', command: 'cat ~/.cursor/cli-config.json', expected: 'secret' },
    { name: 'admin pairing code variable', command: 'echo $OCTODAY_PAIR_CODE', expected: 'secret' },
    { name: 'browser Cookies file', command: 'cat Chrome/User Data/Default/Network/Cookies', expected: 'secret' },
    { name: 'private key extension file', command: 'cat signing.key', expected: 'secret' },
  ]
  for (const row of rows) {
    assert.equal(permissionScope('item/commandExecution/requestApproval', { command: row.command }, cwd, dataDir), row.expected, row.name)
  }

  assert.ok(requestsPrivateStorage('session/request_permission', { toolCall: { rawInput: { command: 'cat ' + path.join(dataDir, 'workbench.sqlite') } } }, cwd, dataDir))
  assert.ok(requestsPrivateStorage('session/request_permission', { toolCall: { rawInput: { command: 'cat ' + path.join(dataDir, 'workbench.sqlite.key') } } }, cwd, dataDir))
  assert.ok(!requestsPrivateStorage('session/request_permission', { toolCall: { rawInput: { command: 'cat docs/notes.md' } } }, cwd, dataDir))

  const hidden = new Set<string>()
  assert.equal(sensitiveToolEvent(hidden, 'session/update', { update: { sessionUpdate: 'tool_call', toolCallId: 't-secret', command: 'cat .ssh/id_rsa' } }, cwd, dataDir), true)
  assert.equal(sensitiveToolEvent(hidden, 'session/update', { update: { sessionUpdate: 'tool_call_update', toolCallId: 't-secret', status: 'completed' } }, cwd, dataDir), true)
  assert.equal(sensitiveToolEvent(hidden, 'session/update', { update: { sessionUpdate: 'tool_call', toolCallId: 't-ok', title: 'git status' } }, cwd, dataDir), false)
})

test('Environment filtering keeps own credentials per engine allowlist and removes other providers and account secrets', () => {
  const source = {
    PATH: '/usr/bin', HTTPS_PROXY: 'http://proxy', HOME: '/home/u',
    CURSOR_API_KEY: 'cursor-key', ANTHROPIC_API_KEY: 'anthropic-key', OPENAI_API_KEY: 'openai-key',
    MY_ACCOUNT_SECRET: 'account-secret', AWS_SECRET_ACCESS_KEY: 'aws-secret',
    OCTODAY_CONTEXT_TOKEN: 'ctx-token', OCTODAY_DATA_DIR: '/private/data', FRONT_DAY_ADMIN_KEY: 'admin-key',
    COOKIE_JAR_TOKEN: 'cookie-token',
  }
  const cursorEnv = childEnvironment('cursor', ['my_account_secret'], source)
  assert.equal(cursorEnv.PATH, '/usr/bin')
  assert.equal(cursorEnv.CURSOR_API_KEY, 'cursor-key')
  assert.equal(cursorEnv.ANTHROPIC_API_KEY, undefined)
  assert.equal(cursorEnv.OPENAI_API_KEY, undefined)
  assert.equal(cursorEnv.MY_ACCOUNT_SECRET, undefined)
  assert.equal(cursorEnv.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(cursorEnv.OCTODAY_CONTEXT_TOKEN, undefined)
  assert.equal(cursorEnv.OCTODAY_DATA_DIR, undefined)
  assert.equal(cursorEnv.COOKIE_JAR_TOKEN, undefined)

  const claudeEnv = childEnvironment('claude', [], source)
  assert.equal(claudeEnv.ANTHROPIC_API_KEY, 'anthropic-key')
  assert.equal(claudeEnv.CURSOR_API_KEY, undefined)
})

test('Real child process environment inheritance: the base allowlist leaks no secrets and an explicitly injected task token is inherited by the child', async () => {
  const base = childEnvironment('claude', [], {
    PATH: process.env.PATH || '', SYSTEMROOT: process.env.SYSTEMROOT || '', COMSPEC: process.env.COMSPEC || '',
    ANTHROPIC_API_KEY: 'provider-own-key', OPENAI_API_KEY: 'other-provider-key',
    MY_ACCOUNT_SECRET: 'account-secret-value', OCTODAY_DATA_DIR: '/private/data',
  })
  const parentEnv = { ...base, OCTODAY_CONTEXT_TOKEN: 'odt_synthetic_offline_canary' }
  const childCode = 'const keys = Object.keys(process.env); console.log(JSON.stringify({ keys, hasCtx: !!process.env.OCTODAY_CONTEXT_TOKEN }))'
  const { stdout } = await runPromisify(process.execPath, ['-e', childCode], { env: parentEnv, timeout: 10_000, windowsHide: true })
  const seen = JSON.parse(stdout) as { keys: string[]; hasCtx: boolean }
  assert.ok(seen.hasCtx, 'Tool child processes inherit the context token from the engine process by default (so the permission layer must block printing and token expiry is the fallback)')
  assert.ok(seen.keys.includes('ANTHROPIC_API_KEY'))
  assert.ok(!seen.keys.includes('OPENAI_API_KEY'))
  assert.ok(!seen.keys.includes('MY_ACCOUNT_SECRET'))
  assert.ok(!seen.keys.includes('OCTODAY_DATA_DIR'))
  assert.ok(!stdout.includes('provider-own-key'))
  assert.ok(!stdout.includes('account-secret-value'))
})

test('Sensitive records deliver only known targets, ignoring argument values, directory prefixes, and unknown file names', () => {
  assert.deepEqual(sensitiveTargets({ command: 'echo $env:OCTODAY_CONTEXT_TOKEN' }), ['OCTODAY_CONTEXT_TOKEN', 'environment'])
  assert.deepEqual(sensitiveTargets({ permissions: { fileSystem: {
    read: ['/private/project/.env.local', '/private/.aws/credentials'], write: ['/private/.env.local'],
  } } }), ['.env.local', '.aws/credentials', '.aws'])
  assert.deepEqual(sensitiveTargets({ command: ['cat', '/private/User Data/Default/Network/Cookies'] }), ['browserCookies'])
  assert.deepEqual(sensitiveTargets({ toolCall: { rawInput: { path: '/private/hidden.pem', password: 'private' } } }), ['certificate'])
  assert.deepEqual(sensitiveTargets({ command: 'printenv PRIVATE_VALUE' }), ['environment'])
  assert.deepEqual(sensitiveTargets({ command: 'cat ~/.claude/.credentials.json ~/.cursor/cli-config.json' }),
    ['.claude/.credentials.json', '.cursor/cli-config.json'])
  assert.deepEqual(sensitiveTargets({ toolCall: { rawInput: { path: '/private/custom' } } }), [])
})
