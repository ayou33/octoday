import { workspaceMcpInstruction } from '../../shared/workspaces.ts'
import type { Store } from '../storage/index.ts'
import { HttpError } from '../errors.ts'

const key = 'workspace-mcp-guidance'

export function workspaceGuidance(store: Store) {
  const custom = String(store.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? '')
  return { custom, instructions: [workspaceMcpInstruction, custom].filter(Boolean).join('\n\n') }
}

export function saveWorkspaceGuidance(store: Store, expected: string, custom: string) {
  return store.transaction(() => {
    if (workspaceGuidance(store).custom !== expected) throw HttpError.coded(409, 'mcp_guidance_changed')
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, custom)
    return workspaceGuidance(store)
  })
}
