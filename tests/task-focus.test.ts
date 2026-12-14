import assert from 'node:assert/strict'
import { test } from 'node:test'
import { focusedExcerpt, rankSources, sourceBudgets, taskFocus } from '../server/run/task-focus.ts'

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
