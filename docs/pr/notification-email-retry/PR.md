## What this fixes

When a member's notification email failed to send, the failure was logged and nothing tried again. The notice stayed in the app, so a member who did not open the app never heard that a change was requested, that a contract was waiting on their signature, or that something was due today.

## What changed

- **A notice remembers that its email is owed.** `notifications.email_retry_at` (migration 0071) is set in the same insert as the notice, so an email interrupted before it was sent is owed too. It is cleared once the email is sent, or once it should not be.
- **Failed emails are tried again after 15 minutes**, in the background, then at growing gaps of up to 12 hours. The daily sweep also tries them, and so does the server when it starts, because the 15-minute timer ends with the process and every push to main replaces it.
- **Each try goes by the member's settings at that moment.** Turned email off since: dropped for good. Changed address: sent to the new one.
- **One email, not two.** Each send claims its row first, so the timer, the sweep and a second server cannot send the same one.
- **An email that is late says so**: "We wrote this on 24 December at 17:35 UTC and it was delayed. Things may have changed since, so check the app for where they stand now."
- **The action no longer waits on a dead mail server for every recipient.** After three failures in a row the rest are left for the retry.

Some emails are dropped rather than sent late. The notice stays in the app:

| Dropped when | Why |
|---|---|
| the member has read the notice in the app | they know |
| a newer notice of the same kind is about the same contract | "You're on the team" must not land after the "On hold" that took it back |
| it says "Due today" and that day is over | it is no longer true |
| it is more than a week old | the server logs `NOTIFY_EMAIL_GAVE_UP` |

Closes #356.

## Before and after, in the running app

A local mail server is switched off. Ada, an admin, sends Mia's and Oli's press kits back for changes. Oli turns notification email off. The mail server is switched back on. Then nobody does anything for 15 real minutes; no clock or row was changed.

| | Before (`fe575c6`) | After (production build) |
|---|---|---|
| What the mail server received, 15 minutes later | ![](before-mailbox.png) | ![](after-mailbox.png) |
| After the daily sweep has also run, twice | ![](before-mailbox-after-sweep.png) | ![](after-mailbox-after-sweep.png) |
| Mia's notifications in the app. The change request stands either way | ![](before-mia-notifications.png) | ![](after-mia-notifications.png) |
| The email Mia gets | None | ![](after-email.png) |

The same again, but the app is stopped while it still owes both emails, and started again:

![](restart-mailbox.png)

The steps and times are in [steps.txt](steps.txt).

## The tests

`tests/integration/notification-email-retry.test.ts` runs the real writer, the real "send back" action, the real sweep route and the real startup hook against a real Postgres. The session, the sweep's other jobs and the mailer are stubbed.

1. A failed email is tried again 15 minutes later, without the daily sweep.
2. **Failure, then recovery:** mail server down, the change request still stands, and the sweep sends its email once the server is back, once.
3. The sweep still retries emails on a day when another of its jobs throws.
4. A failed recipient lookup leaves the email owed.
5. An interrupted email is still owed, and is left alone while a send may be running.
6. Opted out is dropped for good; a new address is used.
7. A notice already read is not emailed.
8. Two retries at the same moment send one email.
9. Admins, opted-out members and in-app-only kinds are never owed one.
10. Over a week old, or "Due today" from another day, is dropped.
11. A late email does not follow the newer one that took it back.
12. A newer in-app-only notice does not cancel an owed email.
13. A server that starts picks up what the last one owed.
14. With the server down, a run stops after three failures and everyone is still owed.
15. Waits grow up to 12 hours, and one bad address does not hold up the rest.

Each of these breaks was applied to a copy of the source and the file run ([mutations.txt](mutations.txt)):

| | Break | Failing |
|---|---|---|
| M0 | the writer and the sweep as they are on main | 14/15 |
| M1 | a new notice is not marked as owing an email | 15/15 |
| M2 | the member's email switch is ignored | 2/15 |
| M3 | admins are emailed | 1/15 |
| M4 | a failed lookup counts as not wanted | 1/15 |
| M5 | a send does not claim its row | 1/15 |
| M6 | a row someone else is sending counts as due | 1/15 |
| M7 | notices already read stay owed | 1/15 |
| M8 | no age limit | 1/15 |
| M9 | 'Due today' is sent on another day | 1/15 |
| M10 | a run never stops for a server that is down | 1/15 |
| M11 | no retry between daily sweeps | 1/15 |
| M12 | the daily sweep does not retry | 2/15 |
| M13 | the sweep retries last | 1/15 |
| M14 | a sent email stays owed | 4/15 |
| M15 | an opted-out member's email stays owed | 2/15 |
| M16 | waits do not grow with age | 1/15 |
| M17 | waits grow without a limit | 1/15 |
| M18 | an overtaken email is still sent | 1/15 |
| M19 | a newer notice of any kind cancels an email | 1/15 |
| M20 | notices sharing a list page cancel each other | 1/15 |
| M21 | a new process does not look for owed emails | 1/15 |
| M22 | a late email does not say so | 1/15 |
| M23 | an email sent on time says it is late | 1/15 |

## Checks

[suites.txt](suites.txt): `npm run typecheck` clean, unit 75/75, integration 202/202 on Node 22 and Node 24, and `next build` succeeds. No real email was sent.

## Worth knowing

- **Emails that failed before this ships are not sent.** Nothing recorded which ones failed, and guessing would email people who had opted out.
- **A duplicate is still possible in one case:** the mail server accepts an email and the app dies before recording it. The file header already chose that over losing one.
- **It covers member notifications only.** Review invitations, client emails and sign-in links are sent elsewhere and are unchanged.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
