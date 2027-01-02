import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { sweepResourceRecords } from '../scripts/test-resource-registry.ts'
import {
  browserHarness, cleanupBrowserHarness, combineCleanupErrors, harness, initializeHarnessDirectory,
  runCleanupChain, serve, terminateChildProcess, trackOwnedDirectory,
} from './support.ts'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const exitFixture = fileURLToPath(new URL('./fixtures/v01-cleanup/exit-cleanup-child.ts', import.meta.url))
const RESOURCE_ENV_KEYS = ['OCTODAY_TEST_RESOURCE_DIR', 'OCTODAY_TEST_RUN_ID', 'OCTODAY_TEST_SHARD_ID'] as const

async function isolatedTemp<T>(run: (root: string) => Promise<T>): Promise<T> {
  const previous = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  const base = await realpath(tmpdir())
  const root = await mkdtemp(join(base, 'octoday-v011-cleanup-'))
  process.env.TEMP = root
  process.env.TMP = root
  process.env.TMPDIR = root
  try {
    return await run(root)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function withResourceEnv<T>(
  values: Partial<Record<(typeof RESOURCE_ENV_KEYS)[number], string | undefined>>,
  run: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const key of RESOURCE_ENV_KEYS) previous.set(key, process.env[key])
  for (const key of RESOURCE_ENV_KEYS) {
    const value = values[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await run()
  } finally {
    for (const key of RESOURCE_ENV_KEYS) {
      const value = previous.get(key)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function readRegistry(registry: string): Promise<Array<Record<string, unknown> & { name: string }>> {
  if (!existsSync(registry)) return []
  const names = (await readdir(registry)).filter(name => name.endsWith('.json')).sort()
  return Promise.all(names.map(async name => ({
    name,
    ...JSON.parse(await readFile(join(registry, name), 'utf8')) as Record<string, unknown>,
  })))
}

async function harnessEntries(root: string): Promise<string[]> {
  return (await readdir(root)).filter(name => name.startsWith('front day test-'))
}

interface FakeChild extends EventEmitter {
  stdout: PassThrough
  stderr: PassThrough
  pid: number
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kills: Array<string | number | undefined>
  kill: (signal?: NodeJS.Signals | number) => boolean
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.pid = 43_210
  child.exitCode = null
  child.signalCode = null
  child.kills = []
  child.kill = (signal?: NodeJS.Signals | number) => {
    child.kills.push(signal)
    if (child.exitCode !== null || child.signalCode !== null) return false
    child.exitCode = 0
    queueMicrotask(() => child.emit('exit', 0, null))
    return true
  }
  return child
}

const pairingLine = 'OctoDay pairing ready 0123456789abcdef01234567\nhttp://127.0.0.1:43210\n'

async function withFakeSpawn<T>(
  t: TestContext,
  createChild: () => FakeChild,
  run: (state: { spawns: FakeChild[] }) => Promise<T>,
): Promise<T> {
  const childProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
  const state = { spawns: [] as FakeChild[] }
  const mock = t.mock.method(childProcess, 'spawn', () => {
    const child = createChild()
    state.spawns.push(child)
    return child as unknown as ChildProcess
  })
  syncBuiltinESMExports()
  try {
    return await run(state)
  } finally {
    mock.mock.restore()
    syncBuiltinESMExports()
  }
}

async function withFetch<T>(implementation: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = implementation
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

const readyPairingFetch: typeof fetch = async () => new Response('{}', {
  status: 200,
  headers: { 'content-type': 'application/json', 'set-cookie': 'octoday_session=test-cookie; Path=/' },
})

function fakeTestContext() {
  const state = { afterCalls: 0 }
  const t = { after: () => { state.afterCalls++ } } as unknown as TestContext
  return { t, state }
}

test('harness registers owned directories, writes run/shard records, and cleans idempotently', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-alpha', OCTODAY_TEST_SHARD_ID: '2' }, async () => {
      const h = await harness()
      assert.ok(h.dir.startsWith(root))
      await writeFile(join(h.project, 'work.txt'), 'data')
      const records = await readRegistry(registry)
      assert.equal(records.length, 1)
      assert.equal(records[0].version, 1)
      assert.equal(records[0].runId, 'run-alpha')
      assert.equal(records[0].shardId, '2')
      assert.equal(records[0].ownerPid, process.pid)
      assert.equal(records[0].kind, 'harness')
      assert.equal(records[0].path, h.dir)

      await h.cleanup()
      assert.equal(existsSync(h.dir), false)
      assert.deepEqual(await readRegistry(registry), [])
      await h.cleanup()
      assert.equal(existsSync(h.dir), false)

      const profileDir = join(root, 'synthetic-profile')
      await mkdir(profileDir)
      const profile = trackOwnedDirectory('profile', profileDir)
      const profileRecords = await readRegistry(registry)
      assert.equal(profileRecords.length, 1)
      assert.equal(profileRecords[0].kind, 'profile')
      assert.equal(profileRecords[0].path, profileDir)
      await profile.cleanup()
      assert.equal(existsSync(profileDir), false)
      profile.cleanupSync()
      assert.deepEqual(await readRegistry(registry), [])

      const concurrent = await harness()
      await Promise.all([concurrent.cleanup(), concurrent.cleanup()])
      assert.equal(existsSync(concurrent.dir), false)
      assert.deepEqual(await readRegistry(registry), [])
      assert.deepEqual(await harnessEntries(root), [])
    })
  })
})

test('ownership records use a local token when runner run/shard env is absent', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: undefined, OCTODAY_TEST_SHARD_ID: undefined }, async () => {
      const h = await harness()
      const [record] = await readRegistry(registry)
      assert.match(String(record.runId), /^local-/)
      assert.equal(record.shardId, null)
      assert.equal(record.ownerPid, process.pid)
      await h.cleanup()
      assert.deepEqual(await readRegistry(registry), [])
    })
  })
})

test('partial harness initialization failure and registration failure clean the created directory', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-b', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
      const dir = await mkdtemp(join(root, 'front day test-'))
      await writeFile(join(dir, 'test project'), 'not a directory')
      await assert.rejects(initializeHarnessDirectory(dir), /test project|EEXIST|ENOTDIR/)
      assert.equal(existsSync(dir), false)
      assert.deepEqual(await readRegistry(registry), [])
      assert.deepEqual(await harnessEntries(root), [])

      const file = join(root, 'registry-is-a-file')
      await writeFile(file, 'not a directory')
      await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: file }, async () => {
        await assert.rejects(harness())
      })
      assert.deepEqual(await harnessEntries(root), [])
      assert.deepEqual(await readRegistry(registry), [])
    })
  })
})

test('owned directory tracking rejects unsafe paths without deleting or recording them', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-s', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
      assert.throws(() => trackOwnedDirectory('harness', dirname(root)), /outside the OS temporary directory/)
      assert.throws(() => trackOwnedDirectory('harness', root), /outside the OS temporary directory/)
      assert.throws(() => trackOwnedDirectory('harness', 'relative/dir'), /must be absolute/)
      assert.throws(() => trackOwnedDirectory('harness', join(root, 'missing-dir')), /unavailable/)
      const file = join(root, 'not-a-directory')
      await writeFile(file, 'file')
      assert.throws(() => trackOwnedDirectory('harness', file), /not a directory/)
      assert.equal(existsSync(file), true)
      assert.deepEqual(await readRegistry(registry), [])
    })
  })
})

test('browserHarness cleans up on environment and harness setup failures', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-c', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
      const { t, state } = fakeTestContext()
      let cleanupCalls = 0
      await assert.rejects(
        browserHarness(t, {
          env: () => ({ OCTODAY_TEST_NOTIFICATIONS: 'bogus' }),
          cleanup: () => { cleanupCalls++ },
        }),
        /OCTODAY_TEST_NOTIFICATIONS accepts only/,
      )
      assert.equal(cleanupCalls, 1)
      assert.equal(state.afterCalls, 0)
      assert.deepEqual(await harnessEntries(root), [])
      assert.deepEqual(await readRegistry(registry), [])

      let secondCleanupCalls = 0
      await assert.rejects(
        browserHarness(t, {
          env: () => { throw new Error('env callback failed') },
          cleanup: () => { secondCleanupCalls++ },
        }),
        /env callback failed/,
      )
      assert.equal(secondCleanupCalls, 1)
      assert.equal(state.afterCalls, 0)
      assert.deepEqual(await harnessEntries(root), [])
      assert.deepEqual(await readRegistry(registry), [])
    })
  })
})

test('browserHarness cleans partial resources when browser launch fails', async t => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    const previousBrowser = process.env.OCTODAY_BROWSER
    process.env.OCTODAY_BROWSER = join(root, 'missing-browser-executable')
    try {
      await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-d', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
        await withFetch(readyPairingFetch, async () => {
          await withFakeSpawn(t, () => {
            const child = fakeChild()
            queueMicrotask(() => child.stdout.write(pairingLine))
            return child
          }, async state => {
            const { t: fakeT, state: contextState } = fakeTestContext()
            let cleanupCalls = 0
            await assert.rejects(
              browserHarness(fakeT, { cleanup: () => { cleanupCalls++ } }),
              /Failed to launch chromium|doesn't exist/i,
            )
            assert.equal(cleanupCalls, 1)
            assert.equal(contextState.afterCalls, 0)
            assert.equal(state.spawns.length, 1)
            assert.ok(state.spawns[0].kills.length >= 1)
            assert.equal(state.spawns[0].exitCode !== null || state.spawns[0].signalCode !== null, true)
            assert.deepEqual(await harnessEntries(root), [])
            assert.deepEqual(await readRegistry(registry), [])
          })
        })
      })
    } finally {
      if (previousBrowser === undefined) delete process.env.OCTODAY_BROWSER
      else process.env.OCTODAY_BROWSER = previousBrowser
    }
  })
})

test('serve startup and pairing failures preserve the original error and stop the owned child', async t => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-e', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
      const h = await harness()
      try {
        // Startup failure: child exits before announcing an address.
        await withFakeSpawn(t, () => {
          const child = fakeChild()
          queueMicrotask(() => {
            child.exitCode = 7
            child.emit('exit', 7, null)
          })
          return child
        }, async state => {
          await assert.rejects(serve(h.dir), /Test service exited with code 7/)
          assert.equal(state.spawns[0].kills.length, 0)
        })

        // Pairing fetch rejection.
        await withFakeSpawn(t, () => {
          const child = fakeChild()
          queueMicrotask(() => child.stdout.write(pairingLine))
          return child
        }, async state => {
          await withFetch(async () => { throw new Error('pairing network down') }, async () => {
            await assert.rejects(serve(h.dir), /pairing network down/)
          })
          assert.ok(state.spawns[0].kills.length >= 1)
          assert.equal(state.spawns[0].exitCode !== null || state.spawns[0].signalCode !== null, true)
        })

        // Missing pairing cookie.
        await withFakeSpawn(t, () => {
          const child = fakeChild()
          queueMicrotask(() => child.stdout.write(pairingLine))
          return child
        }, async state => {
          const missingCookieFetch: typeof fetch = async () => new Response('{}', { status: 200 })
          await withFetch(missingCookieFetch, async () => {
            await assert.rejects(serve(h.dir), /Fixture pairing failed/)
          })
          assert.ok(state.spawns[0].kills.length >= 1)
        })
      } finally {
        await h.cleanup()
      }
      assert.deepEqual(await harnessEntries(root), [])
      assert.deepEqual(await readRegistry(registry), [])
    })
  })
})

test('serve stop is idempotent and terminateChildProcess is bounded and repeatable', async t => {
  await isolatedTemp(async root => {
    const h = await harness()
    try {
      await withFetch(readyPairingFetch, async () => {
        await withFakeSpawn(t, () => {
          const child = fakeChild()
          queueMicrotask(() => child.stdout.write(pairingLine))
          return child
        }, async state => {
          const app = await serve(h.dir)
          assert.equal(app.pid, 43_210)
          await Promise.all([app.stop(), app.stop()])
          assert.equal(state.spawns[0].kills.length, 1)
          await app.stop()
          assert.equal(state.spawns[0].kills.length, 1)
        })
      })
    } finally {
      await h.cleanup()
    }

    // A child that ignores the first signal is force-killed, then bounded with an error.
    const hung = fakeChild()
    hung.kills = []
    hung.kill = (signal?: NodeJS.Signals | number) => { hung.kills.push(signal); return true }
    const started = Date.now()
    await assert.rejects(
      terminateChildProcess(hung as unknown as ChildProcess, { timeoutMs: 20, forceGraceMs: 10 }),
      /did not exit within 30 ms/,
    )
    assert.ok(Date.now() - started < 1000)
    assert.deepEqual(hung.kills, ['SIGTERM', 'SIGKILL'])
    hung.exitCode = 0
    await terminateChildProcess(hung as unknown as ChildProcess, { timeoutMs: 20, forceGraceMs: 10 })
    assert.deepEqual(hung.kills, ['SIGTERM', 'SIGKILL'])
  })
})

test('cleanup chain visits every step after failures and preserves all errors', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-f', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
      const h = await harness()
      const order: string[] = []
      const browserError = new Error('browser close boom')
      const appError = new Error('app stop boom')
      const beforeError = new Error('before close boom')
      const dirError = new Error('harness cleanup boom')
      const customError = new Error('custom cleanup boom')
      await assert.rejects(
        cleanupBrowserHarness({
          options: {
            beforeClose: () => { order.push('beforeClose'); throw beforeError },
            cleanup: () => { order.push('cleanup'); throw customError },
          },
          browser: { close: () => { order.push('browser.close'); throw browserError } },
          app: { stop: async () => { order.push('app.stop'); throw appError } },
          h: { cleanup: async () => { order.push('harness.cleanup'); await h.cleanup(); throw dirError } },
        }),
        error => {
          assert.ok(error instanceof AggregateError)
          assert.deepEqual(error.errors, [beforeError, browserError, appError, dirError, customError])
          assert.match(error.message, /beforeClose: before close boom/)
          assert.match(error.message, /browser\.close: browser close boom/)
          assert.match(error.message, /app\.stop: app stop boom/)
          assert.match(error.message, /harness\.cleanup: harness cleanup boom/)
          assert.match(error.message, /cleanup: custom cleanup boom/)
          return true
        },
      )
      assert.deepEqual(order, ['beforeClose', 'browser.close', 'app.stop', 'harness.cleanup', 'cleanup'])
      assert.equal(existsSync(h.dir), false)
      assert.deepEqual(await readRegistry(registry), [])
    })
  })
})

test('cleanup chain continues after a failed directory cleanup and bounds hung close/stop', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    await withResourceEnv({ OCTODAY_TEST_RESOURCE_DIR: registry, OCTODAY_TEST_RUN_ID: 'run-g', OCTODAY_TEST_SHARD_ID: '0' }, async () => {
      const h = await harness()
      const order: string[] = []
      const dirError = new Error('directory removal refused')
      await assert.rejects(
        cleanupBrowserHarness({
          browser: { close: () => { order.push('browser.close') } },
          app: { stop: () => { order.push('app.stop') } },
          h: { cleanup: () => { order.push('harness.cleanup'); throw dirError } },
          options: { cleanup: () => { order.push('cleanup') } },
        }),
        error => {
          assert.ok(error instanceof AggregateError)
          assert.deepEqual(error.errors, [dirError])
          return true
        },
      )
      assert.deepEqual(order, ['browser.close', 'app.stop', 'harness.cleanup', 'cleanup'])
      await h.cleanup()
      assert.equal(existsSync(h.dir), false)
      assert.deepEqual(await readRegistry(registry), [])

      const visited: string[] = []
      const started = Date.now()
      await assert.rejects(
        cleanupBrowserHarness({
          browser: { close: () => { visited.push('browser.close'); return new Promise(() => {}) } },
          app: { stop: () => { visited.push('app.stop'); return new Promise(() => {}) } },
          h: { cleanup: () => { visited.push('harness.cleanup') } },
          options: { cleanup: () => { visited.push('cleanup') } },
        }, { browserCloseMs: 20, appStopMs: 20 }),
        error => {
          assert.ok(error instanceof AggregateError)
          assert.equal(error.errors.length, 2)
          assert.match(error.message, /browser\.close timed out after 20 ms/)
          assert.match(error.message, /app\.stop timed out after 20 ms/)
          return true
        },
      )
      assert.ok(Date.now() - started < 1000)
      assert.deepEqual(visited, ['browser.close', 'app.stop', 'harness.cleanup', 'cleanup'])
    })
  })
})

test('cleanup error aggregation preserves the primary test error first', () => {
  const primary = new Error('test assertion failed')
  const first = new Error('cleanup 1')
  const second = new Error('cleanup 2')
  const combined = combineCleanupErrors(primary, new AggregateError([first, second], 'Cleanup failed: a: cleanup 1; b: cleanup 2'))
  assert.ok(combined instanceof AggregateError)
  assert.deepEqual(combined.errors, [primary, first, second])
  assert.equal(combined.cause, primary)
  assert.match(combined.message, /test assertion failed/)
  assert.match(combined.message, /cleanup 1/)
  assert.match(combined.message, /cleanup 2/)
  assert.equal(combineCleanupErrors(primary, undefined), primary)

  const visited: string[] = []
  return assert.rejects(
    runCleanupChain([
      { name: 'first', run: () => { visited.push('first'); throw new Error('first failed') } },
      { name: 'second', run: () => { visited.push('second') } },
    ]),
    error => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 1)
      assert.match(error.message, /first: first failed/)
      return true
    },
  ).then(() => assert.deepEqual(visited, ['first', 'second']))
})

test('process exit hook cleans owned directories on normal exit; abrupt death relies on the resource sweep', async () => {
  await isolatedTemp(async root => {
    const registry = join(root, 'registry')
    const runChild = (mode: string) => new Promise<{ code: number | null; signal: NodeJS.Signals | null; payload: { dir: string }; stderr: string }>((resolvePromise, rejectPromise) => {
      const child = spawn(process.execPath, [exitFixture, mode], {
        cwd: repoRoot,
        env: {
          ...process.env,
          TEMP: root, TMP: root, TMPDIR: root,
          OCTODAY_TEST_RESOURCE_DIR: registry,
          OCTODAY_TEST_RUN_ID: 'run-exit',
          OCTODAY_TEST_SHARD_ID: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', text => { stdout += text })
      child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
      child.once('error', rejectPromise)
      child.once('close', (code, signal) => {
        const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1)
        if (!line) { rejectPromise(new Error(`child exited without payload (code=${code}, signal=${signal}): ${stderr}`)); return }
        resolvePromise({ code, signal, payload: JSON.parse(line) as { dir: string }, stderr })
      })
    })

    const graceful = await runChild('normal')
    assert.equal(graceful.code, 0)
    assert.equal(graceful.stderr, '')
    assert.equal(existsSync(graceful.payload.dir), false)
    assert.deepEqual(await readRegistry(registry), [])

    const abrupt = await runChild('abrupt')
    assert.notEqual(abrupt.code, 0)
    // Without an outer executor, SIGKILL/abrupt child death cannot run JS exit hooks.
    assert.equal(existsSync(abrupt.payload.dir), true)
    const records = await readRegistry(registry)
    assert.equal(records.length, 1)
    assert.equal(records[0].runId, 'run-exit')
    assert.equal(records[0].shardId, '0')
    assert.equal(records[0].path, abrupt.payload.dir)
    assert.equal(records[0].ownerPid !== process.pid, true)

    const sweep = sweepResourceRecords(registry, { runId: 'run-exit', shardId: '0' })
    assert.deepEqual(sweep.removed, [abrupt.payload.dir])
    assert.deepEqual(sweep.errors, [])
    assert.equal(existsSync(abrupt.payload.dir), false)
    assert.deepEqual(await readRegistry(registry), [])
    const again = sweepResourceRecords(registry, { runId: 'run-exit', shardId: '0' })
    assert.deepEqual(again.removed, [])
    assert.deepEqual(again.errors, [])
  })
})
