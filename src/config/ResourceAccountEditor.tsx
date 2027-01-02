import { Select } from '../components/Select.tsx'
import { tr } from '../i18n/index.ts'
import { useEffect, useState } from 'react'
import type { Account } from '../../shared/contracts.ts'
import { read, request } from '../api.ts'
import { Dialog, EditForm, Field } from '../components/ui.tsx'

export const blankAccount: Account = { id: '', name: '', origin: '', type: 'bearer', secretEnv: '', username: '', header: '', usage: '' }

export function httpOrigin(value: string) {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : ''
  } catch { return '' }
}

type WebFields = NonNullable<Account['webLogin']>
type WebCapability = {
  admitted: boolean
  mode: 'synthetic' | 'off'
  browsers: { name: string; path: string; available: boolean }[]
  missing: boolean
  verificationTimeoutMs: number
  maxVerificationTimeoutMs: number
}

function cleanField(value?: string) {
  const trimmed = value?.trim() ?? ''
  return trimmed || undefined
}

function cleanWebLogin(fields: WebFields): WebFields {
  const next: WebFields = {
    login: fields.login.trim(), submit: fields.submit.trim(), target: fields.target.trim(), marker: fields.marker.trim(),
  }
  const detailPath = cleanField(fields.detailPath)
  if (detailPath) next.detailPath = detailPath
  const rules = fields.rules
  if (rules) {
    const cleaned = {
      ...(cleanField(rules.usernameField) && { usernameField: cleanField(rules.usernameField)! }),
      ...(cleanField(rules.passwordField) && { passwordField: cleanField(rules.passwordField)! }),
      ...(cleanField(rules.submitText) && { submitText: cleanField(rules.submitText)! }),
      ...(cleanField(rules.contentSelector) && { contentSelector: cleanField(rules.contentSelector)! }),
    }
    if (Object.keys(cleaned).length) next.rules = cleaned
  }
  return next
}

function webLoginSignature(value?: WebFields) {
  if (!value) return ''
  const clean = cleanWebLogin(value)
  return JSON.stringify([clean.login, clean.submit, clean.target, clean.marker, clean.detailPath ?? '',
    clean.rules?.usernameField ?? '', clean.rules?.passwordField ?? '', clean.rules?.submitText ?? '', clean.rules?.contentSelector ?? ''])
}

function withRule(fields: WebFields, key: 'usernameField' | 'passwordField' | 'submitText' | 'contentSelector', value: string): WebFields {
  const nextRules = { ...(fields.rules ?? {}) }
  const trimmed = value.trim()
  if (trimmed) nextRules[key] = trimmed
  else delete nextRules[key]
  const next: WebFields = { ...fields }
  if (Object.keys(nextRules).length) next.rules = nextRules
  else delete next.rules
  return next
}

export function ResourceAccountEditor({ account, close, onSaved, lockOrigin }: {
  account: Account; close: () => void; onSaved: (account: Account) => Promise<void>; lockOrigin?: boolean
}) {
  const [draft, setDraft] = useState(account)
  const [password, setPassword] = useState('')
  const [capability, setCapability] = useState<WebCapability | null>(null)
  const [capabilityFailed, setCapabilityFailed] = useState(false)
  const [testState, setTestState] = useState<'idle' | 'running' | 'success' | 'error'>('idle')
  const [testMessage, setTestMessage] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    read<WebCapability>('/web-login/capability', controller.signal)
      .then(value => setCapability(value))
      .catch(() => { if (!controller.signal.aborted) setCapabilityFailed(true) })
    return () => controller.abort()
  }, [])
  const web = draft.type === 'form' || draft.type === 'browser'
  const browserLogin = draft.type === 'browser'
  const admitted = capability?.admitted === true
  const fields: WebFields = draft.webLogin ?? { login: '', submit: '', target: '', marker: '' }
  const rules = fields.rules ?? {}
  const saved = (web || draft.type === 'basic') && draft.credentialSource === 'saved'
  const keepPassword = account.type === draft.type && webLoginSignature(account.webLogin) === webLoginSignature(fields)
    && !!account.id && account.credentialSource === 'saved' && account.username === draft.username && account.origin === httpOrigin(draft.origin)
  async function testLogin() {
    if (!draft.id || !admitted) return
    setTestState('running')
    setTestMessage(tr('config.webLoginTesting'))
    try {
      await request<{ ok: boolean; elapsedMs: number }>(`/accounts/${encodeURIComponent(draft.id)}/test-login`, 'POST', {}, undefined, 630_000)
      setTestState('success')
      setTestMessage(tr('config.webLoginTestSuccess'))
    } catch (error) {
      setTestState('error')
      setTestMessage(error instanceof Error ? error.message : String(error))
    }
  }

  return <Dialog title={account.id ? tr('config.editResourceAccount') : tr('config.addResourceAccount')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('config.saveAccount')} onSubmit={async () => {
      const route = draft.id ? `/config/accounts/${encodeURIComponent(draft.id)}` : '/config/accounts'
      const created = await request<Account>(route, draft.id ? 'PUT' : 'POST', {
        ...draft, webLogin: web ? cleanWebLogin(fields) : undefined, password: saved && password ? password : undefined,
      })
      await onSaved(created)
      close()
    }}>
      <Field label={tr('config.accountName')}><input required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
      <Field label={tr('components.source')} detail={tr('config.protocolHostAndPortOnlyE')}><input required type="url" className="mono" readOnly={lockOrigin} value={draft.origin}
        onChange={event => setDraft({ ...draft, origin: event.target.value })} /></Field>
      <Field label={tr('config.accountAuth')}><Select value={draft.type} onChange={event => {
        const type = event.target.value as Account['type']
        setDraft({ ...draft, type, credentialSource: type === 'basic' || type === 'form' || type === 'browser' ? 'saved' : 'environment',
          ...(type === 'browser' ? { webLogin: draft.webLogin ?? { login: '', submit: '', target: '', marker: '' } } : {}),
          ...(type === 'form' && !draft.webLogin ? { webLogin: { login: '', submit: '', target: '', marker: '' } } : {}) })
        setPassword('')
        setTestState('idle')
        setTestMessage('')
      }}><option value="bearer">Bearer</option><option value="basic">{tr('config.usernameAndPasswordHttpBasic')}</option><option value="form">{tr('config.webLogin')}</option>
        <option value="browser" disabled={!admitted}>{tr('config.webLoginBrowser')}{capability && !admitted ? ' · ' + tr('config.webLoginBrowserUnavailable') : ''}</option><option value="header">{tr('config.customHeader')}</option></Select></Field>
      <p className="caption">{browserLogin
        ? capability?.admitted ? tr('config.webLoginBrowserSynthetic') : tr('config.webLoginBrowserDisabled')
        : capabilityFailed ? '' : capability ? capability.admitted ? tr('config.webLoginBrowserSynthetic') : tr('config.webLoginBrowserDisabled') : ''}</p>
      {capability && <div className="caption account-browser-list" data-browser-list>
        <span>{tr('config.webLoginBrowserFound')}: </span>
        {capability.browsers.map(browser => <span key={browser.name}>{browser.name === 'chrome' ? 'Chrome' : 'Edge'} {browser.path}（{browser.available ? tr('projects.available') : tr('config.webLoginBrowserPathMissing')}） </span>)}
        {capability.missing && <span>{tr('config.webLoginBrowserMissing')}</span>}
        <span>{tr('config.webLoginBrowserVerified')}</span>
      </div>}
      {browserLogin && <p>{tr('config.webLoginBrowserHint')}</p>}
      {web && <>
        {!browserLogin && <p>{tr('config.webLoginHint')}</p>}
        {(['target', 'login', ...(browserLogin ? [] : ['submit'] as const), 'marker'] as const).map(key => <Field key={key} label={tr(({
          login: 'config.webLoginPage', submit: 'config.webLoginSubmit', target: 'config.webLoginTarget', marker: 'config.webLoginMarker',
        } as const)[key])}>
          <input required={key === 'target'} type={key === 'marker' ? 'text' : 'url'} value={fields[key]}
            onChange={event => setDraft({ ...draft, webLogin: { ...fields, [key]: event.target.value } })} />
        </Field>)}
        {!browserLogin && <Field label={tr('config.webDetailPath')} detail={tr('config.webDetailHint')}>
          <input placeholder="/items/" value={fields.detailPath ?? ''}
            onChange={event => setDraft({ ...draft, webLogin: { ...fields, detailPath: event.target.value || undefined } })} />
        </Field>}
        {browserLogin && <details className="optional-fields">
          <summary>{tr('config.webLoginBrowserRules')}</summary>
          <p className="caption">{tr('config.webLoginBrowserRulesHint')}</p>
          <div className="form-columns">
            <Field label={tr('config.webLoginBrowserUserField')}><input className="mono" placeholder="username" value={rules.usernameField ?? ''}
              onChange={event => setDraft({ ...draft, webLogin: withRule(fields, 'usernameField', event.target.value) })} /></Field>
            <Field label={tr('config.webLoginBrowserPasswordField')}><input className="mono" placeholder="password" value={rules.passwordField ?? ''}
              onChange={event => setDraft({ ...draft, webLogin: withRule(fields, 'passwordField', event.target.value) })} /></Field>
          </div>
          <div className="form-columns">
            <Field label={tr('config.webLoginBrowserSubmitText')}><input value={rules.submitText ?? ''}
              onChange={event => setDraft({ ...draft, webLogin: withRule(fields, 'submitText', event.target.value) })} /></Field>
            <Field label={tr('config.webLoginBrowserContentSelector')} detail={tr('config.webLoginBrowserContentHint')}><input className="mono" placeholder="#content" value={rules.contentSelector ?? ''}
              onChange={event => setDraft({ ...draft, webLogin: withRule(fields, 'contentSelector', event.target.value) })} /></Field>
          </div>
        </details>}
      </>}
      {(draft.type === 'basic' || web) && <div className="form-columns">
        <Field label={tr('config.username')}><input required autoComplete="username" value={draft.username} onChange={event => setDraft({ ...draft, username: event.target.value })} /></Field>
        <Field label={tr('config.passwordSource')}><Select disabled={web} value={draft.credentialSource ?? 'environment'} onChange={event => {
          setDraft({ ...draft, credentialSource: event.target.value as Account['credentialSource'] })
          setPassword('')
        }}><option value="saved">{tr('config.encryptedLocally')}</option><option value="environment">{tr('config.environmentVariable')}</option></Select></Field>
      </div>}
      {saved ? <Field label={tr('config.password')} detail={keepPassword ? tr('config.leaveBlankToKeepTheSaved') : tr('config.passwordAccessHint')}>
        <input type="password" autoComplete="new-password" required={!keepPassword} value={password} onChange={event => setPassword(event.target.value)} />
      </Field> : <Field label={tr('config.credentialEnvironmentVariable')}><input required className="mono" placeholder="MY_RESOURCE_TOKEN" value={draft.secretEnv}
        onChange={event => setDraft({ ...draft, secretEnv: event.target.value })} /></Field>}
      {draft.type === 'header' && <Field label={tr('config.headerName')}><input required className="mono" placeholder="X-Figma-Token" value={draft.header}
        onChange={event => setDraft({ ...draft, header: event.target.value })} /></Field>}
      {browserLogin && <div className="action-row">
        <button type="button" className="button compact" disabled={!draft.id || !admitted || capability?.missing || testState === 'running'} onClick={testLogin}>{tr('config.webLoginTestLogin')}</button>
        {!draft.id && <span className="caption">{tr('config.webLoginTestSavedOnly')}</span>}
        {draft.id && !admitted && <span className="caption">{tr('config.webLoginTestDisabled')}</span>}
        {testMessage && <span role="status" className={testState === 'error' ? 'caption test-login-error' : 'caption'}>{testMessage}</span>}
      </div>}
      <Field label={tr('projects.resourceDescription')} detail={tr('config.accountNotesHint')}>
        <textarea rows={2} value={draft.usage ?? ''} onChange={event => setDraft({ ...draft, usage: event.target.value })} />
      </Field>
    </EditForm>
  </Dialog>
}
