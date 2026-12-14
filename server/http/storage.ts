import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, relative } from 'node:path'
import { z } from 'zod'
import { storageCleanupKinds } from '../../shared/storage-management.ts'
import { HttpError } from '../errors.ts'
import { createBackup, prepareRestore } from '../storage/backup.ts'
import { projectStorage } from '../storage/maintenance.ts'
import type { ApiDeps } from './api.ts'
import { json, send } from './respond.ts'

const storageAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('clean'), dataDirectory: z.string().min(1).max(4096),
    kinds: z.array(z.enum(storageCleanupKinds)).min(1).max(storageCleanupKinds.length) }),
  z.object({ action: z.literal('compact'), dataDirectory: z.string().min(1).max(4096) }),
])

export async function storageApi(deps: ApiDeps, req: IncomingMessage, res: ServerResponse, parts: string[]) {
  const store = deps.store()
  const id = parts[2]
  if (parts.length === 3 && id === 'projects' && req.method === 'GET') {
    return send(res, { dataDirectory: store.dataDirectory, projects: projectStorage(store.db) })
  }
  if (req.method === 'POST' && parts.length === 3 && (id === 'backup' || id === 'restore-copy')) {
    const path = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes('\0'), '请选择本机目录')
    const input = z.object({ dataDirectory: path, destination: path, source: path.optional() }).parse(await json(req, 32_000))
    if (relative(store.dataDirectory, input.dataDirectory)) throw new HttpError(409, '数据目录已切换，请刷新后重试')
    if (id === 'backup') return send(res, await createBackup(store, input.destination, deps.preferences()), 201)
    if (!input.source) throw new HttpError(400, '请选择备份目录')
    return send(res, await prepareRestore(input.source, input.destination), 201)
  }
  if (parts.length === 2) {
    if (req.method === 'GET') return send(res, store.storageUsage())
    if (req.method === 'POST') {
      const input = storageAction.parse(await json(req, 32_000))
      if (!isAbsolute(input.dataDirectory) || relative(store.dataDirectory, input.dataDirectory)) {
        throw new HttpError(409, '数据目录已切换，请刷新后重试')
      }
      if (input.action === 'clean') return send(res, store.cleanStorage(input.kinds))
      if (deps.workflow().hasWork() || store.hasActiveRuns()) throw new HttpError(409, '请等任务结束后再回收磁盘空间')
      return send(res, store.compactStorage())
    }
  }
  throw new HttpError(404, '找不到请求的接口')
}
