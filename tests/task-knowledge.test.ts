import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resourceIndex } from '../shared/resource-index.ts'
import { reviewSuggestions } from '../shared/review-suggestions.ts'
import { indexedResource } from '../server/resources/knowledge.ts'
import { cacheOwner, resolveResource } from '../server/resources/index.ts'
import type { Account, Resource } from '../shared/contracts.ts'

const resource: Resource = { id: 'doc', projectId: 'p', name: '文档', category: '需求', kind: 'url',
  value: 'https://example.invalid/doc', accountId: 'account', fetch: true, prompt: '' }

test('Classify by source line number; content, project, and account changes isolate cache', () => {
  const text = '# 奖励\r\n\r\n必须刷新余额\nGET /balance\n未开始状态\n验收条件\n待确认项'
  const items = resourceIndex(text)
  assert.deepEqual(items.map(row => row.kind), ['章节', '规则', '接口', '状态', '验收', '待确认'])
  assert.deepEqual(items[1], { line: 3, section: '奖励', text: '必须刷新余额', kind: '规则' })
  const owner = {}
  const first = indexedResource(owner, resource, text)
  assert.equal(indexedResource(owner, resource, text), first)
  assert.notEqual(indexedResource(owner, resource, text + '更新'), first)
  assert.notEqual(indexedResource(owner, { ...resource, projectId: 'q' }, text), first)
  assert.notEqual(indexedResource(owner, { ...resource, accountId: 'b' }, text), first)
  assert.notEqual(indexedResource({}, resource, text), first)
})

test('Web cache re-authenticates, 304 reuses redacted content, and does not reuse on credential change, expiry, or no-store', async t => {
  const account: Account = { id: 'account', name: '资料', type: 'header', header: 'X-Token', origin: 'https://example.invalid',
    credentialSource: 'saved', username: '', secretEnv: '', usage: '' }
  const owner = {}
  const requests: (string | null)[] = []
  let secret = 'secret-v1'
  let status = 200
  let noStore = false
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    requests.push(new Headers(init.headers).get('if-none-match'))
    return new Response(status === 200 ? '内容 ' + secret : null, { status, headers: {
      'Content-Type': 'text/plain', ETag: '"v1"', 'Cache-Control': noStore ? 'no-store' : 'private',
    } })
  })
  const read = () => resolveResource(resource, [account], '.', AbortSignal.timeout(1000), () => secret, owner)
  assert.equal((await read()).content, '内容 [REDACTED]')
  status = 304
  assert.equal((await read()).content, '内容 [REDACTED]')
  status = 200
  secret = 'secret-v2'
  await read()
  status = 403
  const denied = await read()
  assert.match(denied.readError ?? '', /403/)
  assert.equal(denied.content, resource.value)
  assert.doesNotMatch(JSON.stringify(denied), /secret-v2|REDACTED/)
  status = 200
  noStore = true
  assert.equal(cacheOwner(owner, await read()), undefined)
  await read()
  assert.deepEqual(requests, [null, '"v1"', null, '"v1"', null, null])
})

test('Acceptance drafts distinguish source text from suggestions, filter adopted content, and keep negations', () => {
  const items = reviewSuggestions('1. 支持抽奖\n2. 不得重复扣款。支持抽奖', { output: '余额及时刷新' }, [{ text: '支持抽奖' }])
  assert.deepEqual(items.filter(item => item.source === '原文').map(item => item.text), ['余额及时刷新', '不得重复扣款'])
  assert.ok(items.some(item => item.source === '建议' && item.text.includes('重复提交')))
  assert.ok(reviewSuggestions('只分析抽奖接口', undefined, []).every(item => item.source === '原文'))
  assert.deepEqual(reviewSuggestions('', undefined, []), [])
})
