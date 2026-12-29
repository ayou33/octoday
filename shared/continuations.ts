import type { Executor, Run } from './contracts.ts'
import { isApiExecutor } from './contracts.ts'
import { isPolicyBlock } from './result-blocker.ts'

export function sameSessionEngine(previous: Executor, engine: Executor) {
  return !isApiExecutor(engine) && !isApiExecutor(previous) && engine.id === previous.id && engine.provider === previous.provider
    && engine.executable === previous.executable && engine.model === previous.model && engine.mode === previous.mode
    // A resumed session can retain an explicit level when the new request omits it.
    && (!previous.effort || !!engine.effort)
}

export const continuationModes = ['auto', 'resume', 'handoff', 'fork'] as const
export type ContinuationMode = typeof continuationModes[number]
export type SessionContextUsage =
  | { source: 'reported'; used: number; limit?: number }
  | { source: 'estimated'; used: number }
  | { source: 'unavailable' }

export const continuationLabels: Record<ContinuationMode, string> = {
  auto: '自动选择', resume: '继续当前会话', handoff: '用交接摘要开启新会话', fork: '从此轮创建分支',
}

export function handoffRetrySource(run: Run) {
  if (run.status !== 'failed' || run.stageIndex !== 0 || run.continuation?.mode !== 'resume') return
  const attempt = run.attempts[0]?.at(-1)
  if (attempt?.status === 'failed' && !attempt.sessionId) return run.continuation
}

export function sessionFrom(run: Run) {
  for (let index = run.stages.length - 1; index >= 0; index--) {
    const stage = run.stages[index]
    const attempt = run.attempts[index]?.findLast(item => item.status === 'succeeded' && item.sessionId)
    if (stage.kind === 'agent' && stage.engine && attempt) return { index, stage, engine: stage.engine, attempt }
  }
}

export function interruptedSession(run: Run) {
  if (run.status !== 'interrupted') return
  const index = run.stageIndex
  const stage = run.stages[index]
  const attempt = run.attempts[index]?.at(-1)
  if (stage?.kind === 'agent' && stage.engine && attempt?.sessionId
    && (attempt.status === 'interrupted' || attempt.status === 'succeeded')) return { index, stage, engine: stage.engine, attempt }
}

export function stoppedSession(run: Run) {
  if (run.status !== 'stopped') return
  const index = run.stageIndex
  const stage = run.stages[index]
  const attempt = run.attempts[index]?.at(-1)
  if (stage?.kind === 'agent' && stage.engine && attempt?.sessionId
    && (attempt.status === 'stopped' || attempt.status === 'succeeded')) return { index, stage, engine: stage.engine, attempt }
}

export function continuationSession(run: Run) {
  if (isPolicyBlock(run.attempts[run.stageIndex]?.at(-1)?.output)) return
  if (run.status === 'interrupted') return interruptedSession(run)
  if (run.status === 'stopped') return stoppedSession(run) ?? sessionFrom(run)
  return sessionFrom(run)
}

// A failed attempt with a recorded local session can retry by continuing it.
export function retryGuidanceTarget(run: Run) {
  const stage = run.stages[run.stageIndex]
  if (stage?.kind !== 'agent' || !stage.engine) return
  return run.attempts[run.stageIndex]?.at(-1)?.number
}

export function continueRetrySource(run: Run) {
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  if (!stage || stage.kind !== 'agent' || !stage.engine || isApiExecutor(stage.engine) || stage.promptOverride) return
  if (!attempt?.sessionId || !['failed', 'stopped', 'interrupted'].includes(attempt.status) ||
    isPolicyBlock(attempt.output)) return
  return { index: run.stageIndex, stage, engine: stage.engine, attempt }
}

export type Handoff = { changes: string; constraints: string; files: string; verification: string }
export type ContextStamp = { id: string; label: string; digest: string }

function handoffField(value: unknown) {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.join('、')
}

export function splitHandoff(text: string): { text: string; handoff?: Handoff } {
  let handoff: Handoff | undefined
  const body = text.replace(/<(octoday-handoff|front-day-handoff)>\s*([\s\S]*?)\s*<\/\1>/gi, (block, _tag: string, json: string) => {
    try {
      const payload = json.trim().replace(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i, '$1')
      const parsed = JSON.parse(payload) as Record<string, unknown>
      const changes = handoffField(parsed.changes)
      const constraints = handoffField(parsed.constraints)
      const files = handoffField(parsed.files)
      const verification = handoffField(parsed.verification)
      if (changes === undefined || constraints === undefined || files === undefined || verification === undefined) return block
      handoff = { changes, constraints, files, verification }
      return '\n\n'
    } catch { return block }
  })
  return handoff ? { text: body.trim(), handoff } : { text }
}
