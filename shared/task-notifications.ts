export const noticeLabels = {
  approval: '等待授权',
  reply: '等待回复',
  stage: '等待放行',
  failed: '任务失败',
  interrupted: '任务中断',
  blocked: '执行受阻，请查看结果',
  verification: '执行结束，验收需处理',
  review: '执行完成，待逐项验收',
  completed: '任务完成',
} as const

export type TaskNotification = {
  id: number
  at: string
  collaboration?: { projectId:string; iterationId:string; requestId?:string }
  runId: string
  title: string
  label: string
  code?: keyof typeof noticeLabels
  stage?: string
  detail?: string
  interactionId?: string
  focus?: 'review'
  kind: 'action' | 'failed' | 'completed'
}

export function taskNotificationPath(notice: TaskNotification) {
  if (notice.collaboration) return '/#/projects/'+encodeURIComponent(notice.collaboration.projectId)+'/iterations/'+encodeURIComponent(notice.collaboration.iterationId)
    +'?collaboration=requests'+(notice.collaboration.requestId ? '&request='+encodeURIComponent(notice.collaboration.requestId) : '')
  const query = notice.kind === 'action'
    ? `interaction=${encodeURIComponent(notice.interactionId ?? '')}`
    : notice.focus === 'review' ? 'review=1' : notice.kind === 'failed' ? 'execution=timeline' : 'records'
  return `/#/runs/${encodeURIComponent(notice.runId)}?${query}`
}
