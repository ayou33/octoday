import type { Run, RunEvent } from '../../../shared/contracts.ts'

export function sampleRun(id = 'task'): Run {
  const date = new Date(0).toISOString()
  return { id, title: 'example', project: { id: 'p', name: 'example', description: '',
    directory: process.cwd(), testCommand: null }, brief: '', templateName: '', stages: [], resources: [],
    accounts: [], status: 'running', stageIndex: 0, attempts: [], pending: [], createdAt: date, updatedAt: date, started: true }
}

export function event(seq: number, name: string, data: unknown, kind: RunEvent['kind'] = 'agent_item'): RunEvent {
  return { seq, stageIndex: 0, attempt: 1, at: new Date(seq * 1000).toISOString(), kind, name, data }
}

export const acp = [
  event(1, 'tool_call', { toolCallId: 'a', kind: 'read', status: 'pending', title: 'Read private/example' }),
  event(3, 'tool_call_update', { toolCallId: 'a', status: 'in_progress' }),
  event(4, 'tool_call_update', { toolCallId: 'a', rawOutput: 'private' }),
  event(5, 'tool_call_update', { toolCallId: 'a', status: 'completed' }),
]

export const api = [
  event(1, 'tool_call', { id: 'private', title: 'read_file private/example', status: 'in_progress' }),
  event(2, 'tool_call_update', { id: 'private', title: 'read_file private/example', status: 'failed', error: 'private' }),
]

export const codex = [
  event(1, 'item/started', { id: 'cmd', type: 'commandExecution', command: 'private' }),
  event(2, 'item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'private' }),
  event(3, 'item/completed', { id: 'cmd', type: 'commandExecution', status: 'completed', aggregatedOutput: 'private' }),
]
