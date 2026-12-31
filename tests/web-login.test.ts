import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:https'
import { once } from 'node:events'
import { join } from 'node:path'
import { writeFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createLocalCa, issueServiceCertificate } from '../server/collaboration/tls.ts'
import type { Account, Project, Resource, Run } from '../shared/contracts.ts'
import { harness, serve, waitForRun } from './support.ts'

test('Web login uses saved credentials only to fetch content on the specified site and rejects out-of-scope requests, echo, and error pages', { timeout: 60000 }, async t => {
  const h = await harness()
  let service: Awaited<ReturnType<typeof serve>> | undefined
  t.after(async () => {
    await service?.stop()
    site.close()
    await h.cleanup()
  })
  const ca = createLocalCa()
  const leaf = issueServiceCertificate(ca, { commonName: 'login.example.test', dnsNames: ['login.example.test'] })
  const pem = join(h.dir, 'login-ca.pem')
  await writeFile(pem, ca.certPem)
  const password = 'fake&=+password123', session = 'session-fixture-only'
  const visits: string[] = []
  let onTarget: (() => Promise<void>) | undefined
  let action = '/submit', body = '<main>Private report 231</main>', accepted = 0
  let scenario = 'ok'
  const site = createServer({ cert: leaf.certPem, key: leaf.keyPem }, async (req, res) => {
    visits.push(req.method + ' ' + req.url)
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/items/123' && req.headers.cookie?.includes('ready=ready-fixture')) return res.end('<main>Related comment</main>')
    if (req.url === '/private') {
      if (!req.headers.cookie?.includes('ready=ready-fixture')) {
        res.writeHead(302, { Location: '/sign-in' })
        return res.end()
      }
      if (scenario === 'big') return res.end('<main>' + 'x'.repeat(1_000_001) + '</main>')
      if (scenario === 'overflow') return res.end('x'.repeat(8_000_001))
      return res.end('<script>' + 'x'.repeat(2_800_000) + '</script><main><div>Automatic report 832</div><div>Automatic report 832</div><a href="/items/123">Item</a><a href="/outside/99">Outside</a><p>' + 'long '.repeat(1800) + '</p></main>')
    }
    if (req.url === '/sign-in') {
      return res.end('<a href="/phone-login">Phone</a><a href="/email-login">Email</a>')
    }
    if (req.url === '/email-login') {
      res.setHeader('Set-Cookie', 'start=initial-fixture; Secure; HttpOnly; Path=/')
      return res.end('<meta name="csrf-param" content="check"><meta name="csrf-token" content="csrf-fixture">' +
        '<form method="post" action="/sessions"><input name="identity" type="email"><input type="password" name="key"></form>')
    }
    if (req.url === '/sessions') {
      let input = ''
      for await (const part of req) input += part
      const params = new URLSearchParams(input)
      const success = scenario !== 'reject' && req.headers.cookie === 'start=initial-fixture' &&
        req.headers['x-csrf-token'] === 'csrf-fixture' && params.get('check') === 'csrf-fixture' &&
        params.get('identity') === 'example@example.test' && params.get('key') === password
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Set-Cookie', 'sid=' + session + '; Secure; Path=/')
      return res.end(JSON.stringify({ success, target_url: scenario === 'cross' ? 'https://other.invalid/next' : '/welcome' }))
    }
    if (req.url === '/welcome' && req.headers.cookie?.includes('sid=' + session)) {
      res.writeHead(303, { Location: '/private', 'Set-Cookie': 'ready=ready-fixture; Secure; Path=/' })
      return res.end()
    }
    if (req.url === '/login' && !req.headers.cookie) {
      res.setHeader('Set-Cookie', 'initial=initial-test-value; Secure; HttpOnly; Path=/')
      return res.end('<form action="' + action + '" method="post"><input type="hidden" name="csrf" value="csrf-fixture"><input type="email" name="user"><input type="password" name="pass"></form>')
    }
    if (req.url === '/submit' && req.headers.cookie === 'initial=initial-test-value') {
      let input = ''
      for await (const chunk of req) input += chunk
      const data = new URLSearchParams(input)
      if (data.get('user') === 'test-user' && data.get('pass') === password && data.get('csrf') === 'csrf-fixture') {
        accepted++
        res.writeHead(302, { Location: '/home', 'Set-Cookie': 'sid=' + session + '; Secure; HttpOnly; Path=/' })
        return res.end()
      }
    }
    if (req.url === '/home') return res.end('<main>Welcome</main>')
    if (req.url === '/report' && req.headers.cookie?.includes('sid=' + session)) {
      await onTarget?.()
      return res.end(body)
    }
    res.writeHead(403)
    res.end()
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')

  const address = site.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'https://login.example.test:' + address.port
  const app = service = await serve(h.dir, { NODE_EXTRA_CA_CERTS: pem }, new URL('./fixtures/web-login-local.ts', import.meta.url))

  const webLogin = { login: origin + '/login', submit: origin + '/submit', target: origin + '/report', marker: 'Private report' }
  const draft = { name: 'Login', type: 'form', credentialSource: 'saved', origin, username: 'test-user', header: '', webLogin }
  await assert.rejects(app.api('/config/accounts', 'POST', { ...draft, password, webLogin: { ...webLogin, submit: 'https://other.invalid/' } }))
  const account = await app.api<Account>('/config/accounts', 'POST', { ...draft, password })
  assert.ok(!JSON.stringify(account).includes(password))
  await assert.rejects(app.api('/config/accounts/' + account.id, 'PUT', { ...draft, webLogin: { ...webLogin, target: origin + '/other' } }))
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'site', directory: h.project })
  const entry = { projectId: project.id, kind: 'url', name: 'report', category: 'test', value: webLogin.target, prompt: '', fetch: true, accountId: account.id }
  await assert.rejects(app.api('/config/resources', 'POST', { ...entry, value: origin + '/other' }))
  const resource = await app.api<Resource>('/config/resources', 'POST', entry)
  const read = () => app.api<{ available: boolean; code?: string; params?: { detail: string } }>('/resource-health/' + resource.id, 'POST', {})
  assert.equal(visits.length, 0)
  assert.deepEqual(await read(), { available: true })
  assert.deepEqual(visits, ['GET /login', 'POST /submit', 'GET /home', 'GET /report'])
  assert.equal(accepted, 1)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  await writeFile(join(h.project, 'hold-resource.flag'), '')
  const run = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'read report CHECK_AUTH_SCOPE', start: true })
  await waitForRun(app.api, run.id, 'running', r => !!r.attempts[0][0]?.promptContext)
  assert.equal(accepted, 1)
  const uri = '/runs/' + run.id + '/context/resource%3A' + resource.id
  const docs = await Promise.all([1, 1].map(() => app.api<{ content: string; access: { source: string; authenticated: boolean } }>(uri)))
  assert.ok(docs.every(d => d.content.includes('Private report 231') && d.access.authenticated))
  assert.equal(docs.filter(d => d.access.source === 'network').length, 1)
  assert.equal(accepted, 2)
  await unlink(join(h.project, 'hold-resource.flag'))
  await waitForRun(app.api, run.id, 'succeeded')
  const snapshot = JSON.stringify(await app.api('/runs/' + run.id))
  const stream = await app.managerFetch(app.baseUrl + '/api/runs/' + run.id + '/events', { signal: AbortSignal.timeout(5000) })
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
  let events = ''
  try {
    while (!events.includes('"status":"succeeded"')) {
      const next = await reader.read()
      if (next.done) break
      events += next.value
    }
  } finally { await reader.cancel() }
  assert.equal(accepted, 2)
  assert.ok(events.includes('"source":"snapshot"'))
  assert.ok(!events.includes('Private report 231'))
  assert.ok(events.includes('resource_access') && events.includes('"loginAttempted":true'))
  for (const value of [password, session, 'csrf-fixture']) assert.ok(!(snapshot + events).includes(value))
  await assert.rejects(app.api('/runs/' + run.id + '/context/resource%3A' + resource.id + '?stage=0'))
  action = 'https://other.invalid/'
  visits.length = 0
  assert.equal((await read()).available, false)
  assert.deepEqual(visits, ['GET /login'])
  action = '/submit'
  for (body of ['<main>Signed out</main>', 'Private report<input type="password">', 'Private report ' + session, 'Private report ' + password]) {
    assert.equal((await read()).available, false)
  }
  body = '<main>Private report 231</main>'
  onTarget = async () => {
    await app.api('/config/resources/' + resource.id, 'PUT', { ...entry, fetch: false, accountId: '' })
  }
  assert.equal((await read()).available, false)

  const target = origin + '/private'
  const auto = await app.api<Account>('/config/accounts', 'POST', {
    ...draft, username: 'example@example.test', password, name: 'Auto', webLogin: { target, detailPath: '/items/' },
  })
  const linked = await app.api<Resource>('/config/resources', 'POST', {
    ...entry, value: target, accountId: auto.id, name: 'Automatic',
  })
  visits.length = 0
  await writeFile(join(h.project, 'hold-resource.flag'), '')
  await writeFile(join(h.project, 'check-private-storage.flag'), '')
  const first = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: '读取资料', approvalMode: 'auto-approve', start: true })
  await waitForRun(app.api, first.id, 'running', r => !!r.attempts[0][0]?.promptContext)
  const context = '/runs/' + first.id + '/context/'
  const url = context + 'resource%3A' + linked.id
  await app.api(context.slice(0,-1))
  assert.equal(visits.length, 0)
  const list = await app.api<{ content: string; access: { method: string } }>(url)
  assert.equal(list.access.method, 'web-login')
  assert.equal(list.content.match(/Automatic report 832/g)?.length, 1)
  const nextPage = await app.api<{ access: { source: string } }>(url + '?page=2')
  assert.equal(nextPage.access.source, 'snapshot')
  assert.deepEqual(visits, ['GET /private', 'GET /sign-in', 'GET /email-login', 'POST /sessions', 'GET /welcome', 'GET /private'])
  const refs = [...list.content.matchAll(/\[详情 (resource:[^\]]+)\]/g)]
  assert.equal(refs.length, 1)
  const detail = await app.api<{ content: string }>(context + encodeURIComponent(refs[0][1]))
  assert.equal(detail.content, 'Related comment')
  await assert.rejects(app.api(context + encodeURIComponent('resource:' + linked.id + ':detail:' + randomUUID())))
  await unlink(join(h.project, 'hold-resource.flag'))
  await waitForRun(app.api, first.id, 'succeeded')
  const output = await app.managerFetch(app.baseUrl + '/api/runs/' + first.id + '/events', { signal: AbortSignal.timeout(5000) })
  const chunks = output.body!.pipeThrough(new TextDecoderStream()).getReader()
  let history = ''
  try {
    while (!history.includes('"status":"succeeded"')) {
      const next = await chunks.read()
      if (next.done) break
      history += next.value
    }
  } finally { await chunks.cancel() }
  assert.ok(!history.includes('Automatic report 832'))
  assert.ok(history.includes('"source":"snapshot"'))
  assert.ok(history.includes('"basis":"on-demand"'))
  assert.ok(history.includes('"cacheMiss":"empty"'))
  assert.ok(history.includes('自动拒绝授权'))
  for (const value of [password, session, 'csrf-fixture', 'ready-fixture']) assert.ok(!history.includes(value))
  // Only the denied audit event may identify the key by its fixed basename.
  const key = 'workbench.sqlite.key'
  const mentions = history.split('\n').filter(line => line.includes(key))
  assert.equal(mentions.length, 1)
  const audit = JSON.parse(mentions[0].slice('data: '.length))
  assert.equal(audit.kind, 'system')
  assert.equal(audit.name, 'sensitive_access')
  assert.equal(audit.data.decision, 'deny')
  assert.deepEqual(audit.data.targets.toSorted(), ['.octoday', key])
  assert.equal(mentions[0].split(key).length, 2)
  for (const [mode, message] of [['cross', '允许范围'], ['reject', '登录未成功'], ['big', '超过'], ['overflow', '超过']]) {
    scenario = mode
    visits.length = 0
    const result = await app.api<{ available: boolean; params: { detail: string } }>('/resource-health/' + linked.id, 'POST', {})
    assert.equal(result.available, false)
    assert.ok(result.params.detail.includes(message), JSON.stringify(result))
    assert.equal(visits.filter(s => s.startsWith('POST')).length, 1)
  }
})
