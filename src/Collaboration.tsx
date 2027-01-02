import { Select } from './components/Select.tsx'
import { phaseKey, type ProgressState } from '../shared/collaboration-progress.ts'
import { ProgressPanel } from './collaboration/ProgressPanel.tsx'
import { pollVisible,workspaceChanged } from './poll-visible.ts'
import { ReviewForm } from './CollaborationReview.tsx'
import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUpRight, ChevronRight, Info, Users } from 'lucide-react'
import type { Catalog } from '../shared/contracts.ts'
import type { CollaborationStatusData, CollaborationPendingList, PreparedReviewPlan } from '../shared/collaboration.ts'
import { request } from './api.ts'
import { Dialog, DisclosureSummary, ErrorLine, ExternalLink, dateTime, formatBytes, message } from './components/ui.tsx'
import { tr } from './i18n/index.ts'
import { collaborationHash } from './routes.ts'
import type labels from './i18n/zh-CN/collaboration.ts'
import type guest from './i18n/zh-CN/guest.ts'

export type CollaborationStatus = CollaborationStatusData
type Result = { link?:string; expiresAt:number; token?:string; preview?:PreparedReviewPlan['preview']; deleted?:'removed'|'anonymized' }
const t=(key:Exclude<keyof typeof labels,'guestFacts'|'attemptLabel'|'stateChip'>, params?: Record<string,string|number>)=> (tr as unknown as (key:string, params?:Record<string,string|number>)=>string)(`collaboration.${key}`, params)
const statusLabel = (key:string) => tr(`guest.${(key==='needs_info'?'needsInfo':phaseKey(key as ProgressState)) as Exclude<keyof typeof guest,'updated'|'round'>}`)
export const lastSeen = (at:number) => dateTime(new Date(at).toISOString())

export function useCollaborationStatus({iterationId,enabled=true,paused=false,refresh,search=''}:{search?:string;iterationId?:string;enabled?:boolean;paused?:boolean;refresh?:()=>unknown}={}) {
  const [data,setData]=useState<CollaborationStatus>()
  const [result,setResult]=useState<Result>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [saved,setSaved]=useState(false)
  const path='/collaboration/status'+(iterationId?'?iterationId='+encodeURIComponent(iterationId)+search:'')
  const current=useRef(path)
  current.current=path
  const sequence=useRef(0)
  const [lastList,setLastList]=useState<CollaborationStatus>()
  const [loaded,setLoaded]=useState('')
  async function load(){
    if(current.current!==path)return
    const serial=++sequence.current
    try {
      const value=await request<CollaborationStatus>(path)
      if(current.current===path && serial===sequence.current){
        if(search.startsWith('&view=list'))setLastList(value)
        setData(value)
        setLoaded(path)
        setError('')
      }
    } catch(e){if(current.current===path && serial===sequence.current)setError(message(e))}
  }
  useEffect(()=>{setLastList(undefined);setLoaded('');setData(undefined);setError('');setResult(undefined);setSaved(false)},[iterationId,enabled])
  useEffect(()=>{
    if(!enabled)return
    let first=true
    return pollVisible(async()=>{if(first||!paused){first=false;await load()}},0,30000,['attention'])
  },[path,paused,enabled])
  async function act(action:string,body:object={}) {
    setBusy(true);setError('');setSaved(false);setResult(undefined)
    try {
      const value=await request<Result>('/collaboration/'+action,'POST',{iterationId,...body})
      setResult(value)
      if(['commit','needs_info','rejected','progress','linkTask'].includes(action))workspaceChanged(['attention'])
      if(action==='commit'){setSaved(true);await refresh?.()}
      await load()
      return value
    } catch(e){setError(message(e))} finally{setBusy(false)}
  }
  return {data,lastList,ready:loaded===path,result,setResult,error,busy,saved,setSaved,load,act}
}
export type CollaborationOwnerState = ReturnType<typeof useCollaborationStatus>

export const certificateExpiring = (data?:CollaborationStatus) => !!data?.tls && Date.parse(data.tls.expires)-Date.now()<30*86400000

export function CollaborationNotices({data,global,certificate=true}:{data:CollaborationStatus;global?:boolean;certificate?:boolean}) {
  return <>
    {data.protected && <p className="collab-notice is-warn" role="alert">{t('lock')} {data.transfer?.source} → {data.transfer?.target}</p>}
    {global && !data.protected && data.transfer && <p className="collab-notice">{t(data.transfer.result==='rolledBack'?'rolledBack':'completed')} {data.transfer.source} → {data.transfer.target}</p>}
    {certificate && certificateExpiring(data) && <p className="collab-notice is-warn" role="alert">{t('expiry')}</p>}
  </>
}

export type IterationPanelTab = 'tasks'|'requests'
export const iterationCollaborationHash = (projectId:string,iterationId:string,target:'settings'|'requests'='requests',requestId?:string) =>
  '#/projects/'+projectId+'/iterations/'+iterationId+'?collaboration='+target+(requestId?'&request='+encodeURIComponent(requestId):'')
const hashParams = () => new URLSearchParams(location.hash.split('?')[1]??'')
const viewFromHash = () => {
  const params=hashParams()
  const value=params.get('collaboration')
  const requestId=params.get('request')||undefined
  return {tab:(requestId||(value&&value!=='settings')?'requests':'tasks') as IterationPanelTab,requestId,settings:value==='settings'}
}
const replaceHash = (patch:Record<string,string|undefined>) => {
  const [path]=location.hash.split('?')
  const params=hashParams()
  for(const [key,value] of Object.entries(patch))value?params.set(key,value):params.delete(key)
  const query=params.toString()
  location.replace(path+(query?'?'+query:''))
}

export function useIterationCollaboration({iterationId,refresh}:{iterationId?:string;refresh?:()=>unknown}) {
  const [view,setView]=useState(()=>iterationId?viewFromHash():{tab:'tasks' as IterationPanelTab,settings:false,requestId:undefined})
  const [settings,setSettings]=useState(view.settings)
  const [page,setPage]=useState(0)
  useEffect(()=>setPage(0),[iterationId])
  const search=(view.requestId?'&view=detail&requestId='+encodeURIComponent(view.requestId)
    :view.tab==='requests'?'&view=list&page='+page:'&view=summary')+(settings?'&settings=1':'')
  const owner=useCollaborationStatus({iterationId,search,enabled:!!iterationId,paused:settings||!!view.requestId,refresh})
  useEffect(()=>{
    const sync=()=>{
      const next=iterationId?viewFromHash():{tab:'tasks' as IterationPanelTab,settings:false,requestId:undefined}
      setView(next)
      if(next.settings)setSettings(true)
    }
    sync()
    if(!iterationId){setSettings(false);return}
    window.addEventListener('hashchange',sync)
    return ()=>window.removeEventListener('hashchange',sync)
  },[iterationId])
  const update=(patch:Record<string,string|undefined>)=>{replaceHash(patch);setView(viewFromHash())}
  return {...owner,view,settings,setPage,
    setTab:(tab:IterationPanelTab)=>update({collaboration:tab==='requests'?'requests':undefined,request:undefined}),
    openSettings:()=>{owner.setResult(undefined);setSettings(true)},
    closeSettings:()=>{owner.setResult(undefined);setSettings(false);if(view.settings)update({collaboration:undefined})},
    openRequest:(id:string)=>{owner.setResult(undefined);owner.setSaved(false);update({collaboration:'requests',request:id})},
    closeRequest:()=>{owner.setResult(undefined);owner.setSaved(false);update({request:undefined})},
  }
}
export type IterationCollaborationState = ReturnType<typeof useIterationCollaboration>

function collaborationState(owner:IterationCollaborationState) {
  const open=!!owner.data?.iterations[0]?.open
  const running=!!owner.data?.url
  const state=open?(running?'active':'no-service'):(running?'can-open':'unavailable')
  const status=state==='active'?t('stateActive'):state==='no-service'?t('stateNoService'):state==='can-open'?t('stateCanOpen'):t('stateUnavailable')
  return {state,status}
}

export function CollaborationSettingsButton({owner}:{owner:IterationCollaborationState}) {
  const {state,status}=collaborationState(owner)
  const label=t('settings')+' · '+status
  return <button type="button" className="icon-button collab-settings-button" data-state={state}
    aria-label={label} title={label} onClick={owner.openSettings}><Users size={15} aria-hidden="true"/></button>
}

export function CollaborationStatusChip({owner}:{owner:IterationCollaborationState}) {
  const {state,status}=collaborationState(owner)
  const tone=state==='active'?' ok':state==='can-open'?' info':''
  const label=t('settings')+' · '+status
  return <span className={`chip collab-status-chip${tone}`} data-state={state} title={label}>
    <Users size={12} aria-hidden="true"/>{tr('collaboration.stateChip',{status})}</span>
}

export function ConfirmPanel({text,label,busy,onConfirm,onCancel}:{text:string;label:string;busy:boolean;onConfirm:()=>unknown;onCancel:()=>void}) {
  return <div className="collab-confirm">
    <p className="collab-notice is-warn" role="alert">{text}</p>
    <div className="action-row">
      <button type="button" className="button compact danger" disabled={busy} onClick={onConfirm}>{label}</button>
      <button type="button" className="button compact" onClick={onCancel}>{tr('common.cancel')}</button>
    </div>
  </div>
}

export function CollaborationService({owner,catalog}:{owner:CollaborationOwnerState;catalog:Catalog}) {
  const {data,error,busy,act}=owner
  const shared=data?.iterations.filter(i=>i.open||i.pending)??[]
  const projectName=(id:string)=>catalog.projects.find(p=>p.id===id)?.name
  const formId=useId()
  const formRef=useRef<HTMLFormElement>(null)
  const [autoStartDraft,setAutoStartDraft]=useState<boolean>()
  const [autoStartTip,setAutoStartTip]=useState(false)
  const tipId=useId()
  const running=!!data?.url
  return <section className="panel">
    <div className="panel-header collab-service-header"><div><h2>{t('title')}</h2><p>{t('hint')}</p></div>
      <div className="collab-service-controls">
        {data && <>
          <span className="collab-auto-start-group">
            <label className="checkbox collab-auto-start">
              <input type="checkbox" checked={autoStartDraft??data.autoStart} disabled={busy||data.protected} onChange={e=>{
                const enabled=e.target.checked
                setAutoStartDraft(enabled)
                const f=formRef.current?new FormData(formRef.current):undefined
                const config=data.lastConfig?data.lastConfig:f?{host:String(f.get('host')??''),port:Number(f.get('port')),dns:String(f.get('dns')??'')}:undefined
                void act('autoStart',{enabled,...config}).finally(()=>setAutoStartDraft(undefined))
              }}/>
              <span>{t('autoStart')}</span>
            </label>
            <span className="collab-auto-start-info" onMouseEnter={()=>setAutoStartTip(true)} onMouseLeave={()=>setAutoStartTip(false)}
              onFocus={()=>setAutoStartTip(true)} onBlur={()=>setAutoStartTip(false)}
              onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setAutoStartTip(false)}}}>
              <button type="button" className="collab-info-trigger" aria-label={t('autoStartInfo')} aria-describedby={tipId} aria-expanded={autoStartTip}
                onClick={()=>setAutoStartTip(true)}>
                <Info size={14} aria-hidden="true"/>
              </button>
              {autoStartTip && <span id={tipId} role="tooltip" className="collab-auto-start-tip">{t('autoStartHint')}</span>}
            </span>
          </span>
          <span className="collab-header-divider" aria-hidden="true"/>
        </>}
        <button type={running?'button':'submit'} form={running?undefined:formId} role="switch" aria-checked={running} aria-label={t('serviceSwitch')}
          title={t(running?'stop':'start')} className="enabled-switch has-label" disabled={!data||busy||(!running&&data.protected)}
          onClick={running?()=>void act('stop'):undefined}>
          {data?t(running?'running':'serviceOff'):'…'}<span className="enabled-switch-track" aria-hidden="true"/>
        </button>
      </div>
    </div>
    <div className="preference-fields collaboration">
      {data && <>
        {data.url ? <section className="collab-card">
          <div className="collab-card-head"><strong className="collab-url">{data.url}</strong></div>
          <details className="collab-guide">
            <DisclosureSummary>{t('guide')}</DisclosureSummary>
            <div className="collab-guide-body">
              {new URL(data.url).hostname==='127.0.0.1' && <p className="collab-notice">{t('localOnly')}</p>}
              {data.tls?.certificate && <p>{t('platformHelp')}</p>}
              <p>{t('networkHelp')}</p>
              <ExternalLink href={data.url+'/check'}>{data.url}/check</ExternalLink>
            </div>
          </details>
          {data.tls && <>
            <dl className="collab-facts"><dt>{t('fingerprint')}</dt><dd><code>{data.tls.fingerprint}</code></dd></dl>
            <p className="caption">{t('trust')} {new Date(data.tls.expires).toLocaleString()}</p>
            {data.tls.certificate && <div className="action-row">
              <a className="button compact" download="octoday-ca.crt" href={'data:application/x-x509-ca-cert;base64,'+btoa(data.tls.certificate)}>{t('ca')}</a>
              <button type="button" className="button compact" disabled={busy} onClick={()=>act('renew')}>{t('renew')}</button>
            </div>}
          </>}
        </section> : <form id={formId} ref={formRef} className="collab-card collab-start" onSubmit={e=>{
          e.preventDefault()
          const f=new FormData(e.currentTarget)
          void act('start',{host:f.get('host'),port:Number(f.get('port')),dns:f.get('dns')})
        }}>
          <div className="collab-start-fields">
            <label className="field"><span>{t('host')}</span><Select name="host" defaultValue={data.lastConfig&&data.addresses.includes(data.lastConfig.host)?data.lastConfig.host:undefined}>{data.addresses.map(a=><option key={a}>{a}</option>)}</Select></label>
            <label className="field"><span>{t('port')}</span><input name="port" type="number" min={1024} max={65535} required defaultValue={data.lastConfig?.port??4318}/></label>
            <label className="field"><span>{t('dns')}</span><input name="dns" placeholder={t('dnsPlaceholder')} defaultValue={data.lastConfig?.dns??''}/><small>{t('dnsHint')}</small></label>
          </div>
        </form>}
        <section className="collab-section">
          <div className="collab-section-head"><h3>{t('sharedIterations')}</h3>
            <a className="collab-more" href={collaborationHash('storage')}>{t('usage')} · {formatBytes(data.bytes)}<ChevronRight size={14} aria-hidden="true"/></a></div>
          {shared.length ? <ul className="collab-list">{shared.map(i=><li key={i.id}>
            <a className="collab-row" href={iterationCollaborationHash(i.projectId,i.id,i.pending?'requests':'settings')}>
              <span className="collab-row-main"><strong>{i.name}</strong>
                <small className="caption">{[projectName(i.projectId),t(i.open?'iterationOpen':'notShared')].filter(Boolean).join(' · ')}</small></span>
              <span className="collab-row-action">
                {!!i.pending && <span className="chip warn">{t('pending')} {i.pending}</span>}
                <span className="collab-row-link">{t(i.pending?'goReview':'settings')}</span>
                <ChevronRight size={15} aria-hidden="true"/>
              </span></a>
          </li>)}</ul> : <p className="collab-notice">{t('noShared')}</p>}
        </section>
      </>}
      <ErrorLine text={error||data?.autoStartError||''}/>
    </div>
  </section>
}

export function IterationCollaboration({catalog,owner}:{catalog:Catalog;owner:IterationCollaborationState}) {
  const {data,error,settings,view,closeSettings}=owner
  const expiring=!settings && !view.requestId && certificateExpiring(data)
  const failed=(settings ? !owner.ready : !view.requestId) && !!error
  return <>
    {(expiring||failed) && <div className="action-row">
      {expiring && <span className="collab-alert" role="alert">{t('expiry')}</span>}
      {failed && <span className="collab-alert is-danger" role="alert">{error}</span>}
    </div>}
    {settings && owner.ready && data && <CollaborationSettings owner={owner} data={data} onClose={closeSettings}/>}
    {!settings && view.requestId && <RequestDialog owner={owner} catalog={catalog}/>}
  </>
}

type Request = CollaborationStatus['requests'][number]
const active=new Set(['accepted','processing','awaiting_verification','needs_info'])
const guestLabel=(r:Request)=>r.guestDeleted?t('deletedGuest'):r.guestName||r.guestId.slice(0,8)

export function iterationPanelTab(owner:IterationCollaborationState):IterationPanelTab|undefined {
  const {data,view}=owner
  return (data ? data.requestCount > 0 : view.tab==='requests') ? view.tab : undefined
}

export function IterationPanelTabs({owner,panelId}:{owner:IterationCollaborationState;panelId:string}) {
  const pending=owner.data?.iterations[0]?.pending ?? 0
  const tabs=[['tasks',tr('projects.recentTasks')],['requests',t('requests')]] as const
  return <div className="segmented-tabs" role="tablist" aria-label={t('panelTabs')}>
    {tabs.map(([key,label])=><button key={key} id={panelId+'-'+key} type="button" role="tab" aria-selected={owner.view.tab===key}
      aria-controls={panelId} className={owner.view.tab===key?'active':undefined} onClick={()=>owner.setTab(key)}>
      {label}{key==='requests' && pending>0 && <span className="chip warn" title={t('pending')}>{pending}</span>}
    </button>)}
  </div>
}

function unread(r:Request){
  try{return ['pending','needs_followup'].includes(r.phase)&&localStorage.getItem('collab-read:'+r.id)!==r.version+':'+r.revision}
  catch{return false}
}

export function IterationRequests({owner}:{owner:IterationCollaborationState}) {
  const {lastList:data,error,setPage}=owner
  if(!data)return <div className="panel-note">{error || '…'}</div>
  const {page,lastPage,processedCount}=data
  const waiting=data.requests.filter(r=>r.phase==='pending'||r.phase==='needs_followup')
  const ongoing=data.requests.filter(r=>active.has(r.phase))
  const processed=data.requests.filter(r=>!waiting.includes(r)&&!active.has(r.phase))
  const row=(r:Request)=>{
    return <button type="button" className="list-row recent-task-row" key={r.id} aria-label={r.title}
      onClick={()=>owner.openRequest(r.id)}>
      <span className="list-description"><strong>{r.title}</strong>{unread(r)&&<small className="chip">{tr("guest.unread")}</small>}
        <span className="muted">{[guestLabel(r),'v'+r.version,lastSeen(r.updatedAt)].join(' · ')}</span></span>
      <span className={'chip '+(statusTone[r.phase]??'')}>{statusLabel(r.phase)}</span>
    </button>
  }
  if(!data.requests.length)return <div className="panel-note">{t('empty')}</div>
  return <div aria-busy={!owner.ready} className="collab-request-page">
    {!!waiting.length && <div className="collab-request-group">{t('pending')} {waiting.length}</div>}
    {waiting.map(row)}
    {!!ongoing.length && <div className="collab-request-group">{t('ongoing')} {ongoing.length}</div>}
    {ongoing.map(row)}
    {!!processedCount && <div className="collab-request-group">{t('processed')} {processedCount}</div>}
    {processed.map(row)}
    {lastPage>0 && <div className="collab-request-more action-row">
      {page>0 && <button type="button" className="button compact plain" disabled={!owner.ready} onClick={()=>setPage(page-1)}>{t('prevProcessed')}</button>}
      {page<lastPage && <button type="button" className="button compact plain" disabled={!owner.ready} onClick={()=>setPage(page+1)}>{t('nextProcessed')}</button>}
    </div>}
  </div>
}

function RequestDialog({owner,catalog}:{owner:IterationCollaborationState;catalog:Catalog}) {
  const {data,busy,act,saved,error,view,closeRequest}=owner
  const scope=data?.iterations[0]
  const r=owner.ready?data?.requests.find(item=>item.id===view.requestId):undefined
  const v=r?.versions.at(-1)
  const [changed,setChanged]=useState(false)
  const [checkError,setCheckError]=useState('')
  useEffect(()=>{
    setChanged(false)
    if(!r)return
    return pollVisible(async signal=>{
      try{
        const latest=await request<Pick<Request,'phase'|'version'|'revision'|'tasks'>|null>('/collaboration/snapshot?requestId='+encodeURIComponent(r.id),'GET',undefined,signal)
        if(signal.aborted)return
        setCheckError('')
        setChanged(!latest||latest.version!==r.version||latest.phase!==r.phase||latest.revision!==r.revision||JSON.stringify(latest.tasks)!==JSON.stringify(r.tasks))
        if(unread(r))localStorage.setItem('collab-read:'+r.id,r.version+':'+r.revision)
      }catch(e){if(!signal.aborted)setCheckError(message(e))}
    },0,15000,['attention','runs'])
  },[r])
  return <Dialog wide title={v?.title ?? t('requests')} note={r && v ? [statusLabel(r.phase),guestLabel(r),'v'+v.version].join(' · ') : scope?.name} onClose={closeRequest}>
    <div className="dialog-body collaboration">
      {data && <CollaborationNotices data={data} certificate={false}/>}
      <ErrorLine text={checkError}/>
      {changed&&<div className="collab-notice" role="status">{tr('guest.changedHint')} <button type="button" disabled={busy} className="button compact" onClick={()=>void owner.load()}>{tr('guest.refresh')}</button></div>}
      {r&&<small className="caption">{tr(['needs_info','awaiting_verification'].includes(r.phase)?'guest.nextGuest':['pending','accepted','processing','needs_followup'].includes(r.phase)?'guest.nextOwner':'guest.endedHint')}{r.previousId&&' · '+tr('guest.previousRequest')+' · '+r.previousId}</small>}
      {!data || !owner.ready ? !error && <p className="caption">…</p>
        : r && scope ? <RequestBody key={r.id+':'+r.versions.length+':'+r.status+':'+r.revision} r={r} projectId={scope.projectId} iterationId={scope.id} catalog={catalog} busy={busy} act={act}/>
        : <p className="collab-notice">{t('requestMissing')}</p>}
      {saved && <p className="collab-notice is-ok" role="status">{t('saved')}</p>}
      <ErrorLine text={error}/>
      {error && !busy && <button type="button" className="button compact" onClick={()=>void owner.load()}>{tr('guest.refresh')}</button>}
    </div>
  </Dialog>
}

function InviteLink({result}:{result:Result}) {
  return <label className="field"><span>{t('until')} {new Date(result.expiresAt).toLocaleString()}</span>
    <input readOnly onFocus={e=>e.target.select()} value={result.link}/></label>
}

function CollaborationSettings({owner,data,onClose}:{owner:IterationCollaborationState;data:CollaborationStatus;onClose:()=>void}) {
  const {result,error,busy,act}=owner
  const [confirm,setConfirm]=useState('')
  const [linkFor,setLinkFor]=useState('')
  const [dirty,setDirty]=useState(false)
  const formId=useId()
  const scope=data.iterations[0]
  const invite=(guestId='')=>{setLinkFor(guestId);void act('invite',guestId?{guestId}:{})}
  return <Dialog title={t('settings')} note={scope?.name} onClose={onClose}>
    <div className="dialog-body collaboration collab-settings">
      <CollaborationNotices data={data}/>
      {scope && <>
        {!data.url && <p className="collab-notice"><a href={collaborationHash()}>{t('stopped')}</a></p>}
        <form id={formId} className="collab-public" onInput={e=>{
          const f=new FormData(e.currentTarget)
          setDirty(f.get('title')!==scope.title||f.get('description')!==scope.description)
        }} onSubmit={async e=>{
          e.preventDefault()
          if(await act('open',Object.fromEntries(new FormData(e.currentTarget))))setDirty(false)
        }}>
          <label className="field"><span>{t('publicTitle')}</span><input name="title" maxLength={150} required defaultValue={scope.title}/></label>
          <label className="field"><span>{t('publicDescription')}</span><textarea className="collab-public-description" name="description" rows={2} maxLength={4000} defaultValue={scope.description}/></label>
          {scope.open && <div className="collab-public-actions"><button className="button compact" disabled={busy||!dirty}>{t('update')}</button></div>}
        </form>
        <section className="collab-section collab-settings-guests">
          <div className="collab-section-head"><h3>{t('guests')}<span className="chip">{data.guests.length}</span></h3>
            <a className="collab-more" href={collaborationHash('guests')} title={t('manageGuests')}>{t('manageAcross')}<ChevronRight size={14} aria-hidden="true"/></a></div>
          {data.guests.length ? <ul className="collab-list">{data.guests.map(g=><li className="collab-guest" key={g.id}>
            <div className="collab-row">
              <span className="collab-row-main">
                <span className="collab-guest-name"><strong>{g.name}</strong><code className="collab-id">{g.id.slice(0,8)}</code>
                  {g.disabled && <span className="chip danger">{t('disabledGuests')}</span>}</span>
                <small className="caption">{lastSeen(g.lastSeenAt)} · {g.lastIp}</small>
              </span>
              <span className="action-row">
                <button type="button" className="button compact" title={t('recoverHint')} disabled={busy||g.disabled||!data.url||!scope.open} onClick={()=>invite(g.id)}>{t('recover')}</button>
                <button type="button" className="button compact danger" title={t('revoke')} disabled={busy} onClick={()=>setConfirm(g.id)}>{t('revokeShort')}</button>
              </span>
            </div>
            {result?.link && linkFor===g.id && <InviteLink result={result}/>}
            {confirm===g.id && <ConfirmPanel text={t('revokeConfirm')} label={t('confirmRevoke')} busy={busy}
              onConfirm={async()=>{await act('revoke',{guestId:g.id});setConfirm('')}} onCancel={()=>setConfirm('')}/>}
          </li>)}</ul> : <p className="collab-notice">{t('iterationGuestsEmpty')}</p>}
        </section>
        {result?.link && !linkFor && <InviteLink result={result}/>}
      </>}
      <ErrorLine text={error}/>
    </div>
    {scope && <div className="dialog-footer collab-settings-footer">
      {scope.open && <button type="button" className="button compact plain danger" disabled={busy} onClick={()=>act('close')}>{t('close')}</button>}
      {scope.open ? <button type="button" className="button compact primary" disabled={busy||!data.url} onClick={()=>invite()}>{t('invite')}</button>
        : <button type="submit" form={formId} className="button compact primary" disabled={busy||!data.url} title={!data.url?t('stopped'):undefined}>{t('open')}</button>}
    </div>}
  </Dialog>
}

const statusTone:Record<string,string>={needs_followup:'warn',completed:'ok',processing:'info',awaiting_verification:'violet',pending:'warn',needs_info:'info',rejected:'danger',collected:'violet',approved:'ok'}

function RequestBody({r,catalog,busy,act,projectId,iterationId}:{projectId:string;iterationId:string;r:Request;catalog:Catalog;busy:boolean;act:(action:string,body:object)=>Promise<Result|undefined|void>}) {
  return <div className="collab-request-body">
    {r.versions.map(item=><article className="collab-version" key={item.version}>
      <div className="collab-version-head"><strong>v{item.version} · {item.title}</strong>{item.cleaned && <small className="caption">{tr('guest.cleaned')}</small>}</div>
      <pre className="collab-text">{[item.description,item.expectedResult,...item.links].filter(Boolean).join('\n')}</pre>
      {!!item.attachmentIds.length && <div className="collab-shots">{item.attachmentIds.map(id=><a key={id} href={'/api/collaboration/image?id='+id} target="_blank" rel="noreferrer">
        <img src={'/api/collaboration/image?id='+id} alt={tr('guest.images')}/><span className="collab-shot-open" aria-hidden="true"><ArrowUpRight size={14}/></span></a>)}</div>}
    </article>)}
    {r.status!=='pending' ? <div className="collab-card">
      <dl className="collab-facts">
        <dt>{t('external')}</dt><dd>{r.externalNote||'—'}</dd>
        <dt>{t('internal')}</dt><dd>{r.internalNote||'—'}</dd>
      </dl>
      {!!r.elementNames.length && <p className="caption">{tr('collaboration.linkedElements')} · {r.elementNames.join(' · ')}</p>}
      {r.status==='approved' && <ProgressPanel request={r} busy={busy} act={act}/>}
    </div> : <ReviewForm r={r} projectId={projectId} iterationId={iterationId} catalog={catalog} busy={busy} act={act}/>}
  </div>
}

export function useCollaborationPending() {
  const [items,setItems]=useState<CollaborationPendingList>([])
  useEffect(()=>pollVisible(async signal=>{
    try {
      const current=await request<typeof items>('/collaboration/pending','GET',undefined,signal)
      if(!signal.aborted)setItems(current)
    }catch{ /* retain the last known count on transient disconnects */ }
  },0,15000,['attention','catalog']),[])
  return items
}
