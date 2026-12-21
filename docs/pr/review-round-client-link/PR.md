## What this adds

The integration test #357 asks for, and that #388 left owed: it follows the link a client is actually emailed through the feedback token check.

#388 fixed `openReviewRound` so each client contact gets their own token on the feedback link, and so a token that cannot be minted marks that recipient `failed` instead of `delivered`. Nothing exercised it, because until now there was no test touching `openReviewRound` at all. This adds `tests/integration/review-round-client-link.test.ts`, three tests against a real migrated Postgres:

1. **Each client contact is emailed their own link, and following it opens the questionnaire and takes an answer.** Opens a real round on a completed contract with two Builders, an admin, a local client contact and a HubSpot contact. Reads the link out of each email the mailer was handed, then:
   - members get `/projects/<id>/reviews`; each client gets `/contracts/<id>/feedback?token=…` with a token of their own;
   - the tokens on record are the ones in the emails, one per contact, and minting the second did not revoke the first;
   - every recipient is `delivered` and the gate is `open`;
   - each emailed link, opened on the real feedback page with no session, renders the questionnaire;
   - the same address without its token (what the email used to carry) and the token on another contract's address are both refused;
   - submitting through the real `submitCustomerFeedbackByLink` with the emailed token records the answer and spends the token, and the link then reads "already been used".
2. **A client link that cannot be minted marks that contact failed with the reason, sends them nothing, and keeps the round shut.** `issueFeedbackToken` is a pass-through that refuses one recipient. That contact gets no email, their row is `failed` with the error, the gate is `awaiting_delivery` waiting on exactly them, and the other contact's link still works.
3. **A client invitation the mail server refuses is recorded failed with its reason, and the round stays shut.** Every member is still reached.

Only the edges are stubbed: `next/headers`, `next/cache`, `next/navigation`, the session, the mailer (which records what it was asked to send), and HubSpot, which is answered at `fetch` so the real `contactEmailsForCompany` runs (see below). No source file changes.

Closes #357.

## Before and after, in the running app

Local `next dev` against a migrated database. Both sides seeded the same way: a completed contract, then the real `ensureReviewRound` and `openReviewRound` ([seed.test.ts.txt](seed.test.ts.txt)), with the mailer stub writing down what it was asked to send. The seed gives the client a second contact by module-mocking HubSpot, which works on Node 24, where the screenshots were taken; the test itself no longer does this (below). The screenshots follow the exact link Pat was sent, in a browser with no session, the way the client would. Before is `main` at `2d43159`, the last commit before #388; after is `main` today (`a9e3c6a`), which this branch adds only a test to.

| | Before (`2d43159`) | After (`a9e3c6a`) |
|---|---|---|
| What the round sent Pat, and what it recorded | ![](before-email.png) | ![](after-email.png) |
| Pat follows the emailed link | ![](before-pat-link.png) | ![](after-pat-link.png) |
| Pat answers through it | not reachable | ![](after-pat-filled.png) |
| Pat follows the same link again | not reachable | ![](after-pat-reopened.png) |

Before, the gate reports `open` and every row `delivered` while both client links land on "This link isn't valid", which is the harm #388 describes: reviewing starts on a round the client can never answer. [sent.txt](sent.txt) lists every email each round sent with its link. [db-after.txt](db-after.txt) is the database after Pat's submit: one `customer_feedback` row, Pat's token spent, Sam's still live and unrevoked. Page text for both sides is in [page-before.txt](page-before.txt) and [page-after.txt](page-after.txt).

## The test catches it

Each mutation applied to the real source, the new file run against a fresh migrated database, the source restored. Every one fails at least one test, with the same counts on Node 22 and Node 24 ([mutations.txt](mutations.txt)):

| | Mutation | Failing |
|---|---|---|
| M0 | `review-round-actions.ts` as it was before #388 | 2/3 |
| M1 | token minted but left off the client's URL | 2/3 |
| M2 | mint moved outside the `try`, so a failure escapes the pass | 1/3 |
| M3 | a failed send or mint still recorded `delivered` | 2/3 |
| M4 | recipient not passed to the mint (one shared link per contract) | 2/3 |
| M5 | `issueFeedbackToken` revokes every live link for the contract again | 1/3 |
| M6 | feedback page accepts any link without checking the token | 1/3 |
| M7 | the client is sent the members' reviews page | 2/3 |

On M0 the first assertions hit are `no token in https://fm.test/contracts/<id>/feedback` and `an email went out with no link behind it`.

## Checks

[suites.txt](suites.txt): `npm run typecheck` clean (every guard), unit 67/67, integration 187/187 twice on Node 22 and once on Node 24, on a fresh database migrated with all 76 migrations (184 on main plus these 3).

## The first CI run failed

The first push (`921ec13`) passed 187/187 twice locally and failed two of these tests in CI: the HubSpot contact never received an invitation. CI runs Node 22 and I had run Node 24. On Node 22 a module mock reaches static imports but not a dynamic `import()`, and `openReviewRound` loads crm-stub with `await import("@/lib/crm-stub")` inside the function. So the real `contactEmailsForCompany` ran with no HubSpot token, returned `[]`, and the second contact silently dropped out of the round. A probe on each version: a module that statically imports the mocked crm-stub gets the mock on 22 and 24; a function that dynamically imports it gets the real one on 22 and the mock on 24. The mailer and token mocks held because `openReviewRound` imports those statically.

The fix leaves crm-stub real: a placeholder `HUBSPOT_ACCESS_TOKEN` makes it call out, and a `fetch` stub answers its two HubSpot calls (the company's contact associations, then the batch read of their emails) and refuses anything else, which the first test asserts never happened. Nothing reaches the network. Reproduced the failure on Node 22 before the change; after it, the file, the mutations and the full suite pass on both versions.

The other test files that mock crm-stub reach it through static imports (`engagement-terms.test.ts` asserts on the deals its mock opens and passes in CI), so this does not affect them. It would affect any future test that mocks a module the code under test loads with `import()`, which passes on Node 24 and silently runs the real module on CI.

## Noticed, not changed

The questionnaire's "And how was it run?" copy in `contracts/[id]/feedback/page.tsx` carries an em-dash right after "handling changes", visible in the filled screenshot. It has been on `main` since 2026-11-23 and is outside this change, so it is left for a copy pass.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
