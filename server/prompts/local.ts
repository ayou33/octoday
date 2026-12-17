import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Engine } from '../../shared/contracts.ts'
import { findExecutable } from '../executors/local/discovery.ts'
import { EngineSession } from '../executors/local/session.ts'
import { HttpError } from '../errors.ts'

export async function generateLocalText(engine: Engine, excludedEnv: string[], input: string, instructions: string, signal?: AbortSignal) {
  const executable = await findExecutable(engine, false, signal)
  signal?.throwIfAborted()
  if (!executable) throw HttpError.coded(409, 'cli_missing', { engine: engine.name })
  const directory = await mkdtemp(join(tmpdir(), 'octoday-optimize-'))
  const timeout = AbortSignal.timeout(60_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  let session: EngineSession | undefined
  const close = () => { if (session) void session.close() }
  deadline.addEventListener('abort', close, { once: true })
  try {
    deadline.throwIfAborted()
    session = new EngineSession({ ...engine, mode: 'ask', approvalMode: 'auto-deny' }, executable, directory, excludedEnv, {
      emit: () => {},
      request: close,
      resolved: () => {},
    })
    await session.start(deadline)
    return await session.prompt(`${instructions}\n\n待处理的 JSON 输入：\n${input}`)
  } catch (error) {
    signal?.throwIfAborted()
    if (timeout.aborted) throw HttpError.coded(502, 'optimizer_timeout')
    throw error
  } finally {
    deadline.removeEventListener('abort', close)
    try { await session?.close() }
    finally { await rm(directory, { recursive: true, force: true }) }
  }
}
