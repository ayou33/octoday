import { preferredReadOnlyEngine, readOnlyBlocker, readOnlyOptions, readOnlyWarning } from '../../shared/read-only.ts'
import { reviewSuggestions } from '../../shared/review-suggestions.ts'
import { DraftContextPreview } from './DraftContextPreview.tsx'
import { draftPrefix, restoreText } from './task-draft.ts'
import { useTaskDraft } from './useTaskDraft.tsx'
import { useEffect, useState } from 'react'
import { Folder, Plus, Sparkles, TriangleAlert, X } from 'lucide-react'
import { explicitTaskTitle, projectFields, taskElements, taskFields, taskTypeDefinition } from '../../shared/context.ts'
import { continuationLabels, continuationSession } from '../../shared/continuations.ts'
import type { SessionContextUsage } from '../../shared/continuations.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Catalog, Dispatch, Iteration, Project, Run } from '../../shared/contracts.ts'
import type { ApprovalMode } from '../../shared/engines.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { maxOptimizationInput } from '../../shared/prompt-optimizer.ts'
import { maxReviewItems, maxReviewRequirement, reviewImageId } from '../../shared/task-review.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import { goalImageUrl } from '../../shared/goal-images.ts'
import { read, request } from '../api.ts'
import { DeliveryShortcuts } from '../plans/DeliveryShortcuts.tsx'
import { ContextScope } from './ContextScope.tsx'
import { LaunchCheck, LaunchSettingsLinks } from './LaunchCheck.tsx'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import { taskGoalPayload, taskGoalPreview, taskGoalValue } from './task-goal.ts'
import { ApprovalOptions, Check, Dialog, DisclosureSummary, EditForm, ErrorLine, ExecutorOptions, Field, hasExecutor, message, TaskTypeOptions } from '../components/ui.tsx'
import { localPlanDate, planDateError, taskPlanDates } from '../../shared/plans.ts'

export function ContinueTaskDialog({ dataDirectory, parent, reviewItem, handoffOnly, close, onStart }: {
  dataDirectory: string; parent: Run; reviewItem?: ReviewItem; handoffOnly?: boolean; close: () => void; onStart: (run: Run) => void
}) {
  const [goal, setGoal] = useState(() => {
    if (!reviewItem) return taskGoalValue()
    const evidence = reviewItem.review?.evidence
    const attempt = evidence && parent.attempts[evidence.stage]?.find(attempt => attempt.number === evidence.attempt)
    const reference = evidence && [parent.stages[evidence.stage]?.name, `第 ${evidence.attempt} 次尝试`,
      evidence.kind === 'files' ? evidence.path : `测试退出码 ${attempt?.test?.code ?? '未知'}`].filter(Boolean).join(' · ')
    const text = [`修正验收项「${reviewItem.text}」`, reviewItem.review?.note, reference && `已有证据 · ${reference}`].filter(Boolean).join('\n\n')
    return { ...taskGoalValue(), text }
  })
  const [includeScreenshot, setIncludeScreenshot] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [write, setWrite] = useState(false)
  const [requestIds] = useState(() => ({ resume: crypto.randomUUID(), handoff: crypto.randomUUID(), write: crypto.randomUUID(), inspect: crypto.randomUUID() }))
  const recovering = parent.status === 'interrupted'
  const source = continuationSession(parent)
  const sourceEngine = source?.engine ?? parent.stages[parent.stageIndex]?.engine
  const readOnly = (recovering && parent.stages[parent.stageIndex]?.kind === 'test') || (!!sourceEngine && sourceEngine.mode !== 'agent')
  const inspectReason = sourceEngine && readOnlyBlocker(sourceEngine, parent.project, parent)
  const warning = (inspect || (!write && parent.readOnly)) && readOnlyWarning(sourceEngine)
  const canResume = !handoffOnly && !write && !inspect && !!source && !isApiExecutor(source.engine)
  const empty = !goal.text.trim() && !goal.images.length

  const draft = useTaskDraft(draftPrefix(dataDirectory, parent.project.id, parent.iteration?.id,
    parent.workspaceDirectory, undefined, parent.id, reviewItem?.id), { text: goal.text }, (saved, initial) => {
    setGoal(current => ({ ...current, text: restoreText(initial.text, current.text, saved.text) }))
  })

  async function start(mode: 'resume' | 'handoff') {
    const result = await request<Run>('/runs', 'POST', {
      requestId: requestIds[inspect ? 'inspect' : write ? 'write' : mode], projectId: parent.project.id, iterationId: parent.iteration?.id, ...await taskGoalPayload(goal), brief: '',
      taskType: parent.taskType ?? '', readOnly: inspect || undefined,
      approvalMode: recovering || write ? 'manual' : parent.approvalMode,
      continuation: { parentId: parent.id, mode, write: write || undefined, reviewItemId: reviewItem?.id,
        includeReviewScreenshot: includeScreenshot || undefined },
    } satisfies Dispatch)
    draft.finish()
    onStart(result)
  }

  const shortcutHint = write ? 'Ctrl+Enter 开启写入会话 · Esc 取消' : canResume
    ? 'Ctrl+Enter 继续当前会话 · Ctrl+Shift+Enter 使用交接开启新会话 · Esc 取消'
    : 'Ctrl+Shift+Enter 使用交接开启新会话 · Esc 取消'

  return <Dialog title={recovering ? '恢复中断任务' : '继续修改'} note={shortcutHint} onClose={close}>
    <EditForm onClose={close} submitLabel={write ? '开启写入会话' : continuationLabels[canResume ? 'resume' : 'handoff']} submitDisabled={empty}
      shortcuts={write ? { submit: 'Control+Enter' } : canResume ? { submit: 'Control+Enter', save: 'Control+Shift+Enter' } : { submit: 'Control+Shift+Enter' }}
      onSubmit={() => start(canResume ? 'resume' : 'handoff')}
      onSave={canResume ? () => start('handoff') : undefined} saveLabel={continuationLabels.handoff} saveDisabled={empty}>
      {draft.notice}
      <RichTextInput autoFocus label="任务目标" value={goal} placeholder="说明这次要修改什么" onChange={setGoal} />
      {reviewItem && <a href={`#/runs/${encodeURIComponent(parent.id)}?review=1`} target="_blank" rel="noreferrer">查看原验收记录</a>}
      {reviewItem?.review?.screenshot && <div>
        <Check checked={includeScreenshot} onChange={setIncludeScreenshot}>随任务发送验收截图给执行器</Check>
        <a href={goalImageUrl(parent.id, reviewImageId(reviewItem.id))} target="_blank" rel="noreferrer">查看原验收截图</a>
      </div>}
      {recovering && <p className="caption">先核对工作区已有改动，再填写接下来要做什么。{parent.readOnly && !write ? '只读续接会拒绝额外授权。' : '写入时使用手动授权。'}</p>}
      {recovering && !!parent.recovery?.followups.length && <details className="optional-fields">
        <DisclosureSummary>未发送的补充消息</DisclosureSummary>
        <div className="optional-body">{parent.recovery.followups.map(item => <div key={item.id} className="recovery-draft">
          <p>{item.text}</p>
          <button type="button" className="button compact" onClick={() => setGoal(value => ({
            ...value, text: [value.text, item.text].filter(Boolean).join('\n\n'),
          }))}>加入任务目标</button>
        </div>)}</div>
      </details>}
      {!readOnly && sourceEngine && <Check checked={inspect} onChange={setInspect} disabled={!!inspectReason}
        detail={inspectReason ?? '通过交接开启只读会话，可与其他任务并行。'}>只读任务</Check>}
      {readOnly && <Check checked={write} onChange={setWrite} detail="使用已保存的只读产出，开启手动授权的写入会话。">允许写入工作区</Check>}
      {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
      {canResume && !recovering && <SessionContext key={parent.id} runId={parent.id} />}
      {!write && !canResume && <p className="caption">将使用交接摘要和最新项目资料开启新会话。</p>}
    </EditForm>
  </Dialog>
}

function formatContextTokens(tokens: number) {
  if (tokens < 1_000) return String(tokens)
  return `${(tokens / 1_000).toLocaleString('en-US', { maximumFractionDigits: 1, useGrouping: false })}K`
}

function SessionContext({ runId }: { runId: string }) {
  const [usage, setUsage] = useState<SessionContextUsage>()
  useEffect(() => {
    const controller = new AbortController()
    void read<SessionContextUsage>(`/runs/${encodeURIComponent(runId)}/session-context-usage`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setUsage(value) })
      .catch(() => { if (!controller.signal.aborted) setUsage({ source: 'unavailable' }) })
    return () => controller.abort()
  }, [runId])

  const ratio = usage?.source === 'reported' && usage.limit ? usage.used / usage.limit : undefined
  const percent = ratio === undefined ? undefined : Math.min(100, Math.floor(ratio * 100))
  const high = ratio !== undefined && ratio >= 0.85
  let detail = '正在读取用量…'
  if (usage?.source === 'unavailable') detail = '暂无用量记录'
  if (usage?.source === 'estimated') detail = `已记录历史折算约 ${formatContextTokens(usage.used)} tokens · 窗口容量未知`
  if (usage?.source === 'reported') {
    const used = formatContextTokens(usage.used)
    detail = usage.limit ? `最近上报 ${used} / ${formatContextTokens(usage.limit)} tokens` : `最近上报 ${used} tokens · 窗口容量未知`
  }
  return <div className={`continuation-context${high ? ' continuation-context--warning' : ''}`}>
    <div className="continuation-context-heading">
      <strong>当前会话上下文</strong>
      {percent !== undefined && <strong>{percent}%</strong>}
    </div>
    {percent !== undefined && <progress aria-label="当前会话上下文使用比例" value={percent} max={100} />}
    <p className="caption" role="status">
      {detail}
      {high && <span className="continuation-context-warning">
        <TriangleAlert size={15} aria-hidden="true" />上下文余量较少，建议用交接摘要开启新会话。
      </span>}
    </p>
  </div>
}

export function TaskDialog({ project, iteration: defaultIteration, workspaceDirectory, chooseProjectScope, run, catalog, preferences, close, onStart }: {
  project: Project; iteration?: Iteration; catalog: Catalog; preferences: Preferences; close: () => void; onStart: (run: Run) => void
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
    details: run?.details, readOnly: run?.readOnly, approvalMode: run?.readOnly ? undefined : run?.approvalMode, engineId: hasExecutor(catalog, preferredEngine) ? preferredEngine : '',
    apiFiles: run?.apiFiles, apiExcluded: run?.apiExcluded, extraResourceIds: run?.extraResourceIds, acceptance: run?.stages[0]?.acceptance,
    templateId: run?.templateId ?? catalog.templates.find(template => template.name === run?.templateName)?.id }))
  const [type, setType] = useState<string>(run ? knownType || (run.taskType ? 'custom' : '') : preferences.defaultTaskType)
  const suggestions = run?.continuation?.reviewItemId ? [] : reviewSuggestions(goal.text, form.details, reviewItems)
  const [customType, setCustomType] = useState(run?.taskType && !knownType ? run.taskType : '')
  const [optimizing, setOptimizing] = useState(false)
  const [optimization, setOptimization] = useState<{ original: string; goal: string } | null>(null)
  const [optimizationError, setOptimizationError] = useState('')
  const [showLaunchSettings, setShowLaunchSettings] = useState(false)
  const iteration = form.iterationId ? defaultIteration : undefined
  const resources = taskElements(catalog.resources, project.id, iteration?.id)
  const basisOptions = resources.slice().sort((a, b) => Number(!!(b.critical || b.factStatus)) - Number(!!(a.critical || a.factStatus)))
  const elements = resources.length
  const readOnly = run?.continuation?.write ? false : !!(form.readOnly || (run?.continuation && run.readOnly))
  const choices = readOnlyOptions([...catalog.engines, ...(catalog.modelApis ?? [])], project, form)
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
    approvalMode: 'auto-deny' as const, extraResourceIds: undefined,
  } : { readOnly: false, engineId: form.engineId, templateId: form.templateId, acceptance: form.acceptance,
    approvalMode: form.approvalMode, extraResourceIds: form.extraResourceIds }
  const template = catalog.templates.find(item => item.id === execution.templateId)
  const defaultId = execution.engineId || (readOnly ? '' : preferredEngine)
  const stages = template ? template.stages.filter(stage => stage.kind === 'agent' || stage.analyzeTest)
    .map(stage => ({ ...stage, api: (stage.engineId || defaultId).startsWith('api:') }))
    : [{ name: '任务执行', allResources: !readOnly, resourceIds: [], api: defaultId.startsWith('api:') }]
  const hasProjectNotes = !!project.description.trim() || projectFields.some(({ key }) => project.context?.[key]?.trim())
  const scope = iteration ? '项目和迭代' : '项目'
  const hasGuide = !!(project.agentGuide || iteration?.agentGuide)
  const contextNote = readOnly ? '只读任务使用项目背景和适用指引，不自动读取登记的在线要素。' : hasProjectNotes || iteration?.description || hasGuide || elements
    ? `自动使用${scope}上下文。${form.templateId ? '要素由模板各阶段选择。' : `已关联 ${elements} 个要素。`}`
    : 'Agent 会从工作目录探索相关背景。'
  const launchInput = { requestId: form.requestId, projectId: form.projectId, iterationId: form.iterationId, workspaceDirectory,
    ...execution, taskType: type === 'custom' ? customType : type,
    apiFiles: form.apiFiles, apiExcluded: form.apiExcluded }
  const showSchedule = !form.iterationId && !run?.continuation
  const previousDates = run?.dueDate ? taskPlanDates(run.taskPlan?.startDate, run.dueDate) : undefined
  const today = localPlanDate()
  const scheduleError = showSchedule && (form.dueDate
    ? planDateError(taskPlanDates(form.planStartDate, form.dueDate))
    : form.planStartDate ? '请填写交付日期' : '')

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
    if (type === 'custom' && !customType.trim()) throw new Error('请输入自定义任务类型')
    if (!goal.text.trim() && !goal.images.length) throw new Error('请输入任务目标')
    const taskType = type === 'custom' ? customType : type
    const resourceIds = new Set(resources.map(resource => resource.id))
    if (!run?.continuation?.reviewItemId && reviewItems.some(item => item.text.trim() && item.resourceId && !resourceIds.has(item.resourceId))) {
      throw new Error('验收依据已不在当前范围，请在验收清单重新选择或解除关联')
    }
    if (readOnly && !readEngine) throw new Error('请选择可执行任务的只读执行器')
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
        : await request<Run>('/runs', 'POST', { ...task, start })
      draft.finish()
      onStart(result)
    } catch (error) {
      if (start) setShowLaunchSettings(true)
      throw error
    }
  }

  return <Dialog title={run ? '编辑任务' : '新建任务'} onClose={close}>
    <EditForm onClose={close} submitLabel={run ? '保存修改' : '开始任务'} onSave={run ? undefined : () => submit(false)} onSubmit={() => submit(!run)}>
      {draft.notice}
      <div className="composer-layout">
        <div className="composer-main">
          <div className="task-project">
            <div className="list-icon"><Folder size={18} /></div>
            <div><strong>{[project.name, iteration?.name].filter(Boolean).join(' / ')}</strong><p className="mono path">{workspaceDirectory ?? project.directory}</p></div>
          </div>
          <div className={chooseProjectScope && defaultIteration ? 'form-columns' : undefined}>
            {chooseProjectScope && defaultIteration && <Field label="任务归属"><select value={form.iterationId ?? ''}
              onChange={event => setForm({ ...form, iterationId: event.target.value || null })}>
              <option value={defaultIteration.id}>迭代-{defaultIteration.name}</option>
              <option value="">项目</option>
            </select></Field>}
            <Field label="任务名称（可选）"><input maxLength={150} value={form.title ?? ''} placeholder="留空时从任务目标生成"
              onChange={event => setForm({ ...form, title: event.target.value })} /></Field>
          </div>
          {showSchedule && <>
            <div className="form-columns">
              <Field label="排期开始日期（可选）" detail="留空时与交付日期相同。"><input type="date" value={form.planStartDate ?? ''}
                onChange={event => setForm({ ...form, planStartDate: event.target.value || null })} /></Field>
              <Field label="交付日期（可选）"><input type="date" value={form.dueDate ?? ''}
                onChange={event => {
                  const dueDate = event.target.value || null
                  setForm({ ...form, dueDate, planStartDate: dueDate ? form.planStartDate : null })
                }} /></Field>
            </div>
            <DeliveryShortcuts value={form.dueDate} earliest={form.planStartDate ?? undefined} onSelect={dueDate => setForm(current => ({
              ...current, dueDate, ...(dueDate === today && !current.planStartDate && { planStartDate: dueDate }),
            }))} />
            {scheduleError && <ErrorLine text={scheduleError} />}
          </>}
          <RichTextInput autoFocus label="任务目标" value={goal} placeholder="例如：修复报名页重复提交的问题"
            onChange={value => { setGoal(value); setOptimization(null); setOptimizationError('') }} />
          {catalog.promptOptimizer?.enabled && <div className="goal-optimizer">
            <div className="action-row"><button type="button" className="button compact" disabled={optimizing || !goal.text.trim() || goal.text.trim().length > maxOptimizationInput}
              onClick={() => void optimize()}><Sparkles size={15} />{optimizing ? '正在优化…' : '优化任务目标'}</button><span className="caption">将任务目标和类型发送给 {catalog.promptOptimizer.executorName}。最多 12000 字符。</span></div>
            <ErrorLine text={optimizationError} />
            {optimization && optimization.original === goal.text && <div className="optimizer-preview">
              <Field label="优化建议"><textarea rows={5} value={optimization.goal} onChange={event => setOptimization({ ...optimization, goal: event.target.value })} /></Field>
              <div className="action-row"><button type="button" className="button compact" onClick={() => setOptimization(null)}>保留原目标</button>
                <button type="button" className="button primary compact" disabled={!optimization.goal.trim()} onClick={() => { setGoal({ ...goal, text: optimization.goal }); setOptimization(null) }}>应用优化结果</button></div>
            </div>}
          </div>}
        </div>
        <div className="composer-options">
          <Field label="任务类型（可选）" detail={taskTypeDefinition(type)?.hint}><select value={type} onChange={event => setType(event.target.value)}>
            <option value="">由 Agent 根据目标判断</option>
            <TaskTypeOptions />
            <option value="custom">自定义类型</option>
          </select></Field>
          {type === 'custom' && <Field label="自定义任务类型"><input required maxLength={100} value={customType} onChange={event => setCustomType(event.target.value)} /></Field>}
          <details className="optional-fields"><DisclosureSummary>验收清单{reviewItems.length ? ` · ${reviewItems.length} 项` : '（可选）'}</DisclosureSummary>
            <div className="optional-body">
              {!!resources.length && !!reviewItems.length && <p className="caption">可为每项关联一条依据，优先列出关键资料和需求事实。关联不改变阶段范围和发送权限。</p>}
              {reviewItems.map((item, index) => <div className="action-row task-review-input" key={item.id}>
                <input aria-label={`验收项 ${index + 1}`} maxLength={maxReviewRequirement} value={item.text} placeholder="例如：窄屏下操作按钮不换行"
                  readOnly={!!run?.continuation?.reviewItemId}
                  onChange={event => setReviewItems(items => items.map(entry => entry.id === item.id ? { ...entry, text: event.target.value } : entry))} />
                {(!!resources.length || item.resourceId) && <select aria-label={`验收依据 ${index + 1}`} value={item.resourceId ?? ''}
                  disabled={!!run?.continuation?.reviewItemId} onChange={event => setReviewItems(items => items.map(entry =>
                    entry.id === item.id ? { ...entry, resourceId: event.target.value || undefined } : entry))}>
                  <option value="">关联依据（可选）</option>
                  {item.resourceId && !resources.some(row => row.id === item.resourceId) && <option value={item.resourceId}>依据已移出范围</option>}
                  {basisOptions.map(row => <option key={row.id} value={row.id}>{row.iterationId ? '迭代' : '项目'} · {row.name}{row.critical ? '（关键）' : ''}</option>)}
                </select>}
                {!run?.continuation?.reviewItemId && <button type="button" className="icon-button" aria-label={`移除验收项 ${index + 1}`}
                  onClick={() => setReviewItems(items => items.filter(entry => entry.id !== item.id))}><X size={16} /></button>}
              </div>)}
              {!!suggestions.length && reviewItems.length < maxReviewItems && <details className="event-item">
                <summary>验收草稿 · {suggestions.length} 条可选</summary>
                <p className="caption">从目标和补充信息提取原文，另列建议检查项。只有点「采纳」才加入清单，加入后可编辑。</p>
                {suggestions.map(({ source, text }) => <div className="action-row" key={text}>
                  <span className="caption">{source} · {text}</span>
                  <button type="button" className="button compact" aria-label={'采纳验收项 ' + text}
                    onClick={() => setReviewItems(items => [...items, { id: crypto.randomUUID(), text }])}>采纳</button>
                </div>)}
              </details>}
              {!run?.continuation?.reviewItemId && <div className="action-row"><button type="button" className="button compact" disabled={reviewItems.length >= maxReviewItems}
                onClick={() => setReviewItems(items => [...items, { id: crypto.randomUUID(), text: '' }])}><Plus size={15} />添加验收项</button></div>}
            </div>
          </details>
          <details className="optional-fields"><DisclosureSummary>补充本次任务信息（可选）</DisclosureSummary><div className="optional-body">
            {taskFields.map(({ key, label, hint }) => <Field key={key} label={label}><textarea rows={2} placeholder={hint} value={form.details?.[key] ?? ''}
              onChange={event => setForm({ ...form, details: { ...form.details, [key]: event.target.value } })} /></Field>)}
            <Field label="其他补充"><textarea rows={2} value={form.brief} onChange={event => setForm({ ...form, brief: event.target.value })} /></Field>
          </div></details>
          <Check checked={readOnly} onChange={toggleReadOnly}
            disabled={!!run?.continuation && !!(run.readOnly || run.continuation.write)}
            detail="只读可并行，拒绝额外授权，不运行流水线或自动验收。">只读任务</Check>
          {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
          <details className="optional-fields"><DisclosureSummary>执行设置（可选）
            {readOnly && <span className="composer-engine">{readEngine?.name ?? '请选择执行器'}</span>}
          </DisclosureSummary><div className="optional-body">
            <Field label="执行器"><select value={execution.engineId} onChange={event => setForm({ ...form, engineId: event.target.value })}>
              {readOnly ? <>
                <option value="" disabled>请选择只读执行器</option>
                {choices.map(({ engine, reason, warning }) => <option key={engine.id} value={engine.id} disabled={!!reason}>
                  {engine.name}{reason ? ' · ' + reason : warning && ' · 无法保证只读'}
                </option>)}
              </> : <><option value="">自动选择执行器</option><ExecutorOptions catalog={catalog} /></>}
            </select></Field>
            <Field label="授权模式"><select disabled={readOnly} value={execution.approvalMode ?? ''} onChange={event => setForm({ ...form, approvalMode: (event.target.value || undefined) as ApprovalMode | undefined })}>
              <ApprovalOptions inherit />
            </select></Field>
            <Field label="流水线模板"><select disabled={readOnly} value={execution.templateId ?? ''} onChange={event => setForm({ ...form, templateId: event.target.value || undefined })}>
              <option value="">由 Agent 直接执行</option>{catalog.templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select></Field>
            {!template && <Field label="目标验收" detail={readOnly ? undefined : "可核对实际改动，或执行项目配置中的测试命令。"}><select disabled={readOnly} value={execution.acceptance ?? ''}
              onChange={event => setForm({ ...form, acceptance: (event.target.value || undefined) as Dispatch['acceptance'] })}>
              <option value="">手动验收</option><option value="changes">验证文件改动</option><option value="test">运行项目测试</option>
            </select></Field>}
          </div></details>
          {(hasGuide || stages.some(stage => stage.api) || (!!template && !!resources.length)) &&
            <ContextScope project={project} iteration={iteration} resources={resources} stages={stages} task={{ ...form, ...execution }}
            edit={value => setForm(current => ({ ...current, ...value }))} />}
          <p className="caption">{contextNote}</p>
          {!run && <DraftContextPreview key={execution.templateId ?? ''} template={template} hasImages={!!goal.images.length}
            input={{ ...launchInput, title: form.title?.trim() || undefined, ...taskGoalPreview(goal), brief: form.brief,
              details: form.details, reviewItems: reviewItems.filter(item => item.text.trim()) }} />}
          {!run && <LaunchCheck key={JSON.stringify([launchInput, goal.text.slice(0, 4000)])} path="/runs/launch-check" input={{ ...launchInput, goal: goal.text.trim().slice(0, 4000) || undefined }} />}
          {showLaunchSettings && <LaunchSettingsLinks projectId={project.id} templateId={template?.id} />}
        </div>
      </div>
    </EditForm>
  </Dialog>
}
