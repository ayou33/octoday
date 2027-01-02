import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { removeResourceRecord, sweepResourceRecords, writeResourceRecord } from '../scripts/test-resource-registry.ts'

function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'octoday-registry-test-')))
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }) }
}

test('sweep removes only records owned by the requested run and shard', () => {
  const area = scratch()
  const registry = join(area.root, 'registry')
  const mine = join(area.root, 'front day test-mine')
  const otherRun = join(area.root, 'front day test-other-run')
  const otherShard = join(area.root, 'front day test-other-shard')
  for (const dir of [mine, otherRun, otherShard]) mkdirSync(dir, { recursive: true })
  const first = writeResourceRecord(registry, { runId: 'run-a', shardId: '0', ownerPid: 1, kind: 'harness', path: mine })
  writeResourceRecord(registry, { runId: 'run-b', shardId: '0', ownerPid: 2, kind: 'harness', path: otherRun })
  writeResourceRecord(registry, { runId: 'run-a', shardId: '1', ownerPid: 3, kind: 'harness', path: otherShard })
  const result = sweepResourceRecords(registry, { runId: 'run-a', shardId: '0' })
  assert.deepEqual(result.removed, [mine])
  assert.deepEqual(result.errors, [])
  assert.equal(existsSync(mine), false)
  assert.equal(existsSync(otherRun), true)
  assert.equal(existsSync(otherShard), true)
  assert.equal(existsSync(first), false)
  assert.deepEqual(result.skipped.map(entry => entry.path).sort(), [otherRun, otherShard].sort())
  removeResourceRecord(first)
  area.cleanup()
})

test('sweep ignores unsafe, malformed and unrelated records without deleting targets', () => {
  const area = scratch()
  const registry = join(area.root, 'registry')
  // Model an OS temp boundary inside our own fixture. Never write beside /tmp.
  const temp = join(area.root, 'temp')
  const outside = join(area.root, 'outside')
  mkdirSync(temp)
  mkdirSync(outside)
  const outsideRecord = writeResourceRecord(registry, { runId: 'run-a', shardId: null, ownerPid: 1, kind: 'harness', path: outside })
  writeFileSync(join(registry, 'malformed.json'), '{not json', 'utf8')
  const missing = join(temp, 'missing')
  writeResourceRecord(registry, { runId: 'run-a', shardId: null, ownerPid: 1, kind: 'harness', path: missing })
  const script = new URL('../scripts/test-resource-registry.ts', import.meta.url)
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import { sweepResourceRecords } from ${JSON.stringify(script.href)}
    console.log(JSON.stringify(sweepResourceRecords(process.argv[1], { runId: 'run-a', shardId: null })))
  `, registry], { encoding: 'utf8', env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp } })
  const result: ReturnType<typeof sweepResourceRecords> = JSON.parse(output)
  assert.equal(existsSync(outside), true)
  assert.equal(existsSync(outsideRecord), true)
  assert.ok(result.skipped.some(entry => entry.path === outside))
  assert.ok(result.errors.some(entry => entry.path.endsWith('malformed.json')))
  assert.deepEqual(result.absent, [missing])
  assert.equal(readdirSync(registry).filter(name => name.endsWith('.json')).length, 2)
  rmSync(outside, { recursive: true, force: true })
  area.cleanup()
})

test('repeated sweeps are idempotent', () => {
  const area = scratch()
  const registry = join(area.root, 'registry')
  const owned = join(area.root, 'owned')
  mkdirSync(owned, { recursive: true })
  writeResourceRecord(registry, { runId: 'run-a', shardId: '0', ownerPid: 1, kind: 'harness', path: owned })
  assert.deepEqual(sweepResourceRecords(registry, { runId: 'run-a', shardId: '0' }).removed, [owned])
  const again = sweepResourceRecords(registry, { runId: 'run-a', shardId: '0' })
  assert.deepEqual(again.removed, [])
  assert.deepEqual(again.errors, [])
  area.cleanup()
})

test('sweep refuses a path through a junction or symlink parent', () => {
  const area = scratch()
  const registry = join(area.root, 'registry')
  const outside = join(area.root, 'target')
  const victim = join(outside, 'victim')
  mkdirSync(victim, { recursive: true })
  writeFileSync(join(victim, 'precious.txt'), 'keep', 'utf8')
  const link = join(area.root, 'link')
  symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  const escaped = join(link, 'victim')
  const record = writeResourceRecord(registry, { runId: 'run-a', shardId: '0', ownerPid: 1, kind: 'harness', path: escaped })
  const result = sweepResourceRecords(registry, { runId: 'run-a', shardId: '0' })
  assert.equal(existsSync(join(victim, 'precious.txt')), true)
  assert.deepEqual(result.removed, [])
  assert.ok(result.skipped.some(entry => entry.path === escaped))
  assert.equal(existsSync(record), true)
  removeResourceRecord(record)
  if (process.platform === 'win32') rmdirSync(link)
  else rmSync(link, { force: true })
  rmSync(outside, { recursive: true, force: true })
  area.cleanup()
})
