/**
 * CI browser preflight for the Linux browser smoke job.
 *
 * Probes explicit candidate browser executables (no installation, no PATH
 * guessing), verifies that the selected executable is a regular executable
 * file matching the target platform, reads its version by launching
 * `--version`, and exports the selected path through `OCTODAY_BROWSER` in
 * `GITHUB_ENV`. Both the browser test harness (`tests/support.ts`) and the
 * structured runner (`scripts/browser-tests.ts`) resolve
 * `OCTODAY_BROWSER` first, so writing the variable guarantees that the test
 * run uses the exact executable verified here.
 *
 * Exit codes:
 *   0  selected browser verified and exported
 *   1  preflight failed (missing, not_executable, platform_mismatch,
 *      launch_failed, version_failed, path_mismatch, or write failure)
 *   2  invalid CLI usage
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const BROWSER_ENV_VAR = 'OCTODAY_BROWSER'
export const FALLBACK_BROWSER_ENV_VAR = 'FRONT_DAY_BROWSER'
export const EXIT_OK = 0
export const EXIT_FAILURE = 1
export const EXIT_USAGE = 2
export const VERSION_PROBE_TIMEOUT_MS = 10_000
const VERSION_PATTERN = /\d+\.\d+\.\d+(?:\.\d+)?/
const VERSION_TEXT_LIMIT = 4096

export type PreflightPlatform = 'linux' | 'darwin' | 'win32'

export const PREFLIGHT_PLATFORMS: readonly PreflightPlatform[] = ['linux', 'darwin', 'win32']

/**
 * Explicit candidate executables aligned with the repository runner and test
 * harness discovery lists (`scripts/browser-tests.ts` detectBrowser and
 * `tests/support.ts` browserPath). The preflight never installs a browser and
 * never searches PATH.
 */
export const BROWSER_CANDIDATES: Readonly<Record<PreflightPlatform, readonly string[]>> = {
  win32: [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/opt/google/chrome/google-chrome',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ],
}

export type PreflightFailureCode =
  | 'missing'
  | 'not_executable'
  | 'platform_mismatch'
  | 'launch_failed'
  | 'version_failed'
  | 'path_mismatch'
  | 'env_write_failed'

export interface PreflightCliOptions {
  platform: PreflightPlatform
  browser: string | null
  candidates: string[]
  githubEnv: string | null
  githubSummary: string | null
  githubOutput: string | null
  help: boolean
}

export class PreflightUsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PreflightUsageError'
  }
}

export interface FileStatLike {
  isFile: () => boolean
  mode: number
}

export interface VersionProbeResult {
  launched: boolean
  status: number | null
  stdout: string
  stderr: string
  errorCode: string | null
  errorMessage: string | null
}

export interface PreflightDeps {
  env?: NodeJS.ProcessEnv
  statFile?: (filePath: string) => FileStatLike | null
  readHeader?: (filePath: string) => Buffer | null
  runVersion?: (filePath: string, platform: PreflightPlatform) => VersionProbeResult
  resolveRunner?: (env: NodeJS.ProcessEnv, platform: PreflightPlatform) => string | null | undefined
  appendFile?: (filePath: string, text: string) => void
}

export interface CandidateAttempt {
  path: string
  source: string
  name: string
  status: 'ready' | 'missing' | 'not_executable' | 'platform_mismatch' | 'launch_failed' | 'version_failed'
  detail: string
  version: string | null
}

export interface SelectedBrowser {
  name: string
  version: string
  source: string
  path: string
  platform: PreflightPlatform
}

export interface PreflightResult {
  exitCode: number
  status: 'success' | 'failed'
  selected: SelectedBrowser | null
  failure: { code: PreflightFailureCode | 'usage'; message: string } | null
  attempts: CandidateAttempt[]
  runnerResolvedPath: string | null
  envWritten: boolean
}

export function parsePreflightOptions(argv: readonly string[]): PreflightCliOptions {
  let parsed: ReturnType<typeof parseArgs>
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        platform: { type: 'string' },
        browser: { type: 'string' },
        candidate: { type: 'string', multiple: true },
        'github-env': { type: 'string' },
        'github-summary': { type: 'string' },
        'github-output': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (error) {
    throw new PreflightUsageError(error instanceof Error ? error.message : String(error))
  }
  const values = parsed.values
  const rawPlatform = typeof values.platform === 'string' ? values.platform : process.platform
  if (!(PREFLIGHT_PLATFORMS as readonly string[]).includes(rawPlatform)) {
    throw new PreflightUsageError(`--platform must be one of ${PREFLIGHT_PLATFORMS.join(', ')}; received ${JSON.stringify(rawPlatform)}`)
  }
  const platform = rawPlatform as PreflightPlatform
  const textOption = (name: string, value: unknown): string | null => {
    if (value === undefined) return null
    if (typeof value !== 'string' || value.length === 0) throw new PreflightUsageError(`--${name} requires a non-empty value`)
    if (/[\r\n\0]/.test(value)) throw new PreflightUsageError(`--${name} must not contain control characters`)
    return value
  }
  const browser = textOption('browser', values.browser)
  const githubEnv = textOption('github-env', values['github-env'])
  const githubSummary = textOption('github-summary', values['github-summary'])
  const githubOutput = textOption('github-output', values['github-output'])
  const rawCandidates = Array.isArray(values.candidate) ? values.candidate : []
  const candidates: string[] = []
  for (const raw of rawCandidates) {
    if (typeof raw !== 'string' || raw.length === 0) throw new PreflightUsageError('--candidate requires a non-empty value')
    if (/[\r\n\0]/.test(raw)) throw new PreflightUsageError('--candidate must not contain control characters')
    candidates.push(raw)
  }
  return {
    platform,
    browser,
    candidates,
    githubEnv,
    githubSummary,
    githubOutput,
    help: values.help === true,
  }
}

export function helpText(): string {
  return [
    'OctoDay CI browser preflight',
    '',
    'Usage:',
    '  node scripts/ci-browser-preflight.ts [--platform linux|darwin|win32] [--browser PATH]',
    '    [--candidate PATH ...] [--github-env FILE] [--github-summary FILE] [--github-output FILE]',
    '',
    'Probes explicit browser executables without installing anything, verifies the file and',
    'platform format, reads the version via `--version`, and exports OCTODAY_BROWSER in',
    'GITHUB_ENV so the browser test harness uses the same executable.',
    '',
    'Exit codes: 0 verified, 1 preflight failure, 2 usage error.',
  ].join('\n')
}

export function browserName(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.includes('msedge') || lower.includes('edge')) return 'msedge'
  if (lower.includes('chrome')) return 'chrome'
  if (lower.includes('chromium')) return 'chromium'
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.split('/').pop() || basename(filePath) || filePath
}

export function parseVersionFromOutput(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || text.length === 0) return null
  return text.slice(0, VERSION_TEXT_LIMIT).match(VERSION_PATTERN)?.[0] ?? null
}

function headerMatchesPlatform(header: Buffer | null, platform: PreflightPlatform): boolean {
  if (!header || header.length < 2) return false
  if (header.length >= 2 && header[0] === 0x23 && header[1] === 0x21) return true // #! wrapper
  if (platform === 'win32') return header.length >= 2 && header[0] === 0x4d && header[1] === 0x5a // MZ
  if (platform === 'linux') {
    return header.length >= 4
      && header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46 // ELF
  }
  if (header.length < 4) return false
  const magic = header.readUInt32BE(0)
  const machO = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca])
  return machO.has(magic)
}

function defaultStatFile(filePath: string): FileStatLike | null {
  try {
    const info = statSync(filePath)
    return { isFile: () => info.isFile(), mode: info.mode }
  } catch {
    return null
  }
}

function defaultReadHeader(filePath: string): Buffer | null {
  let fd: number | null = null
  try {
    fd = openSync(filePath, 'r')
    const buffer = Buffer.alloc(4)
    const count = readSync(fd, buffer, 0, buffer.length, 0)
    return buffer.subarray(0, count)
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}

function defaultRunVersion(filePath: string): VersionProbeResult {
  try {
    const result = spawnSync(filePath, ['--version'], {
      encoding: 'utf8',
      timeout: VERSION_PROBE_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    })
    if (result.error) {
      const code = (result.error as NodeJS.ErrnoException).code ?? 'spawn_error'
      return { launched: false, status: null, stdout: '', stderr: '', errorCode: code, errorMessage: result.error.message }
    }
    return {
      launched: true,
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      errorCode: null,
      errorMessage: null,
    }
  } catch (error) {
    return {
      launched: false,
      status: null,
      stdout: '',
      stderr: '',
      errorCode: 'spawn_error',
      errorMessage: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Mirrors the resolution order honored by both the browser test harness
 * (`tests/support.ts` browserPath) and structured runner
 * (`scripts/browser-tests.ts` detectBrowser): explicit environment override
 * first, then the known candidate list. The preflight writes
 * OCTODAY_BROWSER so the runner never depends on candidate discovery.
 */
export function resolveRunnerBrowserPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: PreflightPlatform = process.platform as PreflightPlatform,
  exists: (filePath: string) => boolean = existsSync,
): string | undefined {
  const envPath = env[BROWSER_ENV_VAR] || env[FALLBACK_BROWSER_ENV_VAR]
  if (envPath) return envPath
  const candidates = BROWSER_CANDIDATES[platform] ?? []
  return candidates.find(candidate => exists(candidate))
}

function canonicalPath(value: string, platform: PreflightPlatform): string {
  const slashed = value.replace(/\\/g, '/')
  return platform === 'win32' ? slashed.toLowerCase() : slashed
}

function candidateSources(options: PreflightCliOptions, env: NodeJS.ProcessEnv): Array<{ path: string; source: string }> {
  if (options.browser) return [{ path: options.browser, source: 'cli' }]
  const envOverride = env[BROWSER_ENV_VAR]
  if (envOverride) return [{ path: envOverride, source: `env:${BROWSER_ENV_VAR}` }]
  const fallbackOverride = env[FALLBACK_BROWSER_ENV_VAR]
  if (fallbackOverride) return [{ path: fallbackOverride, source: `env:${FALLBACK_BROWSER_ENV_VAR}` }]
  const list = options.candidates.length > 0 ? options.candidates : [...BROWSER_CANDIDATES[options.platform]]
  return list.map(candidate => ({ path: candidate, source: 'candidate' }))
}

function evaluateCandidate(
  candidate: { path: string; source: string },
  platform: PreflightPlatform,
  deps: Required<Pick<PreflightDeps, 'statFile' | 'readHeader' | 'runVersion'>>,
): CandidateAttempt {
  const name = browserName(candidate.path)
  const base = { path: candidate.path, source: candidate.source, name, version: null }
  const info = deps.statFile(candidate.path)
  if (info === null) {
    return { ...base, status: 'missing', detail: 'executable not found' }
  }
  if (!info.isFile()) {
    return { ...base, status: 'not_executable', detail: 'path is not a regular file' }
  }
  if (platform !== 'win32' && (info.mode & 0o111) === 0) {
    return { ...base, status: 'not_executable', detail: `regular file has no execute permission bits (mode ${(info.mode & 0o777).toString(8)})` }
  }
  const header = deps.readHeader(candidate.path)
  if (!header || header.length === 0) {
    return { ...base, status: 'not_executable', detail: 'unable to read executable header' }
  }
  if (!headerMatchesPlatform(header, platform)) {
    return { ...base, status: 'platform_mismatch', detail: `executable format does not match target platform ${platform}` }
  }
  const probe = deps.runVersion(candidate.path, platform)
  if (!probe.launched) {
    const reason = probe.errorCode ? `${probe.errorCode}${probe.errorMessage ? `: ${probe.errorMessage}` : ''}` : 'process could not be started'
    return { ...base, status: 'launch_failed', detail: `failed to launch executable for version probe (${reason})` }
  }
  if (probe.status !== 0) {
    return { ...base, status: 'version_failed', detail: `version probe exited with status ${probe.status ?? 'null'}` }
  }
  const version = parseVersionFromOutput(probe.stdout) ?? parseVersionFromOutput(probe.stderr)
  if (!version) {
    return { ...base, status: 'version_failed', detail: 'version probe output did not contain a recognizable version' }
  }
  return { ...base, status: 'ready', detail: `verified ${name} ${version}`, version }
}

function markdownCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
}

function renderSummary(result: PreflightResult): string {
  const lines: string[] = ['## CI browser preflight']
  lines.push('')
  if (result.status === 'success' && result.selected) {
    const selected = result.selected
    lines.push('Status: **passed**')
    lines.push('')
    lines.push('| Field | Value |')
    lines.push('| --- | --- |')
    lines.push(`| Browser | ${markdownCell(selected.name)} |`)
    lines.push(`| Version | ${markdownCell(selected.version)} |`)
    lines.push(`| Source | ${markdownCell(selected.source)} |`)
    lines.push(`| Platform | ${markdownCell(selected.platform)} |`)
    lines.push(`| Path | \`${markdownCell(selected.path)}\` |`)
    lines.push(`| Runner resolution | ${markdownCell(result.runnerResolvedPath ?? 'unresolved')} |`)
    lines.push('')
    lines.push('The selected path was exported through `OCTODAY_BROWSER` in `GITHUB_ENV` so the browser harness uses the verified executable.')
  } else {
    lines.push('Status: **failed**')
    lines.push('')
    lines.push(`Failure classification: \`${result.failure?.code ?? 'unknown'}\``)
    lines.push('')
    lines.push(result.failure?.message ?? 'Unknown preflight failure')
    lines.push('')
    lines.push('No `OCTODAY_BROWSER` value was exported; the smoke step must not run against an unverified browser.')
  }
  if (result.attempts.length > 0) {
    lines.push('')
    lines.push('### Candidate probes')
    lines.push('')
    lines.push('| Candidate | Source | Status | Detail |')
    lines.push('| --- | --- | --- | --- |')
    for (const attempt of result.attempts) {
      lines.push(`| \`${markdownCell(attempt.path)}\` | ${markdownCell(attempt.source)} | ${attempt.status} | ${markdownCell(attempt.detail)} |`)
    }
  }
  return `${lines.join('\n')}\n`
}

function formatGithubOutputLine(key: string, value: string): string {
  return `${key}=${value.replace(/\r?\n/g, ' ')}\n`
}

function writeSummaryFile(path: string | null, result: PreflightResult, append: (path: string, text: string) => void): string | null {
  if (path === null) return null
  try {
    append(path, `${renderSummary(result)}\n`)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

function writeOutputFile(path: string | null, lines: string[], append: (path: string, text: string) => void): string | null {
  if (path === null) return null
  try {
    append(path, lines.join(''))
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function runBrowserPreflight(options: PreflightCliOptions, deps: PreflightDeps = {}): PreflightResult {
  const env = deps.env ?? process.env
  const platform = options.platform
  const statFile = deps.statFile ?? defaultStatFile
  const readHeader = deps.readHeader ?? defaultReadHeader
  const runVersion = deps.runVersion ?? defaultRunVersion
  const append = deps.appendFile ?? ((path: string, text: string) => { appendFileSync(path, text, 'utf8') })
  const resolveRunner = deps.resolveRunner ?? ((currentEnv: NodeJS.ProcessEnv, target: PreflightPlatform) => resolveRunnerBrowserPath(currentEnv, target))

  const attempts: CandidateAttempt[] = []
  let selected: SelectedBrowser | null = null
  for (const candidate of candidateSources(options, env)) {
    const attempt = evaluateCandidate(candidate, platform, { statFile, readHeader, runVersion })
    attempts.push(attempt)
    if (attempt.status === 'ready' && attempt.version) {
      selected = {
        name: attempt.name,
        version: attempt.version,
        source: attempt.source,
        path: attempt.path,
        platform,
      }
      break
    }
  }

  if (!selected) {
    const firstSpecific = attempts.find(attempt => attempt.status !== 'missing')
    const chosen = firstSpecific ?? attempts[0]
    const code = (chosen?.status ?? 'missing') as PreflightFailureCode
    const message = chosen
      ? `${chosen.path}: ${chosen.detail} (source: ${chosen.source})`
      : `no browser executable candidates were provided for platform ${platform}`
    const result: PreflightResult = {
      exitCode: EXIT_FAILURE,
      status: 'failed',
      selected: null,
      failure: { code, message },
      attempts,
      runnerResolvedPath: null,
      envWritten: false,
    }
    const summaryError = writeSummaryFile(options.githubSummary, result, append)
    writeOutputFile(options.githubOutput, [
      formatGithubOutputLine('browser_preflight_status', 'failed'),
      formatGithubOutputLine('browser_preflight_failure', code),
    ], append)
    if (summaryError) {
      result.failure = { code: 'env_write_failed', message: `${message}; summary write failed: ${summaryError}` }
    }
    return result
  }

  // Project the environment the next steps will see and verify the runner
  // resolves to exactly the selected executable.
  const projectedEnv: NodeJS.ProcessEnv = { ...env }
  if (options.githubEnv) projectedEnv[BROWSER_ENV_VAR] = selected.path
  let runnerResolvedPath: string | null = null
  try {
    runnerResolvedPath = resolveRunner(projectedEnv, platform) ?? null
  } catch (error) {
    runnerResolvedPath = null
    const result: PreflightResult = {
      exitCode: EXIT_FAILURE,
      status: 'failed',
      selected: null,
      failure: { code: 'path_mismatch', message: `runner resolution failed: ${error instanceof Error ? error.message : String(error)}` },
      attempts,
      runnerResolvedPath: null,
      envWritten: false,
    }
    writeSummaryFile(options.githubSummary, result, append)
    writeOutputFile(options.githubOutput, [
      formatGithubOutputLine('browser_preflight_status', 'failed'),
      formatGithubOutputLine('browser_preflight_failure', 'path_mismatch'),
    ], append)
    return result
  }
  if (!runnerResolvedPath || canonicalPath(runnerResolvedPath, platform) !== canonicalPath(selected.path, platform)) {
    const message = `selected browser ${selected.path} does not match the path the runner resolves (${runnerResolvedPath ?? 'unresolved'}); `
      + (options.githubEnv
        ? 'OCTODAY_BROWSER export would not select the verified executable'
        : 'pass --github-env <file> so OCTODAY_BROWSER selects the verified executable')
    const result: PreflightResult = {
      exitCode: EXIT_FAILURE,
      status: 'failed',
      selected: null,
      failure: { code: 'path_mismatch', message },
      attempts,
      runnerResolvedPath,
      envWritten: false,
    }
    writeSummaryFile(options.githubSummary, result, append)
    writeOutputFile(options.githubOutput, [
      formatGithubOutputLine('browser_preflight_status', 'failed'),
      formatGithubOutputLine('browser_preflight_failure', 'path_mismatch'),
    ], append)
    return result
  }

  let envWritten = false
  if (options.githubEnv) {
    if (/[\r\n\0]/.test(selected.path)) {
      const result: PreflightResult = {
        exitCode: EXIT_FAILURE,
        status: 'failed',
        selected: null,
        failure: { code: 'env_write_failed', message: 'selected browser path contains control characters and cannot be exported safely' },
        attempts,
        runnerResolvedPath,
        envWritten: false,
      }
      writeSummaryFile(options.githubSummary, result, append)
      writeOutputFile(options.githubOutput, [
        formatGithubOutputLine('browser_preflight_status', 'failed'),
        formatGithubOutputLine('browser_preflight_failure', 'env_write_failed'),
      ], append)
      return result
    }
    try {
      append(options.githubEnv, `${BROWSER_ENV_VAR}=${selected.path}\n`)
      envWritten = true
    } catch (error) {
      const message = `unable to write ${BROWSER_ENV_VAR} to GITHUB_ENV: ${error instanceof Error ? error.message : String(error)}`
      const result: PreflightResult = {
        exitCode: EXIT_FAILURE,
        status: 'failed',
        selected: null,
        failure: { code: 'env_write_failed', message },
        attempts,
        runnerResolvedPath,
        envWritten: false,
      }
      writeSummaryFile(options.githubSummary, result, append)
      writeOutputFile(options.githubOutput, [
        formatGithubOutputLine('browser_preflight_status', 'failed'),
        formatGithubOutputLine('browser_preflight_failure', 'env_write_failed'),
      ], append)
      return result
    }
  }

  const result: PreflightResult = {
    exitCode: EXIT_OK,
    status: 'success',
    selected,
    failure: null,
    attempts,
    runnerResolvedPath,
    envWritten,
  }
  writeOutputFile(options.githubOutput, [
    formatGithubOutputLine('browser_preflight_status', 'success'),
    formatGithubOutputLine('browser_path', selected.path),
    formatGithubOutputLine('browser_name', selected.name),
    formatGithubOutputLine('browser_version', selected.version),
    formatGithubOutputLine('browser_source', selected.source),
    formatGithubOutputLine('browser_platform', platform),
  ], append)
  writeSummaryFile(options.githubSummary, result, append)
  return result
}

export function runCli(argv: readonly string[], deps: PreflightDeps = {}): number {
  let options: PreflightCliOptions
  try {
    options = parsePreflightOptions(argv)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[ci-browser-preflight] usage error: ${message}\n`)
    return EXIT_USAGE
  }
  if (options.help) {
    process.stdout.write(`${helpText()}\n`)
    return EXIT_OK
  }
  const result = runBrowserPreflight(options, deps)
  for (const attempt of result.attempts) {
    process.stdout.write(`[ci-browser-preflight] probe ${attempt.source} ${attempt.path}: ${attempt.status} (${attempt.detail})\n`)
  }
  if (result.status === 'success' && result.selected) {
    process.stdout.write(
      `[ci-browser-preflight] selected ${result.selected.name} ${result.selected.version} `
      + `from ${result.selected.source} at ${result.selected.path}; exported ${BROWSER_ENV_VAR}=${result.selected.path}\n`,
    )
  } else {
    process.stderr.write(`[ci-browser-preflight] failed [${result.failure?.code ?? 'unknown'}]: ${result.failure?.message ?? 'unknown error'}\n`)
  }
  return result.exitCode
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
  process.exitCode = runCli(process.argv.slice(2))
}
