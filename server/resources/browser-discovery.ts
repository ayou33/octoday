import { existsSync } from 'node:fs'
import { HttpError } from '../errors.ts'
import { browserLoginAdmitted, browserLoginTestPolicy, browserVerificationTimeoutMs } from './browser-admission.ts'

export type DiscoveredBrowser = { name: 'chrome' | 'edge'; path: string; available: boolean }

const windowsCandidates: { name: DiscoveredBrowser['name']; path: string }[] = [
  { name: 'chrome', path: 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
  { name: 'chrome', path: 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe' },
  { name: 'chrome', path: 'C:/Program Files/Google/Chrome Beta/Application/chrome.exe' },
  { name: 'edge', path: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' },
  { name: 'edge', path: 'C:/Program Files/Microsoft/Edge/Application/msedge.exe' },
]

export function discoverBrowsers(): DiscoveredBrowser[] {
  const candidates = [...windowsCandidates]
  const localAppData = process.env.LOCALAPPDATA
  if (localAppData) candidates.unshift({ name: 'chrome', path: `${localAppData.replace(/\\/g, '/')}/Google/Chrome/Application/chrome.exe` })
  const seen = new Set<string>()
  return candidates.filter(candidate => {
    const key = candidate.name + '\0' + candidate.path.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).map(candidate => ({ ...candidate, available: existsSync(candidate.path) }))
}

/** Executable used for an actual launch. Test policy may override it; it is never written to preferences. */
export function resolveBrowserExecutable() {
  const policy = browserLoginTestPolicy()
  const configured = policy?.launch?.executablePath || policy?.executablePath
  if (configured) return configured
  const found = discoverBrowsers().find(browser => browser.available)
  if (!found) throw HttpError.coded(502, 'web_login_browser_missing')
  return found.path
}

export function browserLoginCapability() {
  const browsers = discoverBrowsers()
  const admitted = browserLoginAdmitted()
  return {
    admitted,
    mode: admitted ? 'synthetic' as const : 'off' as const,
    browsers: browsers.map(browser => ({ name: browser.name, path: browser.path, available: browser.available })),
    missing: !browsers.some(browser => browser.available),
    verificationTimeoutMs: browserVerificationTimeoutMs(),
    maxVerificationTimeoutMs: 600_000,
  }
}
