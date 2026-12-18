import { ModelFields } from './ModelFields.tsx'
import { effortLabel } from '../i18n/effort.ts'
import { serverMessage } from '../i18n/server-errors.ts'
import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { Braces, Pencil, Plus, Trash2 } from 'lucide-react'
import { modelApiName, optimizerProviderOptions, promptOptimizerProviders } from '../../shared/prompt-optimizer.ts'
import type { ModelApiExecutionLimits, ModelApiHealth, ModelApiProfile, ModelApiPurpose, PromptOptimizerProvider } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Check, Dialog, EditForm, Empty, Field, message } from '../components/ui.tsx'

const purposes: Record<ModelApiPurpose, string> = { get both() { return tr('config.executionAndOptimization') }, get execution() { return tr('config.executionOnly') }, get optimization() { return tr('config.promptOptimizationOnly') } }
const executionLimitFields = [
  ['rounds', 'config.roundsPerAttempt'],
  ['totalTokens', 'config.totalTokensPerAttempt'],
  ['inputChars', 'config.inputCharactersPerRound'],
  ['outputTokens', 'config.outputTokensPerRound'],
] as const
const healthLabels: Record<ModelApiHealth['status'], string> = {
  get ready() { return tr('config.modelResponded') }, get key() { return tr('config.authenticationFailed') }, get model() { return tr('config.modelOrPermissionError') }, get quota() { return tr('config.quotaReached') }, get network() { return tr('config.networkError') }, get service() { return tr('config.serviceError') },
}

export function ModelApisPanel({ profiles, refresh }: { profiles: ModelApiProfile[]; refresh: () => Promise<void> }) {
  const [editor, setEditor] = useState<ModelApiProfile | 'new'>()
  const [provider, setProvider] = useState<PromptOptimizerProvider>('deepseek')
  return <section className="panel">
    <div className="panel-header">
      <div className="icon-heading"><div className="section-icon"><Braces size={20} /></div>
        <div><h2>{tr('common.providerApis')}</h2><p>{tr('config.saveAModelAndApiKey')}</p></div>
      </div>
      <button className="button" onClick={() => { setProvider('deepseek'); setEditor('new') }}><Plus size={16} />{tr('config.configureProviderApi')}</button>
    </div>
    {profiles.length === 0 && <Empty icon={Braces} title={tr('config.noProviderApis')} />}
    {profiles.map(profile => <ModelApiRow key={profile.id} profile={profile} refresh={refresh} edit={() => { setProvider(profile.provider); setEditor(profile) }} />)}
    {editor && <Dialog title={tr('config.configureProviderApi')} onClose={() => setEditor(undefined)}>
      <ModelApiEditor key={provider} provider={provider} profile={editor === 'new' ? undefined : editor}
        onProvider={setProvider} close={() => setEditor(undefined)} refresh={refresh} />
    </Dialog>}
  </section>
}

function ModelApiRow({ profile, edit, refresh }: { profile: ModelApiProfile; edit: () => void; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [checked, setChecked] = useState<{ signature: string; result: ModelApiHealth }>()
  const signature = JSON.stringify(profile)
  const health = checked?.signature === signature ? checked.result : undefined
  async function check() {
    setBusy(true)
    setError('')
    try {
      const result = await request<ModelApiHealth>(`/model-apis/${encodeURIComponent(profile.id)}/health`, 'POST', {})
      setChecked({ signature, result })
    } catch (error) { setChecked({ signature, result: { status: 'service', message: message(error), elapsedMs: 0 } }) }
    finally { setBusy(false) }
  }
  async function remove() {
    if (busy || !window.confirm(tr('config.deleteProvider', { name: profile.name }))) return
    setBusy(true)
    setError('')
    try { await request(`/model-apis/${encodeURIComponent(profile.id)}`, 'DELETE'); await refresh() }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  const provider = optimizerProviderOptions[profile.provider].label
  const defaultName = profile.name === modelApiName(profile)
  const subtitle = [...(defaultName ? [] : [provider, profile.model]), ...(profile.effort ? [effortLabel(profile.effort)] : []),
    purposes[profile.purpose ?? 'both']].join(' · ')
  return <article className="list-row model-api-row quiet-actions" aria-label={profile.name}>
    <div className="list-icon"><Braces size={18} /></div>
    <div className="list-description"><strong>{profile.name}</strong><div className="mono ellipsis muted">{subtitle}</div>
      {health && <p className="caption" role="status"><strong>{healthLabels[health.status]}</strong> {serverMessage(health.message)}{health.elapsedMs > 0 && ` · ${health.elapsedMs} ms`}</p>}
      {error && <p className="caption" role="status">{error}</p>}
    </div>
    <span className="chip">{profile.hasApiKey ? tr('config.keySaved') : tr('config.keyRequired')}</span>
    <button className="button compact" disabled={busy || !profile.hasApiKey} title={tr('config.sendAShortTestToThe')}
      onClick={() => void check()}>{busy ? tr('config.checkingProgress') : tr('config.testApiConnection')}</button>
    <button className="icon-button" disabled={busy} aria-label={tr('config.editProvider', { name: profile.name })} title={tr('config.editProvider', { name: profile.name })}
      onClick={() => { setChecked(undefined); edit() }}><Pencil size={16} /></button>
    <button className="icon-button danger-icon" disabled={busy} aria-label={tr('config.removeProvider', { name: profile.name })} title={tr('config.removeProvider', { name: profile.name })}
      onClick={() => void remove()}><Trash2 size={16} /></button>
  </article>
}

function ModelApiEditor({ provider, profile, onProvider, close, refresh }: {
  provider: PromptOptimizerProvider; profile?: ModelApiProfile; onProvider: (value: PromptOptimizerProvider) => void
  close: () => void; refresh: () => Promise<void>
}) {
  const options = optimizerProviderOptions[provider]
  const [model, setModel] = useState(profile?.model ?? options.models[0])
  const [name, setName] = useState(profile?.name ?? '')
  const [purpose, setPurpose] = useState<ModelApiPurpose>(profile?.purpose ?? 'both')
  const [executionLimits, setExecutionLimits] = useState<ModelApiExecutionLimits>(profile?.executionLimits ?? {})
  const [effort, setEffort] = useState(profile?.effort)
  const [key, setKey] = useState('')
  const [remove, setRemove] = useState(false)
  async function save() {
    await request(profile ? `/model-apis/${encodeURIComponent(profile.id)}` : '/model-apis', profile ? 'PUT' : 'POST',
      { provider, model, effort, name: name.trim() || undefined, purpose, executionLimits, apiKey: remove ? null : key.trim() || undefined })
    await refresh()
    close()
  }
  return <EditForm onClose={close} onSubmit={save} submitLabel={tr('config.saveApiSettings')}>
    <div className="form-columns">
      <Field label={tr('config.provider')} detail={options.detail}><select disabled={!!profile} value={provider} onChange={event => onProvider(event.target.value as PromptOptimizerProvider)}>
        {promptOptimizerProviders.map(value => <option key={value} value={value}>{optimizerProviderOptions[value].label}</option>)}
      </select></Field>
    </div>
    <ModelFields source={{ kind: 'api', provider, profileId: remove ? undefined : profile?.id, apiKey: remove ? undefined : key }}
      model={model} effort={effort} change={(value, level) => { setModel(value); setEffort(level) }} />
    <div className="form-columns">
      <Field label={tr('config.configurationName')}><input maxLength={150} placeholder={`${options.label} · ${model}`} value={name} onChange={event => setName(event.target.value)} /></Field>
      <Field label={tr('config.purpose')}><select value={purpose} onChange={event => setPurpose(event.target.value as ModelApiPurpose)}>
        {Object.entries(purposes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></Field>
    </div>
    <Field label={`${options.label} API Key`} detail={profile?.hasApiKey ? tr('config.leaveBlankToKeepTheEncrypted') : tr('config.keysAreEncryptedLocally')}>
      <input type="password" autoComplete="new-password" maxLength={1024} value={key} disabled={remove} onChange={event => setKey(event.target.value)} />
    </Field>
    {profile?.hasApiKey && <Check checked={remove} onChange={setRemove}>{tr('config.removeSavedApiKey')}</Check>}
    <div role="group" aria-label={tr('config.executionLimits')}>
      <p className="caption">{tr('config.executionLimitsLeaveBlankForNo')}</p>
      <div className="form-columns">
        {executionLimitFields.map(([field, label]) => <Field key={field} label={tr(label)}>
          <input type="number" min={1} step={1} max={Number.MAX_SAFE_INTEGER} placeholder={tr('config.unlimited')} value={executionLimits[field] ?? ''}
            onChange={event => {
              const { value, valueAsNumber } = event.currentTarget
              setExecutionLimits(previous => ({ ...previous, [field]: value === '' ? undefined : valueAsNumber }))
            }} />
        </Field>)}
      </div>
    </div>
  </EditForm>
}
