import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowsFetchMetadata } from '../server/http/fetch-metadata.ts'

const index = '/api/runs/run-id/context'
const detail = `${index}/resource%3Aresource-id`
const click = {
  'sec-fetch-site': 'cross-site',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
  'sec-fetch-user': '?1',
}

test('Task resource links allow local terminal, address bar, and actively opened browser tabs', () => {
  for (const pathname of [index, detail]) {
    for (const headers of [{}, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'same-origin' }, click,
      { ...click, 'sec-fetch-site': 'same-site' }]) {
      assert.equal(allowsFetchMetadata({ method: 'GET', headers }, pathname), true)
    }
  }
})

test('Cross-site requests still require actively opening the resource page', () => {
  for (const headers of [{ ...click, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    { ...click, 'sec-fetch-dest': 'iframe' }, { ...click, 'sec-fetch-user': undefined }]) {
    assert.equal(allowsFetchMetadata({ method: 'GET', headers }, detail), false)
  }
  assert.equal(allowsFetchMetadata({ method: 'POST', headers: click }, detail), false)
  for (const pathname of ['/api/runs/run-id', '/api/runs/run-id/handoff', `${detail}/extra`, '/mcp/workspace']) {
    assert.equal(allowsFetchMetadata({ method: 'GET', headers: click }, pathname), false)
  }
})
