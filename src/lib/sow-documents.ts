/**
 * The SOW record: what the app knows about a SOW that went out from
 * Documenso, and the inbox of Documenso documents nobody has claimed.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11, PR 3 of the contract flow)
 *
 * Every SOW is custom and is sent from Documenso by hand (decisions 5
 * to 7 in docs/contract-flow-review.md). The app does not build or
 * send it. It learns about it, attaches it to the contract, follows
 * it to execution and keeps the signed copy.
 *
 * Executed means Documenso reports the whole document completed, never
 * one recipient. The webhook already refuses a recipient-level
 * "completed" before it reaches anything here. The account owner's
 * countersignature is read off the recipients: FM_COUNTERSIGNER_EMAIL
 * has to be among the signers, and a completed SOW without it says so
 * on the contract rather than passing as executed.
 *
 * Shared by the webhook and the admin actions, so the two cannot come
 * to disagree about what a status or a countersignature is.
 * ─────────────────────────────────────────────────────────────
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  agreements,
  clients,
  users,
  documensoInbox,
  projects,
  sows,
  sowVersions,
  type SowRecipient,
} from "@/db/schema";
import { updateHubspotDealStage } from "@/lib/crm-stub";
import {
  downloadSignedDocument,
  type DocumensoDocument,
  type DocumensoEnvelope,
} from "@/lib/documenso";
import {
  statusesBelow,
  VERSION_STATUS_RANK,
  versionStatusesBelow,
  versionStatusFor,
  type VersionSignatureStatus,
} from "@/lib/documenso-webhook-state";
import { countersignerEmail } from "@/lib/countersigner";
import { upsertCounterparty } from "@/lib/writers/counterparties";
import { logAuditEvent } from "@/lib/writers/audit-log";
import { isExecutedVersion } from "@/lib/sow-gate";
import type { SignatureStatus } from "@/lib/types";

/**
 * externalId prefixes the app sets on documents it sends itself. A
 * document carrying one belongs to that flow and never lands in the
 * inbox, even when its row is missing: that is a fault in the flow,
 * not unclaimed paperwork.
 */
const APP_EXTERNAL_ID_PREFIXES = ["agreement:", "invoice:", "invite:", "quote:"];

export function isAppDocument(externalId: string | null | undefined): boolean {
  const id = String(externalId ?? "").trim();
  return APP_EXTERNAL_ID_PREFIXES.some((p) => id.startsWith(p));
}

/**
 * The Documenso document id in what an admin pasted: the bare number,
 * or a link whose path holds /documents/<number>. Documenso's own links
 * look like https://<host>/t/<team>/documents/123 or /documents/123.
 * Anything else is refused rather than guessed at.
 */
export function parseDocumensoRef(raw: string): string | null {
  const text = raw.trim();
  if (/^\d{1,12}$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const match = url.pathname.match(/\/documents\/(\d{1,12})(?:\/|$)/);
  return match ? match[1] : null;
}

type RecipientSource =
  | Pick<DocumensoEnvelope, "recipients" | "Recipient">
  | Pick<DocumensoDocument, "recipients">
  | undefined;

/** Recipients as the app keeps them, from a webhook payload or a document. */
export function recipientsOf(source: RecipientSource): SowRecipient[] {
  const raw =
    (source as { recipients?: unknown[] } | undefined)?.recipients ??
    (source as { Recipient?: unknown[] } | undefined)?.Recipient ??
    [];
  return (raw as Array<Record<string, unknown>>)
    .filter((r) => typeof r?.email === "string" && r.email)
    .map((r) => ({
      email: String(r.email).trim().toLowerCase(),
      name: typeof r.name === "string" && r.name ? r.name : null,
      role: typeof r.role === "string" ? r.role : null,
      signingStatus: typeof r.signingStatus === "string" ? r.signingStatus : null,
      signedAt: typeof r.signedAt === "string" ? r.signedAt : null,
    }));
}

/** The account owner, who countersigns for FM (decision 1). */
export function accountOwnerEmail(): string {
  return countersignerEmail({ email: null }).trim().toLowerCase();
}

/**
 * When the account owner signed, read off the recipients. Null when
 * they are not on the document or have not signed it.
 */
export function countersignedAt(
  recipients: SowRecipient[],
  fallback: string,
): string | null {
  const owner = accountOwnerEmail();
  const r = recipients.find((x) => x.email === owner);
  if (!r || String(r.signingStatus ?? "").toUpperCase() !== "SIGNED") return null;
  return r.signedAt ?? fallback;
}

/** A document's state, read at attach time, in the version vocabulary. */
export function versionStatusOfDocument(
  doc: Pick<DocumensoDocument, "status" | "recipients">,
): VersionSignatureStatus {
  switch (String(doc.status ?? "").toUpperCase()) {
    case "COMPLETED":
      return "signed";
    case "REJECTED":
      return "declined";
    case "CANCELLED":
      return "voided";
    case "PENDING":
      return (doc.recipients ?? []).some(
        (r) => String(r.readStatus ?? "").toUpperCase() === "OPENED",
      )
        ? "viewed"
        : "sent";
    default:
      return "draft";
  }
}

/**
 * Record or advance an unclaimed document in the inbox. The status
 * moves forward only, for the same reason every Documenso write does:
 * deliveries retry and arrive out of order. The recipients move with
 * it, so a late "viewed" cannot put back a list from before the
 * signatures.
 */
export async function recordInboxDocument(input: {
  documensoId: string;
  target: DocumensoEnvelope | undefined;
  next: SignatureStatus;
  event: string;
  now: string;
}): Promise<{ attachedSowVersionId: string | null }> {
  const { documensoId, target, next, event, now } = input;
  const title = typeof target?.title === "string" && target.title ? target.title : null;
  const recipients = recipientsOf(target);
  const below = statusesBelow(next);
  const advancing = sql`${documensoInbox.status} in (${sql.join(
    below.map((s) => sql`${s}`),
    sql`, `,
  )})`;
  // The conflict path waits on an attach that is writing this row, and
  // then sees its version id. The webhook hands the event to that
  // version, so an event racing an attach is never left in the inbox.
  const [row] = await db
    .insert(documensoInbox)
    .values({
      documensoId,
      title,
      externalId: target?.externalId ? String(target.externalId) : null,
      recipients,
      status: next === "pending" ? "sent" : next,
      lastEvent: event,
      firstSeenAt: now,
      lastEventAt: now,
      completedAt: next === "completed" ? (target?.completedAt ?? now) : null,
    })
    .onConflictDoUpdate({
      target: documensoInbox.documensoId,
      set: {
        title: sql`coalesce(excluded.title, ${documensoInbox.title})`,
        lastEvent: event,
        lastEventAt: now,
        status: sql`case when ${advancing} then excluded.status else ${documensoInbox.status} end`,
        recipients: sql`case when ${advancing} and jsonb_array_length(excluded.recipients) > 0 then excluded.recipients else ${documensoInbox.recipients} end`,
        completedAt: sql`coalesce(${documensoInbox.completedAt}, excluded.completed_at)`,
      },
    })
    .returning({ attachedSowVersionId: documensoInbox.attachedSowVersionId });
  return { attachedSowVersionId: row?.attachedSowVersionId ?? null };
}

/** Most a signed SOW may weigh. Documenso's own upload cap is lower. */
const MAX_SIGNED_PDF_BYTES = 25 * 1024 * 1024;

/**
 * Fetch a completed document's signed PDF. Never throws: Documenso
 * serves the download only from S3 storage, so a failure can be a
 * standing condition and the caller records why.
 */
export async function fetchSignedPdf(
  documensoId: string,
): Promise<{ ok: true; base64: string; bytes: number } | { ok: false; error: string }> {
  try {
    const { downloadUrl } = await downloadSignedDocument(documensoId);
    if (!downloadUrl) {
      return { ok: false, error: "Documenso returned no download link." };
    }
    const res = await fetch(downloadUrl);
    if (!res.ok) {
      return { ok: false, error: `The download link answered ${res.status}.` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_SIGNED_PDF_BYTES) {
      return { ok: false, error: `The signed PDF is ${buf.length} bytes, over the limit.` };
    }
    if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return { ok: false, error: "The download was not a PDF." };
    }
    return { ok: true, base64: buf.toString("base64"), bytes: buf.length };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Store the signed copy on a version that does not have one yet, or
 * the reason it could not be fetched. A stored copy is never replaced:
 * it is the record of what was signed.
 */
export async function storeSignedCopy(
  versionId: string,
  documensoId: string,
): Promise<{ stored: boolean; error: string | null }> {
  const got = await fetchSignedPdf(documensoId);
  if (got.ok) {
    const [row] = await db
      .update(sowVersions)
      .set({ pdfBase64: got.base64, pdfBytes: got.bytes, pdfFetchError: null })
      .where(and(eq(sowVersions.id, versionId), isNull(sowVersions.pdfBase64)))
      .returning({ id: sowVersions.id });
    return { stored: Boolean(row), error: null };
  }
  await db
    .update(sowVersions)
    .set({ pdfFetchError: got.error })
    .where(and(eq(sowVersions.id, versionId), isNull(sowVersions.pdfBase64)));
  return { stored: false, error: got.error };
}

type Executor = Pick<typeof db, "update">;

/**
 * Move a SOW version forward to `status`, with the recipients and
 * completion time that came with it. Forward only: a replay or a late
 * event matches no row. Returns the status when the row moved.
 */
export async function advanceSowVersion(
  ex: Executor,
  input: {
    versionId: string;
    status: VersionSignatureStatus;
    recipients: SowRecipient[];
    completedAt: string | null | undefined;
    now: string;
  },
): Promise<VersionSignatureStatus | null> {
  const { versionId, status, recipients, now } = input;
  const set: Partial<typeof sowVersions.$inferInsert> = { signatureStatus: status };
  if (recipients.length > 0) set.recipients = recipients;
  if (status === "signed") {
    set.signedAt = input.completedAt ?? now;
    set.countersignedAt = countersignedAt(recipients, now);
  }
  const [moved] = await ex
    .update(sowVersions)
    .set({
      ...set,
      sentAt: sql`coalesce(${sowVersions.sentAt}, ${now})`,
    })
    .where(
      and(
        eq(sowVersions.id, versionId),
        inArray(sowVersions.signatureStatus, versionStatusesBelow(status)),
      ),
    )
    .returning({ id: sowVersions.id });
  return moved ? status : null;
}

/** Whether `next` is further along than `current`. */
export function versionAhead(
  next: VersionSignatureStatus,
  current: VersionSignatureStatus,
): boolean {
  return VERSION_STATUS_RANK[next] > VERSION_STATUS_RANK[current];
}

/**
 * Apply a webhook event to the SOW version holding this document.
 * Returns whether the row moved; a replay or a late event does not.
 */
export async function trackSowVersion(input: {
  versionId: string;
  next: SignatureStatus;
  target: DocumensoEnvelope | undefined;
  /** Recipients from a fresh read, when the payload carried none. */
  fetchedRecipients?: SowRecipient[];
  now: string;
}): Promise<VersionSignatureStatus | null> {
  const fromPayload = recipientsOf(input.target);
  return advanceSowVersion(db, {
    versionId: input.versionId,
    status: versionStatusFor(input.next),
    recipients: fromPayload.length > 0 ? fromPayload : (input.fetchedRecipients ?? []),
    completedAt: input.target?.completedAt,
    now: input.now,
  });
}

/**
 * Fill in the signers and the countersignature on an executed version
 * that does not have them, for a completion whose recipients could not
 * be read at the time (PR 352 review). A countersignature already on
 * the record is never moved.
 */
export async function fillInCountersignature(
  versionId: string,
  recipients: SowRecipient[],
  now: string,
): Promise<boolean> {
  if (recipients.length === 0) return false;
  const at = countersignedAt(recipients, now);
  const [row] = await db
    .update(sowVersions)
    .set({ recipients, ...(at ? { countersignedAt: at } : {}) })
    .where(
      and(
        eq(sowVersions.id, versionId),
        eq(sowVersions.signatureStatus, "signed"),
        isNull(sowVersions.countersignedAt),
      ),
    )
    .returning({ id: sowVersions.id });
  return Boolean(row && at);
}

/**
 * Close the HubSpot deal once the contract's SOW is executed (contract
 * flow PR 4).
 *
 * A contract is won when its SOW is executed, not when the client picks
 * a crew or the Builder accepts: that is decision 4, no work before the
 * paperwork. Both of those now leave the deal at contractsent, so this
 * is the one place it moves to closedwon. Executed is the same test the
 * contract page applies: Documenso completed the current version and
 * the account owner countersigned it.
 *
 * Two records, deliberately apart (PR 354 review). hubspotStage is the
 * app's decision and is written once, guarded on its own value.
 * hubspotWonSyncedAt is HubSpot's acceptance, written only when HubSpot
 * says yes. The push used to be fired without waiting for the answer,
 * after the local stage was set, so one failed request left HubSpot
 * showing the deal open for good: every later replay saw closed_won
 * and stopped. Now every completion, replay, attach and refresh pushes
 * again until HubSpot accepts, and an admin can push from the contract
 * page (retryHubspotDealWon).
 */
export async function recordExecutedSow(
  versionId: string,
): Promise<{ closed: boolean; synced: boolean | null; filed: boolean }> {
  const [v] = await db
    .select({
      projectId: sows.projectId,
      status: sowVersions.signatureStatus,
      countersignedAt: sowVersions.countersignedAt,
      supersededAt: sowVersions.supersededAt,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .where(eq(sowVersions.id, versionId))
    .limit(1);
  if (
    !v ||
    !isExecutedVersion({
      signatureStatus: v.status,
      countersignedAt: v.countersignedAt,
      supersededAt: v.supersededAt,
    })
  ) {
    return { closed: false, synced: null, filed: false };
  }
  // Filing is a record, not a gate: a failure here must not leave the
  // deal open or make Documenso retry a signature that landed. The
  // contract page shows a SOW that is executed and not filed.
  const filed = await fileExecutedSow(versionId).catch((err) => {
    console.error("[sow] filing the executed SOW failed", versionId, err);
    return false;
  });

  const [won] = await db
    .update(projects)
    .set({ hubspotStage: "closed_won", updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(projects.id, v.projectId),
        sql`${projects.hubspotStage} is distinct from 'closed_won'`,
      ),
    )
    .returning({ id: projects.id });
  return { closed: Boolean(won), synced: await pushDealWon(v.projectId), filed };
}

/**
 * File an executed SOW into the agreements registry (contract flow
 * PR 5), with the contract it governs.
 *
 * The party is the client's signer, kept as a counterparty the way an
 * NCNDA's outside firm is, so "what has this client signed with us" is
 * answerable from /admin/agreements. One row per executed version
 * (agreements_sow_version_unique), so every replay, attach and refresh
 * may call this and only the first files anything.
 *
 * true: the version is on file (now or before). false: not filed,
 * because it is not executed or no client signer is on it; the contract
 * page says so.
 */
export async function fileExecutedSow(versionId: string): Promise<boolean> {
  const [v] = await db
    .select({
      id: sowVersions.id,
      projectId: sows.projectId,
      versionNumber: sowVersions.versionNumber,
      title: sowVersions.title,
      documensoId: sowVersions.documensoId,
      recipients: sowVersions.recipients,
      signatureStatus: sowVersions.signatureStatus,
      signedAt: sowVersions.signedAt,
      countersignedAt: sowVersions.countersignedAt,
      supersededAt: sowVersions.supersededAt,
      projectTitle: projects.title,
      clientName: clients.displayName,
      clientEmail: clients.primaryContactEmail,
      legacyClientName: projects.clientId,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .innerJoin(projects, eq(projects.id, sows.projectId))
    .leftJoin(clients, eq(clients.id, projects.clientRefId))
    .where(eq(sowVersions.id, versionId))
    .limit(1);
  if (!v || !isExecutedVersion(v)) return false;

  const [already] = await db
    .select({ id: agreements.id })
    .from(agreements)
    .where(eq(agreements.sowVersionId, versionId))
    .limit(1);
  if (already) return true;

  // The client's signer: signed, not the account owner, and not a
  // cooperative member (a crew lead can sign too, and is not the
  // client). The client's primary contact wins when they signed.
  const owner = accountOwnerEmail();
  const lower = (e: string) => e.trim().toLowerCase();
  const signed = (v.recipients ?? []).filter(
    (r) => r.email && lower(r.email) !== owner && r.signingStatus === "SIGNED",
  );
  if (signed.length === 0) return false;
  const members = new Set(
    (
      await db
        .select({ email: users.email })
        .from(users)
        .where(inArray(sql`lower(${users.email})`, signed.map((r) => lower(r.email))))
    ).map((u) => lower(u.email)),
  );
  const outside = signed.filter((r) => !members.has(lower(r.email)));
  const signer =
    outside.find((r) => v.clientEmail && lower(r.email) === lower(v.clientEmail)) ?? outside[0];
  if (!signer) return false;

  const counterpartyId = await upsertCounterparty({
    email: signer.email,
    name: signer.name ?? signer.email,
    company: v.clientName ?? v.legacyClientName ?? null,
  });
  const now = new Date().toISOString();
  const id = `agr_sow_${versionId}`;
  const [inserted] = await db
    .insert(agreements)
    .values({
      id,
      userId: null,
      counterpartyId,
      agreementType: "sow",
      projectId: v.projectId,
      sowVersionId: versionId,
      // The registry prints "v" before it.
      version: String(v.versionNumber),
      signedAt: v.countersignedAt ?? v.signedAt,
      provider: "documenso",
      externalRef: v.documensoId,
      storageUrl: `/api/admin/sow-versions/${encodeURIComponent(versionId)}/signed-copy`,
      notes: `${v.title ?? "Statement of work"} for ${v.projectTitle}`,
      // The envelope id stays on sow_versions. Setting it here too would
      // make the webhook's agreement path a second owner of this
      // document's state.
      documensoEnvelopeId: null,
      signatureStatus: "completed",
      signatureCompletedAt: v.countersignedAt ?? v.signedAt,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: agreements.id });

  if (inserted) {
    await logAuditEvent({
      actorUserId: null,
      actorRoleSnapshot: "system",
      action: "sow.filed_to_agreements",
      resourceKind: "agreement",
      resourceId: id,
      before: null,
      after: { projectId: v.projectId, sowVersionId: versionId, counterpartyId },
      reason: "The SOW was executed: the client and the account owner have both signed it.",
    });
  }
  return true;
}

/**
 * Push a won deal to HubSpot if HubSpot has not accepted it yet.
 *
 * true: HubSpot has it (now or before). false: HubSpot refused, and the
 * reason is on the project for the contract page. null: nothing owed,
 * because the deal is not won here or there is no deal to move.
 */
export async function pushDealWon(projectId: string): Promise<boolean | null> {
  const [p] = await db
    .select({
      dealId: projects.hubspotDealId,
      stage: projects.hubspotStage,
      syncedAt: projects.hubspotWonSyncedAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!p || p.stage !== "closed_won" || !p.dealId) return null;
  if (p.syncedAt) return true;

  const accepted = await updateHubspotDealStage(
    p.dealId,
    "closedwon",
    "SOW executed: the client and the account owner have both signed.",
  );
  const now = new Date().toISOString();
  if (accepted) {
    await db
      .update(projects)
      .set({ hubspotWonSyncedAt: now, hubspotSyncError: null })
      .where(and(eq(projects.id, projectId), isNull(projects.hubspotWonSyncedAt)));
    return true;
  }
  await db
    .update(projects)
    .set({
      hubspotSyncError: `HubSpot did not accept the move to closed won (last tried ${now}). The deal there may still show as open.`,
    })
    .where(and(eq(projects.id, projectId), isNull(projects.hubspotWonSyncedAt)));
  return false;
}
