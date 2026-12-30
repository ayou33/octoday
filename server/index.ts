import { dispatchLink } from './collaboration/task-links.ts'
import { CollaborationOwner } from './collaboration/owner.ts'
import { CollaborationError } from './collaboration/service.ts'
import { migrationLock, recoverTransfer, transfer } from './collaboration/migration.ts'
import { LocalAccess } from './http/access.ts'
import { createServer } from 'node:http'
import type { ServerResponse } from 'node:http'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { Preferences } from '../shared/preferences.ts'
import { loadPreferences, preferencesSchema, savePreferences, workbenchPaths } from './preferences.ts'
import { projectDirectory, withinDirectory } from './resources/index.ts'
import { closeAllBrowserLogins, prepareBrowserLogin } from './resources/browser-login.ts'
import { Store } from './storage/index.ts'
import { createDesktopNotifier } from './desktop-notifications.ts'
import { TaskNotificationDelivery } from './task-notification-delivery.ts'
import { terminalExitConfirmation, watchTerminalExit } from './terminal-exit.ts'
import { Workflow } from './run/workflow.ts'
import { SkillCatalog } from './skills.ts'
import { ExperienceLearning } from './experience-learning.ts'
import { serveWorkspaceMcp } from './workspace/mcp.ts'
import { AutomaticWorkspaceMcp } from './workspace/mcp-setup.ts'
import { workspaceAuthorized } from './workspace/sharing.ts'
import { recordWorkspaceCall } from './workspace/calls.ts'
import { httpErrors } from '../shared/http-errors.ts'
import { errorDetails } from '../shared/error-details.ts'
import { HttpError, errorMessage, validationDetails } from './errors.ts'
import { api } from './http/api.ts'
import type { ApiDeps } from './http/api.ts'
import { allowsFetchMetadata } from './http/fetch-metadata.ts'
import { json, send, staticPage } from './http/respond.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = resolve(root, 'dist')
const dev = process.argv.includes('--dev')
const managedDev = dev && !!process.send
const server = createServer()
const access = new LocalAccess()
const vite = dev ? await (await import('vite')).createServer({ root, server: {
  middlewareMode: true, hmr: { server }, watch: {
    // The dev launcher reloads shared code together with the backend.
    ignored: ['**/.octoday/**', '**/.front-day/**', '**/workbench.sqlite*', ...(managedDev ? ['**/shared/**'] : [])],
  },
  fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.octoday/**', '**/.front-day/**', '**/workbench.sqlite*',
    '**/.octoday.preferences.json*', '**/.front-day.preferences.json*'] },
}, appType: 'spa' }) : null

const { defaultDataDirectory, preferencesFile } = workbenchPaths(root)
let preferences = loadPreferences(preferencesFile, defaultDataDirectory)
let store = new Store(resolve(preferences.dataDirectory, 'workbench.sqlite'))
const transferFile = preferencesFile + '.transfer'
recoverTransfer(store,transferFile)
const skillCatalog = new SkillCatalog()
let collaboration = new CollaborationOwner(store)
let workflow = new Workflow(store, () => preferences, workbenchOrigin, skillCatalog, dispatchLink)
const automaticMcp = new AutomaticWorkspaceMcp(preferencesFile, () => store)
let workspaceScan: NodeJS.Timeout | undefined
let switchingDirectory = false
let pendingWrites = 0
let closing = false
const experienceLearning = new ExperienceLearning(() => store, () => switchingDirectory || closing || workflow.hasWork())
const eventStreams = new Set<ServerResponse>()
const port = Number(process.env.OCTODAY_PORT ?? process.env.FRONT_DAY_PORT ?? '4317')
let desktopNoticeQueue = Promise.resolve()
const desktopNotification = createDesktopNotifier()
const taskNotifications = new TaskNotificationDelivery(notice => {
  const source = store
  const sendNotice = async () => {
    if (closing || source !== store || !store.listTaskNotices().some(item => item.id === notice.id)) return
    await desktopNotification(notice, workbenchOrigin())
  }
  const logFailure = (error: unknown) => console.error(`任务通知失败 · ${errorMessage(error)}`)
  if (process.platform === 'win32') desktopNoticeQueue = desktopNoticeQueue.then(sendNotice).catch(logFailure)
  else void sendNotice().catch(logFailure)
})
function watchCollaboration(owner: CollaborationOwner) {
  const delivered = new Set<string>()
  owner.onPending = (iterationId,requestId,version,phase='pending')=>{
    const key='notice:'+requestId+':'+phase+':'+version
    if(delivered.has(key) || closing || switchingDirectory || owner!==collaboration)return
    if(owner.noticeSent(key))return
    store.changes.notify('attention')
    if(process.env.OCTODAY_DISABLE_COLLAB_NOTICES==='1')return
    const iteration=store.getConfig('iterations',iterationId)
    if(!iteration)return
    const english=preferences.language==='en'
    delivered.add(key)
    const send=async()=>{
      if(closing || owner!==collaboration || !owner.noticeCurrent(requestId,phase,version))return
      await desktopNotification({id:Date.now(),at:new Date().toISOString(),kind:'action',runId:'',
        label:phase==='completed'?(english?'Verification passed':'协作请求已完成'):phase==='needs_followup'?(english?'Follow-up needed':'协作请求待跟进'):english?'Collaboration request':'协作请求待处理',title:iteration.name,
        collaboration:{iterationId,projectId:iteration.projectId,requestId}},workbenchOrigin())
      if(!closing&&owner===collaboration)owner.recordNotice(key)
    }
    desktopNoticeQueue=desktopNoticeQueue.then(send).catch(error=>console.error(errorMessage(error))).finally(()=>{delivered.delete(key)})
  }
}
watchCollaboration(collaboration)
let unsubscribeTaskNotices = watchTaskNotices()

function watchTaskNotices() {
  const source = store
  taskNotifications.reset(source.listTaskNotices())
  return source.subscribeTaskNotices(created => taskNotifications.publish(source.listTaskNotices(), created))
}

function workbenchOrigin() {
  const address = server.address()
  return `http://127.0.0.1:${address && typeof address !== 'string' ? address.port : port}`
}

async function refreshWorkspaceMcp(background = false) {
  try { await automaticMcp.refresh(background) }
  catch (error) { console.error(`自动配置 MCP 失败 · ${errorMessage(error)}`) }
}

const apiDeps: ApiDeps = {
  root, store: () => store, workflow: () => workflow, preferences: () => preferences,
  automaticMcp, taskNotifications, eventStreams, refreshWorkspaceMcp, workbenchOrigin, experienceLearning, skills: skillCatalog,
}

async function updatePreferences(next: Preferences) {
  if (closing || switchingDirectory) throw HttpError.coded(409, 'service_busy')
  if (next.defaultEngineId && !store.getExecutor(next.defaultEngineId)) throw HttpError.coded(400, 'executor_unavailable')
  if (!relative(preferences.dataDirectory, next.dataDirectory)) {
    const updated = { ...next, dataDirectory: preferences.dataDirectory }
    savePreferences(preferencesFile, updated)
    store.changes.notify('preferences')
    return preferences = updated
  }

  if (pendingWrites || workflow.hasWork()) throw HttpError.coded(409, 'directory_busy')
  switchingDirectory = true
  try {
    const directory = await projectDirectory(next.dataDirectory)
    await experienceLearning.pause()
    await workflow.waitForCleanup()
    closeAllBrowserLogins()
    if (closing) throw HttpError.coded(409, 'shutdown')
    if (withinDirectory(dist, directory)) throw HttpError.coded(400, 'build_directory')
    const updated = { ...next, dataDirectory: directory }
    if (!relative(preferences.dataDirectory, directory)) {
      savePreferences(preferencesFile, updated)
      store.changes.notify('preferences')
      return preferences = updated
    }
    const previous = store
    if (migrationLock(store)) throw HttpError.coded(409,'directory_busy')
    await collaboration.stop()
    const target = transfer(store,directory,transferFile,()=>savePreferences(preferencesFile,updated))
    await collaboration.dispose()
    collaboration = new CollaborationOwner(target)
    watchCollaboration(collaboration)
    preferences = updated
    store = target
    workflow = new Workflow(store, () => preferences, workbenchOrigin, skillCatalog, dispatchLink)
    for (const stream of eventStreams) stream.end()
    unsubscribeTaskNotices()
    unsubscribeTaskNotices = watchTaskNotices()
    previous.close()
    return preferences
  } finally { switchingDirectory = false }
}

server.on('request', (req, res) => {
  void (async () => {
    const address = server.address()
    const currentPort = address && typeof address !== 'string' ? address.port : port
    const host = req.headers.host?.toLowerCase()
    const allowedHosts = [`127.0.0.1:${currentPort}`, `localhost:${currentPort}`]
    if (!host || !allowedHosts.includes(host) || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      throw HttpError.coded(403, 'local_only')
    }
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw HttpError.coded(400, 'invalid_path')
    const url = new URL(req.url, `http://${host}`)
    if (!allowsFetchMetadata(req, url.pathname)) throw HttpError.coded(403, 'local_only')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!dev) res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'")
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (parts[0] === 'mcp' && parts.length === 2) {
      if (switchingDirectory || closing) throw HttpError.coded(409, 'service_busy')
      pendingWrites++
      try {
        const callType = url.searchParams.get('validation') === '1' ? 'validation' as const
          : url.searchParams.get('hook') ? 'hook' as const : 'tool' as const
        if (parts[1] === 'workspace') {
          let match: Awaited<ReturnType<typeof automaticMcp.resolve>>
          try {
            match = await automaticMcp.resolve(url.searchParams.get('workspace'), req.headers.authorization)
          } catch (error) {
            if (error instanceof HttpError && error.status === 401) recordWorkspaceCall(store, {
              durationMs: 0, tool: 'auth', source: 'automatic', callType, outcome: 'failed', reason: 'auth_failed', authFailure: true,
            })
            throw error
          }
          const body = req.method === 'POST' ? await json(req, 64_000) : undefined
          return await serveWorkspaceMcp(req, res, store, match.projectId, match.directory, body, workbenchOrigin(), true,
            { source: 'automatic', callType })
        }
        if (!workspaceAuthorized(store, parts[1], req.headers.authorization)) {
          recordWorkspaceCall(store, {
            durationMs: 0, tool: 'auth', source: 'manual', callType, outcome: 'failed', reason: 'auth_failed', authFailure: true,
          })
          throw HttpError.coded(401, 'mcp_key')
        }
        const body = req.method === 'POST' ? await json(req, 64_000) : undefined
        return await serveWorkspaceMcp(req, res, store, parts[1], url.searchParams.get('workspace') ?? undefined, body, workbenchOrigin(), false,
          { source: 'manual', callType })
      } finally { pendingWrites-- }
    }
    if (parts[0] === 'api') {
      if (!await access.authorize(req, res, parts, url, (id, stage, key) => workflow.acceptsContextKey(id, stage, key))) return
      if (parts.length === 2 && parts[1] === 'preferences') {
        if (req.method === 'GET') return send(res, preferences)
        if (req.method === 'PUT') return send(res, await updatePreferences(preferencesSchema.parse(await json(req))))
      }
      if (parts[1] === 'collaboration' && parts.length === 3) {
        if (switchingDirectory || closing) throw HttpError.coded(409,'service_busy')
        res.setHeader('Cache-Control','no-store')
        if(req.method==='GET'&&parts[2]==='snapshot')return send(res,collaboration.snapshot(url.searchParams.get('requestId')??''))
        if(req.method==='GET'&&parts[2]==='candidates')return send(res,collaboration.candidates(url.searchParams.get('requestId')??'',url.searchParams))
        if (req.method === 'GET' && parts[2] === 'storage') return send(res,collaboration.storage())
        if (req.method === 'GET' && parts[2] === 'source') return send(res,collaboration.source(url.searchParams.get('taskId')??''))
        if (req.method === 'GET' && parts[2] === 'pending') return send(res,collaboration.pending())
        if (req.method === 'GET' && parts[2] === 'status') return send(res,collaboration.status(url.searchParams.get('iterationId') || undefined, url.searchParams))
        if (req.method === 'GET' && parts[2] === 'image') {
          const image = store.db.prepare("SELECT mime,data FROM collab_attachments WHERE id=? AND state='committed'").get(url.searchParams.get('id') ?? '')
          if (!image) return send(res,{},404)
          res.writeHead(200,{'Content-Type': String(image.mime)})
          return res.end(image.data as Uint8Array)
        }
        if (req.method === 'POST') {
          pendingWrites++
          try { return send(res,await collaboration.action(parts[2],await json(req,parts[2]==='progress'?16*1024*1024:undefined),preferences)) }
          catch (error) {
            if (error instanceof CollaborationError) return send(res,{error:error.message,code:error.code},error.status)
            throw error
          } finally { pendingWrites-- }
        }
      }
      if (req.method === 'GET' || req.method === 'HEAD') return api(apiDeps, req, res, url, parts)
      if (switchingDirectory || closing) throw HttpError.coded(409, 'service_busy')
      pendingWrites++
      try { return await api(apiDeps, req, res, url, parts) }
      finally { pendingWrites-- }
    }
    if (vite) {
      if (url.pathname === '/todos' || url.pathname === '/todos/') req.url = `/todos.html${url.search}`
      return vite.middlewares(req, res, () => { if (!res.writableEnded) send(res, { error: httpErrors.page_unavailable, code: 'page_unavailable' }, 404) })
    }
    return staticPage(req, res, url, dist)
  })().catch(error => {
    if (res.headersSent) { res.destroy(); return }
    if (error instanceof HttpError) send(res, { error: error.message, code: error.errorCode, params: error.params, issues: error.issues?.map(message => ({ message, ...errorDetails(message) })) }, error.status)
    else if (error instanceof z.ZodError) send(res, { error: error.issues.map(issue => issue.message).join(' · '), issues: error.issues.map(validationDetails) }, 400)
    else {
      console.error(errorMessage(error))
      send(res, { error: httpErrors.internal_error, code: 'internal_error' }, 500)
    }
  })
})

server.once('error', error => { console.error(`启动失败 · ${errorMessage(error)}`); process.exitCode = 1; void vite?.close(); store.close() })
server.listen(port, '127.0.0.1', () => {
  workflow.recover()
  void prepareBrowserLogin().catch(error => console.error(`清理浏览器登录临时目录失败 · ${errorMessage(error)}`))
  experienceLearning.start()
  try { automaticMcp.start(workbenchOrigin()) }
  catch (error) { console.error(`MCP 本机连接配置不可用 · ${errorMessage(error)}`) }
  void refreshWorkspaceMcp()
  workspaceScan = setInterval(() => { if (!switchingDirectory && !closing) void refreshWorkspaceMcp(true) }, 5000)
  workspaceScan.unref()
  const address = server.address()
  access.rotate()
  if (address && typeof address !== 'string') console.log(`OctoDay · http://127.0.0.1:${address.port}`)
  if (managedDev && process.connected) process.send?.('ready', () => {})
  void collaboration.restoreAutoStart()
})

let reloadTimer: NodeJS.Timeout | undefined
const exitConfirmation = terminalExitConfirmation(() => workflow.hasWork(), () => {
  if (managedDev && process.connected) process.send?.('stopping', () => {})
  void shutdown()
})

function reloadWhenIdle() {
  if (closing) return
  if (switchingDirectory || pendingWrites || exitConfirmation.pending || workflow.hasWork()) {
    if (!reloadTimer) console.log('后端有代码更新，等待当前任务和请求结束后重启')
    reloadTimer = setTimeout(reloadWhenIdle, 500)
    return
  }
  console.log('后端代码已更新，正在重启开发服务')
  void shutdown()
}

async function shutdown() {
  if (closing) return
  closing = true
  exitConfirmation.clear()
  clearTimeout(reloadTimer)
  clearInterval(workspaceScan)
  automaticMcp.stop()
  server.close()
  await collaboration.dispose()
  await experienceLearning.close()
  await workflow.close()
  unsubscribeTaskNotices()
  taskNotifications.reset()
  closeAllBrowserLogins()
  server.closeAllConnections()
  await vite?.close()
  store.close()
}

process.on('SIGINT', () => { void shutdown() })
process.on('SIGTERM', () => { void shutdown() })
if (!managedDev) watchTerminalExit(key => { if (!closing) exitConfirmation.handle(key) })
if (managedDev) {
  process.on('message', message => {
    if (closing) return
    if (message === 'reload') reloadWhenIdle()
    if (message === 'interrupt' || message === 'confirm-exit' || message === 'cancel-exit') exitConfirmation.handle(message)
  })
  process.on('disconnect', () => { void shutdown() })
  process.channel?.unref()
  if (!process.connected) void shutdown()
}
