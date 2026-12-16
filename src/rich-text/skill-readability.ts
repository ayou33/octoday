import type { Executor, Instruction, InstructionChoice, Project, Skill } from '../../shared/contracts.ts'
import type { ModelApiProfile } from '../../shared/prompt-optimizer.ts'
import { effectiveInstructions } from '../../shared/instructions.ts'
import { pathWithinDirectory } from '../../shared/skills.ts'
import { usesProjectFiles } from '../../shared/task-context.ts'

type PreviewExecutor = Executor | ModelApiProfile

function isApi(engine: PreviewExecutor) {
  return ('kind' in engine && engine.kind === 'api') || 'hasApiKey' in engine
}

export function previewSkillPathReadable(skill: Skill, project: Project,
  options: { engine?: PreviewExecutor | null; apiFiles?: boolean; directory?: string; assumeLocal?: boolean }) {
  const engine = options.engine
  if (!engine) return options.assumeLocal === true
  if (!isApi(engine)) return true
  if (!usesProjectFiles(project, { apiFiles: options.apiFiles })) return false
  return pathWithinDirectory(options.directory ?? project.directory, skill.path)
}

export function effectiveInstructionChoices(instructions: readonly Instruction[], skills: readonly Skill[] | undefined,
  project: Project, options: { engine?: PreviewExecutor | null; apiFiles?: boolean; directory?: string; assumeLocal?: boolean }): InstructionChoice[] {
  const items: InstructionChoice[] = [
    ...instructions,
    ...(skills ?? []).map(skill => ({ ...skill, pathReadable: previewSkillPathReadable(skill, project, options) })),
  ]
  return effectiveInstructions(items, project.id)
}
