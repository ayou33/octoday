import { formatInstructionSection, instructionMessage, instructionScope, parseInstructionInvocations } from '../../shared/instructions.ts'
import type { ExpandedInstruction, InstructionCandidate, InstructionInvocation, InstructionSnapshot } from '../../shared/instructions.ts'

function expandedFromInvocation(invocation: InstructionInvocation<InstructionCandidate>): ExpandedInstruction {
  const instruction = invocation.instruction
  return {
    name: invocation.name,
    title: instruction.title,
    args: invocation.args,
    body: invocation.body,
    command: invocation.raw,
    start: invocation.start,
    end: invocation.end,
    scope: instructionScope(instruction),
    source: instruction.kind === 'skill' ? 'skill' : instruction.builtin ? 'builtin' : 'custom',
    path: instruction.path,
    truncated: invocation.truncated,
    pathReadable: instruction.pathReadable,
  }
}

/**
 * Isolated verification copy of the explicit-only instruction snapshot. It builds on
 * exported parser helpers from shared/instructions.ts without changing ordinary task parsing.
 */
export function snapshotExplicitInstructions(
  text: string,
  instructions: readonly InstructionCandidate[],
  projectId: string | undefined,
  imageOffsets: readonly number[],
  select: (invocation: InstructionInvocation<InstructionCandidate>) => boolean,
): InstructionSnapshot {
  const invocations = parseInstructionInvocations(text, instructions, projectId, imageOffsets)
    .filter(select)
    .sort((left, right) => left.start - right.start)
  const section = formatInstructionSection(invocations.map(expandedFromInvocation))
  const skillMarkers = invocations.filter(item => item.instruction.kind === 'skill')
    .map(item => ({ start: item.start, end: item.start + 1 + item.name.length }))
  let cursor = 0
  let remainingText = ''
  for (const invocation of invocations) {
    if (invocation.start < cursor) continue
    remainingText += text.slice(cursor, invocation.start)
    cursor = invocation.end
  }
  remainingText += text.slice(cursor)
  remainingText = remainingText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const rendered = instructionMessage(text, { skillMarkers })
  const message = skillMarkers.length ? rendered.trim() : rendered
  return {
    original: text,
    remainingText,
    instructions: invocations.map(expandedFromInvocation),
    section,
    ...(skillMarkers.length ? { skillMarkers } : {}),
    injected: [section, skillMarkers.length && message ? `## 用户消息\n${message}` : message].filter(Boolean).join('\n\n'),
  }
}
