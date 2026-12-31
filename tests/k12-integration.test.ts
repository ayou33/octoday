import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Iteration, Project, Resource, Run } from '../shared/contracts.ts'
import type { Preferences } from '../shared/preferences.ts'
import type { WorkspaceCallsPage, WorkspaceSharing } from '../shared/workspaces.ts'
import { harness, serve } from './support.ts'

test('K12 cross-module: shared disable and data-directory switches isolate cache while preserving knowledge and history', { timeout: 45_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '跨模块项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '跨模块迭代' })
  const resource = await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, iterationId: iteration.id, name: '共享资料', category: '接口', kind: 'text', value: '共享正文',
    prompt: '', fetch: false, accountId: '',
  })
  const memoryText = '跨模块保留的项目记忆'
  await app.api('/experiences/remember', 'POST', { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: memoryText })
  const run = await app.api<Run>('/runs', 'POST', { requestId: crypto.randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '保留的历史任务', start: false })
  const route = `/workspaces/${project.id}`
  await app.api(route, 'PUT', { directory: h.project, iterationId: iteration.id })
  const provision = await app.api<{ config: { mcpServers: Record<string, { url: string; headers: Record<string, string> }> } }>(`${route}/connection`, 'POST', { directory: h.project })
  const [settings] = Object.values(provision.config.mcpServers)
  const client = new Client({ name: 'k12', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(settings.url), { requestInit: { headers: settings.headers } }))
  assert.equal((await client.callTool({ name: 'get_workspace_context', arguments: {} })).isError === true, false)
  await client.close()
  const before = await app.api<WorkspaceCallsPage>('/workspace-calls')
  assert.ok(before.items.some(item => item.tool === 'get_workspace_context' && item.source === 'manual'))

  await app.api(`${route}/connection`, 'DELETE')
  const afterRevoke = await fetch(new URL(settings.url), { method: 'POST', headers: { ...settings.headers, 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(afterRevoke.status, 401)
  const sharing = await app.api<WorkspaceSharing>(route)
  assert.equal(sharing.mcpEnabled, false)
  assert.ok(sharing.diagnostics?.[0]?.checks.some(check => check.id === 'manual' && check.state === 'unverified'))
  assert.ok((await app.api<{ id: string; text: string }[]>(`/project-experiences/${project.id}`)).some(item => item.text === memoryText))
  assert.equal((await app.api<Run>(`/runs/${run.id}`)).goal, '保留的历史任务')

  const oldDirectory = (await app.api<Preferences>('/preferences')).dataDirectory
  const second = join(h.dir, 'second-data')
  await mkdir(second, { recursive: true })
  const preferences = await app.api<Preferences>('/preferences')
  const switched = await app.api<Preferences>('/preferences', 'PUT', { ...preferences, dataDirectory: second })
  assert.equal(switched.dataDirectory, second)
  assert.deepEqual((await app.api<{ projects: Project[] }>('/catalog')).projects.map(item => item.id), [project.id])
  const migratedExperiences = await app.api<{ text: string }[]>(`/project-experiences/${project.id}`)
  assert.ok(migratedExperiences.some(item => item.text === memoryText))
  assert.equal((await app.api<Run>(`/runs/${run.id}`)).goal, '保留的历史任务')
  assert.ok((await app.api<WorkspaceCallsPage>('/workspace-calls')).items.some(item => item.tool === 'get_workspace_context'))
  await app.api('/experiences/remember', 'POST', { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '迁移后新记忆' })
  const newExperiences = await app.api<{ text: string }[]>(`/project-experiences/${project.id}`)
  assert.ok(newExperiences.some(item => item.text === '迁移后新记忆'))
  const original = new DatabaseSync(join(oldDirectory, 'workbench.sqlite'), { readOnly: true })
  try {
    const rows = original.prepare('SELECT json FROM project_experiences WHERE project_id = ?').all(project.id) as { json: string }[]
    const texts = rows.map(row => (JSON.parse(row.json) as { text: string }).text)
    assert.ok(texts.includes(memoryText))
    assert.ok(!texts.includes('迁移后新记忆'))
    assert.ok((original.prepare('SELECT COUNT(*) AS count FROM workspace_mcp_calls').get() as { count: number }).count > 0)
  } finally { original.close() }
})
