/**
 * Recording that a client paid, in one place.
 *
 * Three writers record a client payment: "Mark received" on the
 * contract ledger, "Log payment received" on /admin/invoices, and the
 * retroactive receipt. Only the ledger wrote collectedRevenue, and it
 * counted the Builders' own invoices beside the client's. The other
 * two wrote the invoice row and nothing else, so a contract paid
 * through /admin/invoices or closed by a retroactive receipt never
 * reached the settle page, which refuses without collectedRevenue.
 *
 * All three now call recordClientCollection after the invoice row is
 * written. The arithmetic is in collection-math.ts.
 *
 * Not a "use server" module: nothing here checks who is asking, so it
 * must not be a public endpoint. Callers are admin-gated actions.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices, projects } from "@/db/schema";
import {
  CLIENT_PAYMENT_DIRECTIONS,
  collectedRevenueCents,
  isClientPayment,
} from "@/lib/collection-math";
import { creditReserveOnInvoiceCollection } from "@/lib/reserve-actions";

/**
 * Recompute collectedRevenue from the contract's fully received client
 * payments and write it. Recomputed from the rows every time rather
 * than added to, so running it twice, or after an earlier wrong total,
 * lands on the same figure. The project row is locked so two payments
 * recorded together serialize instead of racing.
 */
export async function recordCollectedRevenue(
  contractId: string,
): Promise<{ collected: string | null }> {
  return db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, contractId))
      .for("update");
    if (!project) return { collected: null };

    const rows = await tx
      .select({
        direction: invoices.direction,
        status: invoices.status,
        paidAmount: invoices.paidAmount,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.contractId, contractId),
          inArray(invoices.direction, [...CLIENT_PAYMENT_DIRECTIONS]),
          eq(invoices.status, "received"),
        ),
      );
    const cents = collectedRevenueCents(rows);
    const collected = cents > 0 ? (cents / 100).toFixed(2) : null;
    const now = new Date().toISOString();
    await tx
      .update(projects)
      .set({
        collectedRevenue: collected,
        collectedAt: collected ? now : null,
        updatedAt: now,
      })
      .where(eq(projects.id, contractId));
    return { collected };
  });
}

/**
 * The step every client-payment writer takes once an invoice is fully
 * received: recompute collectedRevenue, then fund the reserve with the
 * bonus margin. A Builder invoice, or a payment with no contract, does
 * neither.
 */
export async function recordClientCollection(invoice: {
  id: string;
  direction: string;
  status: string;
  contractId: string | null;
}): Promise<void> {
  if (!invoice.contractId) return;
  if (!isClientPayment(invoice.direction)) return;
  if (invoice.status !== "received") return;
  await recordCollectedRevenue(invoice.contractId);
  await creditReserveOnInvoiceCollection({
    projectId: invoice.contractId,
    invoiceId: invoice.id,
  });
}
