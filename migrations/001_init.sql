CREATE TABLE IF NOT EXISTS submissions (
  id          SERIAL PRIMARY KEY,
  question1   TEXT NOT NULL,
  question2   TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
