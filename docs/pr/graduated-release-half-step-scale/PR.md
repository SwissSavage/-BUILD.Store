## Read ratings as stars in the graduated release, not as half-steps

Since `drizzle/0054` every rating column holds integer half-steps 2..10 (7 is 3.5 stars). The graduated release on `/admin/reserve` (`executeGraduatedBonusRelease`) fed those values straight into `computeTriangulatedComposite`, which works on a 0..5 star scale and releases `composite / 5` of the margin. So the composite came out doubled:

- **2.5 stars in every slot** (stored 5) made a composite of 5.000 and released **100%** of the margin. In the local run below, that was all $800 of an $800 margin, where 2.5 stars gives 50%, $400.
- **A 5-star PM rating** (stored 10) cannot be stored in the composite snapshot, and the release threw `numeric field overflow`. Nothing was released and the contract stayed pending.
- The page's rating chips showed the stored half-steps against a "/ 5" scale: the PM chip read **"10.0 / 5"**, client "9.0 / 5", peer "8.0 / 5".

Based on `main`. It was built on #364, and replayed onto `main` after #364 merged as `f1522a9`, with no conflicts.

### What changed

- `src/lib/triangulation.ts`: the two source aggregators now return stars. `aggregatePeerCompositeForContributor` converts the peer average with `toStars`, and `extractClientRatingForProject` converts the client's `overall_stars`. A comment on `CompositeRatingsInput` says every rating passed in is in stars and why.
- `src/lib/reserve-actions.ts`: `executeGraduatedBonusRelease` converts `project.pmEngagementRating` with `toStars` before the composite. The doc comment notes all three ratings are stored as half-steps.
- `src/app/(app)/admin/reserve/page.tsx`: the PM chip uses the same `toStars` conversion as the release. The client and peer chips already read through the two aggregators above, so they change with them.
- The composite math itself is unchanged: weights, the `composite / 5` release fraction, the 4.5 peer-coverage threshold and the recovery-pool residual are as they were.

### Screenshots

Local `next dev` against a database migrated with `scripts/migrate.mjs` (75 migrations; this branch adds none), signed in as a local admin. Before is `origin/main` `83c1818`; after is this branch. Both columns were served against the same seeded data: the database was dumped once after seeding and restored from that dump before each run.

How the data was made: two hourly contracts for one Builder, composed and accepted with the real `composeEngagement` and `decideEngagementTerms` actions. On each, a 40-hour client invoice was paid through the real `markExternalInvoicePaid`, which credited $800 of margin ($20/hr x 40) to the reserve. The PM rating was set through the real `setPmEngagementRating`. Inserted directly with SQL, the way `tests/integration/settlement-money-path.test.ts` does: the invoice row before payment, the issued timesheet and its time entry, one `customer_feedback` row and one `peer_reviews` row per contract, and the user and session rows for sign-in.

- **Launch site**: PM, client and peer all 2.5 stars (stored 5).
- **Brand refresh**: PM 5 stars (stored 10), client 4.5 (stored 9), peer 4 (stored 8).

The "pending" rows are the card before anyone acts. The "release" rows are what the page showed after clicking **Execute graduated release** on that card, with the ledger and composites sections expanded.

| Screen | Before | After |
|---|---|---|
| Launch site, pending | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/launch-site-pending-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/launch-site-pending-after.png) |
| Launch site, after release | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/launch-site-release-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/launch-site-release-after.png) |
| Brand refresh, pending | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/brand-refresh-pending-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/brand-refresh-pending-after.png) |
| Brand refresh, after release | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/brand-refresh-release-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-half-step-scale/docs/pr/graduated-release-half-step-scale/brand-refresh-release-after.png) |

What changes between the columns:

| | Before | After |
|---|---|---|
| Launch site chips (PM / client / peer) | 5.0 / 5.0 / 5.0 | 2.5 / 2.5 / 2.5 |
| Launch site release | composite 5.000, 100%, **$800** released | composite 2.500, 50%, **$400** released, $400 routed to the Engagement Recovery Pool |
| Brand refresh chips (PM / client / peer) | **10.0** / 9.0 / 8.0 | 5.0 / 4.5 / 4.0 |
| Brand refresh release | `numeric field overflow` in `insertComposite`, nothing written, still pending | composite 4.500, 90%, $720 released; the other $80 paid as peer coverage, because 4.5 meets the coverage threshold |

The Brand refresh "before" release screenshot is the Next dev error overlay. The page itself showed the app's "Something broke" error screen; the overlay was opened so the error message is visible. After each run the database was read back: before, Brand refresh had no composite and only its $800 credit; after, both contracts were released with the ledger rows shown above.

The screenshots crop to each contract's card. The capture script made the site header non-sticky so it would not overlap the cards.

### Proof

- **Before** ([before.txt](before.txt)): the two new tests in `tests/integration/settlement-money-path.test.ts`, run against the base code. 0 of 2 pass. The 5-star test fails with `numeric field overflow`; the 2.5-star test fails with "got fraction 1 (composite 5.000)".
- **After** ([after.txt](after.txt)): the same two tests on this branch, 2 of 2 pass.
- **Mutations** ([mutations.txt](mutations.txt)): 3 mutations, each caught. Dropping the PM conversion fails both tests; dropping the peer conversion or the client conversion each fails the 2.5-star test.
- **Suites** ([suites.txt](suites.txt)): before the rebase, on a fresh database with 72 migrations: integration 116/116, unit 44/44, typecheck clean. After the rebase onto `main`, on a fresh database with 75 migrations: integration 144/144, unit 55/55, typecheck clean (appended to the same file).

### Not verified

- **Production data.** Nobody here can reach the production database. It is not known whether any graduated release ran on production after 0054. If one did, its composite was doubled. A 2.5-star average or higher released the whole margin, and a 5-star PM rating would have thrown before writing anything. `triangulated_composites` rows written in that window hold the doubled ratings and composite, and this PR does not change them.
- **Which column overflows.** Postgres reported a field of precision 3, scale 2: `admin_rating numeric(3,2)` holding 10. The code and test comments said `weighted_composite numeric(4,3)` until the last commit on this branch, which corrects them. Brand refresh's doubled composite was 9.0, which fits numeric(4,3). A composite of 10, as in the PM-only test, would overflow that column too.
- **The release curve and weights are unchanged and not reviewed here.** The graduated release uses `TRIANGULATION_WEIGHTS` (PM 0.4, peer 0.4, client 0.2) and pays `composite / 5`. `docs/decisions-money-and-reviews.md` describes the margin rule in `bonus-reconciliation.ts` differently: client 0.4, peer 0.4, PM 0.2, fully earned at 4.0 stars and fully unearned at 2.0. That doc refers to the graduated release only for its 4.5 peer-coverage cascade; it does not describe its curve or weights. This PR fixes the scale only.
- **Ratings written in whole stars after 0054.** Until the rating-writer fix lands, the peer, questionnaire and capture forms wrote 1..5 into the half-step columns. Those rows read at half here, as everywhere else. `fix/rating-writers-half-step` covers that, and its PR asks for this one to merge with it or after it.
- The full suites were not rerun for this evidence commit. Only `tests/integration/settlement-money-path.test.ts` was rerun on this branch against the local database: 32/32.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
