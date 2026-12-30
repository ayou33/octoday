import { createHash } from 'node:crypto'
import { getMeta,setMeta } from './schema.ts'
import type { Dispatch, Run } from '../../shared/contracts.ts'
import { isFinished } from '../../shared/collaboration-progress.ts'
import type { Store } from '../storage/index.ts'
import { writableRequest } from './request-access.ts'
import { HttpError } from '../errors.ts'
import { collaborationTaskSourcePolicy } from './provenance.ts'

function stale():never { throw HttpError.coded(409,'continuation_source') }

// Follow descendants only. A link to a branch must not claim its siblings.
export function relatedRows(store:Store,id:string){
  return store.db.prepare(`WITH RECURSIVE linked(task) AS (
    SELECT target_id FROM collab_links WHERE kind='task' AND request_id=?
    UNION SELECT s.id FROM linked JOIN run_summaries s ON json_extract(s.json,'$.continuation.parentId')=linked.task
    JOIN collab_requests r ON r.id=? AND r.project_id=s.project_id AND r.iteration_id=s.iteration_id
    WHERE NOT EXISTS(SELECT 1 FROM collab_links l WHERE l.kind='task' AND l.target_id=s.id AND l.request_id<>?)
  ) SELECT task,s.id,s.archived,s.status,json_extract(s.json,'$.title') title,
    json_extract(s.json,'$.continuation.parentId') parent FROM linked LEFT JOIN run_summaries s ON s.id=task
    ORDER BY s.created_at,task`).all(id,id,id)
}

export function taskSource(store:Store,task:string){
  return store.db.prepare(`WITH RECURSIVE chain(id) AS (
    SELECT ? UNION SELECT json_extract(s.json,'$.continuation.parentId') FROM run_summaries s JOIN chain ON s.id=chain.id
  ) SELECT r.id,r.phase FROM chain JOIN collab_links l ON l.target_id=chain.id AND l.kind='task'
    JOIN collab_inbox r ON r.id=l.request_id JOIN run_summaries s ON s.id=? AND s.iteration_id=r.iteration_id AND s.project_id=r.project_id
    ORDER BY l.target_id=? DESC LIMIT 1`).get(task,task,task)
}

function bindDispatchLink(store:Store,input:Dispatch){
  const source=input.collaborationSource
  if(!source)return
  if(input.continuation?.implementation)stale()
  const check=()=>{
    const row=writableRequest(store,source.id)
    if(!row||row.status!=='approved'||isFinished(String(row.phase))||row.project_id!==input.projectId||
      row.iteration_id!==input.iterationId||row.revision!==source.revision)stale()
    if(input.continuation){
      const parent=store.getRun(input.continuation.parentId)
      if(row.phase!=='needs_followup'||!parent||parent.archivedAt||!['succeeded','interrupted','stopped'].includes(parent.status)||
        taskSource(store,parent.id)?.id!==source.id)stale()
    }
    return Number(row.current_version)
  }
  const key='dispatch:'+input.requestId
  const digest=createHash('sha256').update(JSON.stringify(input)).digest('hex')
  return {
    get origin(){return {requestId:source.id,version:check(),goalSources:[],explicitInstructions:[]}},
    replay(run:Run){
      if(run.collaboration?.requestId!==source.id||getMeta(store.db,key)!==digest)stale()
      return run
    },
    persist(run:Run){
      const version=check()
      setMeta(store.db,key,digest)
      if(run.project.id!==input.projectId||run.iteration?.id!==input.iterationId)stale()
      store.db.prepare("INSERT INTO collab_links VALUES (?,?,'task',?,?)").run(source.id,version,run.id,Date.now())
    }
  }
}

/** Dispatch binding plus the collaboration task source policy injected into the workflow. */
export const dispatchLink = Object.assign(bindDispatchLink, { sourcePolicy: collaborationTaskSourcePolicy })
