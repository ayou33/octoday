import type { DatabaseSync } from 'node:sqlite'
import type { Run } from '../shared/contracts.ts'
import type { ExperienceUse, ExperienceUsePage, LibraryExperience, ProjectExperience } from '../shared/project-experiences.ts'
import type { Store } from './storage/index.ts'
import { HttpError } from './errors.ts'

export function initializeExperienceUsage(store: Store) {
  const { db } = store
  db.exec(`CREATE TABLE IF NOT EXISTS experience_usage (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    experience_id TEXT NOT NULL REFERENCES project_experiences(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, stage INTEGER NOT NULL, attempt INTEGER NOT NULL,
    at TEXT NOT NULL, handling TEXT NOT NULL,
    PRIMARY KEY (run_id, stage, attempt, experience_id)
  );
  CREATE INDEX IF NOT EXISTS usage_by_memory ON experience_usage(experience_id, revision, run_id, handling);
  CREATE INDEX IF NOT EXISTS usage_by_time ON experience_usage(experience_id, at DESC, run_id DESC, stage DESC, attempt DESC);`)
  const version = 'experience-usage-v1'
  if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    for (const row of db.prepare(`SELECT json FROM runs WHERE instr(json, '"projectExperiences"') > 0`).iterate()) {
      syncExperienceUsage(db, JSON.parse(String(row.json)))
    }
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

// Only task snapshots supply facts. Never copy task text or resurrect a deleted rule.
export function syncExperienceUsage(db: DatabaseSync, run: Run) {
  const rows = run.attempts.flatMap((attempts, stage) => attempts.flatMap(attempt => {
    if (!attempt.projectExperiences?.length) return []
    const manifest = new Map(attempt.promptContext?.submitted.items.map(item => [item.id, item.status]))
    return attempt.projectExperiences.map(entry => ({
      id: entry.id, revision: entry.revision, stage, attempt: attempt.number, at: attempt.startedAt,
      handling: manifest.get('experience:' + entry.id) ?? 'unknown',
    }))
  }))
  const previous = db.prepare('SELECT experience_id AS id, revision, stage, attempt, at, handling FROM experience_usage WHERE run_id = ? ORDER BY stage, attempt, experience_id').all(run.id)
  if (!rows.length && !previous.length) return
  rows.sort((a, b) => a.stage - b.stage || a.attempt - b.attempt || a.id.localeCompare(b.id))
  if (JSON.stringify(previous) === JSON.stringify(rows)) return
  if (previous.length) db.prepare('DELETE FROM experience_usage WHERE run_id = ?').run(run.id)
  const insert = db.prepare(`INSERT OR IGNORE INTO experience_usage
    SELECT ?, id, ?, ?, ?, ?, ? FROM project_experiences WHERE id = ?`)
  for (const row of rows) insert.run(run.id, row.revision, row.stage, row.attempt, row.at, row.handling, row.id)
}

export function libraryUsage(store: Store, items: ProjectExperience[]): LibraryExperience[] {
  const { db } = store
  if (!items.length) return []
  const revisions = Object.fromEntries(items.map(item => [item.id, item.contentRevision ?? item.revision]))
  const counts = db.prepare(`SELECT experience_id, COUNT(*) records,
    COUNT(DISTINCT run_id) FILTER (WHERE revision = current.value) matched,
    COUNT(DISTINCT run_id) FILTER (WHERE revision = current.value AND handling IN ('included','excerpt')) sent,
    MAX(at) FILTER (WHERE revision = current.value AND handling IN ('included','excerpt')) lastSent
    FROM json_each(?) current CROSS JOIN experience_usage ON experience_id = current.key
    GROUP BY experience_id`).all(JSON.stringify(revisions))
  const stats = new Map(counts.map(row => [row.experience_id, row]))
  const sources = new Set(items.flatMap(item => item.sources.map(source => source.runId)))
  const missing = new Set(db.prepare(`SELECT value FROM json_each(?) LEFT JOIN run_summaries r ON r.id = value
    WHERE r.archived IS NOT 0`).all(JSON.stringify([...sources])).map(row => row.value))
  return items.map(item => {
    const row = stats.get(item.id)
    return { ...item, usage: {
      records: Number(row?.records ?? 0), matched: Number(row?.matched ?? 0), sent: Number(row?.sent ?? 0),
      lastSent: typeof row?.lastSent === 'string' ? row.lastSent : undefined,
      unavailableSource: !!item.removedSource || item.sources.some(entry => missing.has(entry.runId)),
    } }
  })
}

export function experienceUsagePage(store: Store, id: string, cursor?: string): ExperienceUsePage {
  if (!store.db.prepare('SELECT 1 FROM project_experiences WHERE id = ?').get(id)) throw HttpError.coded(404, 'experience_removed')
  const [at, runId, stage, attempt] = cursor?.split('|') ?? []
  const rows = store.db.prepare(`SELECT u.run_id AS runId, json_extract(r.json, '$.title') AS title,
      u.revision, u.stage, u.attempt, u.at, u.handling, r.status, r.archived, f.value AS feedback
    FROM experience_usage u JOIN run_summaries r ON r.id = u.run_id
    LEFT JOIN project_experience_feedback f ON f.experience_id = u.experience_id AND f.run_id = u.run_id AND f.revision = u.revision
    WHERE u.experience_id = ? ${cursor ? 'AND (u.at,u.run_id,u.stage,u.attempt) < (?,?,?,?)' : ''}
    ORDER BY u.at DESC, u.run_id DESC, u.stage DESC, u.attempt DESC LIMIT 21`)
    .all(id, ...(cursor ? [at, runId, Number(stage), Number(attempt)] : []))
  const items = rows.slice(0, 20).map(row => ({ ...row, archived: !!row.archived, feedback: row.feedback ?? undefined })) as ExperienceUse[]
  const last = items.at(-1)
  return { items, next: rows.length > items.length && last ? [last.at, last.runId, last.stage, last.attempt].join('|') : undefined }
}
