/**
 * Download the signed copy of a SOW version, as fetched from Documenso
 * on completion (PR 3).
 *
 * Same shape as the invoice source-document route, deliberately: 404
 * rather than 403 for a non-admin, attachment rather than inline,
 * no-store, nosniff. A SOW carries the client's name, the price and
 * the terms; nothing here reaches talent.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { sowVersions } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth-stub";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user?.isAdmin) return new Response("Not found", { status: 404 });

  const { id } = await context.params;
  if (!/^[\w-]{1,80}$/.test(id)) {
    return new Response("Not found", { status: 404 });
  }

  const [row] = await db
    .select({
      content: sowVersions.pdfBase64,
      versionNumber: sowVersions.versionNumber,
      documensoId: sowVersions.documensoId,
    })
    .from(sowVersions)
    .where(eq(sowVersions.id, id))
    .limit(1);
  if (!row?.content) return new Response("Not found", { status: 404 });

  const bytes = Buffer.from(row.content, "base64");
  const name = `SOW-v${row.versionNumber}-documenso-${row.documensoId ?? "unknown"}-signed.pdf`;
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\w. -]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
