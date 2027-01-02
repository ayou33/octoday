import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

export interface OwnedResourceRecord {
  version: 1
  runId: string
  shardId: string | null
  ownerPid: number
  kind: string
  path: string
  createdAt: string
}

export interface ResourceSweepResult {
  examined: number
  removed: string[]
  absent: string[]
  skipped: Array<{ path: string; reason: string }>
  errors: Array<{ path: string; error: string }>
}

function canonical(value: string): string {
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function within(parent: string, child: string): boolean {
  const rel = relative(canonical(parent), canonical(child))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function tempRoot(): string {
  try { return realpathSync(tmpdir()) } catch { return resolve(tmpdir()) }
}

function isSafeOwnedPath(candidate: string): { ok: true; path: string } | { ok: false; reason: string } {
  if (!isAbsolute(candidate)) return { ok: false, reason: 'path is not absolute' }
  const root = tempRoot()
  const resolved = resolve(candidate)
  if (!within(root, resolved)) return { ok: false, reason: 'path is outside the OS temporary directory' }
  const rel = relative(root, resolved)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { ok: false, reason: 'path is outside the OS temporary directory' }
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let current = root
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index])
    let info
    try {
      info = lstatSync(current)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { ok: true, path: resolved }
      return { ok: false, reason: (error as Error).message }
    }
    if (info.isSymbolicLink()) return { ok: false, reason: 'path contains a symbolic link or junction' }
    const last = index === parts.length - 1
    if (!last && !info.isDirectory()) return { ok: false, reason: 'path ancestor is not a directory' }
    if (last && !info.isDirectory() && !info.isFile()) return { ok: false, reason: 'path is not a file or directory' }
    try {
      const real = realpathSync(current)
      if (!within(root, real)) return { ok: false, reason: 'path resolves outside the OS temporary directory' }
    } catch (error) {
      return { ok: false, reason: (error as Error).message }
    }
  }
  return { ok: true, path: resolved }
}

export function writeResourceRecord(registryDir: string, record: Omit<OwnedResourceRecord, 'version' | 'createdAt'> & { createdAt?: string }): string {
  mkdirSync(registryDir, { recursive: true })
  const full: OwnedResourceRecord = {
    version: 1,
    runId: record.runId,
    shardId: record.shardId,
    ownerPid: record.ownerPid,
    kind: record.kind,
    path: resolve(record.path),
    createdAt: record.createdAt ?? new Date().toISOString(),
  }
  const name = `${process.pid}-${Date.now()}-${randomBytes(3).toString('hex')}.json`
  const file = join(registryDir, name)
  writeFileSync(file, `${JSON.stringify(full)}\n`, { encoding: 'utf8', flag: 'wx' })
  return file
}

export function removeResourceRecord(file: string): void {
  try { rmSync(file, { force: true }) } catch {}
}

export function sweepResourceRecords(registryDir: string, expected: { runId: string; shardId: string | null }): ResourceSweepResult {
  const result: ResourceSweepResult = { examined: 0, removed: [], absent: [], skipped: [], errors: [] }
  if (!existsSync(registryDir)) return result
  let names: string[]
  try {
    names = readdirSync(registryDir).filter(name => name.endsWith('.json')).sort()
  } catch (error) {
    result.errors.push({ path: registryDir, error: (error as Error).message })
    return result
  }
  for (const name of names) {
    const file = join(registryDir, name)
    result.examined++
    let record: OwnedResourceRecord
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('record is not an object')
      const raw = parsed as Record<string, unknown>
      if (raw.version !== 1 || typeof raw.path !== 'string' || typeof raw.runId !== 'string'
        || typeof raw.shardId !== 'string' && raw.shardId !== null || typeof raw.ownerPid !== 'number') {
        throw new Error('record schema is invalid')
      }
      record = raw as unknown as OwnedResourceRecord
    } catch (error) {
      result.errors.push({ path: file, error: (error as Error).message })
      continue
    }
    if (record.runId !== expected.runId || record.shardId !== expected.shardId) {
      result.skipped.push({ path: record.path, reason: 'owned by another run or shard' })
      continue
    }
    const safe = isSafeOwnedPath(record.path)
    if (!safe.ok) {
      result.skipped.push({ path: record.path, reason: safe.reason })
      continue
    }
    if (!existsSync(safe.path)) {
      result.absent.push(safe.path)
      removeResourceRecord(file)
      continue
    }
    try {
      rmSync(safe.path, { recursive: true, force: true, maxRetries: 5 })
      if (existsSync(safe.path)) throw new Error('path still exists after removal')
      result.removed.push(safe.path)
      removeResourceRecord(file)
    } catch (error) {
      result.errors.push({ path: safe.path, error: (error as Error).message })
    }
  }
  return result
}
