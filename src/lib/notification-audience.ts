/**
 * Who gets a notification by email.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY ADMINS HAVE THEIR OWN LIST (2026-12-31)
 *
 * #351 kept every admin notice in the app, on the reasoning that the
 * operational fan-out would bury an inbox. That held until the first
 * client could answer a candidate deck, and the only sign of it was a
 * bell nobody was looking at. Jamar chose what crosses over: what a
 * client does, and what a new lead sends in. Both are somebody outside
 * the company waiting on an answer.
 *
 * Everything else an admin gets still stays in the app, including the
 * kinds a member would be emailed about. An admin has the queue open;
 * a member may not have the app open at all.
 * ─────────────────────────────────────────────────────────────
 *
 * Pure, so the writer and the tests read the same rule.
 */
import { EMAILED_NOTIFICATION_KINDS, type NotificationKind } from "@/lib/types";

export const ADMIN_EMAILED_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>([
  // A client did something.
  "candidate_deck_answered",
  "quote_approved",
  "quote_declined",
  // Somebody new is asking, applying or bidding.
  "landing_submission",
  "project_application",
]);

/** Is this kind ever emailed, to anyone? Decides if a new row owes one. */
export function isEverEmailed(kind: NotificationKind): boolean {
  return EMAILED_NOTIFICATION_KINDS.has(kind) || ADMIN_EMAILED_KINDS.has(kind);
}

/** Is this kind emailed to this person? Their own off switch comes after. */
export function isEmailedTo(kind: NotificationKind, person: { isAdmin: boolean }): boolean {
  return (person.isAdmin ? ADMIN_EMAILED_KINDS : EMAILED_NOTIFICATION_KINDS).has(kind);
}
