import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import type { PlanDates } from '../../shared/plans.ts'
import { planDateError } from '../i18n/plan-validation.ts'
import { ConfirmDialog, Dialog, EditForm, ErrorLine, message } from '../components/ui.tsx'
import { PlanDateFields } from '../plans/PlanDateFields.tsx'

export function TaskScheduleDialog({ dates, close, save, remove }: {
  dates: PlanDates | null; close: () => void; save: (draft: PlanDates) => Promise<void>; remove?: () => Promise<void>
}) {
  const [draft, setDraft] = useState<PlanDates>(dates ?? { startDate: '', endDate: '' })
  const [saving, setSaving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [error, setError] = useState('')
  const dismiss = () => { if (!saving) close() }
  async function apply(change: () => Promise<void>) {
    setSaving(true)
    setError('')
    try {
      await change()
      close()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setSaving(false)
    }
  }

  return <>
    <Dialog title={dates ? tr('run.editSchedule') : tr('run.scheduleTask')} onClose={dismiss}>
      <EditForm submitLabel={tr('common.save')} onClose={dismiss} saveLabel={tr('run.removeSchedule')} onSave={remove && (async () => {
        setConfirmRemove(true)
      })} onSubmit={async () => {
        const error = planDateError(draft)
        if (error) throw new Error(error)
        await apply(() => save(draft))
      }}>
        <PlanDateFields {...draft} endLabel={tr('run.dueDate')} disabled={saving}
          onStartChange={startDate => setDraft(current => ({ ...current, startDate }))}
          onEndChange={endDate => setDraft(current => ({
            startDate: dates ? current.startDate : current.startDate || endDate,
            endDate,
          }))} />
        <ErrorLine text={error} />
      </EditForm>
    </Dialog>
    {remove && confirmRemove && <ConfirmDialog title={tr('run.removeSchedule')} description={tr('run.removeDatesStatusNotesAndDelay')}
      confirmLabel={tr('run.removeSchedule')} busy={saving}
      onClose={() => { if (!saving) setConfirmRemove(false) }} onConfirm={() => { setConfirmRemove(false); void apply(remove) }} />}
  </>
}
