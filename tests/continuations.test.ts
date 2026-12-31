import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Attempt, Run } from '../shared/contracts.ts'
import { splitHandoff } from '../shared/continuations.ts'
import { publicRun } from '../server/http/respond.ts'
import { saveHandoff } from '../server/run/continuation-context.ts'

const handoff = { changes: '改完入口', constraints: '沿用旧接口', files: 'src/a.ts', verification: '用例通过' }
const wrap = (value: unknown, before = '说明', after = '结束') =>
  `${before}\n\n<front-day-handoff>${JSON.stringify(value)}</front-day-handoff>\n\n${after}`

test('Handoff blocks support new and legacy tags and require paired start/end tags', () => {
  const legacy = wrap(handoff)
  assert.deepEqual(splitHandoff(legacy.replaceAll('front-day-handoff', 'octoday-handoff')), splitHandoff(legacy))
  const mismatched = legacy.replace('<front-day-handoff>', '<octoday-handoff>')
  assert.deepEqual(splitHandoff(mismatched), { text: mismatched })
})

test('Handoff blocks support file arrays and preserve text outside the block', () => {
  const result = splitHandoff(wrap({ ...handoff, files: ['src/a.ts', 'src/b.ts'] }))
  assert.deepEqual(result.handoff, { ...handoff, files: 'src/a.ts、src/b.ts' })
  assert.match(result.text, /^说明[\s\S]*结束$/)
  assert.doesNotMatch(result.text, /front-day-handoff|"changes"/)
})

test('Handoff blocks support code fences and all four fields accept string arrays', () => {
  const text = `说明\n\n<front-day-handoff>\n\`\`\`json\n${JSON.stringify({
    changes: ['改完入口', '补测试'], constraints: ['沿用旧接口'], files: [], verification: ['用例通过'],
  })}\n\`\`\`\n</front-day-handoff>`
  assert.deepEqual(splitHandoff(text), {
    text: '说明',
    handoff: { changes: '改完入口、补测试', constraints: '沿用旧接口', files: '', verification: '用例通过' },
  })
})

test('Handoff blocks with mismatched types are kept as-is', () => {
  for (const files of [1, { path: 'src/a.ts' }, ['src/a.ts', 1], null]) {
    const text = wrap({ ...handoff, files })
    assert.deepEqual(splitHandoff(text), { text })
  }
  for (const key of ['changes', 'constraints', 'verification'] as const) {
    const text = wrap({ ...handoff, [key]: 1 })
    assert.deepEqual(splitHandoff(text), { text })
  }
})

test('Text is unchanged without a handoff block or valid JSON', () => {
  assert.deepEqual(splitHandoff('只有说明'), { text: '只有说明' })
  assert.deepEqual(splitHandoff('<front-day-handoff>不是 JSON</front-day-handoff>'),
    { text: '<front-day-handoff>不是 JSON</front-day-handoff>' })
})

test('Saving handoff writes file arrays as string content', () => {
  const attempt = {} as Attempt
  const output = saveHandoff(attempt, wrap({ ...handoff, files: ['src/a.ts', 'src/b.ts'] }))
  assert.equal(attempt.handoff?.files, 'src/a.ts、src/b.ts')
  assert.doesNotMatch(output, /front-day-handoff|"changes"/)
})

test('Long output previews parse handoff before truncating so trailing handoff blocks are not lost', () => {
  const block = `<front-day-handoff>${JSON.stringify({ ...handoff, files: ['src/a.ts', 'src/b.ts'] })}</front-day-handoff>`
  const run = { id: 'run', attempts: [[{ number: 1, status: 'succeeded', output: `${'A'.repeat(12_100)}\n\n${block}` }]] } as unknown as Run
  const attempt = (publicRun(run, true) as Run).attempts[0][0]
  assert.equal(attempt.handoff?.files, 'src/a.ts、src/b.ts')
  assert.ok((attempt.output ?? '').length <= 12_000)
  assert.doesNotMatch(attempt.output ?? '', /front-day-handoff/)
})
