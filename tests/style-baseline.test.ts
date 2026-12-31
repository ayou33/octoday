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

test('style debt does not exceed the frozen baseline', () => {
  const baselinePath = resolve(root, 'scripts/style-debt-baseline.json')
  assert.equal(existsSync(baselinePath), true)
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as StyleDebtBaseline
  const report = collectStyleDebt(root)
  assert.deepEqual(compareStyleDebt(report, baseline), [])
})

test('style baseline and manual regression matrix are available', () => {
  const doc = readFileSync(resolve(root, 'docs/style-baseline.md'), 'utf8')
  for (const heading of ['## Minimum standard baseline', '## Style debt checks', '## Fixed manual regression matrix']) {
    assert.ok(doc.includes(heading), heading)
  }
  assert.match(doc, /pnpm style:check/)
  assert.match(doc, /pnpm style:baseline/)
  assert.match(doc, /#\/runs\/:id/)
})

test('font weight, non-geometric line height, and mixed radius hard gates', () => {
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

test('non-token font sizes and radii are limited to the registered exceptions', () => {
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
  // run.css has two 16px uses (.markdown h2 and the 520px input zoom guard); see docs/style-baseline.md for the distinguishing selectors.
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

test('meta theme-color matches --canvas in tokens.css', () => {
  const tokens = readFileSync(resolve(root, 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rootCanvas = tokens.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1].match(/--canvas:\s*(#[0-9a-f]{6})/i)?.[1]?.toLowerCase()
  const darkCanvas = tokens.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1].match(/--canvas:\s*(#[0-9a-f]{6})/i)?.[1]?.toLowerCase()
  assert.ok(rootCanvas && darkCanvas, 'tokens.css must define both light and dark --canvas')

  for (const relative of ['src/preferences/theme.ts', 'public/theme-init.js']) {
    const source = readFileSync(resolve(root, relative), 'utf8')
    const match = source.match(/'?dark'?\s*\?\s*'(#[0-9a-f]{6})'\s*:\s*'(#[0-9a-f]{6})'/i)
    assert.ok(match, `${relative} is missing the dark/light meta color expression`)
    assert.equal(match[1].toLowerCase(), darkCanvas, `${relative} dark meta color must equal --canvas`)
    assert.equal(match[2].toLowerCase(), rootCanvas, `${relative} light meta color must equal --canvas`)
  }
})

test('button weight is unified and Todo refresh/primary button styles are not overridden', () => {
  const layout = readFileSync(resolve(root, 'src/styles/layout.css'), 'utf8')
  assert.match(layout, /\.history-switch \.button, \.mcp-switch \.button \{\s*font-size: var\(--text-sm\);\s*font-weight: var\(--weight-control\);\s*\}/)
  const todos = readFileSync(resolve(root, 'src/todos-page/todos.css'), 'utf8')
  assert.ok(todos.indexOf('.todos-refresh {') > todos.indexOf('.todos-button {'))
  assert.ok(todos.indexOf('.todos-refresh:hover:not(:disabled) {') > todos.indexOf('.todos-button:hover:not(:disabled) {'))
  assert.match(todos, /\.todos-button\.primary \{[^}]*linear-gradient\(180deg, var\(--primary-1\), var\(--primary-2\)\)/)
})

test('all checkboxes use the shared custom input style with no remaining check-soft variant', () => {
  const layout = readFileSync(resolve(root, 'src/styles/layout.css'), 'utf8')
  assert.ok(!layout.includes('.check-soft'), 'layout.css must not retain .check-soft')
  assert.match(layout, /input\[type=checkbox\] \{[^}]*appearance: none;[^}]*border-radius: var\(--radius-check\);/)
  assert.match(layout, /input\[type=checkbox\]:checked \{[^}]*background-image: var\(--checkbox-check\);/)
  assert.match(layout, /@media \(forced-colors: active\) \{\s*input\[type=checkbox\] \{ appearance: auto; background-image: none; \}/)
  const ui = readFileSync(resolve(root, 'src/components/ui.tsx'), 'utf8')
  assert.ok(!ui.includes('check-soft'), 'the Check component must not render the check-soft SVG variant')
})

test('Lucide icon sizes stay on the shared scale and stroke width is consistent', () => {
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
      assert.ok(allowed.has(match[2]), `${file}: icon ${match[1]} size={${match[2]}} is not one of 12/14/15/17/20`)
    }
    for (const match of content.matchAll(/<([A-Z][A-Za-z0-9]*)\b[^<>]*?\bstrokeWidth=/g)) {
      assert.fail(`${file}: icon component ${match[1]} must not override strokeWidth; use the shared default`)
    }
  }
})

test('retired breakpoints do not return and hover-only rules are guarded by hover media or focus pairing', () => {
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
      assert.ok(!retired.has(match[1]), `${file}: breakpoint ${match[1]}px was merged and must not return`)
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
        assert.ok(s.includes(':focus') || s.includes('.quiet-actions'), `${file}: hover selector is outside a hover media query and lacks focus/quiet pairing: ${s.trim()}`)
      }
    }
  }
  assert.ok(guestCss.includes('@media (hover: hover)'))
  const runCss = readFileSync(resolve(root, 'src/styles/run.css'), 'utf8')
  assert.match(runCss, /@media \(max-width: 760px\) \{\s*\/\*[^*]*\*\/\s*\.log-toolbar \{ padding-block-start: 14px; \}/)
  const todosCss = readFileSync(resolve(root, 'src/todos-page/todos.css'), 'utf8')
  assert.ok(todosCss.includes('@media (hover: none)') && todosCss.includes('.todos-item-actions { opacity: 1; }'))
})

test('initial focus, aria wiring, and modal scroll lock are consistent across all three confirmation dialogs', () => {
  const ui = readFileSync(resolve(root, 'src/components/ui.tsx'), 'utf8')
  assert.match(ui, /initialFocusRef=\{cancelRef\}/)
  assert.match(ui, /describedBy=\{description \? descriptionId : undefined\}/)
  const todosMain = readFileSync(resolve(root, 'src/todos-page/main.tsx'), 'utf8')
  assert.ok(todosMain.includes('aria-describedby="todos-confirm-desc"') && todosMain.includes('cancelRef.current?.focus'))
  const todosCss = readFileSync(resolve(root, 'src/todos-page/todos.css'), 'utf8')
  assert.ok(todosCss.includes('html:has(dialog:modal) { overflow: hidden;'))
  assert.ok(guestCss.includes('html:has(dialog:modal) { overflow: hidden;'))
  assert.ok(guestJs.includes("'aria-labelledby','guest-confirm-title-'") && guestJs.includes("'aria-describedby','guest-confirm-desc-'"))
  assert.ok(!guestJs.includes("setAttribute('aria-label',t.confirmAction)"), 'the guest confirmation dialog must not keep an aria-label that duplicates the h2')
})

test('the guest page reuses the main token palette and has no native dialogs', () => {
  for (const alias of ['--bg: var(--canvas);', '--brand: var(--brand-ink);', '--brand-soft: var(--brand-tint);', '--scrim: var(--overlay);']) {
    assert.ok(guestCss.includes(alias), alias)
  }
  assert.ok(guestCss.includes('--surface: #ffffff;'), 'the guest light surface color comes directly from tokens.css')
  assert.doesNotMatch(guestJs, /\b(?:window\.)?(?:alert|confirm)\s*\(/)
  assert.doesNotMatch(guestJs, /\.(?:onCancel|onClose)\b/)
})
