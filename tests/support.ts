import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Config, Provider, Run, RunStatus } from '../shared/contracts.ts'
import { engineGuides, engineProviders } from '../shared/engines.ts'

export const root = fileURLToPath(new URL('../', import.meta.url))

export async function harness() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'front day test-'))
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
  return { dir, project, wrappers, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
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
  let stdout = ''
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
  const baseUrl = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill()
      reject(new Error(`Test service startup timed out\n${stderr}${stdout}`))
    }, 30_000)
    child.stdout.setEncoding('utf8').on('data', text => {
      stdout += text
      const address = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (address) { clearTimeout(timeout); resolve(address[0]) }
    })
    child.once('error', error => { clearTimeout(timeout); reject(error) })
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test service exited with code ${code}\n${stderr}`)) })
  })
  const code = stdout.match(/OctoDay pairing .*?([a-f0-9]{24})/)?.[1]
  const pair = await fetch(baseUrl + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }) })
  const cookie = pair.headers.get('set-cookie')?.split(';')[0]
  if (!cookie) { child.kill(); throw new Error('Fixture pairing failed') }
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
    pairingCode: () => [...stdout.matchAll(/OctoDay pairing .*?([a-f0-9]{24})/g)].at(-1)?.[1], async stop() { if (child.exitCode !== null || child.signalCode) return; const exited = once(child, 'exit'); child.kill(); await exited } }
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
  const h = await harness()
  const app = await serve(h.dir, options.env?.(h.dir) ?? {}, options.preload)
  let browser
  try {
    browser = await launchBrowser({ downloadsPath: options.downloadsPath })
    const [name, value] = app.cookie.split('=')
    const storageState = { cookies: [{ name, value, domain: '127.0.0.1', path: '/api', expires: -1,
      httpOnly: true, secure: false, sameSite: 'Strict' as const }], origins: [] }
    const newPage = browser.newPage.bind(browser)
    const newContext = browser.newContext.bind(browser)
    browser.newPage = options => newPage({ storageState, ...options })
    browser.newContext = options => newContext({ storageState, ...options })
  } catch (error) {
    await app.stop()
    await h.cleanup()
    await options.cleanup?.()
    throw error
  }
  t.after(async () => {
    try {
      await options.beforeClose?.()
    } finally {
      await browser.close()
      await app.stop()
      await h.cleanup()
      await options.cleanup?.()
    }
  })
  return { h, app, browser }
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
