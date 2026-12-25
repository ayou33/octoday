import type { Run, RunEvent } from '../../shared/contracts.ts'
import { classifyHistoryError } from '../../shared/project-history.ts'
import { redact } from '../security.ts'

type Fields = Record<string, unknown>

function record(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const text = (value: unknown) => typeof value === 'string' ? value : undefined
const integer = (value: unknown) => Number.isSafeInteger(value) ? value as number : undefined
const choice = (value: unknown, ...allowed: string[]) =>
  typeof value === 'string' && allowed.includes(value) ? value : undefined

function snapshot(value: unknown) {
  if (!record(value) || !Array.isArray(value.instructions)) return
  // Never forward the rendered section, injected prompt, skill path or raw command.
  return { instructions: value.instructions.filter(record).filter(item => item.source !== 'skill').map(item => ({
    name: text(item.name), scope: choice(item.scope, 'global', 'project'),
    source: choice(item.source, 'builtin', 'custom', 'skill'),
    args: text(item.args), body: text(item.body), truncated: item.truncated === true,
  })) }
}

function testFacts(test: Fields) {
  return {
    code: test.code === null ? null : integer(test.code), ms: integer(test.ms),
    signal: choice(test.signal, 'SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV'),
    hasError: !!test.error,
  }
}

export function projectRun(run: Run, body: boolean) {
  const { details, continuation } = run
  return redact({
    id: run.id, projectId: run.project.id, iterationId: run.iteration?.id,
    status: run.status, stageIndex: run.stageIndex, started: run.started,
    createdAt: run.createdAt, updatedAt: run.updatedAt, archivedAt: run.archivedAt,
    completedAt: run.completedAt, durationMs: run.durationMs, readOnly: run.readOnly,
    approvalMode: run.approvalMode, hasError: !!run.error,
    ...(run.error && { errorCategory: classifyHistoryError(run.error, run.status) }),
    reviewItems: run.reviewItems?.map(item => ({
      status: item.review?.status ?? 'pending', first: item.review?.first,
      ...(body && { text: text(item.text), note: text(item.review?.note) }),
    })),
    continuation: continuation && {
      parentId: continuation.parentId, mode: continuation.mode, turn: continuation.turn,
      implementation: continuation.implementation,
    },
    stages: run.stages.map((stage, stageIndex) => ({
      stageIndex, kind: stage.kind, advance: stage.advance, acceptance: stage.acceptance,
      executor: stage.engine?.provider,
      ...(body && { name: text(stage.name) }),
    })),
    // Outputs belong to individual turn events, not the attempt list or state snapshots.
    attempts: run.attempts.map(stage => stage.map(attempt => ({
      number: attempt.number, status: attempt.status, startedAt: attempt.startedAt, endedAt: attempt.endedAt,
      contextMode: attempt.contextMode, proposalState: attempt.proposal?.state,
      proposalDecision: attempt.proposalDecision, implementationRunId: attempt.implementationRunId,
      acceptance: attempt.acceptance?.status, changedFiles: attempt.fileChanges?.total,
      test: attempt.test && testFacts(attempt.test), hasError: !!attempt.error,
      ...(attempt.error && { errorCategory: classifyHistoryError(attempt.error, attempt.status) }),
      hasOutput: !!attempt.output,
      promptChars: attempt.preparation?.promptChars,
      submittedContext: attempt.promptContext?.submitted.items.map(item => ({
        status: item.status, critical: item.critical, conflict: item.conflict,
      })),
      ...(body && {
        handoff: attempt.handoff && { changes: text(attempt.handoff.changes), files: text(attempt.handoff.files),
          constraints: text(attempt.handoff.constraints), verification: text(attempt.handoff.verification) },
        files: attempt.fileChanges?.files?.map(file => ({ path: text(file.path), kind: file.kind })),
      }),
    }))),
    // Titles can be generated directly from the goal.
    ...(body && {
      title: text(run.title), taskType: text(run.taskType), goal: text(run.goal), brief: text(run.brief),
      details: details && {
        scope: text(details.scope), requirements: text(details.requirements), constraints: text(details.constraints),
        references: text(details.references), output: text(details.output),
      },
      instructionSnapshot: snapshot(run.instructionSnapshot),
    }),
  })
}

function systemFacts(name: string, data: Fields) {
  switch (name) {
    case 'project_history_access':
      return {
        operation: choice(data.operation, 'list_project_runs', 'read_project_run', 'read_project_run_events', 'list_instructions', 'read_instruction'),
        decision: choice(data.decision, 'allowed', 'partial', 'denied'),
        executor: choice(data.executor, 'local', 'api'), count: integer(data.count), bytes: integer(data.bytes),
        targetId: text(data.targetId), after: integer(data.after), offset: integer(data.offset),
      }
    case 'sensitive_access':
      return {
        provider: choice(data.provider, 'cursor', 'codex', 'claude', 'opencode', 'antigravity'),
        operation: choice(data.operation, 'command', 'file', 'permission'),
        category: choice(data.category, 'restricted', 'secret'),
        mode: choice(data.mode, 'manual', 'auto-approve', 'auto-deny'),
        decision: choice(data.decision, 'confirm', 'deny', 'allow-once'),
      }
    case 'permission_check_status': return { status: choice(data.status, 'checking', 'done') }
    case '自动允许授权': return { decision: 'allow' }
    case '自动拒绝授权':
    case '写入授权已拒绝':
    case 'permission_denied': return { decision: 'deny' }
    case 'resource_access':
      return {
        source: choice(data.source, 'network', 'snapshot', 'shared'),
        outcome: choice(data.outcome, 'success', 'failed'), elapsedMs: integer(data.elapsedMs),
      }
  }
}

function eventFacts(kind: RunEvent['kind'], name: string, data: Fields) {
  if (kind === 'system') return systemFacts(name, data)
  if (kind === 'test_result' && name === '测试结果') return testFacts(data)
  if (kind === 'state' && name === '执行状态') {
    return {
      status: choice(data.status, 'saved', 'queued', 'running', 'waiting_input', 'waiting_approval', 'waiting_stage',
        'stopping', 'succeeded', 'failed', 'stopped', 'interrupted'),
      pending: Array.isArray(data.pending) ? data.pending.filter(record).map(item => ({
        type: choice(item.type, 'approval', 'question', 'form'),
        purpose: choice(item.purpose, 'proposal', 'permission', 'cursorTrust', 'directoryTrust'),
        operation: record(item.sensitive) ? choice(item.sensitive.operation, 'command', 'file', 'permission') : undefined,
      })) : undefined,
    }
  }
  if (kind === 'agent_item') {
    if (name === 'tool_call' || name === 'tool_call_update') return {
      kind: choice(data.kind, 'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'),
      status: choice(data.status, 'pending', 'in_progress', 'completed', 'failed'),
    }
    if (name === 'item/started' || name === 'item/completed') return {
      type: choice(data.type, 'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch'),
      status: choice(data.status, 'inProgress', 'completed', 'failed', 'declined'),
      exitCode: integer(data.exitCode), durationMs: integer(data.durationMs),
    }
  }
  if (kind === 'turn' && ['started', 'supplement', 'finished'].includes(name)) return {
    turn: integer(data.turn), followup: integer(data.followup), status: choice(data.status, 'succeeded', 'failed', 'stopped'),
  }
}

function eventBody(kind: RunEvent['kind'], name: string, data: Fields) {
  if (kind === 'input' && name === '补充消息') return {
    text: text(data.text), instructionSnapshot: snapshot(data.instructionSnapshot),
  }
  if (kind === 'turn' && ['started', 'supplement', 'finished'].includes(name)
    || kind === 'test_output' && ['stdout', 'stderr'].includes(name)
    // Do not replay individual model deltas: a credential can span multiple chunks.
    || kind === 'agent_text' && ['api/answer', 'item/completed'].includes(name)) {
    if (typeof data.text === 'string') return { text: data.text }
  }
}

export function projectEvent(event: RunEvent, body: boolean) {
  const { seq, attempt, stageIndex, at, kind, name, data } = event
  const facts = record(data) && eventFacts(kind, name, data)
  const content = body && record(data) && eventBody(kind, name, data)
  const fields = Object.fromEntries(Object.entries({ ...facts, ...content }).filter(([, value]) => value !== undefined))
  const disclosed = Object.keys(fields).length > 0
  return redact({
    seq, attempt, stageIndex, at, kind, name,
    disclosure: !disclosed ? 'filtered' : content ? 'body' : 'summary',
    ...(disclosed && { data: fields }),
  })
}
