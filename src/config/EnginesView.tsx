import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { Bot, Cable, CircleCheck, CircleDashed, CircleHelp, CircleX, Code2, Github, LoaderCircle, LogIn, MousePointer2, Orbit, Plug, Plus, Sparkles, Terminal, TriangleAlert, Unplug } from 'lucide-react'
import { engineManagement, engineGuides, engineHealthStatus, engineProviders } from '../../shared/engines.ts'
import type { ApprovalMode, Provider } from '../../shared/engines.ts'
import type { Engine, EngineAvailability, EngineHealth } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { ApprovalOptions, DisclosureSummary, Empty, ExternalLink, Field, SectionHeading, engineChoices, message } from '../components/ui.tsx'
import { EngineCommand } from '../components/EngineCommand.tsx'
import { claudeTrustLabel, configLabel } from './engine-mcp-overview.ts'
import { EngineMcpDialog } from './EngineMcpDialog.tsx'
import { ModelFields } from './ModelFields.tsx'
import { effortLabel } from '../i18n/effort.ts'
import { ModelApisPanel } from './ModelApisPanel.tsx'
import { Editor, ItemActions, blankEngine, modes, remove } from '../components/config.tsx'
import type { Props } from '../components/config.tsx'

type EngineCheck = EngineHealth | { error: string } | 'loading'

const providerIcons: Record<Provider, typeof Terminal> = {
  cursor: MousePointer2, codex: Bot, claude: Sparkles, copilot: Github, opencode: Code2, antigravity: Orbit,
}

const engineStatuses = {
  idle: { get label() { return tr('config.notChecked') }, icon: CircleDashed }, loading: { get label() { return tr('config.checking') }, icon: LoaderCircle },
  missing: { get label() { return tr('config.cliMissing') }, icon: CircleX }, disconnected: { get label() { return tr('config.connectionFailed') }, icon: Unplug },
  login: { get label() { return tr('config.signInRequired') }, icon: LogIn }, unknown: { get label() { return tr('config.authenticationUnconfirmed') }, icon: CircleHelp },
  ready: { get label() { return tr('config.ready') }, icon: CircleCheck }, error: { get label() { return tr('config.checkFailed') }, icon: TriangleAlert },
}

function engineStatus(check: EngineCheck | undefined): keyof typeof engineStatuses {
  if (!check) return 'idle'
  if (check === 'loading') return 'loading'
  if ('error' in check) return 'error'
  return engineHealthStatus(check)
}

function EngineRow({ engine, local, projectId, refresh, onEdit, onDelete }: {
  engine: Engine; local?: EngineAvailability; projectId: string; refresh: () => Promise<void>; onEdit: () => void; onDelete: () => Promise<void>
}) {
  const [latest, setLatest] = useState<EngineCheck>()
  const [expanded, setExpanded] = useState(false)

  async function inspect() {
    setLatest('loading')
    try {
      const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
      const result = await request<EngineHealth>(`/engines/${engine.id}/health${query}`)
      setLatest(result)
      if (!result.installed || result.auth === 'required') setExpanded(true)
      if (!projectId) void refresh().catch(() => {})
    } catch (error) {
      setLatest({ error: message(error) })
      setExpanded(true)
    }
  }

  const check = latest ?? (projectId ? undefined : local?.health)
  const status = !check && local?.executable === null ? 'missing' : engineStatus(check)
  const { icon: Icon, label } = engineStatuses[status]
  const health = check && check !== 'loading' && 'installed' in check ? check : undefined
  const guide = engineGuides[engine.provider]
  const executable = health?.executable ?? local?.executable
  const authExecutable = guide.authExecutable ? health?.authExecutable : executable
  const codexHome = health?.codexHome ?? local?.codexHome
  const diagnostics = health && [
    { name: 'CLI', label: health.installed ? tr('config.found') : tr('tasks.notFound'), tone: health.installed ? 'ready' : 'missing' },
    { name: tr('config.protocol'), label: health.connected ? tr('config.connected') : health.installed ? tr('config.connectionFailed') : tr('config.pendingCheck'), tone: health.connected ? 'ready' : health.installed ? 'disconnected' : 'idle' },
    { name: tr('config.authentication'), label: health.auth === 'ready' ? tr('config.authenticated') : health.auth === 'required' ? tr('tasks.requiresSignIn') : health.connected ? tr('labels.pending') : tr('config.pendingCheck'),
      tone: health.auth === 'ready' ? 'ready' : health.auth === 'required' ? 'login' : health.connected ? 'unknown' : 'idle' },
    ...(health.directoryTrust ? [{ name: tr('config.mcpTrust'),
      label: tr(health.directoryTrust.state === 'trusted' ? 'config.mcpTrusted' : health.directoryTrust.state === 'required' ? 'config.mcpNeedsTrust' : 'config.mcpUnknown'),
      tone: health.directoryTrust.state === 'trusted' ? 'ready' : 'unknown' }] : []),
    ...(health.projectId ? [{ name: tr('config.projectSession'), label: health.sessionReady ? tr(health.directoryTrust?.projectConfig ? 'config.connected' : 'config.settingsApplied') : health.sessionReady === false ? tr('config.checkFailed') : tr('config.pendingCheck'),
      tone: health.sessionReady ? 'ready' : health.sessionReady === false ? 'error' : 'idle' }] : []),
  ]
  const note = check && check !== 'loading' && 'error' in check ? check.error : health?.message && serverMessage(health.message)
  const ProviderIcon = providerIcons[engine.provider] ?? Terminal
  const executableLine = [health?.version, executable].filter(Boolean).join(' · ')
  return <article className="settings-row" aria-label={engine.name}>
    <div className="list-row engine-row quiet-actions"><div className="list-icon"><ProviderIcon size={17} aria-hidden="true" /></div><div className="list-description">
      <strong><span>{engine.name}</span>{engine.name !== guide.name && <span className="chip">{guide.name}</span>}
        <span className={`status engine-badge engine-tone-${status}`} role="status"><Icon size={14} aria-hidden="true" />{label}</span></strong>
      <div className="ellipsis muted">{guide.model === 'cursor' && engine.model.toLowerCase() === 'auto' ? 'Auto' : engine.model || tr('config.cliDefaultModel')}{engine.effort && ' · ' + effortLabel(engine.effort)} · {modes[engine.mode]} · {executable ? tr('config.localCliFound') : engine.executable || tr('config.detectCli')}</div></div>
      <div className="action-row engine-actions">
        <button className="button compact" disabled={status === 'loading'} onClick={() => { void inspect() }}>{status === 'loading' ? tr('config.checkingProgress') : tr('config.checkConnection')}</button>
        <ItemActions name={engine.name} onEdit={onEdit} onDelete={onDelete} />
      </div>
    </div>
    <div className="health-details">
      {diagnostics && <dl className="engine-diagnostics">{diagnostics.map(item => <div key={item.name} className={`engine-tone-${item.tone}`}>
        <dt>{item.name}</dt><dd>{item.label}</dd>
      </div>)}</dl>}
      {note && <p className={`engine-note engine-tone-${status}`}>{note}</p>}
      {health?.directoryTrust && engine.provider === 'claude' && <p className="caption">{claudeTrustLabel(health.directoryTrust)}</p>}
      {health?.directoryTrust?.projectConfig && <p className="caption">{configLabel(health.directoryTrust)} · {tr('config.codexTrustHelp')}</p>}
      {health?.workingDirectory && <p className="mono path engine-path" title={health.workingDirectory}>{health.workingDirectory}</p>}
      {executable && <p className="mono path engine-path" title={executableLine}>{executableLine}</p>}
      <details className="engine-guide" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
        <DisclosureSummary>{tr('config.connectionHelp')}</DisclosureSummary>
        <div className="engine-guide-body">
          <p>{guide.setup}</p>
          {guide.install && <EngineCommand label={tr('config.installAdapter')} command={guide.install} />}
          <p>{tr('config.ifSignedInCheckTheCli')}</p>
          {guide.status && <EngineCommand key={`${authExecutable}-${codexHome}-status`} label={tr('config.viewStatus')} command={guide.status} executable={authExecutable} codexHome={codexHome} />}
          <EngineCommand key={`${authExecutable}-${codexHome}-login`} label={tr('tasks.signInFromATerminal')} command={guide.login} executable={authExecutable} codexHome={codexHome} />
          <ExternalLink href={guide.docs}>{tr('config.setupGuide')}</ExternalLink>
        </div>
      </details>
    </div>
  </article>
}

export function EnginesView({ catalog, refresh }: Props) {
  const [engineEdit, setEngineEdit] = useState<Engine | null>(null)
  const [manageMcp, setManageMcp] = useState(false)
  const [selectedProject, setSelectedProject] = useState('')
  const projectId = catalog.projects.some(project => project.id === selectedProject) ? selectedProject : ''
  const editingGuide = engineEdit && engineGuides[engineEdit.provider]
  const choices = engineChoices(catalog.engines, catalog.engineAvailability)
  const mcpEngines = choices.filter(({ engine, local }) => engineManagement(engine.provider).list === 'automatic' && local?.executable !== null).map(({ engine }) => engine)
  const missing = choices.filter(({ local }) => local?.executable === null)
  const engineRow = ({ engine, local }: (typeof choices)[number]) => <EngineRow engine={engine} local={local} projectId={projectId} refresh={refresh}
    key={JSON.stringify([engine, local?.executable, projectId, catalog.projects.find(p => p.id === projectId)?.directory])} onEdit={() => setEngineEdit(engine)} onDelete={() => remove('engines', engine.id, refresh)} />
  return <>
    <SectionHeading title={tr('common.enginesApis')} description={tr('config.enginesDescription')} />
    <div className="stack">
      <section className="panel"><div className="panel-header engine-panel-header"><div className="icon-heading"><div className="section-icon"><Cable size={20} /></div><div><h2>{tr('common.localAgents')}</h2><p>{tr('config.engineOrderHint')}</p></div></div>
        <div className="action-row engine-panel-actions">
          {mcpEngines.length > 0 && <button type="button" className="button" onClick={() => setManageMcp(true)}><Plug size={15} aria-hidden="true" />{tr('config.cursorMcp')}</button>}
          <button className="button" onClick={() => setEngineEdit(blankEngine)}><Plus size={15} aria-hidden="true" />{tr('config.addConfiguration')}</button>
        </div></div>
        {!!catalog.projects.length && <div className="preference-fields engine-directory-filter"><Field label={tr('config.testDirectory')} detail={tr('config.chooseAProjectToVerifySession')}>
          <select value={projectId} onChange={event => setSelectedProject(event.target.value)}>
            <option value="">{tr('config.workspaceDirectory')}</option>{catalog.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </Field></div>}
        {choices.filter(({ local }) => local?.executable !== null).map(engineRow)}
        {missing.length > 0 && <details className="missing-engines">
          <DisclosureSummary>{tr('config.enginesWithMissingClis')} <span className="chip">{missing.length}</span></DisclosureSummary>
          {missing.map(engineRow)}
        </details>}
        {!catalog.engines.length && <Empty icon={Cable} title={tr('config.noAgentsConfigured')} />}
      </section>
      <ModelApisPanel profiles={catalog.modelApis ?? []} refresh={refresh} />
    </div>
    {manageMcp && mcpEngines.length > 0 && <EngineMcpDialog engine={mcpEngines[0]} engines={mcpEngines} projects={catalog.projects} initialProject={projectId} close={() => setManageMcp(false)} />}
    {engineEdit && editingGuide && <Editor kind="engines" value={engineEdit} close={() => setEngineEdit(null)} refresh={refresh} title={engineEdit.id ? tr('config.editAgent') : tr('config.addAgent')}>
      <Field label={tr('config.configurationName')}><input required value={engineEdit.name} onChange={event => setEngineEdit({ ...engineEdit, name: event.target.value })} /></Field>
      <div className="form-columns"><Field label={tr('config.engine')}><select value={engineEdit.provider} onChange={event => setEngineEdit({ ...engineEdit, provider: event.target.value as Engine['provider'], executable: '', model: '', effort: undefined, inferenceLocation: undefined })}>
        {engineProviders.map(provider => <option key={provider} value={provider}>{engineGuides[provider].name}</option>)}
      </select></Field><Field label={tr('config.defaultMode')}><select value={engineEdit.mode} onChange={event => setEngineEdit({ ...engineEdit, mode: event.target.value as Engine['mode'] })}>
        {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></Field></div>
      <Field label={tr('config.defaultApprovalMode')} detail={tr('config.appliesToToolRequestsSentBy')}>
        <select value={engineEdit.approvalMode ?? 'manual'} onChange={event => setEngineEdit({ ...engineEdit, approvalMode: event.target.value as ApprovalMode })}><ApprovalOptions /></select>
      </Field>
      <Field label={tr('config.cliPathOrCommand')} detail={tr('config.autoDetect', { hint: editingGuide.setup })}><input className="mono" placeholder={editingGuide.commands[0]} value={engineEdit.executable} onChange={event => setEngineEdit({ ...engineEdit, executable: event.target.value, effort: undefined })} /></Field>
      <ExternalLink href={editingGuide.docs}>{tr('config.setupGuide')}</ExternalLink>
      <ModelFields key={JSON.stringify([engineEdit.provider, engineEdit.executable, engineEdit.mode])}
        source={{ kind: 'local', engine: engineEdit, projectId }} model={engineEdit.model} effort={engineEdit.effort}
        change={(model, effort) => setEngineEdit({ ...engineEdit, model, effort })} />
      <Field label={tr('config.whereLessonsAreGenerated')} detail={tr('config.chooseLocalOnlyIfBothThe')}><select value={engineEdit.inferenceLocation ?? 'cloud'}
        onChange={event => setEngineEdit({ ...engineEdit, inferenceLocation: event.target.value === 'local' ? 'local' : 'cloud' })}>
        <option value="cloud">{tr('config.cloudOrUnknown')}</option>
        <option value="local">{tr('config.localInference')}</option>
      </select></Field>
    </Editor>}
  </>
}
