export const progressActions = ['start','update','deliver','feedback','complete','close'] as const
export type ProgressAction = typeof progressActions[number]
export type ProgressState = 'accepted'|'processing'|'awaiting_verification'|'needs_followup'|'completed'|'closed'
export type ProgressEvent = {
  revision:number
  round:number
  state:ProgressState
  action:ProgressAction
  note:string
  instructions:string
  links:string[]
  attachmentIds:string[]
  source?:{id:string;title:string;stage:number;attempt:number}
  at:number
}
export const isFinished=(state:string)=>state==='completed'||state==='closed'

export function nextProgress(state:ProgressState,action:ProgressAction): ProgressState | undefined {
  if(isFinished(state))return
  if(action==='close')return 'closed'
  if(state==='awaiting_verification'){
    if(action==='feedback')return 'needs_followup'
    if(action==='complete')return 'completed'
    return
  }
  if(action==='deliver')return 'awaiting_verification'
  if(action==='start' && state!=='processing')return 'processing'
  if(action==='update')return state
}

export function phaseKey(state:ProgressState){
  return state==='needs_followup'?'needsFollowup':state==='awaiting_verification'?'awaitingVerification':state
}
