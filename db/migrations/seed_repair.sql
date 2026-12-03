-- One-time repair for a qp-workers-dev database whose tables were created
-- without the seed rows from db/migrations/0001_initial_schema_v9.sql.
-- Idempotent: safe to run multiple times. Does not overwrite settings an
-- admin may have changed, except schema_version which must be correct.

-- schema_version is the startup gate (MIN_SCHEMA_VERSION) — force it to 9.
INSERT INTO app_meta(key, value, updated_at) VALUES
  ('schema_version', '9', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at;

-- Settings defaults: insert only if missing (don't clobber admin changes).
INSERT OR IGNORE INTO app_meta(key, value, updated_at) VALUES
  ('settings.difficulty_table', '{"1":[50,30,15,5,0],"2":[30,35,20,10,5],"3":[10,20,40,20,10],"4":[5,10,20,35,30],"5":[0,5,15,30,50]}', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.self_registration_enabled', 'true', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.draft_retention_days', '14', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.purge_enabled', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.purge_after_days', '180', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('read_only', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now'));

INSERT OR IGNORE INTO counters(name, value) VALUES ('paper_public_id', 0);

-- Tell Wrangler that 0001 has been applied so a future
-- `wrangler d1 migrations apply` doesn't try to re-run it and fail on the
-- existing tables. Harmless if the row already exists.
INSERT OR IGNORE INTO d1_migrations(name, applied_at) VALUES
  ('0001_initial_schema_v9.sql', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
