-- Read-only. Pending engagement_terms rows that drizzle/0070 leaves as
-- they are because the record cannot say who they were for: no compose
-- entry naming a real user, and no single earlier decider (or the two
-- disagree). Run against production in a READ ONLY transaction:
--
--   BEGIN READ ONLY; \i unvouched-count.sql ROLLBACK;
--
-- "named" rows keep the name they have (0068 gave it, or the code wrote
-- it); nothing on record confirms it. "blank" rows stay locked until an
-- admin attributes them.
WITH evidence AS (
  SELECT
    t."id", t."talent_user_id",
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
  SELECT ev.*,
    CASE
      WHEN ev.composed_for IS NOT NULL
        AND (ev.deciders IS NULL OR ev.deciders = ARRAY[ev.composed_for])
        THEN ev.composed_for
      WHEN ev.composed_for IS NULL AND cardinality(ev.deciders) = 1
        THEN ev.deciders[1]
      ELSE NULL
    END AS addressee
  FROM evidence ev
)
SELECT
  count(*) FILTER (WHERE r.talent_user_id IS NOT NULL) AS named_unvouched,
  count(*) FILTER (WHERE r.talent_user_id IS NULL) AS blank_locked
FROM resolved r
WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = r.addressee);
