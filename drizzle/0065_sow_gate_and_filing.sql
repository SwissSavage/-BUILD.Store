-- No work on a contract before its SOW is executed, unless an admin
-- records a returning-client exception; executed SOWs are filed into
-- agreements (contract flow PR 5).
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- Decision 4: no work before the paperwork, except for returning
-- clients. A contract is awarded when the client picks a crew or the
-- Builder accepts direct terms, and from then until the SOW is signed
-- by the client and countersigned by the account owner, nothing may
-- start: no in_progress, no time logged, no milestones moved, no
-- invoices. Nothing enforced that before this migration.
--
-- projects.sow_waived_*: the exception. Kept on the contract itself
-- (who, when, why) rather than only in the audit log, because audit
-- writes are best-effort and this record is what lets work start.
--
-- Backfill: contracts where work had started before this rule existed
-- and no SOW is executed. Gating them now would stop work already
-- under way, so each is given an exception that names this migration
-- as the reason, visible on its contract page. "Started" means in
-- progress or completed, or awarded with work already recorded: hours
-- logged, a milestone moved off not started, or an invoice raised
-- (nothing stopped a Builder logging hours on an awarded contract
-- before this). An awarded contract with nothing recorded waits, as
-- the rule says.
--
-- agreements.project_id / sow_version_id: an executed SOW is filed
-- into the agreements registry with the contract it governs. No ON
-- DELETE, like sows.project_id: a signed agreement is not erased by
-- deleting its contract. One row per executed version, so a replayed
-- webhook files nothing twice.
--
-- Additive and idempotent, like every migration here.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "sow_waived_at" timestamp with time zone;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "sow_waived_by_user_id" text;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "sow_waiver_reason" text;

DO $$ BEGIN
  ALTER TABLE "projects"
    ADD CONSTRAINT "projects_sow_waived_by_user_id_users_id_fk"
    FOREIGN KEY ("sow_waived_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

UPDATE "projects" p
SET "sow_waived_at" = now(),
    "sow_waiver_reason" = 'Work had started before the SOW gate existed (migration 0065), so it was allowed to continue.'
WHERE p."kind" = 'contract'
  AND p."sow_waived_at" IS NULL
  AND (
    p."status" IN ('in_progress', 'completed')
    OR (
      p."status" = 'awarded'
      AND (
        EXISTS (SELECT 1 FROM "time_entries" t WHERE t."project_id" = p."id")
        OR EXISTS (
          SELECT 1 FROM "project_milestones" m
          WHERE m."project_id" = p."id" AND m."status" <> 'not_started'
        )
        OR EXISTS (SELECT 1 FROM "invoices" i WHERE i."contract_id" = p."id")
      )
    )
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "sows" s
    JOIN "sow_versions" v ON v."sow_id" = s."id"
    WHERE s."project_id" = p."id"
      AND v."superseded_at" IS NULL
      AND v."signature_status" = 'signed'
      AND v."countersigned_at" IS NOT NULL
  );

ALTER TABLE "agreements" ADD COLUMN IF NOT EXISTS "project_id" text;
ALTER TABLE "agreements" ADD COLUMN IF NOT EXISTS "sow_version_id" text;

DO $$ BEGIN
  ALTER TABLE "agreements"
    ADD CONSTRAINT "agreements_project_id_projects_id_fk"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "agreements"
    ADD CONSTRAINT "agreements_sow_version_id_sow_versions_id_fk"
    FOREIGN KEY ("sow_version_id") REFERENCES "sow_versions"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "agreements_project_idx" ON "agreements" ("project_id");
CREATE UNIQUE INDEX IF NOT EXISTS "agreements_sow_version_unique"
  ON "agreements" ("sow_version_id") WHERE "sow_version_id" IS NOT NULL;
