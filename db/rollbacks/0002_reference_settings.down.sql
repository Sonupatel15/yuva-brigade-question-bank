-- Rollback for 0002: removes the reference settings and lowers schema_version.
DELETE FROM app_meta WHERE key IN ('settings.difficulty_table','settings.self_registration_enabled',
  'settings.draft_retention_days','settings.purge_enabled','settings.purge_after_days','read_only');
UPDATE app_meta SET value = '1', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
DELETE FROM d1_migrations WHERE name = '0002_reference_settings.sql';
