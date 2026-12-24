export const skillFileName = 'SKILL.md'
export const skillNameMaxLength = 40
export const skillDescriptionMaxLength = 1024
export const skillPathUnavailableNote = '当前执行器可能无法读取该路径，仅说明可用'
export const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const projectSkillDirectories = ['.claude/skills', '.agents/skills', '.codex/skills', '.cursor/skills', '.opencode/skills'] as const
export const userSkillDirectories = projectSkillDirectories

export const skillLevels = ['project', 'user', 'manual'] as const
export type SkillLevel = typeof skillLevels[number]
export type SkillSourceKind = 'auto' | 'manual'
export type SkillSourceState = 'ok' | 'missing' | 'error' | 'disabled'

export type Skill = {
  id: string
  kind: 'skill'
  name: string
  title: string
  description: string
  path: string
  directory: string
  root: string
  level: SkillLevel
  projectId?: string
  sourceId?: string
  enabled: boolean
}

export type SkillSourceStatus = {
  id: string
  kind: SkillSourceKind
  path: string
  level: SkillLevel
  projectId?: string
  enabled: boolean
  status: SkillSourceState
  count: number
  error?: string
  checkedAt: string
}

export type ManualSkillSource = {
  id: string
  path: string
  projectId?: string
  enabled: boolean
  createdAt: string
}

export type SkillScanResult = {
  skills: Skill[]
  sources: SkillSourceStatus[]
}

export type ParsedSkillMarkdown = {
  name: string
  title: string
  description: string
}

export function isSkill(item: unknown): item is Skill {
  return typeof item === 'object' && item !== null && (item as { kind?: unknown }).kind === 'skill'
}

export function skillProjectScoped(skill: Pick<Skill, 'level' | 'projectId'>) {
  return skill.level === 'project' || (skill.level === 'manual' && !!skill.projectId)
}

export function pathWithinDirectory(directory: string, path: string) {
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '')
  const windows = /^[a-zA-Z]:/.test(directory) || /^[a-zA-Z]:/.test(path)
  const root = normalize(windows ? directory.toLowerCase() : directory)
  const target = normalize(windows ? path.toLowerCase() : path)
  return target === root || target.startsWith(root + '/')
}

export function normalizeSkillName(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, skillNameMaxLength).replace(/-+$/g, '')
}

export function skillNameValid(name: string) {
  return name.length > 0 && name.length <= skillNameMaxLength && skillNamePattern.test(name)
}

export function skillPromptDescription(description: string) {
  const text = description.replace(/\s+/g, ' ').trim()
  if (text.length <= skillDescriptionMaxLength) return { text, truncated: false }
  const textCut = text.slice(0, skillDescriptionMaxLength - 1).trimEnd() + '…'
  return { text: textCut, truncated: true }
}

function frontmatterBlock(lines: string[], start: number, end: number) {
  const data: Record<string, string> = {}
  for (let index = start; index < end; index++) {
    const line = lines[index]!
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1]!.toLowerCase()
    let value = match[2]!.trim()
    if (/^[|>][+-]?$/.test(value)) {
      const style = value[0]
      const block: string[] = []
      let cursor = index + 1
      while (cursor < end) {
        const next = lines[cursor]!
        if (!next.trim()) { block.push(''); cursor++; continue }
        if (!/^[ \t]/.test(next)) break
        block.push(next)
        cursor++
      }
      const indents = block.filter(line => line.trim()).map(line => /^[ \t]*/.exec(line)![0].length)
      const indent = indents.length ? Math.min(...indents) : 0
      const stripped = block.map(line => line.slice(indent))
      value = style === '>' ? stripped.join(' ').replace(/\s+/g, ' ').trim() : stripped.join('\n').trim()
      index = cursor - 1
    } else {
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      value = value.replace(/\\n/g, '\n')
    }
    data[key] = value
  }
  return data
}

export function parseSkillMarkdown(source: string, fallbackName: string): ParsedSkillMarkdown | null {
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  let data: Record<string, string> = {}
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
    if (end > 0) data = frontmatterBlock(lines, 1, end)
  }
  const rawName = (data.name || fallbackName || '').trim()
  const name = normalizeSkillName(rawName)
  if (!skillNameValid(name)) return null
  const rawTitle = (data.title || rawName || name).trim()
  const title = rawTitle || name
  const description = (data.description || '').replace(/\s+/g, ' ').trim()
  return { name, title, description }
}
