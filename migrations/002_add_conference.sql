ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS conference TEXT NOT NULL DEFAULT 'general';

CREATE INDEX IF NOT EXISTS idx_submissions_conference ON submissions(conference);
