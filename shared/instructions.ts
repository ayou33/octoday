import { skillPromptDescription, skillPathUnavailableNote, skillProjectScoped } from './skills.ts'
import type { SkillLevel } from './skills.ts'

export const instructionNameMaxLength = 40
export const instructionDescriptionMaxLength = 200
export const instructionBodyMaxLength = 6000
export const instructionInputPlaceholder = '{{input}}'
export const instructionScopes = ['global', 'project'] as const
export type InstructionScope = typeof instructionScopes[number]
export const instructionNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export type InstructionFields = {
  name: string
  description: string
  body: string
  scope: InstructionScope
  projectId?: string
  enabled: boolean
  builtin?: boolean
}
export type InstructionDefinition = InstructionFields & { id?: string }

export const presetFixInstruction: InstructionFields & { builtin: true } = {
  name: 'fix',
  description: '定位问题根因并做最小修复，复测原场景和相关回归。',
  body: '先核实复现步骤、预期与实际表现，沿完整执行链路用证据定位根因。无法复现时说明证据缺口。做最小修复，避免用无依据的延时、强制刷新或吞掉异常掩盖问题。用原场景复测并检查相关回归。',
  scope: 'global',
  enabled: true,
  builtin: true,
}

const placeholderReference = /\{\{\s*([\w-]+)\s*\}\}/g
const extraPlaceholder = '请使用 {{input}} 占位符'

export function instructionNameError(name: string) {
  if (!instructionNamePattern.test(name)) return '指令名称只能包含小写字母、数字和连字符，且不能以连字符开头或结尾'
  if (name.length > instructionNameMaxLength) return `指令名称最多 ${instructionNameMaxLength} 个字符`
}

export function instructionPlaceholderError(body: string) {
  const keys = [...body.matchAll(placeholderReference)].map(match => match[1])
  if (body.replace(placeholderReference, '').includes('{{')) return extraPlaceholder
  if (keys.some(key => key !== 'input')) return extraPlaceholder
  if (keys.length > 1) return '{{input}} 占位符只能使用一次'
}

export function instructionError(input: Pick<InstructionFields, 'name' | 'description' | 'body' | 'scope' | 'projectId'>) {
  const name = instructionNameError(input.name.trim())
  if (name) return name
  if (input.description.trim().length > instructionDescriptionMaxLength) return `指令说明最多 ${instructionDescriptionMaxLength} 个字符`
  if (!input.body.trim()) return '请输入提示词正文'
  if (input.body.trim().length > instructionBodyMaxLength) return `提示词正文最多 ${instructionBodyMaxLength} 个字符`
  if (input.scope === 'project' && !input.projectId) return '请选择指令所属项目'
  if (input.scope === 'global' && input.projectId) return '全局指令不能指定所属项目'
  return instructionPlaceholderError(input.body)
}

export type ParsedInstructionCommand = { name: string; args: string; start: number; end: number; raw: string }

const commandPattern = /(^|[ \t\r\n])\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=[ \t]|\r?\n|$)/g

function lineEnd(text: string, from: number) {
  const newline = text.indexOf('\n', from)
  const end = newline === -1 ? text.length : newline
  return end > from && text[end - 1] === '\r' ? end - 1 : end
}

export function parseInstructionCommands(text: string): ParsedInstructionCommand[] {
  const commands: ParsedInstructionCommand[] = []
  for (const match of text.matchAll(commandPattern)) {
    const boundary = match[1]
    const name = match[2]
    const start = match.index! + boundary.length
    const nameEnd = start + 1 + name.length
    const end = lineEnd(text, nameEnd)
    commands.push({ name, args: text.slice(nameEnd, end).trim(), start, end, raw: text.slice(start, end) })
  }
  return commands
}

export type InstructionCandidate = {
  name: string
  scope?: InstructionScope
  level?: SkillLevel
  projectId?: string
  enabled: boolean
  builtin?: boolean
  kind?: 'skill'
  title?: string
  description?: string
  body?: string
  path?: string
  pathReadable?: boolean
}

export function instructionScope(instruction: Pick<InstructionCandidate, 'scope' | 'kind' | 'level' | 'projectId'>): InstructionScope {
  if (instruction.kind === 'skill') {
    return skillProjectScoped({ level: instruction.level ?? 'user', projectId: instruction.projectId }) ? 'project' : 'global'
  }
  return instruction.scope ?? 'global'
}

export function instructionApplies(instruction: InstructionCandidate, projectId?: string) {
  if (!instruction.enabled) return false
  if (instruction.kind === 'skill') {
    const projectScoped = skillProjectScoped({ level: instruction.level ?? 'user', projectId: instruction.projectId })
    if (!projectScoped) return true
    return !!projectId && instruction.projectId === projectId
  }
  return instructionScope(instruction) === 'global' || (!!projectId && instruction.projectId === projectId)
}

export function instructionRank(instruction: Pick<InstructionCandidate, 'scope' | 'builtin' | 'kind' | 'level' | 'projectId'>) {
  if (instruction.builtin) return 4
  if (instruction.kind === 'skill') {
    return skillProjectScoped({ level: instruction.level ?? 'user', projectId: instruction.projectId }) ? 2 : 3
  }
  return instructionScope(instruction) === 'project' ? 0 : 1
}

export type InstructionConflict<T extends InstructionCandidate> = {
  name: string
  winner: T
  shadowed: T[]
}

export function instructionConflicts<T extends InstructionCandidate>(instructions: readonly T[], projectId?: string): InstructionConflict<T>[] {
  const groups = new Map<string, T[]>()
  for (const instruction of instructions) {
    if (!instructionApplies(instruction, projectId)) continue
    const group = groups.get(instruction.name)
    if (group) group.push(instruction)
    else groups.set(instruction.name, [instruction])
  }
  const conflicts: InstructionConflict<T>[] = []
  for (const [name, group] of groups) {
    if (group.length < 2) continue
    let winner = group[0]!
    for (const instruction of group.slice(1)) {
      if (instructionRank(instruction) < instructionRank(winner)) winner = instruction
    }
    conflicts.push({ name, winner, shadowed: group.filter(instruction => instruction !== winner) })
  }
  return conflicts.sort((left, right) => left.name.localeCompare(right.name))
}

export function resolveInstruction<T extends InstructionCandidate>(name: string, instructions: readonly T[], projectId?: string): T | undefined {
  let resolved: T | undefined
  for (const instruction of instructions) {
    if (instruction.name !== name || !instructionApplies(instruction, projectId)) continue
    if (!resolved || instructionRank(instruction) < instructionRank(resolved)) resolved = instruction
  }
  return resolved
}

export function effectiveInstructions<T extends InstructionCandidate>(instructions: readonly T[], projectId?: string): T[] {
  const effective = new Map<string, T>()
  for (const instruction of instructions) {
    if (!instructionApplies(instruction, projectId)) continue
    const current = effective.get(instruction.name)
    if (!current || instructionRank(instruction) < instructionRank(current)) effective.set(instruction.name, instruction)
  }
  return [...effective.values()].sort((left, right) =>
    instructionRank(left) - instructionRank(right)
    || instructions.indexOf(left) - instructions.indexOf(right))
}

export function expandInstructionBody(body: string, args = '') {
  const text = body.trim()
  const input = args.trim()
  if (text.includes(instructionInputPlaceholder)) {
    return text.replace(instructionInputPlaceholder, input)
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  }
  return input ? `${text}\n\n${input}` : text
}

export type InstructionInvocation<T extends InstructionCandidate> = ParsedInstructionCommand & {
  instruction: T
  body: string
  truncated?: boolean
}

export function parseInstructionInvocations<T extends InstructionCandidate>(
  text: string, instructions: readonly T[], projectId?: string,
): InstructionInvocation<T>[] {
  return parseInstructionCommands(text).flatMap(command => {
    const instruction = resolveInstruction(command.name, instructions, projectId)
    if (!instruction) return []
    if (instruction.kind === 'skill') {
      const { text: body, truncated } = skillPromptDescription(instruction.description ?? '')
      return [{ ...command, instruction, body, truncated }]
    }
    return [{ ...command, instruction, body: expandInstructionBody(instruction.body ?? '', command.args) }]
  })
}

export type ExpandedInstruction = {
  name: string
  title?: string
  args: string
  body: string
  command: string
  start: number
  end: number
  scope: InstructionScope
  source: 'custom' | 'builtin' | 'skill'
  path?: string
  truncated?: boolean
  pathReadable?: boolean
}

export type InstructionSnapshot = {
  original: string
  remainingText: string
  instructions: ExpandedInstruction[]
  section: string
  injected: string
}

export function formatInstructionSection(instructions: readonly ExpandedInstruction[]) {
  if (!instructions.length) return ''
  return ['## 本次指令', ...instructions.map(item => {
    if (item.source === 'skill') {
      const lines = [
        `- 技能 /${item.name}：${item.body || '未提供说明'}`,
        `  源路径：${item.path ?? ''}`,
        '  （需要时按路径读取该技能说明并执行）',
      ]
      if (item.pathReadable !== true) lines.push(`  ※ ${skillPathUnavailableNote}`)
      return lines.join('\n')
    }
    return `- /${item.name}：${item.body}`
  })].join('\n')
}

export function snapshotInstructions(
  text: string, instructions: readonly InstructionCandidate[], projectId?: string,
): InstructionSnapshot {
  const expanded = expandInstructions(text, instructions, projectId)
  const section = formatInstructionSection(expanded.instructions)
  return {
    original: text,
    remainingText: expanded.remainingText,
    instructions: expanded.instructions,
    section,
    injected: [section, text].filter(Boolean).join('\n\n'),
  }
}

export function expandInstructions<T extends InstructionCandidate>(
  text: string, instructions: readonly T[], projectId?: string,
) {
  const invocations = parseInstructionInvocations(text, instructions, projectId)
  let cursor = 0
  let remainingText = ''
  for (const invocation of invocations) {
    remainingText += text.slice(cursor, invocation.start)
    cursor = invocation.end
  }
  remainingText += text.slice(cursor)
  remainingText = remainingText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return {
    original: text,
    remainingText,
    instructions: invocations.map(invocation => {
      const skill = invocation.instruction.kind === 'skill'
      return {
        name: invocation.name,
        ...(skill && invocation.instruction.title ? { title: invocation.instruction.title } : {}),
        args: invocation.args,
        body: invocation.body,
        command: invocation.raw,
        start: invocation.start,
        end: invocation.end,
        scope: instructionScope(invocation.instruction),
        source: skill ? 'skill' as const : invocation.instruction.builtin ? 'builtin' as const : 'custom' as const,
        ...(skill ? {
          path: invocation.instruction.path,
          truncated: invocation.truncated,
          pathReadable: invocation.instruction.pathReadable,
        } : {}),
      }
    }) satisfies ExpandedInstruction[],
  }
}
