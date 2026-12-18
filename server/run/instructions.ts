import { isApiExecutor } from '../../shared/contracts.ts'
import type { Project, StageSnapshot } from '../../shared/contracts.ts'
import { snapshotInstructions } from '../../shared/instructions.ts'
import type { InstructionSnapshot } from '../../shared/instructions.ts'
import type { Skill } from '../../shared/skills.ts'
import { pathWithinDirectory } from '../../shared/skills.ts'
import { usesProjectFiles } from '../../shared/task-context.ts'
import type { Store } from '../storage/index.ts'

export function skillPathReadable(project: Project, stage: Pick<StageSnapshot, 'engine'>, skill: Pick<Skill, 'path'>, apiFiles?: boolean) {
  const engine = stage.engine
  if (!engine) return false
  if (!isApiExecutor(engine)) return true
  if (!usesProjectFiles(project, { apiFiles })) return false
  return pathWithinDirectory(project.directory, skill.path)
}

export function skillReadableForStages(project: Project, stages: readonly StageSnapshot[], skill: Pick<Skill, 'path'>, apiFiles?: boolean) {
  const executing = stages.filter(stage => !!stage.engine)
  if (!executing.length) return false
  return executing.every(stage => skillPathReadable(project, stage, skill, apiFiles))
}

export function instructionSnapshot(store: Store, project: Project, text: string | undefined,
  skills: readonly Skill[] = [], stages: readonly StageSnapshot[] = [], apiFiles?: boolean,
  images: readonly { offset: number }[] = []): InstructionSnapshot {
  const candidates = [
    ...store.listConfig('instructions'),
    ...skills.map(skill => ({ ...skill, pathReadable: skillReadableForStages(project, stages, skill, apiFiles) })),
  ]
  return snapshotInstructions(text ?? '', candidates, project.id, images.map(image => image.offset))
}

export function taskInstructionSnapshot(store: Store, project: Project, text: string | undefined,
  skills: readonly Skill[] = [], stages: readonly StageSnapshot[] = [], apiFiles?: boolean,
  images: readonly { offset: number }[] = []) {
  const snapshot = instructionSnapshot(store, project, text, skills, stages, apiFiles, images)
  return snapshot.instructions.length || snapshot.escapeOffsets?.length ? snapshot : undefined
}

export function instructionPromptText(text: string, snapshot?: InstructionSnapshot) {
  return snapshot?.injected ?? text
}
