import { tr } from '../i18n/index.ts'
import { useState } from 'react'
import { ClipboardList, KeyRound, Plus } from 'lucide-react'
import type { Account, Catalog } from '../../shared/contracts.ts'
import { ItemActions, remove } from '../components/config.tsx'
import { blankAccount, ResourceAccountEditor } from './ResourceAccountEditor.tsx'
import { Empty, SectionHeading } from '../components/ui.tsx'

export function AccountsView({ catalog, refresh }: { catalog: Catalog; refresh: () => Promise<void> }) {
  const [accountEdit, setAccountEdit] = useState<Account | null>(null)
  return <>
    <SectionHeading title={tr('common.accounts')} description={tr('config.accountsDescription')} />
    <div className="stack">
      <section className="panel"><div className="panel-header"><div className="icon-heading"><div className="section-icon"><KeyRound size={20} /></div>
        <div><h2>{tr('config.httpAccounts')}</h2><p>{tr('config.accountsCanBeLinkedToSame')}</p></div></div>
        <button className="button" onClick={() => setAccountEdit(blankAccount)}><Plus size={16} />{tr('config.addAccount')}</button></div>
        {catalog.accounts.map(account => <div className="list-row" key={account.id}><div className="list-icon"><KeyRound size={17} /></div>
          <div className="list-description"><strong>{account.name}</strong><div className="ellipsis muted">{account.origin} · {account.type === 'basic' ? tr('config.usernameAndPassword') : account.type} · {account.credentialSource === 'saved' ? tr('config.storedLocally') : <code>{account.secretEnv}</code>}</div>
            {account.usage?.trim() && <div className="ellipsis muted">{tr('config.notes')} {account.usage}</div>}</div>
          <ItemActions name={account.name} onEdit={() => setAccountEdit(account)} onDelete={() => remove('accounts', account.id, refresh)} /></div>)}
        {!catalog.accounts.length && <Empty icon={ClipboardList} title={tr('config.noHttpAccounts')}>{tr('config.addAnAccountForResourcesThat')}</Empty>}
      </section>
    </div>
    {accountEdit && <ResourceAccountEditor account={accountEdit} close={() => setAccountEdit(null)} onSaved={() => refresh()} />}
  </>
}
