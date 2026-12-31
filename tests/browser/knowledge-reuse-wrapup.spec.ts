import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Iteration, Project, Resource, Run } from '../../shared/contracts.ts'
import type { ProjectExperience } from '../../shared/project-experiences.ts'
import { browserHarness, waitForRun } from '../support.ts'

// Pages run under zh-CN unless explicitly testing English. Chinese selectors, fixture facts, and expected Chinese UI output below verify localization coverage.

type App = Awaited<ReturnType<typeof browserHarness>>['app']

async function actualPrompt(baseUrl: string, managerFetch: (url: string, init?: RequestInit) => Promise<Response>, runId: string) {
  const response = await managerFetch(`${baseUrl}/api/runs/${encodeURIComponent(runId)}/events?scope=context&stage=0&attempt=1`)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let payload = ''
  while (!payload.includes('event: ready')) {
    const chunk = await reader.read()
    if (chunk.done) break
    payload += decoder.decode(chunk.value, { stream: true })
  }
  await reader.cancel()
  const inputs = payload.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .filter(event => event.kind === 'input')
  return String(inputs.at(-1)?.data?.text ?? '')
}

async function startWithSupplement(app: App, projectId: string, iterationId: string, goal: string, supplement: string) {
  const run = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId, iterationId, engineId: 'cursor-default',
    goal: goal + '\nFIXTURE_PROGRESS_HOLD', start: true,
  })
  await waitForRun(app.api, run.id, 'running', current => !!current.attempts?.[0]?.[0]?.sessionId)
  let sent = false
  for (let attempt = 0; attempt < 16 && !sent; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250))
    try {
      await app.api(`/runs/${run.id}/followup`, 'POST', { text: supplement })
      sent = true
    } catch { /* wait for the running fixture turn to accept a supplement */ }
  }
  assert.ok(sent, 'supplement accepted by running fixture turn')
  const finished = await waitForRun(app.api, run.id, 'succeeded')
  assert.equal(finished.status, 'succeeded', finished.error)
  return finished
}

function scopeOf(item: ProjectExperience) {
  return !item.projectId ? 'global' : item.iterationId ? 'iteration' : 'project'
}

test('K19 wrap-up: an incompatible suggestion update to a project preference is rejected, the original entry stays unchanged, and the UI offers an alternative save or explanation', { timeout: 75_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '不兼容更新项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '退款迭代' })
  const preferenceText = '退款以支付成功时间起算'
  await app.api('/experiences/remember', 'POST', {
    origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: preferenceText,
  })
  const initial = (await app.api<ProjectExperience[]>(`/project-experiences/${project.id}`))
    .find(item => item.text === preferenceText)!
  assert.equal(initial.status, 'active')
  assert.equal(initial.knowledge, 'preference')
  assert.equal(scopeOf(initial), 'project')

  const supplement = '本迭代退款以支付成功时间起算，期限为 14 天'
  const a = await startWithSupplement(app, project.id, iteration.id, '核对退款期限', supplement)
  assert.equal(a.status, 'succeeded', a.error)
  const b = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '核对退款期限', start: true,
  })
  assert.equal((await waitForRun(app.api, b.id, 'succeeded')).status, 'succeeded')

  const suggestions = await app.api<{ suggestions: Array<{
    fingerprint: string; text: string; iterationId?: string; knowledge: string; applicability: string
    existing?: { id: string; revision: number; status: string; iterationId?: string }
  }> }>(`/runs/${b.id}/knowledge-suggestions`)
  const suggestion = suggestions.suggestions.find(item => item.text === supplement)
  assert.ok(suggestion, 'iteration-scoped business fact suggestion is surfaced')
  assert.equal(suggestion.knowledge, 'fact')
  assert.equal(suggestion.applicability, 'iteration')

  const errors: string[] = []
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15_000)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${b.id}`)
  const panel = page.getByRole('region', { name: '复用建议', exact: true })
  await panel.getByText(supplement, { exact: true }).waitFor()
  const article = panel.locator('.knowledge-suggestion').filter({ hasText: supplement })
  const updateButton = article.getByRole('button', { name: '更新已有知识', exact: true })
  const offeredUpdate = await updateButton.count() > 0 && await updateButton.isEnabled()

  // 390px narrow viewport: the panel and actions do not overflow and stay readable after the error/rejection path.
  await page.setViewportSize({ width: 390, height: 844 })
  await article.waitFor()
  const action = offeredUpdate ? updateButton : article.locator('.knowledge-suggestion-actions').getByRole('button').first()
  const actionBox = await action.boundingBox()
  assert.ok(actionBox && actionBox.x >= 0 && actionBox.x + actionBox.width <= 391, 'primary suggestion action stays inside 390px viewport')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), '390px narrow screen has no horizontal overflow')

  // The English narrow viewport checks the same panel copy so newly added actions are not left untranslated in Chinese.
  const enPage = await browser.newPage({ locale: 'en-US', viewport: { width: 390, height: 844 } })
  enPage.setDefaultTimeout(15_000)
  const enErrors: string[] = []
  enPage.on('pageerror', error => enErrors.push(error.message))
  await enPage.goto(`${app.baseUrl}/#/runs/${b.id}`)
  const enPanel = enPage.getByRole('region', { name: 'Reuse suggestions', exact: true })
  await enPanel.getByText(supplement, { exact: true }).waitFor()
  const enButtons = await enPanel.getByRole('button').allInnerTexts()
  assert.ok(enButtons.length > 0)
  assert.ok(enButtons.every(label => !/[\u4e00-\u9fff]/.test(label)), 'English suggestion actions stay localized')
  assert.ok(await enPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'English 390px panel has no horizontal overflow')
  assert.deepEqual(enErrors, [])
  await enPage.close()

  // Explicitly widening the scope requires a second confirmation; canceling does not write project-wide knowledge.
  const widen = article.getByRole('button', { name: '保存为项目知识', exact: true })
  if (await widen.count() > 0) {
    await widen.click()
    const widenDialog = page.getByRole('dialog')
    await widenDialog.waitFor()
    assert.match(await widenDialog.innerText(), /改为项目通用知识|其他迭代/)
    assert.ok(await widenDialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    await widenDialog.getByRole('button', { name: '取消', exact: true }).click()
    await widenDialog.waitFor({ state: 'detached' })
  }

  if (offeredUpdate) {
    await updateButton.click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    const response = page.waitForResponse(item => item.url().includes('/api/knowledge-suggestions/action')
      && item.request().method() === 'POST', { timeout: 5000 }).catch(() => undefined)
    await dialog.getByRole('button', { name: '更新已有知识', exact: true }).click()
    await response
    await page.waitForFunction(() => {
      const dialogNode = document.querySelector('[role="dialog"]')
      if (!dialogNode) return true
      const suggestions = document.querySelector('.knowledge-suggestions')?.textContent ?? ''
      return !!document.querySelector('.error-line') || /不能|无法|不兼容|另存|保留/.test(suggestions)
    }, { timeout: 5000 }).catch(() => undefined)
  }

  const addedAfterUi = (await app.api<ProjectExperience[]>(`/project-experiences/${project.id}`))
    .filter(item => item.id !== initial.id && item.text === supplement)
  const dialogTexts = await page.getByRole('dialog').allInnerTexts().catch(() => [])
  const feedbackText = [(await panel.innerText().catch(() => '')), ...dialogTexts].join('\n')
  const buttonLabels = await article.count()
    ? await article.getByRole('button').allInnerTexts() : []
  const alternativeLabels = buttonLabels.filter(label => !/^(更新已有知识|仅本次有效|忽略建议)$/.test(label.trim())
    && /另存|保存到待确认|待确认知识|待确认事实|仅用于当前迭代|保存为迭代|保存到当前迭代|复制到当前迭代/.test(label))
  const hasExplanation = /不能直接|无法直接|不兼容|不能覆盖|不可覆盖|不能更新|不可更新|不能合并|无法合并|保留原|类型不同|范围不同|仅可另存/.test(feedbackText)
  assert.ok(alternativeLabels.length > 0 || hasExplanation || addedAfterUi.length > 0,
    'incompatible update either offers an alternative save or explains why it cannot merge')

  const assertPreserved = async () => {
    const entries = await app.api<ProjectExperience[]>(`/project-experiences/${project.id}`)
    const original = entries.find(item => item.id === initial.id)!
    assert.equal(original.text, preferenceText, 'original project preference text is preserved')
    assert.equal(original.status, 'active', 'original preference remains active')
    assert.equal(original.knowledge, 'preference', 'original preference type is preserved')
    assert.equal(scopeOf(original), 'project', 'original preference scope is preserved')
    assert.equal(original.revision, initial.revision, 'rejected incompatible update does not bump the original revision')
    const added = entries.filter(item => item.id !== initial.id && item.text === supplement)
    for (const item of added) {
      assert.equal(item.status, 'pending', 'iteration-limited business fact cannot become active knowledge directly')
      assert.equal(item.knowledge, 'fact')
      assert.equal(item.iterationId, iteration.id, 'alternative save keeps the iteration scope')
    }
    return added
  }
  await assertPreserved()

  // Even when the UI hides the update entry, the server must independently reject incompatible updates.
  if (!offeredUpdate) {
    try {
      await app.api('/knowledge-suggestions/action', 'POST', {
        action: 'update_existing', fingerprint: suggestion.fingerprint, projectId: project.id,
        ...(suggestion.iterationId ? { iterationId: suggestion.iterationId } : {}), runId: b.id,
        expectedExistingId: initial.id, expectedRevision: initial.revision,
        expectedExistingStatus: initial.status, expectedExistingIterationId: initial.iterationId ?? null,
      })
    } catch { /* expected rejection or closed suggestion */ }
    await assertPreserved()
  }

  assert.equal(await page.getByText('已更新已有知识', { exact: true }).count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
  assert.deepEqual(errors, [])
})

test('K19 wrap-up: a suggested pending business fact does not enter task context before confirmation and applies only in the correct iteration after confirmation', { timeout: 75_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  await app.api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '待确认事实项目', directory: h.project })
  const iteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '退款迭代' })
  const otherIteration = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '登录迭代' })
  const supplement = '本迭代退款以支付成功时间起算，期限为 14 天'
  const a = await startWithSupplement(app, project.id, iteration.id, '核对退款期限', supplement)
  assert.equal(a.status, 'succeeded', a.error)
  const b = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '核对退款期限', start: true,
  })
  assert.equal((await waitForRun(app.api, b.id, 'succeeded')).status, 'succeeded')

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.baseUrl}/#/runs/${b.id}`)
  const panel = page.getByRole('region', { name: '复用建议', exact: true })
  await panel.getByText(supplement, { exact: true }).waitFor()
  const article = panel.locator('.knowledge-suggestion').filter({ hasText: supplement })
  const responded = page.waitForResponse(item => item.url().includes('/api/knowledge-suggestions/action')
    && item.request().method() === 'POST')
  await article.getByRole('button', { name: '仅用于当前迭代', exact: true }).click()
  assert.equal((await responded).status(), 200)
  const receipt = panel.locator('.memory-receipt')
  await receipt.waitFor()
  assert.match(await receipt.innerText(), /已保存到迭代/)
  assert.match(await receipt.innerText(), /待确认/)

  const saved = (await app.api<ProjectExperience[]>(`/project-experiences/${project.id}`))
    .find(item => item.text === supplement)!
  assert.equal(saved.status, 'pending')
  assert.equal(saved.knowledge, 'fact')
  assert.equal(saved.iterationId, iteration.id)
  assert.equal(scopeOf(saved), 'iteration')

  // While pending, a new independent task with only a goal does not include this fact in the submitted content.
  const before = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '核对退款期限', start: true,
  })
  const beforeDone = await waitForRun(app.api, before.id, 'succeeded')
  assert.ok(!(beforeDone.attempts[0]?.[0]?.projectExperiences ?? []).some(item => item.id === saved.id),
    'pending business fact is not injected as active knowledge')
  assert.doesNotMatch(await actualPrompt(app.baseUrl, app.managerFetch, before.id), new RegExp(supplement),
    'pending business fact does not enter the actual submitted prompt')

  // After converting to a pending resource and explicitly confirming, it is reused only in its iteration.
  const draft = await app.api<{ id: string; iterationId?: string; status: string }>(`/experiences/${saved.id}/fact`, 'POST', {
    revision: saved.revision, name: '退款起算规则', factKey: 'refund.start', text: supplement,
  })
  assert.equal(draft.status, 'pending')
  assert.equal(draft.iterationId, iteration.id)
  const catalog = await app.api<{ resources: Resource[] }>('/catalog')
  const resource = catalog.resources.find(item => item.id === draft.id)!
  assert.equal(resource.factStatus, 'pending')
  await app.api(`/config/resources/${draft.id}`, 'PUT', { ...resource, factStatus: 'confirmed' })

  const confirmed = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    engineId: 'cursor-default', goal: '核对退款期限', start: true,
  })
  const confirmedDone = await waitForRun(app.api, confirmed.id, 'succeeded')
  assert.match(await actualPrompt(app.baseUrl, app.managerFetch, confirmed.id), new RegExp(supplement))
  assert.equal(confirmedDone.attempts[0]?.[0]?.promptContext?.submitted.items
    .find(item => item.id === 'resource:' + draft.id)?.status, 'included')

  const elsewhere = await app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, iterationId: otherIteration.id,
    engineId: 'cursor-default', goal: '核对退款期限', start: true,
  })
  assert.equal((await waitForRun(app.api, elsewhere.id, 'succeeded')).status, 'succeeded')
  assert.doesNotMatch(await actualPrompt(app.baseUrl, app.managerFetch, elsewhere.id), new RegExp(supplement),
    'confirmed iteration fact is not reused by another iteration')
  assert.deepEqual(errors, [])
})
