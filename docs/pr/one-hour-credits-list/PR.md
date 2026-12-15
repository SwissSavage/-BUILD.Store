## List the hourly contracts credited at one hour, before anything is corrected

On an hourly engagement `talentBonusAmount` is the margin **per hour**. Before `drizzle/0066` the reserve was credited that per-hour figure once per contract, so a contract that billed 40 hours held one hour of margin. In the seeded example below, a $20.00-an-hour margin over 40 paid hours should hold $800.00; the reserve holds $20.00.

Jamar decided to correct them, list first: "correct them, but show me the list first. I can see production and you can't." The handoff (`docs/handoff-settlement-money.md`, "Old contracts credited at one hour") adds that each correction carries its own audit entry rather than being swept in a batch. This PR is the list. **It corrects nothing and writes nothing.**

Based on `main`. It was built on #364, and replayed onto `main` after #364 merged as `f1522a9`, with no conflicts. No migration.

### What changed

- **`scripts/one-hour-credits-report.ts`**, run with `npm run report:one-hour-credits` (add `-- --json` for machine output). It runs from a checkout with `DATABASE_URL` set; the container image ships only `migrate.mjs`.
- **Read-only, enforced by Postgres.** `main()` opens `BEGIN TRANSACTION READ ONLY`, builds the report and ends in `ROLLBACK`. A write inside it is refused by the database (shown in [readonly.txt](readonly.txt)). `build()` also checks `transaction_read_only` itself and refuses to run without it, so the guarantee does not depend on every caller remembering it.
- **What it lists:** contracts with `engagement_basis = 'hourly'` and a margin above zero that still carry a one-hour credit, meaning a reserve credit with reason `invoice_collection` and no `source_invoice_id`, and whose bonus has not gone out. For each one it shows:
  - the old credit and its ledger row ids;
  - the hours on every paid client invoice, read by `hoursBilledFor` in `src/lib/collection-math.ts`, the same rule the app now uses;
  - the latest issued timesheet and the Builder's logged billable time beside them, with a note when the timesheet does not back the paid hours;
  - the correct held amount, and the per-invoice credits a correction would write.
- **It refuses rather than guesses.** If an invoice line does not name the Builder or the hours, or the contract does not have exactly one Builder assigned, it prints "Cannot compute yet" and the reason, and gives no total.
- **Released bonuses are left off.** A contract with a `bonus_release` or `peer_coverage` debit, or a `bonus_decision` other than `pending`, is not listed. Jamar: "No one is owed a bonus." A bonus is earned through the reviews, not a debt, so a released one is finished, and nothing is paid on top of it.
- **Not listed either:** contracts already credited per invoice (the rule since 0066), and fixed-price contracts, which are credited once per project by design.
- **`tests/integration/one-hour-credits-report.test.ts`** composes and accepts contracts through the real actions, inserts the old-rule rows the way the old code wrote them, and checks what is listed, what is left off, the numbers, and the refusal text.

### Screenshots

There is no UI change. The visual proof is the same command run against the same seeded local database on both sides. Before is `origin/main` (`83c1818`); after is this branch (`125b658`).

| | Before | After |
|---|---|---|
| `npm run report:one-hour-credits` on seeded `fm_ev_f9` | ![](https://github.com/SwissSavage/-BUILD.Store/raw/feat/one-hour-credits-list/docs/pr/one-hour-credits-list/report-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/feat/one-hour-credits-list/docs/pr/one-hour-credits-list/report-after.png) |

On `main` the script does not exist. On this branch the report lists two of the five seeded contracts:

- **Harbor Lane rebrand.** Paid for 25 + 15 = 40 hours; the timesheet and logged time both say 40. The reserve holds $20.00 and should hold $800.00. A correction would credit $500.00 and $300.00 against the two invoices and reverse the $20.00, a net $780.00.
- **Westside menu boards.** Listed as "Cannot compute yet": its paid invoice is a free-text line that names neither the Builder nor the hours.

Left off as intended:

- Old Mill booking site: one-hour credit, bonus released.
- Juniper clinic intake app: already credited per invoice.
- Corner Store catalogue: fixed price.

The raw text is in [report-output.txt](report-output.txt). It is a separate run of the same command on the same data, so only the timestamp differs from the image.

How the data was made:

- The four users (an admin and three Builders) were inserted directly.
- The five contracts were composed and accepted through the real `composeEngagement` and `decideEngagementTerms` server actions. Next's request APIs, the auth stub, email and the CRM were mocked, as in the integration tests. The app composed each hourly contract with a margin of $20.00 an hour.
- The old-rule state was inserted with direct SQL, the same way the test file does, because the code that wrote it no longer exists:
  - 5 paid client invoices;
  - 6 reserve ledger rows: 5 credits, one of them keyed to its invoice, and 1 `bonus_release` debit;
  - 1 time entry and 1 issued 40-hour timesheet, both on Harbor Lane;
  - a $500 margin set on the fixed-price contract.

### Proof

- **Before** ([before.txt](before.txt)): the new test file run against `origin/main` (`83c1818`) with only the test copied in. 0/2 pass, because both fail to load `scripts/one-hour-credits-report` (`ERR_MODULE_NOT_FOUND`). `npm run report:one-hour-credits` there fails with `Missing script`.
- **After** ([after.txt](after.txt)): 2/2 pass on this branch, against the same database.
- **Read-only** ([readonly.txt](readonly.txt)): the real script was run with a temporary `UPDATE reserve_pool_ledger ...` added to the top of `build()`.
  - Postgres refused it ("cannot execute UPDATE in a read-only transaction") and the script exited 1.
  - Control: with `READ ONLY` removed, the same write ran (4 rows changed inside the transaction). So the refusal comes from the READ ONLY transaction.
  - In both runs a count and md5 over every row of `projects`, `reserve_pool_ledger`, `invoices`, `timesheets` and `audit_log_entries` was the same before and after. It was also the same around the normal run in report-output.txt.
- **Mutations** ([mutations.txt](mutations.txt)): 13 deliberate breaks of the script's rules, each reverted; 11 caught by the tests, and one more now fails closed at run time.
  - Caught: listing a released bonus; listing a bonus decided on the settle page; including non-hourly contracts; keeping the correct hold at one hour; counting only the first paid invoice; treating per-invoice credits as one-hour credits; hiding a timesheet short of the paid hours; computing a total where the invoice does not name the Builder; writing inside `build()`; framing a listed contract as owed.
  - **Dropping `READ ONLY` from `main()`: not caught by a test, but no longer silent.** The tests never call `main()`. With the guard in `build()`, the mutated script exits 1 with "The one-hour report runs only inside a READ ONLY transaction." Removing that guard is caught by the test "the report refuses to run outside a read-only transaction".
  - **Not caught: counting only `bonus_release`, not `peer_coverage`, as a release.** The test's released contract has both debits.
- **Suites** ([suites.txt](suites.txt)): rebased onto `main`, head `125b658`: integration 144/144, unit 55/55, `npm run typecheck` clean. These are the rebase run's numbers; they were not re-run for this evidence.

### Not verified

- **What it lists on production.** Nobody here can reach the production database. How many contracts it lists, how many say "Cannot compute yet", and whether any production row has a shape not covered here are unknown until Jamar runs it.
- **The script against production itself**, from a checkout with Dokploy's `DATABASE_URL`, has not been run.
- **`main()` itself is not run by an automated test.** Its read-only transaction was checked by hand (readonly.txt), and `build()` refuses to run without one.
- **A contract whose only release is `peer_coverage`**, and the "not exactly one Builder" refusal, are in the code but not exercised by the test file or the seeded data.
- **Question for Jamar: does peer coverage count as the bonus going out?** The script leaves a contract off the list if it has any `peer_coverage` debit, treating it as released, because the graduated release paid the margin out (to whoever did the work). A test comment calls peer coverage "not the Builder's money". If a contract whose margin went entirely to peer coverage should still appear, this rule changes.
- **No correction is written by this PR.** The correcting entries, each with its audit entry, come after Jamar has read the list.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
