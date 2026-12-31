import { writableRequest } from './request-access.ts'
import { taskSource } from './task-links.ts'
import { advance, histories, linkTask, relatedTasks, relatedTasksMany, syncStarted } from './progress.ts'
import { selectedSkills, instructionConfigDigest } from './provenance.ts'
import { remapText,normalizeGoalSources } from '../../shared/collaboration-sources.ts'
import { cleanBatch, usage } from './storage.ts'
import { migrationLock } from './migration.ts'
import { readFileSync } from 'node:fs'
import { certificateCovers, validateCertificateKeyPair, certificateFingerprint } from './tls.ts'
import { validateCollaborationLinks } from './collaboration.ts'
import { randomUUID, X509Certificate } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { z } from 'zod'
import type { Store } from '../storage/index.ts'
import type { Preferences } from '../../shared/preferences.ts'
import type { Iteration, Project } from '../../shared/contracts.ts'
import { CollaborationService, CollaborationError, type CollaborationServiceOptions } from './service.ts'
import { getMeta, setMeta } from './schema.ts'
import { loadOrCreateServiceTls } from './tls.ts'
import { startCollaborationListener, type CollaborationListener, type CollaborationPendingHandler } from './listener.ts'
import { commitCombinedReview, prepareCombinedReview, type PreparedReviewPlan } from './review.ts'
import type { CollaborationPendingList, CollaborationStatusData, CollaborationStorageUsageData } from '../../shared/collaboration.ts'
import { parseInstructionInvocations } from '../../shared/instructions.ts'
import { explicitRecordFromInvocation } from './provenance.ts'
import { errorMessage } from '../errors.ts'

const id = z.string().min(1).max(128)
const serviceConfig = z.object({ host: id, port: z.number().int().min(1024).max(65535),
  dns: z.string().trim().toLowerCase().max(253).regex(/^$|^(?:[a-z0-9][a-z0-9-]{0,62}\.)*[a-z][a-z0-9-]{0,62}$/) })
type ServiceConfig = z.infer<typeof serviceConfig>
const review = z.object({ requestId: id, version: z.number().int().positive() })
const note = z.object({ externalNote: z.string().max(4000), internalNote: z.string().max(4000) })
const draft = review.extend({
  task: z.object({ goal: z.string().min(1).max(20000).refine(v=>!!v.trim()),templateId:id.optional(), engineId: id, readOnly: z.boolean(),
    excludeNew:z.array(z.number().int().min(0).max(10)).optional(), skills:z.array(id).max(10).default([]), offsets:z.array(z.number().int().nonnegative()).optional(),
    ranges:z.array(z.object({start:z.number(),end:z.number(),kind:z.enum(['external','unknown','owner'])})).max(10000).optional(),
    reviewedUnknown:z.boolean().optional(),args:z.record(z.string(),z.string().max(1000)).optional(),
    includeAttachmentIds: z.array(id), instructions: z.array(id).max(20), append: z.boolean() }).optional(),
  elements: z.array(z.object({ name: z.string().trim().min(1).max(150), category: id,
    kind: z.enum(['text','url']), value: z.string().trim().min(1).max(20000), apiShare: z.enum(['excluded','on-demand','auto']) })).max(11),
})
function addresses() {
  return [...new Set(Object.values(networkInterfaces()).flatMap(items => items ?? [])
    .filter(item => item.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(item.address))
    .map(item => item.address))].sort((a,b) => Number(a.startsWith('127.')) - Number(b.startsWith('127.')))
}
function invalidCertificate():never {throw new CollaborationError('collaboration_certificate',409,'证书或私钥不可用')}
function conflict(): never { throw new CollaborationError('configuration_changed',409,'状态已变化，请刷新后重新确认') }
function stopped(): CollaborationError { return new CollaborationError('collaboration_stopped',409,'协作服务已停止') }
function initialized(): CollaborationError { return new CollaborationError('collaboration_initialized',409,'协作服务已初始化') }

const owners = new WeakMap<Store, CollaborationOwner>()

export type CollaborationOwnerInit = { ok: true; owner: CollaborationOwner } | { ok: false; error: string }
export function tryCreateCollaborationOwner(store: Store): CollaborationOwnerInit {
  try { return { ok: true, owner: new CollaborationOwner(store) } }
  catch (error) { return { ok: false, error: errorMessage(error) } }
}

export class CollaborationOwner {
  readonly service: CollaborationService
  private listener?: CollaborationListener
  private tls?: { certificate: string; fingerprint: string; expires: string }
  private names?:{dnsNames:string[];ipAddresses:string[]}
  private busy = false
  private disposed = false
  private stopping = false
  private activeStart?: Promise<void>
  private stopPromise?: Promise<void>
  private disposePromise?: Promise<void>
  private autoStartError = ''
  private previews = new Map<string, PreparedReviewPlan>()
  private unsubscribe:()=>void = () => {}
  private unregisterScope:()=>void = () => {}
  private cleanup?: NodeJS.Timeout
  private pendingHandler?: CollaborationPendingHandler
  onPending?: CollaborationPendingHandler
  constructor(store: Store, options: CollaborationServiceOptions = {}) {
    if (owners.has(store)) throw initialized()
    this.service = new CollaborationService(store, options)
    try {
      const reconcile=()=>{try{syncStarted(this.service)}catch(error){console.error(error)}}
      this.unsubscribe=store.changes.subscribe(topics=>{if(topics.includes('runs')||topics.includes('catalog'))reconcile()})
      reconcile()
      try { if (!migrationLock(store)) this.service.cleanupExpiredAttachments() } catch { /* retry on next tick */ }
      this.cleanup = setInterval(() => {
        if (this.disposed) return
        try { if(!migrationLock(store)) this.service.cleanupExpiredAttachments() } catch { /* retry next pass */ }
        for (const [key, plan] of this.previews) if (plan.createdAt < Date.now()-600000) this.previews.delete(key)
      }, 60000)
      this.cleanup.unref()
      this.unregisterScope = store.registerScopeLifecycle(event => {
        if (event.scope === 'iteration') this.service.closeIterationScope(event.iterationId, event.action === 'delete')
        else this.service.closeProjectScope(event.projectId, event.iterationIds, event.action === 'delete')
      })
    } catch (error) {
      try { this.unregisterScope() } catch { /* constructor cleanup */ }
      try { this.unsubscribe() } catch { /* constructor cleanup */ }
      if (this.cleanup) clearInterval(this.cleanup)
      throw error
    }
    owners.set(store, this)
  }
  setPendingHandler(handler?: CollaborationPendingHandler) { this.pendingHandler = handler }
  private emitPending(iterationId:string, requestId:string, version:number, phase?:string) {
    if (this.disposed) return
    const handler = this.pendingHandler ?? this.onPending
    if (!handler) return
    try { handler(iterationId, requestId, version, phase) } catch (error) {
      console.error(`协作待处理通知失败 · ${errorMessage(error)}`)
    }
  }
  private trackStart<T>(run: () => Promise<T>): Promise<T> {
    const task = run()
    const active = task.then(() => undefined, () => undefined)
    this.activeStart = active
    void active.then(() => { if (this.activeStart === active) this.activeStart = undefined })
    return task
  }
  private stopInternal(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    this.stopping = true
    const task = (async () => {
      await Promise.resolve()
      while (this.activeStart) await this.activeStart
      const listener = this.listener
      this.listener = undefined
      this.tls = undefined
      this.names=undefined
      this.previews.clear()
      if (listener) {
        try { await listener.close() } catch (error) { console.error(`协作监听关闭失败 · ${errorMessage(error)}`) }
      }
    })()
    this.stopPromise = task
    const clear = () => {
      if (this.stopPromise === task) this.stopPromise = undefined
      this.stopping = false
    }
    void task.then(clear, clear)
    return task
  }
  async stop() { return this.stopInternal() }
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    let task: Promise<void>
    task = (async () => {
      try { this.unregisterScope() } catch { /* release must continue */ }
      this.unregisterScope = () => {}
      try { this.unsubscribe() } catch { /* release must continue */ }
      this.unsubscribe = () => {}
      if (this.cleanup) { clearInterval(this.cleanup); this.cleanup = undefined }
      this.previews.clear()
      this.pendingHandler = undefined
      this.onPending = undefined
      try { await this.stopInternal() }
      finally { if (owners.get(this.service.store) === this) owners.delete(this.service.store) }
    })()
    this.disposePromise = task
    return task
  }

  private lastConfig(): ServiceConfig | undefined {
    try {
      const raw = getMeta(this.service.db, 'service.lastConfig')
      if (!raw) return undefined
      const parsed = serviceConfig.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : undefined
    } catch { return undefined }
  }

  private async startListener(body: unknown): Promise<ServiceConfig> {
    const { host, port, dns } = serviceConfig.parse(body)
    if (this.disposed || this.stopping) throw stopped()
    if (this.listener || !addresses().includes(host)) conflict()
    let created: CollaborationListener | undefined
    try {
      const names = { dnsNames: dns ? [dns] : [], ipAddresses: dns ? [] : [host] }
      const cert = process.env.OCTODAY_COLLAB_CERT
      const key = process.env.OCTODAY_COLLAB_KEY
      if (!!cert !== !!key) invalidCertificate()
      const tls = cert && key
        ? { certPem: readFileSync(cert, 'utf8'), keyPem: readFileSync(key, 'utf8'), caCertPem: '' }
        : loadOrCreateServiceTls({ dataDirectory: this.service.store.dataDirectory, ...names })
      const leaf = validateCertificateKeyPair(tls.certPem, tls.keyPem)
      if (!certificateCovers(tls.certPem, names).ok) invalidCertificate()
      for (const x of [leaf, ...(tls.caCertPem ? [new X509Certificate(tls.caCertPem)] : [])]) {
        if (Date.parse(x.validFrom) > Date.now() || Date.parse(x.validTo) <= Date.now()) invalidCertificate()
      }
      const tlsMeta = { certificate: tls.caCertPem, fingerprint: certificateFingerprint(tls.caCertPem || tls.certPem), expires: new Date(Math.min(Date.parse(leaf.validTo), tls.caCertPem ? Date.parse(new X509Certificate(tls.caCertPem).validTo) : Infinity)).toISOString() }
      created = await startCollaborationListener({ service: this.service, onPending: (iterationId, requestId, version, phase) => this.emitPending(iterationId, requestId, version, phase), host, port, publicHosts: [dns || host], certPem: tls.certPem, keyPem: tls.keyPem })
      if (this.disposed || this.stopping) throw stopped()
      this.listener = created
      this.names = names
      this.tls = tlsMeta
      created = undefined
      return { host, port, dns }
    } catch (error) {
      if (created) { try { await created.close() } catch { /* discard the failed listener */ } }
      if (error instanceof CollaborationError || error instanceof z.ZodError) throw error
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new CollaborationError('collaboration_port', 409, '端口被占用')
      invalidCertificate()
    }
  }

  async restoreAutoStart() {
    if (this.disposed) return
    const { db, store } = this.service
    if (this.stopping || this.listener || this.busy || migrationLock(store) || getMeta(db, 'service.autoStart') !== '1') return
    this.busy = true
    try {
      const saved = this.lastConfig()
      if (!saved) throw new Error('协作监听配置不可用，请检查后手动开启')
      await this.trackStart(async () => {
        const started = await this.startListener(saved)
        if (!this.disposed && !this.stopping) setMeta(db, 'service.lastConfig', JSON.stringify(started))
      })
      if (!this.disposed && !this.stopping) this.autoStartError = ''
    } catch (error) {
      if (!this.disposed && !this.stopping && !(error instanceof CollaborationError && error.code === 'collaboration_stopped')) {
        this.autoStartError = errorMessage(error)
      }
    } finally {
      this.busy = false
    }
  }

  storage(): CollaborationStorageUsageData { return usage(this.service) }

  source(taskId:string){
    const row=taskSource(this.service.store,taskId)
    return row?{id:String(row.id),phase:String(row.phase)}:null
  }

  image(id: string): { mime: string; data: Uint8Array } | undefined {
    if (this.disposed) return undefined
    const row = this.service.db.prepare("SELECT mime,data FROM collab_attachments WHERE id=? AND state='committed'").get(id) as
      { mime: string; data: Uint8Array } | undefined
    return row ? { mime: String(row.mime), data: row.data } : undefined
  }

  noticeSent(key:string){return this.disposed ? false : !!getMeta(this.service.db,key)}
  recordNotice(key:string){if(this.disposed)return; setMeta(this.service.db,key,'1')}
  noticeCurrent(id:string,phase:string,version:number){
    if(this.disposed)return false
    const row=writableRequest(this.service.store,id)
    return row?.phase===phase && (phase==='pending'?row.current_version:row.revision)===version
  }

  snapshot(id:string){
    const row=this.service.db.prepare('SELECT phase,current_version,revision FROM collab_inbox WHERE id=?').get(id)
    if(!row)return null
    return {phase:row.phase,version:row.current_version,revision:row.revision,tasks:relatedTasks(this.service,id)}
  }

  candidates(id:string,query:URLSearchParams){
    const term=query.get('task')?.trim()??''
    const offset=Math.max(0,Math.min(1e7,Number.parseInt(query.get('offset')??'0')||0))
    const {db}=this.service
    return db.prepare(`WITH RECURSIVE linked(task) AS (
      SELECT l.target_id FROM collab_links l JOIN collab_requests r ON l.request_id=r.id
      WHERE l.kind='task' AND r.iteration_id=(SELECT iteration_id FROM collab_requests WHERE id=?)
      UNION SELECT s.id FROM linked JOIN run_summaries s ON json_extract(s.json,'$.continuation.parentId')=linked.task
    ) SELECT s.id,json_extract(s.json,'$.title') title FROM run_summaries s
      JOIN collab_requests r ON r.id=? AND r.iteration_id=s.iteration_id AND r.project_id=s.project_id
      WHERE s.archived=0 AND (instr(lower(json_extract(s.json,'$.title')),lower(?)) OR instr(s.id,?))
      AND s.id NOT IN linked ORDER BY s.updated_at DESC,s.id LIMIT 50 OFFSET ?`).all(id,id,term,term,offset)
      .map(t=>({id:String(t.id),title:String(t.title)}))
  }

  pending(): CollaborationPendingList {
    const {db,store} = this.service
    const scopes = new Map<string, { iteration: Iteration; project: Project } | null>()
    const scope = (iterationId: string) => {
      if (!scopes.has(iterationId)) {
        const iteration = store.getConfig('iterations', iterationId)
        const project = iteration && store.getConfig('projects', iteration.projectId)
        scopes.set(iterationId, iteration && !iteration.archivedAt && project && !project.archivedAt ? { iteration, project } : null)
      }
      return scopes.get(iterationId) ?? null
    }
    return db.prepare(`SELECT r.id,r.phase,r.iteration_id,r.current_version,r.updated_at,v.title,g.name AS guest_name,g.deleted_at AS guest_deleted_at
      FROM collab_inbox r JOIN collab_request_versions v ON v.request_id=r.id AND v.version=r.current_version
      LEFT JOIN collab_guests g ON g.id=r.guest_id WHERE r.phase IN ('pending','needs_followup') ORDER BY r.updated_at DESC`).all().flatMap(row=>{
      const target = scope(String(row.iteration_id))
      if (!target) return []
      return [{id:String(row.id), iterationId:target.iteration.id, iteration:target.iteration.name, project:target.project.name, projectId:target.iteration.projectId,
        phase:String(row.phase),title:String(row.title), version:Number(row.current_version), guestName:String(row.guest_name ?? ''), guestDeleted:row.guest_deleted_at!=null,
        updatedAt:Number(row.updated_at)}]
    })
  }

  status(iterationId?: string, query = new URLSearchParams()): CollaborationStatusData {
    const { db, store } = this.service
    const raw=migrationLock(store) || getMeta(db,'migration.last')
    let transfer:{source:string;target:string;result:string}|undefined
    if(raw)try{transfer=z.object({source:z.string(),target:z.string(),result:z.string().default('')}).parse(JSON.parse(raw))}catch{/* legacy marker */}
    const mode=query.get('view')
    const detailId=query.get('requestId')
    const totals=db.prepare(`SELECT iteration_id,COUNT(*) AS total,
      SUM(phase IN ('pending','needs_followup')) AS pending,SUM(phase IN ('completed','closed','rejected','collected','withdrawn')) AS processed
      FROM collab_inbox ${iterationId?'WHERE iteration_id=?':''} GROUP BY iteration_id`).all(...(iterationId?[iterationId]:[]))
    const counts=new Map(totals.map(row=>[String(row.iteration_id),row]))
    const count=counts.get(iterationId??'')
    const processedCount=Number(count?.processed??0)
    const latest=5, pageSize=25
    const lastPage=Math.ceil(Math.max(0,processedCount-latest)/pageSize)
    const page=Math.min(lastPage, Math.max(0,Math.floor(Number(query.get('page'))||0)))
    const summary=mode==='summary'||mode==='list'
    const select=`SELECT r.id,r.guest_id,r.status,r.type,r.task_id,r.phase,r.round,r.revision,r.updated_at,r.current_version,v.title,
      g.name AS guest_name,g.deleted_at AS guest_deleted_at,
      (SELECT value FROM collab_meta WHERE key = 'previous:' || r.id) AS previous_id,
      ${summary?"'' AS internal_note,'' AS external_note,'[]' AS element_ids_json,0 AS task_exists":
        "r.internal_note,r.external_note,r.element_ids_json,EXISTS(SELECT 1 FROM runs WHERE id=r.task_id) AS task_exists"}
      FROM collab_inbox r JOIN collab_request_versions v ON v.request_id=r.id AND v.version=r.current_version
      LEFT JOIN collab_guests g ON g.id=r.guest_id WHERE r.iteration_id=?`
    const order=' ORDER BY r.updated_at DESC,r.id DESC'
    let requests: Record<string, unknown>[]
    if (!iterationId || mode==='summary') requests = []
    else if (mode==='list') requests = [
      ...db.prepare(select+" AND r.phase NOT IN ('completed','closed','rejected','collected','withdrawn')"+order).all(iterationId),
      ...db.prepare(select+" AND r.phase IN ('completed','closed','rejected','collected','withdrawn')"+order+' LIMIT ? OFFSET ?')
        .all(iterationId,page?pageSize:latest,page?latest+(page-1)*pageSize:0),
    ] as Record<string, unknown>[]
    else if (mode==='detail') requests = db.prepare(select+' AND r.id=?').all(iterationId,detailId) as Record<string, unknown>[]
    else {
      const limitValue=query.get('limit')
      const offsetValue=query.get('offset')
      const parsedLimit=limitValue===null||limitValue===''?undefined:Number(limitValue)
      const parsedOffset=offsetValue===null||offsetValue===''?undefined:Number(offsetValue)
      const limit=parsedLimit!==undefined&&Number.isFinite(parsedLimit)?Math.max(1,Math.min(200,Math.floor(parsedLimit))):undefined
      const offset=parsedOffset!==undefined&&Number.isFinite(parsedOffset)?Math.max(0,Math.floor(parsedOffset)):0
      requests = limit!==undefined||offset>0
        ? db.prepare(select+order+' LIMIT ? OFFSET ?').all(iterationId,limit??-1,offset) as Record<string, unknown>[]
        : db.prepare(select+order).all(iterationId) as Record<string, unknown>[]
    }
    const ids=requests.map(row=>String(row.id))
    const versions=summary?new Map():this.service.requestVersionsMany(ids)
    const events=summary?new Map():histories(db,ids,true)
    const tasks=summary?new Map():relatedTasksMany(this.service,ids)
    const parseElementIds=(value:unknown)=>{
      try{const parsed=JSON.parse(String(value));return Array.isArray(parsed)?parsed.map(String):[]}catch{return []}
    }
    const elementIdsByRow=new Map(requests.map(row=>[String(row.id),parseElementIds(row.element_ids_json)]))
    const resourceNames=new Map<string,string>()
    if(!summary)for(const list of elementIdsByRow.values())for(const elementId of list){
      if(resourceNames.has(elementId))continue
      const resource=store.getConfig('resources',elementId)
      if(resource)resourceNames.set(elementId,resource.name)
    }
    const iterations = iterationId ? [store.getConfig('iterations',iterationId)] : store.listConfig('iterations')
    const scope = iterations.flatMap(i=>i && !i.archivedAt && !store.getConfig('projects',i.projectId)?.archivedAt?[i]:[])
    return {
      addresses: addresses(), url: this.listener?.urls[0], tls: this.tls, bytes: this.service.quotaUsage().global,
      autoStart: getMeta(db, 'service.autoStart') === '1', autoStartError: this.autoStartError, lastConfig: this.lastConfig(),
      protected: !!migrationLock(store), transfer,
      iterations: scope.map(i => ({ id:i.id, projectId:i.projectId, name:i.name, open:this.service.isIterationOpen(i.id),
        title:getMeta(db,'public.name:'+i.id) ?? '', description:getMeta(db,'public.description:'+i.id) ?? '',
        pending:Number(counts.get(i.id)?.pending??0) })),
      guests: (summary||mode==='detail')&&query.get('settings')!=='1'?[]:this.service.listGuests(iterationId),
      requestCount:Number(count?.total??0), processedCount, page, lastPage,
      requests: requests.map(r => ({
        previousId:r.previous_id==null?undefined:String(r.previous_id),
        phase:String(r.phase),round:Number(r.round),revision:Number(r.revision),
        events:summary?[]:(events.get(String(r.id))??[]),
        elementNames:summary?[]:(elementIdsByRow.get(String(r.id))??[]).flatMap(id=>{
          return resourceNames.has(id)?[resourceNames.get(id)!]:[]
        }),
        candidates:mode==='detail'&&r.status==='approved'?this.candidates(String(r.id),query):[],
        tasks:summary?[]:(tasks.get(String(r.id))??[]),
        title:String(r.title), version:Number(r.current_version), taskMissing:!!r.task_id&&!r.task_exists&&!summary,
        id:String(r.id), guestId:String(r.guest_id), guestName:String(r.guest_name ?? ''), guestDeleted:r.guest_deleted_at!=null,
        status:String(r.status), type:String(r.type), updatedAt:Number(r.updated_at),
        taskId:String(r.task_id ?? ''), elements: elementIdsByRow.get(String(r.id))??[],
        internalNote:String(r.internal_note), externalNote:String(r.external_note), versions:summary?[]:(versions.get(String(r.id))??[]),
      })),
    }
  }

  async action(action: string, body: unknown, preferences: Preferences) {
    const s = this.service
    const { db,store } = s
    if (this.disposed || this.stopping) throw stopped()
    if (this.busy || migrationLock(store)) conflict()
    if(action==='progress'||action==='linkTask'){
      const input=z.object({requestId:id,taskId:id.optional()}).parse(body)
      if(action==='progress')return advance(s,input.requestId,body,{owner:true})
      linkTask(s,input.requestId,id.parse(input.taskId))
      return {}
    }
    if(action==='renew'){
      if(!this.names || !this.listener || !this.tls?.certificate)conflict()
      const material=loadOrCreateServiceTls({dataDirectory:store.dataDirectory,...this.names,reissue:true})
      const leaf=validateCertificateKeyPair(material.certPem,material.keyPem)
      const expires=Math.min(Date.parse(leaf.validTo),Date.parse(new X509Certificate(material.caCertPem).validTo))
      if(expires<=Date.now() || !material.coverage.ok || material.caFingerprint256!==this.tls.fingerprint)conflict()
      this.listener.server.setSecureContext({cert:material.certPem,key:material.keyPem})
      this.tls.expires=new Date(expires).toISOString()
      return {}
    }
    if (action === 'cleanup') {
      const {token}=z.object({token:id}).parse(body)
      const result=store.transaction(()=>cleanBatch(db,s.now(),token))
      if (!result) conflict()
      return result
    }
    if (action === 'limits') {
      const limit=z.number().int().positive().max(1048576)
      const {global,guest,days}=z.object({global:limit,guest:limit,days:z.number().int().min(1).max(3650)}).parse(body)
      if(guest>global) conflict()
      const values={globalQuotaBytes:global*1048576,guestQuotaBytes:guest*1048576,requestRetentionMs:days*86400000}
      store.transaction(()=>{
        for(const [key,value] of Object.entries(values))setMeta(db,key,String(value))
        db.prepare(`UPDATE collab_attachments SET expires_at=(SELECT max(r.retention_started_at)+? FROM collab_attachment_refs v
          JOIN collab_requests r ON r.id=v.request_id,json_each(v.attachment_ids_json) j WHERE j.value=collab_attachments.id)
          WHERE state='committed' AND expires_at IS NOT NULL`).run(values.requestRetentionMs)
      })
      Object.assign(s.defaults,values)
      return {}
    }
    if (action === 'start' || action === 'stop') {
      this.busy = true
      try {
        if (action === 'stop') { await this.stop(); return {} }
        await this.trackStart(async () => {
          const started = await this.startListener(body)
          if (!this.disposed && !this.stopping) setMeta(db, 'service.lastConfig', JSON.stringify(started))
        })
        if (!this.disposed && !this.stopping) this.autoStartError = ''
      } finally { this.busy = false }
    } else if (action === 'autoStart') {
      const { enabled, ...config } = z.object({ enabled: z.boolean(), host: id.optional(), port: z.number().int().optional(), dns: z.string().optional() }).parse(body)
      const checked = enabled ? serviceConfig.parse(config) : undefined
      if (checked && !addresses().includes(checked.host)) conflict()
      store.transaction(() => {
        setMeta(db, 'service.autoStart', enabled ? '1' : '0')
        if (checked) setMeta(db, 'service.lastConfig', JSON.stringify(checked))
      })
      this.autoStartError = ''
    } else if (action === 'open') {
      const input = z.object({iterationId:id,title:z.string().trim().min(1).max(150),description:z.string().max(4000)}).parse(body)
      if (!this.listener && !s.isIterationOpen(input.iterationId)) throw new CollaborationError('collaboration_service',409,'协作服务未开启')
      store.transaction(() => s.openIteration(input.iterationId,input.title,input.description))
    } else if (action === 'close') {
      store.transaction(() => s.closeIteration(z.object({iterationId:id}).parse(body).iterationId))
    } else if (action === 'invite') {
      if (!this.listener) conflict()
      const input = z.object({iterationId:id,guestId:id.optional()}).parse(body)
      const result = s.createInvitation({...input,kind:input.guestId?'recovery':'invite'})
      return {link:this.listener.urls[0]+'/invite/'+result.token,expiresAt:result.expiresAt}
    } else if (action === 'disable' || action === 'enable' || action === 'revoke' || action === 'delete') {
      const {guestId,iterationId} = z.object({guestId:id,iterationId:id.optional()}).parse(body)
      if (action === 'delete') return {deleted:s.deleteGuest(guestId)}
      if (action === 'revoke') s.revokeIterationAuthorization(guestId,id.parse(iterationId))
      else if (action === 'disable') s.disableGuest(guestId)
      else s.enableGuest(guestId)
    } else if (action === 'needs_info' || action === 'rejected') {
      const input = review.merge(note).parse(body)
      store.transaction(() => {
        if(!writableRequest(store,input.requestId))conflict()
        const now = Date.now()
        const result = db.prepare("UPDATE collab_requests SET status=?,external_note=?,internal_note=?,updated_at=? WHERE id=? AND current_version=? AND status='pending'")
          .run(action,input.externalNote,input.internalNote,now,input.requestId,input.version)
        if (!result.changes) conflict()
        db.prepare('INSERT INTO collab_reviews VALUES (?,?,?,?,?,?,?)').run(randomUUID(),input.requestId,input.version,action,
          action+':'+input.requestId+':'+input.version,JSON.stringify(input),now)
        if (action === 'rejected') s.startRequestRetention(input.requestId)
      })
      store.changes.notify('attention')
    } else if (action === 'preview') {
      const {task,elements,...input} = draft.parse(body)
      const row = db.prepare("SELECT project_id FROM collab_requests WHERE id=? AND status='pending'").get(input.requestId)
      if (!row) conflict()
      for (const item of elements) if (item.kind==='url') {
        try {validateCollaborationLinks([item.value])} catch {throw new CollaborationError('links_invalid',400,'链接无效')}
      }
      const project=store.getConfig('projects',String(row.project_id))
      if(!project)conflict()
      const skills=await selectedSkills(store,project,task?.skills??[])
      const selected=[...store.listConfig('instructions').filter(i=>task?.instructions.includes(i.id)),...skills]
      const external=task?.goal??''
      const version=s.requestVersions(input.requestId).find(v=>v.version===input.version)
      if(!version)conflict()
      const original=[version.description,version.expectedResult,...version.links].filter(Boolean).join('\n')
      const goal=[external,...selected.map(i=>('/'+i.name+' '+(task?.args?.[i.id]??'')).trimEnd())].join('\n')
      const baseline=remapText(original,external,[{start:0,end:original.length,kind:'external'}])
      // Client selections cannot promote request text to owner commands.
      const supplied=normalizeGoalSources(external.length,task?.ranges)
      const ranges=task?.ranges && supplied.ok ? supplied.ranges.map(r=>({...r,kind:r.kind==='unknown'?'unknown' as const:
        baseline.some(b=>b.kind==='external' && b.start<r.end && b.end>r.start)?'external' as const:r.kind==='owner'?'owner' as const:'unknown' as const})) : baseline
      if(goal.length>external.length)ranges.push({start:external.length,end:goal.length,kind:'owner'})
      if(task?.offsets?.some(n=>n>external.length) || (task?.offsets && task.offsets.length!==task.includeAttachmentIds.length))conflict()
      const explicitInstructions=parseInstructionInvocations(goal,selected,project.id,task?.offsets??[])
        .filter(i=>i.start>=external.length).map(i=>explicitRecordFromInvocation(i,ranges,{argsConfirmed:true}))
      if(task && (explicitInstructions.length!==task.instructions.length+task.skills.length ||
          selected.some(i=>!explicitInstructions.some(r=>r.instructionId===i.id))))conflict()
      const resources=elements.map(e=>({...e,id:randomUUID()}))
      const apiExcluded=resources.filter((_,i)=>task?.excludeNew?.includes(i)).map(e=>e.id)
      if(task?.templateId&&!store.getConfig('templates',task.templateId))conflict()
      const plan=await prepareCombinedReview(s,{...input,preferences,elements:resources,
        task:task && {...task,apiExcluded,skills,goal,goalSources:ranges,explicitInstructions,extraResourceIds:task.append?undefined:[]}})
      if (plan.preview.provenanceIssues.length || (task && !plan.preview.text)) conflict()
      if (this.previews.size >= 6) this.previews.delete(this.previews.keys().next().value!)
      this.previews.set(plan.reviewId,plan)
      return {token:plan.reviewId, preview:plan.preview}
    } else if (action === 'commit') {
      const input = note.extend({token:id}).parse(body)
      const plan = this.previews.get(input.token)
      if (!plan || plan.createdAt < Date.now()-600000) conflict()
      const records=plan.taskRun?.collaboration?.explicitInstructions.filter(i=>i.kind==='skill')??[]
      if(records.length){
        const skills=await selectedSkills(store,plan.taskRun!.project,records.map(i=>i.instructionId))
        if(records.some(r=>!skills.some(skill=>skill.id===r.instructionId&&instructionConfigDigest(skill)===r.configDigest)))conflict()
      }
      const result = commitCombinedReview(s,plan,input)
      store.changes.notify('attention')
      return result
    } else conflict()
    return {}
  }
}
