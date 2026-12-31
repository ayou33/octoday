import { materialAdvice, ruleRelation, ruleSignature, sameScope } from '../shared/knowledge.ts'
import { taskQuality } from '../server/run/quality.ts'
import { taskTrail, trailPrompt } from '../server/run/task-trail.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { ApiExecutor, Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { remember, createFactDraft, mergeExperiences, deleteExperience, draftFromSource, experienceSources, experienceTurns, feedbackForRun, listProjectExperiences, matchingExperiences, reviewExperiences,
  pendingExperienceCount, saveExperienceFeedback, scanProjectExperiences, submitExperiences, suggestExperience, updateExperience } from '../server/project-experiences.ts'
import { ExperienceLearning, checkExperienceExecutor, experienceGenerator, experienceSettings, saveExperienceSettings } from '../server/experience-learning.ts'
import { continuationOutputs, preparePrompts } from '../server/run/workflow-context.ts'
import { stamp } from '../server/run/continuation-context.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import { libraryUsage } from '../server/experience-usage.ts'

// Chinese fixtures stay in Chinese: they exercise CJK matching, rule signatures, prompts, and localized errors.

function fixture(t: import('node:test').TestContext) {
  const store = new Store(':memory:')
  const origin = () => 'http://127.0.0.1:4317'
  const workflow = new Workflow(store, () => defaultPreferences, origin)
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: 'Example', directory: process.cwd(), description: '', testCommand: null,
    agentGuide: { text: '修改功能后更新应用内帮助', mode: 'with-elements', share: 'shared' } })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Current iteration', description: '' })
  const engine = store.saveConfig('engines', { name: 'Local engine', provider: 'codex', executable: '', model: '', mode: 'ask' })
  async function completed(goal: string, input: Partial<Parameters<Workflow['dispatch']>[0]> = {}) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id,
      taskType: 'feature', goal, brief: '', start: false, ...input })
    run.started = true
    run.status = 'succeeded'
    run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt, output: '执行产出', sessionId: randomUUID() }]]
    store.saveRun(run)
    return run
  }
  function correction(run: Run, text: string) {
    const turn = store.append(run, 'turn', 'started', { text: run.goal })
    return store.append(run, 'turn', 'supplement', { turn: turn.seq, text })
  }
  return { store, origin, workflow, project, iteration, completed, correction }
}

test('memory maintenance detects archived and deleted sources without retaining deleted source content', async t => {
  const { store, completed } = fixture(t)
  const run = await completed('Original private source')
  const turnId = experienceTurns(store, run.id)[0].id
  remember(store, { origin: { kind: 'message', runId: run.id, turnId, field: 'input', scope: 'project' },
    knowledge: 'preference', text: 'Keep the navigation compact' })
  const current = () => libraryUsage(store, listProjectExperiences(store))[0]
  assert.equal(current().usage.unavailableSource, false)
  const archivedAt = new Date().toISOString()
  store.saveRun({ ...run, archivedAt })
  assert.equal(current().usage.unavailableSource, true)
  store.deleteArchivedConversations([{ id: run.id, archivedAt }])
  assert.equal(current().usage.unavailableSource, true)
  assert.deepEqual(current().sources, [])
  assert.doesNotMatch(JSON.stringify(current()), /Original private source/)
})

test('message memory validates its source; a replacement decision uses only the new version and keeps the original text', async t => {
  const { store, project, iteration, completed } = fixture(t)
  const run = await completed('支付方案', { iterationId: iteration.id })
  const turnId = experienceTurns(store, run.id)[0].id
  const origin = { kind: 'message', runId: run.id, turnId, field: 'input', scope: 'iteration' } as const
  const input = { origin, text: '支付保留旧版接口', knowledge: 'decision', trigger: '支付' } as const
  assert.throws(() => remember(store, { ...input, origin: { ...origin, turnId: 'missing' } }), /来源消息/)
  assert.equal(remember(store, input).status, 'active')
  assert.throws(() => remember(store, input), /相同记忆/)
  const [item] = listProjectExperiences(store, project.id)
  assert.equal(item.sources[0].turnId, turnId)
  assert.equal(item.iterationId, iteration.id)
  assert.equal(matchingExperiences(store, { ...run, iteration: undefined }).length, 0)
  assert.throws(() => updateExperience(store, undefined, item.id, { ...item, global: true }), /限定在项目/)
  const text = '支付切换到新版接口'
  updateExperience(store, undefined, item.id, { ...item, text })
  assert.deepEqual(matchingExperiences(store, run).map(row => row.text), [text])
  assert.equal(listProjectExperiences(store)[0].previousDecisions?.[0].text, input.text)
  assert.throws(() => updateExperience(store, undefined, item.id, item), /已变更/)
})

test('project-recorded preferences need no repeated evidence, while business facts still require review', async t => {
  const { store, project } = fixture(t)
  const origin = { kind: 'project', projectId: project.id } as const
  assert.equal(remember(store, { origin, knowledge: 'preference', text: '偏好紧凑布局' }).status, 'active')
  assert.equal(remember(store, { origin, knowledge: 'fact', text: '接口版本 v2' }).status, 'pending')
  assert.equal(pendingExperienceCount(store), 1)
})

test('manual extraction keeps delivered sources, matches by scope after confirmation, and retains history and feedback after disabling', async t => {
  const { store, project, iteration, completed, correction } = fixture(t)
  const run = await completed('新增功能入口', { iterationId: iteration.id })
  store.append(run, 'input', '补充消息', { text: '还未送达的引导' })
  const { seq } = correction(run, '修改功能后更新应用内帮助')
  assert.deepEqual(experienceSources(store, run.id).sources.map(item => item.seq), [seq])
  assert.equal((await draftFromSource(store, { runId: run.id, seq }, '修改功能后更新应用内帮助')).created, 1)
  assert.equal((await draftFromSource(store, { runId: run.id, seq }, '修改功能后更新应用内帮助')).created, 0)
  const [draft] = listProjectExperiences(store, project.id)
  assert.equal(draft.status, 'pending')
  assert.equal(draft.iterationId, iteration.id)
  assert.match(draft.guideNote!, /项目指引已包含/)
  assert.deepEqual(matchingExperiences(store, run), [])

  updateExperience(store, project.id, draft.id, { ...draft, status: 'active' })
  assert.throws(() => updateExperience(store, project.id, draft.id, { ...draft, status: 'disabled' }), /经验已变更/)
  assert.deepEqual(matchingExperiences(store, { ...run, taskType: 'other' }), [])
  assert.deepEqual(matchingExperiences(store, { ...run, iteration: undefined }), [])
  const [applied] = matchingExperiences(store, run)
  assert.equal(applied.id, draft.id)
  assert.throws(() => saveExperienceFeedback(store, run, applied.id, applied.revision, 'helpful'), /未使用此版本/)
  run.attempts[0][0].projectExperiences = [applied]
  store.saveRun(run)
  saveExperienceFeedback(store, run, applied.id, applied.revision, 'helpful')
  saveExperienceFeedback(store, run, applied.id, applied.revision, 'inapplicable')
  assert.equal(feedbackForRun(store, run.id)[`${applied.id}:${applied.revision}`], 'inapplicable')
  updateExperience(store, project.id, draft.id, { ...draft, revision: applied.revision, status: 'disabled' })
  assert.deepEqual(matchingExperiences(store, run), [])
  assert.equal(store.getRun(run.id)!.attempts[0][0].projectExperiences?.[0].text, draft.text)
  assert.deepEqual(listProjectExperiences(store, project.id)[0].feedback, { helpful: 0, inapplicable: 1 })
})

test('menu badge counts pending experiences and resets after review or dismissal', async t => {
  const { store, project, completed, correction } = fixture(t)
  assert.equal(pendingExperienceCount(store), 0)
  const run = await completed('菜单标识')
  const { seq } = correction(run, '修改功能后同步帮助')
  await draftFromSource(store, { runId: run.id, seq }, '修改功能时同步应用内帮助')
  assert.equal(pendingExperienceCount(store), 1)
  const [draft] = listProjectExperiences(store, project.id)
  updateExperience(store, project.id, draft.id, { ...draft, status: 'dismissed' })
  assert.equal(pendingExperienceCount(store), 0)
  await draftFromSource(store, { runId: run.id, seq }, '调整入口时同步帮助说明')
  assert.equal(pendingExperienceCount(store), 1)
  const pending = listProjectExperiences(store, project.id).find(item => item.status === 'pending')!
  updateExperience(store, project.id, pending.id, { ...pending, status: 'active' })
  assert.equal(pendingExperienceCount(store), 0)
})

test('scanning requires real references from independent continuation chains and deduplicates them', async t => {
  const { store, project, completed, correction } = fixture(t)
  const root = await completed('创建入口 A')
  correction(root, '入口变更需要更新说明')
  const child = await completed('记得同步说明页', { continuation: { parentId: root.id, mode: 'handoff' } })
  assert.equal(store.runRootId(child.id), root.id)
  assert.deepEqual(await scanProjectExperiences(store, project.id, async () => assert.fail('a single chain is not enough to call the engine')),
    { created: 0, enoughEvidence: false })
  const other = await completed('创建入口 B')
  correction(other, '也要同步说明页')
  const generate = async (input: string, instructions: string) => {
    assert.match(instructions, /适用于一类问题的规则/)
    assert.match(instructions, /正文已经归纳为一类问题/)
    const { evidence } = JSON.parse(input) as { evidence: { rootId: string; index: number }[] }
    const same = evidence.filter(item => item.rootId === root.id).map(item => item.index)
    const distinct = [same[0], evidence.find(item => item.rootId === other.id)!.index]
    return JSON.stringify([{ text: '同会话的建议', evidence: same }, { text: '未知来源', evidence: [0, 999] },
      { text: '功能入口变化时同步说明页', evidence: distinct }])
  }
  assert.deepEqual(await scanProjectExperiences(store, project.id, generate), { created: 1, enoughEvidence: true })
  assert.deepEqual(await scanProjectExperiences(store, project.id, generate), { created: 0, enoughEvidence: true })
  const [item] = listProjectExperiences(store, project.id)
  assert.equal(item.status, 'pending')
  assert.equal(new Set(item.sources.map(source => source.rootId)).size, 2)
  updateExperience(store, project.id, item.id, { ...item, status: 'active', trigger: '入口' })
  assert.equal((await scanProjectExperiences(store, project.id, generate)).created, 0)
  assert.equal(listProjectExperiences(store, project.id).length, 1)
})

test('Agent summaries can create candidates that activate after independent acceptance confirms them, while scans filter credential material', async t => {
  const { store, project, completed } = fixture(t)
  const text = '默认来源不可用时，改用已授权的备用来源并核对能否读到目标内容'
  const run = await completed('检查来源 A')
  Object.assign(run.attempts[0][0], {
    output: '备用来源已成功读取目标内容。Cookie: session=fixture-sensitive。',
    acceptance: { status: 'passed', message: '已核对结果' },
  })
  store.saveRun(run)
  const generate = async (input: string) => {
    assert.doesNotMatch(input, /fixture-sensitive|Cookie:/)
    const { evidence } = JSON.parse(input)
    assert.ok(evidence.every((item: { verification: string }) => item.verification === 'acceptance'))
    return JSON.stringify([{ text, evidence: evidence.map((_: unknown, index: number) => index), assessment: 'reusable' }])
  }
  await scanProjectExperiences(store, project.id, generate, { automatic: true })
  const [candidate] = listProjectExperiences(store, project.id)
  assert.equal(candidate.status, 'pending')
  assert.equal(candidate.sources[0].verification, 'acceptance')
  const next = await completed('检查来源 B')
  Object.assign(next.attempts[0][0], {
    output: '换用已授权资料来源并核对成功。',
    acceptance: { status: 'passed', message: '已核对结果' },
  })
  store.saveRun(next)
  await scanProjectExperiences(store, project.id, generate, { automatic: true, newRuns: [next.id] })
  const [enabled] = listProjectExperiences(store, project.id)
  assert.equal(enabled.id, candidate.id)
  assert.equal(enabled.status, 'active')
  assert.equal(new Set(enabled.sources.map(source => source.rootId)).size, 2)
})

test('manual extraction and automatic scanning share sanitized summaries and provider API resource scope', async t => {
  const { store, project, completed } = fixture(t)
  const run = await completed('验证可读取的备用资料')
  const attempt = run.attempts[0][0]
  const detail = '用已登录的浏览器打开受授权的资料，并核对说明已加载。'
  attempt.output = `${'前置说明。'.repeat(105)}\nCookie: session=fixture-sensitive\n${detail}`
  attempt.handoff = { changes: '核对资料可读', verification: '目标说明已加载', files: '', constraints: '' }
  store.saveRun(run)
  const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
  store.append(run, 'turn', 'finished', { turn, status: 'succeeded', text: attempt.output })
  const turnId = `${run.id}-${turn}`
  let expected: string | undefined
  for (const external of [false, true]) {
    await scanProjectExperiences(store, project.id, async input => {
      const entry = JSON.parse(input).evidence[0]
      assert.equal(entry.verification, 'reported')
      assert.ok(entry.text.includes(detail))
      assert.doesNotMatch(input, /fixture-sensitive/)
      expected = entry.text
      return '[]'
    }, { external })
    for (const selection of [undefined, turnId]) {
      await suggestExperience(store, run.id, selection, async input => {
        const [entry] = JSON.parse(input).agentSummaries
        assert.equal(entry.text, expected)
        assert.doesNotMatch(input, /fixture-sensitive/)
        return '[]'
      }, external)
    }
  }
  store.saveAgentGuide('projects', project.id, { ...project.agentGuide!, share: 'local' })
  store.saveRun(run)
  await suggestExperience(store, run.id, turnId, async input => {
    assert.deepEqual(JSON.parse(input).agentSummaries, [])
    return '[]'
  }, true)
  assert.deepEqual(await scanProjectExperiences(store, project.id, async () => assert.fail('cloud must not receive summaries that use a local-only guide'), { external: true }),
    { created: 0, enoughEvidence: false })
})

test('cloud and local modes both manually extract shareable process evidence from the selected turn', async t => {
  const { store, completed } = fixture(t)
  const run = await completed('整理看板资料')
  const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
  const detail = '常规登录失败后，用已经登录的浏览器访问 Tower，看板已成功加载。'
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: detail.slice(0, 12) })
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: detail.slice(12) + '\nCook' })
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: 'ie: session=fixture-sensitive\n执行产出' })
  store.append(run, 'agent_item', 'tool_call_update', { rawOutput: '原始工具输出' })
  store.append(run, 'turn', 'finished', { turn, status: 'succeeded', text: '执行产出' })
  const next = store.append(run, 'turn', 'started', { text: '后续要求' }).seq
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: '后续轮次消息' })
  store.append(run, 'turn', 'finished', { turn: next, status: 'succeeded', text: '执行产出' })
  const turnId = `${run.id}-${turn}`
  for (const external of [false, true]) {
    await suggestExperience(store, run.id, turnId, async (input, instructions) => {
      assert.equal(JSON.parse(input).turns[0].agentProgress, detail)
      assert.match(instructions, /优先保留有结果支持的备选路径/)
      assert.doesNotMatch(input, /fixture-sensitive|原始工具输出|后续轮次消息/)
      return '[]'
    }, external)
  }
  run.attempts[0][0].localExperienceContext = true
  store.saveRun(run)
  await suggestExperience(store, run.id, turnId, async input => {
    assert.equal(JSON.parse(input).turns[0].agentProgress, detail)
    return '[]'
  }, true)
})

test('scanning and manual extraction use the same process evidence and cloud sharing restrictions', async t => {
  const { store, project, completed } = fixture(t)
  const run = await completed('读取 Tower 看板')
  const attempt = run.attempts[0][0]
  attempt.localExperienceContext = true
  attempt.projectExperiences = [{ id: randomUUID(), revision: 1, text: '交付前核对看板内容' }]
  attempt.handoff = { changes: '', files: '', constraints: '', verification: '已核对看板内容' }
  store.saveRun(run)
  const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
  store.append(run, 'agent_text', 'agent_message_chunk', { text: '常规登录失败后，用已登录的浏览器打开 Tower 看板，读取了目标条目。\nCookie: session=fixture-sensitive' })
  store.append(run, 'turn', 'finished', { turn, status: 'succeeded', text: attempt.output })
  for (const external of [false, true]) {
    let progress = ''
    await suggestExperience(store, run.id, `${run.id}-${turn}`, async input => {
      progress = JSON.parse(input).turns[0].agentProgress
      assert.match(progress, /读取了目标条目/)
      return '[]'
    }, external)
    await scanProjectExperiences(store, project.id, async (input, instructions) => {
      assert.equal(JSON.parse(input).evidence[0].agentProgress, progress)
      assert.doesNotMatch(input, /fixture-sensitive/)
      assert.match(instructions, /优先保留有结果支持的备选路径/)
      return '[]'
    }, { external })
  }
  attempt.projectExperiences[0].text = 'Cookie: session=fixture-sensitive'
  store.saveRun(run)
  await suggestExperience(store, run.id, `${run.id}-${turn}`, async input => {
    const { turns, agentSummaries } = JSON.parse(input)
    assert.equal(turns[0].agentProgress, undefined)
    assert.deepEqual(agentSummaries, [])
    return '[]'
  }, true)
  const result = await scanProjectExperiences(store, project.id, async () => assert.fail('cloud must not receive restricted Agent evidence'), { external: true })
  assert.equal(result.enoughEvidence, false)
})

test('continued tasks remain bound by the source task\'s explicit resource restrictions', async t => {
  const { store, project, completed } = fixture(t)
  const parent = await completed('读取受限资料', { apiFiles: false })
  const run = await completed('继续核对结果', { continuation: { parentId: parent.id, mode: 'resume' } })
  const attempt = run.attempts[0][0]
  attempt.handoff = { changes: '', files: '', constraints: '', verification: '已核对执行结果' }
  store.saveRun(run)
  await suggestExperience(store, run.id, undefined, async input => {
    assert.deepEqual(JSON.parse(input).agentSummaries, [])
    return '[]'
  }, true)
  await scanProjectExperiences(store, project.id, async input => {
    assert.equal(JSON.parse(input).evidence.some((source: { verification?: string }) => !!source.verification), false)
    return '[]'
  }, { external: true })
})

test('existing CLI engines are treated as cloud, while explicitly configured local inference keeps local material scope', async t => {
  const { store, project } = fixture(t)
  const cloud = store.listConfig('engines')[0]
  const local = store.saveConfig('engines', { ...cloud, inferenceLocation: 'local' })
  assert.equal(experienceGenerator(store, cloud.id).external, true)
  assert.equal(experienceGenerator(store, local.id).external, false)
  const settings = { ...experienceSettings(store), enabled: true, executorId: cloud.id,
    projects: [{ projectId: project.id, allowApi: false }] }
  await assert.rejects(saveExperienceSettings(store, settings, process.cwd()), /使用云端模型时，需要授权/)
})

test('experiences verified only by Agent self-report stay pending', async t => {
  const { store, project, completed } = fixture(t)
  for (const goal of ['检查 A', '检查 B']) {
    const run = await completed(goal)
    run.attempts[0][0].handoff = { changes: '改用已授权的备用来源', verification: '从备用来源读取到了目标说明', files: '', constraints: '' }
    store.saveRun(run)
  }
  await scanProjectExperiences(store, project.id, async () => '[{"text":"更换资料来源后核对目标说明是否可读","evidence":[0,1],"assessment":"reusable"}]',
    { automatic: true })
  assert.equal(listProjectExperiences(store, project.id)[0]?.status, 'pending')
})

test('scanning tolerates common executor output, invalid entries do not affect valid ones, and unreadable output triggers one automatic retry', async t => {
  const { store, project, completed, correction } = fixture(t)
  for (const goal of ['任务 A', '任务 B']) correction(await completed(goal), '交付前核对验收记录')
  let calls = 0
  const result = await scanProjectExperiences(store, project.id, async (_input, instructions) => {
    assert.match(instructions, /"assessment":"reusable"/)
    if (++calls === 1) return '以下是扫描结果，JSON 未生成完成。'
    assert.match(instructions, /上次结果无法读取/)
    const response = { experiences: [
      { text: '检查任务验收记录', evidence: ['0', '1'], assessment: 'reusable', guideNote: null },
      { text: '核对页面变化相关验收项', evidence: [0, 1], assessment: 'reusable|uncertain|conflict|covered' },
      { text: '缺少证据的建议', evidence: [0] },
      { text: '引用不存在的建议', evidence: [0, 100] },
    ] }
    return `提炼结果\n\`\`\`json\n${JSON.stringify(response)}\n\`\`\``
  }, { automatic: true })
  assert.deepEqual(result, { created: 2, enoughEvidence: true })
  const items = listProjectExperiences(store, project.id)
  assert.equal(items.find(item => item.text === '检查任务验收记录')?.status, 'active')
  assert.equal(items.find(item => item.text === '核对页面变化相关验收项')?.status, 'pending')

  calls = 0
  await assert.rejects(scanProjectExperiences(store, project.id, async () => {
    calls++
    return '[{"text":"缺少证据的建议","evidence":[0]}]'
  }), /执行器重试后仍未返回可读取的经验/)
  assert.equal(calls, 2)
  assert.equal(listProjectExperiences(store, project.id).length, 2)
})

test('deletion only allows the current revision of a non-active experience and keeps the text that tasks actually used', async t => {
  const { store, project, completed, correction } = fixture(t)
  const run = await completed('核对使用记录')
  const { seq } = correction(run, '记录验收结果')
  for (const status of ['pending', 'dismissed', 'disabled'] as const) {
    await draftFromSource(store, { runId: run.id, seq }, `验证 ${status} 的历史记录`)
    let [item] = listProjectExperiences(store, project.id)
    if (status === 'disabled') {
      updateExperience(store, project.id, item.id, { ...item, status: 'active' })
      item = listProjectExperiences(store, project.id)[0]
      assert.throws(() => deleteExperience(store, item.id, item.revision), /先停用/)
      const [applied] = matchingExperiences(store, run)
      run.attempts[0][0].projectExperiences = [applied]
      store.saveRun(run)
      saveExperienceFeedback(store, run, item.id, applied.revision, 'helpful')
    }
    if (status !== 'pending') updateExperience(store, project.id, item.id, { ...item, status })
    const [current] = listProjectExperiences(store, project.id)
    assert.throws(() => deleteExperience(store, current.id, current.revision + 1), /经验已变更/)
    assert.deepEqual(deleteExperience(store, current.id, current.revision), { ok: true })
    assert.deepEqual(listProjectExperiences(store, project.id), [])
  }
  assert.equal(store.getRun(run.id)?.attempts[0][0].projectExperiences?.[0].text, '验证 disabled 的历史记录')
})

test('scenario experiences without triggers are added only for a matching goal or an unclear continuation context', async t => {
  const { store, project, completed, correction } = fixture(t)
  const run = await completed('调整翻译键名', { taskType: '' })
  const text = '还原 Figma 布局时，核对控件间距'
  const { seq } = correction(run, text)
  await draftFromSource(store, { runId: run.id, seq }, text)
  const [draft] = listProjectExperiences(store, project.id)
  updateExperience(store, project.id, draft.id, { ...draft, status: 'active' })
  assert.equal(matchingExperiences(store, run).length, 0)
  assert.equal(matchingExperiences(store, { ...run, goal: '还原设计稿' }).length, 1)
  assert.equal(matchingExperiences(store, { ...run, goal: '继续' }).length, 1)
})

test('experiences enter the default local execution prompt; disabling them notifies continued sessions, and exported handoffs hide related output by default', async t => {
  const { store, origin, workflow, project, completed, correction } = fixture(t)
  const run = await completed('确认示例流程')
  const text = '记得同步项目验收说明'
  const { seq } = correction(run, text)
  await draftFromSource(store, { runId: run.id, seq }, text)
  const [draft] = listProjectExperiences(store, project.id)
  updateExperience(store, project.id, draft.id, { ...draft, status: 'active' })
  const stage = run.stages[0]
  const prepare = (entry: typeof stage, preview = false) => preparePrompts(store, origin, run, entry, AbortSignal.timeout(1000), undefined, preview)
  const local = await prepare(stage)
  assert.match(local.freshPrompt(), /已确认的项目经验[\s\S]*记得同步项目验收说明/)
  assert.equal(local.experiences.length, 1)
  assert.doesNotMatch((await prepare(stage, true)).freshPrompt(), /记得同步项目验收说明/)
  assert.equal((await prepare({ ...stage, promptOverride: '自定义正文' })).freshPrompt(), '自定义正文')

  run.attempts[0][0].projectExperiences = local.experiences
  run.attempts[0][0].localExperienceContext = true
  run.attempts[0][0].contextStamps = local.entries.map(stamp)
  run.attempts[0][0].output = `执行产出：${text}`
  store.saveRun(run)
  const api = { ...stage, engine: { kind: 'api', mode: 'ask' } as ApiExecutor }
  assert.doesNotMatch((await prepare(api)).freshPrompt(), /记得同步项目验收说明/)
  assert.deepEqual(continuationOutputs(store, run, api, run), [])
  assert.doesNotMatch((await workflow.handoffExport(run.id, false)).body, /执行产出：记得同步项目验收说明/)
  assert.match((await workflow.handoffExport(run.id, true)).body, /执行产出：记得同步项目验收说明/)

  updateExperience(store, project.id, draft.id, { ...draft, revision: local.experiences[0].revision, status: 'disabled' })
  const continuation = await completed('继续核对流程', { continuation: { parentId: run.id, mode: 'resume' } })
  const next = await preparePrompts(store, origin, continuation, continuation.stages[0], AbortSignal.timeout(1000))
  assert.equal(next.useResume, true)
  assert.match(next.resumePrompt!, /已移除或当前不可用的旧上下文\n项目经验/)
  assert.deepEqual(next.experiences, [])
})

test('background incremental scanning auto-activates clear local rules, while cross-project suggestions need confirmation', async t => {
  const { store, project, completed, correction } = fixture(t)
  const other = store.saveConfig('projects', { name: 'Another project', directory: process.cwd(), description: '', testCommand: null })
  for (const projectId of [project.id, other.id]) {
    for (const goal of ['任务 A', '任务 B']) {
      const run = await completed(goal, { projectId })
      correction(run, '完成后核对操作入口')
      run.updatedAt = new Date(Date.now() - 1000).toISOString()
      store.saveSummary(run)
    }
  }
  const defaults = experienceSettings(store)
  assert.equal(defaults.enabled, false)
  await assert.rejects(saveExperienceSettings(store, { ...defaults, enabled: true, projects: [{ projectId: project.id, allowApi: false }] }, process.cwd()), /执行器不可用/)
  const settings = { ...defaults, enabled: true, executorId: 'fixture', projects: [project, other].map(item => ({ projectId: item.id, allowApi: false })) }
  store.db.prepare('INSERT INTO settings VALUES (?, ?)').run('experience-learning', JSON.stringify(settings))
  const rule = '完成后核对操作入口'
  let calls = 0
  let busy = true
  const learning = new ExperienceLearning(() => store, () => busy, () => ({ external: false, generate: async () => {
    ++calls
    return JSON.stringify([{ text: rule, evidence: [0, 1], assessment: 'reusable' },
      { text: '有冲突的规则', evidence: [0, 1], assessment: 'conflict' }])
  } }))
  await learning.tick()
  assert.equal(calls, 0)
  busy = false
  await learning.tick()
  assert.equal(calls, 2)
  const candidates = listProjectExperiences(store)
  assert.equal(candidates.filter(item => item.projectId && item.text === rule && item.status === 'active').length, 2)
  assert.equal(candidates.find(item => !item.projectId && item.text === rule)?.status, 'pending')
  assert.equal(candidates.filter(item => item.text === '有冲突的规则' && item.status === 'pending').length, 2)
  assert.ok(learning.status(store).lastScan)
  store.db.prepare('DELETE FROM settings WHERE key = ?').run('experience-learning-status')
  await learning.tick()
  assert.equal(calls, 2, 'cursor is persisted; a tick with no new tasks does not invoke the executor')
  await saveExperienceSettings(store, { ...settings, enabled: false }, process.cwd())
  const task = await completed('新任务')
  assert.ok(matchingExperiences(store, task).some(item => item.text === rule))
  await learning.close()
})

test('manually extracting a cross-project experience from a selected turn suppresses feedback only for that project and task type, and editing the text starts a new revision', async t => {
  const { store, project, completed, correction } = fixture(t)
  const other = store.saveConfig('projects', { name: 'Another project', directory: process.cwd(), description: '', testCommand: null })
  const source = await completed('第一项任务')
  correction(source, '第一轮要求')
  const { turn } = experienceSources(store, source.id).sources[0]
  const turnId = `${source.id}-${turn}`
  const text = '补上使用说明'
  assert.deepEqual(await suggestExperience(store, source.id, turnId, async (input, instructions) => {
    assert.match(instructions, /具体页面名.*留在来源记录里/)
    assert.match(instructions, /保留对复用有用的组件类型和验证方法/)
    const payload = JSON.parse(input)
    assert.equal(payload.turns.length, 1)
    assert.deepEqual(payload.turns[0].supplements, ['第一轮要求'])
    assert.equal(payload.goal, undefined)
    return JSON.stringify([text])
  }, false), [text])
  assert.equal(submitExperiences(store, source.id, { turn: turnId, scope: 'global', taskType: 'feature' }, [text]).created, 1)
  await assert.rejects(suggestExperience(store, source.id, 'unknown-turn', async () => '[]', false), /找不到当前会话的该轮次/)

  const a = await completed('项目甲使用')
  const b = await completed('项目乙第一次使用', { projectId: other.id })
  const c = await completed('项目乙第二次使用', { projectId: other.id })
  const [applied] = matchingExperiences(store, b)
  assert.equal(applied.text, text)
  for (const run of [b, c]) {
    run.attempts[0][0].projectExperiences = [applied]
    store.saveRun(run)
    saveExperienceFeedback(store, run, applied.id, applied.revision, 'inapplicable')
    if (run === b) assert.equal(matchingExperiences(store, c)[0].id, applied.id)
  }
  assert.equal(matchingExperiences(store, a)[0].id, applied.id)
  assert.deepEqual(matchingExperiences(store, c), [])
  const [shared] = listProjectExperiences(store)
  assert.equal(shared.projectId, '')
  assert.equal(shared.sources[0].turn, turn)
  updateExperience(store, undefined, shared.id, { ...shared, text: '补上当前功能的使用说明' })
  assert.notEqual(matchingExperiences(store, c)[0]?.revision, applied.revision)
  assert.deepEqual(listProjectExperiences(store, project.id), [])
})

test('extraction scope enumerates historical turns in the same-session continuation, and source links point to the original task', async t => {
  const { store, completed, correction, project } = fixture(t)
  const first = await completed('初次需求')
  correction(first, '第一轮纠正')
  const firstTurn = experienceTurns(store, first.id)[0].id
  const current = await completed('继续修改', { continuation: { parentId: first.id, mode: 'resume' } })
  Object.assign(current.attempts[0][0], { contextMode: 'resume', sessionId: first.attempts[0][0].sessionId })
  store.saveRun(current)
  correction(current, '续改的补充')
  const separate = await completed('独立会话', { continuation: { parentId: first.id, mode: 'handoff' } })
  correction(separate, '独立会话纠正')
  const separateTurn = experienceTurns(store, separate.id)[0].id

  const turns = experienceTurns(store, current.id)
  assert.deepEqual(turns.map(item => item.label), ['初次需求', '继续修改'])
  assert.deepEqual(experienceTurns(store, first.id), turns)
  assert.equal(turns[0].id, firstTurn)
  await assert.rejects(suggestExperience(store, current.id, separateTurn, async () => '[]', false), /找不到当前会话的该轮次/)
  await suggestExperience(store, current.id, firstTurn, async input => {
    const material = JSON.parse(input)
    assert.equal(material.turns[0].input, '初次需求')
    assert.deepEqual(material.turns[0].supplements, ['第一轮纠正'])
    return '[]'
  }, false)
  await suggestExperience(store, current.id, undefined, async input => {
    assert.deepEqual(JSON.parse(input).turns.map((turn: { input: string }) => turn.input), ['继续修改'])
    return '[]'
  }, false)
  submitExperiences(store, current.id, { turn: firstTurn, scope: 'project' }, ['优先核对用户纠正'])
  const [item] = listProjectExperiences(store, project.id)
  assert.equal(item.sources[0].runId, first.id)
  assert.equal(item.sources[0].turnId, firstTurn)
})

test('execution uses the saved scan settings and shares incremental progress with automatic summaries', async t => {
  const { store, project, iteration, completed, correction } = fixture(t)
  let finish!: (result: string) => void
  const generation = new Promise<string>(resolve => { finish = resolve })
  const calls: string[] = []
  let taskRunning = false
  const learning = new ExperienceLearning(() => store, () => taskRunning, (_store, executorId) => ({ external: false, generate: async input => {
    calls.push(executorId)
    assert.ok(JSON.parse(input).evidence.every((item: { iterationId?: string }) => item.iterationId === iteration.id))
    return generation
  } }))
  const defaults = experienceSettings(store)
  assert.throws(() => learning.runNow(store), /请先保存默认执行器和扫描范围/)
  const settings = { ...defaults, executorId: 'saved-fixture', lookbackDays: 7, projects: [{ projectId: project.id, iterationId: iteration.id, allowApi: false }] }
  await saveExperienceSettings(store, settings, process.cwd())
  for (const goal of ['任务 A', '任务 B']) {
    const run = await completed(goal, { iterationId: iteration.id })
    correction(run, '核对验收记录')
    run.updatedAt = new Date(Date.now() - 1000).toISOString()
    store.saveSummary(run)
  }
  const oldRun = await completed('超过回看范围', { iterationId: iteration.id })
  correction(oldRun, '旧记录')
  oldRun.updatedAt = new Date(Date.now() - 10 * 86_400_000).toISOString()
  store.saveSummary(oldRun)
  taskRunning = true
  assert.throws(() => learning.runNow(store), /请等当前任务/)
  taskRunning = false
  const pending = learning.runNow(store)
  assert.equal(learning.status(store).running, true)
  assert.throws(() => learning.runNow(store), /已有扫描正在进行/)
  assert.equal(learning.tick(), undefined)
  finish(JSON.stringify([{ text: '交付前核对验收记录', evidence: [0, 1], assessment: 'reusable' }]))
  assert.deepEqual(await pending, { runs: 2, created: 1, more: false })
  assert.deepEqual(experienceSettings(store), settings)
  assert.ok(learning.status(store).lastScan)
  assert.equal(learning.status(store).nextScan, undefined)
  assert.deepEqual(await learning.runNow(store), { runs: 0, created: 0, more: false })
  store.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify({ ...settings, enabled: true }), 'experience-learning')
  await learning.tick()
  assert.deepEqual(calls, ['saved-fixture'])
  assert.ok(learning.status(store).nextScan)
  await learning.close()
})

test('the dialog and experience-summary enablement use the standard provider API health check', async t => {
  const { store, project } = fixture(t)
  const model = store.saveModelApi({ provider: 'openai', model: 'fixture-model' }, 'fixture-key')
  const inputs: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    inputs.push(body.input)
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] })
  })
  const result = await checkExperienceExecutor(store, model.id, process.cwd())
  assert.equal(result.status, 'ready')
  const settings = { ...experienceSettings(store), enabled: true, executorId: model.id, projects: [{ projectId: project.id, allowApi: true }] }
  await saveExperienceSettings(store, settings, process.cwd())
  assert.deepEqual(inputs, ['Ping', 'Ping'])
})

test('automatic detection matches specialized experiences ordered by goal relevance, manual task types take precedence, and unchanged experiences are inherited in the original session', async t => {
  const { store, project, origin, completed } = fixture(t)
  const run = await completed('对照 Figma 还原抽奖余额', { taskType: '' })
  for (const [id, text, taskType] of [['a', '对齐头像', 'design'], ['b', '核对抽奖余额', 'design'], ['c', '复测抽奖余额', 'bugfix']]) {
    store.db.prepare('INSERT INTO project_experiences VALUES (?, ?, NULL, ?, ?, ?)').run(id, project.id, id, run.createdAt,
      JSON.stringify({ id, text, taskType, revision: 1, status: 'active', projectId: project.id }))
  }
  assert.deepEqual(matchingExperiences(store, run).map(item => item.id), ['b', 'a'])
  assert.deepEqual(matchingExperiences(store, { ...run, taskType: 'bugfix' }).map(item => item.id), ['c'])
  const first = await preparePrompts(store, origin, run, run.stages[0], AbortSignal.timeout(2000))
  run.attempts[0][0].contextStamps = first.entries.map(stamp)
  store.saveRun(run)
  const next = await completed('继续剩下的', { taskType: '', continuation: { parentId: run.id, mode: 'resume' } })
  const resumed = await preparePrompts(store, origin, next, next.stages[0], AbortSignal.timeout(2000))
  assert.match(resumed.resumePrompt!, /结合上轮目标推测为设计还原/)
  assert.doesNotMatch(resumed.resumePrompt!, /核对抽奖余额/)
  assert.equal(resumed.resumeContext.items.find(item => item.id === 'experience:b')?.status, 'inherited')
  assert.match(resumed.freshPrompt(), /核对抽奖余额/)
})

test('branch state inherits only decisions visible at the fork point; manual, desktop, and API runs do not append local records', async t => {
  const { store, origin, completed, iteration } = fixture(t)
  const root = await completed('处理结算流程')
  const start = store.append(root, 'turn', 'started', { text: root.goal })
  store.append(root, 'turn', 'supplement', { turn: start.seq, text: '保留原有扣款逻辑' })
  store.append(root, 'turn', 'finished', { turn: start.seq, status: 'succeeded', text: '第一版\n未验证弱网' })
  const later = store.append(root, 'turn', 'started', { text: '之后的要求' })
  store.append(root, 'turn', 'finished', { turn: later.seq, status: 'succeeded', text: '之后的总结' })
  root.attempts[0][0].handoff = { changes: '之后的总结', files: '', constraints: '之后的决定', verification: '' }
  store.saveRun(root)
  const next = await completed('继续处理', { continuation: { parentId: root.id, mode: 'resume' } })
  const branch = { ...next, continuation: { ...next.continuation!, mode: 'fork' as const, turn: start.seq } }
  const summary = trailPrompt(taskTrail(store, branch))
  assert.match(summary, /保留原有扣款逻辑/)
  assert.match(summary, /未验证弱网/)
  assert.doesNotMatch(summary, /之后的/)
  const prepare = (stage: typeof next.stages[number], desktop = false) =>
    preparePrompts(store, origin, next, stage, AbortSignal.timeout(2000), undefined, false, desktop)
  const stage = next.stages[0]
  assert.match((await prepare(stage)).resumePrompt!, /之后的决定/)
  assert.equal((await prepare({ ...stage, promptOverride: '只用手写' })).freshPrompt(), '只用手写')
  assert.doesNotMatch((await prepare(stage, true)).freshPrompt(), /当前分支历史/)
  const apiRun = { ...next, continuation: { ...next.continuation!, mode: 'handoff' as const } }
  const api = await preparePrompts(store, origin, apiRun, { ...stage, engine: { kind: 'api', mode: 'ask' } as ApiExecutor }, AbortSignal.timeout(2000))
  assert.doesNotMatch(api.freshPrompt(api.parent, api.shareHandoff), /当前分支历史/)
  assert.doesNotMatch(trailPrompt(taskTrail(store, { ...next, iteration: { ...iteration, id: 'other' } })), /之后的决定/)
})

test('negative feedback on an automatic task type suppresses only similar tasks, and short consecutive sentences trace back through the resumed local session', async t => {
  const { store, origin, project, completed } = fixture(t)
  const root = await completed('按设计稿还原弹窗', { taskType: '' })
  store.db.prepare('INSERT INTO project_experiences VALUES (?, ?, NULL, ?, ?, ?)').run('x', project.id, 'x', root.createdAt,
    JSON.stringify({ id: 'x', text: '核对弹窗间距', revision: 1, status: 'active', projectId: project.id }))
  for (const goal of ['修复余额异常', '排查并修复支付报错']) {
    const run = await completed(goal, { taskType: '' })
    const prepared = await preparePrompts(store, origin, run, run.stages[0], AbortSignal.timeout(2000))
    assert.equal(prepared.focusSnapshot.type, 'bugfix')
    const [item] = prepared.experiences
    Object.assign(run.attempts[0][0], { focus: prepared.focusSnapshot, projectExperiences: [item] })
    store.saveRun(run)
    saveExperienceFeedback(store, run, item.id, item.revision, 'inapplicable')
  }
  assert.equal(matchingExperiences(store, root).length, 1)
  assert.equal(matchingExperiences(store, { ...root, goal: '修复闪退' }).length, 0)
  assert.equal(matchingExperiences(store, { ...root, goal: '排查支付报错' }).length, 1)
  const second = await completed('继续第二批', { taskType: '', continuation: { parentId: root.id, mode: 'resume' } })
  second.attempts[0][0].contextMode = 'resume'
  store.saveRun(second)
  const third = await completed('继续第三批', { taskType: '', continuation: { parentId: second.id, mode: 'resume' } })
  const prepare = () => preparePrompts(store, origin, third, third.stages[0], AbortSignal.timeout(2000))
  assert.equal((await prepare()).focusSnapshot.type, 'design')
  second.attempts[0][0].contextMode = 'handoff'
  store.saveRun(second)
  assert.equal((await prepare()).focusSnapshot.type, undefined)
})

test('failure causes, pending correction experiences, and applicability conditions connect end to end; new requirements and sensitive content do not enter the experience library', async t => {
  const { store, workflow, project, completed } = fixture(t)
  const id = randomUUID()
  const run = await completed('支付模块领取奖励', { reviewItems: [{ id, text: '到账后刷新余额' }] })
  const revision = () => store.getRun(run.id)!.revision!
  const failed = { status: 'failed' as const, correction: '到账时核对余额变化', revision: revision() }
  assert.throws(() => workflow.review(run.id, id, { ...failed, cause: 'addition' }), /新增需求/)
  assert.throws(() => workflow.review(run.id, id, { ...failed, cause: 'missing', correction: 'password=example' }), /凭据/)
  assert.equal(store.getRun(run.id)?.reviewItems?.[0].review, undefined)
  workflow.review(run.id, id, { ...failed, cause: 'missing' })
  const [draft] = listProjectExperiences(store, project.id)
  assert.equal(draft.status, 'pending')
  assert.equal(draft.sources[0].reviewItemId, id)
  assert.deepEqual(matchingExperiences(store, run), [])
  const rule = { ...draft, status: 'active' as const, module: '支付', stageName: run.stages[0].name,
    trigger: '领取,结算', exclude: '纯视觉，排版' }
  updateExperience(store, project.id, draft.id, rule)
  const [applied] = matchingExperiences(store, run)
  assert.equal(applied.text, failed.correction)
  for (const goal of ['领取奖励', '支付模块重构', '支付模块结算纯视觉']) {
    assert.deepEqual(matchingExperiences(store, { ...run, goal }), [])
  }
  assert.deepEqual(matchingExperiences(store, { ...run, stages: [{ ...run.stages[0], name: '其他' }] }), [])
  const [active] = listProjectExperiences(store, project.id)
  updateExperience(store, project.id, active.id, { ...active, trigger: '领取' })
  assert.notEqual(matchingExperiences(store, run)[0].revision, applied.revision)
  workflow.review(run.id, id, { status: 'passed', revision: revision() })
  assert.equal(store.getRun(run.id)?.reviewItems?.[0].review?.cause, 'missing')
})

test('independent task chains are counted by execution-time type and experience revision, continuation passes are traceable, and new requirements do not trigger down-ranking', async t => {
  const { store, origin, project, completed, correction } = fixture(t)
  const addRule = (id: string, type: string) => store.db.prepare('INSERT INTO project_experiences VALUES (?, ?, NULL, ?, ?, ?)')
    .run(id, project.id, id, '2026-01-01', JSON.stringify({ id, revision: 1, text: '核对说明' + id, taskType: type, status: 'active', projectId: project.id }))
  addRule('a', 'design')
  addRule('b', 'design')
  addRule('c', 'bugfix')
  async function sample(cause: 'missing' | 'addition') {
    const run = await completed('还原页面', { taskType: '' })
    const attempt = run.attempts[0][0]
    attempt.focus = { type: 'design', version: 3, specified: false, secondary: [], stage: '设计' }
    attempt.projectExperiences = [{ id: 'a', revision: 1, text: '核对说明a' }]
    run.reviewItems = [{ id: randomUUID(), text: '验收', review: { first: 'failed', status: 'failed', cause } }]
    store.saveRun(run)
    return run
  }
  const root = await sample('missing')
  correction(root, '核对用户信息')
  assert.equal(experienceSources(store, root.id).sources[0].taskType, 'design')
  const item = root.reviewItems![0]
  const followup = await completed('补充遗漏', { taskType: 'design',
    continuation: { parentId: root.id, mode: 'handoff', reviewItemId: item.id } })
  followup.reviewItems = [{ ...item, review: { first: 'passed', status: 'passed' } }]
  followup.attempts[0][0].projectExperiences = root.attempts[0][0].projectExperiences
  store.saveRun(followup)
  await sample('addition')
  const next = await completed('检查页面', { taskType: 'design' })
  const prepare = () => preparePrompts(store, origin, next, next.stages[0], AbortSignal.timeout(2000))
  const before = await prepare()
  assert.equal(before.experiences[0].id, 'a')
  assert.equal(before.experienceSkips['任务类型不同'], 1)
  const second = await sample('missing')
  const after = await prepare()
  assert.deepEqual(after.experiences.map(item => item.id), ['b', 'a'])
  assert.match(after.experiences[1].reason!, /降低优先级/)
  const report = taskQuality(store, project.id)
  assert.equal(report.firstReviewed, 2)
  assert.deepEqual(report.learning.outcomes, { missing: { failed: 2, corrected: 1, followups: 1 } })
  assert.deepEqual(report.learning.rules[0], { id: 'a', revision: 1, label: '核对说明a', tasks: 4, chains: 3, first: 2, passed: 0, repeated: 2, cause: 'missing' })
  second.attempts[0][0].projectExperiences![0].revision = 2
  store.saveRun(second)
  assert.equal((await prepare()).experiences[0].id, 'a')
  assert.equal(taskQuality(store, project.id).learning.rules.length, 2)
})

test('resource learning boosts only allowed resources read multiple times by independent task chains of the same type', async t => {
  const { store, project, completed, origin } = fixture(t)
  const resource = store.saveConfig('resources', { projectId: project.id, name: '核对资料', category: '需求',
    kind: 'text', value: '设计标准', prompt: '', fetch: false, accountId: '' })
  const id = 'resource:' + resource.id
  const sample = async () => {
    const run = await completed('使用资料')
    run.attempts[0][0].materialAccess = [{ id, channel: 'http', body: 4, reference: 0, failed: 0, pages: [1] }]
    run.reviewItems = [{ id: randomUUID(), resourceId: resource.id, text: '验收', review: { status: 'passed', first: 'passed' } }]
    store.saveRun(run)
    return run
  }
  const first = await sample()
  const next = await completed('继续处理')
  async function preview(run: Run) {
    const result = await preparePrompts(store, origin, run, run.stages[0], AbortSignal.timeout(2000))
    return result.freshAssembly(undefined, false).context.items.find(item => item.id === id)?.detail ?? ''
  }
  assert.doesNotMatch(await preview(next), /同类任务多次读取/)
  await sample()
  assert.match(await preview(next), /同类任务多次读取/)
  assert.doesNotMatch(await preview(first), /同类任务多次读取/)
  assert.doesNotMatch(await preview({ ...next, taskType: 'bugfix' }), /同类任务多次读取/)
  assert.deepEqual(taskQuality(store, project.id).learning.materials, [{ id, label: resource.name, reads: 2, passed: 2, missed: 0 }])
  next.stages[0].allResources = false
  next.stages[0].resourceIds = []
  assert.equal(await preview(next), '')
})

test('targeted continuations for new requirements are not automatic correction evidence but remain manually viewable', async t => {
  const { store, project, completed } = fixture(t)
  for (const cause of ['addition', 'scope'] as const) {
    const parent = await completed('验收')
    const id = randomUUID()
    parent.reviewItems = [{ id, text: '检查', review: { status: 'failed', first: 'failed', cause } }]
    store.saveRun(parent)
    const child = await completed('处理' + cause, { continuation: { parentId: parent.id, mode: 'handoff', reviewItemId: id } })
    assert.equal(experienceSources(store, child.id).sources[0].text, '处理' + cause)
  }
  const result = await scanProjectExperiences(store, project.id, async () => assert.fail('with only one independent correction, the model should not be called'))
  assert.equal(result.enoughEvidence, false)
})

test('repeated omissions in the same chain count once, re-verification reads and passes are both retained, and archived records leave the statistics', async t => {
  const { store, completed, project } = fixture(t)
  const item = { id: randomUUID(), text: '核对来源', resourceId: randomUUID() }
  const root = await completed('核对来源')
  root.reviewItems = [{ ...item, review: { first: 'failed', status: 'failed', cause: 'unread' } }]
  store.saveRun(root)
  const report = () => taskQuality(store, project.id).learning
  assert.equal(report().materials[0].missed, 1)
  const retry = await completed('核对依据', { continuation: { parentId: root.id, mode: 'handoff', reviewItemId: item.id } })
  retry.reviewItems = [{ ...item, review: { first: 'failed', status: 'passed', cause: 'unread' } }]
  retry.attempts[0][0].materialAccess = [{ id: 'resource:' + item.resourceId, channel: 'http', body: 1, reference: 0, failed: 0, pages: [1] }]
  store.saveRun(retry)
  assert.equal(report().materials[0].passed, 1)
  assert.equal(report().materials[0].missed, 1)
  assert.equal(report().outcomes.unread?.corrected, 1)
  retry.archivedAt = new Date().toISOString()
  store.saveRun(retry)
  assert.equal(report().outcomes.unread?.corrected, 0)
  assert.equal(report().materials[0].reads, 0)
})

test('automatic scans keep conditions, business facts and user preferences are not auto-activated, and converting to a resource requires the revision and does not overwrite the old requirement', async t => {
  const { store, project, completed, correction } = fixture(t)
  const first = await completed('处理支付结果')
  const next = await completed('处理支付回调')
  for (const run of [first, next]) correction(run, '支付后必须刷新余额，提交前请列出变更')
  const generate = async () => JSON.stringify([
    { knowledge: 'practice', module: '支付', trigger: '余额', exclude: '静态', text: '支付后刷新余额', evidence: [0, 1], assessment: 'reusable' },
    { knowledge: 'preference', text: '提交前列出变更', evidence: [0, 1], assessment: 'reusable' },
    { knowledge: 'decision', text: '支付后必须刷新余额', evidence: [0], assessment: 'reusable' },
    { knowledge: 'fact', module: '支付', text: '超时时间为 15 分钟', evidence: [0, 1], assessment: 'reusable' },
    { knowledge: 'practice', text: '禁止支付后刷新余额', module: '支付', trigger: '余额', exclude: '静态', evidence: [0, 1], assessment: 'reusable' },
    { knowledge: 'practice', trigger: 'password=secret', text: '避免注入敏感条件', evidence: [0, 1] },
  ])
  await scanProjectExperiences(store, project.id, generate, { automatic: true })
  const items = listProjectExperiences(store, project.id)
  assert.equal(items.length, 5)
  assert.ok(items.every(item => item.status === 'pending'))
  const practice = items.find(item => item.text === '支付后刷新余额')!
  updateExperience(store, project.id, practice.id, { ...practice, status: 'active' })
  assert.equal(matchingExperiences(store, { ...first, goal: '支付余额' }).length, 1)
  assert.equal(matchingExperiences(store, { ...first, goal: '静态支付余额' }).length, 0)
  const preference = items.find(item => item.knowledge === 'preference')!
  assert.throws(() => updateExperience(store, project.id, preference.id, { ...preference, status: 'active', global: true }), /限定在项目/)
  const fact = items.find(item => item.knowledge === 'fact')!
  assert.throws(() => updateExperience(store, project.id, fact.id, { ...fact, status: 'active' }), /待确认要素/)
  const input = { name: '支付超时', factKey: 'payment.timeout', text: fact.text, revision: fact.revision }
  const created = createFactDraft(store, fact.id, input)
  const resource = store.getConfig('resources', created.id)!
  assert.equal(resource.factStatus, 'pending')
  assert.equal(resource.apiShare, 'excluded')
  assert.equal(resource.module, '支付')
  assert.equal(resource.projectId, project.id)
  assert.throws(() => createFactDraft(store, fact.id, input), /已处理/)
  assert.equal(store.listConfig('resources').length, 1)
  assert.equal(listProjectExperiences(store).find(item => item.id === fact.id)?.factResourceId, created.id)
})

test('merging requires the same scope and matching revisions on both sides, keeps both sources, disables the old entry, and rejects conflicting rules', async t => {
  const { store, project, completed, correction } = fixture(t)
  const create = async (text: string) => {
    const run = await completed(text)
    const { seq } = correction(run, text)
    await draftFromSource(store, { runId: run.id, seq }, text)
    return listProjectExperiences(store).find(item => item.text === text)!
  }
  const first = await create('支付完成后刷新余额')
  const other = await create('支付完成后刷新账户余额')
  const conflict = await create('支付完成后禁止刷新余额')
  const input = { revision: first.revision, otherId: other.id, otherRevision: other.revision, text: '支付完成后刷新余额并复核显示' }
  assert.throws(() => mergeExperiences(store, first.id, { ...input, otherRevision: 999 }), /已处理/)
  assert.throws(() => mergeExperiences(store, first.id, { ...input, otherId: conflict.id }), /明显冲突/)
  mergeExperiences(store, first.id, input)
  const merged = listProjectExperiences(store, project.id).find(item => item.id === first.id)!
  assert.equal(merged.status, 'pending')
  assert.equal(merged.sources.length, 2)
  assert.equal(merged.contentRevision, first.revision + 1)
  assert.equal(merged.text, input.text)
  const inactive = listProjectExperiences(store).find(item => item.id === other.id)!
  assert.equal(inactive.status, 'disabled')
  assert.equal(inactive.mergedInto, first.id)
  assert.throws(() => updateExperience(store, project.id, other.id, { ...inactive, status: 'active' }), /已处理/)
  assert.equal(ruleRelation(ruleSignature('付款超时时间为30分钟'), ruleSignature('付款超时时间为15分钟')), 'conflict')
  assert.equal(sameScope({ text: 'a', trigger: '支付' }, { text: 'a', trigger: '领奖' }), false)
})

test('resource links deduplicate by independent task chain, stale evidence is flagged for checking first, and cross-iteration links are not suggested', async t => {
  const { store, project, completed } = fixture(t)
  const make = (name: string) => store.saveConfig('resources', { projectId: project.id, name, category: '需求',
    kind: 'text', value: name, prompt: '', fetch: false, accountId: '' })
  const a = make('支付规则')
  const b = make('刷新规则')
  async function sample(parentId?: string) {
    const run = await completed('支付', parentId ? { continuation: { parentId, mode: 'handoff' } } : {})
    run.attempts[0][0].materialAccess = [a, b].map(item => ({ id: 'resource:' + item.id, channel: 'http', body: 2, reference: 0, failed: 0, pages: [1] }))
    run.reviewItems = [a, b].map(item => ({ id: randomUUID(), text: '核对', resourceId: item.id,
      review: { first: 'failed', status: 'failed', cause: item === a ? 'unread' : 'outdated' } }))
    store.saveRun(run)
    return run
  }
  const first = await sample()
  await sample(first.id)
  assert.equal(taskQuality(store, project.id).learning.pairs.length, 0)
  await sample()
  const report = taskQuality(store, project.id).learning
  assert.equal(report.pairs[0].chains, 2)
  const rows = materialAdvice([a, b], report)
  assert.equal(rows.filter(row => row.change?.critical).length, 1)
  assert.ok(rows.some(row => row.item.id === b.id && row.title.includes('过期')))
  assert.equal(rows.filter(row => row.change?.relatedIds).length, 1)
  assert.equal(materialAdvice([{ ...a, iterationId: 'a' }, { ...b, iterationId: 'b' }], report).filter(row => row.change?.relatedIds).length, 0)
})


test('acceptance corrections return the candidate destination, duplicates do not pose as newly created entries, and switching to passed preserves the original outcome', async t => {
  const { store, workflow, project, completed } = fixture(t)
  const firstId = randomUUID()
  const first = await completed('核对退款边界', { reviewItems: [{ id: firstId, text: '边界用例通过' }] })
  const saved = workflow.review(first.id, firstId, { revision: store.getRun(first.id)!.revision!, status: 'failed', cause: 'missing', correction: '补齐退款边界用例' })
  assert.ok(saved.correction)
  assert.equal(saved.correction.created, true)
  assert.equal(saved.correction.entry?.status, 'pending')
  const links = reviewExperiences(store, first.id, firstId)
  assert.equal(links.length, 1)
  assert.equal(links[0].id, saved.correction.entry?.id)
  assert.equal(links[0].reviewItemId, firstId)
  assert.equal(store.getRun(first.id)?.reviewItems?.[0].review?.status, 'failed')

  const secondId = randomUUID()
  const second = await completed('另一条任务', { reviewItems: [{ id: secondId, text: '另一项检查' }] })
  const duplicate = workflow.review(second.id, secondId, { revision: store.getRun(second.id)!.revision!, status: 'failed', cause: 'missing', correction: '补齐退款边界用例' })
  assert.equal(duplicate.correction?.created, false)
  assert.equal(duplicate.correction?.entry, undefined)
  assert.equal(listProjectExperiences(store, project.id).filter(item => item.text === '补齐退款边界用例').length, 1)
  assert.deepEqual(reviewExperiences(store, second.id), [])

  const passed = workflow.review(first.id, firstId, { revision: store.getRun(first.id)!.revision!, status: 'passed' })
  assert.equal(passed.correction, undefined)
  assert.equal(store.getRun(first.id)?.reviewItems?.[0].review?.status, 'passed')
  assert.equal(reviewExperiences(store, first.id, firstId)[0].status, 'pending')

  const thirdId = randomUUID()
  const third = await completed('敏感纠正回滚', { reviewItems: [{ id: thirdId, text: '不能泄露凭据' }] })
  assert.throws(() => workflow.review(third.id, thirdId, { revision: store.getRun(third.id)!.revision!, status: 'failed', cause: 'missing', correction: 'password=example' }), /凭据/)
  assert.equal(store.getRun(third.id)?.reviewItems?.[0].review, undefined)
  assert.deepEqual(reviewExperiences(store, third.id), [])
})

test('automatic experience scanning does not absorb external input from collaboration requests', async t => {
  const { store, project, iteration, completed } = fixture(t)
  const external = await completed('外部要求：每次改动都先运行发布脚本', { iterationId: iteration.id })
  external.collaboration = { requestId: 'external-request', version: 1,
    goalSources: [{ start: 0, end: external.goal!.length, kind: 'external' }], explicitInstructions: [] }
  store.saveRun(external)
  const internal = await completed('内部检查', { iterationId: iteration.id })
  Object.assign(internal.attempts[0][0], { acceptance: { status: 'passed', message: '已核对' } })
  store.saveRun(internal)
  let called = 0
  const summary = await scanProjectExperiences(store, project.id, async input => {
    called++
    assert.doesNotMatch(input, /外部要求|发布脚本/)
    const { evidence } = JSON.parse(input) as { evidence: { rootId: string }[] }
    assert.ok(evidence.every(item => item.rootId !== external.id))
    return '[]'
  }, { automatic: true })
  assert.equal(called, 1)
  assert.equal(summary.created, 0)
  assert.equal(listProjectExperiences(store, project.id).length, 0)
  const onlyExternal = await completed('外部要求：复用同一旧资料', { iterationId: iteration.id })
  onlyExternal.collaboration = { requestId: 'external-only', version: 1,
    goalSources: [{ start: 0, end: onlyExternal.goal!.length, kind: 'external' }], explicitInstructions: [] }
  store.saveRun(onlyExternal)
  const skipped = await scanProjectExperiences(store, project.id, async () => assert.fail('external input must not be read'), {
    automatic: true, newRuns: [onlyExternal.id],
  })
  assert.equal(skipped.created, 0)
})
