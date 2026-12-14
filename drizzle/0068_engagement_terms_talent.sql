-- Every set of engagement terms names the Builder it is addressed to.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- decideEngagementTerms let anyone on the engagement's roster accept
-- or decline its terms, and engagement_terms did not say whose they
-- were. A direct engagement is composed with one Builder, but the
-- roster moves after that: an admin can add a member
-- (assignMemberToProject), and a replacement is added beside the
-- Builder being benched (disposition "replace"). Once there were two,
-- either could accept terms composed for the other, committing that
-- person's hours at that person's rate.
--
-- talent_user_id: the Builder the terms are addressed to. Written by
-- composeEngagement, carried onto every later version by
-- updateEngagement, and the only person decideEngagementTerms will
-- accept a decision from (termsDecisionRefusal, which the review page
-- also uses to decide whether to show the buttons).
--
-- No ON DELETE, like engagement_terms.project_id: what somebody was
-- offered or agreed to stops a delete of their account rather than
-- vanishing with it (a cascade) or losing who it was for (SET NULL).
-- deleteMember already translates the 23503.
--
-- Backfill, in two steps.
--
-- 1. A row already decided (accepted or declined, including one later
--    superseded by an amendment) is addressed to the
--    Builder who decided it, decided_by_user_id. Only a roster member
--    could decide terms, from the day engagement_terms was created
--    (PR 354), so that is the person they were put to. The roster
--    today is not used for these: after a replacement or an addition
--    it can name somebody else, and attributing an acceptance to the
--    wrong Builder would put another person's hours and rate on them.
--    decided_by_user_id is SET NULL when that account goes, so a
--    decided row can still have none; it falls through to step 2.
--
-- 2. Any other row on an engagement with exactly one person on its
--    roster is addressed to that person, which is how every direct
--    engagement starts. A row on an engagement with nobody or with two
--    or more is left null, because the roster cannot say which of them
--    the terms were for. How many rows that is cannot be known from
--    here: production is not reachable from where this was written. A
--    null row fails closed: nobody may decide it, the Builder is shown
--    why, and the review page and dashboard stop offering it. The way
--    out is the same rule applied when the row is read
--    (termsAddressee): once an admin leaves only the right Builder on
--    the engagement, that Builder can decide it, and their decision
--    records them on the row. updateEngagement refuses to write a new
--    version that names nobody.
--
-- Only ids that are real users are written, so a stale id in
-- assigned_member_ids leaves the row null rather than failing the
-- foreign key and stopping the container.
--
-- Additive and idempotent, like every migration here.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "engagement_terms" ADD COLUMN IF NOT EXISTS "talent_user_id" text;

DO $$ BEGIN
  ALTER TABLE "engagement_terms"
    ADD CONSTRAINT "engagement_terms_talent_user_id_users_id_fk"
    FOREIGN KEY ("talent_user_id") REFERENCES "users"("id");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

UPDATE "engagement_terms" t
SET "talent_user_id" = t."decided_by_user_id"
WHERE t."talent_user_id" IS NULL
  AND t."status" IN ('accepted', 'declined', 'superseded')
  AND t."decided_by_user_id" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = t."decided_by_user_id");

UPDATE "engagement_terms" t
SET "talent_user_id" = p."assigned_member_ids"->>0
FROM "projects" p
WHERE p."id" = t."project_id"
  AND t."talent_user_id" IS NULL
  AND jsonb_typeof(p."assigned_member_ids") = 'array'
  AND jsonb_array_length(p."assigned_member_ids") = 1
  AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = p."assigned_member_ids"->>0);
