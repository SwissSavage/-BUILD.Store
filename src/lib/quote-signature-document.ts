/**
 * Withdrawing a quote's signing document when the approval it was made
 * for no longer stands.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (PR 341 review, 2026-12-11)
 *
 * Approval uploads a signing document to Documenso after the approval
 * commits, and reopening clears the document id from the quote. Two
 * gaps followed. The upload could finish after a reopen (or after a
 * second approval) and write its id back onto a quote it no longer
 * belonged to. And a reopen left the old document live, so the client
 * could still sign it; the webhook, finding no matching id, dropped
 * the signature without telling anyone.
 *
 * Now the id is only written while the approval that made the document
 * still stands, a document that lost its approval is withdrawn here,
 * a reopen withdraws the one it clears, and a signature that lands on
 * a withdrawn document reaches the admins instead of vanishing.
 *
 * Plain server module, not "use server": nothing here is a form action.
 * ─────────────────────────────────────────────────────────────
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { deleteDocument } from "@/lib/documenso";
import { notify } from "@/lib/writers/notifications";
import { logAuditEvent } from "@/lib/writers/audit-log";

async function tellAdmins(title: string, body: string): Promise<void> {
  const admins = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.isAdmin, true));
  for (const admin of admins) {
    await notify({
      userId: admin.id,
      kind: "agreement_signature_completed",
      title,
      body,
      href: "/admin/cooperative-quotes",
    });
  }
}

/**
 * Withdraw a signing document in Documenso. Best effort: a failure is
 * recorded and sent to the admins, never thrown, because the decision
 * that made the document stale has already been committed.
 */
export async function withdrawQuoteSignatureDocument(input: {
  quoteId: string;
  clientDisplayName: string;
  documentId: string;
  reason: "reopened" | "approval_no_longer_stands";
}): Promise<boolean> {
  const why =
    input.reason === "reopened"
      ? "the client reopened the quote"
      : "the approval it was made for was reopened or replaced while it was being created";
  try {
    await deleteDocument(input.documentId);
    await logAuditEvent({
      actorUserId: null,
      actorRoleSnapshot: "system",
      action: "quote.signature_document_withdrawn",
      resourceKind: "cooperative_quote",
      resourceId: input.quoteId,
      before: { documensoId: input.documentId },
      after: { withdrawn: true },
      reason: `Signing document ${input.documentId} withdrawn: ${why}.`,
    });
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      "[quote] signing document withdrawal failed",
      input.quoteId,
      input.documentId,
      err,
    );
    await logAuditEvent({
      actorUserId: null,
      actorRoleSnapshot: "system",
      action: "quote.signature_document_withdrawn",
      resourceKind: "cooperative_quote",
      resourceId: input.quoteId,
      before: { documensoId: input.documentId },
      after: {
        withdrawn: false,
        error: err instanceof Error ? err.message : String(err),
      },
      reason: `Could not withdraw signing document ${input.documentId} after ${why}.`,
    });
    await tellAdmins(
      `Withdraw ${input.clientDisplayName}'s old signing document`,
      `Documenso document ${input.documentId} could not be withdrawn after ${why}. Delete it in Documenso so the client cannot sign terms that no longer stand.`,
    );
    return false;
  }
}

/**
 * A signature arrived on a document the quote no longer holds. It is
 * not the signature of the current approval, so it is not recorded as
 * one, but the client did sign something and someone has to know.
 */
export async function reportSignatureOnWithdrawnDocument(input: {
  quoteId: string;
  clientDisplayName: string;
  documentId: string;
  heldDocumentId: string | null;
}): Promise<void> {
  await logAuditEvent({
    actorUserId: null,
    actorRoleSnapshot: "system",
    action: "quote.signature_on_withdrawn_document",
    resourceKind: "cooperative_quote",
    resourceId: input.quoteId,
    before: { heldDocumensoId: input.heldDocumentId },
    after: { signedDocumensoId: input.documentId },
    reason: `The client signed document ${input.documentId}, which quote ${input.quoteId} no longer holds. Not recorded as the quote's signature.`,
  });
  await tellAdmins(
    `${input.clientDisplayName} signed a withdrawn quote document`,
    `Documenso document ${input.documentId} was signed after the quote was reopened or re-approved, so it is not this quote's signature. Check with the client which terms they mean to accept.`,
  );
}
