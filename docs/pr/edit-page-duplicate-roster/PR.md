## Main does not build: the merge of main into #370 left the roster block in the edit page twice

`main` at `e54ed2e` (#370) fails `typecheck`: `src/app/(app)/admin/engagements/[id]/edit/page.tsx` declares `unattributed` and `roster` twice (TS2451 at 73, 74, 88, 89). `build-and-push` needs `typecheck`, so no image has been built since `d8cd37f` (#369), and #370 is not deployed.

The second copy came from `574ce04`, "Merge branch 'main' into fix/engagement-figures-visible". #369 and #370 both carried the block. The hand resolution kept both sides' copy. It is the only file that merge resolved by hand (`git show --cc 574ce04`). #370's own typecheck failed on that commit before it merged.

### What changes

One copy of the block is deleted. The two were identical, so nothing else moves: 15 lines removed, none added.

### Screenshots

Local `next dev` against one seeded database, signed in as the seeded admin, on `/admin/engagements/<id>/edit` for an engagement whose pending terms name nobody, on a roster of two. That is the case the duplicated block feeds. Before is `main` (`e54ed2e`); after is this branch, served the same way against the same database.

| Before (`main`): 500, build error | After: the page renders, attribution panel offers both people on the roster |
|---|---|
| ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/edit-page-duplicate-roster/docs/pr/edit-page-duplicate-roster/before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/edit-page-duplicate-roster/docs/pr/edit-page-duplicate-roster/after.png) |

- Server log and CI error: [before.txt](before.txt).
- The after page's text: [after-page.txt](after-page.txt).
- How the data was made: [seed.test.ts.txt](seed.test.ts.txt).
  - Three users and their sessions were inserted directly.
  - One hourly engagement was composed through the real `composeEngagement`. Next's request APIs, the auth stub, email and the CRM were mocked, as in the integration tests.
  - Then the engagement's roster was set to two people, and its terms' `talent_user_id` was cleared.

### Proof

[suites.txt](suites.txt): typecheck clean with every guard, unit 67/67, integration 177/177 on a fresh migrated database.

### Regression

No new test. `tsc` is the guard for this kind of break, and it caught it: #370's own `typecheck` failed on `574ce04`, and `main`'s failed on `e54ed2e`. The gap was merging with that check red. Requiring `typecheck` and `integration` before a PR can merge would close that gap, but that is a repository setting, not code.

### Not in this PR

`main`'s integration run also failed once, on "the migration gives an existing engagement version 1 of its terms, once" (`tests/integration/engagement-terms.test.ts`), with a foreign key error on `engagement_terms_project_id_fkey`. The same tree passed integration on #370, so the failure is intermittent. The likely cause is not proven. The test runs `0063`'s backfill `INSERT ... SELECT FROM projects` across the whole shared test database while `node --test` runs the other files in parallel, so a project another file deletes during the statement would break the key. It passed 177/177 here.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
