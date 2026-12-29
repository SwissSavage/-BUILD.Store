## What this fixes

What is left of #358 after #390. The client half was fixed there: the nudge now sends the previewed email. On the member half, two things on the reviews page were still not true.

**The nudge went to people who had already answered.** The page says "everyone still owing a review gets a notification". The action sent it to everybody on the engagement except the person being reviewed, so somebody who had submitted was told "Your review of Ozy B. on this engagement is still open."

**The page described the notification without showing it.** An admin could not read the words before sending them.

## What changed

- **`src/lib/review-nudges.ts` holds the words and the recipients.** The nudge actions send from it and the reviews page previews from it, so one cannot change without the other.
- **The peer nudge reaches only people who have not reviewed that Builder.** If everyone has, the action refuses and says so, and the panel does not offer the button.
- **The engagement rating nudge stops once the rating is in.** There is one rating per engagement, so after any admin gives it, "your rating is still open" is false for all of them.
- **The page shows each notice as it would be sent now**, with how many people it reaches. Counts and not names: on a small engagement, naming who is outstanding tells the person being reviewed who has answered.
- **A voided review counts as answered.** Submitting again revises the same row and leaves it voided, so chasing its author would ask for something they cannot give.

The client email and its wording are unchanged. The notices' wording is unchanged too; it only moved.

Closes #358.

## Before and after, in the running app

Local `next dev`, one database per side, seeded the same: a completed contract with an open round. Ozy has been reviewed by Ada and Rae but not Rob. Rae has been reviewed by everyone. Ada then presses **Nudge** beside Ozy.

| | Before (`fe575c6`) | After |
|---|---|---|
| Rae's notifications. Rae has already reviewed Ozy | ![](before-rae-notifications.png) | ![](after-rae-notifications.png) |
| Rob's notifications. Rob has not | ![](before-rob-notifications.png) | ![](after-rob-notifications.png) |
| What the page says a member is sent | ![](before-goes-out.png) | ![](after-goes-out.png) |
| Outstanding. Nobody owes Rae a review | ![](before-outstanding.png) | ![](after-outstanding.png) |

Before, that one press notified Ada, Rae and Rob. After, it notified Rob.

## The tests

`tests/integration/review-nudges.test.ts` presses the real actions against a real Postgres, renders the real reviews page, and compares the two. The session and the mailer are stubbed.

1. The peer nudge reaches only the people who still owe that review, in the words and the number the page previewed, and sends no email.
2. Once everyone has reviewed a Builder there is no button, no preview, and the action refuses. One of those reviews is voided.
3. The engagement rating nudge matches its preview and stops once the rating is in.
4. Peer and client nudges send nothing before the round is open.
5. The client nudge sends the previewed email word for word, apart from the token on the link, and that token resolves.
6. **Delivery failure:** when the mail server refuses the client's address, the admin gets the error, nothing is logged as sent, and the page lists the request under "did not arrive" with the reason.

Each of these breaks was applied to the source, the file run, and the source restored ([mutations.txt](mutations.txt)):

| | Break | Failing |
|---|---|---|
| M0 | the actions, panel and page as they are on main | 3/6 |
| M1 | people who already answered are nudged again | 3/6 |
| M2 | a voided review counts as unanswered | 1/6 |
| M3 | the action words the peer notice itself | 1/6 |
| M4 | the rating nudge goes out after the rating is in | 1/6 |
| M5 | the panel offers Nudge when nobody owes a review | 2/6 |
| M6 | the preview overcounts who it reaches | 3/6 |
| M7 | peer notices are emailed as well | 1/6 |
| M8 | nudges ignore whether the round is open | 1/6 |
| M9 | the client link loses its token | 1/6 |
| M10 | the client email is not the previewed one | 1/6 |
| M11 | a refused client email is swallowed | 1/6 |
| M12 | a refused client email is recorded as sent | 1/6 |

## Checks

[suites.txt](suites.txt): `npm run typecheck` clean, unit 75/75, integration 193/193 on Node 22 and Node 24.

`next build` was not run locally. No real email was sent: the client cases use the stubbed mailer.

## Noticed, not changed

**The Nudge on an admin's "ran it" row asks for something else.** The row counts reviews of how that admin ran the engagement, but its button sends the engagement rating notice to every admin. Nothing chases people for the missing reviews of an admin. The page now shows what that button sends, but whether the row should have its own nudge is a decision for Jamar.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
