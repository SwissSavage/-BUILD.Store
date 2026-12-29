/**
 * The resume on a candidate card, for the client holding the deck.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-30)
 *
 * Every candidate attached a resume and the client asked to see them.
 * The only route to the bytes required an admin session, so the
 * answer was to email three PDFs separately and hope they got read
 * beside the right card.
 *
 * This is the admin route with the authorisation swapped: instead of
 * "are you an admin", it asks "is this person holding a deck that
 * this candidate is on". The deck token is the credential, the same
 * way it is for the deck itself and for a cooperative quote.
 *
 * ── What that means, said plainly ──
 *
 * Anyone with the deck link can download the resumes of the people on
 * that deck. That is the point, and it is also the cost: a resume
 * carries a phone number and usually an address, and the link is
 * unauthenticated and forwardable. The deck already carried names and
 * rates, so this widens what leaks rather than creating the leak, but
 * it widens it toward the most sensitive thing on the row.
 *
 * So the scope is drawn tight. The application has to be on this
 * exact deck. A token for another deck, or an application id that was
 * taken off this one, gets a 404 like anything else that does not
 * exist.
 *
 * Everything else is lifted from the admin route because it already
 * got the hard parts right: 404 rather than 403 so the route never
 * confirms an id exists, attachment rather than inline, no-store,
 * nosniff.
 * ─────────────────────────────────────────────────────────────
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobApplications } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string; applicationId: string }> },
) {
  const { token, applicationId } = await context.params;
  if (!/^[\w-]{1,128}$/.test(token) || !/^[\w-]{1,64}$/.test(applicationId)) {
    return new Response("Not found", { status: 404 });
  }

  const [deck] = await db
    .select({ candidates: candidatePresentations.candidates })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.clientToken, token))
    .limit(1);
  if (!deck) return new Response("Not found", { status: 404 });

  // On this deck, right now. Someone taken off it stops being
  // readable through it, which is what taking them off means.
  const onDeck = (deck.candidates ?? []).some(
    (c) => c.applicationId === applicationId,
  );
  if (!onDeck) return new Response("Not found", { status: 404 });

  const [row] = await db
    .select({
      name: jobApplications.resumeName,
      content: jobApplications.resumeBase64,
    })
    .from(jobApplications)
    .where(eq(jobApplications.id, applicationId))
    .limit(1);
  if (!row?.content || !row.name) {
    return new Response("Not found", { status: 404 });
  }

  const bytes = Buffer.from(row.content, "base64");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${row.name.replace(/[^\w. -]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
