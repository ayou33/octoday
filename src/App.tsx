import { TaskActions } from './tasks/TaskActionSlot.tsx'
import { TaskSource } from './collaboration/TaskSource.tsx'
import { TaskLauncher } from './tasks/TaskLauncher.ts'
import { useCollaborationPending } from './Collaboration.tsx'
import { useTranslation } from 'react-i18next'
import { defaultPreferences } from '../shared/preferences.ts'
import { serverMessage } from './i18n/server-errors.ts'
import { browserLanguage, currentLocale, tr } from './i18n/index.ts'
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Inbox, Settings, Settings2, Sparkles } from 'lucide-react'
import type { Iteration, Project, Run } from '../shared/contracts.ts'
import type { ReviewItem } from '../shared/task-review.ts'
import type { ContinueIntent } from './tasks/continue-intent.ts'
import { effectiveInstructions } from '../shared/instructions.ts'
import type { WorkspaceOption } from '../shared/workspaces.ts'
import { request, runAction } from './api.ts'
import { PlanBrief } from './plans/PlanBrief.tsx'
import { TaskNotifications } from './tasks/TaskNotifications.tsx'
import { BeginAttention, useAttentionNavigation } from './tasks/AttentionNavigation.tsx'
import { useTaskAttention } from './tasks/TaskAttentionList.tsx'
import { useRecentProjectTasks, useRecentRuns } from './tasks/useRecentRuns.ts'
import { useWorkspaceData } from './useWorkspaceData.ts'
import { ReviewContext, ReviewNotice } from './run/ReviewNotice.tsx'
import { PageBoundary } from './components/PageBoundary.tsx'
import { ScopePath } from './components/ScopePath.tsx'
import { landingProjectId } from './projects/project-overview.ts'
import { ErrorLine, message } from './components/ui.tsx'
import { attentionHash, pageHash, pages, readRoute, taskHistoryHash } from './routes.ts'
import type { Page } from './routes.ts'

const taskActions = [{key:'collaboration.source',component:TaskSource}]
const AccountsView = lazy(() => import('./config/AccountsView.tsx').then(module => ({ default: module.AccountsView })))
const ProjectsView = lazy(() => import('./projects/ProjectsView.tsx').then(module => ({ default: module.ProjectsView })))
const TemplatesView = lazy(() => import('./config/TemplatesView.tsx').then(module => ({ default: module.TemplatesView })))
const CommandsView = lazy(() => import('./config/CommandsView.tsx').then(module => ({ default: module.CommandsView })))
const EnginesView = lazy(() => import('./config/EnginesView.tsx').then(module => ({ default: module.EnginesView })))
const PlansView = lazy(() => import('./plans/PlansView.tsx').then(module => ({ default: module.PlansView })))
const PreferencesView = lazy(() => import('./preferences/PreferencesView.tsx').then(module => ({ default: module.PreferencesView })))
const PromptsView = lazy(() => import('./preferences/PromptsView.tsx').then(module => ({ default: module.PromptsView })))
const StorageView = lazy(() => import('./preferences/StorageView.tsx').then(module => ({ default: module.StorageView })))
const CollaborationView = lazy(() => import('./preferences/CollaborationView.tsx').then(module => ({ default: module.CollaborationView })))
const RunView = lazy(() => import('./run/RunView.tsx').then(module => ({ default: module.RunView })))
const TaskHistory = lazy(() => import('./tasks/TaskHistory.tsx').then(module => ({ default: module.TaskHistory })))
const ExperiencesView = lazy(() => import('./experiences/ExperiencesView.tsx').then(module => ({ default: module.ExperiencesView })))
const HelpView = lazy(() => import('./help/HelpView.tsx').then(module => ({ default: module.HelpView })))
const AboutView = lazy(() => import('./about/AboutView.tsx').then(module => ({ default: module.AboutView })))
const TaskDialog = lazy(() => import('./tasks/TaskDialog.tsx').then(module => ({ default: module.TaskDialog })))
const FirstReadOnlyTask = lazy(() => import('./tasks/FirstReadOnlyTask.tsx').then(module => ({ default: module.FirstReadOnlyTask })))
const ContinueTaskDialog = lazy(() => import('./tasks/ContinueTaskDialog.tsx').then(module => ({ default: module.ContinueTaskDialog })))
const workspacePages: Page[] = ['projects', 'runs', 'plans', 'experiences']
const supportPages: Page[] = ['help', 'about']
const catalogFreePages = new Set<Page>(['help', 'about'])
const navigationGroups = [
  { get label() { return tr('workspace.execution') }, icon: Settings2, pages: ['settings', 'accounts', 'templates', 'commands', 'prompts'] },
  { get label() { return tr('workspace.system') }, icon: Settings, pages: ['preferences', 'storage', 'collaboration'] },
] satisfies { label: string; icon: typeof Settings; pages: Page[] }[]

function revealLink(link: Element | null) {
  link?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function NavigationGroup({ group, page, renderLink }: {
  group: typeof navigationGroups[number]; page: Page; renderLink: (page: Page) => React.ReactNode
}) {
  const { icon: Icon, pages } = group
  const label = group.label
  const id = useId()
  const links = useRef<HTMLDivElement>(null)
  const active = pages.some(item => item === page)
  const [open, setOpen] = useState(active)
  useLayoutEffect(() => {
    if (active) setOpen(true)
  }, [active, page])
  useLayoutEffect(() => {
    if (open) revealLink(links.current?.querySelector('[aria-current]') ?? links.current?.firstElementChild ?? null)
  }, [open])
  return <>
    <button type="button" className="nav-config-toggle" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(value => !value)}><Icon size={17} aria-hidden="true" />{label}<ChevronDown className="nav-config-chevron" size={14} aria-hidden="true" /></button>
    <div ref={links} className="nav-config-links" id={id} role="group" aria-label={label} hidden={!open}>
      {pages.map(renderLink)}
    </div>
  </>
}

export function App() {
  const [route, setRoute] = useState(() => readRoute(window.location.hash))
  const { historyScope } = route
  const viewport = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    viewport.current?.scrollTo(0, 0)
  }, [route.page, route.id, route.iterationId])
  const { catalog, preferences, running, runningCount, pendingExperiences, service, serviceError, briefing, taskPlanBrief,
    catalogError, preferencesError, experienceError, activityError, planError, refresh, refreshStatus, acceptPreferences, markRunning, reviews } = useWorkspaceData()
  const { i18n } = useTranslation()
  useLayoutEffect(() => {
    const language = preferences.language ?? defaultPreferences.language
    const apply = () => { void i18n.changeLanguage(language === 'auto' ? browserLanguage() : language) }
    apply()
    if (language === 'auto') {
      window.addEventListener('languagechange', apply)
      return () => window.removeEventListener('languagechange', apply)
    }
  }, [i18n, preferences.language])
  const locale = currentLocale()
  useLayoutEffect(() => {
    document.documentElement.lang = locale.value
    document.title = locale.title
  }, [locale])
  const collaborationPending = useCollaborationPending()
  const attention = useTaskAttention(preferences.dataDirectory, service === 'ready')
  const inbox = useAttentionNavigation(preferences.dataDirectory, route.attention, route.id, attention.items, viewport)
  const inboxCount = (attention?.items?.length ?? 0) + collaborationPending.length
  const usesCatalog = !catalogFreePages.has(route.page)
  const projectId = route.page === 'projects' ? landingProjectId(catalog.projects, route.id) : ''
  const runs = useRecentRuns(projectId, route.iterationId, preferences.recentTaskLimit, preferences.dataDirectory)
  const overviewTasks = useRecentProjectTasks(route.page === 'projects' && !projectId && catalog.projects.some(project => !project.archivedAt),
    preferences.recentTaskLimit, preferences.dataDirectory)
  const [error, setError] = useState('')
  const [selectedReview, selectReview] = useState<string>()
  const currentReview = reviews.find(item => item.id === route.id)?.reviewId
  useEffect(() => {
    if (selectedReview && !reviews.some(item => item.reviewId === selectedReview)) selectReview(undefined)
  }, [reviews, selectedReview])
  const [runVersion, setRunVersion] = useState(0)
  const [taskTarget, setTaskTarget] = useState<{ projectId: string; iterationId?: string; workspaceDirectory?: string; chooseProjectScope?: boolean
    parent?: Run; edit?: Run; reviewItem?: ReviewItem; handoffOnly?: boolean; firstReadOnly?: boolean; intent?: ContinueIntent; source?:import('./tasks/TaskLauncher.ts').TaskSource } | null>(null)
  const setArchived = useCallback((id: string, archived: boolean) => runAction(id, archived ? 'archive' : 'unarchive'), [])

  useEffect(() => {
    const update = () => {
      setRoute(readRoute(window.location.hash))
      setTaskTarget(null)
      setError('')
    }
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const go = (page: Page, id?: string, iterationId?: string) => { window.location.hash = pageHash(page, id, iterationId) }
  const openRun = (id: string) => go('runs', id)
  const project = catalog.projects.find(project => project.id === projectId)
  const iteration = catalog.iterations.find(item => item.id === route.iterationId && item.projectId === project?.id)
  const taskProject = catalog.projects.find(project => project.id === taskTarget?.projectId)
  const taskIteration = catalog.iterations.find(item => item.id === taskTarget?.iterationId && item.projectId === taskProject?.id)

  function continueTask(parent: Run, reviewItem?: ReviewItem, handoffOnly?: boolean, intent?: ContinueIntent) {
    const iteration = catalog.iterations.find(item => item.id === parent.iteration?.id)
    const project = catalog.projects.find(item => item.id === parent.project.id)
    if (!project || (parent.iteration && !iteration)) {
      throw new Error(tr('workspace.sourceDeleted'))
    }
    if (project.archivedAt) throw new Error(tr('workspace.restoreTheArchivedProjectFirst'))
    if (iteration?.archivedAt) throw new Error(tr('workspace.restoreIterationRequired'))
    setTaskTarget({ projectId: parent.project.id, iterationId: parent.iteration?.id, parent, reviewItem, handoffOnly, intent })
  }

  function editTask(run: Run) {
    setTaskTarget({ projectId: run.project.id, iterationId: run.iteration?.id, workspaceDirectory: run.workspaceDirectory, edit: run })
  }

  async function newTask(project: Project, iteration?: Iteration, firstReadOnly = false, source?:import('./tasks/TaskLauncher.ts').TaskSource) {
    const from = window.location.hash
    setError('')
    if (project.archivedAt) { setError(tr('workspace.restoreTheArchivedProjectFirst')); return }
    try {
      const selected = await request<Partial<WorkspaceOption>>(`/workspaces/${encodeURIComponent(project.id)}/default`)
      if (window.location.hash !== from) return
      setTaskTarget({ projectId: project.id, iterationId: iteration?.id ?? selected.iterationId, workspaceDirectory: selected.directory,
        chooseProjectScope: !iteration, source, firstReadOnly })
    } catch (error) {
      if (window.location.hash === from) setError(message(error))
    }
  }

  function taskReady(run: Run) {
    if (taskTarget?.edit) setRunVersion(value => value + 1)
    setTaskTarget(null)
    if (run.status !== 'saved') markRunning()
    void refreshStatus()
    if (route.attention) window.location.hash = attentionHash(route.attention, pageHash('runs', run.id))
    else openRun(run.id)
  }

  // 面包屑除最后一级外都可以点击回到对应层级。
  const crumbs: { label: string; href?: string }[] = [
    { label: tr('workspace.workspace'), href: '#/projects' },
    { label: pages[route.page].label, href: route.attention ? attentionHash(route.attention)
      : historyScope ? taskHistoryHash(historyScope) : pageHash(route.page) },
    ...(project ? [{ label: project.name, href: pageHash('projects', project.id) }] : []),
    ...(project && iteration ? [{ label: iteration.name, href: pageHash('projects', project.id, iteration.id) }] : []),
    ...(route.page === 'runs' && route.id ? [{ label: tr('workspace.taskDetails') }] : []),
  ]

  function navLink(page: Page) {
    const { icon: Icon } = pages[page]
    const label = pages[page].label
    const live = page === 'runs' && running
    const active = route.page === page
    const badge = page === 'experiences' && pendingExperiences > 0
      ? { count: pendingExperiences, title: tr('common.memoriesPendingReview', { total: pendingExperiences }), prefix: '+' as const, kind: 'pending' as const }
      : page === 'runs' && runningCount > 0
        ? { count: runningCount, title: tr('common.runningTasks', { total: runningCount }), prefix: '' as const, kind: 'running' as const }
        : undefined
    return <a key={page} ref={active ? revealLink : undefined} href={pageHash(page)} aria-current={active ? 'page' : undefined}
      aria-label={badge ? tr('common.navigationBadge', { label, badge: badge.title }) : undefined} className={active ? 'active' : ''}>
      {live ? <span className="nav-running-icon"><Sparkles size={17} className="nav-running-sparkle running-sparkles" aria-hidden="true" /></span>
        : <Icon size={17} />}
      <span>{label}{badge && <span className={`nav-badge${badge.kind === 'running' ? ' nav-badge--running' : ''}`} title={badge.title}>
        {badge.kind === 'running' && <span className="nav-running-dot" aria-hidden="true" />}{badge.prefix}{badge.count}</span>}</span>
      {active && <ChevronRight size={15} className="nav-chevron" />}</a>
  }

  return <div className="app">
    <aside className="sidebar"><a className="brand" href="#/projects"><img className="brand-logo" src="/octoday-logo.svg" alt={tr('workspace.octoday')} width={169} height={40} /></a>
      <nav aria-label={tr('workspace.workspace')}>
        <div className="nav-main">
          <div className="nav-label">{tr('workspace.workspace')}</div>
          <div className="workbench-links">{workspacePages.map(navLink)}</div>
          {navigationGroups.map(group => <NavigationGroup key={group.label} group={group} page={route.page} renderLink={navLink} />)}
        </div>
        <div className="nav-support">{supportPages.map(navLink)}</div>
      </nav>
      <div className="sidebar-footer">
        <div className="service-indicator"><i data-status={service} aria-hidden="true" /><div><strong>{service === 'ready' ? tr('workspace.localServiceOnline') : service === 'loading' ? tr('workspace.connecting') : tr('workspace.localServiceOffline')}</strong><small>{tr('workspace.localData')}</small></div></div>
      </div>
    </aside>
    <div className="workspace"><header className="topbar"><div className="crumbs"><ScopePath items={crumbs.map((crumb, index) =>
      crumb.href && index < crumbs.length - 1
        ? <a key={index} href={crumb.href}>{crumb.label}</a>
        : <strong key={index}>{crumb.label}</strong>)} /></div>
      <div className="topbar-actions">
        {!!reviews.length && <ReviewNotice items={reviews} onSelect={selectReview} />}
        {briefing ? <PlanBrief briefing={briefing} />
        : planError && <a className="button compact plan-brief-fallback" href="#/plans" title={serverMessage(planError)}>{tr('workspace.scheduleUnavailable')}</a>}
        <a className="button compact topbar-inbox" aria-current={route.attention && !route.id ? 'page' : undefined} href={attentionHash()}
          aria-label={inboxCount > 0 ? tr('workspace.inboxCount', { count: inboxCount }) : undefined}>
          <Inbox size={15} aria-hidden="true" />{tr('workspace.inbox')}{inboxCount > 0 && <span
            className={`topbar-badge topbar-badge--alert inbox-count-badge${inboxCount > 99 ? ' topbar-badge--overflow' : ''}`}
            aria-hidden="true">{inboxCount > 99 ? '99+' : inboxCount}</span>}
        </a>
        {preferences.dataDirectory && <TaskNotifications key={preferences.dataDirectory} dataDirectory={preferences.dataDirectory} />}
      </div></header>
      <ReviewContext.Provider value={{ current: currentReview, selected: selectedReview, clear: () => selectReview(undefined), refresh: refreshStatus }}>
      <main ref={viewport} className="workspace-scroll">
        <div className={`main-content${route.page === 'runs' && route.id ? ' run-main' : ''}${route.page === 'preferences' || route.page === 'prompts' || route.page === 'commands' || route.page === 'storage' || route.page === 'collaboration' ? ' preferences-main' : ''}`}>
          <ErrorLine text={error || serviceError} />
          {usesCatalog && catalogError && <ErrorLine text={`${tr('common.couldNotLoadProjectsAndSettings')}${catalogError}`} />}
          {route.page === 'plans' && planError && <ErrorLine text={`${tr('common.couldNotRefreshTheSchedule')}${serverMessage(planError)}`} />}
          {route.page === 'experiences' && experienceError && <ErrorLine text={`${tr('common.couldNotRefreshPendingMemories')}${serverMessage(experienceError)}`} />}
          {route.page === 'runs' && activityError && <ErrorLine text={`${tr('common.couldNotRefreshTaskActivity')}${serverMessage(activityError)}`} />}
          {route.page === 'preferences' && preferencesError && <ErrorLine text={`${tr('common.couldNotLoadPreferences')}${preferencesError}`} />}
          {service === 'loading' ? <div className="loading" role="status">{tr('workspace.connectingToWorkspace')}</div>
            : usesCatalog && catalogError === undefined && service === 'ready' && route.page !== 'runs'
              ? <div className="loading" role="status">{tr('workspace.loadingProjectsAndSettings')}</div>
              : <PageBoundary key={route.page} label={pages[route.page].label}>
            {route.page === 'projects' && <TaskLauncher.Provider value={{
              create:after=>{if(project&&iteration)void newTask(project,iteration,false,after)},
              resume:(parent,goal,source)=>continueTask(parent,undefined,false,{goal,source}),
            }}><ProjectsView catalog={catalog} refresh={refresh} projectId={projectId} projectLanding={!route.id} iterationId={route.iterationId}
              taskPlanBrief={taskPlanBrief} overviewTasks={overviewTasks} attention={attention.items} focusElements={route.focusElements} focusResource={route.resourceId} select={(id, iterationId) => go('projects', id, iterationId)}
              startTask={(project, iteration, firstReadOnly) => void newTask(project, iteration, firstReadOnly)} runs={runs} openRun={openRun} /></TaskLauncher.Provider>}
            {route.page === 'plans' && <PlansView key={preferences.dataDirectory} catalog={catalog} openRun={openRun}
              onChange={iterationChanged => {
                void refreshStatus()
                if (iterationChanged) void refresh().catch(() => {})
              }} />}
            {route.page === 'experiences' && <ExperiencesView key={preferences.dataDirectory + ':' + route.id} initialProject={route.id} initialFilter={route.experienceFilter} focusItem={route.experienceItem} catalog={catalog} refresh={refresh} taskRunning={running} />}
            {route.page === 'runs' && <>
              {inbox.navigation}
              {route.id && <TaskActions.Provider value={taskActions}><RunView key={`${route.id}-${runVersion}`} id={route.id} followOutput={preferences.followOutput} setArchived={setArchived} onContinue={continueTask} onEdit={editTask}
                onNewTask={run => setTaskTarget({ projectId: run.project.id, iterationId: run.iteration?.id, workspaceDirectory: run.workspaceDirectory, chooseProjectScope: true })} optimizer={catalog.promptOptimizer} catalog={catalog}
                onScheduleSaved={refreshStatus}
                focusTurn={route.turn} executionFocus={route.executionFocus} focusOverview={route.focusOverview} focusInteraction={route.interaction}
                focusReview={route.focusReview} reviewItemId={route.reviewItemId} evidence={route.evidence} focusRecovery={route.focusRecovery}
                back={(projectId, iterationId) => go('projects', projectId,
                catalog.iterations.some(item => item.id === iterationId && item.projectId === projectId) ? iterationId : undefined)} /></TaskActions.Provider>}
              <BeginAttention.Provider value={inbox.begin}><TaskHistory key={`${preferences.dataDirectory}:${historyScope?.projectId ?? ''}:${historyScope?.iterationId ?? ''}:${historyScope?.archived ?? ''}`}
                dataDirectory={preferences.dataDirectory} visible={!route.id} catalog={catalog} initialScope={historyScope}
                attentionFilters={route.attention} attentionState={attention}
                projects={() => go('projects')} open={historyScope ? id => { window.location.hash = taskHistoryHash(historyScope, id) } : openRun}
                setArchived={setArchived} /></BeginAttention.Provider>
            </>}
            {route.page === 'templates' && <TemplatesView key={route.id} catalog={catalog} refresh={refresh} editId={route.id} />}
            {route.page === 'commands' && <CommandsView key={preferences.dataDirectory} catalog={catalog} refresh={refresh} />}
            {route.page === 'settings' && <EnginesView catalog={catalog} refresh={refresh} />}
            {route.page === 'accounts' && <AccountsView key={preferences.dataDirectory} catalog={catalog} refresh={refresh} />}
            {route.page === 'preferences' && <PreferencesView preferences={preferences} catalog={catalog}
              onSave={acceptPreferences} />}
            {route.page === 'prompts' && <PromptsView catalog={catalog} refresh={refresh} />}
            {route.page === 'storage' && <StorageView preferences={preferences} onSave={acceptPreferences} taskRunning={running} />}
            {route.page === 'collaboration' && <CollaborationView key={preferences.dataDirectory} catalog={catalog} tab={route.collaborationTab} />}
            {route.page === 'help' && <HelpView />}
            {route.page === 'about' && <AboutView />}
          </PageBoundary>}
        </div>
      </main>
      </ReviewContext.Provider>
    </div>
    {taskProject && (!taskTarget?.iterationId || taskIteration) && <Suspense fallback={null}>{taskTarget?.parent
      ? <ContinueTaskDialog collaborationSource={taskTarget.intent?.source} dataDirectory={preferences.dataDirectory} parent={taskTarget.parent} reviewItem={taskTarget.reviewItem} handoffOnly={taskTarget.handoffOnly} initialGoal={taskTarget.intent?.goal} initialStep={taskTarget.intent?.step} catalog={catalog} close={() => setTaskTarget(null)} onStart={taskReady} />
      : taskTarget?.firstReadOnly ? <FirstReadOnlyTask project={taskProject} iteration={taskIteration} directory={taskTarget.workspaceDirectory}
        engines={catalog.engines} instructions={effectiveInstructions([...catalog.instructions, ...(catalog.skills ?? [])], taskProject.id)} close={() => setTaskTarget(null)} onStart={taskReady} />
      : <TaskDialog collaborationSource={taskTarget?.source} project={taskProject} iteration={taskIteration} workspaceDirectory={taskTarget?.workspaceDirectory} chooseProjectScope={taskTarget?.chooseProjectScope} run={taskTarget?.edit} catalog={catalog}
        preferences={preferences} refresh={refresh} close={() => setTaskTarget(null)} onStart={taskReady} />}</Suspense>}
  </div>
}
