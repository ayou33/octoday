import { useEffect, useState } from 'react'
import { Ban, BookOpen, ChevronRight, ExternalLink, FolderOpen, Monitor, Plus, Power, RefreshCw, SquareSlash, User, Wrench } from 'lucide-react'
import type { Instruction, InstructionChoice, Project, Skill, SkillSourceStatus } from '../../shared/contracts.ts'
import type { SkillSourceState } from '../../shared/skills.ts'
import { instructionBodyMaxLength, instructionConflicts, instructionDescriptionMaxLength, instructionError, instructionInputPlaceholder, instructionNameMaxLength, instructionScope } from '../../shared/instructions.ts'
import { isSkill, skillDescriptionMaxLength, skillProjectScoped, skillPromptDescription } from '../../shared/skills.ts'
import { request, saveConfig } from '../api.ts'
import { Check, Dialog, EditForm, Empty, ErrorLine, Field, SectionHeading, dateTime, message } from '../components/ui.tsx'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { Editor, ItemActions, remove } from '../components/config.tsx'
import type { Props } from '../components/config.tsx'
import { ProjectIcon } from '../projects/ProjectIcon.tsx'

const blankInstruction = (): Instruction => ({
  id: '', name: '', description: '', body: '', scope: 'global', enabled: true,
})

const sourceStatusLabels: Record<SkillSourceState, string> = {
  ok: '正常', missing: '目录不存在', error: '读取失败', disabled: '已停用',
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
  const projectName = (id?: string) => projects.find(project => project.id === id)?.name ?? '已删除项目'
  const inScope = (itemScope: 'global' | 'project', projectId?: string) =>
    scope === 'all' || (scope === 'global' ? itemScope === 'global' : projectId === scope)
  const visible = catalog.instructions.filter(item => inScope(item.scope, item.projectId))
  const activeProjects = projects.filter(project => !project.archivedAt)
  const sourceErrors = skillSources.filter(source => source.status === 'error')
  const choices: InstructionChoice[] = [...catalog.instructions, ...skills]
  const conflictContexts = [
    { id: 'global', label: '全局', conflicts: instructionConflicts(choices, undefined) },
    ...projects.map(project => ({
      id: project.id, label: project.name,
      conflicts: instructionConflicts(choices, project.id).filter(conflict =>
        [conflict.winner, ...conflict.shadowed].some(item => instructionScope(item) === 'project' && item.projectId === project.id)),
    })),
  ].filter(context => context.conflicts.length > 0)
  const skillScopeLabel = (item: Skill) => {
    if (skillProjectScoped(item)) return projectName(item.projectId)
    return item.level === 'manual' ? '系统' : '用户'
  }
  const choiceLabel = (item: InstructionChoice) => {
    if (isSkill(item)) return `${item.title || item.name}（${skillScopeLabel(item)}技能 · ${item.path}）`
    if (item.builtin) return `${item.name}（内置指令）`
    return `${item.name}（${instructionScope(item) === 'project' ? `${projectName(item.projectId)} · 项目指令` : '全局指令'}）`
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
        label: projectScoped ? project?.name ?? '已删除项目' : skill.level === 'user' ? '用户' : '系统',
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
        key, label: projectScoped ? project?.name ?? '已删除项目' : '全局',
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
        key, label: source.projectId ? projectName(source.projectId) : '全局与用户目录',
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
    if (!value) throw new Error('请输入扫描目录路径')
    if (!absolutePath(value)) throw new Error('请输入绝对路径，例如 /path/to/skills 或 C:\\path\\to\\skills')
    await request('/skills/sources', 'POST', { path: value, projectId: sourceDraft.projectId || null })
    await refresh()
    setSourceDraft(null)
  }

  return <>
    <SectionHeading title="指令与技能" description="管理可复用的 / 指令与提示词片段，并查看按来源分组的本地技能。" />
    <div className="stack commands-view">
      <div className="commands-tabs" role="tablist" aria-label="指令与技能分类">
        {([
          { key: 'instructions', label: '指令' },
          { key: 'skills', label: '技能' },
          { key: 'mcp', label: 'MCP（待开发）' },
        ] as const).map(item => <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} className={tab === item.key ? 'active' : undefined}
          onClick={() => setTab(item.key)}>{item.label}</button>)}
      </div>
      {tab === 'instructions' && <section className="skill-groups-section instruction-groups-section">
        <div className="commands-toolbar skill-groups-toolbar">
          <p className="caption">通过 /名称 引用提示词正文，支持 {instructionInputPlaceholder} 占位符和同一行参数。</p>
          <div className="action-row instruction-toolbar-actions">
            {catalog.instructions.length > 0 && <div className="commands-filter">
              <label htmlFor="commands-scope">显示范围</label>
              <select id="commands-scope" value={scope} onChange={event => setScope(event.target.value)}>
                <option value="all">全部指令</option>
                <option value="global">全局</option>
                {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </div>}
            <button type="button" className="button primary" onClick={() => setEdit(blankInstruction())}><Plus size={17} />新建指令</button>
          </div>
        </div>
        {instructionGroups.map(group => <section className="panel skill-group instruction-group" key={group.key}>
          <div className="skill-group-header">
            {group.project ? <ProjectIcon project={group.project} size={16} /> : <SquareSlash size={15} aria-hidden="true" />}
            <h2>{group.label}</h2>
            <span className="caption">{group.instructions.length} 条指令</span>
          </div>
          {group.instructions.map(item => <InstructionRow key={item.id} item={item} onEdit={() => setEdit(item)} refresh={refresh} />)}
        </section>)}
        {!catalog.instructions.length && <section className="panel"><Empty icon={SquareSlash} title="还没有自定义指令"
          action={<button type="button" className="button" onClick={() => setEdit(blankInstruction())}>新建指令</button>}>
          创建后可在任务目标中通过 /名称 引用。</Empty></section>}
        {!visible.length && catalog.instructions.length > 0 && <p className="caption">当前范围内没有指令。</p>}
      </section>}
      {tab === 'skills' && <section className="skill-groups-section">
        <div className="commands-toolbar skill-groups-toolbar">
          <p className="caption">按用户、系统和项目分组；停用后不会出现在新的 / 输入中。</p>
          <div className="action-row">
            <button type="button" className="button compact" onClick={() => setManageSources(true)}><FolderOpen size={15} />管理目录</button>
            <button type="button" className="button compact" disabled={refreshing} onClick={() => void refreshScan()}>
              <RefreshCw size={15} />{refreshing ? '正在扫描…' : '刷新扫描'}
            </button>
          </div>
        </div>
        {refreshError && <ErrorLine text={refreshError} />}
        {!!sourceErrors.length && <p className="caption">部分扫描目录无法访问：{sourceErrors.map(source => `${source.path}（${source.error ?? '读取失败'}）`).join('；')}</p>}
        {skillGroups.map(group => <section className="panel skill-group" key={group.key}>
          <div className="skill-group-header">
            {group.kind === 'project' ? <ProjectIcon project={group.project} size={16} />
              : group.kind === 'user' ? <User size={15} aria-hidden="true" /> : <Monitor size={15} aria-hidden="true" />}
            <h2>{group.label}</h2>
            <span className="caption">{group.skills.length} 个技能</span>
          </div>
          {group.skills.map(item => <SkillRow key={item.id} item={item} onPreview={() => setPreviewSkill(item)} refresh={refresh} />)}
        </section>)}
        {!skills.length && <section className="panel"><Empty icon={BookOpen} title="还没有发现本机技能"
          action={<button type="button" className="button" onClick={() => setManageSources(true)}>管理目录</button>}>
          在常用技能目录中放置包含 SKILL.md 的子目录后刷新扫描，或在「管理目录」中登记其他目录。</Empty></section>}
      </section>}
      {tab === 'mcp' && <section className="panel">
        <Empty icon={Wrench} title="MCP 功能待开发">后续可在这里管理 MCP 服务和连接。</Empty>
      </section>}
      {tab !== 'mcp' && <section className="panel">
        {conflictContexts.length > 0 ? <>
          <div className="panel-header">
            <div>
              <h2>同名冲突</h2>
              <p>同名条目只生效优先级最高的一项，其余条目被覆盖。</p>
            </div>
          </div>
          {conflictContexts.map(context => <div className="conflict-group" key={context.id}>
            <h3 className="conflict-group-title">{context.label}</h3>
            {context.conflicts.map(conflict => <article className="settings-row conflict-row" key={`${context.id}:${conflict.name}`}>
              <div className="list-description">
                <strong className="mono">/{conflict.name}</strong>
                <div><span className="chip ok">生效</span> {choiceLabel(conflict.winner)}</div>
                <div><span className="chip warn">被覆盖</span> {conflict.shadowed.map(choiceLabel).join('、')}</div>
              </div>
            </article>)}
          </div>)}
        </> : <details className="commands-fold">
          <summary className="commands-fold-summary">
            <ChevronRight className="disclosure-chevron" size={15} aria-hidden="true" />
            <h2>同名冲突</h2>
            <span className="chip ok">无冲突</span>
            <span className="caption">展开查看说明</span>
          </summary>
          <div className="commands-fold-body">
            <p className="caption">展示全局和各项目中同名指令或技能的解析结果；生效项按优先级选出，其余条目被覆盖。</p>
            <p className="caption">当前没有同名冲突。</p>
          </div>
        </details>}
      </section>}
    </div>
    {edit && <Editor kind="instructions" value={edit} close={() => setEdit(null)} refresh={refresh}
      title={edit.id ? '编辑指令' : '新建指令'} prepare={() => {
        const value = { ...edit, projectId: edit.scope === 'project' ? edit.projectId : undefined }
        const error = instructionError(value)
        if (error) throw new Error(error)
        return value
      }}>
      <Field label="适用范围">
        <select value={edit.scope === 'project' ? edit.projectId ?? '' : 'global'} onChange={event => {
          const value = event.target.value
          setEdit({ ...edit, scope: value === 'global' ? 'global' : 'project', projectId: value === 'global' ? undefined : value })
        }}>
          <option value="global">全局</option>
          {activeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </Field>
      <Field label="指令名称" detail="在输入框中输入 / 后的名称，只能使用小写字母、数字和连字符。">
        <input required maxLength={instructionNameMaxLength} className="mono" placeholder="例如 fix" value={edit.name}
          onChange={event => setEdit({ ...edit, name: event.target.value })} />
      </Field>
      <Field label="说明" detail="在指令菜单中展示，可留空。">
        <input maxLength={instructionDescriptionMaxLength} value={edit.description}
          onChange={event => setEdit({ ...edit, description: event.target.value })} />
      </Field>
      <Field label="提示词正文" detail={`发送时展开为完整正文，最多 ${instructionBodyMaxLength} 字符。可插入一次 ${instructionInputPlaceholder} 占位符替换为同一行参数；没有占位符时参数会追加在正文后。`}>
        <textarea rows={8} value={edit.body} onChange={event => setEdit({ ...edit, body: event.target.value })} />
      </Field>
      <Check checked={edit.enabled} onChange={enabled => setEdit({ ...edit, enabled })}>启用这条指令</Check>
      {edit.builtin && <p className="caption">内置预置指令，可修改、停用或删除。</p>}
    </Editor>}
    {manageSources && <Dialog title="扫描目录" onClose={() => setManageSources(false)}>
      <div className="dialog-body source-manager">
        <div className="source-manager-toolbar">
          <p className="caption">仅显示扫描到技能的目录；手动登记的目录会保留以便停用或移除。</p>
          <button type="button" className="button primary" onClick={() => setSourceDraft({ path: '', projectId: '' })}><Plus size={17} />登记目录</button>
        </div>
        {sourceGroups.map(group => {
          const summary = sourceSummary(group.sources)
          return <div className="source-group" key={group.key}>
            <div className="source-group-header">
              <div className="source-group-title">
                <strong>{group.label}</strong>
                <span className="chip">{group.projectId ? '项目' : '全局'}</span>
                {summary.counts.ok > 0 && <span className="chip ok">正常 {summary.counts.ok}</span>}
                {summary.counts.error > 0 && <span className="chip danger">读取失败 {summary.counts.error}</span>}
                {summary.counts.disabled > 0 && <span className="chip">已停用 {summary.counts.disabled}</span>}
              </div>
              <div className="caption source-group-meta">{group.sources.length} 个目录 · {summary.skills} 个技能 · 最近扫描 {dateTime(summary.latest)}</div>
            </div>
            {group.sources.map(source => <SourceRow key={source.id} source={source} foundSkills={sourceSkills.get(source.id) ?? []} refresh={refresh} />)}
          </div>
        })}
        {!sourceGroups.length && <Empty icon={FolderOpen} title="没有扫描到技能的目录">
          在「登记目录」中添加包含 SKILL.md 的技能目录。
        </Empty>}
      </div>
    </Dialog>}
    {sourceDraft && <Dialog title="登记扫描目录" onClose={() => setSourceDraft(null)}>
      <EditForm onClose={() => setSourceDraft(null)} onSubmit={addSource} submitLabel="登记目录">
        <div className="field">
          <label htmlFor="skill-source-path">目录路径</label>
          <div className="directory-address">
            <input id="skill-source-path" className="mono" required placeholder="例如 C:\skills 或 /home/me/skills" value={sourceDraft.path}
              onChange={event => setSourceDraft({ ...sourceDraft, path: event.target.value })} />
            <button type="button" className="button" onClick={() => setPickingSource(true)}><FolderOpen size={16} />选择目录</button>
          </div>
          <small>填写包含技能子目录的绝对路径，每个技能目录需要包含 SKILL.md 文件。</small>
        </div>
        <div className="field">
          <label htmlFor="skill-source-project">关联项目</label>
          <select id="skill-source-project" value={sourceDraft.projectId}
            onChange={event => setSourceDraft({ ...sourceDraft, projectId: event.target.value })}>
            <option value="">不关联（所有项目可用）</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <small>关联后该目录中的技能仅在对应项目中解析，并优先于全局技能；不关联时所有项目可用。</small>
        </div>
      </EditForm>
    </Dialog>}
    {sourceDraft && pickingSource && <DirectoryPicker title="选择扫描目录" initial={sourceDraft.path}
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
  return <Dialog title="技能预览" onClose={close}>
    <div className="dialog-body">
      <div className="skill-preview">
        <div className="skill-preview-heading">
          <span className="mono">{skill.name}</span>
          {skill.title && skill.title !== skill.name && <span>{skill.title}</span>}
          <span className="chip">{scopeLabel}</span>
          {skill.level === 'manual' && <span className="chip">手动</span>}
          {!skill.enabled && <span className="chip">已停用</span>}
        </div>
        <div className="skill-preview-section">
          <span className="caption">说明</span>
          <pre className="skill-preview-description">{skill.description || '未提供说明'}</pre>
          {skillPromptDescription(skill.description).truncated && <p className="caption">展开时说明最多保留 {skillDescriptionMaxLength} 字符，超出部分会截断并在输入框预览中提示。</p>}
        </div>
        <div className="skill-preview-section">
          <span className="caption">源路径</span>
          <div className="skill-preview-path">
            <span>{skill.path}</span>
            <button type="button" className="icon-button" disabled={opening} aria-label="用系统默认应用打开"
              title="用系统默认应用打开" onClick={() => void openSkillFile()}>
              <ExternalLink size={15} />
            </button>
          </div>
          {openError && <ErrorLine text={openError} />}
        </div>
        <div className="skill-preview-section">
          <span className="caption">技能全文</span>
          {loading ? <p className="caption">正在读取技能全文…</p>
            : error ? <ErrorLine text={error} />
              : <pre className="skill-preview-content">{content || '（文件为空）'}</pre>}
          <p className="caption">上方全文仅供本地预览；引用该技能时只注入名称、说明和源路径，发送时仍不内联 SKILL.md 正文，需要时由 Agent 按路径读取。</p>
        </div>
      </div>
    </div>
  </Dialog>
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
  return <article className="settings-row skill-card instruction-card" title={`${item.description || item.name} · 点击编辑`}
    role="button" tabIndex={0} aria-label={`编辑 /${item.name}`} onClick={onEdit}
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
          {item.builtin && <span className="chip">内置</span>}
          {!item.enabled && <span className="chip">已停用</span>}
        </strong>
        {item.description && <div className="ellipsis muted">{item.description}</div>}
      </div>
      <button type="button" className="icon-button" disabled={busy} aria-label={item.enabled ? '停用' : '启用'}
        title={`${item.enabled ? '停用' : '启用'} /${item.name}`}
        onClick={event => { event.stopPropagation(); void toggle() }}
        onKeyDown={event => event.stopPropagation()}>
        {item.enabled ? <Ban size={16} /> : <Power size={16} />}
      </button>
      <div className="action-row" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <ItemActions name={`/${item.name}`} onDelete={() => remove('instructions', item.id, refresh)}
          deletePrompt={`删除指令「/${item.name}」？删除后无法恢复。`} />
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
  return <article className="settings-row skill-card" title={`${item.path} · 点击预览`} role="button" tabIndex={0}
    aria-label={`打开 ${item.name}`} onClick={onPreview}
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
          {item.level === 'manual' && <span className="chip">手动</span>}
          {skillPromptDescription(item.description).truncated && <span className="chip warn">说明将截断</span>}
          {!item.enabled && <span className="chip">已停用</span>}
        </strong>
        {item.description && <div className="ellipsis muted">{item.description}</div>}
      </div>
      <button type="button" className="icon-button" disabled={busy} aria-label={item.enabled ? '停用' : '启用'}
        title={`${item.enabled ? '停用' : '启用'} ${item.name}`}
        onClick={event => { event.stopPropagation(); void toggle() }}
        onKeyDown={event => event.stopPropagation()}>
        {item.enabled ? <Ban size={16} /> : <Power size={16} />}
      </button>
    </div>
    {error && <div className="skill-card-error"><ErrorLine text={error} /></div>}
  </article>
}

function SourceRow({ source, foundSkills, refresh }: {
  source: SkillSourceStatus; foundSkills: Skill[]; refresh: Props['refresh']
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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
    if (!window.confirm(`移除扫描目录「${source.path}」？其中的技能会立即从列表中移除。`)) return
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
          <span className="chip">{source.kind === 'manual' ? '手动' : '自动'}</span>
          <span className={`chip${status === 'ok' ? ' ok' : status === 'error' ? ' danger' : status === 'missing' ? ' warn' : ''}`}>{sourceStatusLabels[status]}</span>
        </strong>
        {foundSkills.length > 0 && <div className="source-skill-list">
          {foundSkills.map(skill => <span className="chip mono" key={skill.id} title={skill.title || skill.name}>{skill.name}</span>)}
        </div>}
        <div className="caption">{source.count} 个技能 · 最近扫描 {dateTime(source.checkedAt)}</div>
        {source.error && <div className="muted">{source.error}</div>}
        {error && <ErrorLine text={error} />}
      </div>
      {source.kind === 'manual' && <div className="action-row engine-actions">
        <button type="button" className="button compact" disabled={busy} onClick={() => void toggle()}>{source.enabled ? '停用' : '启用'}</button>
        <button type="button" className="button compact" disabled={busy} onClick={() => void removeSource()}>移除</button>
      </div>}
    </div>
  </article>
}
