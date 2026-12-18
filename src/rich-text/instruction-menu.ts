import { tr } from '../i18n/index.ts'
import { instructionDisplayDescription } from '../i18n/labels.ts'
import { instructionSyntax, resolveInstructionCommands } from '../../shared/instructions.ts'
import type { InstructionChoice } from '../../shared/contracts.ts'
import { isSkill } from '../../shared/skills.ts'

export type InstructionMenuGroup = { key: string; label: string; items: InstructionChoice[] }

export function slashQuery(line: string) {
  const match = /(?:^|[ \t\n\u3000\uFFFC])\/([^\s/\uFFFC]*)$/.exec(line)
  if (!match) return null
  const query = match[1] ?? ''
  const start = line.length - query.length - 1
  if (instructionSyntax(line)[start] !== '/') return null
  return { query, start, end: line.length }
}

export function matchingInstructions(items: readonly InstructionChoice[], query: string) {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...items]
  return items.filter(item => [item.name, isSkill(item) ? item.title : '', instructionDisplayDescription(item)].some(value => value.toLowerCase().includes(needle)))
}

function groupKey(item: InstructionChoice) {
  if (isSkill(item)) return { key: 'skill', label: tr('richText.localSkills') } as const
  if (item.builtin) return { key: 'builtin', label: tr('richText.builtInCommands') } as const
  if (item.scope === 'project') return { key: 'project', label: tr('projects.projectInstructions') } as const
  return { key: 'global', label: tr('config.globalCommands') } as const
}

export function instructionMenuGroups(items: readonly InstructionChoice[], query: string): InstructionMenuGroup[] {
  const groups: InstructionMenuGroup[] = []
  for (const item of matchingInstructions(items, query)) {
    const { key, label } = groupKey(item)
    const group = groups.find(entry => entry.key === key)
    if (group) group.items.push(item)
    else groups.push({ key, label, items: [item] })
  }
  return groups
}

export function flattenInstructionGroups(groups: readonly InstructionMenuGroup[]) {
  return groups.flatMap(group => group.items)
}

export function instructionDeletion(text: string, cursor: number, event: KeyboardEvent,
  instructions: readonly InstructionChoice[], projectId?: string) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
    (event.key !== 'Backspace' && event.key !== 'Delete')) return
  for (const { start, name } of resolveInstructionCommands(text, instructions, projectId)) {
    const end = start + name.length + 1
    const to = end + Number(text[end] === ' ' || text[end] === '\u3000')
    if (event.key === 'Delete' ? cursor === start : cursor === end || cursor === to) return { start, to }
  }
}
