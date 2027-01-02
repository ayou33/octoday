import { Select } from '../components/Select.tsx'
import { instructionDisplayDescription } from '../i18n/labels.ts'
import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { ArrowUpRight, BookOpen, ChevronRight, FolderOpen, Monitor, Plus, RefreshCw, SquareSlash, User } from 'lucide-react'
import type { Instruction, InstructionChoice, Project, Skill, SkillSourceStatus } from '../../shared/contracts.ts'
import type { SkillSourceState } from '../../shared/skills.ts'
import { instructionBodyMaxLength, instructionConflicts, instructionDescriptionMaxLength, instructionError, instructionInputPlaceholder, instructionNameMaxLength, instructionScope } from '../../shared/instructions.ts'
import { isSkill, skillDescriptionMaxLength, skillProjectScoped, skillPromptDescription } from '../../shared/skills.ts'
import { request, saveConfig } from '../api.ts'
import { Check, ConfirmDialog, Dialog, EditForm, Empty, ErrorLine, Field, SectionHeading, dateTime, message } from '../components/ui.tsx'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { Editor, ItemActions, remove } from '../components/config.tsx'
import type { Props } from '../components/config.tsx'
import { WorkspaceMcpGuide } from './WorkspaceMcpGuide.tsx'
import { ProjectIcon } from '../projects/ProjectIcon.tsx'

const blankInstruction = (): Instruction => ({
  id: '', name: '', description: '', body: '', scope: 'global', enabled: true,
})

const sourceStatusLabels: Record<SkillSourceState, string> = {
  get ok() { return tr('config.ok') }, get missing() { return tr('config.directoryMissing') }, get error() { return tr('config.readFailed') }, get disabled() { return tr('labels.disabled') },
}

type CommandsTab = 'instructions' | 'skills' | 'mcp'

type SkillGroup = {
  key: string
  label: string
  kind: 'user' | 'system' | 'project'
  project?: Project
  skills: Skill[]
}

function absolutePath(value: string) {
  return /^(\/|\\\\|[a-z]:[\\/])/i.test(value.trim())
}

function sourceState(source: SkillSourceStatus): SkillSourceState {
  return source.enabled ? source.status : 'disabled'
}

function sourceSummary(sources: SkillSourceStatus[]) {
  const counts: Record<SkillSourceState, number> = { ok: 0, missing: 0, error: 0, disabled: 0 }
  let skills = 0
  let latest = ''
  for (const source of sources) {
    const status = sourceState(source)
    counts[status] += 1
    skills += source.count
    if (source.checkedAt > latest) latest = source.checkedAt
  }
  return { counts, skills, latest }
}

function sourceRowVisible(source: SkillSourceStatus) {
  return source.kind === 'manual' || source.count > 0 || sourceState(source) === 'error'
}

export function CommandsView({ catalog, refresh }: Props) {
  const [tab, setTab] = useState<CommandsTab>('instructions')
  const [edit, setEdit] = useState<Instruction | null>(null)
  const [previewSkill, setPreviewSkill] = useState<Skill | null>(null)
  const [scope, setScope] = useState('all')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [manageSources, setManageSources] = useState(false)
  const [sourceDraft, setSourceDraft] = useState<{ path: string; projectId: string } | null>(null)
  const [pickingSource, setPickingSource] = useState(false)
  const projects = catalog.projects
  const skills = catalog.skills ?? []
  const skillSources = catalog.skillSources ?? []
  const projectName = (id?: string) => projects.find(project => project.id === id)?.name ?? tr('config.deletedProject')
  const inScope = (itemScope: 'global' | 'project', projectId?: string) =>
    scope === 'all' || (scope === 'global' ? itemScope === 'global' : projectId === scope)
  const visible = catalog.instructions.filter(item => inScope(item.scope, item.projectId))
  const activeProjects = projects.filter(project => !project.archivedAt)
  const sourceErrors = skillSources.filter(source => source.status === 'error')
  const choices: InstructionChoice[] = [...catalog.instructions, ...skills]
  const conflictContexts = [
    { id: 'global', label: tr('config.global'), conflicts: instructionConflicts(choices, undefined) },
    ...projects.map(project => ({
      id: project.id, label: project.name,
      conflicts: instructionConflicts(choices, project.id).filter(conflict =>
        [conflict.winner, ...conflict.shadowed].some(item => instructionScope(item) === 'project' && item.projectId === project.id)),
    })),
  ].filter(context => context.conflicts.length > 0)
  const skillScopeLabel = (item: Skill) => {
    if (skillProjectScoped(item)) return projectName(item.projectId)
    return item.level === 'manual' ? tr('config.system') : tr('config.user')
  }
  const choiceLabel = (item: InstructionChoice) => {
    if (isSkill(item)) return tr('config.skillSource', { name: item.title || item.name, scope: skillScopeLabel(item), source: item.path })
    if (item.builtin) return tr('config.builtInName', { name: item.name })
    return `${item.name}（${instructionScope(item) === 'project' ? tr('config.projectCommand', { project: projectName(item.projectId) }) : tr('config.globalCommands')}）`
  }
  const skillGroups = (() => {
    const groups = new Map<string, SkillGroup>()
    for (const skill of skills) {
      const projectScoped = skillProjectScoped(skill)
      const project = projectScoped ? projects.find(item => item.id === skill.projectId) : undefined
      const key = projectScoped ? `project:${skill.projectId}` : skill.level === 'user' ? 'user' : 'system'
      const existing = groups.get(key)
      if (existing) {
        existing.skills.push(skill)
        continue
      }
      groups.set(key, {
        key,
        label: projectScoped ? project?.name ?? tr('config.deletedProject') : skill.level === 'user' ? tr('config.user') : tr('config.system'),
        kind: projectScoped ? 'project' : skill.level === 'user' ? 'user' : 'system',
        ...(project ? { project } : {}),
        skills: [skill],
      })
    }
    const order = (group: SkillGroup) => group.kind === 'user' ? 0 : group.kind === 'system' ? 1 : 2 + projects.findIndex(project => project.id === group.project?.id)
    return [...groups.values()].sort((left, right) => order(left) - order(right))
  })()
  const instructionGroups = (() => {
    const groups = new Map<string, { key: string; label: string; project?: Project; instructions: Instruction[] }>()
    for (const item of visible) {
      const projectScoped = item.scope === 'project'
      const project = projectScoped ? projects.find(candidate => candidate.id === item.projectId) : undefined
      const key = projectScoped ? `project:${item.projectId}` : 'global'
      const existing = groups.get(key)
      if (existing) {
        existing.instructions.push(item)
        continue
      }
      groups.set(key, {
        key, label: projectScoped ? project?.name ?? tr('config.deletedProject') : tr('config.global'),
        ...(project ? { project } : {}), instructions: [item],
      })
    }
    const order = (group: { key: string; project?: Project }) => group.key === 'global' ? 0 : 1 + projects.findIndex(project => project.id === group.project?.id)
    return [...groups.values()].sort((left, right) => order(left) - order(right))
  })()
  const sourceSkills = new Map<string, Skill[]>()
  for (const skill of skills) {
    if (!skill.sourceId) continue
    const found = sourceSkills.get(skill.sourceId)
    if (found) found.push(skill)
    else sourceSkills.set(skill.sourceId, [skill])
  }
  const sourceGroups = (() => {
    const groups = new Map<string, { key: string; label: string; projectId?: string; sources: SkillSourceStatus[] }>()
    for (const source of skillSources.filter(sourceRowVisible)) {
      const key = source.projectId ? `project:${source.projectId}` : 'global'
      const existing = groups.get(key)
      if (existing) existing.sources.push(source)
      else groups.set(key, {
        key, label: source.projectId ? projectName(source.projectId) : tr('config.globalAndUserDirectories'),
        ...(source.projectId ? { projectId: source.projectId } : {}), sources: [source],
      })
    }
    return [...groups.values()].sort((left, right) => {
      if (!left.projectId || !right.projectId) return left.projectId ? -1 : right.projectId ? 1 : 0
      return projects.findIndex(project => project.id === left.projectId) - projects.findIndex(project => project.id === right.projectId)
    })
  })()

  async function refreshScan() {
    if (refreshing) return
    setRefreshing(true)
    setRefreshError('')
    try {
      await request('/skills/refresh', 'POST')
      await refresh()
    } catch (error) { setRefreshError(message(error)) }
    finally { setRefreshing(false) }
  }

  async function addSource() {
    if (!sourceDraft) return
    const value = sourceDraft.path.trim()
    if (!value) throw new Error(tr('config.enterAScanDirectory'))
    if (!absolutePath(value)) throw new Error(tr('config.enterAnAbsolutePathEG'))
    await request('/skills/sources', 'POST', { path: value, projectId: sourceDraft.projectId || null })
    await refresh()
    setSourceDraft(null)
  }

  return <>
    <SectionHeading title={tr('common.commandsSkills')} description={tr('config.commandsDescription')} />
    <div className="stack commands-view">
      <div className="segmented-tabs" role="tablist" aria-label={tr('config.commandAndSkillCategories')}>
        {([
          { key: 'instructions', label: tr('config.commands') },
          { key: 'skills', label: tr('config.skills') },
          { key: 'mcp', label: tr('config.mcpPlanned') },
        ] as const).map(item => <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} className={tab === item.key ? 'active' : undefined}
          onClick={() => setTab(item.key)}>{item.label}</button>)}
      </div>
      {tab === 'instructions' && <section className="skill-groups-section instruction-groups-section">
        <div className="commands-toolbar skill-groups-toolbar">
          <p className="caption">{tr('config.useNameToInsertAPrompt')} {instructionInputPlaceholder} {tr('config.commandArgumentsHint')}</p>
          <div className="action-row instruction-toolbar-actions">
            {catalog.instructions.length > 0 && <div className="commands-filter">
              <label htmlFor="commands-scope">{tr('config.scope')}</label>
              <Select id="commands-scope" value={scope} onChange={event => setScope(event.target.value)}>
                <option value="all">{tr('config.allCommands')}</option>
                <option value="global">{tr('config.global')}</option>
                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </Select>
            </div>}
            <button type="button" className="button primary" onClick={() => setEdit(blankInstruction())}><Plus size={17} />{tr('config.newCommand')}</button>
          </div>
        </div>
        {instructionGroups.map(group => <section className="panel skill-group instruction-group" key={group.key}>
          <div className="skill-group-header">
            {group.project ? <ProjectIcon project={group.project} size={15} /> : <SquareSlash size={15} aria-hidden="true" />}
            <h2>{group.label}</h2>
            <span className="caption">{group.instructions.length} {tr('config.commandCount')}</span>
          </div>
          {group.instructions.map(item => <InstructionRow key={item.id} item={item} onEdit={() => setEdit(item)} refresh={refresh} />)}
        </section>)}
        {!catalog.instructions.length && <section className="panel"><Empty icon={SquareSlash} title={tr('config.noCustomCommands')}
          action={<button type="button" className="button" onClick={() => setEdit(blankInstruction())}>{tr('config.newCommand')}</button>}>
          {tr('config.createACommandAndTypeName')}</Empty></section>}
        {!visible.length && catalog.instructions.length > 0 && <p className="caption">{tr('config.noCommandsInThisScope')}</p>}
      </section>}
      {tab === 'skills' && <section className="skill-groups-section">
        <div className="commands-toolbar skill-groups-toolbar">
          <p className="caption">{tr('config.groupedByUserSystemAndProject')}</p>
          <div className="action-row">
            <button type="button" className="button compact" onClick={() => setManageSources(true)}><FolderOpen size={15} />{tr('config.manageDirectories')}</button>
            <button type="button" className="button compact" disabled={refreshing} onClick={() => void refreshScan()}>
              <RefreshCw size={15} />{refreshing ? tr('config.scanning') : tr('config.rescan')}
            </button>
          </div>
        </div>
        {refreshError && <ErrorLine text={refreshError} />}
        {!!sourceErrors.length && <p className="caption">{tr('config.inaccessibleDirectories')}{sourceErrors.map(source => `${source.path}（${source.error ? serverMessage(source.error) : tr('config.readFailed')}）`).join('；')}</p>}
        {skillGroups.map(group => <section className="panel skill-group" key={group.key}>
          <div className="skill-group-header">
            {group.kind === 'project' ? <ProjectIcon project={group.project} size={15} />
              : group.kind === 'user' ? <User size={15} aria-hidden="true" /> : <Monitor size={15} aria-hidden="true" />}
            <h2>{group.label}</h2>
            <span className="caption">{group.skills.length} {tr('config.skillCount')}</span>
          </div>
          {group.skills.map(item => <SkillRow key={item.id} item={item} onPreview={() => setPreviewSkill(item)} refresh={refresh} />)}
        </section>)}
        {!skills.length && <section className="panel"><Empty icon={BookOpen} title={tr('config.noLocalSkillsFound')}
          action={<button type="button" className="button" onClick={() => setManageSources(true)}>{tr('config.manageDirectories')}</button>}>
          {tr('config.addASubdirectoryWithSkillMd')}</Empty></section>}
      </section>}
      {tab === 'mcp' && <WorkspaceMcpGuide />}
      {tab !== 'mcp' && <section className="panel conflict-panel">
        {conflictContexts.length > 0 ? <>
          <div className="panel-header">
            <div>
              <h2>{tr('config.nameConflicts')}</h2>
              <p>{tr('config.conflictPriority')}</p>
            </div>
          </div>
          {conflictContexts.map(context => <div className="conflict-group" key={context.id}>
            <h3 className="conflict-group-title">{context.label}</h3>
            {context.conflicts.map(conflict => <article className="settings-row conflict-row" key={`${context.id}:${conflict.name}`}>
              <div className="list-description">
                <strong className="mono">/{conflict.name}</strong>
                <div><span className="chip ok">{tr('config.active')}</span> {choiceLabel(conflict.winner)}</div>
                <div><span className="chip warn">{tr('config.overridden')}</span> {conflict.shadowed.map(choiceLabel).join('、')}</div>
              </div>
            </article>)}
          </div>)}
        </> : <details className="commands-fold">
          <summary className="commands-fold-summary">
            <ChevronRight className="disclosure-chevron" size={15} aria-hidden="true" />
            <h2>{tr('config.nameConflicts')}</h2>
            <span className="chip ok">{tr('config.noConflicts')}</span>
            <span className="caption">{tr('config.showDescription')}</span>
          </summary>
          <div className="commands-fold-body">
            <p className="caption">{tr('config.conflictDescription')}</p>
            <p className="caption">{tr('config.noNameConflicts')}</p>
          </div>
        </details>}
      </section>}
    </div>
    {edit && <Editor kind="instructions" value={edit} close={() => setEdit(null)} refresh={refresh}
      title={edit.id ? tr('config.editCommand') : tr('config.newCommand')} prepare={() => {
        const value = { ...edit, projectId: edit.scope === 'project' ? edit.projectId : undefined }
        const error = instructionError(value)
        if (error) throw new Error(error)
        return value
      }}>
      <Field label={tr('config.commandScope')}>
        <Select value={edit.scope === 'project' ? edit.projectId ?? '' : 'global'} onChange={event => {
          const value = event.target.value
          setEdit({ ...edit, scope: value === 'global' ? 'global' : 'project', projectId: value === 'global' ? undefined : value })
        }}>
          <option value="global">{tr('config.global')}</option>
          {activeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </Select>
      </Field>
      <Field label={tr('config.commandName')} detail={tr('config.commandNameHint')}>
        <input required maxLength={instructionNameMaxLength} className="mono" placeholder={tr('config.eGFix')} value={edit.name}
          onChange={event => setEdit({ ...edit, name: event.target.value })} />
      </Field>
      <Field label={tr('projects.resourceDescription')} detail={tr('config.optionalTextShownInTheMenu')}>
        <input maxLength={instructionDescriptionMaxLength} value={edit.description}
          onChange={event => setEdit({ ...edit, description: event.target.value })} />
      </Field>
      <Field label={tr('config.promptBody')} detail={tr('config.commandHint', { limit: instructionBodyMaxLength, token: instructionInputPlaceholder })}>
        <textarea rows={8} value={edit.body} onChange={event => setEdit({ ...edit, body: event.target.value })} />
      </Field>
      <Check checked={edit.enabled} onChange={enabled => setEdit({ ...edit, enabled })}>{tr('config.enableCommand')}</Check>
      {edit.builtin && <p className="caption">{tr('config.builtInCommandYouCanEdit')}</p>}
    </Editor>}
    {manageSources && <Dialog title={tr('config.scanDirectories')} onClose={() => setManageSources(false)}>
      <div className="dialog-body source-manager">
        <div className="source-manager-toolbar">
          <p className="caption">{tr('config.scanVisibilityHint')}</p>
          <button type="button" className="button primary" onClick={() => setSourceDraft({ path: '', projectId: '' })}><Plus size={17} />{tr('config.addDirectory')}</button>
        </div>
        {sourceGroups.map(group => {
          const summary = sourceSummary(group.sources)
          return <div className="source-group" key={group.key}>
            <div className="source-group-header">
              <div className="source-group-title">
                <strong>{group.label}</strong>
                <span className="chip">{group.projectId ? tr('projects.project') : tr('config.global')}</span>
                {summary.counts.ok > 0 && <span className="chip ok">{tr('config.ok')} {summary.counts.ok}</span>}
                {summary.counts.error > 0 && <span className="chip danger">{tr('config.readFailed')} {summary.counts.error}</span>}
                {summary.counts.disabled > 0 && <span className="chip">{tr('labels.disabled')} {summary.counts.disabled}</span>}
              </div>
              <div className="caption source-group-meta">{group.sources.length} {tr('config.directories')} {summary.skills} {tr('config.skillsLastScan')} {dateTime(summary.latest)}</div>
            </div>
            {group.sources.map(source => <SourceRow key={source.id} source={source} foundSkills={sourceSkills.get(source.id) ?? []} refresh={refresh} />)}
          </div>
        })}
        {!sourceGroups.length && <Empty icon={FolderOpen} title={tr('config.noDirectoriesWithSkills')}>
          {tr('config.addSkillDirectoryHint')} </Empty>}
      </div>
    </Dialog>}
    {sourceDraft && <Dialog title={tr('config.registerScanDirectory')} onClose={() => setSourceDraft(null)}>
      <EditForm onClose={() => setSourceDraft(null)} onSubmit={addSource} submitLabel={tr('config.addDirectory')}>
        <div className="field">
          <label htmlFor="skill-source-path">{tr('config.directoryPath')}</label>
          <div className="directory-address">
            <input id="skill-source-path" className="mono" required placeholder={tr('config.eGCSkillsOrHome')} value={sourceDraft.path}
              onChange={event => setSourceDraft({ ...sourceDraft, path: event.target.value })} />
            <button type="button" className="button" onClick={() => setPickingSource(true)}><FolderOpen size={15} />{tr('projects.browse')}</button>
          </div>
          <small>{tr('config.enterAnAbsolutePathEachSkill')}</small>
        </div>
        <div className="field">
          <label htmlFor="skill-source-project">{tr('config.linkProject')}</label>
          <Select id="skill-source-project" value={sourceDraft.projectId}
            onChange={event => setSourceDraft({ ...sourceDraft, projectId: event.target.value })}>
            <option value="">{tr('config.noneAvailableToAllProjects')}</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </Select>
          <small>{tr('config.linkedSkillsAreAvailableOnlyTo')}</small>
        </div>
      </EditForm>
    </Dialog>}
    {sourceDraft && pickingSource && <DirectoryPicker title={tr('config.chooseScanDirectory')} initial={sourceDraft.path}
      projectDirectory={sourceDraft.projectId ? projects.find(project => project.id === sourceDraft.projectId)?.directory : undefined}
      close={() => setPickingSource(false)} select={path => {
        setSourceDraft(current => current ? { ...current, path } : current)
        setPickingSource(false)
      }} />}
    {previewSkill && <SkillPreviewDialog skill={previewSkill} scopeLabel={skillScopeLabel(previewSkill)} close={() => setPreviewSkill(null)} />}
  </>
}

function SkillPreviewDialog({ skill, scopeLabel, close }: { skill: Skill; scopeLabel: string; close: () => void }) {
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [openError, setOpenError] = useState('')
  const [opening, setOpening] = useState(false)
  async function openSkillFile() {
    if (opening) return
    setOpening(true)
    setOpenError('')
    try {
      await request(`/skills/${encodeURIComponent(skill.id)}/open`, 'POST')
    } catch (error) { setOpenError(message(error)) }
    finally { setOpening(false) }
  }
  useEffect(() => {
    let active = true
    setContent('')
    setError('')
    setLoading(true)
    request<{ content: string }>(`/skills/${encodeURIComponent(skill.id)}/content`)
      .then(result => { if (active) setContent(result.content) })
      .catch(error => { if (active) setError(message(error)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [skill.id])
  return <Dialog title={tr('config.skillPreview')} onClose={close}>
    <div className="dialog-body">
      <div className="skill-preview">
        <div className="skill-preview-heading">
          <span className="mono">{skill.name}</span>
          {skill.title && skill.title !== skill.name && <span>{skill.title}</span>}
          <span className="chip">{scopeLabel}</span>
          {skill.level === 'manual' && <span className="chip">{tr('config.manual')}</span>}
          {!skill.enabled && <span className="chip">{tr('labels.disabled')}</span>}
        </div>
        <div className="skill-preview-section">
          <span className="caption">{tr('projects.resourceDescription')}</span>
          <pre className="skill-preview-description">{skill.description || tr('config.noDescription')}</pre>
          {skillPromptDescription(skill.description).truncated && <p className="caption">{tr('config.descriptionLimitPrefix')} {skillDescriptionMaxLength} {tr('config.descriptionLimitSuffix')}</p>}
        </div>
        <div className="skill-preview-section">
          <span className="caption">{tr('config.sourcePath')}</span>
          <div className="skill-preview-path">
            <span>{skill.path}</span>
            <button type="button" className="icon-button" disabled={opening} aria-label={tr('config.openWithDefaultApp')}
              title={tr('config.openWithDefaultApp')} onClick={() => void openSkillFile()}>
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          </div>
          {openError && <ErrorLine text={openError} />}
        </div>
        <div className="skill-preview-section">
          <span className="caption">{tr('config.fullSkillText')}</span>
          {loading ? <p className="caption">{tr('config.loadingSkill')}</p>
            : error ? <ErrorLine text={error} />
              : <pre className="skill-preview-content">{content || tr('config.emptyFile')}</pre>}
          <p className="caption">{tr('config.skillPreviewHint')}</p>
        </div>
      </div>
    </div>
  </Dialog>
}

function EnabledSwitch({ item, busy, toggle }: { item: { name: string; enabled: boolean }; busy: boolean; toggle: () => void }) {
  const label = `${item.enabled ? tr('config.disable') : tr('config.enable')} ${item.name}`
  return <button type="button" role="switch" aria-checked={item.enabled} aria-label={label} title={label} disabled={busy}
    className="enabled-switch" onClick={event => { event.stopPropagation(); toggle() }} onKeyDown={event => event.stopPropagation()}>
    <span className="enabled-switch-track" aria-hidden="true" />
  </button>
}

function InstructionRow({ item, onEdit, refresh }: {
  item: Instruction; onEdit: () => void; refresh: Props['refresh']
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function toggle() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await saveConfig('instructions', { ...item, enabled: !item.enabled }, item)
      await refresh()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  const description = instructionDisplayDescription(item)
  return <article className="settings-row skill-card instruction-card" title={tr('config.editHint', { name: description || item.name })}
    role="button" tabIndex={0} aria-label={tr('config.editCommandLabel', { name: item.name })} onClick={onEdit}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onEdit()
      }
    }}>
    <div className="list-row">
      <div className="list-icon"><SquareSlash size={17} /></div>
      <div className="list-description">
        <strong>
          <span className="mono">{item.name}</span>
          {item.builtin && <span className="chip">{tr('config.builtIn')}</span>}
          {!item.enabled && <span className="chip">{tr('labels.disabled')}</span>}
        </strong>
        {description && <div className="ellipsis muted" title={description}>{description}</div>}
      </div>
      <EnabledSwitch item={item} busy={busy} toggle={() => void toggle()} />
      <div className="action-row" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <ItemActions name={`/${item.name}`} onDelete={() => remove('instructions', item.id, refresh)}
          deletePrompt={tr('config.deleteCommand', { name: item.name })} />
      </div>
    </div>
    {error && <div className="skill-card-error"><ErrorLine text={error} /></div>}
  </article>
}

function SkillRow({ item, onPreview, refresh }: {
  item: Skill; onPreview: () => void; refresh: Props['refresh']
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function toggle() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await request(`/skills/${encodeURIComponent(item.id)}`, 'PUT', { enabled: !item.enabled })
      await refresh()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <article className="settings-row skill-card" title={tr('config.previewHint', { name: item.path })} role="button" tabIndex={0}
    aria-label={tr('config.openSource', { name: item.name })} onClick={onPreview}
    onKeyDown={event => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onPreview()
      }
    }}>
    <div className="list-row">
      <div className="list-icon"><BookOpen size={17} /></div>
      <div className="list-description">
        <strong>
          <span className="mono">{item.name}</span>
          {item.title && item.title !== item.name && <span>{item.title}</span>}
          {item.level === 'manual' && <span className="chip">{tr('config.manual')}</span>}
          {skillPromptDescription(item.description).truncated && <span className="chip warn"
            title={`${tr('config.descriptionLimitPrefix')} ${skillDescriptionMaxLength} ${tr('config.descriptionLimitSuffix')}`}
            aria-label={`${tr('config.descriptionWillBeTruncated')}：${tr('config.descriptionLimitPrefix')} ${skillDescriptionMaxLength} ${tr('config.descriptionLimitSuffix')}`}>
            {tr('config.descriptionWillBeTruncated')}</span>}
          {!item.enabled && <span className="chip">{tr('labels.disabled')}</span>}
        </strong>
        {item.description && <div className="ellipsis muted" title={item.description}>{item.description}</div>}
      </div>
      <EnabledSwitch item={item} busy={busy} toggle={() => void toggle()} />
    </div>
    {error && <div className="skill-card-error"><ErrorLine text={error} /></div>}
  </article>
}

function SourceRow({ source, foundSkills, refresh }: {
  source: SkillSourceStatus; foundSkills: Skill[]; refresh: Props['refresh']
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  async function toggle() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await request(`/skills/sources/${encodeURIComponent(source.id)}`, 'PUT', { enabled: !source.enabled })
      await refresh()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  async function removeSource() {
    if (busy) return
    setConfirming(false)
    setBusy(true)
    setError('')
    try {
      await request(`/skills/sources/${encodeURIComponent(source.id)}`, 'DELETE')
      await refresh()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  const status = sourceState(source)
  return <article className="settings-row">
    <div className="list-row">
      <div className="list-icon"><FolderOpen size={17} /></div>
      <div className="list-description">
        <strong>
          <span className="mono">{source.path}</span>
          <span className="chip">{source.kind === 'manual' ? tr('config.manual') : tr('config.automatic')}</span>
          <span className={`chip${status === 'ok' ? ' ok' : status === 'error' ? ' danger' : status === 'missing' ? ' warn' : ''}`}>{sourceStatusLabels[status]}</span>
        </strong>
        {foundSkills.length > 0 && <div className="source-skill-list">
          {foundSkills.map(skill => <span className="chip mono" key={skill.id} title={skill.title || skill.name}>{skill.name}</span>)}
        </div>}
        <div className="caption">{source.count} {tr('config.skillsLastScan')} {dateTime(source.checkedAt)}</div>
        {source.error && <div className="muted">{serverMessage(source.error)}</div>}
        {error && <ErrorLine text={error} />}
      </div>
      {source.kind === 'manual' && <div className="action-row engine-actions">
        <button type="button" className="button compact" disabled={busy} onClick={() => void toggle()}>{source.enabled ? tr('config.disable') : tr('config.enable')}</button>
        <button type="button" className="button compact" disabled={busy} onClick={() => setConfirming(true)}>{tr('config.remove')}</button>
      </div>}
    </div>
    {confirming && <ConfirmDialog title={tr('config.removeSource', { path: source.path })} confirmLabel={tr('config.remove')} busy={busy}
      onClose={() => { if (!busy) setConfirming(false) }} onConfirm={() => void removeSource()} />}
  </article>
}
