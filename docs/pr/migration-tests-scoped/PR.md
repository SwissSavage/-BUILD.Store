## Migration tests run their backfill over their own rows, not the whole shared database

`main`'s integration run failed once on "the migration gives an existing engagement version 1 of its terms, once" (`tests/integration/engagement-terms.test.ts`), with `engagement_terms_project_id_fkey` ([ci-main-log.txt](ci-main-log.txt)). The same tree passed integration on #370, so it is intermittent. This PR removes the cause, in that test and in the two others built the same way.

**Follows #382**, which made `main` build again and is merged (`e3fb79b`). This branch is rebased onto current `main` (`2d43159`, after #385) and carries only its own change.

### The cause

`node --test` runs the integration files in parallel against one database. Three tests ran a migration's backfill with `pool.query(sql)`. A backfill reads and writes every row of the table it names, so each one reached into rows other files were using at that moment:

| Test | Migration | What it did to other files' rows |
|---|---|---|
| `engagement-terms.test.ts` (test 48) | 0063 `INSERT INTO engagement_terms ... SELECT FROM projects` | Read a project another file then deleted, and failed on the foreign key: the CI failure. When it won the race instead, it left a terms row on that file's project, and that file's own cleanup delete was refused. |
| same test | 0064 `UPDATE engagement_terms ... FROM projects` | Set `client_rate` on any terms row without one, permanently. |
| `sow-gate.test.ts` | 0065 `UPDATE projects SET sow_waived_at` | Waived the SOW gate on any running contract in the database, permanently. |
| `ncnda-completion.test.ts` | 0067 `UPDATE agreements SET signed_at` | Dated any agreement with a completion entry, permanently. |

Only the first row has been seen to fail. The other three are the same exposure, found by reading every test that runs migration SQL. The fourth, `engagement-terms-talent.test.ts` (0068, 0070), already runs inside a transaction it rolls back and is not changed.

### What changes

- **`tests/integration/migration-scope.ts`**: `withMigrationScopedTo(pool, { projects: [ids] }, run)`.
  - It runs the migration's own SQL, unchanged, on its own connection inside a transaction. A temporary view over just the given ids stands in for each named table. An unqualified `"projects"` in the SQL resolves to that view, because the temporary schema is searched first. Inserts and foreign keys still go to the real tables.
  - The views are then dropped and the transaction committed, so the app's own connections see the result: `sow-gate` asserts through the real gate reader afterwards.
  - **It fails closed.** If a name does not resolve to the temporary view, it throws before any migration SQL runs, rather than running it against everything. It also refuses an empty scope.
- **The three tests** run their backfills through it, scoped to the rows each test made. Their assertions are unchanged.
- **`tests/integration/migration-scope.test.ts`**, the regression test, has four tests:
  - 0063 and 0065 run through the helper reach the test's own row, and leave a second matching row, standing in for another file's, exactly as it was;
  - the helper refuses to run when `search_path` puts `public` first;
  - the helper refuses an empty scope.

No application code changes. No migration changes.

### Screenshots

**CI, before and after.** The failing test's name and error are in the job log, which GitHub shows only when signed in: [ci-main-log.txt](ci-main-log.txt). The typecheck errors on `main` are the ones #382 fixed.

| Before: `main` `e54ed2e`, integration failed, `build-and-push` skipped | After: this branch `960a402`, typecheck and integration passed |
|---|---|
| ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/migration-tests-scoped/docs/pr/migration-tests-scoped/ci-main.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/migration-tests-scoped/docs/pr/migration-tests-scoped/ci-branch.png) |

The same tree as `main` passed integration on #370 (`574ce04`), which is what makes it intermittent: [ci-370-same-tree.png](https://github.com/SwissSavage/-BUILD.Store/raw/fix/migration-tests-scoped/docs/pr/migration-tests-scoped/ci-370-same-tree.png).

**Before and after, under load.** CI hits the race only some of the time, so [stress.ts.txt](stress.ts.txt) makes it happen often enough to measure:
- Test 48's backfill runs 200 times.
- Meanwhile, four neighbours each repeat what a real file's fixture and cleanup do: compose an engagement and its terms in one transaction, as `composeEngagement` does, then delete the terms, then the project.
- "main" is the test's code on `main`, `pool.query(insert)`. "this branch" imports the helper the tests now use.
- The load is far heavier than a suite run, which is why main's version fails most of the time here and only sometimes in CI.

![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/migration-tests-scoped/docs/pr/migration-tests-scoped/stress.png)

Raw output: [stress.txt](stress.txt).

### Proof

- [suites.txt](suites.txt):
  - typecheck clean;
  - unit 67/67;
  - integration 181/181 three times in a row, on a fresh migrated database: the 177 before, plus the 4 new.
- [mutations.txt](mutations.txt): 8 of 8 caught, each by the test meant to catch it.
  - **Helper:** no view, a view that lets every row through, the guard removed, an empty id list accepted.
  - **Migrations:** one break each in 0063, 0064, 0065 and 0067.
  - The migration mutations show that scoping did not stop the migration tests from testing the migrations.

### Not verified

- **No reliable reproduction in a real suite run.** The race was shown under the stress above, not by making a real suite run fail on demand. Three clean local runs, and a clean CI run once this is pushed, are consistent with the fix but cannot prove an intermittent failure is gone.
- **The 0064, 0065 and 0067 rows of the table.** They are shown by reading the SQL and by the helper test's untouched-row checks. None has been seen to break another file in CI.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
