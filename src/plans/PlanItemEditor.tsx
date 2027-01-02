import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { planStatusLabels } from '../i18n/labels.ts'
import { useState } from 'react'
import type { FormEvent } from 'react'
import type { Catalog, PlanItem } from '../../shared/contracts.ts'
import { nextPlanDate, planFullName } from './plan-calendar.ts'
import { planDateError } from '../i18n/plan-validation.ts'
import { planPostponementNoteMax, planStatuses } from '../../shared/plans.ts'
import { ConfirmDialog, Dialog, ErrorLine, Field, message } from '../components/ui.tsx'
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
  const [confirming, setConfirming] = useState(false)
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
    if (busy) return
    setConfirming(false)
    setBusy(true)
    setError('')
    try {
      await onDelete()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <>
    <Dialog title={item.id ? tr('plans.editPlan') : tr('plans.addItem')} onClose={() => { if (!busy) close() }}>
    <form className="edit-form" onSubmit={submit}>
      <div className="dialog-body">
        {!item.id && <Field label={tr('plans.source')}><Select value={kind} disabled={busy} onChange={event => {
          setKind(event.target.value as typeof kind)
          setTarget(undefined)
          setError('')
        }}>
          <option value="manual">{tr('plans.standalonePlan')}</option>
          <option value="tasks">{tr('plans.linkProjectTask')}</option>
          <option value="iterations">{tr('plans.linkIteration')}</option>
        </Select></Field>}
        {kind === 'manual' ? <Field label={tr('components.name')}><input value={draft.name} onChange={event => set('name', event.target.value)} required maxLength={150} disabled={busy} /></Field>
          : <PlanLinkPicker key={kind} catalog={catalog} kind={kind} disabled={busy} onSelect={value => { setTarget(value); if (value) set('status', value.status) }} />}
        <PlanDateFields startDate={draft.startDate} endDate={draft.endDate} disabled={busy}
          onStartChange={startDate => {
            setDraft(previous => ({ ...previous, startDate, ...(autoEnd && startDate && { endDate: nextPlanDate(startDate) }),
              ...(kind === 'manual' && !item.id && !statusTouched && startDate && { status: startDate === today ? 'in-progress' : 'planned' }) }))
          }} onEndChange={endDate => {
            setAutoEnd(false)
            set('endDate', endDate)
          }} />
        <Field label={tr('components.status')}><Select value={draft.status} onChange={event => { setStatusTouched(true); set('status', event.target.value as PlanItem['status']) }} disabled={busy}>
          {planStatuses.map(status => <option key={status} value={status}>{planStatusLabels[status]}</option>)}
        </Select></Field>
        <Field label={tr('components.notes')}><textarea value={draft.notes} onChange={event => set('notes', event.target.value)} rows={3} disabled={busy} /></Field>
        {item.id && <Field label={tr('projects.reasonForDelayOptional')}><textarea value={draft.postponementNote ?? ''} maxLength={planPostponementNoteMax}
          onChange={event => set('postponementNote', event.target.value)} rows={2} disabled={busy} /></Field>}
        <ErrorLine text={error} />
      </div>
      <div className="dialog-footer plan-editor-footer">
        {item.id && !isDerivedPlan(item) && <button className="button plain plan-delete" type="button" disabled={busy} onClick={() => setConfirming(true)}>{tr('plans.deleteItem')}</button>}
        {isDerivedPlan(item) && <button className="button plain" type="button" disabled={busy}
          onClick={onSource}>{item.runId ? tr('plans.openTask') : tr('plans.viewIterationTasks')}</button>}
        <button className="button" type="button" disabled={busy} onClick={close}>{tr('common.cancel')}</button>
        <button className="button primary" disabled={busy || (kind !== 'manual' && !target)}>{busy ? tr('common.submitting') : tr('common.save')}</button>
      </div>
    </form>
    </Dialog>
    {confirming && <ConfirmDialog title={tr('plans.deleteItemPrompt', { name: planFullName(item) })} confirmLabel={tr('plans.deleteItem')} busy={busy}
      onClose={() => { if (!busy) setConfirming(false) }} onConfirm={() => void remove()} />}
  </>
}
