import type { DatabaseSync } from 'node:sqlite'

export type HistoryRunQuery = {
  query?: string
  status?: string[]
  iterationId?: string
  executor?: string
  archived?: boolean
  from?: string
  to?: string
  cursor?: string
  limit: number
}

type HistoryRunItem = {
  id: string
  title: string
  status: string
  updatedAt: string
  createdAt: string
  archived: boolean
  iterationId?: string
}

export function readHistoryRuns(db: DatabaseSync, projectId: string, filters: HistoryRunQuery):
  { items: HistoryRunItem[]; nextCursor?: string } {
  const { limit, status, iterationId, executor, archived, from, to, cursor } = filters
  if (!Number.isSafeInteger(limit) || limit <= 0) return { items: [] }
  const conditions = ['s.project_id = ?']
  const values: (string | number)[] = [projectId]
  function where(condition: string, ...params: (string | number)[]) {
    conditions.push(condition)
    values.push(...params)
  }

  const keyword = filters.query?.trim().toLowerCase()
  if (keyword) where(`(instr(fold_task_title(history_title(json_extract(s.json, '$.title'))), ?) > 0
    OR instr(fold_task_title(s.id), ?) > 0)`, keyword, keyword)
  if (status?.length) where('s.status IN (SELECT value FROM json_each(?))', JSON.stringify(status))
  if (iterationId !== undefined) where('s.iteration_id = ?', iterationId)
  if (archived !== undefined) where('s.archived = ?', Number(archived))
  if (from !== undefined) where('s.updated_at >= ?', from)
  if (to !== undefined) where('s.updated_at <= ?', to)
  // Only executor filtering needs the full run snapshot. Never return it to the caller.
  if (executor) where(`EXISTS (
    SELECT 1 FROM runs r, json_each(r.json, '$.stages') stage
    WHERE r.id = s.id AND ? IN (json_extract(stage.value, '$.engine.id'),
      json_extract(stage.value, '$.engine.provider'))
  )`, executor)
  if (cursor !== undefined) {
    const split = cursor.indexOf('|')
    if (split <= 0 || split === cursor.length - 1) return { items: [] }
    where('(s.updated_at, s.id) < (?, ?)', cursor.slice(0, split), cursor.slice(split + 1))
  }

  const rows = db.prepare(`SELECT s.id, history_title(json_extract(s.json, '$.title')) AS title,
    s.status, s.updated_at, s.created_at, s.archived, s.iteration_id
    FROM run_summaries s WHERE ${conditions.join(' AND ')}
    ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`).all(...values, limit + 1)
  const items = rows.slice(0, limit).map(row => ({
    id: String(row.id), title: String(row.title), status: String(row.status),
    updatedAt: String(row.updated_at), createdAt: String(row.created_at), archived: !!row.archived,
    ...(row.iteration_id ? { iterationId: String(row.iteration_id) } : {}),
  }))
  const last = items.at(-1)
  return { items, ...(last && rows.length > limit ? { nextCursor: `${last.updatedAt}|${last.id}` } : {}) }
}
