import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Account } from '../../shared/contracts.ts'
import { browserHarness, chooseSelectOption, selectMenu } from '../support.ts'

test('browser-login accounts can configure restricted rules under synthetic admission and stay stable on desktop and narrow screens', { timeout: 60000 }, async t => {
  const { app, browser } = await browserHarness(t, {
    env: () => ({ OCTODAY_BROWSER_LOGIN: 'synthetic', OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS: '1200' }),
    preload: new URL('../fixtures/web-login-browser.ts', import.meta.url),
  })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(8000)
  await page.goto(app.baseUrl + '/#/accounts')
  await page.getByRole('heading', { name: 'HTTP 资源账户', exact: true }).waitFor()
  await page.getByRole('button', { name: '添加账户' }).click()
  await page.locator('[data-browser-list]').waitFor()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await field('账户名称').fill('W02 Browser')
  await field('来源').fill('https://login.example.test')
  await chooseSelectOption(field('认证方式'), 'browser')
  await page.getByText(/合成验证模式/).first().waitFor()
  await field('目标地址（与要素 URL 一致）').fill('https://login.example.test/report')
  await field('登录页地址').fill('https://login.example.test/app?mode=ok')
  await field('登录后目标正文独有的文字').fill('W02-REPORT-947')
  await field('账号').fill('w02-user@example.test')
  await field('密码').fill('W02-SYNTH-PASS-7b2d')
  await page.getByText('可选声明式规则').click()
  await field('账号输入框 name（可选）').fill('account')
  await field('密码输入框 name（可选）').fill('pass2')
  await field('提交按钮文字（可选）').fill('Sign in B')
  await field('正文区域选择器（可选）').fill('#content')
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 820 })
    for (const name of ['账号输入框 name（可选）', '正文区域选择器（可选）', '密码']) {
      const rect = await field(name).boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width, `${name} overflow at ${width}`)
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('button', { name: '保存账户' }).click()
  const row = page.locator('.account-row').filter({ hasText: 'W02 Browser' })
  await row.waitFor()
  assert.ok((await row.locator('.account-meta-chip').allTextContents()).includes('网页登录（本机浏览器）'))
  const saved = (await app.api<{ accounts: Account[] }>('/catalog')).accounts.find(account => account.name === 'W02 Browser')
  assert.ok(saved?.webLogin?.rules?.contentSelector === '#content')
  assert.equal(saved?.webLogin?.rules?.submitText, 'Sign in B')
  await page.getByRole('button', { name: '编辑W02 Browser' }).click()
  await page.getByText('可选声明式规则').click()
  assert.equal(await field('密码').inputValue(), '')
  assert.equal(await field('密码').getAttribute('required'), null)
  assert.ok(await page.getByRole('button', { name: '测试登录' }).isEnabled())
  await field('正文区域选择器（可选）').fill('#decoy')
  assert.notEqual(await field('密码').getAttribute('required'), null)
})

test('default instance shows local browser discovery results but disables the browser login option', { timeout: 45000 }, async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(6000)
  await page.goto(app.baseUrl + '/#/accounts')
  await page.getByRole('button', { name: '添加账户' }).click()
  await page.locator('[data-browser-list]').waitFor()
  await page.getByText(/本机浏览器自动登录尚未开放/).first().waitFor()
  const auth = page.getByRole('combobox', { name: '认证方式', exact: true })
  await auth.click()
  const option = selectMenu(auth).locator('[role="option"][data-value="browser"]')
  assert.equal(await option.isDisabled(), true)
  await page.keyboard.press('Escape')
  const text = await page.locator('[data-browser-list]').innerText()
  if (!text.includes('Chrome') && !text.includes('Edge')) assert.match(text, /未检测到本机 Chrome 或 Edge/)
})
