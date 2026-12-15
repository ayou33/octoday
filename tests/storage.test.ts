import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readStored, removeStored, storageKey, storageKeys, writeStored } from '../src/storage.ts'

function fakeStorage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries))
  const storage: Storage = {
    get length() { return values.size },
    clear() { values.clear() },
    getItem(key) { return values.get(key) ?? null },
    key(index) { return [...values.keys()][index] ?? null },
    removeItem(key) { values.delete(key) },
    setItem(key, value) { values.set(key, value) },
  }
  return { storage, values }
}

function installStorage(storage: Storage) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
  return () => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

test('storage reads legacy keys and writes the current keys', () => {
  const { storage, values } = fakeStorage({
    'front-day-theme': 'dark',
    'front-day-history-toolbar:C:/data': '{"mode":"project"}',
  })
  const restore = installStorage(storage)
  try {
    assert.equal(readStored(storageKeys.theme), 'dark')
    assert.equal(readStored(storageKeys.historyToolbar('C:/data')), '{"mode":"project"}')
    assert.equal(writeStored(storageKeys.theme, 'light'), true)
    assert.equal(readStored(storageKeys.theme), 'light')
    assert.equal(values.get('octoday-theme'), 'light')
    assert.equal(values.get('front-day-theme'), 'dark')
    const raw = storageKey('octoday-draft-v1:test')
    assert.equal(writeStored(raw, 'draft'), true)
    assert.equal(values.get('octoday-draft-v1:test'), 'draft')
    assert.equal(removeStored(raw), true)
    assert.equal(values.get('octoday-draft-v1:test'), undefined)
  } finally { restore() }
})

test('storage access failures are contained', () => {
  const unavailable: Storage = {
    length: 0, clear() {},
    getItem() { throw new Error('unavailable') },
    key() { return null },
    removeItem() { throw new Error('unavailable') },
    setItem() { throw new Error('unavailable') },
  }
  const restore = installStorage(unavailable)
  try {
    assert.equal(readStored(storageKeys.theme), null)
    assert.equal(writeStored(storageKeys.theme, 'dark'), false)
    assert.equal(removeStored(storageKeys.theme), false)
  } finally { restore() }
})
