import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { collectStyleDebt, compareStyleDebt } from '../scripts/check-styles.ts'
import type { StyleDebtBaseline } from '../scripts/check-styles.ts'
import { guestCss } from '../server/collaboration/guest-styles.ts'
import { guestJs } from '../server/collaboration/guest-client.ts'

const root = resolve(import.meta.dirname, '..')

test('样式债务不超过已冻结基线', () => {
  const baselinePath = resolve(root, 'scripts/style-debt-baseline.json')
  assert.equal(existsSync(baselinePath), true)
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as StyleDebtBaseline
  const report = collectStyleDebt(root)
  assert.deepEqual(compareStyleDebt(report, baseline), [])
})

test('样式基线与人工回归矩阵可查阅', () => {
  const doc = readFileSync(resolve(root, 'docs/style-baseline.md'), 'utf8')
  for (const heading of ['## 最小标准基线', '## 样式债务检查', '## 固定人工回归矩阵']) {
    assert.ok(doc.includes(heading), heading)
  }
  assert.match(doc, /pnpm style:check/)
  assert.match(doc, /pnpm style:baseline/)
  assert.match(doc, /#\/runs\/:id/)
})

function cssFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'assets') out.push(...cssFiles(full))
    } else if (entry.name.endsWith('.css') && entry.name !== 'tokens.css') out.push(full)
  }
  return out
}

test('字重与非几何行高使用语义 Token', () => {
  const sources = cssFiles(resolve(root, 'src')).map(file => [file, readFileSync(file, 'utf8')] as const)
  sources.push(['guestCss', guestCss])
  for (const [name, css] of sources) {
    for (const match of css.matchAll(/font-weight:\s*([^;}]+)/g)) {
      const value = match[1].trim()
      assert.ok(value === 'inherit' || value.startsWith('var(--weight-'), `${name}: 非 Token 字重 ${value}`)
    }
    for (const match of css.matchAll(/line-height:\s*([^;}]+)/g)) {
      const value = match[1].trim()
      const geometry = value === '0' || value.endsWith('px') || value.includes('calc(') || value === 'var(--rich-line-height)'
      assert.ok(geometry || value.startsWith('var(--leading-'), `${name}: 非 Token 行高 ${value}`)
    }
  }
})

test('按钮字重统一与 Todo 刷新/主按钮样式不被覆盖', () => {
  const layout = readFileSync(resolve(root, 'src/styles/layout.css'), 'utf8')
  assert.match(layout, /\.history-switch \.button, \.mcp-switch \.button \{\s*font-size: var\(--text-sm\);\s*font-weight: var\(--weight-control\);\s*\}/)
  const todos = readFileSync(resolve(root, 'src/todos-page/todos.css'), 'utf8')
  assert.ok(todos.indexOf('.todos-refresh {') > todos.indexOf('.todos-button {'))
  assert.ok(todos.indexOf('.todos-refresh:hover:not(:disabled) {') > todos.indexOf('.todos-button:hover:not(:disabled) {'))
  assert.match(todos, /\.todos-button\.primary \{[^}]*linear-gradient\(180deg, var\(--primary-1\), var\(--primary-2\)\)/)
})

test('访客页复用主 Token 色板且无原生弹窗', () => {
  for (const alias of ['--bg: var(--canvas);', '--brand: var(--brand-ink);', '--brand-soft: var(--brand-tint);', '--scrim: var(--overlay);']) {
    assert.ok(guestCss.includes(alias), alias)
  }
  assert.ok(guestCss.includes('--surface: #ffffff;'), '访客浅色表面色直接来自 tokens.css')
  assert.doesNotMatch(guestJs, /\b(?:window\.)?(?:alert|confirm)\s*\(/)
  assert.doesNotMatch(guestJs, /\.(?:onCancel|onClose)\b/)
})
