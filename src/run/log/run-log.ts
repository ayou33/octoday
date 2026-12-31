import { recentActivity } from './execution-activity.ts'
import type { ActivityFact } from './execution-activity.ts'
import type { RunEvent } from '../../../shared/contracts.ts'
import { createTimeline, cursorPlanApproval, details, textOf } from './run-text.ts'

type RawChunk = { previous?: RawChunk; events: RunEvent[] }
export type LogInput = { text: string; goal: boolean }
const makeBucket = () => ({ timeline: createTimeline(), raw: undefined as RawChunk | undefined, input: undefined as LogInput | undefined })
type Bucket = ReturnType<typeof makeBucket>
export type RunActivity = 'thinking' | 'output' | 'executing'
type Stage = { recent: ActivityFact[]; all: Bucket; active?: { seq: number; log: Bucket }; latestTurn?: RunEvent; firstInput?: RunEvent; activity?: RunActivity; checks: Map<string, string> }

function turnInput(event: RunEvent): LogInput | undefined {
  const data = details(event.data)
  const text = textOf(data.text)
  return text ? { text, goal: data.followup === undefined } : undefined
}

function activityFromEvent(event: RunEvent): RunActivity | undefined {
  if (event.kind === 'agent_text' && textOf(details(event.data).text)) return 'output'
  if (event.kind !== 'agent_item') return
  if (event.name === 'agent_thought_chunk') return 'thinking'
  if (event.name === 'item/started') return details(event.data).type === 'reasoning' ? 'thinking' : 'executing'
  if (event.name === 'tool_call' || event.name === 'tool_call_update' || event.name.endsWith('/outputDelta')) return 'executing'
}

export function stageLogKey(stage: number, attempt: number) { return `stage:${stage}:${attempt}` }
export function turnLogKey(seq: number) { return `turn:${seq}` }

export function rawLogEvents(chunk?: RawChunk) {
  const chunks: RunEvent[][] = []
  for (let current = chunk; current; current = current.previous) chunks.push(current.events)
  return chunks.reverse().flat()
}

export function createRunLog() {
  const stages = new Map<string, Stage>()
  const logs = new Map<string, { frames: ReturnType<Bucket['timeline']['read']>; raw?: RawChunk; latestTurn?: RunEvent; firstInput?: RunEvent; activity?: RunActivity; recent?: ActivityFact[]; checkingSince?: string; input?: LogInput }>()
  let turnRevision: number | undefined

  function append(events: RunEvent[]) {
    const changed = new Map<string, { bucket: Bucket; raw: RunEvent[]; stage?: Stage }>()
    function add(key: string, bucket: Bucket, event: RunEvent, stage?: Stage) {
      let update = changed.get(key)
      if (!update) {
        update = { bucket, raw: [], stage }
        changed.set(key, update)
      }
      if (event.kind === 'native') update.raw.push(event)
      else if (event.kind !== 'system' || event.name !== 'permission_check_status') bucket.timeline.append(event)
    }
    for (const event of events) {
      if (event.kind === 'state' && !cursorPlanApproval(event)) continue
      const key = stageLogKey(event.stageIndex, event.attempt)
      let stage = stages.get(key)
      if (!stage) {
        stage = { recent: [], all: makeBucket(), checks: new Map() }
        stages.set(key, stage)
      }
      if (event.kind === 'input' && event.name !== '补充消息') stage.firstInput ??= event
      add(key, stage.all, event, stage)
      if (event.kind === 'turn') {
        stage.checks.clear()
        stage.recent = []
        turnRevision = event.seq
        if (event.name === 'started') {
          stage.latestTurn = event
          const input = turnInput(event)
          stage.all.input ??= input
          const log = makeBucket()
          log.input = input
          stage.active = { seq: event.seq, log }
          stage.activity = 'thinking'
          add(turnLogKey(event.seq), log, event, stage)
          continue
        }
        if (event.name === 'finished') {
          stage.latestTurn = event
          if (Number(details(event.data).turn) === stage.active?.seq) {
            add(turnLogKey(stage.active.seq), stage.active.log, event)
            stage.active = undefined
            stage.activity = undefined
          }
          continue
        }
      }
      if (stage.active) {
        const { toolCallId, status } = details(event.data)
        if (typeof toolCallId === 'string') {
          if (event.kind === 'system' && event.name === 'permission_check_status') {
            if (status === 'checking' && !stage.checks.has(toolCallId)) stage.checks.set(toolCallId, event.at)
            if (status === 'done') stage.checks.delete(toolCallId)
          } else if (event.kind === 'agent_item' && (status === 'completed' || status === 'failed')) {
            stage.checks.delete(toolCallId)
          }
        }
        stage.recent = recentActivity(stage.recent, event)
        stage.activity = activityFromEvent(event) ?? stage.activity
        add(turnLogKey(stage.active.seq), stage.active.log, event)
      }
    }
    for (const [key, { bucket, raw, stage }] of changed) {
      if (raw.length) bucket.raw = { previous: bucket.raw, events: raw }
      logs.set(key, { frames: bucket.timeline.read(), raw: bucket.raw, latestTurn: stage?.latestTurn,
        recent: stage?.recent, checkingSince: stage?.checks.values().next().value,
        firstInput: stage?.firstInput, activity: stage?.activity, input: bucket.input })
    }
    return { logs: new Map(logs), turnRevision }
  }

  return { append }
}

export type RunLog = ReturnType<ReturnType<typeof createRunLog>['append']>
