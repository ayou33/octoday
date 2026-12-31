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
  if (isDirectoryProtected(directory)) throw new Error('This data directory has already been migrated and protected; it cannot be used as a collaboration entry again')
}

import { verifyCollaborationIntegrity, scrubCollaborationCredentials } from '../../server/collaboration/integrity.ts'
export * from '../../server/collaboration/integrity.ts'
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
  if (relative(sourceDir, targetDir) === '') throw new Error('Target directory cannot be the same as the current data directory')
  if (isDirectoryProtected(sourceDir)) throw new Error('Current data directory has already been migrated and protected')
  if (!existsSync(targetDir) || !lstatSync(targetDir).isDirectory()) throw new Error('Target directory is unavailable')
  const targetDb = join(targetDir, databaseFile)
  if (existsSync(targetDb) || ['.key', '-wal', '-shm', '-journal'].some(suffix => existsSync(targetDb + suffix))) {
    throw new Error('Target directory already contains a database; refusing to overwrite')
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
      throw new Error(`Target directory validation failed: ${integrity.issues.map(issue => issue.message).join('; ')}`)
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
  if (preferencesPointToTarget && currentJournal.step === 'completed') return { status: 'completed', dataDirectory: targetDir, targetDirectory: targetDir }
  if (!sourceProtected) {
    if (preferencesPointToTarget) throw new Error('Migration state is ambiguous; keeping target directory')
    rmSync(journalPath(currentDir), { force: true })
    return { status: 'rolled_back', dataDirectory: currentDir }
  }
  // Source is protected: never serve from it again. Validate target before completing.
  let targetStore: Store | undefined
  try {
    if (!existsSync(targetDb)) throw new Error('Target directory database is missing')
    targetStore = new Store(targetDb)
    const integrity = verifyCollaborationIntegrity(targetStore.db, now)
    if (!integrity.ok) throw new Error(integrity.issues.map(issue => issue.message).join('; '))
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
      throw new Error(`Backup collaboration data validation failed: ${integrity.issues.map(issue => issue.message).join('; ')}`)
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
