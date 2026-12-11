/**
 * What a client is allowed to see about money and resolution on their
 * own engagement.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS IS ITS OWN READER (2026-12-11)
 *
 * Jamar: the tracker link "should include milestones, payment and
 * resolution timelines for transparency."
 *
 * The client tracker previously showed milestones only, and the admin
 * copy beside the link said in so many words that it shows "no rates,
 * no payouts and no attachments." Part of that stays true and part of
 * it does not. The client may now see what they were invoiced and what
 * they paid, because those are their own numbers and they already have
 * them on the invoice. They still may not see what any builder was
 * paid or what FM kept.
 *
 * So the boundary is drawn HERE, in one function, rather than in JSX
 * on a public page. A page that selects its own columns is one careless
 * line away from rendering a payout, and the thing standing between a
 * client and the 85/15 should not be a `<div>`.
 *
 * What crosses the line:
 *   - invoice number, status, total, amount paid
 *   - issued / due / paid dates
 *   - the recorded disposition and when it was recorded
 *
 * What never does:
 *   - talent_to_coop invoices, in either direction of the split
 *   - remittances, revenue splits, pool allocations
 *   - the disposition REASON, which is written for admins and names
 *     people
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices, projects } from "@/db/schema";

export interface ClientInvoiceLine {
  id: string;
  /** The number on the document the client actually received. */
  number: string;
  status: "draft" | "issued" | "partially_received" | "received" | "void";
  total: number;
  paidAmount: number;
  issuedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
}

export interface ClientResolution {
  kind: "stop" | "rebate" | "replace";
  at: string | null;
}

/**
 * Client-facing invoices for one engagement, oldest first.
 *
 * Restricted to the two directions that bill the client. A
 * `talent_to_coop` invoice is a builder's own document and has no
 * business on this page, so it is excluded in the WHERE rather than
 * filtered afterwards — a filter is a step somebody can delete.
 *
 * Drafts are excluded too. A draft is FM thinking out loud, and
 * showing one to a client turns an internal guess into a number they
 * will hold us to.
 */
export async function clientInvoicesFor(
  projectId: string,
): Promise<ClientInvoiceLine[]> {
  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.number,
      sourceDocumentNumber: invoices.sourceDocumentNumber,
      status: invoices.status,
      total: invoices.total,
      paidAmount: invoices.paidAmount,
      issuedAt: invoices.issuedAt,
      dueAt: invoices.dueAt,
      paidAt: invoices.paidAt,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.contractId, projectId),
        inArray(invoices.direction, ["coop_to_client", "retroactive_receipt"]),
        inArray(invoices.status, [
          "issued",
          "partially_received",
          "received",
          "void",
        ]),
      ),
    )
    .orderBy(asc(invoices.issuedAt));

  return rows.map((r) => ({
    id: r.id,
    // Prefer the number on the document they were actually sent. FM's
    // own `number` is minted here and means nothing to them.
    number: r.sourceDocumentNumber ?? r.number,
    status: r.status,
    // numeric() comes back as a string from node-postgres. Parsing at
    // the reader boundary keeps every caller from rediscovering that.
    total: Number(r.total ?? 0),
    paidAmount: Number(r.paidAmount ?? 0),
    issuedAt: r.issuedAt,
    dueAt: r.dueAt,
    paidAt: r.paidAt,
  }));
}

/**
 * The recorded direction, without the reason.
 *
 * A disposition is a statement about how an engagement landed, and the
 * client is a party to that. The reason beside it is an internal note
 * that names the people involved, so it stays behind the admin wall.
 */
export async function clientResolutionFor(
  projectId: string,
): Promise<ClientResolution | null> {
  const [row] = await db
    .select({
      kind: projects.dispositionKind,
      at: projects.dispositionAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!row?.kind) return null;
  return { kind: row.kind, at: row.at };
}
