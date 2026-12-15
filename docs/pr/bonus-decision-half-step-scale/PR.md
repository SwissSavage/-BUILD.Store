## The bonus decision reads ratings as stars, not as half-steps

Since `drizzle/0054` every rating column holds integer half-steps 2..10 (7 is 3.5 stars). The Bonus Margin ramp in `bonus-reconciliation` works in stars: nothing earned at 2.0, all of it at 4.0, linear between (`docs/decisions-money-and-reviews.md`, "How the margin is earned"). `executeBonusDecision` and the preview on `/admin/contracts/[id]/settle` passed the stored half-steps straight into that ramp. A 2-star rating is stored as 4, so it sat on the "full" breakpoint, and every rating of 2 stars or more earned the whole margin.

On an $800 margin, a PM rating of 2, 2.5 or 3 stars paid **$800**. The rule pays **$0, $200 and $400**. The settle page explained it as "Blended rating 6 of 5, at or above 4."

Based on `main` (`83c1818`). It was built on #364, and replayed onto `main` after #364 merged as `f1522a9`, with no conflicts.

### What changed

- **`buildRatingSignals` returns stars** (`src/lib/readers/rating-signals.ts`). Every reading it collects is converted with `toStars` where it is read: client feedback, a review in the peer slot, a review in the PM slot, and the settle-screen PM rating. This is the builder `executeBonusDecision` and the reviews page both call.
- **The settle page preview converts too** (`settle/page.tsx`, `BonusReleasePanel`). It builds its own signals from the feedback rows, the peer reviews and the PM rating, so it gets the same `toStars` on each.
- **The record stays in half-steps** (`src/lib/bonus-release-actions.ts`). The blend is now in stars, so `executeBonusDecision` writes `bonus_blend_half_steps` as the blend times 2, not rounded (3.25 stars is recorded as 6.50). It writes `bonus_blend_inputs` back through `toHalfSteps`. The audit entry gets the same half-step blend. Without this, a blend below 2.0 stars written in stars would break the 2..10 CHECK on that column.
- **`formatStarValue`** (`src/lib/ratings.ts`) formats a value that is already in stars. `formatStars` keeps taking half-steps and now calls it. The settle page slot means and the "blended ... of 5" label, and the reviews page blend and slot means, use `formatStarValue`, because the values they show are now stars.
- No migration. No rows are changed.

### Screenshots

Local `next dev` against a fresh database migrated with `scripts/migrate.mjs` (75 migrations; this branch adds none), signed in as an admin. Before is `origin/main` `83c1818`; after is this branch. Both columns are the same database and the same rows.

| Screen | Before | After |
|---|---|---|
| Settle, PM rating 2 stars (stored 4) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/settle-2-stars-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/settle-2-stars-after.png) |
| Settle, PM rating 2.5 stars (stored 5) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/settle-2.5-stars-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/settle-2.5-stars-after.png) |
| Settle, PM rating 3 stars (stored 6) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/settle-3-stars-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/settle-3-stars-after.png) |
| Reviews, "Collected so far" card, 2.5 stars | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/reviews-2.5-stars-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/bonus-decision-half-step-scale/docs/pr/bonus-decision-half-step-scale/reviews-2.5-stars-after.png) |

On the settle page, before shows "$800 of the $800 margin is earned" at all three ratings, with "Blended rating 4 of 5", "5 of 5" and "6 of 5, at or above 4". After shows $0, $200 and $400 of the $800, with "Blended rating 2 of 5. 0%", "2.50 of 5. 25%" and "3 of 5. 50% ... on the 2-to-4 scale". The panel turns from green (fully earned) to magenta. The slot readings (2★, 2.5★, 3★) and the "blended N of 5" label were already right on `main` and are unchanged.

The reviews page looks the same in both columns, and should. On `main` it got half-steps from `buildRatingSignals` and halved them for display with `formatStars`. Now it gets stars and shows them with `formatStarValue`. The screenshot shows that moving the conversion into the builder did not change what this page shows.

The settle page preview has no automated test: rendering it needs an admin session. These screenshots are the evidence for it.

How the data was made: three hourly engagements ($30 base + $20 margin an hour), composed with the real `composeEngagement` and accepted with `decideEngagementTerms`. Each has one client invoice for 40 hours at $59 ($2,360), paid with the real `markExternalInvoicePaid`. The PM rating was set with the real `setPmEngagementRating` (4, 5 and 6). Some rows were inserted directly, the way `tests/integration/settlement-money-path.test.ts` inserts them: the users, their session rows, the unpaid invoice row, and the 40 hours of time entries plus an issued timesheet. 40 hours at $20 is the $800 margin. No bonus decision was executed, so both columns read the same rows.

The uncommitted figure is what $2,360 collected leaves after what is paid and its 15/85 commission. That is why before shows $7.06 uncommitted with the full margin earned ($2,360 - $2,000 - $352.94). This PR does not change that arithmetic.

### Proof

- **Before** ([before.txt](before.txt)): the 10 new tests in `tests/integration/settlement-money-path.test.ts`, run against the unfixed code. 3 pass and 7 fail. The three that pass are 1, 4 and 5 stars, where the wrong scale gives the same answer. Among the failures, 2, 2.5 and 3 stars each paid `'800.00'` where `'0.00'`, `'200.00'` and `'400.00'` were expected.
- **After** ([after.txt](after.txt)): 10/10 pass.
- **Mutations** ([mutations.txt](mutations.txt)): 6 deliberate breaks, every one caught by at least one failing test. Four undo the conversion for one input each: client, peer slot, a review in the PM slot, and the settle-screen PM rating. Two leave the recorded blend or the recorded inputs in stars.
- **Suites** ([suites.txt](suites.txt)): before the rebase, on a fresh database with 72 migrations: integration 124/124, unit 44/44, `npm run typecheck` clean. After the rebase onto `main`, on a fresh database with 75 migrations: integration 152/152, unit 55/55, typecheck clean (appended to the same file).
- **After the rebase onto `main`** (`83c1818`, branch head `cfec1b0`): integration 152/152, unit 55/55, typecheck clean.

### Not verified

- **Production.** Nobody here can reach the production database. Any contract whose bonus decision ran after `drizzle/0054` on a blend above 1 star and below 4 stars may have been paid more margin than the rule allows (a 1.5-star blend, stored 3, earned half the margin where the rule pays none). Blends of exactly 1 star, and of 4 stars or above, came out the same either way. How many contracts that is, and how much, is unknown. This PR changes no recorded decision and moves no money.
- **`executeBonusDecision` from the page.** The screenshots show the settle page preview only. The decision itself was not run through the browser. It is covered by the integration tests above, which call the real action against Postgres.
- **The settle page with client or peer readings.** The screenshots use the PM slot only. Client and peer conversion through `buildRatingSignals` is covered by the tests and the mutations. The settle page's own client and peer conversion was read in the code but not shown on screen.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
