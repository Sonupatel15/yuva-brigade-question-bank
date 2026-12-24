-- Paper version history: snapshots the full paper state (details, parameters, questions, options, sets)
-- on creation and after every edit so users can preview and restore any previous version until finalisation.
CREATE TABLE paper_versions (
  id            TEXT PRIMARY KEY,
  paper_id      TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  version_no    INTEGER NOT NULL,
  summary       TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at    TEXT NOT NULL,
  created_by    TEXT REFERENCES users(id),
  UNIQUE (paper_id, version_no)
);
CREATE INDEX ix_paper_versions_paper ON paper_versions(paper_id, version_no);
