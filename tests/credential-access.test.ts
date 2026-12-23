import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { requestsPrivateStorage } from '../server/executors/local/credential-access.ts'

test('本机审批识别工作台数据目录和浏览器凭据，不匹配普通工程文件或提问', () => {
  const cwd = resolve('fixture'), data = resolve(cwd, 'custom-data')
  const blocked = (command: string) => requestsPrivateStorage('session/request_permission',
    { toolCall: { rawInput: { command } } }, cwd, data)
  assert.ok(blocked('read .front-day/workbench.sqlite.key'))
  assert.ok(blocked('read ' + resolve(data, 'workbench.sqlite')))
  assert.ok(blocked('read Mozilla/Firefox/Profiles/tmp/cookies.sqlite'))
  assert.ok(requestsPrivateStorage('item/fileChange/requestApproval', { grantRoot: 'custom-data/workbench.sqlite' }, cwd, data))
  assert.ok(requestsPrivateStorage('item/permissions/requestApproval', { permissions: { fileSystem: { read: ['.octoday/workbench.sqlite'] } } }, cwd))
  assert.ok(requestsPrivateStorage('item/commandExecution/requestApproval', { command: 'read Chrome/User Data/Default/Network/Cookies' }, cwd))
  for (const cmd of ['pnpm build', 'git status', 'read server/secrets.ts', 'read fixtures/workbench.sqlite', 'read src/cookies.ts']) {
    assert.equal(blocked(cmd), false)
  }
  assert.equal(requestsPrivateStorage('cursor/ask_question', { command: '.octoday/workbench.sqlite' }, cwd), false)
})
