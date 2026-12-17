## Everyone on an engagement sees its figures, and the client rate is a term

Follow-up to #365, from the merge comment and `docs/handoff-engagement-transparency.md`. Jamar changed the rule that was written nine times as "Never shown to the Builder." Everyone on an engagement sees the whole engagement: what the client pays, what the Builder is guaranteed, and what they can earn on top. A signed rate is fixed unless the scope changes, and that is an account owner's call.

**Stacked on the addressee fix (`fix/legacy-terms-addressee`).** Until that merges, this diff includes its commits. Review from `9cc0588` on.

### What changed (the four items in the handoff)

1. **`clientRate` joins the terms snapshot.**
   - A change to what the client pays is now a new version the Builder accepts, through `propose()` like any other term. The notice names it: "what the client pays".
   - Rows from the 0063 backfill have no `client_rate`, so they read the project's rate. That way they don't look like a change and trigger a spurious re-offer.
2. **`repriceWaiting()` is deleted.**
   - It wrote a new rate into a pending offer in place. Now that the rate is visible, that would change a number between the Builder reading an offer and accepting it.
   - A rate change now supersedes the waiting version and sends a new one.
   - Accepting the old version is refused as stale.
3. **The "never shown" comments are reversed.** That covers the schema, types, timesheet, LogTimeForm, ProjectTimeSection, and the rate field on the edit form, which now says "The Builder sees this. Changing it sends them amended terms."
   - The timesheet guard stays, because a Builder still never types a rate. Only the reason given for it changed.
4. **The panel and `/projects/[id]/review` show the client rate next to the base and the earnable margin.**
   - Another Builder on the engagement now reads the terms with their figures.
   - They are still told the terms are not theirs to decide: seeing is not deciding.

**Unchanged:**
- Reviews stay depersonalized.
- The client's tracker still leaves out `talent_to_coop`.
- Someone not on the engagement sees no figures.
- Who may accept is unchanged: only the Builder the terms name (the #365 refusal path).

**Left open, as the handoff says:** whether a view with several contributors lists each one's amounts. Today each engagement's terms belong to one Builder.

### Screenshots

Local `next dev` against a migrated database. The data was made with the real compose, decide and edit actions. Ozy accepted "Launch site" for Northwind at $50/hr + $10/hr ($71/hr to the client) and has an amendment to 60 hours waiting. Bea is also on the engagement. Before is `9e14419` (the addressee fix this is stacked on); after is this branch.

| Screen | Before | After |
|---|---|---|
| Ozy (addressed) on the engagement | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/builder-panel-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/builder-panel-after.png) |
| Bea (teammate) on the engagement | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/teammate-panel-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/teammate-panel-after.png) |
| Ozy on the review screen | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/builder-review-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/builder-review-after.png) |
| Bea on the review screen | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/teammate-review-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/teammate-review-after.png) |
| Admin edit form, the rate field | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/admin-edit-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/engagement-figures-visible/docs/pr/engagement-figures-visible/admin-edit-after.png) |

### Proof

- **Before** ([before.txt](before.txt)): the new and rewritten tests run against `9e14419`. 9 fail:
  - 3 integration tests: a rate-only change on accepted terms, on a waiting offer, and on a pending amendment.
  - 6 unit tests: panel visibility for the Builder and teammates, the rate as a term, and the backfill fallback.
- **After** ([after.txt](after.txt)): 17/17 terms integration tests and 12/12 unit tests pass.
- **Suites** ([suites.txt](suites.txt)): integration 148/148, unit 57/57, `npm run typecheck` clean (every guard).
- **Mutations** ([mutations.txt](mutations.txt)): 7 deliberate breaks, every one caught:
  - the rate is not a term;
  - no fallback for backfilled rows;
  - the Builder or a teammate does not see the rate or the pay;
  - an accepted amendment leaves the old rate in force;
  - the edit snapshot drops the typed rate.

### Review of 2026-12-17: what changed

1. **The client's tracker, proven rather than stated.** `/contracts/[id]/tracker` gets its invoices from one reader, `clientInvoicesFor` in `src/lib/readers/client-timeline.ts`, which restricts the direction in its WHERE (`inArray(invoices.direction, ["coop_to_client", "retroactive_receipt"])`) and drops drafts. There was no test for it. `tests/integration/client-tracker-invoices.test.ts` now puts every kind of invoice on one engagement (two `talent_to_coop`, one `coop_to_client`, one `retroactive_receipt`, one draft) and checks that only the two the client was sent come back, carrying only `id, number, status, total, paidAmount, issuedAt, dueAt, paidAt`, with no direction, issuer, recipient or line items. Letting `talent_to_coop` through the WHERE fails it ([review/tracker.txt](review/tracker.txt)).
2. **A rate increase waits on the Builder too.** Raising the client rate only helps the margin, and it is still an amendment the Builder accepts. That is deliberate, not a missed fast path. `builderTermChanges` and the `updateEngagement` header now say so, and the integration test that raises the rate is named for it: "changing only the client rate on running terms, even raising it, is an amendment the Builder accepts".
3. **Fixed-price is written down as untested** in `docs/handoff-engagement-transparency.md`, under "Untested", so it outlives this PR. The handoff doc also records points 1 and 2.
4. **Restacked onto the #369 review fix.** Terms that could not be read are their own case there. Under this PR's rule the figures are the project's, so that case still shows them, with a note that who the terms are with could not be read.

- [review/suites.txt](review/suites.txt): integration 167/167 (the new tracker test included), unit 61/61, `npm run typecheck` clean (every guard), on a fresh database migrated with all 76 migrations.

### Not verified

Fixed-price engagements on the panel and review screen, recorded under "Untested" in `docs/handoff-engagement-transparency.md`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
