import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseInstructionInvocations } from '../../shared/instructions.ts'
import { preparePrompts } from '../../server/run/workflow-context.ts'
import { createGuest, setupCollaboration, solidPng } from './helpers.ts'
import { explicitRecordFromInvocation, provenanceCandidateId, type ProvenanceCandidate } from './provenance.ts'
import { commitCombinedReview, prepareCombinedReview, type ReviewTaskDraft } from './review.ts'
import { CollaborationError } from './service.ts'

async function seedReviewRequest(env: ReturnType<typeof setupCollaboration>, guestToken: string) {
  const png = await solidPng(12, 6)
  const upload = await env.service.uploadAttachment(guestToken, env.iterationId, { data: png.toString('base64'), mimeType: 'image/png' })
  return env.service.submitRequest(guestToken, env.iterationId, {
    type: 'requirement', title: '奖励展示调整', description: '请按新版设计调整奖励展示', expectedResult: '奖励区与设计稿一致',
    links: ['https://design.example/spec'], attachmentIds: [upload.id],
  })
}

function buildTaskDraft(env: ReturnType<typeof setupCollaboration>, attachmentId: string, overrides: Partial<ReviewTaskDraft> = {}): ReviewTaskDraft {
  const candidates = env.store.listConfig('instructions') as unknown as ProvenanceCandidate[]
  const externalText = '说明：/verify-fix 仅作参考'
  const ownerText = '\n执行 /verify-fix 重点区域'
  const goal = externalText + ownerText
  const ranges = [
    { start: 0, end: externalText.length, kind: 'external' as const },
    { start: externalText.length, end: goal.length, kind: 'owner' as const },
  ]
  const invocation = parseInstructionInvocations(goal, candidates, env.project.id).find(item => item.start >= externalText.length)!
  assert.ok(invocation)
  const explicit = explicitRecordFromInvocation(invocation, ranges)
  return {
    goal, goalSources: ranges, explicitInstructions: [explicit],
    title: '按新版设计调整奖励展示', engineId: env.engineId, taskType: 'development', acceptance: 'changes',
    includeAttachmentIds: [attachmentId],
    ...overrides,
  }
}

const elementDrafts = [
  { name: '奖励展示规则', category: '规则', kind: 'text' as const, value: '奖励展示按新版规则执行', prompt: '' },
  { name: '设计稿链接', category: '设计', kind: 'url' as const, value: 'https://design.example/spec', prompt: '' },
]

test('组合处理预览：候选要素未落库即可参与选择，外部斜杠命令不展开，提交后快照一致并可幂等重试', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '设计师' })
  const request = await seedReviewRequest(env, guest.sessionToken)
  const task = buildTaskDraft(env, request.attachmentIds[0]!)
  const plan = await prepareCombinedReview(env.service, {
    requestId: request.id, version: request.currentVersion, task, elements: elementDrafts, preferences: env.preferences,
  })
  assert.equal(plan.candidates.length, 2)
  assert.equal(plan.createdTask, true)
  for (const candidate of plan.candidates) assert.equal(env.store.getConfig('resources', candidate.id), undefined)
  assert.deepEqual(plan.preview.resources.filter(item => plan.candidates.some(candidate => candidate.id === item.id)).map(item => item.name), ['奖励展示规则', '设计稿链接'])
  assert.equal(plan.preview.resources.some(item => item.name === '奖励展示规则'), true)
  assert.match(plan.preview.text ?? '', /奖励展示按新版规则执行/)
  assert.equal(plan.preview.instructionSnapshot?.instructions.length, 1)
  assert.equal(plan.preview.instructionSnapshot?.instructions[0]?.name, 'verify-fix')
  assert.match(plan.preview.instructionSnapshot?.injected ?? '', /按验证流程处理/)
  assert.match(plan.preview.instructionSnapshot?.remainingText ?? '', /\/verify-fix 仅作参考/)
  assert.equal(plan.preview.goalImages.length, 1)
  assert.deepEqual(plan.preview.provenanceIssues, [])

  let committedCallback = 0
  let callbackSawRows = false
  const committed = commitCombinedReview(env.service, plan, {
    externalNote: '已受理，任务待开始', internalNote: '内部备注',
    now: env.clock.value + 1,
    hooks: {
      onCommitted(result) {
        committedCallback++
        callbackSawRows = !!env.store.getRun(result.taskId!) && env.service.requestStatus(request.id) === 'approved'
      },
    },
  })
  assert.equal(committed.created, true)
  assert.equal(committed.status, 'approved')
  assert.equal(committed.taskId, plan.taskId)
  assert.deepEqual(committed.elementIds, plan.candidates.map(item => item.id))
  assert.equal(committed.provenanceIssues.length, 0)
  assert.equal(committedCallback, 1)
  assert.equal(callbackSawRows, true)
  assert.equal(env.service.requestStatus(request.id), 'approved')

  const run = env.store.getRun(plan.taskId!)!
  assert.equal(run.status, 'saved')
  assert.equal(run.started, false)
  assert.equal(run.attempts.flat().length, 0)
  assert.equal(env.store.hasQueuedRuns(), false)
  assert.deepEqual(new Set(run.resources.map(item => item.id)), new Set([...plan.candidates.map(item => item.id), ...run.resources.map(item => item.id)]))
  assert.equal(run.resources.length, plan.preview.resources.length)
  assert.equal(run.stages[0]?.resourceIds.length, plan.preview.stages[0]?.resourceIds.length)
  assert.equal(run.instructionSnapshot?.instructions.length, 1)
  assert.equal(run.instructionSnapshot?.instructions[0]?.name, 'verify-fix')
  assert.deepEqual(run.instructionSnapshot?.injected, plan.preview.instructionSnapshot?.injected)
  assert.equal(run.goalImages?.length, 1)
  const image = env.store.goalImage(plan.taskId!, run.goalImages![0]!.id)
  assert.equal(image.mimeType, 'image/png')
  assert.ok(image.bytes.length > 0)
  for (const candidate of plan.candidates) assert.ok(env.store.getConfig('resources', candidate.id))
  const links = env.service.db.prepare('SELECT kind, target_id FROM collab_links WHERE request_id = ? AND version = ?').all(request.id, request.currentVersion) as { kind: string; target_id: string }[]
  assert.equal(links.filter(link => link.kind === 'element').length, 2)
  assert.equal(links.filter(link => link.kind === 'task').length, 1)
  const reviewRows = env.service.db.prepare('SELECT * FROM collab_reviews WHERE request_id = ? AND version = ?').all(request.id, request.currentVersion)
  assert.equal(reviewRows.length, 1)
  const requestAfter = env.service.db.prepare('SELECT status, external_note, internal_note, task_id, element_ids_json FROM collab_requests WHERE id = ?').get(request.id) as Record<string, unknown>
  assert.equal(requestAfter.status, 'approved')
  assert.equal(requestAfter.external_note, '已受理，任务待开始')
  assert.equal(requestAfter.internal_note, '内部备注')
  assert.equal(requestAfter.task_id, plan.taskId)
  assert.deepEqual(JSON.parse(String(requestAfter.element_ids_json)), plan.candidates.map(item => item.id))

  // Preview and saved-task prompt/snapshot consistency after commit.
  const saved = env.store.getRun(plan.taskId!)!
  const prepared = await preparePrompts(env.store, () => 'http://127.0.0.1', saved, saved.stages[0]!, AbortSignal.timeout(15_000), undefined, 'draft')
  const assembly = prepared.freshAssembly()
  assert.equal(assembly.text, plan.preview.text)
  assert.deepEqual(assembly.context.items.map(item => ({ id: item.id, status: item.status })), plan.preview.contextItems?.map(item => ({ id: item.id, status: item.status })))

  // Task goal image is independent from collaboration attachment cleanup.
  env.service.db.prepare('DELETE FROM collab_attachments WHERE id = ?').run(request.attachmentIds[0]!)
  assert.deepEqual(env.store.goalImage(plan.taskId!, run.goalImages![0]!.id).bytes, image.bytes)

  // Duplicate submission returns the original result without new rows or notifications.
  const duplicate = commitCombinedReview(env.service, plan, { hooks: { onCommitted() { committedCallback++ } } })
  assert.equal(duplicate.created, false)
  assert.equal(duplicate.reviewId, committed.reviewId)
  assert.equal(duplicate.taskId, committed.taskId)
  assert.equal(committedCallback, 1)
  assert.equal(Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_reviews WHERE request_id = ?').get(request.id) as { count: number }).count), 1)
  assert.equal(Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ?').get(request.id) as { count: number }).count), 3)
})

test('组合处理并发与配置变化：旧版本、撤回、配置变化均拒绝且不产生部分成果', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '并发协作者' })

  // Guest updates the request after preview: old version cannot be approved.
  const requestA = await seedReviewRequest(env, guest.sessionToken)
  const planA = await prepareCombinedReview(env.service, {
    requestId: requestA.id, version: requestA.currentVersion, task: buildTaskDraft(env, requestA.attachmentIds[0]!), elements: elementDrafts, preferences: env.preferences,
  })
  env.service.updateRequest(guest.sessionToken, requestA.id, requestA.currentVersion, { title: '修改后的标题', description: '修改后的描述' })
  assert.throws(() => commitCombinedReview(env.service, planA), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'version_conflict')
  assert.equal(env.store.getRun(planA.taskId!), undefined)
  assert.equal(env.store.listConfig('resources').some(item => planA.candidates.some(candidate => candidate.id === item.id)), false)
  assert.equal(env.service.requestStatus(requestA.id), 'pending')

  // Guest withdraws after preview: approval must be rejected.
  const requestB = await seedReviewRequest(env, guest.sessionToken)
  const planB = await prepareCombinedReview(env.service, {
    requestId: requestB.id, version: requestB.currentVersion, elements: elementDrafts, preferences: env.preferences,
  })
  env.service.withdrawRequest(guest.sessionToken, requestB.id, requestB.currentVersion)
  assert.throws(() => commitCombinedReview(env.service, planB), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'request_locked')
  assert.equal(env.service.requestStatus(requestB.id), 'withdrawn')
  assert.equal(env.store.getConfig('resources', planB.candidates[0]!.id), undefined)

  // Relevant configuration changes after preview require re-confirmation.
  const requestC = await seedReviewRequest(env, guest.sessionToken)
  const planC = await prepareCombinedReview(env.service, {
    requestId: requestC.id, version: requestC.currentVersion, task: buildTaskDraft(env, requestC.attachmentIds[0]!), elements: elementDrafts, preferences: env.preferences,
  })
  const iteration = env.store.getConfig('iterations', env.iterationId)!
  const { id: iterationId, ...iterationConfig } = iteration
  env.store.saveConfig('iterations', { ...iterationConfig, description: '配置已变化' }, iterationId)
  assert.throws(() => commitCombinedReview(env.service, planC), (error: unknown) =>
    error instanceof CollaborationError && error.code === 'configuration_changed')
  assert.equal(env.store.getRun(planC.taskId!), undefined)
  assert.equal(env.service.requestStatus(requestC.id), 'pending')
})

test('组合处理单事务回滚：任一写入步骤失败都不留下任务、要素、图片、事件或处理记录', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '回滚协作者' })
  const request = await seedReviewRequest(env, guest.sessionToken)
  const plan = await prepareCombinedReview(env.service, {
    requestId: request.id, version: request.currentVersion, task: buildTaskDraft(env, request.attachmentIds[0]!), elements: elementDrafts, preferences: env.preferences,
  })
  const assertClean = () => {
    assert.equal(env.store.getRun(plan.taskId!), undefined)
    for (const candidate of plan.candidates) assert.equal(env.store.getConfig('resources', candidate.id), undefined)
    assert.equal(Number((env.store.db.prepare('SELECT COUNT(*) AS count FROM goal_images WHERE run_id = ?').get(plan.taskId!) as { count: number }).count), 0)
    assert.equal(Number((env.store.db.prepare('SELECT COUNT(*) AS count FROM run_events WHERE run_id = ?').get(plan.taskId!) as { count: number }).count), 0)
    assert.equal(Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_reviews WHERE request_id = ?').get(request.id) as { count: number }).count), 0)
    assert.equal(Number((env.service.db.prepare('SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ?').get(request.id) as { count: number }).count), 0)
    assert.equal(env.service.requestStatus(request.id), 'pending')
  }
  for (const hook of ['afterResources', 'afterRun', 'afterReviewRow'] as const) {
    assert.throws(() => commitCombinedReview(env.service, plan, { hooks: { [hook]() { throw new Error(`注入失败:${hook}`) } } }), new RegExp(`注入失败:${hook}`))
    assertClean()
  }
  let notifications = 0
  const result = commitCombinedReview(env.service, plan, { hooks: { onCommitted() { notifications++ } } })
  assert.equal(result.created, true)
  assert.equal(notifications, 1)
  assert.equal(env.service.requestStatus(request.id), 'approved')
  assert.ok(env.store.getRun(plan.taskId!))
})

test('仅收录、仅转任务与只读冲突：状态映射和要素来源关联正确', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '路径协作者' })

  const material = env.service.submitRequest(guest.sessionToken, env.iterationId, {
    type: 'material', title: '规则资料', description: '奖励规则说明',
  })
  const planElements = await prepareCombinedReview(env.service, {
    requestId: material.id, version: material.currentVersion, elements: [{ ...elementDrafts[0]!, iterationId: null }], preferences: env.preferences,
  })
  assert.equal(planElements.createdTask, false)
  const resultElements = commitCombinedReview(env.service, planElements)
  assert.equal(resultElements.status, 'collected')
  assert.equal(resultElements.taskId, undefined)
  assert.deepEqual(env.service.listOwnRequests(guest.sessionToken, env.iterationId).find(item => item.id === material.id)?.externalNote, '')
  const savedElement = env.store.getConfig('resources', planElements.candidates[0]!.id)!
  assert.equal(savedElement.iterationId, undefined)
  assert.equal(savedElement.prompt, '')
  assert.equal(Number((env.service.db.prepare("SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ? AND kind = 'element'").get(material.id) as { count: number }).count), 1)
  assert.equal(Number((env.service.db.prepare("SELECT COUNT(*) AS count FROM collab_links WHERE request_id = ? AND kind = 'task'").get(material.id) as { count: number }).count), 0)

  const requirement = await seedReviewRequest(env, guest.sessionToken)
  const planTaskOnly = await prepareCombinedReview(env.service, {
    requestId: requirement.id, version: requirement.currentVersion, task: buildTaskDraft(env, requirement.attachmentIds[0]!), preferences: env.preferences,
  })
  const resultTask = commitCombinedReview(env.service, planTaskOnly)
  assert.equal(resultTask.status, 'approved')
  assert.ok(resultTask.taskId)
  assert.equal(env.store.getRun(planTaskOnly.taskId!)?.status, 'saved')
  assert.equal(env.store.listConfig('resources').filter(item => item.name === '奖励展示规则').length, 1)

  const conflict = await seedReviewRequest(env, guest.sessionToken)
  await assert.rejects(() => prepareCombinedReview(env.service, {
    requestId: conflict.id, version: conflict.currentVersion,
    task: buildTaskDraft(env, conflict.attachmentIds[0]!, { readOnly: true, extraResourceIds: ['forced'] }), elements: elementDrafts, preferences: env.preferences,
  }), (error: unknown) => error instanceof CollaborationError && error.code === 'readonly_settings')
  assert.equal(env.service.requestStatus(conflict.id), 'pending')
})

test('预览阶段拒绝未知指令来源与不匹配配置，普通任务解析规则保持不变', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId, { name: '来源协作者' })
  const request = await seedReviewRequest(env, guest.sessionToken)
  const task = buildTaskDraft(env, request.attachmentIds[0]!)
  const invocation = parseInstructionInvocations(task.goal, env.store.listConfig('instructions') as unknown as ProvenanceCandidate[], env.project.id)
    .find(item => item.start >= task.goalSources![0]!.end)!
  assert.equal(provenanceCandidateId(invocation.instruction as ProvenanceCandidate).includes('verify-instruction'), true)
  const badPlan = await prepareCombinedReview(env.service, {
    requestId: request.id, version: request.currentVersion, task: {
      ...task, explicitInstructions: [{ ...task.explicitInstructions![0]!, configDigest: 'stale-digest' }],
    }, elements: elementDrafts, preferences: env.preferences,
  })
  assert.ok(badPlan.preview.provenanceIssues.some(issue => issue.includes('内容已变化')))
  assert.equal(badPlan.preview.instructionSnapshot, undefined)
  // Saving with an invalid source still keeps text and pauses expansion (fail closed), not an error.
  const result = commitCombinedReview(env.service, badPlan)
  assert.ok(result.provenanceIssues.some(issue => issue.includes('内容已变化')))
  const saved = env.store.getRun(badPlan.taskId!)!
  assert.equal(saved.instructionSnapshot, undefined)
  assert.equal(saved.goal, task.goal)
})

import { Workflow } from '../../server/run/workflow.ts'
test('正式工作流保留协作者文字，允许只读任务同时独立收录', async t => {
  const env = setupCollaboration()
  t.after(() => env.cleanup())
  const guest = createGuest(env.service, env.iterationId)
  const request = await seedReviewRequest(env, guest.sessionToken)
  const goal = '/verify-fix 协作者内容'
  const plan = await prepareCombinedReview(env.service, { requestId: request.id, version: 1,
    task: { goal, readOnly: true, engineId: env.engineId, goalSources: [{ start: 0, end: goal.length, kind: 'external' }] },
    elements: elementDrafts, preferences: env.preferences })
  const saved = commitCombinedReview(env.service, plan)
  const run = env.store.getRun(saved.taskId!)!
  assert.equal(run.collaboration?.requestId, request.id)
  assert.equal(run.status, 'saved')
  assert.equal(run.extraResourceIds?.length ?? 0, 0)
  const workflow = new Workflow(env.store, () => env.preferences, () => 'http://127.0.0.1')
  try {
    const preview = await workflow.previewPrompt(run.id, 0)
    assert.ok(preview.text.includes(goal))
    assert.ok(!preview.text.includes('按验证流程处理'))
  } finally { await workflow.close() }
})
