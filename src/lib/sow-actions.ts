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
  countersignedAt,
  parseDocumensoRef,
  recipientsOf,
  storeSignedCopy,
  versionStatusOfDocument,
} from "@/lib/sow-documents";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";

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
  try {
    ({ versionId, versionNumber, supersededId } = await db.transaction(async (tx) => {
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
      await tx
        .update(documensoInbox)
        .set({ attachedSowVersionId: id, attachedAt: now })
        .where(eq(documensoInbox.documensoId, documensoId));

      return {
        versionId: id,
        versionNumber: number,
        supersededId: superseded[0]?.id ?? null,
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
      signatureStatus: status,
      title,
      source: picked ? "inbox" : "pasted",
    },
    reason: changeNote || `Documenso document ${documensoId} attached as SOW v${versionNumber}.`,
  });

  let copyNote = "";
  if (status === "signed") {
    const copy = await storeSignedCopy(versionId, documensoId);
    copyNote = copy.stored
      ? " The signed copy is stored."
      : ` The signed copy could not be fetched: ${copy.error}`;
  }

  revalidateSow(projectId);
  return {
    ok: true,
    message: `Attached as SOW v${versionNumber}${supersededId ? ", replacing the previous version" : ""}.${copyNote}`,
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
