import { projectFields, taskFields, taskTypeDefinition } from '../i18n/labels.ts'
import { pipelineLabel } from '../i18n/catalog.ts'
import { tr } from '../i18n/index.ts'
import { preferredReadOnlyEngine, readOnlyOptions, readOnlyWarning } from '../i18n/read-only.ts'
import { providesStrongIsolation } from '../../shared/strong-isolation.ts'
import { reviewSuggestions } from '../../shared/review-suggestions.ts'
import { excludedReference } from './task-preparation.ts'
import { ChecklistDraft, GoalComparison, preparationNotes } from './Preparation.tsx'
import { HistoryReferences } from './HistoryReferences.tsx'
import { DraftContextPreview } from './DraftContextPreview.tsx'
import { draftPrefix, restoreText } from './task-draft.ts'
import { useTaskDraft } from './useTaskDraft.tsx'
import { useEffect, useState } from 'react'
import { Folder, Plus, Sparkles, X } from 'lucide-react'
import { explicitTaskTitle, taskElements } from '../../shared/context.ts'
import { agentGuides } from '../../shared/agent-guides.ts'
import { resourceIssues } from '../../shared/facts.ts'
import { resourceIssueText } from '../i18n/labels.ts'
import type { Catalog, ContextDifference, Dispatch, Iteration, Project, Resource, Run } from '../../shared/contracts.ts'
import { ResourceEditor } from '../projects/ResourceEditor.tsx'
import type { ApprovalMode } from '../../shared/engines.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { maxOptimizationInput } from '../../shared/prompt-optimizer.ts'
import { maxReviewItems, maxReviewRequirement } from '../../shared/task-review.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import { request } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { DeliveryShortcuts } from '../plans/DeliveryShortcuts.tsx'
import { ContextScope } from './ContextScope.tsx'
import { ContextDifferenceView } from '../run/ContextDifferenceView.tsx'
import { LaunchCheck, LaunchSettingsLinks } from './LaunchCheck.tsx'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import { effectiveInstructionChoices } from '../rich-text/skill-readability.ts'
import { taskGoalPayload, taskGoalPreview, taskGoalValue } from './task-goal.ts'
import { ApprovalOptions, Check, Dialog, DisclosureSummary, EditForm, ErrorLine, Field, FoldChevron, executorSelectOptions, hasExecutor, message, TaskTypeOptions } from '../components/ui.tsx'
import { EngineLogo } from '../components/BrandLogo.tsx'
import { Select } from '../components/Select.tsx'
import type { SelectItem } from '../components/Select.tsx'
import { ScopePath } from '../components/ScopePath.tsx'
import { planDateError } from '../i18n/plan-validation.ts'
import { localPlanDate, taskPlanDates } from '../../shared/plans.ts'

export function TaskDialog({ collaborationSource, project, iteration: defaultIteration, workspaceDirectory, chooseProjectScope, run, catalog, preferences, refresh, close, onStart }: {
  project: Project; iteration?: Iteration; catalog: Catalog; preferences: Preferences; refresh: () => Promise<void>; close: () => void; onStart: (run: Run) => void
  collaborationSource?:Dispatch['collaborationSource']
  workspaceDirectory?: string; chooseProjectScope?: boolean; run?: Run
}) {
  const runEngine = run?.stages.find(stage => stage.engine)?.engine?.id
  const [goal, setGoal] = useState(() => taskGoalValue(run))
  const [reviewItems, setReviewItems] = useState<ReviewItem[]>(() => run?.reviewItems?.map(({ id, text, resourceId }) => ({ id, text, resourceId })) ?? [])
  const preferredEngine = runEngine ?? preferences.defaultEngineId
  const knownType = run?.taskType && taskTypeDefinition(run.taskType) ? run.taskType : ''
  const [form, setForm] = useState<Dispatch>(() => ({ requestId: run?.id ?? crypto.randomUUID(), projectId: project.id,
    iterationId: defaultIteration?.id ?? (chooseProjectScope ? null : undefined), brief: run?.brief ?? '',
    workspaceDirectory, title: run && explicitTaskTitle(run), dueDate: run?.dueDate, planStartDate: run?.taskPlan?.startDate ?? run?.dueDate,
    details: run?.details, readOnly: run?.readOnly, strongIsolation: run?.strongIsolation, approvalMode: run?.readOnly ? undefined : run?.approvalMode, engineId: hasExecutor(catalog, preferredEngine) ? preferredEngine : '',
    apiFiles: run?.apiFiles, apiExcluded: run?.apiExcluded, extraResourceIds: run?.extraResourceIds, acceptance: run?.stages[0]?.acceptance,
    templateId: run?.templateId ?? catalog.templates.find(template => template.name === run?.templateName)?.id }))
  const [type, setType] = useState<string>(run ? knownType || (run.taskType ? 'custom' : '') : preferences.defaultTaskType)
  const suggestions = run?.continuation?.reviewItemId ? [] : reviewSuggestions(goal.text, form.details, reviewItems, key => tr(`tasks.${key}`))
  const reviewCount = reviewItems.filter(item => item.text.trim()).length
  const additionalFilled = [...taskFields.map(({ key }) => form.details?.[key]), form.brief].filter(value => value?.trim()).length
  const optimizer = catalog.promptOptimizer?.enabled ? catalog.promptOptimizer : undefined
  const [customType, setCustomType] = useState(run?.taskType && !knownType ? run.taskType : '')
  const [optimizing, setOptimizing] = useState(false)
  const [optimization, setOptimization] = useState<{ original: string; goal: string } | null>(null)
  const [optimizationError, setOptimizationError] = useState('')
  const [showLaunchSettings, setShowLaunchSettings] = useState(false)
  const [editingResource, setEditingResource] = useState<Resource>()
  const [difference, setDifference] = useState<ContextDifference>()
  const iteration = form.iterationId ? defaultIteration : undefined
  const resources = taskElements(catalog.resources, project.id, iteration?.id)
  const basisOptions = resources.slice().sort((a, b) => Number(!!(b.critical || b.factStatus)) - Number(!!(a.critical || a.factStatus)))
  const elements = resources.length
  const readOnly = run?.continuation?.write ? false : !!(form.readOnly || (run?.continuation && run.readOnly))
  const choices = readOnlyOptions(catalog.engines, project, form)
  const [regularEngine, setRegularEngine] = useState<string>()
  const selected = choices.find(({ engine, reason }) => !reason && engine.id === form.engineId)?.engine
  const readEngine = readOnly ? selected : undefined
  const warning = readOnlyWarning(readEngine)
  function toggleReadOnly(value: boolean) {
    if (value) setRegularEngine(form.engineId)
    const preferred = preferredReadOnlyEngine(catalog.engines, selected)
    setForm({ ...form, readOnly: value,
      approvalMode: !value && run?.readOnly ? 'manual' : form.approvalMode,
      engineId: value ? preferred?.id ?? '' : regularEngine ?? form.engineId })
  }
  const execution = readOnly ? {
    readOnly: true, engineId: readEngine?.id ?? '', templateId: undefined, acceptance: undefined,
    approvalMode: 'auto-deny' as const, extraResourceIds: undefined, strongIsolation: form.strongIsolation,
  } : { readOnly: false, engineId: form.engineId ?? '', templateId: form.templateId, acceptance: form.acceptance,
    approvalMode: form.approvalMode, extraResourceIds: form.extraResourceIds, strongIsolation: form.strongIsolation }
  const displayedEngine = readOnly ? readEngine : choices.find(({ engine }) => engine.id === execution.engineId)?.engine
  const executorLabel = displayedEngine?.name ?? (readOnly ? tr('tasks.chooseAnExecutor') : tr('tasks.chooseAutomatically'))
  const executorOptions: SelectItem[] = readOnly
    ? [
        { value: '', label: tr('tasks.chooseAReadOnlyExecutor'), disabled: true },
        ...choices.map(({ engine, reason, warning }) => ({
          value: engine.id,
          label: engine.name + (reason ? ' · ' + reason : warning ? ' ' + tr('tasks.readOnlyAccessNotGuaranteed') : ''),
          icon: <EngineLogo provider={engine.provider} size={15} />,
          disabled: !!reason,
        })),
      ]
    : [{ value: '', label: tr('tasks.chooseAutomatically') }, ...executorSelectOptions(catalog)]
  const template = catalog.templates.find(item => item.id === execution.templateId)
  const defaultId = execution.engineId || (readOnly ? '' : preferredEngine)
  const stages = template ? template.stages.filter(stage => stage.kind === 'agent' || stage.analyzeTest)
    .map(stage => ({ ...stage, api: (stage.engineId || defaultId).startsWith('api:') }))
    : [{ name: tr('run.taskExecution'), allResources: !readOnly, resourceIds: [], api: defaultId.startsWith('api:') }]
  const instructionChoices = effectiveInstructionChoices(catalog.instructions, catalog.skills, project, {
    engine: selected, apiFiles: form.apiFiles, directory: workspaceDirectory ?? project.directory,
    assumeLocal: !selected && !execution.engineId && !stages.some(stage => stage.api),
  })
  const hasProjectNotes = !!project.description.trim() || projectFields.some(({ key }) => project.context?.[key]?.trim())
  const projectResources = resources.filter(resource => !resource.iterationId)
  const iterationResources = resources.filter(resource => !!resource.iterationId)
  const guideList = agentGuides({ project, iteration })
  const hasGuide = !!guideList.length
  const issues = resourceIssues(resources).filter(issue => issue.code !== 'missing_classification')
  const projectEditable = !project.archivedAt
  const iterationEditable = !!iteration && !iteration.archivedAt
  const summaryParts = readOnly ? [tr('tasks.readOnlyTasksUseProjectContext')] : [
    project.name,
    ...(iteration ? [iteration.name] : []),
    ...(hasProjectNotes ? [tr('tasks.inheritedProjectContext')] : []),
    ...(projectResources.length ? [tr('tasks.projectResourcesCount', { count: projectResources.length })] : []),
    ...(iterationResources.length ? [tr('tasks.iterationResourcesCount', { count: iterationResources.length })] : []),
    ...(hasGuide ? [tr('tasks.guideCount', { count: guideList.length })] : []),
    ...(issues.length ? [tr('tasks.issueCount', { count: issues.length })] : []),
  ]
  const emptyScope = !readOnly && !hasProjectNotes && !projectResources.length && !iterationResources.length && !hasGuide && !iteration?.description.trim()
  if (emptyScope) summaryParts.push(tr('tasks.theAgentWillExploreTheWorking'))
  if (run) summaryParts.push(tr('tasks.savedTaskUsesLatestContext'))
  const hasContext = elements > 0 || hasProjectNotes || !!iteration?.description.trim() || hasGuide || stages.some(stage => stage.api) || !!form.templateId
  function newResource(level: 'project' | 'iteration'): Resource {
    return { id: '', projectId: project.id, iterationId: level === 'iteration' ? iteration?.id : undefined, name: '', category: '需求', kind: 'text',
      value: '', prompt: '', fetch: false, accountId: '' }
  }
  useEffect(() => {
    if (!run?.id || run.status !== 'saved') { setDifference(undefined); return }
    setDifference(undefined)
    let disposed = false
    let sequence = 0
    const stop = pollVisible(async signal => {
      const current = ++sequence
      try {
        const value = await request<ContextDifference>(`/runs/${encodeURIComponent(run.id)}/context-difference`, 'GET', undefined, signal, 15_000)
        if (!disposed && !signal.aborted && current === sequence) setDifference(value)
      } catch (error) {
        if (disposed || signal.aborted || current !== sequence) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        setDifference({ changes: [], unavailable: message(error) })
      }
    }, 0, 5000, ['catalog', 'experiences', 'runs'], 5000)
    return () => {
      disposed = true
      sequence++
      stop()
    }
  }, [run?.id, run?.status, run?.revision, project.id, form.iterationId, execution.templateId])
  if (run && difference?.changes.length) summaryParts.push(tr('tasks.savedContextChanged', { count: difference.changes.length }))
  const scopeActions = {
    project: projectEditable && <button type="button" className="button compact" onClick={() => setEditingResource(newResource('project'))}>{tr('tasks.addProjectResource')}</button>,
    iteration: iterationEditable && <button type="button" className="button compact" onClick={() => setEditingResource(newResource('iteration'))}>{tr('tasks.addIterationResource')}</button>,
  }
  const launchInput = { requestId: form.requestId, projectId: form.projectId, iterationId: form.iterationId, workspaceDirectory,
    ...execution, taskType: type === 'custom' ? customType : type,
    apiFiles: form.apiFiles, apiExcluded: form.apiExcluded }
  const canReference = project.historyAccess !== 'off' && !collaborationSource && !run?.collaboration && !run?.continuation
  const notes = preparationNotes({ goal: goal.text, readOnly, canReference, references: form.details?.references,
    automaticTest: template ? template.stages.some(stage => stage.kind === 'test' || stage.acceptance === 'test') : execution.acceptance === 'test',
    excludedName: !run && !readOnly ? excludedReference(goal.text, resources, { project, iteration }, stages, launchInput) : undefined,
    missingReference: reviewItems.some(item => item.resourceId && !resources.some(resource => resource.id === item.resourceId)),
    protectionCandidate: reviewItems.length < maxReviewItems && suggestions.some(item => item.source === '原文' &&
      /保留|兼容|不得|不影响|不要影响|禁止|preserve|do not affect/i.test(item.text)),
  })
  const showSchedule = !form.iterationId && !run?.continuation
  const previousDates = run?.dueDate ? taskPlanDates(run.taskPlan?.startDate, run.dueDate) : undefined
  const today = localPlanDate()
  const scheduleError = showSchedule && (form.dueDate
    ? planDateError(taskPlanDates(form.planStartDate, form.dueDate))
    : form.planStartDate ? tr('tasks.enterADueDate') : '')

  const { requestId, projectId, iterationId, workspaceDirectory: directory, ...settings } = form
  const draft = useTaskDraft(draftPrefix(preferences.dataDirectory, projectId, iterationId, directory, run?.id),
    { text: goal.text, settings, reviewItems, type, customType }, (saved, initial) => {
      setGoal(current => ({ ...current, text: restoreText(initial.text, current.text, saved.text) }))
      if (saved.settings) {
        const restored = { ...saved.settings }
        if (restored.engineId && !hasExecutor(catalog, restored.engineId)) restored.engineId = form.engineId
        if (restored.templateId && !catalog.templates.some(item => item.id === restored.templateId)) restored.templateId = form.templateId
        const details = { ...restored.details }
        for (const { key } of taskFields) {
          if (form.details?.[key] !== initial.settings?.details?.[key]) details[key] = form.details?.[key]
        }
        const initialSettings = initial.settings
        const edited = Object.entries(settings).filter(([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(initialSettings?.[key as keyof NonNullable<typeof initialSettings>]))
        setForm({ ...restored, ...Object.fromEntries(edited), details, projectId, iterationId, workspaceDirectory: directory, requestId })
      }
      if (type === initial.type && saved.type !== undefined) setType(saved.type)
      if (customType === initial.customType && saved.customType !== undefined) setCustomType(saved.customType)
      if (!run?.continuation?.reviewItemId && saved.reviewItems && JSON.stringify(reviewItems) === JSON.stringify(initial.reviewItems)) {
        setReviewItems(saved.reviewItems)
      }
    })

  async function optimize() {
    const original = goal.text
    setOptimizing(true)
    setOptimization(null)
    setOptimizationError('')
    try {
      const { goal } = await request<{ goal: string }>('/prompt-optimizer', 'POST', {
        goal: original, projectId: project.id, taskType: type === 'custom' ? customType : type, executorId: catalog.promptOptimizer?.executorId,
      })
      setOptimization({ original, goal })
    } catch (error) { setOptimizationError(message(error)) }
    finally { setOptimizing(false) }
  }

  async function submit(start: boolean) {
    setShowLaunchSettings(false)
    if (scheduleError) throw new Error(scheduleError)
    if (type === 'custom' && !customType.trim()) throw new Error(tr('tasks.enterACustomTaskType'))
    if (!goal.text.trim() && !goal.images.length) throw new Error(tr('tasks.enterATaskGoal'))
    const taskType = type === 'custom' ? customType : type
    const resourceIds = new Set(resources.map(resource => resource.id))
    if (!run?.continuation?.reviewItemId && reviewItems.some(item => item.text.trim() && item.resourceId && !resourceIds.has(item.resourceId))) {
      throw new Error(tr('tasks.aReferenceIsOutOfScope'))
    }
    if (readOnly && !readEngine) throw new Error(tr('tasks.readOnlyRequired'))
    const task = { ...form, ...execution,
      dueDate: showSchedule && form.dueDate !== run?.dueDate ? form.dueDate : undefined,
      planStartDate: showSchedule && form.planStartDate !== previousDates?.startDate ? form.planStartDate : undefined,
      title: form.title?.trim() || undefined, taskType, ...await taskGoalPayload(goal),
      reviewItems: reviewItems.map(item => ({ ...item, text: item.text.trim() })).filter(item => item.text),
      ...(form.iterationId === null && {
        apiExcluded: form.apiExcluded?.filter(id => resourceIds.has(id)),
        extraResourceIds: execution.extraResourceIds?.filter(id => resourceIds.has(id)),
      }) }
    try {
      const result = run
        ? await request<Run>(`/runs/${run.id}`, 'PUT', { ...task, requestId: run.id, start: false })
        : await request<Run>('/runs', 'POST', { ...task, start, collaborationSource })
      draft.finish()
      onStart(result)
    } catch (error) {
      if (start) setShowLaunchSettings(true)
      throw error
    }
  }

  return <><Dialog title={run ? tr('tasks.editTask') : tr('tasks.create')} onClose={close}>
    <EditForm onClose={close} submitLabel={run ? tr('tasks.saveChanges') : tr('tasks.startTask')} onSave={run ? undefined : () => submit(false)} onSubmit={() => submit(!run)}>
      {draft.notice}
      <div className="composer-layout">
        <div className="composer-main">
          <div className="task-project">
            <div className="list-icon"><Folder size={17} /></div>
            <div><strong><ScopePath items={[project.name, iteration?.name]} /></strong><p className="mono path">{workspaceDirectory ?? project.directory}</p></div>
          </div>
          <div className={chooseProjectScope && defaultIteration ? 'form-columns' : undefined}>
            {chooseProjectScope && defaultIteration && <Field label={tr('tasks.projectAndIteration')}><Select value={form.iterationId ?? ''}
              onChange={event => setForm({ ...form, iterationId: event.target.value || null })}>
              <option value={defaultIteration.id}>{tr('tasks.iteration')}{defaultIteration.name}</option>
              <option value="">{tr('projects.project')}</option>
            </Select></Field>}
            <Field label={tr('tasks.taskNameOptional')}><input maxLength={150} value={form.title ?? ''} placeholder={tr('tasks.defaultsToTheTaskGoal')}
              onChange={event => setForm({ ...form, title: event.target.value })} /></Field>
          </div>
          {showSchedule && <>
            <div className="form-columns">
              <Field label={tr('tasks.startDateOptional')} detail={tr('tasks.defaultsToTheDueDate')}><input type="date" value={form.planStartDate ?? ''}
                onChange={event => setForm({ ...form, planStartDate: event.target.value || null })} /></Field>
              <Field label={tr('tasks.dueDateOptional')}><input type="date" value={form.dueDate ?? ''}
                onChange={event => {
                  const dueDate = event.target.value || null
                  setForm({ ...form, dueDate, planStartDate: dueDate ? form.planStartDate : null })
                }} /></Field>
            </div>
            <DeliveryShortcuts value={form.dueDate} earliest={form.planStartDate ?? undefined} onSelect={dueDate => setForm(current => ({
              ...current, dueDate, planStartDate: current.planStartDate || (dueDate < today ? dueDate : today),
            }))} />
            {scheduleError && <ErrorLine text={scheduleError} />}
          </>}
          {(collaborationSource||run?.collaboration) && <p className="caption">{tr('collaboration.sourceNote')}</p>}
          <RichTextInput autoFocus label={tr('tasks.taskGoal')} value={goal} placeholder={tr('tasks.goalExample')}
            instructions={collaborationSource||run?.collaboration?undefined:instructionChoices} projectId={project.id}
            action={optimizer && <button type="button" className="button compact" title={tr('tasks.optimizeGoalNote', { executor: optimizer.executorName ?? optimizer.executorId })}
              disabled={optimizing || !goal.text.trim() || goal.text.trim().length > maxOptimizationInput}
              onClick={() => void optimize()}><Sparkles size={15} />{optimizing ? tr('tasks.optimizing') : tr('tasks.optimizeGoal')}</button>}
            onChange={value => { setGoal(value); setOptimization(null); setOptimizationError('') }} />
          {optimizer && (optimizationError || optimization?.original === goal.text) && <div className="goal-optimizer">
            <ErrorLine text={optimizationError} />
            {optimization && optimization.original === goal.text && <div className="optimizer-preview">
              <Field label={tr('tasks.optimizationSuggestions')}><textarea rows={5} value={optimization.goal} onChange={event => setOptimization({ ...optimization, goal: event.target.value })} /></Field>
              <GoalComparison {...optimization} />
              <div className="action-row"><button type="button" className="button compact" onClick={() => setOptimization(null)}>{tr('tasks.keepOriginal')}</button>
                <button type="button" className="button primary compact" disabled={!optimization.goal.trim()} onClick={() => { setGoal({ ...goal, text: optimization.goal }); setOptimization(null) }}>{tr('tasks.applyChanges')}</button></div>
            </div>}
          </div>}
          <details className="task-context-summary">
            <summary>
              <span className="task-context-summary-text">{summaryParts.join(' · ')}</span>
              <FoldChevron />
            </summary>
            <div className="scope-body task-context-summary-body">
              {run && <ContextDifferenceView difference={difference} customPrompt={run.stages.some(stage => stage.promptOverride)} />}
              {!!issues.length && <div className="scope-issue-list">
                <strong>{tr('tasks.issuesFirst')}</strong>
                <ul>{issues.map((issue, index) => <li key={issue.item.id + index}>
                  <strong>{issue.item.name}</strong><span>{resourceIssueText(issue)}</span>
                </li>)}</ul>
              </div>}
              <ContextScope embedded project={project} iteration={iteration} resources={resources} stages={stages} task={{ ...form, ...execution }}
                edit={value => setForm(current => ({ ...current, ...value }))} actions={scopeActions}
                onEditResource={setEditingResource}
                editableResource={resource => resource.iterationId ? iterationEditable : projectEditable} />
              {!run && <DraftContextPreview key={execution.templateId ?? ''} template={template} hasImages={!!goal.images.length} quiet
                input={{ ...launchInput, title: form.title?.trim() || undefined, ...taskGoalPreview(goal), brief: form.brief,
                  details: form.details, reviewItems: reviewItems.filter(item => item.text.trim()) }} />}
            </div>
          </details>
        </div>
        <div className="composer-options">
          <Field label={tr('tasks.taskTypeOptional')} detail={taskTypeDefinition(type)?.hint ?? ''}><Select value={type} onChange={event => setType(event.target.value)}>
            <option value="">{tr('preferences.letTheAgentDecideBasedOn')}</option>
            <TaskTypeOptions />
            <option value="custom">{tr('projects.customType')}</option>
          </Select></Field>
          {type === 'custom' && <Field label={tr('tasks.customTaskType')}><input required maxLength={100} value={customType} onChange={event => setCustomType(event.target.value)} /></Field>}
          <details className="optional-fields task-checklist"><DisclosureSummary>{tr('tasks.acceptanceChecklist')}{reviewCount ? tr('tasks.checkCount', { total: reviewCount }) : tr('tasks.optional')}</DisclosureSummary>
            <div className="optional-body">
              {!!resources.length && !!reviewItems.length && <p className="caption">{tr('projects.linkOneReferencePerItemKey')}</p>}
              {reviewItems.map((item, index) => <div className="action-row task-review-input" key={item.id}>
                <input aria-label={tr('tasks.check', { number: index + 1 })} maxLength={maxReviewRequirement} value={item.text} placeholder={tr('tasks.forExampleButtonsStayOnOne')}
                  readOnly={!!run?.continuation?.reviewItemId}
                  onChange={event => setReviewItems(items => items.map(entry => entry.id === item.id ? { ...entry, text: event.target.value } : entry))} />
                {(!!resources.length || item.resourceId) && <Select aria-label={tr('tasks.reference', { number: index + 1 })} value={item.resourceId ?? ''}
                  disabled={!!run?.continuation?.reviewItemId} onChange={event => setReviewItems(items => items.map(entry =>
                    entry.id === item.id ? { ...entry, resourceId: event.target.value || undefined } : entry))}>
                  <option value="">{tr('tasks.linkReferenceOptional')}</option>
                  {item.resourceId && !resources.some(row => row.id === item.resourceId) && <option value={item.resourceId}>{tr('tasks.referenceOutOfScope')}</option>}
                  {basisOptions.map(row => <option key={row.id} value={row.id}>{row.iterationId ? tr('projects.iteration') : tr('projects.project')} · {row.name}{row.critical ? tr('tasks.key') : ''}</option>)}
                </Select>}
                {!run?.continuation?.reviewItemId && <button type="button" className="icon-button" aria-label={tr('tasks.removeCheck', { number: index + 1 })}
                  onClick={() => setReviewItems(items => items.filter(entry => entry.id !== item.id))}><X size={15} /></button>}
              </div>)}
              {!!suggestions.length && reviewItems.length < maxReviewItems && <details className="event-item">
                <summary>{tr('tasks.draftChecklist')} {suggestions.length} {tr('tasks.suggestions')}<FoldChevron /></summary>
                <ChecklistDraft suggestions={suggestions} space={maxReviewItems - reviewItems.length}
                  adopt={texts => setReviewItems(items => [...items, ...texts.map(text => ({ id: crypto.randomUUID(), text }))])} />
              </details>}
              {!run?.continuation?.reviewItemId && <div className="action-row"><button type="button" className="button compact" disabled={reviewItems.length >= maxReviewItems}
                onClick={() => setReviewItems(items => [...items, { id: crypto.randomUUID(), text: '' }])}><Plus size={15} />{tr('tasks.addItem')}</button></div>}
            </div>
          </details>
          {canReference &&
            <HistoryReferences key={project.id} project={project} exclude={run?.id} value={form.details?.references ?? ''}
              onChange={references => setForm(previous => ({ ...previous, details: { ...previous.details, references } }))} />}
          <details className="optional-fields"><DisclosureSummary>{tr('tasks.additionalContextOptional')}{additionalFilled ? tr('tasks.filledCount', { count: additionalFilled }) : ''}</DisclosureSummary><div className="optional-body">
            {taskFields.map(({ key, label, hint }) => <Field key={key} label={label}><textarea rows={2} placeholder={hint} value={form.details?.[key] ?? ''}
              onChange={event => setForm({ ...form, details: { ...form.details, [key]: event.target.value } })} /></Field>)}
            <Field label={tr('tasks.otherDetails')}><textarea rows={2} value={form.brief} onChange={event => setForm({ ...form, brief: event.target.value })} /></Field>
          </div></details>
          <div className="composer-readonly">
            <Check checked={readOnly} onChange={toggleReadOnly}
              disabled={!!run?.continuation && !!(run.readOnly || run.continuation.write)}
              detail={tr('tasks.readOnlyTasksCanRunIn')}>{tr('tasks.readOnlyTask')}</Check>
            <Check checked={!!form.strongIsolation} onChange={value => setForm({ ...form, strongIsolation: value })}
              detail={tr('tasks.strongIsolationRestrictions')}>{tr('tasks.strongIsolation')}</Check>
            {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
            {form.strongIsolation && !providesStrongIsolation(selected) && <p className="task-execution-warning" role="alert">{tr('tasks.strongIsolationUnavailable')}</p>}
            <p className="caption">{tr('tasks.sameOsProcessRisk')}</p>
          </div>
          <details className="optional-fields execution-settings"><DisclosureSummary><span className="composer-engine-label">{tr('tasks.executionSettingsOptional')}</span><span className={displayedEngine ? 'composer-engine is-explicit' : 'composer-engine'} title={executorLabel}>
            {displayedEngine ? <><EngineLogo provider={displayedEngine.provider} size={14} /><span className="u-visually-hidden">{executorLabel}</span></> : executorLabel}
          </span>
          </DisclosureSummary><div className="optional-body">
            <Field label={tr('tasks.executor')}><Select value={execution.engineId} options={executorOptions}
              onValueChange={value => setForm({ ...form, engineId: value })} /></Field>
            <Field label={tr('tasks.approvalMode')}><Select disabled={readOnly} value={execution.approvalMode ?? ''} onChange={event => setForm({ ...form, approvalMode: (event.target.value || undefined) as ApprovalMode | undefined })}>
              <ApprovalOptions inherit />
            </Select></Field>
            <Field label={tr('common.pipelines')}><Select disabled={readOnly} value={execution.templateId ?? ''} onChange={event => setForm({ ...form, templateId: event.target.value || undefined })}>
              <option value="">{tr('tasks.runDirectlyWithTheAgent')}</option>{catalog.templates.map(template => <option key={template.id} value={template.id}>{pipelineLabel(template.id, template.name)}</option>)}
            </Select></Field>
            {!template && <Field label={tr('tasks.verification')} detail={readOnly ? undefined : tr('tasks.reviewChangesOrRunTheProject')}><Select disabled={readOnly} value={execution.acceptance ?? ''}
              onChange={event => setForm({ ...form, acceptance: (event.target.value || undefined) as Dispatch['acceptance'] })}>
              <option value="">{tr('tasks.manualReview')}</option><option value="changes">{tr('tasks.checkFileChanges')}</option><option value="test">{tr('tasks.runProjectTests')}</option>
            </Select></Field>}
          </div></details>
          {!run && <div className="composer-diagnostics">
            <LaunchCheck path="/runs/launch-check" quiet notes={notes} input={{ ...launchInput, goal: goal.text.trim().slice(0, 4000) || undefined }}
              actions={<LaunchSettingsLinks projectId={project.id} templateId={template?.id} />} />
          </div>}
          {showLaunchSettings && <LaunchSettingsLinks projectId={project.id} templateId={template?.id} />}
        </div>
      </div>
    </EditForm>
  </Dialog>
  {editingResource && <ResourceEditor key={editingResource.id || editingResource.iterationId || 'project-new'} value={editingResource} project={project}
    resources={taskElements(catalog.resources, project.id, iteration?.id)} catalog={catalog} refresh={refresh}
    close={() => setEditingResource(undefined)} />}
  </>
}
