import { Select } from '../components/Select.tsx'
import { promptLabel, promptVariables } from '../i18n/catalog.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import type { PromptTemplateDefinition, PromptTemplateDetail } from '../../shared/prompt-templates.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { ErrorLine, Field, FoldChevron, message } from '../components/ui.tsx'
import { PromptTemplateEditor, formatPromptBody, promptTemplatePath, sourceDescriptions } from './PromptTemplateEditor.tsx'

export function PromptTemplates({ catalog }: { catalog: Catalog }) {
  const [definitions, setDefinitions] = useState<PromptTemplateDefinition[]>()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState('')
  const [project, setProject] = useState('')
  const [revision, setRevision] = useState(0)
  const projects = catalog.projects.filter(project => !project.archivedAt)
  const available = definitions?.filter(definition => !project || definition.project) ?? []
  const selected = available.find(definition => definition.id === editing) ?? available[0]

  useEffect(() => {
    let active = true
    void request<PromptTemplateDefinition[]>('/prompt-templates').then(result => {
      if (active) setDefinitions(result)
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [])

  return <section className="panel" id="prompt-templates">
    <div className="panel-header"><div><h2>{tr('preferences.promptTemplates')}</h2><p>{tr('preferences.editBuiltInPromptsSetProject')}</p></div></div>
    <div className="preference-fields stack">
      <ErrorLine text={error} />
      {definitions ? <>
        <div className="prompt-template-controls">
          <Field label={tr('preferences.scope')}><Select value={project} onChange={event => {
            if (selected) setEditing(selected.id)
            setProject(event.target.value)
          }}>
            <option value="">{tr('config.global')}</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select></Field>
          <Field label={tr('preferences.promptTemplates')}><Select value={selected?.id ?? ''} disabled={!selected} onChange={event => setEditing(event.target.value)}>
            {!selected && <option value="">{tr('preferences.noTemplates')}</option>}
            {[...new Set(available.map(item => item.group))].map(group => <optgroup label={group === '任务执行' ? tr('run.taskExecution') : group === 'AI 功能' ? tr('config.aiFeatures') : tr('tasks.type')} key={group}>
              {available.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{promptLabel(item)}</option>)}
            </optgroup>)}
          </Select></Field>
          {selected && <OpenPromptTemplate id={selected.id} project={project} onSaved={() => setRevision(value => value + 1)}
            projectName={projects.find(item => item.id === project)?.name} optimizer={catalog.promptOptimizer} />}
        </div>
        {selected && <PromptTemplatePreview key={`${project}:${selected.id}:${revision}`} id={selected.id} project={project} />}
      </> : !error && <p className="caption">{tr('preferences.loadingTemplates')}</p>}
    </div>
  </section>
}

function PromptTemplatePreview({ id, project }: { id: string; project: string }) {
  const [detail, setDetail] = useState<PromptTemplateDetail>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void request<PromptTemplateDetail>(promptTemplatePath(id, project), 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result)
    }).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [id, project])
  return <details className="event-item prompt-template-preview" open>
    <summary className="disclosure-summary">{tr('preferences.previewCurrentTemplate')}
      {detail && <span className="chip prompt-template-source" data-source={detail.effective.source}>{sourceDescriptions[detail.effective.source]}</span>}
      <FoldChevron />
    </summary>
    {!detail ? <div className="prompt-template-content">
      {error ? <ErrorLine text={error} /> : <p className="caption" role="status">{tr('preferences.loadingTemplateText')}</p>}
    </div> : <div className="prompt-template-preview-body">
      <pre tabIndex={0} aria-label={tr('preferences.currentTemplate')}>{formatPromptBody(detail.effective.body, promptVariables(detail.definition.variables))}</pre>
    </div>}
  </details>
}

function OpenPromptTemplate({ id, project, projectName, optimizer, onSaved }: {
  id: string; project: string; projectName?: string; optimizer?: PromptOptimizerSettings; onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Pencil size={15} />{tr('preferences.editPrompt')}</button>
    {open && <PromptTemplateEditor id={id} projectId={project || undefined} projectName={projectName} optimizer={optimizer}
      onSaved={onSaved} close={() => setOpen(false)} />}
  </>
}
