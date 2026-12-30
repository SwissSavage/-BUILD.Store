-- 0075: a picture for each document in a proposal packet.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-30)
--
-- Jamar: "Maybe have document previews populate... We want people to
-- see art in every piece of their engagement with us." The packet was
-- two rows with a paper icon, sitting above cards that have portraits.
--
-- Every document now gets a drawn cover without anybody doing
-- anything. This column holds the optional real one: a picture of the
-- first page, resized to WebP before it is stored. Nothing on the
-- server here can turn a PDF or a spreadsheet into a picture, so the
-- picture is uploaded rather than generated.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE candidate_presentation_documents
  ADD COLUMN IF NOT EXISTS cover_base64 text;
