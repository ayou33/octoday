import assert from 'node:assert/strict'
import { access, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createMacNotifierPreparer, findTerminalNotifierSource } from '../server/macos-notifier.ts'

const realIcon = fileURLToPath(new URL('../server/assets/octoday.icns', import.meta.url))

async function makeTempRoot(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'octoday-mac-notifier-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function makeFakeSourceApp(root: string) {
  const sourceApp = join(root, 'terminal-notifier.app')
  const binary = join(sourceApp, 'Contents', 'MacOS', 'terminal-notifier')
  await mkdir(join(sourceApp, 'Contents', 'Resources'), { recursive: true })
  await mkdir(join(sourceApp, 'Contents', 'MacOS'), { recursive: true })
  await writeFile(join(sourceApp, 'Contents', 'Info.plist'), 'plist')
  await writeFile(join(sourceApp, 'Contents', 'Resources', 'Terminal.icns'), 'old-icon')
  await writeFile(binary, 'binary')
  await chmod(binary, 0o755)
  return { sourceApp, binary }
}

function mockCommand(calls: Array<[string, string[]]>, failDisplaySet = false) {
  let displaySetFailed = false
  return async (program: string, args: string[]) => {
    calls.push([program, args])
    if (program === '/usr/libexec/PlistBuddy') {
      if (args[1]?.startsWith('Print :CFBundleIdentifier')) return 'fr.julienxx.oss.terminal-notifier\n'
      if (failDisplaySet && !displaySetFailed && args[1] === 'Set :CFBundleDisplayName OctoDay') {
        displaySetFailed = true
        throw new Error('key missing')
      }
      return ''
    }
    return ''
  }
}

test('ICNS 品牌图标资源头与分块完整', async () => {
  const data = await readFile(realIcon)
  assert.equal(data.subarray(0, 4).toString('ascii'), 'icns')
  assert.equal(data.readUInt32BE(4), data.length)
  let offset = 8
  let chunks = 0
  while (offset < data.length) {
    const length = data.readUInt32BE(offset + 4)
    assert.ok(length >= 8 && offset + length <= data.length)
    offset += length
    chunks++
  }
  assert.ok(chunks >= 8)
})

test('解析 .app 内二进制与 Homebrew 包装脚本定位 terminal-notifier', async t => {
  const root = await makeTempRoot(t)
  const { binary } = await makeFakeSourceApp(root)
  const realPathDir = join(root, 'path-bin')
  const bareDir = join(root, 'bare-bin')
  await mkdir(realPathDir, { recursive: true })
  await mkdir(bareDir, { recursive: true })

  // Homebrew write_exec_script 风格包装脚本 exec 指向 .app 内二进制。
  await writeFile(join(realPathDir, 'terminal-notifier'), `#!/bin/bash\nexec "${binary}" "$@"\n`, { mode: 0o755 })
  // macOS 临时目录经 /var 符号链接到 /private/var，实际解析结果使用真实路径。
  assert.deepEqual(await findTerminalNotifierSource(realPathDir), {
    sourceApp: await realpath(join(root, 'terminal-notifier.app')),
    binaryName: 'terminal-notifier',
    binaryRealPath: await realpath(binary),
  })

  // 独立文件不在 .app 内时跳过，不报错。
  await writeFile(join(bareDir, 'terminal-notifier'), 'standalone')
  await chmod(join(bareDir, 'terminal-notifier'), 0o755)
  assert.equal(await findTerminalNotifierSource(`${bareDir}${delimiter}${join(root, 'missing')}`), undefined)
  assert.equal(await findTerminalNotifierSource(join(root, 'empty')), undefined)
})

test('生成专用 OctoDay.app 时替换图标、名称与 bundle id、重签名并复用缓存', async t => {
  const root = await makeTempRoot(t)
  const { sourceApp, binary } = await makeFakeSourceApp(root)
  const binDir = join(root, 'bin')
  await mkdir(binDir, { recursive: true })
  await writeFile(join(binDir, 'terminal-notifier'), binary)
  await chmod(join(binDir, 'terminal-notifier'), 0o755)
  const cacheDirectory = join(root, 'cache')

  const calls: Array<[string, string[]]> = []
  const command = mockCommand(calls, true)
  const prepare = createMacNotifierPreparer({ command, iconFile: realIcon, cacheDirectory, pathEnv: binDir })
  const program = await prepare()
  const destApp = join(cacheDirectory, 'OctoDay.app')
  assert.equal(program, join(destApp, 'Contents', 'MacOS', 'terminal-notifier'))
  await access(program)
  assert.deepEqual(await readFile(join(destApp, 'Contents', 'Resources', 'octoday.icns')), await readFile(realIcon))

  const plists = calls.filter(([file]) => file === '/usr/libexec/PlistBuddy').map(([, args]) => args[1])
  assert.ok(plists.includes('Set :CFBundleIconFile octoday'))
  assert.ok(plists.includes('Set :CFBundleName OctoDay'))
  assert.ok(plists.includes('Add :CFBundleDisplayName string OctoDay'))
  assert.ok(plists.includes('Set :CFBundleIdentifier fr.julienxx.oss.terminal-notifier.octoday'))

  const signs = calls.filter(([file]) => file === '/usr/bin/codesign')
  assert.equal(signs.length, 1)
  assert.equal(signs[0][1][0], '--force')
  assert.equal(signs[0][1][1], '--sign')
  assert.equal(signs[0][1][2], '-')

  // staging 目录已清理，第二次调用命中缓存不再重签名。
  const leftover = await readdir(cacheDirectory)
  assert.deepEqual(leftover.sort(), ['OctoDay.app', 'notifier-stamp.txt'].sort())
  const before = calls.length
  assert.equal(await prepare(), program)
  assert.equal(calls.slice(before).filter(([file]) => file === '/usr/bin/codesign').length, 0)

  // 源程序更新后自动重建。
  await writeFile(binary, 'binary-upgraded-content')
  const future = new Date(Date.now() + 60_000)
  await utimes(binary, future, future)
  const rebuilt = createMacNotifierPreparer({ command, iconFile: realIcon, cacheDirectory, pathEnv: binDir })
  assert.equal(await rebuilt(), program)
  assert.equal(calls.filter(([file]) => file === '/usr/bin/codesign').length, 2)
  assert.ok(sourceApp)
})
