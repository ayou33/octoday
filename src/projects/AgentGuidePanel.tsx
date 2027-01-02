import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { agentGuideModeLabels } from '../i18n/labels.ts'
import { useState } from 'react'
import { FolderOpen, Pencil } from 'lucide-react'
import { agentGuideModes, agentGuideTextLimit } from '../../shared/agent-guides.ts'
import type { Iteration, Project } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { Check, Dialog, EditForm, Field, FoldChevron } from '../components/ui.tsx'
import { filePickerStart } from '../components/config.tsx'

type Guide = NonNullable<Project['agentGuide']>

export function AgentGuidePanel({ project, iteration, frozen, refresh }: {
  project: Project; iteration?: Iteration; frozen: boolean; refresh: () => Promise<void>
}) {
  const owner = iteration ?? project
  const guide = owner.agentGuide
  const title = iteration ? tr('projects.iterationAgentGuide') : tr('projects.projectAgentGuide')
  const [editing, setEditing] = useState<{ guide: typeof guide; directory: string }>()
  return <section className="panel">
    <div className="panel-header"><div><h2>{title}</h2><p>{iteration ? tr('projects.iterationGuideHint') : tr('projects.projectGuideHint')}</p></div>
      {!frozen && <button className="button" onClick={() => setEditing({ guide, directory: project.directory })}>
        <Pencil size={15} />{guide ? tr('projects.editGuide') : tr('projects.addGuide')}
      </button>}
    </div>
    {guide ? <div className="scope-body">
      <p className="caption">{agentGuideModeLabels[guide.mode]} · {guide.share === 'local' ? tr('projects.localExecutorsOnly') : tr('projects.guideSharing')}</p>
      <details className="event-item"><summary>{guide.path ? tr('projects.viewGuidePath') : tr('projects.viewGuideText')}<FoldChevron /></summary><pre>{guide.path ?? guide.text}</pre></details>
    </div> : <div className="panel-note">{tr('projects.noGuideHint')}</div>}
    {editing && <AgentGuideEditor guide={editing.guide} directory={editing.directory} title={title} close={() => setEditing(undefined)} save={async draft => {
      await request(`/config/${iteration ? 'iterations' : 'projects'}/${encodeURIComponent(owner.id)}/agent-guide`, 'PUT', { guide: draft, expectedGuide: editing.guide ?? null, expectedDirectory: editing.directory })
      await refresh()
      setEditing(undefined)
    }} />}
  </section>
}

function AgentGuideEditor({ guide, directory, title, save, close }: {
  guide: Project['agentGuide']; directory: string; title: string; save: (guide: Guide | null) => Promise<void>; close: () => void
}) {
  const [mode, setMode] = useState<Guide['mode']>(guide?.mode ?? 'with-elements')
  const [share, setShare] = useState<Guide['share']>(guide?.share ?? 'shared')
  const [source, setSource] = useState(guide?.path ? 'file' : 'text')
  const [path, setPath] = useState(guide?.path ?? '')
  const [text, setText] = useState(guide?.text ?? '')
  const [picking, setPicking] = useState(false)

  return <><Dialog title={tr('projects.editGuideTitle', { name: title })} onClose={close} wide>
    <EditForm onClose={close} onSubmit={() => {
      if (source === 'file') return save(path ? { mode, share, path } : null)
      return save(text.trim() ? { mode, share, text } : null)
    }}>
      <Field label={tr('projects.resourcesAtThisLevel')} detail={mode === 'guide-first'
        ? tr('projects.resourcesAreReadOnDemandTasks')
        : tr('projects.tasksUseThisGuideAndResources')}>
        <Select value={mode} onChange={event => setMode(event.target.value as Guide['mode'])}>
          {agentGuideModes.map(mode => <option value={mode} key={mode}>{agentGuideModeLabels[mode]}</option>)}
        </Select>
      </Field>
      <Field label={tr('projects.guideSource')}>
        <Select value={source} onChange={event => setSource(event.target.value)}>
          <option value="text">{tr('projects.enterText')}</option><option value="file">{tr('projects.workspaceFile')}</option>
        </Select>
      </Field>
      {source === 'file' ? <>
        <div className="directory-address">
          <input className="mono" aria-label={tr('projects.guidePath')} readOnly value={path} placeholder={tr('projects.chooseAMarkdownOrTextFile')} />
          <button type="button" className="button" onClick={() => setPicking(true)}><FolderOpen size={15} />{tr('projects.chooseFile')}</button>
          {path && <button type="button" className="button" onClick={() => setPath('')}>{tr('projects.clear')}</button>}
        </div>
        <p className="caption">{tr('projects.aRelativePathIsSavedTasks')}</p>
      </> : <Field label={tr('projects.guideMarkdown')} detail={guide ? tr('projects.clearTheTextAndSaveTo') : undefined}>
        <textarea rows={12} maxLength={agentGuideTextLimit} value={text} onChange={event => setText(event.target.value)} />
      </Field>}
      <Check checked={share === 'shared'} onChange={value => setShare(value ? 'shared' : 'local')}
        detail={tr('projects.guideSharingHint')}>{tr('projects.guideSharing')}</Check>
    </EditForm>
  </Dialog>
    {picking && <DirectoryPicker fileMode title={tr('projects.chooseGuideFile')} initial={filePickerStart(directory, path)} projectDirectory={directory}
      close={() => setPicking(false)} select={value => {
        if (value.replaceAll('\\', '/') !== filePickerStart(directory, path).replaceAll('\\', '/')) setShare('local')
        setPath(value)
        setPicking(false)
      }} />}
  </>
}
