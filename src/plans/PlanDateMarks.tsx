import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { useRef, useState } from 'react'
import type { CSSProperties, FormEvent, PointerEventHandler } from 'react'
import { Plus, X } from 'lucide-react'
import type { PlanDayMark, PlanDayMarks } from '../../shared/contracts.ts'
import { planMarkLabelMax } from '../../shared/plans.ts'
import { request } from '../api.ts'
import { contrastRatio, markInk } from './mark-contrast.ts'
import { Dialog, ErrorLine, Field, message } from '../components/ui.tsx'

const presets = [
  { get title() { return tr('plans.addDayOff') }, mark: { label: '休', style: 'border', color: '#27966b' } },
  { get title() { return tr('plans.addHoliday') }, mark: { label: '假', style: 'fill', color: '#f5c66c' } },
  { get title() { return tr('plans.customMarker') }, mark: { label: '', style: 'border', color: '#005fff' } },
] satisfies { title: string; mark: PlanDayMark }[]

export function PlanMarkChip({ mark, onPointerEnter, onPointerLeave }: {
  mark: PlanDayMark; onPointerEnter?: PointerEventHandler<HTMLSpanElement>; onPointerLeave?: PointerEventHandler<HTMLSpanElement>
}) {
  const style = { '--mark-color': mark.color, '--mark-ink': mark.style === 'fill' ? markInk(mark.color) : undefined } as CSSProperties
  return <span className={`plan-mark-chip ${mark.style}`} title={onPointerEnter ? undefined : mark.label} style={style}
    onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>{mark.label}</span>
}

export function PlanDateMarksEditor({ date, marks, close, onSave }: {
  date: string; marks: PlanDayMark[]; close: () => void; onSave: (entry: PlanDayMarks) => void
}) {
  const [draft, setDraft] = useState(() => marks.map((mark, key) => ({ key, mark })))
  const nextKey = useRef(draft.length)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function add(mark: PlanDayMark) {
    const key = nextKey.current++
    setDraft(previous => [...previous, { key, mark }])
  }

  function update(key: number, patch: Partial<PlanDayMark>) {
    setDraft(previous => previous.map(row => row.key === key ? { key, mark: { ...row.mark, ...patch } } : row))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      onSave(await request<PlanDayMarks>(`/config/plan-day-marks/${encodeURIComponent(date)}`, 'PUT', { marks: draft.map(row => row.mark) }))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <Dialog title={tr('plans.markDate')} note={date} onClose={() => { if (!busy) close() }}>
    <form className="edit-form plan-marks-form" onSubmit={save}>
      <div className="dialog-body">
        <div className="action-row">{presets.map(({ title, mark }) =>
          <button className="button compact" key={title} type="button" disabled={busy} onClick={() => add(mark)}><Plus size={15} />{title}</button>)}</div>
        {draft.map(({ key, mark }, index) => <fieldset className="plan-mark-fields" key={key} disabled={busy} aria-label={tr('plans.markDay', { date: index + 1 })}>
          <div className="plan-mark-row-heading">
            <PlanMarkChip mark={mark.label.trim() ? mark : { ...mark, label: tr('plans.marker') }} />
            <button className="icon-button danger-icon" type="button" aria-label={tr('plans.clearMark', { date: index + 1 })} title={tr('plans.removeMarker')}
              onClick={() => setDraft(previous => previous.filter(row => row.key !== key))}><X size={15} /></button>
          </div>
          <div className="plan-mark-inputs">
            <Field label={tr('plans.markerName')}><input value={mark.label} onChange={event => update(key, { label: event.target.value })}
              required maxLength={planMarkLabelMax} /></Field>
            <Field label={tr('plans.style')}><Select value={mark.style} onChange={event => update(key, { style: event.target.value as PlanDayMark['style'] })}>
              <option value="border">{tr('plans.border')}</option><option value="fill">{tr('plans.background')}</option>
            </Select></Field>
            <Field label={tr('plans.color')}><input type="color" value={mark.color} onChange={event => update(key, { color: event.target.value })} /></Field>
          </div>
          {mark.style === 'fill' && <p className="caption plan-mark-contrast">
            {tr('plans.contrastHint', { color: markInk(mark.color) === '#000000' ? tr('plans.black') : tr('plans.white'), ratio: contrastRatio(mark.color, markInk(mark.color)).toFixed(1) })}
          </p>}
          <Field label={tr('components.notes')}><textarea rows={2} value={mark.notes ?? ''} onChange={event => update(key, { notes: event.target.value })} /></Field>
        </fieldset>)}
        <ErrorLine text={error} />
      </div>
      <div className="dialog-footer">
        <button className="button" type="button" disabled={busy} onClick={close}>{tr('common.cancel')}</button>
        <button className="button primary" disabled={busy}>{busy ? tr('preferences.saving') : tr('plans.saveMarker')}</button>
      </div>
    </form>
  </Dialog>
}
