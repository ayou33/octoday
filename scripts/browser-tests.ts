import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, arch, cpus, freemem, platform, release, tmpdir, totalmem, type as osType } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EXIT_OK, EXIT_SIGINT, EXIT_SIGTERM, EXIT_TEST_FAILURE, EXIT_TIMEOUT, EXIT_USAGE, EXIT_VERIFY_FAILURE,
  UsageError, buildChildEnv, buildNodeTestArgs, captureSourceInputs, collectFileDigests, createFullSelectionRecord,
  createManifest, discoverBrowserTestFiles, generateRunId, hashDirectory, helpText, inspectShardReport,
  isSoftReportOutcome, loadDurations, loadSerialGroups, matchDurations, parseCli, parseDurationsJsonl, planShards,
  reporterModuleUrl, resolveFileSelection, resolveInputPath, resolveScriptPath, resourceRegistryDir, sha256Buffer,
  sha256File, validateBaseline, validatePartition, validateRunId,
} from './browser-tests-core.ts'
import type {
  AcceptanceOutcomeCounts, AcceptanceRecord, BaselineValidationResult, BrowserTestManifest, CliOptions,
  DurationSourceRecord, ManifestShard, ResourceCleanupDiagnostics, ShardDiagnostics, ShardPlan,
  VerifyRecord, CleanupRecord,
} from './browser-tests-core.ts'
import {
  isAcceptanceQualification, isSelectionFormalEligible, isStrictAcceptanceQualification,
  redactSensitiveText, resolveAcceptanceQualification,
  type AcceptanceQualification, type SelectionRecord,
} from './browser-test-report-shared.ts'
import { sweepResourceRecords } from './test-resource-registry.ts'

type RunnerAcceptanceRecord = AcceptanceRecord & {
  qualification: AcceptanceQualification
  strict: boolean
}

function acceptanceQualificationOf(record: AcceptanceRecord): AcceptanceQualification {
  const value = (record as AcceptanceRecord & { qualification?: unknown }).qualification
  if (isAcceptanceQualification(value)) return value
  return record.mode === 'diagnostic' ? 'diagnostic' : 'formal'
}

function setAcceptanceQualification(record: AcceptanceRecord, qualification: AcceptanceQualification): void {
  const target = record as RunnerAcceptanceRecord
  target.qualification = qualification
  target.strict = isStrictAcceptanceQualification(qualification)
}

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const scriptDir = dirname(fileURLToPath(import.meta.url))

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

const STDERR_TAIL_BYTES = 4096
const STDERR_MAX_READ_BYTES = 128 * 1024

function readStderrTail(file: string): { bytes: number; tail: string; truncated: boolean } {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const bytes = fstatSync(fd).size
    const readLength = Math.min(bytes, STDERR_MAX_READ_BYTES)
    const readStart = Math.max(0, bytes - readLength)
    const buffer = Buffer.alloc(readLength)
    let offset = 0
    while (offset < readLength) {
      const count = readSync(fd, buffer, offset, readLength - offset, readStart + offset)
      if (count <= 0) break
      offset += count
    }
    // Redact the bounded tail before final truncation so a secret crossing the
    // visible boundary cannot be exposed as an unredacted suffix.
    const redacted = redactSensitiveText(buffer.subarray(0, offset).toString('utf8'))
    const tail = redacted.length > STDERR_TAIL_BYTES
      ? redacted.slice(redacted.length - STDERR_TAIL_BYTES)
      : redacted
    return { bytes, tail, truncated: bytes > STDERR_TAIL_BYTES }
  } catch {
    return { bytes: 0, tail: '', truncated: false }
  } finally {
    if (fd !== null) try { closeSync(fd) } catch {}
  }
}

function writeManifest(runDir: string, manifest: BrowserTestManifest): void {
  const target = join(runDir, 'manifest.json')
  const temporary = join(runDir, `.manifest.${process.pid}.tmp`)
  const content = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(temporary, content)
  try {
    renameSync(temporary, target)
  } catch {
    writeFileSync(target, content)
    try { unlinkSync(temporary) } catch {}
  }
}

function safeWriteManifest(runDir: string, manifest: BrowserTestManifest): void {
  try { writeManifest(runDir, manifest) } catch (error) {
    console.error(`Unable to write manifest: ${(error as Error).message}`)
  }
}

function prepareRunDir(runDir: string): void {
  if (existsSync(runDir)) {
    if (!statSync(runDir).isDirectory()) throw new UsageError(`Run directory path exists and is not a directory: ${runDir}`)
    if (readdirSync(runDir).length > 0) {
      throw new UsageError(`Run directory is not empty; refusing to mix in old reports: ${runDir} (choose another --out or --run-id)`)
    }
  } else {
    mkdirSync(runDir, { recursive: true })
  }
  mkdirSync(join(runDir, 'reports'), { recursive: true })
  mkdirSync(join(runDir, 'logs'), { recursive: true })
}

function commandOutput(command: string, args: string[], cwd: string, shell = false): { ok: boolean; stdout: string } {
  try {
    const result = shell
      ? spawnSync([command, ...args].join(' '), { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true, shell: true })
      : spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true })
    if (result.error) return { ok: false, stdout: '' }
    return { ok: result.status === 0, stdout: result.stdout ?? '' }
  } catch {
    return { ok: false, stdout: '' }
  }
}

function browserName(filePath: string | null): string | null {
  if (!filePath) return null
  const lower = filePath.toLowerCase()
  if (lower.includes('msedge') || lower.includes('edge')) return 'msedge'
  if (lower.includes('chrome')) return 'chrome'
  if (lower.includes('chromium')) return 'chromium'
  return filePath.replace(/\\/g, '/').split('/').pop() ?? null
}

const BROWSER_VERSION_SEGMENT = /(?:^|[\\/])(\d+\.\d+\.\d+(?:\.\d+)?)(?=[\\/]|$)/
const BROWSER_VERSION_TEXT = /(?:^|[^0-9.])(\d+\.\d+\.\d+(?:\.\d+)?)(?![0-9.])/
const BROWSER_VERSION_DIRECTORY = /^\d+\.\d+\.\d+\.\d+$/
const BROWSER_VERSION_TEXT_LIMIT = 4096
const BROWSER_METADATA_READ_LIMIT_BYTES = 256 * 1024
const BROWSER_VERSION_PROBE_TIMEOUT_MS = 5_000

export type BrowserVersionSource =
  | 'path'
  | 'realpath'
  | 'windows-file-version'
  | 'sibling-version-directory'
  | 'mac-info-plist'
  | 'linux-version-file'

export interface BrowserVersionResolution {
  version: string | null
  source: BrowserVersionSource | null
}

export interface BrowserVersionProbes {
  exists?: (filePath: string) => boolean
  readTextFile?: (filePath: string) => string | null
  readDirectory?: (directoryPath: string) => Array<{ name: string; isDirectory: boolean }>
  realpath?: (filePath: string) => string | null
  queryWindowsVersion?: (filePath: string) => string | null
}

export function parseBrowserVersionFromPath(filePath: string | null | undefined): string | null {
  if (typeof filePath !== 'string' || filePath.length === 0) return null
  return filePath.match(BROWSER_VERSION_SEGMENT)?.[1] ?? null
}

export function extractBrowserVersion(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || text.length === 0) return null
  const bounded = text.slice(0, BROWSER_VERSION_TEXT_LIMIT)
  return bounded.match(BROWSER_VERSION_TEXT)?.[1] ?? null
}

function compareNumericVersions(left: string, right: string): number {
  const leftParts = left.split('.').map(Number)
  const rightParts = right.split('.').map(Number)
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

export function pickHighestVersionDirectory(names: readonly string[]): string | null {
  let best: string | null = null
  for (const name of names) {
    if (!BROWSER_VERSION_DIRECTORY.test(name)) continue
    if (best === null || compareNumericVersions(name, best) > 0) best = name
  }
  return best
}

export function macAppInfoPlistPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  for (let index = segments.length - 1; index >= 0; index--) {
    if (segments[index].toLowerCase().endsWith('.app')) {
      const appRoot = segments.slice(0, index + 1).join('/')
      return appRoot.length > 0 ? `${appRoot}/Contents/Info.plist` : null
    }
  }
  return null
}

export function parseMacInfoPlistVersion(plistText: string | null | undefined): string | null {
  if (typeof plistText !== 'string' || plistText.length === 0) return null
  for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) {
    const match = plistText.match(new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>\\s*([^<]+?)\\s*</string>`, 'i'))
    const version = match ? extractBrowserVersion(match[1]) : null
    if (version) return version
  }
  return null
}

function readBoundedUtf8File(filePath: string): string | null {
  try {
    const info = statSync(filePath)
    if (!info.isFile() || info.size > BROWSER_METADATA_READ_LIMIT_BYTES) return null
    return readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

function defaultRealpath(filePath: string): string | null {
  try { return realpathSync(filePath) } catch { return null }
}

function defaultReadDirectory(directoryPath: string): Array<{ name: string; isDirectory: boolean }> {
  try {
    return readdirSync(directoryPath, { withFileTypes: true }).map(entry => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
    }))
  } catch {
    return []
  }
}

// Reads Windows executable version metadata without launching the target
// executable. The probed path is passed through the environment so arbitrary
// OCTODAY_BROWSER input is never interpolated into the PowerShell script.
function queryWindowsFileVersion(filePath: string): string | null {
  if (process.platform !== 'win32') return null
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$path = $env:OCTODAY_BROWSER_VERSION_PROBE',
    'if (-not $path -or -not [System.IO.File]::Exists($path)) { exit 2 }',
    '$info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($path)',
    '$value = $info.ProductVersion',
    'if (-not $value) { $value = $info.FileVersion }',
    'if ($value) { [Console]::Out.Write($value) }',
  ].join('\n')
  try {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: BROWSER_VERSION_PROBE_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 16 * 1024,
      env: { ...process.env, OCTODAY_BROWSER_VERSION_PROBE: filePath },
    })
    if (result.error || result.status !== 0) return null
    return extractBrowserVersion(result.stdout ?? '')
  } catch {
    return null
  }
}

export function resolveBrowserVersion(
  filePath: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
  probes: BrowserVersionProbes = {},
): BrowserVersionResolution {
  if (typeof filePath !== 'string' || filePath.length === 0) return { version: null, source: null }
  const fromPath = parseBrowserVersionFromPath(filePath)
  if (fromPath) return { version: fromPath, source: 'path' }

  const exists = probes.exists ?? existsSync
  let present = false
  try { present = exists(filePath) } catch { present = false }
  if (!present) return { version: null, source: null }

  const realpath = probes.realpath ?? defaultRealpath
  let realPath: string | null = null
  try { realPath = realpath(filePath) } catch { realPath = null }
  if (realPath && realPath !== filePath) {
    const fromRealPath = parseBrowserVersionFromPath(realPath)
    if (fromRealPath) return { version: fromRealPath, source: 'realpath' }
  }

  const readTextFile = probes.readTextFile ?? readBoundedUtf8File
  try {
    if (platform === 'win32') {
      let versionText: string | null = null
      try {
        versionText = (probes.queryWindowsVersion ?? queryWindowsFileVersion)(filePath)
      } catch {
        versionText = null
      }
      const version = extractBrowserVersion(versionText)
      if (version) return { version, source: 'windows-file-version' }

      const readDirectory = probes.readDirectory ?? defaultReadDirectory
      let siblingVersion: string | null = null
      try {
        siblingVersion = pickHighestVersionDirectory(readDirectory(dirname(filePath))
          .filter(entry => entry.isDirectory)
          .map(entry => entry.name))
      } catch {
        siblingVersion = null
      }
      if (siblingVersion) return { version: siblingVersion, source: 'sibling-version-directory' }
    } else if (platform === 'darwin') {
      const plistPath = macAppInfoPlistPath(realPath ?? filePath)
      if (plistPath) {
        let plistText: string | null = null
        try { plistText = readTextFile(plistPath) } catch { plistText = null }
        const version = parseMacInfoPlistVersion(plistText)
        if (version) return { version, source: 'mac-info-plist' }
      }
    } else if (platform === 'linux') {
      const candidateDirectories = new Set<string>()
      for (const candidatePath of [filePath, realPath]) {
        if (!candidatePath) continue
        const normalized = candidatePath.replace(/\\/g, '/')
        const slash = normalized.lastIndexOf('/')
        const directory = slash > 0 ? normalized.slice(0, slash) : slash === 0 ? '/' : '.'
        candidateDirectories.add(directory)
      }
      for (const directory of candidateDirectories) {
        for (const name of ['version', 'product_version', 'VERSION']) {
          const metadataPath = directory === '/' ? `/${name}` : `${directory}/${name}`
          let text: string | null = null
          try { text = readTextFile(metadataPath) } catch { text = null }
          const version = extractBrowserVersion(text)
          if (version) return { version, source: 'linux-version-file' }
        }
      }
    }
  } catch {
    return { version: null, source: null }
  }
  return { version: null, source: null }
}

function detectBrowser(): { name: string | null; path: string | null; exists: boolean; version: string | null; source: string | null } {
  const envPath = process.env.OCTODAY_BROWSER || process.env.FRONT_DAY_BROWSER || null
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
  const found = envPath ?? candidates.find(candidate => existsSync(candidate)) ?? null
  let version: string | null = null
  try {
    version = resolveBrowserVersion(found, process.platform).version
  } catch {
    version = null
  }
  return {
    name: browserName(found),
    path: found,
    exists: found ? existsSync(found) : false,
    version,
    source: envPath ? 'env' : found ? 'detected' : null,
  }
}

function captureEnvironment(): { environment: Record<string, unknown>; productDigest: string } {
  let packageJsonSha256: string | null = null
  let pnpmLockSha256: string | null = null
  let playwrightCore: string | null = null
  try { packageJsonSha256 = sha256File(join(root, 'package.json')).sha256 } catch {}
  try { pnpmLockSha256 = sha256File(join(root, 'pnpm-lock.yaml')).sha256 } catch {}
  try {
    const value = JSON.parse(readFileSync(join(root, 'node_modules', 'playwright-core', 'package.json'), 'utf8')) as { version?: string }
    playwrightCore = typeof value.version === 'string' ? value.version : null
  } catch {}
  const pnpmResult = commandOutput('pnpm', ['--version'], root, process.platform === 'win32')
  const pnpmVersion = pnpmResult.ok ? pnpmResult.stdout.trim().split(/\r?\n/).at(-1) ?? null : null

  const head = commandOutput('git', ['rev-parse', 'HEAD'], root)
  const branch = commandOutput('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)
  const status = commandOutput('git', ['status', '--porcelain=v1'], root)
  const statusLines = status.ok ? status.stdout.split(/\r?\n/).filter(line => line.length > 0) : []
  const git = {
    available: head.ok || branch.ok || status.ok,
    head: head.ok ? head.stdout.trim() : null,
    branch: branch.ok ? branch.stdout.trim() : null,
    dirty: status.ok ? statusLines.length > 0 : null,
    changedFiles: status.ok ? statusLines.length : null,
    untrackedFiles: status.ok ? statusLines.filter(line => line.startsWith('??')).length : null,
    statusSha256: status.ok ? sha256Buffer(status.stdout) : null,
  }
  const dist = hashDirectory(root, 'dist')
  const browser = detectBrowser()
  const sourceInputs = captureSourceInputs(root)
  const productDigest = sha256Buffer(JSON.stringify({
    node: process.version,
    packageJsonSha256,
    pnpmLockSha256,
    playwrightCore,
    dist: dist.exists ? { sha256: dist.sha256, fileCount: dist.fileCount, bytes: dist.bytes } : null,
    sources: sourceInputs.digest,
  }))
  const cpuList = cpus()
  const environment = {
    capturedAt: new Date().toISOString(),
    node: process.version,
    sourceInputs,
    nodeRuntime: {
      platform: process.platform,
      arch: process.arch,
      modules: process.versions.modules,
      v8: process.versions.v8,
    },
    platform: process.platform,
    arch: process.arch,
    pnpm: pnpmVersion,
    playwrightCore,
    productDigest,
    depsHash: pnpmLockSha256 ?? packageJsonSha256,
    commit: git.head,
    browser,
    browserVersion: browser.version,
    os: {
      platform: process.platform,
      type: osType(),
      release: release(),
      arch: arch(),
      cpuCount: cpuList.length,
      availableParallelism: availableParallelism(),
      cpuModel: cpuList[0]?.model?.trim() ?? null,
      totalMemoryBytes: totalmem(),
      freeMemoryBytes: freemem(),
    },
    package: { packageJsonSha256, pnpmLockSha256 },
    dist: dist.exists ? dist : null,
    git,
  }
  return { environment, productDigest }
}

function killProcessTree(child: ChildProcess, force: boolean): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 })
    } catch {}
    return
  }
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  try {
    process.kill(-child.pid, signal)
  } catch {
    try { child.kill(signal) } catch {}
  }
}

interface OrphanScanResult {
  ok: boolean
  leftovers: Array<{ pid: number; name: string }>
  detail: string
}

// Read-only scan for server/browser processes created by this run that outlived
// their test shard. It never kills anything and only reports matching leftovers.
function scanOrphanProcesses(runId: string, sinceIso: string): OrphanScanResult {
  if (process.platform === 'win32') {
    const script = [
      '$since = [datetime]::Parse($env:OCTODAY_ORPHAN_SINCE, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToLocalTime();',
      '$all = @(Get-CimInstance Win32_Process);',
      '$byId = @{}; foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }',
      '$all | Where-Object {',
      '  $_.CreationDate -ge $since -and (',
      "    ($_.Name -match '^node(\\.exe)?$' -and $_.CommandLine -match 'server[\\\\/]index\\.ts') -or",
      "    ($_.Name -match '^(chrome|msedge|chromium|headless_shell)(\\.exe)?$' -and $_.CommandLine -match 'playwright' -and $_.CommandLine -match '--headless')",
      '  )',
      '} | Where-Object {',
      '  $parentId = [int]$_.ParentProcessId;',
      '  $parentId -gt 0 -and -not $byId.ContainsKey($parentId)',
      '} | ForEach-Object { "$($_.ProcessId)`t$($_.Name)" }',
    ].join('\n')
    try {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, OCTODAY_ORPHAN_SINCE: sinceIso },
      })
      if (result.error || result.status !== 0) {
        return { ok: false, leftovers: [], detail: result.error?.message ?? (result.stderr || `powershell exit code ${result.status}`) }
      }
      const leftovers = (result.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
        const [pidText, ...nameParts] = line.split('\t')
        const pid = Number(pidText)
        return Number.isInteger(pid) && pid > 0 ? { pid, name: nameParts.join('\t').trim() || 'unknown' } : null
      }).filter((entry): entry is { pid: number; name: string } => entry !== null)
      return {
        ok: true,
        leftovers,
        detail: leftovers.length === 0 ? 'none' : leftovers.map(entry => `${entry.pid}:${entry.name}`).join(', '),
      }
    } catch (error) {
      return { ok: false, leftovers: [], detail: (error as Error).message }
    }
  }
  try {
    const result = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024 })
    if (result.error || result.status !== 0) {
      return { ok: false, leftovers: [], detail: result.error?.message ?? (result.stderr || `ps exit code ${result.status}`) }
    }
    const marker = `OCTODAY_TEST_RUN_ID=${runId}`
    const leftovers: Array<{ pid: number; name: string }> = []
    for (const line of (result.stdout ?? '').split(/\r?\n/)) {
      const match = line.trim().match(/^(\d+)\s+(.+)$/)
      if (!match) continue
      const pid = Number(match[1])
      const args = match[2]
      const looksServer = /server[\\/]index\.ts/.test(args)
      const looksBrowser = /--headless/.test(args) && /playwright/i.test(args)
      if (!looksServer && !looksBrowser) continue
      if (pid === process.pid) continue
      try {
        const environ = readFileSync(`/proc/${pid}/environ`).toString('utf8')
        if (!environ.split('\0').includes(marker)) continue
      } catch {
        continue
      }
      leftovers.push({ pid, name: looksServer ? 'node-server' : 'browser' })
    }
    return {
      ok: true,
      leftovers,
      detail: leftovers.length === 0 ? 'none' : leftovers.map(entry => `${entry.pid}:${entry.name}`).join(', '),
    }
  } catch (error) {
    return { ok: false, leftovers: [], detail: (error as Error).message }
  }
}

function describeAcceptance(record: AcceptanceRecord, baselinePath: string | null, selection: SelectionRecord | null = null): string {
  const where = baselinePath ? `baseline ${baselinePath}` : 'no baseline'
  if (record.mode === 'diagnostic') {
    return record.baselineComparison
      ? `Diagnostic mode (non-formal equivalence acceptance; compared with baseline for diagnostics only, ${where})`
      : 'Diagnostic mode (non-formal equivalence acceptance, no baseline comparison)'
  }
  if (selection && !isSelectionFormalEligible(selection)) {
    return `Selected run (source=${selection.source}, selected ${selection.counts.selected}/${selection.counts.discovered} files`
      + `${selection.fullSuite ? ', all files' : ''}; strict selected semantics: failures/skips/todos fail; non-formal: `
      + 'qualified=false, formalEquivalence=false, cannot serve as a baseline or formal acceptance conclusion)'
  }
  if (record.formalEquivalence && record.baselineComparison) {
    return `Formal equivalence acceptance (validated independent, same-input, fully passing serial baseline: ${where})`
  }
  if (record.formalEquivalence) {
    return 'Formal serial run (all cases passed with no skips/todos/cancellations/timeouts; can serve as an equivalence acceptance baseline later)'
  }
  return `Formal run (${where})`
}

function summarizeReportProblems(messages: string[], prefix: string): string {
  const preview = messages.slice(0, 5).join('; ')
  const more = messages.length > 5 ? `; ${messages.length} items total` : ''
  return `${prefix} (${messages.length} items): ${preview}${more}`
}

async function main(): Promise<number> {
  let options: CliOptions
  try {
    options = parseCli(process.argv.slice(2))
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`Error: ${error.message}`)
      console.error('Run with --help for usage')
      return EXIT_USAGE
    }
    throw error
  }
  if (options.help) {
    process.stdout.write(`${helpText()}\n`)
    return EXIT_OK
  }

  let files: string[]
  try {
    files = discoverBrowserTestFiles(root)
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`)
    return EXIT_USAGE
  }
  if (files.length === 0) {
    console.error('Error: no *.spec.ts files in tests/browser')
    return EXIT_USAGE
  }

  const discoveredFiles = [...files]
  let selectionRecord: SelectionRecord
  try {
    if (options.requestedFiles.length > 0) {
      const resolved = resolveFileSelection(options.requestedFiles, discoveredFiles, root, {
        source: options.selectionOrigin ?? 'explicit',
        sourceRunId: options.sourceRunId,
      })
      files = resolved.selectedFiles
      selectionRecord = resolved.record
    } else {
      selectionRecord = createFullSelectionRecord(discoveredFiles)
    }
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`)
    console.error('Run with --help for usage')
    return EXIT_USAGE
  }
  const selectionIsFormal = isSelectionFormalEligible(selectionRecord)
  const acceptanceQualification = resolveAcceptanceQualification(selectionRecord, options.diagnostic === true)
  const acceptanceStrict = isStrictAcceptanceQualification(acceptanceQualification)

  const baselinePath = options.baseline ? resolveInputPath(options.baseline, process.cwd()) : null

  // Historical durations are only a scheduling hint. Missing or unreadable
  // sources warn and fall back to balanced/round-robin assignment; they never
  // influence equivalence verification (which is decided by the baseline check).
  let matchedDurations: Record<string, number> = {}
  let unknownDurationFiles: string[] = [...files]
  let durationsSource: string | null = null
  let durationsKind: DurationSourceRecord['kind'] = 'none'
  let durationsError: string | null = null
  const loadSchedulingDurations = (source: string, kind: 'explicit' | 'baseline'): void => {
    try {
      const loaded = loadDurations(source, root)
      durationsSource = loaded.sourceLabel
      durationsKind = kind
      const matched = matchDurations(files, loaded.durations, root)
      matchedDurations = matched.matched
      unknownDurationFiles = matched.unknown
      if (Object.keys(matched.matched).length === 0) {
        console.error(`[scheduling] Note: duration source ${source} matched no files; used for scheduling only, falling back to balanced assignment`)
      }
    } catch (error) {
      durationsError = (error as Error).message
      durationsSource = kind === 'explicit' ? source : null
      durationsKind = kind
      matchedDurations = {}
      unknownDurationFiles = [...files]
      console.error(`[scheduling] Note: historical duration source unavailable (affects shard scheduling only, not equivalence verification): ${durationsError}`)
    }
  }
  if (options.mode === 'shard') {
    if (options.durations) {
      loadSchedulingDurations(resolveInputPath(options.durations, process.cwd()), 'explicit')
    } else if (baselinePath) {
      loadSchedulingDurations(baselinePath, 'baseline')
    }
  }

  let serialGroupsInfo: ReturnType<typeof loadSerialGroups> = { groups: [], ignored: [], source: null }
  let shardsPlan: ShardPlan[]
  let fallbackDurationMs: number | null = null
  try {
    if (options.mode === 'shard') {
      const groupsPath = options.serialGroups ? resolveInputPath(options.serialGroups, process.cwd()) : null
      serialGroupsInfo = loadSerialGroups(groupsPath, files, root)
      if (options.concurrencyInShard! > 1 && serialGroupsInfo.groups.length > 0) {
        throw new UsageError(
          `--concurrency-in-shard ${options.concurrencyInShard} conflicts with shared-resource serial groups: `
          + `loaded ${serialGroupsInfo.groups.length} serial groups, and in-shard concurrency > 1 cannot guarantee mutual exclusion within a group. `
          + 'Use the default --concurrency-in-shard 1 (serial within shards); if you need in-shard concurrency, explicitly provide an empty --serial-groups.',
        )
      }
      const planned = planShards(files, options.shards!, options.strategy!, matchedDurations, serialGroupsInfo.groups)
      shardsPlan = planned.shards
      unknownDurationFiles = planned.unknownFiles
      fallbackDurationMs = planned.fallbackDurationMs
      validatePartition(files, shardsPlan.map(shard => shard.files))
    } else {
      shardsPlan = [{ index: 0, files: [...files], plannedLoadMs: 0, estimatedWeights: {} }]
      validatePartition(files, [files])
    }
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`)
    return EXIT_USAGE
  }

  if (options.dryRun) {
    const plan = {
      runId: options.runId,
      mode: options.mode,
      concurrency: options.mode === 'shard' ? options.concurrencyInShard : options.concurrency,
      maxParallel: options.maxParallel,
      shardCount: shardsPlan.length,
      strategy: options.mode === 'shard' ? options.strategy : null,
      fileCount: files.length,
      discoveredFileCount: discoveredFiles.length,
      files,
      selection: selectionRecord,
      matchedDurationFiles: Object.keys(matchedDurations).sort(),
      unknownDurationFiles: [...unknownDurationFiles].sort(),
      durationsSource,
      durationsKind,
      durationsError,
      durationsFallback: options.mode === 'shard' && Object.keys(matchedDurations).length === 0,
      diagnostic: options.diagnostic,
      acceptanceMode: acceptanceQualification,
      acceptanceQualification,
      acceptanceStrict,
      acceptanceFormal: acceptanceQualification === 'formal',
      acceptanceNote: acceptanceQualification === 'diagnostic'
        ? 'Diagnostic run (strict=false, non-formal equivalence acceptance)'
        : acceptanceQualification === 'selected-strict'
          ? 'Selected strict run (strict=true: failures/skips/todos fail; non-formal: qualified=false, formalEquivalence=false; cannot serve as a baseline or formal acceptance conclusion)'
          : 'Formal run (strict=true)',
      baseline: baselinePath,
      baselineValidated: false,
      serialGroups: serialGroupsInfo.groups,
      ignoredSerialGroups: serialGroupsInfo.ignored,
      serialGroupsSource: serialGroupsInfo.source,
      serialGroupsSupported: options.mode === 'shard',
      shards: shardsPlan.map(shard => ({
        index: shard.index,
        fileCount: shard.files.length,
        files: shard.files,
        plannedLoadMs: shard.plannedLoadMs,
      })),
    }
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`)
    return EXIT_OK
  }

  const reporterPath = resolveScriptPath(options.reporter, root)
  if (!existsSync(reporterPath) || !statSync(reporterPath).isFile()) {
    console.error(`Error: structured test reporter not found: ${reporterPath}`)
    console.error('Provide scripts/browser-test-reporter.ts (T01-C), or specify a compatible reporter with --reporter.')
    return EXIT_USAGE
  }
  const durationsReporterPath = join(scriptDir, 'browser-tests-durations.ts')
  if (!existsSync(durationsReporterPath)) {
    console.error(`Error: built-in duration reporter not found: ${durationsReporterPath}`)
    return EXIT_USAGE
  }
  const verifyScriptPath = resolveScriptPath(options.verifyScript, root)
  const verifyAvailable = existsSync(verifyScriptPath) && statSync(verifyScriptPath).isFile()
  if (!verifyAvailable && (!options.diagnostic || baselinePath)) {
    console.error(`Error: independent verification script not found: ${verifyScriptPath}`)
    console.error(
      options.diagnostic
        ? 'A diagnostic run with --baseline requires a verification script for comparison; provide it with --verify-script, or remove --baseline to run without a baseline diagnostic.'
        : 'Formal acceptance requires independent verification (including baseline equivalence comparison); provide scripts/browser-test-verify.ts (T01-C) or specify it with --verify-script;'
          + ' pass --diagnostic explicitly for a diagnostic-only run.',
    )
    return EXIT_USAGE
  }

  let runId: string
  try {
    runId = options.runId ? validateRunId(options.runId) : generateRunId(new Date(), randomBytes(4).toString('hex'))
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`)
    return EXIT_USAGE
  }
  let runDir: string
  try {
    if (options.out) {
      runDir = resolveInputPath(options.out, process.cwd())
    } else {
      let tempBase = tmpdir()
      try { tempBase = realpathSync(tempBase) } catch {}
      runDir = join(tempBase, 'octoday-browser-tests', runId)
    }
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`)
    return EXIT_USAGE
  }
  if (!options.diagnostic && options.mode === 'concurrency') {
    console.error('Error: --mode concurrency cannot enforce shared-resource serial groups and is not allowed as a formal equivalence acceptance mode; use --diagnostic for diagnostics or --mode shard --baseline instead.')
    return EXIT_USAGE
  }
  if (!options.diagnostic && options.mode !== 'serial' && !baselinePath) {
    console.error(`Error: --mode ${options.mode} formal equivalence acceptance requires --baseline <successful serial baseline run dir>; pass --diagnostic explicitly for diagnostics only.`)
    return EXIT_USAGE
  }

  let manifest: BrowserTestManifest
  let productDigest = ''
  let baselineValidation: BaselineValidationResult | null = null
  let acceptanceRecord: RunnerAcceptanceRecord
  try {
    const captured = captureEnvironment()
    productDigest = captured.productDigest
    const digests = collectFileDigests(root, files)
    if (baselinePath) {
      baselineValidation = validateBaseline({
        baselineDir: baselinePath,
        runDir,
        runId,
        files,
        fileHashes: digests.fileHashes,
        environment: captured.environment,
        productDigest,
      })
      if (!baselineValidation.ok) {
        console.error(`Error: baseline validation failed; refusing to run (${baselinePath}):`)
        for (const issue of baselineValidation.issues) {
          console.error(`  - [${issue.code}] ${issue.message}`)
        }
        console.error('Formal equivalence acceptance requires an independent, complete, same-input, fully passing serial baseline (no failures/skips/cancellations/timeouts).')
        console.error('Run pnpm test:browser:serial to create a new serial baseline and record its runDir, then retry with --baseline <runDir>;')
        console.error('Pass --diagnostic explicitly for shard/concurrency diagnostics only (non-formal equivalence acceptance).')
        return EXIT_USAGE
      }
      console.log(`[browser-tests] Baseline validation passed: ${baselinePath} (runId=${baselineValidation.runId}, mode=serial, all passed, same input and independent)`)
    }
    prepareRunDir(runDir)
    const baselineRecord = baselinePath && baselineValidation
      ? {
        path: baselinePath,
        runId: baselineValidation.runId,
        mode: baselineValidation.mode,
        status: baselineValidation.status,
        green: baselineValidation.green,
        productDigest: baselineValidation.productDigest,
        validated: baselineValidation.ok,
      }
      : null
    if (options.diagnostic) {
      acceptanceRecord = {
        mode: 'diagnostic',
        qualification: 'diagnostic',
        strict: false,
        formalEquivalence: false,
        qualified: false,
        baselineComparison: Boolean(baselinePath),
        note: baselinePath
          ? 'Diagnostic run: non-formal equivalence acceptance; compared with baseline, results for diagnostics only'
          : 'Diagnostic run: non-formal equivalence acceptance, no baseline comparison',
        baseline: baselineRecord,
        warnings: [],
      }
    } else if (!selectionIsFormal) {
      acceptanceRecord = {
        mode: 'formal',
        qualification: 'selected-strict',
        strict: true,
        formalEquivalence: false,
        qualified: false,
        baselineComparison: false,
        note: `Selected run (source=${selectionRecord.source}, selected ${selectionRecord.counts.selected}/${selectionRecord.counts.discovered} files`
          + `${selectionRecord.fullSuite ? ', all files' : ''}): strict selected semantics (all selected cases must pass; failures/skips/todos fail); `
          + 'non-formal (qualified=false, formalEquivalence=false); cannot serve as a qualified baseline or formal acceptance conclusion',
        baseline: baselineRecord,
        warnings: [],
      }
    } else if (options.mode === 'serial') {
      acceptanceRecord = {
        mode: 'formal',
        qualification: 'formal',
        strict: true,
        formalEquivalence: true,
        qualified: false,
        baselineComparison: Boolean(baselinePath),
        note: baselinePath
          ? 'Formal serial run: baseline validated; acceptance eligibility determined after completion from actual case outcomes and case-by-case comparison'
          : 'Formal serial run: serial baseline; acceptance eligibility determined after completion from actual case outcomes',
        baseline: baselineRecord,
        warnings: [],
      }
    } else {
      acceptanceRecord = {
        mode: 'formal',
        qualification: 'formal',
        strict: true,
        formalEquivalence: true,
        qualified: false,
        baselineComparison: true,
        note: 'Formal equivalence acceptance: validated independent, same-input, fully passing serial baseline; acceptance eligibility determined after completion from actual case outcomes and case-by-case comparison',
        baseline: baselineRecord,
        warnings: [],
      }
    }
    const durationsRecord: DurationSourceRecord | null = options.mode === 'shard'
      ? {
        source: durationsKind === 'none' ? null : (durationsKind === 'explicit' ? durationsSource : baselinePath),
        kind: durationsKind,
        error: durationsError,
        matchedFiles: Object.keys(matchedDurations).length,
        unknownFiles: [...unknownDurationFiles].sort(),
        strategy: options.strategy,
        fallbackDurationMs,
      }
      : null
    const acceptanceDetail = describeAcceptance(acceptanceRecord, baselinePath, selectionRecord)
    console.log(`[browser-tests] Acceptance mode: ${acceptanceDetail}`)
    if (options.mode === 'shard') {
      const sourceLabel = durationsKind === 'none'
        ? 'none (no historical durations; balanced/round-robin assignment)'
        : `${durationsKind} (${durationsKind === 'explicit' ? durationsSource : baselinePath})`
      console.log(
        `[scheduling] shards=${shardsPlan.length} strategy=${options.strategy} in-shard concurrency=${options.concurrencyInShard} global concurrency cap=${options.maxParallel}; `
        + `duration weight source=${sourceLabel}, matched ${Object.keys(matchedDurations).length}/${files.length}, unknown ${unknownDurationFiles.length}`
        + `${durationsError ? ` (source error, fell back to balanced assignment: ${durationsError})` : ''}; durations are for scheduling only; correctness is decided by baseline equivalence verification`,
      )
    }
    manifest = createManifest({
      runId,
      root,
      productDigest,
      mode: options.mode,
      concurrency: options.mode === 'serial' ? 1 : options.mode === 'concurrency' ? options.concurrency : options.concurrencyInShard!,
      shardCount: shardsPlan.length,
      strategy: options.mode === 'shard' ? options.strategy : null,
      maxParallel: options.maxParallel,
      serialGroups: serialGroupsInfo.groups,
      serialGroupsSource: serialGroupsInfo.source,
      files,
      fileHashes: digests.fileHashes,
      fileSizes: digests.fileSizes,
      environment: captured.environment,
      shards: shardsPlan.map(shard => ({ index: shard.index, files: shard.files, plannedLoadMs: shard.plannedLoadMs })),
      runDir,
      durationsSource,
      unknownDurationFiles,
      acceptance: acceptanceRecord,
      durations: durationsRecord,
      selection: selectionRecord,
    })
    writeManifest(runDir, manifest)
  } catch (error) {
    console.error(`Error: failed to initialize run: ${(error as Error).message}`)
    return EXIT_USAGE
  }

  const startPerf = performance.now()
  const outcomeTotals: AcceptanceOutcomeCounts = {
    cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0,
  }
  const formalFailures: string[] = []
  const diagnosticWarnings: string[] = []
  const state = {
    aborted: null as null | { reason: 'SIGINT' | 'SIGTERM' | 'timeout'; code: number },
    active: new Map<number, ChildProcess>(),
    killTimers: new Map<number, NodeJS.Timeout>(),
    safetyTimer: null as NodeJS.Timeout | null,
    timeoutTimer: null as NodeJS.Timeout | null,
  }
  let orphanScan: OrphanScanResult | null = null
  const reporterUrl = reporterModuleUrl(reporterPath)
  const durationsReporterUrl = reporterModuleUrl(durationsReporterPath)
  const baselineFiles = new Set(files)
  const totalShards = manifest.shards.length

  function mergeShardDurations(shard: ManifestShard): void {
    if (!existsSync(shard.durationsFile)) return
    try {
      const parsed = parseDurationsJsonl(readFileSync(shard.durationsFile, 'utf8'), root)
      for (const [file, duration] of Object.entries(parsed)) {
        if (!baselineFiles.has(file)) continue
        const previous = manifest.fileDurations[file] ?? 0
        manifest.fileDurations[file] = roundMs(Math.max(previous, duration))
      }
    } catch (error) {
      manifest.errors.push(`shard ${shard.index}: unable to read duration file: ${(error as Error).message}`)
    }
  }

  function sweepShardResources(shard: ManifestShard): ResourceCleanupDiagnostics {
    const registryDir = resourceRegistryDir(runDir, shard.index)
    const sweep = sweepResourceRecords(registryDir, { runId: manifest.runId, shardId: String(shard.index) })
    return {
      registryDir,
      examined: sweep.examined,
      removed: [...sweep.removed].sort(),
      absent: [...sweep.absent].sort(),
      skipped: [...sweep.skipped].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
      errors: [...sweep.errors].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
    }
  }

  function buildShardDiagnostics(
    shard: ManifestShard,
    inspection: ReturnType<typeof inspectShardReport> = inspectShardReport(shard.reportFile, shard.files),
  ): ShardDiagnostics {
    const stderr = readStderrTail(shard.stderrFile)
    const resourceCleanup = shard.diagnostics?.resourceCleanup ?? sweepShardResources(shard)
    const reportState = inspection.runCompleteState
    const summarized = new Set(inspection.summarizedFiles)
    const missingComplete = reportState ? reportState.filesMissingComplete : inspection.startedNotCompletedFiles
    const missingSummary = reportState ? reportState.filesMissingSummary : inspection.startedFiles.filter(file => !summarized.has(file))
    const completeWithoutSummary = reportState ? reportState.filesCompleteWithoutSummary : inspection.completedNotSummarizedFiles
    return {
      reportReadable: inspection.readable,
      reportTruncated: inspection.truncated,
      malformedLines: inspection.malformedLines,
      runStartSeen: inspection.runStartSeen,
      runCompleteSeen: inspection.runCompleteSeen,
      runCompleteComplete: inspection.runCompleteComplete,
      runCompleteSuccess: inspection.runCompleteSuccess,
      runCompleteState: reportState,
      startedFiles: inspection.startedFiles,
      completedFiles: inspection.completedFiles,
      summarizedFiles: inspection.summarizedFiles,
      assignedNotStartedFiles: inspection.assignedNotStartedFiles,
      startedNotCompletedFiles: inspection.startedNotCompletedFiles,
      completedNotSummarizedFiles: inspection.completedNotSummarizedFiles,
      filesMissingComplete: missingComplete,
      filesMissingSummary: missingSummary,
      filesCompleteWithoutSummary: completeWithoutSummary,
      lastEventType: inspection.lastEventType,
      lastEventFile: inspection.lastEventFile,
      exitCode: shard.exitCode,
      signal: shard.signal,
      stderrBytes: stderr.bytes,
      stderrTail: stderr.tail,
      stderrTruncated: stderr.truncated,
      resourceRegistryDir: resourceRegistryDir(runDir, shard.index),
      resourceCleanup,
      cleanup: shard.cleanup ? { ok: shard.cleanup.ok, errors: [...shard.cleanup.errors] } : null,
    }
  }

  function ensureShardDiagnostics(shard: ManifestShard): void {
    if (!shard.diagnostics) shard.diagnostics = buildShardDiagnostics(shard)
  }

  function buildCleanups(): CleanupRecord[] {
    const records: CleanupRecord[] = []
    for (const shard of manifest.shards) {
      ensureShardDiagnostics(shard)
      const reportExists = existsSync(shard.reportFile)
      const reportBytes = reportExists ? statSync(shard.reportFile).size : 0
      const completed = shard.status === 'passed' || shard.status === 'failed'
      records.push({
        name: `shard-${shard.index}:report`,
        ok: reportExists && reportBytes > 0,
        blocking: true,
        detail: reportExists ? `${reportBytes} bytes` : 'missing',
      })
      records.push({
        name: `shard-${shard.index}:logs`,
        ok: existsSync(shard.stdoutFile) && existsSync(shard.stderrFile),
        blocking: true,
        detail: completed ? 'stdout/stderr captured' : `shard ${shard.status}`,
      })
      records.push({
        name: `shard-${shard.index}:durations`,
        ok: existsSync(shard.durationsFile) && statSync(shard.durationsFile).size > 0,
        blocking: false,
        detail: existsSync(shard.durationsFile) ? `${statSync(shard.durationsFile).size} bytes` : 'missing',
      })
      const resourceCleanup = shard.diagnostics?.resourceCleanup ?? null
      const resourceProblems = resourceCleanup === null
        ? ['resource registry was not swept']
        : [
          ...resourceCleanup.skipped.map(entry => `skipped ${entry.path} (${entry.reason})`),
          ...resourceCleanup.errors.map(entry => `error ${entry.path} (${entry.error})`),
        ]
      records.push({
        name: `shard-${shard.index}:resources`,
        ok: resourceProblems.length === 0,
        blocking: true,
        detail: resourceCleanup === null
          ? resourceProblems[0]
          : resourceProblems.length === 0
            ? `examined ${resourceCleanup.examined}, removed ${resourceCleanup.removed.length}, absent ${resourceCleanup.absent.length}`
            : `${resourceProblems.slice(0, 5).join('; ')}${resourceProblems.length > 5 ? `; ${resourceProblems.length} items total` : ''}`,
      })
    }
    let notificationFiles: string[] = []
    try {
      const logsDir = join(runDir, 'logs')
      notificationFiles = readdirSync(logsDir).filter(name => /^shard-\d+\.notifications\.jsonl$/.test(name))
    } catch {}
    records.push({
      name: 'notifications-silent',
      ok: notificationFiles.length === 0,
      blocking: true,
      detail: notificationFiles.length === 0 ? 'no notification log written' : notificationFiles.join(', '),
    })
    records.push({
      name: 'subprocesses',
      ok: state.active.size === 0,
      blocking: true,
      detail: `${state.active.size} active child process(es)`,
    })
    if (orphanScan) {
      records.push({
        name: 'orphan-scan',
        ok: orphanScan.ok,
        blocking: false,
        detail: orphanScan.ok ? 'read-only post-run scan completed' : `scan unavailable: ${orphanScan.detail}`,
      })
      records.push({
        name: 'orphan-processes',
        ok: orphanScan.ok && orphanScan.leftovers.length === 0,
        blocking: orphanScan.ok,
        detail: orphanScan.ok ? orphanScan.detail : 'scan unavailable',
      })
    }
    return records
  }

  function summarizeCleanups(): void {
    const failed = manifest.cleanups.filter(record => record.blocking !== false && !record.ok)
    manifest.cleanup = {
      ok: failed.length === 0,
      errors: failed.map(record => `${record.name}: ${record.detail ?? 'failed'}`),
      checkedAt: new Date().toISOString(),
    }
    for (const shard of manifest.shards) {
      const shardFailed = failed.filter(record => record.name.startsWith(`shard-${shard.index}:`))
      shard.cleanupOk = shardFailed.length === 0
      shard.cleanup = {
        ok: shardFailed.length === 0,
        errors: shardFailed.map(record => `${record.name}: ${record.detail ?? 'failed'}`),
      }
      if (shard.diagnostics) {
        shard.diagnostics.cleanup = { ok: shard.cleanup.ok, errors: [...shard.cleanup.errors] }
        shard.diagnostics.exitCode = shard.exitCode
        shard.diagnostics.signal = shard.signal
      }
    }
  }

  function finalizeAcceptance(green: boolean, extraFailure?: string): void {
    const acceptance = manifest.acceptance
    acceptance.outcomes = { ...outcomeTotals }
    if (acceptance.mode === 'diagnostic') {
      acceptance.formalEquivalence = false
      acceptance.qualified = false
      acceptance.warnings = [...diagnosticWarnings]
      const baselineText = acceptance.baselineComparison
        ? 'compared with baseline, results for diagnostics only'
        : 'no baseline comparison'
      const warningText = diagnosticWarnings.length > 0
        ? `; warning: includes ${diagnosticWarnings.length} skipped/todo cases (diagnostic record only; not valid formal acceptance evidence)`
        : ''
      const failureText = extraFailure ? `; ${extraFailure}` : ''
      acceptance.note = `Diagnostic run: non-formal equivalence acceptance; ${baselineText}${warningText}${failureText}`
      return
    }
    const ok = green && !extraFailure
    const selection = manifest.selection
    if (selection && !isSelectionFormalEligible(selection)) {
      setAcceptanceQualification(acceptance, 'selected-strict')
      acceptance.qualified = false
      acceptance.formalEquivalence = false
      const detail = `source=${selection.source}, selected ${selection.counts.selected}/${selection.counts.discovered} files${selection.fullSuite ? ', all files' : ''}`
      if (ok) {
        acceptance.warnings = []
        acceptance.note = `Selected run (${detail}): all selected cases passed under strict selected semantics; selected runs are non-formal (qualified=false, formalEquivalence=false) and cannot serve as a qualified baseline or formal acceptance conclusion`
      } else {
        acceptance.warnings = formalFailures.length > 0 ? [...formalFailures] : (extraFailure ? [extraFailure] : [])
        const cause = extraFailure ?? 'there are skipped/todo/cancelled/timed-out/failed cases or cleanup errors'
        acceptance.note = `Selected run (${detail}) failed acceptance (strict selected semantics): ${cause}; cannot serve as a qualified baseline or formal acceptance conclusion`
      }
      return
    }
    setAcceptanceQualification(acceptance, 'formal')
    acceptance.qualified = ok
    acceptance.formalEquivalence = ok
    acceptance.warnings = ok ? [] : [...formalFailures]
    if (ok) {
      if (manifest.mode === 'serial') {
        acceptance.note = acceptance.baselineComparison
          ? 'Formal serial run: all cases passed with no skips/todos/cancellations/timeouts and passed baseline case-by-case comparison'
          : 'Formal serial run: all cases passed with no skips/todos/cancellations/timeouts; can serve as an equivalence acceptance baseline later'
      } else {
        acceptance.note = 'Formal equivalence acceptance: independent, same-input, fully passing serial baseline; all cases passed and case-by-case comparison matched'
      }
      return
    }
    const modeText = manifest.mode === 'serial' ? 'Formal serial run' : 'Formal equivalence acceptance'
    const cause = extraFailure
      ?? (manifest.mode === 'serial'
        ? 'there are skipped/todo/cancelled/timed-out/failed cases or cleanup errors'
        : 'there are non-passing cases, cleanup errors, or baseline comparison mismatches')
    acceptance.note = `${modeText} failed acceptance: ${cause}; cannot serve as a qualified baseline or formal acceptance conclusion`
  }

  function finalStatusForAbort(): void {
    if (!state.aborted) return
    manifest.interruptedBy = state.aborted.reason
    manifest.status = state.aborted.reason === 'timeout' ? 'timed-out' : 'cancelled'
    manifest.exitCode = state.aborted.code
    manifest.complete = false
    manifest.finishedAt = new Date().toISOString()
    manifest.wallMs = roundMs(performance.now() - startPerf)
    manifest.durationMs = manifest.wallMs
    manifest.acceptance.formalEquivalence = false
    manifest.acceptance.qualified = false
    manifest.acceptance.warnings = [...new Set([...manifest.acceptance.warnings, ...formalFailures, ...diagnosticWarnings])]
    manifest.acceptance.outcomes = { ...outcomeTotals }
    if (!manifest.acceptance.note.includes('run interrupted')) {
      manifest.acceptance.note = `${manifest.acceptance.note}; run interrupted, acceptance incomplete`
    }
  }

  function emergencyExit(): void {
    for (const child of state.active.values()) killProcessTree(child, true)
    state.active.clear()
    finalStatusForAbort()
    manifest.cleanups = buildCleanups()
    summarizeCleanups()
    safeWriteManifest(runDir, manifest)
    process.exit(state.aborted?.code ?? EXIT_TEST_FAILURE)
  }

  function triggerAbort(reason: 'SIGINT' | 'SIGTERM' | 'timeout'): void {
    if (state.aborted) return
    const code = reason === 'SIGINT' ? EXIT_SIGINT : reason === 'SIGTERM' ? EXIT_SIGTERM : EXIT_TIMEOUT
    state.aborted = { reason, code }
    manifest.interruptedBy = reason
    for (const shard of manifest.shards) {
      if (shard.status === 'pending') {
        shard.status = 'cancelled'
        shard.durationMs = 0
        shard.finishedAt = new Date().toISOString()
        shard.error = reason === 'timeout' ? 'Not started: run timed out' : `Not started: received ${reason}`
      }
    }
    for (const [index, child] of state.active) {
      killProcessTree(child, false)
      if (process.platform !== 'win32') {
        const timer = setTimeout(() => {
          if (state.active.get(index) === child) killProcessTree(child, true)
        }, 3000)
        timer.unref()
        state.killTimers.set(index, timer)
      }
    }
    safeWriteManifest(runDir, manifest)
    if (!state.safetyTimer) state.safetyTimer = setTimeout(emergencyExit, 15_000)
    console.error(`[browser-tests] terminating: ${reason}`)
  }

  const onSignal = (signal: NodeJS.Signals): void => {
    if (signal !== 'SIGINT' && signal !== 'SIGTERM') return
    if (!state.aborted) {
      triggerAbort(signal)
    } else {
      emergencyExit()
    }
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  if (options.timeoutMs > 0) {
    state.timeoutTimer = setTimeout(() => triggerAbort('timeout'), options.timeoutMs)
  }

  async function runShard(shard: ManifestShard): Promise<void> {
    shard.status = 'running'
    shard.startedAt = new Date().toISOString()
    shard.error = null
    const startShard = performance.now()
    const concurrency = options.mode === 'serial' ? 1
      : options.mode === 'concurrency' ? options.concurrency : options.concurrencyInShard!
    const args = buildNodeTestArgs({
      files: shard.files,
      concurrency,
      reporterUrl,
      reporterFile: shard.reportFile,
      durationsReporterUrl,
      durationsFile: shard.durationsFile,
    })
    shard.command = [process.execPath, ...args]
    const env = buildChildEnv(process.env, {
      runDir,
      shardIndex: shard.index,
      shardCount: totalShards,
      runId: manifest.runId,
      mode: options.mode,
      root,
      productDigest,
    })
    safeWriteManifest(runDir, manifest)
    if (totalShards > 1) {
      console.log(`[shard ${shard.index + 1}/${totalShards}] starting (${shard.files.length} files, in-shard concurrency ${concurrency})`)
    } else {
      console.log(`[run] starting (${shard.files.length} files, concurrency ${concurrency})`)
    }

    let stdoutFd: number | null = null
    let stderrFd: number | null = null
    let child: ChildProcess
    try {
      mkdirSync(resourceRegistryDir(runDir, shard.index), { recursive: true })
      stdoutFd = openSync(shard.stdoutFile, 'w')
      stderrFd = openSync(shard.stderrFile, 'w')
      child = spawn(process.execPath, args, {
        cwd: root,
        env,
        stdio: ['ignore', stdoutFd, stderrFd],
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      if (stdoutFd !== null) try { closeSync(stdoutFd) } catch {}
      if (stderrFd !== null) try { closeSync(stderrFd) } catch {}
      shard.status = 'error'
      shard.error = `unable to start test child process: ${(error as Error).message}`
      shard.durationMs = roundMs(performance.now() - startShard)
      shard.finishedAt = new Date().toISOString()
      shard.diagnostics = buildShardDiagnostics(shard)
      manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
      safeWriteManifest(runDir, manifest)
      return
    }
    if (stdoutFd !== null) try { closeSync(stdoutFd) } catch {}
    if (stderrFd !== null) try { closeSync(stderrFd) } catch {}
    state.active.set(shard.index, child)

    await new Promise<void>(resolvePromise => {
      let settled = false
      const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: Error): void => {
        if (settled) return
        settled = true
        const killTimer = state.killTimers.get(shard.index)
        if (killTimer) clearTimeout(killTimer)
        state.killTimers.delete(shard.index)
        state.active.delete(shard.index)
        shard.durationMs = roundMs(performance.now() - startShard)
        shard.finishedAt = new Date().toISOString()
        shard.exitCode = code
        shard.signal = signal ?? null
        const inspection = inspectShardReport(shard.reportFile, shard.files)
        if (spawnError) {
          shard.status = 'error'
          shard.error = `unable to start test child process: ${spawnError.message}`
          manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
        } else if (state.aborted) {
          shard.status = state.aborted.reason === 'timeout' ? 'timed-out' : 'cancelled'
          shard.error = shard.error ?? (state.aborted.reason === 'timeout' ? 'run timed out; terminating' : `received ${state.aborted.reason}; terminating`)
        } else {
          outcomeTotals.cases += inspection.counts.cases
          outcomeTotals.passed += inspection.counts.passed
          outcomeTotals.failed += inspection.counts.failed
          outcomeTotals.skipped += inspection.counts.skipped
          outcomeTotals.todo += inspection.counts.todo
          outcomeTotals.cancelled += inspection.counts.cancelled
          outcomeTotals.timedOut += inspection.counts.timedOut
          const structural = inspection.structuralIssues.map(message => `report issue: ${message}`)
          const exitProblem = code === 0 && !signal ? null : `exit code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''}`
          if (options.diagnostic) {
            const soft = inspection.issues
              .filter(issue => isSoftReportOutcome(issue.outcome))
              .map(issue => issue.message)
            const hard = [
              ...inspection.issues
                .filter(issue => !isSoftReportOutcome(issue.outcome))
                .map(issue => issue.message),
              ...structural,
            ]
            diagnosticWarnings.push(...soft)
            const hardSummary = hard.length > 0 ? summarizeReportProblems(hard, 'diagnostic run has failures or structural issues') : null
            const problems = [exitProblem, hardSummary].filter((value): value is string => value !== null)
            if (problems.length > 0) {
              shard.status = 'failed'
              shard.error = problems.join('; ')
              manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
            } else {
              shard.status = 'passed'
            }
          } else {
            const failures = [...inspection.issues.map(issue => issue.message), ...structural]
            if (failures.length > 0 || exitProblem) {
              formalFailures.push(...failures)
              shard.status = 'failed'
              const failureSummary = failures.length > 0 ? summarizeReportProblems(failures, 'formal run acceptance failed') : null
              shard.error = [exitProblem, failureSummary].filter((value): value is string => value !== null).join('; ')
              manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
            } else {
              shard.status = 'passed'
            }
          }
        }
        shard.diagnostics = buildShardDiagnostics(shard, inspection)
        mergeShardDurations(shard)
        safeWriteManifest(runDir, manifest)
        if (totalShards > 1) {
          const suffix = shard.status === 'passed' ? '' : ` · ${shard.error ?? shard.status}`
          console.log(`[shard ${shard.index + 1}/${totalShards}] ${shard.status} ${((shard.durationMs ?? 0) / 1000).toFixed(1)}s${suffix}`)
        } else {
          const suffix = shard.status === 'passed' ? '' : ` · ${shard.error ?? shard.status}`
          console.log(`[run] ${shard.status} ${((shard.durationMs ?? 0) / 1000).toFixed(1)}s${suffix}`)
        }
        resolvePromise()
      }
      child.once('error', error => finish(null, null, error))
      child.once('close', (code, signal) => finish(code, signal))
    })
  }

  const maxRunningShards = options.mode === 'shard'
    ? Math.max(1, Math.floor(options.maxParallel / options.concurrencyInShard!))
    : 1
  let nextShard = 0
  const running = new Set<Promise<void>>()
  const launch = (): void => {
    while (!state.aborted && running.size < maxRunningShards && nextShard < manifest.shards.length) {
      const shard = manifest.shards[nextShard++]
      if (shard.status !== 'pending') continue
      const task = (async () => {
        try {
          await runShard(shard)
        } catch (error) {
          shard.status = 'error'
          shard.error = `executor error: ${(error as Error)?.message ?? String(error)}`
          shard.finishedAt = new Date().toISOString()
          manifest.errors.push(`shard ${shard.index}: ${shard.error}`)
          safeWriteManifest(runDir, manifest)
        }
      })()
      running.add(task)
      const advance = () => {
        running.delete(task)
        launch()
      }
      task.then(advance, advance)
    }
  }
  launch()
  while (running.size > 0) await Promise.all([...running])
  if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null }
  if (state.safetyTimer) { clearTimeout(state.safetyTimer); state.safetyTimer = null }
  for (const timer of state.killTimers.values()) clearTimeout(timer)
  state.killTimers.clear()

  // Any shard skipped because an abort raced with scheduling must stay explicit.
  if (state.aborted) {
    for (const shard of manifest.shards) {
      if (shard.status === 'pending') {
        shard.status = 'cancelled'
        shard.durationMs = 0
        shard.finishedAt = new Date().toISOString()
        shard.error = 'Not started: run cancelled'
      }
    }
  }

  if (!state.aborted) orphanScan = scanOrphanProcesses(manifest.runId, manifest.startedAt)
  manifest.cleanups = buildCleanups()
  summarizeCleanups()

  let exitCode: number
  let status: BrowserTestManifest['status']
  let runGreenBeforeVerify = false
  if (state.aborted) {
    exitCode = state.aborted.code
    status = state.aborted.reason === 'timeout' ? 'timed-out' : 'cancelled'
    finalStatusForAbort()
  } else {
    exitCode = EXIT_OK
    status = 'passed'
    const failedShard = manifest.shards.find(shard => shard.status !== 'passed' || shard.exitCode !== 0)
    const cleanupFailed = manifest.cleanups.some(record => record.blocking !== false && !record.ok)
    if (failedShard) {
      exitCode = EXIT_TEST_FAILURE
      status = 'failed'
    }
    if (cleanupFailed) {
      if (exitCode === EXIT_OK) exitCode = EXIT_TEST_FAILURE
      status = 'failed'
      manifest.errors.push('cleanup or artifact verification failed; see cleanups')
    }
    runGreenBeforeVerify = status === 'passed' && exitCode === EXIT_OK
    finalizeAcceptance(runGreenBeforeVerify)
    // Persist the completed run before independent verification so the verifier
    // observes complete=true and the final shard/cleanup state.
    manifest.status = status
    manifest.exitCode = exitCode
    manifest.complete = true
    manifest.finishedAt = new Date().toISOString()
    manifest.wallMs = roundMs(performance.now() - startPerf)
    manifest.durationMs = manifest.wallMs
    writeManifest(runDir, manifest)
  }

  let verifyFailed = false
  if (!state.aborted) {
    if (!verifyAvailable) {
      const message = `verification script not found: ${verifyScriptPath}`
      if (baselinePath) {
        verifyFailed = true
        manifest.errors.push(`${message}; cannot complete baseline comparison`)
        manifest.verify = {
          ran: false, skipped: false, passed: false, exitCode: null, script: verifyScriptPath,
          baseline: baselinePath, command: null, logFile: null, error: message,
        }
        console.error(`Error: ${message}`)
      } else {
        manifest.verify = {
          ran: false, skipped: true, passed: null, exitCode: null, script: verifyScriptPath,
          baseline: null, command: null, logFile: null, error: message,
        }
        console.error(`Note: ${message}; skipping independent verification (only diagnostic mode allows a missing verification script)`)
      }
    } else {
      const verifyArgs = [verifyScriptPath, '--run', runDir]
      if (baselinePath) {
        verifyArgs.push('--baseline', baselinePath)
        // Formal comparison runs request formal acceptance explicitly so a
        // diagnostic/inactive run can never be upgraded to formal equivalence.
        if (!options.diagnostic) verifyArgs.push('--formal')
      }
      const result = spawnSync(process.execPath, verifyArgs, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10 * 60_000,
        maxBuffer: 64 * 1024 * 1024,
      })
      const stdout = result.stdout ?? ''
      const stderr = result.stderr ?? ''
      const logFile = join(runDir, 'logs', 'verify.log')
      try {
        writeFileSync(logFile, `${stdout}${stderr}${result.error ? `\n[verify error] ${result.error.message}\n` : ''}`)
      } catch {}
      if (stdout) process.stdout.write(stdout)
      if (stderr) process.stderr.write(stderr)
      if (result.error) console.error(`verification process error: ${result.error.message}`)
      const passed = result.status === 0 && !result.error
      verifyFailed = !passed
      const record: VerifyRecord = {
        ran: true,
        skipped: false,
        passed,
        exitCode: result.status,
        script: verifyScriptPath,
        baseline: baselinePath,
        command: [process.execPath, ...verifyArgs],
        logFile,
        error: result.error ? result.error.message : passed ? null : `verification exit code ${result.status}`,
      }
      manifest.verify = record
      if (!passed) {
        manifest.errors.push(record.error ?? 'independent verification failed')
        console.error(`[browser-tests] Independent verification failed (exit code ${result.status ?? 'null'}), log: ${logFile}`)
      }
    }
  }

  if (!state.aborted) {
    if (verifyFailed) {
      if (exitCode === EXIT_OK) exitCode = EXIT_VERIFY_FAILURE
      status = 'failed'
    }
    const failureReasons: string[] = []
    if (!runGreenBeforeVerify) {
      failureReasons.push(manifest.mode === 'serial'
        ? 'there are skipped/todo/cancelled/timed-out/failed cases or cleanup errors'
        : 'there are non-passing cases, cleanup errors, or baseline comparison mismatches')
    }
    if (verifyFailed) failureReasons.push('independent verification failed')
    finalizeAcceptance(status === 'passed' && exitCode === EXIT_OK, failureReasons.length > 0 ? failureReasons.join('; ') : undefined)
    manifest.status = status
    manifest.exitCode = exitCode
    manifest.complete = true
    manifest.finishedAt = new Date().toISOString()
    manifest.wallMs = roundMs(performance.now() - startPerf)
    manifest.durationMs = manifest.wallMs
  }
  process.removeListener('SIGINT', onSignal)
  process.removeListener('SIGTERM', onSignal)
  try {
    writeManifest(runDir, manifest)
  } catch (error) {
    console.error(`Error: unable to write final manifest: ${(error as Error).message}`)
    return EXIT_USAGE
  }

  const passedShards = manifest.shards.filter(shard => shard.status === 'passed').length
  const acceptance = manifest.acceptance
  const qualification = acceptanceQualificationOf(acceptance)
  const selectedStrict = qualification === 'selected-strict'
  console.log(`[browser-tests] done: mode=${manifest.mode} status=${manifest.status} shards=${passedShards}/${totalShards} files=${files.length} elapsed=${((manifest.wallMs ?? 0) / 1000).toFixed(1)}s`)
  console.log(`runId: ${manifest.runId}`)
  console.log(`runDir: ${runDir}`)
  console.log(`manifest: ${join(runDir, 'manifest.json')}`)
  console.log(
    `acceptance: mode=${acceptance.mode} qualification=${qualification} strict=${isStrictAcceptanceQualification(qualification)}`
    + ` formalEquivalence=${acceptance.formalEquivalence} qualified=${acceptance.qualified}`
    + ` baseline=${acceptance.baselineComparison ? (baselinePath ?? 'provided') : 'none'}`
    + `${acceptance.baseline?.validated ? ' baselineValidated=true' : ''}`
    + (acceptance.outcomes ? ` outcomes=${JSON.stringify(acceptance.outcomes)}` : ''),
  )
  if (manifest.verify) {
    console.log(
      `verify: ${manifest.verify.skipped ? 'skipped' : manifest.verify.passed ? 'passed' : 'failed'}`
      + `${qualification === 'diagnostic' ? ' (structural diagnostic check only; not a formal equivalence conclusion)' : ''}`
      + `${selectedStrict ? ' (strict selected check; non-formal, not a formal equivalence conclusion)' : ''}`,
    )
  }
  if (acceptance.warnings.length > 0) {
    const label = qualification === 'diagnostic' ? 'diagnostic warnings' : selectedStrict ? 'strict selected failures' : 'failures'
    const write = qualification === 'diagnostic' ? console.log : console.error
    write(`[browser-tests] ${label} (${acceptance.warnings.length}):`)
    for (const warning of acceptance.warnings.slice(0, 10)) write(`  - ${warning}`)
    if (acceptance.warnings.length > 10) write(`  - ... (${acceptance.warnings.length} items total)`)
  }
  if (qualification === 'diagnostic') {
    console.log('Note: this is a diagnostic run (non-formal equivalence acceptance, formalEquivalence=false, qualified=false); results must not be used as formal acceptance evidence or a qualified baseline.')
  } else if (manifest.selection && !isSelectionFormalEligible(manifest.selection) && manifest.status === 'passed' && exitCode === EXIT_OK) {
    console.log(
      `Acceptance: selected run passed under strict selected semantics (source=${manifest.selection.source}, selected `
      + `${manifest.selection.counts.selected}/${manifest.selection.counts.discovered} files; non-formal: qualified=false, formalEquivalence=false; `
      + 'cannot serve as a qualified baseline or formal acceptance conclusion).',
    )
  } else if (acceptance.formalEquivalence && acceptance.qualified && manifest.status === 'passed') {
    if (acceptance.baselineComparison) {
      console.log('Acceptance: formal equivalence acceptance passed (independent same-input baseline case-by-case comparison; see verify for verification results).')
    } else {
      console.log('Acceptance: formal serial run passed with no skips/todos/cancellations/timeouts; can serve as an equivalence acceptance baseline (see verify for this run\'s internal verification).')
    }
  } else {
    console.error(`Acceptance: failed (${acceptance.note})`)
  }
  if (exitCode !== EXIT_OK) {
    for (const shard of manifest.shards) {
      if (shard.status !== 'passed') {
        console.error(`  shard ${shard.index}/${totalShards} ${shard.status}${shard.error ? `: ${shard.error}` : ''} · stderr: ${shard.stderrFile}`)
      }
    }
  }
  return exitCode
}

const isDirectInvocation = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const entryPath = resolve(entry)
    const modulePath = resolve(fileURLToPath(import.meta.url))
    return process.platform === 'win32'
      ? entryPath.toLowerCase() === modulePath.toLowerCase()
      : entryPath === modulePath
  } catch {
    return false
  }
})()

if (isDirectInvocation) {
  main().then(code => {
    process.exitCode = code
  }).catch(error => {
    console.error(`[browser-tests] unhandled exception: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    process.exitCode = EXIT_USAGE
  })
}
