import { tr } from '../i18n/index.ts'
import { continuationLabels } from '../i18n/labels.ts'
import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { continuationSession, sameSessionEngine } from '../../shared/continuations.ts'
import type { SessionContextUsage } from '../../shared/continuations.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Catalog, Dispatch, Run } from '../../shared/contracts.ts'
import { effectiveInstructionChoices } from '../rich-text/skill-readability.ts'
import { readOnlyOptions, readOnlyWarning } from '../i18n/read-only.ts'
import { goalImageUrl } from '../../shared/goal-images.ts'
import { reviewImageId } from '../../shared/task-review.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import { read, request } from '../api.ts'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import { draftPrefix, restoreText } from './task-draft.ts'
import { useTaskDraft } from './useTaskDraft.tsx'
import { taskGoalPayload, taskGoalValue } from './task-goal.ts'
import { Check, Dialog, DisclosureSummary, EditForm, ErrorLine, ExternalLink, Field, executorSelectOptions, hasExecutor } from '../components/ui.tsx'
import { EngineLogo, SnapshotExecutorLogo } from '../components/BrandLogo.tsx'
import { Select } from '../components/Select.tsx'
import type { SelectItem } from '../components/Select.tsx'

function canResumeSource(catalog: Catalog, source: ReturnType<typeof continuationSession>) {
  if (!source || isApiExecutor(source.engine)) return false
  const current = catalog.engines.find(engine => engine.id === source.engine.id)
  return !!current && sameSessionEngine(source.engine, current)
}

export function ContinueTaskDialog({ collaborationSource, dataDirectory, parent, reviewItem, handoffOnly, initialGoal, initialStep, catalog, close, onStart }: {
  collaborationSource?:import('./TaskLauncher.ts').TaskSource
  dataDirectory: string; parent: Run; reviewItem?: ReviewItem; handoffOnly?: boolean; initialGoal?: RichTextValue; initialStep?: 'handoff'
  catalog: Catalog; close: () => void; onStart: (run: Run) => void
}) {
  const [goal, setGoal] = useState<RichTextValue>(() => initialGoal ?? (() => {
    if (!reviewItem) return taskGoalValue()
    const evidence = reviewItem.review?.evidence
    const attempt = evidence && parent.attempts[evidence.stage]?.find(attempt => attempt.number === evidence.attempt)
    const reference = evidence && [parent.stages[evidence.stage]?.name, tr('tasks.attemptNumber', { number: evidence.attempt }),
      evidence.kind === 'files' ? evidence.path : tr('tasks.testExitCode', { code: attempt?.test?.code ?? tr('run.unknown') })].filter(Boolean).join(' · ')
    const text = [tr('tasks.fixReview', { name: reviewItem.text }), reviewItem.review?.note, reference && tr('tasks.existingEvidence', { name: reference })].filter(Boolean).join('\n\n')
    return { ...taskGoalValue(), text }
  })())
  const [includeScreenshot, setIncludeScreenshot] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [write, setWrite] = useState(false)
  const [step, setStep] = useState<'continue' | 'handoff'>(initialStep ?? 'continue')
  const [requestIds] = useState(() => ({ resume: crypto.randomUUID(), handoff: crypto.randomUUID(), write: crypto.randomUUID(), inspect: crypto.randomUUID() }))
  const recovering = parent.status === 'interrupted'
  const source = continuationSession(parent)
  const sourceEngine = source?.engine ?? parent.stages[parent.stageIndex]?.engine
  const [executorId, setExecutorId] = useState(() => sourceEngine && hasExecutor(catalog, sourceEngine.id) ? sourceEngine.id : '')
  const readOnly = (recovering && parent.stages[parent.stageIndex]?.kind === 'test') || parent.readOnly || (!!sourceEngine && sourceEngine.mode !== 'agent')
  const resumeCompatible = canResumeSource(catalog, source)
  const canResume = !handoffOnly && !write && !inspect && resumeCompatible
  const resumeDrift = !handoffOnly && !write && !inspect && !!source && !isApiExecutor(source.engine) && !resumeCompatible
  const choices = readOnlyOptions(catalog.engines, parent.project, parent)
  const selectedChoice = choices.find(({ engine }) => engine.id === executorId)
  const selectedExecutor = selectedChoice?.engine
  const mustReadOnly = inspect || (readOnly && !write)
  const targetBlocker = mustReadOnly ? selectedChoice?.reason : undefined
  const executorReady = !!selectedExecutor && (!mustReadOnly || !targetBlocker)
  const inspectReason = !selectedExecutor ? tr('tasks.chooseAnExecutor') : selectedChoice?.reason
  const warning = mustReadOnly ? readOnlyWarning(selectedExecutor) : undefined
  const sourceAvailable = !!sourceEngine && hasExecutor(catalog, sourceEngine.id)
  const executorDetail = sourceEngine ? (() => {
    const key = sourceAvailable ? 'tasks.originalExecutor' : 'tasks.originalExecutorUnavailable'
    // Split around the interpolated name so the mark sits immediately before the executor name in every language.
    const [before, after = ''] = tr(key, { name: '\u0000' }).split('\u0000')
    return <span className="executor-detail">
      {before}<SnapshotExecutorLogo executor={sourceEngine} size={14} />{sourceEngine.name}{after}
    </span>
  })() : undefined
  const executorChanged = !!sourceEngine && !!selectedExecutor && selectedExecutor.id !== sourceEngine.id
  const empty = !goal.text.trim() && !goal.images.length
  const instructionChoices = effectiveInstructionChoices(catalog.instructions, catalog.skills, parent.project,
    { engine: sourceEngine, apiFiles: parent.apiFiles, directory: parent.workspaceDirectory ?? parent.project.directory })

  const draft = useTaskDraft(draftPrefix(dataDirectory, parent.project.id, parent.iteration?.id,
    parent.workspaceDirectory, undefined, parent.id, reviewItem?.id), { text: goal.text }, (saved, initial) => {
    setGoal(current => ({ ...current, text: restoreText(initial.text, current.text, saved.text) }))
  })

  async function start(mode: 'resume' | 'handoff') {
    const result = await request<Run>('/runs', 'POST', {
      collaborationSource, requestId: requestIds[inspect ? 'inspect' : write ? 'write' : mode], projectId: parent.project.id, iterationId: parent.iteration?.id,
      ...(mode === 'handoff' && executorId && { engineId: executorId }), ...await taskGoalPayload(goal), brief: '',
      taskType: parent.taskType ?? '', readOnly: inspect || undefined,
      approvalMode: recovering || write ? 'manual' : parent.approvalMode,
      continuation: { parentId: parent.id, mode, write: write || undefined, reviewItemId: reviewItem?.id,
        includeReviewScreenshot: includeScreenshot || undefined },
    } satisfies Dispatch)
    draft.finish()
    onStart(result)
  }

  const handoffStep = step === 'handoff'
  const dialogTitle = handoffStep ? continuationLabels.handoff : recovering ? tr('run.recoverTask') : tr('run.continue')
  const shortcutHint = handoffStep ? tr('tasks.handoffShortcutHint') : write ? tr('tasks.ctrlEnterToStartAWriting') : canResume
    ? tr('tasks.ctrlEnterToContinueCtrlShift')
    : tr('tasks.ctrlShiftEnterToStartWith')
  const localReadOnly = choices
  const executorOptions: SelectItem[] = [
    ...(!executorId ? [{ value: '', label: tr('tasks.chooseAnExecutor'), disabled: true }] : []),
    ...(mustReadOnly
      ? localReadOnly.length > 0 ? [{
          label: tr('common.localAgents'),
          options: localReadOnly.map(({ engine, reason, warning }) => ({
            value: engine.id,
            label: engine.name + (reason ? ' · ' + reason : warning ? ' ' + tr('tasks.readOnlyAccessNotGuaranteed') : ''),
            icon: <EngineLogo provider={engine.provider} size={15} />,
            disabled: !!reason,
          })),
        }] : []
      : executorSelectOptions(catalog)),
  ]

  return <Dialog title={dialogTitle} note={shortcutHint} closeLabel={handoffStep ? tr('common.back') : undefined}
    onClose={handoffStep ? () => setStep('continue') : close}>
    <EditForm key={handoffStep ? 'handoff' : 'continue'} onClose={handoffStep ? () => setStep('continue') : close}
      closeLabel={handoffStep ? tr('common.back') : undefined}
      submitLabel={handoffStep
        ? write ? tr('tasks.startWritingSession') : continuationLabels.handoff
        : canResume ? continuationLabels.resume : continuationLabels.handoff}
      submitDisabled={empty || (handoffStep && !executorReady)}
      shortcuts={handoffStep ? { submit: 'Control+Enter' } : write ? { submit: 'Control+Enter' } : canResume ? { submit: 'Control+Enter', save: 'Control+Shift+Enter' } : { submit: 'Control+Shift+Enter' }}
      onSubmit={handoffStep ? () => start('handoff') : canResume ? () => start('resume') : async () => { setStep('handoff') }}
      onSave={canResume && !handoffStep ? async () => { setStep('handoff') } : undefined} saveLabel={continuationLabels.handoff} saveDisabled={empty}>
      {draft.notice}
      {!handoffStep ? <>
        <RichTextInput autoFocus label={tr('tasks.taskGoal')} value={goal} placeholder={tr('tasks.whatShouldChange')} onChange={setGoal}
          instructions={collaborationSource||parent.collaboration?undefined:instructionChoices} projectId={parent.project.id} />
        {reviewItem && <ExternalLink href={`#/runs/${encodeURIComponent(parent.id)}?review=1`}>{tr('tasks.viewOriginalReview')}</ExternalLink>}
        {reviewItem?.review?.screenshot && <div>
          <Check checked={includeScreenshot} onChange={setIncludeScreenshot}>{tr('tasks.sendReviewScreenshotToExecutor')}</Check>
          <ExternalLink href={goalImageUrl(parent.id, reviewImageId(reviewItem.id))}>{tr('tasks.viewOriginalScreenshot')}</ExternalLink>
        </div>}
        {recovering && <p className="caption">{tr('tasks.continuationHint')}{parent.readOnly && !write ? tr('tasks.readOnlyPermissions') : tr('tasks.writesRequireManualApproval')}</p>}
        {recovering && !!parent.recovery?.followups.length && <details className="optional-fields">
          <DisclosureSummary>{tr('tasks.unsentFollowUps')}</DisclosureSummary>
          <div className="optional-body">{parent.recovery.followups.map(item => <div key={item.id} className="recovery-draft">
            <p>{item.text}</p>
            <button type="button" className="button compact" onClick={() => setGoal(value => ({
              ...value, text: [value.text, item.text].filter(Boolean).join('\n\n'),
            }))}>{tr('tasks.addToGoal')}</button>
          </div>)}</div>
        </details>}
        {!readOnly && sourceEngine && <Check checked={inspect} onChange={setInspect} disabled={!!inspectReason}
          detail={inspectReason ?? tr('tasks.startAReadOnlySessionWith')}>{tr('tasks.readOnlyTask')}</Check>}
        {readOnly && <Check checked={write} onChange={setWrite} detail={tr('tasks.startAWritingSessionWithSaved')}>{tr('tasks.allowWorkspaceWrites')}</Check>}
        {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
        {!write && !canResume && <p className="caption">{resumeDrift ? tr('tasks.originalExecutorChanged') : tr('tasks.aNewSessionWillUseThe')}</p>}
        {canResume && !recovering && <SessionContext key={parent.id} runId={parent.id} />}
      </> : <>
        <p className="caption">{tr('tasks.handoffSessionHint')}</p>
        <div className="handoff-goal">
          <span className="caption">{tr('tasks.taskGoal')}</span>
          <RichTextContent value={goal} />
        </div>
        <Field label={tr('tasks.executor')} detail={executorDetail}>
          <Select autoFocus value={executorId} options={executorOptions} onValueChange={setExecutorId} />
        </Field>
        {executorChanged && <p className="caption">{tr('tasks.handoffExecutorChanged')}</p>}
        {!readOnly && sourceEngine && <Check checked={inspect} onChange={setInspect} disabled={!!inspectReason}
          detail={inspectReason ?? tr('tasks.startAReadOnlySessionWith')}>{tr('tasks.readOnlyTask')}</Check>}
        {readOnly && <Check checked={write} onChange={setWrite} detail={tr('tasks.startAWritingSessionWithSaved')}>{tr('tasks.allowWorkspaceWrites')}</Check>}
        {targetBlocker && readOnly && !write && <ErrorLine text={targetBlocker} />}
        {warning && <p className="task-execution-warning" role="alert">{warning}</p>}
      </>}
      <p className="caption">{tr('tasks.sameOsProcessRisk')}</p>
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
  let detail = tr('tasks.loadingUsage')
  if (usage?.source === 'unavailable') detail = tr('tasks.noUsageRecords')
  if (usage?.source === 'estimated') detail = tr('tasks.estimatedTokens', { tokens: formatContextTokens(usage.used) })
  if (usage?.source === 'reported') {
    const used = formatContextTokens(usage.used)
    detail = usage.limit ? tr('tasks.windowUsage', { used: used, total: formatContextTokens(usage.limit) }) : tr('tasks.reportedTokens', { tokens: used })
  }
  return <div className={`continuation-context${high ? ' continuation-context--warning' : ''}`}>
    <div className="continuation-context-heading">
      <strong>{tr('tasks.sessionContext')}</strong>
      {percent !== undefined && <strong>{percent}%</strong>}
    </div>
    {percent !== undefined && <progress className="meter" aria-label={tr('tasks.contextUsage')} value={percent} max={100} />}
    <p className="caption" role="status">
      {detail}
      {high && <span className="continuation-context-warning">
        <TriangleAlert size={15} aria-hidden="true" />{tr('tasks.lowContextWarning')} </span>}
    </p>
  </div>
}
