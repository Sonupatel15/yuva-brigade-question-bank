CREATE TABLE teacher_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE
);

CREATE TABLE teacher_group_members (
  group_id TEXT NOT NULL REFERENCES teacher_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX ix_teacher_group_members_user ON teacher_group_members(user_id, group_id);

CREATE TABLE staff_shares (
  resource TEXT NOT NULL CHECK (resource IN ('papers', 'rooms', 'templates')),
  resource_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('teacher', 'group')),
  target_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('view', 'edit', 'grade')),
  PRIMARY KEY (resource, resource_id, target_type, target_id, permission),
  CHECK (resource = 'rooms' OR permission <> 'grade')
);

ALTER TABLE templates ADD COLUMN admin_created INTEGER NOT NULL DEFAULT 1 CHECK (admin_created IN (0, 1));

UPDATE app_meta SET value = '8' WHERE key = 'schema_version';
