import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Store } from '../server/storage/index.ts'
import { experienceUsagePage, libraryUsage } from '../server/experience-usage.ts'
import { listProjectExperiences, remember, saveExperienceFeedback, updateExperience } from '../server/project-experiences.ts'
import type { Run } from '../shared/contracts.ts'
import { harness } from './support.ts'

test('usage deduplicates retries, pages across ties and preserves feedback by content revision after restart', async t => {
  const h = await harness()
  const file = join(h.dir, 'usage.sqlite')
  let store = new Store(file)
  t.after(async () => { store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'History', directory: h.project, description: '', testCommand: null })
  const text = 'Keep this private content out of the index'
  const { entry } = remember(store, { origin: { kind: 'project', projectId: project.id }, knowledge: 'preference', text })
  const id = entry.id
  const date = '2026-12-01T10:00:00.000Z'
  const run: Run = { id: randomUUID(), title: 'Earlier work', project, brief: '', templateName: '', stageIndex: 0,
    status: 'succeeded', createdAt: date, updatedAt: date, stages: [], pending: [], resources: [], accounts: [],
    attempts: [Array.from({ length: 21 }, (_, i) => ({
      startedAt: date, number: i + 1, status: 'succeeded', projectExperiences: [{ id, revision: 1, text }],
      promptContext: i ? { submitted: { mode: 'fresh', items: [{ id: 'experience:' + id, label: text,
        status: i === 1 ? 'inherited' : i === 2 ? 'omitted' : i === 3 ? 'excerpt' : 'included' }] } } : undefined,
    }))] }
  store.saveRun(run)
  saveExperienceFeedback(store, run, id, 1, 'inapplicable')
  const item = () => libraryUsage(store, listProjectExperiences(store))[0]
  const other = { ...run, id: randomUUID(), attempts: [run.attempts[0].slice(0, 3)], archivedAt: date }
  store.saveRun(other)
  assert.deepEqual(item().usage, { matched: 2, sent: 1, records: 24, lastSent: date, unavailableSource: false })
  store.db.exec("DELETE FROM experience_usage; DELETE FROM settings WHERE key = 'experience-usage-v1'")
  for (let i = 0; i < 2; i++) {
    store.close()
    store = new Store(file)
    const page = experienceUsagePage(store, id)
    assert.equal(page.items.length, 20)
    assert.ok(page.next)
    const rest = experienceUsagePage(store, id, page.next)
    assert.equal(rest.next, undefined)
    const rows = [...page.items, ...rest.items]
    assert.equal(new Set(rows.map(row => row.runId + ':' + row.attempt)).size, 24)
    assert.equal(rows.filter(row => row.archived).length, 3)
    assert.equal(rows.filter(row => row.feedback === 'inapplicable').length, 21)
    assert.equal(rows.filter(row => row.handling === 'unknown').length, 2)
    assert.doesNotMatch(JSON.stringify(rows), /private content/)
  }
  updateExperience(store, project.id, id, { ...item(), status: 'disabled' })
  assert.equal(item().usage.sent, 1)
  updateExperience(store, project.id, id, { ...item(), text: 'Updated preference' })
  assert.equal(item().usage.sent, 0)
  assert.equal(item().feedback.inapplicable, 0)
  assert.equal(item().usage.records, 24)
  store.deleteArchivedConversations([{ id: other.id, archivedAt: date }])
  assert.equal(item().usage.records, 21)
})
