import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parseInstructionInvocations } from '../../shared/instructions.ts'
import type { Dispatch, Run } from '../../shared/contracts.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { Workflow } from '../../server/run/workflow.ts'
import { dispatchLink, taskSource } from '../../server/collaboration/task-links.ts'
import { advance } from '../../server/collaboration/progress.ts'
import { collaborationTaskSourcePolicy, explicitRecordFromInvocation, type ProvenanceCandidate } from './provenance.ts'
import { commitCombinedReview, prepareCombinedReview, type ReviewTaskDraft } from './review.ts'
import { CollaborationError } from './service.ts'
import { createGuest, setupCollaboration, solidPng, type TestEnvironment } from './helpers.ts'

const externalText = '说明：/verify-fix 仅作参考'
const ownerText = '\n执行 /verify-fix 重点区域'

function errorCode(code: string) {
  return (error: unknown) => (error as { errorCode?: string }).errorCode === code
}

async function seedTask(env: TestEnvironment, guestToken: string, t: TestContext, options: {
  elements?: { name: string; category: string; kind: 'text'; value: string }[]
} = {}) {
  const png = await solidPng(12, 6)
  const upload = await env.service.uploadAttachment(guestToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const request = env.service.submitRequest(guestToken, env.iterationId, {
    type: 'requirement', title: '奖励展示调整', description: externalText, expectedResult: '奖励区与设计稿一致', attachmentIds: [upload.id],
  })
  const goal = externalText + ownerText
  const ranges = [
    { start: 0, end: externalText.length, kind: 'external' as const },
    { start: externalText.length, end: goal.length, kind: 'owner' as const },
  ]
  const candidates = env.store.listConfig('instructions') as unknown as ProvenanceCandidate[]
  const invocation = parseInstructionInvocations(goal, candidates, env.project.id).find(item => item.start >= externalText.length)!
  assert.ok(invocation)
  const task: ReviewTaskDraft = {
    goal, goalSources: ranges, explicitInstructions: [explicitRecordFromInvocation(invocation, ranges)],
    title: '按新版设计调整奖励展示', engineId: env.engineId, taskType: 'development', acceptance: 'changes',
    includeAttachmentIds: [upload.id],
  }
  const plan = await prepareCombinedReview(env.service, {
    requestId: request.id, version: request.currentVersion, task, elements: options.elements ?? [], preferences: env.preferences,
  })
  const committed = commitCombinedReview(env.service, plan)
  assert.equal(committed.provenanceIssues.length, 0)
  const run = env.store.getRun(committed.taskId!)!
  const workflow = new Workflow(env.store, () => env.preferences, () => 'http://127.0.0.1', undefined, dispatchLink)
  t.after(() => workflow.close())
  return { request, upload, committed, run, workflow }
}

test('Collaboration source policy: explicit instructions expand by source, pause when disabled, editing the goal updates ranges and clears explicit confirmations, and same-name resources do not overwrite each other', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const existing = env.store.saveConfig('resources', {
    projectId: env.project.id, iterationId: env.iterationId, name: '奖励规则', category: '规则', kind: 'text',
    value: '已有规则正文', prompt: '', fetch: false, accountId: '',
  })
  const guest = createGuest(env.service, env.iterationId, { name: '策略协作者' })
  const { request, run, workflow } = await seedTask(env, guest.sessionToken, t, {
    elements: [{ name: '奖励规则', category: '规则', kind: 'text', value: '外部来源新内容' }],
  })

  // Conversion from a request never starts execution automatically.
  assert.equal(run.status, 'saved')
  assert.equal(env.store.hasQueuedRuns(), false)
  assert.equal(dispatchLink.sourcePolicy, collaborationTaskSourcePolicy)
  assert.equal(typeof dispatchLink.sourcePolicy?.snapshot, 'function')
  assert.equal(run.collaboration?.requestId, request.id)
  const storedSnapshot = JSON.stringify(env.store.getRun(run.id)?.instructionSnapshot)

  // The explicit owner instruction expands; the external slash text stays plain.
  assert.equal(run.instructionSnapshot?.instructions.length, 1)
  assert.equal(run.instructionSnapshot?.instructions[0]?.name, 'verify-fix')
  const preview = await workflow.previewPrompt(run.id, 0)
  assert.match(preview.text, /按验证流程处理/)
  assert.match(preview.text, /说明：\/verify-fix 仅作参考/)
  const desktop = await workflow.desktopPrompt(run.id, 0)
  assert.match(desktop.text, /按验证流程处理/)

  // Reading or previewing never rewrites the saved snapshot.
  assert.equal(JSON.stringify(env.store.getRun(run.id)?.instructionSnapshot), storedSnapshot)

  // Same-name different-content candidate is saved separately; the existing rule is not overwritten.
  const sameName = env.store.listConfig('resources').filter(item => item.name === '奖励规则')
  assert.equal(sameName.length, 2)
  assert.equal(env.store.getConfig('resources', existing.id)?.value, '已有规则正文')
  assert.ok(sameName.some(item => item.id === existing.id && item.value === '已有规则正文'))
  assert.ok(sameName.some(item => item.id !== existing.id && item.value === '外部来源新内容'))

  // Disabling the instruction pauses expansion while keeping the stored historical snapshot readable.
  const instruction = env.store.getConfig('instructions', 'verify-instruction')!
  const { id: instructionId, ...instructionFields } = instruction
  env.store.saveConfig('instructions', { ...instructionFields, enabled: false }, instructionId)
  const disabledPreview = await workflow.previewPrompt(run.id, 0)
  assert.doesNotMatch(disabledPreview.text, /按验证流程处理/)
  assert.match(disabledPreview.text, /说明：\/verify-fix 仅作参考/)
  assert.equal(JSON.stringify(env.store.getRun(run.id)?.instructionSnapshot), storedSnapshot)
  env.store.saveConfig('instructions', { ...instructionFields, enabled: true }, instructionId)

  // Editing the goal remaps source ranges (new owner text is unknown) and revokes explicit confirmations.
  const editedGoal = run.goal! + '\n负责人补充要求'
  const updated = await workflow.update(run.id, {
    requestId: run.id, projectId: env.project.id, iterationId: env.iterationId, engineId: env.engineId,
    brief: '', goal: editedGoal, taskType: 'development', acceptance: 'changes',
  } as Dispatch)
  assert.equal(updated.collaboration?.requestId, run.collaboration?.requestId)
  assert.equal(updated.collaboration?.version, run.collaboration?.version)
  assert.deepEqual(updated.collaboration?.explicitInstructions, [])
  const sources = updated.collaboration?.goalSources ?? []
  assert.deepEqual(sources.filter(range => range.kind === 'external'), [{ start: 0, end: externalText.length, kind: 'external' }])
  assert.deepEqual(sources.filter(range => range.kind === 'owner'), [{ start: externalText.length, end: run.goal!.length, kind: 'owner' }])
  assert.deepEqual(sources.filter(range => range.kind === 'unknown'), [{ start: run.goal!.length, end: editedGoal.length, kind: 'unknown' }])
  assert.equal(updated.instructionSnapshot?.instructions.length, 0)
  const editedPreview = await workflow.previewPrompt(updated.id, 0)
  assert.doesNotMatch(editedPreview.text, /按验证流程处理/)
  assert.match(editedPreview.text, /负责人补充要求/)
})

test('Collaboration source attachments are clipped by request version; task images are stored independently and retain source and offsets', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guestA = createGuest(env.service, env.iterationId, { name: '附件协作者甲' })
  const guestB = createGuest(env.service, env.iterationId, { name: '附件协作者乙' })
  const png = await solidPng(8, 4)
  const upload = (token: string) => env.service.uploadAttachment(token, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  const attachA = await upload(guestA.sessionToken)
  const attachB = await upload(guestB.sessionToken)
  const goal = '外部图片说明'
  const requestA = env.service.submitRequest(guestA.sessionToken, env.iterationId, {
    type: 'requirement', title: '带图请求', description: goal, attachmentIds: [attachA.id],
  })
  env.service.submitRequest(guestB.sessionToken, env.iterationId, {
    type: 'requirement', title: '他人请求', description: '他人截图', attachmentIds: [attachB.id],
  })
  const draft = (attachmentId: string): ReviewTaskDraft => ({
    goal, goalSources: [{ start: 0, end: goal.length, kind: 'external' }], engineId: env.engineId,
    includeAttachmentIds: [attachmentId], offsets: [goal.length],
  })
  // Another request's attachment cannot be attached to this request version.
  await assert.rejects(() => prepareCombinedReview(env.service, {
    requestId: requestA.id, version: requestA.currentVersion, task: draft(attachB.id), preferences: env.preferences,
  }), (error: unknown) => error instanceof CollaborationError && error.code === 'attachment_missing')

  const plan = await prepareCombinedReview(env.service, {
    requestId: requestA.id, version: requestA.currentVersion, task: draft(attachA.id), preferences: env.preferences,
  })
  const committed = commitCombinedReview(env.service, plan)
  const run = env.store.getRun(committed.taskId!)!
  assert.equal(run.collaboration?.requestId, requestA.id)
  assert.deepEqual(run.collaboration?.goalSources, [{ start: 0, end: goal.length, kind: 'external' }])
  assert.equal(run.goalImages?.length, 1)
  assert.notEqual(run.goalImages![0]!.id, attachA.id)
  assert.equal(run.goalImages![0]!.offset, goal.length)
  const image = env.store.goalImage(run.id, run.goalImages![0]!.id)
  assert.equal(image.mimeType, 'image/png')
  // Task image copy survives request attachment cleanup.
  env.service.db.prepare('DELETE FROM collab_attachments WHERE id = ?').run(attachA.id)
  assert.deepEqual(env.store.goalImage(run.id, run.goalImages![0]!.id).bytes, image.bytes)
})

test('Collaboration source policy: continuations inherit source identity and clear old ranges; invalid sources reject new links; retries pause expansion per current config', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '续改协作者' })
  const { request, upload, run, workflow } = await seedTask(env, guest.sessionToken, t)
  assert.equal(run.instructionSnapshot?.instructions.length, 1)

  // Continuation keeps the source identity, clears provenance for the new goal, and links back by task chain.
  const parent = env.store.getRun(run.id)!
  env.store.saveRun({ ...parent, status: 'succeeded', started: true,
    attempts: [[{ number: 1, status: 'succeeded', startedAt: parent.createdAt, output: '已完成' }]] })
  const child = await workflow.dispatch({
    requestId: randomUUID(), projectId: env.project.id, iterationId: env.iterationId, engineId: env.engineId,
    brief: '', goal: '/verify-fix 续改补充', start: false, continuation: { parentId: run.id, mode: 'handoff' },
  } as Dispatch)
  assert.equal(child.collaboration?.requestId, run.collaboration?.requestId)
  assert.equal(child.collaboration?.version, run.collaboration?.version)
  assert.deepEqual(child.collaboration?.goalSources, [])
  assert.deepEqual(child.collaboration?.explicitInstructions, [])
  assert.equal(child.instructionSnapshot?.instructions.length, 0)
  assert.equal(taskSource(env.store, child.id)?.id, request.id)
  const childPreview = await workflow.previewPrompt(child.id, 0)
  assert.match(childPreview.text, /\/verify-fix 续改补充/)
  assert.doesNotMatch(childPreview.text, /按验证流程处理/)

  // Closing the request makes the source invalid for new linked tasks and continuations.
  await advance(env.service, request.id, { action: 'close', revision: 0, operation: randomUUID(), note: '已结束' }, { owner: true })
  await assert.rejects(() => workflow.dispatch({
    requestId: randomUUID(), projectId: env.project.id, iterationId: env.iterationId, engineId: env.engineId,
    brief: '', goal: '/verify-fix 新任务', start: false, collaborationSource: { id: request.id, revision: 0 },
  } as Dispatch), errorCode('continuation_source'))

  // Retrying revalidates the source against current config; a disabled instruction pauses expansion.
  env.store.saveRun({ ...parent, status: 'failed', started: true,
    attempts: [[{ number: 1, status: 'failed', startedAt: parent.createdAt }]] })
  const engine = env.store.getConfig('engines', env.engineId)!
  const { id: engineId, ...engineFields } = engine
  env.store.saveConfig('engines', { ...engineFields, executable: join(env.dir, 'missing-engine') }, engineId)
  const instruction = env.store.getConfig('instructions', 'verify-instruction')!
  const { id: instructionId, ...instructionFields } = instruction
  env.store.saveConfig('instructions', { ...instructionFields, enabled: false }, instructionId)
  await workflow.retry(run.id, false)
  const retried = env.store.getRun(run.id)!
  assert.equal(retried.instructionSnapshot, undefined)
  assert.equal(retried.collaboration?.requestId, run.collaboration?.requestId)
  assert.equal(retried.collaboration?.version, run.collaboration?.version)
  assert.equal(retried.collaboration?.explicitInstructions.length, 1)
  await workflow.close()
})
