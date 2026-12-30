import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { EngineHealth } from '../../../shared/contracts.ts'
import { engineManagement, type Provider } from '../../../shared/engines.ts'
import type { DirectoryTrust } from '../../../shared/engine-mcp.ts'

// Compare the directory a CLI reports with the resolved working directory.
// Windows paths differ in case and separators; links may resolve to the same directory.
function canonical(path: string) {
  const resolved = resolve(path)
  let actual = resolved
  try { actual = realpathSync.native(resolved) } catch { /* keep the resolved path */ }
  return process.platform === 'win32' ? actual.toLowerCase() : actual
}

export class DirectoryTrustRequired extends Error {
  readonly provider: Provider
  readonly directory: string
  constructor(provider: Provider, directory: string, message: string) {
    super(message)
    this.provider = provider
    this.directory = directory
  }

  matches(provider: Provider, cwd: string) {
    return this.provider === provider && provider === 'cursor' && engineManagement(provider).confirmTrust === 'manual' &&
      isAbsolute(this.directory) && isAbsolute(cwd) && canonical(this.directory) === canonical(cwd)
  }
}

export function trustArguments(provider: Provider, cwd: string, approved?: string) {
  if (!approved || !isAbsolute(approved) || !isAbsolute(cwd) || canonical(approved) !== canonical(cwd)
    || engineManagement(provider).confirmTrust !== 'manual') return []
  return provider === 'cursor' ? ['--trust'] : []
}

export function directoryObservation(health: EngineHealth): DirectoryTrust {
  const checkedAt = Date.now()
  if (health.provider === 'cursor' && health.cursorTrust) {
    const state = health.cursorTrust
    if (state !== 'unknown') return { state, checkedAt, evidence: state === 'trusted' ? 'session' : 'request' }
  }
  return { state: 'unknown', checkedAt, error: !health.installed ? 'missing' : health.auth === 'required' ? 'login' : 'probe' }
}
