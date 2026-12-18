import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Account } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

test('资源账户页使用首字母徽标、多行说明、轻量元数据标签并弱化操作图标', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const longNotes = 'tower 是用来记录 issue 的。说明读取时保留 46288 以前的内容，每次最多读取 10 条，并保留来源链接和更新时间。'
  await app.api<Account>('/config/accounts', 'POST', {
    name: 'tower', origin: 'https://tower.im', type: 'basic', credentialSource: 'saved', username: 'qa', header: '', usage: longNotes, password: 'fixture-password',
  })
  await app.api<Account>('/config/accounts', 'POST', {
    name: 'API 文档', origin: 'https://docs.example.invalid', type: 'bearer', credentialSource: 'environment', secretEnv: 'DOCS_TOKEN', username: '', header: '', usage: '',
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/accounts`)
  await page.getByRole('heading', { name: 'HTTP 资源账户', exact: true }).waitFor()

  const tower = page.locator('.account-row').filter({ hasText: 'tower' })
  const docs = page.locator('.account-row').filter({ hasText: 'API 文档' })
  await tower.waitFor()
  assert.equal((await tower.locator('.account-avatar').textContent())?.trim(), 'T')
  assert.equal(await page.locator('.section-icon').count(), 1)
  const origin = tower.locator('a.account-origin')
  assert.equal(await origin.getAttribute('href'), 'https://tower.im')
  assert.equal(await origin.getAttribute('target'), '_blank')
  assert.equal(await origin.getAttribute('rel'), 'noreferrer')
  assert.equal(await origin.textContent(), 'https://tower.im')
  const chips = tower.locator('.account-meta-chip')
  assert.deepEqual(await chips.allTextContents(), ['账号密码', '本机保存'])
  const docsChips = docs.locator('.account-meta-chip')
  assert.deepEqual(await docsChips.allTextContents(), ['Bearer Token', '环境变量 DOCS_TOKEN'])
  assert.notEqual(await chips.first().evaluate(el => getComputedStyle(el).backgroundColor),
    await origin.evaluate(el => getComputedStyle(el).backgroundColor))

  const notes = tower.locator('.account-notes')
  assert.equal(await notes.getAttribute('title'), longNotes)
  assert.equal(await notes.textContent(), longNotes)
  assert.ok(!(await tower.innerText()).includes('说明 ·'))
  assert.equal(await notes.evaluate(el => getComputedStyle(el).getPropertyValue('-webkit-line-clamp')), '3')

  const edit = tower.getByRole('button', { name: '编辑tower', exact: true })
  const remove = tower.getByRole('button', { name: '删除tower', exact: true })
  assert.ok((await remove.getAttribute('class'))?.includes('danger-icon'))
  assert.ok(Number(await edit.evaluate(el => getComputedStyle(el).opacity)) < 0.65)
  await tower.hover()
  await edit.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  assert.equal(Number(await edit.evaluate(el => getComputedStyle(el).opacity)), 1)
  assert.deepEqual(errors, [])
})
