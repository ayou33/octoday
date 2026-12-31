import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultPreferences } from '../shared/preferences.ts'
import { isPolicyBlock } from '../shared/result-blocker.ts'
import { continuationSession } from '../shared/continuations.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { harness } from './support.ts'

const notice = 'Request blocked by Example We are unable to complete this request because it triggered restrictions on cyber content and was blocked under [Example Usage Policy](https://example.org/policy). Try a less sensitive prompt.'

test('Only standalone policy-blocked replies are recognized', () => {
  for (const text of [notice, 'Your prompt has been rejected by our content filter.', '该请求因违反安全策略已被拦截。']) {
    assert.equal(isPolicyBlock(text), true, text)
  }
  for (const text of ['> ' + notice, '日志如下\n' + notice, 'Request blocked by firewall', '无法完成任务，缺少权限',
    notice + '\n这是上一次的错误，本轮测试已通过。', 'Request blocked by content policy. The fix is in the report.',
    'Request blocked by content policy. Fixed in this release.', '请求已被安全策略拦截，现已解决。']) {
    assert.equal(isPolicyBlock(text), false, text)
  }
})

test('Policy blocks with a normal finish signal are retryable; historical notifications mislabeled as success do not enter continuation', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: '测试', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: '测试', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'ask' })
  const input = { projectId: project.id, engineId: engine.id, brief: '' }
  const { id } = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: 'FIXTURE_POLICY_BLOCK' })
  await workflow.waitForCleanup()
  const failed = workflow.requireRun(id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, 'Request blocked by the safety policy.')
  assert.equal(failed.attempts[0][0].output, undefined)
  assert.equal((store.conversationEvents(id).at(-1)?.data as { status: string }).status, 'failed')
  await writeFile(join(h.project, 'policy-recovered.flag'), '')
  await workflow.retry(id)
  await workflow.waitForCleanup()
  assert.deepEqual(workflow.requireRun(id).attempts[0].map(item => item.status), ['failed', 'succeeded'])

  const parent = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: '整理需求', start: false })
  parent.status = 'succeeded'
  parent.started = true
  parent.attempts = [[{ number: 1, status: 'succeeded', startedAt: parent.createdAt, sessionId: 'old', output: notice }]]
  store.saveRun(parent)
  assert.equal(continuationSession(parent), undefined)
  const handoff = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: '核对需求', start: false,
    continuation: { parentId: parent.id, mode: 'handoff' } })
  const preview = await workflow.previewPrompt(handoff.id, 0)
  assert.doesNotMatch(preview.text, /Request blocked|Example Usage Policy|已完成：整理需求/)
  assert.match(preview.text, /上轮请求受阻/)
  await assert.rejects(workflow.readContext(handoff.id, 0, 'output:0:1'), /找不到关联的上下文条目/)
  for (const text of ['保留正常草稿', notice]) {
    const turn = store.append(parent, 'turn', 'started', { text: parent.goal }).seq
    store.append(parent, 'turn', 'finished', { turn, status: 'succeeded', text })
  }
  const child = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: '核对需求', start: false,
    continuation: { parentId: parent.id, mode: 'auto' } })
  const { text } = await workflow.previewPrompt(child.id, 0)
  assert.doesNotMatch(text, /Request blocked|Example Usage Policy/)
  assert.match(text, /保留正常草稿/)
  assert.match(text, /整理需求/)
  await assert.rejects(workflow.readContext(child.id, 0, 'output:0:1'), /找不到关联的上下文条目/)
})
