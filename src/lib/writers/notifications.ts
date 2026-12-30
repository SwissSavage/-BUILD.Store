/**
 * Notification writer — the single place notifications get created.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-08-28)
 *
 * Eleven different action files each defined their own private
 * `pushNotification` helper, and every one of them appended to the
 * in-memory MOCK_NOTIFICATIONS array. Nineteen call sites total.
 *
 * That meant every notification the platform generated — new bid on
 * your RFP, milestone due, peer review requested, agreement expiring,
 * DM received — lived only inside one container process and vanished
 * on the next deploy. The bell icon was decorative.
 *
 * Consolidating to one writer means:
 *   - Notifications actually persist.
 *   - Adding a delivery channel later (email digest, push) is one
 *     edit here rather than eleven.
 *   - The index added in drizzle/0012 on (user_id, created_at DESC)
 *     finally gets used by a real query.
 * ─────────────────────────────────────────────────────────────
 *
 * Failure posture: notification delivery must NEVER break the action
 * that triggered it. If a member submits a bid and the admin notify
 * fails, the bid still stands. Every function here swallows its own
 * errors and falls back to the in-memory array so local dev without
 * Postgres keeps working.
 */
import { randomUUID } from "crypto";
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  or,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db/client";
import { notifications as notificationsTable, users } from "@/db/schema";
import { sendTransactionalEmail } from "@/lib/email";
import { composeNotificationEmail } from "@/lib/notification-email";
import { isEmailedTo, isEverEmailed } from "@/lib/notification-audience";
import type { Notification } from "@/lib/types";

/**
 * How long a failed or interrupted email waits before it is tried
 * again. It is also how long a send in progress keeps the row to
 * itself, so it has to be longer than the mailer can hang: nodemailer
 * gives up after two minutes connecting and ten of silence.
 */
const RETRY_AFTER_MS = 15 * 60_000;
/** Waits grow with the notice's age, up to this, so the daily sweep always finds it due. */
const LONGEST_WAIT_MS = 12 * 60 * 60_000;
/** A notice this old is not emailed any more. It stays in the app. */
const TOO_OLD_MS = 7 * 24 * 60 * 60_000;
/** Failures in a row that mean the mail server is down, not one address. */
const FAILURES_BEFORE_STOPPING = 3;
/** The most one retry run takes on. The rest are due for the next one. */
const RETRY_BATCH = 200;
/** Kinds whose words are only true on the day they were written ("Due today"). */
const SAME_DAY_KINDS: Notification["kind"][] = ["milestone_due_urgent"];

interface OwedEmail {
  id: string;
  userId: string;
  kind: Notification["kind"];
  title: string;
  body: string;
  href: string;
  createdAt: string;
  emailRetryAt: string | null;
}

/** What a new row's `email_retry_at` starts as: null for a kind that is never emailed. */
function emailOwedFrom(kind: Notification["kind"], now: number): string | null {
  return isEverEmailed(kind)
    ? new Date(now + RETRY_AFTER_MS).toISOString()
    : null;
}

/**
 * Where to email this row, or null if it should not be emailed.
 *
 * Two gates:
 *   1. the kind is emailed to this person. Members and admins have
 *      different lists, see notification-audience.ts
 *   2. the recipient has not turned notification email off
 *
 * Read just before each send, first try or retry, so a retry goes by
 * what the member wants now and to the address they have now. Throws
 * on a failed read: "could not look" is not "does not want it", and
 * treating them alike is how an email got lost (#356).
 */
async function emailRecipient(
  row: OwedEmail,
): Promise<{ email: string; name: string | null } | null> {
  if (!isEverEmailed(row.kind)) return null;
  const [user] = await db
    .select({
      email: users.email,
      firstName: users.firstName,
      handle: users.handle,
      isAdmin: users.isAdmin,
      emailNotificationsEnabled: users.emailNotificationsEnabled,
    })
    .from(users)
    .where(eq(users.id, row.userId))
    .limit(1);
  if (!user?.email || !user.emailNotificationsEnabled) return null;
  if (!isEmailedTo(row.kind, user)) return null;
  return { email: user.email, name: user.firstName ?? user.handle ?? null };
}

/**
 * Take a row for one send, by moving its next try into the future.
 * False means another run has it, or the member has just read it.
 */
async function claimEmail(row: OwedEmail): Promise<boolean> {
  if (!row.emailRetryAt) return false;
  const now = Date.now();
  const age = now - new Date(row.createdAt).getTime();
  const wait = Math.min(Math.max(age, RETRY_AFTER_MS), LONGEST_WAIT_MS);
  const claimed = await db
    .update(notificationsTable)
    .set({ emailRetryAt: new Date(now + wait).toISOString() })
    .where(
      and(
        eq(notificationsTable.id, row.id),
        eq(notificationsTable.emailRetryAt, row.emailRetryAt),
        isNull(notificationsTable.readAt),
      ),
    )
    .returning({ id: notificationsTable.id });
  return claimed.length > 0;
}

/**
 * Send the emailed copy for rows that owe one, and stamp `emailed_at`
 * once SMTP has accepted.
 *
 * ─────────────────────────────────────────────────────────────
 * FAILURE POSTURE (unchanged from the file header, extended)
 *
 * This is the second thing that must never break the first. A member
 * submits a timesheet, an admin requests a change, the notification
 * writes, and then SMTP is down — the change request still stands and
 * the bell still shows it. So every path here swallows and logs.
 *
 * `emailed_at` is stamped AFTER the send resolves, never before. A
 * crash between send and stamp re-sends on a retry, which is the
 * right way round: a duplicate email is a nuisance, a silently
 * swallowed change request is the bug this closes.
 *
 * A row that fails keeps its `email_retry_at`, so it is still owed and
 * retryNotificationEmails() picks it up (#356). Three failures in a
 * row stop the loop: the server is down, and each further try can hold
 * the caller for minutes. The rows not reached are still owed too.
 */
async function sendOwedEmails(
  rows: OwedEmail[],
  { late = false } = {},
): Promise<{ sent: number; notWanted: number; failed: number }> {
  const tally = { sent: 0, notWanted: 0, failed: 0 };
  let failuresInARow = 0;
  for (const row of rows) {
    if (!row.emailRetryAt) continue;
    try {
      const recipient = await emailRecipient(row);
      if (!recipient) {
        await db
          .update(notificationsTable)
          .set({ emailRetryAt: null })
          .where(eq(notificationsTable.id, row.id));
        tally.notWanted += 1;
        continue;
      }
      if (!(await claimEmail(row))) continue;
      const composed = composeNotificationEmail({
        recipientName: recipient.name,
        title: row.title,
        body: row.body,
        href: row.href,
        userId: row.userId,
        delayedSince: late ? row.createdAt : null,
      });
      await sendTransactionalEmail({
        to: recipient.email,
        subject: composed.subject,
        text: composed.text,
        html: composed.html,
      });
    } catch (err) {
      console.error(
        `NOTIFY_EMAIL_SEND_FAILED notification=${row.id} user=${row.userId} kind=${row.kind}`,
        err,
      );
      tally.failed += 1;
      failuresInARow += 1;
      if (failuresInARow >= FAILURES_BEFORE_STOPPING) break;
      continue;
    }
    failuresInARow = 0;
    tally.sent += 1;
    try {
      // One at a time, not once at the end: an interrupted run then
      // repeats at most the email it was on.
      await db
        .update(notificationsTable)
        .set({ emailedAt: new Date().toISOString(), emailRetryAt: null })
        .where(eq(notificationsTable.id, row.id));
    } catch (err) {
      // The member has the email, but the row still says it is owed,
      // so they may get it once more.
      console.error(`NOTIFY_EMAIL_RECEIPT_FAILED notification=${row.id}`, err);
    }
  }
  if (tally.failed > 0) retrySoon();
  return tally;
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Look again in 15 minutes, in the background, for as long as an email
 * is owed. A mail server is usually back within minutes, and the daily
 * sweep is a long wait, or for "Due today" too long a one.
 *
 * The timer dies with the process, so src/instrumentation.ts calls
 * retryEmailsInBackground() when the next one starts. Several timers,
 * or a timer and the sweep, cannot send one email twice: each send
 * claims its row.
 */
function retrySoon(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void retryEmailsInBackground();
  }, RETRY_AFTER_MS);
  // Never the reason a script or a test run stays alive.
  retryTimer.unref?.();
}

/** One retry run that never throws, and looks again later if it could not look now. */
export async function retryEmailsInBackground(): Promise<void> {
  try {
    await retryNotificationEmails();
  } catch (err) {
    console.error("NOTIFY_EMAIL_RETRY_FAILED", err);
    retrySoon();
  }
}

/**
 * Try again the emails that failed or were interrupted (#356). Run by
 * the daily sweep, by retrySoon() and when the server starts. Throws if
 * the database cannot be read; a failed send does not throw, and stays
 * owed.
 *
 * Dropped without sending, and still in the app: a notice the member
 * has read, one over a week old, one whose words were only true on the
 * day it was written, and one about a contract that a newer notice of
 * the same kind has overtaken. Without the last, "You're on the team"
 * could land after the "On hold" that took it back.
 */
export async function retryNotificationEmails(): Promise<{
  sent: number;
  failed: number;
  notWanted: number;
  alreadyRead: number;
  overtaken: number;
  expired: number;
  stillOwed: number;
}> {
  const now = Date.now();
  const due = lte(notificationsTable.emailRetryAt, new Date(now).toISOString());

  const read = await db
    .update(notificationsTable)
    .set({ emailRetryAt: null })
    .where(and(due, isNotNull(notificationsTable.readAt)))
    .returning({ id: notificationsTable.id });

  // Same kind, so the newer one is emailed too and the member still
  // hears. One contract's page, because a list page like /contracts is
  // shared by notices about different contracts.
  const newer = alias(notificationsTable, "newer");
  const overtaken = await db
    .update(notificationsTable)
    .set({ emailRetryAt: null })
    .where(
      and(
        due,
        like(notificationsTable.href, "/contracts/_%"),
        exists(
          db
            .select({ id: newer.id })
            .from(newer)
            .where(
              and(
                eq(newer.userId, notificationsTable.userId),
                eq(newer.kind, notificationsTable.kind),
                eq(newer.href, notificationsTable.href),
                gt(newer.createdAt, notificationsTable.createdAt),
              ),
            ),
        ),
      ),
    )
    .returning({ id: notificationsTable.id });

  const today = new Date(now).toISOString().slice(0, 10);
  const expired = await db
    .update(notificationsTable)
    .set({ emailRetryAt: null })
    .where(
      and(
        due,
        or(
          lt(notificationsTable.createdAt, new Date(now - TOO_OLD_MS).toISOString()),
          and(
            inArray(notificationsTable.kind, SAME_DAY_KINDS),
            lt(notificationsTable.createdAt, `${today}T00:00:00.000Z`),
          ),
        ),
      ),
    )
    .returning({
      id: notificationsTable.id,
      userId: notificationsTable.userId,
      kind: notificationsTable.kind,
    });
  for (const row of expired) {
    console.error(
      `NOTIFY_EMAIL_GAVE_UP notification=${row.id} user=${row.userId} kind=${row.kind}`,
    );
  }

  // Longest due first. A row that fails moves to the back, so a few bad
  // addresses cannot keep the rest from being tried.
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(due)
    .orderBy(asc(notificationsTable.emailRetryAt), asc(notificationsTable.createdAt))
    .limit(RETRY_BATCH);
  const tally = await sendOwedEmails(rows as OwedEmail[], { late: true });

  const stillOwed = await db.$count(
    notificationsTable,
    isNotNull(notificationsTable.emailRetryAt),
  );
  if (stillOwed > 0) retrySoon();

  return {
    ...tally,
    alreadyRead: read.length,
    overtaken: overtaken.length,
    expired: expired.length,
    stillOwed,
  };
}

export interface NotifyInput {
  userId: string;
  kind: Notification["kind"];
  title: string;
  body: string;
  href: string;
}

/**
 * Create one notification. Returns the row that was written (or the
 * in-memory stand-in when Postgres is unreachable).
 *
 * Callers should NOT await-and-throw on this — it's fire-and-continue
 * by design. See the failure posture note in the file header.
 */
export async function notify(input: NotifyInput): Promise<Notification> {
  const now = Date.now();
  const row = {
    id: `n_${randomUUID()}`,
    userId: input.userId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    href: input.href,
    createdAt: new Date(now).toISOString(),
    readAt: null,
    emailRetryAt: emailOwedFrom(input.kind, now),
  };

  try {
    await db.insert(notificationsTable).values(row);
  } catch (err) {
    // ─────────────────────────────────────────────────────────────
    // WHY THE FALLBACK IS GONE (2026-09-02)
    //
    // This used to push the row onto MOCK_NOTIFICATIONS and return as
    // if it had succeeded, with a bare catch that logged nothing. So a
    // notification that never reached Postgres looked delivered, showed
    // up for whoever happened to hit that container, and vanished on
    // restart.
    //
    // That is the exact failure the no-mock-fallback rule exists to
    // kill, and it sat on the path where Jamar reported never getting
    // notified about incoming proposals. A recipient with no users row,
    // or one connection blip, and the notification was gone silently.
    //
    // Now it is loud. The write still does not throw, because a failed
    // notification must not roll back the thing it is announcing, but
    // it is no longer invisible.
    // ─────────────────────────────────────────────────────────────
    console.error(
      `NOTIFY_WRITE_FAILED user=${row.userId} kind=${row.kind}`,
      err,
    );
    // The row never landed, so there is nothing to email about and
    // nothing to stamp a receipt on. Bail before the dispatcher.
    return row;
  }

  await sendOwedEmails([row]);

  return row;
}

/**
 * Fan out the same notification to several recipients — the common
 * "tell every admin" pattern.
 *
 * Inserts as one statement rather than N round-trips. A single admin
 * with a missing users row would fail the whole batch, so on error we
 * retry individually and let each one fall back on its own.
 */
export async function notifyMany(
  userIds: string[],
  input: Omit<NotifyInput, "userId">,
): Promise<void> {
  const unique = Array.from(new Set(userIds)).filter(Boolean);
  if (unique.length === 0) return;

  const now = Date.now();
  const rows = unique.map((userId) => ({
    id: `n_${randomUUID()}`,
    userId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    href: input.href,
    createdAt: new Date(now).toISOString(),
    readAt: null,
    emailRetryAt: emailOwedFrom(input.kind, now),
  }));

  try {
    await db.insert(notificationsTable).values(rows);
  } catch {
    // Batch failed — retry one at a time so a single bad recipient
    // doesn't silently drop notifications for everyone else. notify()
    // runs its own email dispatch, so this path must not fall through
    // to the batch dispatch below or every recipient gets two.
    for (const userId of unique) {
      await notify({ ...input, userId });
    }
    return;
  }

  // A kind nobody is emailed about costs nothing here. An emailed one
  // costs two small queries for each person, plus the send.
  await sendOwedEmails(rows);
}

/**
 * Tell every admin.
 *
 * Never throws, including when the admins cannot be read: this is
 * called after a lead has already been saved, and losing the notice
 * must not tell the person that their request failed.
 */
export async function notifyAdmins(input: Omit<NotifyInput, "userId">): Promise<void> {
  try {
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.isAdmin, true));
    await notifyMany(admins.map((a) => a.id), input);
  } catch (err) {
    console.error(`NOTIFY_ADMINS_FAILED kind=${input.kind}`, err);
  }
}
