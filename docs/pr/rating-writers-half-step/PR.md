## Finish the half-step migration: whole-star forms save half-steps, and every display reads them as stars

Since `drizzle/0054` every rating column holds integer half-steps 2..10 (7 is 3.5 stars). 0054 moved the readers that feed money (settle, the reviews page, mvp-score, rating-signals) and the PM and admin-review writers. It left four writers and six displays on the old 1..5 scale.

Based on `main`. It was built on #364, and replayed onto `main` after #364 merged as `f1522a9`, with no conflicts.

### Writers: what was wrong

| Form | Stored a 5-star answer as | A 1-star answer |
|---|---|---|
| Peer review | 5, read everywhere as 2.5 stars | broke the `peer_reviews_half_steps` CHECK and threw |
| Contract questionnaire | 5 | broke the CHECK and threw |
| Its "how was it run" block (`admin_reviews`, source `client`) | 5 | broke the CHECK; the block is best-effort, so the throw was caught and **the block was silently lost** |
| Marketplace questionnaire | 5 | broke the CHECK and threw |
| CX-call capture | 5 on all three columns | broke the CHECK and threw |

### Writers: the fix

The forms still ask in whole stars, so the questions, pickers and weights are unchanged. Each server action converts through one new helper, `parseWholeStars` in `src/lib/ratings.ts`:

- **1 star is stored as 2**, the scale's floor (`HALF_STEP_MIN`), and 5 stars as 10. That is the scale the PM rating and admin reviews already post, and `toStars` reads it back as exactly what was picked.
- A fraction, or anything outside 1..5, is **refused, not rounded**. The old `clampStar` rounded 2.5 to 3. `parseHalfStep` already refuses rather than clamps, and a 10 sent to a whole-star form must never be stored as 20.
- The conversion happens on the server, not by switching the pickers to half-steps. A page cached before the deploy still posts a value that means what it says.
- Notification and audit text still says stars ("left a 5-star review"). The capture audit entry names its field `overallHalfSteps`, so the audit trail does not repeat the rows' ambiguity.

### Displays

Admin testimonials, the public profile (peer rating, sub-ratings, testimonials), the capture confirmation page, admin peer reviews and the peer review section's "Submitted" stub printed the stored value. A pre-0054 five-star row, doubled by the migration, showed as "10★". They now use `formatStars` / `toStars`.

Client patterns compared the stored value with its 3-star low-rating threshold, so a three-star rating (6) stopped counting as low. It compares in stars now.

Client patterns reads **fixtures**, not `customer_feedback`. `db/seed.ts` also writes those fixtures into the half-step columns as they are, so they move to half-steps too: 8 and 10, the 4- and 5-star rows they always were. Moving client patterns onto live data is a separate change, not made here.

### Screenshots

Local `next dev` against a migrated, seeded database, signed in as the seeded admin. Same data in both columns. Before is `cd02cf9`, #364's final head, which has the same tree as its squash merge `f1522a9`; after is this branch.

| Page | Before | After |
|---|---|---|
| Admin testimonials: 9 / 8 / 7 half-steps | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/testimonials-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/testimonials-after.png) |
| Public profile, Reputation: three reviews of Michael | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/profile-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/profile-after.png) |
| Capture confirmation: captured at 3.5 stars (7) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/confirm-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/confirm-after.png) |
| Admin peer reviews | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/admin-peer-reviews-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/admin-peer-reviews-after.png) |
| Peer review section, "Submitted" stub | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/peer-review-section-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/rating-writers-half-step/docs/pr/rating-writers-half-step/peer-review-section-after.png) |

### Rows written since 0054: not changed, listed for a decision

Contract, marketplace, capture, peer and client-management rows written from 0054 (about 2026-11-25) until this deploys hold whole stars in half-step columns. Every reader shows them at half, and the bonus blend reads them at half. **This PR changes no rows.** The query below is read-only (it runs in a `READ ONLY` transaction and rolls back) and lists each such row. For every row it shows what is stored, what readers show today, what the row would hold if doubled, and whether money has already moved on that contract (`bonus_decision`). After this deploys, set `fixed_at` to the deploy time: from then on, a 1- or 2-star answer is stored as 2 or 4, which looks exactly like a whole-star row.

It was checked against a scratch database holding a pre-0054 row, post-0054 rows from all four writers, a builder admin review and a post-fix row. It listed only the post-0054 whole-star rows, and with `fixed_at` set it dropped the post-fix row. It has **not** been run against production.

```sql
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
```

Also at `docs/pr/rating-writers-half-step/ambiguous-rows.sql`.

### Merge order

- `fix/graduated-release-half-step-scale` (1658f64) makes the graduated release read client and peer ratings as half-steps. It must merge **with this or after it**. Merged alone, every rating written by these forms counts at half in the release.
- `executeBonusDecision` on the settle page is left alone here; `fix/bonus-decision-half-step-scale` covers it.

### Tests

`tests/integration/rating-half-steps.test.ts` runs the real server actions and renders the real pages against Postgres. It covers each writer with a 1-star and a 5-star submission (plus in-between values and refusals) and each display with half-step rows. `src/lib/ratings.test.ts` covers the conversion.

**Before** (base source, this branch's tests): every test fails, for the reason the test names.

```
tests/integration/rating-half-steps.test.ts on the BASE code (src from cd02cf9, this branch's test file), TEST_DATABASE_URL = a test database migrated this session

✖ peer review: 5 stars is stored as 10, 1 star as 2, and the notification still says stars
    error: new row for relation "peer_reviews" violates check constraint "peer_reviews_half_steps"
✖ peer review: anything outside 1..5 stars is still refused
    AssertionError [ERR_ASSERTION]: Missing expected rejection.
    actual: undefined,
    expected: /1–5|whole/,
✖ contract questionnaire: 5 stars is stored as 10, and the how-was-it-run block too
    AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
    actual: [ { overall_stars: 5, met_expectations: 5, communication: 5 } ],
    expected: [ { overall_stars: 10, met_expectations: 10, communication: 10 } ],
✖ contract questionnaire: 1 star is stored as 2 instead of breaking the CHECK
    error: new row for relation "customer_feedback" violates check constraint "customer_feedback_half_steps"
✖ marketplace questionnaire: 5 stars is stored as 10 and 1 star as 2
    AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
    actual: [ { overall_stars: 5, met_expectations: 5, communication: 5 } ],
    expected: [ { overall_stars: 10, met_expectations: 10, communication: 10 } ],
✖ CX-call capture: 5 stars is stored as 10 and 1 star as 2, on all three columns
    AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
    actual: [ { overall_stars: 5, met_expectations: 5, communication: 5 } ],
    expected: [ { overall_stars: 10, met_expectations: 10, communication: 10 } ],
✖ admin testimonials: shows stars, not half-steps
    AssertionError [ERR_ASSERTION]: The input did not match the regular expression /Testimonial Pending 2fc17988 · 5★/. (page HTML elided)
    actual: '<div class="mx-auto max-w-app px-6 py-12"><div class="flex flex-col gap-3 md:flex-row md:items-end md:justify-between"><div><div class="text-xs uppercase tracking-wider text-brand
    expected: /Testimonial Pending 2fc17988 · 5★/,
✖ public profile: peer rating and testimonials show stars, not half-steps
    AssertionError [ERR_ASSERTION]: The input did not match the regular expression />4\.8★</. (page HTML elided)
    expected: />4\.8★</,
✖ capture confirmation page: shows the captured stars, not half-steps
    AssertionError [ERR_ASSERTION]: The input did not match the regular expression /3\.5 \/ 5/. (page HTML elided)
    expected: /3\.5 \/ 5/,
✖ admin peer reviews: shows stars, not half-steps
    AssertionError [ERR_ASSERTION]: The input did not match the regular expression />5<span[^>]*>\/5</. (page HTML elided)
    actual: 'eed OVR, which sets standing band, card tier and promotion eligibility, so a review left in error moves someone&#x27;s standing until it is voided. Voiding removes it from every a
    expected: />5<span[^>]*>\/5</,
✖ peer review section: the submitted stub shows stars, not half-steps
    AssertionError [ERR_ASSERTION]: The input did not match the regular expression /Submitted · 4\.5★/. (page HTML elided)
    actual: '<div class="rounded-2xl border bg-[var(--surface-elevated)] p-6 border-[#5070F0]/40"><div class="text-xs uppercase tracking-wider text-brand-magentaText">Peer review</div><h3 clas
    expected: /Submitted · 4\.5★/,
✖ client patterns: a 3-star rating counts as low, a 3.5-star one does not
    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
    actual: 0,
    expected: 4,
ℹ tests 12
ℹ pass 0
ℹ fail 12

src/lib/ratings.test.ts on the BASE code (parseWholeStars does not exist yet)

✖ 1..5 stars become half-steps 2..10, the scale the PM and admin writers use
    TypeError [Error]: undefined is not a function
✖ a skip is null, not a low score
    TypeError [Error]: (0 , import_ratings.parseWholeStars) is not a function
✖ anything that is not a whole star from 1 to 5 is refused, never rounded or clamped
    TypeError [Error]: (0 , import_ratings.parseWholeStars) is not a function
ℹ tests 3
ℹ pass 0
ℹ fail 3
```

**After:**

```
tests/integration/rating-half-steps.test.ts on this branch

✔ peer review: 5 stars is stored as 10, 1 star as 2, and the notification still says stars
✔ peer review: anything outside 1..5 stars is still refused
✔ contract questionnaire: 5 stars is stored as 10, and the how-was-it-run block too
✔ contract questionnaire: 1 star is stored as 2 instead of breaking the CHECK
✔ marketplace questionnaire: 5 stars is stored as 10 and 1 star as 2
✔ CX-call capture: 5 stars is stored as 10 and 1 star as 2, on all three columns
✔ admin testimonials: shows stars, not half-steps
✔ public profile: peer rating and testimonials show stars, not half-steps
✔ capture confirmation page: shows the captured stars, not half-steps
✔ admin peer reviews: shows stars, not half-steps
✔ peer review section: the submitted stub shows stars, not half-steps
✔ client patterns: a 3-star rating counts as low, a 3.5-star one does not
ℹ tests 12
ℹ pass 12
ℹ fail 0
```

**Mutation check:** undo each fix on its own and a test fails. 26 of 26 mutations caught; worktree restored (git diff -- src is empty).

```
CAUGHT  peer review saves raw whole stars again
CAUGHT  peer notification prints half-steps
CAUGHT  both questionnaires save raw whole stars again
CAUGHT  management block saves raw whole stars again
CAUGHT  contract notification prints half-steps
CAUGHT  marketplace notification prints half-steps
CAUGHT  CX capture saves raw whole stars again
CAUGHT  parseWholeStars accepts fractions (old clampStar rounded them)
CAUGHT  testimonials/page.tsx:209 drops formatStars
CAUGHT  testimonials/page.tsx:222 drops formatStars
CAUGHT  testimonials/page.tsx:223 drops formatStars
CAUGHT  testimonials/page.tsx:224 drops formatStars
CAUGHT  testimonials/page.tsx:398 drops formatStars
CAUGHT  [handle]/page.tsx:856 drops toStars
CAUGHT  [handle]/page.tsx:903 drops formatStars
CAUGHT  [handle]/page.tsx:930 drops toStars
CAUGHT  [token]/page.tsx:93 drops formatStars
CAUGHT  peer-reviews/page.tsx:190 drops formatStars
CAUGHT  peer-reviews/page.tsx:202 drops formatStars
CAUGHT  peer-reviews/page.tsx:203 drops formatStars
CAUGHT  peer-reviews/page.tsx:204 drops formatStars
CAUGHT  peer-reviews/page.tsx:206 drops formatStars
CAUGHT  peer-reviews/page.tsx:209 drops formatStars
CAUGHT  components/PeerReviewSection.tsx:141 drops formatStars
CAUGHT  client patterns compares half-steps to the 3-star threshold
CAUGHT  fixtures back on 1..5
```

Full per-mutation output: `docs/pr/rating-writers-half-step/mutations.txt`.

**Full suites and typecheck:**

```
Full suites on this branch, TEST_DATABASE_URL = fm_f7_fresh: a database created empty and migrated with scripts/migrate.mjs for this run (Postgres 17, a private cluster on port 54377 so it cannot collide with the f6 session's 54376).

migrate (fresh database fm_f7_fresh)
[migrate] done — applied=72, recorded-as-prior=0, skipped=0, total=72

npm run test:integration
ℹ tests 126
ℹ pass 126
ℹ fail 0
exit 0

npm test
ℹ tests 47
ℹ pass 47
ℹ fail 0
exit 0

npm run typecheck
✓ use-server exports clean (597 files scanned)
✓ client components stay off the database (67 checked)
✓ fixture usage holding at 15 files
✓ member footprint covers every cascade off users.id (20 tables)
✓ every inline server action authenticates (41 checked, 5 public by design)
✓ src/lib server actions gated (264 checked, 6 public by design)
✓ every admin page is reachable from the nav (52 destinations, 15 detail routes)
✓ schema matches migrations (83 tables, 1086 columns)
exit 0
```

🤖 Generated with [Claude Code](https://claude.com/claude-code)
