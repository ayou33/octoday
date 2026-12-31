import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isImplementation, proposalApproval, proposalBody } from '../shared/proposal.ts'
import { splitHandoff } from '../shared/continuations.ts'
import { toInteraction } from '../server/executors/local/interactions.ts'
import { codexTransport } from '../server/executors/local/transports/codex.ts'
import { publicRun } from '../server/http/respond.ts'
import type { Run } from '../shared/contracts.ts'

test('Native plan approval reuses the original reply; permission requests cannot pose as plans', () => {
  const native = toInteraction('Cursor', 'cursor/create_plan', { plan: '# 实施', name: '优化' }, '1')!
  assert.ok(proposalApproval(native.interaction))
  assert.equal(native.auto, undefined)
  for (const choice of ['accepted', 'rejected']) {
    assert.deepEqual(native.answer({ choice }), { outcome: { outcome: choice } })
  }
  const ordinary = toInteraction('ACP', 'session/request_permission', {
    options: [{ optionId: 'accepted' }, { optionId: 'rejected' }], toolCall: { title: '请求权限' },
  }, '2')!
  assert.equal(proposalApproval(ordinary.interaction), false)
  assert.ok(proposalApproval({ ...native.interaction, purpose: undefined }))
})

test('Only a complete standalone plan enters implementation interaction; a trailing handoff summary is allowed', () => {
  const plan = '<octoday-plan>\n## 步骤\n1. 核对\n</octoday-plan>'
  const handoff = '<octoday-handoff>{"changes":"分析","constraints":"","files":"","verification":""}</octoday-handoff>'
  assert.equal(proposalBody(splitHandoff(plan + '\n' + handoff).text), '## 步骤\n1. 核对')
  for (const text of ['计划如下', '~~~\n' + plan + '\n~~~', plan + plan, plan.slice(0, -1),
    '<octoday-plan> </octoday-plan>', plan + '已实施', '<octoday-plan>混合</proposed_plan>']) {
    assert.equal(proposalBody(text), undefined)
  }
})

test('Codex step updates go only to tool records; full plan body goes to the reply', () => {
  const events: string[] = []
  const turn = { key: '1', id: '1', output: '', partial: '', final: false, done: Promise.withResolvers<string>() }
  const emit = (kind: string) => { events.push(kind) }
  codexTransport.receive(turn, 's', 'turn/plan/updated', { plan: [{ step: '分析' }] }, emit)
  assert.equal(turn.output, '')
  codexTransport.receive(turn, 's', 'item/completed', { item: { type: 'plan', text: '确认后实施' } }, emit)
  assert.deepEqual(events, ['agent_item', 'agent_text'])
  assert.equal(proposalBody(turn.output), '确认后实施')
})

test('Long plan previews keep their type and truncated content cannot be implemented', () => {
  const output = '<octoday-plan>' + '文'.repeat(12001) + '</octoday-plan>'
  const run = { attempts: [[{ output }]] } as Run
  const snapshot = publicRun(run, true)
  assert.ok('attempts' in snapshot)
  assert.equal(snapshot.attempts[0][0].proposalTruncated, true)
  assert.equal(proposalBody(snapshot.attempts[0][0].output), undefined)
  assert.equal(run.attempts[0][0].output, output)
})

test('Legacy implementation continuations do not show the implementation entry again; normal tasks quoting the same text are unaffected', () => {
  const goal = '请按上一轮已确认的方案实施。先核对当前工作区，跳过已经完成的部分，如关键前提发生变化请先说明并等待确认。'
  const continuation = { parentId: 'prior', parentTitle: '方案', mode: 'resume' as const }
  assert.ok(isImplementation({ continuation, goal }))
  assert.ok(isImplementation({ continuation, goal: goal + '\n\n## 已确认的方案\n示例' }))
  assert.equal(isImplementation({ goal }), false)
  assert.equal(isImplementation({ continuation, goal: '继续讨论' }), false)
})
