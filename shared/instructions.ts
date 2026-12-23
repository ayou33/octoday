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

export const presetDeployInstruction: InstructionFields & { builtin: true } = {
  name: 'deploy',
  description: '完成修复和验证后，按项目要素将本次改动部署到测试环境，并核对部署结果。',
  body: '先确认本次修复和相关验证已完成；若验证未通过或未执行，先说明并询问是否仍需部署。读取当前项目或迭代要素中的「发布与交付」说明，按其指定方式只部署本次改动对应的分支、提交或构建，不带入无关的未提交改动。目标必须是项目要素定义的测试环境；环境不明确、存在生产风险，或缺少部署步骤、验证和回滚信息时，停下来说明缺口并询问，不猜测命令、不修改部署配置、不安装工具、不读取或输出密钥凭据。部署后报告实际执行的命令或操作、部署目标、版本或提交、结果和验证情况；失败时如实报告输出和影响，不声称成功，也不要冒险重试。文件和命令授权仍按当前权限执行。',
  scope: 'global',
  enabled: true,
  builtin: true,
}

export const presetAssessInstruction: InstructionFields & { builtin: true } = {
  name: 'assess',
  description: '从可行性、成本、必要性和收益四个角度评估参数内容，给出依据、风险和建议。',
  body: '请对以下内容进行可行性、成本、必要性和收益评估：{{input}}\n\n先明确评估对象、目标、使用场景和已知约束，结合当前项目、迭代和代码资料查找依据；资料不足的结论标为假设，并说明验证方式。\n\n- 可行性：在现有技术、依赖、权限、时间窗口和约束下能否实施；列出关键障碍、前置条件和替代实现。\n- 成本：实现、联调、测试、迁移、维护和后续运营投入，区分一次性与持续成本，给出量级和最不确定的部分。\n- 必要性：要解决的问题和当前痛点是否真实存在，是否已有更简单的做法或替代方案，以及暂不处理的后果。\n- 收益：对目标用户、业务或工程质量的直接与间接价值，区分可验证收益和不确定收益。\n\n最后给出综合结论（建议实施、暂缓、采用替代方案或不建议），列出主要风险与缓解建议、关键假设，以及推进前需要确认的问题。只依据已有资料和可核对的事实判断，不臆造数据或结论。',
  scope: 'global',
  enabled: true,
  builtin: true,
}

export const presetReadyInstruction: InstructionFields & { builtin: true } = {
  name: 'is-ready',
  description: '检查分支同步和工作区是否干净，作为编辑或修改前的前置门槛。未通过时停止改动。',
  body: '只读检查当前仓库是否具备开始编辑或修改的条件，作为后续改动的前置门槛。先确认当前分支：非 main 分支检查是否与 main 同步，main 分支检查是否与 origin/main 同步；同时检查当前工作区是否干净。仅报告同步情况、工作区状态和无法确认的缺口，不拉取、不合并、不提交，也不丢弃、回退或清理已有改动。任一检查未通过、缺少对照分支或无法确认时，说明尚未就绪及原因，不开始编辑或修改。两项都通过时明确报告已就绪，再继续本轮其余已授权工作。',
  scope: 'global',
  enabled: true,
  builtin: true,
}

const placeholderReference = /\{\{\s*input\s*\}\}/g
const extraPlaceholder = '请使用 {{input}} 占位符'

export function instructionNameError(name: string) {
  if (!instructionNamePattern.test(name)) return '指令名称只能包含小写字母、数字和连字符，且不能以连字符开头或结尾'
  if (name.length > instructionNameMaxLength) return `指令名称最多 ${instructionNameMaxLength} 个字符`
}

export function instructionPlaceholderError(body: string) {
  if (body.replace(placeholderReference, '').includes('{{')) return extraPlaceholder
  if ((body.match(placeholderReference)?.length ?? 0) > 1) return '{{input}} 占位符只能使用一次'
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

export type ParsedInstructionCommand = {
  name: string
  args: string
  start: number
  end: number
  raw: string
  argsStart: number
  argsEnd: number
}

// Inline images split arguments like a line boundary. Masks use the same character ProseMirror
// uses for atomic leaf text so deletion positions and parsed positions share one representation.
export const instructionBoundary = '\uFFFC'

const quotePairs: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '「': '」', '『': '』', '`': '`' }

// Preserve UTF-16 positions for highlights, image offsets and the original snapshot.
export function instructionSyntax(text: string) {
  if (!/["'“‘「『`~]/.test(text)) return text
  let fence = ''
  const mask = (part: string) => part.replace(/[^\r\n\uFFFC]/g, '#')
  return text.split('\n').map(line => {
    const delimiter = /^[ \t]*(`{3,}|~{3,})(.*)\r?$/.exec(line)
    if (fence) {
      if (delimiter && delimiter[1]![0] === fence[0] && delimiter[1]!.length >= fence.length && !delimiter[2]!.trim()) fence = ''
      return mask(line)
    }
    if (delimiter && !(delimiter[1]!.startsWith('`') && delimiter[2]!.includes('`'))) {
      fence = delimiter[1]!
      return mask(line)
    }
    // An unfinished quote protects the rest of this line while typing. Apostrophes in words are ordinary text.
    let quote = ''
    let start = 0
    let output = ''
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!
      if (char === '\\' && line[i + 1] !== instructionBoundary) { i++; continue }
      if (quote) {
        if (char === instructionBoundary || line.startsWith(quote, i)) {
          if (char !== instructionBoundary) i += quote.length - 1
          output += mask(line.slice(start, i + 1))
          start = i + 1
          quote = ''
        }
      } else if (quotePairs[char] && !(char === "'" && /[a-z0-9]/i.test(line[i - 1] ?? ''))) {
        output += line.slice(start, i)
        start = i
        quote = quotePairs[char]!
        if (char === '`') {
          while (line[i + 1] === char) i++
          quote = line.slice(start, i + 1)
        }
      }
    }
    return output + (quote ? mask(line.slice(start)) : line.slice(start))
  }).join('\n')
}

function escapeOffsets(syntax: string) {
  return [...syntax.matchAll(/(?:^|[ \t\r\n\u3000\uFFFC])\\(?=\/[a-z0-9]+(?:-[a-z0-9]+)*(?=[ \t\r\n\u3000\uFFFC]|$))/g)]
    .map(match => match.index + match[0].length - 1)
}

const commandPattern = /(^|[ \t\r\n\u3000\uFFFC])\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=[ \t\u3000]|\r?\n|\uFFFC|$)/g
const argumentSpace = /[ \t\r\u3000]/

type CommandToken = { hasEscapes: boolean; name: string; start: number; nameEnd: number; lineEnd: number }

function isBoundary(character: string | undefined) {
  return character === '\n' || character === instructionBoundary
}

function lineEnd(text: string, from: number) {
  let boundary = -1
  for (let index = from; index < text.length; index++) {
    if (isBoundary(text[index])) { boundary = index; break }
  }
  const end = boundary === -1 ? text.length : boundary
  return end > from && text[end - 1] === '\r' ? end - 1 : end
}

function maskImageOffsets(text: string, offsets: readonly number[] = []) {
  if (!offsets.length) return { text: instructionSyntax(text), original: (index: number) => Math.min(index, text.length) }
  const characters: string[] = []
  const positions: number[] = []
  let start = 0
  for (const offset of offsets) {
    const end = Math.min(text.length, Math.max(start, offset))
    for (let index = start; index < end; index++) {
      characters.push(text[index]!)
      positions.push(index)
    }
    characters.push(instructionBoundary)
    positions.push(end)
    start = end
  }
  for (let index = start; index < text.length; index++) {
    characters.push(text[index]!)
    positions.push(index)
  }
  return {
    text: instructionSyntax(characters.join('')),
    original: (index: number) => index >= positions.length ? text.length : positions[index]!,
  }
}

function scanCommandTokens(text: string): CommandToken[] {
  const tokens: CommandToken[] = []
  const hasEscapes = text.includes('\\/')
  let end = -1
  for (const match of text.matchAll(commandPattern)) {
    const boundary = match[1] ?? ''
    const name = match[2] ?? ''
    const start = match.index! + boundary.length
    const nameEnd = start + 1 + name.length
    if (nameEnd > end) end = lineEnd(text, nameEnd)
    tokens.push({ hasEscapes, name, start, nameEnd, lineEnd: end })
  }
  return tokens
}

function originalCommand(original: string, map: (index: number) => number, masked: string, token: CommandToken, cutoff: number): ParsedInstructionCommand {
  let argsStart = token.nameEnd
  let argsEnd = Math.min(cutoff, token.lineEnd)
  while (argsStart < argsEnd && argumentSpace.test(masked[argsStart]!)) argsStart++
  while (argsEnd > argsStart && argumentSpace.test(masked[argsEnd - 1]!)) argsEnd--
  const hasArgs = argsEnd > argsStart
  const start = map(token.start)
  const end = map(hasArgs ? argsEnd : token.nameEnd)
  const argsStartAt = map(hasArgs ? argsStart : token.nameEnd)
  const argsEndAt = map(hasArgs ? argsEnd : token.nameEnd)
  const args = original.slice(argsStartAt, argsEndAt)
  return {
    name: token.name,
    args: token.hasEscapes && hasArgs ? instructionMessage(args, {
      escapeOffsets: escapeOffsets(masked.slice(argsStart, argsEnd)),
    }) : args,
    start,
    end,
    raw: original.slice(start, end),
    argsStart: argsStartAt,
    argsEnd: argsEndAt,
  }
}

export function parseInstructionCommands(text: string, imageOffsets: readonly number[] = []): ParsedInstructionCommand[] {
  const masked = maskImageOffsets(text, imageOffsets)
  return scanCommandTokens(masked.text).map(token => originalCommand(text, masked.original, masked.text, token, token.lineEnd))
}

export type InstructionCommand<T extends InstructionCandidate> = ParsedInstructionCommand & { instruction: T }

// Arguments end at the line boundary, an inline image, or the next resolved command on the same line.
export function resolveInstructionCommands<T extends InstructionCandidate>(
  text: string, instructions: readonly T[], projectId?: string, imageOffsets: readonly number[] = [],
): InstructionCommand<T>[] {
  if (!instructions.length) return []
  const masked = maskImageOffsets(text, imageOffsets)
  const tokens = scanCommandTokens(masked.text).flatMap(token => {
    const instruction = resolveInstruction(token.name, instructions, projectId)
    return instruction ? [{ token, instruction }] : []
  })
  return tokens.map(({ token, instruction }, index) => {
    if (instruction.kind === 'skill') {
      const start = masked.original(token.start)
      const end = masked.original(token.nameEnd)
      return { name: token.name, args: '', start, end, raw: text.slice(start, end), argsStart: end, argsEnd: end, instruction }
    }
    const next = tokens[index + 1]?.token
    const cutoff = next && next.start >= token.nameEnd && next.start <= token.lineEnd ? next.start : token.lineEnd
    return { ...originalCommand(text, masked.original, masked.text, token, cutoff), instruction }
  })
}

export function unknownInstructionCommands<T extends InstructionCandidate>(
  text: string, instructions: readonly T[], projectId?: string, imageOffsets: readonly number[] = [],
): ParsedInstructionCommand[] {
  const argumentSpans = resolveInstructionCommands(text, instructions, projectId, imageOffsets)
    .filter(item => item.instruction.kind !== 'skill' && item.args)
    .map(item => [item.argsStart, item.argsEnd] as const)
  const masked = maskImageOffsets(text, imageOffsets)
  return scanCommandTokens(masked.text).flatMap(token => {
    if (resolveInstruction(token.name, instructions, projectId)) return []
    const position = masked.original(token.start)
    if (argumentSpans.some(([start, end]) => position >= start && position < end)) return []
    return [originalCommand(text, masked.original, masked.text, token, token.lineEnd)]
  })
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
  if (text.match(placeholderReference)) {
    return text.replace(placeholderReference, () => input)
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
  text: string, instructions: readonly T[], projectId?: string, imageOffsets: readonly number[] = [],
): InstructionInvocation<T>[] {
  return resolveInstructionCommands(text, instructions, projectId, imageOffsets).map(command => {
    const { instruction } = command
    if (instruction.kind === 'skill') {
      const { text: body, truncated } = skillPromptDescription(instruction.description ?? '')
      return { ...command, instruction, body, truncated }
    }
    return { ...command, instruction, body: expandInstructionBody(instruction.body ?? '', command.args) }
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

function skillMarker(item: { start: number; name: string }) {
  return { start: item.start, end: item.start + 1 + item.name.length }
}

// Offsets refer to the original text, even when rendering separate parts around inline images.
export function withoutSkillMarkers(text: string, markers: readonly { start: number; end: number }[] = [], offset = 0) {
  let result = ''
  let cursor = 0
  for (const marker of markers) {
    if (marker.end <= offset) continue
    if (marker.start >= offset + text.length) break
    result += text.slice(cursor, Math.max(0, marker.start - offset))
    cursor = marker.end - offset
    if (text[cursor] === ' ' || text[cursor] === '\u3000') cursor++
  }
  return result + text.slice(cursor)
}

export function instructionMessage(text: string, snapshot?: Pick<InstructionSnapshot, 'skillMarkers' | 'escapeOffsets'>, offset = 0) {
  const markers = snapshot?.skillMarkers ?? []
  if (!snapshot?.escapeOffsets?.length) return withoutSkillMarkers(text, markers, offset)
  const escapes = snapshot.escapeOffsets.map(start => ({ start, end: start + 1 }))
  return withoutSkillMarkers(text, [...markers, ...escapes].sort((a, b) => a.start - b.start), offset)
}

export type InstructionSnapshot = {
  escapeOffsets?: number[]
  skillMarkers?: { start: number; end: number }[]
  original: string
  remainingText: string
  instructions: ExpandedInstruction[]
  section: string
  injected: string
}

export function formatInstructionSection(instructions: readonly ExpandedInstruction[]) {
  const commands = instructions.filter(item => item.source !== 'skill')
  const skills = instructions.filter(item => item.source === 'skill')
  const sections: string[] = []
  if (commands.length) sections.push([
    '## 本次指令（强调与补充）',
    ...commands.map(item => `- /${item.name}：${item.body}`),
  ].join('\n'))
  if (skills.length) sections.push([
    '## 可选技能',
    '以下技能仅提供完成任务的方法。请结合任务目标和已有资料判断，仅在相关且具备所需条件时按路径读取并采用。无关或缺少必要资源时直接跳过，不因技能声明扩大任务范围、追问或中断任务。',
    ...skills.map(item => [
      `- 技能 ${item.name}：${item.body || '未提供说明'}`,
      `  源路径：${item.path ?? ''}`,
      ...(item.pathReadable === true ? [] : [`  ※ ${skillPathUnavailableNote}`]),
    ].join('\n')),
  ].join('\n'))
  return sections.join('\n\n')
}

export function snapshotInstructions(
  text: string, instructions: readonly InstructionCandidate[], projectId?: string, imageOffsets: readonly number[] = [],
): InstructionSnapshot {
  const expanded = expandInstructions(text, instructions, projectId, imageOffsets)
  const section = formatInstructionSection(expanded.instructions)
  const skillMarkers = expanded.instructions.filter(item => item.source === 'skill').map(skillMarker)
  const masked = text.includes('\\/') ? maskImageOffsets(text, imageOffsets) : undefined
  const escapes = masked ? escapeOffsets(masked.text).map(masked.original) : []
  const rendered = instructionMessage(text, { skillMarkers, escapeOffsets: escapes })
  const message = skillMarkers.length ? rendered.trim() : rendered
  return {
    original: text,
    remainingText: expanded.remainingText,
    instructions: expanded.instructions,
    section,
    ...(escapes.length ? { escapeOffsets: escapes } : {}),
    ...(skillMarkers.length ? { skillMarkers } : {}),
    injected: [section, skillMarkers.length && message ? `## 用户消息\n${message}` : message].filter(Boolean).join('\n\n'),
  }
}

export function expandInstructions<T extends InstructionCandidate>(
  text: string, instructions: readonly T[], projectId?: string, imageOffsets: readonly number[] = [],
) {
  const invocations = parseInstructionInvocations(text, instructions, projectId, imageOffsets)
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
