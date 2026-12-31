import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { CommandProcess } from '../server/processes.ts'

test('Once the child process has exited, do not wait for the process manager to close', async t => {
  const childProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
  const worker = Object.assign(new EventEmitter(), { connected: true, send: () => true })
  const fork = t.mock.method(childProcess, 'fork', () => worker as unknown as ReturnType<typeof childProcess.fork>)
  const output: string[] = []
  let command: CommandProcess
  syncBuiltinESMExports()
  try {
    command = new CommandProcess({ program: process.execPath, args: [], cwd: process.cwd() }, (_, text) => output.push(text))
  } finally {
    fork.mock.restore()
    syncBuiltinESMExports()
  }

  worker.emit('message', { type: 'output', stream: 'stdout', text: 'final output' })
  worker.emit('message', { type: 'exit', code: 0, signal: null })
  const beforeWorkerClose = await Promise.race([command.done, setImmediate(null)])
  assert.equal(beforeWorkerClose?.code, 0)
  assert.equal(beforeWorkerClose?.error, undefined)
  assert.deepEqual(output, ['final output'])
  worker.emit('close', 1, null)
  assert.deepEqual(await command.done, beforeWorkerClose)
})
