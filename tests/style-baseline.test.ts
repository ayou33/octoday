import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  collectStyleDebt,
  compareStyleDebt,
  isStandardFontWeight,
  isStandardLineHeight,
  isStandardRadius,
  isStandardZIndex,
} from '../scripts/check-styles.ts'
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

test('字重、非几何行高与混合圆角硬门禁', () => {
  const report = collectStyleDebt(root)
  assert.deepEqual(report.hard, { nonStandardFontWeights: [], nonStandardLineHeights: [] })
  const baseline = JSON.parse(readFileSync(resolve(root, 'scripts/style-debt-baseline.json'), 'utf8')) as StyleDebtBaseline
  const injected = {
    ...report,
    hard: { ...report.hard, nonStandardFontWeights: [{ file: 'demo.css', line: 1, property: 'font-weight', value: '600' }] },
  }
  assert.ok(compareStyleDebt(injected, baseline).some(diff => diff.rule === 'nonStandardFontWeights'))

  assert.equal(isStandardRadius('var(--radius-sm)'), true)
  assert.equal(isStandardRadius('0 var(--radius-sm)'), true)
  assert.equal(isStandardRadius('50%'), true)
  assert.equal(isStandardRadius('0'), true)
  assert.equal(isStandardRadius('calc(var(--radius-card) - 1px) calc(var(--radius-card) - 1px) 0 0'), true)
  assert.equal(isStandardRadius('var(--radius-sm) 3px'), false)
  assert.equal(isStandardRadius('3px var(--radius-sm)'), false)
  assert.equal(isStandardRadius('0 2px 2px 0'), false)

  assert.equal(isStandardFontWeight('var(--weight-control)'), true)
  assert.equal(isStandardFontWeight('inherit'), true)
  assert.equal(isStandardFontWeight('600'), false)
  assert.equal(isStandardFontWeight('var(--weight-control) 600'), false)

  assert.equal(isStandardLineHeight('var(--leading-body)'), true)
  assert.equal(isStandardLineHeight('20px'), true)
  assert.equal(isStandardLineHeight('0'), true)
  assert.equal(isStandardLineHeight('calc(1em + 4px)'), true)
  assert.equal(isStandardLineHeight('1.5'), false)

  assert.equal(isStandardZIndex('var(--z-popover)'), true)
  assert.equal(isStandardZIndex('auto'), true)
  assert.equal(isStandardZIndex('-1'), true)
  assert.equal(isStandardZIndex('3'), true)
  assert.equal(isStandardZIndex('4'), false)
  assert.equal(isStandardZIndex('20'), false)
  assert.equal(isStandardZIndex('-2'), false)
})

test('非 Token 字号与圆角仅限已登记例外清单', () => {
  const report = collectStyleDebt(root)
  const signature = (item: { file: string; property: string; value: string }) => `${item.file} | ${item.property} | ${item.value}`
  const allowedFonts = [
    'src/styles/base.css | font-size | 16px',
    'src/styles/responsive.css | font-size | 16px',
    'src/styles/run.css | font-size | 16px',
    'src/styles/run.css | font-size | 16px',
    'src/styles/run.css | font-size | 20px',
    'src/styles/views.css | font-size | 16px',
    'src/styles/views.css | font-size | 19px',
    'src/styles/views.css | font-size | 22px',
  ].sort()
  // run.css 的 16px 有两处（.markdown h2 与 520px 输入框防缩放），补充选择器区分见 docs/style-baseline.md。
  assert.deepEqual(report.details.nonStandardFontSizes.map(signature).sort(), allowedFonts)
  assert.deepEqual(report.details.nonStandardRadii.map(signature).sort(), [
    'src/styles/plans.css | border-radius | 1px',
    'src/styles/run.css | border-radius | 2px',
    'src/styles/views.css | border-radius | 3px',
    'src/styles/views.css | border-start-end-radius | 3px',
    'src/styles/views.css | border-end-end-radius | 3px',
    'src/styles/views.css | border-start-start-radius | 3px',
    'src/styles/views.css | border-end-start-radius | 3px',
    'src/todos-page/todos.css | border-radius | 0 2px 2px 0',
  ].sort())
})

test('meta theme-color 与 tokens.css 的 --canvas 保持一致', () => {
  const tokens = readFileSync(resolve(root, 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rootCanvas = tokens.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1].match(/--canvas:\s*(#[0-9a-f]{6})/i)?.[1]?.toLowerCase()
  const darkCanvas = tokens.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1].match(/--canvas:\s*(#[0-9a-f]{6})/i)?.[1]?.toLowerCase()
  assert.ok(rootCanvas && darkCanvas, 'tokens.css 须定义浅色与深色 --canvas')

  for (const relative of ['src/preferences/theme.ts', 'public/theme-init.js']) {
    const source = readFileSync(resolve(root, relative), 'utf8')
    const match = source.match(/'?dark'?\s*\?\s*'(#[0-9a-f]{6})'\s*:\s*'(#[0-9a-f]{6})'/i)
    assert.ok(match, `${relative} 缺少 dark ? 深色 : 浅色 的 meta 颜色表达式`)
    assert.equal(match[1].toLowerCase(), darkCanvas, `${relative} 深色 meta 色须等于 --canvas`)
    assert.equal(match[2].toLowerCase(), rootCanvas, `${relative} 浅色 meta 色须等于 --canvas`)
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

test('全站复选框统一为 input 自绘样式，无 check-soft 变体残留', () => {
  const layout = readFileSync(resolve(root, 'src/styles/layout.css'), 'utf8')
  assert.ok(!layout.includes('.check-soft'), 'layout.css 不应保留 .check-soft')
  assert.match(layout, /input\[type=checkbox\] \{[^}]*appearance: none;[^}]*border-radius: var\(--radius-check\);/)
  assert.match(layout, /input\[type=checkbox\]:checked \{[^}]*background-image: var\(--checkbox-check\);/)
  assert.match(layout, /@media \(forced-colors: active\) \{\s*input\[type=checkbox\] \{ appearance: auto; background-image: none; \}/)
  const ui = readFileSync(resolve(root, 'src/components/ui.tsx'), 'utf8')
  assert.ok(!ui.includes('check-soft'), 'Check 组件不应再渲染 check-soft SVG 变体')
})

test('Lucide 图标尺寸收敛到统一档位且线宽一致', () => {
  const allowed = new Set(['12', '14', '15', '17', '20'])
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.tsx')) files.push(full)
    }
  }
  walk(resolve(root, 'src'))
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    for (const match of content.matchAll(/<([A-Z][A-Za-z0-9]*)\b[^<>]*?\bsize=\{(\d+)\}/g)) {
      assert.ok(allowed.has(match[2]), `${file}: 图标 ${match[1]} size={${match[2]}} 不在 12/14/15/17/20 档位`)
    }
    for (const match of content.matchAll(/<([A-Z][A-Za-z0-9]*)\b[^<>]*?\bstrokeWidth=/g)) {
      assert.fail(`${file}: 图标组件 ${match[1]} 不应单独覆盖 strokeWidth，统一默认线宽`)
    }
  }
})

test('近似断点不回潮且纯 hover 规则受 hover 媒体或焦点配对约束', () => {
  const retired = new Set(['980', '900', '700', '600', '520', '420'])
  const cssFiles: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.css')) cssFiles.push(full)
    }
  }
  walk(resolve(root, 'src'))
  for (const file of cssFiles) {
    const content = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of content.matchAll(/@media[^{]*\bmax-width\s*:\s*(\d+)px/g)) {
      assert.ok(!retired.has(match[1]), `${file}: 断点 ${match[1]}px 已合并，不应回潮`)
    }
    for (const match of content.matchAll(/@media\s*\(hover:/g)) {
      // ensure hover blocks exist but do not contain forced-colors / print overrides stripped below
    }
    // Strip @media (hover: ...) blocks; outside them hover selectors must pair focus or .quiet-actions
    let outside = ''
    let cursor = 0
    for (const match of [...content.matchAll(/@media\s*\(hover:[^{]+\{/g)]) {
      let depth = 1, j = match.index + match[0].length
      while (j < content.length && depth > 0) { if (content[j] === '{') depth++; else if (content[j] === '}') depth--; j++ }
      outside += content.slice(cursor, match.index)
      cursor = j
    }
    outside += content.slice(cursor)
    const splitTop = (s: string) => {
      const parts: string[] = []
      let depth = 0, start = 0
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '(') depth++
        else if (s[i] === ')') depth--
        else if (s[i] === ',' && depth === 0) { parts.push(s.slice(start, i)); start = i + 1 }
      }
      parts.push(s.slice(start))
      return parts
    }
    for (const m of outside.matchAll(/([^{}]*:hover[^{}]*)\{/g)) {
      const selectors = splitTop(m[1])
      for (const s of selectors) {
        if (!s.includes(':hover')) continue
        assert.ok(s.includes(':focus') || s.includes('.quiet-actions'), `${file}: 未包裹于 hover 媒体且无 focus/quiet 配对的 hover：${s.trim()}`)
      }
    }
  }
  assert.ok(guestCss.includes('@media (hover: hover)'))
  const runCss = readFileSync(resolve(root, 'src/styles/run.css'), 'utf8')
  assert.match(runCss, /@media \(max-width: 760px\) \{\s*\/\*[^*]*\*\/\s*\.log-toolbar \{ padding-block-start: 14px; \}/)
  const todosCss = readFileSync(resolve(root, 'src/todos-page/todos.css'), 'utf8')
  assert.ok(todosCss.includes('@media (hover: none)') && todosCss.includes('.todos-item-actions { opacity: 1; }'))
})

test('三端确认框初始焦点、aria 关联与模态滚动锁一致', () => {
  const ui = readFileSync(resolve(root, 'src/components/ui.tsx'), 'utf8')
  assert.match(ui, /initialFocusRef=\{cancelRef\}/)
  assert.match(ui, /describedBy=\{description \? descriptionId : undefined\}/)
  const todosMain = readFileSync(resolve(root, 'src/todos-page/main.tsx'), 'utf8')
  assert.ok(todosMain.includes('aria-describedby="todos-confirm-desc"') && todosMain.includes('cancelRef.current?.focus'))
  const todosCss = readFileSync(resolve(root, 'src/todos-page/todos.css'), 'utf8')
  assert.ok(todosCss.includes('html:has(dialog:modal) { overflow: hidden;'))
  assert.ok(guestCss.includes('html:has(dialog:modal) { overflow: hidden;'))
  assert.ok(guestJs.includes("'aria-labelledby','guest-confirm-title-'") && guestJs.includes("'aria-describedby','guest-confirm-desc-'"))
  assert.ok(!guestJs.includes("setAttribute('aria-label',t.confirmAction)"), '访客确认框不应保留与 h2 重复的 aria-label')
})

test('访客页复用主 Token 色板且无原生弹窗', () => {
  for (const alias of ['--bg: var(--canvas);', '--brand: var(--brand-ink);', '--brand-soft: var(--brand-tint);', '--scrim: var(--overlay);']) {
    assert.ok(guestCss.includes(alias), alias)
  }
  assert.ok(guestCss.includes('--surface: #ffffff;'), '访客浅色表面色直接来自 tokens.css')
  assert.doesNotMatch(guestJs, /\b(?:window\.)?(?:alert|confirm)\s*\(/)
  assert.doesNotMatch(guestJs, /\.(?:onCancel|onClose)\b/)
})
