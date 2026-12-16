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
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-13, Bayu's review of #364)
 *
 * Recording a payment is two commits: the invoice row, then this
 * step. Two things followed from that.
 *
 * 1. A contract paid before this PR keeps whatever collectedRevenue
 *    the old code stored. The ledger used to add the Builders'
 *    invoices in, so a $10,000 client invoice beside an $8,500 Builder
 *    invoice could still read $18,500; a contract paid on
 *    /admin/invoices could still read null. Bayu: "Backfill eligible
 *    unsettled contracts from their existing client invoices, or
 *    recompute under a lock before displaying and executing
 *    settlement."
 *    Recompute, not backfill. A backfill rewrites live money figures
 *    in a migration nobody has looked at row by row, and Jamar's rule
 *    for those is the list first. So: until a contract is settled,
 *    every reader that moves money or routes work asks
 *    collectedRevenueNow, which sums the received client invoices;
 *    the two money paths (settling, the bonus decision) call
 *    collectedRevenueForMoney, which recomputes and writes under the
 *    project lock first. A settled contract keeps the figure it was
 *    settled on.
 *
 * 2. If this step fails after the invoice row commits (a dropped
 *    connection), retrying the payment is refused as already
 *    received, so the contract stays paid with stale revenue or an
 *    unfunded reserve. Bayu: "provide a durable, idempotent retry that
 *    can process an already-received invoice." collectionGaps says
 *    what is missing, counted from the rows; the ledger shows it, and
 *    "Bring collection up to date" (bringCollectionUpToDate) does what
 *    the payment would have done. Both steps were already idempotent,
 *    recomputed from rows and guarded by a unique index, so running it
 *    twice changes nothing. A failure here now says where to finish.
 * ─────────────────────────────────────────────────────────────
 *
 * Not a "use server" module: nothing here checks who is asking, so it
 * must not be a public endpoint. Callers are admin-gated actions.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices, projects, reservePoolLedger, revenueSplits } from "@/db/schema";
import {
  CLIENT_PAYMENT_DIRECTIONS,
  collectedRevenueCents,
  isClientPayment,
} from "@/lib/collection-math";
import { creditReserveOnInvoiceCollection } from "@/lib/reserve-actions";
import { marginTotalsFor, marginTotalsForInvoice } from "@/lib/margin-totals";

/**
 * Recompute collectedRevenue from the contract's fully received client
 * payments and write it. Recomputed from the rows every time rather
 * than added to, so running it twice, or after an earlier wrong total,
 * lands on the same figure. The project row is locked so two payments
 * recorded together serialize instead of racing.
 *
 * Two things it no longer does (2026-12-13, review of #364):
 * - Touch a settled contract. The splits were written on its figure;
 *   rewriting it afterwards, from a later payment or from hours recorded
 *   on a paid line, left the splits and the figure disagreeing.
 * - Write when nothing changed. collectedAt is when the money came in,
 *   and every settle or bonus decision was moving it to now.
 */
export async function recordCollectedRevenue(
  contractId: string,
): Promise<{ collected: string | null }> {
  return db.transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id, collected: projects.collectedRevenue })
      .from(projects)
      .where(eq(projects.id, contractId))
      .for("update");
    if (!project) return { collected: null };
    const [split] = await tx
      .select({ id: revenueSplits.id })
      .from(revenueSplits)
      .where(eq(revenueSplits.contractId, contractId))
      .limit(1);
    if (split) return { collected: project.collected };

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
    if ((project.collected ?? null) === collected) return { collected };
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
  /** What was already saved, for the message if this step fails. */
  saved?: string;
}): Promise<void> {
  if (!invoice.contractId) return;
  if (!isClientPayment(invoice.direction)) return;
  if (invoice.status !== "received") return;
  try {
    await recordCollectedRevenue(invoice.contractId);
    await creditReserveOnInvoiceCollection({
      projectId: invoice.contractId,
      invoiceId: invoice.id,
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(
      `${invoice.saved ?? "The payment was recorded"}, but the contract's collected revenue and reserve were not brought up to date (${why}). Open the contract ledger and use Bring collection up to date. It is safe to run more than once.`,
    );
  }
}

/** Contract ids among these that have been settled. */
async function settledAmong(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ id: revenueSplits.contractId })
    .from(revenueSplits)
    .where(inArray(revenueSplits.contractId, [...ids]));
  return new Set(rows.map((r) => r.id).filter((x): x is string => Boolean(x)));
}

/**
 * What each contract has collected, as the money paths will count it.
 * Unsettled: summed now from its fully received client payments, so a
 * figure the old code stored cannot be displayed or acted on. Settled:
 * the stored figure, which is what was split. Reads only.
 */
export async function collectedRevenueNow(
  contractIds: readonly string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (contractIds.length === 0) return out;
  const ids = [...new Set(contractIds)];
  const [stored, rows, settled] = await Promise.all([
    db
      .select({ id: projects.id, collected: projects.collectedRevenue })
      .from(projects)
      .where(inArray(projects.id, ids)),
    db
      .select({
        contractId: invoices.contractId,
        direction: invoices.direction,
        status: invoices.status,
        paidAmount: invoices.paidAmount,
      })
      .from(invoices)
      .where(
        and(
          inArray(invoices.contractId, ids),
          inArray(invoices.direction, [...CLIENT_PAYMENT_DIRECTIONS]),
          eq(invoices.status, "received"),
        ),
      ),
    settledAmong(ids),
  ]);
  const byContract = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!r.contractId) continue;
    const list = byContract.get(r.contractId) ?? [];
    list.push(r);
    byContract.set(r.contractId, list);
  }
  for (const p of stored) {
    if (settled.has(p.id)) {
      out.set(p.id, p.collected);
      continue;
    }
    const cents = collectedRevenueCents(byContract.get(p.id) ?? []);
    out.set(p.id, cents > 0 ? (cents / 100).toFixed(2) : null);
  }
  return out;
}

/**
 * The figure a money path acts on. Unsettled: recomputed and written
 * under the project lock first, so what is paid out is what the client
 * paid, whatever was stored before. Settled: the stored figure.
 */
export async function collectedRevenueForMoney(
  contractId: string,
): Promise<string | null> {
  if ((await settledAmong([contractId])).has(contractId)) {
    const [p] = await db
      .select({ collected: projects.collectedRevenue })
      .from(projects)
      .where(eq(projects.id, contractId))
      .limit(1);
    return p?.collected ?? null;
  }
  return (await recordCollectedRevenue(contractId)).collected;
}

/** Whether the collection step still has something to do. The ledger
 * panel, the notices on /admin/contracts and /admin/invoices, and
 * bringCollectionUpToDate all ask this one question. */
export function needsCollection(g: CollectionGaps | null): boolean {
  return Boolean(g) && !g!.settled && (g!.revenueStale || g!.uncredited.length > 0);
}

/**
 * Every contract whose collection did not finish. A payment's follow-up
 * step can fail after the invoice commits, and the error it throws is
 * not shown in production, so the contracts are listed where admins
 * record payments, counted from the rows.
 */
export async function contractsNeedingCollection(): Promise<{ id: string; title: string }[]> {
  const [paid, stored] = await Promise.all([
    db
      .selectDistinct({ id: invoices.contractId })
      .from(invoices)
      .where(
        and(
          inArray(invoices.direction, [...CLIENT_PAYMENT_DIRECTIONS]),
          eq(invoices.status, "received"),
        ),
      ),
    db
      .select({ id: projects.id })
      .from(projects)
      .where(isNotNull(projects.collectedRevenue)),
  ]);
  const ids = [
    ...new Set(
      [...paid, ...stored].map((r) => r.id).filter((x): x is string => Boolean(x)),
    ),
  ];
  const settled = await settledAmong(ids);
  const out: string[] = [];
  for (const id of ids) {
    if (settled.has(id)) continue;
    if (needsCollection(await collectionGaps(id))) out.push(id);
  }
  if (out.length === 0) return [];
  const titles = await db
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(inArray(projects.id, out));
  return titles.sort((a, b) => a.title.localeCompare(b.title));
}

export interface CollectionGaps {
  settled: boolean;
  /** What projects.collectedRevenue holds. */
  storedRevenue: string | null;
  /** What the received client payments come to now. */
  currentRevenue: string | null;
  revenueStale: boolean;
  /** Paid client invoices whose reserve credit is missing and can be made now. */
  uncredited: { invoiceId: string; number: string }[];
  /** Missing credits that cannot be made yet, and why. */
  blocked: { invoiceId: string; number: string; reason: string }[];
}

/**
 * What the collection step would still do on this contract, counted
 * from the rows. The ledger panel and bringCollectionUpToDate both call
 * this, so the control and its guard cannot disagree.
 */
export async function collectionGaps(contractId: string): Promise<CollectionGaps | null> {
  const [project] = await db
    .select({
      id: projects.id,
      engagementBasis: projects.engagementBasis,
      talentBaseAmount: projects.talentBaseAmount,
      talentBonusAmount: projects.talentBonusAmount,
      assignedMemberIds: projects.assignedMemberIds,
      collectedRevenue: projects.collectedRevenue,
    })
    .from(projects)
    .where(eq(projects.id, contractId))
    .limit(1);
  if (!project) return null;

  const settled = (await settledAmong([contractId])).has(contractId);
  const currentRevenue = (await collectedRevenueNow([contractId])).get(contractId) ?? null;
  const gaps: CollectionGaps = {
    settled,
    storedRevenue: project.collectedRevenue,
    currentRevenue,
    revenueStale: !settled && (project.collectedRevenue ?? null) !== currentRevenue,
    uncredited: [],
    blocked: [],
  };
  if (settled || !project.talentBonusAmount || Number(project.talentBonusAmount) <= 0) {
    return gaps;
  }

  const paid = await db
    .select({ id: invoices.id, number: invoices.number })
    .from(invoices)
    .where(
      and(
        eq(invoices.contractId, contractId),
        inArray(invoices.direction, [...CLIENT_PAYMENT_DIRECTIONS]),
        eq(invoices.status, "received"),
      ),
    )
    .orderBy(invoices.createdAt);
  if (paid.length === 0) return gaps;

  const credits = await db
    .select({ source: reservePoolLedger.sourceInvoiceId })
    .from(reservePoolLedger)
    .where(
      and(
        eq(reservePoolLedger.projectId, contractId),
        eq(reservePoolLedger.direction, "credit"),
        eq(reservePoolLedger.creditReason, "invoice_collection"),
      ),
    );

  if (project.engagementBasis !== "hourly") {
    // A fixed margin is credited once per contract, on the first paid invoice.
    if (credits.length > 0) return gaps;
    const totals = await marginTotalsFor(project);
    if (totals.ok && totals.bonusCents > 0) {
      gaps.uncredited.push({ invoiceId: paid[0].id, number: paid[0].number });
    } else if (!totals.ok) {
      gaps.blocked.push({ invoiceId: paid[0].id, number: paid[0].number, reason: totals.reason });
    }
    return gaps;
  }

  // Hourly: one credit per paid invoice. A contract still holding the
  // one-hour credit from before 0066 gets none until it is corrected from
  // the list Jamar reviews; creditReserveOnInvoiceCollection refuses the
  // same way, so this and the payment path agree.
  const legacy = credits.some((c) => !c.source);
  const creditedIds = new Set(credits.map((c) => c.source).filter(Boolean));
  for (const inv of paid) {
    if (creditedIds.has(inv.id)) continue;
    if (legacy) {
      gaps.blocked.push({
        invoiceId: inv.id,
        number: inv.number,
        reason:
          "This contract still holds the one-hour credit from before credits were made per invoice. It is corrected from the list Jamar reviews, not here.",
      });
      continue;
    }
    const totals = await marginTotalsForInvoice(project, inv.id);
    if (!totals.ok) {
      gaps.blocked.push({ invoiceId: inv.id, number: inv.number, reason: totals.reason });
    } else if (totals.bonusCents > 0) {
      gaps.uncredited.push({ invoiceId: inv.id, number: inv.number });
    }
  }
  return gaps;
}
