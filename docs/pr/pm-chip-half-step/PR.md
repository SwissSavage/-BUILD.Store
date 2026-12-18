## Reserve page ratings read as stars out of 5, and a half-step is never shown as one

SwissSavage on #371: "the PM chip reading '8.0 / 5' is a half-step leaking through as stars. #374 missed that surface." Ratings are stored as integer half-steps 2..10 since `drizzle/0054` (8 is 4.0 stars) and must display as stars out of 5.

What the real app on `main` shows, against one seeded database:

- **The PM chip already reads "4.0 / 5" on `main`.** #372 converted it with `toStars` and merged on 2026-12-15 17:29 UTC. #371's screenshots were captured from its own branch (head `6dd01cd`), whose base predates #372, so they still showed "8.0 / 5". The chip did format with its own `toFixed(1)` rather than `formatStarValue`, the shared formatter behind `formatStars` (#373, #374).
- **The leak still on `main` is the Composites list on the same page.** Before #372 the graduated release saved the unconverted PM rating into `triangulated_composites`, so a 4-star rating was kept as `admin 8.00` and `composite 8.000` (release 100.0%). The page prints those rows exactly as stored, with stars implied. This is the "composite 8/5" #371 listed under Not verified.

Based on `main` (`f38f7f2`). No migration, no row changed.

### What changes

- **`formatStarsOutOfFive` in `src/lib/ratings.ts`.** Takes a value already in stars, returns "4 / 5" or "3.5 / 5" through `formatStarValue`, and returns null for anything outside 0..5, NaN or Infinity. A value above 5 can only be an unconverted half-step, so it is refused rather than printed over 5.
- **`src/components/RatingOutOfFive.tsx`**, moved out of the page so it can be rendered in a unit test:
  - `RatingChip`: the Admin (PM), Client and Peer chips. Same markup as before; the value now goes through `formatStarsOutOfFive`.
  - `SnapshotStars`: each value on a composite row (admin, peer, client, composite).
  - A refused value renders a `StatusPill` "Off scale" and the stored value ("stored 8, not 0 to 5 stars"). It is **not halved**. Below 5 a half-step and a star value look the same, so converting only what is above 5 would be a guess, and the release percentage the snapshot drove is already recorded beside it.
- **`/admin/reserve`** uses both. When any snapshot on a contract is off scale, a line under the list says it is a half-step saved by an earlier version of the release, shown as stored, and that the release percentage is what that release recorded.
- The composite row's separator after the name is now a colon, not an em-dash.

### Audit: every place a stored rating is rendered next to "/ 5" or as stars

Grepped `src/app`, `src/components` and `src/lib` for the half-step columns (`peer_reviews` six axes, `customer_feedback` three, `admin_reviews` four, `projects.pm_engagement_rating`), for "/ 5", "/5", "of 5" and "★", and for template strings carrying a rating.

| Surface | On `main` | Here |
|---|---|---|
| `/admin/reserve` Admin (PM) chip | `toStars` (#372), "4.0 / 5" | shared formatter, "4 / 5" |
| `/admin/reserve` Client and Peer chips | `extractClientRatingForProject` and `aggregatePeerCompositeForContributor` return stars (#372) | shared formatter |
| `/admin/reserve` Composites list | **prints stored values; pre-#372 rows show half-steps** | **fixed: stars out of 5, or flagged off scale** |
| `/admin/reserve` ledger text "Composite 8/5" | stored text written by the pre-#372 release | not changed (see Not verified) |
| `/admin/contracts/[id]/settle` signals, blend, PM select | `buildRatingSignals` / `toStars`, `formatStars` | unchanged |
| `/admin/contracts/[id]/reviews` slots and blend | `formatStarValue` of rating-signals | unchanged |
| `/admin/peer-reviews`, `/admin/testimonials`, `/u/[handle]`, `/feedback/confirm/[token]` | `formatStars` / `toStars` (#374) | unchanged |
| `PeerReviewSection` revision pickers | halves the stored value to preselect | unchanged |
| Notifications and audit text (questionnaires, peer review, CX capture) | `formatStars` | unchanged |
| `/admin/clients` "overall ≤ 3 / 5", `/governance` "≥ 4/5" | copy, no stored value | not a rating display |

No other surface prints a stored rating unconverted.

### Screenshots

Local `next dev` against one seeded database (`fm_f13_scene`, [scene.txt](scene.txt)), signed in as the seeded admin, the Ledger and Composites blocks opened. Before is `main` (`f38f7f2`): its `page.tsx` and `ratings.ts` checked out into the worktree. After is this branch (`c94cf18`): the same server, after restoring the branch's files. Page text for both runs: [before-page.txt](before-page.txt), [after-page.txt](after-page.txt).

| Contract | Before (`main`) | After |
|---|---|---|
| Launch site: bonus pending, PM rated 8 (4.0 stars), client captured at 4 stars (stored 8) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/pm-chip-half-step/docs/pr/pm-chip-half-step/pending-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/pm-chip-half-step/docs/pr/pm-chip-half-step/pending-after.png) |
| Brand refresh: released by the pre-#372 code (`6dd01cd`), snapshot `admin 8.00`, `composite 8.000` | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/pm-chip-half-step/docs/pr/pm-chip-half-step/released-before-372-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/pm-chip-half-step/docs/pr/pm-chip-half-step/released-before-372-after.png) |
| Docs site: released by `main`'s code, snapshot `admin 4.00`, `composite 4.000` | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/pm-chip-half-step/docs/pr/pm-chip-half-step/released-after-372-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/pm-chip-half-step/docs/pr/pm-chip-half-step/released-after-372-after.png) |

The "8.0 / 5" SwissSavage saw is #371's own screenshot, on `main` at [docs/pr/graduated-release-claim-first/reserve-start-before.png](../graduated-release-claim-first/reserve-start-before.png), taken on code from before #372.

How the data was made:

- Two users (admin, Builder) inserted directly.
- Three hourly contracts composed and accepted through the real `composeEngagement` and `decideEngagementTerms`, each paid through the real `markExternalInvoicePaid` on a 40-hour client invoice ($800.00 into the reserve), each rated 8 through the real `setPmEngagementRating`. Next's request APIs, the auth stub, email and the CRM were mocked, as in the integration tests.
- Inserted directly as preconditions: the client invoices, one issued 40-hour timesheet and its time entry per contract, and the calendar meeting and minute the CX capture requires.
- Launch site: client rating through the real `captureClientFeedbackDuringCall` at 4 stars.
- Docs site: released with the real `executeGraduatedBonusRelease` on `main`'s code.
- Brand refresh: released with the real `executeGraduatedBonusRelease` from the `6dd01cd` tree (#371's branch, before #372), which saved the half-step 8 into the snapshot and released 100%.

### Proof

- **Before** ([before.txt](before.txt)): `main`'s source with this branch's three test files copied in.
  - `tests/integration/reserve-rating-chips.test.ts`: 1/4 pass (the seed). The legacy composite test fails on the real leak: `main` prints `admin 8.00` and `composite 8.000`. The current-snapshot test fails because `main` prints `admin 4.00` with no scale. The chip test fails **only on format**: `main` prints "Admin (PM) 4.0 / 5", already converted by #372, where the shared formatter gives "4 / 5".
  - `src/lib/ratings.test.ts`: 3/5; the two new tests fail because `formatStarsOutOfFive` does not exist.
  - `src/components/RatingOutOfFive.test.ts`: 0/4, `ERR_MODULE_NOT_FOUND`.
- **After** ([after.txt](after.txt)): 4/4, 5/5, 4/4 on this branch, same database.
- **Mutations** ([mutations.txt](mutations.txt)): 13 of 13 caught; the worktree was restored after each (`git diff -- src tests` empty). They break:
  - the formatter's upper bound, its lower bound, its NaN/Infinity check, and its use of `formatStarValue`;
  - the chip's formatting and its off-scale fallback;
  - the snapshot value's formatting, its off-scale fallback, and `snapshotOffScale`;
  - the page's use of `SnapshotStars` for the admin rating and for the composite, and the explanation line;
  - #372's `toStars` on the PM chip (undone, the chip shows "Off scale" and the test fails).
- **Suites** ([suites.txt](suites.txt)): fresh database `fm_f13_suites`, created empty and migrated (75 migrations). Integration 167/167, unit 64/64, `npm run typecheck` exit 0 with every guard passing.

### Not verified

- **Production data.** Nobody here can reach the production database. Whether any `triangulated_composites` row was written by the release before #372 deployed is unknown. A read-only check would be rows with any of `admin_rating`, `peer_rating`, `client_rating` or `weighted_composite` above 5.
- **Pre-#372 snapshots at or below 5 are not caught.** A PM rating of 4 half-steps (2.0 stars) saved before #372 reads as "4 / 5" here, the same as a real 4. Only values above 5 can be told apart from the value alone. The page does not guess.
- **The stored ledger rationale** ("Composite 8/5 → released 100.0% ...") on releases before #372 is left as written. It is a record of what that release did.
- **No row is changed.** Whether to correct or annotate pre-#372 snapshots is a decision, not made here. In the same review SwissSavage wrote that the graduated release should not exist; this PR changes only how the page displays ratings.
- **Seen in both columns and not changed here:** the browser console on `/admin/reserve` logs "In HTML, <form> cannot be a descendant of <form>" and "<form> cannot contain a nested <form>". The chase list's nudge forms sit inside the release form.
- **A missing rating now reads "not rated"** on the chips and composite rows, instead of the page's dash glyph (an em-dash, which shipped copy may not use). This changed after the screenshots were taken, so the after shots still show the glyph where a slot is empty; the unit and integration tests assert the new text.
- **`next build`** cannot run in the sandbox; CI proves the build.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
