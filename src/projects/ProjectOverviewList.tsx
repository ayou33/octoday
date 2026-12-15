import { ChevronRight, Inbox } from 'lucide-react'
import type { Iteration, Project, RecentProjectTasks } from '../../shared/contracts.ts'
import type { ScheduledTaskBrief } from '../../shared/plans.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import { attentionHash, pageHash } from '../routes.ts'
import { ProjectIcon } from './ProjectIcon.tsx'
import { projectOverview } from './project-overview.ts'
import { NewTaskActions, ScheduleDeadline } from './ProjectSummary.tsx'

export function ProjectOverviewList({ openProjects, iterations, taskPlanBrief, attention, overviewTasks, today, startTask }: {
  openProjects: Project[]; iterations: Iteration[]; taskPlanBrief: ScheduledTaskBrief[]; attention?: TaskAttention[]
  overviewTasks: RecentProjectTasks; today: string; startTask: (project: Project, iteration?: Iteration, firstReadOnly?: boolean) => void
}) {
  return <section className="panel project-overview" aria-label="项目总览">
    <ul className="project-overview-list">{projectOverview(openProjects, iterations, taskPlanBrief, attention).map(({ project, iteration, deadline, pending }) => {
      const schedule = deadline ?? (iteration?.schedule?.status === 'done' ? iteration.schedule : undefined)
      const tasks = overviewTasks[project.id]
      return <li key={project.id} className="project-overview-row">
        <div className="project-overview-header">
          <div className="project-overview-name">
            <ProjectIcon project={project} />
            <div className="project-overview-path">
              <a className="project-overview-project" href={pageHash('projects', project.id)}>{project.name}</a>
              {iteration && <a className="project-overview-iteration" href={pageHash('projects', project.id, iteration.id)}>
                <ChevronRight size={14} aria-hidden="true" />{iteration.name}
              </a>}
            </div>
          </div>
          {schedule ? <ScheduleDeadline schedule={schedule} today={today} /> : <span className="project-deadline" data-priority="unscheduled">暂无排期</span>}
          <div className="project-overview-actions">
            <a className="button compact" href={attentionHash({ projectId: project.id })}
              aria-label={`${project.name}待我处理${pending ? `，${pending} 项` : ''}`}>
              <Inbox size={15} aria-hidden="true" />待我处理{pending > 0 && <span className="chip">{pending}</span>}
            </a>
            <NewTaskActions primary create={() => startTask(project)} readOnly={() => startTask(project, undefined, true)} />
          </div>
        </div>
        {!!tasks?.length && <div className="project-overview-activity">
          <span aria-hidden="true">最近任务</span>
          <ul aria-label={`${project.name}的最近任务`}>{tasks.map(task =>
            <li key={task.runId}>
              <a className="ellipsis" href={pageHash('runs', task.runId)} title={task.title}>{task.title}</a>
            </li>)}</ul>
        </div>}
      </li>
    })}</ul>
  </section>
}
