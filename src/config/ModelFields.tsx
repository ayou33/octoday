import { Select } from '../components/Select.tsx'
import { useEffect, useId, useRef, useState } from 'react'
import { RefreshCw, RotateCcw } from 'lucide-react'
import type { Engine } from '../../shared/contracts.ts'
import { apiEfforts } from '../../shared/model-options.ts'
import type { ModelChoice, ModelList } from '../../shared/model-options.ts'
import { optimizerProviderOptions } from '../../shared/prompt-optimizer.ts'
import type { PromptOptimizerProvider } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Field, message } from '../components/ui.tsx'
import { currentLocale, tr } from '../i18n/index.ts'
import './model-fields.css'
import { effortLabel } from '../i18n/effort.ts'

type Props = {
  source: { kind: 'local'; engine: Engine; projectId: string } |
    { kind: 'api'; provider: PromptOptimizerProvider; profileId?: string; apiKey?: string }
  model: string
  effort?: string
  change: (model: string, effort?: string) => void
}

export function ModelFields({ source, model, effort, change }: Props) {
  const [list, setList] = useState<ModelList & { requested: string }>()
  const [custom, setCustom] = useState(() => source.kind === 'api' &&
    !optimizerProviderOptions[source.provider].models.some(id => id === model))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [reset, setReset] = useState(false)
  const controller = useRef<AbortController | undefined>(undefined)
  const apiKey = source.kind === 'api' ? source.apiKey : undefined
  const profileId = source.kind === 'api' ? source.profileId : undefined
  useEffect(() => {
    setList(undefined)
    setLoading(false)
    setError('')
    return () => controller.current?.abort()
  }, [apiKey, profileId])

  const local = source.kind === 'local'
  const cursor = local && source.engine.provider === 'cursor'
  const presets = local ? [] : optimizerProviderOptions[source.provider].models
  const defaultModel = presets[0] ?? ''
  const choices = new Map<string, ModelChoice>()
  for (const id of presets) choices.set(id, { id, name: id })
  if (cursor) choices.set('auto', { id: 'auto', name: tr('config.autoChosenByCursor') })
  for (const item of list?.models ?? []) {
    if (cursor && item.name.toLowerCase() === 'auto' && item.id !== model) {
      choices.set('auto', { ...item, id: 'auto', name: tr('config.autoChosenByCursor') })
    } else choices.set(item.id, item)
  }
  if (model && !custom && !choices.has(model)) choices.set(model, { id: model, name: model + ' · ' + tr('config.modelSaved') })
  const levels = (id: string) => !local ? apiEfforts(source.provider, id)
    : choices.get(id)?.efforts ?? (list?.requested === id && (!id || list.current === id) ? list.currentEfforts : undefined) ?? []
  const efforts = levels(model)
  const suggested = choices.get(model)?.defaultEffort

  async function load(selected: string) {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    setLoading(true)
    setError('')
    try {
      const payload = local ? { provider: source.engine.provider, engineId: source.engine.id,
        mode: source.engine.mode, executable: source.engine.executable, projectId: source.projectId, model: selected }
        : { provider: source.provider, profileId, apiKey: apiKey?.trim() || undefined }
      const result = await request<ModelList>('/model-options/' + source.kind, 'POST', payload, abort.signal)
      if (!abort.signal.aborted) setList({ ...result, requested: selected })
    } catch (failure) {
      if (!abort.signal.aborted) setError(message(failure))
    } finally {
      if (!abort.signal.aborted) setLoading(false)
    }
  }

  function select(id: string, manual = false, resetting = false) {
    controller.current?.abort()
    setLoading(false)
    setError('')
    setCustom(manual)
    const keep = !resetting && effort && levels(id).includes(effort)
    setReset(!resetting && !!effort && !keep)
    change(id, keep ? effort : undefined)
    if (!resetting && local && list && !manual && source.engine.provider !== 'codex' && list.current !== id) void load(id)
  }

  const manualValue = local ? '__manual__' : ''
  const modelId = useId()
  const effortId = useId()
  const fetchLabel = loading ? tr('config.modelLoading') : tr('config.modelRefresh')
  const status = loading ? fetchLabel : error || (list
    ? tr('config.modelsLoaded', { count: list.models.length.toLocaleString(currentLocale().locale) }) : '')
  const resetLabel = tr('config.modelReset')
  return <>
    <div className="form-columns model-fields">
      <div className="field">
        <span><label htmlFor={modelId}>{tr('config.model')}</label>
          <button type="button" className="icon-button" disabled={loading} data-loading={loading} title={fetchLabel} aria-label={fetchLabel}
            onClick={() => void load(model)}><RefreshCw size={15} aria-hidden /></button>
          <small className="model-fetch-status" role="status" aria-atomic="true" title={status} data-error={!!error}>{status}</small>
        </span>
        <Select id={modelId} aria-describedby={cursor ? modelId + '-hint' : undefined} value={custom ? manualValue : model} onChange={event => {
          const value = event.target.value
          if (value === manualValue) select(local && !list ? model : '', true)
          else select(value)
        }}>
          {local && <option value="">{tr('config.cliDefaultModel')}</option>}
          {[...choices.values()].map(item => <option key={item.id} value={item.id}>
            {item.name}{item.id === defaultModel ? tr('config.default') : ''}
          </option>)}
          <option value={manualValue}>{tr('config.customModelId')}</option>
        </Select>
        {cursor && <small id={modelId + '-hint'}>{tr('config.autoLetsCursorChoosePerTask')}</small>}
      </div>
      <div className="field">
        <span><label htmlFor={effortId}>{tr('config.effort')}</label></span>
        <div className="model-effort-control">
          <Select id={effortId} aria-describedby={effortId + '-hint'} value={effort ?? ''} disabled={!effort && !efforts.length}
            onChange={event => { setReset(false); change(model, event.target.value || undefined) }}>
            <option value="">{tr('config.effortDefault')}</option>
            {effort && !efforts.includes(effort) && <option value={effort}>{effortLabel(effort)} · {tr('config.modelSaved')}</option>}
            {efforts.map(value => <option key={value} value={value}>{effortLabel(value)}</option>)}
          </Select>
          <button type="button" className="icon-button" title={resetLabel} aria-label={resetLabel}
            disabled={model === defaultModel && !custom && !effort} onClick={() => select(defaultModel, false, true)}>
            <RotateCcw size={15} aria-hidden />
          </button>
        </div>
        <small className="model-effort-hint" id={effortId + '-hint'} aria-live="polite">
          <span aria-hidden>{tr(local ? 'config.effortLoadHint' : 'config.effortUnavailable')}</span>
          <span>{reset ? tr('config.effortResetNotice') : efforts.length
            ? suggested ? tr('config.modelSuggested', { effort: effortLabel(suggested) }) : tr('config.effortHint')
            : local && !list ? tr('config.effortLoadHint') : tr('config.effortUnavailable')}</span>
        </small>
      </div>
    </div>
    {custom && <Field label={tr('config.customModelId')} detail={tr('config.enterTheExactIdShownIn')}>
      <input required className="mono" maxLength={local ? 200 : 150} value={model} onChange={event => select(event.target.value, true)} />
    </Field>}
  </>
}
