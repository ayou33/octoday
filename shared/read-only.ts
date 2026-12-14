import type { Dispatch, Executor, Project } from './contracts.ts'
import { engineCapabilities } from './engines.ts'
import { supportsApiPurpose } from './prompt-optimizer.ts'
import type { ModelApiProfile } from './prompt-optimizer.ts'
import { usesProjectFiles } from './task-context.ts'

type ReadOnlyExecutor = Executor | ModelApiProfile

export function guaranteesReadOnly(engine: ReadOnlyExecutor) {
  return 'kind' in engine || 'hasApiKey' in engine || engineCapabilities(engine.provider).readOnlySandbox
}

export function preferredReadOnlyEngine(engines: readonly ReadOnlyExecutor[], selected?: ReadOnlyExecutor) {
  // Selecting a remote API requires an explicit choice.
  if (selected && guaranteesReadOnly(selected)) return selected
  return engines.find(engine => !('kind' in engine) && !('hasApiKey' in engine) && guaranteesReadOnly(engine))
}

export function readOnlyOptions<T extends ReadOnlyExecutor>(engines: readonly T[], project: Project, task: Pick<Dispatch, 'apiFiles'> = {}) {
  return engines.map(engine => ({ engine, reason: readOnlyBlocker(engine, project, task), warning: readOnlyWarning(engine) }))
}

export function readOnlyBlocker(engine: Executor | ModelApiProfile, project: Project, task: Pick<Dispatch, 'apiFiles'> = {}) {
  if ('hasApiKey' in engine || 'kind' in engine) {
    if (!supportsApiPurpose(engine, 'execution')) return '仅用于提示词优化'
    if ('hasApiKey' in engine && !engine.hasApiKey) return '未配置 API Key'
    if (!usesProjectFiles(project, task)) return '未允许厂商 API 访问项目工作区'
    return
  }
}

export function readOnlyWarning(engine?: Executor | ModelApiProfile | null) {
  if (engine && !guaranteesReadOnly(engine)) {
    return '无法确认「' + engine.name + '」的只读沙箱。工作台会请求只读模式并拒绝额外授权，但执行器仍可能修改文件。此任务不占用目录锁。'
  }
}
