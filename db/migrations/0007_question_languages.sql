ALTER TABLE questions ADD COLUMN language TEXT NOT NULL DEFAULT 'und';
ALTER TABLE paper_items ADD COLUMN language TEXT NOT NULL DEFAULT 'und';

CREATE INDEX ix_questions_language ON questions(language) WHERE deleted_at IS NULL;
CREATE INDEX ix_paper_items_paper_language ON paper_items(paper_id, language) WHERE deleted_at IS NULL;

UPDATE app_meta SET value = '7' WHERE key = 'schema_version';
