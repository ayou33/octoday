import { managementFetch } from './management-session.ts'
import { responseError } from './i18n/server-errors.ts'
import { tr } from './i18n/index.ts'
import type { ConfigKind, Entity, Run, RunRecord } from '../shared/contracts.ts'
import type { PlanDates, PlanScheduleChange, TaskPlanSnapshot } from '../shared/plans.ts'

export class RequestError extends Error {
  data: Record<string, unknown>
  status: number
  constructor(message: string, data: Record<string, unknown>, status: number) {
    super(message)
    this.data = data
    this.status = status
  }
}

export class ConfigChanged extends Error {
  current: Record<string, unknown>
  constructor(current: Record<string, unknown>) {
    super(tr('common.contentChangedElsewhere'))
    this.current = current
  }
}

export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal, timeout?: number): Promise<T> {
  const response = await managementFetch(`/api${path}`, {
    method, signal, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }, timeout)
  const result = await response.json()
  if (response.status === 409 && result.currentConfig) throw new ConfigChanged(result.currentConfig)
  if (!response.ok) {
    throw new RequestError(responseError(result) || tr('common.requestFailed', { status: response.status }), result, response.status)
  }
  return result as T
}

export function read<T>(path: string, signal?: AbortSignal) {
  return request<T>(path, 'GET', undefined, signal, 30_000)
}

export function saveConfig<K extends ConfigKind>(kind: K, value: Entity<K>, expectedConfig?: Entity<K>) {
  return request<Entity<K>>(`/config/${kind}${value.id ? `/${encodeURIComponent(value.id)}` : ''}`, value.id ? 'PUT' : 'POST', { ...value, expectedConfig })
}

export function runAction(id: string, action: string, body: unknown = {}) {
  return request<RunRecord>(`/runs/${encodeURIComponent(id)}/${action}`, 'POST', body)
}

export function updateTaskSchedule(id: string, changes: PlanScheduleChange, expectedSchedule?: TaskPlanSnapshot) {
  return request<Run>(`/plans/tasks/${encodeURIComponent(id)}`, 'PATCH', { ...changes, expectedSchedule })
}

export function createTaskSchedule(id: string, projectId: string, dates: PlanDates) {
  return request<Run>(`/plans/tasks/${encodeURIComponent(id)}`, 'POST', { projectId, ...dates })
}

export function removeTaskSchedule(id: string, expectedSchedule: TaskPlanSnapshot) {
  return request<Run>(`/plans/tasks/${encodeURIComponent(id)}`, 'DELETE', expectedSchedule)
}
