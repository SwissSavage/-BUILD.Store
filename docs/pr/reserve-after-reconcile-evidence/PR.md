## Evidence for an issue: after the settle page reconciles, the reserve still holds the margin and the rebate pays it again

When SwissSavage approved #371, they asked for this gap to be opened as its own issue, with the same evidence treatment. This branch is that evidence. **It fixes nothing and changes no application code.**

The issue text is ready to paste: [docs/issues/reserve-after-reconcile/ISSUE.md](../../issues/reserve-after-reconcile/ISSUE.md).

### What changes

- **`docs/issues/reserve-after-reconcile/`** holds:
  - the issue text;
  - five screenshots;
  - the local reproduction with database state, the failing run on `main`, the mutation checks and the suite results;
  - a read-only SQL file that counts affected contracts.
- **`tests/integration/reserve-after-reconcile.test.ts`** is a regression test that **fails on `main` on purpose**. It is committed as a normal failing test, not todo or skipped, so whoever fixes the issue has the target. **Do not merge this branch to `main` as is.** The integration suite would go red until the fix lands with it.

### Screenshots

There is no code change, so "before" and "after" here are before and after the reconcile, on `main` (`f38f7f2`), from one seeded local database.

| | |
| --- | --- |
| Settle page before reconcile | ![](../../issues/reserve-after-reconcile/01-settle-before-reconcile.png) |
| Settle page after reconcile | ![](../../issues/reserve-after-reconcile/02-settle-after-reconcile.png) |
| Reserve page after reconcile: $800.00 still held | ![](../../issues/reserve-after-reconcile/03-reserve-after-reconcile.png) |
| Rebate form offering the $800.00 | ![](../../issues/reserve-after-reconcile/04-rebate-form-offering-margin.png) |
| Reserve ledger after the rebate was accepted | ![](../../issues/reserve-after-reconcile/05-reserve-ledger-after-rebate.png) |

### Proof

- **Reproduced in the running app.** The reconcile and the rebate were both pressed in the browser, against the real actions. One $800.00 margin was committed $1,600.00:
  - $400.00 paid as splits;
  - $400.00 unearned, parked in the recovery pool (inside a $477.65 pot);
  - $800.00 rebated.

  The record is in [reproduction.txt](../../issues/reserve-after-reconcile/reproduction.txt).
- **Fails on `main`.** Both tests fail, for the stated reasons ([fail-on-main.txt](../../issues/reserve-after-reconcile/fail-on-main.txt)).
- **Satisfiable and load-bearing** ([mutations.txt](../../issues/reserve-after-reconcile/mutations.txt)):
  - A scratch change that debited the reserve on reconcile passed 2/2.
  - Debiting only the earned part left test 1 failing.
  - Guarding the rebate without touching the reserve also left test 1 failing.

  All of these were reverted.
- **Suites on a fresh database** with 75 migrations ([suites.txt](../../issues/reserve-after-reconcile/suites.txt)):
  - integration 163/165; the 2 failures are the new file;
  - unit 58/58;
  - `npm run typecheck` clean.

### Not verified

- **Production.** The number of contracts in this state is unknown. [count-affected-contracts.sql](../../issues/reserve-after-reconcile/count-affected-contracts.sql) counts them read-only; it has been run only on local data.
- **The seeded row's `bonus_decision`.** It was set to `'pending'` by SQL so the settle page would render the Reconcile button. A composed engagement is left NULL, and the button needs `'pending'`. Whether production rows reach the button is unknown.
- **Rebate before reconcile.** That order was observed once in a scratch run. It is not in a committed test.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
