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

### Not verified

What 0070 will do to production rows. The sandbox cannot reach the production database, so how many pending rows it will name, and how many it will leave locked for an admin, is unknown until it runs. Uncertain rows stay locked; none are guessed.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
