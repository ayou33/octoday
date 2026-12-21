import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { preferencesSchema, loadPreferences, savePreferences } from '../../server/preferences.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { Store } from '../../server/storage/index.ts'
import { prepareRestore } from '../../server/storage/backup.ts'
import { collaborationDefaults } from './collaboration.ts'
import { ensureCollaborationSchema, getMeta, hasCollaborationTables, setMeta } from './schema.ts'

const journalFile = 'collaboration-migration.json'
const databaseFile = 'workbench.sqlite'

export type MigrationJournal = {
  version: 1
  id: string
  source: string
  target: string
  step: 'started' | 'copied' | 'validated' | 'target-scrubbed' | 'protected' | 'preferences-saved' | 'completed'
  sourceProtected: boolean
  createdAt: number
  updatedAt: number
}

export function journalPath(directory: string) { return join(directory, journalFile) }

export function readJournal(directory: string): MigrationJournal | undefined {
  try { return JSON.parse(readFileSync(journalPath(directory), 'utf8')) as MigrationJournal } catch { return undefined }
}

function writeJournal(directory: string, journal: MigrationJournal) {
  const file = journalPath(directory)
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(journal, null, 2), { mode: 0o600 })
    renameSync(temp, file)
  } finally { rmSync(temp, { force: true }) }
}

export function isDirectoryProtected(directory: string) {
  const journal = readJournal(directory)
  if (journal?.sourceProtected) return true
  const dbFile = join(directory, databaseFile)
  if (!existsSync(dbFile)) return false
  try {
    const db = new DatabaseSync(dbFile, { readOnly: true })
    try {
      const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'collab_meta'").get()
      if (!table) return false
      const row = db.prepare("SELECT value FROM collab_meta WHERE key = 'migration.protected'").get()
      return !!row
    } finally { db.close() }
  } catch { return false }
}

export function assertCollaborationDirectoryUsable(directory: string) {
  if (isDirectoryProtected(directory)) throw new Error('该数据目录已完成迁移并受保护，不能再次作为协作入口')
}

export type IntegrityIssue = { area: string; message: string }
export type IntegrityResult = { ok: boolean; issues: IntegrityIssue[] }

export function verifyCollaborationIntegrity(db: DatabaseSync, now = Date.now()): IntegrityResult {
  const issues: IntegrityIssue[] = []
  if (!hasCollaborationTables(db)) return { ok: true, issues }
  const requestRetention = collaborationDefaults.requestRetentionMs
  const attachments = db.prepare('SELECT * FROM collab_attachments').all() as Record<string, unknown>[]
  const attachmentIds = new Set<string>()
  for (const row of attachments) {
    const id = String(row.id)
    attachmentIds.add(id)
    const state = String(row.state)
    const bytes = Number(row.bytes)
    const reserved = Number(row.reserved_bytes)
    if (bytes < 0 || reserved < 0) issues.push({ area: 'quota', message: `附件 ${id} 字节数无效` })
    if (state === 'reserved') {
      if (row.data != null || bytes !== 0) issues.push({ area: 'attachments', message: `预留附件 ${id} 状态不一致` })
      continue
    }
    if (!row.data) { issues.push({ area: 'attachments', message: `附件 ${id} 缺少内容` }); continue }
    const data = Buffer.from(row.data as Uint8Array)
    if (data.length !== bytes) issues.push({ area: 'attachments', message: `附件 ${id} 字节数不一致` })
    const digest = createHash('sha256').update(data).digest('hex')
    if (digest !== String(row.sha256)) issues.push({ area: 'attachments', message: `附件 ${id} 校验值不一致` })
    if (state === 'committed' && row.expires_at != null) issues.push({ area: 'attachments', message: `已提交附件 ${id} 不应有临时过期时间` })
  }
  const requests = db.prepare('SELECT * FROM collab_requests').all() as Record<string, unknown>[]
  const requestById = new Map(requests.map(row => [String(row.id), row]))
  const versions = db.prepare('SELECT * FROM collab_request_versions').all() as Record<string, unknown>[]
  const versionsByRequest = new Map<string, Record<string, unknown>[]>()
  for (const version of versions) {
    const requestId = String(version.request_id)
    const list = versionsByRequest.get(requestId) ?? []
    list.push(version)
    versionsByRequest.set(requestId, list)
    const request = requestById.get(requestId)
    if (!request) { issues.push({ area: 'requests', message: `版本 ${requestId}#${version.version} 缺少请求` }); continue }
    const refs = parseIds(version.attachment_ids_json)
    const retention = request.retention_started_at == null ? null : Number(request.retention_started_at)
    for (const attachmentId of refs) {
      if (attachmentIds.has(attachmentId)) continue
      if (retention == null || retention + requestRetention > now) {
        issues.push({ area: 'references', message: `请求 ${requestId} 的附件 ${attachmentId} 丢失或未到清理期` })
      }
    }
  }
  for (const request of requests) {
    const id = String(request.id)
    const version = Number(request.current_version)
    if (!versionsByRequest.get(id)?.some(item => Number(item.version) === version)) {
      issues.push({ area: 'requests', message: `请求 ${id} 缺少当前版本 ${version}` })
    }
    const elementIds = parseIds(request.element_ids_json)
    for (const elementId of elementIds) {
      const link = db.prepare("SELECT 1 FROM collab_links WHERE request_id = ? AND kind = 'element' AND target_id = ?").get(id, elementId)
      if (!link) issues.push({ area: 'references', message: `请求 ${id} 的要素 ${elementId} 缺少来源关联` })
    }
  }
  const reviews = db.prepare('SELECT * FROM collab_reviews').all() as Record<string, unknown>[]
  for (const review of reviews) {
    if (!requestById.has(String(review.request_id))) issues.push({ area: 'reviews', message: `审核记录 ${review.id} 缺少请求` })
  }
  const links = db.prepare('SELECT * FROM collab_links').all() as Record<string, unknown>[]
  for (const link of links) {
    if (!requestById.has(String(link.request_id))) issues.push({ area: 'references', message: `来源关联 ${link.request_id} 缺少请求` })
  }
  return { ok: issues.length === 0, issues }
}

function parseIds(value: unknown) {
  try {
    const parsed = JSON.parse(String(value))
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch { return [] }
}

export function scrubCollaborationCredentials(db: DatabaseSync, now = Date.now()) {
  if (!hasCollaborationTables(db)) return { invites: 0, sessions: 0 }
  ensureCollaborationSchema(db)
  const invites = db.prepare('UPDATE collab_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE revoked_at IS NULL').run(now)
  const sessions = db.prepare('UPDATE collab_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE revoked_at IS NULL').run(now)
  db.prepare("DELETE FROM collab_meta WHERE key = 'migration.protected'").run()
  return { invites: Number(invites.changes), sessions: Number(sessions.changes) }
}

export type MigrationHooks = {
  beforeCopy?: () => void
  afterCopy?: () => void
  afterValidate?: () => void
  afterTargetScrub?: () => void
  afterSourceProtect?: () => void
  beforePreferences?: () => void
  afterPreferences?: () => void
}

export type MigrateOptions = {
  sourceStore: Store
  targetDirectory: string
  preferencesFile: string
  preferences: Preferences
  now?: number
  hooks?: MigrationHooks
}

function removeTargetFiles(targetDirectory: string, journal?: MigrationJournal) {
  if (!existsSync(targetDirectory)) return
  const files = [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`, `${databaseFile}-journal`, `${databaseFile}.lock`,
    `${databaseFile}.key`, journalFile]
  for (const file of files) rmSync(join(targetDirectory, file), { force: true })
  if (journal) {
    for (const suffix of ['.lock', '.key', '.tmp']) {
      for (const base of [databaseFile]) rmSync(join(targetDirectory, base + suffix), { force: true })
    }
  }
}

function updateJournal(directory: string, journal: MigrationJournal, step: MigrationJournal['step'], now: number) {
  const next = { ...journal, step, updatedAt: now }
  writeJournal(directory, next)
  return next
}

/**
 * Isolated implementation of the staged migration protocol described in plan §10.
 * It uses existing Store/backup modules without touching production code paths.
 */
export function migrateDataDirectory(options: MigrateOptions) {
  const now = options.now ?? Date.now()
  const hooks = options.hooks ?? {}
  const sourceDir = options.sourceStore.dataDirectory
  const targetDir = isAbsolute(options.targetDirectory) ? options.targetDirectory : realpathSync(options.targetDirectory)
  if (relative(sourceDir, targetDir) === '') throw new Error('目标目录不能与当前数据目录相同')
  if (isDirectoryProtected(sourceDir)) throw new Error('当前数据目录已完成迁移并受保护')
  if (!existsSync(targetDir) || !lstatSync(targetDir).isDirectory()) throw new Error('目标目录不可用')
  const targetDb = join(targetDir, databaseFile)
  if (existsSync(targetDb) || ['-wal', '-shm', '-journal'].some(suffix => existsSync(targetDb + suffix))) {
    throw new Error('目标目录已有数据库，拒绝覆盖')
  }
  const journal: MigrationJournal = {
    version: 1, id: randomUUID(), source: sourceDir, target: targetDir, step: 'started',
    sourceProtected: false, createdAt: now, updatedAt: now,
  }
  let target: Store | undefined
  let sourceProtected = false
  try {
    hooks.beforeCopy?.()
    writeJournal(targetDir, journal)
    const initial = updateJournal(sourceDir, journal, 'started', now)
    options.sourceStore.db.prepare('VACUUM INTO ?').run(targetDb)
    const sourceKey = `${join(sourceDir, databaseFile)}.key`
    if (existsSync(sourceKey)) copyFileSync(sourceKey, join(targetDir, `${databaseFile}.key`))
    hooks.afterCopy?.()
    target = new Store(targetDb)
    const integrity = verifyCollaborationIntegrity(target.db, now)
    if (!integrity.ok) {
      throw new Error(`目标目录校验失败：${integrity.issues.map(issue => issue.message).join('；')}`)
    }
    updateJournal(targetDir, { ...initial, target: targetDir }, 'validated', now)
    hooks.afterValidate?.()
    scrubCollaborationCredentials(target.db, now)
    setMeta(target.db, 'migration.targetReady', initial.id)
    updateJournal(targetDir, { ...initial, target: targetDir }, 'target-scrubbed', now)
    hooks.afterTargetScrub?.()
    // Persist the protection marker in the old database before touching preferences.
    options.sourceStore.transaction(() => {
      setMeta(options.sourceStore.db, 'migration.protected', JSON.stringify({ migrationId: initial.id, target: targetDir, at: now }))
    })
    const protectedJournal = updateJournal(sourceDir, { ...initial, step: 'protected', sourceProtected: true }, 'protected', now)
    sourceProtected = true
    hooks.afterSourceProtect?.()
    hooks.beforePreferences?.()
    savePreferences(options.preferencesFile, { ...options.preferences, dataDirectory: targetDir })
    updateJournal(sourceDir, { ...protectedJournal, step: 'preferences-saved' }, 'preferences-saved', now)
    updateJournal(targetDir, { ...initial, target: targetDir, step: 'preferences-saved' }, 'preferences-saved', now)
    hooks.afterPreferences?.()
    updateJournal(sourceDir, { ...protectedJournal, step: 'completed' }, 'completed', now)
    updateJournal(targetDir, { ...initial, target: targetDir, step: 'completed' }, 'completed', now)
    return { targetStore: target, targetDirectory: targetDir, journal: protectedJournal }
  } catch (error) {
    if (target) {
      try { target.close() } catch {}
    } else if (existsSync(join(targetDir, `${databaseFile}.lock`))) {
      rmSync(join(targetDir, `${databaseFile}.lock`), { force: true })
    }
    if (!sourceProtected) {
      removeTargetFiles(targetDir, journal)
    }
    throw error
  }
}

export type RecoveryResult = {
  status: 'none' | 'rolled_back' | 'completed' | 'blocked'
  dataDirectory?: string
  targetDirectory?: string
  issues?: string[]
}

export function recoverDataDirectoryMigration(options: {
  preferencesFile: string
  defaultDataDirectory: string
  preferences?: Preferences
  now?: number
}): RecoveryResult {
  const now = options.now ?? Date.now()
  const preferences = options.preferences ?? loadPreferences(options.preferencesFile, options.defaultDataDirectory)
  const currentDir = preferences.dataDirectory
  const currentJournal = readJournal(currentDir)
  if (!currentJournal) return { status: 'none', dataDirectory: currentDir }
  const sourceProtected = isDirectoryProtected(currentJournal.source)
  const targetDir = currentJournal.target
  const targetDb = join(targetDir, databaseFile)
  const preferencesPointToTarget = relative(targetDir, currentDir) === ''
  if (!sourceProtected) {
    // No protection marker was persisted: roll back target artifacts and keep source active.
    removeTargetFiles(targetDir, currentJournal)
    rmSync(journalPath(currentDir), { force: true })
    return { status: 'rolled_back', dataDirectory: currentDir }
  }
  // Source is protected: never serve from it again. Validate target before completing.
  let targetStore: Store | undefined
  try {
    if (!existsSync(targetDb)) throw new Error('目标目录数据库缺失')
    targetStore = new Store(targetDb)
    const integrity = verifyCollaborationIntegrity(targetStore.db, now)
    if (!integrity.ok) throw new Error(integrity.issues.map(issue => issue.message).join('；'))
    scrubCollaborationCredentials(targetStore.db, now)
    setMeta(targetStore.db, 'migration.completed', currentJournal.id)
    savePreferences(options.preferencesFile, { ...preferences, dataDirectory: targetDir })
    updateJournal(targetDir, { ...currentJournal, step: 'completed' }, 'completed', now)
    updateJournal(currentJournal.source, { ...currentJournal, sourceProtected: true, step: 'completed' }, 'completed', now)
  } catch (error) {
    if (targetStore) { try { targetStore.close() } catch {} }
    // State is unclear and target cannot be opened: both ends must stay blocked.
    try {
      if (existsSync(targetDir)) {
        const targetJournal = readJournal(targetDir) ?? { ...currentJournal, source: currentJournal.source, target: targetDir }
        writeJournal(targetDir, { ...targetJournal, sourceProtected: true, step: 'protected', updatedAt: now })
      }
    } catch {}
    return { status: 'blocked', dataDirectory: currentDir, targetDirectory: targetDir, issues: [error instanceof Error ? error.message : String(error)] }
  }
  targetStore.close()
  if (!preferencesPointToTarget) {
    // The source directory journal is no longer the active preference, but old credentials remain blocked.
    updateJournal(currentJournal.source, { ...currentJournal, sourceProtected: true, step: 'completed' }, 'completed', now)
  }
  return { status: 'completed', dataDirectory: targetDir, targetDirectory: targetDir }
}

export async function restoreBackupWithCollaborationScrub(sourceBackupDirectory: string, parentDirectory: string, now = Date.now()) {
  const restored = await prepareRestore(sourceBackupDirectory, parentDirectory)
  const target = new Store(join(restored.directory, databaseFile))
  try {
    const integrity = verifyCollaborationIntegrity(target.db, now)
    if (!integrity.ok) {
      throw new Error(`备份协作数据校验失败：${integrity.issues.map(issue => issue.message).join('；')}`)
    }
    scrubCollaborationCredentials(target.db, now)
  } catch (error) {
    target.close()
    rmSync(restored.directory, { recursive: true, force: true })
    throw error
  }
  target.close()
  return restored
}

export function collaborationBackupDigest(store: Store) {
  return createHash('sha256').update(JSON.stringify({
    guests: store.db.prepare('SELECT COUNT(*) AS count FROM collab_guests').get(),
  })).digest('hex')
}
