-- 0074: a proposal packet on a candidate deck, when there is one.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-30)
--
-- Jamar: "could we also make it so I could add optional text for the
-- client. If we leave it empty nothing happens, but if we populate it
-- we can submit a proposal packet with documents. On job listings this
-- will not always be necessary."
--
-- So both halves are optional and neither has a status. No text and no
-- documents means the client's page has no packet section at all.
--
-- The files sit in Postgres as base64, the same call as resumes and
-- for the same reason (see 0042): a proposal carries pricing, and
-- every other file backend here is either public or lost on a deploy.
-- Their own table, so reading a deck never drags the bytes along.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE candidate_presentations
  ADD COLUMN IF NOT EXISTS packet_note text;

CREATE TABLE IF NOT EXISTS candidate_presentation_documents (
  id text PRIMARY KEY,
  presentation_id text NOT NULL REFERENCES candidate_presentations(id) ON DELETE CASCADE,
  label text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL,
  content_base64 text NOT NULL,
  created_at timestamptz NOT NULL,
  created_by_user_id text NOT NULL REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS candidate_presentation_documents_deck_idx
  ON candidate_presentation_documents (presentation_id);
