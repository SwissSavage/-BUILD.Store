/**
 * Pure rules the Documenso webhook applies before it touches a row.
 *
 * Kept out of route.ts because a Next route file may only export its
 * handlers, and kept pure so the regression tests in
 * documenso-webhook-state.test.ts can hold them in place.
 */
import type { DocumensoWebhookEventType } from "@/lib/documenso";
import type { SignatureStatus } from "@/lib/types";

/**
 * Whether the DOCUMENT is complete, as opposed to one recipient having
 * signed it.
 *
 * normalizeEvent folds document.signed and recipient.completed into
 * "completed" because the invite path needs to know when one
 * particular recipient (the admin) has signed. Everywhere else that
 * fold was wrong: on a two-signer document the first signature
 * stamped the agreement or invoice as fully signed, filed it, and
 * told everyone, while the second signer had not signed anything.
 *
 * Documenso sends document.completed once every recipient has signed,
 * and reports status COMPLETED on the document itself. Either is
 * proof. A recipient-level event on its own is not.
 */
export function isDocumentCompleted(
  event: DocumensoWebhookEventType,
  target: { status?: string } | undefined,
): boolean {
  const canon = String(event).toUpperCase().replace(/[.:_-]/g, "");
  if (canon === "ENVELOPECOMPLETED" || canon === "DOCUMENTCOMPLETED") {
    return true;
  }
  return String(target?.status ?? "").toUpperCase() === "COMPLETED";
}

/**
 * Signature state only moves forward. Documenso retries deliveries and
 * does not promise order, so a late "viewed" can arrive after
 * "completed", and a replayed "completed" can arrive twice. Neither
 * may move a row backwards or stamp it again.
 */
export const STATUS_RANK: Record<SignatureStatus, number> = {
  pending: 0,
  sent: 1,
  viewed: 2,
  completed: 3,
  rejected: 3,
  voided: 3,
};
/**
 * The statuses a row may hold for `next` to move it forward: everything
 * ranked strictly below it. The write is guarded on this set rather
 * than on the one status the handler read, because Documenso can send
 * "viewed" and "completed" for the same document at nearly the same
 * moment. Guarded on the status read, the completion that lost the race
 * matched no row, was answered as a duplicate, and left a signed
 * document marked viewed. Guarded on "anything earlier", it still moves
 * the row, and a late "viewed" still cannot pull a completed one back.
 * (PR 341 review, 2026-12-11.)
 */
export function statusesBelow(next: SignatureStatus): SignatureStatus[] {
  return (Object.keys(STATUS_RANK) as SignatureStatus[]).filter(
    (s) => STATUS_RANK[s] < STATUS_RANK[next],
  );
}

export function advances(
  current: SignatureStatus | null | undefined,
  next: SignatureStatus,
): boolean {
  if (!current) return true;
  return STATUS_RANK[next] > STATUS_RANK[current];
}

/**
 * The same forward-only rule for a version row (a quote version or a
 * SOW version), whose column uses the version vocabulary. Signed,
 * declined and voided are all final. Shared so the quote and the SOW
 * cannot come to disagree about what "forward" means.
 */
export type VersionSignatureStatus =
  | "draft"
  | "sent"
  | "viewed"
  | "signed"
  | "declined"
  | "voided";

export const VERSION_STATUS_RANK: Record<VersionSignatureStatus, number> = {
  draft: 0,
  sent: 1,
  viewed: 2,
  signed: 3,
  declined: 3,
  voided: 3,
};

/** Statuses a version may hold for `next` to move it forward. */
export function versionStatusesBelow(
  next: VersionSignatureStatus,
): VersionSignatureStatus[] {
  return (Object.keys(VERSION_STATUS_RANK) as VersionSignatureStatus[]).filter(
    (s) => VERSION_STATUS_RANK[s] < VERSION_STATUS_RANK[next],
  );
}

/** The webhook's status, in the version vocabulary. */
export function versionStatusFor(next: SignatureStatus): VersionSignatureStatus {
  switch (next) {
    case "pending":
    case "sent":
      return "sent";
    case "viewed":
      return "viewed";
    case "completed":
      return "signed";
    case "rejected":
      return "declined";
    case "voided":
      return "voided";
  }
}

/**
 * When a document was completed, for a row's signedAt: the completion
 * time the payload carries, or `now` when it carries none or one that
 * does not parse. Documenso retries deliveries, so stamping the time
 * the webhook ran would date a signature to whichever retry got
 * through. A value that does not parse falls back rather than reaching
 * Postgres, where it would fail the write and set off another retry.
 */
export function completionTime(
  reported: string | null | undefined,
  now: string,
): string {
  const t = reported ? Date.parse(reported) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : now;
}
