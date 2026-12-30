import { accessTargets, type AccessTarget } from '../../../shared/access-targets.ts'
import { homedir } from 'node:os'
import { classifyPath } from '../../security.ts'
import type { Sensitivity } from '../../security.ts'
import { resolve } from 'node:path'
import type { JsonObject } from '../../rpc.ts'
import { array, object, string } from '../../rpc.ts'

// Only inspect structured locations and command operands. Do not scan patch bodies,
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

// Discard structured tool payloads when either the operation or its approval is sensitive.
export function sensitiveToolEvent(hidden: Set<string>, name: string, event: JsonObject, cwd: string, data: string) {
  const update = object(event.update)
  const tool = Object.keys(update).length ? update : event.item ? object(event.item) : event
  const id = string(tool.toolCallId ?? tool.id ?? event.itemId)
  if (id && hidden.has(id)) return true
  if (!['tool_call', 'tool_call_update', 'commandExecution'].includes(string(tool.sessionUpdate ?? tool.type ?? name))) return false
  const scope = tool.command ? permissionScope('item/commandExecution/requestApproval', tool, cwd, data)
    : permissionScope('session/request_permission', { toolCall: tool }, cwd, data)
  if (scope === 'ordinary') return false
  if (id) hidden.add(id)
  return true
}

const printIntent = /\b(?:echo|printf|printenv|Out-String|Set-Content|Write-Output|Write-Host|process\.stdout\.write)\b|\bconsole\.(?:log|info|warn|error|debug)\b|\bprint\s*\(|(?:^|\s)node\s+-p\b/i
const bareEnvDump = /(?:^|[;&|]\s*)(?:printenv|env|set)\s*(?:$|[|;&>])/i
const searchCommand = /^\s*(?:grep|rg|findstr|Select-String|git\s+grep)\b/i
const secretName = '(?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|TOKEN|PASSWORD|PASSWD|SECRET|PRIVATE_KEY|ACCESS_KEY(?:_ID)?|CREDENTIALS?)'
const contextName = '(?:OCTODAY_CONTEXT_TOKEN|FRONT_DAY_CONTEXT_TOKEN)'
// Environment references only; bare names remain ordinary so source searches are not blocked.
const contextEnvRef = new RegExp(`(?:\\$\\{?\\s*${contextName}\\b|%\\s*${contextName}\\s*%|\\$env:${contextName}\\b|process\\.env\\.${contextName}\\b|process\\.env\\[\\s*['"]${contextName}['"]\\s*\\]|(?:os\\.environ(?:\\.get)?|os\\.getenv|ENV|getenv)\\s*[\\[(]\\s*['"]${contextName}['"])`, 'i')
const secretEnvRef = new RegExp(`(?:\\$\\{?\\s*${secretName}\\b|%\\s*${secretName}\\s*%|\\$env:${secretName}\\b|\\bprocess\\.env\\.${secretName}\\b|process\\.env\\[\\s*['"]${secretName}['"]\\s*\\]|(?:os\\.environ(?:\\.get)?|os\\.getenv|ENV|getenv)\\s*[\\[(]\\s*['"]${secretName}['"])`, 'i')
// Engine credential stores confirmed on this machine; keep protection local to the approval check.
const protectedCredentialStore = (path: string) => /(?:^|\/)\.(?:claude\/\.credentials\.json|cursor\/cli-config\.json)$/i.test(path.replace(/\\+/g, '/'))

export function permissionScope(method: string, params: JsonObject, cwd: string, data?: string): Sensitivity {
  if (requestsPrivateStorage(method, params, cwd, data)) return 'secret'
  if (!['item/permissions/requestApproval', 'item/fileChange/requestApproval', 'item/commandExecution/requestApproval',
    'session/request_permission'].includes(method)) return 'ordinary'
  const fs = object(object(params.permissions).fileSystem)
  const tool = object(params.toolCall)
  const input = object(tool.rawInput)
  const command = params.command ?? input.command ?? input.cmd ?? tool.title
  const text = Array.isArray(command) ? command.map(string).join(' ') : string(command)
  const paths = [params.grantRoot, ...array(fs.read), ...array(fs.write), input.path, input.filePath, input.file_path,
    ...array(tool.locations).map(value => object(value).path)].map(string).filter(Boolean)
  const base = resolve(cwd, string(params.cwd) || '.')
  // Inspect path operands only. Do not classify ordinary code that merely discusses passwords.
  for (const part of text.match(/"[^"]+"|'[^']+'|[^\s;&|]+/g) ?? []) {
    const value = part.replace(/^['"]|['"]$/g, '').replace(/^--?[\w-]+=/, '')
    if (value && !value.includes('://') && /[\\/.~]/.test(value)) paths.push(value)
  }
  const search = searchCommand.test(text)
  let level: Sensitivity = /(?:^|\s)(?:printenv|Get-ChildItem\s+env:|dir\s+env:|get-item\s+env:|env\s*$)|(?:^|\s)~(?:\s|$)/i.test(text)
    || bareEnvDump.test(text) ? 'restricted' : 'ordinary'
  if (/\b(?:OCTODAY_PAIR_CODE|OCTODAY_MANAGER_TOKEN|OCTODAY_ADMIN_KEY)\b/i.test(text)) return 'secret'
  // Context tokens are allowed in Authorization headers, but printing or otherwise exposing them leaks them into output/history.
  if (!search && new RegExp(`\\b${contextName}\\b`, 'i').test(text)) {
    const header = /\bAuthorization\b/i.test(text) && /\bBearer\b/i.test(text)
    const prints = printIntent.test(text)
    const cmdSet = /(?:^|[;&|]\s*)set\s+\S/i.test(text)
    if (!(header && !prints) && (prints || contextEnvRef.test(text) || bareEnvDump.test(text) || cmdSet)) return 'restricted'
  }
  // Provider/account secrets passed to the engine process must not be printed to tool output or history.
  if (!search && printIntent.test(text) && secretEnvRef.test(text)) return 'restricted'
  for (const path of paths) {
    const homePath = path.replace(/^(?:~|%USERPROFILE%|\$HOME|\$env:USERPROFILE)(?=[\\/]|$)/i, () => homedir())
    const resolved = resolve(base, homePath)
    if (protectedCredentialStore(resolved)) return 'secret'
    const risk = classifyPath(resolved, data)
    if (risk === 'secret') return risk
    if (risk === 'restricted') level = risk
  }
  return level
}

const targetPatterns = accessTargets.filter(name => !['environment', 'browserCookies', 'browserPasswords',
  'certificate', 'home', 'root'].includes(name)).map(name => ({
  name, pattern: new RegExp('(?:^|[\\s/\\x22\\x27=:$%({])' + name.replaceAll('.', '\\.') + '(?=$|[\\s/\\x22\\x27;|%)}])', 'i'),
}))

export function sensitiveTargets(params: JsonObject): AccessTarget[] {
  const fs = object(object(params.permissions).fileSystem)
  const tool = object(params.toolCall)
  const input = object(tool.rawInput)
  const command = params.command ?? input.command ?? input.cmd ?? tool.title
  const values = [params.grantRoot, ...array(fs.read), ...array(fs.write), input.path, input.filePath, input.file_path,
    ...array(tool.locations).map(value => object(value).path), ...(Array.isArray(command) ? command : [command])]
  const targets = new Set<AccessTarget>()
  for (const value of values.slice(0, 64)) {
    const text = string(value).slice(0, 8192).replaceAll('\\', '/')
    if (!text) continue
    for (const { name, pattern } of targetPatterns) if (pattern.test(text)) targets.add(name)
    if (/(?:^|[\s/"'])(?:\.env\.[^/\s"']+)/i.test(text) && !/\.env\.(?:local|production|development|test)\b/i.test(text)) targets.add('.env')
    if (/\bprintenv\b|\benv:|(?:^|\s)env\s*$/i.test(text)) targets.add('environment')
    if (/\bCookies(?:\.sqlite)?\b/i.test(text)) targets.add('browserCookies')
    if (/\b(?:Login Data|logins\.json|key4\.db|Local State)\b/i.test(text)) targets.add('browserPasswords')
    if (/\.(pem|key|p12|pfx)\b/i.test(text) && !text.includes('workbench.sqlite.key')) targets.add('certificate')
    if (text === homedir().replaceAll('\\', '/') || /(?:^|\s)(?:~|\$HOME|%USERPROFILE%)(?:\s|$)/i.test(text)) targets.add('home')
    if (/(?:^|\s)(?:[a-z]:)?\/(?:\s|$)/i.test(text)) targets.add('root')
  }
  return [...targets]
}
