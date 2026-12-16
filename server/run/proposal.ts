import { createHash, randomUUID } from 'node:crypto'
import type { Attempt, Dispatch, Run } from '../../shared/contracts.ts'
import { implementationGoal, implementationInstruction, offeredProposal, proposalBody, proposalId } from '../../shared/proposal.ts'
import { HttpError } from '../errors.ts'
import { object, string } from '../rpc.ts'
import { changedWorkspaceFiles, workspaceContents } from './file-acceptance.ts'

export function planDigest(text: string) {
  return createHash('sha256').update(text.trim().replaceAll('\r\n', '\n')).digest('hex')
}

export function recordReplyPlan(run: Run, attempt: Attempt, turn: number, output: string) {
  if (run.templateName) return
  const body = proposalBody(output)
  const prior = attempt.proposal
  if (!body) {
    if (prior?.state === 'offered') delete attempt.proposal
    return
  }
  const digest = planDigest(body)
  if (prior?.digest === digest) return
  if (run.continuation?.proposalDigest === digest) {
    attempt.proposal = { id: run.continuation.proposalId ?? randomUUID(), turn, digest, state: 'executed' }
    return
  }
  attempt.proposal = { id: randomUUID(), turn, digest, state: 'offered' }
  delete attempt.proposalDecision
  delete attempt.proposalImplementation
  delete attempt.implementationError
}

export function checkImplementation(parent: Run, input: Dispatch) {
  const attempt = parent.attempts[parent.stageIndex].at(-1)
  const origin = input.continuation!
  if (!attempt || parent.status !== 'succeeded' || parent.templateName || origin.proposalId !== proposalId(parent, attempt)) {
    throw new HttpError(409, '方案已变化，请刷新后核对最新方案')
  }
  if (attempt.implementationRunId) return attempt
  const plan = attempt.proposal
  const body = offeredProposal(parent, attempt) ? proposalBody(attempt.output)
    : plan && ['approved', 'paused', 'uncertain', 'failed'].includes(plan.state) ? plan.text : undefined
  const write = !!parent.readOnly || parent.stages[parent.stageIndex].engine?.mode !== 'agent'
  const resume = origin.mode === 'resume'
  if (!body || (plan && plan.digest !== planDigest(body)) || input.goal !== (resume && !plan?.text ? implementationInstruction : implementationGoal(body))
    || (!resume && origin.mode !== 'handoff') || !!origin.write !== write || (write && (resume || input.approvalMode !== 'manual'))
    || input.templateId || input.readOnly || input.start === false || input.goalImages?.length || origin.reviewItemId) {
    throw new HttpError(409, '实施内容或写入范围与当前方案不符，请重新核对')
  }
  return attempt
}

export function linkImplementation(parent: Run, child: Run) {
  const attempt = parent.attempts[parent.stageIndex].at(-1)!
  const digest = attempt.proposal?.digest ?? planDigest(proposalBody(attempt.output)!)
  child.continuation!.proposalDigest = digest
  attempt.implementationRunId = child.id
  delete attempt.implementationError
  if (attempt.proposal) {
    attempt.proposal.state = 'linked'
    delete attempt.proposal.text
  }
}

// Track tool ids, including completion updates that arrive without a tool_call event.
// An untyped update alone can be Cursor closing its own create_plan tool.
export class PlanEvidence {
  private tools = new Map<string, { kind: string; status: string }>()
  readonly baseline: ReturnType<typeof workspaceContents>

  private directory: string
  private signal: AbortSignal

  constructor(directory: string, signal: AbortSignal) {
    this.directory = directory
    this.signal = signal
    this.baseline = workspaceContents(directory, signal).catch(() => ({ reason: 'read-failed' as const }))
  }

  observe(name: string, data: unknown) {
    if (name !== 'tool_call' && name !== 'tool_call_update') return
    const update = object(data)
    const id = string(update.toolCallId)
    const previous = this.tools.get(id)
    const kind = string(update.kind) || previous?.kind
    if (!kind && name === 'tool_call_update') return
    this.tools.set(id, { kind: kind || 'unknown', status: string(update.status) || previous?.status || '' })
  }

  async result(): Promise<'continue' | 'executed' | 'uncertain'> {
    let uncertain = false
    for (const { kind, status } of this.tools.values()) {
      if (['read', 'search', 'think', 'fetch'].includes(kind)) continue
      if (['edit', 'delete', 'move'].includes(kind) && status === 'completed') return 'executed'
      uncertain = true
    }
    const before = await this.baseline
    if (!before.files) return 'uncertain'
    const after = await workspaceContents(this.directory, this.signal, before)
    if (!after.files || changedWorkspaceFiles(before.files, after.files).length) return 'uncertain'
    return uncertain ? 'uncertain' : 'continue'
  }
}
