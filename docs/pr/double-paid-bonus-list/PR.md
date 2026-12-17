## List the contracts the settle page reconciled that also have reserve payout debits

SwissSavage, approving #371: "Run the production query before this deploys ... a contract with bonus_decision = 'reconciled' that also has bonus_release, peer_coverage or recovery_pool debits in reserve_pool_ledger. That is a contract that was paid twice ... Read only, no corrections, same posture as the one-hour credits list. Send me the list."

Nobody here can reach production, so this PR is the tool that produces the list. **It writes nothing and corrects nothing.** It is built the same way as `scripts/one-hour-credits-report.ts`. Based on `main` (`f38f7f2`, #371 merged). No migration, no page change.

### What changes

- **`scripts/double-paid-bonus-report.ts`**, run with `npm run report:double-paid-bonus` (add `-- --json` for machine output). It runs from a checkout with `DATABASE_URL` set; the container image ships only `migrate.mjs`.
- **Read-only, enforced by Postgres.** `main()` opens `BEGIN TRANSACTION READ ONLY`, builds the report and ends in `ROLLBACK`. `build()` checks `SHOW transaction_read_only` itself and refuses to run without it.
- **What it lists:** exactly the shape named in the review. `bonus_decision = 'reconciled'` and at least one `reserve_pool_ledger` row with `debit_reason` `bonus_release`, `peer_coverage` or `recovery_pool`. The direction column is not filtered, so a row carrying one of those reasons is listed whatever its direction says. For each contract:
  - title, id, who is assigned, the decision and `bonus_decided_at`;
  - what the reconcile recorded on the contract: earned, uncommitted, blend;
  - what the settle page paid: the `revenue_splits` rows with `source_kind = 'bonus_release'` for the contract (recipient, pool, amount, payout status), their total and the contributor pool's share. This is where `executeBonusDecision` pays, through `writeStandardSettlementSplits`;
  - the contract's Engagement Recovery Pool balance. The reconcile's uncommitted figure and any `recovery_pool` routing both credit this one balance, and the report says so;
  - every `bonus_release`, `peer_coverage` and `recovery_pool` debit: ledger amount, recipient, `created_at`, and whether it was written before or after the decision. Both orders produce this shape: the graduated release once recorded no decision at all (see the header in `src/lib/reserve-actions.ts`), so the settle page could reconcile a contract the reserve had already paid out;
  - totals per contract and across the list.
- **"Cannot compute yet"** when a contract has no `bonus_release` splits and no earned amount recorded, so what the settle page paid is not on record. No number is given for it, and the totals say how many contracts they leave out.
- **A note, not a number,** when the splits and the recorded earned amount disagree. `executeBonusDecision` catches and logs a failed split write rather than throwing, so the two can differ.
- **An empty list can be told from a broken one.** The report prints how many contracts are `reconciled` and how many have any of the three debits, counted from the data.
- **Nothing is framed as owed.** The script header records the review's words. The rendered text states what is recorded and proposes no correction.
- **Not shown:** $BUILD vouchers the reconcile minted. They carry `source_type = 'project_completion'` and the project id, the same as the vouchers contract settlement mints, so their columns cannot tell the two apart. The report says this at the bottom.
- **`tests/integration/double-paid-bonus-report.test.ts`**, 3 tests (details under Proof).

### Before and after

There is no UI change. The visual proof is the same command run against the same seeded local database on both sides. Before is `origin/main` (`f38f7f2`); after is this branch (`cafadf4`).

| | Before | After |
|---|---|---|
| `npm run report:double-paid-bonus` on seeded `fm_seed` | ![](report-before.png) | ![](report-after.png) |

On `main` the script does not exist and npm exits 1 with `Missing script`. Local home-directory paths in the before image and before.txt are shortened to `~/` and `<worktree>/`; nothing else in them is edited. On this branch the report lists 2 of the 5 seeded contracts. It counted 3 reconciled contracts and 4 with one of the three debits.

- **Harbor Lane rebrand.** Reconciled at 4.0 stars. The settle page wrote $800.00 of `bonus_release` splits: Ozy B. $680.00, Rae K. (admin pool) $96.00, Treasury $12.00, Liquidity pool $12.00. It recorded $7.06 uncommitted, which is the recovery pool balance. After the decision the reserve has a -$800.00 `bonus_release` debit to Ozy B. Reserve balance $0.00.
- **Old Mill booking site.** The other order. The reserve was debited first, while the bonus was still pending: -$600.00 `bonus_release` to Ozy B. and -$200.00 `peer_coverage` to Mara Q. Then the settle page reconciled it and wrote the same $800.00 of splits. Both debits show "before the decision".
- **Totals:** $1600.00 of `bonus_release` splits ($1360.00 of it to the contributor pool); reserve debits of $1400.00 `bonus_release`, $200.00 `peer_coverage` and $0.00 `recovery_pool`, together $1600.00.

Left off as intended:

- Juniper clinic intake app: reconciled, no reserve debit.
- Westside menu boards: released through the real graduated release, so its decision is `released`, not `reconciled`.
- Corner Store catalogue: `bonus_release` and `recovery_pool` debits, bonus still pending.

The raw text is in [report-output.txt](report-output.txt). It is the same run as the image. The file also records a row count and md5 over every row of `projects`, `reserve_pool_ledger`, `revenue_splits`, `engagement_recovery_pools` and `audit_log_entries`, taken before and after that run. They are identical.

How the data was made. A temporary seed file under `tests/integration/` called the real server actions with the integration tests' mocks (`next/headers`, `next/cache`, `next/navigation`, the session, email, HubSpot), then was deleted. It was never committed.

- **Real actions:**
  - `composeEngagement` (hourly, $30/hr Builder payout; the app set a $20.00 an hour margin) and the Builder's `decideEngagementTerms` accept, for all five contracts;
  - `markExternalInvoicePaid` on a 40-hour client invoice, which credits the reserve $800.00;
  - `setPmEngagementRating` at 4.0 stars;
  - `executeBonusDecision`, the settle page's reconcile, on three contracts;
  - `executeGraduatedBonusRelease` on Westside.
- **The writer the graduated release uses:** the reserve debits on Harbor Lane, Old Mill and Corner Store went through `appendReserveEntry`, and through `creditRecoveryPool` beside the `recovery_pool` debit, as the release does. Since #371 the release refuses a reconciled contract, so it can no longer produce this shape itself.
- **Direct inserts:** the three users; the client invoice rows, inserted as issued and then paid through the action; one 40-hour time entry and the issued 40-hour timesheet per contract. Issuing goes through the SOW gate, which these engagements never pass.

### Proof

- **Before** ([before.txt](before.txt)): the new test file run against `origin/main` (`f38f7f2`), with only the test copied in. 0/3 pass; all three fail to load `scripts/double-paid-bonus-report` (`ERR_MODULE_NOT_FOUND`).
- **After:** 3/3 pass on this branch, inside the full integration run below. The tests:
  - **What is listed and what is not.** Contracts reconciled through the real `executeBonusDecision`, then given a `bonus_release`, a `peer_coverage` or a `recovery_pool` debit, are each listed. The order reversed (debits while pending, then reconciled) is listed with "before the decision". Not listed:
    - reconciled with no debit;
    - all three debits while pending;
    - released through the real graduated release;
    - reconciled with only a `client_rebate` debit.

    A contract marked reconciled with nothing recorded (set by SQL, since no action writes that) is listed as "Cannot compute yet". The test also checks the split total, the contributor share, recipients, signed ledger amounts, the recovery pool balance (uncommitted plus routing), the totals, and that the text has no em-dash and no "owed", "overpaid", "refund" or "claw".
  - **The read-only refusal.** `build()` rejects outside any transaction and inside a writable one.
  - **The transaction cannot write.** An `UPDATE` inside `BEGIN TRANSACTION READ ONLY` is refused.
- **Read-only, through the real `main()`** ([readonly.txt](readonly.txt)), against `fm_seed`:
  - **A write added to `build()`:** Postgres refused it ("cannot execute UPDATE in a read-only transaction") and the script exited 1.
  - **`READ ONLY` removed from `main()`:** `build()` refused ("runs only inside a READ ONLY transaction") and the script exited 1.
  - **Control,** with both protections removed: the write ran on 12 rows inside the transaction, so the refusals above come from the protections. `main()` still ended in `ROLLBACK`, and the ledger's count and md5 afterwards matched report-output.txt.
- **Mutations** ([mutations.txt](mutations.txt)): 14 deliberate breaks of the script's rules, each reverted; all 14 caught by the test file. They were:
  - listing any decision;
  - listing a contract with no named debit;
  - dropping each of the three reasons in turn;
  - adding `client_rebate`;
  - reading `contract_settlement` splits;
  - counting only the contributor split;
  - giving a number where it cannot compute;
  - swapping before/after;
  - dropping the `build()` guard;
  - writing inside `build()`;
  - framing the list as owed;
  - an em-dash.

  Three were rerun after a fix, and mutations.txt says why: one mutation broke the query instead of the rule, one was caught by the wrong assertion, and the test's helper did not roll back on error. The helper fix is committed with this evidence.
- **Suites** ([suites.txt](suites.txt)): a fresh database migrated with all 75 migrations. Integration 166/166 (the 3 new tests among them), unit 58/58, `npm run typecheck` clean (every guard and `tsc`).

### Not verified

- **What it lists on production.** Nobody here can reach the production database, and the script has not been run against it. Whether any contract was paid this way, and how many, is unknown until SwissSavage or Jamar runs it from a checkout with Dokploy's `DATABASE_URL`.
- **Production rows shaped differently from the seed.** Examples: splits written under another `source_kind`, debits with an unexpected direction, or reconciled contracts from before `bonus_earned_amount` existed. The report handles the last as "Cannot compute yet", but only the shapes in the test were run.
- **$BUILD vouchers** minted by the reconcile are not reported (see above).
- **`main()` itself is not run by an automated test.** It was run by hand (readonly.txt).
- **The second item in the review**, that the reserve still shows the margin held after the settle page reconciles, is not touched here. It is its own issue.
- **The M12 mutation's failing assertion** was not captured; only that the test file failed (mutations.txt).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
