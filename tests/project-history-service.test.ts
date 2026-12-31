import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Run } from '../shared/contracts.ts'
import { classifyHistoryError } from '../shared/project-history.ts'
import { projectRun } from '../server/project-history/projections.ts'
import { Store } from '../server/storage/index.ts'
import { historyReader } from '../server/project-history/service.ts'
import { historyParams, historyRoute } from '../server/project-history/http.ts'

function setup(t: TestContext) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'test', directory: process.cwd(), description: '', testCommand: null })
  const date = new Date().toISOString()
  const run: Run = { id: 'caller', project, title: 'main', brief: '', status: 'running', templateName: '',
    createdAt: date, updatedAt: date, pending: [], resources: [], accounts: [], stageIndex: 0,
    stages: [{ allResources: true, resourceIds: [] } as unknown as Run['stages'][number]],
    attempts: [[{ number: 1, startedAt: date, status: 'running' }]] }
  const target: Run = { ...run, id: 'archive', archivedAt: date, goal: 'evidence token password=unavailable', status: 'failed' }
  store.saveRunTitle(run, run.title)
  store.saveRunTitle(target, 'archive')
  let active = true
  const reader = (api: boolean) => historyReader(store, { run, api, active: () => active })
  return { store, run, target, project, local: reader(false), api: reader(true), stop: () => { active = false } }
}

test('Project scope, live revocation, and vendor content are independent; both denials and successes are audited in the current task', t => {
  const { store, local, api, project, target, run, stop } = setup(t)
  store.saveRunTitle({ ...target, id: 'foreign', project: { ...project, id: 'other' } }, 'foreign-title')
  const query = { tool: 'read_project_run', id: target.id }
  assert.match(JSON.stringify(local(query)), /evidence token password=\[REDACTED\]/)
  assert.doesNotMatch(JSON.stringify(api(query)), /evidence/)
  for (const id of ['foreign', 'missing']) assert.throws(() => local({ ...query, id }), { status: 404 })
  store.saveConfig('projects', { ...project, apiHistory: true }, project.id)
  assert.match(JSON.stringify(api(query)), /evidence/)
  store.saveConfig('projects', { ...project, historyAccess: 'off' }, project.id)
  assert.throws(() => local(query), { status: 403 })
  assert.throws(() => api(query), { status: 403 })
  stop()
  assert.throws(() => local(query), { status: 401 })
  const audit = store.history(run.id, 0).filter(event => event.name === 'project_history_access')
  assert.equal(audit.length, 7)
  assert.doesNotMatch(JSON.stringify(audit), /evidence|foreign|unavailable/)
  assert.ok(store.history(target.id, 0).every(event => event.name !== 'project_history_access'))
})

test('Event pagination bounds isolate the audit itself; long events remain resumable after chunking', t => {
  const { local, run, store } = setup(t)
  const content = '复盘'.repeat(60000)
  store.append(run, 'turn', 'finished', { text: content })
  store.append(run, 'turn', 'finished', { text: 'last' })
  const query = { tool: 'read_project_run_events', id: run.id, limit: 1, kinds: ['turn'] }
  type Page = { events: { fragment?: string; data?: { text: string } }[]; nextAfter: number; through: number; nextOffset?: number; hasMore: boolean }
  let page = local(query) as Page
  const through = page.through
  let json = ''
  for (let i = 0; i < 10; i++) {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 256 * 1024)
    json += page.events[0].fragment
    if (!page.nextOffset) break
    page = local({ ...query, through, after: page.nextAfter, offset: page.nextOffset }) as Page
  }
  assert.equal(JSON.parse(json).data.text, content)
  const final = local({ ...query, through, after: page.nextAfter }) as Page
  assert.equal(final.hasMore, false)
  assert.equal(final.events[0].data?.text, 'last')
  const audit = local({ ...query, kinds: ['audit'] })
  assert.match(JSON.stringify(audit), /read_project_run_events/)
})

test('Deleted or excluded history resources are not handed to vendors as content', t => {
  const { store, run, target, api, project } = setup(t)
  store.saveConfig('projects', { ...project, apiHistory: true }, project.id)
  const source = store.saveConfig('resources', { name: 'internal', category: 'test', projectId: project.id,
    kind: 'text', value: 'private', fetch: false, prompt: '', accountId: '', apiShare: 'excluded' })
  run.resources = [source]
  store.saveRunTitle({ ...target, resources: [source] }, 'archive')
  const query = { tool: 'read_project_run', id: target.id }
  assert.doesNotMatch(JSON.stringify(api(query)), /evidence|private/)
  store.saveRunTitle({ ...target, resources: [{ ...source, id: 'gone' }] }, 'archive')
  assert.doesNotMatch(JSON.stringify(api(query)), /evidence|private/)
})

test('Disabled instructions remain reviewable; override rules are decided by the instruction module and not offered across projects', t => {
  const { local, store, project } = setup(t)
  const global = store.saveInstruction({ name: 'probe', scope: 'global', enabled: true, description: '', body: 'global' })
  const item = store.saveInstruction({ ...global, scope: 'project', projectId: project.id, body: 'current' })
  const read = (id: string) => local({ tool: 'read_instruction', id }) as { effective: boolean; body: string }
  assert.equal(read(global.id).effective, false)
  assert.equal(read(item.id).effective, true)
  store.saveInstruction({ ...item, enabled: false }, item.id)
  assert.equal(read(global.id).effective, true)
  assert.equal(read(item.id).body, 'current')
  assert.equal(read(item.id).effective, false)
  store.saveConfig('instructions', { ...item, projectId: 'other' }, item.id)
  assert.throws(() => read(item.id), { status: 404 })
})

test('HTTP routes match strictly and query params cannot replace identity or target', () => {
  const path = ['api', 'runs', 'caller', 'project-runs', 'target', 'events']
  assert.equal(historyRoute([...path, 'extra']), undefined)
  assert.equal(historyRoute(path), 'read_project_run_events')
  for (const q of ['stage=0&id=other', 'stage=0&tool=list_instructions', 'stage=0&stage=1', 'limit=1']) {
    assert.throws(() => historyParams(path, new URLSearchParams(q)))
  }
})

test('Conservative policy: free-text restrictions are not relaxed, but redaction reason codes are given per restricted stage', t => {
  const { store, run, target, project, local, api } = setup(t)
  const type = (value: unknown) => value as { access: string; limitation?: string; restrictionReasons?: string[] }
  assert.equal(type(local({ tool: 'read_project_run', id: target.id })).access, 'records')

  store.saveConfig('projects', { ...project, historyAccess: 'summary' }, project.id)
  const summary = type(local({ tool: 'read_project_run', id: target.id }))
  assert.equal(summary.access, 'summary')
  assert.deepEqual(summary.restrictionReasons, ['history_summary_only'])
  assert.ok(!JSON.stringify(summary).includes('evidence'))

  store.saveConfig('projects', { ...project, historyAccess: 'records', apiHistory: false }, project.id)
  assert.deepEqual(type(api({ tool: 'read_project_run', id: target.id })).restrictionReasons, ['api_history_disabled'])
  store.saveConfig('projects', { ...project, historyAccess: 'records', apiHistory: true }, project.id)

  const normal = store.saveConfig('resources', { name: '公开规范', category: '规范', projectId: project.id,
    kind: 'text', value: 'safe public body', fetch: false, prompt: '', accountId: '', apiShare: 'auto' })
  const authUrl = store.saveConfig('resources', { name: '受保护接口', category: '接口', projectId: project.id,
    kind: 'url', value: 'https://example.com/private', fetch: true, prompt: '', accountId: 'account-1', apiShare: 'on-demand' })
  const excluded = store.saveConfig('resources', { name: '仅本地', category: '参考', projectId: project.id,
    kind: 'text', value: 'local only body', fetch: false, prompt: '', accountId: '', apiShare: 'excluded' })
  const mixedTarget: Run = { ...target, goal: 'GOAL_MARKER_NEVER_LEAK', resources: [normal, authUrl, excluded] }
  run.resources = [normal, authUrl, excluded]
  store.saveRunTitle(mixedTarget, 'archive')

  const localMixed = type(local({ tool: 'read_project_run', id: target.id }))
  assert.equal(localMixed.access, 'summary')
  assert.deepEqual(localMixed.restrictionReasons, ['authentication_required'])
  assert.ok(!JSON.stringify(localMixed).includes('GOAL_MARKER_NEVER_LEAK'))

  const apiMixed = type(api({ tool: 'read_project_run', id: target.id }))
  assert.deepEqual(apiMixed.restrictionReasons, ['authentication_required', 'sharing_excluded'])
  assert.ok(!JSON.stringify(apiMixed).includes('GOAL_MARKER_NEVER_LEAK'))
  const eventsPage = type(local({ tool: 'read_project_run_events', id: target.id }))
  assert.equal(eventsPage.access, 'summary')
  assert.deepEqual(eventsPage.restrictionReasons, ['authentication_required'])

  const missingRun: Run = { ...target, resources: [{ ...normal, id: 'never-saved-resource' }] }
  store.saveRunTitle(missingRun, 'archive')
  run.resources = missingRun.resources
  const missing = type(local({ tool: 'read_project_run', id: target.id }))
  assert.ok(missing.restrictionReasons!.includes('resource_missing'))

  store.saveRunTitle({ ...target, resources: [normal] }, 'archive')
  run.resources = [normal]
  const stageRun: Run = { ...run, stages: [{ ...run.stages[0], allResources: false, resourceIds: [] }] }
  const restrictedByStage = historyReader(store, { run: stageRun, api: false, active: () => true })
  const stageView = type(restrictedByStage({ tool: 'read_project_run', id: target.id }))
  assert.deepEqual(stageView.restrictionReasons, ['stage_unselected'])
})

test('Safe failure classification returns only whitelisted enums and does not echo secrets from raw errors', () => {
  assert.equal(classifyHistoryError('Request timed out after 60000ms password=TOP_SECRET'), 'timeout')
  assert.equal(classifyHistoryError('401 unauthorized token=TOP_SECRET'), 'auth_failed')
  assert.equal(classifyHistoryError('Permission denied by sandbox TOP_SECRET'), 'permission_denied')
  assert.equal(classifyHistoryError('spawn claude ENOENT TOP_SECRET'), 'process_start_failed')
  assert.equal(classifyHistoryError('session expired TOP_SECRET'), 'session_error')
  assert.equal(classifyHistoryError('crashed with secret TOP_SECRET'), 'executor_failed')
  assert.equal(classifyHistoryError('anything', 'stopped'), 'stopped')
  const run = {
    id: 'r', project: { id: 'p' }, status: 'failed', stageIndex: 0, error: 'timed out password=TOP_SECRET',
    stages: [], attempts: [[{ number: 1, status: 'failed', error: '401 unauthorized key=TOP_SECRET' }]],
  } as unknown as Run
  const projected = JSON.stringify(projectRun(run, false))
  assert.match(projected, /"errorCategory":"timeout"/)
  assert.match(projected, /"errorCategory":"auth_failed"/)
  assert.ok(!projected.includes('TOP_SECRET'))
  assert.ok(!projected.includes('timed out password'))
})
