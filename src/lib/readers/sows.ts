/**
 * Readers for the SOW record and the Documenso inbox (PR 3). The
 * writers are src/lib/sow-actions.ts and the Documenso webhook, both
 * through src/lib/sow-documents.ts. Never selects pdf_base64 for a
 * list: a signed copy can be megabytes.
 */
import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { documensoInbox, projects, sows, sowVersions } from "@/db/schema";

export async function getSowVersionsForProject(projectId: string) {
  return db
    .select({
      id: sowVersions.id,
      versionNumber: sowVersions.versionNumber,
      origin: sowVersions.origin,
      title: sowVersions.title,
      documensoId: sowVersions.documensoId,
      signatureStatus: sowVersions.signatureStatus,
      recipients: sowVersions.recipients,
      sentAt: sowVersions.sentAt,
      signedAt: sowVersions.signedAt,
      countersignedAt: sowVersions.countersignedAt,
      supersededAt: sowVersions.supersededAt,
      changeNote: sowVersions.changeNote,
      pdfBytes: sowVersions.pdfBytes,
      hasSignedCopy: sql<boolean>`${sowVersions.pdfBase64} is not null`,
      pdfFetchError: sowVersions.pdfFetchError,
      createdAt: sowVersions.createdAt,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .where(eq(sows.projectId, projectId))
    .orderBy(desc(sowVersions.versionNumber));
}

export type SowVersionRow = Awaited<ReturnType<typeof getSowVersionsForProject>>[number];

/** Documents still waiting for an admin to attach or set aside. */
export async function getOpenInboxDocuments() {
  return db
    .select()
    .from(documensoInbox)
    .where(and(isNull(documensoInbox.attachedAt), isNull(documensoInbox.dismissedAt)))
    .orderBy(desc(documensoInbox.lastEventAt));
}

/** How many were attached or set aside, so an empty inbox can say why. */
export async function getInboxResolvedCounts() {
  const [row] = await db
    .select({
      attached: sql<number>`count(*) filter (where ${documensoInbox.attachedAt} is not null)::int`,
      dismissed: sql<number>`count(*) filter (where ${documensoInbox.dismissedAt} is not null)::int`,
    })
    .from(documensoInbox);
  return row ?? { attached: 0, dismissed: 0 };
}

/** Contracts a SOW can be attached to. */
export async function getAttachableContracts() {
  return db
    .select({ id: projects.id, title: projects.title, status: projects.status })
    .from(projects)
    .where(and(eq(projects.kind, "contract"), ne(projects.status, "cancelled")))
    .orderBy(asc(projects.title));
}

