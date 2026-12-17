import { guaranteesReadOnly, readOnlyBlockerCode } from '../../shared/read-only.ts'
import type { readOnlyOptions as options } from '../../shared/read-only.ts'
import { tr } from './index.ts'

export { preferredReadOnlyEngine } from '../../shared/read-only.ts'

export function readOnlyBlocker(...args: Parameters<typeof readOnlyBlockerCode>) {
  const reason = readOnlyBlockerCode(...args)
  return reason && tr(`tasks.${reason}`)
}

export function readOnlyWarning(engine?: Parameters<typeof guaranteesReadOnly>[0] | null) {
  if (engine && !guaranteesReadOnly(engine)) return tr('tasks.sandboxWarning', { name: engine.name })
}

export const readOnlyOptions: typeof options = (engines, project, task) => engines.map(engine => ({
  engine, reason: readOnlyBlocker(engine, project, task), warning: readOnlyWarning(engine),
}))
