-- The client rate travels with its terms, and a deal's win is pushed
-- to HubSpot until HubSpot accepts it (PR 354 review).
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- engagement_terms.client_rate: an amendment can change the basis
-- (hourly to fixed) and the client rate together. The rate was applied
-- to the project at once while the basis waited on the Builder, and
-- invoices read the two together, so a pending change to a $5,000
-- fixed price billed as $5,000 an hour, and stayed that way if the
-- Builder declined. The rate now waits with the terms it belongs to.
-- The Builder never sees it, so it is not part of what they accept.
--
-- projects.hubspot_won_synced_at / hubspot_sync_error: the win was
-- recorded on the project and the push to HubSpot was fired without
-- waiting for its answer, so one failed request left HubSpot showing
-- the deal open for good. HubSpot's acceptance is now recorded on its
-- own, and until it is, a replay or an admin pushes again.
--
-- Backfill: every terms row takes its project's current client rate.
-- Additive and idempotent, like every migration here.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "engagement_terms" ADD COLUMN IF NOT EXISTS "client_rate" numeric(12, 2);

UPDATE "engagement_terms" t
SET "client_rate" = p."engagement_rate"
FROM "projects" p
WHERE p."id" = t."project_id"
  AND t."client_rate" IS NULL
  AND p."engagement_rate" IS NOT NULL;

ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "hubspot_won_synced_at" timestamp with time zone;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "hubspot_sync_error" text;
