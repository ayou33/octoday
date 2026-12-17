import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeSkillName, parseSkillMarkdown, projectSkillDirectories, skillFileName, skillNameValid, userSkillDirectories } from '../shared/skills.ts'
import type { ParsedSkillMarkdown, Skill, SkillLevel, SkillScanResult, SkillSourceKind, SkillSourceStatus } from '../shared/skills.ts'
import type { ManualSkillSource } from '../shared/skills.ts'
import type { Project } from '../shared/contracts.ts'
import { HttpError } from './errors.ts'
import type { Store } from './storage/index.ts'

const maxSkillScanDepth = 4
const maxSkillFileBytes = 512 * 1024

type SkillRoot = {
  root: string
  level: SkillLevel
  projectId?: string
  sourceId: string
  kind: SkillSourceKind
  enabled: boolean
}

type ScannedRoot = {
  skills: Omit<Skill, 'enabled'>[]
  source: SkillSourceStatus
}

type CachedSkillFile = {
  mtimeMs: number
  size: number
  value: ParsedSkillMarkdown | null
}

type ManualSourceRoot = { source: ManualSkillSource; root: string }

function skillId(level: SkillLevel, projectId: string | undefined, path: string) {
  const digest = createHash('sha256').update(`${level}\0${projectId ?? ''}\0${path}`).digest('hex')
  return `skill-${digest.slice(0, 16)}`
}

function sourceId(level: SkillLevel, projectId: string | undefined, path: string) {
  const digest = createHash('sha256').update(`${level}\0${projectId ?? ''}\0${path}`).digest('hex')
  return `source-${digest.slice(0, 16)}`
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function openWithDefaultApp(filePath: string, platform: NodeJS.Platform = process.platform, launch: typeof spawn = spawn) {
  const [program, args] = platform === 'win32' ? ['explorer.exe', [filePath]]
    : platform === 'darwin' ? ['open', [filePath]]
      : ['xdg-open', [filePath]]
  return new Promise<void>((resolve, reject) => {
    let child
    try { child = launch(program, args, { detached: true, stdio: 'ignore' }) }
    catch (error) { reject(error); return }
    let settled = false
    child.once('error', error => { if (!settled) { settled = true; reject(error) } })
    child.once('spawn', () => { if (!settled) { settled = true; child.unref(); resolve() } })
  })
}

function missingError(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export class SkillCatalog {
  private fileCache = new Map<string, CachedSkillFile>()
  private options: { home?: string | (() => string) }

  constructor(options: { home?: string | (() => string) } = {}) {
    this.options = options
  }

  invalidate() {
    this.fileCache.clear()
  }

  private homeDirectory() {
    const custom = this.options.home
    if (typeof custom === 'function') return custom()
    if (typeof custom === 'string') return custom
    const configured = process.env.OCTODAY_SKILLS_HOME?.trim()
    if (configured) return configured
    const home = process.env.HOME?.trim()
    if (home && (process.platform !== 'win32' || /^[a-zA-Z]:[\\/]/.test(home))) return home
    return homedir()
  }

  private projectRoots(project: Project): SkillRoot[] {
    if (!project.directory) return []
    const base = resolve(project.directory)
    return projectSkillDirectories.map(directory => {
      const root = resolve(base, directory)
      return { root, level: 'project' as const, projectId: project.id, sourceId: sourceId('project', project.id, root), kind: 'auto' as const, enabled: true }
    })
  }

  private userRoots(): SkillRoot[] {
    const home = this.homeDirectory().trim()
    if (!home) return []
    const base = resolve(home)
    return userSkillDirectories.map(directory => {
      const root = resolve(base, directory)
      return { root, level: 'user' as const, sourceId: sourceId('user', undefined, root), kind: 'auto' as const, enabled: true }
    })
  }

  private manualRoots(store: Store, options: { projectId?: string } = {}): SkillRoot[] {
    return store.listManualSkillSources()
      .filter(source => !options.projectId || !source.projectId || source.projectId === options.projectId)
      .map(source => ({
        root: resolve(source.path), level: 'manual' as const, ...(source.projectId ? { projectId: source.projectId } : {}),
        sourceId: source.id, kind: 'manual' as const, enabled: source.enabled,
      }))
  }

  private async readSkillFile(path: string, fallbackName: string, stats: Stats): Promise<ParsedSkillMarkdown | null> {
    const key = resolve(path)
    const cached = this.fileCache.get(key)
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached.value
    let value: ParsedSkillMarkdown | null = null
    if (stats.size <= maxSkillFileBytes) {
      try {
        value = parseSkillMarkdown(await readFile(path, 'utf8'), fallbackName)
      } catch {
        value = null
      }
    }
    this.fileCache.set(key, { mtimeMs: stats.mtimeMs, size: stats.size, value })
    return value
  }

  private async walkDirectory(root: SkillRoot, directory: string, depth: number, visited: Set<string>,
    seenFiles: Set<string>, skills: Omit<Skill, 'enabled'>[]): Promise<string | undefined> {
    let realDirectory: string
    try { realDirectory = await realpath(directory) } catch (error) { return errorText(error) }
    if (visited.has(realDirectory)) return undefined
    visited.add(realDirectory)
    let entries: Dirent[]
    try { entries = await readdir(directory, { withFileTypes: true }) } catch (error) { return errorText(error) }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    const skillEntry = entries.find(entry => entry.name.toLowerCase() === skillFileName.toLowerCase())
    if (skillEntry) {
      const skillPath = resolve(join(directory, skillEntry.name))
      const skillStats = await stat(skillPath).catch(() => undefined)
      if (skillStats?.isFile()) {
        const realFile = await realpath(skillPath).catch(() => skillPath)
        if (!seenFiles.has(realFile)) {
          seenFiles.add(realFile)
          const fallbackName = basename(directory)
          const parsed = await this.readSkillFile(skillPath, fallbackName, skillStats)
          if (parsed) {
            const name = normalizeSkillName(parsed.name || fallbackName)
            if (skillNameValid(name)) {
              skills.push({
                id: skillId(root.level, root.projectId, realFile),
                kind: 'skill', name, title: parsed.title || name, description: parsed.description,
                path: skillPath, directory: dirname(skillPath), root: root.root, level: root.level, projectId: root.projectId,
                sourceId: root.sourceId,
              })
            }
          }
        }
        return undefined
      }
    }
    if (depth >= maxSkillScanDepth) return undefined
    let firstError: string | undefined
    for (const entry of entries) {
      if (entry.name === skillEntry?.name) continue
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const entryPath = join(directory, entry.name)
      const entryStats = await stat(entryPath).catch(error => {
        firstError ??= errorText(error)
        return undefined
      })
      if (!entryStats?.isDirectory()) continue
      const error = await this.walkDirectory(root, entryPath, depth + 1, visited, seenFiles, skills)
      if (error) firstError ??= error
    }
    return firstError
  }

  private sourceBase(root: SkillRoot, status: SkillSourceStatus['status'], count: number,
    checkedAt: string, error?: string): SkillSourceStatus {
    return {
      id: root.sourceId, kind: root.kind, path: root.root, level: root.level, ...(root.projectId ? { projectId: root.projectId } : {}),
      enabled: root.enabled, status, count, ...(error ? { error } : {}), checkedAt,
    }
  }

  private async scanRoot(root: SkillRoot): Promise<ScannedRoot> {
    const checkedAt = new Date().toISOString()
    if (!root.enabled) return { skills: [], source: this.sourceBase(root, 'disabled', 0, checkedAt) }
    try {
      const rootStats = await stat(root.root)
      if (!rootStats.isDirectory()) {
        return { skills: [], source: this.sourceBase(root, 'error', 0, checkedAt, '扫描路径不是目录') }
      }
      const skills: Omit<Skill, 'enabled'>[] = []
      const error = await this.walkDirectory(root, root.root, 0, new Set(), new Set(), skills)
      return {
        skills,
        source: this.sourceBase(root, error ? 'error' : 'ok', skills.length, checkedAt, error),
      }
    } catch (error) {
      const status = missingError(error) ? 'missing' : 'error'
      return {
        skills: [],
        source: this.sourceBase(root, status, 0, checkedAt, status === 'error' ? errorText(error) : undefined),
      }
    }
  }

  private async scanRoots(store: Store, roots: SkillRoot[]): Promise<SkillScanResult> {
    const disabled = new Set(store.listDisabledSkills())
    const scanned = await Promise.all(roots.map(root => this.scanRoot(root)))
    const seen = new Set<string>()
    const skills: Skill[] = []
    for (const entry of scanned) {
      for (const skill of entry.skills) {
        if (seen.has(skill.id)) continue
        seen.add(skill.id)
        skills.push({ ...skill, enabled: !disabled.has(skill.id) })
      }
    }
    return { skills, sources: scanned.map(entry => entry.source) }
  }

  private rootsFor(store: Store, projects: Project[], options: { projectId?: string } = {}): SkillRoot[] {
    const projectRoots = projects.flatMap(project => this.projectRoots(project))
    const manual = this.manualRoots(store, options)
    const manualProject = manual.filter(root => root.projectId)
    const manualGlobal = manual.filter(root => !root.projectId)
    return [...projectRoots, ...manualProject, ...this.userRoots(), ...manualGlobal]
  }

  async scan(store: Store, options: { projectId?: string } = {}): Promise<SkillScanResult> {
    const projects = store.listConfig('projects').filter(project => !options.projectId || project.id === options.projectId)
    return this.scanRoots(store, this.rootsFor(store, projects, options))
  }

  async forProject(store: Store, project: Project): Promise<Skill[]> {
    const result = await this.scanRoots(store, this.rootsFor(store, [project], { projectId: project.id }))
    return result.skills
  }

  private async skillById(store: Store, id: string) {
    const result = await this.scan(store)
    return result.skills.find(item => item.id === id)
  }

  async content(store: Store, id: string): Promise<{ skill: Skill; content: string } | undefined> {
    const skill = await this.skillById(store, id)
    if (!skill) return undefined
    try {
      const stats = await stat(skill.path)
      if (!stats.isFile()) return undefined
      if (stats.size > maxSkillFileBytes) throw HttpError.coded(413, 'skill_limit')
      return { skill, content: await readFile(skill.path, 'utf8') }
    } catch (error) {
      if (error instanceof HttpError) throw error
      return undefined
    }
  }

  async open(store: Store, id: string, openFile: (path: string) => Promise<void> = openWithDefaultApp): Promise<Skill | undefined> {
    const skill = await this.skillById(store, id)
    if (!skill) return undefined
    let stats: Stats
    try { stats = await stat(skill.path) } catch { return undefined }
    if (!stats.isFile()) return undefined
    try { await openFile(skill.path) } catch (error) {
      throw HttpError.coded(500, 'skill_open', { detail: errorText(error) })
    }
    return skill
  }
}

export const defaultSkillCatalog = new SkillCatalog()
