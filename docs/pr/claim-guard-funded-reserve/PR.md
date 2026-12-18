## What this adds

A regression test that reaches #371's claim guard again.

Since #385 the settle page spends the reserve it holds. So the existing test, `a graduated release that read the contract before the settle page decided it claims before it debits, and moves nothing`, now meets the overdraw guard first and never reaches the claim. Jamar, merging #385: "the claim is now a second line of defence that nothing exercises. It needs a scenario where the reserve is still funded when the losing request runs."

That scenario is real, not arranged. `executeBonusDecision` runs no transaction: its claim commits, then the recovery pool credit, then the reserve debits, each its own statement. Between the claim and the first debit the contract reads `reconciled` and the reserve still holds the whole margin. A graduated release that read the contract as pending before the claim, and checks the balance inside that window, passes the overdraw guard. Only the claim stands between it and paying the margin a second time.

New test: `a stale graduated release inside the settle page's window, reserve still funded, is stopped by the claim and moves nothing`. It holds the settle page at its first reserve entry (a pass-through mock of `appendReserveEntry` that waits once, for one project), runs the stale release, asserts it is refused with "already recorded for this contract by another request" and wrote nothing, then lets the settle page finish and asserts the reserve ends at 0.00 with only the settle page's two entries. Both sides are the real code; only the timing is arranged. If the settle page ever stops writing a reserve entry, the test fails with that reason instead of waiting forever.

No production code changes. The existing test keeps its looser expectation; its comment now points at this one.

## Before and after

Before: `main`, with the claim guard deliberately removed two different ways. Every test in the file still passes.

![before](before.png)

After: this branch, the same mutations plus a third that removes the window. Each is caught, and only by the new test. The table is measured, not drawn: with the claim broken, the stale release spends the whole $800.00 margin inside the window, the settle page then spends it again, and the reserve ends at -800.00.

![after](after.png)

## Verification

- [suites.txt](suites.txt): `npm run typecheck` clean (every guard), unit 67/67, integration 179/179 three runs in a row, on a fresh database migrated with all 76 migrations.
- [before.txt](before.txt), [mutations.txt](mutations.txt), [m1-detail.txt](m1-detail.txt): the raw output behind the two images.

One run of the suite was discarded. While it ran I edited `engagement-actions.ts` in this worktree by mistake (it belongs to the re-address branch); run 3 started while the edit was there and failed on that file's test, and the edit was removed six seconds later. The numbers above are a clean rerun with the worktree holding only this change.

## Not verified

Nothing here runs against production; it is a test-only change.

The window is narrow in practice: two admins, one on the settle page and one on the graduated release, within the time it takes to write a recovery pool credit. Jamar has said the graduated release is coming out; when it does, this test goes with it.
