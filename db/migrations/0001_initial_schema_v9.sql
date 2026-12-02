-- Fresh-install baseline (schema_version 9). Do not apply to an existing database.
-- Conventions: ids are UUIDv7 strings; timestamps are UTC ISO-8601 strings (2026-11-25T10:40:35.123Z);
-- booleans are INTEGER 0/1; JSON is TEXT checked with json_valid(). D1 enforces foreign keys by default.
-- Free-plan rule: every index costs one extra row written per insert, so only indexes that
-- remove full-table scans are created.

CREATE TABLE app_meta (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE counters (
  name   TEXT PRIMARY KEY,
  value  INTEGER NOT NULL
);

-- ---------- Users, sessions and one-time tokens ----------
CREATE TABLE users (
  id                    TEXT PRIMARY KEY,
  email                 TEXT NOT NULL,
  full_name             TEXT NOT NULL,
  password              TEXT,
  role                  TEXT NOT NULL CHECK (role IN ('admin','setter','student')),
  status                TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('unverified','pending','active','locked','disabled')),
  roll_number           TEXT,
  email_verified_at     TEXT,
  must_change_password  INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  failed_login_count    INTEGER NOT NULL DEFAULT 0,
  locked_until          TEXT,
  last_login_at         TEXT,
  password_changed_at   TEXT,
  token_version         INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  created_by            TEXT REFERENCES users(id),
  updated_at            TEXT NOT NULL,
  updated_by            TEXT REFERENCES users(id),
  deleted_at            TEXT,
  deleted_by            TEXT REFERENCES users(id),
  version               INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_users_email_active ON users(email) WHERE deleted_at IS NULL;

CREATE TABLE refresh_tokens (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id),
  family_id     TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  issued_at     TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  revoked_at    TEXT,
  revoke_reason TEXT,
  replaced_by   TEXT,
  user_agent    TEXT
);
CREATE INDEX ix_refresh_user ON refresh_tokens(user_id);

CREATE TABLE auth_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  purpose     TEXT NOT NULL CHECK (purpose IN ('password_reset','email_verify','invite')),
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  created_at  TEXT NOT NULL
);

-- ---------- Email delivery (sender rotation) ----------
CREATE TABLE mail_senders (
  id                    TEXT PRIMARY KEY,
  email                 TEXT NOT NULL UNIQUE,
  display_name          TEXT NOT NULL,
  enabled               INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  daily_limit           INTEGER NOT NULL DEFAULT 400,
  sent_day              TEXT,
  sent_count            INTEGER NOT NULL DEFAULT 0,
  last_used_at          TEXT,
  consecutive_failures  INTEGER NOT NULL DEFAULT 0,
  cooldown_until        TEXT,
  last_error            TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE TABLE mail_outbox (
  id               TEXT PRIMARY KEY,
  to_email         TEXT NOT NULL,
  template         TEXT NOT NULL,
  payload_json     TEXT NOT NULL CHECK (json_valid(payload_json)),
  status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT NOT NULL,
  sender_id        TEXT REFERENCES mail_senders(id),
  last_error       TEXT,
  created_at       TEXT NOT NULL,
  sent_at          TEXT
);
CREATE INDEX ix_outbox_due ON mail_outbox(status, next_attempt_at);

-- ---------- Taxonomy ----------
CREATE TABLE subjects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_subjects_name ON subjects(lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE topics (
  id TEXT PRIMARY KEY,
  subject_id TEXT REFERENCES subjects(id),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX ux_topics_name ON topics(COALESCE(subject_id,''), lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id)
);
CREATE UNIQUE INDEX ux_tags_name ON tags(lower(name)) WHERE deleted_at IS NULL;

-- ---------- Question bank ----------
CREATE TABLE import_batches (
  id              TEXT PRIMARY KEY,
  file_name       TEXT NOT NULL,
  file_sha256     TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('validated','committed','failed','undone')),
  total_rows      INTEGER NOT NULL DEFAULT 0,
  inserted_rows   INTEGER NOT NULL DEFAULT 0,
  duplicate_rows  INTEGER NOT NULL DEFAULT 0,
  invalid_rows    INTEGER NOT NULL DEFAULT 0,
  report_json     TEXT CHECK (report_json IS NULL OR json_valid(report_json)),
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id)
);
CREATE INDEX ix_import_sha ON import_batches(file_sha256);

CREATE TABLE questions (
  id               TEXT PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('mcq_single','mcq_multi','descriptive')),
  stem             TEXT NOT NULL,
  options_json     TEXT CHECK (options_json IS NULL OR json_valid(options_json)),
  model_answer     TEXT,
  explanation      TEXT,
  notes            TEXT,
  marks            REAL NOT NULL CHECK (marks > 0),
  difficulty       INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 5),
  subject_id       TEXT REFERENCES subjects(id),
  topic_id         TEXT REFERENCES topics(id),
  has_tags         INTEGER NOT NULL DEFAULT 0 CHECK (has_tags IN (0,1)),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active')),
  scoring_mode     TEXT NOT NULL DEFAULT 'all_or_nothing' CHECK (scoring_mode IN ('all_or_nothing','partial')),
  source           TEXT,
  source_ref       TEXT,
  content_hash     TEXT NOT NULL,
  import_batch_id  TEXT REFERENCES import_batches(id),
  usage_count      INTEGER NOT NULL DEFAULT 0,
  last_used_at     TEXT,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  negative_mark REAL NOT NULL DEFAULT 0 CHECK (negative_mark BETWEEN 0 AND 100),
  language TEXT NOT NULL DEFAULT 'und',
  CHECK ((type = 'descriptive' AND options_json IS NULL) OR (type <> 'descriptive' AND options_json IS NOT NULL))
);
CREATE UNIQUE INDEX ux_questions_hash_active ON questions(content_hash) WHERE deleted_at IS NULL;
CREATE INDEX ix_questions_pick ON questions(type, difficulty) WHERE deleted_at IS NULL AND status = 'active';
CREATE INDEX ix_questions_language ON questions(language) WHERE deleted_at IS NULL;

CREATE TABLE question_subjects (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES subjects(id),
  PRIMARY KEY (question_id, subject_id)
);
CREATE INDEX ix_question_subjects_subject ON question_subjects(subject_id, question_id);

CREATE TABLE question_topics (
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id),
  PRIMARY KEY (question_id, topic_id)
);
CREATE INDEX ix_question_topics_topic ON question_topics(topic_id, question_id);

CREATE TABLE question_tags (
  question_id TEXT NOT NULL REFERENCES questions(id),
  tag_id      TEXT NOT NULL REFERENCES tags(id),
  PRIMARY KEY (question_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX ix_question_tags_tag ON question_tags(tag_id);

CREATE TABLE question_versions (
  id            TEXT PRIMARY KEY,
  question_id   TEXT NOT NULL REFERENCES questions(id),
  version_no    INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES users(id),
  UNIQUE (question_id, version_no)
);

-- ---------- Templates and papers ----------
CREATE TABLE templates (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  is_default       INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  logo_left_key    TEXT,
  logo_right_key   TEXT,
  settings_json    TEXT NOT NULL CHECK (json_valid(settings_json)),
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  admin_created INTEGER NOT NULL DEFAULT 1 CHECK (admin_created IN (0, 1))
);
CREATE UNIQUE INDEX ux_templates_default ON templates(is_default) WHERE is_default = 1 AND deleted_at IS NULL;

CREATE TABLE personal_template_defaults (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE
);

CREATE TABLE blueprints (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE papers (
  id                 TEXT PRIMARY KEY,
  public_id          TEXT NOT NULL UNIQUE,
  title              TEXT NOT NULL,
  details_json       TEXT NOT NULL CHECK (json_valid(details_json)),
  template_id        TEXT NOT NULL REFERENCES templates(id),
  selection_mode     TEXT NOT NULL CHECK (selection_mode IN ('auto','manual','mixed')),
  config_json        TEXT NOT NULL CHECK (json_valid(config_json)),
  seed               INTEGER NOT NULL,
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','kept','finalised')),
  revision           INTEGER NOT NULL DEFAULT 1,
  parent_paper_id    TEXT REFERENCES papers(id),
  total_marks        REAL NOT NULL DEFAULT 0,
  mcq_count          INTEGER NOT NULL DEFAULT 0,
  descriptive_count  INTEGER NOT NULL DEFAULT 0,
  generation_notes   TEXT,
  kept_at            TEXT,
  finalised_at       TEXT,
  finalised_by       TEXT REFERENCES users(id),
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  negative_mark_override REAL CHECK (negative_mark_override BETWEEN 0 AND 100)
);
CREATE INDEX ix_papers_library ON papers(created_by, created_at) WHERE deleted_at IS NULL;

CREATE TABLE paper_items (
  id                  TEXT PRIMARY KEY,
  paper_id            TEXT NOT NULL REFERENCES papers(id),
  question_id         TEXT NOT NULL REFERENCES questions(id),
  question_version_no INTEGER NOT NULL,
  section             TEXT NOT NULL CHECK (section IN ('mcq','descriptive')),
  position            INTEGER NOT NULL,
  type                TEXT NOT NULL,
  stem                TEXT NOT NULL,
  options_json        TEXT CHECK (options_json IS NULL OR json_valid(options_json)),
  model_answer        TEXT,
  explanation         TEXT,
  notes               TEXT,
  marks               REAL NOT NULL CHECK (marks > 0),
  difficulty          INTEGER NOT NULL,
  is_pinned           INTEGER NOT NULL DEFAULT 0,
  is_edited           INTEGER NOT NULL DEFAULT 0,
  answer_lines        INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  negative_mark REAL NOT NULL DEFAULT 0 CHECK (negative_mark BETWEEN 0 AND 100),
  language TEXT NOT NULL DEFAULT 'und'
);
CREATE INDEX ix_paper_items_paper ON paper_items(paper_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_paper_items_paper_language ON paper_items(paper_id, language) WHERE deleted_at IS NULL;

CREATE TABLE paper_sets (
  id         TEXT PRIMARY KEY,
  paper_id   TEXT NOT NULL REFERENCES papers(id),
  set_code   TEXT NOT NULL CHECK (set_code IN ('A','B','C','D','E')),
  order_json TEXT NOT NULL CHECK (json_valid(order_json)),
  created_at TEXT NOT NULL,
  UNIQUE (paper_id, set_code)
);

CREATE TABLE exports (
  id          TEXT PRIMARY KEY,
  paper_id    TEXT NOT NULL REFERENCES papers(id),
  set_code    TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('question_paper','answer_key','bundle')),
  format      TEXT NOT NULL CHECK (format IN ('docx','pdf','zip')),
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL REFERENCES users(id)
);

-- ---------- Online test sessions (rooms) ----------
CREATE TABLE rooms (
  id                   TEXT PRIMARY KEY,
  paper_id             TEXT NOT NULL REFERENCES papers(id),
  code                 TEXT NOT NULL,
  title                TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'draft'
                         CHECK (status IN ('draft','scheduled','open','closed','archived')),
  opens_at             TEXT,
  closes_at            TEXT,
  duration_minutes     INTEGER CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 600),
  opened_at            TEXT,
  closed_at            TEXT,
  access_mode          TEXT NOT NULL CHECK (access_mode IN ('guest_allowed','login_required')),
  set_mode             TEXT NOT NULL DEFAULT 'single' CHECK (set_mode IN ('single','random')),
  set_code             TEXT,
  max_attempts         INTEGER NOT NULL DEFAULT 1 CHECK (max_attempts >= 1),
  shuffle_questions    INTEGER NOT NULL DEFAULT 1,
  shuffle_options      INTEGER NOT NULL DEFAULT 1,
  negative_mark        REAL NOT NULL DEFAULT 0 CHECK (negative_mark >= 0),
  results_visibility   TEXT NOT NULL DEFAULT 'after_close'
                         CHECK (results_visibility IN ('immediate','after_close','never')),
  show_correct_answers INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL, updated_by TEXT REFERENCES users(id),
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1,
  use_question_deductions INTEGER NOT NULL DEFAULT 0 CHECK (use_question_deductions IN (0, 1)),
  CHECK (opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at)
);
CREATE UNIQUE INDEX ux_rooms_code_active ON rooms(code) WHERE deleted_at IS NULL;
CREATE INDEX ix_rooms_paper ON rooms(paper_id) WHERE deleted_at IS NULL;

CREATE TABLE attempts (
  id                  TEXT PRIMARY KEY,
  room_id             TEXT NOT NULL REFERENCES rooms(id),
  user_id             TEXT REFERENCES users(id),
  guest_name          TEXT,
  guest_roll_number   TEXT,
  guest_key_hash      TEXT,
  attempt_no          INTEGER NOT NULL DEFAULT 1,
  set_code            TEXT NOT NULL,
  layout_json         TEXT NOT NULL CHECK (json_valid(layout_json)),
  answers_json        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(answers_json)),
  grading_json        TEXT CHECK (grading_json IS NULL OR json_valid(grading_json)),
  status              TEXT NOT NULL DEFAULT 'in_progress'
                        CHECK (status IN ('in_progress','submitted','auto_submitted','graded')),
  started_at          TEXT NOT NULL,
  deadline_at         TEXT,
  submitted_at        TEXT,
  last_saved_at       TEXT,
  mcq_score           REAL,
  descriptive_score   REAL,
  total_score         REAL,
  max_score           REAL NOT NULL,
  tab_switch_count    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT, deleted_by TEXT REFERENCES users(id),
  CHECK (user_id IS NOT NULL OR guest_name IS NOT NULL)
);
CREATE INDEX ix_attempts_room ON attempts(room_id, status);
CREATE INDEX ix_attempts_user ON attempts(user_id) WHERE user_id IS NOT NULL;

-- ---------- Teacher sharing ----------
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

-- ---------- Audit ----------
CREATE TABLE audit_logs (
  id           TEXT PRIMARY KEY,
  occurred_at  TEXT NOT NULL,
  actor_id     TEXT,
  actor_role   TEXT,
  action       TEXT NOT NULL,
  entity_type  TEXT,
  entity_id    TEXT,
  before_json  TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json   TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  ip_address   TEXT,
  request_id   TEXT
);
CREATE INDEX ix_audit_entity ON audit_logs(entity_type, entity_id);

INSERT INTO app_meta(key, value, updated_at) VALUES
  ('schema_version', '9', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.difficulty_table', '{"1":[50,30,15,5,0],"2":[30,35,20,10,5],"3":[10,20,40,20,10],"4":[5,10,20,35,30],"5":[0,5,15,30,50]}', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.self_registration_enabled', 'true', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.draft_retention_days', '14', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.purge_enabled', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('settings.purge_after_days', '180', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('read_only', 'false', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT INTO counters(name, value) VALUES ('paper_public_id', 0);
