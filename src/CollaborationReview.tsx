import { Select } from './components/Select.tsx'
import { useRef, useState } from 'react'
import { resourceHash } from './routes.ts'
import type { Catalog } from '../shared/contracts.ts'
import { taskElements } from '../shared/context.ts'
import { effectiveFacts, resourceIssues } from '../shared/facts.ts'
import { resourceIssueText } from './i18n/labels.ts'
import type { CollaborationStatusData, PreparedReviewPlan } from '../shared/collaboration.ts'
import { applySourceEdit, remapText, normalizeGoalSources } from '../shared/collaboration-sources.ts'
import type { GoalSourceRange } from '../shared/collaboration-sources.ts'
import { RichTextInput } from './rich-text/RichTextInput.tsx'
import type { RichTextValue } from './rich-text/RichTextContent.tsx'
import { request } from './api.ts'
import { Sparkles } from 'lucide-react'
import { DisclosureSummary, ErrorLine, ExecutorOptions, message } from './components/ui.tsx'
import { tr } from './i18n/index.ts'
import type labels from './i18n/zh-CN/collaboration.ts'

const t=(key:Exclude<keyof typeof labels,'guestFacts'|'attemptLabel'|'stateChip'>, params?: Record<string,string|number>)=> (tr as unknown as (key:string, params?:Record<string,string|number>)=>string)(`collaboration.${key}`, params)
const sourceTone:Record<string,string>={external:'info',owner:'ok',unknown:'warn'}
type Row=CollaborationStatusData['requests'][number]
type Result={token?:string;preview?:PreparedReviewPlan['preview']}
type ElementDraft={excludeTask?:boolean;kind:'text'|'url';name:string;category:string;value:string;apiShare:string}
type Draft={
  goal:RichTextValue;ranges:GoalSourceRange[];commands:string[];args:Record<string,string>
  elements:ElementDraft[];engine:string;templateId:string;task:boolean;collect:boolean;readonly:boolean;append:boolean
  external:string;internal:string
}
function readDraft(key:string,initial:Draft,attachments:string[]) {
  try {
    const raw=sessionStorage.getItem(key)
    if(!raw)return
    const d=JSON.parse(raw) as Draft
    const text=d.goal.text
    if(typeof text!=='string' || !Array.isArray(d.commands)||!Array.isArray(d.elements))return
    const mapped=normalizeGoalSources(text.length,d.ranges)
    const images=d.goal.images.filter(i=>attachments.includes(i.id)).map(i=>({...i,src:'/api/collaboration/image?id='+i.id}))
    return {...initial,...d,goal:{text,images},ranges:mapped.ok?mapped.ranges:[{start:0,end:text.length,kind:'unknown' as const}]}
  } catch {return}
}
export function ReviewForm({r,catalog,projectId,iterationId,busy,act}:{r:Row;catalog:Catalog;projectId:string;iterationId?:string;busy:boolean;act:(action:string,body:object)=>Promise<Result|undefined|void>}) {
  const v=r.versions.at(-1)!
  const text=[v.description,v.expectedResult,...v.links].filter(Boolean).join('\n')
  const scopedResources = taskElements(catalog.resources, projectId, iterationId)
  const effectiveScope = effectiveFacts(scopedResources)
  const scopeIssues = resourceIssues(scopedResources).filter(issue => issue.code !== 'missing_classification').slice(0, 5)
  const projectInherited = effectiveScope.filter(item => !item.iterationId).length
  const iterationCount = effectiveScope.filter(item => !!item.iterationId).length
  const existingResources = catalog.resources.filter(item => item.projectId === projectId && (!item.iterationId || item.iterationId === iterationId))
  const existingLink = (item: { id: string; iterationId?: string }) => resourceHash(projectId, item.iterationId, item.id)
  const key='octoday.collaboration.'+r.id+'.'+v.version
  const blank=(url?:string):ElementDraft=>({name:url?new URL(url).hostname:v.title,category:t('material'),
    kind:url?'url':'text',value:url??text,apiShare:'excluded'})
  const initial:Draft={goal:{text,images:[]},ranges:[{start:0,end:text.length,kind:'external'}],
    elements:[blank()],commands:[],args:{},engine:'',templateId:'',task:false,collect:false,readonly:false,append:false,
    external:r.externalNote,internal:r.internalNote}
  const [d,set]=useState(initial)
  const [saved,setSaved]=useState(()=>readDraft(key,initial,v.attachmentIds))
  const [preview,setPreview]=useState<Result>()
  const [error,setError]=useState('')
  const [accepted,accept]=useState(false)
  const [confirmed,confirm]=useState(false)
  const [optimizing,optimize]=useState(false)
  const [suggestion,suggest]=useState('')
  const revision=useRef(0)
  const history=useRef(new Map<string,GoalSourceRange[]>())
  const paste=useRef(false)
  const edits=useRef<{start:number;end:number;insertLength:number}[]>([])
  const skills=(catalog.skills??[]).filter(i=>i.enabled&&(!i.projectId||i.projectId===projectId))
  const instructions=catalog.instructions.filter(i=>i.enabled&&(!i.projectId||i.projectId===projectId))
  function update(change:Partial<Draft>) {
    const next={...d,...change}
    revision.current++
    if(change.commands||change.args||change.goal||change.engine||change.templateId)confirm(false)
    set(next);setPreview(undefined);setError('');setSaved(undefined)
    try{sessionStorage.setItem(key,JSON.stringify(next))}catch(e){setError(message(e))}
  }
  function changeGoal(goal:RichTextValue,unknown=false){
    if(goal.images.some(i=>!v.attachmentIds.includes(i.id))){setError(tr('collaboration.onlyScreenshots'));return}
    const previous=history.current
    if(previous.size>=50)previous.delete(previous.keys().next().value!)
    previous.set(d.goal.text,d.ranges)
    let ranges=d.ranges
    let length=d.goal.text.length
    const source=unknown||paste.current?'unknown':'owner'
    if(edits.current.length){
      for(const edit of edits.current){
        const mapped=applySourceEdit(length,ranges,{...edit,source})
        ranges=mapped.ranges
        length+=edit.insertLength-edit.end+edit.start
      }
    }else ranges=remapText(d.goal.text,goal.text,d.ranges,source)
    if(!unknown && !paste.current && previous.has(goal.text))ranges=previous.get(goal.text)!
    edits.current=[]
    paste.current=false
    accept(false);suggest('')
    update({goal,ranges,commands:[],args:{}})
  }
  function replace(index:number,change:Partial<ElementDraft>){
    update({elements:d.elements.map((e,i)=>index===i?{...e,...change}:e)})
  }
  function removeElement(index:number){
    const elements=d.elements.filter((_,i)=>i!==index)
    update({elements,...(elements.length===0?{append:false}:{})})
  }
  async function optimizeGoal(){
    const start=revision.current
    optimize(true)
    try {
      const result=await request<{goal:string}>('/prompt-optimizer','POST',{projectId,goal:d.goal.text,executorId:catalog.promptOptimizer?.executorId})
      if(start===revision.current)suggest(result.goal)
    }catch(e){setError(message(e))}finally{optimize(false)}
  }
  const checked=(field:'task'|'collect'|'readonly'|'append',label:string)=>
    <label className="checkbox"><input type="checkbox" checked={d[field]} onChange={e=>update({[field]:e.target.checked})}/><span>{label}</span></label>
  const collecting=d.collect&&d.elements.length>0
  const unknown=d.ranges.some(i=>i.kind==='unknown')
  const screenshot=(id:string)=>t('attachments')+' '+(v.attachmentIds.indexOf(id)+1)
  return <form className="collab-review" onSubmit={async e=>{
    e.preventDefault()
    const action=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')||'preview'
    const start=revision.current
    const notes={requestId:r.id,version:v.version,externalNote:d.external,internalNote:d.internal}
    const result=await act(action,action==='preview'?{
      ...notes,task:d.task?{goal:d.goal.text,engineId:d.engine,templateId:!d.readonly&&d.templateId||undefined,
        excludeNew:collecting?d.elements.flatMap((e,i)=>e.excludeTask?[i]:[]):[],ranges:d.ranges,reviewedUnknown:accepted,readOnly:d.readonly,args:d.args,
        instructions:d.commands.filter(id=>instructions.some(i=>i.id===id)),skills:d.commands.filter(id=>skills.some(i=>i.id===id)),
        offsets:d.goal.images.map(i=>i.offset),includeAttachmentIds:d.goal.images.map(i=>i.id),append:collecting&&d.append&&!d.readonly}:undefined,
      elements:collecting?d.elements:[],
    }:{...notes,token:preview?.token})
    if(!result)setPreview(undefined)
    if(result && action==='preview' && start===revision.current)setPreview(result)
    if(result && action!=='preview')sessionStorage.removeItem(key)
  }}>
    <p className="collab-notice is-warn">{t('warning')}</p>
    {saved && <div className="action-row"><button type="button" className="button compact" onClick={()=>update(saved)}>{t('restore')}</button>
      <button type="button" className="button compact plain" onClick={()=>{sessionStorage.removeItem(key);setSaved(undefined)}}>{t('discard')}</button></div>}
    <div className="form-columns">
      <label className="field"><span>{t('external')}</span><textarea rows={3} value={d.external} onChange={e=>update({external:e.target.value})}/></label>
      <label className="field"><span>{t('internal')}</span><textarea rows={3} value={d.internal} onChange={e=>update({internal:e.target.value})}/></label>
    </div>
    <section className={d.task?'collab-option is-on':'collab-option'}>
      {checked('task',t('task'))}
      {d.task && <div className="collab-option-body">
        <div className="form-columns">
          <label className="field"><span>{t('engine')}</span><Select name="engine" required value={d.engine} onChange={e=>update({engine:e.target.value})}><option value=""/><ExecutorOptions catalog={catalog}/></Select></label>
          {!d.readonly && <label className="field"><span>{t('template')}</span><Select value={d.templateId} onChange={e=>update({templateId:e.target.value})}>
            <option value="">{t('direct')}</option>{catalog.templates.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</Select></label>}
        </div>
        {checked('readonly',t('readOnly'))}
        <div onPasteCapture={()=>{paste.current=true}} onDropCapture={()=>{paste.current=true}}>
          <RichTextInput trackEdits={changes=>{edits.current=changes}} label={t('goal')} placeholder={t('goal')} maxLength={20000} value={d.goal} onChange={v=>changeGoal(v)}
            action={catalog.promptOptimizer?.enabled && <button type="button" className="button compact" disabled={optimizing} onClick={optimizeGoal}><Sparkles size={15}/>{tr('tasks.optimizeGoal')}</button>}/>
        </div>
        <div className="collab-knowledge-summary">
          <p className="caption">{t('knowledgeSummary', { project: projectInherited, iteration: iterationCount, issues: scopeIssues.length })}</p>
          {!!scopeIssues.length && <details className="optional-fields"><DisclosureSummary>{t('knowledgeIssues')} · {scopeIssues.length}</DisclosureSummary>
            <ul className="collab-knowledge-issues">{scopeIssues.map(issue => <li key={issue.item.id + issue.code}>
              <span>{issue.item.name}</span> · <span>{resourceIssueText(issue)}</span> · <a href={existingLink(issue.item)}>{t('viewExisting')}</a>
            </li>)}</ul>
          </details>}
        </div>
        <small className="caption">{t('sourceNote')}</small>
        {suggestion && <div className="collab-suggestion"><pre className="collab-text">{suggestion}</pre>
          <div className="action-row"><button type="button" className="button compact" onClick={()=>changeGoal({text:suggestion,images:d.goal.images.map(i=>({...i,offset:suggestion.length}))},true)}>{tr('tasks.applyChanges')}</button></div></div>}
        <details className="optional-fields"><DisclosureSummary>{t('original')}</DisclosureSummary>
          <div className="optional-body">{d.ranges.map(i=><p className="collab-source" key={i.start}>
            <span className={'chip '+(sourceTone[i.kind]??'')}>{t(i.kind==='external'?'original':i.kind)}</span><span>{d.goal.text.slice(i.start,i.end)}</span></p>)}</div></details>
        {unknown && <label className="checkbox collab-ack"><input type="checkbox" required checked={accepted} onChange={e=>{accept(e.target.checked);setPreview(undefined)}}/><span>{t('ack')}</span></label>}
        {!!v.attachmentIds.length && <fieldset className="collab-fieldset"><legend>{t('images')}</legend>
          <div className="collab-shot-picks">{v.attachmentIds.map(id=><label className="collab-shot-pick" key={id}>
            <img src={'/api/collaboration/image?id='+id} alt=""/>
            <input type="checkbox" checked={d.goal.images.some(i=>i.id===id)} onChange={e=>changeGoal({...d.goal,
              images:e.target.checked?[...d.goal.images,{id,offset:d.goal.text.length,src:'/api/collaboration/image?id='+id}]:d.goal.images.filter(i=>i.id!==id)})}/><span>{screenshot(id)}</span></label>)}</div>
          {!!d.goal.images.length && <div className="collab-offsets">{d.goal.images.map(img=><label className="field" key={img.id}><span>{screenshot(img.id)} · {t('imagePosition')}</span>
            <input type="number" min="0" max={d.goal.text.length} value={img.offset}
              onChange={e=>changeGoal({...d.goal,images:d.goal.images.map(i=>i.id===img.id?{...i,offset:Math.min(Math.max(0,Number(e.target.value)),d.goal.text.length)}:i).sort((a,b)=>a.offset-b.offset)})}/></label>)}</div>}
        </fieldset>}
        {[instructions,skills].map((choices,index)=>!!choices.length && <details className="optional-fields" key={index}>
          <DisclosureSummary>{t(index?'skills':'instruction')} · {choices.filter(c=>d.commands.includes(c.id)).length}</DisclosureSummary>
          <div className="optional-body">{choices.map(i=><div className="collab-command" key={i.id}>
            <label className="checkbox"><input type="checkbox" checked={d.commands.includes(i.id)} onChange={e=>update({commands:e.target.checked?[...d.commands,i.id]:d.commands.filter(k=>k!==i.id)})}/>
              <span><strong>/{i.name}</strong>{i.description && <> · {i.description}</>}</span></label>
            {d.commands.includes(i.id)&&<label className="field"><span>{t('args')}</span><input value={d.args[i.id]??''} onChange={e=>update({args:{...d.args,[i.id]:e.target.value}})}/></label>}</div>)}</div>
        </details>)}
        {!!d.commands.length && <label className="checkbox collab-ack"><input type="checkbox" required checked={confirmed} onChange={e=>{confirm(e.target.checked);setPreview(undefined)}}/><span>{t('commandCheck')}</span></label>}
      </div>}
    </section>
    <section className={d.collect?'collab-option is-on':'collab-option'}>
      {checked('collect',t('element'))}
      {d.collect && <div className="collab-option-body">
        {d.elements.map((el,index)=>{ const sameContent = el.value.trim() ? existingResources.find(item => item.value.trim() === el.value.trim()) : undefined
          const sameName = !sameContent && el.name.trim() ? existingResources.find(item => item.name.trim() === el.name.trim() && item.value.trim() !== el.value.trim()) : undefined
          return <fieldset className="collab-fieldset" key={index}>
          <div className="collab-element-head"><span className="chip">#{index+1}</span>
            <button type="button" className="button compact plain" onClick={()=>removeElement(index)}>{t('remove')}</button></div>
          <div className="form-columns">
            <label className="field"><span>{t('kind')}</span><Select value={el.kind} onChange={e=>replace(index,{kind:e.target.value as ElementDraft['kind']})}>
              <option value="text">{t('text')}</option><option value="url">{t('url')}</option></Select></label>
            <label className="field"><span>{t('apiShare')}</span><Select value={el.apiShare} onChange={e=>replace(index,{apiShare:e.target.value})}><option value="excluded">{t('excluded')}</option>
              <option value="on-demand">{t('onDemand')}</option><option value="auto">{t('auto')}</option></Select></label>
            <label className="field"><span>{t('name')}</span><input required value={el.name} onChange={e=>replace(index,{name:e.target.value})}/></label>
            <label className="field"><span>{t('category')}</span><input required value={el.category} onChange={e=>replace(index,{category:e.target.value})}/></label>
          </div>
          <label className="field"><span>{t('value')}</span><textarea rows={3} required value={el.value} onChange={e=>replace(index,{value:e.target.value})}/></label>
          {d.task && <label className="checkbox"><input type="checkbox" checked={!!el.excludeTask} onChange={e=>replace(index,{excludeTask:e.target.checked})}/><span>{t('excludeTask')}</span></label>}
          {sameContent && <p className="caption collab-existing"><span>{t('existingSameContent', { name: sameContent.name })}</span>
            <a href={existingLink(sameContent)}>{t('viewExisting')}</a>
            <button type="button" className="button compact plain" onClick={() => removeElement(index)}>{t('removeDuplicate')}</button></p>}
          {sameName && <p className="caption collab-existing"><span>{t('existingSameName', { name: sameName.name })}</span>
            <a href={existingLink(sameName)}>{t('viewExisting')}</a></p>}
        </fieldset>})}
        {d.elements.length<11 && <div className="action-row"><button type="button" className="button compact" onClick={()=>update({elements:[...d.elements,blank()]})}>{t('add')}</button>
          {v.links.map((url,i)=><button type="button" className="button compact collab-link-add" title={url} key={i} onClick={()=>update({elements:[...d.elements,blank(url)]})}>
            {t('add')} · <span>{url}</span></button>)}</div>}
        {d.task && <small className="caption">{t('scopeNote')}</small>}
        {d.task&&!d.readonly&&d.elements.length>0&&checked('append',t('append'))}
      </div>}
    </section>
    {preview?.preview && <section className="collab-preview"><h4>{t('scope')}</h4>
      {!!preview.preview.resources.length && <div className="action-row">{preview.preview.resources.map((x,i)=><span className="chip" key={i}>{x.name}</span>)}</div>}
      {preview.preview.delivery?.map((stage,i)=><div className="collab-stage" key={i}><strong>{stage.name}</strong>
        <ul>{stage.items.map((item,j)=><li key={j}><span>{item.name}</span>
          <span className={item.selected?'chip ok':'chip'}>{t(item.selected?'selected':'skipped')}</span>
          {item.appended && <span className="chip info">{t('append')}</span>}
          <span className="chip">{t(item.mode==='on-demand'?'onDemand':item.mode)}</span></li>)}</ul>
        {stage.text && <details className="optional-fields"><DisclosureSummary>{t('preview')} · {stage.name}</DisclosureSummary><pre>{stage.text}</pre></details>}</div>)}
    </section>}
    <ErrorLine text={error}/>
    <div className="action-row collab-review-actions">
      <button className="button primary" disabled={busy||optimizing||(!d.task&&!collecting)} value={preview?'commit':'preview'}>{t(preview?'commit':'preview')}</button>
      <button className="button" disabled={busy} formNoValidate value="needs_info">{t('needsInfo')}</button>
      <button className="button danger" disabled={busy} formNoValidate value="rejected">{t('reject')}</button>
    </div>
  </form>
}
