import assert from 'node:assert/strict'
import { test } from 'node:test'
import { focusedExcerpt, legacyType, rankSources, sourceBudgets, taskFocus } from '../server/run/task-focus.ts'
import { taskTypeGroups, taskTypeLabel } from '../shared/context.ts'
import { preferencesSchema } from '../server/preferences.ts'
import { trailPrompt } from '../server/run/task-trail.ts'

test('区分方案中的实现、已确认的范围和等待确认的执行条件', () => {
  const infer = (goal: string) => taskFocus({ title: '', brief: '', goal })
  assert.equal(infer('分析两个方向\n1 新增逻辑\n2 分支实现\n哪个方向更合理').type, 'feasibility')
  assert.doesNotMatch(infer('先处理范围内 已确认的问题').hint, /未经允许/)
  assert.match(infer('先确认范围再修改').hint, /未经允许/)
  assert.equal(infer('使用NewUIhome').subjectHit('Figma使用规范'), false)
  assert.equal(infer('使用NewUIhome').subjectHit('NewUIhome 翻译'), true)
  assert.equal(infer('在Z:\\Workspace\\git\\web 创建 worktree').historyHit('git show 验证 web'), false)
})

test('续接只重排可见证据，保留用户决定、问题来源与最近失败，完整交接仍有验证记录', () => {
  const render = (goal?: string) => trailPrompt({ truncated: false, items: [
    { runId: 'new', label: '任务目标', text: '继续' },
    { runId: 'new', label: 'Agent 自报验证', text: '登录读取失败' },
    { runId: 'old', label: '用户决定', text: '保留分支' },
    { runId: 'old', label: 'Agent 报告', text: '清单使用自编号' },
    { runId: 'old', label: 'Agent 自报验证', text: '旧页面截图' },
  ] }, 800, goal ? taskFocus({ title: '', brief: '', goal }) : undefined)
  assert.match(render('重试'), /登录读取失败/)
  assert.match(render('输出 issue ID'), /保留分支[\s\S]*自编号/)
  assert.doesNotMatch(render('输出 issue ID'), /截图|登录读取失败/)
  assert.match(render(), /旧页面截图/)
})

test('一般续改限制重复背景，用户约束独立保留，重试可恢复失败详情', () => {
  const items = [
    { runId: 'last', label: '任务目标' as const, text: '调整表单' },
    { runId: 'last', label: 'Agent 记录的约束' as const, text: '表单'.repeat(100) },
    { runId: 'last', label: 'Agent 自报验证' as const, text: '表单验证失败' + '证据'.repeat(90) },
    { runId: 'first', label: '用户约束' as const, text: '保留旧接口' + '规则'.repeat(100) },
  ]
  const render = (goal: string) => trailPrompt({ items, truncated: false }, 800, taskFocus({ goal, title: '', brief: '' }))
  assert.match(render('调整表单位置'), /保留旧接口/)
  assert.doesNotMatch(render('调整表单位置'), /表单验证失败/)
  assert.match(render('重试'), /表单验证失败/)
})

test('排查和实现分析不自动要求修复，明确修复和任务类型仍优先', () => {
  const focus = (goal: string) => taskFocus({ goal, brief: '', title: '' }, '修复上轮故障')
  assert.equal(focus('排查集卡活动的预载策略与实施逻辑').type, undefined)
  assert.match(focus('排查加载异常').hint, /排查原因/)
  assert.match(focus('分析当前预载实现').hint, /分析现有实现/)
  assert.equal(focus('排查并修复加载异常').type, 'bugfix')
  assert.equal(focus('继续排查加载异常').type, undefined)
})

test('业务调整可选为默认类型，关联专用指引、需求和验收资料', () => {
  const type = 'business-change'
  assert.equal(taskTypeLabel(type), '业务调整')
  assert.equal(taskTypeGroups.flatMap(group => group.types).filter(item => item === type).length, 1)
  assert.equal(preferencesSchema.shape.defaultTaskType.parse(type), type)
  const task = { title: '', brief: '', goal: '调整奖励领取条件，新增等级限制' }
  const focus = taskFocus(task)
  assert.equal(focus.type, type)
  assert.deepEqual(focus.categories, ['需求', '验收', '开发约定'])
  assert.equal(legacyType(task.goal), 'development')
  assert.equal(taskFocus({ ...task, taskType: 'development' }).type, 'development')
  assert.equal(taskFocus({ ...task, goal: '继续落实' }, task.goal).type, type)
})

test('业务调整区分修复、验证、视觉和否定要求', () => {
  const infer = (goal: string) => taskFocus({ title: '', brief: '', goal }).type
  assert.equal(infer('业务调整'), 'business-change')
  assert.equal(infer('奖励结算方式改为按周结算'), 'business-change')
  assert.equal(infer('只验证业务规则调整后的结果'), 'verification')
  assert.equal(infer('修复业务调整后余额不对的问题'), 'bugfix')
  assert.equal(infer('调整按钮间距，不修改业务逻辑'), 'design')
  assert.equal(infer('不要调整领取条件'), undefined)
})

test('目标推断优先保留用户指定类型，短句可参考上轮，缺乏线索时不强行分类', () => {
  const task = { title: '', brief: '', goal: '对照 Figma 还原奖励弹窗，先给方案' }
  const design = taskFocus(task)
  assert.equal(design.type, 'design')
  assert.match(design.hint, /确认要求/)
  assert.equal(taskFocus({ ...task, taskType: 'verification' }).type, 'verification')
  assert.deepEqual(taskFocus({ ...task, taskType: 'constructor' }).categories, [])
  assert.equal(taskFocus({ ...task, goal: '继续剩下的' }, task.goal).type, 'design')
  assert.equal(taskFocus({ ...task, goal: '继续修复余额' }, task.goal).type, 'bugfix')
  assert.equal(taskFocus({ ...task, goal: '按钮底部对齐' }).type, 'design')
  assert.equal(taskFocus({ ...task, goal: '修复按钮点击没有响应' }).type, 'bugfix')
  assert.equal(taskFocus({ ...task, goal: '弹窗按钮' }).type, undefined)
  assert.match(taskFocus({ ...task, goal: '动画还是不对' }).hint, /实际渲染/)
  assert.equal(taskFocus({ title: '', brief: '' }).type, undefined)
})

test('优先级和预算兼顾手动选定、名称命中、短资料，引用不读取正文参与匹配', () => {
  const focus = taskFocus({ title: '', brief: '', goal: '修复抽奖余额刷新' })
  const base = { name: '其他', category: '参考', content: 'x'.repeat(4000), prompt: '', reference: false }
  const ranked = rankSources([
    { ...base, id: 'other' }, { ...base, id: 'other2' }, { ...base, id: 'other3' },
    { ...base, id: 'match', name: '抽奖余额' },
    { ...base, id: 'ref', reference: true, content: '抽奖余额', prompt: '抽奖余额' },
    { ...base, id: 'short', content: '短资料' }, { ...base, id: 'manual' },
  ], focus, new Set(['manual']))
  assert.deepEqual(ranked.slice(0, 2).map(row => row.source.id), ['manual', 'match'])
  assert.equal(ranked.find(row => row.source.id === 'ref')?.score, 0)
  const limits = sourceBudgets(ranked)
  assert.equal(limits.get('short'), 3)
  assert.equal(limits.has('ref'), false)
  assert.ok(limits.get('match')! > limits.get('other')!)
  assert.ok([...limits.values()].reduce((sum, size) => sum + size, 0) <= 8000)
})

test('长文定位末尾相关规则，保留开头并控制节选长度', () => {
  const focus = taskFocus({ title: '', brief: '', goal: '修复抽奖余额刷新' })
  const text = '业务规则\n' + '无关说明'.repeat(3000) + '\n# 奖励结算\n抽奖结束后必须刷新余额。'
  for (const limit of [240, 700, 1500, 3200]) {
    const excerpt = focusedExcerpt(text, limit, focus)
    assert.ok(excerpt.length <= limit)
    assert.match(excerpt, /^业务规则[\s\S]*必须刷新余额/)
  }
  assert.equal(focusedExcerpt('abc'.repeat(500), 240, focus), 'abc'.repeat(80).slice(0, 239) + '…')
})

test('否定动作、组合目标和显式类型', () => {
  const check = taskFocus({ title: '', brief: '', goal: '只验证接口返回，不要修复' })
  assert.equal(check.type, 'verification')
  assert.deepEqual(check.secondary, ['integration'])
  assert.match(check.hint, /只读/)
  const task = { title: '', brief: '', goal: '根据设计稿实现登录并对接接口，先分析，等我确认后修改' }
  const mixed = taskFocus(task)
  assert.equal(mixed.type, 'development')
  assert.deepEqual(mixed.secondary, ['design', 'integration'])
  assert.match(mixed.hint, /确认要求/)
  assert.deepEqual(taskFocus({ ...task, taskType: 'verification' }).secondary, [])
})

test('长目标尾部、业务别名和同分关键资料预算', () => {
  const focus = taskFocus({ title: '', brief: '', goal: Array.from({ length: 80 }, (_, i) => 'word' + i).join(' ') + ' 领取奖励后金币没有更新' })
  const base = { name: '钱包余额刷新', category: '', content: 'x'.repeat(4000), prompt: '', reference: false }
  const rows = rankSources(Array.from({ length: 40 }, (_, i) => ({ ...base, id: String(i) })), focus, new Set(['0']))
  assert.ok(rows[1].score > 0)
  assert.ok(focus.hits('领取奖励'))
  const limits = sourceBudgets(rows)
  assert.equal(limits.get('0'), 3200)
  assert.ok([...limits.values()].reduce((sum, size) => sum + size, 0) <= 8000)
})

test('阶段相关分类参与排序，短关键资料退回未用额度，受限资料只匹配名称', () => {
  const focus = taskFocus({ title: '', brief: '', goal: '先分析现有实现' }, undefined, '测试阶段')
  assert.equal(focus.type, undefined)
  const base = { name: '文档', category: '', content: 'x'.repeat(4000), prompt: '', reference: false }
  const rows = rankSources([{ ...base, id: 'other' }, { ...base, id: 'test', category: '测试' },
    { ...base, id: 'key', content: '短' }, { ...base, id: 'ref', reference: true, content: '先分析现有实现' }],
  focus, new Set(['key']))
  assert.equal(rows[1].source.id, 'test')
  assert.equal(rows.find(row => row.source.id === 'ref')?.score, 0)
  const limits = sourceBudgets(rows)
  assert.equal(limits.get('key'), 1)
  assert.equal(limits.get('test'), 3200)
})
