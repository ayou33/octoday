import { writableRequest } from './request-access.ts'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { relatedRows, taskSource } from './task-links.ts'
import { getMeta,setMeta } from './schema.ts'
import { createHash, randomUUID } from 'node:crypto'
import { isFinished, nextProgress, progressActions, type ProgressEvent, type ProgressState } from '../../shared/collaboration-progress.ts'
import { validateCollaborationLinks } from './collaboration.ts'
import { CollaborationError, type CollaborationService } from './service.ts'
import { migrationLock } from './migration.ts'

const command=z.object({
  source:z.object({id:z.string(),stage:z.number().int().nonnegative(),attempt:z.number().int().positive()}).optional(),
  revision:z.number().int().nonnegative(),operation:z.string().uuid(),action:z.enum(progressActions),
  note:z.string().trim().max(10000).default(''),instructions:z.string().trim().max(4000).default(''),
  links:z.array(z.string()).max(10).default([]),attachments:z.array(z.object({data:z.string()})).max(3).default([])
})
function conflict():never {throw new CollaborationError('configuration_changed',409,'状态已变化，请刷新后重新确认')}
function invalid():never {throw new CollaborationError('invalid_progress',400,'请检查说明、链接和截图')}

function chunks<T>(items:readonly T[],size=200):T[][]{
  const result:T[][]=[]
  for(let index=0;index<items.length;index+=size)result.push(items.slice(index,index+size))
  return result
}

function deliveryMeta(db:DatabaseSync,ids:readonly string[]){
  const result=new Map<string,string>()
  for(const group of chunks(ids)){
    if(!group.length)continue
    const ranges=group.map(()=>'(key >= ? AND key < ?)').join(' OR ')
    const params:string[]=[]
    for(const id of group){const prefix='delivery:'+id+':';params.push(prefix,prefix.slice(0,-1)+';')}
    const rows=db.prepare(`SELECT key,value FROM collab_meta WHERE ${ranges}`).all(...params) as Record<string,unknown>[]
    for(const row of rows)result.set(String(row.key),String(row.value))
  }
  return result
}

export function histories(db:DatabaseSync,ids:readonly string[],internal=false):Map<string,ProgressEvent[]>{
  const result=new Map<string,ProgressEvent[]>()
  for(const id of ids)result.set(id,[])
  if(!ids.length)return result
  const meta=internal?deliveryMeta(db,ids):undefined
  for(const group of chunks(ids)){
    const rows=db.prepare(`SELECT * FROM collab_progress_events WHERE request_id IN (${group.map(()=>'?').join(',')})
      ORDER BY request_id,revision`).all(...group) as Record<string,unknown>[]
    for(const row of rows){
      const id=String(row.request_id)
      const list=result.get(id)??[]
      const event={
        ...(internal?{source:JSON.parse(meta?.get('delivery:'+id+':'+row.revision)??'null') as ProgressEvent['source']}:{}),
        revision:Number(row.revision),round:Number(row.round),at:Number(row.created_at),action:row.action as ProgressEvent['action'],
        state:row.state as ProgressState,note:String(row.note),instructions:String(row.instructions),
        links:JSON.parse(String(row.links_json)),attachmentIds:JSON.parse(String(row.attachment_ids_json))
      }
      list.push(event)
      result.set(id,list)
    }
  }
  return result
}

export function history(db:DatabaseSync,id:string,internal=false):ProgressEvent[]{
  return histories(db,[id],internal).get(id)??[]
}

function active(service:CollaborationService,id:string){
  const row=writableRequest(service.store,id)
  if(row?.status!=='approved')conflict()
  return row
}

export async function advance(service:CollaborationService,id:string,body:unknown,actor:{owner:true}|{token:string}){
  const {db,store}=service
  const parsed=command.safeParse(body)
  if(!parsed.success)invalid()
  const input=parsed.data
  const {action,note,instructions,operation}=input
  const external='token' in actor
  if(external!==(action==='feedback'||action==='complete'))invalid()
  if(!note && !['start','complete'].includes(action))invalid()
  if(action!=='deliver' && (instructions||input.links.length||input.source))invalid()
  if(!['deliver','feedback'].includes(action)&&input.attachments.length)invalid()
  let links:string[]
  try{links=validateCollaborationLinks(input.links)}catch{invalid()}
  const key='progress:'+id+':'+operation
  const digest=createHash('sha256').update(JSON.stringify({...input,links})).digest('hex')
  const check=()=>{
    if(external)service.getOwnRequest(actor.token,id)
    const row=active(service,id)
    const prior=db.prepare('SELECT revision,action,state FROM collab_progress_events WHERE request_id=? AND operation=?').get(id,operation)
    if(prior && (prior.action!==action||getMeta(db,key)!==digest))conflict()
    const state=nextProgress(row.phase as ProgressState,action)
    if(!prior && (row.revision!==input.revision || !state))conflict()
    return {row,prior,state}
  }
  const {row,prior}=check()
  if(prior)return {created:false as const,revision:Number(prior.revision),state:prior.state as ProgressState,iterationId:String(row.iteration_id)}
  const guest=String(row.guest_id)
  const ids:string[]=[]
  try{
    for(const image of input.attachments)ids.push((await service.prepareAttachment(guest,image,service.now(),!external)).id)
    const result=store.transaction(()=>{
      const {row,prior,state}=check()
      if(prior)return {created:false as const,revision:Number(prior.revision),state:prior.state as ProgressState,iterationId:String(row.iteration_id)}
      if(!state)conflict()
      const now=service.now()
      const revision=input.revision+1
      setMeta(db,key,digest)
      if(input.source){
        const {id:task,stage,attempt}=input.source
        const run=store.getRun(task)
        if(!run||run.archivedAt||taskSource(store,task)?.id!==id||!run.attempts[stage]?.some(a=>a.number===attempt))conflict()
        setMeta(db,'delivery:'+id+':'+revision,JSON.stringify({...input.source,title:run.title}))
      }
      for(const key of ids){
        const saved=db.prepare("UPDATE collab_attachments SET state='committed',expires_at=NULL WHERE id=? AND state='temp' AND guest_id=?").run(key,guest)
        if(!saved.changes)conflict()
      }
      db.prepare(`INSERT INTO collab_progress_events
        (request_id,revision,round,state,action,note,instructions,links_json,attachment_ids_json,created_at,operation)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id,revision,Number(row.round)+Number(action==='deliver'),state,action,note,instructions,JSON.stringify(links),JSON.stringify(ids),now,operation)
      db.prepare('UPDATE collab_requests SET updated_at=? WHERE id=?').run(now,id)
      if(isFinished(state))service.startRequestRetention(id,now)
      return {created:true as const,revision,state,iterationId:String(row.iteration_id)}
    })
    if(result.created)store.changes.notify('attention')
    return result
  } finally {for(const key of ids)service.discardAttachment(key,guest)}
}

export function relatedTasks(service:CollaborationService,id:string){
  return relatedRows(service.store,id).map(row=>({id:String(row.task),title:String(row.title??''),status:String(row.status??''),missing:!row.id,archived:!!row.archived,parentId:String(row.parent??'')}))
}

export function relatedTasksMany(service:CollaborationService,ids:readonly string[]):Map<string,ReturnType<typeof relatedTasks>>{
  const result=new Map<string,ReturnType<typeof relatedTasks>>()
  for(const id of ids)result.set(id,[])
  const {db}=service
  for(const group of chunks(ids)){
    if(!group.length)continue
    const rows=db.prepare(`WITH RECURSIVE linked(request_id,task) AS (
      SELECT request_id,target_id FROM collab_links WHERE kind='task' AND request_id IN (${group.map(()=>'?').join(',')})
      UNION
      SELECT linked.request_id,s.id FROM linked JOIN run_summaries s ON json_extract(s.json,'$.continuation.parentId')=linked.task
        JOIN collab_requests r ON r.id=linked.request_id AND r.project_id=s.project_id AND r.iteration_id=s.iteration_id
        WHERE NOT EXISTS(SELECT 1 FROM collab_links l WHERE l.kind='task' AND l.target_id=s.id AND l.request_id<>linked.request_id)
    ) SELECT linked.request_id AS request_id,linked.task AS task,s.id,s.archived,s.status,
      json_extract(s.json,'$.title') AS title,json_extract(s.json,'$.continuation.parentId') AS parent
      FROM linked LEFT JOIN run_summaries s ON s.id=linked.task
      ORDER BY linked.request_id,s.created_at,linked.task`).all(...group) as Record<string,unknown>[]
    for(const row of rows){
      const id=String(row.request_id)
      const list=result.get(id)??[]
      list.push({id:String(row.task),title:String(row.title??''),status:String(row.status??''),missing:!row.id,archived:!!row.archived,parentId:String(row.parent??'')})
      result.set(id,list)
    }
  }
  return result
}

export function linkTask(service:CollaborationService,id:string,taskId:string){
  const {store,db}=service
  store.transaction(()=>{
    const row=active(service,id)
    const run=store.getRun(taskId)
    if(isFinished(String(row.phase))||!run||run.archivedAt||run.project.id!==row.project_id||run.iteration?.id!==row.iteration_id)conflict()
    if(run.collaboration && run.collaboration.requestId!==id)conflict()
    const source=taskSource(store,taskId)
    if(source){if(source.id!==id)conflict();return}
    const prior=db.prepare("SELECT request_id FROM collab_links WHERE kind='task' AND target_id=?").get(taskId)
    if(prior){if(prior.request_id!==id)conflict();return}
    db.prepare("INSERT INTO collab_links VALUES (?,?,'task',?,?)").run(id,row.current_version,taskId,service.now())
  })
  store.changes.notify('attention')
  syncStarted(service)
}

// Reconcile after committed run changes and restart. Existing requests without progress
// stay accepted until explicitly updated or a new task starts after activation.
export function syncStarted(service:CollaborationService){
  const {db}=service
  if(migrationLock(service.store))return
  const rows=db.prepare(`SELECT DISTINCT r.id,r.revision FROM collab_inbox r
    JOIN collab_links l ON l.request_id=r.id AND l.kind='task'
    JOIN run_summaries s ON s.id=l.target_id
    WHERE r.status='approved' AND r.phase='accepted' AND s.status!='saved' AND s.archived=0
    AND NOT EXISTS (SELECT 1 FROM collab_meta WHERE key='legacy.started:'||r.id) AND r.retention_started_at IS NULL
    AND json_extract(s.json,'$.started')=1`).all()
  for(const row of rows){
    void advance(service,String(row.id),{action:'start',operation:randomUUID(),revision:row.revision},{owner:true})
      .catch(error=>{if(!(error instanceof CollaborationError))console.error(error)})
  }
}
