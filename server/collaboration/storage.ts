import { statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CollaborationService } from './service.ts'
import { setMeta } from './schema.ts'
import type { CollaborationStorageUsageData } from '../../shared/collaboration.ts'

// Group by attachment, not version. Any surviving request protects the shared bytes.
function eligible(db:DatabaseSync, now:number, early:boolean) {
  return db.prepare(`WITH refs AS (
    SELECT j.value AS attachment, r.id, r.retention_started_at
    FROM collab_attachment_refs v JOIN collab_requests r ON r.id=v.request_id, json_each(v.attachment_ids_json) j
  )
  SELECT a.id,a.bytes,a.reserved_bytes,a.state,a.expires_at,group_concat(DISTINCT refs.id) AS requests
  FROM collab_attachments a LEFT JOIN refs ON refs.attachment=a.id
  WHERE a.expires_at IS NOT NULL AND (a.expires_at<=? OR (?=1 AND a.state='committed'))
  GROUP BY a.id HAVING SUM(CASE WHEN refs.id IS NOT NULL AND refs.retention_started_at IS NULL THEN 1 ELSE 0 END)=0
  ORDER BY a.id LIMIT 100`).all(now,Number(early))
}

function preview(db:DatabaseSync,now:number,early:boolean) {
  const rows=eligible(db,now,early)
  const ids=new Set(rows.flatMap(row=>String(row.requests??'').split(',').filter(Boolean)))
  const requests=[...ids].map(id=>{
    const row=db.prepare('SELECT title,version FROM collab_request_versions WHERE request_id=? ORDER BY version DESC LIMIT 1').get(id)!
    return {id,title:String(row.title),version:Number(row.version)}
  })
  const token=createHash('sha256').update(JSON.stringify({rows,requests})).digest('hex')
  const bytes=rows.reduce((sum,row)=>sum+Number(row.bytes)+Number(row.reserved_bytes),0)
  return {token,requests,bytes,rows}
}

export function cleanBatch(db:DatabaseSync,now:number,token?:string) {
  const batch=preview(db,now,token!==undefined)
  if(token!==undefined && batch.token!==token)return undefined
  const ids=new Set(batch.rows.map(r=>String(r.id)))
  for(const request of batch.requests){
    for(const event of db.prepare('SELECT revision,attachment_ids_json FROM collab_progress_events WHERE request_id=?').all(request.id)){
      const before=JSON.parse(String(event.attachment_ids_json)) as string[]
      const after=before.filter(id=>!ids.has(id))
      if(after.length!==before.length)db.prepare('UPDATE collab_progress_events SET attachment_ids_json=? WHERE request_id=? AND revision=?').run(JSON.stringify(after),request.id,event.revision)
    }
    for(const version of db.prepare('SELECT version,attachment_ids_json FROM collab_request_versions WHERE request_id=?').all(request.id)){
      const before=JSON.parse(String(version.attachment_ids_json)) as string[]
      const after=before.filter(id=>!ids.has(id))
      if(after.length===before.length)continue
      db.prepare('UPDATE collab_request_versions SET attachment_ids_json=? WHERE request_id=? AND version=?').run(JSON.stringify(after),request.id,version.version)
      setMeta(db,'cleaned:'+request.id+':'+version.version,String(now))
    }
  }
  for(const id of ids)db.prepare('DELETE FROM collab_attachments WHERE id=?').run(id)
  return {deleted:ids.size,freedBytes:batch.bytes}
}

export function usage(service:CollaborationService): CollaborationStorageUsageData {
  const {db,defaults,store}=service
  const {token,requests,bytes}=preview(db,service.now(),true)
  const collected=db.prepare(`SELECT COALESCE(SUM(bytes),0) AS bytes FROM collab_attachments WHERE id IN (
    SELECT j.value FROM collab_attachment_refs v JOIN collab_requests r ON r.id=v.request_id, json_each(v.attachment_ids_json) j
    WHERE r.status IN ('approved','collected'))`).get()!
  return {token,requests,bytes,collected:Number(collected.bytes),used:service.quotaUsage().global,
    database:statSync(join(store.dataDirectory,'workbench.sqlite')).size,
    globalLimit:defaults.globalQuotaBytes,guestLimit:defaults.guestQuotaBytes,days:defaults.requestRetentionMs/86400000,
    guests:service.listGuests().map(g=>({id:g.id,name:g.name,bytes:service.quotaUsage(g.id).guest!}))}
}
