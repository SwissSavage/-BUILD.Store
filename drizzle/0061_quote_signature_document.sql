-- The client's drawn signature on a quote gets its own record.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- approveCooperativeQuote sends the signed quote PDF to Documenso so
-- the client can draw a signature, and stored that document's id in
-- client_sow_documenso_id. dispatchSowDualEnvelope then wrote the same
-- column a moment later: null when the SOW template was missing or
-- failed (the 2026-10-19 note in 0035 records it as unset), or an
-- unrelated SOW id when it succeeded.
-- The webhook also had no branch for the quote document, so its
-- completion was acknowledged and dropped.
--
-- The quote signature is a complete acceptance on its own. It has one
-- signer, and it accepts the price, timeline and work the Builders
-- proposed. So it gets its own id, status and completion time rather
-- than sharing a column with the SOW.
--
-- Nothing is backfilled. Every existing value in
-- client_sow_documenso_id was written last by the SOW dispatch, so
-- none of them can be trusted to be the quote document.
--
-- Additive and idempotent, like every migration here.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "cooperative_quotes" ADD COLUMN IF NOT EXISTS "client_signature_documenso_id" text;
ALTER TABLE "cooperative_quotes" ADD COLUMN IF NOT EXISTS "client_signature_document_status" text;
ALTER TABLE "cooperative_quotes" ADD COLUMN IF NOT EXISTS "client_signature_document_completed_at" timestamp with time zone;
