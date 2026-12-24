import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { TodoDocItem } from '../../shared/todos.ts'

const maxDocBytes = 1024 * 1024
const maxDocFiles = 2000

export function parseDocTodos(source: string, docPath: string) {
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const items: TodoDocItem[] = []
  const headings: { level: number; text: string }[] = []
  let fallbackTitle = basename(docPath).replace(/\.md$/i, '')
  let docTitle = ''
  let fence: { marker: string; length: number } | undefined
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const stripped = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(stripped)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      const length = fenceMatch[1].length
      if (!fence) fence = { marker, length }
      else if (marker === fence.marker && length >= fence.length && /^[`~]+$/.test(stripped)) fence = undefined
      continue
    }
    if (fence) continue
    const heading = /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const text = heading[2].trim()
      if (level === 1 && !docTitle) docTitle = text
      if (level > 1) {
        while (headings.length && headings.at(-1)!.level >= level) headings.pop()
        headings.push({ level, text })
      }
      continue
    }
    const task = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+?)\s*$/.exec(line)
    if (!task) continue
    const text = task[3].trim()
    if (!text) continue
    const lineNumber = index + 1
    items.push({
      id: `${docPath}:${lineNumber}`,
      docPath,
      docTitle: docTitle || fallbackTitle,
      heading: headings.map(entry => entry.text).join(' / '),
      text,
      checked: task[2].toLowerCase() === 'x',
      line: lineNumber,
    })
  }
  return items
}

async function collectMarkdown(directory: string, root: string, files: string[] = []) {
  if (files.length >= maxDocFiles) return files
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  })
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (files.length >= maxDocFiles) break
    if (entry.isSymbolicLink()) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const resolved = resolve(path)
      if (relative(root, resolved).startsWith('..')) continue
      await collectMarkdown(path, root, files)
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      files.push(path)
    }
  }
  return files
}

export async function scanDocsTodos(root: string): Promise<TodoDocItem[]> {
  const docsRoot = resolve(root, 'docs')
  const files = await collectMarkdown(docsRoot, docsRoot)
  const items: TodoDocItem[] = []
  for (const file of files) {
    const info = await stat(file).catch(() => null)
    if (!info?.isFile() || info.size > maxDocBytes) continue
    const source = await readFile(file, 'utf8').catch(() => '')
    if (!source) continue
    const docPath = relative(root, file).split(sep).join('/')
    items.push(...parseDocTodos(source, docPath))
  }
  return items
}
