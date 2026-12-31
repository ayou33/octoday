import type { nextAction } from '../run-next-action.ts'
import { useState } from 'react'
import { TaskActionSlot } from '../../tasks/TaskActionSlot.tsx'
import { tr } from '../../i18n/index.ts'
import { inheritedArchiveLabels } from '../../i18n/labels.ts'
import { Archive, ArrowRight, MessageSquare, MessageSquarePlus, Pencil, Play, Plus, ShieldAlert, RotateCcw, Square, Trash2 } from 'lucide-react'
import { canDeleteUnstartedTask } from '../../../shared/contracts.ts'
import type { Run, RunRecord, RunStatus } from '../../../shared/contracts.ts'
import { ExecutionBadge, RunNow } from '../../tasks/RunNow.tsx'
import { ConfirmDialog } from '../../components/ui.tsx'
import { ScopePath } from '../../components/ScopePath.tsx'

export function RunHeader({
  run, title, canRename, titleDraft, titleError, renaming, busy, busyAction, status, atBranchTip, branchLatestRunId,
  inheritedArchive, iterationArchived, projectArchived, editable, canContinue, retry, retryLabel, actionable, pending,
  proposalPrimary, recommendation, onRecommended, permission, needsReply, onStart, onPending, onContinue, onNewTask, onEdit, onDelete, onStop, onRetry, onTitleBegin, onTitleChange,
  onTitleCancel, onTitleSave, onError, accept,
}: {
  run: Run; title: string; canRename: boolean; titleDraft: string | null; titleError: string; renaming: boolean
  busy: boolean; busyAction: string; status: RunStatus; atBranchTip: boolean; branchLatestRunId?: string
  inheritedArchive?: 'project' | 'iteration'; iterationArchived: boolean; projectArchived: boolean; editable: boolean
  canContinue: boolean; retry: boolean; retryLabel: string; actionable: boolean; pending: boolean; permission: boolean; needsReply: boolean
  proposalPrimary: boolean; recommendation: ReturnType<typeof nextAction>; onRecommended: () => void
  onStart: () => void; onPending: () => void; onContinue: () => void; onNewTask: (run: Run) => void
  onEdit: (run: Run) => void; onDelete: () => void; onStop: () => void; onRetry: () => void
  onTitleBegin: () => void; onTitleChange: (value: string) => void; onTitleCancel: () => void
  onTitleSave: (value: string) => void | Promise<void>; onError: (error: string) => void; accept: (record: RunRecord) => void
}) {
  const saved = status === 'saved'
  const continuePrimary = !proposalPrimary && !recommendation && (!retry || status === 'stopped')
  const retryPrimary = !recommendation && (!canContinue || status === 'succeeded')
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [confirmingStop, setConfirmingStop] = useState(false)
  return <>
    <div className="run-heading">
    <div className="run-title-row">
      <h1>{canRename ? titleDraft !== null
        ? <input className="run-title-input" aria-label={tr('run.taskName')} aria-invalid={!!titleError} maxLength={150} autoFocus
          readOnly={renaming} value={titleDraft} onChange={event => onTitleChange(event.target.value)}
          onBlur={event => void onTitleSave(event.currentTarget.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') { event.preventDefault(); void onTitleSave(event.currentTarget.value) }
            if (event.key === 'Escape' && !renaming) onTitleCancel()
          }} />
        : <button className="run-title-button" type="button" title={tr('run.clickToRename')} disabled={busy} onClick={onTitleBegin}>
          {title}
        </button> : title}</h1>
      <ExecutionBadge run={run} />
      <span className="run-scope"><ScopePath items={[
        <a key="project" href={`#/projects/${run.project.id}`}>{run.project.name}</a>,
        run.iteration && <a key="iteration" href={`#/projects/${run.project.id}/iterations/${run.iteration.id}`}>{run.iteration.name}</a>,
      ]} /></span>
      {inheritedArchive && <span className="chip"><Archive size={12} aria-hidden="true" />{inheritedArchiveLabels[inheritedArchive]}</span>}
    </div>
    <div className="action-row" role="group" aria-label={tr('run.taskActions')}>
      {run.iteration && !iterationArchived && !projectArchived && <TaskActionSlot key={run.id} id={run.id} project={run.project.id} iteration={run.iteration.id}/>}
      {saved && !iterationArchived && !projectArchived && <button className="button compact primary" disabled={busy} onClick={onStart}><Play size={15} />{busyAction === 'start' ? tr('run.checking') : tr('tasks.startTask')}</button>}
      {pending && actionable && <button className="button compact primary" type="button" onClick={onPending}>
        {permission ? <><ShieldAlert size={15} aria-hidden="true" />{tr('run.reviewPermission')}</>
          : <><MessageSquare size={15} aria-hidden="true" />{needsReply ? tr('run.reply') : tr('run.viewPendingRequest')}</>}</button>}
      {recommendation && (recommendation.kind === 'followup'
        ? <a className="button compact primary" href={'#/runs/' + encodeURIComponent(recommendation.id)}>{tr('run.viewFollowUp')}</a>
        : <button className="button compact primary" type="button" disabled={busy} onClick={onRecommended}>
          {recommendation.kind === 'inspect' ? tr(recommendation.check.kind === 'test' ? 'run.inspectTests'
            : recommendation.check.kind === 'files' ? 'run.inspectFiles' : 'run.viewStage')
            : tr(recommendation.kind === 'fix' ? 'run.fixNext' : 'run.reviewNext')}
        </button>)}
      {canContinue && status !== 'interrupted' && <div className="new-task-actions">
        <button className={`button compact${continuePrimary ? ' primary' : ''}`} type="button" disabled={busy}
          onClick={onContinue}><MessageSquarePlus size={15} />{tr('run.continue')}</button>
        <button className="button compact" type="button" disabled={busy} aria-label={tr('tasks.create')} title={tr('tasks.create')}
          onClick={() => onNewTask(run)}><Plus size={15} aria-hidden="true" /></button>
      </div>}
      {!atBranchTip && <a className={`button compact run-branch-latest${actionable || retry ? '' : ' primary'}`} href={`#/runs/${encodeURIComponent(branchLatestRunId!)}`}>
        {tr('run.latestTaskOnThisBranch')}<ArrowRight size={15} aria-hidden="true" />
      </a>}
      {editable && <button className="button compact" disabled={busy} onClick={() => onEdit(run)}><Pencil size={15} />{tr('tasks.editTask')}</button>}
      {canDeleteUnstartedTask(run) && <button type="button" className="button compact danger" disabled={busy}
        onClick={() => setConfirmingDelete(true)}><Trash2 size={15} />{busyAction === 'delete' ? tr('projects.deleting') : tr('run.deleteTask')}</button>}
      {status === 'queued' && <RunNow key={run.id} run={run} disabled={busy} onStart={accept} onError={onError} />}
      {actionable && <button className="button compact danger" disabled={busy} onClick={() => setConfirmingStop(true)}><Square size={14} />{tr('run.stop')}</button>}
      {retry && <button className={`button compact${retryPrimary ? ' primary' : ''}`} disabled={busy}
        onClick={onRetry}><RotateCcw size={15} />{retryLabel}</button>}
    </div>
    </div>
    {confirmingDelete && <ConfirmDialog title={tr('run.deleteTaskPrompt', { name: run.title })} confirmLabel={tr('run.deleteTask')} busy={busy}
      onClose={() => { if (!busy) setConfirmingDelete(false) }} onConfirm={() => { setConfirmingDelete(false); onDelete() }} />}
    {confirmingStop && <ConfirmDialog title={tr('run.confirmStop', { name: run.title })} confirmLabel={tr('run.stop')} busy={busy}
      onClose={() => { if (!busy) setConfirmingStop(false) }} onConfirm={() => { setConfirmingStop(false); onStop() }} />}
  </>
}
