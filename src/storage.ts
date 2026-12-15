export type StorageKey = {
  current: string
  legacy?: string
}

export function storageKey(current: string, legacy?: string): StorageKey {
  return { current, legacy }
}

export function createStorageKey(name: string, legacy?: string): StorageKey {
  return storageKey(`octoday-${name}`, legacy)
}

export const storageKeys = {
  theme: createStorageKey('theme', 'front-day-theme'),
  planWheelBehavior: createStorageKey('plan-wheel-behavior', 'front-day-plan-wheel-behavior'),
  planWheelInverted: createStorageKey('plan-wheel-inverted', 'front-day-plan-wheel-inverted'),
  historyToolbar: (directory: string) => createStorageKey(`history-toolbar:${directory}`, `front-day-history-toolbar:${directory}`),
  taskNoticesRead: (directory: string) => createStorageKey(`task-notices-read:${directory}`, `front-day-task-notices-read:${directory}`),
}

export function readStored(key: StorageKey): string | null {
  try {
    return localStorage.getItem(key.current) ?? (key.legacy ? localStorage.getItem(key.legacy) : null)
  } catch { return null }
}

export function writeStored(key: StorageKey, value: string): boolean {
  try {
    localStorage.setItem(key.current, value)
    return true
  } catch { return false }
}

export function removeStored(key: StorageKey): boolean {
  try {
    localStorage.removeItem(key.current)
    return true
  } catch { return false }
}
