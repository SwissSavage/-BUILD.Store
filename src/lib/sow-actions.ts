/**
 * Admin actions on the SOW record: attach a Documenso document to a
 * contract, fetch its signed copy again, set aside inbox paperwork
 * that is not a SOW.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11, PR 3 of the contract flow)
 *
 * The SOW is sent from Documenso, then attached to the contract here
 * (decision 7). An admin attaches it by picking it from the inbox of
 * documents the webhook could not match, or by pasting its Documenso
 * link or number. Either way the app reads the document from Documenso
 * first, so what is stored is what Documenso holds, not what was typed.
 *
 * Attaching a newer SOW supersedes the current one. The old version is
 * kept: "what did they sign" has to have an answer later.
 *
 * attachSowDocument returns its outcome rather than throwing, because
 * Next.js strips server-action error messages in production (see
 * InvoiceSourceDocumentForm).
 * ─────────────────────────────────────────────────────────────
 */
"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, isNull, max, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "@/db/client";
import {
  cooperativeQuotes,
  documensoInbox,
  projects,
  sows,
  sowVersions,
} from "@/db/schema";
import { getCurrentUser } from "@/lib/auth-stub";
import { getDocument } from "@/lib/documenso";
import {
  recordExecutedSow,
  fileExecutedSow,
  unfiledExecutedSows,
  pushDealWon,
  accountOwnerEmail,
  advanceSowVersion,
  countersignedAt,
  fillInCountersignature,
  parseDocumensoRef,
  recipientsOf,
  storeSignedCopy,
  versionAhead,
  versionStatusOfDocument,
} from "@/lib/sow-documents";
import {
  versionStatusFor,
  type VersionSignatureStatus,
} from "@/lib/documenso-webhook-state";
import type { SowRecipient } from "@/db/schema";
import type { SignatureStatus } from "@/lib/types";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { completedContractsForSameClient, paperworkFor } from "@/lib/sow-gate";

export interface SowActionResult {
  ok: boolean;
  message: string;
}

class Refusal extends Error {}

function revalidateSow(projectId: string) {
  revalidatePath(`/admin/contracts/${projectId}`);
  revalidatePath("/admin/agreements");
}

export async function attachSowDocument(
  formData: FormData,
): Promise<SowActionResult> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return { ok: false, message: "Admin only." };

  const projectId = String(formData.get("projectId") ?? "").trim();
  const picked = String(formData.get("documensoId") ?? "").trim();
  const pasted = String(formData.get("documensoRef") ?? "").trim();
  const changeNote = String(formData.get("changeNote") ?? "").trim().slice(0, 500);
  if (!projectId) return { ok: false, message: "Pick the contract to attach it to." };

  const documensoId = picked
    ? parseDocumensoRef(picked)
    : pasted
      ? parseDocumensoRef(pasted)
      : null;
  if (!documensoId) {
    return {
      ok: false,
      message: pasted
        ? "That is not a Documenso document link or number. Copy the link from the document's page in Documenso."
        : "Pick a document from the inbox, or paste its Documenso link.",
    };
  }

  const [project] = await db
    .select({ id: projects.id, kind: projects.kind, status: projects.status })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project || project.kind !== "contract") {
    return { ok: false, message: "No such contract." };
  }
  if (project.status === "cancelled") {
    return { ok: false, message: "This contract is cancelled. A SOW cannot be attached to it." };
  }

  // Read the document from Documenso: what is stored is what Documenso
  // holds, and a mistyped number fails here instead of becoming a row.
  let doc: Awaited<ReturnType<typeof getDocument>>;
  try {
    doc = await getDocument(documensoId);
  } catch (err) {
    // v1 answers 404 "Document not found" for a document that does not
    // exist or that this API key's account cannot see. Anything else is
    // Documenso unreachable or misconfigured, which is a different fix.
    if ((err as { status?: number })?.status === 404) {
      return {
        ok: false,
        message: `Documenso has no document ${documensoId} that this account can see.`,
      };
    }
    return {
      ok: false,
      message: `Could not read the document from Documenso: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const docStatus = String(doc.status ?? "").toUpperCase();
  if (docStatus === "REJECTED" || docStatus === "CANCELLED") {
    return {
      ok: false,
      message: `Document ${documensoId} was ${docStatus === "REJECTED" ? "declined" : "cancelled"} in Documenso. Attach the one being signed.`,
    };
  }

  const now = new Date().toISOString();
  const status = versionStatusOfDocument(doc);
  const recipients = recipientsOf(doc);
  const title = typeof doc.title === "string" && doc.title ? doc.title : null;
  const signedAt = status === "signed" ? (doc.completedAt ?? now) : null;

  let versionId: string;
  let versionNumber: number;
  let supersededId: string | null;
  let finalStatus: VersionSignatureStatus;
  try {
    ({ versionId, versionNumber, supersededId, finalStatus } = await db.transaction(async (tx) => {
      // One attach at a time per contract, so two cannot both become
      // version 2 or both supersede version 1.
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("update");

      const [already] = await tx
        .select({ id: sowVersions.id, projectId: sows.projectId })
        .from(sowVersions)
        .innerJoin(sows, eq(sows.id, sowVersions.sowId))
        .where(eq(sowVersions.documensoId, documensoId))
        .limit(1);
      if (already) {
        throw new Refusal(
          already.projectId === projectId
            ? `Document ${documensoId} is already attached to this contract.`
            : `Document ${documensoId} is already attached to another contract.`,
        );
      }

      let [sow] = await tx
        .select({ id: sows.id, currentVersionId: sows.currentVersionId })
        .from(sows)
        .where(eq(sows.projectId, projectId))
        .orderBy(desc(sows.createdAt))
        .limit(1);
      if (!sow) {
        const [quote] = await tx
          .select({ id: cooperativeQuotes.id })
          .from(cooperativeQuotes)
          .where(
            and(
              eq(cooperativeQuotes.projectId, projectId),
              eq(cooperativeQuotes.status, "approved"),
            ),
          )
          .limit(1);
        [sow] = await tx
          .insert(sows)
          .values({
            id: `sow_${randomUUID()}`,
            projectId,
            quoteId: quote?.id ?? null,
            createdByUserId: admin.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: sows.id, currentVersionId: sows.currentVersionId });
      }

      const [{ top }] = await tx
        .select({ top: max(sowVersions.versionNumber) })
        .from(sowVersions)
        .where(eq(sowVersions.sowId, sow.id));
      const number = (top ?? 0) + 1;

      const superseded = await tx
        .update(sowVersions)
        .set({ supersededAt: now })
        .where(and(eq(sowVersions.sowId, sow.id), isNull(sowVersions.supersededAt)))
        .returning({ id: sowVersions.id });

      const id = `sowv_${randomUUID()}`;
      await tx.insert(sowVersions).values({
        id,
        sowId: sow.id,
        versionNumber: number,
        origin: "imported",
        documensoId,
        title,
        recipients,
        signatureStatus: status,
        sentAt: status === "draft" ? null : (doc.createdAt ?? now),
        signedAt,
        countersignedAt: signedAt ? countersignedAt(recipients, signedAt) : null,
        changeNote: changeNote || null,
        createdByUserId: admin.id,
        createdAt: now,
      });
      await tx
        .update(sows)
        .set({ currentVersionId: id, updatedAt: now })
        .where(eq(sows.id, sow.id));
      // The inbox row is how an attach and a webhook find each other
      // (PR 352 review). Documenso can complete the document between the
      // read above and this write; a webhook in that window finds no
      // version and records the event here. Writing the row (creating it
      // for a pasted link) waits on such a webhook and returns what it
      // recorded, and a webhook arriving after this waits on the attach
      // and is handed the version. So whatever the row holds now that is
      // further along than the read is applied to the version.
      const [inbox] = await tx
        .insert(documensoInbox)
        .values({
          documensoId,
          title,
          externalId: doc.externalId ? String(doc.externalId) : null,
          recipients,
          status: inboxStatusFor(status),
          lastEvent: null,
          firstSeenAt: now,
          lastEventAt: now,
          completedAt: signedAt,
          attachedSowVersionId: id,
          attachedAt: now,
        })
        .onConflictDoUpdate({
          target: documensoInbox.documensoId,
          set: { attachedSowVersionId: id, attachedAt: now },
        })
        .returning({
          status: documensoInbox.status,
          recipients: documensoInbox.recipients,
          completedAt: documensoInbox.completedAt,
        });
      let final: VersionSignatureStatus = status;
      const recorded = versionStatusFor(inbox.status as SignatureStatus);
      if (versionAhead(recorded, status)) {
        const moved = await advanceSowVersion(tx, {
          versionId: id,
          status: recorded,
          recipients: (inbox.recipients as SowRecipient[]).length > 0 ? inbox.recipients : recipients,
          completedAt: inbox.completedAt,
          now,
        });
        if (moved) final = moved;
      }

      return {
        versionId: id,
        versionNumber: number,
        supersededId: superseded[0]?.id ?? null,
        finalStatus: final,
      };
    }));
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, message: err.message };
    // The unique index on sow_versions.documenso_id, for the attach that
    // raced this one to the same document on another contract.
    if ((err as { code?: string })?.code === "23505") {
      return {
        ok: false,
        message: `Document ${documensoId} was just attached to a contract.`,
      };
    }
    throw err;
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "sow.attached",
    resourceKind: "sow_version",
    resourceId: versionId,
    before: supersededId ? { currentVersionId: supersededId } : null,
    after: {
      projectId,
      documensoId,
      versionNumber,
      signatureStatus: finalStatus,
      title,
      source: picked ? "inbox" : "pasted",
    },
    reason: changeNote || `Documenso document ${documensoId} attached as SOW v${versionNumber}.`,
  });

  let copyNote = "";
  if (finalStatus === "signed") {
    const copy = await storeSignedCopy(versionId, documensoId);
    copyNote = copy.stored
      ? " The signed copy is stored."
      : ` The signed copy could not be fetched: ${copy.error}`;
    await recordExecutedSow(versionId);
  }

  revalidateSow(projectId);
  return {
    ok: true,
    message: `Attached as SOW v${versionNumber}${supersededId ? ", replacing the previous version" : ""}.${copyNote}`,
  };
}

/** A version status, in the inbox's vocabulary. */
function inboxStatusFor(
  status: VersionSignatureStatus,
): "sent" | "viewed" | "completed" | "rejected" | "voided" {
  switch (status) {
    case "draft":
    case "sent":
      return "sent";
    case "viewed":
      return "viewed";
    case "signed":
      return "completed";
    case "declined":
      return "rejected";
    case "voided":
      return "voided";
  }
}

/**
 * Read the document from Documenso again and bring the current version
 * up to it: its status, its signers and the countersignature, and the
 * signed copy. For an event that never arrived or arrived without what
 * it needed (PR 352 review). Forward only, and nothing already on the
 * record is replaced.
 */
export async function refreshSowFromDocumenso(
  formData: FormData,
): Promise<SowActionResult> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return { ok: false, message: "Admin only." };
  const versionId = String(formData.get("versionId") ?? "").trim();
  const [row] = await db
    .select({
      id: sowVersions.id,
      documensoId: sowVersions.documensoId,
      signatureStatus: sowVersions.signatureStatus,
      hasCopy: sql<boolean>`${sowVersions.pdfBase64} is not null`,
      projectId: sows.projectId,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .where(eq(sowVersions.id, versionId))
    .limit(1);
  if (!row?.documensoId) return { ok: false, message: "No such SOW version." };

  let doc: Awaited<ReturnType<typeof getDocument>>;
  try {
    doc = await getDocument(row.documensoId);
  } catch (err) {
    return {
      ok: false,
      message: `Could not read the document from Documenso: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const now = new Date().toISOString();
  const status = versionStatusOfDocument(doc);
  const recipients = recipientsOf(doc);
  const moved = versionAhead(status, row.signatureStatus)
    ? await advanceSowVersion(db, {
        versionId: row.id,
        status,
        recipients,
        completedAt: doc.completedAt,
        now,
      })
    : null;
  const filledIn = await fillInCountersignature(row.id, recipients, now);
  const signed = (moved ?? row.signatureStatus) === "signed";
  const copy = signed && !row.hasCopy ? await storeSignedCopy(row.id, row.documensoId) : null;
  if (signed) await recordExecutedSow(row.id);

  if (moved || filledIn || copy?.stored) {
    await logAuditEvent({
      actorUserId: admin.id,
      actorRoleSnapshot: snapshotActorRole(admin),
      action: "sow.refreshed_from_documenso",
      resourceKind: "sow_version",
      resourceId: row.id,
      before: { signatureStatus: row.signatureStatus },
      after: {
        signatureStatus: moved ?? row.signatureStatus,
        countersignatureFilledIn: filledIn,
        signedCopyStored: copy?.stored ?? false,
      },
      reason: "Checked with Documenso again by an admin.",
    });
  }
  revalidateSow(row.projectId);
  const changed = [
    moved ? `now ${moved}` : null,
    filledIn ? "countersignature filled in" : null,
    copy?.stored ? "signed copy stored" : null,
  ].filter(Boolean);
  if (changed.length > 0) {
    return { ok: true, message: `Brought up to date with Documenso: ${changed.join(", ")}.` };
  }
  const owner = recipients.find((r) => r.email === accountOwnerEmail());
  return {
    ok: true,
    message:
      status === "signed" && !owner
        ? `Documenso lists ${recipients.length} ${recipients.length === 1 ? "recipient" : "recipients"} and the account owner is not one of them.`
        : "Nothing new in Documenso.",
  };
}

/**
 * Fetch the signed copy again for an executed version that does not
 * have one, after a failure the version records.
 */
export async function refetchSowSignedCopy(formData: FormData): Promise<void> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return;
  const versionId = String(formData.get("versionId") ?? "").trim();
  const [row] = await db
    .select({
      id: sowVersions.id,
      documensoId: sowVersions.documensoId,
      signatureStatus: sowVersions.signatureStatus,
      hasCopy: sql<boolean>`${sowVersions.pdfBase64} is not null`,
      projectId: sows.projectId,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .where(eq(sowVersions.id, versionId))
    .limit(1);
  if (!row?.documensoId || row.signatureStatus !== "signed" || row.hasCopy) return;
  const copy = await storeSignedCopy(row.id, row.documensoId);
  if (copy.stored) {
    await logAuditEvent({
      actorUserId: admin.id,
      actorRoleSnapshot: snapshotActorRole(admin),
      action: "sow.signed_copy_stored",
      resourceKind: "sow_version",
      resourceId: row.id,
      after: { envelopeId: row.documensoId },
      reason: "Signed copy fetched again by an admin.",
    });
  }
  revalidateSow(row.projectId);
}

/**
 * Set aside an inbox document that is not a SOW (an NDA sent by hand,
 * say), so the inbox only holds what still needs a decision.
 */
/**
 * Push a won deal to HubSpot again (PR 354 review).
 *
 * The contract page offers this when the SOW is executed and HubSpot
 * has not accepted the move to closed won. Says what happened, so a
 * second refusal is visible rather than silent.
 */
export async function retryHubspotDealWon(formData: FormData): Promise<SowActionResult> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return { ok: false, message: "Admin only." };
  const projectId = String(formData.get("projectId") ?? "").trim();
  const synced = await pushDealWon(projectId);
  revalidateSow(projectId);
  if (synced === null) {
    return { ok: false, message: "Nothing to push: this contract is not won, or has no HubSpot deal." };
  }
  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    after: { hubspotWonPushed: synced },
    reason: "Pushed the won deal to HubSpot again from the contract page.",
  });
  return synced
    ? { ok: true, message: "HubSpot now shows the deal as closed won." }
    : { ok: false, message: "HubSpot refused it again. The reason is on the contract." };
}

/**
 * The returning-client exception to decision 4 (contract flow PR 5).
 *
 * Work on a contract waits on its executed SOW. A client who has
 * worked with the cooperative before may start sooner, when an admin
 * records it here with a reason. The contract page suggests it when
 * the client has a completed contract on record, and an admin can
 * grant it either way, because many contracts predate client records.
 *
 * Written once, guarded on its own column, so two admins granting at
 * once leave one record. Who, when and why are kept on the contract
 * as well as in the audit log, because audit writes are best-effort.
 */
export async function grantSowWaiver(formData: FormData): Promise<SowActionResult> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return { ok: false, message: "Admin only." };
  const projectId = String(formData.get("projectId") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  if (reason.length < 10) {
    return {
      ok: false,
      message:
        "Say why this client may start before the SOW is signed, for example which earlier engagement they completed.",
    };
  }

  const state = await paperworkFor(projectId);
  if (!state || state.kind === "not_required") {
    return { ok: false, message: "Contract not found." };
  }
  if (state.kind === "executed") {
    return { ok: false, message: "The SOW is already executed, so work can start. There is nothing to waive." };
  }
  if (state.kind === "waived") {
    return { ok: false, message: "An exception is already recorded on this contract." };
  }

  const evidence = await completedContractsForSameClient(projectId);
  const now = new Date().toISOString();
  const [granted] = await db
    .update(projects)
    .set({
      sowWaivedAt: now,
      sowWaivedByUserId: admin.id,
      sowWaiverReason: reason,
      updatedAt: now,
    })
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.kind, "contract"),
        isNull(projects.sowWaivedAt),
      ),
    )
    .returning({ id: projects.id });
  if (!granted) {
    return { ok: false, message: "An exception was recorded on this contract a moment ago. Reload to see it." };
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.sow_waived",
    resourceKind: "project",
    resourceId: projectId,
    before: { paperwork: state.kind },
    after: {
      sowWaivedAt: now,
      completedContractsOnRecord: evidence.map((c) => c.id),
    },
    reason,
  });

  revalidateSow(projectId);
  revalidatePath("/admin/contracts");
  revalidatePath(`/projects/${projectId}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Recorded. Work on this contract can start before the SOW is signed." };
}

export async function dismissInboxDocument(formData: FormData): Promise<void> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return;
  const documensoId = String(formData.get("documensoId") ?? "").trim();
  const now = new Date().toISOString();
  const [row] = await db
    .update(documensoInbox)
    .set({ dismissedAt: now, dismissedByUserId: admin.id })
    .where(
      and(
        eq(documensoInbox.documensoId, documensoId),
        isNull(documensoInbox.attachedAt),
        isNull(documensoInbox.dismissedAt),
      ),
    )
    .returning({ title: documensoInbox.title });
  if (row) {
    await logAuditEvent({
      actorUserId: admin.id,
      actorRoleSnapshot: snapshotActorRole(admin),
      action: "documenso_inbox.dismissed",
      resourceKind: "documenso_inbox",
      resourceId: documensoId,
      after: { dismissedAt: now, title: row.title },
      reason: "Set aside: not a SOW for any contract.",
    });
  }
  revalidatePath("/admin/agreements");
}

function filingMessage(o: Awaited<ReturnType<typeof fileExecutedSow>>): SowActionResult {
  switch (o.kind) {
    case "filed":
      return { ok: true, message: "Filed in the agreements registry." };
    case "already_filed":
      return { ok: true, message: "It was already in the agreements registry." };
    case "not_executed":
      return { ok: false, message: "This version is not executed, so there is nothing to file." };
    case "none":
      return {
        ok: false,
        message: "Nobody outside the cooperative signed this version, so there is no client to file it under.",
      };
    case "ambiguous":
      return { ok: false, message: "More than one person outside the cooperative signed. Pick the client's signer." };
    case "not_a_candidate":
      return { ok: false, message: "That person did not sign this version for the client. Pick one of the signers listed." };
  }
}

/**
 * Files an executed SOW version that is not in the agreements registry
 * yet (PR 360 review): one executed before filing existed, one whose
 * filing failed, or one where an admin has to say who signed for the
 * client. Writes the same row the webhook would, through the same
 * function, so a retry and the first attempt cannot differ.
 */
export async function fileSowAgreement(formData: FormData): Promise<SowActionResult> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return { ok: false, message: "Admin only." };
  const versionId = String(formData.get("versionId") ?? "").trim();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const signerEmail = String(formData.get("signerEmail") ?? "").trim() || null;
  if (!versionId) return { ok: false, message: "No SOW version given." };
  try {
    const outcome = await fileExecutedSow(versionId, signerEmail);
    if (projectId) revalidateSow(projectId);
    else revalidatePath("/admin/agreements");
    return filingMessage(outcome);
  } catch (err) {
    console.error("[sow] filing from the contract page failed", versionId, err);
    return { ok: false, message: "Filing failed. Nothing was written; try again." };
  }
}

/**
 * The registry's sweep: files every executed SOW that is not on file
 * and whose client signer is clear. The rest are listed with the
 * reason, for an admin to settle on the contract page.
 */
export async function fileAllUnfiledSows(_formData: FormData): Promise<SowActionResult> {
  const admin = await getCurrentUser();
  if (!admin?.isAdmin) return { ok: false, message: "Admin only." };
  const pending = await unfiledExecutedSows();
  let filed = 0;
  let undecided = 0;
  let failed = 0;
  for (const p of pending) {
    try {
      const o = await fileExecutedSow(p.versionId);
      if (o.kind === "filed" || o.kind === "already_filed") filed++;
      else undecided++;
    } catch (err) {
      console.error("[sow] sweep filing failed", p.versionId, err);
      failed++;
    }
  }
  revalidatePath("/admin/agreements");
  const parts = [`Filed ${filed} of ${pending.length}.`];
  if (undecided > 0) parts.push(`${undecided} need a decision on the contract page.`);
  if (failed > 0) parts.push(`${failed} failed; try again.`);
  return { ok: failed === 0, message: parts.join(" ") };
}
