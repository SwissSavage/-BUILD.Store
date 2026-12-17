## Peer coverage counts as the bonus going out: pin it with a test

Follow-up to #375. Jamar answered the question that PR asked: a contract whose margin went to peer coverage counts as released, even when none of it went to the Builder. This commit was pushed to #375's branch after #375 had merged, so it never reached `main`. This PR carries it on its own, cherry-picked onto `main` (`8467255`).

### What changes

- **No behaviour change.** `scripts/one-hour-credits-report.ts` already left a contract off the list if it had any `peer_coverage` debit. The only change to the script is its header, which now records Jamar's answer and the date, the way the other money decisions are recorded.
- **`tests/integration/one-hour-credits-report.test.ts`** gains a contract whose whole margin went to peer coverage, with no `bonus_release` debit, and checks it is not listed. Before, the only released contract in the test had both debits, so either one alone kept it off and the rule could lose `peer_coverage` without any test failing. A test comment that called peer coverage "not the Builder's money" is reworded, since it read as the opposite of the decision.
- **`docs/pr/one-hour-credits-list/`** (the evidence for #375): the open question is removed, the answer recorded, and the mutation count moves from 11 to 12 of 13 caught.

### Before and after

There is no UI change. The visual proof is the mutation that #375's evidence listed as not caught: count only `bonus_release` as a release and drop `peer_coverage`.

| Before: `main` | After: this branch |
|---|---|
| ![before](mutation-before.png) | ![after](mutation-after.png) |

On `main` the mutated script passes its tests. On this branch the same mutation fails them, and the failure names the contract that would wrongly appear: `Peer covered on one hour`.

### Proof

- **Local simulation** ([proof.txt](proof.txt)), each run on its own fresh database with 75 migrations:
  - `main` as shipped: 3/3 pass.
  - `main` with the mutation: 3/3 pass. The gap.
  - This branch as committed: 3/3 pass.
  - This branch with the same mutation: 1 fails. Caught.
  - This branch's test against `main`'s unchanged script: 3/3 pass, so the report behaves exactly as it did. The only difference in the script is comment lines.
- **Suites** ([suites.txt](suites.txt)), fresh database with 75 migrations: integration 159/159, unit 58/58, `npm run typecheck` clean.

### Not verified

- **What the report lists on production.** Unchanged from #375: nobody here can reach the production database, and the script has not been run against it.
- **The "not exactly one Builder" refusal** is in the code but still not exercised by a test.
- **Dropping `READ ONLY` from `main()`** is still not caught by a test. It fails closed at run time, because `build()` refuses to run outside a read-only transaction.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
