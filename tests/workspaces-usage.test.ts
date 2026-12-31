import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Iteration, Project, Resource } from '../shared/contracts.ts'
import type {
  WorkspaceCallRecord, WorkspaceCallsPage, WorkspaceDiagnostic, WorkspaceSharing, WorkspaceUsageSummary,
} from '../shared/workspaces.ts'
import { localManifest } from '../server/workspace/mcp-setup.ts'
import { recordWorkspaceCall, clearWorkspaceCalls, saveWorkspaceUsageSettings, workspaceCalls, workspaceUsage, workspaceUsageSettings } from '../server/workspace/calls.ts'
import { workspaceDiagnostics } from '../server/workspace/diagnostics.ts'
import { Store } from '../server/storage/index.ts'
import { harness, serve } from './support.ts'

// Chinese fixture text stays where it exercises Chinese search and non-leak checks,
// CJK task-focus context selection, localized fact labels, and prompt output.
test('Workspace call records distinguish sources and outcomes and support filtering, stats, disabling, clearing, and local diagnostics', { timeout: 45_000 }, async t => {
  const h = await harness()
  const home = join(h.dir, 'user')
  await mkdir(join(home, '.cursor'), { recursive: true })
  await mkdir(join(home, '.claude'), { recursive: true })
  const app = await serve(h.dir, { USERPROFILE: home, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude') })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const main = await realpath(h.project)
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Shared usage project', directory: main })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: 'Usage iteration' })
  const resource = (fields: Partial<Resource>) => app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, iterationId: iteration.id, kind: 'text', category: '接口', prompt: '', fetch: false, accountId: '', ...fields,
  })
  const common = await resource({ name: '接口规范', value: '接口正文内容不可入库' })
  const file = await resource({ name: '本地文件', kind: 'file', value: 'contracts.md' })
  const restricted = await resource({ name: '内部资料', value: '受限正文不可入库', apiShare: 'excluded' })
  const route = `/workspaces/${project.id}`
  await app.api(route, 'PUT', { directory: main, iterationId: iteration.id })
  const provision = await app.api<{ config: { mcpServers: Record<string, { url: string; headers: Record<string, string> }> } }>(`${route}/connection`, 'POST', { directory: main })
  const [settings] = Object.values(provision.config.mcpServers)
  const client = new Client({ name: 'usage-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(settings.url), { requestInit: { headers: settings.headers } }))
  t.after(() => client.close())
  async function call(name: string, args: Record<string, unknown>) {
    return client.callTool({ name, arguments: args })
  }
  assert.equal((await call('get_workspace_context', {})).isError === true, false)
  assert.equal((await call('read_workspace_element', { id: common.id })).isError === true, false)
  assert.equal((await call('read_workspace_element', { id: file.id })).isError === true, false)
  assert.equal((await call('read_workspace_element', { id: restricted.id })).isError === true, false)
  const emptySearch = await call('list_workspace_elements', { query: '敏感搜索词XYZ' })
  assert.equal(emptySearch.isError === true, false)
  assert.equal((await call('list_workspace_tasks', { query: '敏感搜索词XYZ' })).isError === true, false)
  const missingSecret = 'missing-element-secret-input'
  assert.equal((await call('read_workspace_element', { id: missingSecret })).isError === true, true)
  const badWorkspaceSecret = join(h.dir, 'unknown-workspace-secret')
  const badWorkspace = await client.callTool({ name: 'get_workspace_context', arguments: { workspace: badWorkspaceSecret } })
  assert.equal(badWorkspace.isError === true, true)

  // Automatic local connection and hook injection are recorded once with their own source/type.
  const automatic = await app.api<NonNullable<WorkspaceSharing['automatic']>>(`${route}/automatic`, 'PUT', { enabled: true, install: true })
  assert.ok(automatic.enabled)
  const manifest = JSON.parse(await readFile(localManifest(join(h.dir, '.front-day.preferences.json')), 'utf8')) as { origin: string; secret: string }
  const localAuth = createHmac('sha256', manifest.secret).update(main).digest('base64url')
  const autoUrl = new URL('/mcp/workspace', manifest.origin)
  autoUrl.searchParams.set('workspace', main)
  const autoClient = new Client({ name: 'auto-test', version: '1.0.0' })
  await autoClient.connect(new StreamableHTTPClientTransport(autoUrl, { requestInit: { headers: { Authorization: `Bearer ${localAuth}` } } }))
  t.after(() => autoClient.close())
  assert.equal((await autoClient.callTool({ name: 'get_workspace_context', arguments: {} })).isError === true, false)
  const hookUrl = new URL(autoUrl); hookUrl.searchParams.set('hook', 'cursor')
  const hookClient = new Client({ name: 'hook-test', version: '1.0.0' })
  await hookClient.connect(new StreamableHTTPClientTransport(hookUrl, { requestInit: { headers: { Authorization: `Bearer ${localAuth}` } } }))
  t.after(() => hookClient.close())
  assert.equal((await hookClient.callTool({ name: 'get_workspace_context', arguments: {} })).isError === true, false)

  const badAuth = await fetch(new URL(`/mcp/${project.id}`, app.baseUrl), { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: 'Bearer ' + 'a'.repeat(43),
  }, body: '{}' })
  assert.equal(badAuth.status, 401)

  const all = await app.api<WorkspaceCallsPage>('/workspace-calls?limit=100')
  const serialized = JSON.stringify(all)
  assert.doesNotMatch(serialized, /敏感搜索词XYZ|接口正文内容不可入库|受限正文不可入库|Bearer|Authorization|aaaaa|missing-element-secret-input|unknown-workspace-secret/)
  const manualRecords = all.items.filter(item => item.source === 'manual')
  assert.ok(manualRecords.some(item => item.tool === 'read_workspace_element' && item.objectId === common.id && item.returnKind === 'content' && item.objectName === '接口规范'))
  assert.ok(manualRecords.some(item => item.tool === 'read_workspace_element' && item.objectId === file.id && item.returnKind === 'reference'))
  assert.ok(manualRecords.some(item => item.tool === 'read_workspace_element' && item.objectId === restricted.id && item.returnKind === 'restricted'))
  const failed = manualRecords.find(item => item.tool === 'read_workspace_element' && item.outcome === 'failed')
  assert.ok(failed)
  assert.equal(failed.reason, 'workspace_resource')
  assert.equal(failed.objectId, undefined)
  assert.equal(failed.objectKind, 'resource')
  assert.equal(failed.objectDeleted, undefined)
  assert.ok(manualRecords.some(item => item.tool === 'list_workspace_elements' && item.returnKind === 'empty' && item.count === 0))
  assert.ok(all.items.some(item => item.source === 'automatic' && item.callType === 'tool' && item.tool === 'get_workspace_context'))
  assert.ok(all.items.some(item => item.source === 'automatic' && item.callType === 'hook' && item.tool === 'get_workspace_context'))
  assert.ok(all.items.some(item => item.authFailure === true && item.projectId === undefined && item.reason === 'auth_failed'))

  const byTool = await app.api<WorkspaceCallsPage>('/workspace-calls?tool=read_workspace_element')
  assert.ok(byTool.items.length >= 4 && byTool.items.every(item => item.tool === 'read_workspace_element'))
  assert.ok(byTool.items.every(item => item.source === 'manual'))
  const hooks = await app.api<WorkspaceCallsPage>('/workspace-calls?callType=hook')
  assert.equal(hooks.items.length, 1)
  assert.ok(hooks.items.every(item => item.callType === 'hook'))
  const autoOnly = await app.api<WorkspaceCallsPage>('/workspace-calls?source=automatic')
  assert.ok(autoOnly.items.every(item => item.source === 'automatic'))
  const first = await app.api<WorkspaceCallsPage>('/workspace-calls?limit=2')
  assert.equal(first.items.length, 2)
  assert.ok(first.nextCursor)
  const second = await app.api<WorkspaceCallsPage>(`/workspace-calls?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
  assert.ok(second.items.every(item => !first.items.some(prev => prev.id === item.id)))

  const usage = await app.api<WorkspaceUsageSummary>('/workspace-usage?range=today')
  assert.equal(usage.settings.enabled, true)
  assert.equal(usage.settings.retentionDays, 30)
  assert.equal(usage.hooks, 1)
  assert.equal(usage.authFailures, 1)
  assert.equal(usage.validation, 0)
  assert.equal(usage.totals.calls, all.items.filter(item => item.callType === 'tool' && !item.authFailure).length)
  assert.equal(usage.totals.activeProjects, 1)
  assert.ok(usage.totals.successRate !== undefined && usage.totals.successRate > 0 && usage.totals.successRate < 1)
  assert.ok(usage.returns.content >= 1 && usage.returns.reference >= 1 && usage.returns.restricted >= 1 && usage.returns.empty >= 2)
  assert.ok(usage.tools.some(item => item.tool === 'read_workspace_element'))
  const usageProject = usage.projects.find(item => item.projectId === project.id)!
  assert.equal(usageProject.calls, manualRecords.filter(item => item.callType === 'tool' && !item.authFailure).length + autoOnly.items.filter(item => item.callType === 'tool').length)
  assert.equal(usageProject.workspaces.reduce((sum, workspace) => sum + workspace.calls, 0), usageProject.calls - 1)
  assert.equal(usageProject.workspaces.find(workspace => workspace.directory === main)?.calls, usageProject.calls - 1)

  const sharing = await app.api<WorkspaceSharing>(route)
  const diagnostic = sharing.diagnostics?.find(item => item.directory === main)
  assert.ok(diagnostic)
  assert.equal(diagnostic.scope, 'fixed')
  assert.equal(diagnostic.iterationId, iteration.id)
  assert.equal(diagnostic.external, 'unverified')
  assert.equal(diagnostic.local, 'ready')
  assert.equal(diagnostic.actual.state, 'called')
  assert.ok(diagnostic.checks.some(check => check.id === 'tools' && check.state === 'passed'))
  assert.ok(diagnostic.checks.some(check => check.id === 'context' && check.state === 'passed'))
  assert.ok(diagnostic.checks.some(check => check.id === 'manual' && check.state === 'passed' && check.code === 'manual_connection_verified'))
  assert.ok(diagnostic.checks.some(check => check.id === 'tools' && check.state === 'passed' && check.code === 'tools_available'))
  assert.ok(diagnostic.checks.some(check => check.id === 'service' && check.state === 'passed' && check.code === 'service_responded'))
  const checked = await app.api<{ diagnostics: WorkspaceDiagnostic[] }>(`${route}/check`, 'POST', {})
  assert.equal(checked.diagnostics.find(item => item.directory === main)?.local, 'ready')

  const beforeDisable = (await app.api<WorkspaceCallsPage>('/workspace-calls?limit=100')).items.length
  const disabled = await app.api<WorkspaceUsageSummary>('/workspace-usage', 'PUT', { enabled: false, retentionDays: 7 })
  assert.equal(disabled.settings.enabled, false)
  assert.equal((await call('get_workspace_context', {})).isError === true, false)
  const afterDisable = await app.api<WorkspaceCallsPage>('/workspace-calls?limit=100')
  assert.equal(afterDisable.items.length, beforeDisable, 'disabled recording must not add records')
  await app.api('/workspace-usage', 'PUT', { enabled: true, retentionDays: 30 })
  const deniedClear = await app.managerFetch(`${app.baseUrl}/api/workspace-usage/clear`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: false }) })
  assert.equal(deniedClear.status, 400)
  const cleared = await app.api<{ cleared: number }>('/workspace-usage/clear', 'POST', { confirm: true })
  assert.ok(cleared.cleared > 0)
  assert.equal((await app.api<WorkspaceCallsPage>('/workspace-calls')).items.length, 0)
  const failedAfterClear = await fetch(new URL(`/mcp/${project.id}`, app.baseUrl), { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: 'Bearer ' + 'b'.repeat(43),
  }, body: '{}' })
  assert.equal(failedAfterClear.status, 401)
  assert.ok((await app.api<WorkspaceCallsPage>('/workspace-calls')).items.every(item => item.authFailure === true))
})

test('Workspace usage stats stay consistent across projects, worktrees, deleted projects, and filters', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const first = store.saveConfig('projects', { name: 'Project one', directory: process.cwd(), description: '', testCommand: null })
  const second = store.saveConfig('projects', { name: 'Project two', directory: process.cwd(), description: '', testCommand: null })
  const now = new Date()
  const at = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()
  const add = (fields: Parameters<typeof recordWorkspaceCall>[1]) => recordWorkspaceCall(store, fields)
  add({ at: at(5), durationMs: 10, projectId: first.id, directory: '/work/a', tool: 'get_workspace_context', source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'index', count: 3 })
  add({ at: at(4), durationMs: 20, projectId: first.id, directory: '/work/a', tool: 'read_workspace_element', source: 'automatic', callType: 'tool', outcome: 'ok', returnKind: 'content' })
  add({ at: at(3), durationMs: 30, projectId: first.id, directory: '/work/b', tool: 'read_workspace_element', source: 'manual', callType: 'tool', outcome: 'failed', reason: 'workspace_resource' })
  add({ at: at(2), durationMs: 40, projectId: second.id, directory: '/work/c', tool: 'list_workspace_tasks', source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'empty', count: 0 })
  add({ at: at(1), durationMs: 50, projectId: 'deleted-project', directory: '/work/deleted', tool: 'list_workspace_elements', source: 'automatic', callType: 'tool', outcome: 'timeout', returnKind: 'unknown' })
  add({ at: at(1), durationMs: 2, projectId: first.id, directory: '/work/a', tool: 'read_workspace_element', source: 'automatic', callType: 'tool', outcome: 'cancelled' })
  add({ at: at(1), durationMs: 2, projectId: first.id, directory: '/work/a', tool: 'read_workspace_element', source: 'manual', callType: 'tool', outcome: 'unknown' })
  add({ at: at(1), durationMs: 3, projectId: first.id, directory: '/work/a', tool: 'get_workspace_context', source: 'automatic', callType: 'hook', outcome: 'ok', returnKind: 'index' })
  add({ at: at(1), durationMs: 3, projectId: first.id, directory: '/work/a', tool: 'get_workspace_context', source: 'manual', callType: 'validation', outcome: 'ok', returnKind: 'index' })
  add({ at: at(1), durationMs: 1, tool: 'auth', source: 'manual', callType: 'tool', outcome: 'failed', reason: 'auth_failed', authFailure: true })
  add({ at: at(10 * 24 * 60), durationMs: 5, projectId: first.id, directory: '/work/a', tool: 'list_workspace_tasks', source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'index' })

  const all = await workspaceUsage(store, '30d')
  assert.equal(all.totals.calls, 8)
  assert.equal(all.totals.ok, 4)
  assert.equal(all.totals.failed, 1)
  assert.equal(all.totals.timeouts, 1)
  assert.equal(all.totals.cancelled, 1)
  assert.equal(all.totals.unknown, 1)
  assert.equal(all.totals.successRate, 4 / 6)
  assert.equal(all.hooks, 1)
  assert.equal(all.validation, 1)
  assert.equal(all.authFailures, 1)
  const p1 = all.projects.find(item => item.projectId === first.id)!
  assert.equal(p1.calls, 6)
  assert.equal(p1.failures, 1)
  assert.equal(p1.workspaces.reduce((sum, item) => sum + item.calls, 0), p1.calls)
  assert.deepEqual(p1.workspaces.map(item => [item.directory, item.calls]), [['/work/a', 5], ['/work/b', 1]])
  assert.equal(all.projects.find(item => item.projectId === second.id)?.calls, 1)
  const deleted = all.projects.find(item => item.projectId === 'deleted-project')!
  assert.equal(deleted.deleted, true)
  assert.equal(deleted.calls, 1)
  assert.equal(deleted.workspaces[0].calls, 1)
  assert.equal(all.projects.reduce((sum, project) => sum + project.calls, 0), all.totals.calls)

  const onlyFirst = await workspaceUsage(store, '30d', first.id)
  assert.equal(onlyFirst.totals.calls, 6)
  assert.deepEqual(onlyFirst.projects.map(item => item.projectId), [first.id])
  assert.equal(onlyFirst.projects[0].calls, 6)
  assert.equal(onlyFirst.projects[0].workspaces.reduce((sum, item) => sum + item.calls, 0), 6)
  const seven = await workspaceUsage(store, '7d')
  assert.equal(seven.totals.calls, 7)
  assert.equal(seven.projects.find(item => item.projectId === first.id)?.calls, 5)
})

test('Workspace call retention and disable settings take effect immediately, and clearing is independent', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  assert.deepEqual(workspaceUsageSettings(store), { enabled: true, retentionDays: 30 })
  const now = new Date()
  const old = new Date(now.getTime() - 40 * 86_400_000).toISOString()
  saveWorkspaceUsageSettings(store, { enabled: true, retentionDays: 60 })
  recordWorkspaceCall(store, { at: old, durationMs: 5, projectId: 'gone', directory: '/gone', tool: 'get_workspace_context',
    source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'index', count: 1 })
  recordWorkspaceCall(store, { durationMs: 10, projectId: 'gone', directory: '/gone', tool: 'read_workspace_element',
    source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'content', objectId: 'deleted-resource', objectKind: 'resource' })
  saveWorkspaceUsageSettings(store, { enabled: true, retentionDays: 30 })
  const page = workspaceCalls(store)
  assert.equal(page.retentionCleared, 1)
  assert.equal(page.items.length, 1)
  assert.equal(page.items[0].projectDeleted, true)
  assert.equal(page.items[0].objectDeleted, true)
  saveWorkspaceUsageSettings(store, { enabled: false, retentionDays: 7 })
  assert.equal(recordWorkspaceCall(store, { durationMs: 1, tool: 'x', source: 'manual', callType: 'tool', outcome: 'ok' }), false)
  assert.equal(workspaceCalls(store).items.length, 1, 'pausing recording keeps existing history')
  assert.equal(clearWorkspaceCalls(store), 1)
  assert.equal(workspaceCalls(store).items.length, 0)
})

test('Sharing scope covers primary directories, worktrees, follow and fixed iterations, archive restore, revocation, and directory migration', { timeout: 45_000 }, async t => {
  const h = await harness()
  const worktreePath = join(h.dir, 'feature worktree')
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const exec = promisify(execFile)
  const git = (...args: string[]) => exec('git', args, { cwd: h.project, windowsHide: true })
  await git('init', '-b', 'main')
  await git('-c', 'user.name=OctoDay Test', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'scope')
  await git('worktree', 'add', '-b', 'feature', worktreePath)
  const primary = await realpath(h.project)
  const worktree = await realpath(worktreePath)
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '范围项目', directory: primary })
  const iterA = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '迭代甲' })
  const iterB = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '迭代乙' })
  const resource = (fields: Partial<Resource>) => app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, kind: 'text', category: '接口', prompt: '', fetch: false, accountId: '', ...fields,
  })
  const shared = await resource({ name: '项目公共', value: '项目公共正文' })
  const inA = await resource({ name: '甲资料', iterationId: iterA.id, value: '甲正文' })
  const inB = await resource({ name: '乙资料', iterationId: iterB.id, value: '乙正文' })
  const ruleOld = await resource({ name: '退款规则', iterationId: iterB.id, value: '退款 7 天', factStatus: 'confirmed', factKey: 'refund.days' })
  const ruleNew = await resource({ name: '退款规则新版', iterationId: iterB.id, value: '退款 14 天', factStatus: 'confirmed', factKey: 'refund.days', replacesId: ruleOld.id })
  const route = `/workspaces/${project.id}`
  await app.api(route, 'PUT', { directory: primary, iterationId: iterA.id })
  await app.api(route, 'PUT', { directory: worktree, iterationId: iterB.id })
  const provision = await app.api<{ config: { mcpServers: Record<string, { url: string; headers: Record<string, string> }> } }>(`${route}/connection`, 'POST', { directory: primary })
  const [settings] = Object.values(provision.config.mcpServers)
  const client = new Client({ name: 'scope-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(settings.url), { requestInit: { headers: settings.headers } }))
  t.after(() => client.close())
  const context = async (workspace?: string) => {
    const result = await client.callTool({ name: 'get_workspace_context', arguments: workspace ? { workspace } : {} })
    return { isError: result.isError === true, content: result.structuredContent as Record<string, any> | undefined }
  }
  const fixedA = await context()
  assert.equal(fixedA.isError, false)
  assert.equal(fixedA.content?.iteration?.id, iterA.id)
  assert.ok(fixedA.content?.elements.some((item: { id: string }) => item.id === inA.id))
  assert.ok(!fixedA.content?.elements.some((item: { id: string }) => item.id === inB.id))
  const fixedB = await context(worktree)
  assert.equal(fixedB.isError, false)
  assert.equal(fixedB.content?.iteration?.id, iterB.id)
  const elementIds = fixedB.content?.elements.map((item: { id: string }) => item.id) ?? []
  assert.ok(elementIds.includes(inB.id) && elementIds.includes(shared.id))
  assert.ok(!elementIds.includes(inA.id))
  const readRule = await client.callTool({ name: 'read_workspace_element', arguments: { workspace: worktree, id: ruleNew.id } })
  assert.equal((readRule.structuredContent as { content?: string })?.content, '退款 14 天')
  const readOld = await client.callTool({ name: 'read_workspace_element', arguments: { workspace: worktree, id: ruleOld.id } })
  assert.equal((readOld.structuredContent as { factStatus?: string })?.factStatus, '已被替代')

  // Follow the active iteration and project-only scope.
  await app.api(route, 'PUT', { directory: primary, iterationId: undefined })
  await app.api(`/config/iterations/${iterA.id}`, 'PATCH', { action: 'activate' })
  assert.equal((await context()).content?.iteration?.id, iterA.id)
  await app.api(`/config/iterations/${iterB.id}`, 'PATCH', { action: 'activate' })
  assert.equal((await context()).content?.iteration?.id, iterB.id)
  await app.api(route, 'PUT', { directory: primary, iterationId: null })
  const projectOnly = await context()
  assert.equal(projectOnly.isError, false)
  assert.equal(projectOnly.content?.iteration, undefined)
  assert.ok(projectOnly.content?.elements.some((item: { id: string }) => item.id === shared.id))
  assert.ok(!projectOnly.content?.elements.some((item: { id: string }) => item.id === inB.id))

  // No active iteration is valid for follow mode; archived fixed iteration is not silently widened.
  await app.api(`/config/iterations/${iterB.id}`, 'PATCH', { action: 'archive' })
  await app.api(route, 'PUT', { directory: primary, iterationId: undefined })
  const noActive = await context()
  assert.equal(noActive.isError, false)
  assert.equal(noActive.content?.iteration, undefined)
  const missingFixed = await context(worktree)
  assert.equal(missingFixed.isError, false)
  assert.equal(missingFixed.content?.iteration, undefined)
  assert.ok(!missingFixed.content?.elements.some((item: { id: string }) => item.id === inB.id))
  const diagBeforeRestore = (await app.api<WorkspaceSharing>(route)).diagnostics?.find(item => item.directory === worktree)
  assert.equal(diagBeforeRestore?.scope, 'missing-iteration')
  assert.equal(diagBeforeRestore?.local, 'issue')
  await app.api(`/config/iterations/${iterB.id}`, 'PATCH', { action: 'restore' })
  assert.equal((await context(worktree)).content?.iteration?.id, iterB.id)

  // Resource updates and deletion are reflected; old shared worktree cannot be reused after project migration.
  await app.api(`/config/resources/${inB.id}`, 'PUT', { ...inB, value: '乙正文更新' })
  const updatedRead = await client.callTool({ name: 'read_workspace_element', arguments: { workspace: worktree, id: inB.id } })
  assert.equal((updatedRead.structuredContent as { content?: string })?.content, '乙正文更新')
  await app.api(`/config/resources/${inB.id}`, 'DELETE')
  const deletedRead = await client.callTool({ name: 'read_workspace_element', arguments: { workspace: worktree, id: inB.id } })
  assert.equal(deletedRead.isError, true)

  const migrated = join(h.dir, 'migrated')
  await mkdir(migrated, { recursive: true })
  const moved = await app.api<Project>(`/config/projects/${project.id}`, 'PUT', { ...project, directory: migrated })
  assert.equal(await realpath(moved.directory), await realpath(migrated))
  const migratedReal = await realpath(migrated)
  const migratedSharing = await app.api<WorkspaceSharing>(route)
  assert.ok(migratedSharing.workspaces.some(item => item.directory === migratedReal))
  assert.ok(!migratedSharing.workspaces.some(item => item.directory === worktree))
  assert.equal((await context(worktree)).isError, true)
  const migratedContext = await context(migrated)
  assert.equal(migratedContext.isError, false)
  assert.ok(!migratedContext.content?.elements.some((item: { id: string }) => item.id === inA.id || item.id === inB.id))

  // Revoke invalidates existing tokens; another project token cannot read this project.
  await app.api(`${route}/connection`, 'DELETE')
  const revoked = await fetch(new URL(settings.url), { method: 'POST', headers: { ...settings.headers, 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(revoked.status, 401)
})

test('Local diagnostics distinguish service evidence, tool registration, token presence, real calls, and invalid bindings', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Diagnostic project', directory: process.cwd(), description: '', testCommand: null })
  store.saveWorkspaceSettings(project.id, { directory: process.cwd(), iterations: {}, tokenHashes: ['ab'.repeat(32)], autoMcp: false })
  const automatic = { enabled: false, results: [] }
  const down = await workspaceDiagnostics(store, project.id, automatic, { origin: 'http://127.0.0.1:1' })
  const diagnostic = down[0]
  assert.equal(diagnostic.checks.find(check => check.id === 'service')?.state, 'failed')
  assert.equal(diagnostic.checks.find(check => check.id === 'service')?.code, 'service_unreachable')
  assert.equal(diagnostic.checks.find(check => check.id === 'manual')?.state, 'unverified')
  assert.equal(diagnostic.checks.find(check => check.id === 'manual')?.code, 'manual_token_configured')
  assert.equal(diagnostic.checks.find(check => check.id === 'tools')?.state, 'passed')
  assert.equal(diagnostic.local, 'issue')

  const unchecked = await workspaceDiagnostics(store, project.id, automatic)
  assert.equal(unchecked[0].checks.find(check => check.id === 'service')?.state, 'unverified')
  assert.equal(unchecked[0].checks.find(check => check.id === 'service')?.code, 'service_not_checked')
  assert.equal(unchecked[0].local, 'unverified')

  recordWorkspaceCall(store, { durationMs: 4, projectId: project.id, directory: process.cwd(), tool: 'get_workspace_context',
    source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'index' })
  const verified = await workspaceDiagnostics(store, project.id, automatic)
  assert.equal(verified[0].checks.find(check => check.id === 'manual')?.state, 'passed')
  assert.equal(verified[0].checks.find(check => check.id === 'manual')?.code, 'manual_connection_verified')
  assert.equal(verified[0].local, 'unverified')

  store.saveWorkspaceSettings(project.id, { directory: join(process.cwd(), 'stale-missing-directory'), iterations: {}, tokenHashes: ['ab'.repeat(32)], autoMcp: false })
  const stale = await workspaceDiagnostics(store, project.id, automatic)
  assert.equal(stale[0].checks.find(check => check.id === 'binding')?.state, 'failed')
  assert.equal(stale[0].checks.find(check => check.id === 'binding')?.code, 'binding_unavailable')
  assert.equal(stale[0].local, 'issue')

  store.saveWorkspaceSettings(project.id, { directory: process.cwd(), iterations: {}, tokenHashes: [], autoMcp: false })
  const revoked = await workspaceDiagnostics(store, project.id, automatic)
  assert.equal(revoked[0].checks.find(check => check.id === 'manual')?.state, 'unverified')
  assert.notEqual(revoked[0].local, 'ready')
})
