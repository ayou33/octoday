import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, rmSync, type Stats } from 'node:fs'
import { lstat, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Locator } from 'playwright-core'
import type { Config, Provider, Run, RunStatus } from '../shared/contracts.ts'
import { engineGuides, engineProviders } from '../shared/engines.ts'
import { removeResourceRecord, writeResourceRecord } from '../scripts/test-resource-registry.ts'

export const root = fileURLToPath(new URL('../', import.meta.url))

const DEFAULT_STOP_TIMEOUT_MS = 10_000
const DEFAULT_BROWSER_CLOSE_TIMEOUT_MS = 10_000
const DEFAULT_APP_STOP_TIMEOUT_MS = 15_000
const localResourceToken = `local-${process.pid}-${randomBytes(4).toString('hex')}`

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function cleanupErrorList(error: unknown): unknown[] {
  return error instanceof AggregateError ? [...error.errors] : [error]
}

/** Preserve the original failure first and keep every cleanup failure attached. */
export function combineCleanupErrors(primary: unknown, cleanupError: unknown): unknown {
  if (cleanupError === undefined || cleanupError === null) return primary
  const cleanupErrors = cleanupErrorList(cleanupError)
  if (cleanupErrors.length === 0) return primary
  return new AggregateError(
    [primary, ...cleanupErrors],
    `${errorText(primary)}; ${errorText(cleanupError)}`,
    { cause: primary },
  )
}

export interface CleanupStep {
  name: string
  run: () => unknown
}

/** Run every cleanup step in order and report all failures together. */
export async function runCleanupChain(steps: CleanupStep[]): Promise<void> {
  const failures: Array<{ name: string; error: unknown }> = []
  for (const step of steps) {
    try {
      await step.run()
    } catch (error) {
      failures.push({ name: step.name, error })
    }
  }
  if (failures.length === 0) return
  const details = failures.map(failure => `${failure.name}: ${errorText(failure.error)}`).join('; ')
  throw new AggregateError(failures.map(failure => failure.error), `Cleanup failed: ${details}`)
}

function runBoundedStep(name: string, timeoutMs: number, run: () => unknown): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  let settled = false
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      if (error === undefined) resolvePromise(); else rejectPromise(error)
    }
    timer = setTimeout(() => finish(new Error(`${name} timed out after ${timeoutMs} ms`)), timeoutMs)
    Promise.resolve().then(run).then(
      () => finish(),
      error => finish(error),
    )
  })
}

export interface BrowserHarnessCleanupResources {
  browser?: { close: () => unknown }
  app?: { stop: () => unknown }
  h?: { cleanup: () => unknown }
  options?: {
    beforeClose?: () => unknown
    cleanup?: () => unknown
  }
}

export interface BrowserHarnessCleanupTimings {
  browserCloseMs?: number
  appStopMs?: number
}

/**
 * Close every browser-harness resource even when an earlier step fails or hangs.
 * Steps run in the historical order: beforeClose, browser.close, app.stop, harness.cleanup, custom cleanup.
 */
export async function cleanupBrowserHarness(
  resources: BrowserHarnessCleanupResources,
  timings: BrowserHarnessCleanupTimings = {},
): Promise<void> {
  const steps: CleanupStep[] = []
  if (resources.options?.beforeClose) steps.push({ name: 'beforeClose', run: resources.options.beforeClose })
  if (resources.browser) {
    const browser = resources.browser
    steps.push({ name: 'browser.close', run: () => runBoundedStep('browser.close', timings.browserCloseMs ?? DEFAULT_BROWSER_CLOSE_TIMEOUT_MS, () => browser.close()) })
  }
  if (resources.app) {
    const app = resources.app
    steps.push({ name: 'app.stop', run: () => runBoundedStep('app.stop', timings.appStopMs ?? DEFAULT_APP_STOP_TIMEOUT_MS, () => app.stop()) })
  }
  if (resources.h) {
    const h = resources.h
    steps.push({ name: 'harness.cleanup', run: () => h.cleanup() })
  }
  if (resources.options?.cleanup) steps.push({ name: 'cleanup', run: resources.options.cleanup })
  await runCleanupChain(steps)
}

function canonicalPath(value: string): string {
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function withinPath(parent: string, child: string): boolean {
  const rel = relative(canonicalPath(parent), canonicalPath(child))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function tempRootPath(): string {
  try { return realpathSync(tmpdir()) } catch { return resolve(tmpdir()) }
}

function validateOwnedDirectory(candidate: string): string {
  if (!isAbsolute(candidate)) throw new Error('Owned resource path must be absolute')
  const resolved = resolve(candidate)
  let info
  try {
    info = lstatSync(resolved)
  } catch (error) {
    throw new Error(`Owned resource directory is unavailable: ${resolved} (${errorText(error)})`)
  }
  if (info.isSymbolicLink()) throw new Error(`Refusing to track a symbolic link as an owned resource: ${resolved}`)
  if (!info.isDirectory()) throw new Error(`Owned resource path is not a directory: ${resolved}`)
  let real: string
  try {
    real = realpathSync(resolved)
  } catch (error) {
    throw new Error(`Owned resource directory cannot be resolved: ${resolved} (${errorText(error)})`)
  }
  if (!withinPath(tempRootPath(), resolved) || !withinPath(tempRootPath(), real)) {
    throw new Error(`Refusing to track a resource outside the OS temporary directory: ${resolved}`)
  }
  return resolved
}

function resourceIdentity(): { runId: string; shardId: string | null } {
  const runId = process.env.OCTODAY_TEST_RUN_ID
  const shardId = process.env.OCTODAY_TEST_SHARD_ID
  return {
    runId: runId !== undefined && runId.length > 0 ? runId : localResourceToken,
    shardId: shardId !== undefined && shardId.length > 0 ? shardId : null,
  }
}

export interface OwnedDirectoryHandle {
  kind: string
  path: string
  cleanup: () => Promise<void>
  cleanupSync: () => void
}

interface OwnedDirectoryEntry extends OwnedDirectoryHandle {
  recordFile: string | null
  cleaned: boolean
  cleanupPromise: Promise<void> | null
}

const ownedDirectories = new Set<OwnedDirectoryEntry>()
const activeChildren = new Set<ChildProcess>()
let exitHooksInstalled = false
let exitCleanupDone = false

function reportProcessExitFailure(path: string, error: unknown): void {
  try {
    process.stderr.write(`[tests/support] process-exit cleanup failed for ${path}: ${errorText(error)}\n`)
  } catch {}
}

function runProcessExitCleanup(): void {
  if (exitCleanupDone) return
  exitCleanupDone = true
  // Only children this process spawned through an owner handle are signalled; nothing is discovered by scanning.
  for (const child of [...activeChildren]) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    try { child.kill('SIGKILL') } catch {}
  }
  activeChildren.clear()
  for (const entry of [...ownedDirectories]) {
    try {
      entry.cleanupSync()
    } catch (error) {
      reportProcessExitFailure(entry.path, error)
    }
  }
  ownedDirectories.clear()
}

function installExitHooks(): void {
  if (exitHooksInstalled) return
  exitHooksInstalled = true
  process.on('exit', () => { runProcessExitCleanup() })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => {
      runProcessExitCleanup()
      process.removeListener(signal, handler)
      if (process.listenerCount(signal) === 0) {
        try { process.kill(process.pid, signal) } catch { process.exit(1) }
      }
    }
    process.on(signal, handler)
  }
}

function trackActiveChild(child: ChildProcess): void {
  installExitHooks()
  activeChildren.add(child)
}

/**
 * Register a temporary directory or profile directory owned by this process. The directory is cleaned on
 * explicit cleanup and as a synchronous process-exit fallback; when OCTODAY_TEST_RESOURCE_DIR is set, an
 * ownership record is written so an outer executor can sweep resources left by abrupt process death.
 */
export function trackOwnedDirectory(kind: string, dir: string): OwnedDirectoryHandle {
  if (typeof kind !== 'string' || kind.trim().length === 0) throw new Error('Owned resource kind is required')
  installExitHooks()
  const path = validateOwnedDirectory(dir)
  const identity = resourceIdentity()
  const registryDir = process.env.OCTODAY_TEST_RESOURCE_DIR
  let recordFile: string | null = null
  if (registryDir !== undefined && registryDir.length > 0) {
    recordFile = writeResourceRecord(registryDir, {
      runId: identity.runId,
      shardId: identity.shardId,
      ownerPid: process.pid,
      kind,
      path,
    })
  }

  const entry: OwnedDirectoryEntry = {
    kind,
    path,
    recordFile,
    cleaned: false,
    cleanupPromise: null,
    cleanup: () => Promise.resolve(),
    cleanupSync: () => {},
  }

  const markCleaned = (): void => {
    if (entry.cleaned) return
    entry.cleaned = true
    ownedDirectories.delete(entry)
    const file = entry.recordFile
    entry.recordFile = null
    if (file !== null) removeResourceRecord(file)
  }

  const checkRemovable = (info: Stats): void => {
    if (info.isSymbolicLink()) throw new Error(`Refusing to remove symbolic link owned resource: ${path}`)
    if (!info.isDirectory()) throw new Error(`Owned resource is no longer a directory: ${path}`)
  }

  entry.cleanupSync = () => {
    if (entry.cleaned) return
    let info: Stats
    try {
      info = lstatSync(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { markCleaned(); return }
      throw error
    }
    checkRemovable(info)
    rmSync(path, { recursive: true, force: true, maxRetries: 5 })
    if (existsSync(path)) throw new Error(`Owned resource still exists after cleanup: ${path}`)
    markCleaned()
  }

  entry.cleanup = () => {
    if (entry.cleaned) return Promise.resolve()
    if (entry.cleanupPromise !== null) return entry.cleanupPromise
    const attempt = (async () => {
      let info: Stats
      try {
        info = await lstat(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') { markCleaned(); return }
        throw error
      }
      checkRemovable(info)
      await rm(path, { recursive: true, force: true, maxRetries: 5 })
      if (existsSync(path)) throw new Error(`Owned resource still exists after cleanup: ${path}`)
      markCleaned()
    })()
    entry.cleanupPromise = attempt
    const release = (): void => { if (entry.cleanupPromise === attempt) entry.cleanupPromise = null }
    attempt.then(release, release)
    return attempt
  }

  ownedDirectories.add(entry)
  return { kind, path, cleanup: entry.cleanup, cleanupSync: entry.cleanupSync }
}

export async function harness() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'front day test-'))
  try {
    return await initializeHarnessDirectory(dir)
  } catch (error) {
    // The directory was created by this call. If registration failed before tracking, remove it here;
    // if initialization tracked it, initializeHarnessDirectory already attempted cleanup.
    if (existsSync(dir)) {
      let cleanupError: unknown
      try { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) } catch (caught) { cleanupError = caught }
      throw combineCleanupErrors(error, cleanupError)
    }
    throw error
  }
}

/** Populate an already created harness directory, registering it for cleanup before any fallible setup. */
export async function initializeHarnessDirectory(dir: string) {
  const resource = trackOwnedDirectory('harness', dir)
  try {
    const project = join(dir, 'test project')
    await mkdir(project)
    const fixture = fileURLToPath(new URL('./fixtures/agent.ts', import.meta.url))
    const wrappers = {} as Record<Provider, string>
    for (const provider of engineProviders) {
      const windows = process.platform === 'win32'
      const command = engineGuides[provider].commands[0]
      const file = join(dir, windows ? `${command}.cmd` : command)
      const script = windows ? `@echo off\r\n"${process.execPath}" "${fixture}" ${provider} %*\r\n`
        : `#!/bin/sh\nexec '${process.execPath}' '${fixture}' ${provider} "$@"\n`
      await writeFile(file, script, { mode: 0o755 })
      wrappers[provider] = file
    }
    return { dir, project, wrappers, cleanup: resource.cleanup }
  } catch (error) {
    let cleanupError: unknown
    try { await resource.cleanup() } catch (caught) { cleanupError = caught }
    throw combineCleanupErrors(error, cleanupError)
  }
}

export interface TerminateChildOptions {
  timeoutMs?: number
  forceGraceMs?: number
  signal?: NodeJS.Signals
}

/** Kill an owned child process handle and wait for exit within a bound. Never scans for processes. */
export function terminateChildProcess(child: ChildProcess, options: TerminateChildOptions = {}): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  const timeoutMs = options.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS
  const graceMs = options.forceGraceMs ?? Math.min(1000, timeoutMs)
  const label = `Test child process ${child.pid}`
  return new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    let phase: 'primary' | 'force' = 'primary'
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      child.removeListener('exit', onExit)
      child.removeListener('error', onError)
      if (error === undefined) resolvePromise(); else rejectPromise(error)
    }
    const onExit = () => finish()
    const onError = (error: Error) => {
      if (child.exitCode !== null || child.signalCode !== null) finish()
      else finish(error)
    }
    child.once('exit', onExit)
    child.once('error', onError)
    const arm = (ms: number) => {
      timer = setTimeout(() => {
        if (settled) return
        if (phase === 'primary') {
          phase = 'force'
          try { child.kill('SIGKILL') } catch {}
          if (settled) return
          arm(graceMs)
        } else {
          finish(new Error(`${label} did not exit within ${timeoutMs + graceMs} ms`))
        }
      }, ms)
    }
    arm(timeoutMs)
    try {
      const signalled = child.kill(options.signal ?? 'SIGTERM')
      if (!signalled && (child.exitCode !== null || child.signalCode !== null)) finish()
    } catch (error) {
      if (child.exitCode !== null || child.signalCode !== null) finish()
      else finish(error)
    }
  })
}

export async function serve(dir: string, env: NodeJS.ProcessEnv = {}, preload?: URL) {
  const args = [...preload ? ['--import', preload.href] : [], 'server/index.ts']
  const explicitHome = ['OCTODAY_SKILLS_HOME', 'HOME', 'USERPROFILE'].some(key => env[key] !== undefined)
  // Temporary test services are silent by default. Notification tests opt into simulated
  // delivery with OCTODAY_TEST_NOTIFICATIONS=record (or a marked real delivery explicitly).
  // Only an explicit caller value selects a mode; omitted and explicit undefined both stay silent,
  // while null, empty strings and unknown values are rejected before any child is spawned.
  const requestedMode = env.OCTODAY_TEST_NOTIFICATIONS
  const notificationMode = requestedMode === undefined ? 'silent' : requestedMode
  if (notificationMode !== 'silent' && notificationMode !== 'record' && notificationMode !== 'real') {
    throw new Error(`OCTODAY_TEST_NOTIFICATIONS accepts only silent, record, or real; received ${JSON.stringify(requestedMode)}`)
  }
  const requestedLog = env.OCTODAY_TEST_NOTIFICATIONS_LOG
  const notificationLogPath = requestedLog !== undefined
    ? requestedLog
    : (notificationMode === 'silent' || notificationMode === 'record' ? join(dir, 'test-notifications.jsonl') : undefined)
  const requestedCollab = env.OCTODAY_DISABLE_COLLAB_NOTICES
  const collaborationNotices = requestedCollab !== undefined
    ? requestedCollab
    : (notificationMode === 'silent' ? '1' : undefined)
  // Merge ordinary variables first (caller overrides parent), then drop every inherited or caller
  // notification key and write only the validated values so explicit undefined cannot erase them.
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`,
    CLAUDE_CODE_EXECUTABLE: join(dir, 'missing-claude-cli'), ...(explicitHome ? {} : { OCTODAY_SKILLS_HOME: join(dir, 'skills-home') }),
    FRONT_DAY_PORT: '0', FRONT_DAY_DATA_DIR: join(dir, 'data'),
    FRONT_DAY_PREFERENCES_FILE: join(dir, '.front-day.preferences.json'),
    ...env,
  }
  delete childEnv.OCTODAY_TEST_NOTIFICATIONS
  delete childEnv.OCTODAY_TEST_NOTIFICATIONS_LOG
  delete childEnv.OCTODAY_DISABLE_COLLAB_NOTICES
  childEnv.OCTODAY_TEST_NOTIFICATIONS = notificationMode
  if (notificationLogPath !== undefined) childEnv.OCTODAY_TEST_NOTIFICATIONS_LOG = notificationLogPath
  if (collaborationNotices !== undefined) childEnv.OCTODAY_DISABLE_COLLAB_NOTICES = collaborationNotices
  const child = spawn(process.execPath, args, { cwd: root, env: childEnv, stdio: 'pipe', windowsHide: true })
  let childExited = child.exitCode !== null || child.signalCode !== null
  child.once('exit', () => { childExited = true; activeChildren.delete(child) })
  child.once('error', () => { activeChildren.delete(child) })
  trackActiveChild(child)
  let stdout = ''
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
  let stopPromise: Promise<void> | undefined
  const stop = (): Promise<void> => {
    if (childExited || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return Promise.resolve()
    if (stopPromise === undefined) {
      const attempt = terminateChildProcess(child)
      let wrapped: Promise<void>
      wrapped = attempt.then(
        () => { if (stopPromise === wrapped) stopPromise = undefined },
        error => { if (stopPromise === wrapped) stopPromise = undefined; throw error },
      )
      stopPromise = wrapped
    }
    return stopPromise
  }
  try {
    const baseUrl = await new Promise<string>((resolvePromise, rejectPromise) => {
      let settled = false
      let timeout: NodeJS.Timeout | undefined
      const finish = (error?: unknown, address?: string) => {
        if (settled) return
        settled = true
        if (timeout !== undefined) clearTimeout(timeout)
        if (error !== undefined) rejectPromise(error); else resolvePromise(address!)
      }
      timeout = setTimeout(() => {
        finish(new Error(`Test service startup timed out\n${stderr}${stdout}`))
      }, 30_000)
      child.stdout.setEncoding('utf8').on('data', text => {
        stdout += text
        const address = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (address) finish(undefined, address[0])
      })
      child.once('error', error => finish(error))
      child.once('exit', code => finish(new Error(`Test service exited with code ${code}\n${stderr}`)))
    })
    const code = stdout.match(/OctoDay pairing .*?([a-f0-9]{24})/)?.[1]
    const pair = await fetch(baseUrl + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }) })
    const cookie = pair.headers.get('set-cookie')?.split(';')[0]
    if (!cookie) throw new Error('Fixture pairing failed')
    const managerFetch = (url: string, init?: RequestInit) => {
      if (new URL(url).origin !== baseUrl) throw new Error('Unexpected test service')
      const headers = new Headers(init?.headers)
      headers.set('Cookie', cookie)
      return fetch(url, { ...init, headers, redirect: 'error' })
    }
    async function api<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
      const response = await managerFetch(`${baseUrl}/api${path}`, { method,
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
      const value = await response.json()
      if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${JSON.stringify(value)}\n${stderr}`)
      return value as T
    }
    return { baseUrl, api, managerFetch, cookie, pid: child.pid, notificationMode, notificationLogPath,
      pairingCode: () => [...stdout.matchAll(/OctoDay pairing .*?([a-f0-9]{24})/g)].at(-1)?.[1], stop }
  } catch (error) {
    let stopError: unknown
    try { await stop() } catch (caught) { stopError = caught }
    throw combineCleanupErrors(error, stopError)
  }
}

export function browserPath() {
  return process.env.OCTODAY_BROWSER || process.env.FRONT_DAY_BROWSER || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(existsSync)
}

export async function launchBrowser(options: { downloadsPath?: string } = {}) {
  const { chromium } = await import('playwright-core')
  return chromium.launch({ executablePath: browserPath(), headless: true, ...options })
}

export async function browserHarness(t: TestContext, options: {
  env?: (dir: string) => NodeJS.ProcessEnv
  preload?: URL
  downloadsPath?: string
  beforeClose?: () => void | Promise<void>
  cleanup?: () => void | Promise<void>
} = {}) {
  let h: Awaited<ReturnType<typeof harness>> | undefined
  let app: Awaited<ReturnType<typeof serve>> | undefined
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined
  try {
    h = await harness()
    app = await serve(h.dir, options.env?.(h.dir) ?? {}, options.preload)
    browser = await launchBrowser({ downloadsPath: options.downloadsPath })
    const [name, value] = app.cookie.split('=')
    const storageState = { cookies: [{ name, value, domain: '127.0.0.1', path: '/api', expires: -1,
      httpOnly: true, secure: false, sameSite: 'Strict' as const }], origins: [] }
    const newPage = browser.newPage.bind(browser)
    const newContext = browser.newContext.bind(browser)
    browser.newPage = options => newPage({ storageState, ...options })
    browser.newContext = options => newContext({ storageState, ...options })
  } catch (error) {
    let cleanupError: unknown
    try {
      await cleanupBrowserHarness({
        browser,
        app,
        h,
        options: { cleanup: options.cleanup },
      })
    } catch (caught) {
      cleanupError = caught
    }
    throw combineCleanupErrors(error, cleanupError)
  }
  const activeH = h!
  const activeApp = app!
  const activeBrowser = browser!
  t.after(async () => {
    await cleanupBrowserHarness({ browser: activeBrowser, app: activeApp, h: activeH, options })
  })
  return { h: activeH, app: activeApp, browser: activeBrowser }
}

export function stage(name: string, overrides: Partial<Config<'templates'>['stages'][number]> = {}): Config<'templates'>['stages'][number] {
  return { name, kind: 'agent', prompt: '', engineId: '', mode: '', resourceIds: [], allResources: true, advance: 'auto', testCommand: null, analyzeTest: false, ...overrides }
}

export async function waitForRun(api: Awaited<ReturnType<typeof serve>>['api'], runId: string, status: RunStatus, predicate: (run: Run) => boolean = () => true) {
  let value: Run | undefined
  for (let i = 0; i < 150; i++) {
    value = await api<Run>(`/runs/${runId}`)
    if (value.status === status && predicate(value)) return value
    if (value.status !== status && ['failed', 'succeeded', 'stopped'].includes(value.status)) break
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  throw new Error(`Expected ${status}, got ${value?.status} · ${value?.error ?? ''}`)
}

export function selectMenu(trigger: Locator) {
  return trigger.locator('xpath=..').locator('[role="listbox"]')
}

export async function chooseSelectOption(trigger: Locator, value: string | number | { label: string } | { index: number }) {
  if (await trigger.evaluate(el => el.tagName === 'SELECT')) {
    if (typeof value === 'object' && value !== null) {
      await trigger.selectOption('label' in value ? { label: value.label } : { index: value.index })
    } else await trigger.selectOption(String(value))
    return
  }
  await trigger.click()
  const menu = selectMenu(trigger)
  await menu.waitFor({ state: 'visible' })
  let option: Locator
  if (typeof value === 'object' && value !== null) {
    option = 'label' in value
      ? menu.getByRole('option', { name: value.label, exact: true })
      : menu.getByRole('option').nth(value.index)
  } else {
    const text = String(value)
    const byValue = menu.locator(`[role="option"][data-value=${JSON.stringify(text)}]`)
    option = byValue.or(menu.getByRole('option', { name: text, exact: true })).first()
  }
  await option.click()
  await menu.waitFor({ state: 'hidden' })
}

export async function selectedOptionValue(trigger: Locator) {
  return trigger.evaluate(el => el.tagName === 'SELECT' ? (el as HTMLSelectElement).value : el.getAttribute('data-value'))
}
