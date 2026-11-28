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

INSERT INTO question_subjects SELECT id, subject_id FROM questions WHERE subject_id IS NOT NULL;
INSERT INTO question_topics SELECT id, topic_id FROM questions WHERE topic_id IS NOT NULL;

ALTER TABLE questions ADD COLUMN negative_mark REAL NOT NULL DEFAULT 0 CHECK (negative_mark BETWEEN 0 AND 100);
ALTER TABLE paper_items ADD COLUMN negative_mark REAL NOT NULL DEFAULT 0 CHECK (negative_mark BETWEEN 0 AND 100);
ALTER TABLE papers ADD COLUMN negative_mark_override REAL CHECK (negative_mark_override BETWEEN 0 AND 100);
ALTER TABLE rooms ADD COLUMN use_question_deductions INTEGER NOT NULL DEFAULT 0 CHECK (use_question_deductions IN (0, 1));

UPDATE app_meta SET value = '5' WHERE key = 'schema_version';
