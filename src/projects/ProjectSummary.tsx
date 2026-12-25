import { PlanStatusControl, TaskScheduleStatus } from '../tasks/TaskListStatus.tsx'
import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Archive, ArchiveRestore, ArrowLeft, ArrowUpRight, CheckCircle2, ChevronDown, Milestone, Plus, Terminal, Trash2 } from 'lucide-react'
import type { Iteration, IterationAction, Project, ProjectAction } from '../../shared/contracts.ts'
import type { PlanSchedule } from '../../shared/plans.ts'
import { request } from '../api.ts'
import { ScheduleDates } from '../components/ScheduleDates.tsx'
import { pageHash } from '../routes.ts'
import { ItemActions } from '../components/config.tsx'
import { ErrorLine, message } from '../components/ui.tsx'
import { ProjectIcon } from './ProjectIcon.tsx'
import { projectDeadlineLabel } from './project-overview.ts'

export function ScheduleDeadline({ schedule, today }: { schedule: Pick<PlanSchedule, 'endDate' | 'status'>; today: string }) {
  const { label, priority } = projectDeadlineLabel(schedule, today)
  return <time className="project-deadline" data-priority={priority} dateTime={schedule.endDate}
    title={`${priority === 'done' ? tr('projects.originalDeadline') : tr('projects.nextDeadline')} ${schedule.endDate}`}>{label}</time>
}

export function NewTaskActions({ create, readOnly, primary = false }: { create: () => void; readOnly: () => void; primary?: boolean }) {
  return <div className="new-task-actions">
    <button type="button" className={`button compact${primary ? ' primary' : ''}`} onClick={create}>
      <Plus size={15} aria-hidden="true" />{tr('tasks.create')} </button>
    <details className="new-task-options" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary className="button compact disclosure-summary" aria-label={tr('projects.quickTaskOptions')} title={tr('projects.quickTaskOptions')}>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="new-task-options-panel">
        <button type="button" className="button compact" onClick={event => {
          const options = event.currentTarget.closest('details')!
          options.open = false
          options.querySelector('summary')?.focus()
          readOnly()
        }}>{tr('projects.runReadOnlyTask')}</button>
      </div>
    </details>
  </div>
}

export function IterationSummary({ refresh, iteration, projectArchived, frozen, iterationBusy, today, taskActions, collaborationStatus, collaborationAction, onBack, onChangeIteration, onEdit, onDelete }: {
  refresh: () => void; iteration: Iteration; projectArchived: boolean; frozen: boolean; iterationBusy: boolean; today: string
  taskActions?: ReactNode; collaborationStatus?: ReactNode; collaborationAction?: ReactNode; onBack: () => void; onChangeIteration: (item: Iteration, action: IterationAction) => Promise<void>
  onEdit: () => void; onDelete: () => Promise<void>
}) {
  const archived = !!iteration.archivedAt
  return <section className="panel project-summary iteration-summary"><div className="section-icon"><Milestone size={20} /></div><div className="project-info">
    <div className="action-row">
      <h2>{iteration.name}</h2>
      {frozen ? <TaskScheduleStatus status={iteration.planStatus ?? iteration.schedule?.status ?? 'planned'} />
        : <PlanStatusControl kind="iterations" id={iteration.id} name={iteration.name}
          status={iteration.planStatus ?? iteration.schedule?.status ?? 'planned'} refresh={refresh} />}
      <span className="chip">{archived ? tr('projects.archivedSeparately') : projectArchived ? tr('projects.archivedWithProject') : iteration.active ? tr('projects.active') : tr('projects.inactive')}</span>
      {!frozen && collaborationStatus}
    </div>
    {iteration.schedule ? <ScheduleDates {...iteration.schedule}>
      {iteration.schedule.status !== 'done' && <ScheduleDeadline schedule={iteration.schedule} today={today} />}
    </ScheduleDates> : <div className="schedule-dates">
      <span className="caption">{tr('components.schedule')}</span>
      <span>-</span>
    </div>}
    {iteration.description.trim() && <p className="iteration-description">{iteration.description}</p>}
  </div>
    <div className="project-summary-actions">
      <div className="action-row">
        <button type="button" className="button compact" onClick={onBack}><ArrowLeft size={15} />{tr('projects.backToProject')}</button>
        {archived && !projectArchived && <button className="button compact" type="button" disabled={iterationBusy}
          onClick={() => void onChangeIteration(iteration, 'restore')}><ArchiveRestore size={15} />{tr('projects.restoreIteration')}</button>}
        {!frozen && !iteration.active && <button className="button compact" type="button" disabled={iterationBusy}
          onClick={() => void onChangeIteration(iteration, 'activate')}><CheckCircle2 size={15} />{tr('projects.activateIteration')}</button>}
        {taskActions}
      </div>
      {!frozen && <ItemActions name={iteration.name} onEdit={onEdit} deletePrompt={tr('common.deleteIterationAndItsResources', { name: iteration.name })} onDelete={onDelete}
        afterEdit={<button className="icon-button" type="button" aria-label={tr('projects.archiveIteration')} title={tr('projects.archiveIteration')} disabled={iterationBusy}
          onClick={() => void onChangeIteration(iteration, 'archive')}><Archive size={15} aria-hidden="true" /></button>}>
        {collaborationAction}
      </ItemActions>}
    </div></section>
}

export function ProjectSummary({ project, projectArchived, projectBusy, activeIteration, taskActions, today, onChangeProject, onEdit, onDelete }: {
  project: Project; projectArchived: boolean; projectBusy: boolean; activeIteration?: Iteration; taskActions?: ReactNode
  today: string; onChangeProject: (item: Project, action: ProjectAction) => Promise<void>; onEdit: () => void; onDelete: () => void
}) {
  const projectArchivedAt = project.archivedAt
  const [openingDirectory, setOpeningDirectory] = useState(false)
  const [directoryError, setDirectoryError] = useState('')
  async function openDirectory() {
    if (openingDirectory) return
    setOpeningDirectory(true)
    setDirectoryError('')
    try { await request(`/config/projects/${encodeURIComponent(project.id)}/open-directory`, 'POST') }
    catch (error) { setDirectoryError(message(error)) }
    finally { setOpeningDirectory(false) }
  }
  return <section className="panel project-summary"><div className="section-icon"><ProjectIcon project={project} size={20} /></div><div className="project-info">
    <div className="action-row"><h2>{project.name}</h2>{projectArchived && <span className="chip">{tr('common.archived')}</span>}<button type="button" className="project-directory-path mono path" disabled={openingDirectory}
        title={tr('projects.openProjectDirectory')} onClick={() => void openDirectory()}><span>{project.directory}</span><ArrowUpRight size={14} aria-hidden="true" /></button></div>
    {directoryError && <ErrorLine text={directoryError} />}
    {!projectArchived && <div className="project-current-iteration">
      <span className="caption">{tr('projects.currentIteration')}</span>
      {activeIteration ? <><a href={pageHash('projects', project.id, activeIteration.id)}>{activeIteration.name}</a>
        {activeIteration.schedule && <ScheduleDeadline schedule={activeIteration.schedule} today={today} />}</> : <span className="muted">{tr('projects.noActiveIteration')}</span>}
    </div>}
    {project.testCommand && <div className="command-chip mono"><Terminal size={14} />{[project.testCommand.program, ...project.testCommand.args].join(' ')}</div>}
  </div>
    <div className="project-summary-actions">
      <div className="action-row">
        {taskActions}
        {projectArchivedAt && <>
          <button className="button compact" type="button" disabled={projectBusy}
            onClick={() => void onChangeProject(project, 'restore')}><ArchiveRestore size={15} aria-hidden="true" />{tr('projects.restoreProject')}</button>
          <button className="button compact danger" type="button" disabled={projectBusy}
            onClick={onDelete}>
            <Trash2 size={15} aria-hidden="true" />{tr('projects.deleteProject')} </button>
        </>}
      </div>
      {!projectArchived && <ItemActions name={project.name} onEdit={onEdit}>
        <button className="icon-button" type="button" aria-label={tr('projects.archiveProject')} title={tr('projects.archiveProject')} disabled={projectBusy}
          onClick={() => void onChangeProject(project, 'archive')}><Archive size={15} aria-hidden="true" /></button>
      </ItemActions>}
    </div>
  </section>
}
