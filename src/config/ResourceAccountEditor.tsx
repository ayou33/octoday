import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import type { Account } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, Field } from '../components/ui.tsx'

export const blankAccount: Account = { id: '', name: '', origin: '', type: 'bearer', secretEnv: '', username: '', header: '', usage: '' }

export function httpOrigin(value: string) {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : ''
  } catch { return '' }
}

export function ResourceAccountEditor({ account, close, onSaved, lockOrigin }: {
  account: Account; close: () => void; onSaved: (account: Account) => Promise<void>; lockOrigin?: boolean
}) {
  const [draft, setDraft] = useState(account)
  const [password, setPassword] = useState('')
  const web = draft.type === 'form'
  const fields = draft.webLogin ?? { login: '', submit: '', target: '', marker: '' }
  const saved = (web || draft.type === 'basic') && draft.credentialSource === 'saved'
  const keepPassword = account.type === draft.type && (!web || JSON.stringify(account.webLogin) === JSON.stringify(fields)) && !!account.id && account.credentialSource === 'saved' && account.username === draft.username && account.origin === httpOrigin(draft.origin)

  return <Dialog title={account.id ? tr('config.editResourceAccount') : tr('config.addResourceAccount')} onClose={close}>
    <EditForm onClose={close} submitLabel={tr('config.saveAccount')} onSubmit={async () => {
      const route = draft.id ? `/config/accounts/${encodeURIComponent(draft.id)}` : '/config/accounts'
      const created = await request<Account>(route, draft.id ? 'PUT' : 'POST', { ...draft, webLogin: web ? fields : undefined, password: saved && password ? password : undefined })
      await onSaved(created)
      close()
    }}>
      <Field label={tr('config.accountName')}><input required value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
      <Field label={tr('components.source')} detail={tr('config.protocolHostAndPortOnlyE')}><input required type="url" className="mono" readOnly={lockOrigin} value={draft.origin}
        onChange={event => setDraft({ ...draft, origin: event.target.value })} /></Field>
      <Field label={tr('config.accountAuth')}><select value={draft.type} onChange={event => {
        const type = event.target.value as Account['type']
        setDraft({ ...draft, type, credentialSource: type === 'basic' || type === 'form' ? 'saved' : 'environment' })
        setPassword('')
      }}><option value="bearer">Bearer</option><option value="basic">{tr('config.usernameAndPasswordHttpBasic')}</option><option value="form">{tr('config.webLogin')}</option><option value="header">{tr('config.customHeader')}</option></select></Field>
      {web && <>
        <p>{tr('config.webLoginHint')}</p>
        {(['target', 'login', 'submit', 'marker'] as const).map(key => <Field key={key} label={tr(({
          login: 'config.webLoginPage', submit: 'config.webLoginSubmit', target: 'config.webLoginTarget', marker: 'config.webLoginMarker',
        } as const)[key])}>
          <input required={key === 'target'} type={key === 'marker' ? 'text' : 'url'} value={fields[key]}
            onChange={event => setDraft({ ...draft, webLogin: { ...fields, [key]: event.target.value } })} />
        </Field>)}
        <Field label={tr('config.webDetailPath')} detail={tr('config.webDetailHint')}>
          <input placeholder="/items/" value={fields.detailPath ?? ''}
            onChange={event => setDraft({ ...draft, webLogin: { ...fields, detailPath: event.target.value || undefined } })} />
        </Field>
      </>}
      {(draft.type === 'basic' || web) && <div className="form-columns">
        <Field label={tr('config.username')}><input required autoComplete="username" value={draft.username} onChange={event => setDraft({ ...draft, username: event.target.value })} /></Field>
        <Field label={tr('config.passwordSource')}><select disabled={web} value={draft.credentialSource ?? 'environment'} onChange={event => {
          setDraft({ ...draft, credentialSource: event.target.value as Account['credentialSource'] })
          setPassword('')
        }}><option value="saved">{tr('config.encryptedLocally')}</option><option value="environment">{tr('config.environmentVariable')}</option></select></Field>
      </div>}
      {saved ? <Field label={tr('config.password')} detail={keepPassword ? tr('config.leaveBlankToKeepTheSaved') : tr('config.passwordAccessHint')}>
        <input type="password" autoComplete="new-password" required={!keepPassword} value={password} onChange={event => setPassword(event.target.value)} />
      </Field> : <Field label={tr('config.credentialEnvironmentVariable')}><input required className="mono" placeholder="MY_RESOURCE_TOKEN" value={draft.secretEnv}
        onChange={event => setDraft({ ...draft, secretEnv: event.target.value })} /></Field>}
      {draft.type === 'header' && <Field label={tr('config.headerName')}><input required className="mono" placeholder="X-Figma-Token" value={draft.header}
        onChange={event => setDraft({ ...draft, header: event.target.value })} /></Field>}
      <Field label={tr('projects.resourceDescription')} detail={tr('config.accountNotesHint')}>
        <textarea rows={2} value={draft.usage ?? ''} onChange={event => setDraft({ ...draft, usage: event.target.value })} />
      </Field>
    </EditForm>
  </Dialog>
}
