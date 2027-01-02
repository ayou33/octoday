import { Select } from '../components/Select.tsx'
import { managementFetch } from '../management-session.ts'
import { useContext, useEffect, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { Run } from '../../shared/contracts.ts'
import { phaseKey, isFinished, nextProgress, type ProgressState, type ProgressAction } from '../../shared/collaboration-progress.ts'
import { tr } from '../i18n/index.ts'
import { dateTime, ErrorLine, message } from '../components/ui.tsx'
import { request as api } from '../api.ts'
import { TaskLauncher } from '../tasks/TaskLauncher.ts'
import { readImageContent } from '../tasks/task-goal.ts'
import type { CollaborationStatus } from '../Collaboration.tsx'

type Item=CollaborationStatus['requests'][number]
type OwnerAction=Exclude<ProgressAction,'feedback'|'complete'>
const titles={start:'beginWork',update:'progressNote',deliver:'sendDelivery',close:'closeRequest'} as const
const imageUrl=(id:string)=>'/api/collaboration/image?id='+encodeURIComponent(id)

export function ProgressPanel({request:r,busy,act}:{request:Item;busy:boolean;act:(action:string,body:object)=>Promise<unknown>}){
  const launcher=useContext(TaskLauncher)
  const [mode,setMode]=useState<OwnerAction>()
  const [note,setNote]=useState('')
  const [task,setTask]=useState('')
  const [error,setError]=useState('')
  const source={id:r.id,revision:r.revision}
  const [origin,setOrigin]=useState<Run>()
  const [choice,setAttempt]=useState('')
  const [stage,attempt]=choice.split(':').map(Number)
  const output=origin?.attempts[stage]?.find(a=>a.number===attempt)?.output
  const [offset,setOffset]=useState(0)
  const [options,setOptions]=useState(r.candidates)
  const [more,setMore]=useState(r.candidates.length===50)
  useEffect(()=>{
    const controller=new AbortController()
    const timer=setTimeout(async()=>{
      try{
        const query=new URLSearchParams({requestId:r.id,task,offset:String(offset)})
        const page=await api<Item['candidates']>('/collaboration/candidates?'+query,'GET',undefined,controller.signal)
        if(controller.signal.aborted)return
        setOptions(prev=>offset?[...new Map([...prev,...page].map(t=>[t.id,t])).values()]:page)
        setMore(page.length===50)
      }catch(e){if(!controller.signal.aborted)setError(message(e))}
    },250)
    return ()=>{clearTimeout(timer);controller.abort()}
  },[task,offset,r])
  const resumable=(item:Item['tasks'][number])=>!item.archived&&['succeeded','interrupted','stopped'].includes(item.status)
  const [working,setWorking]=useState(false)
  const [include,setInclude]=useState(false)
  const selection=useRef<HTMLTextAreaElement>(null)
  const operation=useRef('')
  const done=isFinished(r.phase)
  const feedback=r.events.findLast(event=>event.action==='feedback')
  const runPath=(id:string)=>'/runs/'+encodeURIComponent(id)
  async function perform(work:()=>Promise<void>){
    if(working||busy)return
    setWorking(true);setError('')
    try{await work()}catch(e){setError(message(e))}finally{setWorking(false)}
  }
  function resume(id:string){
    void perform(async()=>{
      const run=await api<Run>(runPath(id))
      if((run.collaboration && run.collaboration.requestId!==r.id) || !feedback || run.archivedAt || !['succeeded','interrupted','stopped'].includes(run.status))throw Error(tr('guest.stale'))
      const text=tr('collaboration.externalFeedback')+'\n'+feedback.note
      const images=await Promise.all((include?feedback.attachmentIds:[]).map(async key=>{
        const src=imageUrl(key)
        const res=await managementFetch(src)
        if(!res.ok)throw Error(tr('guest.stale'))
        const blob=await res.blob()
        return {id:crypto.randomUUID(),src,offset:text.length,file:new File([blob],key,{type:blob.type})}
      }))
      launcher?.resume(run,{text,images},source)
    })
  }
  return <section className="stack collab-progress">
    <h3>{tr('collaboration.taskLinks')}</h3>
    {r.tasks.map(item=>item.missing?<p key={item.id} className="collab-notice">{tr('collaboration.taskDeleted')}</p>:
      <div className="action-row" key={item.id}>
        <span className="caption">{item.parentId?'↳ ':''}{item.title}</span>
        <a className="button compact" href={'#'+runPath(item.id)}>{tr('collaboration.details')}</a>
        {r.phase==='needs_followup' && feedback && resumable(item) &&
          <button type="button" className="button compact" disabled={working||busy} onClick={()=>resume(item.id)}>{tr('collaboration.resumeFeedback')}</button>}
        {mode==='deliver' && !item.archived && item.status!=='saved' && <button type="button" className="button compact" disabled={working} onClick={()=>perform(async()=>{
          const run=await api<Run>(runPath(item.id))
          operation.current=crypto.randomUUID()
          setOrigin(run);setAttempt(run.attempts.flatMap((list,stage)=>list.map(a=>stage+':'+a.number)).at(-1)??'')
        })}>{tr('collaboration.useOutput')}</button>}
      </div>)}
    {r.phase==='needs_followup' && r.tasks.some(resumable) && !!feedback?.attachmentIds.length && <label className="checkbox"><input type="checkbox" checked={include} onChange={e=>setInclude(e.target.checked)}/><span>{tr('collaboration.feedbackImages')}</span></label>}
    {!done && <div className="action-row">
      <input list="linkable-tasks" placeholder={tr('collaboration.chooseTask')} aria-label={tr('collaboration.linkById')} value={task} onChange={e=>{setTask(e.target.value);setOffset(0);setMore(false)}}/>
      <datalist id="linkable-tasks">{options.map(t=><option value={t.id} key={t.id}>{t.title}</option>)}</datalist>
      {more&&<button type="button" className="button compact" onClick={()=>{setMore(false);setOffset(offset+50)}}>{tr('collaboration.moreTasks')}</button>}
      <button type="button" className="button compact" disabled={!task.trim()||busy} onClick={async()=>{if(await act('linkTask',{requestId:r.id,taskId:task.trim()})){setTask('');setOffset(0)}}}>{tr('collaboration.linkExisting')}</button>
      <button type="button" className="button compact" disabled={busy||!launcher} onClick={()=>launcher?.create(source)}>{tr('collaboration.newLinked')}</button>
    </div>}
    {!!r.events.length && <h3>{tr('guest.timeline')}</h3>}
    {r.events.map(event=><article key={event.revision} className="collab-version">
      <strong>{event.action==='deliver'?tr('guest.round',{count:event.round}):event.action==='update'?tr('guest.updatedProgress'):tr(`guest.${phaseKey(event.state)}`)}</strong>
      <small className="caption"> · {dateTime(new Date(event.at).toISOString())}</small>
      {event.source&&<p className="caption">{event.source.title} · {tr('collaboration.attemptLabel',{stage:event.source.stage+1,attempt:event.source.attempt})}</p>}
      <pre className="collab-text">{[event.note,event.instructions,...event.links].filter(Boolean).join('\n')}</pre>
      <div className="collab-shots">{event.attachmentIds.map(id=><a key={id} href={imageUrl(id)} target="_blank" rel="noreferrer"><img src={imageUrl(id)} alt={tr('guest.images')}/><span className="collab-shot-open" aria-hidden="true"><ArrowUpRight size={14}/></span></a>)}</div>
    </article>)}
    {!done && !mode && <div className="action-row">{(Object.keys(titles) as OwnerAction[]).map(action=>
      nextProgress(r.phase as ProgressState,action) && <button type="button" key={action} disabled={busy}
        className={'button compact '+(action==='deliver'?'primary':action==='close'?'plain danger':'')}
        onClick={()=>{operation.current=crypto.randomUUID();setMode(action)}}>{tr(`collaboration.${titles[action]}`)}</button>)}</div>}
    {mode && <form className="stack" onChange={()=>{operation.current=crypto.randomUUID()}} onSubmit={e=>{
      e.preventDefault()
      const form=new FormData(e.currentTarget)
      void perform(async()=>{
        const files=form.getAll('files').filter((f):f is File=>typeof f!=='string' && !!f.size)
        if(files.length>3)throw Error(tr('guest.images'))
        await act('progress',{requestId:r.id,revision:r.revision,source:origin&&choice?{id:origin.id,stage,attempt}:undefined,action:mode,operation:operation.current,note,
          instructions:String(form.get('instructions')??''),links:String(form.get('links')??'').split(/\r?\n/).filter(Boolean),
          attachments:await Promise.all(files.map(readImageContent))})
      })
    }}>
      <strong>{tr(`collaboration.${titles[mode]}`)}</strong>
      <p className="collab-notice">{tr('collaboration.publicHint')}</p>
      {mode==='deliver'&&<label className="field">{tr('collaboration.deliveryOrigin')}
        <Select value={choice} onChange={e=>setAttempt(e.target.value)}>
          <option value="">{tr('collaboration.manualDelivery')}</option>
          {origin?.attempts.flatMap((list,stage)=>list.map(a=><option key={stage+':'+a.number} value={stage+':'+a.number}>{origin.title} · {tr('collaboration.attemptLabel',{stage:stage+1,attempt:a.number})}</option>))}
        </Select></label>}
      {output!==undefined && (output?<><textarea className="collab-text" readOnly rows={5} aria-label={tr('collaboration.useOutput')} ref={selection} value={output}/>
        <button className="button compact" type="button" onClick={()=>{const el=selection.current!;setNote([note,el.value.slice(el.selectionStart,el.selectionEnd)].filter(Boolean).join('\n'))}}>{tr('collaboration.useSelection')}</button></>:<p>{tr('collaboration.emptyReply')}</p>)}
      <label className="field">{tr(mode==='deliver'?'collaboration.deliveryNote':mode==='close'?'collaboration.closingReason':'collaboration.publicNote')}
        <textarea rows={3} maxLength={10000} required={mode!=='start'} value={note} onChange={e=>setNote(e.target.value)}/></label>
      {mode==='deliver' && <>
        <label className="field">{tr('guest.verifyInstructions')}<textarea name="instructions" maxLength={4000}/></label>
        <label className="field">{tr('guest.links')}<textarea name="links"/></label>
        <label className="field">{tr('guest.images')}<input type="file" multiple name="files" accept="image/png,image/jpeg,image/webp"/></label>
      </>}
      <div className="action-row">
        <button className="button compact" type="button" disabled={working||busy} onClick={()=>{setMode(undefined);setNote('');setOrigin(undefined);setAttempt("")}}>{tr('common.cancel')}</button>
        <button className="button compact primary" disabled={working||busy||mode!=='start'&&!note.trim()}>{tr('collaboration.sendPublic')}</button>
      </div>
    </form>}
    <ErrorLine text={error}/>
  </section>
}
