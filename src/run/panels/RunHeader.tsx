import { Archive, ArrowRight, MessageSquare, MessageSquarePlus, Pencil, Play, Plus, RotateCcw, Square, Trash2 } from 'lucide-react'
import { canDeleteUnstartedTask, inheritedArchiveLabels } from '../../../shared/contracts.ts'
import type { Run, RunRecord, RunStatus } from '../../../shared/contracts.ts'
import { ExecutionBadge, RunNow } from '../../tasks/RunNow.tsx'

export function RunHeader({
  run, title, canRename, titleDraft, titleError, renaming, busy, busyAction, status, atBranchTip, branchLatestRunId,
  inheritedArchive, iterationArchived, projectArchived, editable, canContinue, retry, retryLabel, actionable, pending,
  needsReply, onStart, onPending, onContinue, onNewTask, onEdit, onDelete, onStop, onRetry, onTitleBegin, onTitleChange,
  onTitleCancel, onTitleSave, onError, accept,
}: {
  run: Run; title: string; canRename: boolean; titleDraft: string | null; titleError: string; renaming: boolean
  busy: boolean; busyAction: string; status: RunStatus; atBranchTip: boolean; branchLatestRunId?: string
  inheritedArchive?: 'project' | 'iteration'; iterationArchived: boolean; projectArchived: boolean; editable: boolean
  canContinue: boolean; retry: boolean; retryLabel: string; actionable: boolean; pending: boolean; needsReply: boolean
  onStart: () => void; onPending: () => void; onContinue: () => void; onNewTask: (run: Run) => void
  onEdit: (run: Run) => void; onDelete: () => void; onStop: () => void; onRetry: () => void
  onTitleBegin: () => void; onTitleChange: (value: string) => void; onTitleCancel: () => void
  onTitleSave: (value: string) => void | Promise<void>; onError: (error: string) => void; accept: (record: RunRecord) => void
}) {
  const saved = status === 'saved'
  return <div className="run-heading">
    <div className="run-title-row">
      <h1>{canRename ? titleDraft !== null
        ? <input className="run-title-input" aria-label="任务名称" aria-invalid={!!titleError} maxLength={150} autoFocus
          readOnly={renaming} value={titleDraft} onChange={event => onTitleChange(event.target.value)}
          onBlur={event => void onTitleSave(event.currentTarget.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') { event.preventDefault(); void onTitleSave(event.currentTarget.value) }
            if (event.key === 'Escape' && !renaming) onTitleCancel()
          }} />
        : <button className="run-title-button" type="button" title="点击修改任务名称" disabled={busy} onClick={onTitleBegin}>
          {title}
        </button> : title}</h1>
      <ExecutionBadge run={run} />
      <span className="run-scope">
        <a href={`#/projects/${run.project.id}`}>{run.project.name}</a>
        {run.iteration && <><span className="run-scope-sep">/</span><a href={`#/projects/${run.project.id}/iterations/${run.iteration.id}`}>{run.iteration.name}</a></>}
      </span>
      {inheritedArchive && <span className="chip"><Archive size={13} aria-hidden="true" />{inheritedArchiveLabels[inheritedArchive]}</span>}
    </div>
    <div className="action-row" role="group" aria-label="任务操作">
      {saved && !iterationArchived && !projectArchived && <button className="button compact primary" disabled={busy} onClick={onStart}><Play size={15} />{busyAction === 'start' ? '正在检查…' : '开始任务'}</button>}
      {pending && actionable && <button className="button compact primary" type="button" onClick={onPending}>
        <MessageSquare size={15} aria-hidden="true" />{needsReply ? '去回复' : '查看待处理请求'}</button>}
      {canContinue && status !== 'interrupted' && <div className="new-task-actions">
        <button className={`button compact${retry ? '' : ' primary'}`} type="button" disabled={busy}
          onClick={onContinue}><MessageSquarePlus size={15} />继续修改</button>
        <button className="button compact" type="button" disabled={busy} aria-label="新建任务" title="新建任务"
          onClick={() => onNewTask(run)}><Plus size={15} aria-hidden="true" /></button>
      </div>}
      {!atBranchTip && <a className={`button compact run-branch-latest${actionable || retry ? '' : ' primary'}`} href={`#/runs/${encodeURIComponent(branchLatestRunId!)}`}>
        查看本分支最新任务<ArrowRight size={15} aria-hidden="true" />
      </a>}
      {editable && <button className="button compact" disabled={busy} onClick={() => onEdit(run)}><Pencil size={15} />编辑任务</button>}
      {canDeleteUnstartedTask(run) && <button type="button" className="button compact danger" disabled={busy}
        onClick={() => void onDelete()}><Trash2 size={15} />{busyAction === 'delete' ? '正在删除…' : '删除任务'}</button>}
      {status === 'queued' && <RunNow key={run.id} run={run} disabled={busy} onStart={accept} onError={onError} />}
      {actionable && <button className="button compact danger" disabled={busy} onClick={() => { if (window.confirm(`停止任务「${run.title}」？`)) onStop() }}><Square size={14} />停止</button>}
      {retry && <button className={`button compact${status === 'interrupted' && canContinue ? '' : ' primary'}`} disabled={busy}
        onClick={onRetry}><RotateCcw size={15} />{retryLabel}</button>}
    </div>
  </div>
}
