import { resolve } from 'node:path'
import type { JsonObject } from '../../rpc.ts'
import { array, object, string } from '../../rpc.ts'

// This runs only on pre-execution permission requests. Do not scan patch bodies,
// agent replies or tool results, which may legitimately discuss credential handling.
export function requestsPrivateStorage(method: string, params: JsonObject, cwd: string, dataDirectory?: string) {
  const normalize = (value: string) => value.replace(/\\+/g, '/').toLowerCase()
  const database = dataDirectory && normalize(resolve(dataDirectory, 'workbench.sqlite'))
  const protectedTarget = (value: string) => {
    const path = normalize(value)
    return !!(database && path.includes(database)) ||
      /(?:^|[\s/"'=])\.(?:octoday|front-day)\/workbench\.sqlite(?:\b|$)/.test(path) ||
      /(?:^|[\s/"'=])(?:firefox\/profiles|mozilla\/firefox|user data|chromium|google-chrome|microsoft-edge)\/[^\n]*(?:cookies(?:\.sqlite)?|login data|logins\.json|key4\.db|local state)\b/.test(path)
  }
  const pathAccess = (path: string) => !!path && (protectedTarget(path) || protectedTarget(resolve(cwd, path)))
  if (method === 'item/permissions/requestApproval') {
    const fs = object(object(params.permissions).fileSystem)
    return [...array(fs.read), ...array(fs.write)].some(value => pathAccess(string(value)))
  }
  if (method === 'item/fileChange/requestApproval') return pathAccess(string(params.grantRoot))
  if (method !== 'session/request_permission' && method !== 'item/commandExecution/requestApproval') return false
  const tool = object(params.toolCall)
  const input = object(tool.rawInput)
  if ([input.path, input.filePath, input.file_path, ...array(tool.locations).map(item => object(item).path)]
    .some(value => pathAccess(string(value)))) return true
  const command = params.command ?? input.command ?? input.cmd ?? tool.title
  const text = Array.isArray(command) ? command.map(string).join(' ') : string(command)
  return protectedTarget(text) || /\b(?:from|join|update|into)\s+["'[]?account_secrets\b/i.test(text) ||
    (!!dataDirectory && normalize(cwd) === normalize(dataDirectory) && /\bworkbench\.sqlite\b/i.test(text))
}
