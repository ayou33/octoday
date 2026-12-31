import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { taskQuality } from '../server/run/quality.ts'
import { remember, updateExperience, listProjectExperiences, matchingExperiences, reviewExperiences, saveCorrection } from '../server/project-experiences.ts'
import { createBackup, prepareRestore } from '../server/storage/backup.ts'
import { clearWorkspaceCalls, recordWorkspaceCall, saveWorkspaceUsageSettings, workspaceCalls, workspaceUsage } from '../server/workspace/calls.ts'
import { events } from '../server/http/respond.ts'
import { harness, serve } from './support.ts'

class Response extends EventEmitter {
  writableEnded = false
  destroyed = false
  writeHead() {}
  flushHeaders() {}
  write() { return true }
  end() { this.writableEnded = true; this.emit('close') }
  destroy() { this.destroyed = true; this.emit('close') }
}

async function timed<T>(action: () => Promise<T> | T) {
  const started = performance.now()
  const value = await action()
  return { value, ms: Math.round((performance.now() - started) * 10) / 10 }
}

test('K12 capacity baseline: catalog, task creation, review, and diff queries with many resources, memories, and long history', { timeout: 60_000 }, async t => {
  const h = await harness()
  const dataDirectory = join(h.dir, 'data')
  const file = join(dataDirectory, 'workbench.sqlite')
  const store = new Store(file)
  const project = store.saveConfig('projects', { name: 'Capacity project', directory: h.project, description: 'Synthetic capacity validation', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Capacity iteration', description: 'Synthetic iteration' })
  store.saveConfig('engines', { name: 'Cursor fixture', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' }, 'cursor-default')
  const resourceCount = 300
  const memoryCount = 300
  const historyCount = 180
  store.transaction(() => {
    for (let i = 0; i < resourceCount; i++) {
      store.saveConfig('resources', { projectId: project.id, iterationId: i % 2 ? iteration.id : undefined,
        name: '合成资料' + i, category: '需求', kind: 'text', value: ('退款规则与边界说明 ' + i + ' ').repeat(8),
        prompt: '合成解析要求', fetch: false, accountId: '' })
    }
    for (let i = 0; i < memoryCount; i++) {
      remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '合成偏好规则 ' + i })
    }
  })
  const createdAt = '2026-12-01T00:00:00.000Z'
  for (let i = 0; i < historyCount; i++) {
    const run: Run = { id: 'history-' + i, title: '历史任务 ' + i, brief: '', goal: '历史任务目标 ' + i, templateName: '',
      project, iteration, status: 'succeeded', started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
      attempts: [[{ number: 1, status: 'succeeded', startedAt: createdAt, preparation: { ms: 2, promptChars: 100 } }]],
      createdAt, updatedAt: createdAt }
    store.saveRun(run)
  }
  const reviewItemId = randomUUID()
  const reviewRun: Run = { id: 'review-seed', title: '验收种子', brief: '', goal: '核对退款边界', templateName: '',
    project, iteration, status: 'succeeded', started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
    attempts: [[{ number: 1, status: 'succeeded', startedAt: createdAt }]],
    reviewItems: [{ id: reviewItemId, text: '边界用例通过', review: { status: 'failed', cause: 'missing' } }],
    createdAt, updatedAt: createdAt }
  store.saveRun(reviewRun)
  saveCorrection(store, reviewRun, reviewItemId, '补齐退款边界用例')
  const dbBytes = statSync(file).size
  store.close()

  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const requests: number[] = []
  const http = async <T>(path: string, method = 'GET', body?: unknown) => {
    const started = performance.now()
    const value = await app.api<T>(path, method, body)
    requests.push(Math.round((performance.now() - started) * 10) / 10)
    return { value, bytes: Buffer.byteLength(JSON.stringify(value)) }
  }
  const catalog = await http<{ resources: unknown[]; iterations: unknown[] }>('/catalog')
  assert.equal(catalog.value.resources.length, resourceCount)
  const experiences = await http<unknown[]>('/experiences')
  assert.equal(experiences.value.length, memoryCount + 1)
  const projectExperiences = await http<unknown[]>('/project-experiences/' + project.id)
  assert.equal(projectExperiences.value.length, memoryCount + 1)
  const page = await http<{ records: unknown[] }>('/runs/page?limit=20')
  assert.equal(page.value.records.length, 20)
  const quality = await http<ReturnType<typeof taskQuality>>('/task-quality?projectId=' + project.id)
  assert.equal(quality.value.tasks, Math.min(historyCount + 1, 100))
  const reviewLinks = await http<unknown[]>('/runs/review-seed/review-experiences')
  assert.equal(reviewLinks.value.length, 1)
  const created = await http<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '容量验证任务', start: false })
  assert.equal(created.value.status, 'saved')
  const difference = await http<{ changes: unknown[] }>('/runs/' + created.value.id + '/context-difference')
  assert.ok(Array.isArray(difference.value.changes))
  const summary = {
    scale: { resources: resourceCount, memories: memoryCount, runs: historyCount + 1 },
    dbBytes,
    requests: requests.length,
    ms: { catalog: requests[0], experiences: requests[1], projectExperiences: requests[2], runPage: requests[3],
      taskQuality: requests[4], reviewExperiences: requests[5], createSavedTask: requests[6], contextDifference: requests[7] },
    responseBytes: { catalog: catalog.bytes, experiences: experiences.bytes, projectExperiences: projectExperiences.bytes,
      runPage: page.bytes, taskQuality: quality.bytes, reviewExperiences: reviewLinks.bytes },
    rssBytes: process.memoryUsage().rss, heapUsedBytes: process.memoryUsage().heapUsed,
  }
  t.diagnostic(JSON.stringify(summary))
  assert.ok(requests.every(ms => ms < 5000), JSON.stringify(summary))
})

test('K12 recovery core: archive/restore, resource replacement/deletion, memory disabling, backup/restore, and long subscription release', { timeout: 60_000 }, async t => {
  const h = await harness()
  t.after(h.cleanup)
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = store.saveConfig('projects', { name: 'Restore project', directory: h.project, description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Restore iteration', description: '' })
  const original = store.saveConfig('resources', { projectId: project.id, name: '退款期限', category: '需求', kind: 'text',
    value: '退款期限为 7 天', prompt: '', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline' })
  const replacement = store.saveConfig('resources', { projectId: project.id, iterationId: iteration.id, name: '退款期限', category: '需求', kind: 'text',
    value: '退款期限为 14 天', prompt: '', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'refund.deadline', replacesId: original.id })
  const input = { projectId: project.id, iterationId: iteration.id, engineId: engine.id, brief: '', goal: '补退款截止日测试' }
  const saved = await workflow.dispatch({ ...input, requestId: randomUUID(), start: false })
  const beforeDelete = await workflow.previewNewTask({ ...input, requestId: randomUUID() }, 0)
  assert.match(beforeDelete.text, /14 天/)
  assert.doesNotMatch(beforeDelete.text, /7 天/)
  store.deleteConfig('resources', replacement.id)
  const afterDelete = await workflow.previewNewTask({ ...input, requestId: randomUUID() }, 0)
  assert.match(afterDelete.text, /7 天/)
  assert.doesNotMatch(afterDelete.text, /14 天/)
  assert.equal(store.getRun(saved.id)?.resources.find(item => item.id === replacement.id)?.value, '退款期限为 14 天')
  store.changeProject(project.id, 'archive')
  await assert.rejects(workflow.dispatch({ ...input, requestId: randomUUID(), start: false }), /恢复归档项目|项目已归档/)
  store.changeProject(project.id, 'restore')
  assert.equal((await workflow.dispatch({ ...input, requestId: randomUUID(), start: false })).status, 'saved')

  const memoryText = '核对退款前先确认送达记录'
  const memory = remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: memoryText })
  const probe = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: memoryText, start: false })
  assert.ok(matchingExperiences(store, probe).some(item => item.id === memory.entry.id))
  const run = await workflow.dispatch({ ...input, requestId: randomUUID(), start: false })
  run.status = 'succeeded'
  run.started = true
  run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt }]]
  store.saveRun(run)
  const [stored] = listProjectExperiences(store, project.id)
  assert.equal(stored.id, memory.entry.id)
  updateExperience(store, project.id, stored.id, { ...stored, status: 'disabled' })
  assert.deepEqual(listProjectExperiences(store, project.id).find(item => item.id === stored.id)?.status, 'disabled')
  assert.equal(listProjectExperiences(store, project.id).length, 1)
  assert.equal(matchingExperiences(store, probe).some(item => item.id === stored.id), false)

  // Backup and restore keep project knowledge plus review correction links in an isolated copy.
  const backupRoot = resolve(h.dir, 'backup-output')
  await mkdir(backupRoot, { recursive: true })
  const reviewItem = randomUUID()
  const reviewRun: Run = { id: 'review-backup', title: '验收备份', brief: '', goal: '核对退款边界', templateName: '',
    project, iteration, status: 'succeeded', started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
    attempts: [[{ number: 1, status: 'succeeded', startedAt: '2026-12-01T00:00:00Z' }]],
    reviewItems: [{ id: reviewItem, text: '边界用例', review: { status: 'failed', cause: 'missing' } }],
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }
  store.saveRun(reviewRun)
  saveCorrection(store, reviewRun, reviewItem, '补齐退款边界用例')
  recordWorkspaceCall(store, { durationMs: 12, projectId: project.id, directory: h.project, tool: 'get_workspace_context',
    source: 'manual', callType: 'tool', outcome: 'ok', returnKind: 'index', count: 1 })
  const backup = await createBackup(store, backupRoot, { ...defaultPreferences, dataDirectory: h.dir })
  const restored = await prepareRestore(backup.directory, backupRoot)
  const copy = new Store(resolve(restored.directory, 'workbench.sqlite'))
  try {
    assert.equal(copy.getConfig('projects', project.id)?.name, project.name)
    assert.equal(copy.listConfig('resources').some(item => item.id === original.id), true)
    assert.equal(listProjectExperiences(copy, project.id).some(item => item.text === '核对退款前先确认送达记录'), true)
    assert.equal(reviewExperiences(copy, reviewRun.id, reviewItem).length, 1)
    assert.equal(workspaceCalls(copy).items.length, 1)
    assert.equal(workspaceCalls(copy).items[0].tool, 'get_workspace_context')
  } finally { copy.close() }

  // Repeated SSE subscriptions release their entries and listeners.
  const eventStreams = new Set<ServerResponse>()
  const eventRun: Run = { ...reviewRun, id: 'stream-capacity', status: 'running', reviewItems: undefined,
    attempts: [[{ number: 1, status: 'running', startedAt: '2026-12-01T00:00:00Z' }]] }
  store.saveRun(eventRun)
  const streamStart = performance.now()
  for (let i = 0; i < 40; i++) {
    const response = new Response()
    events({ headers: {} } as IncomingMessage, response as unknown as ServerResponse, eventRun.id,
      new URL(`http://localhost/api/runs/${eventRun.id}/events?scope=meta`), { workflow, store, eventStreams })
    await tick()
    response.destroy()
  }
  assert.equal(eventStreams.size, 0)
  t.diagnostic(JSON.stringify({ sseCycles: 40, sseMs: Math.round((performance.now() - streamStart) * 10) / 10,
    backupBytes: statSync(resolve(restored.directory, 'workbench.sqlite')).size }))

  // Same project, preserved knowledge and review links: disable memory/history, run an ordinary task,
  // then restore capabilities without deleting any knowledge.
  const knowledgeBefore = listProjectExperiences(store, project.id)
  assert.equal(knowledgeBefore.length, 2)
  const disabledProject = store.saveConfig('projects', { ...store.getConfig('projects', project.id)!, historyAccess: 'off' }, project.id)
  assert.equal(disabledProject.historyAccess, 'off')
  const ordinary = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: engine.id, brief: '', goal: '关闭可选知识能力后的普通任务', start: true })
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(ordinary.id).status, 'succeeded', workflow.requireRun(ordinary.id).error)
  assert.equal(matchingExperiences(store, ordinary).some(item => item.id === stored.id), false)
  assert.equal(listProjectExperiences(store, project.id).length, 2)
  assert.equal(listProjectExperiences(store, project.id).find(item => item.id === stored.id)?.status, 'disabled')
  assert.equal(reviewExperiences(store, reviewRun.id, reviewItem).length, 1)
  store.saveConfig('projects', { ...store.getConfig('projects', project.id)!, historyAccess: 'records' }, project.id)
  const current = listProjectExperiences(store, project.id).find(item => item.id === stored.id)!
  updateExperience(store, project.id, stored.id, { ...current, status: 'active' })
  assert.equal(matchingExperiences(store, probe).some(item => item.id === stored.id), true)
  assert.equal(listProjectExperiences(store, project.id).length, 2)
  assert.equal(reviewExperiences(store, reviewRun.id, reviewItem).length, 1)
})

test('K18 performance with many MCP call records, multi-project/worktree statistics, pausing, and clearing', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const projects = Array.from({ length: 3 }, (_, index) => store.saveConfig('projects', {
    name: 'Capacity project ' + (index + 1), directory: process.cwd(), description: '', testCommand: null,
  }))
  const directories = ['/work/a', '/work/b']
  const total = 3000
  const startedInsert = performance.now()
  const now = Date.now()
  for (let index = 0; index < total; index++) {
    const project = projects[index % projects.length]
    const outcome = index % 10 === 0 ? 'failed' : index % 17 === 0 ? 'timeout' : index % 23 === 0 ? 'cancelled' : index % 31 === 0 ? 'unknown' : 'ok'
    const returnKind = outcome === 'ok' ? ['content', 'index', 'reference', 'restricted', 'empty'][index % 5] : undefined
    recordWorkspaceCall(store, {
      at: new Date(now - (index % 20) * 86_400_000).toISOString(), durationMs: index % 50,
      projectId: project.id, directory: directories[index % 2], tool: index % 7 === 0 ? 'read_workspace_element' : 'get_workspace_context',
      source: index % 3 === 0 ? 'automatic' : 'manual', callType: index % 50 === 0 ? 'hook' : 'tool', outcome: outcome as never,
      ...(returnKind ? { returnKind: returnKind as never } : {}),
    })
  }
  const insertMs = performance.now() - startedInsert
  const readTimed = async <T>(action: () => Promise<T> | T) => { const start = performance.now(); const value = await action(); return { value, ms: performance.now() - start } }
  const globalStarted = performance.now()
  const usage = await workspaceUsage(store, '30d')
  const globalMs = performance.now() - globalStarted
  const projectStarted = performance.now()
  const oneProject = await workspaceUsage(store, '30d', projects[0].id)
  const projectMs = performance.now() - projectStarted
  const callsStarted = performance.now()
  const firstPage = workspaceCalls(store, { limit: 50 })
  const callsMs = performance.now() - callsStarted
  const directoryPage = workspaceCalls(store, { projectId: projects[0].id, directory: directories[0], limit: 50 })
  assert.equal(usage.totals.calls + usage.hooks, total)
  assert.equal(usage.projects.reduce((sum, project) => sum + project.calls, 0), usage.totals.calls)
  for (const project of usage.projects) {
    assert.equal(project.workspaces.reduce((sum, workspace) => sum + workspace.calls, 0), project.calls)
  }
  assert.equal(oneProject.totals.calls, usage.projects.find(project => project.projectId === projects[0].id)?.calls)
  assert.equal(oneProject.projects.length, 1)
  assert.equal(firstPage.items.length, 50)
  assert.ok(firstPage.nextCursor)
  assert.ok(firstPage.items.every(item => item.projectId && item.directory))
  assert.ok(directoryPage.items.every(item => item.projectId === projects[0].id && item.directory === directories[0]))

  saveWorkspaceUsageSettings(store, { enabled: false, retentionDays: 30 })
  assert.equal(recordWorkspaceCall(store, { durationMs: 1, projectId: projects[0].id, directory: directories[0],
    tool: 'get_workspace_context', source: 'manual', callType: 'tool', outcome: 'ok' }), false)
  assert.equal((await workspaceCalls(store, { limit: 1 })).items.length, 1)
  const beforeClear = store.db.prepare('SELECT COUNT(*) count FROM workspace_mcp_calls').get() as { count: number }
  assert.equal(Number(beforeClear.count), total)
  const clearStarted = performance.now()
  assert.equal(clearWorkspaceCalls(store), total)
  const clearMs = performance.now() - clearStarted
  assert.equal(workspaceCalls(store).items.length, 0)
  t.diagnostic(JSON.stringify({
    records: total, projects: projects.length, worktrees: directories.length,
    insertMs: Math.round(insertMs), globalUsageMs: Math.round(globalMs * 10) / 10, projectUsageMs: Math.round(projectMs * 10) / 10,
    callsPageMs: Math.round(callsMs * 10) / 10, clearMs: Math.round(clearMs * 10) / 10,
    responseBytes: Buffer.byteLength(JSON.stringify(usage)),
    testProcessRssBytes: process.memoryUsage().rss, serviceProcessMemory: 'not measured (same process test store)',
  }))
})

function processRssBytes(pid: number | undefined) {
  if (!pid) return undefined
  try {
    if (process.platform === 'win32') {
      const output = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
      const match = output.match(/","([\d.,]+) K"/)
      return match ? Math.round(Number(match[1].replace(/[.,]/g, '')) * 1024) : undefined
    }
    const output = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    return output ? Number(output) * 1024 : undefined
  } catch { return undefined }
}

test('K21 capacity: maintenance, suggestions, and quality reporting baselines and optimized metrics for 300/1000/3000 similar, dissimilar, and conflicting memories', { timeout: 180_000 }, async t => {
  const h = await harness()
  const dataDirectory = join(h.dir, 'data')
  const file = join(dataDirectory, 'workbench.sqlite')
  const store = new Store(file)
  let startedApp: Awaited<ReturnType<typeof serve>> | undefined
  t.after(async () => { await startedApp?.stop(); await h.cleanup() })
  const projectIds: Record<string, string> = {}
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  const code = (index: number) => letters[Math.floor(index / 676) % 26] + letters[Math.floor(index / 26) % 26] + letters[index % 26]
  const randomCode = (index: number) => {
    let value = (index + 1) * 2654435761 >>> 0
    let result = ''
    for (let position = 0; position < 12; position++) {
      value = (Math.imul(value ^ (value >>> 15), 2246822519) + 3266489917) >>> 0
      result += letters[value % 26]
    }
    return result + code(index)
  }
  // Chinese fixture text and suffixes below stay Chinese to exercise CJK similarity and conflict detection at scale.
  const chars = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉'
  const suffix = (index: number) => chars[Math.floor(index / 400) % 20] + chars[Math.floor(index / 20) % 20] + chars[index % 20]
  const templateCache = new Map<string, ReturnType<typeof listProjectExperiences>[number]>()
  const timestamp = '2026-12-01T00:00:00.000Z'
  function seedProject(key: string, iterationName?: string) {
    const project = store.saveConfig('projects', { name: 'K21 ' + key, directory: h.project, description: 'Synthetic capacity validation', testCommand: null })
    projectIds[key] = project.id
    const iteration = store.saveIteration({ projectId: project.id, name: iterationName ?? (key + ' iteration'), description: '' })
    if (!templateCache.has(project.id)) {
      const created = remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '容量模板规则' + key })
      templateCache.set(project.id, listProjectExperiences(store, project.id).find(item => item.id === created.entry.id)!)
    }
    return { project, iteration }
  }
  function seedMemories(projectId: string, iterationId: string | undefined, texts: string[]) {
    const base = templateCache.get(projectId)!
    store.transaction(() => {
      const insert = store.db.prepare('INSERT INTO project_experiences (id, project_id, iteration_id, fingerprint, updated_at, json) VALUES (?, ?, ?, ?, ?, ?)')
      const revision = store.db.prepare(`INSERT INTO project_experience_revisions
        (experience_id, revision, project_id, iteration_id, text, knowledge, status, changed_at) VALUES (?, 1, ?, ?, ?, 'preference', 'active', ?)`)
      for (const text of texts) {
        const id = randomUUID()
        const item = { ...base, id, projectId, ...(iterationId ? { iterationId } : {}), text, revision: 1, status: 'active' as const,
          sources: [], feedback: { helpful: 0, inapplicable: 0 } }
        insert.run(id, projectId, iterationId ?? null, 'cap:' + id, timestamp, JSON.stringify(item))
        revision.run(id, projectId, iterationId ?? null, text, timestamp)
      }
    })
  }
  const scenarios: { key: string; kind: 'low' | 'high' | 'conflict'; size: number }[] = []
  for (const size of [300, 1000, 3000]) {
    for (const kind of ['low', 'high', 'conflict'] as const) scenarios.push({ key: `${kind}-${size}`, kind, size })
  }
  for (const scenario of scenarios) {
    const { project, iteration } = seedProject(scenario.key)
    const texts = scenario.kind === 'low'
      ? Array.from({ length: scenario.size }, (_, i) => '独立业务规则' + randomCode(i))
      : scenario.kind === 'high'
        ? Array.from({ length: scenario.size }, (_, i) => '以后每次提交前核对订单测试规则并记录结果' + suffix(i))
        : Array.from({ length: scenario.size }, (_, i) => '以后退款期限为 ' + (i % 2 ? '14' : '7') + ' 天' + suffix(Math.floor(i / 2)))
    seedMemories(project.id, iteration.id, texts)
  }
  const multi = seedProject('multi')
  const multiIteration2 = store.saveIteration({ projectId: multi.project.id, name: 'Multi-project second iteration', description: '' })
  seedMemories(multi.project.id, multi.iteration.id, Array.from({ length: 150 }, (_, i) => '多迭代规则七' + randomCode(i)))
  seedMemories(multi.project.id, multiIteration2.id, Array.from({ length: 150 }, (_, i) => '多迭代规则十四' + randomCode(i + 500)))
  seedMemories(multi.project.id, undefined, Array.from({ length: 100 }, (_, i) => '项目公共规则' + randomCode(i + 1000)))
  store.saveConfig('engines', { name: 'Cursor fixture', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' }, 'cursor-default')

  const historyStart = '2026-12-01T00:00:00.000Z'
  const historyCount = 100
  for (const scenario of scenarios.filter(item => item.key === 'low-3000' || item.key === 'high-3000')) {
    const project = store.getConfig('projects', projectIds[scenario.key])!
    const iteration = store.listConfig('iterations').find(item => item.projectId === project.id)!
    for (let i = 0; i < historyCount; i++) {
      const id = scenario.key + '-history-' + i
      const run: Run = { id, title: '历史任务 ' + i, brief: '', goal: '容量历史目标 ' + i, templateName: '',
        project, iteration, status: 'succeeded', started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
        attempts: [[{ number: 1, status: 'succeeded', startedAt: historyStart, preparation: { ms: 2, promptChars: 100 } }]],
        createdAt: historyStart, updatedAt: historyStart }
      store.saveRun(run)
      if (i % 3 === 0) store.append(run, 'turn', 'supplement', { text: scenario.kind === 'high' ? '以后每次提交前核对订单测试规则并记录结果' + suffix(i) : '独立业务规则' + randomCode(i) })
    }
  }

  const originalPrepare = store.db.prepare.bind(store.db)
  let queryCount = 0
  store.db.prepare = ((sql: string) => { queryCount++; return originalPrepare(sql) }) as typeof store.db.prepare
  const direct: Record<string, { ms: number; queries: number; resultCount: number }> = {}
  const { knowledgeSuggestions } = await import('../server/knowledge-suggestions.ts')
  const { knowledgeMaintenancePage } = await import('../server/knowledge-maintenance.ts')
  for (const scenario of [...scenarios, { key: 'multi', kind: 'low' as const, size: 0 }]) {
    const projectId = projectIds[scenario.key]
    const iterationId = scenario.key === 'multi' ? multiIteration2.id : store.listConfig('iterations').find(item => item.projectId === projectId)?.id
    const runId = scenario.key === 'low-3000' || scenario.key === 'high-3000' ? scenario.key + '-history-0' : undefined
    for (const [name, action] of [
      ['suggestions', () => knowledgeSuggestions(store, { projectId, ...(iterationId ? { iterationId } : {}), ...(runId ? { runId } : {}) }).length],
      ['maintenance', () => knowledgeMaintenancePage(store, projectId, iterationId, { limit: 40 }).items.length],
      ['quality', () => taskQuality(store, projectId, iterationId).tasks],
    ] as const) {
      const beforeQueries = queryCount
      const started = performance.now()
      const resultCount = action()
      direct[scenario.key + ':' + name] = { ms: Math.round((performance.now() - started) * 10) / 10, queries: queryCount - beforeQueries, resultCount }
    }
  }
  store.db.prepare = originalPrepare as typeof store.db.prepare
  const directRss = process.memoryUsage().rss
  store.close()

  const app = await serve(h.dir)
  startedApp = app
  const httpMetrics: Record<string, { ms: number; resultCount: number; bytes: number }> = {}
  const http = async (key: string, endpoint: string, count: (value: any) => number) => {
    const started = performance.now()
    const value = await app.api(endpoint)
    httpMetrics[key] = { ms: Math.round((performance.now() - started) * 10) / 10, resultCount: count(value), bytes: Buffer.byteLength(JSON.stringify(value)) }
    return value
  }
  // Use explicit project iteration ids recorded during seeding via a lookup request on catalog.
  const catalog = await app.api<{ iterations: { id: string; projectId: string }[] }>('/catalog')
  const iterationFor = (projectId: string) => catalog.iterations.find(item => item.projectId === projectId)
  for (const scenario of [...scenarios, { key: 'multi', kind: 'low' as const, size: 0 }]) {
    const projectId = projectIds[scenario.key]
    const iterationId = scenario.key === 'multi' ? multiIteration2.id : iterationFor(projectId)?.id
    const query = 'projectId=' + projectId + (iterationId ? '&iterationId=' + iterationId : '')
    await http(scenario.key + ':maintenance', '/knowledge-maintenance?' + query + '&limit=40', value => value.items.length)
    await http(scenario.key + ':suggestions', '/knowledge-suggestions?' + query, value => value.suggestions.length)
    await http(scenario.key + ':quality', '/task-quality?' + query, value => value.tasks)
  }
  const serviceRss = processRssBytes(app.pid)
  const baseline = {
    reported: { memories: 299, suggestionsBefore: 43661, msBefore: 818, note: 'reported in fifth-stage task input; naive pairwise output' },
    naivePairFormula: Object.fromEntries(scenarios.map(item => [item.key, item.size * (item.size - 1) / 2])),
  }
  const summary = {
    scale: { scenarios: scenarios.length, sizes: [300, 1000, 3000], multiProject: true, longHistoryRuns: historyCount },
    baseline,
    direct,
    http: httpMetrics,
    process: { directRss, serviceRss, heapUsedBytes: process.memoryUsage().heapUsed },
  }
  t.diagnostic(JSON.stringify(summary))
  for (const scenario of scenarios) {
    const maintenance = httpMetrics[scenario.key + ':maintenance']
    assert.ok(maintenance.ms < 5000, JSON.stringify({ scenario: scenario.key, maintenance, summary }))
    assert.ok(maintenance.bytes < 2_000_000, JSON.stringify({ scenario: scenario.key, bytes: maintenance.bytes }))
    if (scenario.size === 3000) {
      assert.ok(maintenance.resultCount < 100, JSON.stringify({ scenario: scenario.key, maintenance }))
      assert.ok(maintenance.resultCount * 100 < baseline.naivePairFormula[scenario.key], 'aggregated output is far below unbounded pairwise suggestions')
    }
  }
  for (const key of ['low-3000:quality', 'high-3000:quality']) {
    assert.ok(httpMetrics[key].ms < 5000, JSON.stringify({ key, metric: httpMetrics[key] }))
  }
  assert.ok((serviceRss ?? 0) > 0, 'service process memory was measured')
})
