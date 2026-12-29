import { tr } from '../../i18n/index.ts'
import { splitHandoff } from '../../../shared/continuations.ts'
import { proposalApproval } from '../../../shared/proposal.ts'
import type { RunEvent, RunState } from '../../../shared/contracts.ts'

export type RecordData = Record<string, unknown>
export const details = (value: unknown): RecordData => value && typeof value === 'object' ? value as RecordData : {}
export const textOf = (value: unknown) => typeof value === 'string' ? value : ''
export const readable = (value: string) => value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')

type Boundary = { offset: number; at: string; tool?: boolean }
type Stream = { starts: Boundary[]; lastAt: string; final?: number }

export type Frame = { stream?: Stream; id: number; kind: RunEvent['kind'] | 'cursor_plan'; title: string; data: RecordData; text?: string; occurrences?: number; segment?: 'progress' | 'reply' }

export function cursorPlanApproval(event: RunEvent, seen?: ReadonlySet<string>) {
  if (event.kind !== 'state') return undefined
  return (event.data as RunState).pending?.find(item => !seen?.has(item.id) && proposalApproval(item))
}

function sensitiveAccess(frame: Frame) {
  return frame.kind === 'system' && frame.title === 'sensitive_access'
}

export function transcriptMessages(frames: Frame[]) {
  const firstByMessage = new Map<string, number>()
  const grouped: Frame[] = []
  for (const frame of frames) {
    if (frame.kind === 'agent_item' || frame.kind === 'test_output') continue
    if (sensitiveAccess(frame)) {
      grouped.push(frame)
      continue
    }
    const key = JSON.stringify([frame.kind, frame.title, frame.text ?? '', frame.kind === 'test_result' ? frame.data.code : undefined,
      frame.kind === 'system' ? [frame.data.detail, frame.data.fields] : undefined])
    const firstIndex = firstByMessage.get(key)
    if (firstIndex === undefined) {
      firstByMessage.set(key, grouped.length)
      grouped.push(frame)
    } else {
      const first = grouped[firstIndex]
      grouped[firstIndex] = { ...first, occurrences: (first.occurrences ?? 1) + 1 }
    }
  }
  return grouped
}

const ignoredAcpUpdates = new Set([
  'available_commands_update', 'current_mode_update', 'config_option_update',
  'session_info_update', 'user_message_chunk', 'usage_update',
])

const planEventNames = new Set(['plan', 'turn/plan/updated', 'cursor/update_todos'])
const automaticApprovalNames = new Set(['自动允许授权', '自动拒绝授权'])

function chunkText(data: RecordData) {
  return textOf(details(data.content).text) || textOf(data.text) || textOf(data.delta)
}

function mergeItemData(previous: RecordData, next: RecordData): RecordData {
  const merged: RecordData = { ...previous }
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue
    if (typeof value === 'string' && !value && typeof previous[key] === 'string' && previous[key]) continue
    if (Array.isArray(value) && !value.length && Array.isArray(previous[key]) && previous[key].length) continue
    merged[key] = value
  }
  if (previous.sessionUpdate === 'tool_call' && next.sessionUpdate === 'tool_call_update') {
    merged.sessionUpdate = 'tool_call'
  }
  return merged
}

function plainProse(block: string) {
  const prose = block.replace(/`[^`]*`/g, 'code')
  return !block.includes('``') && !prose.includes('`') && !/[\r\n]/.test(block) && !/[*_~<>[\]#|\\]/.test(prose) && !/^(?: {4}|\t| *[-+] | *\d+[.)] )/.test(block)
}

// Only infer pauses within plain prose. A tool boundary starts a new ACP message.
// A live turn shows even its first update as progress so later rows extend the same block.
export function progressParts({ text = '', stream }: Frame, live = false) {
  if (!stream || stream.final === 0 || (stream.starts.length === 1 && stream.final === undefined && !live)) return
  const end = stream.final ?? text.length
  const starts = stream.starts.filter(item => item.offset < end)
  const rows: { at: string; offset: number; text: string }[] = []
  for (let i = 0; i < starts.length;) {
    let next = i + 1
    while (next < starts.length && !starts[next].tool) next++
    const limit = starts[next]?.offset ?? end
    const plain = plainProse(text.slice(starts[i].offset, limit))
    let offset = starts[i].offset
    let at = starts[i].at
    let ticks = 0
    for (let j = i + 1; plain && j < next; j++) {
      ticks += text.slice(starts[j - 1].offset, starts[j].offset).split('`').length - 1
      if (ticks % 2) continue
      rows.push({ offset, at, text: text.slice(offset, starts[j].offset) })
      offset = starts[j].offset
      at = starts[j].at
    }
    rows.push({ offset, at, text: text.slice(offset, limit) })
    i = next
  }
  if (rows.length < 2 && stream.final === undefined && !live) return
  return { rows, progress: text.slice(0, end), reply: text.slice(end) }
}

const approvalFrame = (frame: Frame) => frame.kind === 'system' && automaticApprovalNames.has(frame.title)

// While a turn is live, a formatted block after the last tool call is most likely the reply being written.
function replyOffset({ text = '', stream }: Frame, live: boolean) {
  if (!stream) return undefined
  if (stream.final !== undefined) return stream.final
  if (!live) return undefined
  const offset = stream.starts.findLast(item => item.tool)?.offset ?? 0
  return plainProse(text.slice(offset).trim()) ? undefined : offset
}

// Approvals arriving mid-turn do not break the agent text, so they sit after the whole message.
// Keep progress in place and move the reply after those approvals, so it does not jump when the turn settles.
export function placeReplies(frames: Frame[], liveId?: number): Frame[] {
  const placed: Frame[] = []
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]
    const offset = frame.kind === 'agent_text' && frame.text ? replyOffset(frame, frame.id === liveId) : undefined
    if (offset === undefined || offset >= frame.text!.length) {
      placed.push(frame)
      continue
    }
    if (offset > 0) placed.push({ ...frame, text: frame.text!.slice(0, offset), stream: { ...frame.stream!, final: offset }, segment: 'progress', occurrences: undefined })
    while (i + 1 < frames.length && approvalFrame(frames[i + 1])) placed.push(frames[++i])
    placed.push({ ...frame, text: frame.text!.slice(offset), stream: undefined, segment: 'reply' })
  }
  return placed
}

export type ApprovalDetail = { detail: string; fields: { label: string; value: string; code: boolean }[] }

export function approvalDetail(frame: Frame): ApprovalDetail | undefined {
  if (!approvalFrame(frame)) return undefined
  const detail = textOf(frame.data.detail)
  const fields = (Array.isArray(frame.data.fields) ? frame.data.fields : []).map(details).flatMap(field =>
    textOf(field.label) && textOf(field.value) ? [{ label: textOf(field.label), value: textOf(field.value), code: field.code === true }] : [])
  return detail || fields.length ? { detail, fields } : undefined
}

const foldableSystemTitles = new Set(['连接 Agent', '连接 API', '等待 Agent 会话响应', '收到 Agent 历史回放'])
const stageStartTitle = '阶段开始'

function systemOutcome(frame: Frame) {
  if (frame.kind !== 'system' || !frame.title.startsWith('Agent 会话请求')) return undefined
  return frame.title.slice('Agent 会话请求'.length)
}

function stageStartFrame(frame: Frame) {
  return frame.kind === 'system' && frame.title === stageStartTitle
}

// Older approval logs only carry a generic title, so folding them would hide nothing worth expanding.
function foldableSystemFrame(frame: Frame) {
  if (frame.kind !== 'system') return false
  if (frame.title === '自动允许授权') return !!approvalDetail(frame)
  return foldableSystemTitles.has(frame.title) || systemOutcome(frame) !== undefined
}

export type SystemLogKind = 'approval' | 'sensitive'

export type SystemLogView =
  | { kind: 'system-log'; key: string; frames: Frame[]; abnormal: boolean; logKind?: SystemLogKind }
  | { kind: 'frame'; frame: Frame }

export function groupSystemLogs(frames: Frame[]): SystemLogView[] {
  const views: SystemLogView[] = []
  for (const frame of frames) {
    const stageStart = stageStartFrame(frame)
    const sensitive = sensitiveAccess(frame)
    if (!stageStart && !sensitive && !foldableSystemFrame(frame)) {
      views.push({ kind: 'frame', frame })
      continue
    }
    const previous = views.at(-1)
    const first = previous?.kind === 'system-log' && previous.frames[0]
    const compatible = first && (sensitive
      ? sensitiveAccess(first) && !!frame.data.requestId && first.data.requestId === frame.data.requestId
      : !sensitiveAccess(first))
    if (!stageStart && compatible && previous?.kind === 'system-log') previous.frames.push(frame)
    else views.push({ kind: 'system-log', key: `system-log-${frame.id}`, frames: [frame], abnormal: false })
  }
  return views.map(view => {
    if (view.kind !== 'system-log') return view
    // A stage start without connection logs reads better as a plain notice than as a one-item fold.
    if (view.frames.length === 1 && stageStartFrame(view.frames[0])) return { kind: 'frame', frame: view.frames[0] }
    if (view.frames.some(sensitiveAccess)) view.logKind = 'sensitive'
    else if (view.frames.some(frame => frame.kind === 'system' && automaticApprovalNames.has(frame.title))) view.logKind = 'approval'
    view.abnormal = view.frames.some(frame => {
      const outcome = systemOutcome(frame)
      return outcome !== undefined && outcome !== '已响应'
    })
    return view
  })
}

export type SystemLogSummary = {
  stage?: string
  engine?: string
  outcome?: string
  elapsedMs?: number
  historyUpdates?: number
  waiting: boolean
  approvals: number
}

export function systemLogSummary(frames: Frame[]): SystemLogSummary {
  let stage = ''
  let engine = ''
  let outcome: string | undefined
  let elapsedMs: number | undefined
  let historyUpdates: number | undefined
  let waiting = false
  let approvals = 0
  for (const frame of frames) {
    if (frame.kind !== 'system') continue
    if (frame.title === stageStartTitle) stage = frame.text ?? stage
    else if (frame.title === '连接 Agent' || frame.title === '连接 API') engine = frame.text ?? engine
    else if (frame.title === '等待 Agent 会话响应') waiting = true
    else if (frame.title === '自动允许授权') approvals += frame.occurrences ?? 1
    else {
      const next = systemOutcome(frame)
      if (next === undefined) continue
      outcome = next
      waiting = false
      if (typeof frame.data.elapsedMs === 'number') elapsedMs = frame.data.elapsedMs
      if (typeof frame.data.historyUpdates === 'number') historyUpdates = frame.data.historyUpdates
    }
  }
  return {
    ...(stage && { stage }),
    ...(engine && { engine }),
    ...(outcome !== undefined && { outcome }),
    ...(elapsedMs !== undefined && { elapsedMs }),
    ...(historyUpdates !== undefined && { historyUpdates }),
    waiting,
    approvals,
  }
}

export function createTimeline() {
  const frames: Frame[] = []
  const messages = new Map<unknown, Frame>()
  const tools = new Map<unknown, Frame>()
  const snapshots = new Map<string, Frame>()
  const planApprovals = new Set<string>()
  let lastTurnSeq = -Infinity
  const copies = new WeakMap<Frame, Frame>()
  let snapshot: Frame[] = []
  let dirty = false
  let adjacent: Frame | undefined
  let acp: Frame | undefined

  function push(frame: Frame) {
    frames.push(frame)
    if (frame.kind !== 'system' || !automaticApprovalNames.has(frame.title)) adjacent = frame
    dirty = true
  }

  function update(frame: Frame, changes: Partial<Frame>) {
    Object.assign(frame, changes)
    copies.delete(frame)
    dirty = true
  }

  function append(event: RunEvent) {
    if (event.kind === 'state') {
      const plan = cursorPlanApproval(event, planApprovals)
      if (plan) {
        planApprovals.add(plan.id)
        push({ id: event.seq, kind: 'cursor_plan', title: plan.title, text: plan.detail, data: {} })
      }
      return
    }
    if (event.kind === 'turn') {
      if (event.name === 'started' || event.name === 'finished') lastTurnSeq = event.seq
      if (event.name === 'started') planApprovals.clear()
      if (event.name === 'finished' && acp?.stream && acp.text) {
        const reply = textOf(details(event.data).text).trim()
        const lastTool = acp.stream.starts.findLast(item => item.tool)
        if (reply) {
          // Older logs have no tool markers. Only separate a verified final suffix,
          // accounting for the handoff removed when the turn was saved.
          let final = lastTool?.offset ?? 0
          if (!lastTool) {
            const body = acp.text.trimEnd()
            const normalized = splitHandoff(body).text.trim()
            if (normalized !== reply && normalized.endsWith(reply)) {
              const prefix = normalized.slice(0, -reply.length)
              const index = body.indexOf(prefix)
              if (index >= 0) final = index + prefix.length
            }
          }
          update(acp, { stream: { ...acp.stream, final } })
        }
      }
      acp = undefined
      return
    }
    const data = details(event.data)
    const last = frames.at(-1)
    if (event.kind === 'agent_text') {
      const sameMessage = adjacent?.kind === 'agent_text' && adjacent.id > lastTurnSeq && adjacent.data.id === data.id
      const previous = data.replace ? messages.get(data.id) : sameMessage ? adjacent : undefined
      if (previous && data.replace) update(previous, { text: textOf(data.text), data })
      else if (previous) {
        const text = previous.text ?? ''
        const delta = textOf(data.text)
        const stream = previous.stream
        if (stream && delta) {
          const tool = data.afterTool === true
          const pause = Date.parse(event.at) - Date.parse(stream.lastAt) >= 5000
          const split = tool || (pause && /[。！？.!?]\s*$/.test(text) && !delta.startsWith('\n'))
          const starts = split ? [...stream.starts, { offset: text.length, at: event.at, tool }] : stream.starts
          update(previous, { text: text + delta, stream: { starts, lastAt: event.at } })
        } else update(previous, { text: text + delta })
      }
      else {
        const frame: Frame = { id: event.seq, kind: event.kind, title: 'Agent', data, text: textOf(data.text) }
        if (event.name === 'agent_message_chunk') {
          frame.stream = { starts: [{ offset: 0, at: event.at }], lastAt: event.at }
          acp = frame
        }
        messages.set(data.id, frame)
        push(frame)
      }
    } else if (event.kind === 'agent_item') {
      const subtype = textOf(data.type ?? data.sessionUpdate) || event.name
      if (ignoredAcpUpdates.has(subtype)) return

      if (subtype === 'agent_thought_chunk') {
        const delta = chunkText(data)
        if (!delta) return
        if (last?.kind === 'agent_item' && last.title === 'agent_thought_chunk') {
          update(last, { text: (last.text ?? '') + delta })
        } else {
          push({ id: event.seq, kind: event.kind, title: 'agent_thought_chunk', data, text: delta })
        }
        return
      }

      const toolId = data.id ?? data.toolCallId
      if (['item/started', 'item/completed', 'tool_call', 'tool_call_update'].includes(event.name) && toolId != null) {
        const previous = tools.get(toolId)
        if (previous) {
          update(previous, { data: mergeItemData(previous.data, data),
            title: previous.title.includes('/outputDelta') ? event.name : previous.title })
        } else {
          const frame = { id: event.seq, kind: event.kind, title: event.name, data }
          tools.set(toolId, frame)
          push(frame)
        }
      } else if (event.name.includes('/outputDelta') && data.itemId != null) {
        const delta = textOf(data.delta)
        const previous = tools.get(data.itemId)
        if (previous) {
          update(previous, { text: (previous.text ?? '') + delta })
        } else {
          const type = event.name.includes('fileChange') ? 'fileChange' : 'commandExecution'
          const frame: Frame = { id: event.seq, kind: event.kind, title: event.name, data: { id: data.itemId, type }, text: delta }
          tools.set(data.itemId, frame)
          push(frame)
        }
      } else if (planEventNames.has(subtype) || subtype === 'turn/diff/updated') {
        const key = subtype === 'turn/diff/updated' ? 'diff' : 'plan'
        const previous = snapshots.get(key)
        if (previous) {
          update(previous, { title: event.name, data })
        } else {
          const frame = { id: event.seq, kind: event.kind, title: event.name, data }
          snapshots.set(key, frame)
          push(frame)
        }
      } else {
        push({ id: event.seq, kind: event.kind, title: event.name, data })
      }
    } else if (event.kind === 'test_output' && last?.kind === 'test_output' && last.title === event.name) {
      update(last, { text: (last.text ?? '') + textOf(data.text) })
    } else if (event.kind === 'system' && data.method === 'session/load' && event.name.startsWith('Agent 会话请求')
      && typeof data.elapsedMs === 'number' && typeof data.historyUpdates === 'number') {
      const lastUpdate = typeof data.lastUpdateMs === 'number' ? tr('run.lastReplay', { seconds: (data.lastUpdateMs / 1000).toFixed(2) }) : ''
      const text = tr('run.sessionReplay', { seconds: (data.elapsedMs / 1000).toFixed(2), count: data.historyUpdates, last: lastUpdate })
      push({ id: event.seq, kind: event.kind, title: event.name, text,
        data: { method: data.method, provider: data.provider, timeoutMs: data.timeoutMs, elapsedMs: data.elapsedMs,
          historyUpdates: data.historyUpdates, lastUpdateMs: data.lastUpdateMs, text } })
    } else if (!['native', 'state'].includes(event.kind)) {
      push({ id: event.seq, kind: event.kind, title: event.name, data, text: textOf(data.text) })
    }
  }
  function read() {
    if (!dirty) return snapshot
    snapshot = frames.map(frame => {
      const existing = copies.get(frame)
      if (existing) return existing
      const copy = { ...frame }
      copies.set(frame, copy)
      return copy
    })
    dirty = false
    return snapshot
  }

  return { append, read }
}

export function timeline(events: RunEvent[]) {
  const projection = createTimeline()
  for (const event of events) projection.append(event)
  return projection.read()
}
