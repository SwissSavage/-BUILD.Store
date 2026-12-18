## What this fixes

The residual from #369. A pending terms row that keeps a name nothing on record vouches for could not be corrected from the edit page, because `attributeEngagementTerms` only acted on rows that name nobody. Jamar, merging #385: "Relax that guard so an admin can re-address a pending row that already names someone, with a reason, same audit entry."

## What changed

**`attributeEngagementTerms`** now re-addresses a pending row that names someone, under every rule it already had: admin only, pending only, this engagement, the new addressee on the engagement now, and a reason of at least ten characters.

- **Same audit entry.** `contract.terms_attributed`, whose `before.talentUserId` now carries the name it replaced (null for a row that named nobody, as before).
- **Guarded on what the form showed.** The form sends the addressee it displayed (`currentTalentUserId`), and the update only applies if the row still names exactly that. A second click, or a tab opened before someone else changed the row, finds a different addressee and changes nothing, so a re-address cannot undo a correction it never saw. A form that sends nothing is treated as having shown nobody.
- **Naming the person already named is refused** rather than logged as a change.
- The new addressee is told the terms are waiting, as on attribution. The decision is recorded in the function's header.

**The edit page** shows the panel for any pending row, not only a blank one.

- Blank row: the amber panel, open, unchanged. Nothing moves until it is answered.
- Named row: a closed line, "Who these terms are for: Ozy B. Change". A named row is the normal state, so the correction does not read as a warning.
- Named row, nobody else on the engagement: no form, and the panel says what to do instead. This is the exact case #369 described (a replacement alone on the roster), and re-addressing cannot help there: the person the offer was made to has left, and only people on the engagement can be chosen. The panel says to compose new terms for whoever is doing the work.

## Before and after

Local `next dev` against a migrated database, seeded with the real compose action ([seed.test.ts.txt](seed.test.ts.txt)). Before is `main` (`2d43159`); after is this branch. Same data on both sides.

The branch has since been rebased onto current `main` (`b473170`, after #383, #378, #388 and #386). None of those commits touch the files this PR changes, so the screenshots, taken on `2d43159`, still show what the change does; the test suites were rerun on the rebased tree (below).

| | Before | After |
|---|---|---|
| Named row, Ozy and Bea on the engagement | ![](before-named.png) | ![](after-named.png) |
| Opened | no panel | ![](after-named-open.png) |
| Bea chosen, reason given | no panel | ![](after-named-filled.png) |
| Submitted | no panel | ![](after-named-done.png) |
| Named row, Bea alone on the engagement | ![](before-alone.png) | ![](after-alone-open.png) |
| Row naming nobody (unchanged) | ![](before-blank.png) | ![](after-blank.png) |

The submit in the after column went through the real action. [db-after.txt](db-after.txt) is the database afterwards: the row names `u_bea`, one `contract.terms_attributed` entry with `before` `u_ozy`, `after` `u_bea`, `attributedBy` `admin` and the reason, and one "Terms waiting on you" notification, to Bea.

## Regression tests

`tests/integration/engagement-terms-talent.test.ts`:

- **Changed:** `an admin cannot re-address terms that already name a Builder, or terms already decided` pinned the rule this reverses, so it is replaced.
- **New:** `an admin re-addresses pending terms that already name a Builder, on the record, and only the new addressee can decide`. Covers the Builder refusal, the reason, the roster and the same-person checks, the audit entry, the notification, and that A can no longer decide while B can.
- **New:** `a stale or repeated re-address changes nothing, and decided terms cannot be re-addressed`.
- **Changed:** in `an admin attributes terms that name nobody...`, a second click is still refused. It now fails because the row is no longer what that form was shown, and the test asserts that reason.

[mutations.txt](mutations.txt): six mutations of the action, each caught. They cover the old rule restored, the stale-form guard removed, the audit `before` dropped, the same-person check removed, the roster check removed, and decided rows made re-addressable.

## Verification

- [suites.txt](suites.txt): `npm run typecheck` clean (every guard), unit and integration on a fresh database migrated with all 76 migrations. After the rebase onto `b473170`: typecheck clean, unit 67/67, integration 184/184 twice.

## Not verified, and two questions

`review/unvouched-count.sql` reports zero in production, per Jamar, so no live row is waiting on this. The path exists; nothing has used it outside this local run.

1. **The Builder the terms are taken from is not told.** Their "Terms waiting on you" notification stays, and opening it shows terms they can no longer decide. Should they get a note that the terms were re-addressed?
2. **There is still no way to un-name a row.** In the replacement-alone case above, the row names the replacement, so the replacement can still accept terms that were offered to someone else. Clearing the name, which would lock the row the way a blank row is locked, was not added because it was not asked for.
