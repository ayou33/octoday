import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Controlled, owned temporary profiles for the browser login path.
// Only directories with our matching sidecar owner marker are eligible for cleanup.
const prefix = 'octoday-web-login-'
const sidecarSuffix = '.octoday-owner.json'
const ownerKind = 'octoday-browser-login-profile'
const activeProfiles = new Set<string>()

type OwnerMarker = {
  kind: typeof ownerKind
  version: 1
  token: string
  pid: number
  createdAt: number
}

function sidecarPath(dir: string) {
  return dir + sidecarSuffix
}

function pidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

async function removeProfile(dir: string, token?: string) {
  const sidecar = sidecarPath(dir)
  if (token) {
    const marker = await readOwner(sidecar).catch(() => undefined)
    if (!marker || marker.token !== token) return false
  }
  let removed = false
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 2 })
      removed = !existsSync(dir)
      if (removed) break
    } catch { /* retry briefly on Windows file locks */ }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  if (removed) await rm(sidecar, { force: true }).catch(() => {})
  return removed
}

async function readOwner(file: string): Promise<OwnerMarker | undefined> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<OwnerMarker>
    if (parsed.kind !== ownerKind || parsed.version !== 1 || typeof parsed.token !== 'string' ||
      typeof parsed.pid !== 'number' || typeof parsed.createdAt !== 'number') return undefined
    return parsed as OwnerMarker
  } catch { return undefined }
}

export type OwnedProfile = {
  path: string
  token: string
  release: () => Promise<boolean>
}

export async function createOwnedProfile(options: { baseDir?: string } = {}): Promise<OwnedProfile> {
  const base = options.baseDir ?? tmpdir()
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, prefix))
  const marker: OwnerMarker = { kind: ownerKind, version: 1, token: randomUUID(), pid: process.pid, createdAt: Date.now() }
  await writeFile(sidecarPath(dir), JSON.stringify(marker))
  activeProfiles.add(dir)
  let released = false
  return {
    path: dir,
    token: marker.token,
    release: async () => {
      if (released) return true
      released = true
      activeProfiles.delete(dir)
      return removeProfile(dir, marker.token)
    },
  }
}

export type SweepResult = { removed: string[]; kept: string[]; skipped: string[] }

/**
 * Remove only stale profiles we created (valid sidecar marker, owner process gone).
 * Active instances and unrelated/user browser directories are left untouched.
 */
export async function sweepStaleProfiles(options: { baseDir?: string; now?: number; staleAfterMs?: number } = {}): Promise<SweepResult> {
  const base = options.baseDir ?? tmpdir()
  const now = options.now ?? Date.now()
  const staleAfterMs = options.staleAfterMs ?? 24 * 60 * 60 * 1000
  const result: SweepResult = { removed: [], kept: [], skipped: [] }
  let entries: string[]
  try { entries = await readdir(base) } catch { return result }
  for (const entry of entries) {
    const full = join(base, entry)
    if (entry.endsWith(sidecarSuffix)) {
      const target = full.slice(0, -sidecarSuffix.length)
      const marker = await readOwner(full)
      if (!marker) { result.skipped.push(entry); continue }
      if (!existsSync(target)) { await rm(full, { force: true }).catch(() => {}); continue }
      if (activeProfiles.has(target)) { result.kept.push(entry); continue }
      if (pidAlive(marker.pid)) { result.kept.push(entry); continue }
      if (!sidecarMatches(full, target)) { result.skipped.push(entry); continue }
      if (now - marker.createdAt > staleAfterMs || !pidAlive(marker.pid)) {
        if (await removeProfile(target, marker.token)) result.removed.push(entry)
        else result.kept.push(entry)
      }
      continue
    }
    if (!entry.startsWith(prefix)) { result.skipped.push(entry); continue }
    const sidecar = sidecarPath(full)
    if (!existsSync(sidecar)) { result.skipped.push(entry); continue }
    const marker = await readOwner(sidecar)
    if (!marker || activeProfiles.has(full) || pidAlive(marker.pid)) { result.kept.push(entry); continue }
    if (await removeProfile(full, marker.token)) result.removed.push(entry)
    else result.kept.push(entry)
  }
  return result
}

function sidecarMatches(sidecar: string, dir: string) {
  return sidecarPath(dir) === sidecar
}

/** Synchronous best-effort cleanup for process exit; stale leftovers are swept next start. */
export function cleanupOwnedProfilesSync() {
  for (const dir of activeProfiles) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 1 }); rmSync(sidecarPath(dir), { force: true }) } catch { /* next sweep */ }
  }
  activeProfiles.clear()
}

/** Exposed for tests: list our owned profile directories under a base directory. */
export function listOwnedProfiles(baseDir = tmpdir()) {
  try {
    return readdirSync(baseDir).filter(entry => entry.startsWith(prefix) && existsSync(sidecarPath(join(baseDir, entry))))
  } catch { return [] }
}

/** Reads owner metadata for tests/diagnostics without exposing credentials. */
export async function inspectOwnedProfile(dir: string) {
  const marker = await readOwner(sidecarPath(dir))
  if (!marker) return undefined
  const info = await stat(dir).catch(() => undefined)
  return { ...marker, directoryExists: !!info, sidecarPresent: existsSync(sidecarPath(dir)) }
}
