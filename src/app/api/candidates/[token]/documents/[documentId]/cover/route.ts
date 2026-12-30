/**
 * The picture on a packet document's cover. Same credential and same
 * scope as the document itself: the deck token, and only that deck.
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
    .select({ cover: candidatePresentationDocuments.coverBase64 })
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
  if (!doc?.cover) return missing();

  return new Response(new Uint8Array(Buffer.from(doc.cover, "base64")), {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
