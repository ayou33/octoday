import { taskTypeDefinition, taskTypeGroups, taskTypes, statusLabels, approvalLabels } from '../i18n/labels.ts'
import { serverMessage } from '../i18n/server-errors.ts'
import { currentLocale, tr } from '../i18n/index.ts'
import { Children, cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode, RefObject } from 'react'
import { AlertCircle, ArrowUpRight, ChevronRight, CircleCheck, CircleDashed, CirclePause, CircleX, Clock, MessageSquare, ShieldCheck, Sparkles, Square, TriangleAlert, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'


import { Select } from './Select.tsx'
import type { SelectGroup, SelectOption } from './Select.tsx'
import { ApiLogo, EngineLogo } from './BrandLogo.tsx'
import { optimizerProviderOptions, promptOptimizerProviders, supportsApiPurpose } from '../../shared/prompt-optimizer.ts'
import { approvalModes, engineGuides, engineProviders } from '../../shared/engines.ts'
import type { Catalog, Engine, EngineAvailability, RunStatus, TestCommand } from '../../shared/contracts.ts'

export const message = (error: unknown) => error instanceof Error ? error.message : String(error)
function dateFormats(locale: string) {
  const dateFormat = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  const fixedDateFormat = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return { default: dateFormat, fixed: fixedDateFormat }
}
const dates = new Map<string, ReturnType<typeof dateFormats>>()
export function dateTime(date: string, format: 'default' | 'fixed' = 'default') {
  const { locale } = currentLocale()
  if (!dates.has(locale)) dates.set(locale, dateFormats(locale))
  return dates.get(locale)![format].format(new Date(date))
}
const byteUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
export function formatBytes(bytes: number) {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < byteUnits.length - 1) { value /= 1024; unit++ }
  return `${new Intl.NumberFormat(currentLocale().locale, { maximumFractionDigits: unit ? 1 : 0, useGrouping: false }).format(value)} ${byteUnits[unit]}`
}
export const exactBytes = (bytes: number) => `${new Intl.NumberFormat(currentLocale().locale).format(bytes)} B`
export function formatDuration(ms?: number, format: 'text' | 'clock' = 'text') {
  if (ms === undefined) return ''
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  if (format === 'clock') {
    return [Math.floor(minutes / 60), minutes % 60, seconds % 60].map(part => String(part).padStart(2, '0')).join(':')
  }
  if (seconds < 60) return tr('common.seconds', { s: seconds })
  if (minutes < 60) return tr('common.minutesSeconds', { m: minutes, s: seconds % 60 })
  return tr('common.hoursMinutes', { h: Math.floor(minutes / 60), m: minutes % 60 })
}

const statusIcons: Record<RunStatus, LucideIcon> = {
  saved: CircleDashed, queued: Clock, running: Sparkles, stopping: Square,
  waiting_input: MessageSquare, waiting_approval: ShieldCheck, waiting_stage: CirclePause,
  succeeded: CircleCheck, failed: CircleX, stopped: Square, interrupted: TriangleAlert,
}

export function Status({ status, announce, blocker, label = statusLabels[status] }: { status: RunStatus; blocker?: string; announce?: boolean; label?: string }) {
  if (blocker && status === 'succeeded') return <span className="status status--interrupted" title={blocker} role={announce ? 'status' : undefined}>
    <TriangleAlert size={12} aria-hidden="true" />{tr('common.blocked')}</span>
  const Icon = statusIcons[status]
  return <span className={`status status--${status}`} role={announce ? 'status' : undefined}><Icon size={12} aria-hidden="true" className={status === 'running' ? 'running-sparkles' : undefined} />{label}</span>
}

export function ErrorLine({ text }: { text: string }) {
  return text ? <div className="error-line" role="alert"><AlertCircle size={15} /><span>{serverMessage(text)}</span></div> : null
}

export function DisclosureSummary({ children }: { children: ReactNode }) {
  return <summary className="disclosure-summary">
    <ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />{children}
  </summary>
}

export function FoldChevron() {
  return <ChevronRight className="fold-chevron" size={14} aria-hidden="true" />
}

export function SectionHeading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <div className="section-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="heading-actions">{children}</div>}</div>
}

export function Empty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><div className="empty-icon"><Icon size={20} /></div><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>
}

export function Field({ label, detail, children }: { label: string; detail?: ReactNode; children: ReactNode }) {
  const id = useId()
  const controls = Children.map(children, child => {
    if (!isValidElement<{ 'aria-labelledby'?: string; 'aria-describedby'?: string }>(child)
      || (!['input', 'select', 'textarea'].includes(String(child.type)) && child.type !== Select)) return child
    return cloneElement(child, { 'aria-labelledby': id, 'aria-describedby': detail ? `${id}-hint` : undefined })
  })
  return <label className="field"><span id={id}>{label}</span>{controls}{detail && <small id={`${id}-hint`}>{detail}</small>}</label>
}

export function displayTaskType(type?: string) {
  if (!type) return tr('tasks.automatic')
  const definition = taskTypeDefinition(type)
  return definition ? definition.label : type
}

export function TaskTypeOptions() {
  return taskTypeGroups.map(group => <optgroup label={group.label} key={group.label}>
    {group.types.map(type => <option key={type} value={type}>{taskTypes[type].label}</option>)}
  </optgroup>)
}

export function ApprovalOptions({ inherit = false }: { inherit?: boolean }) {
  return <>{inherit && <option value="">{tr('common.useEngineSettings')}</option>}{approvalModes.map(mode => <option key={mode} value={mode}>{approvalLabels[mode]}</option>)}</>
}

export function engineChoices(engines: Engine[], availability?: EngineAvailability[]) {
  const found = new Map(availability?.map(entry => [entry.id, entry]))
  const score = (entry?: EngineAvailability) => {
    if (entry?.health?.connected && entry.health.auth === 'ready') return 4
    if (entry?.health?.sessionReady && entry.health.auth === 'unknown') return 3
    if (entry?.executable && !entry.health) return 2
    return entry?.executable ? 1 : 0
  }
  return engines.map(engine => ({ engine, local: found.get(engine.id) })).sort((a, b) => score(b.local) - score(a.local))
}

export function engineChoiceLabel(engine: Engine, local?: EngineAvailability) {
  return engine.name + (local?.health?.auth === 'ready' ? ' ' + tr('common.engineReady') : local?.health?.auth === 'required' ? ' ' + tr('common.signInRequired')
    : local?.health && !local.health.connected && local.executable ? ' ' + tr('common.connectionFailed') : local && !local.executable ? ' ' + tr('common.cliMissing') : '')
}

export function EngineOptions({ engines, availability }: { engines: Engine[]; availability?: EngineAvailability[] }) {
  return engineChoices(engines, availability).map(({ engine, local }) => <option key={engine.id} value={engine.id}>{engineChoiceLabel(engine, local)}</option>)
}

export function hasExecutor(catalog: Catalog, id: string, purpose: 'execution' | 'optimization' = 'execution') {
  if (catalog.engines.some(engine => engine.id === id)) return true
  return purpose === 'optimization' && catalog.modelApis?.some(api => api.id === id && api.hasApiKey && supportsApiPurpose(api, purpose)) === true
}

export function ExecutorOptions({ catalog, purpose = 'execution' }: { catalog: Catalog; purpose?: 'execution' | 'optimization' }) {
  const apis = purpose === 'optimization' ? catalog.modelApis?.filter(api => api.hasApiKey && supportsApiPurpose(api, purpose)) ?? [] : []
  return <>
    {catalog.engines.length > 0 && <optgroup label={tr('common.localAgents')}><EngineOptions engines={catalog.engines} availability={catalog.engineAvailability} /></optgroup>}
    {apis.length > 0 && <optgroup label={tr('common.providerApis')}>{apis.map(api => <option key={api.id} value={api.id}>{api.name}</option>)}</optgroup>}
  </>
}

export function engineProviderSelectOptions(): SelectOption[] {
  return engineProviders.map(provider => ({ value: provider, label: engineGuides[provider].name, icon: <EngineLogo provider={provider} size={15} /> }))
}

export function apiProviderSelectOptions(): SelectOption[] {
  return promptOptimizerProviders.map(provider => ({ value: provider, label: optimizerProviderOptions[provider].label, icon: <ApiLogo provider={provider} size={15} /> }))
}

export function executorSelectOptions(catalog: Catalog, purpose: 'execution' | 'optimization' = 'execution'): SelectGroup[] {
  const groups: SelectGroup[] = []
  if (catalog.engines.length > 0) groups.push({
    label: tr('common.localAgents'),
    options: engineChoices(catalog.engines, catalog.engineAvailability).map(({ engine, local }) => ({
      value: engine.id, label: engineChoiceLabel(engine, local), icon: <EngineLogo provider={engine.provider} size={15} />,
    })),
  })
  const apis = purpose === 'optimization' ? catalog.modelApis?.filter(api => api.hasApiKey && supportsApiPurpose(api, purpose)) ?? [] : []
  if (apis.length > 0) groups.push({
    label: tr('common.providerApis'),
    options: apis.map(api => ({ value: api.id, label: api.name, icon: <ApiLogo provider={api.provider} size={15} /> })),
  })
  return groups
}

export function Check({ checked, onChange, children, detail, disabled }: {
  checked: boolean; onChange: (value: boolean) => void; children: ReactNode; detail?: string; disabled?: boolean
}) {
  const detailId = useId()
  const checkbox = <label className="checkbox"><input type="checkbox" checked={checked} disabled={disabled} aria-describedby={detail ? detailId : undefined}
    onChange={event => onChange(event.target.checked)} />{children}</label>
  return detail ? <div className="field">{checkbox}<small id={detailId}>{detail}</small></div> : checkbox
}

export function Dialog({ title, note, onClose, children, wide, closeLabel = tr('common.close'), describedBy, initialFocusRef }: {
  title: string; note?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; closeLabel?: string
  describedBy?: string; initialFocusRef?: RefObject<HTMLElement | null>
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const ignoreCancel = useRef(false)
  const [opener] = useState<HTMLElement | null>(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    initialFocusRef?.current?.focus({ preventScroll: true })
    // Chromium fires dialog `cancel` when a nested native file picker closes.
    let timer = 0
    const arm = () => {
      ignoreCancel.current = true
      window.clearTimeout(timer)
    }
    const disarm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { ignoreCancel.current = false }, 300)
    }
    const onActivate = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-file-picker]') || (target instanceof HTMLInputElement && target.type === 'file')) arm()
    }
    dialog.addEventListener('click', onActivate, true)
    dialog.addEventListener('change', event => {
      if (event.target instanceof HTMLInputElement && event.target.type === 'file') disarm()
    }, true)
    window.addEventListener('focus', disarm)
    return () => {
      dialog.close()
      window.clearTimeout(timer)
      dialog.removeEventListener('click', onActivate, true)
      window.removeEventListener('focus', disarm)
      if (opener instanceof HTMLElement) {
        window.setTimeout(() => {
          if (opener.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus({ preventScroll: true })
        }, 0)
      }
    }
  }, [])
  return <dialog ref={ref} aria-labelledby={titleId} aria-describedby={describedBy} className={wide ? 'dialog dialog-wide' : 'dialog'} onCancel={event => {
    event.preventDefault()
    event.stopPropagation()
    if (ignoreCancel.current) {
      ignoreCancel.current = false
      return
    }
    onClose()
  }} onKeyDownCapture={event => {
    if (event.key === 'Escape' && event.target instanceof Element && event.target.closest('[data-instruction-menu-open], [data-select-menu-open]')) return
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      (event.target as Element).closest('dialog') !== event.currentTarget) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) onClose()
  }}>
    <div className="dialog-header"><div><h2 id={titleId}>{title}</h2>{note && <p>{note}</p>}</div><button type="button" className="icon-button" aria-label={closeLabel} onClick={onClose}><X size={17} /></button></div>
    {children}
  </dialog>
}

type FormShortcut = 'Control+Enter' | 'Control+Shift+Enter'

export function ConfirmDialog({ title, description, confirmLabel, cancelLabel = tr('common.cancel'), danger = true, busy = false, onConfirm, onClose }: {
  title: string; description?: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean; busy?: boolean
  onConfirm: () => void; onClose: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const descriptionId = useId()
  return <Dialog title={title} onClose={() => { if (!busy) onClose() }} describedBy={description ? descriptionId : undefined} initialFocusRef={cancelRef}>
    {description && <div className="dialog-body"><div className="dialog-message" id={descriptionId}>{description}</div></div>}
    <div className="dialog-footer">
      <button ref={cancelRef} type="button" className="button" disabled={busy} onClick={onClose}>{cancelLabel}</button>
      <button type="button" className={`button ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={onConfirm}>
        {busy ? tr('common.submitting') : confirmLabel ?? tr('common.confirmAction')}
      </button>
    </div>
  </Dialog>
}

export function EditForm({ onSubmit, onSave, onClose, children, submitLabel = tr('preferences.saveSettings'), saveLabel = tr('common.save'), closeLabel = tr('common.cancel'), submitDisabled = false, saveDisabled = false, shortcuts }: {
  onSubmit: () => Promise<void>; onSave?: () => Promise<void>; onClose: () => void; children: ReactNode
  submitLabel?: string; saveLabel?: string; closeLabel?: string; submitDisabled?: boolean; saveDisabled?: boolean
  shortcuts?: { submit?: FormShortcut; save?: FormShortcut }
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitButton = useRef<HTMLButtonElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  async function invoke(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await task() } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (submitDisabled) return
    await invoke(onSubmit)
  }
  return <form onSubmit={submit} className="edit-form" onKeyDownCapture={shortcuts && (event => {
    if (event.key !== 'Enter' || !event.ctrlKey || event.altKey || event.metaKey ||
      event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !event.currentTarget.contains(event.target as Node)) return
    const shortcut = event.shiftKey ? 'Control+Shift+Enter' : 'Control+Enter'
    const button = shortcuts.submit === shortcut ? submitButton.current : shortcuts.save === shortcut ? saveButton.current : null
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) button?.click()
  })}>
    <div className="dialog-body">{children}<ErrorLine text={error} /></div>
    <div className="dialog-footer"><button type="button" className="button" onClick={onClose}>{closeLabel}</button>
      {onSave && <button ref={saveButton} type="button" className="button" aria-keyshortcuts={shortcuts?.save}
        disabled={busy || saveDisabled} onClick={() => void invoke(onSave)}>{busy ? tr('common.submitting') : saveLabel}</button>}
      <button ref={submitButton} className="button primary" aria-keyshortcuts={shortcuts?.submit}
        disabled={busy || submitDisabled}>{busy ? tr('common.submitting') : submitLabel}</button></div>
  </form>
}

export function CommandFields({ value, onChange }: { value: TestCommand | null; onChange: (command: TestCommand | null) => void }) {
  return <div className="form-columns">
    <Field label={tr('common.testProgram')} detail={tr('common.enterAnExecutableOrACommand')}><input className="mono" placeholder="pnpm" value={value?.program ?? ''}
      onChange={event => onChange({ program: event.target.value, args: value?.args ?? [] })} /></Field>
    <Field label={tr('common.arguments')} detail={tr('common.enterOneArgumentPerLineKeep')}><textarea className="mono" rows={2} placeholder={'test\n--run'} value={value?.args.join('\n') ?? ''}
      onChange={event => onChange({ program: value?.program ?? '', args: event.target.value.split('\n') })} /></Field>
  </div>
}

export function ExternalLink({ href, children, className, title }: { href: string; children: ReactNode; className?: string; title?: string }) {
  return <a className={className ? `external ${className}` : 'external'} href={href} target="_blank" rel="noreferrer" title={title}>{children}<ArrowUpRight size={14} aria-hidden="true" /></a>
}
