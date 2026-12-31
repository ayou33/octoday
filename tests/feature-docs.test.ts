import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '..')
const modules = resolve(root, 'docs/features')
const read = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const folders = readdirSync(modules, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
const index = resolve(modules, 'README.md')
const statusPattern = /^(?:Planned|Technical validation|In progress|Partially implemented|Implemented|Decommissioned)$/

function withoutFencedCode(text: string): string {
  const lines: string[] = []
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (!fenced) lines.push(line)
  }
  return lines.join('\n')
}

function anchorSlugs(text: string): Set<string> {
  const slugs = new Set<string>()
  const counts = new Map<string, number>()
  const visible = withoutFencedCode(text)
  for (const [, id] of visible.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) slugs.add(id)
  for (const line of visible.split('\n')) {
    const heading = line.match(/^(?: {0,3})#{1,6}\s+(.+?)\s*#*\s*$/)?.[1]
    if (!heading) continue
    const plain = heading
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/[*_~]/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
    const duplicate = counts.get(plain) ?? 0
    counts.set(plain, duplicate + 1)
    slugs.add(duplicate === 0 ? plain : `${plain}-${duplicate}`)
  }
  return slugs
}

function markdownFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) return markdownFiles(path)
    return entry.name.endsWith('.md') ? [path] : []
  })
}

test('module documents and index correspond one-to-one, with matching status', () => {
  const entries = [...read(index).matchAll(/^\| \[[^\]]+\]\(([a-z0-9-]+)\/README\.md\) \| ([^|]+?) \|/gm)]
  assert.deepEqual(entries.map(match => match[1]).sort(), [...folders].sort())
  for (const [, folder, status] of entries) {
    const text = read(resolve(modules, folder, 'README.md'))
    assert.match(status, statusPattern)
    assert.equal(text.match(/^# .+\n\nStatus: (.+)$/m)?.[1], status, folder)
    assert.ok(!existsSync(resolve(modules, folder, 'plan.md')), folder)
  }
})

test('product positioning precedes evolution goals and developer documentation links and anchors resolve', () => {
  const rules = resolve(root, 'AGENTS.md')
  assert.match(read(rules), /^## Product positioning\n[\s\S]*^## Code standards and evolution goals$/m)
  const files = [rules, ...markdownFiles(resolve(root, 'docs'))]
  const anchorCache = new Map<string, Set<string>>()
  const slugsFor = (path: string) => {
    let slugs = anchorCache.get(path)
    if (!slugs) {
      slugs = anchorSlugs(read(path))
      anchorCache.set(path, slugs)
    }
    return slugs
  }
  const broken: string[] = []
  for (const file of files) {
    const text = withoutFencedCode(read(file)).replace(/`[^`]*`/g, '')
    for (const [, rawTarget] of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/|#?$)/i.test(rawTarget)) continue
      const [rawPath, fragment = ''] = rawTarget.split('#')
      if (!rawPath) continue
      const target = resolve(dirname(file), decodeURIComponent(rawPath))
      if (!existsSync(target)) {
        broken.push(`${relative(root, file)}: ${rawTarget}`)
        continue
      }
      if (!fragment || !statSync(target).isFile() || !target.endsWith('.md')) continue
      const anchor = decodeURIComponent(fragment).replace(/^anchor-/, '')
      if (!slugsFor(target).has(anchor)) broken.push(`${relative(root, file)}: ${rawTarget}`)
    }
  }
  assert.deepEqual(broken, [])
})
