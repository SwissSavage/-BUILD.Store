# After the settle page reconciles a bonus, the reserve still holds the margin and the rebate pays it again

## What happens

When a client pays, the contract's margin is credited to its reserve (`reserve_pool_ledger`). The settle page's "Reconcile" button (`executeBonusDecision`) then pays the earned part of that margin as `bonus_release` revenue splits and credits the rest to the Engagement Recovery Pool. It writes nothing to the reserve.

So after reconciling, `/admin/reserve` still shows the whole margin as the contract's balance, and its "Issue client rebate" form offers all of it ("Amount (max $800.00)"). `issueClientRebate` accepts it. The same margin has now been committed twice: once by the reconcile, and again as a rebate to the client.

No race or second tab is needed. An admin who reads the reserve screen correctly and acts on it pays the margin a second time.

This is the gap SwissSavage flagged when approving #371. #371 closed the graduated release on a reconciled contract (`src/lib/reserve-actions.ts:299-308`). The rebate is still open.

## Steps

Done locally against `main` at `f38f7f2`, in the running app (`next dev`, local Postgres). The full record is in [reproduction.txt](reproduction.txt).

1. Compose a direct hourly engagement and have the Builder accept it. That gives $30 base + $20 margin an hour, billed to the client at $59.
2. The client pays an invoice for 40 hours ($2,360.00). The reserve is credited the margin: $20.00 x 40 = **$800.00**.
3. Issue a 40-hour timesheet, and capture a PM rating of 3.0 stars. That is the only rating, so the blend is 3.0 and half the margin is earned.
4. On `/admin/contracts/<id>/settle`, press **"Reconcile: pay $400 earned, hold $477.65"**.
5. Open `/admin/reserve`. The contract shows **balance $800.00 · status RECONCILED**, and the reserve ledger holds only the $800.00 credit.
6. Open "Issue client rebate", enter 800.00 with a rationale, and press **Issue rebate**. It is accepted, and the ledger now shows "Client rebate -$800.00".

On a composed engagement, step 4 needs `bonus_decision = 'pending'` before the settle page will render the Reconcile button. That was set by SQL. See "Not verified" below.

## Evidence

| Step | Screen |
| --- | --- |
| Settle page before reconcile: $400 earned, $477.65 uncommitted | ![](01-settle-before-reconcile.png) |
| Settle page after reconcile: the $400 bonus_release splits ($340 / $48 / $6 / $6). The "SETTLED" banner on it is a separate oddity, under "Also seen" | ![](02-settle-after-reconcile.png) |
| Reserve page after reconcile: balance $800.00, status RECONCILED, only the payment credit on the ledger | ![](03-reserve-after-reconcile.png) |
| Rebate form offering the margin: "Amount (max $800.00)", filled with 800.00 | ![](04-rebate-form-offering-margin.png) |
| Reserve ledger after the rebate was accepted: "Client rebate -$800.00", balance $0.00 | ![](05-reserve-ledger-after-rebate.png) |

The regression test is `tests/integration/reserve-after-reconcile.test.ts`. It fails on `main` today ([fail-on-main.txt](fail-on-main.txt)):

- **"after the settle page reconciles, the reserve no longer holds the margin it paid and parked"**: margin 800.00, paid 400.00 and parked 477.65 in the recovery pool, yet the reserve still holds 800.00.
- **"after the settle page reconciles, a client rebate of the margin it already paid is refused"**: the $800.00 rebate is accepted (`Missing expected rejection`).

These tests are committed as normal failing tests on the evidence branch `docs/reserve-after-reconcile-evidence` only. They document the bug for whoever fixes it. They are not marked todo or skipped.

The tests can be satisfied, and each one is load-bearing ([mutations.txt](mutations.txt)). With a scratch change that debited the reserve on reconcile, both passed (2/2). Two scratch variants each left one test failing:

- debiting only the earned part;
- refusing the rebate on a decided contract but leaving the reserve untouched.

None of those changes is committed. They show what the tests can tell apart; they are not a proposed fix.

The full suites on a fresh database are in [suites.txt](suites.txt): integration 163/165 (the 2 failures are this file), unit 58/58, typecheck clean.

## The numbers

One margin of **$800.00**:

| Where it went | Amount | Written by |
| --- | --- | --- |
| Earned, paid as `bonus_release` splits (Builder $340.00, admin $48.00, treasury $6.00, liquidity $6.00) | $400.00 | Reconcile |
| Unearned, parked in the recovery pool (part of the $477.65 uncommitted pot) | $400.00 | Reconcile |
| Rebated to the client out of the reserve | $800.00 | Rebate |
| **Committed in total** | **$1,600.00** | |

The $477.65 pot is the unearned $400.00, plus the $70.59 commission it would have carried, plus $7.06 of residue the contract had at full earn. That is the single uncommitted pot described in the header of `bonus-reconciliation.ts`.

The $800.00 rebate is more than the whole pot. The pot is the only place `docs/decisions-money-and-reviews.md` ("Where unearned margin goes") says a refund can come from.

**Reverse order, same result.** Rebate $800.00 first, then reconcile. The reconcile still pays $400.00 in splits and parks $477.65; it never reads the reserve. Committed: $1,677.65 against an $800.00 margin. This was observed in a scratch run ([reproduction.txt](reproduction.txt), last section). No committed test covers it.

## Root cause

There are two ledgers for one margin, and the settle page path only writes to one of them.

- **The reserve is credited on payment.** `creditReserveOnInvoiceCollection` writes the margin as an `invoice_collection` credit (`src/lib/reserve-actions.ts:163-175`). The header of `src/lib/writers/reserve-pool.ts:10-15` describes this balance as the bonus pool that a release pays out of.
- **The reconcile never debits it.** `executeBonusDecision` (`src/lib/bonus-release-actions.ts:156`) does three things:
  - records the decision (`:259-268`);
  - credits the uncommitted amount with `creditRecoveryPool` (`:275-277`, and again at zero at `:366`);
  - pays the earned amount through `writeStandardSettlementSplits` (`:313-327`).

  Nothing in it touches `reserve_pool_ledger`. The only thing it imports from the reserve writer is `creditRecoveryPool` (`:36`).
- **The balance is the ledger sum.** `reservePoolBalance` sums the ledger (`src/lib/readers/reserve-pool.ts:29-35`), so it still reads the whole credit.
- **The reserve page offers that balance.** `src/app/(app)/admin/reserve/page.tsx` handles it like this:
  - It reads the balance (`:194`) and prints it with the status (`:228-243`).
  - It hides the graduated release once a decision is recorded (`:210-211`, `:332`).
  - It renders the rebate composer whenever `balance > 0` (`:650`), with the balance as its maximum (`:659-665`). The decision is never checked here.
- **The rebate checks only the reserve balance.** `issueClientRebate` (`src/lib/reserve-actions.ts:677`) refuses only an amount above the reserve balance (`:697-702`), then writes the `client_rebate` debit (`:722-731`). It reads neither `bonus_decision` nor the recovery pool.

`tests/integration/settlement-money-path.test.ts:616` (added by #371) asserts "the reserve still holds the whole margin" on a reconciled contract. That assertion records the behaviour this issue is about.

## What a fix must do

This is what has to be true after a fix, not how to build it:

1. **One place per dollar.** After the settle page reconciles, the reserve must not still read as holding margin that was paid or parked. Every dollar of the margin is either paid, parked in the recovery pool, or still held, and only one of those (test 1). The reserve balance is the sum of an append-only ledger (`src/lib/readers/reserve-pool.ts`), so the ledger itself has to show the money leaving; test 1 checks the ledger sum, not a computed view of it.
2. **A rebate cannot pay margin already paid.** After a reconcile, the action must refuse a rebate of the margin (test 2). The form must not offer it either. Per CLAUDE.md, the control and its guard should be one rule called twice, so the screen and the action cannot disagree.
3. **Both orders.** A rebate taken before the reconcile must not leave the reconcile free to pay the same margin again. What the right outcome is here needs a decision: refuse the reconcile, or reduce what it pays. Nothing here assumes one.
4. **Stay inside the settled decisions** (`docs/decisions-money-and-reviews.md`):
   - Unearned margin is held in the recovery pool, and a refund is one of that pool's two outlets.
   - A cash concession is a separate signed action and the last option.
   - FM's commission is never given back.
   - The arithmetic that turns a blend into a refund amount is listed under "Not decided yet" (item 1). A fix must not invent it.
5. **Do not build on the graduated release.** In the same review SwissSavage wrote that it "should not exist" and that removing it properly means reworking the reserve page. A fix should not extend `executeGraduatedBonusRelease`.
6. **Contracts already in this state are listed, not swept.** Same posture as the one-hour credits list: read-only list first, and any correction is a decision with its own audit entry.

The assertion at `settlement-money-path.test.ts:616` is expected to change with the fix.

## Not verified

- **Production.** Nobody here can reach the production database. How many contracts are reconciled while their reserve still holds money, and how many have already been rebated, is unknown. This read-only query would count them (also in [count-affected-contracts.sql](count-affected-contracts.sql)):

```sql
BEGIN TRANSACTION READ ONLY;

SELECT COUNT(*) FILTER (WHERE bal > 0)     AS reconciled_still_holding_reserve,
       COUNT(*) FILTER (WHERE rebated > 0) AS reconciled_with_client_rebate
  FROM (
    SELECT p.id,
           COALESCE((SELECT SUM(l.amount) FROM reserve_pool_ledger l
                      WHERE l.project_id = p.id), 0) AS bal,
           COALESCE((SELECT SUM(-l.amount) FROM reserve_pool_ledger l
                      WHERE l.project_id = p.id
                        AND l.debit_reason = 'client_rebate'), 0) AS rebated
      FROM projects p
     WHERE p.bonus_decision = 'reconciled'
  ) t;

ROLLBACK;
```

  The `.sql` file also has a per-contract listing: reserve balance, total rebated, rebated after the decision, bonus splits and recovery pool balance. It was run against the local database in both states. Before the rebate it listed the contract with $800.00 held. After the rebate it listed it with $800.00 rebated. It has not been run against production.
- **How a production contract reaches the Reconcile button.** `composeEngagement` leaves `bonus_decision` NULL. The settle page renders the button only for `'pending'` (`src/app/(app)/admin/contracts/[id]/settle/page.tsx:1085`), and the only writer of `'pending'` found is the fixture behind the seed (`src/lib/mock-data/projects.ts:132`, `src/db/seed.ts:210`). `executeBonusDecision` itself accepts NULL. Whether production has rows that can reach this path through the UI is unknown; the query above shows whether any got there.
- **Money leaving the building.** Locally, "paid" means rows were written: splits marked "Awaiting manual send", and a `client_rebate` ledger debit. Whether a rebate debit leads to an actual transfer to a client is a manual step outside the code and was not checked.
- **The reverse order** (rebate, then reconcile) was observed in one scratch run. It is not encoded in a committed test, because the right outcome needs a decision.
- **$BUILD issued by the reconcile** (`issueBuildFromSettlement`) was not measured.

## Also seen, separate from this issue

After the reconcile, the settle page shows "SETTLED · Revenue dispatched" (screen 02), even though only the $400.00 bonus splits exist.

- The page treats any `revenue_splits` row on the contract as settled (`settle/page.tsx:306-311`).
- The base settlement action refuses with "Contract already settled." on the same test (`:129-135`). This was read in the code, not executed.
- The bonus panel renders only on the unsettled view (`:468`). So through the UI the reconcile can only come first, and then it locks out the base settlement.

This belongs with the known "Settlement splits the full collected amount including the margin" row in the decisions doc, not here.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
