import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserHarness } from '../support.ts'

test('workspace groups collapse independently and narrow screens show the current entry when opening a subpage directly', async t => {
  const { app, browser } = await browserHarness(t)
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 640 } })
  await page.goto(app.baseUrl + '/#/projects')
  const nav = page.getByRole('navigation', { name: '工作区' })
  const execution = nav.getByRole('button', { name: '执行配置' })
  const system = nav.getByRole('button', { name: '系统设置' })
  assert.equal(await execution.getAttribute('aria-expanded'), 'false')
  assert.equal(await system.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await nav.getByRole('link').allTextContents(), ['项目与迭代', '任务记录', '计划', '记忆与学习', '帮助', '关于'])
  const support = nav.getByRole('link', { name: '帮助' })
  const position = await support.boundingBox()
  await execution.click()
  await system.click()
  assert.deepEqual(await nav.getByRole('group', { name: '执行配置' }).getByRole('link').allTextContents(),
    ['引擎与 API', '资源账户', '流水线模板', '指令与技能', '提示词'])
  assert.deepEqual(await nav.getByRole('group', { name: '系统设置' }).getByRole('link').allTextContents(), ['偏好设置', '存储', '协作'])
  assert.deepEqual(await support.boundingBox(), position)
  await system.click()
  assert.equal(await execution.getAttribute('aria-expanded'), 'true')
  await page.goto(app.baseUrl + '/#/about')
  const aboutCard = page.locator('.about-card').first()
  await aboutCard.waitFor()
  assert.ok(await aboutCard.evaluate(card => {
    const main = document.querySelector('.main-content')!
    const style = getComputedStyle(main)
    const expected = main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    return Math.abs(card.getBoundingClientRect().width - expected) < 2
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['storage', 'prompts', 'about', 'projects']) {
    await page.goto(app.baseUrl + '/#/' + path)
    const current = nav.locator('a[aria-current="page"][href="#/' + path + '"]')
    await current.waitFor()
    const box = await current.boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, path)
    assert.ok((await nav.boundingBox())!.height < 50)
  }
})
