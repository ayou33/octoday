import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const RULES = ['colorLiterals', 'nonStandardFontSizes', 'nonStandardRadii', 'rawZIndex'] as const
const HARD_RULES = ['nonStandardFontWeights', 'nonStandardLineHeights'] as const
type RuleName = typeof RULES[number]
type HardRuleName = typeof HARD_RULES[number]

export interface StyleViolation {
  file: string
  line: number
  property: string
  value: string
}

export interface StyleMetric {
  total: number
  files: Record<string, number>
}

export interface StyleDebtBaseline {
  version: 1
  colorLiterals: StyleMetric
  nonStandardFontSizes: StyleMetric
  nonStandardRadii: StyleMetric
  rawZIndex: StyleMetric
  unusedCustomProperties: string[]
}

export interface StyleDebtReport {
  baseline: StyleDebtBaseline
  details: Record<RuleName, StyleViolation[]>
  hard: Record<HardRuleName, StyleViolation[]>
}

export interface StyleDebtDiff {
  rule: RuleName | HardRuleName | 'unusedCustomProperties'
  file?: string
  current: number
  limit: number
  samples: StyleViolation[]
}

const FONT_SIZE_ALLOWED = new Set(['11px', '24px', '30px', 'inherit'])
const FONT_SIZE_CLAMP = 'clamp(25px, 2.4vw, 30px)'
const COLOR_PATTERN = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\(/i
const RADIUS_PROPERTY = /^border-(?:(?:start|end)-(?:start|end)-)?radius$/i

function toPosix(path: string) {
  return path.split(sep).join('/')
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = resolve(dir, entry.name)
    return entry.isDirectory() ? walk(full) : [full]
  })
}

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function normalizeValue(value: string) {
  return value.toLowerCase().replace(/\s+/g, ' ').replace(/!important$/, '').trim()
}

function lineAt(source: string, index: number) {
  let line = 1
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (source.charCodeAt(cursor) === 10) line += 1
  }
  return line
}

function declarations(source: string) {
  const cleaned = stripComments(source)
  const found: { property: string; value: string; index: number }[] = []
  const pattern = /(^|[;{])\s*([a-zA-Z-][\w-]*)\s*:\s*([^;{}]+?)\s*(?=;|})/g
  for (const match of cleaned.matchAll(pattern)) {
    found.push({ property: match[2], value: match[3].trim(), index: (match.index ?? 0) + match[1].length })
  }
  return { cleaned, found }
}

function isStandardFontSize(property: string, value: string) {
  const normalized = normalizeValue(value)
  if (property.toLowerCase() === 'font') {
    return normalized === 'inherit' || !/\d+(?:\.\d+)?px/.test(normalized)
  }
  if (/^var\(--text-[a-z0-9-]+\)$/.test(normalized)) return true
  if (FONT_SIZE_ALLOWED.has(normalized)) return true
  return normalized === FONT_SIZE_CLAMP
}

export function isStandardRadius(value: string) {
  const normalized = normalizeValue(value)
  if (!normalized) return false
  const withoutTokens = normalized
    .replace(/calc\([^()]*var\(--radius-[a-z0-9-]+\)[^()]*\)/g, 'TOKEN')
    .replace(/var\(--radius-[a-z0-9-]+\)/g, 'TOKEN')
  return withoutTokens.split(/[\s/]+/).filter(Boolean)
    .every(part => part === 'TOKEN' || part === '0' || part === '50%' || part === 'inherit')
}

export function isStandardFontWeight(value: string) {
  const normalized = normalizeValue(value)
  return normalized === 'inherit' || /^var\(--weight-[a-z0-9-]+\)$/.test(normalized)
}

export function isStandardLineHeight(value: string) {
  const normalized = normalizeValue(value)
  return normalized === '0' || normalized.endsWith('px') || normalized.includes('calc(')
    || normalized === 'var(--rich-line-height)' || /^var\(--leading-[a-z0-9-]+\)$/.test(normalized)
}

export function isStandardZIndex(value: string) {
  const normalized = normalizeValue(value)
  // Global shell and floating layers must use --z-* tokens; only local component stacks in -1..3 are raw.
  return normalized === 'auto' || /^var\(--z-[a-z0-9-]+\)$/.test(normalized) || normalized === '-1' || /^[0-3]$/.test(normalized)
}

function collectMetric(details: StyleViolation[]): StyleMetric {
  const files: Record<string, number> = {}
  for (const item of details) files[item.file] = (files[item.file] ?? 0) + 1
  return {
    total: details.length,
    files: Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right))),
  }
}

export function collectStyleDebt(root = resolve(import.meta.dirname, '..')): StyleDebtReport {
  const srcFiles = walk(resolve(root, 'src'))
  const styleFiles = [
    ...srcFiles.filter(file => file.endsWith('.css') && !toPosix(relative(root, file)).startsWith('src/assets/')),
    resolve(root, 'server/collaboration/guest-styles.ts'),
  ].filter(file => existsSync(file))
  const usageFiles = [
    ...srcFiles.filter(file => /\.(css|ts|tsx)$/.test(file) && !toPosix(relative(root, file)).startsWith('src/assets/')),
    resolve(root, 'server/collaboration/guest-styles.ts'),
  ].filter(file => existsSync(file))

  const details: Record<RuleName, StyleViolation[]> = {
    colorLiterals: [],
    nonStandardFontSizes: [],
    nonStandardRadii: [],
    rawZIndex: [],
  }
  const hard: Record<HardRuleName, StyleViolation[]> = {
    nonStandardFontWeights: [],
    nonStandardLineHeights: [],
  }
  const definitions = new Set<string>()
  const uses = new Set<string>()

  for (const file of styleFiles) {
    const relativeFile = toPosix(relative(root, file))
    const { cleaned, found } = declarations(readFileSync(file, 'utf8'))
    const checkColor = relativeFile !== 'src/styles/tokens.css'
    for (const item of found) {
      const property = item.property
      const value = item.value
      const line = lineAt(cleaned, item.index)
      if (property.startsWith('--')) definitions.add(property)
      if (checkColor && COLOR_PATTERN.test(value)) {
        details.colorLiterals.push({ file: relativeFile, line, property, value })
      }
      const lower = property.toLowerCase()
      if ((lower === 'font-size' || lower === 'font') && !isStandardFontSize(lower, value)) {
        details.nonStandardFontSizes.push({ file: relativeFile, line, property, value })
      }
      if (RADIUS_PROPERTY.test(property) && !isStandardRadius(value)) {
        details.nonStandardRadii.push({ file: relativeFile, line, property, value })
      }
      if (lower === 'z-index' && !isStandardZIndex(value)) {
        details.rawZIndex.push({ file: relativeFile, line, property, value })
      }
      if (lower === 'font-weight' && !isStandardFontWeight(value)) {
        hard.nonStandardFontWeights.push({ file: relativeFile, line, property, value })
      }
      if (lower === 'line-height' && !isStandardLineHeight(value)) {
        hard.nonStandardLineHeights.push({ file: relativeFile, line, property, value })
      }
    }
  }

  for (const file of usageFiles) {
    const source = file.endsWith('.css') || file.endsWith('guest-styles.ts')
      ? stripComments(readFileSync(file, 'utf8'))
      : readFileSync(file, 'utf8')
    for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) uses.add(match[1])
  }

  const baseline: StyleDebtBaseline = {
    version: 1,
    colorLiterals: collectMetric(details.colorLiterals),
    nonStandardFontSizes: collectMetric(details.nonStandardFontSizes),
    nonStandardRadii: collectMetric(details.nonStandardRadii),
    rawZIndex: collectMetric(details.rawZIndex),
    unusedCustomProperties: [...definitions].filter(name => !uses.has(name)).sort(),
  }
  return { baseline, details, hard }
}

export function compareStyleDebt(report: StyleDebtReport, baseline: StyleDebtBaseline): StyleDebtDiff[] {
  const diffs: StyleDebtDiff[] = []
  for (const rule of HARD_RULES) {
    const items = report.hard[rule]
    if (items.length) {
      diffs.push({ rule, current: items.length, limit: 0, samples: items.slice(0, 8) })
    }
  }
  for (const rule of RULES) {
    const current = report.baseline[rule]
    const limit = baseline[rule]
    if (current.total > limit.total) {
      diffs.push({
        rule,
        current: current.total,
        limit: limit.total,
        samples: report.details[rule].slice(0, 8),
      })
    }
    for (const [file, count] of Object.entries(current.files)) {
      const fileLimit = limit.files[file] ?? 0
      if (count > fileLimit) {
        diffs.push({
          rule,
          file,
          current: count,
          limit: fileLimit,
          samples: report.details[rule].filter(item => item.file === file).slice(0, 5),
        })
      }
    }
  }
  const allowedUnused = new Set(baseline.unusedCustomProperties)
  for (const name of report.baseline.unusedCustomProperties) {
    if (!allowedUnused.has(name)) {
      diffs.push({ rule: 'unusedCustomProperties', file: name, current: 1, limit: 0, samples: [] })
    }
  }
  return diffs
}

function printSummary(report: StyleDebtReport, baseline: StyleDebtBaseline) {
  for (const rule of RULES) {
    const current = report.baseline[rule]
    const limit = baseline[rule]
    const trend = current.total < limit.total ? ` (${limit.total - current.total} below baseline)` : ''
    console.log(`${rule}: ${current.total} / baseline ${limit.total}${trend}`)
  }
  console.log(`unusedCustomProperties: ${report.baseline.unusedCustomProperties.length} / baseline ${baseline.unusedCustomProperties.length}`)
  for (const rule of HARD_RULES) {
    console.log(`${rule}: ${report.hard[rule].length} (hard gate, baseline is always 0)`)
  }
}

function main() {
  const root = resolve(import.meta.dirname, '..')
  const baselinePath = resolve(root, 'scripts/style-debt-baseline.json')
  const report = collectStyleDebt(root)
  if (process.argv.includes('--update-baseline')) {
    writeFileSync(baselinePath, `${JSON.stringify(report.baseline, null, 2)}\n`)
    console.log(`Wrote style debt baseline: ${toPosix(relative(root, baselinePath))}`)
    printSummary(report, report.baseline)
    return
  }
  if (!existsSync(baselinePath)) {
    console.error('Missing scripts/style-debt-baseline.json; run pnpm style:baseline first')
    process.exitCode = 1
    return
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as StyleDebtBaseline
  const diffs = compareStyleDebt(report, baseline)
  printSummary(report, baseline)
  if (!diffs.length) return
  console.error('\nChanges exceeding the style baseline:')
  for (const diff of diffs) {
    if (diff.rule === 'unusedCustomProperties') {
      console.error(`- Unused variable ${diff.file}`)
      continue
    }
    const scope = diff.file ? `${diff.file}: ${diff.current} > ${diff.limit}` : `${diff.rule}: ${diff.current} > ${diff.limit}`
    console.error(`- ${scope}`)
    for (const sample of diff.samples) console.error(`    ${sample.file}:${sample.line} ${sample.property}: ${sample.value}`)
  }
  console.error('\nReuse existing tokens and shared styles; when only reducing existing debt, confirm the visual result and run pnpm style:baseline to update the baseline.')
  process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
