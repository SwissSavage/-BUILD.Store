-- 0073: the client's answer, on the deck.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-30)
--
-- The deck told a client to "reply with a name" and gave them nothing
-- to reply with. Jamar: "I feel like the client should be able to make
-- a selection in the app." A cooperative quote has had that since it
-- shipped. The jobs side did not.
--
-- One nullable jsonb rather than a decided status, because this is not
-- a decision. A client asks to meet two of three people, then changes
-- their mind on a call. The latest answer is the one that counts, and
-- every earlier one is in the audit log. Null means no answer yet.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE candidate_presentations
  ADD COLUMN IF NOT EXISTS client_response jsonb;
