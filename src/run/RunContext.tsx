import { tr } from '../i18n/index.ts'
import { promptContextLabels, projectFields, taskFields, planStatusLabels } from '../i18n/labels.ts'
import { accessReport } from '../../shared/task-quality.ts'

import { useState } from 'react'
import type { PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { PromptTemplateEditor, promptVersionLabel } from '../preferences/PromptTemplateEditor.tsx'
import { request } from '../api.ts'
import { legacyIterationElements, taskElements } from '../../shared/context.ts'
import { canEditTask, isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import type { Attempt, Catalog, ContextDifference, Run } from '../../shared/contracts.ts'
import type { Handoff } from '../../shared/continuations.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import type { AppliedExperience } from '../../shared/project-experiences.ts'
import { AgentPrompt } from './AgentPrompt.tsx'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import { taskGoalValue } from '../tasks/task-goal.ts'
import { ContextScope } from '../tasks/ContextScope.tsx'
import { HandoffSummary } from './Transcript.tsx'
import { AppliedExperiences } from './RunExperiences.tsx'
import { PromptContext } from './PromptContext.tsx'


export function RunContext({ run, stageIndex, sentPrompt, handoff, historical, optimizer, onSaved, difference, catalog, experiences, promptAttempt, trial }: {
  run: Run; stageIndex: number; sentPrompt: string; handoff?: Handoff; historical: boolean; optimizer?: PromptOptimizerSettings; onSaved: (run: Run) => void
  difference?: ContextDifference
  catalog: Catalog
  experiences?: AppliedExperience[]
  promptAttempt?: Attempt
  trial?: (value: PromptTemplateTrial) => Promise<void>
}) {
  const [editingTemplate, setEditingTemplate] = useState('')
  const access = promptAttempt && accessReport(promptAttempt)
  const usedTemplates = [
    { id: promptAttempt?.promptTemplateId, label: tr('run.taskBody') },
    { id: promptAttempt?.promptTemplateId === 'task-test' ? 'test-analysis' : undefined, label: tr('run.testAnalysisInstructions') },
    { id: promptAttempt?.systemPrompt ? 'api-agent' : undefined, label: tr('run.apiAgentInstructions') },
  ].flatMap(item => {
    const version = item.id && promptAttempt?.promptTemplates?.[item.id]
    return version && item.id ? [{ ...item, id: item.id, version }] : []
  })
  const editing = usedTemplates.find(item => item.id === editingTemplate)
  const editable = !historical && canEditTask(run)
    && !catalog.iterations.some(iteration => iteration.id === run.iteration?.id && iteration.archivedAt)
    && !catalog.projects.some(project => project.id === run.project.id && project.archivedAt)
  const latestProject = editable && catalog.projects.find(project => project.id === run.project.id)
  const latestIteration = editable && catalog.iterations.find(iteration => iteration.id === run.iteration?.id && iteration.projectId === run.project.id)
  const hasLatest = latestProject && (!run.iteration || latestIteration)
  const project = hasLatest ? { ...latestProject, directory: run.workspaceDirectory ?? latestProject.directory } : run.project
  const iteration = hasLatest ? latestIteration || undefined : run.iteration
  const resources = hasLatest ? taskElements(catalog.resources, project.id, iteration?.id) : run.resources
  const projectRoute = `#/projects/${encodeURIComponent(run.project.id)}`
  const projectResources = resources.filter(resource => !resource.iterationId).map(resource => resource.name)
  const iterationResources = resources.filter(resource => !!resource.iterationId).map(resource => resource.name)
  return <section className="run-context">
    <div className="action-row">
      <a className="button compact" href={`${projectRoute}?section=elements`}>{tr('run.openProjectResources')}</a>
      {run.iteration && <a className="button compact" href={`${projectRoute}/iterations/${encodeURIComponent(run.iteration.id)}?section=elements`}>{tr('run.openIterationResources')}</a>}
    </div>
    {editable && run.stages[stageIndex]?.engine && <AgentPrompt key={run.revision ?? 0} run={run} stageIndex={stageIndex} optimizer={optimizer} onSaved={onSaved}
      contextVersion={difference?.version} />}
    {!historical && <ContextScope project={project} iteration={iteration} resources={resources} task={run}
      stages={run.stages.filter(stage => stage.engine).map(stage => ({ ...stage, api: isApiExecutor(stage.engine!) }))} />}
    {difference?.unavailable && <p className="caption">{difference.unavailable}</p>}
    {!!difference?.changes.length && <details className="event-item" open><summary>{tr('run.contextChangedSinceSaving')} {difference.changes.length} {tr('experiences.items')}</summary>
      <div className="scope-body"><p className="caption">{tr('run.theLatestContextWillBeUsed')}</p>
        {difference.changes.map(({ kind, label, before, after }, index) => <details className="resource-detail" key={index}>
        <summary>{{ added: tr('run.added'), removed: tr('config.remove'), updated: tr('run.update') }[kind]} · {label}</summary>
        <div className="form-columns">
          {before && <div><span className="caption">{tr('run.whenSaved')}</span><pre>{before}</pre></div>}
          {after && <div><span className="caption">{tr('run.current')}</span><pre>{after}</pre></div>}
        </div>
      </details>)}
        {run.stages.some(stage => stage.promptOverride) && <p className="caption">{tr('run.customPromptWarning')}</p>}</div>
    </details>}
    {run.savedContext && <details className="event-item"><summary>{tr('run.originalContext')}</summary><div className="scope-body">
      <p>{run.savedContext.project.name}{run.savedContext.iteration && ` / ${run.savedContext.iteration.name}`}</p>
      <p className="mono path">{run.savedContext.project.directory}</p>
      <pre>{JSON.stringify({ 项目背景: run.savedContext.project.context, 项目说明: run.savedContext.project.description,
        项目指引: run.savedContext.project.agentGuide, 迭代说明: run.savedContext.iteration?.description,
        迭代指引: run.savedContext.iteration?.agentGuide, 要素: run.savedContext.resources.map(({ name, value, prompt }) => ({ name, value, prompt })) }, null, 2)}</pre>
    </div></details>}
    {!!experiences?.length && <AppliedExperiences runId={run.id} entries={experiences} allowFeedback={terminalStatuses.has(run.status)} />}
    {promptAttempt?.experienceSkips && <details className="event-item"><summary>{tr('run.whyOtherMemoriesWereSkipped')}</summary>
      <div className="scope-body">{Object.entries(promptAttempt.experienceSkips).map(([reason, count]) =>
        <p key={reason}>{reason} · {count} {tr('experiences.entries')}</p>)}</div>
    </details>}
    {sentPrompt && usedTemplates.length > 0 && <div className="action-row">
      {usedTemplates.map(({ id, label, version }) => <button key={id} type="button" className="button compact"
        onClick={() => setEditingTemplate(id)}>{tr('run.improve')}{label} · {promptVersionLabel(version)}</button>)}
    </div>}
    {sentPrompt && editing && <PromptTemplateEditor key={editing.id + ':' + promptAttempt?.number} id={editing.id}
      projectId={catalog.projects.some(project => project.id === run.project.id && !project.archivedAt) ? run.project.id : undefined}
      projectName={run.project.name} version={editing.version} output={promptAttempt?.output} optimizer={optimizer}
      renderForAttempt={async body => (await request<{ text: string }>(`/runs/${encodeURIComponent(run.id)}/preview-template`, 'POST', {
        stage: stageIndex, attempt: promptAttempt!.number, templateId: editing.id, body,
      })).text}
      close={() => setEditingTemplate('')} trial={trial && promptAttempt ? async body => {
        await trial({ id: editing.id, body, attempt: promptAttempt.number, revision: run.revision ?? 0 })
        setEditingTemplate('')
      } : undefined} />}
    {sentPrompt && promptAttempt?.systemPrompt && <details className="event-item"><summary>{tr('run.apiSystemInstructions')}</summary>
      <pre>{promptAttempt.systemPrompt}</pre></details>}
    {!!access?.length && <details className="event-item">
      <summary>{tr('run.resourceReads')} {access.filter(row => row.item.critical && !row.hasBody).length} {tr('run.missingKeyReads')}</summary>
      <p className="caption">{tr('run.readHistoryHint')}</p>
      {access.map(({ item, reads }) => <div key={item.id}>
        <strong>{item.critical && tr('run.keyResources') + ' '}{item.label}</strong> · {promptContextLabels[item.status]}
        {reads.length ? reads.map(row => <p className="caption" key={row.channel}>
          {row.channel === 'tool' ? tr('run.providerTools') : tr('run.resourceLinks')} {tr('run.content')} {row.body} {tr('run.pathsOrDirectories')} {row.reference} {tr('run.failed')} {row.failed} {tr('experiences.times')} {!!row.pages.length && ' ' + tr('run.pages') + ' ' + row.pages.join('、')}
        </p>) : <p className="caption">{tr('run.noDetailRequests')}</p>}
      </div>)}
    </details>}
    {promptAttempt?.promptContext && <PromptContext runId={run.id} stage={stageIndex}
      preview={promptAttempt.promptContext.preview} submitted={promptAttempt.promptContext.submitted} />}
    {sentPrompt && <details className="event-item" open={historical || undefined}><summary>{tr('run.promptSentToAgent')}</summary><pre>{sentPrompt}</pre></details>}
    {handoff && <HandoffSummary handoff={handoff} />}
    {!sentPrompt && (run.stages[stageIndex]?.engine
      ? !editable && <p className="caption">{tr('run.noAgentPromptRecorded')}</p>
      : <p className="caption">{tr('run.thisStageOnlyRunsTestsChoose')}</p>)}
    {!historical && <dl className="project-facts">
      <div><dt>{tr('tasks.taskGoal')}</dt><dd><RichTextContent value={run.goal || run.goalImages?.length ? taskGoalValue(run) : { text: run.title, images: [] }} /></dd></div>
      {!run.iteration && run.dueDate && <div><dt>{tr('run.dueDate')}</dt><dd>{run.dueDate}</dd></div>}
      {run.taskPlan?.startDate && run.taskPlan.startDate !== run.dueDate && <div><dt>{tr('projects.startDate')}</dt><dd>{run.taskPlan.startDate}</dd></div>}
      {run.taskPlan?.status && <div><dt>{tr('projects.scheduleStatus')}</dt><dd>{planStatusLabels[run.taskPlan.status]}</dd></div>}
      {run.taskPlan?.notes && <div><dt>{tr('projects.notes')}</dt><dd>{run.taskPlan.notes}</dd></div>}
      {run.taskPlan?.postponementNote && <div><dt>{tr('components.delayReason')}</dt><dd>{run.taskPlan.postponementNote}</dd></div>}
      <div><dt>{tr('run.workingDirectory')}</dt><dd className="mono path">{project.directory}</dd></div>
      {project.description && <div><dt>{tr('projects.description')}</dt><dd>{project.description}</dd></div>}
      {projectFields.map(({ key, label }) => project.context?.[key]?.trim() && <div key={key}><dt>{label}</dt><dd>{project.context[key]}</dd></div>)}
      {projectResources.length > 0 && <div><dt>{tr('projects.projectResources')}</dt><dd>{projectResources.join('、')}</dd></div>}
      {iteration?.description && <div><dt>{tr('run.iterationDescription')}</dt><dd>{iteration.description}</dd></div>}
      {legacyIterationElements(iteration).map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      {iterationResources.length > 0 && <div><dt>{tr('projects.iterationResources')}</dt><dd>{iterationResources.join('、')}</dd></div>}
      {taskFields.map(({ key, label }) => run.details?.[key]?.trim() && <div key={`task-${key}`}><dt>{label}</dt><dd>{run.details[key]}</dd></div>)}
      {run.brief.trim() && <div><dt>{tr('tasks.otherDetails')}</dt><dd>{run.brief}</dd></div>}
    </dl>}
  </section>
}
