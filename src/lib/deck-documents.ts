/**
 * The documents on a deck, without their bytes. The bytes are only
 * ever read by the download route.
 */
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentationDocuments } from "@/db/schema";
import type { DeckDocument } from "@/lib/deck-document-files";

export async function deckDocuments(presentationId: string): Promise<DeckDocument[]> {
  return db
    .select({
      id: candidatePresentationDocuments.id,
      label: candidatePresentationDocuments.label,
      fileName: candidatePresentationDocuments.fileName,
      sizeBytes: candidatePresentationDocuments.sizeBytes,
      hasCover: sql<boolean>`${candidatePresentationDocuments.coverBase64} is not null`,
    })
    .from(candidatePresentationDocuments)
    .where(eq(candidatePresentationDocuments.presentationId, presentationId))
    .orderBy(asc(candidatePresentationDocuments.createdAt));
}
