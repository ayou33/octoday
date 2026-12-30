import type { Project, Run, StageSnapshot } from '../../shared/contracts.ts'
import type { InstructionSnapshot } from '../../shared/instructions.ts'
import { remapText } from '../../shared/collaboration-sources.ts'
import type { Store } from '../storage/index.ts'

/** Persisted external-source metadata carried by a run (the existing `collaboration` slot). */
export type TaskSource = NonNullable<Run['collaboration']>

export type TaskSourceSnapshotInput = {
  store: Store
  source: TaskSource
  text: string | undefined
  images: readonly { offset: number }[]
  project: Project
  stages: readonly StageSnapshot[]
  apiFiles?: boolean
}

export type TaskSourceDerivation = 'continuation' | 'branch'

/**
 * Public capability for tasks tied to an external source. The execution core only calls
 * these operations; source-specific validation and provenance rules stay with the module
 * that owns the source. Protected sources never auto-expand unconfirmed instructions.
 */
export interface TaskSourcePolicy {
  /** Validated instruction snapshot for the goal, or undefined to pause expansion (fail closed). */
  snapshot(input: TaskSourceSnapshotInput): Promise<InstructionSnapshot | undefined>
  /** Update provenance after the owner edits the goal text. */
  rewrite(source: TaskSource, before: string, after: string): TaskSource
  /** Provenance for a derived task (continuation or branch) keeping source identity. */
  derive(source: TaskSource, use: TaskSourceDerivation): TaskSource
  /** Provenance for a task created directly from an external source identity. */
  initial(identity: { id: string; revision: number }): TaskSource
  /** Snapshot for follow-up messages; protected sources keep plain text. */
  followup(text: string): InstructionSnapshot
}

export function plainInstructionSnapshot(text: string): InstructionSnapshot {
  return { original: text, remainingText: text, injected: text, instructions: [], section: '' }
}

/** Conservative fallback when no source module policy is installed: keep identity, never expand. */
export const failClosedTaskSourcePolicy: TaskSourcePolicy = {
  async snapshot() { return undefined },
  rewrite(source, before, after) {
    return { ...source, goalSources: remapText(before, after, source.goalSources), explicitInstructions: [] }
  },
  derive(source) {
    return { ...source, goalSources: [], explicitInstructions: [] }
  },
  initial(identity) {
    return { requestId: identity.id, version: identity.revision, goalSources: [], explicitInstructions: [] }
  },
  followup(text) {
    return plainInstructionSnapshot(text)
  },
}
