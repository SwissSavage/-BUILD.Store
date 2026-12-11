-- Every set of terms a Builder is asked to accept on a direct
-- engagement, kept as its own row.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- The Builder's acceptance is their record of confirmation (decision 2
-- in docs/contract-flow-review.md): they sign nothing else. Until now
-- that record was a state column on the project and the terms beside
-- it, and an edit overwrote the terms in place. So the record said
-- "accepted" next to whatever the terms had last been changed to, and
-- nothing showed what the Builder had actually seen when they clicked.
--
-- One row per version of the terms. The Builder's decision is posted
-- with the version they read and lands on that row only, so it can
-- never apply to terms that changed while the page was open. An
-- amendment to a running engagement is a new row waiting on the
-- Builder; the terms in force stay on the project until they accept
-- it, and a declined amendment leaves the engagement running.
--
-- Only what the Builder is shown: their pay, the hours cap, the scope.
-- The client rate is never on their screen, so it is not part of what
-- they accept; it stays on the project and in the audit log.
--
-- status: pending (waiting on the Builder), accepted, declined,
-- superseded (replaced before or after a decision). At most one row
-- per project is pending.
--
-- No ON DELETE: nothing hard-deletes a project, and a record of what
-- somebody agreed to should stop a delete rather than vanish with it.
--
-- Backfill: every existing direct engagement gets version 1 from the
-- terms on its project row, in the state it is in now. Additive and
-- idempotent, like every migration here.
-- ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "engagement_terms" (
  "id" text PRIMARY KEY,
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "version" integer NOT NULL,
  "title" text NOT NULL,
  "scope" text NOT NULL,
  "basis" text NOT NULL,
  "ceiling_hours" numeric(8, 2),
  "base_amount" numeric(12, 2) NOT NULL,
  "bonus_amount" numeric(12, 2),
  "status" text NOT NULL DEFAULT 'pending',
  "proposed_at" timestamp with time zone NOT NULL,
  "proposed_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "decided_at" timestamp with time zone,
  "decided_by_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "decline_reason" text
);

CREATE UNIQUE INDEX IF NOT EXISTS "engagement_terms_project_version_idx"
  ON "engagement_terms" ("project_id", "version");

CREATE UNIQUE INDEX IF NOT EXISTS "engagement_terms_one_pending_idx"
  ON "engagement_terms" ("project_id")
  WHERE "status" = 'pending';

INSERT INTO "engagement_terms" (
  "id", "project_id", "version", "title", "scope", "basis", "ceiling_hours", "base_amount", "bonus_amount", "status", "proposed_at",
  "decided_at", "decline_reason"
)
SELECT
  'et_' || p."id" || '_1',
  p."id",
  1,
  p."title",
  COALESCE(p."engagement_scope", p."description"),
  COALESCE(p."engagement_basis", 'hourly'),
  p."engagement_ceiling_hours",
  COALESCE(p."talent_base_amount", 0),
  p."talent_bonus_amount",
  CASE p."engagement_state"
    WHEN 'accepted' THEN 'accepted'
    WHEN 'declined' THEN 'declined'
    ELSE 'pending'
  END,
  COALESCE(p."engagement_sent_at", p."created_at"),
  p."engagement_decided_at",
  p."engagement_decline_reason"
FROM "projects" p
WHERE p."engagement_state" IS NOT NULL
ON CONFLICT DO NOTHING;
