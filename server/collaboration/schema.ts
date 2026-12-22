import type { DatabaseSync } from 'node:sqlite'

export function ensureCollaborationSchema(db: DatabaseSync) {
  const upgrading=!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='collab_requests'").get() && !db.prepare("SELECT 1 FROM sqlite_master WHERE name='collab_progress_events'").get()
  db.exec(`
    CREATE TABLE IF NOT EXISTS collab_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS collab_guests (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
      disabled_at INTEGER, last_ip TEXT NOT NULL DEFAULT '', last_seen_at INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS collab_authorizations (
      guest_id TEXT NOT NULL REFERENCES collab_guests(id), iteration_id TEXT NOT NULL, project_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, revoked_at INTEGER, PRIMARY KEY (guest_id, iteration_id)
    );
    CREATE TABLE IF NOT EXISTS collab_invites (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('invite', 'recovery')),
      iteration_id TEXT NOT NULL, project_id TEXT NOT NULL, guest_id TEXT REFERENCES collab_guests(id),
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, redeemed_at INTEGER, revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS collab_invites_guest ON collab_invites(guest_id, kind, revoked_at);
    CREATE TABLE IF NOT EXISTS collab_sessions (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, guest_id TEXT NOT NULL REFERENCES collab_guests(id),
      mode TEXT NOT NULL CHECK(mode IN ('persistent', 'temporary')), created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
      idle_expires_at INTEGER NOT NULL, absolute_expires_at INTEGER NOT NULL, revoked_at INTEGER, ip TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS collab_sessions_guest ON collab_sessions(guest_id, revoked_at);
    CREATE TABLE IF NOT EXISTS collab_attachments (
      id TEXT PRIMARY KEY, guest_id TEXT NOT NULL REFERENCES collab_guests(id), state TEXT NOT NULL CHECK(state IN ('reserved', 'temp', 'committed')),
      mime TEXT NOT NULL DEFAULT '', width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
      bytes INTEGER NOT NULL DEFAULT 0, reserved_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '', data BLOB, created_at INTEGER NOT NULL, expires_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS collab_attachments_guest ON collab_attachments(guest_id, state);
    CREATE INDEX IF NOT EXISTS collab_attachments_expiry ON collab_attachments(expires_at);
    CREATE TABLE IF NOT EXISTS collab_requests (
      id TEXT PRIMARY KEY, client_id TEXT NOT NULL, guest_id TEXT NOT NULL REFERENCES collab_guests(id),
      project_id TEXT NOT NULL, iteration_id TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL,
      current_version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      external_note TEXT NOT NULL DEFAULT '', internal_note TEXT NOT NULL DEFAULT '',
      task_id TEXT, element_ids_json TEXT NOT NULL DEFAULT '[]', retention_started_at INTEGER,
      UNIQUE(guest_id, client_id)
    );
    CREATE INDEX IF NOT EXISTS collab_requests_iteration ON collab_requests(iteration_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS collab_requests_guest ON collab_requests(guest_id, iteration_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS collab_requests_project ON collab_requests(project_id, status);
    CREATE TABLE IF NOT EXISTS collab_request_versions (
      request_id TEXT NOT NULL REFERENCES collab_requests(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      title TEXT NOT NULL, description TEXT NOT NULL, expected_result TEXT NOT NULL DEFAULT '', links_json TEXT NOT NULL,
      attachment_ids_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(request_id, version)
    );
    CREATE TABLE IF NOT EXISTS collab_reviews (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES collab_requests(id), version INTEGER NOT NULL,
      decision TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS collab_reviews_request ON collab_reviews(request_id, version);
    CREATE TABLE IF NOT EXISTS collab_links (
      request_id TEXT NOT NULL REFERENCES collab_requests(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      kind TEXT NOT NULL, target_id TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS collab_links_target ON collab_links(kind, target_id);
    CREATE INDEX IF NOT EXISTS collab_links_request ON collab_links(request_id,kind);
    CREATE TABLE IF NOT EXISTS collab_progress_events (
      request_id TEXT NOT NULL REFERENCES collab_requests(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, round INTEGER NOT NULL, state TEXT NOT NULL, action TEXT NOT NULL,
      note TEXT NOT NULL, instructions TEXT NOT NULL, links_json TEXT NOT NULL, attachment_ids_json TEXT NOT NULL,
      created_at INTEGER NOT NULL, operation TEXT NOT NULL, PRIMARY KEY(request_id,revision), UNIQUE(request_id,operation)
    );
    CREATE VIEW IF NOT EXISTS collab_attachment_refs AS
      SELECT request_id,attachment_ids_json FROM collab_request_versions
      UNION ALL SELECT request_id,attachment_ids_json FROM collab_progress_events;
    CREATE VIEW IF NOT EXISTS collab_inbox AS
      SELECT r.*,coalesce(p.state, CASE WHEN r.status='approved' THEN 'accepted' ELSE r.status END) AS phase,
        coalesce(p.revision,0) AS revision,coalesce(p.round,0) AS round
      FROM collab_requests r LEFT JOIN collab_progress_events p ON p.request_id=r.id AND
        p.revision=(SELECT max(revision) FROM collab_progress_events WHERE request_id=r.id);
    CREATE TABLE IF NOT EXISTS collab_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guest_id TEXT, action TEXT NOT NULL, detail_json TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collab_migrations (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, step TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
  `)
  if(upgrading && db.prepare("SELECT 1 FROM sqlite_master WHERE name='runs'").get()){
    db.exec(`INSERT OR IGNORE INTO collab_meta(key,value) SELECT 'legacy.started:'||r.id,'1'
      FROM collab_requests r JOIN runs t ON t.id=r.task_id WHERE json_extract(t.json,'$.started')=1`)
  }
  if(!db.prepare('PRAGMA table_info(collab_attachments)').all().some(row=>row.name==='owner_upload')){
    db.exec(`ALTER TABLE collab_attachments ADD COLUMN owner_upload INTEGER NOT NULL DEFAULT 0;
      UPDATE collab_attachments SET owner_upload=1 WHERE id IN (
        SELECT j.value FROM collab_progress_events e,json_each(e.attachment_ids_json) j WHERE e.action='deliver')`)
  }
  const guestColumns = db.prepare('PRAGMA table_info(collab_guests)').all().map(row => String(row.name))
  if (!guestColumns.includes('deleted_at')) db.exec('ALTER TABLE collab_guests ADD COLUMN deleted_at INTEGER')
}

export function hasCollaborationTables(db: DatabaseSync) {
  const names = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'collab_%'").all())
    .map(row => String(row.name)))
  return names.has('collab_guests') || names.has('collab_requests') || names.has('collab_attachments')
}

export function getMeta(db: DatabaseSync, key: string) {
  const row = db.prepare('SELECT value FROM collab_meta WHERE key = ?').get(key)
  return row ? String(row.value) : undefined
}

export function setMeta(db: DatabaseSync, key: string, value: string) {
  db.prepare('INSERT INTO collab_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

export function deleteMeta(db: DatabaseSync, key: string) {
  db.prepare('DELETE FROM collab_meta WHERE key = ?').run(key)
}
