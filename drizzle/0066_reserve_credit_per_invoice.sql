-- The reserve's invoice_collection credit, once per paid invoice on an
-- hourly engagement (settlement money path).
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- An hourly engagement stores the Builder's bonus margin per hour. The
-- reserve credit on collection used to credit that per-hour figure as
-- the whole margin, once per project (0015's unique index). It now
-- credits the per-hour margin times the hours billed. Once per project
-- would then credit only the first paid invoice's hours, while both
-- bonus releases work from the hours on every paid invoice and debit
-- with no balance check, so a contract invoiced twice would release
-- more than the reserve was ever credited.
--
-- So an hourly credit names the invoice it was collected on, and the
-- guard becomes once per (project, reason, invoice). Fixed and legacy
-- contracts leave source_invoice_id null and keep exactly one credit
-- per project, as before: COALESCE folds null to one key.
--
-- Not backfilled. An hourly contract already credited by the old code
-- keeps that row (source null), and per-invoice credits are added
-- beside it. Check /admin/reserve for any.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE reserve_pool_ledger ADD COLUMN IF NOT EXISTS source_invoice_id text;

DROP INDEX IF EXISTS reserve_pool_credit_once_per_reason;

CREATE UNIQUE INDEX IF NOT EXISTS reserve_pool_credit_once_per_source
  ON reserve_pool_ledger (project_id, credit_reason, COALESCE(source_invoice_id, ''))
  WHERE direction = 'credit' AND credit_reason IS NOT NULL;
