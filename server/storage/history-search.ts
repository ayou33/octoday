import type { Run, RunGroup } from '../../shared/contracts.ts'
import type { Store } from './index.ts'
import { parse } from './parse.ts'

export function initializeSearch(store: Store) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS history_text (
      key INTEGER PRIMARY KEY, id TEXT UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
      content TEXT, result TEXT, files TEXT
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
      content, result, files, content='history_text', content_rowid='key', tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS history_insert AFTER INSERT ON history_text BEGIN
      INSERT INTO history_fts(rowid, content, result, files) VALUES(new.key,new.content,new.result,new.files);
    END;
    CREATE TRIGGER IF NOT EXISTS history_delete AFTER DELETE ON history_text BEGIN
      INSERT INTO history_fts(history_fts,rowid,content,result,files) VALUES('delete',old.key,old.content,old.result,old.files);
    END;
    CREATE TRIGGER IF NOT EXISTS history_update AFTER UPDATE ON history_text BEGIN
      INSERT INTO history_fts(history_fts,rowid,content,result,files) VALUES('delete',old.key,old.content,old.result,old.files);
      INSERT INTO history_fts(rowid,content,result,files) VALUES(new.key,new.content,new.result,new.files);
    END;
  `)
  if (store.db.prepare("SELECT 1 FROM settings WHERE key='history-search-v1'").get()) return
  store.transaction(() => {
    for (const row of store.db.prepare('SELECT json FROM runs').iterate()) indexRun(store, parse<Run>(row))
    store.db.exec("INSERT INTO settings VALUES ('history-search-v1','true')")
  })
}

function* fields(run: Run) {
  for (const text of [run.goal, run.brief, ...Object.values(run.details ?? {}), ...(run.reviewItems ?? []).map(item => item.text)]) {
    if (text) yield { kind: 'content' as const, text }
  }
  for (const [stage, attempts] of run.attempts.entries()) {
    for (const attempt of attempts) {
      const target = { stage, attempt: attempt.number }
      for (const text of [attempt.output, attempt.error, attempt.analysisError, ...Object.values(attempt.handoff ?? {})]) {
        if (text) yield { kind: 'result' as const, text, ...target }
      }
      for (const file of attempt.fileChanges?.files ?? []) yield { kind: 'files' as const, text: file.path, ...target }
    }
  }
}

export function indexRun(store: Store, run: Run) {
  const columns = { content: [] as string[], result: [] as string[], files: [] as string[] }
  for (const field of fields(run)) columns[field.kind].push(field.text.toLowerCase())
  store.db.prepare(`INSERT INTO history_text(id,content,result,files) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET content=excluded.content,result=excluded.result,files=excluded.files
    WHERE content<>excluded.content OR result<>excluded.result OR files<>excluded.files`)
    .run(run.id, columns.content.join('\n'), columns.result.join('\n'), columns.files.join('\n'))
}

export type SearchScope = 'title' | 'content' | 'result' | 'files' | 'all'

export function searchCondition(scope: SearchScope, query: string) {
  const clauses: string[] = []
  const params: string[] = []
  const term = query.toLowerCase()
  // Prefer a body snippet over a metadata-only hit, then the latest matching round.
  if (scope !== 'title') {
    const columns = ['content', 'result', 'files'].filter(name => scope === 'all' || scope === name)
    let predicate: string
    if ([...term].length >= 3) {
      predicate = 'summary.id IN (SELECT id FROM history_text WHERE key IN (SELECT rowid FROM history_fts WHERE history_fts MATCH ?))'
      params.push('{' + columns.join(' ') + '} : "' + term.replaceAll('"', '""') + '"')
    } else {
      predicate = 'summary.id IN (SELECT id FROM history_text WHERE ' + columns.map(column => 'instr(' + column + ', ?)').join(' OR ') + ')'
      params.push(...columns.map(() => term))
    }
    clauses.push("WHEN " + predicate + " THEN summary.updated_at || '|' || summary.id")
  }
  if (scope === 'all' || scope === 'title') {
    clauses.push(`WHEN instr(summary.search, ?) > 0 OR EXISTS (SELECT 1 FROM configs WHERE
      ((kind = 'projects' AND id = summary.project_id) OR (kind = 'iterations' AND id = summary.iteration_id))
      AND instr(lower(json_extract(configs.json, '$.name')), ?) > 0) THEN ''`)
    params.push(term, term)
  }
  return { sql: 'MAX(CASE ' + clauses.join(' ') + ' END)', params }
}

export function historyMatch(run: Run, scope: SearchScope, query: string): RunGroup['match'] {
  const term = query.toLowerCase()
  for (const field of fields(run)) {
    if (scope !== 'all' && field.kind !== scope) continue
    const index = field.text.toLowerCase().indexOf(term)
    if (index < 0) continue
    const start = Math.max(0, index - 30)
    const end = index + term.length + 45
    return { ...field, id: run.id, text: (start ? '…' : '') + field.text.slice(start, end) + (end < field.text.length ? '…' : ''),
      path: field.kind === 'files' ? field.text : undefined }
  }
}
