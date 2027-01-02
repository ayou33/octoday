import { Select } from '../components/Select.tsx'
import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { experienceStatusLabels, knowledgeLabels } from '../i18n/labels.ts'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check as SelectedIcon, Ban, EyeOff, FilePlus2, Pencil, Trash2 } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import { usesCloudInference } from '../../shared/contracts.ts'
import { displayTaskType } from '../components/ui.tsx'
import { ProjectIcon } from '../projects/ProjectIcon.tsx'
import { MemoryDialog } from './MemoryDialog.tsx'
import { ExperienceUsage } from './ExperienceUsage.tsx'
import { compareMemories, FactDialog, KnowledgeReview } from './KnowledgeReview.tsx'
import { experienceTextLimit } from '../../shared/project-experiences.ts'
import type { ExperienceScanResult, ExperienceScanState, ExperienceSettings, ExperienceStatus, ProjectExperience, LibraryExperience } from '../../shared/project-experiences.ts'
import { read, request } from '../api.ts'
import { ExperienceTaskType } from '../components/ExperienceTaskType.tsx'
import { Check, ConfirmDialog, Dialog, DisclosureSummary, EditForm, ErrorLine, ExecutorOptions, Field, SectionHeading, dateTime, hasExecutor, message } from '../components/ui.tsx'
import { pollVisible } from '../poll-visible.ts'
import { deliveryPath } from '../../shared/task-review.ts'
import { pageHash, resourceHash } from '../routes.ts'

const maintenanceLabels = {
  all: 'experiences.maintenanceAll', conflicts: 'experiences.maintenanceConflicts',
  feedback: 'experiences.maintenanceFeedback', dormant: 'experiences.maintenanceDormant',
  replaced: 'experiences.maintenanceReplaced', source: 'experiences.maintenanceSource', unsent: 'experiences.maintenanceUnsent',
} as const
type Maintenance = keyof typeof maintenanceLabels

const settingsPath = '/experiences/settings'
type SettingsResponse = { settings: ExperienceSettings; scan: ExperienceScanState }
const verificationLabels = { get test() { return tr('experiences.testsPassed') }, get acceptance() { return tr('experiences.stageAccepted') }, get reported() { return tr('experiences.agentReported') } }
const knowledgeTones = { practice: 'info', fact: 'ok', preference: 'violet', decision: 'warn' } as const

export function ExperiencesView({ catalog, taskRunning, refresh, initialProject, initialFilter, focusItem }: {
  initialProject?: string; initialFilter?: ExperienceStatus; focusItem?: string; catalog: Catalog; taskRunning: boolean; refresh: () => Promise<unknown>
}) {
  const [items, setItems] = useState<LibraryExperience[]>()
  const [state, setState] = useState<SettingsResponse>()
  const [error, setError] = useState('')
  const [config, setConfig] = useState<ExperienceSettings>()
  const [fact, setFact] = useState<ProjectExperience>()
  const [editing, setEditing] = useState<ProjectExperience>()
  const [deleteTarget, setDeleteTarget] = useState<ProjectExperience>()
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [scanNotice, setScanNotice] = useState('')
  const [filter, setFilter] = useState<ExperienceStatus>(initialFilter ?? 'active')
  const [scope, setScope] = useState(initialProject || 'all')
  const [creating, setCreating] = useState(false)
  const [kind, setKind] = useState('')
  const [maintenance, setMaintenance] = useState<Maintenance>('all')
  const focused = useRef<string | undefined>(undefined)
  const target = items?.find(item => item.id === focusItem)
  useEffect(() => {
    if (!focusItem || !target || focused.current === focusItem) return
    if (target.status !== filter) { setFilter(target.status); return }
    if (scope !== 'all' && scope !== target.projectId) { setScope(target.projectId); return }
    if (kind || maintenance !== 'all') { setKind(''); setMaintenance('all'); return }
    focused.current = focusItem
    document.querySelector(`[data-experience-id="${focusItem}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [focusItem, target, filter, scope, kind, maintenance])
  useEffect(() => pollVisible(async signal => {
    try {
      const [settings, experiences] = await Promise.all([read<SettingsResponse>(settingsPath, signal), read<LibraryExperience[]>('/experiences', signal)])
      if (!signal.aborted) { setState(settings); setItems(experiences); setError('') }
    } catch (error) { if (!signal.aborted) setError(message(error)) }
  }, 0, 5000, ['experiences', 'catalog', 'runs']), [])

  async function reload() {
    const [updated] = await Promise.all([read<LibraryExperience[]>('/experiences'), refresh()])
    setItems(updated)
  }

  async function update(item: ProjectExperience, status: ExperienceStatus) {
    setBusy(true)
    try {
      await request(`/experiences/${item.id}`, 'PUT', { ...item, global: !item.projectId, projectId: item.projectId || undefined,
        module: item.module?.trim() || undefined, stageName: item.stageName?.trim() || undefined,
        trigger: item.trigger?.trim() || undefined, exclude: item.exclude?.trim() || undefined,
        taskType: item.taskType?.trim() || undefined, status })
      setItems(await read<LibraryExperience[]>('/experiences'))
      setEditing(undefined)
      setFilter(status)
      setKind('')
      setMaintenance('all')
      if (scope !== 'all') setScope(item.projectId)
    } finally { setBusy(false) }
  }

  async function remove(item: ProjectExperience) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await request(`/experiences/${item.id}`, 'DELETE', { revision: item.revision })
      setItems(current => current?.filter(entry => entry.id !== item.id))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function closeEditor() {
    if (busy) return
    setEditing(undefined)
  }

  async function scanNow() {
    setScanning(true)
    setScanError('')
    setScanNotice('')
    try {
      const result = await request<ExperienceScanResult>('/experiences/scan', 'POST')
      setScanNotice(result.runs ? tr('experiences.scanResult', { tasks: result.runs, added: result.created, note: result.more ? tr('experiences.moreTasksRemainRunAgainTo') : '' }) : tr('experiences.noNewTasksInThisScope'))
      const [latest, experiences] = await Promise.all([read<SettingsResponse>(settingsPath), read<LibraryExperience[]>('/experiences')])
      setState(latest)
      setItems(experiences)
    } catch (error) { setScanError(message(error)) }
    finally { setScanning(false) }
  }

  const scoped = useMemo(() => items?.filter(item => scope === 'all' || item.projectId === scope) ?? [], [items, scope])
  const conflicts = useMemo(() => maintenance === 'conflicts'
    ? new Set(compareMemories(scoped).filter(pair => pair.relation === 'conflict').flatMap(pair => [pair.first.id, pair.second.id]))
    : undefined, [scoped, maintenance])
  const cutoff = Date.now() - 90 * 86400000
  const filtered = scoped.filter(item => {
    if (kind && (item.knowledge ?? 'practice') !== kind) return false
    switch (maintenance) {
      case 'conflicts': return conflicts?.has(item.id)
      case 'feedback': return item.feedback.inapplicable > 0
      case 'dormant': return item.usage?.lastSent && Date.parse(item.usage.lastSent) < cutoff
      case 'replaced': return item.mergedInto || item.previousDecisions?.length
      case 'source': return item.usage?.unavailableSource
      case 'unsent': return item.usage?.sent === 0
      default: return true
    }
  })
  const visible = filtered.filter(item => item.status === filter)
  const editInvalid = busy || !editing?.text.trim() || (!editing.projectId && !!editing.knowledge && editing.knowledge !== 'practice') || editing.taskType?.trim() === ''
  const configured = !!state && canScan(catalog, state.settings)
  const scanDisabled = !configured || taskRunning || scanning || !!state?.scan.running
  return <>
    <SectionHeading title={tr('common.memory')} description={tr('experiences.pageDescription')} />
    <div className="stack">
      <section className="panel">
        <div className="panel-header"><div><h2>{tr('experiences.autoSummaries')}</h2><p>{state?.settings.enabled ? tr('experiences.on') : tr('experiences.off')}
          {state?.scan.lastScan && tr('experiences.lastScan', { date: dateTime(state.scan.lastScan) })}
          {state?.settings.enabled && state.scan.nextScan && tr('experiences.nextScan', { date: dateTime(state.scan.nextScan) })}
          {state?.scan.running && ' ' + tr('experiences.scanning')}</p></div>
          <div className="action-row">
            <button className={`button${configured ? ' plain' : ''}`} disabled={!state} onClick={() => {
              if (state) setConfig({ ...state.settings, projects: state.settings.projects.filter(entry => catalog.projects.some(project => project.id === entry.projectId && !project.archivedAt))
                .map(entry => entry.iterationId && !catalog.iterations.some(iteration => iteration.id === entry.iterationId)
                  ? { ...entry, iterationId: undefined, allowApi: false } : entry) })
            }}>{tr('experiences.configureSummaries')}</button>
            <button type="button" className="button" disabled={scanDisabled} onClick={() => void scanNow()}>
              {scanning ? tr('experiences.running') : tr('experiences.run')}
            </button>
          </div>
        </div>
        {(scanNotice || scanError) && <div className="scope-body">
          {scanNotice && <p className="caption" role="status">{scanNotice}</p>}
          <ErrorLine text={scanError} />
        </div>}
        {state?.settings.enabled && state.scan.error && <div className="scope-body"><ErrorLine text={state.scan.error} /></div>}
      </section>
      <section className="panel">
        <div className="panel-header"><h2>{tr('experiences.memoryLibrary')}</h2>
          <div className="action-row experience-library-tools">
          <Select aria-label={tr('experiences.maintenanceFilter')} value={maintenance}
            onChange={event => setMaintenance(event.target.value as Maintenance)}>
            {(Object.keys(maintenanceLabels) as Maintenance[]).map(value =>
              <option key={value} value={value}>{tr(maintenanceLabels[value])}</option>)}
          </Select>
          <Select aria-label={tr('experiences.filterMemoryTypes')} value={kind} onChange={event => setKind(event.target.value)}>
            <option value="">{tr('experiences.allTypes')}</option>
            {Object.entries(knowledgeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </Select>
          <Select aria-label={tr('experiences.filterScope')} value={scope} onChange={event => setScope(event.target.value)}>
            <option value="all">{tr('tasks.allFields')}</option><option value="">{tr('experiences.acrossProjects')}</option>
            {catalog.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
          <button className="button primary" onClick={() => setCreating(true)}>{tr('experiences.addMemory')}</button>
          </div>
        </div>
        <div className="scope-body">
          <div className="action-row" aria-label={tr('experiences.filterByStatus')}>{Object.entries(experienceStatusLabels).map(([status, label]) =>
            <button className={`button compact${filter === status ? ' primary' : ''}`} key={status} type="button" aria-pressed={filter === status}
              onClick={() => setFilter(status as ExperienceStatus)}>{label}{items && ` · ${filtered.filter(item => item.status === status).length}`}</button>)}</div>
          <KnowledgeReview scope={scope} items={scoped} catalog={catalog} edit={setEditing} reload={reload} />
          <ErrorLine text={error} />
          {focusItem && items && !target && <p className="caption" role="status">{tr('experiences.usageRemoved')}</p>}
          {!visible.length && !error && <p className="caption">{items ? tr('experiences.emptyScope', { scope: experienceStatusLabels[filter] }) : tr('experiences.loadingMemories')}</p>}
          {visible.map(item => <article className={`experience-card quiet-actions${item.id === focusItem ? ' is-focused' : ''}`} data-experience-id={item.id} key={item.id}>
            <header className="experience-card-head">
              <div className="experience-card-tags">
                <span className="chip">{item.projectId ? catalog.projects.find(project => project.id === item.projectId)?.name ?? tr('projects.project') : tr('experiences.acrossProjects')}</span>
                {item.iterationId && <span className="chip">{catalog.iterations.find(iteration => iteration.id === item.iterationId)?.name ?? tr('projects.iteration')}</span>}
                <span className="chip">{item.taskType ? displayTaskType(item.taskType) : tr('components.allTaskTypes')}</span>
                <span className={`chip experience-kind ${knowledgeTones[item.knowledge ?? 'practice']}`}>{knowledgeLabels[item.knowledge ?? 'practice']}</span>
              </div>
              <div className="experience-card-tools">
                <span className="experience-card-feedback" data-empty={!item.feedback.helpful && !item.feedback.inapplicable || undefined}>{item.feedback.helpful} {tr('experiences.helpful')} {item.feedback.inapplicable} {tr('experiences.notApplicable')}</span>
                <div className="experience-card-actions">
                  {item.knowledge === 'fact' && item.status === 'pending' &&
                    <button type="button" className="icon-button" disabled={busy} aria-label={tr('experiences.convertToPendingResource')}
                      title={tr('experiences.convertToPendingResource')} onClick={() => setFact(item)}><FilePlus2 size={15} /></button>}
                  {!item.mergedInto && !item.factResourceId && <button type="button" className="icon-button" disabled={busy}
                    aria-label={item.status === 'pending' ? tr('experiences.review') : tr('experiences.editMemory')}
                    title={item.status === 'pending' ? tr('experiences.review') : tr('experiences.editMemory')} onClick={() => setEditing(item)}><Pencil size={15} /></button>}
                  {item.status === 'active' && <button type="button" className="icon-button warn-icon" disabled={busy}
                    aria-label={tr('experiences.disableMemory')} title={tr('experiences.disableMemory')}
                    onClick={() => void update(item, 'disabled').catch(error => setError(message(error)))}><Ban size={15} /></button>}
                  {item.status === 'pending' && <button type="button" className="icon-button" disabled={busy}
                    aria-label={tr('experiences.ignoreMemory')} title={tr('experiences.ignoreMemory')}
                    onClick={() => void update(item, 'dismissed').catch(error => setError(message(error)))}><EyeOff size={15} /></button>}
                  {item.status !== 'active' && <button type="button" className="icon-button danger-icon" disabled={busy}
                    aria-label={tr('experiences.deleteMemory')} title={tr('experiences.deleteMemory')}
                    onClick={() => setDeleteTarget(item)}><Trash2 size={15} /></button>}
                </div>
              </div>
            </header>
            <div className="experience-text experience-card-text">{item.text}</div>
            {(item.module || item.stageName || item.trigger || item.exclude) && <div className="experience-card-conditions">
              {item.module && <span><strong>{tr('experiences.module')}</strong>{item.module}</span>}
              {item.stageName && <span><strong>{tr('config.stage')}</strong>{item.stageName}</span>}
              {item.trigger && <span><strong>{tr('experiences.triggers')}</strong>{item.trigger}</span>}
              {item.exclude && <span><strong>{tr('experiences.exclusions')}</strong>{item.exclude}</span>}
            </div>}
            {item.guideNote && <p className="experience-card-note">{item.guideNote}</p>}
            <ExperienceUsage item={item} />
            {!!item.previousDecisions?.length && <details className="resource-detail experience-card-disclosure">
              <DisclosureSummary>{tr('experiences.supersededDecisions')} {item.previousDecisions.length} {tr('experiences.entries')}</DisclosureSummary>
              <div className="experience-card-history">
                {item.previousDecisions.map((entry, index) => <p className="experience-text" key={index}><span>{dateTime(entry.replacedAt)}</span> {entry.text}</p>)}
              </div>
            </details>}
            {!!item.sources.length && <details className="resource-detail experience-card-disclosure">
              <DisclosureSummary>{tr('experiences.source')} {item.sources.length} {tr('experiences.entries')}</DisclosureSummary>
              <div className="experience-card-sources">
                {item.sources.map(source => {
                  const turnId = source.turnId ?? (source.turn ? `${source.runId}-${source.turn}` : undefined)
                  return <div className="experience-source" key={`${source.runId}:${source.seq ?? turnId ?? 'goal'}`}>
                    <div className="experience-source-head">
                      <a href={source.reviewItemId ? deliveryPath(source.runId, source.reviewItemId) : `${pageHash('runs', source.runId)}${turnId ? `?turn=${encodeURIComponent(turnId)}` : '?records'}`}>{source.title}{source.field && (source.field === 'input' ? ' ' + tr('experiences.goal') : ' ' + tr('experiences.result'))}</a>
                      {source.verification && <span className="caption">{verificationLabels[source.verification]}</span>}
                    </div>
                    <blockquote className="experience-text">{source.text}</blockquote>
                  </div>
                })}
              </div>
            </details>}
            {(item.factResourceId || item.mergedInto) && <footer className="experience-card-footer">
              {item.factResourceId && <ConvertedResourceStatus item={item} catalog={catalog} />}
              {item.mergedInto && <span className="caption">{tr('experiences.mergedIntoAnotherMemory')}</span>}
            </footer>}
          </article>)}
        </div>
      </section>
    </div>
    {config && <LearningSettings catalog={catalog} value={config} change={setConfig} close={() => setConfig(undefined)} save={async () => {
      const settings = await request<ExperienceSettings>(settingsPath, 'PUT', config)
      setState({ settings, scan: { running: false } })
      setConfig(undefined)
    }} />}
    {fact && <FactDialog item={fact} catalog={catalog} close={() => setFact(undefined)} reload={reload} />}
    {deleteTarget && <ConfirmDialog title={tr('experiences.deleteMemory')} description={tr('experiences.deleteThisMemoryPermanently')}
      confirmLabel={tr('common.deleteAction')} busy={busy}
      onClose={() => { if (!busy) setDeleteTarget(undefined) }}
      onConfirm={() => { const target = deleteTarget; setDeleteTarget(undefined); void remove(target) }} />}
    {creating && <MemoryDialog projects={catalog.projects} initialProject={catalog.projects.find(p => p.id === scope && !p.archivedAt)?.id}
      close={() => setCreating(false)} saved={result => {
        setCreating(false); setScope(result.entry.projectId); setKind(''); setMaintenance('all'); setFilter(result.entry.status)
        void reload().catch(error => setError(message(error)))
      }} />}
    {editing && <Dialog title={tr('experiences.editMemory')} onClose={closeEditor}>
      <EditForm onClose={closeEditor} submitDisabled={editInvalid} saveDisabled={editInvalid}
        submitLabel={editing.knowledge === 'fact' ? tr('experiences.saveForReview') : editing.status === 'active' ? tr('experiences.saveMemory') : tr('experiences.confirmAndEnable')}
        onSubmit={() => update(editing, editing.knowledge === 'fact' ? 'pending' : 'active')}
        onSave={editing.status === 'active' || editing.knowledge === 'fact' ? undefined : () => update(editing, editing.status)}>
        <Field label={tr('experiences.memoryType')} detail={editing.knowledge === 'fact' ? tr('experiences.pendingFactHint') : tr('experiences.preferencesAndDecisionsApplyToA')}>
          <Select value={editing.knowledge ?? 'practice'} onChange={e => setEditing({ ...editing, knowledge: e.target.value as ProjectExperience['knowledge'] })}>
            {Object.entries(knowledgeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </Select>
        </Field>
        <Field label={tr('experiences.memoryText')}><textarea required rows={5} maxLength={experienceTextLimit} value={editing.text}
          onChange={event => setEditing({ ...editing, text: event.target.value })} /></Field>
        <Field label={tr('experiences.projects')} detail={tr('experiences.sharedMemoryHint')}>
          <Select value={editing.projectId} onChange={event => setEditing({ ...editing, projectId: event.target.value, iterationId: undefined })}>
            <option value="" disabled={!!editing.knowledge && editing.knowledge !== 'practice'}>{tr('experiences.acrossProjects')}</option>{catalog.projects.filter(item => !item.archivedAt || item.id === editing.projectId)
              .map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
        </Field>
        {editing.projectId && <Field label={tr('experiences.iteration')}><Select value={editing.iterationId ?? ''}
          onChange={event => setEditing({ ...editing, iterationId: event.target.value || undefined })}>
          <option value="">{tr('experiences.entireProject')}</option>
          {catalog.iterations.filter(item => item.projectId === editing.projectId && (!item.archivedAt || item.id === editing.iterationId))
            .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select></Field>}
        <details className="optional-fields"><DisclosureSummary>{tr('experiences.conditionsOptional')}</DisclosureSummary>
          <div className="optional-body">
            <Field label={tr('experiences.moduleField')} detail={tr('experiences.matchesTheModuleInTheGoal')}><input maxLength={150}
              value={editing.module ?? ''} onChange={event => setEditing({ ...editing, module: event.target.value })} /></Field>
            <Field label={tr('config.stageName')} detail={tr('experiences.exactStageNameLeaveBlankFor')}><input maxLength={150}
              value={editing.stageName ?? ''} onChange={event => setEditing({ ...editing, stageName: event.target.value })} /></Field>
            <Field label={tr('experiences.triggerField')} detail={tr('experiences.matchAnyTermSeparateWithCommas')}><input maxLength={150}
              value={editing.trigger ?? ''} onChange={event => setEditing({ ...editing, trigger: event.target.value })} /></Field>
            <Field label={tr('experiences.exclusionField')} detail={tr('experiences.exclusionHint')}><input maxLength={150}
              value={editing.exclude ?? ''} onChange={event => setEditing({ ...editing, exclude: event.target.value })} /></Field>
          </div>
        </details>
        <ExperienceTaskType value={editing.taskType} change={taskType => setEditing({ ...editing, taskType })} />
        {editing.guideNote && <p className="caption">{editing.guideNote}</p>}
      </EditForm>
    </Dialog>}
  </>
}

function LearningSettings({ catalog, value, change, close, save }: {
  catalog: Catalog; value: ExperienceSettings; change: (value: ExperienceSettings) => void; close: () => void; save: () => Promise<void>
}) {
  return <Dialog wide title={tr('experiences.configureSummaries')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('experiences.saveSettings')} onSubmit={save} submitDisabled={value.enabled && !canScan(catalog, value)}>
      <Check checked={value.enabled} onChange={enabled => change({ ...value, enabled })} detail={tr('experiences.scanDisabledHint')}>{tr('experiences.summarizeAutomatically')}</Check>
      <ScanOptionsFields catalog={catalog} value={value} change={change} />
    </EditForm>
  </Dialog>
}

function canScan(catalog: Catalog, value: ExperienceSettings) {
  const external = usesCloudInference(catalog.engines.find(engine => engine.id === value.executorId))
  const engine = catalog.engineAvailability?.find(item => item.id === value.executorId)
  const projects = value.projects.filter(scope => catalog.projects.some(project => project.id === scope.projectId && !project.archivedAt)
    && (!scope.iterationId || catalog.iterations.some(iteration => iteration.id === scope.iterationId && iteration.projectId === scope.projectId && !iteration.archivedAt)))
  return projects.length > 0 && hasExecutor(catalog, value.executorId, 'optimization')
    && (!engine || (!!engine.executable && engine.health?.auth !== 'required'))
    && (!external || projects.every(item => item.allowApi))
}

function ScanOptionsFields({ catalog, value, change }: {
  catalog: Catalog; value: ExperienceSettings; change: (value: ExperienceSettings) => void
}) {
  const executorLabel = useId()
  const projectsLabel = useId()
  const [checking, setChecking] = useState(false)
  const [outcome, setOutcome] = useState<'ready' | 'unknown' | 'failed'>()
  const [reason, setReason] = useState<{ kind: 'unknown' | 'failed'; text: string }>()
  const resetOutcome = useRef<number | undefined>(undefined)
  function clearOutcomeTimer() {
    if (resetOutcome.current !== undefined) { window.clearTimeout(resetOutcome.current); resetOutcome.current = undefined }
  }
  useEffect(() => clearOutcomeTimer, [])
  function resetCheck() {
    clearOutcomeTimer()
    setOutcome(undefined)
    setReason(undefined)
  }
  function finishCheck(result: 'ready' | 'unknown' | 'failed', text?: string) {
    setOutcome(result)
    if (result !== 'ready' && text) setReason({ kind: result, text })
    clearOutcomeTimer()
    resetOutcome.current = window.setTimeout(() => {
      setOutcome(undefined)
      resetOutcome.current = undefined
    }, 3000)
  }
  const external = !!value.executorId && usesCloudInference(catalog.engines.find(engine => engine.id === value.executorId))
  const projects = catalog.projects.filter(project => !project.archivedAt)
  const selectedId = new Set(value.projects.map(item => item.projectId))
  function editScope(projectId: string, patch: Partial<ExperienceSettings['projects'][number]>) {
    const entry = value.projects.find(item => item.projectId === projectId)
    change({ ...value, projects: entry
      ? value.projects.map(item => item.projectId === projectId ? { ...item, ...patch } : item)
      : [...value.projects, { projectId, allowApi: false, ...patch }] })
  }
  async function checkExecutor() {
    setChecking(true)
    resetCheck()
    try {
      const result = await request<{ status: 'ready' | 'unknown'; message: string }>('/experiences/check-executor', 'POST', { executorId: value.executorId })
      finishCheck(result.status, result.status === 'unknown' ? serverMessage(result.message ?? '') : undefined)
    } catch (error) {
      finishCheck('failed', message(error))
    }
    finally { setChecking(false) }
  }
  const passed = !checking && outcome === 'ready'
  const checkLabel = checking ? tr('experiences.testing')
    : passed ? tr('experiences.testPassed')
    : outcome === 'unknown' ? tr('experiences.testUnconfirmed')
    : outcome === 'failed' ? tr('experiences.testFailed')
    : tr('experiences.test')
  return <>
    <div className="field scan-executor-field">
      <span id={executorLabel}>{tr('preferences.defaultExecutor')}</span>
      <div className="directory-address">
        <Select value={value.executorId} aria-labelledby={executorLabel} aria-describedby={`${executorLabel}-hint`} disabled={checking}
          onChange={event => {
            resetCheck()
            change({ ...value, executorId: event.target.value, projects: value.projects.map(item => ({ ...item, allowApi: false })) })
          }}>
          <option value="">{tr('experiences.chooseAgentOrApi')}</option><ExecutorOptions catalog={catalog} purpose="optimization" />
        </Select>
        <button type="button" className="button scan-executor-check" aria-live="polite" data-state={passed ? 'passed' : undefined}
          title={passed ? tr('experiences.testPassed') : undefined}
          disabled={checking || !hasExecutor(catalog, value.executorId, 'optimization')}
          onClick={() => void checkExecutor()}>{passed
            ? <><SelectedIcon size={15} aria-hidden="true" /><span className="copy-feedback">{checkLabel}</span></>
            : checkLabel}</button>
      </div>
      <small id={`${executorLabel}-hint`}>{tr('experiences.localEnginesMayUseRemoteModel')}</small>
      {reason?.kind === 'unknown' && <small role="status">{reason.text}</small>}
      {reason?.kind === 'failed' && <ErrorLine text={reason.text} />}
    </div>
    <div className="form-columns scan-schedule-fields">
      <Field label={tr('experiences.lookbackDays')}><input type="number" min={1} max={90} required value={value.lookbackDays || ''}
        onChange={event => change({ ...value, lookbackDays: Number(event.target.value) })} /></Field>
      <Field label={tr('experiences.intervalHours')}><input type="number" min={1} max={168} required value={value.intervalHours || ''}
        onChange={event => change({ ...value, intervalHours: Number(event.target.value) })} /></Field>
    </div>
      <div className="field scan-projects-field">
        <span id={projectsLabel}>{tr('experiences.projectsToScan')}</span>
        {external && <small id={`${projectsLabel}-hint`}>{tr('experiences.cloudConsentHint')}</small>}
        <div className="scan-project-options" role="group" aria-labelledby={projectsLabel} aria-describedby={external ? `${projectsLabel}-hint` : undefined}>
          {projects.map(project => {
            const selected = selectedId.has(project.id)
            const entry = value.projects.find(item => item.projectId === project.id)
            const rangeLabel = `${projectsLabel}-${project.id}`
            return <div className="scan-project-card" key={project.id} data-selected={selected || undefined}>
              <button type="button" className="scan-project-card-toggle" aria-pressed={selected}
                onClick={() => {
                  if (selected) {
                    const remaining = value.projects.filter(item => item.projectId !== project.id)
                    // 自动总结至少需要一个参与项目，取消最后一个项目时同时关闭，避免保存按钮被禁用
                    change({ ...value, projects: remaining, enabled: value.enabled && remaining.length > 0 })
                  } else {
                    change({ ...value, projects: [...value.projects, { projectId: project.id, allowApi: false }] })
                  }
                }}>
                <ProjectIcon project={project} size={17} />
                <span className="scan-project-card-label">{project.name}</span>
                {selected && <SelectedIcon size={14} aria-hidden="true" />}
              </button>
              <div className="scan-project-card-settings">
                <div className="scan-project-range">
                  <span id={rangeLabel}>{tr('experiences.iterations')}</span>
                  <Select aria-labelledby={rangeLabel} value={entry?.iterationId ?? ''}
                    onChange={event => editScope(project.id, { iterationId: event.target.value || undefined })}>
                    <option value="">{tr('experiences.entireProject')}</option>{catalog.iterations.filter(item => item.projectId === project.id && (!item.archivedAt || item.id === entry?.iterationId))
                      .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </Select>
                </div>
                {external && <Check checked={entry?.allowApi ?? false} onChange={allowApi => editScope(project.id, { allowApi })}>
                  {tr('experiences.cloudConsent')}</Check>}
              </div>
            </div>
          })}
        </div>
      </div>
  </>
}

function ConvertedResourceStatus({ item, catalog }: { item: ProjectExperience; catalog: Catalog }) {
  const resource = catalog.resources.find(entry => entry.id === item.factResourceId)
  if (!resource) return <span className="caption experience-converted-status">{tr('experiences.convertedSourceUnavailable')}</span>
  const label = resource.factStatus === 'confirmed' ? tr('experiences.convertedConfirmedResource')
    : resource.factStatus === 'pending' ? tr('experiences.convertedPendingResource')
    : resource.factStatus === 'conflict' ? tr('experiences.convertedConflictResource')
    : resource.factStatus === 'superseded' ? tr('experiences.convertedSupersededResource')
    : resource.factStatus === 'invalid' ? tr('experiences.convertedInvalidResource')
    : tr('experiences.convertedOrdinaryResource')
  if (['confirmed', 'pending', 'conflict'].includes(resource.factStatus ?? '')) {
    return <a href={resourceHash(item.projectId, resource.iterationId, resource.id)}>{label}</a>
  }
  return <span className="caption experience-converted-status">{label}</span>
}
