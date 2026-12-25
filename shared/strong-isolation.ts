import type { Executor } from './contracts.ts'
import type { ModelApiProfile } from './prompt-optimizer.ts'

export type StrongIsolationExecutor = Executor | ModelApiProfile

// Strong isolation requires OS-level separation from other processes under the
// same account. OS isolation (phase 4) is deferred, and no shipped executor or
// test command path verifies that separation yet. Keep this decision explicit
// instead of inferring it from read-only sandbox flags.
export function providesStrongIsolation(_engine?: StrongIsolationExecutor | null): boolean {
  return false
}

export function taskSupportsStrongIsolation(stages: readonly { engine?: StrongIsolationExecutor | null }[]): boolean {
  return stages.length > 0 && stages.every(stage => providesStrongIsolation(stage.engine))
}
