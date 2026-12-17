-- Terms still waiting on a Builder are addressed from the record, never
-- from the roster.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-15)
--
-- drizzle/0068 filled engagement_terms.talent_user_id for rows written
-- before it. Its second step addressed any row nobody had decided to
-- whoever was alone on the engagement's roster, and termsAddressee
-- applied the same rule every time a row was read. Bayu's review of
-- PR 365 showed the hole: A accepts, an old amendment names nobody, A
-- is replaced by B, and once A is off the roster both the backfill and
-- the read-time rule hand B the amendment that was put to A, with A's
-- pay on it. A roster says who is on the job now, not who an offer was
-- made to.
--
-- The read-time rule is gone (termsAddressee returns the row's own
-- talent_user_id). This migration redoes the attribution of every row
-- still pending, from two records that do say who an offer was for:
--
--   composed_for  The audit entry composeEngagement writes when the
--                 engagement is created: action project.member_assigned
--                 with an empty before and after.startedDirectly (PR 236)
--                 or after.composedDirectly (PR 237 on) set, carrying
--                 after.talentUserId. The earliest one per project.
--   decided_by    Who decided the earlier versions on the same
--                 engagement (accepted, declined, or accepted and later
--                 superseded). Every version is addressed to the same
--                 Builder as the one before it (updateEngagement).
--
-- A pending row becomes:
--   - composed_for, when it is a real user and every earlier decider,
--     if any, is that same person;
--   - the earlier decider, when there is no compose entry and every
--     earlier version was decided by one and the same person;
--   - left as it is otherwise: no record, records that disagree, or a
--     record naming somebody who is no longer a user.
--
-- It fills a blank and corrects a wrong name. It never blanks a name.
-- (Changed 2026-12-17, review of PR 369.) composeEngagement writes the
-- terms row inside its transaction and the compose entry after it
-- closes, so a row can name the right Builder and have no compose
-- entry. Blanking every row the record cannot vouch for would lock
-- that Builder out of terms that were properly theirs. A row that is
-- still blank, because nothing here could fill it, fails closed:
-- nobody may decide it, and an admin says who it was for with
-- attributeEngagementTerms, on the audit log, with a reason.
--
-- What this leaves: a pending row that 0068's roster rule filled in,
-- with no compose entry and no earlier decider, keeps the name 0068
-- gave it. The record cannot say whether that name is right.
--
-- Only pending rows are touched. A decided row is history: 0068 gave
-- it the person who decided it, which is what happened.
--
-- A row written by the code since 0068 already names composed_for (by
-- compose, and carried by every edit), so it is left as it is. A row
-- the old roster rule filled in with the wrong person is corrected
-- when the record says who it was for.
--
-- Idempotent: a second run finds nothing to change.
-- ─────────────────────────────────────────────────────────────

WITH evidence AS (
  SELECT
    t."id",
    (
      SELECT a."after"->>'talentUserId'
      FROM "audit_log_entries" a
      WHERE a."action" = 'project.member_assigned'
        AND a."resource_kind" = 'project'
        AND a."resource_id" = t."project_id"
        AND (a."before" IS NULL OR a."before" = '{}'::jsonb)
        AND (a."after" ? 'startedDirectly' OR a."after" ? 'composedDirectly')
        AND a."after" ? 'talentUserId'
      ORDER BY a."created_at" ASC, a."id" ASC
      LIMIT 1
    ) AS composed_for,
    (
      SELECT array_agg(DISTINCT e."decided_by_user_id")
      FROM "engagement_terms" e
      WHERE e."project_id" = t."project_id"
        AND e."version" < t."version"
        AND e."status" IN ('accepted', 'declined', 'superseded')
        AND e."decided_by_user_id" IS NOT NULL
    ) AS deciders
  FROM "engagement_terms" t
  WHERE t."status" = 'pending'
),
resolved AS (
  SELECT
    ev."id",
    CASE
      WHEN ev.composed_for IS NOT NULL
        AND (ev.deciders IS NULL OR ev.deciders = ARRAY[ev.composed_for])
        THEN ev.composed_for
      WHEN ev.composed_for IS NULL
        AND cardinality(ev.deciders) = 1
        THEN ev.deciders[1]
      ELSE NULL
    END AS addressee
  FROM evidence ev
)
UPDATE "engagement_terms" t
SET "talent_user_id" = (
  -- Only an id that is a real user (the EXISTS below), so a stale one
  -- leaves the row as it is rather than failing the foreign key and
  -- stopping the container.
  SELECT u."id" FROM "users" u WHERE u."id" = r.addressee
)
FROM resolved r
WHERE r."id" = t."id"
  AND t."status" = 'pending'
  -- Never blank: only a record that names a real user changes a row.
  AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = r.addressee)
  AND t."talent_user_id" IS DISTINCT FROM (
    SELECT u."id" FROM "users" u WHERE u."id" = r.addressee
  );
