// Test-only preload for notification isolation tests.
// Intercepts desktop notification senders (PowerShell toast, notify-send, terminal-notifier,
// osascript) and URL openers so no real OS notification can be emitted, while recording every
// attempted call for process-level evidence. Never imported by production code or normal tests.
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const probePath = process.env.OCTODAY_TEST_ENV_PROBE
if (probePath) {
  mkdirSync(dirname(probePath), { recursive: true })
  writeFileSync(probePath, `${JSON.stringify({
    pid: process.pid,
    notificationMode: process.env.OCTODAY_TEST_NOTIFICATIONS ?? null,
    notificationLog: process.env.OCTODAY_TEST_NOTIFICATIONS_LOG ?? null,
    collabNoticesDisabled: process.env.OCTODAY_DISABLE_COLLAB_NOTICES ?? null,
  })}\n`)
}

const logPath = process.env.OCTODAY_TEST_DESKTOP_LOG
function record(entry: Record<string, unknown>) {
  if (!logPath) return
  mkdirSync(dirname(logPath), { recursive: true })
  appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), platform: process.platform, ...entry })}\n`)
}

function decodePayload(raw: unknown) {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
    return typeof value === 'object' && value ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function payloadSummary(payload: Record<string, unknown> | undefined, fallback?: { title?: string; body?: string; url?: string }) {
  return {
    title: typeof payload?.title === 'string' ? payload.title : fallback?.title,
    body: typeof payload?.body === 'string' ? payload.body : fallback?.body,
    url: typeof payload?.url === 'string' ? payload.url : fallback?.url,
    ...(typeof payload?.origin === 'string' ? { origin: payload.origin } : {}),
    ...(typeof payload?.icon === 'string' ? { icon: payload.icon } : {}),
    ...(typeof payload?.image === 'string' ? { image: payload.image } : {}),
  }
}

type Intercept = { entry?: Record<string, unknown>; stdout: string }

function basename(program: string) {
  return String(program).replaceAll('\\', '/').split('/').pop()?.toLowerCase() ?? ''
}

function flagValue(args: string[], flag: string) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

function classify(program: string, args: string[], options?: { env?: NodeJS.ProcessEnv }): Intercept | undefined {
  const name = basename(program)
  const env = options?.env
  if ((name === 'powershell.exe' || name === 'powershell' || name === 'pwsh.exe' || name === 'pwsh')
    && (args.some(arg => /^-enc(?:odedcommand)?$/i.test(arg)) || env?.OCTODAY_NOTICE_PAYLOAD)) {
    const payload = decodePayload(env?.OCTODAY_NOTICE_PAYLOAD)
    return {
      stdout: '',
      entry: { call: 'spawn', kind: 'windows-toast', program, payload: payloadSummary(payload) },
    }
  }
  if (name === 'notify-send') {
    if (args.includes('--help')) {
      return { stdout: '  -A, --action=TEXT\n  -a, --app-name=NAME\n  -i, --icon=ICON\n' }
    }
    const separator = args.indexOf('--')
    const text = separator >= 0 ? args.slice(separator + 1) : args.slice(-2)
    return {
      stdout: '',
      entry: {
        call: 'execFile', kind: 'notify-send', program, args,
        payload: payloadSummary(undefined, { title: text[0], body: text[1], url: '' }),
      },
    }
  }
  if (name === 'terminal-notifier') {
    return {
      stdout: '',
      entry: {
        call: 'execFile', kind: 'terminal-notifier', program, args,
        payload: payloadSummary(undefined, {
          title: flagValue(args, '-title'), body: flagValue(args, '-message'), url: flagValue(args, '-open'),
        }),
      },
    }
  }
  if (name === 'osascript') {
    const separator = args.indexOf('--')
    const text = separator >= 0 ? args.slice(separator + 1) : args.slice(-2)
    return {
      stdout: '',
      entry: {
        call: 'execFile', kind: 'osascript', program, args,
        payload: payloadSummary(undefined, { title: text[0], body: text[1], url: '' }),
      },
    }
  }
  if (name === 'xdg-open' || name === 'open') {
    return {
      stdout: '',
      entry: {
        call: 'spawn', kind: 'open-url', program, args,
        payload: payloadSummary(undefined, { url: args.at(-1) }),
      },
    }
  }
  return undefined
}

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    pid: undefined as number | undefined,
    stdout: null,
    stderr: null,
    stdin: null,
    unref: () => child,
    kill: () => true,
  })
  queueMicrotask(() => {
    child.emit('spawn')
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
  })
  return child
}

const require = createRequire(import.meta.url)
const childProcess = require('node:child_process') as typeof import('node:child_process')
const realSpawn = childProcess.spawn
const realExecFile = childProcess.execFile
const realExecFilePromisified = promisify(realExecFile)

childProcess.spawn = ((program: string, argsOrOptions?: readonly string[] | object, maybeOptions?: object) => {
  const args = Array.isArray(argsOrOptions) ? [...argsOrOptions] : []
  const options = (Array.isArray(argsOrOptions) ? maybeOptions : argsOrOptions) as { env?: NodeJS.ProcessEnv } | undefined
  const intercepted = classify(program, args, options)
  if (intercepted?.entry) record(intercepted.entry)
  if (intercepted) return fakeChild() as unknown as ReturnType<typeof realSpawn>
  return argsOrOptions === undefined ? realSpawn(program, [])
    : Array.isArray(argsOrOptions) ? realSpawn(program, argsOrOptions, maybeOptions as any)
    : realSpawn(program, argsOrOptions as any)
}) as typeof childProcess.spawn

function normalizeExecArgs(argsOrOptions?: readonly string[] | object, maybeOptions?: object, maybeCallback?: unknown) {
  if (Array.isArray(argsOrOptions)) {
    if (typeof maybeOptions === 'function') return { args: [...argsOrOptions], options: undefined, callback: maybeOptions }
    return { args: [...argsOrOptions], options: maybeOptions, callback: maybeCallback }
  }
  if (typeof argsOrOptions === 'object' && argsOrOptions) {
    return { args: [], options: argsOrOptions, callback: maybeOptions }
  }
  if (typeof argsOrOptions === 'function') return { args: [], options: undefined, callback: argsOrOptions }
  return { args: [], options: undefined, callback: maybeCallback }
}

const patchedExecFile = function (program: string, argsOrOptions?: any, maybeOptions?: any, maybeCallback?: any) {
  const { args, options, callback } = normalizeExecArgs(argsOrOptions, maybeOptions, maybeCallback)
  const intercepted = classify(program, args, options)
  if (!intercepted) {
    return realExecFile.call(childProcess, program, argsOrOptions as any, maybeOptions as any, maybeCallback as any)
  }
  if (intercepted.entry) record(intercepted.entry)
  if (typeof callback === 'function') {
    queueMicrotask(() => (callback as (error: Error | null, stdout: string, stderr: string) => void)(null, intercepted.stdout, ''))
  }
  return fakeChild() as unknown as ReturnType<typeof realExecFile>
} as typeof childProcess.execFile

Object.defineProperty(patchedExecFile, promisify.custom, {
  value: (program: string, args?: readonly string[], options?: object) => {
    const intercepted = classify(program, args ? [...args] : [], options as { env?: NodeJS.ProcessEnv })
    if (!intercepted) return realExecFilePromisified(program, args, options as any)
    if (intercepted.entry) record(intercepted.entry)
    return Promise.resolve({ stdout: intercepted.stdout, stderr: '' })
  },
})

childProcess.execFile = patchedExecFile
syncBuiltinESMExports()
