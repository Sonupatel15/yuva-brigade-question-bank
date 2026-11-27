-- Only for an empty or disposable database (e.g. staging reset). In production use Time Travel.
DROP TABLE IF EXISTS audit_logs;        DROP TABLE IF EXISTS attempts;
DROP TABLE IF EXISTS rooms;             DROP TABLE IF EXISTS exports;
DROP TABLE IF EXISTS paper_sets;        DROP TABLE IF EXISTS paper_items;
DROP TABLE IF EXISTS papers;            DROP TABLE IF EXISTS blueprints;
DROP TABLE IF EXISTS templates;         DROP TABLE IF EXISTS test_descriptive_questions;
DROP TABLE IF EXISTS test_mcq_questions; DROP TABLE IF EXISTS question_versions;
DROP TABLE IF EXISTS question_tags;     DROP TABLE IF EXISTS questions;
DROP TABLE IF EXISTS import_batches;    DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS topics;            DROP TABLE IF EXISTS subjects;
DROP TABLE IF EXISTS mail_outbox;       DROP TABLE IF EXISTS mail_senders;
DROP TABLE IF EXISTS auth_tokens;       DROP TABLE IF EXISTS refresh_tokens;
DROP TABLE IF EXISTS users;             DROP TABLE IF EXISTS counters;
DROP TABLE IF EXISTS app_meta;
DELETE FROM d1_migrations WHERE name = '0001_initial_schema.sql';
