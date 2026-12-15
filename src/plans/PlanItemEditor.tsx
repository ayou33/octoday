import { useState } from 'react'
import type { FormEvent } from 'react'
import type { Catalog, PlanItem } from '../../shared/contracts.ts'
import { nextPlanDate } from './plan-calendar.ts'
import { planDateError, planPostponementNoteMax, planStatuses, planStatusLabels } from '../../shared/plans.ts'
import { Dialog, ErrorLine, Field, message } from '../components/ui.tsx'
import { PlanDateFields } from './PlanDateFields.tsx'
import { PlanLinkPicker } from './PlanLinkPicker.tsx'
import type { PlanLinkKind, PlanLinkTarget } from './PlanLinkPicker.tsx'
import { isDerivedPlan } from './plan-calendar.ts'
import type { CalendarPlan } from './plan-calendar.ts'

export function PlanItemEditor({ item, defaultEnd, today, catalog, close, onSave, onDelete, onSource }: {
  item: CalendarPlan; defaultEnd: boolean; today: string; catalog: Catalog; close: () => void
  onSave: (item: CalendarPlan, target?: PlanLinkTarget) => Promise<void>; onDelete: () => Promise<void>; onSource: () => void
}) {
  const [draft, setDraft] = useState(() => ({ ...item, name: item.linkedName ?? item.name }))
  const [kind, setKind] = useState<'manual' | PlanLinkKind>('manual')
  const [target, setTarget] = useState<PlanLinkTarget>()
  const [autoEnd, setAutoEnd] = useState(defaultEnd)
  const [statusTouched, setStatusTouched] = useState(item.id !== '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof PlanItem>(key: K, value: PlanItem[K]) => setDraft(previous => ({ ...previous, [key]: value }))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (kind !== 'manual' && !target)) return
    const dateError = planDateError(draft)
    if (dateError) { setError(dateError); return }
    setBusy(true)
    setError('')
    try { await onSave(draft, target) }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function remove() {
    if (busy || !window.confirm(`删除计划项「${item.name}」？`)) return
    setBusy(true)
    setError('')
    try {
      await onDelete()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <Dialog title={item.id ? '编辑计划项' : '添加计划项'} onClose={() => { if (!busy) close() }}>
    <form className="edit-form" onSubmit={submit}>
      <div className="dialog-body">
        {!item.id && <Field label="计划来源"><select value={kind} disabled={busy} onChange={event => {
          setKind(event.target.value as typeof kind)
          setTarget(undefined)
          setError('')
        }}>
          <option value="manual">独立计划</option>
          <option value="tasks">关联已有项目任务</option>
          <option value="iterations">关联已有迭代</option>
        </select></Field>}
        {kind === 'manual' ? <Field label="名称"><input value={draft.name} onChange={event => set('name', event.target.value)} required maxLength={150} disabled={busy} /></Field>
          : <PlanLinkPicker key={kind} catalog={catalog} kind={kind} disabled={busy} onSelect={setTarget} />}
        <PlanDateFields startDate={draft.startDate} endDate={draft.endDate} disabled={busy}
          onStartChange={startDate => {
            setDraft(previous => ({ ...previous, startDate, ...(autoEnd && startDate && { endDate: nextPlanDate(startDate) }),
              ...(!item.id && !statusTouched && startDate && { status: startDate === today ? 'in-progress' : 'planned' }) }))
          }} onEndChange={endDate => {
            setAutoEnd(false)
            set('endDate', endDate)
          }} />
        <Field label="状态"><select value={draft.status} onChange={event => { setStatusTouched(true); set('status', event.target.value as PlanItem['status']) }} disabled={busy}>
          {planStatuses.map(status => <option key={status} value={status}>{planStatusLabels[status]}</option>)}
        </select></Field>
        <Field label="备注"><textarea value={draft.notes} onChange={event => set('notes', event.target.value)} rows={3} disabled={busy} /></Field>
        {item.id && <Field label="延期说明（可选）"><textarea value={draft.postponementNote ?? ''} maxLength={planPostponementNoteMax}
          onChange={event => set('postponementNote', event.target.value)} rows={2} disabled={busy} /></Field>}
        <ErrorLine text={error} />
      </div>
      <div className="dialog-footer plan-editor-footer">
        {item.id && !isDerivedPlan(item) && <button className="button plain plan-delete" type="button" disabled={busy} onClick={() => void remove()}>删除计划项</button>}
        {isDerivedPlan(item) && <button className="button plain" type="button" disabled={busy}
          onClick={onSource}>{item.runId ? '打开任务' : '查看迭代关联任务'}</button>}
        <button className="button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy || (kind !== 'manual' && !target)}>{busy ? '正在提交…' : '保存'}</button>
      </div>
    </form>
  </Dialog>
}
