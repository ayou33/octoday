import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { CheckCircle2 } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import { defaultPromptOptimizer } from '../../shared/prompt-optimizer.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { PromptTemplates } from './PromptTemplates.tsx'
import { Check, ErrorLine, Field, executorSelectOptions, hasExecutor, message, SectionHeading } from '../components/ui.tsx'
import { Select } from '../components/Select.tsx'
import type { SelectItem } from '../components/Select.tsx'

export function PromptsView({ catalog, refresh }: { catalog: Catalog; refresh: () => Promise<void> }) {
  return <>
    <SectionHeading title={tr('common.prompts')} description={tr('preferences.promptPageDescription')} />
    <PromptTemplates catalog={catalog} />
    <OptimizerPreferences catalog={catalog} refresh={refresh} />
  </>
}

function OptimizerPreferences({ catalog, refresh }: { catalog: Catalog; refresh: () => Promise<void> }) {
  const [draft, setDraft] = useState(catalog.promptOptimizer ?? defaultPromptOptimizer)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const executorId = hasExecutor(catalog, draft.executorId, 'optimization') ? draft.executorId : ''
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      setDraft(await request<PromptOptimizerSettings>('/prompt-optimizer', 'PUT', { enabled: draft.enabled, executorId }))
      await refresh()
      setSaved(true)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <form className="panel" onSubmit={save} onChange={() => setSaved(false)}>
    <div className="panel-header"><div><h2>{tr('preferences.promptOptimization')}</h2><p>{tr('preferences.optimizerHint')}</p></div></div>
    <div className="preference-fields">
      <fieldset disabled={busy} className="optimizer-fields">
        <Check checked={draft.enabled} onChange={enabled => setDraft({ ...draft, enabled })}>{tr('preferences.enablePromptOptimization')}</Check>
        {draft.enabled && <Field label={tr('preferences.optimizer')} detail={tr('preferences.manageModelsAndKeysInEngines')}>
          <Select required value={executorId} onValueChange={value => setDraft({ ...draft, executorId: value })}
            options={[{ value: '', label: tr('preferences.chooseExecutor') }, ...executorSelectOptions(catalog, 'optimization')] as SelectItem[]} />
        </Field>}
      </fieldset>
      <ErrorLine text={error} />
      <div className="preference-actions">
        {saved && <span className="preference-saved" role="status"><CheckCircle2 size={14} />{tr('preferences.optimizerSaved')}</span>}
        <button className="button primary" disabled={busy || (draft.enabled && !executorId)}>{busy ? tr('preferences.saving') : tr('preferences.savePromptSettings')}</button>
      </div>
    </div>
  </form>
}
