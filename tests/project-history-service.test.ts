import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { Run } from '../shared/contracts.ts'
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

test('项目范围、实时撤权与厂商正文独立，拒绝和成功均在当前任务审计', t => {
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

test('事件分页上界隔离自身审计，长事件分段后仍可续读', t => {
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

test('已删除或被排除的历史资料不通过正文转交厂商', t => {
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

test('停用指令可复查、覆盖规则由指令模块决定，跨项目不提供', t => {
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

test('HTTP 路由严格匹配且查询参数不能替换身份与目标', () => {
  const path = ['api', 'runs', 'caller', 'project-runs', 'target', 'events']
  assert.equal(historyRoute([...path, 'extra']), undefined)
  assert.equal(historyRoute(path), 'read_project_run_events')
  for (const q of ['stage=0&id=other', 'stage=0&tool=list_instructions', 'stage=0&stage=1', 'limit=1']) {
    assert.throws(() => historyParams(path, new URLSearchParams(q)))
  }
})
