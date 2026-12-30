import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { ClipboardList, KeyRound, Plus } from 'lucide-react'
import type { Account, Catalog } from '../../shared/contracts.ts'
import { ItemActions, remove } from '../components/config.tsx'
import { blankAccount, httpOrigin, ResourceAccountEditor } from './ResourceAccountEditor.tsx'
import { Empty, ExternalLink, SectionHeading } from '../components/ui.tsx'

function accountInitial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? ''
}

function accountAuthLabel(account: Account) {
  if (account.type === 'form') return tr('config.webLogin')
  if (account.type === 'browser') return tr('config.webLoginBrowser')
  if (account.type === 'basic') return tr('config.usernameAndPassword')
  if (account.type === 'header') return tr('config.customHeader')
  return tr('config.bearerToken')
}

export function AccountsView({ catalog, refresh }: { catalog: Catalog; refresh: () => Promise<void> }) {
  const [accountEdit, setAccountEdit] = useState<Account | null>(null)
  return <>
    <SectionHeading title={tr('common.accounts')} description={tr('config.accountsDescription')} />
    <div className="stack">
      <section className="panel"><div className="panel-header"><div className="icon-heading"><div className="section-icon"><KeyRound size={20} /></div>
        <div><h2>{tr('config.httpAccounts')}</h2><p>{tr('config.accountsCanBeLinkedToSame')}</p></div></div>
        <button className="button" onClick={() => setAccountEdit(blankAccount)}><Plus size={15} />{tr('config.addAccount')}</button></div>
        {catalog.accounts.map(account => {
          const initial = accountInitial(account.name)
          const originLink = httpOrigin(account.origin)
          const storage = account.credentialSource === 'saved'
            ? <span className="chip account-meta-chip">{tr('config.storedLocally')}</span>
            : <span className="chip account-meta-chip">{tr('config.environmentVariable')} <code>{account.secretEnv}</code></span>
          return <div className="list-row account-row quiet-actions" key={account.id}>
            <div className="list-icon account-avatar" aria-hidden="true">{initial || <KeyRound size={17} aria-hidden="true" />}</div>
            <div className="list-description">
              <strong>{account.name}</strong>
              <div className="account-meta">
                {originLink
                  ? <ExternalLink className="account-origin mono" href={originLink} title={account.origin}>{account.origin}</ExternalLink>
                  : <span className="account-origin mono" title={account.origin}>{account.origin}</span>}
                <span className="chip account-meta-chip">{accountAuthLabel(account)}</span>
                {storage}
              </div>
              {account.usage?.trim() && <div className="account-notes" title={account.usage}>{account.usage}</div>}
            </div>
            <ItemActions name={account.name} onEdit={() => setAccountEdit(account)} onDelete={() => remove('accounts', account.id, refresh)} />
          </div>
        })}
        {!catalog.accounts.length && <Empty icon={ClipboardList} title={tr('config.noHttpAccounts')}>{tr('config.addAnAccountForResourcesThat')}</Empty>}
      </section>
    </div>
    {accountEdit && <ResourceAccountEditor account={accountEdit} close={() => setAccountEdit(null)} onSaved={() => refresh()} />}
  </>
}
