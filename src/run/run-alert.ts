import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { resultBlocker } from '../../shared/result-blocker.ts'
import type { Attempt, Run } from '../../shared/contracts.ts'

export type RunAlert = { kind: 'error' | 'warning' | 'info'; label: string; text: string }

const acceptanceLabels = { get unchecked() { return tr('run.notAutomaticallyVerified') }, get failed() { return tr('run.verificationFailed') }, get blocked() { return tr('run.verificationBlocked') } } as const
const acceptanceFallback = { get unchecked() { return tr('run.verificationDisabled') }, get failed() { return tr('run.stageVerificationFailed') }, get blocked() { return tr('run.stageVerificationBlocked') } } as const

const text = (value?: string | null) => (value ?? '').trim()

// 同一个位置只放最需要处理的问题：操作错误优先，其次是任务级错误、当前尝试和阶段验收。
export function runAlert({ run, attempt, actionError = '' }: {
  run: Pick<Run, 'error'> & Partial<Pick<Run, 'status'>>
  attempt?: Pick<Attempt, 'error' | 'test' | 'analysisError' | 'acceptance' | 'output'>
  actionError?: string
}): RunAlert | undefined {
  const action = text(actionError)
  if (action) return { kind: 'error', label: tr('run.taskError'), text: action }

  const task = text(run.error)
  if (task) return { kind: 'error', label: tr('run.taskError'), text: serverMessage(task) }

  const failure = text(attempt?.error)
  if (failure) return { kind: 'error', label: tr('run.taskError'), text: serverMessage(failure) }

  const test = attempt?.test
  const testError = text(test?.error)
  if (testError) return { kind: 'error', label: tr('run.taskError'), text: serverMessage(testError) }
  if (test && test.code !== null && test.code !== 0) {
    return { kind: 'error', label: tr('run.taskError'), text: tr('run.testFailure', { code: test.code, signal: test.signal ? `（${test.signal}）` : '' }) }
  }
  if (test?.signal) return { kind: 'error', label: tr('run.taskError'), text: tr('run.testSignal', { signal: test.signal }) }

  const acceptance = attempt?.acceptance
  const acceptanceMessage = text(acceptance?.message)
  const unconfigured = acceptance?.status === 'unchecked' && (!acceptanceMessage || /^此阶段未配置自动验收[。.]?$/.test(acceptanceMessage))
  if (acceptance && acceptance.status !== 'passed' && !unconfigured) {
    return {
      kind: acceptance.status === 'unchecked' ? 'warning' : 'error',
      label: acceptanceLabels[acceptance.status],
      text: serverMessage(acceptanceMessage) || acceptanceFallback[acceptance.status],
    }
  }

  const reason = run.status && resultBlocker(run.status, attempt?.output)
  if (reason) return { kind: 'warning', label: tr('common.blocked'), text: reason }

  const analysis = text(attempt?.analysisError)
  if (analysis) return { kind: 'warning', label: tr('run.taskWarning'), text: serverMessage(analysis) }
  if (unconfigured) return { kind: 'info', label: tr('run.automaticVerificationOff'), text: serverMessage(acceptanceMessage) || acceptanceFallback.unchecked }

  return undefined
}
