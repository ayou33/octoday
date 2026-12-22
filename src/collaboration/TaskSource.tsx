import { useEffect, useState } from 'react'
import { request } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { tr } from '../i18n/index.ts'
import type { ProgressState } from '../../shared/collaboration-progress.ts'
import { phaseKey, isFinished } from '../../shared/collaboration-progress.ts'

export function TaskSource({id,project,iteration}:{id:string;project:string;iteration:string}){
  const [source,setSource]=useState<{id:string;phase:ProgressState}|null>(null)
  useEffect(()=>pollVisible(async signal=>{
    try {
      const value=await request<typeof source>('/collaboration/source?taskId='+encodeURIComponent(id),'GET',undefined,signal)
      if(!signal.aborted)setSource(value)
    } catch {
      if(!signal.aborted)setSource(null)
    }
  },0,30000,['attention']),[id])
  if(!source)return null
  const label=isFinished(source.phase)||source.phase==='awaiting_verification'?tr('collaboration.sourceRequest'):tr('collaboration.verifyNow')
  return <a className="button compact" href={'#/projects/'+project+'/iterations/'+iteration+'?collaboration=requests&request='+encodeURIComponent(source.id)}>
    {label} · {tr(`guest.${phaseKey(source.phase)}`)}
  </a>
}
