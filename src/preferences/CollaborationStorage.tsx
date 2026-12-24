import { useEffect, useId, useState } from 'react'
import type { CollaborationOwner } from '../../server/collaboration/owner.ts'
import { request } from '../api.ts'
import { tr } from '../i18n/index.ts'
import { ErrorLine, exactBytes, formatBytes, message } from '../components/ui.tsx'

export type CollaborationUsage = ReturnType<CollaborationOwner['storage']>
export const Bytes = ({value}:{value:number}) => <span title={exactBytes(value)}>{formatBytes(value)}</span>

export function CollaborationStorage(){
  const [data,setData]=useState<CollaborationUsage>()
  const [confirm,setConfirm]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [dirty,setDirty]=useState(false)
  const formId=useId()
  async function update(action='storage',body?:object) {
    setBusy(true)
    setError('')
    setConfirm(false)
    try {
      if(body)await request('/collaboration/'+action,'POST',body)
      setData(await request<CollaborationUsage>('/collaboration/storage'))
      if(action==='limits')setDirty(false)
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  useEffect(()=>{void update()},[])
  const ratio=data?.globalLimit ? data.used/data.globalLimit : 0
  return <section className="panel collaboration">
    <div className="panel-header"><h2>{tr('collaboration.quota')}</h2>
      <div className="action-row">
        <button type="button" className="button compact" disabled={busy} onClick={()=>update()}>{tr('guest.refresh')}</button>
        <button type="submit" form={formId} className="button compact" disabled={!data||busy||!dirty}>{tr('collaboration.limits')}</button>
      </div></div>
    <div className="preference-fields">
      {data && <>
        <dl className="collab-metrics">
          <div><dt>{tr('collaboration.usage')}</dt><dd><Bytes value={data.used}/> <small>/ <Bytes value={data.globalLimit}/></small></dd>
            <progress className="meter collab-meter" data-level={ratio>=.9?'danger':ratio>=.75?'warn':undefined} max={data.globalLimit} value={Math.min(data.used,data.globalLimit)}/></div>
          <div><dt>{tr('collaboration.collected')}</dt><dd><Bytes value={data.collected}/></dd></div>
          <div><dt>{tr('collaboration.disk')}</dt><dd><Bytes value={data.database}/></dd></div>
        </dl>
        <form id={formId} className="collab-limits" key={[data.guestLimit,data.globalLimit,data.days].join('-')} onInput={e=>{
          const f=new FormData(e.currentTarget)
          setDirty(Number(f.get('global'))*1048576!==data.globalLimit||Number(f.get('guest'))*1048576!==data.guestLimit||Number(f.get('days'))!==data.days)
        }} onSubmit={e=>{
          e.preventDefault()
          const f=new FormData(e.currentTarget)
          void update('limits',{global:Number(f.get('global')),guest:Number(f.get('guest')),days:Number(f.get('days'))})
        }}>
          <label className="field"><span>{tr('collaboration.global')}</span><input required type="number" name="global" min="1" defaultValue={data.globalLimit/1048576}/></label>
          <label className="field"><span>{tr('collaboration.perGuest')}</span><input required type="number" name="guest" min="1" defaultValue={data.guestLimit/1048576}/></label>
          <label className="field"><span>{tr('collaboration.days')}</span><input required type="number" name="days" min="1" max="3650" defaultValue={data.days}/>
            <small>{tr('collaboration.daysHint')}</small></label>
        </form>
        <div className="collab-section">
          <div className="collab-section-head">
            <h3>{tr('collaboration.reclaim')}<span className="caption u-tabular">· <Bytes value={data.bytes}/></span></h3>
            <div className="action-row">
              {confirm && <button type="button" className="button compact" onClick={()=>setConfirm(false)}>{tr('common.cancel')}</button>}
              <button type="button" className="button compact danger" disabled={!data.bytes||busy} onClick={()=>confirm?update('cleanup',{token:data.token}):setConfirm(true)}>
                {tr(confirm?'collaboration.confirmed':'collaboration.clear')}</button>
            </div>
          </div>
          {confirm && <p className="collab-notice is-warn">{tr('collaboration.clearConfirm')}</p>}
          {!!data.requests.length && <ul className="collab-list">{data.requests.map(r=><li className="collab-row" key={r.id}>
            <span>{r.title}</span><span className="caption">v{r.version} · <code className="collab-id">{r.id.slice(0,8)}</code></span></li>)}</ul>}
        </div>
      </>}
      <ErrorLine text={error}/>
    </div>
  </section>
}
