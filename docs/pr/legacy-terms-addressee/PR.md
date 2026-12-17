## Terms are addressed from the record, never from the roster

Bayu's review comment on #365 (`src/lib/engagement-terms.ts:190`): when a terms row names nobody, the one-person roster fallback let whoever is on the engagement *now* accept it. If Builder A was offered an amendment and then replaced by B, B could accept A's amendment. Migration 0068 made the same assumption.

### What changed

- **A row that names nobody is nobody's to decide.** `termsAddressee(terms)` returns the row's `talentUserId` and nothing else. A roster of one no longer counts. Accept, decline and the panel all refuse with: "These terms do not name the Builder they are for, so nobody can accept or decline them yet. An admin has to say who they were offered to first."
- **Edits are refused too.** Saving the edit form over a row that names nobody would send a change to nobody, so it is refused with what to do instead. Nothing is written.
- **An admin can record who the terms were for.** On `/admin/engagements/[id]/edit`, under "Who these terms are for", an admin picks someone on the roster and gives a reason (10 characters minimum). The update is guarded: the row must be pending, belong to this engagement and still name nobody. The project row is locked while it runs. It writes an audit entry (`attributedBy: "admin"`, with the reason) and notifies that Builder. Only after this can they decide.
- **Migration 0070** re-addresses **pending** rows from the record:
  - The record is the compose audit entry's `talentUserId`, checked against who decided the earlier versions.
  - If they agree, or if no compose entry exists and exactly one person decided, that person is the addressee.
  - Anything uncertain stays null, and so stays locked until an admin attributes it.
  - Decided rows are untouched. It only writes users that exist, and running it again changes nothing.

### Screenshots

Local `next dev` against a migrated database. The data was made with the real compose, decide and edit actions. Ozy accepted "Brand refresh" and was offered an amendment (version 2). That row then lost its addressee, and nothing on record says who it was for. Bea replaced Ozy on the engagement. Before is `main` (`83c1818`); after is this branch.

| Screen | Before | After |
|---|---|---|
| Bea, the replacement, on the review screen | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/replacement-review-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/replacement-review-after.png) |
| Bea on the engagement | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/replacement-panel-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/replacement-panel-after.png) |
| Admin edit page | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/admin-edit-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/admin-edit-after.png) |

Before, Bea is told "Amended terms are waiting on you" and is offered **Accept the amended terms** on terms offered to Ozy. After, she is told nobody can decide them yet, and the admin page asks who they were for.

### Proof

- **Before** ([before.txt](before.txt)): the new tests run against unchanged `main`. 5 fail, including the replacement case, where B accepts A's amendment (`actual: true`).
  - The two migration tests pass there too, because they run the migration SQL files directly. One of those files, 0070, is new in this PR.
- **After** ([after.txt](after.txt)): 11/11 addressee integration tests and 10/10 unit tests pass.
- **Suites** ([suites.txt](suites.txt)): integration 145/145, unit 55/55, `npm run typecheck` clean (every guard). Run on a fresh database migrated with all 76 migrations, 0070 included.
- **Mutations** ([mutations.txt](mutations.txt)): 9 deliberate breaks, every one caught. They include:
  - putting the roster-of-one fallback back;
  - letting attribution re-address a named or decided row, pick someone off the engagement, or skip the reason;
  - three ways of making 0070 trust the wrong evidence;
  - letting an edit fall back to the roster.

### Review of 2026-12-17: what changed

SwissSavage's review raised two problems and one naming issue. All three are fixed in `b87a1cf`, and each fix is pinned by a test that fails on the reviewed commit.

1. **0070 no longer blanks a name.** The UPDATE wrote whatever the record resolved to, NULL included (`IS DISTINCT FROM NULL`). The compose audit entry is written *after* the compose transaction, so a terms row whose audit write failed had a correct name and no record, and 0070 would have wiped it. Now a row only changes when the record names a user that exists (`AND EXISTS (SELECT 1 FROM users u WHERE u.id = r.addressee)`). Without that, the row is left as it is.
2. **Terms that could not be read are their own case.** `engagementPanelView` treated `terms === null` as `{ talentUserId: null }`, so a failed read told a lone Builder the terms "do not say yet which Builder" they are for. Only `composeEngagement` sets `engagement_state`, inside the same transaction as the terms insert, so on the project page null terms mean the read failed. The panel now says exactly that, shows no pay, and offers no decision.
3. **Attribution has its own audit action**, `contract.terms_attributed` ("Terms attributed to the Builder they were offered to"), instead of reusing `project.member_assigned`.

| Screen | Before (`af08d13`, as reviewed) | After (`b87a1cf`) |
|---|---|---|
| Ozy, terms composed for him whose compose audit entry was lost, after 0070 | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/review/review-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/review/review-after.png) |
| Ozy, engagement whose terms could not be read | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/review/panel-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/review/panel-after.png) |
| Admin audit log after an attribution | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/review/audit-before.png) | ![](https://github.com/SwissSavage/-BUILD.Store/raw/fix/legacy-terms-addressee/docs/pr/legacy-terms-addressee/review/audit-after.png) |

Before, 0070 blanked Ozy's name and locked his terms; the failed read told him the terms name nobody; attribution was logged as a member assignment. After, he can decide on his own terms, the failed read says to reload, and the log names the attribution.

**Proof**

- [review/before.txt](review/before.txt): the new tests run against the reviewed commit. Two integration failures (0070 blanked a named row, `actual: null`; attribution logged as `project.member_assigned`) and one unit failure (the lone-Builder message above).
- [review/mutations.txt](review/mutations.txt): 6 deliberate breaks, 6 caught. They include dropping the `EXISTS` guard, weakening it to `r.addressee IS NOT NULL`, letting 0070 fill only blanks, folding the unreadable case back in, and logging attribution under the old action.
- [review/suites.txt](review/suites.txt): integration 163/163, unit 59/59, `npm run typecheck` clean (every guard), on a fresh database migrated with all 76 migrations.

**What never-blank leaves behind.** A pending row that already has a name, with no compose entry and no single earlier decider, keeps that name. Most of those are correct (the compose write failed after the transaction). The exception: a row that 0068 named from a roster of one, where that one person was a replacement. 0070 cannot tell those apart, and `attributeEngagementTerms` only acts on rows that name nobody, so an admin cannot correct one from the edit page today. [review/unvouched-count.sql](review/unvouched-count.sql) is a read-only count of both kinds (named but unvouched, and blank and locked). It needs to be run against production before anyone can say whether this matters. Locally it reports `0|1` before and `1|0` after on the screenshot data.

### Not verified

What 0070 will do to production rows. The sandbox cannot reach the production database, so how many pending rows it will name, how many it will leave locked for an admin, and how many keep a name nothing on record confirms, is unknown until it runs or until `review/unvouched-count.sql` is run there. Uncertain blank rows stay locked; no row is blanked and none are guessed.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
