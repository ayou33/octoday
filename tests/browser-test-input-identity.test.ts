import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  SOURCE_INPUT_FORMAT_VERSION,
  captureSourceInputs,
  collectLocalScriptDependencies,
  hashFileSet,
  sha256Buffer,
  validateBaseline,
} from '../scripts/browser-tests-core.ts'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

function writeTree(root: string, files: Record<string, string>) {
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(root, relativePath)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, 'utf8')
  }
}

function createIdentityFixture(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'octoday-input-identity-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  writeTree(root, {
    'server/index.ts': 'export const server = true\n',
    'shared/a.ts': 'export const shared = true\n',
    'src/App.tsx': 'export const app = true\n',
    'tests/fixtures/agent.ts': 'export const fixture = true\n',
    'tests/browser/alpha.spec.ts': "import { test } from 'node:test'\ntest('alpha', () => {})\n",
    'tests/support.ts': "import { sweep } from '../scripts/test-resource-registry.ts'\nexport const support = sweep\n",
    'scripts/browser-tests.ts': [
      "import { helper } from './browser-tests-core.ts'",
      "import { sweep } from './test-resource-registry.ts'",
      'export const runner = helper + sweep',
      '',
    ].join('\n'),
    'scripts/browser-tests-core.ts': [
      "import { shared } from './browser-test-report-shared.ts'",
      'export const helper = shared',
      '',
    ].join('\n'),
    'scripts/browser-test-report-shared.ts': 'export const shared = 1\n',
    'scripts/browser-test-verify.ts': "import { shared } from './browser-test-report-shared.ts'\nexport const verify = shared\n",
    'scripts/browser-test-reporter.ts': "import { shared } from './browser-test-report-shared.ts'\nexport default { shared }\n",
    'scripts/browser-tests-durations.ts': 'export default async function* durations() {}\n',
    'scripts/test-resource-registry.ts': 'export function sweep() { return 1 }\n',
    'scripts/rerun-browser-failures.ts': [
      "import { helper } from './browser-tests-core.ts'",
      "import { shared } from './browser-test-report-shared.ts'",
      'export const rerun = helper + shared',
      '',
    ].join('\n'),
    'scripts/browser-tests-serial-groups.json': '[]\n',
  })
  return root
}

/** Mirrors the pre-fix captureSourceInputs algorithm for legacy identity tests. */
function legacyCaptureSourceInputs(root: string) {
  const directories: Record<string, { sha256: string; fileCount: number; bytes: number }> = {}
  const hashDirectory = (directory: string) => {
    const absolute = join(root, directory)
    if (!existsSync(absolute)) return null
    const entries: string[] = []
    const walk = (current: string) => {
      for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const full = join(current, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile()) entries.push(full)
      }
    }
    walk(absolute)
    entries.sort((left, right) => left.localeCompare(right))
    const digest = createHash('sha256')
    let bytes = 0
    for (const file of entries) {
      const relativePath = file.slice(absolute.length + 1).replace(/\\/g, '/')
      const content = readFileSync(file)
      bytes += content.byteLength
      digest.update(`${relativePath}:${content.byteLength}:`)
      digest.update(content)
      digest.update('\n')
    }
    return { sha256: digest.digest('hex'), fileCount: entries.length, bytes }
  }
  for (const directory of ['server', 'shared', 'src', 'tests/browser', 'tests/fixtures']) {
    const hashed = hashDirectory(directory)
    if (hashed) directories[directory] = hashed
  }
  const files: Record<string, string> = {}
  const addFile = (relativePath: string) => {
    const full = join(root, relativePath)
    if (!existsSync(full)) return
    if (statSync(full).isFile()) files[relativePath] = sha256Buffer(readFileSync(full))
  }
  addFile('tests/support.ts')
  for (const [directory, prefix] of [['scripts', 'browser-test'], ['tests', 'browser-test']] as const) {
    const full = join(root, directory)
    if (!existsSync(full) || !statSync(full).isDirectory()) continue
    for (const entry of readdirSync(full, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!entry.isFile() || !entry.name.endsWith('.ts') || !entry.name.startsWith(prefix)) continue
      addFile(`${directory}/${entry.name}`)
    }
  }
  const lines: string[] = []
  for (const [name, value] of Object.entries(directories).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`dir:${name}:${value.sha256}:${value.fileCount}:${value.bytes}`)
  }
  for (const [name, value] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    lines.push(`file:${name}:${value}`)
  }
  return { directories, files, digest: sha256Buffer(lines.join('\n')) }
}

function deriveProductDigest(sourcesDigest: string): string {
  return sha256Buffer(JSON.stringify({
    node: process.version,
    packageJsonSha256: null,
    pnpmLockSha256: null,
    playwrightCore: null,
    dist: null,
    sources: sourcesDigest,
  }))
}

function createBaselineFixture(options: {
  baselineDir: string
  file: string
  fileContent: Buffer
  sourceInputs: unknown
  productDigest: string
  reportProductDigest: string
}) {
  const reportDir = join(options.baselineDir, 'reports')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = join(reportDir, 'shard-0.jsonl')
  const fileHash = sha256Buffer(options.fileContent)
  const fileSetSha256 = hashFileSet([options.file], { [options.file]: fileHash })
  const records = [
    { type: 'run_start', productDigest: options.reportProductDigest, runId: 'legacy-baseline-run' },
    {
      type: 'case', file: options.file, fullName: 'alpha', path: ['alpha'], line: 1, column: 1, occurrence: 1,
      outcome: 'pass', passed: true,
    },
    { type: 'file_complete', file: options.file, outcome: 'pass', passed: true, exitCode: 0, signal: null },
    {
      type: 'file_summary', file: options.file, success: true,
      counts: { tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0 },
    },
    {
      type: 'run_complete', complete: true, success: true, files: [options.file],
      counts: { cases: 1, passed: 1, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 },
    },
  ]
  writeFileSync(reportPath, `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  const manifest = {
    schemaVersion: 1,
    kind: 'octoday-browser-test-manifest',
    runId: 'legacy-baseline-run',
    mode: 'serial',
    status: 'passed',
    exitCode: 0,
    complete: true,
    productDigest: options.productDigest,
    acceptance: {
      mode: 'formal', formalEquivalence: true, qualified: true, baselineComparison: false,
      note: 'legacy baseline fixture', baseline: null, warnings: [],
    },
    cleanup: { ok: true, errors: [], checkedAt: new Date().toISOString() },
    cleanups: [],
    errors: [],
    interruptedBy: null,
    shardCount: 1,
    files: [options.file],
    fileHashes: { [options.file]: fileHash },
    fileSizes: { [options.file]: options.fileContent.byteLength },
    fileSetSha256,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      productDigest: options.productDigest,
      sourceInputs: options.sourceInputs,
    },
    shards: [{
      index: 0,
      total: 1,
      files: [options.file],
      status: 'passed',
      exitCode: 0,
      signal: null,
      cleanupOk: true,
      error: null,
      reportFile: reportPath,
    }],
  }
  writeFileSync(join(options.baselineDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

function extractScriptFilesList(path: string): string[] {
  const source = readFileSync(path, 'utf8')
  const match = source.match(/(?:export\s+)?const SCRIPT_FILES\s*=\s*\[([\s\S]*?)\]/)
  assert.ok(match, `SCRIPT_FILES list not found in ${path}`)
  return [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map(entry => entry[1])
}

test('captureSourceInputs includes local dependency closure, config inputs, and excludes throwaway or report files', t => {
  const root = createIdentityFixture(t)
  writeTree(root, {
    'scripts/unrelated.ts': 'export const ignored = true\n',
    'scripts/scratch.ts': '// throwaway\n',
    'scripts/browser-tests-serial-groups.json.tmp': '[]\n',
    'scripts/test-resource-registry.ts.bak': '// backup\n',
  })
  const capture = captureSourceInputs(root)
  assert.equal(capture.formatVersion, SOURCE_INPUT_FORMAT_VERSION)
  for (const expected of [
    'tests/support.ts',
    'scripts/browser-tests.ts',
    'scripts/browser-tests-core.ts',
    'scripts/browser-test-report-shared.ts',
    'scripts/browser-test-verify.ts',
    'scripts/browser-test-reporter.ts',
    'scripts/browser-tests-durations.ts',
    'scripts/test-resource-registry.ts',
    'scripts/rerun-browser-failures.ts',
    'scripts/browser-tests-serial-groups.json',
  ]) {
    assert.ok(capture.files[expected], `capture should include ${expected}`)
  }
  for (const excluded of [
    'scripts/unrelated.ts',
    'scripts/scratch.ts',
    'scripts/browser-tests-serial-groups.json.tmp',
    'scripts/test-resource-registry.ts.bak',
  ]) {
    assert.equal(capture.files[excluded], undefined, `${excluded} should be excluded`)
  }

  // Report/run/temp artifacts are not source inputs.
  writeTree(root, {
    'reports/shard-0.jsonl': '{}\n',
    'logs/shard-0.stdout.log': 'log\n',
    'octoday-browser-tests/run-1/manifest.json': '{}\n',
    'manifest.json': '{}\n',
    'temp-report.txt': 'temporary\n',
  })
  const afterArtifacts = captureSourceInputs(root)
  assert.equal(afterArtifacts.digest, capture.digest)
  assert.deepEqual(afterArtifacts.files, capture.files)
})

test('modifying test-resource-registry or another imported helper changes the input digest', t => {
  const root = createIdentityFixture(t)
  const first = captureSourceInputs(root)
  writeFileSync(join(root, 'scripts', 'test-resource-registry.ts'), 'export function sweep() { return 2 }\n', 'utf8')
  const second = captureSourceInputs(root)
  assert.notEqual(first.digest, second.digest)
  assert.notEqual(
    first.files['scripts/test-resource-registry.ts'],
    second.files['scripts/test-resource-registry.ts'],
  )
  assert.equal(first.files['tests/support.ts'], second.files['tests/support.ts'])

  // A new local import added later is captured without editing a manual list.
  const corePath = join(root, 'scripts', 'browser-tests-core.ts')
  writeFileSync(corePath, `${readFileSync(corePath, 'utf8')}import { helperExtra } from './input-helper.ts'\nexport const extra = helperExtra\n`, 'utf8')
  writeFileSync(join(root, 'scripts', 'input-helper.ts'), 'export const helperExtra = 1\n', 'utf8')
  const third = captureSourceInputs(root)
  assert.ok(third.files['scripts/input-helper.ts'], 'new imported helper should be captured')
  writeFileSync(join(root, 'scripts', 'input-helper.ts'), 'export const helperExtra = 2\n', 'utf8')
  const fourth = captureSourceInputs(root)
  assert.notEqual(third.digest, fourth.digest)

  // Group config affects scheduling input identity.
  writeFileSync(join(root, 'scripts', 'browser-tests-serial-groups.json'), '[["alpha.spec.ts"]]\n', 'utf8')
  const fifth = captureSourceInputs(root)
  assert.notEqual(fourth.digest, fifth.digest)
})

test('unchanged inputs produce a stable digest', t => {
  const root = createIdentityFixture(t)
  const first = captureSourceInputs(root)
  const second = captureSourceInputs(root)
  assert.deepEqual(second, first)
  assert.equal(second.digest, first.digest)
  // Rewriting identical content does not change the digest.
  writeFileSync(
    join(root, 'scripts', 'test-resource-registry.ts'),
    readFileSync(join(root, 'scripts', 'test-resource-registry.ts'), 'utf8'),
    'utf8',
  )
  assert.equal(captureSourceInputs(root).digest, first.digest)
})

test('legacy input identity missing new dependencies cannot be a current same-input formal baseline', t => {
  const root = createIdentityFixture(t)
  const current = captureSourceInputs(root)
  const legacy = legacyCaptureSourceInputs(root)
  assert.notEqual(current.digest, legacy.digest)
  assert.ok(current.files['scripts/test-resource-registry.ts'])
  assert.equal(legacy.files['scripts/test-resource-registry.ts'], undefined)
  assert.equal(legacy.files['scripts/browser-tests-serial-groups.json'], undefined)
  assert.equal(legacy.files['scripts/rerun-browser-failures.ts'], undefined)

  const file = 'tests/browser/alpha.spec.ts'
  const fileContent = readFileSync(join(root, file))
  const fileHash = sha256Buffer(fileContent)
  const currentProductDigest = deriveProductDigest(current.digest)
  const legacyProductDigest = deriveProductDigest(legacy.digest)
  const baselineRoot = mkdtempSync(join(tmpdir(), 'octoday-input-baseline-'))
  t.after(() => rmSync(baselineRoot, { recursive: true, force: true, maxRetries: 5 }))

  const input = (baselineDir: string) => ({
    baselineDir,
    runDir: join(baselineRoot, 'current-run'),
    runId: 'current-run-id',
    files: [file],
    fileHashes: { [file]: fileHash },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      productDigest: currentProductDigest,
      sourceInputs: current,
    },
    productDigest: currentProductDigest,
  })

  // A legacy schemaVersion=1 manifest without selection stays readable when
  // its input identity is current.
  const compatibleDir = join(baselineRoot, 'compatible-legacy-schema')
  createBaselineFixture({
    baselineDir: compatibleDir,
    file,
    fileContent,
    sourceInputs: current,
    productDigest: currentProductDigest,
    reportProductDigest: currentProductDigest,
  })
  const compatible = validateBaseline(input(compatibleDir))
  assert.equal(compatible.ok, true, JSON.stringify(compatible.issues))

  // A real old baseline (legacy source inputs + legacy product digest) is not
  // same-input with current code.
  const legacyDir = join(baselineRoot, 'legacy-input')
  createBaselineFixture({
    baselineDir: legacyDir,
    file,
    fileContent,
    sourceInputs: legacy,
    productDigest: legacyProductDigest,
    reportProductDigest: legacyProductDigest,
  })
  const legacyResult = validateBaseline(input(legacyDir))
  assert.equal(legacyResult.ok, false)
  const legacyCodes = legacyResult.issues.map(issue => issue.code)
  assert.ok(legacyCodes.includes('baseline_source_inputs_mismatch'), legacyCodes.join(','))
  assert.ok(legacyCodes.includes('baseline_source_inputs_missing_dependency'), legacyCodes.join(','))
  assert.ok(legacyCodes.includes('baseline_product_digest_mismatch'), legacyCodes.join(','))

  // Even if the product digest strings are forged to match current, the
  // baseline still lacks current significant dependency inputs.
  const forgedDir = join(baselineRoot, 'forged-digest-legacy-inputs')
  createBaselineFixture({
    baselineDir: forgedDir,
    file,
    fileContent,
    sourceInputs: legacy,
    productDigest: currentProductDigest,
    reportProductDigest: currentProductDigest,
  })
  const forgedResult = validateBaseline(input(forgedDir))
  assert.equal(forgedResult.ok, false)
  const forgedCodes = forgedResult.issues.map(issue => issue.code)
  assert.ok(forgedCodes.includes('baseline_source_inputs_mismatch'), forgedCodes.join(','))
  assert.ok(forgedCodes.includes('baseline_source_inputs_missing_dependency'), forgedCodes.join(','))
  const missingIssue = forgedResult.issues.find(issue => issue.code === 'baseline_source_inputs_missing_dependency')
  assert.match(missingIssue?.message ?? '', /test-resource-registry\.ts/)
})

test('dependency guard covers runtime imports and every isolated snapshot fixture list', () => {
  const runnerRoots = [
    'scripts/browser-tests.ts',
    'scripts/browser-test-verify.ts',
    'scripts/browser-test-reporter.ts',
    'scripts/browser-tests-durations.ts',
  ]
  const runnerClosure = collectLocalScriptDependencies(repoRoot, runnerRoots)
  assert.deepEqual(runnerClosure.missing, [])
  assert.ok(runnerClosure.files.includes('scripts/test-resource-registry.ts'))
  const rerunClosure = collectLocalScriptDependencies(repoRoot, ['scripts/rerun-browser-failures.ts'])
  assert.deepEqual(rerunClosure.missing, [])
  assert.ok(rerunClosure.files.includes('scripts/browser-tests-core.ts'))

  const snapshotListedEntries = [...runnerClosure.files, 'scripts/browser-tests-serial-groups.json']
  assert.ok(snapshotListedEntries.every(file => file.startsWith('scripts/')), snapshotListedEntries.join(','))
  const required = new Set(snapshotListedEntries.map(file => file.slice('scripts/'.length)))
  const snapshotLists = [
    join(repoRoot, 'verification', 't01', 'independent-final-review.ts'),
    join(repoRoot, 'tests', 'browser-test-cli.test.ts'),
    join(repoRoot, 'tests', 'browser-test-verify-cli.test.ts'),
    join(repoRoot, 'tests', 'browser-test-v02-fixture.ts'),
  ]
  for (const listPath of snapshotLists) {
    const listed = new Set(extractScriptFilesList(listPath))
    const missing = [...required].filter(file => !listed.has(file))
    assert.deepEqual(missing, [], `${listPath} snapshot is missing dependencies: ${missing.join(', ')}`)
  }

  // The independent review snapshot loads as a standalone fixture.
  const independentList = extractScriptFilesList(snapshotLists[0])
  const fixture = mkdtempSync(join(tmpdir(), 'octoday-snapshot-load-'))
  try {
    mkdirSync(join(fixture, 'scripts'), { recursive: true })
    mkdirSync(join(fixture, 'tests', 'browser'), { recursive: true })
    for (const file of independentList) cpSync(join(repoRoot, 'scripts', file), join(fixture, 'scripts', file))
    cpSync(join(repoRoot, 'package.json'), join(fixture, 'package.json'))
    cpSync(join(repoRoot, 'pnpm-lock.yaml'), join(fixture, 'pnpm-lock.yaml'))
    writeFileSync(
      join(fixture, 'tests', 'browser', 'alpha.spec.ts'),
      "import { test } from 'node:test'\ntest('alpha', () => {})\n",
      'utf8',
    )
    const result = spawnSync(process.execPath, [join(fixture, 'scripts', 'browser-tests.ts'), '--mode', 'serial', '--dry-run'], {
      cwd: fixture,
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
    })
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  } finally {
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 })
  }

  // Missing local dependencies are reported instead of silently ignored.
  const driftRoot = mkdtempSync(join(tmpdir(), 'octoday-dependency-drift-'))
  try {
    writeTree(driftRoot, {
      'scripts/browser-tests.ts': "import { x } from './missing-helper.ts'\nexport const y = x\n",
    })
    const drift = collectLocalScriptDependencies(driftRoot, ['scripts/browser-tests.ts'])
    assert.ok(drift.missing.some(entry => entry.from === 'scripts/browser-tests.ts' && entry.specifier === './missing-helper.ts'))
  } finally {
    rmSync(driftRoot, { recursive: true, force: true, maxRetries: 5 })
  }
})
