import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import type { Dispatch } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { harness } from './support.ts'

test('First tasks use a checked Codex read-only session, forbidding privilege escalation and project test execution', async t => {
  const fixture = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await fixture.cleanup() })
  await writeFile(join(fixture.project, 'codex-read-only.flag'), '')
  await writeFile(join(fixture.project, 'README.md'), '项目依据')
  const project = store.saveConfig('projects', { name: '只读样例', directory: fixture.project, description: '',
    testCommand: { program: process.execPath, args: ['-e', 'throw Error("不应执行项目测试")'] } })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: fixture.wrappers.codex,
    model: '', mode: 'agent', approvalMode: 'auto-approve' })
  const input: Dispatch = { requestId: randomUUID(), projectId: project.id, iterationId: null,
    engineId: engine.id, firstReadOnly: true, goal: '请检查 README.md', brief: '' }
  const signedOut = join(fixture.project, 'codex-signed-out.flag')
  await writeFile(signedOut, '')
  assert.equal((await workflow.checkNewLaunch(input)).firstReadOnlyHealth?.auth, 'required')
  await unlink(signedOut)
  const check = await workflow.checkNewLaunch(input)
  assert.equal(check.firstReadOnlyHealth?.sessionReady, true)
  assert.equal(check.firstReadOnlyHealth.auth, 'ready')
  const cursor = store.saveConfig('engines', { ...engine, name: 'Cursor', provider: 'cursor', executable: fixture.wrappers.cursor })
  const warned = { ...input, requestId: randomUUID(), engineId: cursor.id }
  const preflight = await workflow.checkNewLaunch(warned)
  assert.match(preflight.warnings.join(' '), /无法确认.*Cursor.*只读沙箱/)
  assert.equal(preflight.firstReadOnlyHealth?.sessionReady, true)
  const startedCursor = await workflow.dispatch(warned)
  await workflow.waitForCleanup()
  const cursorRun = workflow.requireRun(startedCursor.id)
  assert.equal(cursorRun.status, 'succeeded', cursorRun.error)
  assert.equal(cursorRun.approvalMode, 'auto-deny')
  assert.equal(cursorRun.stages[0].engine?.mode, 'ask')
  assert.ok(store.history(cursorRun.id, 0).some(event => event.name === '只读权限提醒'))
  assert.deepEqual(check.warnings, [])
  await assert.rejects(workflow.dispatch({ ...input, acceptance: 'test' }), /直接启动/)
  const files = await readdir(fixture.project)
  const started = await workflow.dispatch({ ...input, approvalMode: 'auto-approve' })
  assert.equal(started.approvalMode, 'auto-deny')
  assert.throws(() => workflow.updateApproval(started.id, 'auto-approve'), /禁止提升权限/)
  await workflow.waitForCleanup()
  const run = workflow.requireRun(started.id)
  assert.equal(run.status, 'succeeded', run.error)
  assert.equal(run.stages[0].engine?.mode, 'ask')
  assert.equal(run.stages[0].testCommand, null)
  assert.match(run.attempts[0][0].output ?? '', /Codex 结果/)
  assert.deepEqual(await readdir(fixture.project), files)
  assert.equal(await readFile(join(fixture.project, 'README.md'), 'utf8'), '项目依据')
})
