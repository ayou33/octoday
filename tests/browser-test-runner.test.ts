import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  UsageError, buildChildEnv, buildNodeTestArgs, captureSourceInputs, collectFileDigests, createManifest,
  discoverBrowserTestFiles, generateRunId, hashDirectory, hashFileSet, inspectShardReport, isSoftReportOutcome,
  loadDurations, loadSerialGroups, matchDurations, maxConcurrencyForMachine, parseCli, parseDurationsJsonl,
  planShards, reporterModuleUrl, validatePartition,
} from '../scripts/browser-tests-core.ts'
import type { MachineProfile } from '../scripts/browser-tests-core.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const bigMachine: MachineProfile = { cpus: 8, availableParallelism: 8, totalMemBytes: 32 * 1024 ** 3 }
const smallMachine: MachineProfile = { cpus: 2, availableParallelism: 2, totalMemBytes: 8 * 1024 ** 3 }
const tinyMachine: MachineProfile = { cpus: 1, availableParallelism: 1, totalMemBytes: 2 * 1024 ** 3 }

test('discoverBrowserTestFiles scans sorted *.spec.ts files under tests/browser', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-runner-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'tests', 'browser', 'nested'), { recursive: true })
  await writeFile(join(directory, 'tests', 'browser', 'zeta.spec.ts'), '')
  await writeFile(join(directory, 'tests', 'browser', 'alpha.spec.ts'), '')
  await writeFile(join(directory, 'tests', 'browser', 'ignored.test.ts'), '')
  await writeFile(join(directory, 'tests', 'browser', 'nested', 'nested.spec.ts'), '')
  assert.deepEqual(discoverBrowserTestFiles(directory), [
    'tests/browser/alpha.spec.ts',
    'tests/browser/zeta.spec.ts',
  ])
})

test('maxConcurrencyForMachine returns a conservative cap based on core count and memory', () => {
  assert.equal(maxConcurrencyForMachine(bigMachine), 4)
  assert.equal(maxConcurrencyForMachine(smallMachine), 2)
  assert.equal(maxConcurrencyForMachine(tinyMachine), 1)
})

test('planShards round-robin uses 0-based shard indices and covers all files', () => {
  const files = ['tests/browser/g.spec.ts', 'tests/browser/a.spec.ts', 'tests/browser/b.spec.ts',
    'tests/browser/c.spec.ts', 'tests/browser/d.spec.ts', 'tests/browser/e.spec.ts', 'tests/browser/f.spec.ts']
  const planned = planShards(files, 3, 'round-robin')
  assert.deepEqual(planned.shards.map(shard => shard.index), [0, 1, 2])
  assert.deepEqual(planned.shards.map(shard => shard.files.length), [3, 2, 2])
  assert.deepEqual(planned.shards[0].files, ['tests/browser/a.spec.ts', 'tests/browser/d.spec.ts', 'tests/browser/g.spec.ts'])
  validatePartition(files, planned.shards.map(shard => shard.files))
  assert.deepEqual(planned.unknownFiles, [...files].sort())
})

test('planShards duration assigns longest-first to the lightest shard and includes unknown files estimated by the median', () => {
  const files = ['a', 'b', 'c', 'd', 'e'].map(name => `tests/browser/${name}.spec.ts`)
  const durations = {
    'tests/browser/a.spec.ts': 100,
    'tests/browser/b.spec.ts': 60,
    'tests/browser/c.spec.ts': 50,
    'tests/browser/d.spec.ts': 40,
  }
  const planned = planShards(files, 2, 'duration', durations)
  assert.deepEqual(planned.shards.map(shard => shard.index), [0, 1])
  assert.deepEqual(planned.unknownFiles, ['tests/browser/e.spec.ts'])
  assert.equal(planned.fallbackDurationMs, 55)
  assert.deepEqual(planned.shards[0].files, ['tests/browser/a.spec.ts', 'tests/browser/c.spec.ts'])
  assert.deepEqual(planned.shards[1].files, ['tests/browser/b.spec.ts', 'tests/browser/d.spec.ts', 'tests/browser/e.spec.ts'])
  assert.equal(planned.shards[0].plannedLoadMs, 150)
  assert.equal(planned.shards[1].plannedLoadMs, 155)
  validatePartition(files, planned.shards.map(shard => shard.files))
})

test('planShards duration still balances evenly with no historical durations or all-unknown durations', () => {
  const files = ['a', 'b', 'c', 'd', 'e'].map(name => `tests/browser/${name}.spec.ts`)
  const planned = planShards(files, 2, 'duration')
  assert.deepEqual(planned.shards.map(shard => shard.files.length).sort(), [2, 3])
  validatePartition(files, planned.shards.map(shard => shard.files))
})

test('planShards rejects more shards than files and keeps unknown new or renamed files in the assignment', () => {
  assert.throws(() => planShards(['tests/browser/a.spec.ts'], 2, 'duration'), UsageError)
  const files = ['tests/browser/old.spec.ts', 'tests/browser/new.spec.ts', 'tests/browser/other.spec.ts']
  const planned = planShards(files, 2, 'duration', { 'tests/browser/old.spec.ts': 1000 })
  assert.deepEqual(planned.unknownFiles, ['tests/browser/new.spec.ts', 'tests/browser/other.spec.ts'])
  validatePartition(files, planned.shards.map(shard => shard.files))
})

test('planShards honors serial groups: group files stay together and their load is estimated as a whole', () => {
  const files = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts',
    'tests/browser/d.spec.ts', 'tests/browser/e.spec.ts', 'tests/browser/f.spec.ts']
  const groups = [[
    'tests/browser/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts',
  ]]
  for (const strategy of ['round-robin', 'duration'] as const) {
    const planned = planShards(files, 3, strategy, {
      'tests/browser/a.spec.ts': 100,
      'tests/browser/b.spec.ts': 100,
      'tests/browser/c.spec.ts': 100,
      'tests/browser/d.spec.ts': 10,
      'tests/browser/e.spec.ts': 10,
      'tests/browser/f.spec.ts': 10,
    }, groups)
    const groupShards = new Set(planned.shards
      .filter(shard => shard.files.some(file => groups[0].includes(file)))
      .map(shard => shard.index))
    assert.equal(groupShards.size, 1, `${strategy} group was split`)
    const owner = planned.shards.find(shard => shard.files.includes('tests/browser/a.spec.ts'))!
    for (const member of groups[0]) assert.ok(owner.files.includes(member))
    assert.equal(owner.plannedLoadMs, strategy === 'duration' ? 300 : owner.plannedLoadMs)
    validatePartition(files, planned.shards.map(shard => shard.files))
  }
})

test('loadSerialGroups matches by basename, ignores missing files, and rejects duplicate members', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'octoday-groups-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const files = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts']
  const config = join(repo, 'groups.json')
  await writeFile(config, JSON.stringify([['a.spec.ts', 'b.spec.ts', 'renamed.spec.ts']]))
  const loaded = loadSerialGroups(config, files, repo)
  assert.deepEqual(loaded.groups, [['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts']])
  assert.deepEqual(loaded.ignored, ['renamed.spec.ts'])
  await writeFile(config, JSON.stringify([['a.spec.ts'], ['a.spec.ts', 'c.spec.ts']]))
  assert.throws(() => loadSerialGroups(config, files, repo), /contains duplicate file/)
  assert.throws(() => loadSerialGroups(join(repo, 'missing.json'), files, repo), /Serial group config not found/)
  assert.throws(() => loadSerialGroups(config.replace('groups.json', 'none.json'), files, repo), /not found/)
})

test('The default serial group config exists and grouped files stay in the same shard', () => {
  const files = discoverBrowserTestFiles(root)
  const loaded = loadSerialGroups(null, files, root)
  assert.ok(loaded.source)
  assert.ok(loaded.groups.some(group => group.includes('tests/browser/collaboration.spec.ts')
    && group.includes('tests/browser/collaboration-knowledge.spec.ts')))
  assert.ok(loaded.groups.some(group => group.includes('tests/browser/pipeline.spec.ts')
    && group.includes('tests/browser/run-exec-meta.spec.ts')))
  const planned = planShards(files, 3, 'round-robin', {}, loaded.groups)
  for (const group of loaded.groups) {
    const owners = new Set(planned.shards.filter(shard => shard.files.some(file => group.includes(file))).map(shard => shard.index))
    assert.equal(owners.size, 1)
  }
  validatePartition(files, planned.shards.map(shard => shard.files))
})

test('validatePartition rejects duplicate, missing, and out-of-baseline files', () => {
  const files = ['a', 'b']
  assert.doesNotThrow(() => validatePartition(files, [['a'], ['b']]))
  assert.throws(() => validatePartition(files, [['a'], ['a']]), /assigns duplicate file/)
  assert.throws(() => validatePartition(files, [['a']]), /is missing file: b/)
  assert.throws(() => validatePartition(files, [['a'], ['b', 'c']]), /outside the baseline list/)
})

test('matchDurations normalizes absolute paths and matches historical durations by unique file name', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'octoday-match-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const files = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts', 'tests/browser/c.spec.ts']
  const absoluteA = join(repo, 'tests', 'browser', 'a.spec.ts')
  const raw = {
    [absoluteA]: 120,
    'tests/browser/b.spec.ts': 80,
    'legacy/renamed/c.spec.ts': 50,
  }
  const matched = matchDurations(files, raw, repo)
  assert.equal(matched.matched['tests/browser/a.spec.ts'], 120)
  assert.equal(matched.matched['tests/browser/b.spec.ts'], 80)
  assert.equal(matched.matched['tests/browser/c.spec.ts'], 50)
  assert.deepEqual(matched.unknown, [])
})

test('parseDurationsJsonl reads duration records and ignores trailing truncated lines', () => {
  const repo = process.platform === 'win32' ? 'Z:/repo' : '/repo'
  const absoluteA = process.platform === 'win32'
    ? 'Z:\\repo\\tests\\browser\\a.spec.ts'
    : '/repo/tests/browser/a.spec.ts'
  const text = [
    JSON.stringify({ file: absoluteA, durationMs: 100.5 }),
    JSON.stringify({ file: absoluteA, durationMs: 90 }),
    JSON.stringify({ type: 'test:summary', data: { file: absoluteA, duration_ms: 70 } }),
    '{broken',
  ].join('\n')
  assert.deepEqual(parseDurationsJsonl(text, repo), { 'tests/browser/a.spec.ts': 100.5 })
})

test('loadDurations reads durations from the previous manifest and durations.jsonl and takes the maximum', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-durations-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'reports'), { recursive: true })
  const durationsFile = join(directory, 'reports', 'shard-0.durations.jsonl')
  await writeFile(durationsFile, `${JSON.stringify({ file: join(directory, 'tests/browser/a.spec.ts'), durationMs: 42 })}\n`)
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({
    fileDurations: { 'tests/browser/a.spec.ts': 30, 'tests/browser/b.spec.ts': 77 },
    shards: [{ index: 0, files: ['tests/browser/a.spec.ts'], durationMs: 50, durationsFile }],
  }))
  const loaded = loadDurations(directory, directory)
  assert.equal(loaded.durations['tests/browser/a.spec.ts'], 42)
  assert.equal(loaded.durations['tests/browser/b.spec.ts'], 77)
})

test('buildNodeTestArgs fixes the file list and configures concurrency and multiple reporter destinations', () => {
  const reporterUrl = reporterModuleUrl('/repo/scripts/browser-test-reporter.ts')
  const durationsUrl = reporterModuleUrl('/repo/scripts/browser-tests-durations.ts')
  assert.match(reporterUrl, /^file:\/\//)
  const args = buildNodeTestArgs({
    files: ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts'],
    concurrency: 2,
    reporterUrl,
    reporterFile: '/run/reports/shard-0.jsonl',
    durationsReporterUrl: durationsUrl,
    durationsFile: '/run/reports/shard-0.durations.jsonl',
  })
  assert.equal(args[0], '--test')
  assert.equal(args[1], '--test-concurrency=2')
  assert.ok(args.includes('--test-reporter=spec'))
  assert.ok(args.includes('--test-reporter-destination=stdout'))
  assert.ok(args.includes(`--test-reporter=${reporterUrl}`))
  assert.ok(args.includes('--test-reporter-destination=/run/reports/shard-0.jsonl'))
  assert.ok(args.includes(`--test-reporter=${durationsUrl}`))
  assert.ok(args.includes('--test-reporter-destination=/run/reports/shard-0.durations.jsonl'))
  assert.deepEqual(args.slice(-2), ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts'])
  assert.ok(!args.some(arg => arg.includes('*')))
})

test('buildChildEnv clears notification variables, forces silent, and injects reporter metadata', () => {
  const base = {
    PATH: '/bin',
    OCTODAY_TEST_NOTIFICATIONS: 'real',
    OCTODAY_TEST_NOTIFICATIONS_LOG: '/user/notifications.jsonl',
    OCTODAY_DISABLE_COLLAB_NOTICES: '0',
    OCTODAY_TEST_DESKTOP_LOG: '/user/desktop.jsonl',
    OCTODAY_TEST_ENV_PROBE: '/user/probe.jsonl',
    OCTODAY_TEST_RUN_ID: 'stale-run',
    NODE_TEST_CONTEXT: 'child-v8',
  }
  const env = buildChildEnv(base, {
    runDir: '/run',
    shardIndex: 1,
    shardCount: 3,
    runId: 'run-1',
    mode: 'shard',
    root: '/repo',
    productDigest: 'abc123',
  })
  assert.equal(env.OCTODAY_TEST_NOTIFICATIONS, 'silent')
  assert.equal(env.OCTODAY_TEST_NOTIFICATIONS_LOG, join('/run', 'logs', 'shard-1.notifications.jsonl'))
  assert.equal(env.OCTODAY_DISABLE_COLLAB_NOTICES, '1')
  assert.equal(env.OCTODAY_TEST_DESKTOP_LOG, undefined)
  assert.equal(env.OCTODAY_TEST_ENV_PROBE, undefined)
  assert.equal(env.NODE_TEST_CONTEXT, undefined)
  assert.equal(env.OCTODAY_TEST_RUN_ID, 'run-1')
  assert.equal(env.OCTODAY_TEST_SHARD_ID, '1')
  assert.equal(env.OCTODAY_TEST_SHARD_COUNT, '3')
  assert.equal(env.OCTODAY_TEST_MODE, 'shard')
  assert.equal(env.OCTODAY_TEST_ROOT, '/repo')
  assert.equal(env.OCTODAY_TEST_PRODUCT_DIGEST, 'abc123')
  assert.equal(base.OCTODAY_TEST_NOTIFICATIONS, 'real')
  assert.equal('OCTODAY_TEST_NOTIFICATIONS' in env, true)
  for (const value of Object.values(env)) assert.notEqual(value, 'real')
})

test('parseCli parses each mode and defaults and enforces resource caps', () => {
  const serial = parseCli([], bigMachine)
  assert.equal(serial.mode, 'serial')
  assert.equal(serial.concurrency, 1)
  assert.equal(serial.shards, null)
  assert.equal(serial.maxParallel, 1)

  assert.equal(serial.diagnostic, false)
  // Formal accelerated modes require an explicit baseline; concurrency cannot honor serial groups.
  assert.throws(() => parseCli(['--mode', 'concurrency'], bigMachine), /concurrency/)
  assert.throws(() => parseCli(['--mode', 'concurrency', '--baseline', 'base'], bigMachine), /serial groups/)
  assert.throws(() => parseCli(['--mode', 'shard', '--shards', '2'], bigMachine), /--baseline/)
  const concurrencyDefault = parseCli(['--mode', 'concurrency', '--diagnostic'], bigMachine)
  assert.equal(concurrencyDefault.concurrency, 2)
  assert.equal(parseCli(['--mode=concurrency', '--concurrency=4', '--diagnostic'], bigMachine).concurrency, 4)
  assert.throws(() => parseCli(['--mode', 'concurrency', '--concurrency', '5', '--diagnostic'], bigMachine), /requires an integer from 1 to 4/)
  assert.throws(() => parseCli(['--mode', 'concurrency', '--concurrency', '4', '--diagnostic'], smallMachine), /Recommended concurrency cap for this machine is 2/)
  assert.equal(parseCli(['--mode', 'concurrency', '--diagnostic'], smallMachine).concurrency, 2)
  assert.equal(parseCli(['--mode', 'concurrency', '--diagnostic'], tinyMachine).concurrency, 1)
  assert.equal(parseCli(['--mode', 'concurrency', '--diagnostic'], bigMachine).diagnostic, true)
  assert.equal(parseCli(['--mode', 'concurrency', '--diagnostic'], bigMachine).baseline, null)

  const shard = parseCli(['--mode', 'shard', '--shards', '3', '--strategy', 'duration', '--diagnostic'], bigMachine)
  assert.equal(shard.shards, 3)
  assert.equal(shard.strategy, 'duration')
  assert.equal(shard.concurrency, 1)
  assert.equal(shard.concurrencyInShard, 1)
  assert.equal(shard.maxParallel, 2)
  assert.equal(shard.dryRun, false)
  assert.equal(shard.diagnostic, true)

  const shardParallel = parseCli([
    '--mode', 'shard', '--shards', '2', '--max-parallel', '4', '--concurrency-in-shard', '2',
    '--durations', 'durations.json', '--out', 'out', '--run-id', 'run_1', '--baseline', 'base',
    '--timeout-ms', '5000', '--dry-run',
  ], bigMachine)
  assert.equal(shardParallel.maxParallel, 4)
  assert.equal(shardParallel.concurrency, 2)
  assert.equal(shardParallel.durations, 'durations.json')
  assert.equal(shardParallel.runId, 'run_1')
  assert.equal(shardParallel.baseline, 'base')
  assert.equal(shardParallel.timeoutMs, 5000)
  assert.equal(shardParallel.dryRun, true)
  const shardGroups = parseCli(['--mode', 'shard', '--shards', '2', '--serial-groups', 'groups.json', '--diagnostic'], bigMachine)
  assert.equal(shardGroups.serialGroups, 'groups.json')
  assert.throws(() => parseCli(['--mode', 'serial', '--serial-groups', 'groups.json']), /is only valid with --mode shard/)
  assert.throws(() => parseCli(['--mode', 'concurrency', '--diagnostic', '--serial-groups', 'groups.json']), /is only valid with --mode shard/)
  assert.throws(() => parseCli(['--mode', 'shard', '--diagnostic'], bigMachine), /requires --shards/)
  assert.throws(() => parseCli(['--mode', 'shard', '--shards', '2', '--max-parallel', '2', '--concurrency-in-shard', '3', '--diagnostic'], bigMachine), /cannot be less than/)
  assert.throws(() => parseCli(['--mode', 'shard', '--shards', '2', '--max-parallel', '5', '--diagnostic'], bigMachine), /requires an integer from 1 to 4/)
  assert.throws(() => parseCli(['--mode', 'shard', '--shards', '0', '--diagnostic'], bigMachine), /requires an integer from 1 to 32/)
  assert.throws(() => parseCli(['--mode', 'shard', '--shards', '2', '--strategy', 'random', '--diagnostic'], bigMachine), /accepts only round-robin or duration/)
})

test('parseCli rejects mutually exclusive flags, invalid values, and unknown arguments', () => {
  assert.throws(() => parseCli(['--mode', 'nope']), /accepts only/)
  assert.throws(() => parseCli(['--mode', 'serial', '--shards', '2']), /is only valid with --mode shard/)
  assert.throws(() => parseCli(['--mode', 'concurrency', '--shards', '2']), /is only valid with --mode shard/)
  assert.throws(() => parseCli(['--mode', 'serial', '--concurrency', '2']), /is only valid with --mode concurrency/)
  assert.throws(() => parseCli(['--mode', 'serial', '--durations', 'x.json']), /is only valid with --mode shard/)
  assert.throws(() => parseCli(['--mode', 'shard', '--shards', '2', '--concurrency', '2']), /is only valid with --mode concurrency/)
  assert.throws(() => parseCli(['--unknown']), /Unknown (argument|option)/)
  assert.throws(() => parseCli(['--mode']), /requires a value/)
  assert.throws(() => parseCli(['--mode', 'serial', '--run-id', '../escape']), /run-id/)
  assert.throws(() => parseCli(['--mode', 'serial', '--timeout-ms', '-1']), /requires an integer/)
  assert.equal(parseCli(['--help'], bigMachine).help, true)
  assert.equal(parseCli(['-h'], bigMachine).help, true)
})

test('createManifest writes the complete baseline, hashes, 0-based shards, and separate artifact paths', () => {
  const files = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts']
  const hashes = { 'tests/browser/a.spec.ts': 'h1', 'tests/browser/b.spec.ts': 'h2' }
  const manifest = createManifest({
    runId: 'run-1',
    root: '/repo',
    mode: 'shard',
    concurrency: 1,
    shardCount: 2,
    strategy: 'duration',
    maxParallel: 2,
    files,
    fileHashes: hashes,
    fileSizes: { 'tests/browser/a.spec.ts': 10, 'tests/browser/b.spec.ts': 20 },
    environment: { node: 'v24.15.0' },
    shards: [
      { index: 0, files: ['tests/browser/a.spec.ts'], plannedLoadMs: 100 },
      { index: 1, files: ['tests/browser/b.spec.ts'], plannedLoadMs: 90 },
    ],
    runDir: '/run',
    startedAt: '2026-12-30T00:00:00.000Z',
    durationsSource: '/previous',
    unknownDurationFiles: [],
  })
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.root, '/repo')
  assert.equal(manifest.complete, false)
  assert.equal(manifest.runId, 'run-1')
  assert.equal(manifest.shardCount, 2)
  assert.equal(manifest.fileSetSha256, hashFileSet(files, hashes))
  assert.deepEqual(manifest.shards.map(shard => shard.index), [0, 1])
  assert.deepEqual(manifest.shards.map(shard => shard.total), [2, 2])
  assert.equal(manifest.shards[0].reportFile, join('/run', 'reports', 'shard-0.jsonl'))
  assert.equal(manifest.shards[1].durationsFile, join('/run', 'reports', 'shard-1.durations.jsonl'))
  assert.equal(manifest.shards[0].stdoutFile, join('/run', 'logs', 'shard-0.stdout.log'))
  assert.equal(manifest.shards[1].stderrFile, join('/run', 'logs', 'shard-1.stderr.log'))
  assert.notEqual(manifest.shards[0].reportFile, manifest.shards[1].reportFile)
  for (const shard of manifest.shards) {
    assert.equal(shard.status, 'pending')
    assert.equal(shard.exitCode, null)
    assert.equal(shard.cleanupOk, null)
    assert.equal('startedAt' in shard, true)
  }
  assert.equal(manifest.cleanup, null)
  assert.equal(manifest.verify, null)
})

test('hash utilities compute stable content hashes and directory digests', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-hash-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'tests', 'browser'), { recursive: true })
  await mkdir(join(directory, 'dist', 'assets'), { recursive: true })
  await writeFile(join(directory, 'tests', 'browser', 'a.spec.ts'), 'alpha')
  await writeFile(join(directory, 'tests', 'browser', 'b.spec.ts'), 'beta')
  await writeFile(join(directory, 'dist', 'index.html'), '<html></html>')
  await writeFile(join(directory, 'dist', 'assets', 'app.js'), 'console.log(1)')
  const files = ['tests/browser/a.spec.ts', 'tests/browser/b.spec.ts']
  const digests = collectFileDigests(directory, files)
  assert.equal(digests.fileSizes['tests/browser/a.spec.ts'], 5)
  assert.match(digests.fileHashes['tests/browser/a.spec.ts'], /^[a-f0-9]{64}$/)
  assert.equal(digests.fileSetSha256, hashFileSet(files, digests.fileHashes))
  const first = hashDirectory(directory, 'dist')
  assert.equal(first.exists, true)
  if (first.exists) assert.equal(first.fileCount, 2)
  await writeFile(join(directory, 'dist', 'assets', 'app.js'), 'console.log(2)')
  const second = hashDirectory(directory, 'dist')
  assert.equal(second.exists, true)
  if (first.exists && second.exists) assert.notEqual(first.sha256, second.sha256)
  assert.equal(hashDirectory(directory, 'missing').exists, false)
})

test('captureSourceInputs covers source, test support, and browser script inputs and changes with content', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-inputs-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const sub of ['server', 'shared', 'src', 'tests/browser', 'tests/fixtures', 'scripts']) {
    await mkdir(join(directory, sub), { recursive: true })
  }
  await writeFile(join(directory, 'server', 'index.ts'), 'export const a = 1\n')
  await writeFile(join(directory, 'shared', 'a.ts'), 'export const b = 2\n')
  await writeFile(join(directory, 'src', 'App.tsx'), 'export const c = 3\n')
  await writeFile(join(directory, 'tests', 'support.ts'), 'export const support = true\n')
  await writeFile(join(directory, 'tests', 'browser', 'a.spec.ts'), 'test()\n')
  await writeFile(join(directory, 'tests', 'fixtures', 'agent.ts'), 'export const fixture = true\n')
  await writeFile(join(directory, 'scripts', 'browser-test-reporter.ts'), 'export default {}\n')
  await writeFile(join(directory, 'scripts', 'browser-tests.ts'), 'export const runner = true\n')
  await writeFile(join(directory, 'tests', 'browser-test-runner.test.ts'), 'test()\n')
  await writeFile(join(directory, 'scripts', 'unrelated.ts'), 'ignored\n')
  const first = captureSourceInputs(directory)
  for (const name of ['server', 'shared', 'src', 'tests/browser', 'tests/fixtures']) {
    assert.ok(first.directories[name], `missing directory hash ${name}`)
  }
  assert.ok(first.files['tests/support.ts'])
  assert.ok(first.files['scripts/browser-test-reporter.ts'])
  assert.ok(first.files['scripts/browser-tests.ts'])
  assert.ok(first.files['tests/browser-test-runner.test.ts'])
  assert.equal(first.files['scripts/unrelated.ts'], undefined)
  await writeFile(join(directory, 'server', 'index.ts'), 'export const a = 999\n')
  const second = captureSourceInputs(directory)
  assert.notEqual(first.digest, second.digest)
  assert.notEqual(first.directories.server.sha256, second.directories.server.sha256)
  assert.equal(first.files['tests/support.ts'], second.files['tests/support.ts'])
})

test('generateRunId produces a unique identifier usable as a directory name', () => {
  const id = generateRunId(new Date('2026-12-30T01:02:03.456Z'), 'a1b2c3d4')
  assert.equal(id, '20261230T010203Z-a1b2c3d4')
  assert.match(generateRunId(), /^\d{8}T\d{6}Z-[a-f0-9]+$/)
})

test('inspectShardReport identifies pass, skip, and todo from structured outcomes without relying on the process exit code', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-inspect-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const report = join(directory, 'report.jsonl')
  const meta = { schemaVersion: 1, runId: 'run-1', shardId: 0 }
  const file = (name: string) => `tests/browser/${name}.spec.ts`
  const caseRecord = (name: string, fileName: string, outcome: string, extra: Record<string, unknown> = {}) => ({
    ...meta, type: outcome === 'suite' ? 'suite' : 'case', kind: 'test', file: file(fileName), path: [name],
    fullName: name, line: 3, column: 1, occurrence: 1, outcome, ...extra,
  })
  const complete = (files: string[], counts: Record<string, number>, success = true) => ({
    ...meta, type: 'run_complete', complete: true, success, files: files.map(file),
    counts: { files: files.length, suites: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0, ...counts },
  })
  await writeFile(report, [
    { ...meta, type: 'run_start' },
    caseRecord('passes', 'alpha', 'pass', { passed: true }),
    { ...meta, type: 'file_summary', file: file('alpha'), success: true, counts: { tests: 1, passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, suites: 0 } },
    { ...meta, type: 'file_complete', file: file('alpha'), outcome: 'pass', passed: true },
    complete(['alpha'], { cases: 1, passed: 1 }),
  ].map(record => JSON.stringify(record)).join('\n') + '\n')
  let inspected = inspectShardReport(report)
  assert.deepEqual(inspected.structuralIssues, [])
  assert.deepEqual(inspected.issues, [])
  assert.equal(inspected.counts.cases, 1)
  assert.equal(inspected.counts.passed, 1)
  assert.equal(inspected.counts.files, 1)
  assert.equal(inspected.runCompleteSeen, true)
  assert.equal(inspected.runCompleteSuccess, true)

  await writeFile(report, [
    { ...meta, type: 'run_start' },
    caseRecord('skipped one', 'alpha', 'skip', { passed: true, skip: 'not now' }),
    caseRecord('todo one', 'beta', 'todo', { passed: true, todo: 'later' }),
    { ...meta, type: 'file_summary', file: file('alpha'), success: true, counts: { tests: 1, passed: 0, failed: 0, cancelled: 0, skipped: 1, todo: 0, suites: 0 } },
    { ...meta, type: 'file_complete', file: file('alpha'), outcome: 'pass', passed: true },
    { ...meta, type: 'file_summary', file: file('beta'), success: true, counts: { tests: 1, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 1, suites: 0 } },
    { ...meta, type: 'file_complete', file: file('beta'), outcome: 'pass', passed: true },
    complete(['alpha', 'beta'], { cases: 2, skipped: 1, todo: 1 }),
  ].map(record => JSON.stringify(record)).join('\n') + '\n')
  inspected = inspectShardReport(report)
  assert.deepEqual(inspected.structuralIssues, [])
  assert.deepEqual(inspected.issues.map(issue => issue.outcome), ['skip', 'todo'])
  assert.equal(inspected.issues.every(issue => isSoftReportOutcome(issue.outcome)), true)
  assert.equal(inspected.counts.cases, 2)
  assert.equal(inspected.counts.skipped, 1)
  assert.equal(inspected.counts.todo, 1)
})

test('inspectShardReport surfaces failures, file anomalies, duplicate cases, count conflicts, and truncated reports', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-inspect-fail-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const report = join(directory, 'report.jsonl')
  const meta = { schemaVersion: 1, runId: 'run-2', shardId: 0 }
  const file = (name: string) => `tests/browser/${name}.spec.ts`
  const base = (name: string, outcome: string, extra: Record<string, unknown> = {}) => ({
    ...meta, type: 'case', kind: 'test', file: file(name), path: [outcome], fullName: `${name} ${outcome}`,
    line: 3, column: 1, occurrence: 1, outcome, ...extra,
  })
  await writeFile(report, [
    { ...meta, type: 'run_start' },
    base('alpha', 'fail', { passed: false }),
    { ...meta, type: 'file_summary', file: file('alpha'), success: false, counts: { tests: 1, passed: 0, failed: 1, cancelled: 0, skipped: 0, todo: 0, suites: 0 } },
    { ...meta, type: 'file_complete', file: file('alpha'), outcome: 'fail', passed: false, exitCode: 1 },
    { ...meta, type: 'run_complete', complete: true, success: false, files: [file('alpha')], counts: { files: 1, suites: 0, cases: 1, passed: 0, failed: 1, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 } },
  ].map(record => JSON.stringify(record)).join('\n') + '\n')
  let inspected = inspectShardReport(report)
  assert.deepEqual(inspected.structuralIssues, [])
  assert.ok(inspected.issues.some(issue => issue.kind === 'case' && issue.outcome === 'fail'))
  assert.ok(inspected.issues.some(issue => issue.kind === 'file' && issue.outcome === 'fail'))
  assert.equal(inspected.counts.failed, 1)
  assert.equal(isSoftReportOutcome('fail'), false)

  await writeFile(report, [
    { ...meta, type: 'run_start' },
    base('alpha', 'pass', { passed: true }),
    base('alpha', 'pass', { passed: true }),
    { ...meta, type: 'file_summary', file: file('beta'), success: false },
    '{broken',
    { ...meta, type: 'run_complete', complete: true, success: true, files: [file('alpha')], counts: { files: 1, suites: 0, cases: 2, passed: 2, failed: 0, skipped: 0, todo: 0, cancelled: 0, timedOut: 0 } },
    { ...meta, type: 'case', file: file('alpha'), fullName: 'late', outcome: 'pass', passed: true, line: 9, column: 1, occurrence: 1 },
  ].map(record => typeof record === 'string' ? record : JSON.stringify(record)).join('\n') + '\n')
  inspected = inspectShardReport(report)
  assert.ok(inspected.structuralIssues.some(issue => /could not be parsed/.test(issue)))
  assert.ok(inspected.structuralIssues.some(issue => /Report contains duplicate case/.test(issue)))
  assert.ok(inspected.structuralIssues.some(issue => /run_complete.counts.cases/.test(issue)))
  assert.ok(inspected.structuralIssues.some(issue => /records after run_complete/.test(issue)))
  assert.ok(inspected.issues.some(issue => issue.kind === 'file' && /file_summary.success=false/.test(issue.message)))

  await writeFile(report, `${JSON.stringify({ ...meta, type: 'run_start' })}\n`)
  inspected = inspectShardReport(report)
  assert.equal(inspected.readable, true)
  assert.ok(inspected.structuralIssues.some(issue => /missing run_complete/.test(issue)))
  const missing = inspectShardReport(join(directory, 'missing.jsonl'))
  assert.equal(missing.readable, false)
  assert.ok(missing.structuralIssues.some(issue => /Structured report file missing/.test(issue)))
})

test('CLI --dry-run outputs the full shard plan without writing files or starting tests', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'octoday-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const expectedFiles = discoverBrowserTestFiles(root)
  const heavyFile = expectedFiles[0]
  const durationsPath = join(directory, 'durations.json')
  await writeFile(durationsPath, JSON.stringify({ [heavyFile]: 5000 }))
  const groupsPath = join(directory, 'groups.json')
  await writeFile(groupsPath, JSON.stringify([['collaboration.spec.ts', 'collaboration-knowledge.spec.ts']]))
  const script = join(root, 'scripts', 'browser-tests.ts')
  const result = spawnSync(process.execPath, [
    script, '--dry-run', '--mode', 'shard', '--shards', '4', '--strategy', 'duration',
    '--diagnostic', '--durations', durationsPath, '--serial-groups', groupsPath,
  ], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const plan = JSON.parse(result.stdout) as {
    mode: string
    concurrency: number
    maxParallel: number
    shardCount: number
    strategy: string
    fileCount: number
    files: string[]
    unknownDurationFiles: string[]
    matchedDurationFiles: string[]
    serialGroups: string[][]
    serialGroupsSource: string | null
    diagnostic: boolean
    acceptanceMode: string
    durationsKind: string
    durationsError: string | null
    shards: Array<{ index: number; fileCount: number; files: string[]; plannedLoadMs: number }>
  }
  assert.equal(plan.mode, 'shard')
  assert.equal(plan.diagnostic, true)
  assert.equal(plan.acceptanceMode, 'diagnostic')
  assert.equal(plan.shardCount, 4)
  assert.equal(plan.strategy, 'duration')
  assert.equal(plan.concurrency, 1)
  assert.equal(plan.maxParallel, 2)
  assert.equal(plan.fileCount, expectedFiles.length)
  assert.deepEqual(plan.files, expectedFiles)
  assert.deepEqual(plan.matchedDurationFiles, [heavyFile])
  assert.equal(plan.unknownDurationFiles.includes(heavyFile), false)
  assert.deepEqual(plan.shards.map(shard => shard.index), [0, 1, 2, 3])
  const assigned = plan.shards.flatMap(shard => shard.files)
  assert.equal(assigned.length, expectedFiles.length)
  assert.deepEqual([...assigned].sort(), [...expectedFiles].sort())
  assert.equal(new Set(assigned).size, expectedFiles.length)
  for (const shard of plan.shards) assert.equal(shard.files.length, shard.fileCount)
  const heavy = plan.shards.find(shard => shard.files.includes(heavyFile))!
  assert.ok(heavy.plannedLoadMs >= 5000)
  assert.deepEqual(plan.serialGroups, [['tests/browser/collaboration-knowledge.spec.ts', 'tests/browser/collaboration.spec.ts']])
  assert.equal(plan.serialGroupsSource, groupsPath)
  const owners = new Set(plan.shards
    .filter(shard => shard.files.includes('tests/browser/collaboration.spec.ts'))
    .map(shard => shard.index))
  assert.equal(owners.size, 1)
  assert.ok(plan.shards.find(shard => shard.files.includes('tests/browser/collaboration.spec.ts'))!.files
    .includes('tests/browser/collaboration-knowledge.spec.ts'))
})

test('CLI returns a non-zero exit code for invalid arguments', () => {
  const script = join(root, 'scripts', 'browser-tests.ts')
  const result = spawnSync(process.execPath, [script, '--mode', 'invalid'], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /Error:/)
})
