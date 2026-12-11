-- File the agreements a completed Documenso envelope already proved
-- signed, so they leave the outstanding queue on /admin/agreements.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- /admin/agreements lists every agreements row without signed_at as
-- outstanding. The Documenso webhook advanced an existing row's
-- signature_status and signature_completed_at but never set
-- signed_at, and it read one row per envelope (.limit(1)) while a
-- mutual NCNDA writes one row per counterparty on the same envelope.
-- So a completed NCNDA stayed outstanding, and only one of its rows
-- ever moved. The webhook now moves every row and sets signed_at on
-- completion; this fills in the rows it already got wrong.
--
-- Which rows. Not every row reading 'completed'. Until PR 341
-- (isDocumentCompleted, 2026-12-11) a single recipient signing
-- (document.signed, recipient.completed) also counted as completion,
-- and FM countersigns an NCNDA first. So a row can read 'completed'
-- when only FM has signed, and giving it a signed_at would take an
-- NCNDA nobody outside FM signed off the queue. The agreements table
-- cannot tell the two apart. The audit log can: since the webhook
-- landed (2026-08-13) its entry for a row reads "Documenso <event> ...
-- on agreement <id>", and audit entries persist since 2026-08-31,
-- before NCNDA rows existed (2026-09-03). A row whose completion entry
-- names document.completed or envelope.completed (any of Documenso's
-- spellings) was moved by the whole document completing. Only those
-- envelopes are filed here.
--
-- Siblings. Once one row proves the document completed, every
-- counterparty on that envelope signed it, so the other rows on the
-- envelope are moved to completed and filed too. Rows that are
-- rejected or voided are left alone (status only moves forward), as
-- is anything that already has a signed_at.
--
-- Timestamp. The created_at of the earliest audit entry that proves
-- the envelope complete: the moment the webhook first heard the whole
-- document had completed. Not signature_completed_at. Before PR 341
-- the webhook rewrote that column on every completed-type event with
-- no guard, so a later document.signed, recipient.completed or a
-- replayed completion reset it, and it can hold the time of the last
-- such event rather than the completion. The audit entry is written
-- once per event and never changed, so the earliest one is the more
-- exact time. updated_at is not used either; any later edit moves it.
--
-- Left outstanding on purpose: a 'completed' row with no such audit
-- entry. It may be signed by FM alone. The webhook files it when
-- Documenso reports the document complete, and an admin can check it
-- in Documenso meanwhile. Under-filing is the safe side: an
-- outstanding row gets chased, a wrongly filed one is forgotten.
--
-- Additive and idempotent: only rows with signed_at IS NULL change,
-- and every one it changes gets one.
-- ─────────────────────────────────────────────────────────────

WITH proven AS (
  SELECT DISTINCT ON (a."documenso_envelope_id")
    a."documenso_envelope_id" AS envelope_id,
    l."created_at" AS completed_at
  FROM "agreements" a
  JOIN "audit_log_entries" l
    ON l."resource_kind" = 'agreement'
   AND l."resource_id" = a."id"
   AND l."action" = 'document.signature_completed'
  WHERE a."documenso_envelope_id" IS NOT NULL
    AND a."signature_status" = 'completed'
    AND upper(regexp_replace(
          substring(l."reason" from '^Documenso ([^ ]+)'),
          '[.:_-]', '', 'g'
        )) IN ('ENVELOPECOMPLETED', 'DOCUMENTCOMPLETED')
  ORDER BY a."documenso_envelope_id", completed_at
)
UPDATE "agreements" a
SET "signed_at" = p.completed_at,
    "signature_status" = 'completed',
    "signature_completed_at" = COALESCE(a."signature_completed_at", p.completed_at)
FROM proven p
WHERE a."documenso_envelope_id" = p.envelope_id
  AND a."signed_at" IS NULL
  AND (
    a."signature_status" IS NULL
    OR a."signature_status" IN ('pending', 'sent', 'viewed', 'completed')
  );
