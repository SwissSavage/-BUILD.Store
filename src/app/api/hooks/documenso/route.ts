/**
 * Inbound webhook: Documenso envelope lifecycle events.
 *
 * Subscribe this URL in the Documenso admin at sign.afuturemodern.com
 * (Settings → Webhooks) to the envelope events FM cares about:
 * envelope.sent, envelope.opened, envelope.viewed, envelope.signed,
 * envelope.completed, envelope.rejected, envelope.cancelled,
 * recipient.completed.
 *
 * Authentication: self-hosted Documenso sends the webhook secret
 * itself, verbatim, in the X-Documenso-Secret header (older builds
 * used X-Documenso-Signature for the same value). It is a shared
 * secret, not a signature: nothing covers the body and there is no
 * timestamp. verifyWebhookSignature compares it in constant time.
 * Fails closed if DOCUMENSO_WEBHOOK_SECRET isn't configured or the
 * header doesn't match; better to reject unsigned traffic than to
 * trust whoever finds the URL. Because the header IS the secret, a
 * rejection logs only which headers arrived, never a value, a prefix
 * or a hash of one.
 *
 * State machine:
 *   - Route by envelope id. First try `invoices.documenso_envelope_id`;
 *     if that hits, advance the invoice's signature_status per event.
 *   - Otherwise try `agreements.documenso_envelope_id`; if that hits,
 *     advance the agreement.
 *   - Otherwise treat this as a first-time completion of a still-
 *     unrecorded agreement (LOI path — the send action doesn't create
 *     a row until we know it landed). On envelope.completed / signed,
 *     read metadata.userId + metadata.agreementType from the envelope
 *     and INSERT the Agreement row with provider="documenso".
 *
 * Event → signatureStatus mapping (across both document.* and
 * envelope.* naming):
 *   sent            → sent
 *   opened/viewed   → viewed
 *   signed/completed→ completed (+ signatureCompletedAt = now)
 *   rejected        → rejected
 *   cancelled       → voided
 *
 * All handled events emit an audit log entry with the right verb.
 * Unhandled event types acknowledge + log to console so Documenso
 * doesn't retry-storm the endpoint.
 */
import { NextResponse } from "next/server";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  agreements as agreementsTable,
  invoices as invoicesTable,
  inviteLinks as inviteLinksTable,
  users as usersTable,
  cooperativeQuotes as cooperativeQuotesTable,
  projects as projectsTable,
  sowVersions as sowVersionsTable,
  type SowRecipient,
} from "@/db/schema";
import { updateHubspotDealStage } from "@/lib/crm-stub";
import {
  verifyWebhookSignature,
  getPayloadTarget,
  getDocument,
  type DocumensoWebhookPayload,
  type DocumensoWebhookEventType,
} from "@/lib/documenso";
import { dispatchInviteEmail } from "@/lib/invite-email";
import { reportSignatureOnWithdrawnDocument } from "@/lib/quote-signature-document";
import { setQuoteVersionSignature } from "@/lib/quote-award";
import {
  advances,
  completionTime,
  isDocumentCompleted,
  statusesBelow,
} from "@/lib/documenso-webhook-state";
import { logAuditEvent } from "@/lib/writers/audit-log";
import {
  recordExecutedSow,
  fillInCountersignature,
  isAppDocument,
  recipientsOf,
  recordInboxDocument,
  storeSignedCopy,
  trackSowVersion,
} from "@/lib/sow-documents";
import { notify } from "@/lib/writers/notifications";
import { upsertCounterparty } from "@/lib/writers/counterparties";
import type {
  Agreement,
  AgreementType,
  AuditLogAction,
  Notification,
  SignatureStatus,
} from "@/lib/types";

// ────────────────────────────────────────────────────────────────
//  Signature-completion notification fanout
// ────────────────────────────────────────────────────────────────

/**
 * Fire an "agreement signed" notification to:
 *   - the signer (identified by agreement.userId when it maps to a
 *     real FM user id — the LOI path stores the userId here, NCNDA
 *     stores an "ncnda:<email>" label instead and gets skipped)
 *   - every admin flagged is_admin, so the ops team sees the signal
 *     in-app immediately without having to check the Documenso dash
 *
 * Best-effort. If the notification insert fails we don't roll back
 * the agreement — the audit log is the source of truth for the
 * signature event; the notification is just a UX ping.
 */
async function fanoutSignatureCompletedNotifications(input: {
  agreementId: string;
  agreementType: string;
  signerUserId: string | null;
  envelopeId: string;
}): Promise<void> {
  const { agreementId, agreementType, signerUserId, envelopeId } = input;
  const now = new Date().toISOString();

  const humanType = agreementType === "loi"
    ? "Talent Partner LOI"
    : agreementType === "ncnda"
      ? "NCNDA"
      : agreementType === "invoice"
        ? "Retroactive Receipt"
        : "Agreement";

  // Writer swap 2026-09-03. This pushed onto MOCK_NOTIFICATIONS, an
  // in-memory array, while the bell reads the notifications table. So
  // a member signed their LOI through Documenso, the envelope
  // completed, this fired, and neither they nor any admin was ever
  // told. The signal existed for the lifetime of one server process
  // and was read by nobody.
  //
  // notify() is fire-and-continue by design: a webhook that 500s
  // because a notification failed makes Documenso retry a signature
  // that was already filed correctly.
  // There is no /agreements page, and this link went there for every
  // signature, in the bell and in the email. Each audience goes where
  // its copy of the record actually lives (contract flow PR 5).
  const isInvoice = agreementType === "invoice";
  const isQuote = agreementType === "Client SOW" || agreementType === "Talent Engagement";
  const signerHref = isInvoice ? "/profile/invoices" : "/profile/edit/paperwork";
  const adminHref = isInvoice
    ? "/admin/receipts"
    : isQuote
      ? "/admin/cooperative-quotes"
      : "/admin/agreements";
  const push = (userId: string, title: string, body: string, href: string) =>
    notify({
      userId,
      kind: "agreement_signature_completed",
      title,
      body,
      href,
    });

  // Signer notification. Skip the ncnda:<email> label case — those
  // aren't FM users and there's nothing to ping in-app.
  if (signerUserId && !signerUserId.startsWith("ncnda:")) {
    push(
      signerUserId,
      `${humanType} fully signed`,
      `Your ${humanType} is now countersigned and filed in your agreements.`,
      signerHref,
    );
  }

  // Admin fanout.
  const admins = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.isAdmin, true));
  for (const admin of admins) {
    // Skip duplicate ping if the admin was also the signer.
    if (admin.id === signerUserId) continue;
    push(
      admin.id,
      `${humanType} signed by ${signerUserId ?? "counterparty"}`,
      `Envelope ${envelopeId} completed and filed as ${agreementId}.`,
      adminHref,
    );
  }
}

const DOCUMENSO_WEBHOOK_SECRET = process.env.DOCUMENSO_WEBHOOK_SECRET;

// ────────────────────────────────────────────────────────────────
//  Event normalization
// ────────────────────────────────────────────────────────────────

type NormalizedEvent =
  | "sent"
  | "viewed"
  | "completed"
  | "rejected"
  | "voided";

/**
 * Collapse the split document.* / envelope.* naming into one internal
 * event vocabulary. Returns null for events we don't route (e.g.
 * envelope.created — the send action already writes signature_status=
 * "sent" preemptively so we don't need to observe the create).
 */
function normalizeEvent(event: DocumensoWebhookEventType): NormalizedEvent | null {
  // Documenso ships event names in three casing conventions across
  // versions: dotted lowercase (envelope.sent / document.sent),
  // SCREAMING_CASE with underscores (DOCUMENT_SENT), and both prefixes.
  // Normalize by uppercasing + stripping punctuation, then match on a
  // single canonical string per FM verb.
  const canon = String(event).toUpperCase().replace(/[.:_-]/g, "");
  switch (canon) {
    case "ENVELOPESENT":
    case "DOCUMENTSENT":
      return "sent";
    case "ENVELOPEOPENED":
    case "ENVELOPEVIEWED":
    case "DOCUMENTOPENED":
    case "DOCUMENTVIEWED":
      return "viewed";
    case "ENVELOPESIGNED":
    case "ENVELOPECOMPLETED":
    case "DOCUMENTSIGNED":
    case "DOCUMENTCOMPLETED":
    case "RECIPIENTCOMPLETED":
      return "completed";
    case "ENVELOPEREJECTED":
    case "DOCUMENTREJECTED":
      return "rejected";
    case "ENVELOPECANCELLED":
    case "DOCUMENTCANCELLED":
      return "voided";
    default:
      return null;
  }
}

/** Map normalized event to the persisted signatureStatus column value. */
function statusForEvent(ev: NormalizedEvent): SignatureStatus {
  switch (ev) {
    case "sent": return "sent";
    case "viewed": return "viewed";
    case "completed": return "completed";
    case "rejected": return "rejected";
    case "voided": return "voided";
  }
}

/** Map normalized event to the audit-log verb. */
function auditVerbForEvent(ev: NormalizedEvent): AuditLogAction {
  switch (ev) {
    case "sent": return "document.signature_requested";
    case "viewed": return "document.signature_viewed";
    case "completed": return "document.signature_completed";
    case "rejected": return "document.signature_rejected";
    case "voided": return "document.signature_voided";
  }
}

// ────────────────────────────────────────────────────────────────
//  SOW attached to a contract (PR 3)
// ────────────────────────────────────────────────────────────────

/** The signers on a completion: the payload's, or a fresh read. */
async function completionRecipients(
  target: ReturnType<typeof getPayloadTarget>,
  envelopeId: string,
): Promise<SowRecipient[]> {
  const fromPayload = recipientsOf(target);
  if (fromPayload.length > 0) return fromPayload;
  try {
    return recipientsOf(await getDocument(envelopeId));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[documenso webhook] SOW ${envelopeId} completed with no recipients and the document read failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}

/**
 * Apply an event to the SOW version holding this document. A replayed
 * completion does not move the version, but it does fill in what the
 * first one could not: the signers and countersignature when they could
 * not be read, and the signed copy when it could not be fetched (PR 352
 * review). Neither is ever replaced once on the record.
 */
async function handleSowVersionEvent(input: {
  versionId: string;
  before: string;
  event: DocumensoWebhookEventType;
  normalized: NormalizedEvent;
  newStatus: SignatureStatus;
  target: ReturnType<typeof getPayloadTarget>;
  envelopeId: string;
  now: string;
}) {
  const { versionId, event, normalized, newStatus, target, envelopeId, now } = input;
  const recipients =
    newStatus === "completed"
      ? await completionRecipients(target, envelopeId)
      : recipientsOf(target);
  const moved = await trackSowVersion({
    versionId,
    next: newStatus,
    target,
    fetchedRecipients: recipients,
    now,
  });

  if (!moved) {
    let filledIn = false;
    let signedCopy: { stored: boolean; error: string | null } | null = null;
    if (newStatus === "completed") {
      filledIn = await fillInCountersignature(versionId, recipients, now);
      const [copy] = await db
        .select({ missing: sql<boolean>`${sowVersionsTable.pdfBase64} is null` })
        .from(sowVersionsTable)
        .where(
          and(
            eq(sowVersionsTable.id, versionId),
            eq(sowVersionsTable.signatureStatus, "signed"),
          ),
        )
        .limit(1);
      if (copy?.missing) signedCopy = await storeSignedCopy(versionId, envelopeId);
    }
    const deal =
      newStatus === "completed" ? await recordExecutedSow(versionId) : null;
    return NextResponse.json({
      received: true,
      handled: true,
      duplicate: true,
      targetKind: "sow_version",
      targetId: versionId,
      countersignatureFilledIn: filledIn,
      signedCopyStored: signedCopy?.stored ?? null,
      dealClosed: deal?.closed ?? false,
      dealSynced: deal?.synced ?? null,
      sowFiled: deal?.filed ?? false,
    });
  }

  await logAuditEvent({
    actorUserId: null,
    actorRoleSnapshot: "system",
    action: auditVerbForEvent(normalized),
    resourceKind: "sow_version",
    resourceId: versionId,
    before: { signatureStatus: input.before },
    after: { signatureStatus: moved, envelopeId },
    reason: `Documenso ${event} on SOW document ${envelopeId}.`,
  });
  let signedCopy: { stored: boolean; error: string | null } | null = null;
  if (moved === "signed") {
    signedCopy = await storeSignedCopy(versionId, envelopeId);
    if (signedCopy.stored) {
      await logAuditEvent({
        actorUserId: null,
        actorRoleSnapshot: "system",
        action: "sow.signed_copy_stored",
        resourceKind: "sow_version",
        resourceId: versionId,
        after: { envelopeId },
        reason: `Signed copy of SOW document ${envelopeId} stored on completion.`,
      });
    }
  }
  const deal = moved === "signed" ? await recordExecutedSow(versionId) : null;
  return NextResponse.json({
    received: true,
    handled: true,
    event,
    targetKind: "sow_version",
    targetId: versionId,
    status: moved,
    signedCopyStored: signedCopy?.stored ?? null,
    dealClosed: deal?.closed ?? false,
    dealSynced: deal?.synced ?? null,
    sowFiled: deal?.filed ?? false,
  });
}

// ────────────────────────────────────────────────────────────────
//  Quote signature document
// ────────────────────────────────────────────────────────────────

async function handleQuoteSignatureEvent(input: {
  quoteId: string;
  envelopeId: string;
  normalized: NormalizedEvent;
  event: DocumensoWebhookEventType;
}): Promise<NextResponse> {
  const { quoteId, envelopeId, normalized, event } = input;
  const now = new Date().toISOString();
  const [row] = await db
    .select({
      id: cooperativeQuotesTable.id,
      clientDisplayName: cooperativeQuotesTable.clientDisplayName,
      documentId: cooperativeQuotesTable.clientSignatureDocumensoId,
      documentStatus: cooperativeQuotesTable.clientSignatureDocumentStatus,
    })
    .from(cooperativeQuotesTable)
    .where(eq(cooperativeQuotesTable.id, quoteId))
    .limit(1);
  if (!row) {
    return NextResponse.json({
      received: true,
      handled: false,
      reason: `no quote ${quoteId}`,
    });
  }
  // The document must be the one this quote holds now. A quote that
  // was reopened and approved again has sent a second document, and
  // the first one must not sign the second approval.
  if (row.documentId !== envelopeId) {
    // eslint-disable-next-line no-console
    console.warn(
      `[documenso webhook] quote signature ${event} on ${envelopeId} does not match quote ${quoteId} (holds ${row.documentId ?? "none"}). Not recorded.`,
    );
    // Still not this quote's signature, but the client signed something:
    // a document withdrawn by a reopen, or one whose withdrawal failed.
    // Dropping it silently is how a real acceptance got lost.
    if (statusForEvent(normalized) === "completed") {
      await reportSignatureOnWithdrawnDocument({
        quoteId,
        clientDisplayName: row.clientDisplayName,
        documentId: envelopeId,
        heldDocumentId: row.documentId,
      });
    }
    return NextResponse.json({
      received: true,
      handled: false,
      reason: "envelope id does not match the quote's signature document",
    });
  }

  const next = statusForEvent(normalized);
  const current = row.documentStatus;
  const [moved] = advances(current, next)
    ? await db
        .update(cooperativeQuotesTable)
        .set({
          // statusForEvent never yields "pending", which the column
          // does not allow.
          clientSignatureDocumentStatus: next as Exclude<
            SignatureStatus,
            "pending"
          >,
          ...(next === "completed"
            ? { clientSignatureDocumentCompletedAt: now }
            : {}),
        })
        .where(
          and(
            eq(cooperativeQuotesTable.id, quoteId),
            eq(cooperativeQuotesTable.clientSignatureDocumensoId, envelopeId),
            or(
              isNull(cooperativeQuotesTable.clientSignatureDocumentStatus),
              inArray(
                cooperativeQuotesTable.clientSignatureDocumentStatus,
                statusesBelow(next) as Exclude<SignatureStatus, "pending">[],
              ),
            ),
          ),
        )
        .returning({ id: cooperativeQuotesTable.id })
    : [];
  if (!moved) {
    return NextResponse.json({
      received: true,
      handled: true,
      duplicate: true,
      targetKind: "cooperative_quote",
      targetId: quoteId,
      status: current,
    });
  }

  // The version the client signed carries the same state, so the
  // frozen record says whether it was signed, not only the live row.
  await setQuoteVersionSignature(db, quoteId, {
    signatureStatus:
      next === "completed"
        ? "signed"
        : next === "rejected"
          ? "declined"
          : next === "voided"
            ? "voided"
            : next === "viewed"
              ? "viewed"
              : "sent",
  });

  await logAuditEvent({
    actorUserId: null,
    actorRoleSnapshot: "system",
    action: auditVerbForEvent(normalized),
    resourceKind: "cooperative_quote",
    resourceId: quoteId,
    before: { clientSignatureDocumentStatus: current },
    after: {
      clientSignatureDocumentStatus: next,
      envelopeId,
      ...(next === "completed" ? { clientSignatureDocumentCompletedAt: now } : {}),
    },
    reason: `Quote signature document ${envelopeId} ${next} for quote ${quoteId}.`,
  });

  // Admins hear about the two outcomes that need someone to act: a
  // signed quote is ready for its SOW, a refused one needs a call.
  if (next === "completed" || next === "rejected" || next === "voided") {
    const title =
      next === "completed"
        ? `${row.clientDisplayName} signed their quote`
        : `${row.clientDisplayName} did not sign their quote`;
    const body =
      next === "completed"
        ? "The client's acceptance is signed. Prepare the SOW in Documenso."
        : `The signature document was ${next}. The approval stands unsigned until it is resent.`;
    const admins = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.isAdmin, true));
    for (const admin of admins) {
      notify({
        userId: admin.id,
        kind: "agreement_signature_completed",
        title,
        body,
        href: "/admin/cooperative-quotes",
      });
    }
  }

  return NextResponse.json({
    received: true,
    handled: true,
    event,
    targetKind: "cooperative_quote",
    targetId: quoteId,
    side: "signature",
    status: next,
  });
}

// ────────────────────────────────────────────────────────────────
//  Route
// ────────────────────────────────────────────────────────────────

/**
 * Largest body the webhook will read. A Documenso event is a few KB of
 * JSON; this leaves ample room while keeping a caller from making the
 * server buffer an arbitrarily large upload.
 */
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

/**
 * The event type as it may appear in a log line: letters, digits,
 * dots, dashes and underscores, else a placeholder. The body is
 * authenticated, but nothing from it beyond this is ever logged.
 */
function describeEventForLog(event: unknown): string {
  return typeof event === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(event)
    ? event
    : "(unrecognised event)";
}

/**
 * Which of the places an envelope id can live were present, and
 * whether each carried an id. Names and booleans only, never a value.
 */
function describeIdFields(payload: DocumensoWebhookPayload): string {
  const containers = ["envelope", "document", "data", "payload"] as const;
  return containers
    .map((key) => {
      const value = (payload as Record<string, unknown>)[key];
      if (value === null || typeof value !== "object") return `${key}:absent`;
      const id = (value as { id?: unknown }).id;
      return `${key}.id:${id == null || id === "" ? "absent" : "present"}`;
    })
    .join(",");
}

/**
 * Read the body once, stopping as soon as it passes `limit` bytes.
 * Returns null when it is too large. Content-Length is checked first as
 * a cheap early exit, but it is not trusted: a chunked body has none,
 * and a sender can understate it, so the stream is counted as well.
 */
async function readBodyWithinLimit(
  request: Request,
  limit: number,
): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request) {
  // Self-hosted Documenso sends the raw shared secret in
  // X-Documenso-Secret. Older/cloud versions used X-Documenso-Signature.
  // Check both for cross-version compat; the verifier treats the header
  // value as the shared secret in either case.
  const secretHeader =
    request.headers.get("X-Documenso-Secret") ??
    request.headers.get("X-Documenso-Signature");

  if (!DOCUMENSO_WEBHOOK_SECRET) {
    // eslint-disable-next-line no-console
    console.error(
      "[documenso webhook] DOCUMENSO_WEBHOOK_SECRET not set, rejecting unsigned request. " +
        "Set the secret in .env.local locally + Dokploy env in prod, and configure the same value on the Documenso side under Webhook settings.",
    );
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 503 },
    );
  }

  // Authenticate before reading the body, so an unauthenticated caller
  // cannot make the server buffer anything.
  const valid = await verifyWebhookSignature(secretHeader);
  if (!valid) {
    // The header value is the secret itself (or an attacker's guess at
    // it), so no part of it is logged, and neither is anything computed
    // from our secret. Header NAMES are enough to tell "Documenso sent
    // no secret header" from "it sent one that does not match", which
    // is what reconciling a misconfigured secret needs.
    const reason = secretHeader ? "secret mismatch" : "no secret header";
    const headerNames = [...request.headers.keys()].join(",");
    // eslint-disable-next-line no-console
    console.warn(
      `[documenso webhook] rejected: ${reason}. headers=[${headerNames}]`,
    );
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const rawBody = await readBodyWithinLimit(request, MAX_WEBHOOK_BODY_BYTES);
  if (rawBody === null) {
    // eslint-disable-next-line no-console
    console.warn(
      `[documenso webhook] rejected: body over ${MAX_WEBHOOK_BODY_BYTES} bytes.`,
    );
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  // No Content-Type check: nothing in this repo shows which one
  // Documenso sends, and refusing a real event over a header would stop
  // signing. Instead the body must parse as a JSON object, or it is
  // refused here rather than failing further down.
  let payload: DocumensoWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as DocumensoWebhookPayload;
  } catch {
    // The parser's message quotes the body, so it is not logged.
    // eslint-disable-next-line no-console
    console.error("[documenso webhook] rejected: body is not valid JSON.");
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    // eslint-disable-next-line no-console
    console.error("[documenso webhook] rejected: body is not a JSON object.");
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { event, recipient } = payload;
  const target = getPayloadTarget(payload);
  // Documenso ids are numeric on v2 documents; we store as string in
  // Postgres for consistency with the rest of the FM domain model.
  const envelopeId = target?.id != null ? String(target.id) : null;

  if (!envelopeId) {
    // Nothing to route to without an envelope id. Acknowledge so
    // Documenso does not retry, but say which id fields were there so
    // the accessor can be fixed from the deploy log. Only field NAMES
    // and present/absent are logged, never a value: the body carries
    // each recipient's signingUrl (a bearer link that signs as that
    // person), names and emails.
    // eslint-disable-next-line no-console
    console.warn(
      `[documenso webhook] ${describeEventForLog(event)} arrived without an envelope id, cannot route to a DB row. ` +
        `idFields=[${describeIdFields(payload)}]`,
    );
    if (!normalizeEvent(event)) {
      return NextResponse.json({ received: true, handled: false, event });
    }
    return NextResponse.json({ received: true, handled: false, reason: "no envelope id" });
  }

  // Always log for the audit trail, even events we don't route.
  // eslint-disable-next-line no-console
  console.log(
    `[documenso webhook] ${event} targetId=${envelopeId} recipient=${recipient?.email ?? "n/a"}`,
  );

  const normalized = normalizeEvent(event);
  if (!normalized) {
    return NextResponse.json({ received: true, handled: false, event });
  }

  const now = new Date().toISOString();
  const newStatus = statusForEvent(normalized);

  // 0. Invite countersign path. LOI envelopes generated by the invite
  //    flow carry externalId "invite:<code>". When the admin recipient
  //    completes their signature, we mint + send the branded invitee
  //    email (which contains the invitee-side signing URL). The invitee
  //    recipient's own completion event doesn't need action here — the
  //    ceremony flow drives from /invite/[code]/code onward.
  const externalIdRaw = String(target?.externalId ?? "").trim();
  if (externalIdRaw.startsWith("invite:") && normalized === "completed") {
    const inviteCode = externalIdRaw.slice("invite:".length);
    const [invite] = await db
      .select()
      .from(inviteLinksTable)
      .where(eq(inviteLinksTable.code, inviteCode))
      .limit(1);

    if (!invite) {
      console.warn(
        `[documenso webhook] invite:<code> event but no matching invite row for code=${inviteCode}. Envelope ${envelopeId} may be orphaned.`,
      );
      return NextResponse.json({
        received: true,
        handled: false,
        reason: "invite not found",
      });
    }

    // Self-hosted Documenso payloads don't reliably surface the
    // completing recipient at payload.recipient — it lives in
    // data.recipients as an array with per-recipient signingStatus.
    // Read that array (fall back to top-level recipient for older
    // payload shapes) and decide by INVITEE's status:
    //
    //   - Invitee status is COMPLETED  → invitee just signed (or is
    //     already done). Ceremony flow handles the rest. No email.
    //   - Invitee status is PENDING/WAITING → admin just countersigned
    //     (or event is spurious). If admin has completed and we haven't
    //     sent the invitee email yet, fire it.
    const payloadRecipients = (target?.recipients ?? []) as Array<{
      email?: string;
      signingStatus?: string;
      status?: string;
    }>;
    const inviteeInPayload = payloadRecipients.find(
      (r) => r.email?.toLowerCase() === invite.targetEmail.toLowerCase(),
    );
    const inviteeStatus = String(
      inviteeInPayload?.signingStatus ?? inviteeInPayload?.status ?? "",
    ).toUpperCase();
    const inviteeAlreadyCompleted =
      inviteeStatus === "COMPLETED" || inviteeStatus === "SIGNED";

    // Legacy shape fallback: top-level recipient with email matching invitee.
    const topLevelRecipientEmail =
      payload.recipient?.email?.toLowerCase() ?? "";
    const isInviteeCompletionByTopLevel =
      topLevelRecipientEmail === invite.targetEmail.toLowerCase();

    if (inviteeAlreadyCompleted || isInviteeCompletionByTopLevel) {
      console.log(
        `[documenso webhook] invite:${inviteCode} — invitee completed. No action (ceremony flow drives).`,
      );
      return NextResponse.json({
        received: true,
        handled: true,
        event,
        targetKind: "invite",
        note: "invitee completion — no action needed",
      });
    }

    // Invitee hasn't signed yet. This event must be the admin
    // countersign (or an intermediate event we don't care about).
    // Idempotent guard: if we already dispatched the invitee email,
    // skip so retries don't double-send.
    if (invite.inviteeEmailSentAt) {
      console.log(
        `[documenso webhook] invite:${inviteCode} — invitee email already dispatched at ${invite.inviteeEmailSentAt}. Skipping duplicate.`,
      );
      return NextResponse.json({
        received: true,
        handled: true,
        event,
        targetKind: "invite",
        note: "invitee email already sent",
      });
    }

    // Fetch the full doc to grab the invitee's signing URL, then fire
    // the branded FM invite email pointing at our own invite page
    // (invitee clicks through and lands on /sign which resolves back
    // to this same envelope via the stored documensoDocumentId).
    const docIdForFetch = invite.documensoDocumentId ?? envelopeId;
    let doc;
    try {
      doc = await getDocument(docIdForFetch);
    } catch (err) {
      console.error(
        `[documenso webhook] invite:${inviteCode} — getDocument failed for docId=${docIdForFetch}`,
        err,
      );
      return NextResponse.json({
        received: true,
        handled: false,
        reason: "documenso fetch failed",
      });
    }
    const inviteeRecipient = doc.recipients?.find(
      (r) => r.email?.toLowerCase() === invite.targetEmail.toLowerCase(),
    );
    if (!inviteeRecipient?.signingUrl) {
      console.warn(
        `[documenso webhook] invite:${inviteCode} — no invitee signing URL in doc ${docIdForFetch}.`,
      );
      return NextResponse.json({
        received: true,
        handled: false,
        reason: "no invitee signing URL",
      });
    }

    // Build the FM invite page URL for the branded email. The invite
    // page's /sign action resolves the invitee's Documenso URL from
    // the stored document id and redirects them into it — so the
    // invitee sees FM chrome first, then signs an already-countersigned
    // LOI.
    const originBase = (
      process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ""
    ).replace(/\/$/, "");
    const fmInviteUrl = `${originBase}/invite/${invite.code}`;

    try {
      await dispatchInviteEmail({
        targetEmail: invite.targetEmail,
        targetName: invite.targetName,
        targetTier: invite.targetTier,
        inviteUrl: fmInviteUrl,
        senderName: "A Future Modern",
      });
    } catch (err) {
      console.error(
        `[documenso webhook] invite:${inviteCode} — invitee email dispatch failed`,
        err,
      );
      return NextResponse.json({
        received: true,
        handled: false,
        reason: "invitee email dispatch failed",
      });
    }

    await db
      .update(inviteLinksTable)
      .set({
        adminCountersignedAt: now,
        inviteeEmailSentAt: now,
      })
      .where(eq(inviteLinksTable.id, invite.id));

    console.log(
      `[documenso webhook] invite:${inviteCode} — admin countersigned, invitee email dispatched to ${invite.targetEmail}.`,
    );

    return NextResponse.json({
      received: true,
      handled: true,
      event,
      targetKind: "invite",
      inviteId: invite.id,
    });
  }

  // Past the invite path, "completed" has to mean the document is
  // complete. A single recipient signing a multi-signer document is
  // acknowledged and left alone; document.completed follows when the
  // last signer finishes, and that is the event that files it.
  if (normalized === "completed" && !isDocumentCompleted(event, target)) {
    // eslint-disable-next-line no-console
    console.log(
      `[documenso webhook] ${event} on ${envelopeId}: a recipient signed, the document is not complete yet.`,
    );
    return NextResponse.json({
      received: true,
      handled: false,
      event,
      reason: "recipient signed; document not complete",
    });
  }

  // 0a. The client's drawn signature on an approved quote. One signer,
  //     so its completion is the client's binding acceptance of the
  //     price, timeline and work. externalId quote:<quoteId>:signature,
  //     set in approveCooperativeQuote. Every state is recorded, not
  //     only completion, so a rejected or cancelled signature shows up
  //     on the quote instead of looking like it is still out.
  if (externalIdRaw.startsWith("quote:") && externalIdRaw.endsWith(":signature")) {
    const quoteId = externalIdRaw.slice("quote:".length, -":signature".length);
    return handleQuoteSignatureEvent({ quoteId, envelopeId, normalized, event });
  }

  // 0b. Quote SOW dual-envelope path (task #45). External IDs come from
  //     dispatchSowDualEnvelope in quote-actions.ts:
  //       quote:<quoteId>:client_sow       → client-side SOW envelope
  //       quote:<quoteId>:talent_engagement → talent-side engagement
  //     On completion, stamp the corresponding *_signed_at column on
  //     cooperative_quotes. When BOTH sides signed, advance HubSpot to
  //     closedwon (per approve-time comment "Once both envelopes come
  //     back signed, downstream logic moves the deal to closedwon").
  if (externalIdRaw.startsWith("quote:") && normalized === "completed") {
    const [, quoteId, side] = externalIdRaw.split(":");
    if (
      quoteId &&
      (side === "client_sow" || side === "talent_engagement")
    ) {
      const [row] = await db
        .select()
        .from(cooperativeQuotesTable)
        .where(eq(cooperativeQuotesTable.id, quoteId))
        .limit(1);
      const storedEnvelopeId =
        side === "client_sow"
          ? row?.clientSowDocumensoId
          : row?.talentEngagementDocumensoId;
      if (row && storedEnvelopeId !== envelopeId) {
        // The externalId names this quote but the document is not the
        // one the quote holds. Trusting the externalId alone let any
        // document carrying it stamp the quote as signed.
        // eslint-disable-next-line no-console
        console.warn(
          `[documenso webhook] ${side} completion on ${envelopeId} does not match quote ${quoteId} (holds ${storedEnvelopeId ?? "none"}). Not stamped.`,
        );
        return NextResponse.json({
          received: true,
          handled: false,
          reason: "envelope id does not match the quote",
        });
      }
      if (row) {
        const stampField =
          side === "client_sow" ? "sowClientSignedAt" : "sowTalentSignedAt";
        const stampColumn =
          side === "client_sow"
            ? cooperativeQuotesTable.sowClientSignedAt
            : cooperativeQuotesTable.sowTalentSignedAt;
        const [stamped] = await db
          .update(cooperativeQuotesTable)
          .set({ [stampField]: now })
          .where(
            and(
              eq(cooperativeQuotesTable.id, quoteId),
              isNull(stampColumn),
            ),
          )
          .returning({ id: cooperativeQuotesTable.id });
        if (!stamped) {
          // A replay. Already stamped, already notified.
          return NextResponse.json({
            received: true,
            handled: true,
            duplicate: true,
            targetKind: "cooperative_quote",
            targetId: quoteId,
          });
        }

        await logAuditEvent({
          actorUserId: null,
          actorRoleSnapshot: "system",
          action: "document.signature_completed",
          resourceKind: "cooperative_quote",
          resourceId: quoteId,
          before: { [stampField]: null },
          after: {
            [stampField]: now,
            envelopeId,
            side,
          },
          reason: `SOW ${side} envelope ${envelopeId} completed for quote ${quoteId}.`,
        });

        // Both signed? Advance HubSpot deal to closedwon.
        const bothSigned =
          (side === "client_sow" ? now : row.sowClientSignedAt) &&
          (side === "talent_engagement" ? now : row.sowTalentSignedAt);
        if (bothSigned && row.projectId) {
          const [project] = await db
            .select({ hubspotDealId: projectsTable.hubspotDealId })
            .from(projectsTable)
            .where(eq(projectsTable.id, row.projectId))
            .limit(1);
          if (project?.hubspotDealId) {
            void updateHubspotDealStage(
              project.hubspotDealId,
              "closedwon",
              `SOW + engagement both signed. Quote ${quoteId} fully executed.`,
            );
          }
        }

        // In-app fanout — same helper the agreement/invoice paths use.
        await fanoutSignatureCompletedNotifications({
          agreementId: quoteId,
          agreementType:
            side === "client_sow" ? "Client SOW" : "Talent Engagement",
          signerUserId:
            side === "talent_engagement" ? row.selectedLeadUserId : null,
          envelopeId,
        });

        return NextResponse.json({
          received: true,
          handled: true,
          event,
          targetKind: "cooperative_quote",
          targetId: quoteId,
          side,
          bothSigned: Boolean(bothSigned),
        });
      }
    }
  }

  // 0c. A SOW attached to a contract (PR 3). Found by the document id
  //     the attach stored, never by externalId: a SOW sent by hand from
  //     Documenso carries none. "completed" here is already the whole
  //     document, because the recipient-level case returned above.
  const [sowVersion] = await db
    .select({
      id: sowVersionsTable.id,
      sowId: sowVersionsTable.sowId,
      signatureStatus: sowVersionsTable.signatureStatus,
    })
    .from(sowVersionsTable)
    .where(eq(sowVersionsTable.documensoId, envelopeId))
    .limit(1);
  if (sowVersion) {
    return handleSowVersionEvent({
      versionId: sowVersion.id,
      before: sowVersion.signatureStatus,
      event,
      normalized,
      newStatus,
      target,
      envelopeId,
      now,
    });
  }

  // 1. Look up an invoice row keyed to this envelope.
  const [invoice] = await db
    .select()
    .from(invoicesTable)
    .where(eq(invoicesTable.documensoEnvelopeId, envelopeId))
    .limit(1);
  if (invoice) {
    const [moved] = advances(invoice.signatureStatus, newStatus)
      ? await db
          .update(invoicesTable)
          .set({
            signatureStatus: newStatus,
            signatureCompletedAt:
              normalized === "completed" ? now : invoice.signatureCompletedAt,
            updatedAt: now,
          })
          .where(
            and(
              eq(invoicesTable.id, invoice.id),
              or(
                isNull(invoicesTable.signatureStatus),
                inArray(invoicesTable.signatureStatus, statusesBelow(newStatus)),
              ),
            ),
          )
          .returning({ id: invoicesTable.id })
      : [];
    if (!moved) {
      return NextResponse.json({
        received: true,
        handled: true,
        duplicate: true,
        targetKind: "invoice",
        targetId: invoice.id,
        status: invoice.signatureStatus,
      });
    }

    await logAuditEvent({
      actorUserId: null,
      actorRoleSnapshot: "system",
      action: auditVerbForEvent(normalized),
      resourceKind: "invoice",
      resourceId: invoice.id,
      before: {
        signatureStatus: invoice.signatureStatus,
        signatureCompletedAt: invoice.signatureCompletedAt,
      },
      after: {
        signatureStatus: newStatus,
        signatureCompletedAt:
          normalized === "completed" ? now : invoice.signatureCompletedAt,
      },
      reason: `Documenso ${event} — envelope ${envelopeId} on invoice ${invoice.number}.`,
    });

    if (normalized === "completed") {
      await fanoutSignatureCompletedNotifications({
        agreementId: invoice.id,
        agreementType: "invoice",
        signerUserId: invoice.recipientId,
        envelopeId,
      });
    }

    return NextResponse.json({
      received: true,
      handled: true,
      event,
      targetKind: "invoice",
      targetId: invoice.id,
      status: newStatus,
    });
  }

  // 2. Look up the agreement rows keyed to this envelope.
  //
  // Every row, not the first. A mutual NCNDA is one envelope with one
  // agreements row per counterparty (sendNcndaForSignature), and this
  // used to read .limit(1), so only one of them ever moved. It also
  // never set signedAt, which is what /admin/agreements reads to decide
  // what is still out, so a completed NCNDA stayed in the outstanding
  // queue for good.
  const envelopeAgreements = await db
    .select()
    .from(agreementsTable)
    .where(eq(agreementsTable.documensoEnvelopeId, envelopeId));
  if (envelopeAgreements.length > 0) {
    const completed = normalized === "completed";
    // The time Documenso says the document completed, so a delivery it
    // retried hours later does not date the signature to the retry.
    const signedAt = completed ? completionTime(target?.completedAt, now) : null;

    // Both guarded writes run in one transaction. Two deliveries of the
    // same completion can overlap (a retry of a delivery whose answer
    // Documenso did not see, or a replay). Outside a transaction
    // each could see the other's half-done work as something left to
    // change, and both would audit and notify. Inside one, the second
    // delivery blocks on the row locks the first holds, and when it
    // commits the guards re-check the committed rows and match nothing.
    const { moved, filed } = await db.transaction(async (tx) => {
      // Forward-only across the whole envelope, guarded on "anything
      // earlier" exactly as for an invoice.
      const moved = envelopeAgreements.some((a) => advances(a.signatureStatus, newStatus))
        ? await tx
            .update(agreementsTable)
            .set({
              signatureStatus: newStatus,
              ...(completed ? { signatureCompletedAt: now } : {}),
              updatedAt: now,
            })
            .where(
              and(
                eq(agreementsTable.documensoEnvelopeId, envelopeId),
                or(
                  isNull(agreementsTable.signatureStatus),
                  inArray(agreementsTable.signatureStatus, statusesBelow(newStatus)),
                ),
              ),
            )
            .returning({ id: agreementsTable.id })
        : [];

      // File every completed row on the envelope that has no signedAt.
      // Only where it is still empty, so a replay replaces nothing.
      //
      // A separate write, not part of the one above, because that one
      // rightly skips a row already marked completed, and such a row can
      // still lack a signedAt: before PR 341 a single recipient signing
      // counted as completion, and FM signs an NCNDA first, so FM's own
      // signature could mark a row completed while the counterparty had
      // signed nothing. This event is the whole document (the recipient-
      // level case returned earlier), which is what makes filing it safe.
      const filed = completed
        ? await tx
            .update(agreementsTable)
            .set({ signedAt, updatedAt: now })
            .where(
              and(
                eq(agreementsTable.documensoEnvelopeId, envelopeId),
                eq(agreementsTable.signatureStatus, "completed"),
                isNull(agreementsTable.signedAt),
              ),
            )
            .returning({ id: agreementsTable.id })
        : [];

      return { moved, filed };
    });

    const movedIds = new Set(moved.map((r) => r.id));
    const changed = envelopeAgreements.filter(
      (a) => movedIds.has(a.id) || filed.some((r) => r.id === a.id),
    );
    if (changed.length === 0) {
      return NextResponse.json({
        received: true,
        handled: true,
        duplicate: true,
        targetKind: "agreement",
        targetId: envelopeAgreements[0].id,
        targetIds: envelopeAgreements.map((a) => a.id),
        status: envelopeAgreements[0].signatureStatus,
      });
    }

    for (const row of changed) {
      const statusMoved = movedIds.has(row.id);
      await logAuditEvent({
        actorUserId: null,
        actorRoleSnapshot: "system",
        action: auditVerbForEvent(normalized),
        resourceKind: "agreement",
        resourceId: row.id,
        before: {
          signatureStatus: row.signatureStatus,
          signatureCompletedAt: row.signatureCompletedAt,
          signedAt: row.signedAt,
        },
        after: {
          signatureStatus: statusMoved ? newStatus : row.signatureStatus,
          signatureCompletedAt:
            statusMoved && completed ? now : row.signatureCompletedAt,
          signedAt: row.signedAt ?? signedAt,
        },
        reason: `Documenso ${event} — envelope ${envelopeId} on agreement ${row.id}.`,
      });

      // Fanout: notify signer + admins on completion, once per row this
      // event filed. Skipped for non-terminal events (viewed / sent /
      // rejected); those change the audit trail but don't warrant an
      // inbox ping.
      if (completed) {
        await fanoutSignatureCompletedNotifications({
          agreementId: row.id,
          agreementType: row.agreementType,
          signerUserId: row.userId,
          envelopeId,
        });
      }
    }

    return NextResponse.json({
      received: true,
      handled: true,
      event,
      targetKind: "agreement",
      targetId: changed[0].id,
      targetIds: changed.map((a) => a.id),
      status: newStatus,
    });
  }

  // 3. No pre-existing row → this is a first-touch on an envelope we
  //    haven't materialized yet. LOI path: sendLoiForSignature() does
  //    NOT create the Agreement row at send time; the row is inserted
  //    here on the first `completed` event. Requires metadata on the
  //    envelope (userId + agreementType) that was set at send time.
  // A document the app did not send and nobody has attached yet: a SOW
  // sent by hand from Documenso, or any other paperwork. It waits in
  // the inbox on /admin/agreements instead of being dropped (PR 3).
  // Documents carrying one of the app's own externalIds stay out: a
  // missing row there is a fault in that flow, not unclaimed paperwork.
  if (!isAppDocument(externalIdRaw)) {
    const { attachedSowVersionId } = await recordInboxDocument({
      documensoId: envelopeId,
      target,
      next: newStatus,
      event: String(event),
      now,
    });
    // An attach committed while this event was on its way: the lookup
    // above missed the version, the inbox row names it. The event is
    // the version's (PR 352 review).
    if (attachedSowVersionId) {
      const [attached] = await db
        .select({ signatureStatus: sowVersionsTable.signatureStatus })
        .from(sowVersionsTable)
        .where(eq(sowVersionsTable.id, attachedSowVersionId))
        .limit(1);
      if (attached) {
        return handleSowVersionEvent({
          versionId: attachedSowVersionId,
          before: attached.signatureStatus,
          event,
          normalized,
          newStatus,
          target,
          envelopeId,
          now,
        });
      }
    }
    return NextResponse.json({
      received: true,
      handled: true,
      event,
      targetKind: "documenso_inbox",
      targetId: envelopeId,
    });
  }

  if (normalized !== "completed") {
    // Non-terminal events for envelopes we don't track yet (e.g.
    // envelope.viewed on an LOI before it completes) are acknowledged
    // and logged, but there's nothing to update. The row will materialize
    // on completion; interim state changes are visible in the Documenso
    // dashboard.
    // eslint-disable-next-line no-console
    console.log(
      `[documenso webhook] ${event} on unknown envelope ${envelopeId} — no row to update yet.`,
    );
    return NextResponse.json({
      received: true,
      handled: true,
      event,
      targetKind: null,
      note: "envelope not tracked in FM DB yet — awaiting completion",
    });
  }

  // externalId is the correlation string we set at send time. Format:
  //   "agreement:<agreementType>:<userId>"   for LOI sends
  //   "agreement:ncnda:<variant>"            for NCNDA sends (no user)
  //   "invoice:<invoice.id>"                 for retroactive receipts
  // We parse the prefix to decide what to do on completion. Retroactive
  // receipts landed via the invoice-row lookup path above, so if we're
  // here we're either an LOI (auto-create Agreement row) or an NCNDA
  // whose Agreement row is created inline against the primary signer.
  // Past the inbox check, externalId carries one of the app's prefixes.
  const externalId = externalIdRaw;
  const parts = externalId.split(":");
  const kind = parts[0]; // "agreement" or "invoice"
  if (kind !== "agreement") {
    // "invoice:<id>" completions should have already been handled by the
    // invoice-lookup path above (updates row.signatureStatus). If we're
    // here, the invoice row was deleted between send and completion.
    // eslint-disable-next-line no-console
    console.warn(
      `[documenso webhook] completed document ${envelopeId} with externalId=${externalId} but no matching FM row was found. Log manually if needed.`,
    );
    return NextResponse.json({
      received: true,
      handled: false,
      reason: `no matching FM row for externalId ${externalId}`,
    });
  }
  const agreementType = parts[1] as AgreementType | "ncnda";
  // For LOI: parts = ["agreement", "loi", "<userId>"]
  // For NCNDA: parts = ["agreement", "ncnda", "<variant>"]
  // NCNDA counterparties are typically prospects, not FM users, so we
  // don't have a userId on hand. Store the primary recipient email as
  // the identifying string in externalRef and leave userId null-ish.
  const isNcnda = agreementType === "ncnda";
  const persistedAgreementType: AgreementType = isNcnda ? "other" : agreementType;

  // ── The NCNDA foreign key bug (fixed 2026-09-03) ──────────────
  //
  // This used to put `ncnda:<email>` in userId. That column is a
  // foreign key to users.id and an NCNDA counterparty is not a
  // member, so the insert threw and no NCNDA was ever recorded.
  // Jamar found it as "I just sent out another NCNDA to Aftab, but
  // I'm not seeing it in my inbox."
  //
  // An outside party now gets a counterparties row and userId stays
  // null, which is what migration 0025 made legal.
  const counterpartyEmail = isNcnda
    ? target?.recipients?.[0]?.email ?? null
    : null;
  const counterpartyId =
    isNcnda && counterpartyEmail
      ? await upsertCounterparty({
          email: counterpartyEmail,
          name: target?.recipients?.[0]?.name ?? counterpartyEmail,
        })
      : null;

  const userIdOrLabel = isNcnda ? null : parts[2] ?? "unknown";

  const agreementRow: Agreement = {
    id: `agreement_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    userId: userIdOrLabel,
    counterpartyId,
    agreementType: persistedAgreementType,
    // Version defaults to the document's creation date so re-issuing
    // the template with a revised version bump doesn't collide.
    version: (target?.createdAt ?? now).slice(0, 10),
    signedAt: now,
    provider: "documenso",
    externalRef: envelopeId,
    storageUrl: null,
    notes: isNcnda
      ? `NCNDA (variant ${parts[2] ?? "bilateral"}) completed via Documenso ${event} at ${now}. Counterparty: ${counterpartyEmail ?? "unknown"}.`
      : `Auto-created from Documenso ${event} at ${now}.`,
    documensoEnvelopeId: envelopeId,
    signatureStatus: "completed",
    signatureCompletedAt: now,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
  };
  // Sends now create the row up front, so this is a fallback for
  // envelopes that predate that or were raised outside FM. Guarded so
  // a retried webhook delivery does not file the same agreement twice;
  // migration 0025 added the matching unique index.
  await db
    .insert(agreementsTable)
    .values(agreementRow)
    .onConflictDoNothing();

  await logAuditEvent({
    actorUserId: null,
    actorRoleSnapshot: "system",
    action: "document.signature_completed",
    resourceKind: "agreement",
    resourceId: agreementRow.id,
    before: null,
    after: {
      signatureStatus: "completed",
      signatureCompletedAt: now,
      documensoEnvelopeId: envelopeId,
      externalId,
      agreementType: persistedAgreementType,
      userIdOrLabel,
    },
    reason: `Documenso ${event}. Auto-created ${persistedAgreementType} agreement from externalId=${externalId}, document=${envelopeId}.`,
  });

  await fanoutSignatureCompletedNotifications({
    agreementId: agreementRow.id,
    agreementType: persistedAgreementType,
    signerUserId: userIdOrLabel,
    envelopeId,
  });

  return NextResponse.json({
    received: true,
    handled: true,
    event,
    targetKind: "agreement",
    targetId: agreementRow.id,
    status: "completed",
    created: true,
  });
}
