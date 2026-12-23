import { z } from 'zod'
import type { HistoryRequest } from '../../shared/project-history.ts'
import { HttpError } from '../errors.ts'

export function historyRoute(parts: string[]): HistoryRequest['tool'] | undefined {
  if (parts[0] !== 'api' || parts[1] !== 'runs' || !parts[2]) return
  if (parts[3] === 'instructions') {
    if (parts.length === 4) return 'list_instructions'
    if (parts.length === 5 && parts[4]) return 'read_instruction'
  }
  if (parts[3] === 'project-runs') {
    if (parts.length === 4) return 'list_project_runs'
    if (parts.length === 5 && parts[4]) return 'read_project_run'
    if (parts.length === 6 && parts[4] && parts[5] === 'events') return 'read_project_run_events'
  }
}

export function historyParams(parts: string[], params: URLSearchParams) {
  const stage = z.string().regex(/^\d+$/).transform(Number).parse(params.get('stage'))
  const request: Record<string, unknown> = Object.create(null)
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1 || ['id', 'tool'].includes(key)) throw new HttpError(400, 'Invalid history query')
    if (key === 'stage') continue
    if (['limit', 'after', 'through', 'offset', 'stageIndex', 'attempt'].includes(key)) {
      request[key] = z.string().regex(/^\d+$/).transform(Number).parse(value)
    } else if (key === 'archived') request[key] = ['true', '1'].includes(z.enum(['true', 'false', '1', '0']).parse(value))
    else request[key] = ['status', 'kinds'].includes(key) ? value.split(',') : value
  }
  return { stage, request: { ...request, tool: historyRoute(parts), ...(parts[4] && { id: parts[4] }) } }
}
