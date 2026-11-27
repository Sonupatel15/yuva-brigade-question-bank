-- 0002_reference_settings.sql  (schema_version 2)
-- Reference data the application needs to run (spec 15.2 allows reference data in migrations).
-- All values are editable by an admin in Settings; this only provides defaults.
INSERT INTO app_meta(key, value, updated_at) VALUES
 ('settings.difficulty_table', '{"1":[50,30,15,5,0],"2":[30,35,20,10,5],"3":[10,20,40,20,10],"4":[5,10,20,35,30],"5":[0,5,15,30,50]}', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('settings.self_registration_enabled', 'true', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('settings.draft_retention_days', '14', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('settings.purge_enabled', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('settings.purge_after_days', '180', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('read_only', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
UPDATE app_meta SET value = '2', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
