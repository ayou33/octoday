import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Account } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption } from '../support.ts'

test('resource accounts page uses initial-letter avatars, multi-line notes, lightweight metadata chips, and muted action icons', { timeout: 45_000 }, async t => {
  const { app, browser } = await browserHarness(t)
  // Chinese fixture notes cover multi-line CJK note rendering under the zh-CN locale.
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

test('web login binding saves and re-edits on desktop and narrow screens', { timeout: 45000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(6000)
  await page.goto(app.baseUrl + '/#/accounts')
  await page.getByRole('button', { name: '添加账户' }).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await field('账户名称').fill('Example')
  await field('来源').fill('https://example.test')
  await chooseSelectOption(field('认证方式'), 'form')
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 740 })
    const rect = await field('表单提交地址（POST）').boundingBox()
    assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width)
  }
  assert.equal(await field('登录页地址').getAttribute('required'), null)
  assert.equal(await field('表单提交地址（POST）').getAttribute('required'), null)
  await field('目标地址（与要素 URL 一致）').fill('https://example.test/report')
  assert.equal(await field('登录后目标正文独有的文字').getAttribute('required'), null)
  await field('账号').fill('user')
  await field('密码').fill('test-only')
  await page.getByRole('button', { name: '保存账户' }).click()
  await page.getByRole('button', { name: '编辑Example' }).click()
  assert.equal(await field('密码').inputValue(), '')
  assert.equal(await field('密码').getAttribute('required'), null)
  await field('登录页地址').fill('https://example.test/changed')
  assert.notEqual(await field('密码').getAttribute('required'), null)
})
