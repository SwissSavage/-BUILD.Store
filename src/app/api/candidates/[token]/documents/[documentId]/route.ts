/**
 * One document from a deck's proposal packet, for whoever holds the
 * deck link.
 *
 * Everything served here was uploaded by an admin for this client to
 * read. Resumes are not, and have no public route on purpose: see
 * resume-depersonalize.ts.
 *
 * The document has to belong to the deck this token opens. Anything
 * else is a 404, so the route never confirms that an id exists.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentationDocuments, candidatePresentations } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string; documentId: string }> },
) {
  const { token, documentId } = await context.params;
  const missing = () => new Response("Not found", { status: 404 });
  if (!/^[\w-]{1,128}$/.test(token) || !/^[\w-]{1,64}$/.test(documentId)) return missing();

  const [doc] = await db
    .select({
      fileName: candidatePresentationDocuments.fileName,
      mimeType: candidatePresentationDocuments.mimeType,
      content: candidatePresentationDocuments.contentBase64,
    })
    .from(candidatePresentationDocuments)
    .innerJoin(
      candidatePresentations,
      eq(candidatePresentations.id, candidatePresentationDocuments.presentationId),
    )
    .where(
      and(
        eq(candidatePresentationDocuments.id, documentId),
        eq(candidatePresentations.clientToken, token),
      ),
    )
    .limit(1);
  if (!doc) return missing();

  // A PDF opens in the tab. Office files have nothing to open in one.
  const how = doc.mimeType === "application/pdf" ? "inline" : "attachment";
  return new Response(new Uint8Array(Buffer.from(doc.content, "base64")), {
    headers: {
      "Content-Type": doc.mimeType,
      "Content-Disposition": `${how}; filename="${doc.fileName.replace(/[^\w. -]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
