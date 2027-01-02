import { pipelineLabel } from '../i18n/catalog.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Braces, FlaskConical, GitFork, ListChecks, Plus, Search, Trash2, Wrench } from 'lucide-react'
import type { Stage, Template } from '../../shared/contracts.ts'
import { Check, CommandFields, Empty, Field, SectionHeading, executorSelectOptions } from '../components/ui.tsx'
import { Select } from '../components/Select.tsx'
import type { SelectItem } from '../components/Select.tsx'
import { ScopePath } from '../components/ScopePath.tsx'
import { Editor, ItemActions, blankStage, commandOrNull, modes, remove } from '../components/config.tsx'
import type { Props } from '../components/config.tsx'

function StageIcon({ stage }: { stage: Stage }) {
  if (stage.kind === 'test') return <FlaskConical size={15} aria-hidden="true" />
  if (stage.mode === 'ask') return <Search size={15} aria-hidden="true" />
  if (stage.mode === 'plan') return <ListChecks size={15} aria-hidden="true" />
  if (stage.mode === 'agent') return <Wrench size={15} aria-hidden="true" />
  return <Braces size={15} aria-hidden="true" />
}

function stageTone(stage: Stage) {
  return stage.kind === 'test' ? 'test' : stage.mode || 'default'
}

export function TemplatesView({ catalog, refresh, editId }: Props & { editId?: string }) {
  const [edit, setEdit] = useState<Template | null>(() => catalog.templates.find(template => template.id === editId) ?? null)
  const [focusStage, setFocusStage] = useState<number | null>(null)
  const stageRefs = useRef<(HTMLFieldSetElement | null)[]>([])
  const create = () => { setFocusStage(null); setEdit({ id: '', name: '', description: '', stages: [{ ...blankStage }] }) }
  const openEditor = (template: Template, stageIndex: number | null) => { setFocusStage(stageIndex); setEdit(template) }
  const closeEditor = () => { setFocusStage(null); setEdit(null) }
  const executorOptions: SelectItem[] = [{ value: '', label: tr('config.useTaskSettings') }, ...executorSelectOptions(catalog)]
  useEffect(() => {
    if (!edit || focusStage === null) return
    const fieldset = stageRefs.current[focusStage]
    if (!fieldset) return
    fieldset.scrollIntoView({ block: 'center' })
    fieldset.querySelector('input')?.focus({ preventScroll: true })
  }, [edit, focusStage])
  function changeStage(index: number, patch: Partial<Stage>) {
    setEdit(current => current && { ...current, stages: current.stages.map((stage, i) => i === index ? { ...stage, ...patch } : stage) })
  }
  function moveStage(index: number, step: number) {
    if (!edit) return
    const stages = [...edit.stages]
    const other = index + step
    if (other < 0 || other >= stages.length) return
    const [stage] = stages.splice(index, 1)
    stages.splice(other, 0, stage)
    setEdit({ ...edit, stages })
  }
  return <>
    <SectionHeading title={tr('common.pipelines')} description={tr('config.pipelineDescription')}><button className="button primary" onClick={create}><Plus size={17} />{tr('config.newTemplate')}</button></SectionHeading>
    <div className="template-list">
      {catalog.templates.map(template => <section className="panel template-card quiet-actions" key={template.id}>
        <div className="panel-header"><div className="template-heading"><h2>{pipelineLabel(template.id, template.name)}</h2>{template.description && <p>{pipelineLabel(template.id, template.description, 'summary')}</p>}</div>
          <ItemActions name={pipelineLabel(template.id, template.name)} onEdit={() => openEditor(template, null)} onDelete={() => remove('templates', template.id, refresh)} /></div>
        <div className="template-flow">{template.stages.map((stage, index) => {
          const label = pipelineLabel(template.id, stage.name, index)
          return <button type="button" className="template-step" data-tone={stageTone(stage)} key={index}
            title={tr('config.editHint', { name: label })} aria-label={tr('common.edit', { name: label })} onClick={() => openEditor(template, index)}>
            <div className="list-icon"><StageIcon stage={stage} /></div>
            <div className="template-step-body">
              <strong>{label}</strong>
              <div className="template-step-meta">
                <small>{stage.kind === 'test' ? tr('projects.testCommand') : stage.mode ? modes[stage.mode] : tr('config.useEngineMode')}</small>
                {index < template.stages.length - 1 && (stage.advance === 'manual'
                  ? <span className="template-gate template-gate--manual">{tr('config.manualApproval')}</span>
                  : <span className="template-gate">{tr('config.continueAutomatically')}</span>)}
              </div>
            </div>
            {index < template.stages.length - 1 && <ArrowRight size={15} className="flow-arrow" aria-hidden="true" />}
          </button>
        })}</div>
      </section>)}
      {!catalog.templates.length && <section className="panel"><Empty icon={GitFork} title={tr('config.noPipelineTemplates')} action={<button className="button" onClick={create}>{tr('config.newTemplate')}</button>} /></section>}
    </div>
    {edit && <Editor kind="templates" value={edit} close={closeEditor} refresh={refresh} title={edit.id ? tr('config.editPipeline') : tr('config.newPipeline')} wide
      prepare={() => ({ ...edit, stages: edit.stages.map(stage => ({ ...stage, testCommand: stage.kind === 'test' || stage.acceptance === 'test' ? commandOrNull(stage.testCommand) : null,
        acceptance: stage.kind === 'agent' ? stage.acceptance : undefined, delegate: stage.kind === 'agent' ? stage.delegate : undefined })) })}>
      <Field label={tr('config.templateName')}><input required value={edit.name} onChange={event => setEdit({ ...edit, name: event.target.value })} /></Field>
      <Field label={tr('config.description')}><input value={edit.description} onChange={event => setEdit({ ...edit, description: event.target.value })} /></Field>
      {edit.stages.map((stage, index) => <fieldset className={`stage-editor${focusStage === index ? ' is-target' : ''}`} key={index}
        ref={element => { stageRefs.current[index] = element }}>
        <legend>{tr('config.stage')} {index + 1}</legend>
        <div className="stage-toolbar"><div className="caption">{stage.name || tr('config.untitledStage')}</div><div className="item-actions">
          <button className="icon-button" type="button" title={tr('config.moveUp')} aria-label={tr('config.moveUpLabel', { name: index + 1 })} disabled={!index} onClick={() => moveStage(index, -1)}><ArrowUp size={15} /></button>
          <button className="icon-button" type="button" title={tr('config.moveDown')} aria-label={tr('config.moveDownLabel', { name: index + 1 })} disabled={index === edit.stages.length - 1} onClick={() => moveStage(index, 1)}><ArrowDown size={15} /></button>
          <button className="icon-button danger-icon" type="button" aria-label={tr('config.removeStage', { name: index + 1 })} disabled={edit.stages.length === 1} onClick={() => setEdit({ ...edit, stages: edit.stages.filter((_, i) => i !== index) })}><Trash2 size={15} /></button>
        </div></div>
        <div className="form-columns"><Field label={tr('config.stageName')}><input required value={stage.name} onChange={event => changeStage(index, { name: event.target.value })} /></Field>
          <Field label={tr('config.type')}><Select value={stage.kind} onChange={event => changeStage(index, { kind: event.target.value as Stage['kind'] })}><option value="agent">Agent</option><option value="test">{tr('projects.testCommand')}</option></Select></Field></div>
        {stage.kind === 'test' && <><CommandFields value={stage.testCommand} onChange={testCommand => changeStage(index, { testCommand })} />
          <p className="caption">{tr('config.leaveBlankForTheProjectTest')}</p><Check checked={stage.analyzeTest} onChange={analyzeTest => changeStage(index, { analyzeTest })}>{tr('config.askAReadOnlyAgentTo')}</Check></>}
        {stage.kind === 'agent' && <Field label={tr('config.stageVerification')}><Select value={stage.acceptance ?? ''} onChange={event => changeStage(index,
          { acceptance: (event.target.value || undefined) as Stage['acceptance'] })}>
          <option value="">{tr('tasks.manualReview')}</option><option value="changes">{tr('tasks.checkFileChanges')}</option><option value="test">{tr('config.runTestCommand')}</option>
        </Select></Field>}
        {stage.kind === 'agent' && stage.acceptance === 'test' && <><CommandFields value={stage.testCommand}
          onChange={testCommand => changeStage(index, { testCommand })} /><p className="caption">{tr('config.leaveBlankForTheProjectTest')}</p></>}
        {(stage.kind === 'agent' || stage.analyzeTest) && <>
          <div className="form-columns"><Field label={tr('tasks.executor')}><Select value={stage.engineId} options={executorOptions}
            onValueChange={value => changeStage(index, { engineId: value })} /></Field>{stage.kind === 'agent' && <Field label={tr('config.runMode')}><Select value={stage.mode} onChange={event => changeStage(index, { mode: event.target.value as Stage['mode'] })}>
            <option value="">{tr('config.useEngineSettings')}</option>{Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select></Field>}</div>
          {stage.kind === 'agent' && <Check checked={stage.delegate === true} onChange={checked => changeStage(index, { delegate: checked ? true : undefined })}>
            {tr('config.delegateSubagents')} </Check>}
          <Field label={tr('config.stagePrompt')}><textarea rows={3} value={stage.prompt} onChange={event => changeStage(index, { prompt: event.target.value })} /></Field>
          <Check checked={stage.allResources} onChange={allResources => changeStage(index, { allResources })}>{tr('config.useAllResourcesFromThisProject')}</Check>
          {!stage.allResources && <div className="resource-options">{catalog.resources.length ? catalog.resources.map(resource => <Check key={resource.id} checked={stage.resourceIds.includes(resource.id)} onChange={checked =>
            changeStage(index, { resourceIds: checked ? [...stage.resourceIds, resource.id] : stage.resourceIds.filter(id => id !== resource.id) })}>
            <ScopePath items={[catalog.projects.find(project => project.id === resource.projectId)?.name, catalog.iterations.find(item => item.id === resource.iterationId)?.name, resource.name]} />
          </Check>) : <p className="caption">{tr('config.noResourcesAvailable')}</p>}</div>}
        </>}
        <Field label={tr('config.nextStage')}><Select value={stage.advance} onChange={event => changeStage(index, { advance: event.target.value as Stage['advance'] })}><option value="auto">{tr('config.continueOnSuccess')}</option><option value="manual">{tr('config.waitForApproval')}</option></Select></Field>
      </fieldset>)}
      <button type="button" className="button" disabled={edit.stages.length >= 25} onClick={() => setEdit({ ...edit, stages: [...edit.stages, { ...blankStage }] })}><Plus size={15} />{tr('config.addStage')}</button>
    </Editor>}
  </>
}
