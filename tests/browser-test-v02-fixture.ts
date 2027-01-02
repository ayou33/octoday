import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

export const repoRoot = fileURLToPath(new URL('../', import.meta.url))

export const SCRIPT_FILES = [
  'browser-tests.ts',
  'browser-tests-core.ts',
  'browser-tests-durations.ts',
  'browser-test-reporter.ts',
  'browser-test-verify.ts',
  'browser-test-report-shared.ts',
  'test-resource-registry.ts',
  'browser-tests-serial-groups.json',
]

export function defaultSpec(name: string): string {
  return [
    "import { test } from 'node:test'",
    "import assert from 'node:assert/strict'",
    `test('${name} passes', () => {`,
    "  assert.equal(process.env.OCTODAY_TEST_NOTIFICATIONS, 'silent')",
    "  assert.equal(process.env.OCTODAY_DISABLE_COLLAB_NOTICES, '1')",
    '  assert.equal(1, 1)',
    '})',
    '',
  ].join('\n')
}

export async function createFixture(
  t: TestContext,
  specs?: Record<string, string>,
  options: { specDir?: string } = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'octoday-v02-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  await mkdir(join(dir, 'scripts'), { recursive: true })
  const specDir = options.specDir ?? join(dir, 'tests', 'browser')
  await mkdir(specDir, { recursive: true })
  for (const file of SCRIPT_FILES) {
    await copyFile(join(repoRoot, 'scripts', file), join(dir, 'scripts', file))
  }
  await copyFile(join(repoRoot, 'package.json'), join(dir, 'package.json'))
  await copyFile(join(repoRoot, 'pnpm-lock.yaml'), join(dir, 'pnpm-lock.yaml'))
  const entries = specs ?? {
    'alpha.spec.ts': defaultSpec('alpha'),
    'beta.spec.ts': defaultSpec('beta'),
    'gamma.spec.ts': defaultSpec('gamma'),
    'delta.spec.ts': defaultSpec('delta'),
  }
  for (const [name, content] of Object.entries(entries)) {
    const target = join(specDir, name)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, content, 'utf8')
  }
  return dir
}

export function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'OCTODAY_TEST_NOTIFICATIONS', 'OCTODAY_TEST_NOTIFICATIONS_LOG', 'OCTODAY_DISABLE_COLLAB_NOTICES',
    'OCTODAY_TEST_DESKTOP_LOG', 'OCTODAY_TEST_ENV_PROBE', 'OCTODAY_TEST_RESOURCE_DIR',
  ]) delete env[key]
  return env
}

export function runRunner(cwd: string, args: string[], timeout = 90_000, extraEnv: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [join(cwd, 'scripts', 'browser-tests.ts'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: { ...cleanEnv(), ...extraEnv },
  })
}

export function runVerify(cwd: string, args: string[]) {
  const result = spawnSync(process.execPath, [join(cwd, 'scripts', 'browser-test-verify.ts'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: cleanEnv(),
  })
  let json: Record<string, any> | null = null
  try {
    json = JSON.parse(result.stdout) as Record<string, any>
  } catch {
    json = null
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json }
}

export function readManifest(runDir: string): Record<string, any> {
  return JSON.parse(readFileSync(join(runDir, 'manifest.json'), 'utf8')) as Record<string, any>
}

export function reportRecords(runDir: string, shardIndex = 0): Array<Record<string, any>> {
  const manifest = readManifest(runDir)
  const shard = manifest.shards.find((entry: Record<string, any>) => entry.index === shardIndex)
  assert.ok(shard, `shard ${shardIndex} exists`)
  return readFileSync(shard.reportFile as string, 'utf8')
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line) as Record<string, any>)
}

export async function cloneRun(
  source: string,
  target: string,
  mutate?: (manifest: Record<string, any>, reportPaths: string[]) => void,
): Promise<void> {
  await cp(source, target, { recursive: true })
  const manifestPath = join(target, 'manifest.json')
  const manifest = readManifest(target)
  const dirFor: Record<string, string> = {
    reportFile: 'reports',
    durationsFile: 'reports',
    stdoutFile: 'logs',
    stderrFile: 'logs',
    notificationLogFile: 'logs',
  }
  const reportPaths: string[] = []
  for (const shard of manifest.shards ?? []) {
    for (const [key, subdir] of Object.entries(dirFor)) {
      if (typeof shard[key] === 'string') {
        shard[key] = join(target, subdir, basename(shard[key]))
      }
    }
    if (typeof shard.reportFile === 'string') reportPaths.push(shard.reportFile)
  }
  if (mutate) mutate(manifest, reportPaths)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}
