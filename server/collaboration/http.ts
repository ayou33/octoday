import type { ServerResponse } from 'node:http'
import type { Preferences } from '../../shared/preferences.ts'
import { send } from '../http/respond.ts'
import type { CollaborationOwner } from './owner.ts'

export const collaborationHttpNamespace = 'collaboration'

export type CollaborationHttpRequest = {
  method: string
  action: string
  url: URL
  res: ServerResponse
  owner: CollaborationOwner
  preferences: Preferences
  readJson: (limit?: number) => Promise<unknown>
}

export type CollaborationHttp = {
  readonly id: string
  readonly released: boolean
  handle: (request: CollaborationHttpRequest) => Promise<boolean>
  release: () => void
}

let active: CollaborationHttp | undefined

export class CollaborationHttpRegisteredError extends Error {
  readonly namespace: string
  constructor(namespace: string) {
    super(`协作 HTTP 命名空间重复注册 · ${namespace}`)
    this.namespace = namespace
  }
}

export class CollaborationHttpReleasedError extends Error {
  readonly namespace: string
  constructor(namespace: string) {
    super(`协作 HTTP 命名空间已释放 · ${namespace}`)
    this.namespace = namespace
  }
}

async function dispatch(request: CollaborationHttpRequest): Promise<boolean> {
  const { method, action, url, res, owner, preferences, readJson } = request
  if (method === 'GET') {
    if (action === 'snapshot') { send(res, owner.snapshot(url.searchParams.get('requestId') ?? '')); return true }
    if (action === 'candidates') { send(res, owner.candidates(url.searchParams.get('requestId') ?? '', url.searchParams)); return true }
    if (action === 'storage') { send(res, owner.storage()); return true }
    if (action === 'source') { send(res, owner.source(url.searchParams.get('taskId') ?? '')); return true }
    if (action === 'pending') { send(res, owner.pending()); return true }
    if (action === 'status') { send(res, owner.status(url.searchParams.get('iterationId') || undefined, url.searchParams)); return true }
    if (action === 'image') {
      // Only committed attachments are readable from the workbench; temporary and reserved
      // uploads stay private to the collaboration listener.
      const image = owner.image(url.searchParams.get('id') ?? '')
      if (!image) { send(res, {}, 404); return true }
      res.writeHead(200, { 'Content-Type': image.mime })
      res.end(image.data)
      return true
    }
    // Unknown GET paths keep falling through to the standard API router.
    return false
  }
  if (method === 'POST') {
    const body = await readJson(action === 'progress' ? 16 * 1024 * 1024 : undefined)
    send(res, await owner.action(action, body, preferences))
    return true
  }
  return false
}

/**
 * Minimal namespace for the collaboration management HTTP endpoints. Only one namespace may be
 * active per process; releasing it allows a later registration (for example after shutdown).
 */
export function registerCollaborationHttp(id = collaborationHttpNamespace): CollaborationHttp {
  if (active && !active.released) throw new CollaborationHttpRegisteredError(active.id)
  let released = false
  const namespace: CollaborationHttp = {
    id,
    get released() { return released },
    async handle(request) {
      if (released) throw new CollaborationHttpReleasedError(id)
      return dispatch(request)
    },
    release() {
      if (released) return
      released = true
      if (active === namespace) active = undefined
    },
  }
  active = namespace
  return namespace
}

export function activeCollaborationHttp(): CollaborationHttp | undefined {
  return active && !active.released ? active : undefined
}
