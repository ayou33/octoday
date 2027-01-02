import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Download } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import { maxPlanWorkbookBytes, planReportDates, planReportFields, planWorkbookMime } from '../../shared/plans.ts'
import type { PlanReport, PlanReportPreset } from '../../shared/plans.ts'
import { maxOptimizationInput } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Dialog, DisclosureSummary, ErrorLine, ExecutorOptions, Field, message } from '../components/ui.tsx'

export function PlanReportDialog({ catalog, month, today, initialIteration, close }: {
  catalog: Catalog; month: string; today: string; initialIteration?: string; close: () => void
}) {
  const [preset, setPreset] = useState<PlanReportPreset>('month')
  const [dates, setDates] = useState(() => planReportDates('month', today, month))
  const [filter, setFilter] = useState(() => ({ iterationId: initialIteration ?? '',
    projectId: catalog.iterations.find(item => item.id === initialIteration)?.projectId ?? '' }))
  const [executorId, setExecutorId] = useState('')
  const [summaryPrompt, setSummaryPrompt] = useState('')
  const [uploaded, setUploaded] = useState<{ name: string; value: string; format: 'xlsx' | 'markdown' } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<PlanReport>()
  const uploadVersion = useRef(0)

  async function upload(file?: File) {
    const version = ++uploadVersion.current
    setUploaded(null)
    setError('')
    if (!file) { setUploading(false); return }
    setUploading(true)
    try {
      const format = /\.xlsx$/i.test(file.name) ? 'xlsx' : 'markdown'
      if (!/\.(xlsx|md)$/i.test(file.name) || !file.size) throw new Error(tr('plans.chooseAValidXlsxOrMd'))
      let value: string
      if (format === 'xlsx') {
        if (file.size > maxPlanWorkbookBytes) throw new Error(tr('plans.excelTemplatesCannotExceed1Mb'))
        value = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(new Error(tr('plans.cannotReadExcelTemplate')))
          reader.readAsDataURL(file)
        })
      } else {
        if (file.size > 160_000) throw new Error(tr('plans.markdownSizeLimit'))
        value = (await file.text()).trim()
        if (!value || value.length > 40_000) throw new Error(tr('plans.templateMustContain1To40'))
      }
      if (version === uploadVersion.current) setUploaded({ name: file.name, value, format })
    } catch (error) {
      if (version === uploadVersion.current) setError(message(error))
    } finally { if (version === uploadVersion.current) setUploading(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || uploading) return
    setBusy(true)
    setError('')
    setReport(undefined)
    try {
      setReport(await request<PlanReport>('/plans/report', 'POST', {
        ...dates, projectId: filter.projectId || undefined, iterationId: filter.iterationId || undefined,
        executorId: executorId || undefined, summaryPrompt: executorId ? summaryPrompt.trim() || undefined : undefined,
        ...(uploaded?.format === 'xlsx' ? { workbookTemplate: uploaded.value } : { template: uploaded?.value }),
      }))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function download() {
    if (!report) return
    const blob = report.format === 'xlsx'
      ? new Blob([Uint8Array.from(atob(report.workbook), char => char.charCodeAt(0))], { type: planWorkbookMime })
      : new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = report.filename
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <Dialog title={tr('plans.exportSummary')} wide onClose={close}>
    <form className="edit-form" onSubmit={submit} onChange={() => setReport(undefined)}>
      <div className="dialog-body">
        <Field label={tr('plans.dateRange')}><Select value={preset} disabled={busy} onChange={event => {
          const value = event.target.value as PlanReportPreset
          setPreset(value)
          if (value !== 'custom') setDates(planReportDates(value, today, month))
        }}>
          <option value="week">{tr('plans.weekToDate')}</option><option value="previous-week">{tr('plans.lastWeek')}</option>
          <option value="month">{tr('plans.displayedMonth')}</option><option value="custom">{tr('plans.customDates')}</option>
        </Select></Field>
        <div className="form-columns">
          <Field label={tr('components.startDate')}><input type="date" value={dates.startDate} required readOnly={preset !== 'custom'} disabled={busy}
            onChange={event => setDates({ ...dates, startDate: event.target.value })} /></Field>
          <Field label={tr('components.endDate')}><input type="date" value={dates.endDate} required min={dates.startDate} readOnly={preset !== 'custom'} disabled={busy}
            onChange={event => setDates({ ...dates, endDate: event.target.value })} /></Field>
          <Field label={tr('projects.project')}><Select value={filter.projectId} disabled={busy} onChange={event => setFilter({ projectId: event.target.value, iterationId: '' })}>
            <option value="">{tr('plans.allProjects')}</option>{catalog.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select></Field>
          <Field label={tr('projects.iteration')}><Select value={filter.iterationId} disabled={busy} onChange={event => setFilter({ ...filter, iterationId: event.target.value })}>
            <option value="">{tr('plans.allProjectTasks')}</option>{catalog.iterations.filter(item => !filter.projectId || item.projectId === filter.projectId)
              .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select></Field>
        </div>
        <details className="optional-fields">
          <DisclosureSummary>{tr('plans.advanced')}{uploaded && <span className="chip">{tr('plans.customTemplate')}</span>}{executorId && <span className="chip">{tr('plans.useSummaryExecutor')}</span>}</DisclosureSummary>
          <div className="optional-body">
            <Field label={tr('plans.uploadTemplateOptional')} detail={tr('plans.formats', { fields: planReportFields.map(key => `{{${key}}}`).join('、') })}>
              <input type="file" accept={`.xlsx,${planWorkbookMime},.md,text/markdown`} disabled={busy} onChange={event => void upload(event.target.files?.[0])} />
            </Field>
            {uploaded && <div className="action-row"><span className="caption">{uploaded.name}</span>
              <button className="button compact" type="button" disabled={busy} onClick={event => {
                const file = event.currentTarget.form?.querySelector<HTMLInputElement>('input[type="file"]')
                if (file) file.value = ''
                setReport(undefined)
                void upload()
              }}>{tr('plans.useBuiltInExcelTemplate')}</button></div>}
            <Field label={tr('plans.summaryExecutorOptional')} detail={tr('plans.summaryDisclosure')}>
              <Select value={executorId} disabled={busy} onChange={event => setExecutorId(event.target.value)}>
                <option value="">{tr('plans.useTaskRecordsDirectly')}</option><ExecutorOptions catalog={catalog} purpose="optimization" />
              </Select>
            </Field>
            {executorId && <Field label={tr('plans.summaryPromptOptional')}>
              <textarea rows={3} maxLength={maxOptimizationInput} value={summaryPrompt} disabled={busy}
                placeholder={tr('plans.summaryExample')} onChange={event => setSummaryPrompt(event.target.value)} />
            </Field>}
          </div>
        </details>
        <ErrorLine text={error} />
        {report?.warning && <p className="caption" role="status">{report.warning}</p>}
        {report && <Field label={tr('plans.preview')}><textarea className="mono" readOnly rows={12} value={report.markdown} /></Field>}
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>{tr('common.close')}</button>
        <button type="submit" className="button" disabled={busy || uploading}>{busy ? tr('plans.generating') : tr('plans.generatePreview')}</button>
        <button type="button" className="button primary" disabled={!report || busy} onClick={download}><Download size={15} />{uploaded?.format === 'markdown' ? tr('plans.downloadMarkdown') : tr('plans.downloadExcel')}</button>
      </div>
    </form>
  </Dialog>
}
