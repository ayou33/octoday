import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '..')
const han = /[\p{Script=Han}]/u

function markdownFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) return markdownFiles(path)
    return entry.name.endsWith('.md') && !entry.name.endsWith('.zh-CN.md') ? [path] : []
  })
}

function untranslatedLines(path: string): string[] {
  const lines = readFileSync(path, 'utf8').replaceAll('\r\n', '\n').split('\n')
  const failures: string[] = []
  let fenced = false
  let example = false
  let comment = false
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (line.includes('<!-- localization-example:start -->') || line.includes('<!-- localization-example:end -->')) {
      example = line.includes(':start -->')
      continue
    }
    if (line.startsWith('```') || line.startsWith('~~~')) {
      fenced = !fenced
      continue
    }
    if (fenced || example) continue
    // The language switch names its target language in that language.
    if (index === 0 && line.includes('|') && line.includes('.zh-CN.md')) continue
    let visible = raw
    if (comment) {
      if (visible.includes('-->')) {
        visible = visible.slice(visible.indexOf('-->') + 3)
        comment = false
      } else {
        continue
      }
    }
    while (visible.includes('<!--')) {
      const start = visible.indexOf('<!--')
      const end = visible.indexOf('-->', start + 4)
      if (end === -1) {
        visible = visible.slice(0, start)
        comment = true
        break
      }
      visible = `${visible.slice(0, start)}${visible.slice(end + 3)}`
    }
    visible = visible.replace(/`[^`]*`/g, '')
    if (han.test(visible)) failures.push(`${index + 1}: ${raw}`)
  }
  return failures
}

test('developer documentation prose is maintained in English', () => {
  const files = [resolve(root, 'AGENTS.md'), ...markdownFiles(resolve(root, 'docs'))]
  const failures = files.flatMap(path => untranslatedLines(path).map(line => `${path.slice(root.length + 1)}:${line}`))
  assert.deepEqual(failures, [])
})

test('documents linked directly from README keep a Chinese translation', () => {
  const readme = readFileSync(resolve(root, 'README.md'), 'utf8')
  const linked = new Set(
    [...readme.matchAll(/\]\((docs\/[^)#\s]+\.md)(?:#[^)]*)?\)/g)]
      .map(match => match[1])
      .filter(path => !path.endsWith('.zh-CN.md')),
  )
  assert.ok(linked.size >= 5)
  for (const path of linked) {
    const chinese = path.replace(/\.md$/, '.zh-CN.md')
    assert.ok(existsSync(resolve(root, chinese)), `${path} is linked from README.md but ${chinese} is missing`)
  }
})
