import { EventEmitter } from 'node:events'
import { appendFileSync } from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'

const require = createRequire(import.meta.url)
const childProcess = require('node:child_process') as typeof import('node:child_process')
const realSpawn = childProcess.spawn

childProcess.spawn = ((program: string, args?: readonly string[], options?: Parameters<typeof realSpawn>[2]) => {
  const opener = process.platform === 'win32'
    ? /rundll32\.exe$/i.test(program) && args?.[0]?.toLowerCase() === 'url.dll,fileprotocolhandler'
    : /(?:^|\/)(?:xdg-open|open)$/.test(program)
  if (opener && process.env.OCTODAY_TEST_OPEN_FILE) {
    appendFileSync(process.env.OCTODAY_TEST_OPEN_FILE, String(args?.at(-1) ?? '') + '\n')
    const child = Object.assign(new EventEmitter(), { unref: () => {}, kill: () => true })
    queueMicrotask(() => child.emit('spawn'))
    return child
  }
  return options === undefined ? realSpawn(program, args ?? []) : realSpawn(program, args ?? [], options)
}) as typeof childProcess.spawn
syncBuiltinESMExports()
