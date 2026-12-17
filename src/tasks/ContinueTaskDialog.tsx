import { tr } from '../i18n/index.ts'
import { continuationLabels } from '../i18n/labels.ts'
import { useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { continuationSession } from '../../shared/continuations.ts'
import type { SessionContextUsage } from '../../shared/continuations.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Catalog, Dispatch, Run } from '../../shared/contracts.ts'
import { effectiveInstructionChoices } from '../rich-text/skill-readability.ts'
import { readOnlyBlocker, readOnlyWarning } from '../i18n/read-only.ts'
import { goalImageUrl } from '../../shared/goal-images.ts'
import { reviewImageId } from '../../shared/task-review.ts'
import type { ReviewItem } from '../../shared/task-review.ts'
import { read, request } from '../api.ts'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import { draftPrefix, restoreText } from './task-draft.ts'
import { useTaskDraft } from './useTaskDraft.tsx'
import { taskGoalPayload, taskGoalValue } from './task-goal.ts'
import { Check, Dialog, DisclosureSummary, EditForm } from '../components/ui.tsx'

export function ContinueTaskDialog({ dataDirectory, parent, reviewItem, handoffOnly, catalog, close, onStart }: {
  dataDirectory: string; parent: Run; reviewItem?: ReviewItem; handoffOnly?: boolean; catalog: Catalog; close: () => void; onStart: (run: Run) => void
}) {
  const [goal, setGoal] = useState(() => {
    if (!reviewItem) return taskGoalValue()
    const evidence = reviewItem.review?.evidence
    const attempt = evidence && parent.attempts[evidence.stage]?.find(attempt => attempt.number === evidence.attempt)
    const reference = evidence && [parent.stages[evidence.stage]?.name, tr('tasks.attemptNumber', { number: evidence.attempt }),
      evidence.kind === 'files' ? evidence.path : tr('tasks.testExitCode', { code: attempt?.test?.code ?? tr('run.unknown') })].filter(Boolean).join(' · ')
    const text = [tr('tasks.fixReview', { name: reviewItem.text }), reviewItem.review?.note, reference && tr('tasks.existingEvidence', { name: reference })].filter(Boolean).join('\n\n')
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
  const instructionChoices = effectiveInstructionChoices(catalog.instructions, catalog.skills, parent.project,
    { engine: sourceEngine, apiFiles: parent.apiFiles, directory: parent.workspaceDirectory ?? parent.project.directory })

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

  const shortcutHint = write ? tr('tasks.ctrlEnterToStartAWriting') : canResume
    ? tr('tasks.ctrlEnterToContinueCtrlShift')
    : tr('tasks.ctrlShiftEnterToStartWith')

  return <Dialog title={recovering ? tr('run.recoverTask') : tr('run.continue')} note={shortcutHint} onClose={close}>
    <EditForm onClose={close} submitLabel={write ? tr('tasks.startWritingSession') : continuationLabels[canResume ? 'resume' : 'handoff']} submitDisabled={empty}
      shortcuts={write ? { submit: 'Control+Enter' } : canResume ? { submit: 'Control+Enter', save: 'Control+Shift+Enter' } : { submit: 'Control+Shift+Enter' }}
      onSubmit={() => start(canResume ? 'resume' : 'handoff')}
      onSave={canResume ? () => start('handoff') : undefined} saveLabel={continuationLabels.handoff} saveDisabled={empty}>
      {draft.notice}
      <RichTextInput autoFocus label={tr('tasks.taskGoal')} value={goal} placeholder={tr('tasks.whatShouldChange')} onChange={setGoal}
        instructions={instructionChoices} projectId={parent.project.id} />
      {reviewItem && <a href={`#/runs/${encodeURIComponent(parent.id)}?review=1`} target="_blank" rel="noreferrer">{tr('tasks.viewOriginalReview')}</a>}
      {reviewItem?.review?.screenshot && <div>
        <Check checked={includeScreenshot} onChange={setIncludeScreenshot}>{tr('tasks.sendReviewScreenshotToExecutor')}</Check>
        <a href={goalImageUrl(parent.id, reviewImageId(reviewItem.id))} target="_blank" rel="noreferrer">{tr('tasks.viewOriginalScreenshot')}</a>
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
      {canResume && !recovering && <SessionContext key={parent.id} runId={parent.id} />}
      {!write && !canResume && <p className="caption">{tr('tasks.aNewSessionWillUseThe')}</p>}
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
    {percent !== undefined && <progress aria-label={tr('tasks.contextUsage')} value={percent} max={100} />}
    <p className="caption" role="status">
      {detail}
      {high && <span className="continuation-context-warning">
        <TriangleAlert size={15} aria-hidden="true" />{tr('tasks.lowContextWarning')} </span>}
    </p>
  </div>
}
