import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { Store } from '../../server/storage/index.ts'
import { migrationLock, recoverTransfer } from '../../server/collaboration/migration.ts'
import { CollaborationOwner } from '../../server/collaboration/owner.ts'
import { CollaborationService } from './service.ts'
import { setupCollaboration,createGuest,solidPng } from './helpers.ts'
import { loadPreferences,savePreferences } from '../../server/preferences.ts'
import { reviewedSnapshot } from './provenance.ts'
import { taskNotificationPath } from '../../shared/task-notifications.ts'

for(const committed of [false,true]) test('Formal migration interruption recovery '+(committed?'preferences committed':'preferences not committed'),t=>{
  const env=setupCollaboration()
  let opened:Store|undefined
  t.after(()=>{opened?.close();env.cleanup()})
  const guest=createGuest(env.service,env.iterationId)
  const source=env.store.dataDirectory
  const dest=join(env.dir,'destination')
  const file=join(env.dir,'preferences.json')
  mkdirSync(dest)
  savePreferences(file,env.preferences)
  env.store.close()
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import { Store } from './server/storage/index.ts'
    import { transfer } from './server/collaboration/migration.ts'
    import { loadPreferences,savePreferences } from './server/preferences.ts'
    import { join } from 'node:path'
    const [source,dest,file,committed]=process.argv.slice(1)
    const store=new Store(join(source,'workbench.sqlite'))
    transfer(store,dest,file+'.transfer',()=>{
      if(committed==='true')savePreferences(file,{...loadPreferences(file,source),dataDirectory:dest})
      process.exit(77)
    })
  `,source,dest,file,String(committed)],{cwd:join(import.meta.dirname,'../..'),encoding:'utf8',windowsHide:true})
  assert.equal(child.status,77,child.stderr)
  const active=loadPreferences(file,source).dataDirectory
  assert.equal(active,committed?dest:source)
  const current=new Store(join(active,'workbench.sqlite'))
  opened=current
  recoverTransfer(current,file+'.transfer')
  assert.ok(!migrationLock(current))
  const s=new CollaborationService(current)
  assert.equal(!!s.authenticate(guest.sessionToken),!committed)
  const fresh=createGuest(s,env.iterationId)
  recoverTransfer(current,file+'.transfer')
  assert.ok(s.authenticate(fresh.sessionToken))
  const other=new Store(join(committed?source:dest,'workbench.sqlite'))
  try{
    recoverTransfer(other,file+'.transfer')
    assert.ok(migrationLock(other))
  }finally{other.close()}
})

test('Cleanup preview must be revalidated; pending attachments and text are retained, and limits apply after restart',async t=>{
  const env=setupCollaboration()
  const owner=new CollaborationOwner(env.store)
  t.after(async()=>{await owner.dispose();env.cleanup()})
  const s=owner.service
  const guest=createGuest(s,env.iterationId)
  const submit=async()=>{
    const image=await s.uploadAttachment(guest.sessionToken,env.iterationId,{data:await solidPng(10,10)})
    return s.submitRequest(guest.sessionToken,env.iterationId,{title:'资料',description:'保留原文',type:'material',attachmentIds:[image.id]})
  }
  const a=await submit(),b=await submit(),c=await submit()
  s.withdrawRequest(guest.sessionToken,a.id,1)
  const stale=owner.storage()
  s.withdrawRequest(guest.sessionToken,b.id,1)
  await assert.rejects(owner.action('cleanup',{token:stale.token},env.preferences))
  const current=owner.storage()
  assert.equal(current.requests.length,2)
  await owner.action('cleanup',{token:current.token},env.preferences)
  assert.equal(owner.storage().used,current.used-current.bytes)
  assert.ok(s.getOwnRequest(guest.sessionToken,a.id).cleaned)
  assert.equal(s.getOwnRequest(guest.sessionToken,a.id).description,'保留原文')
  assert.ok(s.getAttachment(guest.sessionToken,c.attachmentIds[0]!))
  await owner.action('limits',{global:20,guest:5,days:12},env.preferences)
  assert.equal(new CollaborationService(env.store).defaults.guestQuotaBytes,5*1048576)
})

test('Owner explicit skills are revalidated by content; collaborator commands do not expand; independent URLs and multiple elements are saved',async t=>{
  const env=setupCollaboration()
  const owner=new CollaborationOwner(env.store)
  t.after(async()=>{await owner.dispose();env.cleanup()})
  const folder=join(env.projectDirectory,'.agents','skills','sample')
  mkdirSync(folder,{recursive:true})
  const file=join(folder,'SKILL.md')
  const body='---\nname: sample\ndescription: test skill\n---\nFirst'
  writeFileSync(file,body)
  const {SkillCatalog}=await import('../../server/skills.ts')
  const skill=(await new SkillCatalog().forProject(env.store,env.project)).find(s=>s.name==='sample')!
  assert.ok(skill)
  const guest=createGuest(owner.service,env.iterationId)
  const request=owner.service.submitRequest(guest.sessionToken,env.iterationId,{type:'requirement',title:'请求',description:'/sample 协作者文字'})
  const input={requestId:request.id,version:1,task:{engineId:env.engineId,goal:request.description,skills:[skill.id],instructions:[],
    includeAttachmentIds:[],append:false,readOnly:false},elements:[{name:'资料',category:'参考',kind:'url',value:'https://example.com',apiShare:'excluded'}]}
  const preview=await owner.action('preview',input,env.preferences) as {token:string}
  const commit={token:preview.token,externalNote:'',internalNote:''}
  writeFileSync(file,body+' changed')
  await assert.rejects(owner.action('commit',commit,env.preferences))
  writeFileSync(file,body)
  const saved=await owner.action('commit',commit,env.preferences) as {taskId:string}
  const run=env.store.getRun(saved.taskId)!
  assert.equal((await reviewedSnapshot(env.store,run))?.instructions.length,1)
  writeFileSync(file,body+' changed')
  assert.equal(await reviewedSnapshot(env.store,run),undefined)
  const other=owner.service.submitRequest(guest.sessionToken,env.iterationId,{type:'material',title:'资料',description:'资料'})
  assert.deepEqual(owner.pending().map(item=>[item.id,item.title,item.version,item.iterationId]),[[other.id,'资料',1,env.iterationId]])
  const resource=await owner.action('preview',{...input,requestId:other.id,task:undefined,elements:[...input.elements,...input.elements]},env.preferences) as {token:string}
  const result=await owner.action('commit',{...commit,token:resource.token},env.preferences) as {elementIds:string[]}
  assert.equal(result.elementIds.length,2)
  assert.match(taskNotificationPath({at:'',runId:'',kind:'action',label:'',title:'',id:1,collaboration:{projectId:env.project.id,iterationId:env.iterationId,requestId:other.id}}),new RegExp('collaboration=requests&request='+other.id+'$'))
  assert.deepEqual(owner.pending(),[])
})

test('Template stages revalidate selection and append separately; stale previews are rejected',async t=>{
  const env=setupCollaboration()
  const owner=new CollaborationOwner(env.store)
  t.after(async()=>{await owner.dispose();env.cleanup()})
  const {stage}=await import('../../tests/support.ts')
  const template=env.store.saveConfig('templates',{name:'多阶段',description:'',stages:[stage('编写'),stage('复核',{allResources:false})]})
  const visitor=createGuest(owner.service,env.iterationId)
  const request=owner.service.submitRequest(visitor.sessionToken,env.iterationId,{type:'requirement',title:'阶段验证',description:'普通说明'})
  const input={requestId:request.id,version:1,task:{engineId:env.engineId,templateId:template.id,goal:request.description,
    instructions:[],includeAttachmentIds:[],append:true,readOnly:false},elements:[{name:'新增材料',category:'参考',kind:'text',value:'规则',apiShare:'excluded'}]}
  const plan=await owner.action('preview',input,env.preferences) as {token:string;preview:import('./review.ts').PreparedReviewPlan['preview']}
  const details=plan.preview.delivery!
  assert.equal(details.length,2)
  assert.ok(details.every(stage=>stage.text))
  assert.deepEqual(details.map(s=>s.items.find(i=>i.name==='新增材料')!.selected),[true,false])
  assert.ok(details.every(s=>s.items.find(i=>i.name==='新增材料')!.appended))
  await owner.action('needs_info',{requestId:request.id,version:1,externalNote:'补充',internalNote:''},env.preferences)
  await assert.rejects(owner.action('commit',{token:plan.token,externalNote:'',internalNote:''},env.preferences))
})
