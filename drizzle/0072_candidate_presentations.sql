-- A deck of candidates, the way a cooperative quote is a deck of
-- Builders.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-29)
--
-- Approving a job application set a status and told the applicant
-- "Admin routed you to the client for next steps". Nothing routed
-- anything. Nothing downstream read an approved row at all: the only
-- readers were the resume download and the queue count.
--
-- Contracts already have the answer. A handful of bids are curated
-- into one cooperative_quotes row with a client token, and the client
-- opens a link and reads the people as cards with their pricing on
-- them. Jamar: "this should work the same way as contracts. It should
-- produce a deck of cards with the relevant candidates for us to
-- present with rates."
--
-- So: the same shape, for jobs. Separate table rather than reusing
-- cooperative_quotes, because that one's project_id is NOT NULL and
-- references projects, and a job is not a project. Everything else is
-- deliberately the same, including the token and the status ladder,
-- so the two surfaces can be read side by side.
--
-- The rate on a card is the client-facing number an admin sets, not
-- the candidate's own ask. What a candidate wants and what the client
-- is quoted are different figures, and the second one is ours to set.
-- ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS candidate_presentations (
  id text PRIMARY KEY,
  client_token text NOT NULL UNIQUE,
  job_id text NOT NULL REFERENCES jobs(id),
  client_display_name text NOT NULL,
  intro text,
  candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'draft',
  sent_at timestamptz,
  viewed_at timestamptz,
  created_at timestamptz NOT NULL,
  created_by_user_id text NOT NULL REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS candidate_presentations_job_idx
  ON candidate_presentations (job_id);
