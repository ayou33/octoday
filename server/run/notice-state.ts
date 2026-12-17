import { resultBlocker } from '../../shared/result-blocker.ts'
import type { Run } from '../../shared/contracts.ts'
import { noticeLabels } from '../../shared/task-notifications.ts'
import type { TaskNotification } from '../../shared/task-notifications.ts'
import { verificationBlockers } from './task-delivery.ts'

type TaskNotice = Omit<TaskNotification, 'id'> & { key: string }

function notice(code: keyof typeof noticeLabels) {
  return { code, label: noticeLabels[code] }
}

export function taskNotices(run: Run, at: string): TaskNotice[] {
  if (run.archivedAt) return []
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  const key = `${run.stageIndex}:${attempt?.number ?? 0}`
  const scope = { at, runId: run.id, title: run.title, stage: stage?.name }
  if (['waiting_approval', 'waiting_input', 'waiting_stage'].includes(run.status)) {
    const actions: TaskNotice[] = run.pending.map(item => ({ ...scope, key: `${key}:interaction:${item.id}`,
      kind: 'action', ...notice(item.type === 'approval' ? 'approval' : 'reply'), interactionId: item.id }))
    if (run.status === 'waiting_stage') actions.push({ ...scope, key: `${key}:gate`, kind: 'action', ...notice('stage') })
    return actions
  }
  if (run.status === 'failed' || run.status === 'interrupted') {
    return [{ ...scope, key: `${key}:${run.status}`, kind: 'failed', ...notice(run.status === 'failed' ? 'failed' : 'interrupted'), detail: run.error?.slice(0, 180) }]
  }
  if (run.status !== 'succeeded') return []
  const blocker = verificationBlockers(run)[0]
  const reason = resultBlocker(run.status, attempt?.output)
  if (reason && !blocker) return [{ ...scope, key: `${key}:succeeded`, kind: 'failed', ...notice('blocked'), detail: reason }]
  const hasReviewList = !!run.reviewItems?.length
  return [{ ...scope, key: `${key}:succeeded`, kind: blocker ? 'failed' : 'completed',
    ...notice(blocker ? 'verification' : hasReviewList ? 'review' : 'completed'),
    detail: blocker?.message.slice(0, 180), ...(blocker || hasReviewList ? { focus: 'review' } : {}) }]
}
