import { taskTypeDefinition, themeOptions } from '../i18n/labels.ts'
import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Check as CheckIcon, CheckCircle2, Monitor, Moon, Sun } from 'lucide-react'

import type { Catalog } from '../../shared/contracts.ts'
import { defaultPreferences, languageOptions, sessionWaitLimits } from '../../shared/preferences.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { request } from '../api.ts'
import { applyTheme, watchSystemTheme } from './theme.ts'
import { Check, ErrorLine, Field, executorSelectOptions, hasExecutor, message, SectionHeading, TaskTypeOptions } from '../components/ui.tsx'
import { Select } from '../components/Select.tsx'
import type { SelectItem } from '../components/Select.tsx'

const themeIcons = { auto: Monitor, light: Sun, dark: Moon }

export function PreferencesView({ preferences, catalog, onSave }: {
  preferences: Preferences; catalog: Catalog; onSave: (preferences: Preferences) => void
}) {
  const [draft, setDraft] = useState<Preferences>(() => ({
    ...preferences, language: preferences.language ?? defaultPreferences.language, theme: preferences.theme ?? 'auto', sessionWaitSeconds: preferences.sessionWaitSeconds ?? defaultPreferences.sessionWaitSeconds,
    defaultEngineId: hasExecutor(catalog, preferences.defaultEngineId) ? preferences.defaultEngineId : '',
  }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  // An older server strips `theme` from the payload; say so instead of silently staying light.
  const themeStale = !preferences.theme

  // Preview a new theme immediately, but fall back to the saved one when leaving without saving.
  useEffect(() => {
    applyTheme(draft.theme)
    if (draft.theme !== 'auto') return
    return watchSystemTheme(() => applyTheme('auto'))
  }, [draft.theme])
  useEffect(() => () => {
    applyTheme(preferences.theme)
  }, [preferences.theme])

  function edit(values: Partial<Preferences>) {
    setDraft(current => ({ ...current, ...values }))
    setSaved(false)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const result = await request<Preferences>('/preferences', 'PUT', draft)
      if (!result.theme) throw new Error(tr('preferences.themeUpgradeRequired'))
      if (result.sessionWaitSeconds === undefined) throw new Error(tr('preferences.timeoutUpgradeRequired'))
      if (!result.language && draft.language !== defaultPreferences.language) throw new Error(tr('preferences.languageUpgradeRequired'))
      setDraft(result)
      onSave(result)
      setSaved(true)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <>
    <SectionHeading title={tr('preferences.preferences')} description={tr('preferences.pageDescription')} />
    <form className="stack" onSubmit={submit}>
      <section className="panel"><div className="panel-header"><div><h2>{tr('preferences.appearance')}</h2><p>{tr('preferences.chooseAThemeSystemFollowsYour')}</p></div></div>
        <div className="preference-fields">
          <div className="theme-options" role="radiogroup" aria-label={tr('preferences.theme')}>
            {themeOptions.map(({ value, label, hint }) => {
              const Icon = themeIcons[value]
              const active = draft.theme === value
              return <button type="button" key={value} role="radio" aria-checked={active} disabled={busy}
                className={`theme-option${active ? ' active' : ''}`} onClick={() => edit({ theme: value })}>
                <Icon className="theme-icon" size={17} aria-hidden="true" />
                <span className="theme-copy"><strong>{label}</strong><small>{hint}</small></span>
                {active && <CheckIcon className="theme-check" size={15} aria-hidden="true" />}
              </button>
            })}
          </div>
          {themeStale && <p className="caption">{tr('preferences.thisServiceDidNotReturnA')}</p>}
          <div className="preference-language-field">
            <Field label={tr('preferences.language')} detail={tr('preferences.languageHint')}>
              <Select value={draft.language} disabled={busy} onChange={event => edit({ language: event.target.value as Preferences['language'] })}>
                <option value="auto">{tr('preferences.followBrowser')}</option>
                {languageOptions.map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
              </Select>
            </Field>
          </div>
        </div>
      </section>
      <section className="panel"><div className="panel-header"><h2>{tr('preferences.defaults')}</h2></div>
        <div className="preference-fields">
          <div className="preference-default-fields">
            <Field label={tr('preferences.defaultExecutor')}><Select value={draft.defaultEngineId} disabled={busy}
              onValueChange={value => edit({ defaultEngineId: value })}
              options={[{ value: '', label: tr('preferences.automaticEngine') }, ...executorSelectOptions(catalog)] as SelectItem[]} /></Field>
            <Field label={tr('preferences.defaultTaskType')} detail={taskTypeDefinition(draft.defaultTaskType)?.hint ?? ''}><Select value={draft.defaultTaskType} disabled={busy} onChange={event => edit({ defaultTaskType: event.target.value as Preferences['defaultTaskType'] })}>
              <option value="">{tr('preferences.letTheAgentDecideBasedOn')}</option><TaskTypeOptions />
            </Select></Field>
            <Field label={tr('preferences.sessionTimeoutSeconds')} detail={tr('preferences.sessionTimeoutHint')}><input type="number" required
              min={sessionWaitLimits.min} max={sessionWaitLimits.max} step={1} disabled={busy}
              value={Number.isNaN(draft.sessionWaitSeconds) ? '' : draft.sessionWaitSeconds}
              onChange={event => edit({ sessionWaitSeconds: event.target.valueAsNumber })} /></Field>
            <Field label={tr('preferences.recentTasksToShow')} detail={tr('preferences.projectAndIterationPagesShow5')}><input type="number" required min={1} max={30} step={1} disabled={busy}
              value={Number.isNaN(draft.recentTaskLimit) ? '' : draft.recentTaskLimit} onChange={event => edit({ recentTaskLimit: event.target.valueAsNumber })} /></Field>
          </div>
          <Check checked={draft.followOutput} onChange={followOutput => { if (!busy) edit({ followOutput }) }}>{tr('preferences.followOutput')}</Check>
        </div>
      </section>
      <ErrorLine text={error} />
      <div className="preference-actions">
        {saved && <span className="preference-saved" role="status"><CheckCircle2 size={14} />{tr('common.saved')}</span>}
        <button type="button" className="button" disabled={busy} onClick={() => edit({ ...defaultPreferences, dataDirectory: draft.dataDirectory })}>{tr('preferences.restoreDefaults')}</button>
        <button className="button primary" disabled={busy}>{busy ? tr('preferences.saving') : tr('preferences.saveSettings')}</button>
      </div>
    </form>
  </>
}
