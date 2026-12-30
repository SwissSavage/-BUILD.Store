/**
 * The optional proposal packet on a candidate deck. See drizzle/0074.
 *
 * Admin only. Everything here is live on the client's link as soon as
 * it is saved, like the rest of the deck. Problems the admin can fix
 * come back as values, because Next hides a thrown message in
 * production.
 */
"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, count, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentationDocuments, candidatePresentations } from "@/db/schema";
import { requireAdmin } from "@/lib/auth-stub";
import {
  MAX_PACKET_DOCUMENTS,
  MAX_PACKET_FILE_BYTES,
  packetFileType,
  packetLabel,
} from "@/lib/deck-document-files";
import { processImage } from "@/lib/image-processing";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";

type Result = { ok: true } | { ok: false; reason: string };

async function findDeck(presentationId: string) {
  const [deck] = await db
    .select({
      id: candidatePresentations.id,
      jobId: candidatePresentations.jobId,
      clientToken: candidatePresentations.clientToken,
      packetNote: candidatePresentations.packetNote,
    })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, presentationId))
    .limit(1);
  return deck ?? null;
}

type Deck = NonNullable<Awaited<ReturnType<typeof findDeck>>>;

async function record(
  admin: Awaited<ReturnType<typeof requireAdmin>>,
  deck: Deck,
  reason: string,
  after: Record<string, unknown>,
  before: Record<string, unknown> | null = null,
) {
  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "candidate_deck.packet_changed",
    resourceKind: "user",
    resourceId: deck.id,
    before,
    after,
    reason,
  });
  revalidatePath(`/admin/jobs/${deck.jobId}/deck/${deck.id}`);
  revalidatePath(`/candidates/${deck.clientToken}`);
}

/** Save the message and the document names together. */
export async function saveDeckPacket(formData: FormData): Promise<Result> {
  const admin = await requireAdmin();
  const deck = await findDeck(String(formData.get("presentationId") ?? ""));
  if (!deck) return { ok: false, reason: "Deck not found." };
  const note = String(formData.get("packetNote") ?? "").trim().slice(0, 20_000) || null;

  await db
    .update(candidatePresentations)
    .set({ packetNote: note })
    .where(eq(candidatePresentations.id, deck.id));

  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("label__")) continue;
    const label = String(value).trim().slice(0, 120);
    if (!label) continue;
    await db
      .update(candidatePresentationDocuments)
      .set({ label })
      .where(
        and(
          eq(candidatePresentationDocuments.id, key.slice("label__".length)),
          eq(candidatePresentationDocuments.presentationId, deck.id),
        ),
      );
  }

  await record(admin, deck, "Proposal packet message saved.", { note }, { note: deck.packetNote });
  return { ok: true };
}

/** One file per call, so several files never share one size limit. */
export async function addDeckDocument(formData: FormData): Promise<Result> {
  const admin = await requireAdmin();
  const deck = await findDeck(String(formData.get("presentationId") ?? ""));
  if (!deck) return { ok: false, reason: "Deck not found." };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, reason: "That file is empty." };
  }
  if (file.size > MAX_PACKET_FILE_BYTES) {
    return { ok: false, reason: `${file.name} is over 7 MB.` };
  }

  const [{ n }] = await db
    .select({ n: count() })
    .from(candidatePresentationDocuments)
    .where(eq(candidatePresentationDocuments.presentationId, deck.id));
  if (n >= MAX_PACKET_DOCUMENTS) {
    return { ok: false, reason: `A packet holds ${MAX_PACKET_DOCUMENTS} documents. Remove one first.` };
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const mimeType = packetFileType(file.name, bytes);
  if (!mimeType) {
    return { ok: false, reason: `${file.name} is not a PDF, Word, Excel or PowerPoint file.` };
  }

  const id = `cdoc_${randomUUID()}`;
  await db.insert(candidatePresentationDocuments).values({
    id,
    presentationId: deck.id,
    label: packetLabel(file.name),
    fileName: file.name.slice(0, 200),
    mimeType,
    sizeBytes: bytes.length,
    contentBase64: bytes.toString("base64"),
    createdAt: new Date().toISOString(),
    createdByUserId: admin.id,
  });
  await record(admin, deck, `Document added to the packet: ${file.name}.`, { id, fileName: file.name });
  return { ok: true };
}

/**
 * Put a picture on a document's cover. Resized and re-encoded first,
 * so what is stored is small, is certainly an image, and carries
 * nothing the original file did.
 */
export async function setDeckDocumentCover(formData: FormData): Promise<Result> {
  const admin = await requireAdmin();
  const deck = await findDeck(String(formData.get("presentationId") ?? ""));
  if (!deck) return { ok: false, reason: "Deck not found." };
  const documentId = String(formData.get("documentId") ?? "");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, reason: "That picture is empty." };
  }
  if (file.size > MAX_PACKET_FILE_BYTES) {
    return { ok: false, reason: `${file.name} is over 7 MB.` };
  }

  let cover: string;
  try {
    const variants = await processImage(Buffer.from(await file.arrayBuffer()));
    const medium = variants.find((v) => v.name === "medium");
    if (!medium) throw new Error("no medium variant");
    cover = medium.bytes.toString("base64");
  } catch (error) {
    console.error("[deck-packet] cover could not be read", documentId, error);
    return { ok: false, reason: `${file.name} is not a picture we can read. Use a PNG or JPG.` };
  }

  const [done] = await db
    .update(candidatePresentationDocuments)
    .set({ coverBase64: cover })
    .where(
      and(
        eq(candidatePresentationDocuments.id, documentId),
        eq(candidatePresentationDocuments.presentationId, deck.id),
      ),
    )
    .returning({ fileName: candidatePresentationDocuments.fileName });
  if (!done) return { ok: false, reason: "That document is no longer on the packet." };
  await record(admin, deck, `Cover picture set on ${done.fileName}.`, { documentId });
  return { ok: true };
}

export async function removeDeckDocument(
  presentationId: string,
  documentId: string,
): Promise<Result> {
  const admin = await requireAdmin();
  const deck = await findDeck(String(presentationId));
  if (!deck) return { ok: false, reason: "Deck not found." };
  const [gone] = await db
    .delete(candidatePresentationDocuments)
    .where(
      and(
        eq(candidatePresentationDocuments.id, String(documentId)),
        eq(candidatePresentationDocuments.presentationId, deck.id),
      ),
    )
    .returning({ fileName: candidatePresentationDocuments.fileName });
  if (!gone) return { ok: false, reason: "That document is already gone." };
  await record(
    admin,
    deck,
    `Document removed from the packet: ${gone.fileName}.`,
    { removed: documentId },
    { fileName: gone.fileName },
  );
  return { ok: true };
}
