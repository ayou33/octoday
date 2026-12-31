import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewSuggestions } from '../shared/review-suggestions.ts'
import type { Resource } from '../shared/contracts.ts'
import { excludedReference, goalChanges, preparationHints } from '../src/tasks/task-preparation.ts'

// Chinese goal fixtures exercise localized punctuation, negation and explicit constraints.
test('checklist preserves concrete clauses, skips background and excludes accepted entries', () => {
  const goal = '优化首页加载，保留 App 逻辑，不影响登录流程，完成后运行构建检查，并提供优化前后的数据对比。'
  const rows = reviewSuggestions(goal, undefined, [{ text: '保留 App 逻辑' }])
  assert.deepEqual(rows.filter(row => row.source === '原文').map(row => row.text),
    ['不影响登录流程', '完成后运行构建检查', '并提供优化前后的数据对比'])
  assert.equal(reviewSuggestions('分析页面结构', undefined, []).length, 0)
  const english = reviewSuggestions('Improve loading. Keep existing behavior. Run tests.', undefined, [], key => key)
  assert.deepEqual(english.map(item => item.text), ['Keep existing behavior.', 'Run tests.', 'checkLoading'])
})

test('hints honor read-only, pipeline tests, history access and negative instructions', () => {
  const input = { goal: '只分析，参考上一任务，完成后运行测试', readOnly: false, automaticTest: false,
    canReference: true, missingReference: false, protectionCandidate: false }
  assert.deepEqual(preparationHints(input), ['analysis', 'test', 'history'])
  assert.deepEqual(preparationHints({ ...input, readOnly: true, automaticTest: true, references: 'Prior work' }), [])
  assert.deepEqual(preparationHints({ ...input, goal: '直接修复，不要自动运行测试', readOnly: true }), ['write'])
  assert.deepEqual(preparationHints({ ...input, canReference: false, goal: '参考上一任务' }), [])
})

test('named resources honor explicit exclusions, local stages and on-demand availability', () => {
  const project = { id: 'p', name: 'Demo', directory: '.', description: '', testCommand: null }
  const resource: Resource = { id: 'r', name: 'Policy', projectId: 'p', category: 'Guide', kind: 'text',
    value: 'Guide', fetch: false, prompt: '', accountId: '', apiShare: 'on-demand' }
  const stage = { allResources: true, api: true, resourceIds: [] }
  const excluded = { apiExcluded: ['r'] }
  const goal = 'Use "Policy"'
  assert.equal(excludedReference(goal, [resource], { project }, [stage], {}), undefined)
  assert.equal(excludedReference(goal, [resource], { project }, [stage], excluded), 'Policy')
  assert.equal(excludedReference(goal, [resource], { project }, [stage, { ...stage, api: false }], excluded), undefined)
  assert.equal(excludedReference(goal, [resource], { project }, [{ ...stage, allResources: false }], {}), 'Policy')
  assert.equal(excludedReference('Do not use Policy', [resource], { project }, [stage], excluded), undefined)
})

test('comparison can reconstruct both inputs, including whitespace and surrogate pairs', () => {
  for (const [a, b] of [['', 'one'], ['one', ''], ['same', 'same'], ['a 😀\nend', 'a 😁\nend'], ['x'.repeat(20000), 'y'.repeat(20000)]]) {
    const { before, removed, added, after } = goalChanges(a, b)
    assert.equal(before + removed + after, a)
    assert.equal(before + added + after, b)
    assert.ok(before.isWellFormed() && after.isWellFormed())
  }
})
