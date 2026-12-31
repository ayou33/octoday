import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { Store } from '../server/storage/index.ts'
import { contextEvidence } from '../src/run/log/context-evidence.ts'
import { harness } from './support.ts'

test('sent context, reads and errors are separate observations', () => {
  const item = { id: 'resource:id', label: 'Guide', status: 'excerpt' as const }
  assert.equal(contextEvidence(item).receipt, 'run.contextNoRecords')
  assert.equal(contextEvidence(item, []).flags.sent, true)
  const read = { id: item.id, channel: 'http' as const, body: 0, reference: 1, failed: 0, pages: [] }
  const links = contextEvidence(item, [read])
  assert.ok(links.flags.reference && links.flags.unread && !links.flags.read)
  const mixed = contextEvidence({ ...item, status: 'on-demand' }, [{ ...read, body: 1, failed: 1 }])
  assert.ok(mixed.flags.read && mixed.flags.issues && !mixed.flags.reference && !mixed.flags.sent)
  assert.equal(contextEvidence({ ...item, status: 'excluded' }, []).flags.unread, false)
})

test('legacy history rebuilds delivery facts once without changing original tasks', async t => {
  const h = await harness()
  t.after(h.cleanup)
  const file = join(h.dir, 'history.sqlite')
  const store = new Store(file)
  let savedAt: string | undefined
  const date = '2026-12-01T10:00:00.000Z'
  try {
    const project = store.saveConfig('projects', { name: 'History', directory: h.project, description: '', testCommand: null })
    store.saveRun({ id: 'legacy', title: 'Earlier work', project, brief: '', templateName: '', stageIndex: 0,
      status: 'succeeded', createdAt: date, updatedAt: date, attempts: [], stages: [], pending: [], resources: [], accounts: [],
      reviewItems: [{ id: 'a', text: 'Private acceptance text', review: { status: 'failed' } }] })
    savedAt = store.getRun('legacy')?.updatedAt
    assert.ok(savedAt)
    store.db.exec("DELETE FROM settings WHERE key = 'delivery-facts-v1'; UPDATE run_summaries SET json = json_remove(json, '$.deliveryFacts')")
  } finally { store.close() }
  for (let i = 0; i < 2; i++) {
    const reopened = new Store(file)
    try {
      const page = reopened.runPage({ delivery: 'failed', limit: 1, archived: false })
      assert.equal(page.records[0].source.id, 'legacy')
      assert.doesNotMatch(JSON.stringify(page), /Private acceptance text/)
      assert.equal(reopened.getRun('legacy')?.updatedAt, savedAt)
      assert.equal(reopened.getRun('legacy')?.reviewItems?.[0].text, 'Private acceptance text')
    } finally { reopened.close() }
  }
})
