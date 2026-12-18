-- Question bank: "should be in the question paper" priority.
-- must_include: prioritised by the paper generator up to the requested percentage.
-- preferred:    used to top up the must-include quota when there are not enough.
-- optional:     the default; picked normally.
ALTER TABLE questions ADD COLUMN inclusion TEXT NOT NULL DEFAULT 'optional'
  CHECK (inclusion IN ('must_include','preferred','optional'));

CREATE INDEX ix_questions_inclusion ON questions(inclusion, type, difficulty)
  WHERE deleted_at IS NULL AND status = 'active';
