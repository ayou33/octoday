import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loginAddress } from '../server/resources/login-address.ts'

const signal = new AbortController().signal
const host = 'reports.example.com'
const system = (...values: string[]) => async () =>
  values.map(address => ({ address, family: address.includes(':') ? 6 : 4 }))

test('only a pure proxy range on a public domain invokes encrypted DNS', async () => {
  const calls: string[] = []
  const resolve = async (name: string) => { calls.push(name); return ['93.184.216.34'] }
  assert.deepEqual(await loginAddress(host, signal, resolve, system('198.18.0.1', '198.19.255.254')),
    { address: '93.184.216.34', family: 4 })
  assert.equal((await loginAddress(host, signal, resolve, system('8.8.8.8'))).address, '8.8.8.8')
  for (const ips of [['127.0.0.1'], ['::ffff:10.0.0.1'], ['198.18.0.1', '8.8.8.8'], ['198.18.1.1', '::1']]) {
    await assert.rejects(loginAddress(host, signal, resolve, system(...ips)), { errorCode: 'web_login_address' })
  }
  for (const name of ['localhost', 'server.local', '198.18.1.1']) {
    await assert.rejects(loginAddress(name, signal, resolve, system('198.18.1.1')), { errorCode: 'web_login_address' })
  }
  await assert.rejects(loginAddress(host, signal, resolve, system()), { errorCode: 'web_login_dns' })
  assert.deepEqual(calls, [host])
})

test('proxy lookup fails closed on invalid, private, mixed and synthetic responses', async () => {
  for (const answer of [[], ['invalid'], ['198.19.0.1'], ['169.254.169.254'], ['8.8.8.8', '10.0.0.1']]) {
    await assert.rejects(loginAddress(host, signal, async () => answer, system('198.18.1.1')),
      { errorCode: 'web_login_proxy' })
  }
  await assert.rejects(loginAddress(host, signal, async () => { throw new Error('transport') }, system('198.18.1.1')),
    { errorCode: 'web_login_proxy' })
})
