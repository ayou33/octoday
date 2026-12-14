import { createHash } from 'node:crypto'
import type { Resource } from '../../shared/contracts.ts'
import { resourceIndex } from '../../shared/resource-index.ts'
import { paginateUrlDocument } from './url-document.ts'

function parse(content: string, online: boolean) {
  return { entries: resourceIndex(content), pagination: online ? paginateUrlDocument(content) : undefined }
}

const indexes = new WeakMap<object, Map<string, ReturnType<typeof parse>>>()

// Cache only parsed material. The caller must resolve and authorize the source before each lookup.
export function indexedResource(owner: object | undefined, resource: Resource, content: string) {
  if (!owner) return parse(content, resource.kind === 'url')
  const cache = indexes.get(owner) ?? new Map<string, ReturnType<typeof parse>>()
  indexes.set(owner, cache)
  const key = createHash('sha256').update(JSON.stringify([resource.projectId, resource.iterationId,
    resource.id, resource.kind, resource.accountId, resource.apiShare])).update(content).digest('hex')
  const result = cache.get(key) ?? parse(content, resource.kind === 'url')
  cache.delete(key)
  cache.set(key, result)
  if (cache.size > 24) cache.delete(cache.keys().next().value!)
  return result
}
