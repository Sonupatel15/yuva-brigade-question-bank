CREATE TABLE personal_template_defaults (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE
);

UPDATE app_meta SET value = '6' WHERE key = 'schema_version';
