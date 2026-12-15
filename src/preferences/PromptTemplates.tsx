import { useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import type { PromptTemplateDefinition, PromptTemplateDetail } from '../../shared/prompt-templates.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { ErrorLine, Field, message } from '../components/ui.tsx'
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
    <div className="panel-header"><div><h2>提示词模板</h2><p>编辑内置提示词，为特定项目设置版本，或恢复已保存的版本。</p></div></div>
    <div className="preference-fields stack">
      <ErrorLine text={error} />
      {definitions ? <>
        <div className="prompt-template-controls">
          <Field label="配置范围"><select value={project} onChange={event => {
            if (selected) setEditing(selected.id)
            setProject(event.target.value)
          }}>
            <option value="">全局</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
          <Field label="提示词模板"><select value={selected?.id ?? ''} disabled={!selected} onChange={event => setEditing(event.target.value)}>
            {!selected && <option value="">没有可用模板</option>}
            {[...new Set(available.map(item => item.group))].map(group => <optgroup label={group} key={group}>
              {available.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </optgroup>)}
          </select></Field>
          {selected && <OpenPromptTemplate id={selected.id} project={project} onSaved={() => setRevision(value => value + 1)}
            projectName={projects.find(item => item.id === project)?.name} optimizer={catalog.promptOptimizer} />}
        </div>
        {selected && <details className="event-item" open>
          <summary>当前模板预览</summary>
          <PromptTemplatePreview key={`${project}:${selected.id}:${revision}`} id={selected.id} project={project} />
        </details>}
      </> : !error && <p className="caption">正在读取提示词模板…</p>}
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
  if (!detail) return <div className="prompt-template-content">
    {error ? <ErrorLine text={error} /> : <p className="caption" role="status">正在读取模板正文…</p>}
  </div>
  return <>
    <p className="caption prompt-template-content">当前使用{sourceDescriptions[detail.effective.source]}提示词</p>
    <pre tabIndex={0} aria-label="当前模板正文">{formatPromptBody(detail.effective.body, detail.definition.variables)}</pre>
  </>
}

function OpenPromptTemplate({ id, project, projectName, optimizer, onSaved }: {
  id: string; project: string; projectName?: string; optimizer?: PromptOptimizerSettings; onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Pencil size={15} />编辑提示词</button>
    {open && <PromptTemplateEditor id={id} projectId={project || undefined} projectName={projectName} optimizer={optimizer}
      onSaved={onSaved} close={() => setOpen(false)} />}
  </>
}
