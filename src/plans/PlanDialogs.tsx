import { useEffect, useState } from 'react'
import { ChevronRight, Download } from 'lucide-react'
import type { Iteration, RunGroup } from '../../shared/contracts.ts'
import { planPostponementNoteMax, planStatusLabels } from '../../shared/plans.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, ErrorLine, Field, message } from '../components/ui.tsx'
import { LatestExecutionStatus } from '../tasks/TaskListStatus.tsx'
import type { CalendarPlan } from './plan-calendar.ts'

export function IterationPlanDialog({ iteration, close, onReport }: { iteration: Iteration; close: () => void; onReport: () => void }) {
  const [records, setRecords] = useState<RunGroup[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ projectId: iteration.projectId, iterationId: iteration.id, limit: '30' })
    void request<RunGroup[]>(`/runs/recent-groups?${query}`, 'GET', undefined, controller.signal)
      .then(setRecords).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [iteration.projectId, iteration.id])
  const href = `#/projects/${encodeURIComponent(iteration.projectId)}/iterations/${encodeURIComponent(iteration.id)}`
  return <Dialog title={iteration.name} note={iteration.schedule
    ? `${iteration.schedule.startDate} 至 ${iteration.schedule.endDate} · 迭代排期 ${planStatusLabels[iteration.schedule.status]}` : undefined} onClose={close}>
    <div className="dialog-body plan-linked-tasks">
      <div className="plan-linked-tasks-heading">
        <h3 id="plan-linked-tasks-title">最近关联任务</h3>
        {!!records?.length && <span className="caption">显示 {records.length} 项</span>}
      </div>
      <ErrorLine text={error} />
      {!records ? !error && <p className="caption plan-linked-tasks-placeholder" role="status">正在读取任务…</p>
        : !records.length ? <p className="caption plan-linked-tasks-placeholder">暂无关联任务。</p>
        : <ul className="plan-linked-task-list" role="list" aria-labelledby="plan-linked-tasks-title">{records.map(({ source, runs }) => {
          const latest = runs[0] ?? source
          return <li key={source.id}>
            <a className="plan-linked-task-row" href={`#/runs/${encodeURIComponent(latest.id)}`}>
              <span className="plan-linked-task-title">{source.title}</span>
              <LatestExecutionStatus status={latest.status} blocker={latest.resultBlocker} showLabel />
              <ChevronRight className="plan-linked-task-arrow" size={15} aria-hidden="true" />
            </a>
          </li>
        })}</ul>}
    </div>
    <div className="dialog-footer"><a className="button" href={href}>打开迭代</a>
      <button className="button primary" type="button" onClick={onReport}><Download size={16} />导出任务总结</button></div>
  </Dialog>
}

export function PostponeDialog({ item, close, save }: { item: CalendarPlan; close: () => void; save: (note: string) => Promise<void> }) {
  const [note, setNote] = useState('')
  return <Dialog title="延期到今天" note={item.name} onClose={close}>
    <EditForm onClose={close} submitLabel="确认延期" onSubmit={() => save(note.trim())}>
      <Field label="延期说明（可选）">
        <textarea rows={3} maxLength={planPostponementNoteMax} value={note} onChange={event => setNote(event.target.value)} />
      </Field>
    </EditForm>
  </Dialog>
}
