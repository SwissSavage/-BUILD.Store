## Graduated release refuses a contract the settle page already decided, and claims before it debits

`executeGraduatedBonusRelease` (`src/lib/reserve-actions.ts`, the "Execute graduated release" button on `/admin/reserve`) refused only a contract whose bonus decision was `released` or `reclaimed`. The settle page's `executeBonusDecision` records `reconciled`, so a contract the settle page had already decided got through. The release then wrote its reserve debits through `appendReserveEntry`, and only after that did its guarded claim find the decision taken and throw. The debits stayed.

In the local run below: a 40-hour hourly contract with a $20/hr margin holds $800.00 in its reserve. The settle page reconciles it and writes $800.00 of `bonus_release` revenue splits (Ozy $680.00, admin $96.00, treasury $12.00, liquidity pool $12.00). The graduated release is then pressed. On `main` it writes a second payout, a -$800.00 `bonus_release` debit to Ozy, and leaves the reserve at $0.00. Only then does it throw. The margin is paid twice.

Based on `main`. It was built on #364, and replayed onto `main` after #364 merged as `f1522a9`, with no conflicts.

### What changed

Only `src/lib/reserve-actions.ts` and its tests. No migration, no page change.

- **Any recorded decision refuses, up front.** The early check is now the same test `executeBonusDecision` uses: anything other than null or `pending` throws `Bonus decision already recorded (<decision>).` before ratings are read, composites are snapshotted or anything is written.
- **The claim comes before the first reserve entry.** The guarded `UPDATE` that sets `bonus_decision = 'released'` only where it is still null or `pending` used to run after the whole cascade. It now runs after every refusal and before the first `bonus_release`, `peer_coverage` or `recovery_pool` debit (and before the recovery-pool credit). A request that loses the claim throws having written no reserve entry. This is the rule `executeBonusDecision`'s header already states: claim before paying.
- **What that trades.** If the cascade fails after the claim, the contract is recorded as `released` with nothing paid. The new header comment says why that is preferred: it is visible and recoverable, and paying twice is neither.
- **Composite snapshots stay before the claim, on purpose.** They move no money, and a snapshot insert that fails should leave the contract pending, not marked released with nothing paid. A request that loses a race can leave a duplicate snapshot of the same ratings; it cannot leave a debit.

### Screenshots

Local `next dev` against a migrated local database, signed in as an admin, at 1100 px wide. Before is `origin/main` (`83c1818`); after is this branch. Both runs started from a fresh copy of the same seeded database.

| Screen | Before | After |
|---|---|---|
| `/admin/reserve` as the admin opens it: bonus pending, $800.00 held | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-claim-first/docs/pr/graduated-release-claim-first/reserve-start-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-claim-first/docs/pr/graduated-release-claim-first/reserve-start-after.png) |
| "Execute graduated release" pressed after the settle page decided | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-claim-first/docs/pr/graduated-release-claim-first/attempt-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-claim-first/docs/pr/graduated-release-claim-first/attempt-after.png) |
| `/admin/reserve` reloaded after the attempt | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-claim-first/docs/pr/graduated-release-claim-first/reserve-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/graduated-release-claim-first/docs/pr/graduated-release-claim-first/reserve-after.png) |

The starting screen is the same in both columns. After the attempt, before shows the error thrown from the claim at `reserve-actions.ts:602` ("Bonus decision was already recorded for this contract by another request."), after the debit was written: the reserve shows balance $0.00, a second ledger entry "Bonus release -$800.00" and a composite snapshot. After shows the refusal at `reserve-actions.ts:301` ("Bonus decision already recorded (reconciled)."), before anything is written: balance $800.00, one ledger entry, no composite.

How the data was made. One seed, saved as a template database, copied fresh for each run:

- **Real actions** (the integration tests' mocks for `next/headers`, `next/cache`, the session, email and HubSpot): `composeEngagement` (hourly, $30/hr Builder payout), Ozy's `decideEngagementTerms` accept, `markExternalInvoicePaid` on a 40-hour client invoice (this credits the reserve $800.00), and `setPmEngagementRating` at 4.0 stars.
- **Direct inserts**: the two users and their sessions, the client invoice row (shaped like the integration test's `invoice()` helper), one 40-hour time entry and the issued 40-hour timesheet (issuing goes through the SOW gate, which this engagement never passes).

Each run then went:

1. The admin opened `/admin/reserve` in the browser.
2. With that page still open, the settle page's decision was made by calling the real `executeBonusDecision` action from a script, not by pressing the settle page button.
3. The real "Execute graduated release" button was clicked on the open page.

The reserve page only shows the release form while the bonus is pending. So a page loaded before the decision is how the button is still there to press: a second tab, or a second admin. The action reads the contract fresh when it runs, so this is the sequential case (the first two new tests), not the stale-read race (the third).

The attempt screens are the Next.js dev error overlay, stepped to issue 4 of 4. Issues 1 to 3 are the page's own nested `<form>` hydration warnings, which appear in both columns and are not touched here. Behind the overlay, the page shows the app's generic "The route hit an error" boundary in both cases.

Database after each attempt (`psql`, same seed, same steps):

| | Before | After |
|---|---|---|
| `bonus_decision` | `reconciled` | `reconciled` |
| reserve ledger | +800.00 `invoice_collection`, **-800.00 `bonus_release`** | +800.00 `invoice_collection` |
| reserve balance | **0.00** | 800.00 |
| `triangulated_composites` rows | **1** | 0 |
| revenue splits (from the settle page) | 4 | 4 |
| recovery pool balance (from the settle page) | 7.06 | 7.06 |
| reserve and bonus audit actions | `reserve.credited`, `contract.bonus_reconciled`, **`reserve.bonus_released`** | `reserve.credited`, `contract.bonus_reconciled` |

### Proof

- **Before** ([before.txt](before.txt)): the three new tests run against the unfixed `src/lib/reserve-actions.ts` (`feat/settlement-money-path` at `cd02cf9`). 3 tests, 0 pass, 3 fail. Each refused release left a debit behind:
  - rated: -800.00 `bonus_release`;
  - unrated: -800.00 `recovery_pool`;
  - the stale-read race: -800.00 `bonus_release`.
- **After** ([after.txt](after.txt)): the same three tests, 3/3 pass. The full suites it records were run on the branch before the rebase: integration 117/117, unit 44/44, `npm run typecheck` exit 0.
- **Suites** ([suites.txt](suites.txt), added with this evidence because this folder had none): rerun after the rebase onto `main`, on a fresh database migrated with all 75 migrations. Integration 145/145 (the three new tests among them), unit 55/55, `npm run typecheck` clean (every guard).
- **Mutations** ([mutations.txt](mutations.txt)): 2 deliberate breaks, both caught.
  - The early refusal narrowed back to `released`/`reclaimed`: 2 of 3 tests fail. The claim still keeps the money in the reserve, but a composite gets snapshotted.
  - The claim moved back after the cascade: 1 of 3 fails, the stale-read race, which leaves a -800.00 `bonus_release` debit.

### Not verified

- **Production data.** Nobody here can reach the production database. Whether any contract was already paid twice this way is unknown. What the bug leaves behind, as seen locally, is a contract with `bonus_decision = 'reconciled'` that also has `bonus_release`, `peer_coverage` or `recovery_pool` debits in `reserve_pool_ledger`. No query for that was written or run against production, and this PR changes no rows.
- **Two requests at the same instant.** The race test makes it deterministic by handing the action a stale read of the contract. Two real concurrent requests were not run.
- **The error screen outside dev.** Only the dev overlay and the dev error page were seen.
- **Seen in both columns and not changed here:**
  - After the settle page reconciles, the reserve still shows $800.00 held, and the rebate form offers up to $800.00. `executeBonusDecision` pays through revenue splits and does not debit the reserve.
  - The PM chip reads "8.0 / 5" and the composite "8/5", a half-step value (8 is 4.0 stars) shown as stars.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
