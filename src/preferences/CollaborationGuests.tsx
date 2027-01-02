import { Select } from '../components/Select.tsx'
import { useEffect, useState } from 'react'
import type { Catalog } from '../../shared/contracts.ts'
import { ConfirmPanel, iterationCollaborationHash, lastSeen } from '../Collaboration.tsx'
import type { CollaborationOwnerState, CollaborationStatus } from '../Collaboration.tsx'
import { request } from '../api.ts'
import { ErrorLine, exactBytes, formatBytes, message } from '../components/ui.tsx'
import { ScopePath } from '../components/ScopePath.tsx'
import { tr } from '../i18n/index.ts'
import type labels from '../i18n/zh-CN/collaboration.ts'
import type { CollaborationUsage } from './CollaborationStorage.tsx'

type Guest = CollaborationStatus['guests'][number]
type Confirm = { kind: 'disable' | 'delete' | 'revoke'; guestId: string; iterationId?: string }
type Invitation = { guestId: string; iterationId: string; link: string; expiresAt: number }
type Notice = 'enabledNote' | 'disabledDone' | 'removedDone' | 'anonymizedDone'
const t=(key:Exclude<keyof typeof labels,'guestFacts'|'attemptLabel'|'stateChip'>, params?: Record<string,string|number>)=> (tr as unknown as (key:string, params?:Record<string,string|number>)=>string)(`collaboration.${key}`, params)
const submitted = (g: Guest) => g.requestCount + g.attachmentCount > 0

export function CollaborationGuests({ catalog, owner }: { catalog: Catalog; owner: CollaborationOwnerState }) {
  const { data, busy, error, act } = owner
  const [usage, setUsage] = useState<CollaborationUsage>()
  const [usageError, setUsageError] = useState('')
  const [query, setQuery] = useState('')
  const [state, setState] = useState<'all' | 'active' | 'disabled'>('active')
  const [iteration, setIteration] = useState('')
  const [confirm, setConfirm] = useState<Confirm>()
  const [notice, setNotice] = useState<Notice>()
  const [invitation, setInvitation] = useState<Invitation>()
  useEffect(() => {
    request<CollaborationUsage>('/collaboration/storage').then(setUsage).catch(e => setUsageError(message(e)))
  }, [])

  const guests = data?.guests ?? []
  const open = new Map(data?.iterations.map(item => [item.id, item]))
  const iterationInfo = (id: string) => {
    const item = catalog.iterations.find(entry => entry.id === id)
    return { item, project: item && catalog.projects.find(entry => entry.id === item.projectId) }
  }
  const iterationName = (id: string) => {
    const { item, project } = iterationInfo(id)
    return item ? <ScopePath items={[project?.name, item.name]} /> : <>{id.slice(0, 8)}</>
  }
  const granted = [...new Set(guests.flatMap(g => g.iterations))]
  const grantedGroups = new Map<string, string[]>()
  for (const id of granted) {
    const projectId = iterationInfo(id).item?.projectId ?? ''
    grantedGroups.set(projectId, [...(grantedGroups.get(projectId) ?? []), id])
  }
  const projectLabel = (id: string) => catalog.projects.find(entry => entry.id === id)?.name ?? tr('projects.project')
  const keyword = query.trim().toLowerCase()
  const visible = guests.filter(g => (state === 'all' || g.disabled === (state === 'disabled'))
    && (!iteration || g.iterations.includes(iteration))
    && (!keyword || g.name.toLowerCase().includes(keyword) || g.id.toLowerCase().startsWith(keyword) || g.lastIp.includes(keyword)))
  const bytes = (g: Guest) => usage?.guests.find(item => item.id === g.id)?.bytes

  async function run(action: string, body: { guestId: string; iterationId?: string }) {
    setNotice(undefined)
    const value = await act(action, body)
    if (!value) return
    setConfirm(undefined)
    if (action === 'invite' && value.link && body.iterationId) setInvitation({ ...body, iterationId: body.iterationId, link: value.link, expiresAt: value.expiresAt })
    if (action === 'enable') setNotice('enabledNote')
    if (action === 'disable') setNotice('disabledDone')
    if (value.deleted) setNotice(value.deleted === 'removed' ? 'removedDone' : 'anonymizedDone')
  }
  const confirming = (kind: Confirm['kind'], g: Guest, iterationId?: string) =>
    confirm?.kind === kind && confirm.guestId === g.id && confirm.iterationId === iterationId

  return <section className="panel">
    <div className="panel-header"><div><h2 className="collab-heading">{t('tabGuests')}<span className="chip">{guests.length}</span></h2><p>{t('guestsHint')}</p></div></div>
    <div className="preference-fields collaboration">
      {notice && <p className="collab-notice is-ok" role="status">{t(notice)}</p>}
      {data && (guests.length ? <>
        <div className="collab-filters">
          <label className="field"><span>{t('searchGuests')}</span><input type="search" placeholder={t('searchPlaceholder')} value={query} onChange={e => setQuery(e.target.value)} /></label>
          <label className="field"><span>{t('guestState')}</span>
            <Select value={state} onChange={e => setState(e.target.value as typeof state)}>
              <option value="active">{t('activeGuests')}</option>
              <option value="disabled">{t('disabledGuests')}</option>
              <option value="all">{t('allGuests')}</option>
            </Select></label>
          <label className="field"><span>{t('guestIteration')}</span>
            <Select value={iteration} onChange={e => setIteration(e.target.value)}>
              <option value="">{t('allIterations')}</option>
              {[...grantedGroups].map(([projectId, ids]) => <optgroup key={projectId || 'missing'} label={projectLabel(projectId)}>
                {ids.map(id => <option key={id} value={id}>{iterationInfo(id).item?.name ?? id.slice(0, 8)}</option>)}
              </optgroup>)}
            </Select></label>
        </div>
        {visible.length ? <ul className="collab-list">{visible.map(g => <li className="collab-guest" key={g.id}>
          <div className="collab-row">
            <span className="collab-row-main">
              <span className="collab-guest-name"><strong>{g.name}</strong><code className="collab-id">{g.id.slice(0, 8)}</code>
                {g.disabled && <span className="chip danger">{t('disabledGuests')}</span>}</span>
              <small className="caption u-tabular" title={bytes(g) === undefined ? undefined : `${exactBytes(bytes(g)!)} / ${exactBytes(usage!.guestLimit)}`}>
                {tr('collaboration.guestFacts', { time: lastSeen(g.lastSeenAt), count: g.requestCount,
                  usage: bytes(g) === undefined ? '…' : `${formatBytes(bytes(g)!)} / ${formatBytes(usage!.guestLimit)}` })} · {g.lastIp}</small>
            </span>
            <span className="action-row">
              {g.disabled
                ? <button type="button" className="button compact" disabled={busy} onClick={() => run('enable', { guestId: g.id })}>{t('enable')}</button>
                : <button type="button" className="button compact danger" disabled={busy} onClick={() => setConfirm({ kind: 'disable', guestId: g.id })}>{t('disable')}</button>}
              {(g.disabled || !submitted(g)) && <button type="button" className="button compact danger" disabled={busy}
                onClick={() => setConfirm({ kind: 'delete', guestId: g.id })}>{t(submitted(g) ? 'anonymize' : 'deleteGuest')}</button>}
            </span>
          </div>
          {confirming('disable', g) && <ConfirmPanel text={t('disableConfirm')} label={t('confirmDisable')} busy={busy}
            onConfirm={() => run('disable', { guestId: g.id })} onCancel={() => setConfirm(undefined)} />}
          {confirming('delete', g) && <ConfirmPanel text={t(submitted(g) ? 'anonymizeConfirm' : 'deleteConfirm')} label={t('confirmDelete')} busy={busy}
            onConfirm={() => run('delete', { guestId: g.id })} onCancel={() => setConfirm(undefined)} />}
          {g.disabled && <p className="collab-notice">{t('disabledNote')}</p>}
          {g.iterations.length ? <ul className="collab-grants" aria-label={t('guestIteration')}>{g.iterations.map(id => {
            const target = open.get(id)
            return <li key={id}>
              <div className="collab-row">
                <span className="collab-grant-main">
                  {target ? <a className="collab-link" href={iterationCollaborationHash(target.projectId, id, 'settings')}>{iterationName(id)}</a> : <span>{iterationName(id)}</span>}
                  <small className="caption">{t(!target ? 'iterationArchived' : target.open ? 'iterationOpen' : 'iterationClosed')}</small>
                </span>
                <span className="action-row">
                  <button type="button" className="button compact" title={t('recoverHint')} disabled={busy || g.disabled || !data.url || !target?.open}
                    onClick={() => run('invite', { guestId: g.id, iterationId: id })}>{t('recover')}</button>
                  <button type="button" className="button compact plain danger" disabled={busy} onClick={() => setConfirm({ kind: 'revoke', guestId: g.id, iterationId: id })}>{t('revoke')}</button>
                </span>
              </div>
              {confirming('revoke', g, id) && <ConfirmPanel text={t('revokeConfirm')} label={t('confirmRevoke')} busy={busy}
                onConfirm={() => run('revoke', { guestId: g.id, iterationId: id })} onCancel={() => setConfirm(undefined)} />}
              {invitation?.guestId === g.id && invitation.iterationId === id && <label className="field">
                <span>{t('until')} {new Date(invitation.expiresAt).toLocaleString()}</span>
                <input readOnly onFocus={e => e.target.select()} value={invitation.link} /></label>}
            </li>
          })}</ul> : <p className="caption">{t('noGrants')}</p>}
        </li>)}</ul> : <p className="collab-notice">{t('noMatches')}</p>}
      </> : <p className="collab-notice">{t('noGuests')}</p>)}
      <ErrorLine text={error || usageError} />
    </div>
  </section>
}
