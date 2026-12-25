import { CollaborationSettingsButton, CollaborationStatusChip, IterationCollaboration, IterationPanelTabs, IterationRequests, iterationPanelTab, useIterationCollaboration } from '../Collaboration.tsx'
import { factLabels, factDescriptions, elementTypeHints, projectFields, planStatusLabels, categoryGroups, categoryLabels } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'
import { TaskQuality } from '../experiences/TaskQuality.tsx'
import { ResourceFields } from './ResourceOrganization.tsx'
import { effectiveFacts, factStatuses, factConflicts, retired } from '../../shared/facts.ts'
import { indexLine, resourceIndex } from '../../shared/resource-index.ts'
import { ProjectActions } from './ProjectActions.tsx'
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { Archive, ArrowRight, ChevronDown, Folder, FolderOpen, Inbox, KeyRound, Milestone, Pencil, Plus } from 'lucide-react'
import { ProjectIcon } from './ProjectIcon.tsx'
import { ProjectIconField, projectIconPayload } from './ProjectIconField.tsx'
import type { ProjectIconDraft } from './ProjectIconField.tsx'
import { normalizeProjectEmoji } from '../../shared/project-icons.ts'
import { elementTypeGroups, taskElements } from '../../shared/context.ts'
import type { Account, Iteration, IterationAction, Project, ProjectAction, ProjectHistoryAccess, RecentProjectTasks, Resource, RunGroup } from '../../shared/contracts.ts'
import { localPlanDate, planPostponementNoteMax, planStatuses } from '../../shared/plans.ts'
import type { PlanStatus, ScheduledTaskBrief } from '../../shared/plans.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import { request } from '../api.ts'
import { attentionHash, pageHash, taskHistoryHash } from '../routes.ts'
import { DeliveryShortcuts } from '../plans/DeliveryShortcuts.tsx'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { ScopeSeparator } from '../components/ScopePath.tsx'
import { ContextScope } from '../tasks/ContextScope.tsx'
import { blankAccount, httpOrigin, ResourceAccountEditor } from '../config/ResourceAccountEditor.tsx'
import { Check, CommandFields, Dialog, DisclosureSummary, Empty, ErrorLine, Field, SectionHeading, dateTime, displayTaskType, formatDuration, message } from '../components/ui.tsx'
import { LatestExecutionStatus, TaskScheduleStatus } from '../tasks/TaskListStatus.tsx'
import { Editor, blankProject, commandOrNull, filePickerStart, projectNameFromDirectory, remove } from '../components/config.tsx'
import type { Props } from '../components/config.tsx'
import { WorkspaceSharingButton } from './WorkspaceSharing.tsx'
import { AgentGuidePanel } from './AgentGuidePanel.tsx'
import { IterationSummary, NewTaskActions, ProjectSummary } from './ProjectSummary.tsx'
import { ProjectOverviewList } from './ProjectOverviewList.tsx'
import { ProjectElementsPanel } from './ProjectElementsPanel.tsx'

const resourceKinds = { url: 'URL', get file() { return tr('projects.localPath') }, get text() { return tr('projects.text') } }
const builtInCategories = new Set(elementTypeGroups.flatMap(group => group.types))
const combinedCategories = new Set(['模板（参考）', '模板(参考)'])
type ArchivedProject = Pick<Project, 'id' | 'name'> & { archivedAt: string }

function DeleteProjectDialog({ project, close, deleted }: {
  project: ArchivedProject; close: () => void; deleted: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function cancel() { if (!busy) close() }
  async function permanentlyDelete() {
    if (busy || name !== project.name) return
    setBusy(true)
    setError('')
    try {
      await request(`/config/projects/${encodeURIComponent(project.id)}`, 'DELETE', { name, archivedAt: project.archivedAt })
      await deleted()
    } catch (error) { setError(message(error)); setBusy(false) }
  }
  return <Dialog title={confirming ? tr('projects.confirmDeletion') : tr('projects.deleteProject')} note={project.name} onClose={cancel}>
    {confirming ? <form className="edit-form" onSubmit={event => { event.preventDefault(); void permanentlyDelete() }}>
      <div className="dialog-body">
        <Field label={tr('projects.enterProjectName')} detail={tr('common.enterToConfirmPermanentDeletion', { name: project.name })}>
          <input autoFocus value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        </Field>
        <ErrorLine text={error} />
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" disabled={busy} onClick={cancel}>{tr('common.cancel')}</button>
        <button type="submit" className="button danger" disabled={busy || name !== project.name}>{busy ? tr('projects.deleting') : tr('projects.deletePermanently')}</button>
      </div>
    </form> : <>
      <div className="dialog-body">
        <p>{tr('projects.deleteWarning')}</p>
        <p>{tr('projects.localFilesRetained')}</p>
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>{tr('common.cancel')}</button>
        <button type="button" className="button danger" onClick={() => setConfirming(true)}>{tr('projects.continue')}</button>
      </div>
    </>}
  </Dialog>
}

export function ProjectsView({ catalog, refresh, projectId, projectLanding, iterationId, taskPlanBrief, overviewTasks, attention, focusElements, select, startTask, runs, openRun }: Props & {
  projectId: string; projectLanding: boolean; iterationId: string; taskPlanBrief: ScheduledTaskBrief[]; overviewTasks: RecentProjectTasks; attention?: TaskAttention[]
  focusElements: boolean; select: (id: string, iterationId?: string) => void
  startTask: (project: Project, iteration?: Iteration, firstReadOnly?: boolean) => void; runs: RunGroup[]; openRun: (id: string) => void
}) {
  const [projectEdit, setProjectEdit] = useState<Project | null>(null)
  const [iconDraft, setIconDraft] = useState<ProjectIconDraft>({})
  const [newProjectAutoMcp, setNewProjectAutoMcp] = useState(false)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [contextEdit, setContextEdit] = useState<Project | null>(null)
  const [iterationEdit, setIterationEdit] = useState<Iteration | null>(null)
  const schedule = iterationEdit?.schedule
  const [iterationBusy, setIterationBusy] = useState(false)
  const [iterationError, setIterationError] = useState<{ id: string; text: string }>()
  const [projectBusy, setProjectBusy] = useState(false)
  const [projectError, setProjectError] = useState('')
  const [projectToDelete, setProjectToDelete] = useState<ArchivedProject>()
  const [resourceEdit, setResourceEdit] = useState<Resource | null>(null)
  const [pickingPath, setPickingPath] = useState(false)
  const [customCategory, setCustomCategory] = useState(false)
  const [resourceAccount, setResourceAccount] = useState<Account | null>(null)
  const [expandedElements, setExpandedElements] = useState<Record<string, boolean>>({})
  const [navigationOpen, setNavigationOpen] = useState(false)
  const elementsContentId = useId()
  const navigationId = useId()
  const project = catalog.projects.find(project => project.id === projectId)
  const openProjects = catalog.projects.filter(item => !item.archivedAt)
  const archivedProjects = catalog.projects.filter(item => !!item.archivedAt)
  const iterations = catalog.iterations.filter(item => item.projectId === project?.id)
  const iteration = iterations.find(item => item.id === iterationId)
  const projectArchivedAt = project?.archivedAt
  const projectArchived = !!projectArchivedAt
  const openIterations = iterations.filter(item => !item.archivedAt).sort((a, b) => Number(!!b.active) - Number(!!a.active))
  const activeIteration = openIterations.find(item => item.active)
  const archivedIterations = iterations.filter(item => item.archivedAt || projectArchived)
  const iterationGroups = openProjects.flatMap(owner => {
    const entries = catalog.iterations.filter(item => item.projectId === owner.id && !item.archivedAt)
      .sort((a, b) => Number(!!b.active) - Number(!!a.active))
    return entries.length ? [{ owner, entries }] : []
  })
  const archived = !!iteration?.archivedAt
  const frozen = archived || projectArchived
  const collaboration = useIterationCollaboration({ iterationId: iteration && !frozen ? iteration.id : undefined, refresh })
  const panelTab = iterationPanelTab(collaboration)
  const panelId = useId()
  const pending = attention?.filter(item => item.projectId === project?.id && (!iteration || item.iterationId === iteration.id)).length ?? 0
  const elementsPanel = useRef<HTMLElement>(null)
  const elementsScope = iteration ? `iteration:${iteration.id}` : project ? `project:${project.id}` : ''
  const elementsTitle = iteration ? tr('projects.iterationResources') : tr('projects.projectResources')
  const elementsExpanded = !!expandedElements[elementsScope]
  useEffect(() => {
    if (!focusElements || !elementsScope) return
    setExpandedElements(current => current[elementsScope] ? current : { ...current, [elementsScope]: true })
    elementsPanel.current?.scrollIntoView({ block: 'start' })
  }, [focusElements, elementsScope])
  const resources = catalog.resources.filter(resource => resource.projectId === project?.id && resource.iterationId === iteration?.id)
  const scoped = project ? taskElements(catalog.resources, project.id, iteration?.id) : []
  const effective = effectiveFacts(scoped)
  const factWarnings = factConflicts(effective)
  const factItems = new Map(effective.map(item => [item.id, item]))
  const customCategories = [...new Set(catalog.resources.map(resource => resource.category))]
    .filter(category => !builtInCategories.has(category) && !combinedCategories.has(category))
  const recent = runs.flatMap(({ source, runs: [latest], forkCount, planStatus, planEndDate }) => {
    if (frozen || !latest || latest.archivedAt || latest.projectId !== project?.id || (iteration && latest.iterationId !== iteration.id)) return []
    return [{ source, latest, forkCount, planStatus, planEndDate }]
  })
  const fields = projectFields.filter(({ key }) => project?.context?.[key]?.trim())
  function openElement(element: Resource) {
    setCustomCategory(false)
    setPickingPath(false)
    setResourceEdit(element)
  }

  async function changeIteration(item: Iteration, action: IterationAction) {
    setIterationBusy(true)
    setIterationError(undefined)
    try {
      await request(`/config/iterations/${encodeURIComponent(item.id)}`, 'PATCH', { action })
      await refresh()
    } catch (error) { setIterationError({ id: item.id, text: message(error) }) }
    finally { setIterationBusy(false) }
  }

  async function changeProject(item: Project, action: ProjectAction) {
    setProjectBusy(true)
    setProjectError('')
    try {
      await request(`/config/projects/${encodeURIComponent(item.id)}`, 'PATCH', { action })
      await refresh()
    } catch (error) { setProjectError(message(error)) }
    finally { setProjectBusy(false) }
  }

  function iterationRow(item: Iteration) {
    const archiveLabel = item.archivedAt ? tr('projects.archivedSeparately') : projectArchived ? tr('projects.archivedWithProject') : ''
    const status = archiveLabel ? tr('common.archived') : item.active ? tr('projects.active') : ''
    return <button type="button" className="list-row iteration-row" key={item.id} aria-label={item.name}
      aria-description={archiveLabel || status || undefined} onClick={() => select(item.projectId, item.id)}>
      <div className="list-icon">{item.archivedAt || projectArchived ? <Archive size={17} /> : <Milestone size={17} />}</div>
      <div className="list-description"><strong>{item.name}{status && <span className={item === activeIteration && !projectArchived ? 'chip ok' : 'chip'} title={archiveLabel || undefined}>{status}</span>}</strong>
        {item.description.trim() && <div className="ellipsis muted">{item.description}</div>}</div><ArrowRight size={15} />
    </button>
  }
  function projectRow(item: Project) {
    return <button key={item.id} aria-current={item.id === project?.id && !iteration ? 'page' : undefined} onClick={() => navigate(item.id)} className={item.id === project?.id ? 'project-choice active' : 'project-choice'}><ProjectIcon project={item} archived={!!item.archivedAt} /><span className="project-choice-label">{item.name}</span><ArrowRight size={15} /></button>
  }
  function navigate(projectId: string, iterationId?: string) {
    setNavigationOpen(false)
    select(projectId, iterationId)
  }
  function openProjectEdit(next: Project) {
    if (iconDraft.previewUrl) URL.revokeObjectURL(iconDraft.previewUrl)
    setIconDraft({ icon: next.icon })
    setProjectEdit(next)
  }
  function closeProjectEdit() {
    if (iconDraft.previewUrl) URL.revokeObjectURL(iconDraft.previewUrl)
    setIconDraft({})
    setProjectEdit(null)
  }
  function registerProject() {
    setNewProjectAutoMcp(false)
    openProjectEdit(blankProject)
  }
  function createIteration(projectId: string) {
    setIterationEdit({ id: '', projectId, name: '', description: '' })
  }
  const today = localPlanDate()
  const taskActions = project && !frozen && <NewTaskActions key={iteration?.id ?? project.id} primary
    create={() => startTask(project, iteration)} readOnly={() => startTask(project, iteration, true)} />
  const recentList = () => !frozen && (recent.length ? recent.map(({ source, latest, planStatus, planEndDate }) => <div className="list-row recent-task-row recent-task-item" key={source.id}
    onClick={event => { if (!(event.target instanceof Element && event.target.closest('a, button'))) openRun(latest.id) }}>
    <div className="recent-task-head">
      <span className="recent-task-title">
        <button type="button" className="row-link" title={source.title} onClick={() => openRun(latest.id)}>{source.title}</button>
        {!iteration && latest.iterationId && project && <span className="recent-task-iteration"><ScopeSeparator />
          <a href={pageHash('projects', project.id, latest.iterationId)}>{latest.iterationName}</a></span>}
        {!iteration && <TaskScheduleStatus status={planStatus} endDate={planEndDate} today={today} />}
      </span>
      <span className="recent-task-meta">
        <span>{tr('plans.lastRun')}</span>
        <span className="recent-task-details">
          {[displayTaskType(latest.taskType), dateTime(latest.createdAt), formatDuration(latest.durationMs)]
            .filter((part): part is string => !!part)
            .map((part, index) => <Fragment key={index}>
              {index > 0 && <span className="recent-task-sep" aria-hidden="true">·</span>}{part}
            </Fragment>)}
        </span>
        <LatestExecutionStatus status={latest.status} blocker={latest.resultBlocker} />
      </span>
    </div>
    {latest.inputPreview && <p className="recent-task-input" title={latest.inputPreview}><span>{latest.inputPreview}</span></p>}
  </div>) :
    <div className="panel-note">{tr('projects.afterCreatingATaskReviewIts')}</div>)
  return <>
    <SectionHeading title={iteration ? tr('projects.iteration') : project && !projectLanding ? tr('projects.project') : tr('workspace.projects')} description={iteration ? tr('projects.manageResourcesForThisIteration') : tr('projects.pageDescription')}>
      <button type="button" className={`button${!openProjects.length ? ' primary' : ''}`} onClick={registerProject}><Plus size={17} />{tr('projects.addProject')}</button>
    </SectionHeading>
    <ErrorLine text={projectError} />
    {!catalog.projects.length ? <section className="panel project-welcome"><Empty icon={Folder} title={tr('projects.startWithALocalProject')} action={<button className="button" onClick={registerProject}><Plus size={15} />{tr('projects.addYourFirstProject')}</button>}>{tr('projects.chooseAFolderToRunA')}</Empty></section> :
      <div className="projects-layout">
        <button type="button" className="button project-navigation-toggle" aria-expanded={navigationOpen} aria-controls={navigationId}
          onClick={() => setNavigationOpen(open => !open)}><Folder size={15} aria-hidden="true" />{tr('projects.switchProjectOrIteration')}<ChevronDown size={14} aria-hidden="true" /></button>
        <div id={navigationId} className={`stack project-navigation${navigationOpen ? ' is-open' : ''}`}>
          <section className="panel projects-menu" aria-labelledby="projects-menu-title">
            <div className="small-panel-header"><h2 id="projects-menu-title">{tr('projects.localProjects')}</h2><span>{catalog.projects.length}</span></div>
            {openProjects.map(projectRow)}
            {!!archivedProjects.length && <details className="resource-detail archived-projects">
              <DisclosureSummary>{tr('projects.archivedProjects')} {archivedProjects.length}</DisclosureSummary>
              {archivedProjects.map(projectRow)}
            </details>}
          </section>
          <section className="panel projects-menu" aria-labelledby="iterations-menu-title">
            <div className="small-panel-header"><h2 id="iterations-menu-title">{tr('projects.iteration')}</h2></div>
            {iterationGroups.length ? iterationGroups.map(({ owner, entries }) => <div key={owner.id} className="iteration-menu-group">
              <h3>{owner.name}</h3>
              {entries.map(item => <button type="button" key={item.id}
                className={`project-choice${item.id === iteration?.id ? ' active' : ''}`}
                aria-label={`${tr('common.openIteration', { name: `${owner.name} ${item.name}` })}${item.active ? tr('projects.activeSuffix') : ''}`}
                aria-current={item.id === iteration?.id ? 'page' : undefined} onClick={() => navigate(owner.id, item.id)}>
                <Milestone size={17} aria-hidden="true" /><span>{item.name}</span>
                {item.active && <span className="chip">{tr('projects.active')}</span>}
              </button>)}
            </div>) : <p className="iteration-menu-empty caption">{tr('projects.noOpenIterations')}</p>}
          </section>
        </div>
        {!project ? projectLanding && openProjects.length ? <ProjectOverviewList openProjects={openProjects} iterations={catalog.iterations} taskPlanBrief={taskPlanBrief}
          attention={attention} overviewTasks={overviewTasks} today={today} startTask={startTask} /> : <section className="panel project-welcome"><Empty icon={Folder} title={projectLanding ? tr('projects.noActiveProjects') : tr('projects.projectNotFound')}
          action={projectLanding ? <button type="button" className="button primary" onClick={registerProject}><Plus size={15} />{tr('projects.addProject')}</button>
            : <a className="button" href={pageHash('projects')}>{tr('projects.backToProjects')}</a>}>
          {projectLanding ? tr('projects.addAWorkingDirectoryOrOpen') : tr('projects.openAnExistingProjectFromThe')}
        </Empty></section>
          : iterationId && !iteration ? <section className="panel"><Empty icon={Milestone} title={tr('projects.iterationNotFound')}
            action={<button type="button" className="button" onClick={() => select(project.id)}>{tr('projects.backToProject')}</button>} /></section>
          : <div className="stack">
          {iteration ? <IterationSummary refresh={refresh}
            iteration={iteration} projectArchived={projectArchived} frozen={frozen}
            iterationBusy={iterationBusy} today={today} taskActions={taskActions}
            collaborationStatus={<CollaborationStatusChip owner={collaboration} />}
            collaborationAction={<CollaborationSettingsButton owner={collaboration} />}
            onBack={() => select(project.id)} onChangeIteration={changeIteration}
            onEdit={() => setIterationEdit(iteration)}
            onDelete={async () => { await remove('iterations', iteration.id, refresh); select(project.id) }}
          /> : <ProjectSummary
            project={project} projectArchived={projectArchived} projectBusy={projectBusy}
            activeIteration={activeIteration} taskActions={taskActions} today={today}
            onChangeProject={changeProject} onEdit={() => openProjectEdit(project)}
            onDelete={() => setProjectToDelete({ id: project.id, name: project.name, archivedAt: projectArchivedAt! })}
          />}
          {iterationError && iterationError.id === iteration?.id && <ErrorLine text={iterationError.text} />}
          {iteration && !frozen && <IterationCollaboration key={`collaboration:${iteration.id}`} owner={collaboration} catalog={catalog} />}
          {!frozen && <ProjectActions editIteration={setIterationEdit} projectId={project.id} iterationId={iteration?.id} iterations={openIterations}
            attention={attention ?? []} tasks={taskPlanBrief} />}
          <section className="panel"><div className={panelTab ? 'panel-header recent-panel-header' : 'panel-header'}>
            {panelTab ? <IterationPanelTabs owner={collaboration} panelId={panelId} /> : <h2>{frozen ? tr('projects.pastTasks') : tr('projects.recentTasks')}</h2>}
            <div className="action-row">
              {panelTab === 'requests' ? <button type="button" className="button compact" onClick={() => void collaboration.load()}>{tr('guest.refresh')}</button> : <>
                {!frozen && <a className="button compact" href={attentionHash({ projectId: project.id, iterationId: iteration?.id,
                  returnScope: { projectId: project.id, iterationId: iteration?.id } })}>
                  <Inbox size={15} aria-hidden="true" />{tr('workspace.inbox')}{pending > 0 && <span className="chip">{pending}</span>}
                </a>}
                <a className="button compact" href={taskHistoryHash({ projectId: project.id, iterationId: iteration?.id, ...(frozen && { archived: true }) })}>
                  {frozen ? tr('projects.archivedTasks') : tr('projects.more')}<ArrowRight size={15} aria-hidden="true" /></a>
              </>}
            </div>
          </div>
            {panelTab ? <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${panelTab}`} className="iteration-panel-body">
              {panelTab === 'requests' ? <IterationRequests owner={collaboration} /> : recentList()}
            </div> : recentList()}
          </section>
          {!iteration && <section className="panel"><div className="panel-header"><div><h2>{tr('projects.projectContext')}</h2><p>{tr('projects.savedContextAppliesToNewTasks')}</p></div>
            <div className="action-row">{!projectArchived && <><a className="button" href={pageHash('experiences', project.id)}>{tr('projects.projectMemory')}</a>
              <WorkspaceSharingButton key={project.id} project={project} iterations={openIterations} />
              <button className="button" onClick={() => setContextEdit(project)}><Pencil size={15} />{tr('projects.editContext')}</button></>}</div></div>
            {project.description.trim() || fields.length ? <dl className="project-facts">
              {project.description.trim() && <div><dt>{tr('projects.description')}</dt><dd>{project.description}</dd></div>}
              {fields.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{project.context?.[key]}</dd></div>)}
            </dl> : <div className="panel-note">{tr('projects.youCanLeaveThisBlankThe')}</div>}
          </section>}
          {!frozen && <TaskQuality key={iteration?.id ?? project.id} projectId={project.id} iterationId={iteration?.id} />}
          <AgentGuidePanel key={iteration ? `iteration-guide:${iteration.id}` : `project-guide:${project.id}`} project={project} iteration={iteration} frozen={frozen} refresh={refresh} />
          <ProjectElementsPanel
            project={project} iteration={iteration} resources={resources} scoped={scoped}
            factItems={factItems} factWarnings={factWarnings} frozen={frozen} elementsPanel={elementsPanel}
            elementsTitle={elementsTitle} elementsScope={elementsScope} elementsExpanded={elementsExpanded}
            elementsContentId={elementsContentId}
            onAddElement={() => openElement({ id: '', projectId: project.id, iterationId: iteration?.id, name: '', category: '需求', kind: 'text', value: '', prompt: '', fetch: false, accountId: '' })}
            onToggleElements={() => setExpandedElements(current => ({ ...current, [elementsScope]: !current[elementsScope] }))}
            openElement={openElement} refresh={refresh}
          />
          {iteration && <ContextScope project={project} iteration={iteration} resources={taskElements(catalog.resources, project.id, iteration.id)}
            stages={[{ name: '迭代任务', api: false, allResources: true, resourceIds: [] }]} task={{}} />}
          {!iteration && (!projectArchived || iterations.length > 0) && <section className="panel"><div className="panel-header">
            <h2 className="elements-heading"><span>{tr('projects.iterations')}</span><span className="chip">{iterations.length}</span></h2>
            {!projectArchived && <button className="button" onClick={() => createIteration(project.id)}><Plus size={15} />{tr('projects.createIteration')}</button>}</div>
            {!projectArchived && openIterations.map(iterationRow)}
            {!!archivedIterations.length && <details className="project-disclosure archived-iterations">
              <DisclosureSummary>{tr('projects.archivedIterations')} {archivedIterations.length}</DisclosureSummary>
              {archivedIterations.map(iterationRow)}
            </details>}
          </section>}
        </div>}
      </div>}
    {projectToDelete && <DeleteProjectDialog project={projectToDelete} close={() => setProjectToDelete(undefined)} deleted={async () => {
      setProjectToDelete(undefined)
      setProjectError('')
      select('')
      await refresh().catch(error => setProjectError(message(error)))
    }} />}
    {projectEdit && <Editor kind="projects" value={projectEdit} close={closeProjectEdit} refresh={refresh} title={projectEdit.id ? tr('projects.edit') : tr('projects.addProject')}
      onSaved={project => select(project.id)}
      prepare={() => {
        if (!projectEdit.directory) throw new Error(tr('projects.chooseALocalProjectDirectory'))
        if (iconDraft.icon?.kind === 'emoji' && !normalizeProjectEmoji(iconDraft.icon.emoji)) {
          throw new Error(tr('projects.enterAValidEmoji'))
        }
        if (iconDraft.icon?.kind === 'image' && !iconDraft.iconImage && !projectEdit.id) {
          throw new Error(tr('errors.invalidIcon'))
        }
        const { icon: _icon, ...projectFields } = projectEdit
        return { ...projectFields, agentGuide: undefined, testCommand: commandOrNull(projectEdit.testCommand),
          ...projectIconPayload(iconDraft),
          ...(!projectEdit.id && { autoMcp: newProjectAutoMcp }) } as Project
      }}>
      <div className="field"><label className="directory-label" htmlFor="project-directory">{tr('projects.localProjectDirectory')}</label>
        <div className="directory-address"><input id="project-directory" className="mono" readOnly placeholder={tr('projects.chooseAFolder')} value={projectEdit.directory} />
          <button type="button" className="button" onClick={() => setPickingDirectory(true)}><FolderOpen size={15} />{tr('projects.browse')}</button></div>
      </div>
      <Field label={tr('projects.projectName')}><input required maxLength={150} value={projectEdit.name} onChange={event => setProjectEdit({ ...projectEdit, name: event.target.value })} /></Field>
      <ProjectIconField projectId={projectEdit.id || undefined} value={iconDraft}
        onChange={next => { setIconDraft(next); setProjectEdit({ ...projectEdit, icon: next.icon }) }} />
      {!projectEdit.id && <Check checked={newProjectAutoMcp} onChange={setNewProjectAutoMcp}
        detail={tr('projects.octodayWillTryToMergeEligible')}>
        {tr('projects.connectClients')} </Check>}
      <Check checked={projectEdit.apiFiles !== false} onChange={apiFiles => setProjectEdit({ ...projectEdit, apiFiles })}
        detail={tr('projects.apiAccessHint')}>
        {tr('projects.allowProviderApisToAccessThe')} </Check>
      <Field label={tr('projects.historyAccess')} detail={tr('projects.historyAccessHint')}>
        <select value={projectEdit.historyAccess ?? 'summary'} onChange={event => {
          const historyAccess = event.target.value as ProjectHistoryAccess
          setProjectEdit({ ...projectEdit, historyAccess, apiHistory: false })
        }}>
          <option value="off">{tr('projects.historyOff')}</option>
          <option value="summary">{tr('projects.historySummary')}</option>
          <option value="records">{tr('projects.historyRecords')}</option>
        </select>
      </Field>
      <Check checked={projectEdit.historyAccess === 'records' && projectEdit.apiHistory === true}
        disabled={projectEdit.historyAccess !== 'records'} detail={tr('projects.apiHistoryHint')}
        onChange={apiHistory => setProjectEdit({ ...projectEdit, apiHistory })}>
        {tr('projects.apiHistory')}
      </Check>
      <details className="optional-fields"><DisclosureSummary>{tr('projects.testCommandOptional')}</DisclosureSummary><div className="optional-body"><CommandFields value={projectEdit.testCommand} onChange={testCommand => setProjectEdit({ ...projectEdit, testCommand })} /></div></details>
    </Editor>}
    {projectEdit && pickingDirectory && <DirectoryPicker initial={projectEdit.directory} close={() => setPickingDirectory(false)} select={directory => {
      setProjectEdit(current => {
        if (!current) return current
        const automatic = !current.id && (!current.name.trim() || current.name === projectNameFromDirectory(current.directory))
        return { ...current, directory, name: automatic ? projectNameFromDirectory(directory) : current.name }
      })
      setPickingDirectory(false)
    }} />}
    {contextEdit && <Editor kind="projects" value={contextEdit} close={() => setContextEdit(null)} refresh={refresh} title={tr('projects.editContext')}
      prepare={() => ({ ...contextEdit, agentGuide: undefined })}>
      <Field label={tr('projects.description')}><textarea rows={3} placeholder={tr('projects.whatDoesTheProjectDoAnd')} value={contextEdit.description} onChange={event => setContextEdit({ ...contextEdit, description: event.target.value })} /></Field>
      {projectFields.map(({ key, label, hint }) => <Field key={key} label={label}><textarea rows={2} placeholder={hint} value={contextEdit.context?.[key] ?? ''}
        onChange={event => setContextEdit({ ...contextEdit, context: { ...contextEdit.context, [key]: event.target.value } })} /></Field>)}
    </Editor>}
    {iterationEdit && <Editor kind="iterations" value={iterationEdit} close={() => setIterationEdit(null)} refresh={refresh} title={iterationEdit.id ? tr('projects.editIteration') : tr('projects.createIteration')}
      onSaved={item => select(item.projectId, item.id)} prepare={() => ({ ...iterationEdit, agentGuide: undefined })}>
      <Field label={tr('projects.iterationName')}><input required value={iterationEdit.name} onChange={event => setIterationEdit({ ...iterationEdit, name: event.target.value })} /></Field>
      <Field label={tr('projects.resourceDescription')}><textarea rows={3} value={iterationEdit.description} onChange={event => setIterationEdit({ ...iterationEdit, description: event.target.value })} /></Field>
      {schedule ? <>
        <div className="form-columns">
          <Field label={tr('projects.startDate')}><input type="date" required value={schedule.startDate}
            onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, startDate: event.target.value } })} /></Field>
          <Field label={tr('projects.endDate')}><input type="date" required min={schedule.startDate} value={schedule.endDate}
            onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, endDate: event.target.value } })} /></Field>
        </div>
        <DeliveryShortcuts value={schedule.endDate} earliest={schedule.startDate} onSelect={endDate =>
          setIterationEdit({ ...iterationEdit, schedule: { ...schedule, startDate: schedule.startDate || (endDate < today ? endDate : today), endDate } })} />
        <Field label={tr('projects.scheduleStatus')}><select value={schedule.status}
          onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, status: event.target.value as PlanStatus } })}>
          {planStatuses.map(status => <option value={status} key={status}>{planStatusLabels[status]}</option>)}
        </select></Field>
        <Field label={tr('projects.notes')}><textarea rows={2} value={schedule.notes ?? ''}
          onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, notes: event.target.value } })} /></Field>
        <Field label={tr('projects.reasonForDelayOptional')}><textarea rows={2} maxLength={planPostponementNoteMax} value={schedule.postponementNote ?? ''}
          onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, postponementNote: event.target.value } })} /></Field>
        <button type="button" className="button compact" onClick={() => setIterationEdit({ ...iterationEdit, schedule: null })}>{tr('projects.removeSchedule')}</button>
      </> : <button type="button" className="button compact" onClick={() => setIterationEdit({ ...iterationEdit,
        schedule: { startDate: '', endDate: '', status: iterationEdit.planStatus ?? 'planned' } })}>{tr('projects.setSchedule')}</button>}
    </Editor>}
    {frozen && resourceEdit?.id && resourceEdit.projectId === project?.id && resourceEdit.iterationId === iteration?.id &&
      <Dialog title={resourceEdit.name} onClose={() => setResourceEdit(null)}>
        <div className="dialog-body">
          <Field label={resourceKinds[resourceEdit.kind]}><textarea readOnly rows={6} value={resourceEdit.value} /></Field>
          {resourceEdit.prompt && <Field label={tr('projects.resourceDescription')}><textarea readOnly rows={3} value={resourceEdit.prompt} /></Field>}
        </div>
      </Dialog>}
    {!frozen && resourceEdit && resourceEdit.projectId === project?.id && resourceEdit.iterationId === iteration?.id && <Editor kind="resources" value={resourceEdit} close={() => setResourceEdit(null)} refresh={refresh} title={resourceEdit.id ? tr('projects.editResource') : tr('projects.addResource')}
      onSaved={() => setExpandedElements(current => current[elementsScope] ? current : { ...current, [elementsScope]: true })} prepare={() => {
      if (resourceEdit.kind === 'file' && !resourceEdit.value) throw new Error(tr('projects.chooseALocalFileOrFolder'))
      const tags = [...new Set(resourceEdit.tags?.map(tag => tag.trim()).filter(Boolean))]
      return { ...resourceEdit, tags: tags.length ? tags : undefined, module: resourceEdit.module?.trim() || undefined,
        factKey: resourceEdit.factKey?.trim() || undefined, relatedIds: resourceEdit.relatedIds?.length ? resourceEdit.relatedIds : undefined }
    }}>
      <div className="composer-layout">
        <div className="composer-main">
          <Field label={tr('projects.resourceName')}><input required value={resourceEdit.name} onChange={event => setResourceEdit({ ...resourceEdit, name: event.target.value })} /></Field>
          <div className="form-columns"><Field label={tr('projects.resourceType')} detail={!customCategory && Object.hasOwn(elementTypeHints, resourceEdit.category) ? elementTypeHints[resourceEdit.category] ?? '' : undefined}><select value={customCategory ? '' : resourceEdit.category} onChange={event => {
            setCustomCategory(!event.target.value)
            setResourceEdit({ ...resourceEdit, category: event.target.value })
          }}>
            {elementTypeGroups.map((group, index) => <optgroup key={group.label} label={tr(categoryGroups[index])}>
              {group.types.map(value => <option key={value} value={value}>{categoryLabels[value]}</option>)}</optgroup>)}
            {combinedCategories.has(resourceEdit.category) && <option value={resourceEdit.category}>{resourceEdit.category} {tr('projects.originalType')}</option>}
            {customCategories.length > 0 && <optgroup label={tr('projects.addedTypes')}>{customCategories.map(value => <option key={value} value={value}>{value}</option>)}</optgroup>}
            <option value="">{tr('projects.customType')}</option>
          </select></Field>
            <Field label={tr('projects.source')}><select value={resourceEdit.kind} onChange={event => setResourceEdit({ ...resourceEdit, kind: event.target.value as Resource['kind'], factStatus: undefined, factKey: undefined, replacesId: undefined, fetch: false, accountId: '', value: '' })}>
              {Object.entries(resourceKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></Field></div>
          {customCategory && <Field label={tr('projects.customResourceType')}><input required maxLength={150} value={resourceEdit.category} onChange={event => setResourceEdit({ ...resourceEdit, category: event.target.value })} /></Field>}
          {resourceEdit.kind === 'file' ? <div className="field"><label className="directory-label" htmlFor="resource-path">{tr('projects.localPath')}</label>
            <div className="directory-address"><input id="resource-path" className="mono" readOnly value={resourceEdit.value} placeholder={tr('projects.chooseAFileOrFolder')} />
              <button type="button" className="button" onClick={() => setPickingPath(true)}><FolderOpen size={15} />{tr('projects.browsePath')}</button></div>
          </div> : <Field label={resourceKinds[resourceEdit.kind]}>
            {resourceEdit.kind === 'text' ? <textarea required rows={4} value={resourceEdit.value} onChange={event => setResourceEdit({ ...resourceEdit, value: event.target.value })} /> :
              <input required className="mono" type="url" placeholder="https://…" value={resourceEdit.value} onChange={event => setResourceEdit({ ...resourceEdit, value: event.target.value })} />}
          </Field>}
          {resourceEdit.kind === 'text' && resourceEdit.value.trim() && <details className="optional-fields">
            <summary>{tr('projects.sourceIndexAutomatic')}</summary>
            <p className="caption">{tr('projects.upTo12EntriesExtractedFrom')}</p>
            {resourceIndex(resourceEdit.value).slice(0, 12).map(entry => <p key={entry.line}>{indexLine(entry)}</p>)}
          </details>}
          {resourceEdit.kind === 'url' && <Check checked={resourceEdit.fetch} onChange={fetch => setResourceEdit({ ...resourceEdit, fetch })}
            detail={tr('projects.onlyTheLinkIsIncludedBy')}>{resourceEdit.accountId ? tr('projects.authenticatedRead') : tr('projects.readContentAtTaskStart')}</Check>}
          {resourceEdit.fetch && <>
            <Field label={tr('projects.httpAccount')}><select value={resourceEdit.accountId} onChange={event => setResourceEdit({ ...resourceEdit, accountId: event.target.value })}>
              <option value="">{tr('projects.noAccountRequired')}</option>{catalog.accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {account.origin}</option>)}
            </select></Field>
            <button type="button" className="button" disabled={!httpOrigin(resourceEdit.value)} onClick={() => setResourceAccount({ ...blankAccount,
              origin: httpOrigin(resourceEdit.value), webLogin: { login: '', submit: '', target: resourceEdit.value, marker: '' }, type: 'basic', credentialSource: 'saved' })}><KeyRound size={15} />{tr('projects.saveLoginDetailsForThisResource')}</button>
          </>}
          <Field label={resourceEdit.factStatus ? tr('projects.sourceAndScope') : tr('projects.resourceDescription')} detail={resourceEdit.factStatus ? tr('projects.factSourceHint') : tr('projects.optionalTellTheAgentWhatTo')}><textarea rows={3} value={resourceEdit.prompt} onChange={event => setResourceEdit({ ...resourceEdit, prompt: event.target.value })} /></Field>
        </div>
        <div className="composer-options">
          {!retired(resourceEdit) && <Check checked={!!resourceEdit.critical} onChange={value => setResourceEdit({ ...resourceEdit, critical: value || undefined })}
            detail={tr('projects.checkTheExecutionRecordToSee')}>{tr('projects.keyResource')}</Check>}
          {resourceEdit.kind === 'text' && <Field label={tr('projects.requirementStatus')} detail={factDescriptions[resourceEdit.factStatus ?? 'ordinary']}>
            <select value={resourceEdit.factStatus ?? ''} onChange={event => setResourceEdit({ ...resourceEdit,
              replacesId: event.target.value === 'confirmed' ? resourceEdit.replacesId : undefined,
              factKey: event.target.value ? resourceEdit.factKey : undefined,
              factStatus: (event.target.value || undefined) as Resource['factStatus'] })}>
              <option value="">{tr('projects.standardResource')}</option>
              {factStatuses.map(status => <option key={status} value={status}>{factLabels[status]}</option>)}
            </select>
          </Field>}
          <ResourceFields item={resourceEdit} resources={scoped} change={setResourceEdit} />
          <Field label={tr('projects.apiDelivery')} detail={tr('projects.filesAreReadOnDemandOnly')}>
            <select value={resourceEdit.apiShare ?? 'auto'} onChange={event => setResourceEdit({ ...resourceEdit,
              apiShare: event.target.value as Resource['apiShare'] })}>
              <option value="auto">{tr('projects.automaticBySource')}</option><option value="on-demand">{tr('projects.onDemandOnly')}</option><option value="excluded">{tr('projects.excludeSensitiveResource')}</option>
            </select>
          </Field>
        </div>
      </div>
    </Editor>}
    {pickingPath && project && resourceEdit?.kind === 'file' && resourceEdit.projectId === project.id && resourceEdit.iterationId === iteration?.id && <DirectoryPicker
      fileMode allowFolder title={tr('projects.chooseResourcePath')} projectDirectory={project.directory}
      initial={filePickerStart(project.directory, resourceEdit.value)} close={() => setPickingPath(false)} select={value => {
        setResourceEdit(current => current && { ...current, value })
        setPickingPath(false)
      }} />}
    {resourceAccount && <ResourceAccountEditor account={resourceAccount} close={() => setResourceAccount(null)} lockOrigin onSaved={async account => {
      await refresh()
      setResourceEdit(current => current && { ...current, accountId: account.id })
    }} />}
  </>
}
