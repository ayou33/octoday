import { Select } from '../components/Select.tsx'
import { planStatusLabels } from '../i18n/labels.ts'
import { currentLocale, tr } from '../i18n/index.ts'
import { useConfigSave } from '../components/ConfigConflict.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarRange, ChevronLeft, ChevronRight, Download, Plus, Settings2 } from 'lucide-react'
import type { Catalog, PlanCalendarData } from '../../shared/contracts.ts'
import { planCompleteBlockedReason, planStartBlockedReason } from '../i18n/plan-validation.ts'
import { isPlanOverdue, localPlanDate, planStatuses, scheduledPlanStatus, taskPlanSnapshot } from '../../shared/plans.ts'
import type { PlanDates, PlanScheduleChange } from '../../shared/plans.ts'
import { read, request, saveConfig, updateTaskSchedule } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { PlanCalendar } from './PlanCalendar.tsx'
import { PlanContextMenu } from './PlanContextMenu.tsx'
import type { PlanAction, PlanMenuPoint } from './PlanContextMenu.tsx'
import { PlanDateMarksEditor } from './PlanDateMarks.tsx'
import { PlanReportDialog } from './PlanReportDialog.tsx'
import type { PlanLinkTarget } from './PlanLinkPicker.tsx'
import { IterationPlanDialog, PostponeDialog } from './PlanDialogs.tsx'
import { PlanItemEditor } from './PlanItemEditor.tsx'
import { calendarWeeks, earliestDate, latestDate, moveMonth, nextPlanDate, byPlanOrder, isDerivedPlan } from './plan-calendar.ts'
import type { CalendarPlan } from './plan-calendar.ts'
import { planFullName } from './plan-calendar.ts'
import { ConfirmDialog, Dialog, Empty, ErrorLine, Field, SectionHeading, message } from '../components/ui.tsx'
import { PlanStatusIcon } from '../components/PlanStatusIcon.tsx'
import { readStored, storageKeys, writeStored } from '../storage.ts'
import '../styles/plans.css'

const earliestMonth = earliestDate.slice(0, 7)
const latestMonth = latestDate.slice(0, 7)
const monthName = (month: number) => currentLocale().month === 'short'
  ? new Intl.DateTimeFormat(currentLocale().locale, { month: 'short' }).format(new Date(2000, month - 1, 1)) : month
const planMonthLabel = (month: string) => tr('plans.yearMonth', { year: Number(month.slice(0, 4)), month: monthName(Number(month.slice(5))) })
type WheelBehavior = 'scroll' | 'month' | 'reverse-month'

function savedWheelBehavior(): WheelBehavior {
  const saved = readStored(storageKeys.planWheelBehavior)
  if (saved === 'scroll' || saved === 'month' || saved === 'reverse-month') return saved
  if (readStored(storageKeys.planWheelInverted) === '1') return 'reverse-month'
  return 'scroll'
}

export function PlansView({ catalog, onChange, openRun }: { catalog: Catalog; onChange?: (iterationChanged?: boolean) => void; openRun: (id: string) => void }) {
  const today = localPlanDate()
  const [month, setMonth] = useState(() => today.slice(0, 7))
  const [calendarSnapshot, setCalendarSnapshot] = useState<{ month: string; data: PlanCalendarData }>()
  const [calendarFailure, setCalendarFailure] = useState<{ month: string; text: string }>()
  const [version, invalidateCalendar] = useState(0)
  const calendar = calendarSnapshot?.month === month ? calendarSnapshot.data : undefined
  const calendarError = calendarFailure?.month === month ? calendarFailure.text : ''
  const [report, setReport] = useState<{ iterationId?: string } | null>(null)
  const [planIterationId, setPlanIterationId] = useState('')
  const calendarItems = useMemo<CalendarPlan[]>(() => {
    if (!calendar) return []
    const iterations = calendar.iterations.flatMap(item => item.schedule ? [{
      ...item.schedule, id: `iteration:${item.id}`, iterationId: item.id,
      name: item.name, projectName: calendar.projects[item.projectId], linkedName: item.name, notes: item.schedule.notes ?? '', sourceSummary: item.description,
    }] : [])
    return [...calendar.items, ...iterations, ...calendar.tasks.map((task): CalendarPlan => ({
      id: `task:${task.rootId}`, taskId: task.rootId, runId: task.runId, startDate: task.plan?.startDate ?? task.dueDate, endDate: task.dueDate,
      status: scheduledPlanStatus(task), linkedName: task.title,
      taskSchedule: taskPlanSnapshot({ dueDate: task.dueDate, taskPlan: task.plan }) ?? undefined,
      name: task.title, projectName: calendar.projects[task.projectId], notes: task.plan?.notes ?? '', postponementNote: task.plan?.postponementNote, sourceSummary: task.delivery,
    }))].map(item => {
      const order = calendar.order[item.startDate]
      const index = order?.indexOf(item.id) ?? -1
      return { ...item, calendarOrder: index < 0 ? undefined : index - order.length }
    })
  }, [calendar])
  const [editing, setEditing] = useState<{ item: CalendarPlan; autoEnd?: boolean } | null>(null)
  const planIteration = calendar?.iterations.find(item => item.id === planIterationId)
  const [postponing, setPostponing] = useState<CalendarPlan | null>(null)
  const [markDate, setMarkDate] = useState('')
  const [movingId, setMovingId] = useState('')
  const [menu, setMenu] = useState<{ item: CalendarPlan } & PlanMenuPoint | null>(null)
  const [actingId, setActingId] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<CalendarPlan | null>(null)
  const [monthPicker, setMonthPicker] = useState(false)
  const [pickerYear, setPickerYear] = useState(() => Number(today.slice(0, 4)))
  const monthWrap = useRef<HTMLSpanElement>(null)
  const [wheelBehavior, setWheelBehavior] = useState(savedWheelBehavior)
  const [calendarSettings, setCalendarSettings] = useState(false)
  const [error, setError] = useState('')
  const calendarPanel = useRef<HTMLElement>(null)
  const marksByDate = useMemo(() => new Map(calendar?.marks.map(entry => [entry.id, entry.marks])), [calendar])
  const [firstVisibleDate, lastVisibleDate] = useMemo(() => {
    const dates = calendarWeeks(month).flat().filter((date): date is string => !!date)
    return [dates[0], dates[dates.length - 1]]
  }, [month])
  useEffect(() => {
    const query = new URLSearchParams({ startDate: firstVisibleDate, endDate: lastVisibleDate })
    return pollVisible(async signal => {
      try {
        const data = await read<PlanCalendarData>(`/plans/calendar?${query}`, signal)
        if (!signal.aborted) { setCalendarSnapshot({ month, data }); setCalendarFailure(undefined) }
      } catch (error) {
        if (!signal.aborted) setCalendarFailure({ month, text: message(error) })
      }
    }, 0, 5000, ['catalog', 'plans', 'runs'])
  }, [firstVisibleDate, lastVisibleDate, month, version])

  useEffect(() => {
    writeStored(storageKeys.planWheelBehavior, wheelBehavior)
  }, [wheelBehavior])

  useEffect(() => {
    if (!monthPicker) return
    const close = (event: PointerEvent) => {
      if (!monthWrap.current?.contains(event.target as Node)) setMonthPicker(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMonthPicker(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key) }
  }, [monthPicker])

  useEffect(() => {
    const panel = calendarPanel.current
    if (!panel || monthPicker || menu || wheelBehavior === 'scroll') return
    const state = { accumulated: 0, last: 0, lockedUntil: 0 }
    const onWheel = (event: WheelEvent) => {
      if (document.querySelector('dialog:modal, .task-notifications > details[open]')) return
      if (!event.cancelable || event.ctrlKey || event.shiftKey || event.metaKey || movingId || Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
        !(event.target instanceof Element && event.target.closest('.plan-calendar'))) return
      event.preventDefault()
      const now = performance.now()
      if (now < state.lockedUntil) return
      if (now - state.last > 300) state.accumulated = 0
      state.last = now
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
      state.accumulated += event.deltaY * scale
      if (Math.abs(state.accumulated) < 80) return
      const step = (state.accumulated > 0 ? 1 : -1) * (wheelBehavior === 'reverse-month' ? -1 : 1)
      state.accumulated = 0
      state.lockedUntil = now + 600
      setMonth(current => {
        const next = moveMonth(current, step)
        return next < earliestMonth || next > latestMonth ? current : next
      })
    }
    panel.addEventListener('wheel', onWheel, { passive: false })
    return () => panel.removeEventListener('wheel', onWheel)
  }, [movingId, wheelBehavior, monthPicker, menu])

  function add(startDate: string, endDate?: string) {
    if (movingId) return
    const sameDay = (calendar?.items ?? []).filter(entry => entry.startDate === startDate)
    const order = Math.max(-1, ...sameDay.map(entry => entry.order ?? 0)) + 1
    setEditing({ autoEnd: endDate === undefined, item: {
      id: '', name: '', startDate, endDate: endDate ?? nextPlanDate(startDate), status: startDate === today ? 'in-progress' : 'planned', notes: '', order,
    } })
  }

  function changed(iterationChanged = false) {
    invalidateCalendar(value => value + 1)
    onChange?.(iterationChanged)
  }

  const { save, dialog } = useConfigSave()
  async function updatePlan(item: CalendarPlan, changes: PlanScheduleChange) {
    if (!Object.keys(changes).length) return
    if (item.taskId) await updateTaskSchedule(item.taskId, changes, item.taskSchedule)
    else if (item.iterationId) {
      const { startDate, endDate, status, notes, postponementNote, linkedName } = item
      await request('/plans/iterations/' + encodeURIComponent(item.iterationId), 'PATCH', {
        ...changes, expectedSchedule: { startDate, endDate, status, notes, postponementNote, name: linkedName },
      })
    } else {
      const { calendarOrder, ...original } = item
      await save('plan-items', { ...original, ...changes }, original)
    }
    changed(!!item.iterationId)
  }

  async function saveEditor(draft: CalendarPlan, target?: PlanLinkTarget) {
    const original = editing!.item
    if (target) {
      const { startDate, endDate, status, notes } = draft
      await request(`/plans/${target.kind}/${encodeURIComponent(target.id)}`, 'POST', {
        projectId: target.projectId, startDate, endDate, status, notes, expectedStatus: target.status,
      })
      changed(target.kind === 'iterations')
    } else if (!draft.id) {
      await saveConfig('plan-items', draft)
      changed()
    }
    else {
      const changes: PlanScheduleChange = {
        ...(draft.name !== (original.linkedName ?? original.name) && { name: draft.name }),
        ...(draft.startDate !== original.startDate && { startDate: draft.startDate }),
        ...(draft.endDate !== original.endDate && { endDate: draft.endDate }),
        ...(draft.status !== original.status && { status: draft.status }),
        ...(draft.notes !== original.notes && { notes: draft.notes }),
        ...(draft.postponementNote !== original.postponementNote && { postponementNote: draft.postponementNote }),
      }
      await updatePlan(original, changes)
    }
    setEditing(null)
    const startMonth = draft.startDate.slice(0, 7)
    if ((original.startDate !== draft.startDate || original.endDate !== draft.endDate || !draft.id)
      && (startMonth > month || draft.endDate.slice(0, 7) < month)) setMonth(startMonth)
  }

  async function deletePlan(item: CalendarPlan) {
    if (isDerivedPlan(item)) return
    await request('/config/plan-items/' + encodeURIComponent(item.id), 'DELETE')
    changed()
  }

  async function reorder(item: CalendarPlan, targetIndex: number) {
    if (movingId) return
    const group = calendarItems.filter(entry => entry.startDate === item.startDate).sort(byPlanOrder)
    const from = group.findIndex(entry => entry.id === item.id)
    if (from < 0 || targetIndex < 0 || targetIndex >= group.length || targetIndex === from) return
    group.splice(from, 1)
    group.splice(targetIndex, 0, item)
    const ids = group.map(entry => entry.id)
    setMovingId(item.id)
    setError('')
    try {
      await request('/plans/order', 'POST', { date: item.startDate, ids })
      invalidateCalendar(value => value + 1)
    } catch (error) { setError(tr('plans.couldNotReorderPlans') + message(error)) }
    finally { setMovingId('') }
  }

  async function move(item: CalendarPlan, dates: PlanDates) {
    if (movingId) return
    const patch = {
      ...(item.startDate !== dates.startDate && { startDate: dates.startDate }),
      ...(item.endDate !== dates.endDate && { endDate: dates.endDate }),
    }
    setMovingId(item.id)
    setError('')
    try {
      await updatePlan(item, patch)
    }
    catch (error) { setError(tr('plans.couldNotReschedule') + message(error)) }
    finally { setMovingId('') }
  }

  async function act(action: PlanAction) {
    const target = menu?.item
    if (!target || actingId) return
    setMenu(null)
    if (action === 'postpone') {
      if (isPlanOverdue(target, localPlanDate())) setPostponing(target)
      return
    }
    const reason = action === 'start' ? planStartBlockedReason(target) : action === 'complete' ? planCompleteBlockedReason(target) : ''
    if (reason) { setError(reason); return }
    if (action === 'delete') {
      if (!isDerivedPlan(target)) setDeleteTarget(target)
      return
    }
    setActingId(target.id)
    setError('')
    try {
      if (action === 'complete') await updatePlan(target, { status: 'done' })
      else {
        const date = localPlanDate()
        await updatePlan(target, { status: 'in-progress', startDate: date, endDate: target.endDate < date ? date : target.endDate })
        setMonth(date.slice(0, 7))
      }
    } catch (error) { setError(message(error)) }
    finally { setActingId('') }
  }

  async function removePlan() {
    const target = deleteTarget
    if (!target || actingId) return
    setDeleteTarget(null)
    setActingId(target.id)
    setError('')
    try {
      await deletePlan(target)
    } catch (error) { setError(message(error)) }
    finally { setActingId('') }
  }

  return <>
    {dialog}
    {deleteTarget && <ConfirmDialog title={tr('plans.delete', { name: planFullName(deleteTarget) })} confirmLabel={tr('plans.deleteItem')} busy={!!actingId}
      onClose={() => { if (!actingId) setDeleteTarget(null) }} onConfirm={() => void removePlan()} />}
    <SectionHeading title={tr('plans.schedule')}>
      <button className="button" type="button" onClick={() => setReport({})}><Download size={17} />{tr('plans.exportSummary')}</button>
      <button className="button primary" type="button" disabled={!calendar || !!movingId}
        onClick={() => add(month === today.slice(0, 7) ? today : `${month}-01`)}><Plus size={17} />{tr('plans.addItem')}</button>
    </SectionHeading>
    {error && <ErrorLine text={error} />}
    {calendar && calendarError && <ErrorLine text={tr('plans.couldNotRefreshCalendar') + calendarError} />}
    <section className="panel" aria-label={tr('plans.taskCalendar')} ref={calendarPanel}>
      <div className="panel-header plan-toolbar">
        <div className="plan-month-controls">
          <button className="icon-button" type="button" aria-label={tr('plans.previousMonth')} title={tr('plans.previousMonth')} disabled={month === earliestMonth}
            onClick={() => setMonth(moveMonth(month, -1))}><ChevronLeft size={17} /></button>
          <span className="plan-month-wrap" ref={monthWrap}>
            <button className="plan-month" type="button" aria-label={tr('plans.viewMonths')} aria-haspopup="dialog" aria-expanded={monthPicker}
              onClick={() => { setPickerYear(Number(month.slice(0, 4))); setMonthPicker(true) }}>{planMonthLabel(month)}</button>
            {monthPicker && <div className="plan-month-popover" role="dialog" aria-label={tr('plans.chooseMonth')}>
              <div className="plan-month-popover-head">
                <button className="icon-button" type="button" aria-label={tr('plans.previousYear')} title={tr('plans.previousYear')} disabled={pickerYear <= 1}
                  onClick={() => setPickerYear(year => Math.max(1, year - 1))}><ChevronLeft size={15} /></button>
                <input type="number" aria-label={tr('plans.year')} step={1} min={1} max={9999} value={Number.isNaN(pickerYear) ? '' : pickerYear}
                  onChange={event => setPickerYear(event.target.valueAsNumber)} />
                <button className="icon-button" type="button" aria-label={tr('plans.nextYear')} title={tr('plans.nextYear')} disabled={pickerYear >= 9999}
                  onClick={() => setPickerYear(year => Math.min(9999, year + 1))}><ChevronRight size={15} /></button>
              </div>
              <div className="plan-month-grid">{Array.from({ length: 12 }, (_, index) => {
                const value = `${String(pickerYear).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`
                return <button key={value} type="button" aria-pressed={value === month} autoFocus={value === month}
                  disabled={!Number.isInteger(pickerYear) || value < earliestMonth || value > latestMonth}
                  onClick={() => { setMonth(value); setMonthPicker(false) }}>{tr('plans.month', { month: monthName(index + 1) })}</button>
              })}</div>
            </div>}
          </span>
          <button className="icon-button" type="button" aria-label={tr('plans.nextMonth')} title={tr('plans.nextMonth')} disabled={month === latestMonth}
            onClick={() => setMonth(moveMonth(month, 1))}><ChevronRight size={17} /></button>
          <button className={`button compact plan-month-now${month === today.slice(0, 7) ? '' : ' is-away'}`} type="button"
            title={tr('plans.goToCurrentMonth')} onClick={() => setMonth(today.slice(0, 7))}>{tr('plans.thisMonth')}</button>
          <button className="icon-button" type="button" aria-label={tr('plans.calendarSettings')} title={tr('plans.calendarSettings')} aria-haspopup="dialog"
            onClick={() => setCalendarSettings(true)}><Settings2 size={15} aria-hidden="true" /></button>
        </div>
        <ul className="plan-legend" aria-label={tr('projects.scheduleStatus')}>{planStatuses.map(status => {
          return <li className={`plan-status--${status}`} key={status}><PlanStatusIcon status={status} />{planStatusLabels[status]}</li>
        })}<li className="plan-status--overdue"><PlanStatusIcon status="overdue" />{tr('plans.overdue')}</li></ul>
      </div>
      {calendar ? <PlanCalendar key={month} month={month} today={today} items={calendarItems} movingId={movingId} marksByDate={marksByDate}
        onAdd={add} onMarkDate={setMarkDate} onReorder={(item, targetIndex) => void reorder(item, targetIndex)}
        onEdit={item => {
          if (movingId) return
          setEditing({ item })
        }} onMove={(item, dates) => void move(item, dates)}
        onContextMenu={(item, point) => { if (!movingId) setMenu({ item, ...point }) }} /> :
        calendarError ? <Empty icon={CalendarRange} title={tr('plans.couldNotLoadCalendar')} action={<button className="button" type="button" onClick={() => {
          setCalendarFailure(undefined); invalidateCalendar(value => value + 1)
        }}>{tr('plans.retry')}</button>}>{calendarError}</Empty> : <div className="loading" role="status">{tr('plans.loadingCalendar')}</div>}
    </section>
    {calendarSettings && <Dialog title={tr('plans.calendarSettings')} onClose={() => setCalendarSettings(false)}>
      <div className="dialog-body">
        <Field label={tr('plans.mouseWheel')} detail={tr('plans.savedAutomaticallyInThisBrowser')}><Select value={wheelBehavior}
          onChange={event => setWheelBehavior(event.target.value as WheelBehavior)}>
          <option value="scroll">{tr('plans.scrollPage')}</option>
          <option value="month">{tr('plans.changeMonthDownForNext')}</option>
          <option value="reverse-month">{tr('plans.reverseDirectionDownForPrevious')}</option>
        </Select></Field>
      </div>
      <div className="dialog-footer"><button type="button" className="button" onClick={() => setCalendarSettings(false)}>{tr('plans.done')}</button></div>
    </Dialog>}
    {planIteration && <IterationPlanDialog key={planIteration.id} iteration={planIteration} close={() => setPlanIterationId('')}
      onReport={() => { setPlanIterationId(''); setReport({ iterationId: planIteration.id }) }} />}
    {report && <PlanReportDialog catalog={catalog} month={month} today={today} initialIteration={report.iterationId} close={() => setReport(null)} />}
    {editing && <PlanItemEditor item={editing.item} defaultEnd={editing.autoEnd ?? false} today={today} catalog={catalog}
      close={() => setEditing(null)} onSave={saveEditor} onDelete={async () => {
        await deletePlan(editing.item)
        setEditing(null)
      }} onSource={() => {
        const item = editing.item
        if (item.taskId) openRun(item.taskId)
        if (item.iterationId) setPlanIterationId(item.iterationId)
        setEditing(null)
      }} />}
    {postponing && <PostponeDialog item={postponing} close={() => setPostponing(null)} save={async note => {
      const date = localPlanDate()
      await updatePlan(postponing, { endDate: date, ...(note && { postponementNote: note }) })
      setPostponing(null)
      setMonth(date.slice(0, 7))
    }} />}
    {menu && <PlanContextMenu key={menu.item.id} item={menu.item} point={{ x: menu.x, y: menu.y }} today={today}
      onAction={action => void act(action)} onClose={() => setMenu(null)} />}
    {markDate && calendar && <PlanDateMarksEditor key={markDate} date={markDate} marks={marksByDate.get(markDate) ?? []}
      close={() => setMarkDate('')} onSave={() => {
        invalidateCalendar(value => value + 1)
        setMarkDate('')
      }} />}
  </>
}
