import type { RunEvent } from '../../../shared/contracts.ts'
import { details, textOf } from './run-text.ts'

type ActivityKind = 'read' | 'edit' | 'command' | 'tool' | 'thinking' | 'output'
export type ActivityFact = {
  kind: ActivityKind
  state: 'seen' | 'completed' | 'failed'
  at: string
  seq: number
}

// Project only typed events. Never retain tool arguments, titles or model text here.
export function recentActivity(previous: ActivityFact[], event: RunEvent): ActivityFact[] {
  if (event.kind !== 'agent_item' && event.kind !== 'agent_text') return previous
  if (event.seq <= (previous[0]?.seq ?? -1)) return previous
  const data = details(event.data)
  let kind: ActivityKind
  if (event.kind === 'agent_text' && textOf(data.text)) kind = 'output'
  else if (event.kind !== 'agent_item') return previous
  else if (event.name === 'agent_thought_chunk') kind = 'thinking'
  else if (event.name === 'tool_call' || event.name === 'tool_call_update') {
    kind = data.kind === 'read' || data.kind === 'edit' ? data.kind : data.kind === 'execute' ? 'command' : 'tool'
  } else if (event.name === 'item/started' || event.name === 'item/completed') {
    if (data.type === 'reasoning') kind = 'thinking'
    else if (data.type === 'commandExecution') kind = 'command'
    else if (data.type === 'fileChange') kind = 'edit'
    else if (data.type === 'mcpToolCall') kind = 'tool'
    else return previous
  } else return previous
  const state = data.status === 'failed' ? 'failed' : data.status === 'completed' ? 'completed' : 'seen'
  const merge = previous[0]?.kind === kind && previous[0].state === state
  return [{ kind, state, at: event.at, seq: event.seq }, ...previous.slice(merge ? 1 : 0, 4)]
}
