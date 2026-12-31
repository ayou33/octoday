import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { Conversation, Project, Run } from '../shared/contracts.ts'
import { implementationGoal, proposalBody } from '../shared/proposal.ts'
import { harness, serve, waitForRun } from './support.ts'

async function setup(t: TestContext) {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: '方案交互', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const dispatch = (goal: string, options = {}) => api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, engineId: 'cursor-default', goal, ...options })
  return { api, dispatch }
}

test('Concurrent submissions of one plan produce only one write task; a new plan during implementation is confirmed separately', { timeout: 30000 }, async t => {
  const { api, dispatch } = await setup(t)
  const run = await dispatch('FIXTURE_PROPOSAL_BODY FIXTURE_REVISED_PLAN', { readOnly: true })
  const parent = await waitForRun(api, run.id, 'succeeded')
  const proposalId = parent.attempts[0][0].proposal!.id
  const goal = implementationGoal('先核对表单，再调整布局')
  const continuation = { parentId: run.id, mode: 'handoff', implementation: true, write: true, proposalId }
  const options = { continuation, approvalMode: 'manual', taskType: 'development' }
  await assert.rejects(dispatch(goal, { ...options, continuation: { ...continuation, proposalId: randomUUID() } }), /409/)
  await assert.rejects(dispatch(goal + '其他', options), /409/)
  const [first, second] = await Promise.all([dispatch(goal, options), dispatch(goal, options)])
  assert.equal(first.id, second.id)
  assert.equal((await waitForRun(api, run.id, 'succeeded')).attempts[0][0].implementationRunId, first.id)
  const child = await waitForRun(api, first.id, 'succeeded')
  assert.equal(child.approvalMode, 'manual')
  const attempt = child.attempts[0][0]
  assert.equal(proposalBody(attempt.output), '改用新的表单方案')
  assert.equal(attempt.proposal?.state, 'offered')
  assert.notEqual(attempt.proposal?.id, proposalId)
})

test('Native approval links by execution evidence; queued messages take priority over automatic implementation; reusing protocol IDs does not replay approval', { timeout: 60000 }, async t => {
  const { api, dispatch } = await setup(t)
  for (const scenario of ['ONLY_READ', 'UPDATE_EDIT', 'UNKNOWN_EXEC', 'UNTRACKED_WRITE', 'QUEUE', 'QUEUE_WRITE', 'REUSE']) {
    const write = scenario === 'QUEUE_WRITE'
    const queued = scenario.startsWith('QUEUE') || scenario === 'REUSE'
    const run = await dispatch('FIXTURE_NATIVE_PLAN ' + scenario, { readOnly: write })
    const path = '/runs/' + run.id
    const pending = await waitForRun(api, run.id, 'waiting_approval')
    const id = pending.pending[0].id
    const answer = (key: string, choice: string) => api(path + '/interactions/' + encodeURIComponent(key), 'POST', { choice, write: write || undefined })
    const text = scenario === 'REUSE' ? 'FIXTURE_NATIVE_PLAN 二' : '先不要实施，方案有变'
    if (queued) await api(path + '/followup', 'POST', { text, delivery: 'next' })
    await answer(id, 'accepted')
    if (scenario === 'REUSE') {
      const next = await waitForRun(api, run.id, 'waiting_approval', item => item.pending[0]?.id !== id)
      await assert.rejects(answer(id, 'accepted'))
      await answer(next.pending[0].id, 'rejected')
    }
    const finished = await waitForRun(api, run.id, 'succeeded')
    const attempt = finished.attempts[0][0]
    const conversation = await api<Conversation>(path + '/conversation')
    const turns = conversation.branches.flatMap(branch => branch.turns).filter(turn => turn.runId === run.id)
    assert.equal(attempt.implementationRunId, undefined, scenario)
    assert.equal(attempt.proposal?.state, scenario === 'REUSE' ? 'rejected' : queued ? 'paused'
      : ['UNKNOWN_EXEC', 'UNTRACKED_WRITE'].includes(scenario) ? 'uncertain' : 'executed', scenario)
    assert.equal(turns.length, queued || scenario === 'ONLY_READ' ? 2 : 1, scenario)
    if (queued) assert.equal(turns[1].input, text)
  }
})
