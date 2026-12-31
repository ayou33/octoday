import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { test } from 'node:test'
import type { Iteration, Project, Resource, Run } from '../../shared/contracts.ts'
import { browserHarness, waitForRun } from '../support.ts'

test('Collaboration knowledge summary, duplicate-source warning, isolation between two collaborators, and external source boundaries', { timeout: 45_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '协作知识项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '协作知识迭代' })
  const resource = (fields: Partial<Resource>) => app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, kind: 'text', category: '需求', prompt: '', fetch: false, accountId: '', ...fields,
  })
  const existing = await resource({ name: '已有规则', iterationId: iteration.id, value: '共享规则内容' })
  const privateProject = await resource({ name: '私有名称XYZ', value: '私有正文XYZ', apiShare: 'excluded' })
  await app.api('/experiences/remember', 'POST', { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '私有记忆XYZ' })
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = (probe.address() as { port: number }).port
  probe.close()
  await once(probe, 'close')
  const action = (name: string, body: Record<string, unknown> = {}) => app.api<{ link: string; token: string; taskId: string }>(
    '/collaboration/' + name, 'POST', { iterationId: iteration.id, ...body })
  await action('start', { host: '127.0.0.1', port, dns: '' })
  await action('open', { title: '协作知识开放迭代', description: '对外说明' })
  const inviteA = (await action('invite')).link
  const inviteB = (await action('invite')).link

  // Guest and owner pages run under zh-CN; selectors and expected strings follow the localized Chinese UI, and Chinese fixture values are persisted user content.
  async function submit(invite: string, name: string, title: string, description: string) {
    const context = await browser.newContext({ locale: 'zh-CN', ignoreHTTPSErrors: true, viewport: { width: 390, height: 820 } })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    await page.goto(invite)
    await page.getByLabel('称呼').fill(name)
    await page.getByText('确认进入').click()
    await page.getByLabel('标题').fill(title)
    await page.getByLabel('详细描述').fill(description)
    await page.getByText('提交请求').click()
    await page.getByText(title).first().waitFor()
    return { context, page, title, description }
  }
  const alice = await submit(inviteA, '协作者甲', '甲的需求', '共享规则内容')
  const bob = await submit(inviteB, '协作者乙', '乙的需求', '乙的私有描述')
  t.after(async () => { await alice.context.close(); await bob.context.close() })
  assert.ok(!(await bob.page.locator('body').innerText()).includes('甲的需求'))
  assert.ok(!(await alice.page.locator('body').innerText()).includes('乙的需求'))
  assert.doesNotMatch(await alice.page.locator('body').innerText(), /私有名称XYZ|私有正文XYZ|私有记忆XYZ/)
  assert.doesNotMatch(await bob.page.locator('body').innerText(), /私有名称XYZ|私有正文XYZ|私有记忆XYZ/)
  const pending = await app.api<{ id: string; title: string }[]>('/collaboration/pending')
  const requestA = pending.find(item => item.title === '甲的需求')!
  const requestB = pending.find(item => item.title === '乙的需求')!
  assert.ok(requestA && requestB)
  const crossStatus = await bob.page.evaluate(async id => (await fetch('/collab-api/requests/' + encodeURIComponent(id))).status, requestA.id)
  assert.notEqual(crossStatus, 200)

  const owner = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  owner.setDefaultTimeout(10_000)
  await owner.goto(`${app.baseUrl}/#/projects/${project.id}/iterations/${iteration.id}?collaboration=requests`)
  await owner.locator('.recent-task-row').filter({ hasText: '甲的需求' }).click()
  const dialog = owner.getByRole('dialog', { name: '甲的需求' })
  await dialog.getByLabel('转为任务（未开始）').check()
  await dialog.getByLabel('保存为迭代要素').check()
  await dialog.getByText(/知识范围 · 项目继承 1 · 当期 1/).waitFor()
  assert.ok(await dialog.getByText(/已有相同内容的要素「已有规则」/).isVisible())
  const existingLink = dialog.getByRole('link', { name: '查看原要素' })
  assert.match(await existingLink.getAttribute('href') ?? '', new RegExp('resource=' + existing.id))
  await dialog.getByRole('button', { name: '移除重复项' }).click()
  assert.equal(await dialog.locator('.collab-fieldset').count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '预览处理结果', exact: true }).isEnabled(), true, 'task remains valid after removing last duplicate')
  await dialog.getByLabel('转为任务（未开始）').uncheck()
  assert.equal(await dialog.getByRole('button', { name: '预览处理结果', exact: true }).isDisabled(), true, 'empty collect-only request cannot be submitted')
  await dialog.getByLabel('保存为迭代要素').uncheck()
  await owner.keyboard.press('Escape')

  const preview = await action('preview', {
    requestId: requestA.id, version: 1,
    task: { goal: '共享规则内容', engineId: 'cursor-default', skills: [], instructions: [], includeAttachmentIds: [], append: false, readOnly: false },
    elements: [{ name: '外部规则来源', category: '需求', kind: 'text', value: '共享规则内容', apiShare: 'excluded' }],
  })
  const { taskId } = await action('commit', { token: preview.token, externalNote: '', internalNote: '内部说明XYZ' })
  await app.api(`/runs/${taskId}/start`, 'POST', {})
  const finished = await waitForRun(app.api, taskId, 'succeeded')
  assert.equal(finished.goal, '共享规则内容')
  const savedResource = (await app.api<{ resources: Resource[] }>('/catalog')).resources.find(item => item.name === '外部规则来源')
  assert.ok(savedResource)
  const source = await app.api<{ id: string }>('/collaboration/source?taskId=' + taskId)
  assert.equal(source.id, requestA.id)
  const snapshot = await app.api<{ revision: number }>('/collaboration/snapshot?requestId=' + requestA.id)
  await action('progress', { requestId: requestA.id, revision: snapshot.revision, action: 'deliver', note: '公开交付说明', operation: crypto.randomUUID() })
  await alice.page.getByRole('button', { name: '刷新' }).click()
  await alice.page.getByText('公开交付说明', { exact: true }).waitFor()
  const aliceBody = await alice.page.locator('body').innerText()
  assert.doesNotMatch(aliceBody, /内部说明XYZ|私有名称XYZ|私有正文XYZ|私有记忆XYZ/)
  await bob.page.getByRole('button', { name: '刷新' }).click()
  assert.ok(!(await bob.page.locator('body').innerText()).includes('公开交付说明'))
  assert.equal(await bob.page.getByText('乙的需求').first().isVisible(), true)
  assert.equal((await app.api<Run>(`/runs/${taskId}`)).status, 'succeeded')
})

test('Viewing the original resource from collaboration opens the iteration resource editor; removing the last duplicate allows continuing and restores the draft', { timeout: 40_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const project = await app.api<Project>('/config/projects', 'POST', { name: '定位项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '定位迭代' })
  const existing = await app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, iterationId: iteration.id, name: '已有迭代规则', category: '需求', kind: 'text',
    value: '共享规则内容', prompt: '', fetch: false, accountId: '',
  })
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = (probe.address() as { port: number }).port
  probe.close()
  await once(probe, 'close')
  const action = (name: string, body: Record<string, unknown> = {}) => app.api<{ link: string }>(
    '/collaboration/' + name, 'POST', { iterationId: iteration.id, ...body })
  await action('start', { host: '127.0.0.1', port, dns: '' })
  await action('open', { title: '定位开放迭代', description: '' })
  const invite = (await action('invite')).link
  const guest = await browser.newPage({ locale: 'zh-CN', ignoreHTTPSErrors: true, viewport: { width: 390, height: 820 } })
  guest.setDefaultTimeout(8000)
  await guest.goto(invite)
  await guest.getByLabel('称呼').fill('定位协作者')
  await guest.getByText('确认进入').click()
  await guest.getByLabel('标题').fill('需要定位的请求')
  await guest.getByLabel('详细描述').fill('共享规则内容')
  await guest.getByText('提交请求').click()
  await guest.getByText('需要定位的请求').first().waitFor()
  const request = (await app.api<{ id: string; title: string }[]>('/collaboration/pending')).find(item => item.title === '需要定位的请求')!
  const owner = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  owner.setDefaultTimeout(10_000)
  const requestUrl = `${app.baseUrl}/#/projects/${project.id}/iterations/${iteration.id}?collaboration=requests&request=${request.id}`
  await owner.goto(requestUrl)
  const dialog = owner.getByRole('dialog', { name: '需要定位的请求' })
  await dialog.getByLabel('转为任务（未开始）').check()
  await dialog.getByLabel('保存为迭代要素').check()
  const link = dialog.getByRole('link', { name: '查看原要素' })
  await link.waitFor()
  await link.click()
  await owner.waitForURL(url => url.hash.includes(`/projects/${project.id}/iterations/${iteration.id}?section=elements&resource=${existing.id}`))
  const editor = owner.getByRole('dialog', { name: '编辑要素', exact: true })
  await editor.waitFor()
  assert.equal(await editor.getByLabel('文本', { exact: true }).inputValue(), '共享规则内容')
  await editor.getByRole('button', { name: /关闭/ }).click()

  await owner.goto(requestUrl)
  const reopened = owner.getByRole('dialog', { name: '需要定位的请求' })
  await reopened.getByLabel('转为任务（未开始）').check()
  await reopened.getByLabel('保存为迭代要素').check()
  await reopened.getByRole('button', { name: '移除重复项' }).click()
  assert.equal(await reopened.locator('.collab-fieldset').count(), 0)
  const preview = reopened.getByRole('button', { name: '预览处理结果', exact: true })
  assert.equal(await preview.isEnabled(), true)
  await reopened.getByRole('button', { name: '新增要素', exact: true }).click()
  assert.equal(await reopened.locator('.collab-fieldset').count(), 1)
  assert.equal(await preview.isEnabled(), true)
  await owner.setViewportSize({ width: 390, height: 820 })
  assert.ok(await reopened.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await owner.reload()
  const reloaded = owner.getByRole('dialog', { name: '需要定位的请求' })
  await reloaded.getByRole('button', { name: '恢复本版本草稿', exact: true }).click()
  await reloaded.locator('.collab-fieldset').first().waitFor()
  assert.equal(await reloaded.getByLabel('转为任务（未开始）').isChecked(), true)
  assert.equal(await reloaded.getByLabel('保存为迭代要素').isChecked(), true)
  assert.equal(await reloaded.getByRole('button', { name: '预览处理结果', exact: true }).isEnabled(), true)
})
