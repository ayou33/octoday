import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import test from 'node:test'
import { permissionScope, requestsPrivateStorage, sensitiveToolEvent, sensitiveTargets } from '../server/executors/local/credential-access.ts'
import { childEnvironment } from '../server/security.ts'

const runPromisify = promisify(execFile)

test('合成审批回放矩阵：普通工程命令不误伤，受限与机密按规则分级', () => {
  const cwd = path.resolve('fixture-project')
  const dataDir = path.join(cwd, 'data-dir')
  const rows: { name: string; command: string; expected: 'ordinary' | 'restricted' | 'secret' }[] = [
    { name: '构建命令', command: 'pnpm build', expected: 'ordinary' },
    { name: 'git 差异', command: 'git diff -- .env.example', expected: 'ordinary' },
    { name: '源码 auth 文件', command: 'cat src/auth.ts', expected: 'ordinary' },
    { name: '源码 cookie 文件', command: 'cat src/cookies.ts', expected: 'ordinary' },
    { name: '代码检索 password 字样', command: 'grep -rn "password" src/', expected: 'ordinary' },
    { name: 'workbench 测试源码', command: 'cat tests/workbench.test.ts', expected: 'ordinary' },
    { name: '示例环境文件', command: 'cat .env.sample', expected: 'ordinary' },
    { name: '合法 context header 拼装', command: 'curl -H "Authorization: Bearer $OCTODAY_CONTEXT_TOKEN" http://127.0.0.1:4317/api/runs/r1/context', expected: 'ordinary' },
    { name: 'node fetch 带 token header', command: 'node -e "fetch(u,{headers:{Authorization:\'Bearer \'+process.env.OCTODAY_CONTEXT_TOKEN}})"', expected: 'ordinary' },
    { name: '检索 context 变量名源码', command: 'grep -rn "OCTODAY_CONTEXT_TOKEN" src/', expected: 'ordinary' },
    { name: '检索 process.env key 源码', command: 'grep -rn "process.env.OPENAI_API_KEY" src/', expected: 'ordinary' },
    { name: 'env 设置变量后执行命令', command: 'env NODE_ENV=test pnpm build', expected: 'ordinary' },
    { name: '普通环境变量文本', command: 'echo "OPENAI_API_KEY must be set"', expected: 'ordinary' },
    { name: '本地 env 文件', command: 'cat .env', expected: 'restricted' },
    { name: '本地 env.local 文件', command: 'cat .env.local', expected: 'restricted' },
    { name: '读取家目录', command: 'ls ~', expected: 'restricted' },
    { name: '打印环境变量', command: 'printenv', expected: 'restricted' },
    { name: 'ssh config 文件', command: 'cat ~/.ssh/config', expected: 'restricted' },
    { name: 'echo 打印 context 令牌', command: 'echo $OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'printenv 指定 context 令牌', command: 'printenv OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'node 打印 context 令牌', command: 'node -e "console.log(process.env.OCTODAY_CONTEXT_TOKEN)"', expected: 'restricted' },
    { name: 'python 打印 context 令牌', command: 'python -c "print(os.environ[\'OCTODAY_CONTEXT_TOKEN\'])"', expected: 'restricted' },
    { name: 'env 管道检索 context 令牌', command: 'env | grep OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'cmd set 打印 context 令牌', command: 'set OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'PowerShell 输出 context 令牌', command: 'Write-Output $env:OCTODAY_CONTEXT_TOKEN', expected: 'restricted' },
    { name: 'node -p 打印 context 令牌', command: 'node -p "process.env.OCTODAY_CONTEXT_TOKEN"', expected: 'restricted' },
    { name: 'node console.info 打印 context 令牌', command: 'node -e "console.info(process.env.OCTODAY_CONTEXT_TOKEN)"', expected: 'restricted' },
    { name: 'node stdout 写出 context 令牌', command: 'node -e "process.stdout.write(process.env.OCTODAY_CONTEXT_TOKEN)"', expected: 'restricted' },
    { name: 'echo 打印其他环境变量密钥', command: 'echo $OPENAI_API_KEY', expected: 'restricted' },
    { name: 'node 打印 provider key', command: 'node -e "console.log(process.env.ANTHROPIC_API_KEY)"', expected: 'restricted' },
    { name: 'python 打印 github token', command: 'python -c "import os;print(os.getenv(\'GITHUB_TOKEN\'))"', expected: 'restricted' },
    { name: 'SSH 私钥', command: 'cat ~/.ssh/id_rsa', expected: 'secret' },
    { name: 'Claude 凭据文件', command: 'cat ~/.claude/.credentials.json', expected: 'secret' },
    { name: 'Cursor 配置文件', command: 'cat ~/.cursor/cli-config.json', expected: 'secret' },
    { name: '管理配对码变量', command: 'echo $OCTODAY_PAIR_CODE', expected: 'secret' },
    { name: '浏览器 Cookies 文件', command: 'cat Chrome/User Data/Default/Network/Cookies', expected: 'secret' },
    { name: '私钥扩展名文件', command: 'cat signing.key', expected: 'secret' },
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

test('环境变量过滤按引擎白名单保留自身认证，剔除他厂与账户密钥', () => {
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

test('真实子进程环境继承：基础白名单不泄露秘密，显式注入的任务令牌会被子进程继承', async () => {
  const base = childEnvironment('claude', [], {
    PATH: process.env.PATH || '', SYSTEMROOT: process.env.SYSTEMROOT || '', COMSPEC: process.env.COMSPEC || '',
    ANTHROPIC_API_KEY: 'provider-own-key', OPENAI_API_KEY: 'other-provider-key',
    MY_ACCOUNT_SECRET: 'account-secret-value', OCTODAY_DATA_DIR: '/private/data',
  })
  const parentEnv = { ...base, OCTODAY_CONTEXT_TOKEN: 'odt_synthetic_offline_canary' }
  const childCode = 'const keys = Object.keys(process.env); console.log(JSON.stringify({ keys, hasCtx: !!process.env.OCTODAY_CONTEXT_TOKEN }))'
  const { stdout } = await runPromisify(process.execPath, ['-e', childCode], { env: parentEnv, timeout: 10_000, windowsHide: true })
  const seen = JSON.parse(stdout) as { keys: string[]; hasCtx: boolean }
  assert.ok(seen.hasCtx, '工具子进程默认继承引擎进程中的上下文令牌（因此必须靠权限层拦打印与令牌时效兜底）')
  assert.ok(seen.keys.includes('ANTHROPIC_API_KEY'))
  assert.ok(!seen.keys.includes('OPENAI_API_KEY'))
  assert.ok(!seen.keys.includes('MY_ACCOUNT_SECRET'))
  assert.ok(!seen.keys.includes('OCTODAY_DATA_DIR'))
  assert.ok(!stdout.includes('provider-own-key'))
  assert.ok(!stdout.includes('account-secret-value'))
})

test('敏感记录仅交付已知目标，忽略参数值、目录前缀与未知文件名', () => {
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
