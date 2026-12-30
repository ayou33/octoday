import { workspaceTopics } from '../shared/workspace-changes.ts'
import type { WorkspaceTopic } from '../shared/workspace-changes.ts'

let connected = false
const watchers = new Set<(changes: readonly WorkspaceTopic[]) => void>()

export function workspaceChanged(changes: readonly WorkspaceTopic[]) {
  for (const watcher of watchers) watcher(changes)
}

export function workspaceConnection(online: boolean) {
  if (connected === online) return
  connected = online
  // Cover the gap between the snapshot and subscription, including reconnection.
  workspaceChanged(workspaceTopics)
}

export function pollVisible(update: (signal: AbortSignal) => Promise<void>, initialDelay = 0, interval = 5000,
  topics: readonly WorkspaceTopic[] = ['runs', 'catalog'], connectedInterval = 60_000) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: number | undefined
  let pending = false
  let dirty = false

  function schedule(delay: number) {
    window.clearTimeout(timer)
    if (!signal.aborted && !document.hidden) timer = window.setTimeout(() => void refresh(), delay)
  }

  async function refresh() {
    if (signal.aborted || document.hidden) return
    if (pending) { dirty = true; return }
    pending = true
    dirty = false
    try {
      await update(signal)
    } finally {
      pending = false
      schedule(dirty ? 50 : connected ? connectedInterval : interval)
    }
  }

  function changed(changes: readonly WorkspaceTopic[]) {
    if (!topics.some(topic => changes.includes(topic))) return
    if (pending) dirty = true
    else schedule(50)
  }

  function onVisibilityChange() {
    window.clearTimeout(timer)
    if (!document.hidden) void refresh()
  }

  watchers.add(changed)
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (initialDelay) schedule(initialDelay)
  else void refresh()

  return () => {
    controller.abort()
    watchers.delete(changed)
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
