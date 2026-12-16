-- Ratings written in whole stars into half-step columns since 0054.
--
-- READ ONLY. Runs inside a read-only transaction and rolls back; it
-- cannot change a row. Nothing in this PR changes production data.
--
-- From drizzle/0054 until this fix, four writers saved the raw 1..5
-- answer into columns that hold half-steps 2..10:
--
--   customer_feedback   contract questionnaire, marketplace
--                       questionnaire, CX-call capture
--   peer_reviews        peer review form
--   admin_reviews       the contract questionnaire's "how was it run"
--                       block (source = 'client' only; builder-written
--                       admin reviews were already half-steps)
--
-- So a row written in that window holds whole stars, and every reader
-- that speaks half-steps shows it at half (a stored 5 reads as 2.5
-- stars). A 1-star answer never landed: it broke the CHECK, so those
-- submissions were refused (and the management block was dropped
-- silently). Every listed value is therefore 2..5.
--
-- Columns, per row:
--   stored          what the column holds now, which is the whole
--                   stars the person picked
--   reads_as_stars  what settle, the reviews page and mvp-score read
--                   today (stored / 2)
--   if_doubled      the half-steps it would hold if corrected (x 2)
--   any_above_5     true means some value cannot be a whole-star
--                   answer, so it did not come from these writers:
--                   leave it alone
--   bonus_decision  whether money has already moved on that contract
--
-- The window opens when 0054 was applied on this database, read from
-- the migration runner's own table, falling back to 2026-11-25 (the
-- day it finally applied after the first failed run).
--
-- The window closes when this fix deploys. Until then leave fixed_at
-- at 'infinity'. After it deploys, SET IT to the deploy time: from
-- then on these forms store 1 star as 2 and 2 stars as 4, which look
-- exactly like whole-star rows, so without the bound they would be
-- listed and doubling them would be wrong.

BEGIN TRANSACTION READ ONLY;

WITH cutoff AS (
  SELECT
    COALESCE(
      (SELECT applied_at FROM _platform_migrations
        WHERE filename = '0054_half_star_ratings.sql'),
      TIMESTAMPTZ '2026-11-25 00:00:00+00'
    ) AS at,
    -- Set to this fix's deploy time once it is live. See above.
    TIMESTAMPTZ 'infinity' AS fixed_at
),
rows AS (
  -- customer_feedback: three writers, three axes
  SELECT
    'customer_feedback'::text                                   AS source_table,
    f.id                                                        AS row_id,
    f.created_at,
    CASE
      WHEN f.captured_by_admin_user_id IS NOT NULL THEN 'CX-call capture'
      WHEN f.context_kind = 'contract'             THEN 'contract questionnaire'
      ELSE 'marketplace questionnaire'
    END                                                         AS written_by,
    f.context_kind,
    f.context_id,
    COALESCE(p.title, o.number)                                 AS context_label,
    f.customer_name || ' <' || f.customer_email || '>'          AS rater,
    NULL::text                                                  AS subject_user_id,
    jsonb_build_object(
      'overall_stars',    f.overall_stars,
      'met_expectations', f.met_expectations,
      'communication',    f.communication
    )                                                           AS stored,
    GREATEST(f.overall_stars, f.met_expectations, f.communication) > 5
                                                                AS any_above_5,
    p.bonus_decision,
    f.client_confirmation_status                                AS status_note
  FROM customer_feedback f
  LEFT JOIN projects p ON f.context_kind = 'contract' AND p.id = f.context_id
  LEFT JOIN orders   o ON f.context_kind = 'marketplace_order' AND o.id = f.context_id
  WHERE f.created_at >= (SELECT at FROM cutoff)
    AND f.created_at <  (SELECT fixed_at FROM cutoff)

  UNION ALL

  -- peer_reviews: one writer, six axes (two nullable)
  SELECT
    'peer_reviews',
    r.id,
    r.created_at,
    'peer review',
    r.context_kind,
    r.context_id,
    p.title,
    r.reviewer_id,
    r.reviewee_id,
    jsonb_build_object(
      'stars',           r.stars,
      'collaboration',   r.collaboration,
      'craft',           r.craft,
      'reliability',     r.reliability,
      'professionalism', r.professionalism,
      'communication',   r.communication
    ),
    GREATEST(r.stars, r.collaboration, r.craft, r.reliability,
             COALESCE(r.professionalism, 0), COALESCE(r.communication, 0)) > 5,
    p.bonus_decision,
    CASE WHEN r.voided_at IS NOT NULL THEN 'voided' END
  FROM peer_reviews r
  LEFT JOIN projects p ON p.id = r.context_id
  WHERE r.created_at >= (SELECT at FROM cutoff)
    AND r.created_at <  (SELECT fixed_at FROM cutoff)

  UNION ALL

  -- admin_reviews from a client: the questionnaire's management block
  SELECT
    'admin_reviews',
    a.id,
    a.created_at,
    'client management block',
    'contract',
    a.project_id,
    p.title,
    'client (no account)',
    a.subject_user_id,
    jsonb_build_object(
      'scope_clarity',       a.scope_clarity,
      'responsiveness',      a.responsiveness,
      'shielded_from_churn', a.shielded_from_churn
    ),
    GREATEST(COALESCE(a.scope_clarity, 0), COALESCE(a.responsiveness, 0),
             COALESCE(a.shielded_from_churn, 0)) > 5,
    p.bonus_decision,
    NULL
  FROM admin_reviews a
  LEFT JOIN projects p ON p.id = a.project_id
  WHERE a.source = 'client'
    AND a.created_at >= (SELECT at FROM cutoff)
    AND a.created_at <  (SELECT fixed_at FROM cutoff)
)
SELECT
  r.source_table,
  r.row_id,
  r.created_at,
  r.written_by,
  r.context_kind,
  r.context_id,
  r.context_label,
  r.rater,
  r.subject_user_id,
  r.stored,
  (SELECT jsonb_object_agg(k, round((v::numeric) / 2, 1))
     FROM jsonb_each_text(r.stored) AS e(k, v) WHERE v IS NOT NULL) AS reads_as_stars,
  (SELECT jsonb_object_agg(k, (v::int) * 2)
     FROM jsonb_each_text(r.stored) AS e(k, v) WHERE v IS NOT NULL) AS if_doubled,
  r.any_above_5,
  r.bonus_decision,
  r.status_note,
  (SELECT at FROM cutoff)                                          AS window_opens_0054_applied
FROM rows r
ORDER BY r.created_at, r.source_table, r.row_id;

ROLLBACK;
