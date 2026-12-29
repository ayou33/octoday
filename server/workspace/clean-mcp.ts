import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { applyEdits, modify, parse } from 'jsonc-parser'
import type { JSONPath, ParseError } from 'jsonc-parser'
import { workbenchPaths } from '../preferences.ts'
import { atomicWrite, hookCommand, localManifest, serverEntry } from './mcp-setup.ts'

// Only an explicit local invocation may remove the old project-scoped entries.
const [target, option, extra] = process.argv.slice(2)
if (!target || extra || (option && option !== '--apply')) throw new Error('node server/workspace/clean-mcp.ts <directory> [--apply]')
const directory = realpathSync(target)
const manifest = localManifest(workbenchPaths(join(import.meta.dirname, '../..')).preferencesFile)
const files = ['.cursor/mcp.json', '.mcp.json', '.cursor/hooks.json', '.claude/settings.local.json']
const untracked = () => new Set(execFileSync('git', ['ls-files', '--others', '-z', '--', ...files],
  { cwd: directory, encoding: 'utf8', windowsHide: true }).split('\0'))

function cleanup(file: string, source: string) {
  const errors: ParseError[] = []
  const data = parse(source, errors, { allowTrailingComma: true })
  if (errors.length || !data || typeof data !== 'object') return
  let path: JSONPath
  let generated: unknown
  if (file.endsWith('mcp.json')) {
    const entry = serverEntry(manifest, directory)
    const id = ['octoday', 'front-day'].find(key => isDeepStrictEqual(data.mcpServers?.[key], entry))
    if (!id) return
    path = ['mcpServers', id]
    generated = { mcpServers: { [id]: entry } }
  } else {
    const claude = file.startsWith('.claude/')
    const command = hookCommand(manifest, directory, claude ? 'claude' : 'cursor')
    const event = claude ? 'SessionStart' : 'sessionStart'
    const entry = claude ? { hooks: [{ type: 'command', command, timeout: 5 }] } : { command }
    const entries = data.hooks?.[event]
    if (!Array.isArray(entries)) return
    const index = entries.findIndex(item => isDeepStrictEqual(item, entry))
    if (index < 0) return
    path = ['hooks', event, index]
    generated = { ...claude ? {} : { version: 1 }, hooks: { [event]: [entry] } }
  }
  // Only remove whole files when they contain exactly the generated JSON.
  if (isDeepStrictEqual(data, generated) && source.trim() === JSON.stringify(generated, null, 2)) return ''
  const edits = modify(source, path, undefined, {})
  if (edits.some(edit => /\/\/|\/\*/.test(source.slice(edit.offset, edit.offset + edit.length)))) return
  return applyEdits(source, edits)
}

const candidates = untracked()
for (const file of files) {
  const path = join(directory, file)
  if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isSymbolicLink()) continue
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) continue
  if (!candidates.has(file)) { console.log('skip tracked', file); continue }
  const source = readFileSync(path, 'utf8')
  const next = cleanup(file, source)
  if (next === undefined) { console.log('skip unmatched', file); continue }
  console.log(option ? 'apply' : 'preview', next ? 'remove entry' : 'remove file', file)
  if (!option) continue
  if (!untracked().has(file) || readFileSync(path, 'utf8') !== source) throw new Error('Configuration changed')
  if (next) atomicWrite(path, next, stat.mode)
  else unlinkSync(path)
}
