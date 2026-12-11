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
import { inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { notifications as notificationsTable, users } from "@/db/schema";
import { sendTransactionalEmail } from "@/lib/email";
import { composeNotificationEmail } from "@/lib/notification-email";
import { EMAILED_NOTIFICATION_KINDS, type Notification } from "@/lib/types";

/**
 * Recipients eligible for an emailed copy of `kind`.
 *
 * Three gates, all in the WHERE or applied right after it:
 *   1. the kind is on the allowlist (checked before we query at all)
 *   2. the recipient is not an admin — operational fan-out stays
 *      in-app, which is the whole premise of #323
 *   3. the recipient has not turned notification email off
 *
 * Returns an empty array on any read failure. An email we cannot
 * address is not worth failing the notification over.
 */
async function emailableRecipients(
  userIds: string[],
): Promise<Map<string, { email: string; name: string | null }>> {
  const out = new Map<string, { email: string; name: string | null }>();
  if (userIds.length === 0) return out;
  try {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        firstName: users.firstName,
        handle: users.handle,
        isAdmin: users.isAdmin,
        emailNotificationsEnabled: users.emailNotificationsEnabled,
      })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const row of rows) {
      if (row.isAdmin) continue;
      if (!row.emailNotificationsEnabled) continue;
      if (!row.email) continue;
      out.set(row.id, {
        email: row.email,
        name: row.firstName ?? row.handle ?? null,
      });
    }
  } catch (err) {
    console.error("NOTIFY_EMAIL_RECIPIENT_READ_FAILED", err);
  }
  return out;
}

/**
 * Send the emailed copy for rows whose kind is allowlisted, and stamp
 * `emailed_at` once SMTP has accepted.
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
 */
async function dispatchNotificationEmails(
  rows: { id: string; userId: string; kind: Notification["kind"]; title: string; body: string; href: string }[],
): Promise<void> {
  const eligible = rows.filter((r) => EMAILED_NOTIFICATION_KINDS.has(r.kind));
  if (eligible.length === 0) return;

  const recipients = await emailableRecipients(
    Array.from(new Set(eligible.map((r) => r.userId))),
  );
  if (recipients.size === 0) return;

  const sent: string[] = [];
  for (const row of eligible) {
    const recipient = recipients.get(row.userId);
    if (!recipient) continue;
    try {
      const composed = composeNotificationEmail({
        recipientName: recipient.name,
        title: row.title,
        body: row.body,
        href: row.href,
        userId: row.userId,
      });
      await sendTransactionalEmail({
        to: recipient.email,
        subject: composed.subject,
        text: composed.text,
        html: composed.html,
      });
      sent.push(row.id);
    } catch (err) {
      console.error(
        `NOTIFY_EMAIL_SEND_FAILED notification=${row.id} user=${row.userId} kind=${row.kind}`,
        err,
      );
    }
  }

  if (sent.length === 0) return;
  try {
    await db
      .update(notificationsTable)
      .set({ emailedAt: new Date().toISOString() })
      .where(inArray(notificationsTable.id, sent));
  } catch (err) {
    // The member has the email. Losing the receipt only risks a
    // duplicate on a replay, so it is logged and not retried.
    console.error("NOTIFY_EMAIL_RECEIPT_FAILED", err);
  }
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
  const row: Notification = {
    id: `n_${randomUUID()}`,
    userId: input.userId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    href: input.href,
    createdAt: new Date().toISOString(),
    readAt: null,
  };

  try {
    await db.insert(notificationsTable).values({
      id: row.id,
      userId: row.userId,
      kind: row.kind,
      title: row.title,
      body: row.body,
      href: row.href,
      createdAt: row.createdAt,
      readAt: null,
    });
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

  await dispatchNotificationEmails([row]);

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

  const now = new Date().toISOString();
  const rows = unique.map((userId) => ({
    id: `n_${randomUUID()}`,
    userId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    href: input.href,
    createdAt: now,
    readAt: null,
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

  // The usual caller here is a fan-out to every admin, and the
  // dispatcher drops admins on sight — so this is normally a no-op
  // that costs one indexed read. It stays wired because notifyMany
  // is not admin-only by contract, and a member fan-out that silently
  // skipped email would be the kind of split-brain this writer exists
  // to prevent.
  await dispatchNotificationEmails(rows);
}
