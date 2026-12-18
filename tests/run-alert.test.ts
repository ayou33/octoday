import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runAlert } from '../src/run/run-alert.ts'

test('操作错误优先于任务和尝试记录的错误', () => {
  assert.deepEqual(
    runAlert({ run: { error: '任务失败' }, attempt: { error: '阶段失败' }, actionError: '停止任务失败' }),
    { kind: 'error', label: '任务错误', text: '停止任务失败' },
  )
})

test('没有操作错误时显示任务级错误，其次是当前尝试的记录', () => {
  assert.deepEqual(runAlert({ run: { error: '任务被中断' }, attempt: { error: '阶段失败' } }),
    { kind: 'error', label: '任务错误', text: '任务被中断' })
  assert.deepEqual(runAlert({ run: {}, attempt: { error: '阶段失败' } }),
    { kind: 'error', label: '任务错误', text: '阶段失败' })
})

test('测试失败时给出退出码和信号说明', () => {
  assert.deepEqual(
    runAlert({ run: {}, attempt: { test: { code: 2, signal: null, ms: 900 } } }),
    { kind: 'error', label: '任务错误', text: '测试命令退出码 2，测试未通过。' },
  )
  assert.deepEqual(
    runAlert({ run: {}, attempt: { test: { code: null, signal: 'SIGKILL', ms: 900, error: '进程被终止' } } }),
    { kind: 'error', label: '任务错误', text: '进程被终止' },
  )
  assert.deepEqual(
    runAlert({ run: {}, attempt: { test: { code: null, signal: 'SIGKILL', ms: 900 } } }),
    { kind: 'error', label: '任务错误', text: '测试命令被信号 SIGKILL 终止。' },
  )
})

test('未配置自动验收是普通说明，无法核对仍显示警告，验收失败和受阻为错误', () => {
  assert.deepEqual(
    runAlert({ run: {}, attempt: { acceptance: { status: 'unchecked', message: '此阶段未配置自动验收' } } }),
    { kind: 'info', label: '未配置自动验收', text: '此阶段未配置自动验收' },
  )
  assert.deepEqual(
    runAlert({ run: {}, attempt: { acceptance: { status: 'failed', message: '目标未达成' } } }),
    { kind: 'error', label: '验收未通过', text: '目标未达成' },
  )
  assert.deepEqual(
    runAlert({ run: {}, attempt: { acceptance: { status: 'blocked', message: '缺少测试命令' } } }),
    { kind: 'error', label: '验收受阻', text: '缺少测试命令' },
  )
  assert.deepEqual(runAlert({ run: {}, attempt: { acceptance: { status: 'unchecked', message: '  ' } } }),
    { kind: 'info', label: '未配置自动验收', text: '此阶段未配置自动验收。' })
  assert.deepEqual(runAlert({ run: {}, attempt: { acceptance: { status: 'unchecked', message: '工作目录无法读取' } } }),
    { kind: 'warning', label: '未自动验收', text: '工作目录无法读取' })
})

test('验收通过不占用提示，通过的测试不算问题，测试日志解读失败只作为警告', () => {
  assert.equal(runAlert({ run: {}, attempt: { acceptance: { status: 'passed', message: '通过' } } }), undefined)
  assert.equal(runAlert({ run: {}, attempt: { test: { code: 0, signal: null, ms: 900 } } }), undefined)
  assert.deepEqual(
    runAlert({ run: {}, attempt: { test: { code: 0, signal: null, ms: 900 }, analysisError: '解读超时' } }),
    { kind: 'warning', label: '任务警告', text: '解读超时' },
  )
})

test('没有问题时返回空，并忽略空白文本', () => {
  assert.equal(runAlert({ run: {}, attempt: {} }), undefined)
  assert.equal(runAlert({ run: { error: '   ' }, attempt: {} }), undefined)
  assert.equal(runAlert({ run: {}, actionError: '  ' }), undefined)
})

test('交付时提示关键正文缺口，按需补读成功消除提示，执行错误优先', () => {
  const item = { id: 'resource:one', label: '设计稿', status: 'unavailable' as const, critical: true as const }
  const read = { id: item.id, channel: 'http' as const, body: 0, failed: 1, reference: 0, pages: [] }
  const attempt = { status: 'succeeded' as const, materialAccess: [read],
    promptContext: { submitted: { mode: 'fresh' as const, items: [item] } } }
  const alert = runAlert({ run: {}, attempt })
  assert.equal(alert?.kind, 'warning')
  assert.match(alert?.text ?? '', /设计稿/)
  assert.equal(runAlert({ run: {}, attempt: { ...attempt, status: 'running' } }), undefined)
  assert.equal(runAlert({ run: { error: '失败' }, attempt })?.kind, 'error')
  read.body++
  assert.equal(runAlert({ run: {}, attempt }), undefined)
})
