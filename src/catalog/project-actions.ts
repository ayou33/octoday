import type { Iteration } from '../../shared/contracts.ts'
import { isPlanOverdue } from '../../shared/plans.ts'
import type { ScheduledTaskBrief } from '../../shared/plans.ts'
import { attentionLabels, taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import { pageHash } from '../routes.ts'

export type Props = { projectId: string; iterationId?: string; iterations: Iteration[]; tasks: ScheduledTaskBrief[]; attention: TaskAttention[] }
type Action = { key: string; title: string; detail?: string; href: string; iteration?: Iteration }

export function projectActions({ projectId, iterationId, iterations, tasks, attention }: Props, today: string) {
  const groups = new Map<string, Action[]>()
  function add(label: string, action: Action) {
    const group = groups.get(label) ?? []
    group.push(action)
    groups.set(label, group)
  }
  for (const item of attention) {
    if (item.projectId !== projectId || (iterationId && item.iterationId !== iterationId)) continue
    add(attentionLabels[item.kind], { key: item.id, title: item.title, detail: item.detail || item.stage, href: taskAttentionPath(item) })
  }
  if (!iterationId) for (const task of tasks) {
    if (task.projectId !== projectId || !task.runId || !isPlanOverdue(task, today)) continue
    add('已逾期', { key: task.runId, title: task.title || '项目任务', detail: task.endDate, href: pageHash('runs', task.runId) + '?records=1' })
  }
  for (const iteration of iterations) {
    if (iteration.projectId !== projectId || iteration.archivedAt || (iterationId && iteration.id !== iterationId)) continue
    if (!iteration.schedule || !isPlanOverdue(iteration.schedule, today)) continue
    add('已逾期', { key: iteration.id, title: '迭代 · ' + iteration.name, detail: iteration.schedule.endDate,
      iteration, href: pageHash('projects', projectId, iteration.id) })
  }
  return [...groups]
}
