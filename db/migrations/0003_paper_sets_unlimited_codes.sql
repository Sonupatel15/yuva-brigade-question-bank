-- Paper sets: allow more than five sets per paper.
-- 0001 limited set_code to 'A'..'E'. Codes now run A..Z, then AA, AB ... (spreadsheet-style), up to
-- the platform limit enforced by the application (src/shared/paper-sets.ts, maxPaperSets).
-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt. No other table references
-- paper_sets, and it has no separate indexes, triggers or views.
CREATE TABLE paper_sets_v2 (
  id         TEXT PRIMARY KEY,
  paper_id   TEXT NOT NULL REFERENCES papers(id),
  set_code   TEXT NOT NULL CHECK (length(set_code) BETWEEN 1 AND 3 AND set_code NOT GLOB '*[^A-Z]*'),
  order_json TEXT NOT NULL CHECK (json_valid(order_json)),
  created_at TEXT NOT NULL,
  UNIQUE (paper_id, set_code)
);

INSERT INTO paper_sets_v2 (id, paper_id, set_code, order_json, created_at)
  SELECT id, paper_id, set_code, order_json, created_at FROM paper_sets;

DROP TABLE paper_sets;

ALTER TABLE paper_sets_v2 RENAME TO paper_sets;
