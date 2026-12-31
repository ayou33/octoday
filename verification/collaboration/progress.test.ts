import { dispatchLink } from '../../server/collaboration/task-links.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setupCollaboration,createGuest,solidPng } from './helpers.ts'
import { CollaborationOwner } from '../../server/collaboration/owner.ts'
import { advance, history, histories, linkTask, relatedTasks, relatedTasksMany, syncStarted } from '../../server/collaboration/progress.ts'
import { nextProgress } from '../../shared/collaboration-progress.ts'
import { cleanBatch,usage } from '../../server/collaboration/storage.ts'

async function setup(t:TestContext){
  const env=setupCollaboration()
  const owner=new CollaborationOwner(env.store)
  t.after(async()=>{await owner.dispose();env.cleanup()})
  const service=owner.service
  const guest=createGuest(service,env.iterationId)
  const token=guest.sessionToken
  const {id}=service.submitRequest(token,env.iterationId,{title:'提交',description:'原文',type:'defect'})
  const preview=await owner.action('preview',{requestId:id,version:1,task:{goal:'原文',engineId:env.engineId,
    skills:[],instructions:[],includeAttachmentIds:[],append:false,readOnly:false},elements:[]},env.preferences) as {token:string}
  const {taskId}=await owner.action('commit',{token:preview.token,externalNote:'',internalNote:'不对外'},env.preferences) as {taskId:string}
  return {env,service,id,token,taskId,owner}
}

test('Multi-round delivery, identity isolation, concurrency protection, screenshot retention, and completion cleanup',async t=>{
  const {env,service,id,token,owner,taskId}=await setup(t)
  const admin={owner:true as const}
  const image={data:(await solidPng()).toString('base64')}
  const delivery={action:'deliver',revision:0,operation:randomUUID(),note:'第一次',attachments:[image]}
  await assert.rejects(advance(service,id,delivery,{token}))
  await assert.rejects(advance(service,id,{...delivery,links:['file:///local']},admin))
  await advance(service,id,delivery,admin)
  assert.equal((await advance(service,id,delivery,admin)).created,false)
  await assert.rejects(advance(service,id,{...delivery,note:'被修改'},admin))
  assert.equal(usage(service).guests[0]?.bytes,0)
  const first=history(service.db,id)[0]!
  assert.equal(first.round,1)
  const another=createGuest(service,env.iterationId)
  const key=first.attachmentIds[0]!
  assert.ok(service.getAttachment(token,key).bytes)
  assert.throws(()=>service.getAttachment(another.sessionToken,key))
  const feedback={action:'feedback',revision:1,note:'仍有问题',operation:randomUUID(),attachments:[image]}
  await assert.rejects(advance(service,id,feedback,{token:another.sessionToken}))
  await assert.rejects(advance(service,id,feedback,admin))
  await advance(service,id,feedback,{token})
  assert.equal(owner.pending()[0]?.phase,'needs_followup')
  assert.equal(usage(service).bytes,0)
  const complete={action:'complete',revision:1,operation:randomUUID()}
  await assert.rejects(advance(service,id,complete,{token}))
  await advance(service,id,{...delivery,revision:2,operation:randomUUID(),note:'第二次'},admin)
  await assert.rejects(advance(service,id,complete,{token}))
  assert.equal(owner.pending().length,0)
  assert.equal(history(service.db,id).at(-1)?.round,2)
  await advance(service,id,{...complete,revision:3},{token})
  assert.equal(history(service.db,id).at(-1)?.state,'completed')
  assert.equal(env.store.getRun(taskId)?.status,'saved')
  assert.ok(usage(service).bytes>0)
  assert.equal(cleanBatch(service.db,service.now(),usage(service).token)?.deleted,3)
  assert.ok(history(service.db,id).every(e=>!e.attachmentIds.length))
  assert.equal(history(service.db,id)[1]?.note,'仍有问题')
})

test('Linking, first start, explicit close, and terminal-state protection',async t=>{
  const {env,service,id,taskId,owner}=await setup(t)
  assert.equal(owner.source(taskId)?.phase,'accepted')
  linkTask(service,id,taskId)
  assert.throws(()=>linkTask(service,id,'missing'))
  service.db.prepare("UPDATE runs SET json=json_set(json,'$.started',json('true')) WHERE id=?").run(taskId)
  service.db.prepare("UPDATE run_summaries SET status='running',json=json_set(json,'$.started',json('true')) WHERE id=?").run(taskId)
  syncStarted(service)
  syncStarted(service)
  assert.equal(history(service.db,id).length,1)
  assert.equal(owner.source(taskId)?.phase,'processing')
  const close={action:'close',revision:1,operation:randomUUID()}
  await assert.rejects(advance(service,id,close,{owner:true}))
  await advance(service,id,{...close,note:'无需后续处理'},{owner:true})
  assert.equal(owner.source(taskId)?.phase,'closed')
  assert.equal(nextProgress('closed','start'),undefined)
  assert.equal(nextProgress('completed','deliver'),undefined)
  assert.equal(env.store.getRun(taskId)?.status,'saved')
})

test('Appending tasks within the same iteration, duplicate links, archive freezing, and source lookup',async t=>{
  const {env,service,id,taskId,owner}=await setup(t)
  const saved=env.store.getRun(taskId)!
  const second={...saved,id:randomUUID(),collaboration:undefined,title:'单独处理第二个问题'}
  env.store.saveRun(second,true,true)
  linkTask(service,id,second.id)
  linkTask(service,id,second.id)
  assert.equal(owner.source(second.id)?.id,id)
  assert.equal(owner.status(env.iterationId).requests[0]?.tasks.length,2)
  env.store.changeIteration(env.iterationId,'archive')
  await assert.rejects(advance(service,id,{action:'start',revision:0,operation:randomUUID()},{owner:true}))
  assert.deepEqual(history(service.db,id),[])
})

test('Requests and edits deduplicate by content; archiving freezes all pending operations',async t=>{
  const {env,service,token,owner}=await setup(t)
  const input={title:'标题',description:'内容',type:'defect' as const,clientRequestId:randomUUID()}
  const {id}=service.submitRequest(token,env.iterationId,input)
  assert.equal(service.submitRequest(token,env.iterationId,input).id,id)
  assert.throws(()=>service.submitRequest(token,env.iterationId,{...input,title:'不同'}))
  const edit={...input,title:'修改',clientRequestId:randomUUID()}
  service.updateRequest(token,id,1,edit)
  assert.equal(service.updateRequest(token,id,1,edit).currentVersion,2)
  assert.throws(()=>service.updateRequest(token,id,1,{...edit,title:'不同'}))
  env.store.changeIteration(env.iterationId,'archive')
  for(const action of ['needs_info','rejected'])await assert.rejects(owner.action(action,{requestId:id,version:2,externalNote:'说明',internalNote:''},env.preferences))
  assert.equal(owner.snapshot(id)?.phase,'pending')
})

test('Link persistence rolls back on validation failure; title queries follow continuations; delivery sources are internal-only',async t=>{
  const {env,service,id,taskId,owner,token}=await setup(t)
  const saved=env.store.getRun(taskId)!
  const extra={...saved,id:randomUUID(),title:'Alpha',collaboration:undefined}
  const input={requestId:extra.id,projectId:saved.project.id,iterationId:env.iterationId,brief:'',collaborationSource:{id,revision:0}}
  const link=dispatchLink(env.store,input)!
  await advance(service,id,{action:'update',operation:randomUUID(),note:'状态变化',revision:0},{owner:true})
  assert.throws(()=>env.store.saveRun(extra,true,true,undefined,link.persist))
  assert.ok(!env.store.getRun(extra.id))
  env.store.saveRun(extra,true,true)
  const query=new URLSearchParams({task:'alpha'})
  assert.equal(owner.candidates(id,query)[0]?.id,extra.id)
  linkTask(service,id,extra.id)
  const child={...extra,id:randomUUID(),status:'succeeded' as const,continuation:{parentId:extra.id,parentTitle:extra.title,mode:'auto' as const},
    attempts:[[{number:1,status:'succeeded' as const,startedAt:new Date().toISOString()}]]}
  env.store.saveRun(child,true,true)
  assert.equal(owner.source(child.id)?.id,id)
  assert.equal(owner.snapshot(id)?.tasks.length,3)
  assert.equal(owner.candidates(id,query).length,0)
  const delivery={action:'deliver',revision:1,note:'交付',operation:randomUUID()}
  await assert.rejects(advance(service,id,{...delivery,source:{id:child.id,stage:0,attempt:2}},{owner:true}))
  await advance(service,id,{...delivery,source:{id:child.id,stage:0,attempt:1}},{owner:true})
  assert.equal(history(service.db,id,true).at(-1)?.source?.id,child.id)
  assert.equal(history(service.db,id).at(-1)?.source,undefined)
  const next={title:'重新提交',description:'内容',type:'other' as const,previousId:id}
  assert.throws(()=>service.submitRequest(token,env.iterationId,next))
  await advance(service,id,{action:'complete',revision:2,operation:randomUUID()},{token})
  assert.equal(service.submitRequest(token,env.iterationId,next).previousId,id)
  const other=createGuest(service,env.iterationId)
  assert.throws(()=>service.submitRequest(other.sessionToken,env.iterationId,next))
})


test('Batch progress history and related-task queries match single queries with a fixed query count',async t=>{
  const {env,service,id,token}=await setup(t)
  const guest=createGuest(service,env.iterationId,{name:'批量历史协作者'})
  const second=service.submitRequest(guest.sessionToken,env.iterationId,{title:'批量二',description:'内容',type:'other'})
  const admin={owner:true as const}
  await advance(service,id,{action:'update',revision:0,operation:randomUUID(),note:'更新一'},admin)
  await advance(service,id,{action:'deliver',revision:1,operation:randomUUID(),note:'交付二'},admin)
  await advance(service,id,{action:'feedback',revision:2,operation:randomUUID(),note:'反馈三'},{token})
  const singleA=history(service.db,id,true)
  const singleB=history(service.db,second.id,true)
  assert.equal(singleA.length,3)
  assert.equal(singleA.at(-1)?.state,'needs_followup')
  let queries=0
  const original=service.db.prepare.bind(service.db)
  ;(service.db as unknown as {prepare:typeof service.db.prepare}).prepare=((...args:Parameters<typeof service.db.prepare>)=>{
    queries++
    return original(...args)
  }) as typeof service.db.prepare
  const batch=histories(service.db,[id,second.id],true)
  const historyQueries=queries
  assert.deepEqual(batch.get(id),singleA)
  assert.deepEqual(batch.get(second.id),singleB)
  assert.ok(historyQueries<=4,`histories queries ${historyQueries}`)
  queries=0
  const tasks=relatedTasksMany(service,[id,second.id])
  const taskQueries=queries
  assert.deepEqual(tasks.get(id),relatedTasks(service,id))
  assert.deepEqual(tasks.get(second.id),relatedTasks(service,second.id))
  assert.ok(taskQueries<=1,`relatedTasksMany queries ${taskQueries}`)
})
