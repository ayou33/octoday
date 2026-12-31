import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Store } from '../server/storage/index.ts'
import { ignoreKnowledgeMaintenance, knowledgeMaintenance, knowledgeMaintenancePage } from '../server/knowledge-maintenance.ts'
import { remember, updateExperience, listProjectExperiences } from '../server/project-experiences.ts'

// Resource names, values, and memory texts remain Chinese because rule
// signatures, duplicate detection, similarity clustering, and conflict
// detection operate on Chinese bigrams; assertion messages are English.

test('Knowledge maintenance suggestions sort by impact, stay hidden after ignoring until evidence changes, and cover link and scope issues', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Maintenance project', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Maintenance iteration', description: '' })
  const add = (fields: Partial<import('../shared/contracts.ts').Resource>) => store.saveConfig('resources', {
    projectId: project.id, iterationId: iteration.id, name: '资料', category: '需求', kind: 'text', value: '内容',
    prompt: '', fetch: false, accountId: '', ...fields,
  })
  const critical = add({ name: '关键旧规则', value: '旧规则', factStatus: 'superseded', critical: true, factKey: 'old.rule' })
  const factA = add({ name: '退款期限', value: '退款期限 7 天', factStatus: 'confirmed', factKey: 'refund.days' })
  const factB = add({ name: '退款期限新', value: '退款期限 14 天', factStatus: 'confirmed', factKey: 'refund.days' })
  const dupA = add({ name: '重复一', value: '相同内容' })
  const dupB = add({ name: '重复二', value: '相同内容' })
  const broken = add({ name: '关联失效', value: '路径', relatedIds: ['missing-resource'] })
  const fileA = add({ name: '文件一', kind: 'file', value: 'a.md', critical: true, factStatus: 'superseded' })
  void broken; void factA; void factB

  const normalProject = store.saveConfig('projects', { name: 'Healthy project', directory: process.cwd(), description: '', testCommand: null })
  store.saveConfig('resources', { projectId: normalProject.id, name: '普通资料', category: '需求', kind: 'text', value: '正常内容', prompt: '', fetch: false, accountId: '' })
  assert.deepEqual(knowledgeMaintenance(store, normalProject.id), [], 'healthy project has no extra reminders')

  const items = knowledgeMaintenance(store, project.id)
  assert.ok(items.length >= 5)
  assert.equal(items[0].code, 'critical_retired')
  assert.ok(items[0].severity === 'actionable')
  const priorities = items.map(item => item.priority)
  assert.deepEqual(priorities, [...priorities].sort((left, right) => right - left))
  assert.ok(items.some(item => item.code === 'fact_conflict' && item.resourceId === factA.id || item.resourceId === factB.id))
  assert.ok(items.some(item => item.code === 'duplicate_content' && item.resourceId === dupB.id))
  assert.ok(items.some(item => item.code === 'link_related_missing' && item.resourceId === broken.id))
  assert.equal(items.find(item => item.resourceId === fileA.id)?.recheckable, true)
  assert.equal(items.find(item => item.resourceId === critical.id)?.recheckable, false)
  assert.ok(!items.some(item => item.code === 'missing_classification'))

  // Ignore hides the same issue signature; evidence changes produce a new issue.
  const duplicate = items.find(item => item.code === 'duplicate_content' && item.resourceId === dupB.id)!
  ignoreKnowledgeMaintenance(store, project.id, duplicate.fingerprint)
  assert.ok(!knowledgeMaintenance(store, project.id).some(item => item.fingerprint === duplicate.fingerprint))
  store.saveConfig('resources', { ...store.getConfig('resources', dupA.id)!, name: '重复一改名' }, dupA.id)
  const changed = knowledgeMaintenance(store, project.id).find(item => item.code === 'duplicate_content' && item.resourceId === dupB.id)
  assert.ok(changed && changed.fingerprint !== duplicate.fingerprint)

  // Similar/conflicting active memories and repeated inapplicable feedback appear with stable signatures.
  const first = remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '以后先运行订单测试' })
  remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '以后不要运行订单测试' })
  const memories = knowledgeMaintenance(store, project.id)
  const pair = memories.find(item => item.kind === 'memory_pair' && item.relation === 'conflict')
  assert.ok(pair)
  assert.ok(pair.memoryIds?.includes(first.entry.id))
  ignoreKnowledgeMaintenance(store, project.id, pair.fingerprint)
  assert.ok(!knowledgeMaintenance(store, project.id).some(item => item.fingerprint === pair.fingerprint))

  for (const id of ['run-a', 'run-b']) store.saveRun({ id, title: id, brief: '', goal: '核对订单', templateName: '', project,
    status: 'succeeded', started: true, stageIndex: 0, stages: [], attempts: [], pending: [], resources: [], accounts: [],
    createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' })
  const feedbackItem = listProjectExperiences(store, project.id).find(item => item.id !== first.entry.id && item.status === 'active')!
  store.db.prepare('INSERT INTO project_experience_feedback VALUES (?, ?, ?, ?)').run(feedbackItem.id, 'run-a', feedbackItem.revision, 'inapplicable')
  store.db.prepare('INSERT INTO project_experience_feedback VALUES (?, ?, ?, ?)').run(feedbackItem.id, 'run-b', feedbackItem.revision, 'inapplicable')
  const feedback = knowledgeMaintenance(store, project.id).find(item => item.kind === 'memory_feedback')
  assert.ok(feedback)
  assert.equal(feedback.memoryIds?.[0], feedbackItem.id)
  assert.equal(feedback.memoryStatus, 'active')
  updateExperience(store, project.id, feedbackItem.id, { ...feedbackItem, status: 'active', trigger: '订单' })
  assert.ok(!knowledgeMaintenance(store, project.id).some(item => item.kind === 'memory_feedback' && item.fingerprint === feedback.fingerprint))
  void dupA; void iteration
})

test('K21 unifies project, iteration, and common scopes; iteration queries exclude other iterations conflicts, and project rules remain visible in both iterations', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Scope project', directory: process.cwd(), description: '', testCommand: null })
  const iterationA = store.saveIteration({ projectId: project.id, name: 'Iteration A', description: '' })
  const iterationB = store.saveIteration({ projectId: project.id, name: 'Iteration B', description: '' })
  const { saveKnowledgeSuggestion } = await import('../server/project-experiences.ts')
  for (const text of ['本迭代先运行订单测试', '本迭代不要运行订单测试']) {
    saveKnowledgeSuggestion(store, { projectId: project.id, iterationId: iterationA.id, scope: 'iteration',
      text, knowledge: 'preference', sources: [] })
  }
  for (const text of ['以后先运行退款测试', '以后不要运行退款测试']) {
    saveKnowledgeSuggestion(store, { projectId: project.id, scope: 'project', text, knowledge: 'preference', sources: [] })
  }
  store.saveConfig('resources', { projectId: project.id, iterationId: iterationA.id, name: 'A 资料', category: '需求',
    kind: 'text', value: 'A 内容', prompt: '', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'same.key' })
  store.saveConfig('resources', { projectId: project.id, iterationId: iterationA.id, name: 'A 资料二', category: '需求',
    kind: 'text', value: 'A 内容二', prompt: '', fetch: false, accountId: '', factStatus: 'confirmed', factKey: 'same.key' })
  store.saveConfig('resources', { projectId: project.id, name: '公共资料一', category: '需求',
    kind: 'text', value: '公共相同内容', prompt: '', fetch: false, accountId: '' })
  store.saveConfig('resources', { projectId: project.id, name: '公共资料二', category: '需求',
    kind: 'text', value: '公共相同内容', prompt: '', fetch: false, accountId: '' })

  const inA = knowledgeMaintenance(store, project.id, iterationA.id)
  const inB = knowledgeMaintenance(store, project.id, iterationB.id)
  const whole = knowledgeMaintenance(store, project.id)
  assert.ok(inA.some(item => item.kind === 'memory_pair' && item.relation === 'conflict' && item.text?.includes('订单测试')),
    'iteration A sees its own conflict')
  assert.ok(!inB.some(item => item.kind === 'memory_pair' && item.text?.includes('订单测试')),
    'iteration B does not see iteration A memory conflict')
  assert.ok(inB.some(item => item.kind === 'memory_pair' && item.relation === 'conflict' && item.text?.includes('退款测试')),
    'project-common rule conflict remains visible in iteration B')
  assert.ok(inA.some(item => item.code === 'fact_conflict' && item.name === 'A 资料二'))
  assert.ok(!inB.some(item => item.code === 'fact_conflict' && item.name === 'A 资料二'),
    'iteration A resource conflict does not leak into iteration B')
  assert.ok(whole.some(item => item.text?.includes('订单测试')))
  const projectCommonDuplicate = inA.find(item => item.code === 'duplicate_content' && item.name === '公共资料二')
  assert.ok(projectCommonDuplicate, 'project-common resources are part of iteration views')
  assert.ok(inB.find(item => item.fingerprint === projectCommonDuplicate.fingerprint),
    'same evidence has stable fingerprint across iteration views')
  ignoreKnowledgeMaintenance(store, project.id, projectCommonDuplicate.fingerprint)
  assert.ok(!knowledgeMaintenance(store, project.id, iterationB.id).some(item => item.fingerprint === projectCommonDuplicate.fingerprint))
})

test('K21 aggregates highly similar memories while preserving evidence, keeps conflict evidence, suppresses repeats until evidence changes after ignoring, and bounds pagination', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Aggregation project', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Aggregation iteration', description: '' })
  const chars = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉'
  const similarText = (index: number) => '以后每次提交前核对订单测试规则' + chars[Math.floor(index / chars.length) % chars.length] + chars[index % chars.length]
  const similarIds: string[] = []
  store.transaction(() => {
    for (let i = 0; i < 300; i++) similarIds.push(remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: similarText(i) }).entry.id)
  })
  const page = knowledgeMaintenancePage(store, project.id, iteration.id, { limit: 20 })
  const pair = page.items.find(item => item.kind === 'memory_pair')
  assert.ok(pair)
  assert.equal(pair.relation, 'similar')
  assert.equal(pair.code, 'memory_similar')
  assert.equal(pair.memberCount, 300)
  assert.equal(pair.count, 300)
  assert.equal(pair.memoryIds?.length, 300)
  assert.ok((pair.members?.length ?? 0) <= 8)
  assert.ok(pair.memoryIds?.includes(similarIds[0]))
  assert.ok(pair.members?.length && pair.members.every(member => member.text.startsWith('以后每次提交前核对订单测试规则')))
  assert.equal(page.total, 1, '300 similar memories aggregate into one maintenance suggestion instead of 44850 pairs')
  assert.equal(page.hasMore, false)
  assert.equal(page.limit, 20)
  assert.equal(page.offset, 0)
  ignoreKnowledgeMaintenance(store, project.id, pair.fingerprint)
  assert.equal(knowledgeMaintenancePage(store, project.id, iteration.id).total, 0)
  remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text: '以后每次提交前核对订单测试规则新增补充内容' })
  const changed = knowledgeMaintenancePage(store, project.id, iteration.id).items.find(item => item.kind === 'memory_pair')
  assert.ok(changed && changed.fingerprint !== pair.fingerprint)
  assert.equal(changed.memberCount, 301)

  // Conflict variants aggregate into one actionable item while preserving all member evidence.
  const conflictProject = store.saveConfig('projects', { name: 'Conflict project', directory: process.cwd(), description: '', testCommand: null })
  store.transaction(() => {
    for (let i = 0; i < 30; i++) {
      const suffix = chars[Math.floor(i / chars.length) % chars.length] + chars[i % chars.length]
      remember(store, { origin: { kind: 'project', projectId: conflictProject.id }, knowledge: 'preference', text: '以后退款期限为 7 天' + suffix })
      remember(store, { origin: { kind: 'project', projectId: conflictProject.id }, knowledge: 'preference', text: '以后退款期限为 14 天' + suffix })
    }
  })
  const conflicts = knowledgeMaintenance(store, conflictProject.id)
  const conflict = conflicts.filter(item => item.kind === 'memory_pair' && item.relation === 'conflict')
  assert.equal(conflict.length, 1, 'conflicting variants aggregate without dropping conflict evidence')
  assert.equal(conflict[0].memberCount, 60)
  assert.equal(conflict[0].variantCount, 2)
  assert.equal(conflict[0].memoryIds?.length, 60)
  assert.equal(conflict[0].severity, 'actionable')
  assert.equal(conflict[0].code, 'memory_conflict')
  assert.equal(conflict[0].members?.length, 2)
})

test('K21 pagination sorts stably by impact and preserves totals and next-page offsets', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Pagination project', directory: process.cwd(), description: '', testCommand: null })
  store.transaction(() => {
    for (let i = 0; i < 55; i++) {
      store.saveConfig('resources', { projectId: project.id, name: '重复资料甲' + i, category: '需求', kind: 'text',
        value: '相同内容' + i, prompt: '', fetch: false, accountId: '' })
      store.saveConfig('resources', { projectId: project.id, name: '重复资料乙' + i, category: '需求', kind: 'text',
        value: '相同内容' + i, prompt: '', fetch: false, accountId: '' })
    }
  })
  const first = knowledgeMaintenancePage(store, project.id, undefined, { limit: 20, offset: 0 })
  assert.equal(first.total, 55)
  assert.equal(first.items.length, 20)
  assert.equal(first.hasMore, true)
  assert.equal(first.nextOffset, 20)
  const second = knowledgeMaintenancePage(store, project.id, undefined, { limit: 20, offset: first.nextOffset })
  assert.equal(second.items.length, 20)
  assert.equal(second.nextOffset, 40)
  assert.equal(knowledgeMaintenancePage(store, project.id, undefined, { limit: 20, offset: 40 }).items.length, 15)
  const capped = knowledgeMaintenancePage(store, project.id, undefined, { limit: 5000 })
  assert.equal(capped.limit, 100)
  assert.equal(capped.items.length, 55)
  assert.equal(new Set([...first.items, ...second.items].map(item => item.fingerprint)).size, 40)
})
