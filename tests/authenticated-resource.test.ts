import assert from 'node:assert/strict'
import test from 'node:test'
import type { Account, Resource } from '../shared/contracts.ts'
import { sharing } from '../shared/task-context.ts'
import { authenticatedPage, releaseAuthenticatedPages } from '../server/resources/authenticated.ts'
import { authorizedDetail, loginSettings } from '../server/resources/web-login.ts'

const account: Account = { id: 'account', name: '测试账户', origin: 'https://test.invalid',
  type: 'bearer', username: '', header: 'Authorization', secretEnv: '', credentialSource: 'saved', usage: '' }
const resource: Resource = { id: 'r', name: '文档', value: 'https://test.invalid/doc', kind: 'url',
  category: '参考', prompt: '', fetch: true, accountId: account.id, projectId: 'project', critical: true }

test('Critical or manually selected authenticated resources remain on-demand; exclusion takes priority', () => {
  assert.equal(sharing(resource, { extraResourceIds: ['r'] }), 'on-demand')
  assert.equal(sharing(resource, { apiExcluded: ['r'] }), 'excluded')
  assert.equal(sharing({ ...resource, apiShare: 'excluded' }, { extraResourceIds: ['r'] }), 'excluded')
  assert.equal(sharing({ ...resource, accountId: '' }, {}), 'auto')
})

test('Snapshots isolate by attempt and respect credential rotation, revocation, expiry, and no-store', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  let calls = 0
  let token = 'initial-test-token'
  let noStore = false
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return new Response('正文 '.repeat(5000), { headers: { 'Content-Type': 'text/plain',
      'Cache-Control': noStore ? 'no-store' : 'private' } })
  })
  const attempt = {}
  const misses: (string | undefined)[] = []
  const read = (owner = attempt, page = 1) => authenticatedPage({
    owner, account, resource, page, signal: new AbortController().signal, linked: new Map(), directory: process.cwd(),
    authorize: () => { if (!token) throw new Error('revoked'); return token },
    audit: event => {
      misses.push(event.cacheMiss)
      assert.doesNotMatch(JSON.stringify(event), /test-token|正文/)
    },
  })
  await read()
  assert.equal((await read(attempt, 2)).access.source, 'snapshot')
  await read({})
  assert.equal(calls, 2)
  token = 'rotated-test-token'
  await read()
  assert.equal(calls, 3)
  token = ''
  await assert.rejects(read(), /revoked/)
  token = 'rotated-test-token'
  await read()
  assert.equal(calls, 4)
  now += 300001
  await read()
  assert.equal(calls, 5)
  releaseAuthenticatedPages(attempt)
  noStore = true
  await read()
  await read()
  assert.equal(calls, 7)
  assert.deepEqual(misses, ['empty', undefined, 'empty', 'changed', undefined, 'empty', 'expired', 'empty', 'policy'])
})

test('Linked details require an explicitly authorized same-origin read-only path and a single record ID', () => {
  const form: Account = { ...account, type: 'form', username: 'test',
    webLogin: { login: '', submit: '', marker: '', target: resource.value, detailPath: '/items/' } }
  loginSettings(form)
  assert.equal(authorizedDetail(form, new URL('/items/123', account.origin)), true)
  for (const path of ['/items/123?', '/items/123#', '/items/123/delete', '/items/../123', '//other.invalid/items/123']) {
    assert.equal(authorizedDetail(form, new URL(path, account.origin)), false)
  }
  assert.throws(() => loginSettings({ ...form, webLogin: { ...form.webLogin!, detailPath: '/delete/' } }))
})
