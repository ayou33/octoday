import type { Dispatch, Executor, Project } from './contracts.ts'
import { engineCapabilities } from './engines.ts'
import { supportsApiPurpose } from './prompt-optimizer.ts'
import type { ModelApiProfile } from './prompt-optimizer.ts'
import { usesProjectFiles } from './task-context.ts'

export function readOnlyBlocker(engine: Executor | ModelApiProfile, project: Project, task: Pick<Dispatch, 'apiFiles'> = {}) {
  if ('hasApiKey' in engine || 'kind' in engine) {
    if (!supportsApiPurpose(engine, 'execution')) return '仅用于提示词优化'
    if ('hasApiKey' in engine && !engine.hasApiKey) return '未配置 API Key'
    if (!usesProjectFiles(project, task)) return '未允许厂商 API 访问项目工作区'
    return
  }
  if (!engineCapabilities(engine.provider).readOnlySandbox) return '无法确认只读沙箱，不能保证阻止文件写入'
}
