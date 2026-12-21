import { isAbsolute, resolve } from 'node:path'
import type { EngineHealth } from '../../../shared/contracts.ts'
import { engineManagement, type Provider } from '../../../shared/engines.ts'
import type { DirectoryTrust } from '../../../shared/engine-mcp.ts'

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
      isAbsolute(this.directory) && resolve(this.directory) === cwd
  }
}

export function trustArguments(provider: Provider, cwd: string, approved?: string) {
  if (!approved || approved !== cwd || engineManagement(provider).confirmTrust !== 'manual') return []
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
