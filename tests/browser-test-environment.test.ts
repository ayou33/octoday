import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractBrowserVersion, macAppInfoPlistPath, parseBrowserVersionFromPath, parseMacInfoPlistVersion,
  pickHighestVersionDirectory, resolveBrowserVersion,
} from '../scripts/browser-tests.ts'

// Fixture: XML Info.plist shape shipped in a Chrome/Edge macOS app bundle.
const MAC_INFO_PLIST_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Google Chrome</string>
  <key>CFBundleShortVersionString</key>
  <string>159.0.8154.113</string>
  <key>CFBundleVersion</key>
  <string>8154.113</string>
</dict>
</plist>`

// Fixture: PowerShell FileVersionInfo stdout shape for a Windows browser executable.
const WINDOWS_VERSION_METADATA_FIXTURE = '159.0.8154.113\r\n'

test('parseBrowserVersionFromPath extracts versioned path segments and ignores revision labels', () => {
  assert.equal(parseBrowserVersionFromPath('C:/Program Files/Google/Chrome/Application/131.0.6778.86/chrome.exe'), '131.0.6778.86')
  assert.equal(parseBrowserVersionFromPath('C:\\Program Files\\Microsoft\\Edge\\Application\\131.0.6778.86\\msedge.exe'), '131.0.6778.86')
  assert.equal(parseBrowserVersionFromPath('/opt/chromium/120.0.6099.109/chrome'), '120.0.6099.109')
  // Unversioned Windows paths are exactly the legacy case that produced null.
  assert.equal(parseBrowserVersionFromPath('C:/Program Files/Google/Chrome/Application/chrome.exe'), null)
  assert.equal(parseBrowserVersionFromPath('C:/Program Files/Microsoft/Edge/Application/msedge.exe'), null)
  assert.equal(parseBrowserVersionFromPath('/ms-playwright/chromium-1148/chrome-linux/chrome'), null)
  assert.equal(parseBrowserVersionFromPath(null), null)
})

test('extractBrowserVersion reads bounded metadata text fixtures', () => {
  assert.equal(extractBrowserVersion(WINDOWS_VERSION_METADATA_FIXTURE), '159.0.8154.113')
  assert.equal(extractBrowserVersion('ProductVersion: 120.0.6099.109 (Official Build) (64-bit)'), '120.0.6099.109')
  assert.equal(extractBrowserVersion('1.2'), null)
  assert.equal(extractBrowserVersion('1.2.3.4.5'), null)
  assert.equal(extractBrowserVersion(''), null)
  assert.equal(extractBrowserVersion(null), null)
})

test('pickHighestVersionDirectory compares numeric version directory names', () => {
  assert.equal(pickHighestVersionDirectory([
    '131.0.6778.86', '99.0.1.1', '100.0.9.2', '159.0.8154.113',
    'chromium-1148', '131.0.6778.86.zip',
  ]), '159.0.8154.113')
  assert.equal(pickHighestVersionDirectory(['chromium-1148', 'Application']), null)
})

test('parseMacInfoPlistVersion parses XML plist fixtures', () => {
  assert.equal(parseMacInfoPlistVersion(MAC_INFO_PLIST_FIXTURE), '159.0.8154.113')
  assert.equal(
    parseMacInfoPlistVersion('<plist><dict><key>CFBundleVersion</key><string>131.0.6778.86</string></dict></plist>'),
    '131.0.6778.86',
  )
  assert.equal(parseMacInfoPlistVersion('bplist00binary'), null)
  assert.equal(parseMacInfoPlistVersion(null), null)
  assert.equal(
    macAppInfoPlistPath('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    '/Applications/Google Chrome.app/Contents/Info.plist',
  )
  assert.equal(macAppInfoPlistPath('/usr/bin/google-chrome'), null)
})

test('resolveBrowserVersion reads Windows executable version metadata from an injected probe', () => {
  const calls: string[] = []
  const result = resolveBrowserVersion('C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'win32', {
    exists: () => true,
    realpath: () => null,
    queryWindowsVersion: filePath => {
      calls.push(filePath)
      return WINDOWS_VERSION_METADATA_FIXTURE
    },
    readDirectory: () => {
      throw new Error('directory fallback should not run after metadata success')
    },
  })
  assert.deepEqual(result, { version: '159.0.8154.113', source: 'windows-file-version' })
  assert.deepEqual(calls, ['C:/Program Files/Microsoft/Edge/Application/msedge.exe'])
})

test('resolveBrowserVersion falls back to a sibling Windows version directory', () => {
  const result = resolveBrowserVersion('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'win32', {
    exists: () => true,
    realpath: () => null,
    queryWindowsVersion: () => null,
    readDirectory: () => [
      { name: '126.0.6478.127', isDirectory: true },
      { name: '131.0.6778.86', isDirectory: true },
      { name: '140.0.7339.80', isDirectory: false },
      { name: 'chromium-1148', isDirectory: true },
    ],
  })
  assert.deepEqual(result, { version: '131.0.6778.86', source: 'sibling-version-directory' })
})

test('resolveBrowserVersion reads macOS app bundle Info.plist fixture', () => {
  const requested: string[] = []
  const result = resolveBrowserVersion('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'darwin', {
    exists: () => true,
    realpath: () => '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    readTextFile: filePath => {
      requested.push(filePath)
      return filePath === '/Applications/Google Chrome.app/Contents/Info.plist' ? MAC_INFO_PLIST_FIXTURE : null
    },
    readDirectory: () => {
      throw new Error('directory probing is not used on macOS')
    },
  })
  assert.deepEqual(result, { version: '159.0.8154.113', source: 'mac-info-plist' })
  assert.deepEqual(requested, ['/Applications/Google Chrome.app/Contents/Info.plist'])
})

test('resolveBrowserVersion reads Linux version metadata beside the resolved executable', () => {
  const files = new Map([
    ['/opt/google/chrome/product_version', '159.0.8154.113\n'],
  ])
  const requested: string[] = []
  const result = resolveBrowserVersion('/usr/bin/google-chrome', 'linux', {
    exists: () => true,
    realpath: () => '/opt/google/chrome/google-chrome',
    readTextFile: filePath => {
      requested.push(filePath)
      return files.get(filePath) ?? null
    },
  })
  assert.deepEqual(result, { version: '159.0.8154.113', source: 'linux-version-file' })
  assert.ok(requested.includes('/opt/google/chrome/product_version'))
})

test('resolveBrowserVersion resolves versioned symlink targets', () => {
  const result = resolveBrowserVersion('/usr/bin/chromium', 'linux', {
    exists: () => true,
    realpath: () => '/opt/chromium/120.0.6099.109/chromium',
    readTextFile: () => {
      throw new Error('metadata should not be read when the target path carries a version')
    },
  })
  assert.deepEqual(result, { version: '120.0.6099.109', source: 'realpath' })
})

test('resolveBrowserVersion treats missing browsers and probe failures as non-fatal', () => {
  assert.deepEqual(resolveBrowserVersion(null, 'win32'), { version: null, source: null })
  assert.deepEqual(resolveBrowserVersion('C:/absent/msedge.exe', 'win32', { exists: () => false }), { version: null, source: null })
  const failingProbes = {
    exists: () => true,
    realpath: () => { throw new Error('realpath failed') },
    queryWindowsVersion: () => { throw new Error('metadata failed') },
    readDirectory: () => { throw new Error('directory failed') },
  }
  assert.deepEqual(
    resolveBrowserVersion('C:/Program Files/Google/Chrome/Application/chrome.exe', 'win32', failingProbes),
    { version: null, source: null },
  )
  assert.deepEqual(
    resolveBrowserVersion('C:/Chrome/Application/120.0.6099.109/chrome.exe', 'win32', {
      exists: () => { throw new Error('exists failed') },
    }),
    { version: '120.0.6099.109', source: 'path' },
  )
  assert.deepEqual(resolveBrowserVersion('/usr/bin/chromium', 'freebsd'), { version: null, source: null })
})
