import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  BROWSER_ENV_VAR,
  EXIT_FAILURE,
  EXIT_OK,
  EXIT_USAGE,
  parsePreflightOptions,
  parseVersionFromOutput,
  resolveRunnerBrowserPath,
  runBrowserPreflight,
  runCli,
  type PreflightCliOptions,
  type PreflightDeps,
} from '../scripts/ci-browser-preflight.ts'

const root = resolve(import.meta.dirname, '..')
const scriptPath = resolve(root, 'scripts/ci-browser-preflight.ts')

const ELF_HEADER = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00])
const PE_HEADER = Buffer.from([0x4d, 0x5a, 0x90, 0x00])
const MACH_O_HEADER = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01])

function tempDir(t: TestContext, prefix = 'octoday-ci-browser-preflight-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

function writeFixture(dir: string, name: string, content: Buffer | string): string {
  const filePath = join(dir, name)
  writeFileSync(filePath, content)
  return filePath
}

function optionsFor(input: Partial<PreflightCliOptions> & { candidates?: string[] }): PreflightCliOptions {
  return {
    platform: 'linux',
    browser: null,
    candidates: [],
    githubEnv: null,
    githubSummary: null,
    githubOutput: null,
    help: false,
    ...input,
  }
}

function successfulVersion(stdout = 'Chromium 141.0.7390.54\n'): PreflightDeps['runVersion'] {
  return () => ({ launched: true, status: 0, stdout, stderr: '', errorCode: null, errorMessage: null })
}

function linuxExecutableStat(mode = 0o100755): PreflightDeps['statFile'] {
  return () => ({ isFile: () => true, mode })
}

function readGithubEnv(filePath: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    values[line.slice(0, separator)] = line.slice(separator + 1)
  }
  return values
}

test('available Linux browser is verified, versioned, exported through OCTODAY_BROWSER, and matches runner resolution', t => {
  const dir = tempDir(t)
  const browser = writeFixture(dir, 'google-chrome', ELF_HEADER)
  const githubEnv = writeFixture(dir, 'github_env', '')
  const githubOutput = writeFixture(dir, 'github_output', '')
  const githubSummary = writeFixture(dir, 'github_summary', '')

  const result = runBrowserPreflight(optionsFor({
    platform: 'linux',
    candidates: [browser],
    githubEnv,
    githubOutput,
    githubSummary,
  }), {
    env: {},
    statFile: linuxExecutableStat(0o100755),
    runVersion: successfulVersion('Google Chrome 141.0.7390.54 \n'),
  })

  assert.equal(result.exitCode, EXIT_OK)
  assert.equal(result.status, 'success')
  assert.equal(result.failure, null)
  assert.equal(result.envWritten, true)
  assert.deepEqual(result.selected, {
    name: 'chrome',
    version: '141.0.7390.54',
    source: 'candidate',
    path: browser,
    platform: 'linux',
  })
  assert.equal(result.runnerResolvedPath, browser)

  const envText = readFileSync(githubEnv, 'utf8')
  assert.equal(envText, `${BROWSER_ENV_VAR}=${browser}\n`)
  assert.equal(envText.includes('FRONT_DAY_BROWSER'), false)

  const exportedEnv = readGithubEnv(githubEnv)
  assert.equal(exportedEnv.OCTODAY_BROWSER, browser)
  // The harness and runner prefer OCTODAY_BROWSER, so the exported value is
  // the executable they resolve.
  assert.equal(resolveRunnerBrowserPath(exportedEnv, 'linux'), browser)
  assert.equal(resolveRunnerBrowserPath({ ...exportedEnv, OCTODAY_BROWSER: browser }, 'linux'), browser)

  const outputs = readFileSync(githubOutput, 'utf8')
  assert.match(outputs, /^browser_preflight_status=success$/m)
  assert.match(outputs, new RegExp(`^browser_path=${browser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'))
  assert.match(outputs, /^browser_name=chrome$/m)
  assert.match(outputs, /^browser_version=141\.0\.7390\.54$/m)
  assert.match(outputs, /^browser_source=candidate$/m)
  assert.match(outputs, /^browser_platform=linux$/m)

  const summary = readFileSync(githubSummary, 'utf8')
  assert.match(summary, /Status: \*\*passed\*\*/)
  assert.match(summary, /\| Browser \| chrome \|/)
  assert.match(summary, /141\.0\.7390\.54/)
  assert.match(summary, /OCTODAY_BROWSER/)
})

test('explicit environment override is used as the single candidate and keeps its source', t => {
  const dir = tempDir(t)
  const browser = writeFixture(dir, 'custom-browser', ELF_HEADER)
  const githubEnv = writeFixture(dir, 'github_env', '')

  const result = runBrowserPreflight(optionsFor({
    platform: 'linux',
    candidates: ['/nonexistent/ignored-by-env'],
    githubEnv,
  }), {
    env: { OCTODAY_BROWSER: browser },
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion('Mozilla Chrome 140.0.7339.80\n'),
  })

  assert.equal(result.exitCode, EXIT_OK)
  assert.equal(result.selected?.source, 'env:OCTODAY_BROWSER')
  assert.equal(result.selected?.path, browser)
  assert.equal(readGithubEnv(githubEnv).OCTODAY_BROWSER, browser)
})

test('missing candidate fails clearly without writing OCTODAY_BROWSER', t => {
  const dir = tempDir(t)
  const githubEnv = writeFixture(dir, 'github_env', '')
  const githubOutput = writeFixture(dir, 'github_output', '')
  const githubSummary = writeFixture(dir, 'github_summary', '')
  const missing = join(dir, 'no-such-browser')

  const result = runBrowserPreflight(optionsFor({
    platform: 'linux',
    candidates: [missing],
    githubEnv,
    githubOutput,
    githubSummary,
  }), { env: {} })

  assert.equal(result.exitCode, EXIT_FAILURE)
  assert.equal(result.status, 'failed')
  assert.equal(result.failure?.code, 'missing')
  assert.equal(result.selected, null)
  assert.equal(result.envWritten, false)
  assert.equal(result.attempts.length, 1)
  assert.equal(result.attempts[0].status, 'missing')
  assert.equal(readFileSync(githubEnv, 'utf8'), '')
  assert.match(readFileSync(githubOutput, 'utf8'), /^browser_preflight_failure=missing$/m)
  assert.match(readFileSync(githubSummary, 'utf8'), /Failure classification: `missing`/)
})

test('non-executable regular files and directories fail as not_executable on Linux', t => {
  const dir = tempDir(t)
  const regular = writeFixture(dir, 'not-executable', ELF_HEADER)
  const notExecutable = runBrowserPreflight(optionsFor({ candidates: [regular] }), {
    env: {},
    statFile: linuxExecutableStat(0o100644),
    runVersion: () => { throw new Error('version probe must not run for a non-executable file') },
  })
  assert.equal(notExecutable.exitCode, EXIT_FAILURE)
  assert.equal(notExecutable.failure?.code, 'not_executable')
  assert.match(notExecutable.failure?.message ?? '', /no execute permission/)

  const directoryAsBrowser = runBrowserPreflight(optionsFor({ candidates: [dir] }), {
    env: {},
    statFile: () => ({ isFile: () => false, mode: 0o040755 }),
  })
  assert.equal(directoryAsBrowser.exitCode, EXIT_FAILURE)
  assert.equal(directoryAsBrowser.failure?.code, 'not_executable')
  assert.match(directoryAsBrowser.failure?.message ?? '', /not a regular file/)
})

test('platform mismatch is detected from executable magic before any version probe', t => {
  const dir = tempDir(t)
  const peForLinux = writeFixture(dir, 'chrome.exe', PE_HEADER)
  let probed = false
  const mismatch = runBrowserPreflight(optionsFor({ platform: 'linux', candidates: [peForLinux] }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: () => { probed = true; return { launched: true, status: 0, stdout: 'v1.2.3', stderr: '', errorCode: null, errorMessage: null } },
  })
  assert.equal(mismatch.exitCode, EXIT_FAILURE)
  assert.equal(mismatch.failure?.code, 'platform_mismatch')
  assert.equal(probed, false)

  const elfForWindows = writeFixture(dir, 'linux-chrome', ELF_HEADER)
  const windowsMismatch = runBrowserPreflight(optionsFor({ platform: 'win32', candidates: [elfForWindows] }), {
    env: {},
    statFile: () => ({ isFile: () => true, mode: 0o100666 }),
  })
  assert.equal(windowsMismatch.exitCode, EXIT_FAILURE)
  assert.equal(windowsMismatch.failure?.code, 'platform_mismatch')

  // Windows fixtures with a PE header, Darwin fixtures with a Mach-O header,
  // and shebang wrapper scripts are accepted as platform-appropriate formats.
  const windowsEnv = writeFixture(dir, 'windows_env', '')
  const windowsFixture = runBrowserPreflight(optionsFor({ platform: 'win32', candidates: [peForLinux], githubEnv: windowsEnv }), {
    env: {},
    statFile: () => ({ isFile: () => true, mode: 0o100666 }),
    runVersion: successfulVersion('141.0.7390.54'),
  })
  assert.equal(windowsFixture.exitCode, EXIT_OK)
  assert.equal(readGithubEnv(windowsEnv).OCTODAY_BROWSER, peForLinux)

  const machOForDarwin = writeFixture(dir, 'darwin-chrome', MACH_O_HEADER)
  const darwinEnv = writeFixture(dir, 'darwin_env', '')
  const darwinFixture = runBrowserPreflight(optionsFor({ platform: 'darwin', candidates: [machOForDarwin], githubEnv: darwinEnv }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion('141.0.7390.54'),
  })
  assert.equal(darwinFixture.exitCode, EXIT_OK)

  const wrapper = writeFixture(dir, 'chrome-wrapper', '#!/bin/sh\nexec /usr/bin/google-chrome "$@"\n')
  const wrapperEnv = writeFixture(dir, 'wrapper_env', '')
  const wrapperResult = runBrowserPreflight(optionsFor({ platform: 'linux', candidates: [wrapper], githubEnv: wrapperEnv }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion('141.0.7390.54'),
  })
  assert.equal(wrapperResult.exitCode, EXIT_OK)
})

test('version probe failures are classified as version_failed', t => {
  const dir = tempDir(t)
  const browser = writeFixture(dir, 'chromium', ELF_HEADER)

  const noVersion = runBrowserPreflight(optionsFor({ candidates: [browser] }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion('browser started without a recognizable version\n'),
  })
  assert.equal(noVersion.exitCode, EXIT_FAILURE)
  assert.equal(noVersion.failure?.code, 'version_failed')
  assert.match(noVersion.failure?.message ?? '', /did not contain a recognizable version/)

  const nonZero = runBrowserPreflight(optionsFor({ candidates: [browser] }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: () => ({ launched: true, status: 3, stdout: 'Chromium 141.0.7390.54', stderr: 'boom', errorCode: null, errorMessage: null }),
  })
  assert.equal(nonZero.exitCode, EXIT_FAILURE)
  assert.equal(nonZero.failure?.code, 'version_failed')
  assert.match(nonZero.failure?.message ?? '', /status 3/)
})

test('process launch errors are classified as launch_failed', t => {
  const dir = tempDir(t)
  const browser = writeFixture(dir, 'chromium', ELF_HEADER)

  const result = runBrowserPreflight(optionsFor({ candidates: [browser] }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: () => ({ launched: false, status: null, stdout: '', stderr: '', errorCode: 'EACCES', errorMessage: 'permission denied' }),
  })
  assert.equal(result.exitCode, EXIT_FAILURE)
  assert.equal(result.failure?.code, 'launch_failed')
  assert.match(result.failure?.message ?? '', /EACCES/)
})

test('runner resolution mismatch fails as path_mismatch and does not export a browser', t => {
  const dir = tempDir(t)
  const browser = writeFixture(dir, 'google-chrome', ELF_HEADER)
  const githubEnv = writeFixture(dir, 'github_env', '')

  const result = runBrowserPreflight(optionsFor({
    platform: 'linux',
    candidates: [browser],
    githubEnv,
  }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion(),
    resolveRunner: () => join(dir, 'different-browser'),
  })

  assert.equal(result.exitCode, EXIT_FAILURE)
  assert.equal(result.failure?.code, 'path_mismatch')
  assert.equal(result.selected, null)
  assert.equal(result.envWritten, false)
  assert.equal(readFileSync(githubEnv, 'utf8'), '')

  // Without a GITHUB_ENV export, an explicit CLI candidate does not affect
  // what the runner resolves, so preflight refuses to continue.
  const noGithubEnv = runBrowserPreflight(optionsFor({
    platform: 'linux',
    browser,
  }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion(),
    resolveRunner: env => resolveRunnerBrowserPath(env, 'linux', () => false),
  })
  assert.equal(noGithubEnv.exitCode, EXIT_FAILURE)
  assert.equal(noGithubEnv.failure?.code, 'path_mismatch')
  assert.match(noGithubEnv.failure?.message ?? '', /pass --github-env/)
})

test('GITHUB_ENV write failures are reported and never claim success', t => {
  const dir = tempDir(t)
  const browser = writeFixture(dir, 'google-chrome', ELF_HEADER)
  const githubEnv = join(dir, 'github_env')
  writeFileSync(githubEnv, '')
  const githubOutput = writeFixture(dir, 'github_output', '')

  const result = runBrowserPreflight(optionsFor({
    platform: 'linux',
    candidates: [browser],
    githubEnv,
    githubOutput,
  }), {
    env: {},
    statFile: linuxExecutableStat(),
    runVersion: successfulVersion(),
    appendFile: (filePath, text) => {
      if (filePath === githubEnv) throw new Error('simulated disk failure')
      writeFileSync(filePath, text, { flag: 'a' })
    },
  })

  assert.equal(result.exitCode, EXIT_FAILURE)
  assert.equal(result.failure?.code, 'env_write_failed')
  assert.equal(result.status, 'failed')
  assert.match(readFileSync(githubOutput, 'utf8'), /^browser_preflight_failure=env_write_failed$/m)
})

test('runner browser resolution prefers OCTODAY_BROWSER then FRONT_DAY_BROWSER then explicit candidates', () => {
  assert.equal(resolveRunnerBrowserPath({ OCTODAY_BROWSER: '/env/chrome', FRONT_DAY_BROWSER: '/fallback/chrome' }, 'linux'), '/env/chrome')
  assert.equal(resolveRunnerBrowserPath({ FRONT_DAY_BROWSER: '/fallback/chrome' }, 'linux'), '/fallback/chrome')
  assert.equal(resolveRunnerBrowserPath({}, 'linux', candidate => candidate === '/usr/bin/chromium'), '/usr/bin/chromium')
  assert.equal(resolveRunnerBrowserPath({}, 'linux', () => false), undefined)
})

test('option parsing validates platform, options, and help', () => {
  assert.equal(parseVersionFromOutput('Google Chrome 141.0.7390.54 '), '141.0.7390.54')
  assert.equal(parseVersionFromOutput('node v24.13.0'), '24.13.0')
  assert.equal(parseVersionFromOutput('no version'), null)

  const parsed = parsePreflightOptions([
    '--platform', 'linux',
    '--candidate', '/a/chrome',
    '--candidate', '/b/chromium',
    '--github-env', '/tmp/env',
    '--github-output', '/tmp/out',
    '--github-summary', '/tmp/summary',
  ])
  assert.equal(parsed.platform, 'linux')
  assert.deepEqual(parsed.candidates, ['/a/chrome', '/b/chromium'])
  assert.equal(parsed.browser, null)
  assert.equal(parsed.githubEnv, '/tmp/env')
  assert.equal(parsed.githubSummary, '/tmp/summary')

  assert.throws(() => parsePreflightOptions(['--platform', 'solaris']), /--platform must be one of/)
  assert.throws(() => parsePreflightOptions(['--candidate', '']), /non-empty/)
  assert.throws(() => parsePreflightOptions(['positional']), /Unexpected argument/)
})

test('CLI verifies a real executable (current Node binary) and writes GitHub files', t => {
  const dir = tempDir(t)
  const githubEnv = writeFixture(dir, 'github_env', '')
  const githubOutput = writeFixture(dir, 'github_output', '')
  const githubSummary = writeFixture(dir, 'github_summary', '')

  const completed = spawnSync(process.execPath, [
    scriptPath,
    '--platform', process.platform,
    '--browser', process.execPath,
    '--github-env', githubEnv,
    '--github-output', githubOutput,
    '--github-summary', githubSummary,
  ], { encoding: 'utf8', timeout: 30_000 })

  assert.equal(completed.status, EXIT_OK, `stdout: ${completed.stdout}\nstderr: ${completed.stderr}`)
  const exported = readGithubEnv(githubEnv)
  assert.equal(exported.OCTODAY_BROWSER, process.execPath)
  assert.match(readFileSync(githubOutput, 'utf8'), /^browser_preflight_status=success$/m)
  assert.match(readFileSync(githubOutput, 'utf8'), /^browser_version=\d+\.\d+\.\d+/m)
  assert.match(readFileSync(githubSummary, 'utf8'), /CI browser preflight/)
  assert.equal(existsSync(githubEnv), true)
})

test('CLI exits nonzero with a clear classification for a missing browser and usage errors', t => {
  const dir = tempDir(t)
  const githubEnv = join(dir, 'github_env')
  writeFileSync(githubEnv, '')
  const missing = spawnSync(process.execPath, [
    scriptPath,
    '--platform', 'linux',
    '--browser', join(dir, 'missing-chrome'),
    '--github-env', githubEnv,
  ], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(missing.status, EXIT_FAILURE)
  assert.match(missing.stderr, /failed \[missing\]/)
  assert.equal(readFileSync(githubEnv, 'utf8'), '')

  const usage = spawnSync(process.execPath, [scriptPath, '--platform', 'solaris'], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(usage.status, EXIT_USAGE)
  assert.match(usage.stderr, /usage error/)

  const help = spawnSync(process.execPath, [scriptPath, '--help'], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(help.status, EXIT_OK)
  assert.match(help.stdout, /OCTODAY_BROWSER/)
})

test('in-process CLI runner reports failures on stderr and returns the classification exit code', t => {
  const dir = tempDir(t)
  const storedOut: string[] = []
  const storedErr: string[] = []
  const originalStdout = process.stdout.write.bind(process.stdout)
  const originalStderr = process.stderr.write.bind(process.stderr)
  const capture = (target: string[]) => ((chunk: string | Uint8Array) => {
    target.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return true
  }) as typeof process.stderr.write
  process.stdout.write = capture(storedOut)
  process.stderr.write = capture(storedErr)
  try {
    const exitCode = runCli([
      '--platform', 'linux',
      '--browser', join(dir, 'missing'),
    ], { env: {} })
    assert.equal(exitCode, EXIT_FAILURE)
    assert.match(storedErr.join(''), /failed \[missing\]/)
    assert.match(storedOut.join(''), /probe cli .*missing: missing/)
  } finally {
    process.stdout.write = originalStdout
    process.stderr.write = originalStderr
  }

  process.stderr.write = capture(storedErr)
  try {
    const exitCode = runCli(['--platform', 'bogus'], { env: {} })
    assert.equal(exitCode, EXIT_USAGE)
    assert.match(storedErr.join(''), /usage error/)
  } finally {
    process.stderr.write = originalStderr
  }
})
