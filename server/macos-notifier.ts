import { constants } from 'node:fs'
import { access, copyFile, cp, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { childEnvironment } from './security.ts'

type CommandRunner = (program: string, args: string[], timeout?: number) => Promise<string>

type NotifierSource = {
  sourceApp: string
  binaryName: string
  binaryRealPath: string
}

export type MacNotifierPreparerOptions = {
  command: CommandRunner
  iconFile?: string
  cacheDirectory?: string
  pathEnv?: string
}

const plistBuddy = '/usr/libexec/PlistBuddy'
const codesign = '/usr/bin/codesign'
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const bundleName = 'OctoDay.app'
const stampVersion = 'octoday-icon-v1'

function sourceFromBinary(binaryPath: string): Omit<NotifierSource, 'binaryRealPath'> | undefined {
  const match = /^(.*\.app)[/\\]Contents[/\\]MacOS[/\\]([^/\\]+)$/.exec(binaryPath)
  return match ? { sourceApp: match[1], binaryName: match[2] } : undefined
}

async function readPrefix(path: string, limit = 32_768) {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(limit)
    const { bytesRead } = await handle.read(buffer, 0, limit, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

// Resolves direct .app binaries as well as Homebrew's wrapper script (write_exec_script).
export async function findTerminalNotifierSource(pathEnv: string): Promise<NotifierSource | undefined> {
  for (const directory of pathEnv.split(delimiter).filter(Boolean)) {
    const candidate = join(directory, 'terminal-notifier')
    try {
      if (!(await stat(candidate)).isFile()) continue
      await access(candidate, constants.X_OK)
      const resolved = await realpath(candidate)
      const direct = sourceFromBinary(resolved)
      if (direct) return { ...direct, binaryRealPath: resolved }
      const match = /((?:\/|[A-Za-z]:[\\/])[^"'\n\r\0]+?\.app[/\\]Contents[/\\]MacOS[/\\][^"'\n\r\0/\\]+)/.exec(await readPrefix(candidate))
      if (!match) continue
      const target = await realpath(match[1])
      const wrapped = sourceFromBinary(target)
      if (wrapped) return { ...wrapped, binaryRealPath: target }
    } catch { /* try the next PATH entry */ }
  }
  return undefined
}

async function setPlistString(plist: string, key: string, value: string, command: CommandRunner) {
  if (!/^[\w.]+$/.test(key) || !/^[\w.-]+$/.test(value)) throw new Error(`Invalid plist field ${key}`)
  try { await command(plistBuddy, ['-c', `Set :${key} ${value}`, plist]) }
  catch { await command(plistBuddy, ['-c', `Add :${key} string ${value}`, plist]) }
}

export function createMacNotifierPreparer(options: MacNotifierPreparerOptions) {
  const iconFile = options.iconFile ?? fileURLToPath(new URL('./assets/octoday.icns', import.meta.url))
  const cacheDirectory = options.cacheDirectory ?? join(homedir(), 'Library', 'Caches', 'OctoDay')
  let inflight: Promise<string> | undefined
  let memo: { stamp: string; program: string } | undefined

  const exists = async (path: string) => access(path).then(() => true, () => false)

  async function prepare() {
    const pathEnv = options.pathEnv ?? childEnvironment().PATH ?? ''
    const source = await findTerminalNotifierSource(pathEnv)
    if (!source) return undefined
    const info = await stat(source.binaryRealPath)
    const stamp = [stampVersion, source.sourceApp, source.binaryRealPath, `${info.mtimeMs}:${info.size}`].join('\n')
    if (memo?.stamp === stamp && await exists(memo.program)) return memo.program
    if (!inflight) inflight = build(source, stamp).finally(() => { inflight = undefined })
    return inflight
  }

  async function build(source: NotifierSource, stamp: string): Promise<string> {
    const destApp = join(cacheDirectory, bundleName)
    const stampFile = join(cacheDirectory, 'notifier-stamp.txt')
    const destProgram = join(destApp, 'Contents', 'MacOS', source.binaryName)
    const previous = await readFile(stampFile, 'utf8').catch(() => '')
    if (previous === stamp && await exists(destProgram)) {
      memo = { stamp, program: destProgram }
      return destProgram
    }

    await mkdir(cacheDirectory, { recursive: true })
    const staging = join(cacheDirectory, `.staging-${process.pid}-${Date.now()}`)
    const stagedApp = join(staging, bundleName)
    try {
      const sourcePlist = join(source.sourceApp, 'Contents', 'Info.plist')
      const bundleId = (await options.command(plistBuddy, ['-c', 'Print :CFBundleIdentifier', sourcePlist])).trim()
      await cp(source.sourceApp, stagedApp, { recursive: true })
      const stagedPlist = join(stagedApp, 'Contents', 'Info.plist')
      await copyFile(iconFile, join(stagedApp, 'Contents', 'Resources', 'octoday.icns'))
      await setPlistString(stagedPlist, 'CFBundleIconFile', 'octoday', options.command)
      await setPlistString(stagedPlist, 'CFBundleName', 'OctoDay', options.command)
      await setPlistString(stagedPlist, 'CFBundleDisplayName', 'OctoDay', options.command)
      await setPlistString(stagedPlist, 'CFBundleIdentifier', `${bundleId}.octoday`, options.command)
      await options.command(codesign, ['--force', '--sign', '-', stagedApp], 30_000)
      if (!await exists(join(stagedApp, 'Contents', 'MacOS', source.binaryName))) {
        throw new Error('terminal-notifier executable missing in staged bundle')
      }

      await rm(destApp, { recursive: true, force: true })
      await rename(stagedApp, destApp)
      await writeFile(stampFile, stamp, 'utf8')
      // Help LaunchServices associate the cached bundle id with its name and icon before first notification.
      await options.command(lsregister, ['-f', destApp], 15_000).catch(() => '')
      memo = { stamp, program: destProgram }
      return destProgram
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }

  return prepare
}
