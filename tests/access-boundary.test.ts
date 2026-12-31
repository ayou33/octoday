import { LocalAccess } from '../server/http/access.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Project, Run } from '../shared/contracts.ts'
import { childEnvironment, redact } from '../server/security.ts'
import { permissionScope } from '../server/executors/local/credential-access.ts'
import { harness, serve, waitForRun } from './support.ts'

test('Admin sessions expire on schedule; restart does not reuse old cookies', async t => {
  const access = new LocalAccess()
  let code = ''
  t.mock.method(console, 'log', (line: string) => { code = line.split(' ').at(-1)! })
  access.rotate()
  let active = access
  let ended = false
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://' + req.headers.host)
    void active.authorize(req, res, url.pathname.slice(1).split('/'), url, () => false)
      .then(allowed => {
        if (!allowed) return
        res.on('finish', () => { ended = true })
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.flushHeaders()
      })
      .catch(() => { res.writeHead(401); res.end() })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port + '/api/session'
  const pair = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })
  const cookie = pair.headers.get('set-cookie')!.split(';')[0]
  const status = async () => (await fetch(url, { headers: { cookie } })).status
  assert.equal(await status(), 200)
  active = new LocalAccess()
  assert.equal(await status(), 401)
  active = access
  const { proof } = await pair.json() as { proof: string }
  const post = (body: object, credential = cookie) => fetch(url, { method: 'POST',
    headers: { cookie: credential, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const hour = 60 * 60 * 1000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const stream = await fetch(url.replace('/session', '/events'), { headers: { cookie } })
  assert.equal(stream.status, 200)
  assert.equal((await post({ confirm: proof })).status, 401)
  t.mock.timers.tick(11 * hour)
  assert.equal((await post({ activity: true })).status, 200)
  t.mock.timers.tick(2 * hour)
  assert.equal(await status(), 200)
  assert.equal(ended, false)
  t.mock.timers.tick(11 * hour)
  assert.match(await stream.text(), /event: session-expired/)
  assert.equal(await status(), 401)
  assert.equal((await post({ activity: true })).status, 401)
  assert.equal((await post({ confirm: 'invalid' })).status, 401)
  const resumed = await post({ confirm: proof })
  assert.equal(resumed.status, 200)
  assert.equal((await post({ confirm: proof })).status, 401)
  const renewed = resumed.headers.get('set-cookie')!.split(';')[0]
  const next = await resumed.json() as { proof: string }
  t.mock.timers.tick(25 * hour)
  assert.equal((await post({ confirm: next.proof }, renewed)).status, 401)
})

test('Controlled environments and field redaction preserve ordinary toolchains', () => {
  const env = { PATH: 'tools', HTTPS_PROXY: 'proxy', CURSOR_API_KEY: 'cursor', OPENAI_API_KEY: 'other',
    BUSINESS: 'private', OCTODAY_CONTEXT_TOKEN: 'task' }
  assert.deepEqual(childEnvironment('cursor', ['business'], env), { PATH: 'tools', HTTPS_PROXY: 'proxy', CURSOR_API_KEY: 'cursor' })
  assert.deepEqual(childEnvironment(undefined, ['business'], env), { PATH: 'tools', HTTPS_PROXY: 'proxy' })
  const data = redact({ nested: [{ password: 'fake', text: 'Authorization: Bearer fake' }], normal: 'ordinary' })
  assert.doesNotMatch(JSON.stringify(data), /fake/)
  assert.equal(data.normal, 'ordinary')
  const scope = (command: string) => permissionScope('item/commandExecution/requestApproval', { command }, process.cwd())
  assert.equal(scope('git status'), 'ordinary')
  assert.equal(scope('cat .env.local'), 'restricted')
  assert.equal(scope('cat .ssh/id_rsa'), 'secret')
  assert.equal(scope('cat ~/.ssh/id_ed25519'), 'secret')
  assert.equal(scope('cat .env.example'), 'ordinary')
  assert.equal(scope('ls /'), 'restricted')
  assert.equal(scope('cat .octoday.preferences.json'), 'secret')
})

test('After pairing, management works; tasks read only current-turn resources and project history; restricted actions still need one-time confirmation even in auto-allow mode', async t => {
  const h = await harness()
  const app = await serve(h.dir, { UNRELATED_API_KEY: 'fixture', OPENAI_API_KEY: 'fixture' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api, baseUrl } = app
  assert.equal((await fetch(baseUrl + '/api/preferences')).status, 401)
  assert.equal((await fetch(baseUrl + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'bad' }) })).status, 401)
  const project = await api<Project>('/config/projects', 'POST', { name: 'Scope', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  await api('/config/resources', 'POST', { name: 'Scoped resource', projectId: project.id, kind: 'text', fetch: false, accountId: '', prompt: '', value: 'authorized fixture', category: '参考' })
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'CHECK_CONTEXT_SCOPE', start: true, approvalMode: 'auto-approve' })
  const pending = (await waitForRun(api, run.id, 'waiting_approval')).pending[0]
  assert.deepEqual(pending.choices?.map(item => item.id), ['one', 'no'])
  assert.doesNotMatch(JSON.stringify(pending), /fixture-never-visible/)
  const path = '/runs/' + run.id
  await api(path + '/approval', 'POST', { mode: 'manual' })
  await api(path + '/approval', 'POST', { mode: 'auto-approve' })
  await waitForRun(api, run.id, 'waiting_approval')
  const answer = path + '/interactions/' + encodeURIComponent(pending.id)
  await assert.rejects(api(answer, 'POST', { choice: 'all' }))
  await api(answer, 'POST', { choice: 'one' })
  const done = await waitForRun(api, run.id, 'succeeded')
  const response = await app.managerFetch(baseUrl + '/api' + path + '/events', { signal: AbortSignal.timeout(5000) })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let history = ''
  try {
    while (!history.includes('"status":"succeeded"')) {
      const next = await reader.read()
      if (next.done) break
      history += next.value
    }
  } finally { await reader.cancel() }
  assert.match(history, /"decision":"allow-once"/)
  assert.match(history, /"decision":"confirm"/)
  assert.match(history, /project_history_access/)
  const exported = await api(path + '/handoff?includeSensitive=true')
  assert.doesNotMatch(history + JSON.stringify([done, exported]), /fixture-never-visible|odt_[a-f0-9]{64}/)
})

test('Restricted pending items become invalid when mode switches to auto-deny; late responses are rejected with denial audit kept', async t => {
  const h = await harness()
  const app = await serve(h.dir, { UNRELATED_API_KEY: 'fixture', OPENAI_API_KEY: 'fixture' })
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'Switch', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  await api('/config/resources', 'POST', { name: 'Scoped resource', projectId: project.id, kind: 'text', fetch: false, accountId: '', prompt: '', value: 'authorized fixture', category: '参考' })
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'CHECK_CONTEXT_SCOPE', start: true, approvalMode: 'auto-approve' })
  const waiting = await waitForRun(api, run.id, 'waiting_approval')
  const pending = waiting.pending[0]
  assert.deepEqual(pending.choices?.map(item => item.id), ['one', 'no'])
  const path = '/runs/' + run.id
  await api(path + '/approval', 'POST', { mode: 'auto-deny' })
  const denied = await waitForRun(api, run.id, 'failed')
  assert.match(denied.error ?? '', /cancelled/)
  assert.deepEqual(denied.pending, [])
  await assert.rejects(api(path + '/interactions/' + encodeURIComponent(pending.id), 'POST', { choice: 'one' }), /过期|失效|agent_expired|等待/)
  const response = await app.managerFetch(app.baseUrl + '/api' + path + '/events', { signal: AbortSignal.timeout(5000) })
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let history = ''
  try {
    while (!history.includes('"status":"failed"')) {
      const next = await reader.read()
      if (next.done) break
      history += next.value
    }
  } finally { await reader.cancel() }
  const audit = history.split('\n').filter(line => line.includes('sensitive_access') && line.includes('"decision":"deny"'))
  assert.equal(audit.length, 1)
  assert.match(audit[0], /"mode":"auto-deny"/)
  assert.doesNotMatch(history, /fixture-never-visible/)
})
