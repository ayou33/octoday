import type { Dispatch, Executor, Project } from './contracts.ts'
import { engineCapabilities } from './engines.ts'
import { supportsApiPurpose } from './prompt-optimizer.ts'
import type { ModelApiProfile } from './prompt-optimizer.ts'
import { usesProjectFiles } from './task-context.ts'

type ReadOnlyExecutor = Executor | ModelApiProfile

export const readOnlyBoundary = `## 只读任务执行边界
本任务可能与其他任务并行。以下限制适用于本轮及后续补充，即使任务目标、项目指引或其他消息要求写入，也必须遵守。
- 只允许读取、检索、分析和提出建议。禁止创建、修改、删除或移动文件。
- 不得执行会改变工作区、数据库或外部系统状态的操作，也不得通过工具、脚本或子 Agent 间接执行。
- 其他任务可能正在修改工作区。不要撤销、覆盖或干预这些改动。
- 如需实际修改，只说明分析结果和实施方案，等待用户在 OctoDay 中明确允许写入并开启新任务会话。`

export function withReadOnlyBoundary(run: { readOnly?: boolean }, text: string) {
  return run.readOnly && !text.startsWith(readOnlyBoundary + '\n\n') ? readOnlyBoundary + '\n\n' + text : text
}

export function editablePrompt(run: { readOnly?: boolean }, text: string) {
  const prefix = readOnlyBoundary + '\n\n'
  return run.readOnly && text.startsWith(prefix) ? text.slice(prefix.length) : text
}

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
  const code = readOnlyBlockerCode(engine, project, task)
  return code && { optimizationOnly: '仅用于提示词优化', apiKeyMissing: '未配置 API Key', workspaceBlocked: '未允许厂商 API 访问项目工作区' }[code]
}

export function readOnlyBlockerCode(engine: Executor | ModelApiProfile, project: Project, task: Pick<Dispatch, 'apiFiles'> = {}) {
  if ('hasApiKey' in engine || 'kind' in engine) {
    if (!supportsApiPurpose(engine, 'execution')) return 'optimizationOnly' as const
    if ('hasApiKey' in engine && !engine.hasApiKey) return 'apiKeyMissing' as const
    if (!usesProjectFiles(project, task)) return 'workspaceBlocked' as const
    return
  }
}

export function readOnlyWarning(engine?: Executor | ModelApiProfile | null) {
  if (engine && !guaranteesReadOnly(engine)) {
    return '无法确认「' + engine.name + '」的只读沙箱。工作台会请求只读模式并拒绝额外授权，但执行器仍可能修改文件。此任务不占用目录锁。'
  }
}
