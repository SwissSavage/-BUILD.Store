import { Button } from "@/components/Button";
/**
 * Admin AR/AP tracker per contract (Phase 1.5).
 *
 * One page that shows:
 *   - AR: every invoice on this contract — draft / issued / partially
 *     received / received. Admins can issue a draft, mark received via
 *     Mercury, toggle CC opt-in (gross-up calculator inserts the locked
 *     processing-fee row), open the client magic-link.
 *
 *   - AP: queued and sent payouts already produced by the split engine
 *     (splits.ts). Read-only here; the canonical AP surface is the
 *     settlement page, but admins should be able to see "what's still
 *     queued to leave the cooperative" without flipping tabs.
 *
 * Mutations write to Postgres (swapped 2026-08-29). Still manual:
 * an admin marks an invoice received after seeing the deposit in
 * Mercury. A reconciliation worker that flips status automatically
 * when the deposit lands is the remaining piece.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth-stub";
import { getProjectById } from "@/lib/readers/projects";
import { randomUUID } from "crypto";
import { InvoiceSourceDocumentForm } from "@/components/InvoiceSourceDocumentForm";
import { remitAccounts } from "@/lib/remit-instructions";
import { SendInvoiceToClient } from "@/components/SendInvoiceToClient";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import {
  clients as clientsTable,
  invoices as invoicesTable,
  projects as projectsTable,
} from "@/db/schema";
import {
  invoiceReader,
  splitReader,
  getVouchersForSource,
  safely,
} from "@/lib/readers";
import { IssueSettlementVouchers } from "@/components/IssueSettlementVouchers";
import { IssueTimesheet } from "@/components/IssueTimesheet";
import {
  getTimeEntriesForProject,
  getTimesheetsForProject,
} from "@/lib/readers/timesheets";
import { formatHours, num as tnum, shortDate } from "@/lib/timesheet";
import { getAllUsers } from "@/lib/readers/users";
import { secureToken } from "@/lib/secure-token";
import {
  invoiceLineTotals,
  type InvoiceLineItem,
} from "@/lib/types";
import { contractRatesForProject } from "@/lib/invoice-contract-rates";
import { InvoiceLineBuilder } from "@/components/InvoiceLineBuilder";
import { RESERVE_RECIPIENTS } from "@/lib/mock-data/splits";
import {
  bringCollectionUpToDate,
  markLedgerInvoiceReceived,
  recordInvoiceLineHours,
} from "@/lib/invoice-actions";
import { collectionGaps, needsCollection } from "@/lib/collected-revenue";
import {
  INVOICE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYOUT_STATUS_LABELS,
  adminName,
  type Invoice,
  type InvoiceStatus,
  type PayoutStatus,
} from "@/lib/types";
import {
  buildProcessingFeeLineItem,
  sumSubtotal,
} from "@/lib/payments-fees";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { paperworkFor, workBlockedMessage, workBlockedReason } from "@/lib/sow-gate";
import { PaperworkNotice } from "@/components/PaperworkNotice";

const STATUS_COLOR: Record<InvoiceStatus, string> = {
  draft: "#5070F0",
  issued: "#5070F0",
  partially_received: "#D828A0",
  received: "#007048",
  void: "#E53E3E",
};

const PAYOUT_COLOR: Record<PayoutStatus, string> = {
  pending: "#5070F0",
  queued: "#5070F0",
  // Terminal for house pools; no transfer exists to succeed or fail.
  allocated: "#8A8A8A",
  // A person on a record-mode rail: a human sends it. See #113.
  awaiting_manual: "#B8860B",
  sent: "#007048",
  failed: "#E53E3E",
};

/**
 * Derive the money columns from line items.
 *
 * Returns the values rather than mutating, so callers persist them in
 * the same UPDATE that changes everything else. The old version
 * mutated an in-memory object and nothing was ever written.
 */
function invoiceTotals(lineItems: Invoice["lineItems"]): {
  subtotal: string;
  processingFee: string;
  total: string;
  updatedAt: string;
} {
  const sub = sumSubtotal(lineItems);
  const fee = lineItems
    .filter((li) => li.isProcessingFee)
    .reduce((acc, li) => acc + Number(li.amount), 0);
  return {
    subtotal: sub.toFixed(2),
    processingFee: fee.toFixed(2),
    total: (sub + fee).toFixed(2),
    updatedAt: new Date().toISOString(),
  };
}

async function issueInvoice(formData: FormData) {
  "use server";
  const admin = await getCurrentUser();
  if (!admin || !admin.isAdmin) throw new Error("Admin only");

  const id = String(formData.get("invoiceId") ?? "");
  const dueAt = String(formData.get("dueAt") ?? "");
  const inv = await invoiceReader.byId(id);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status !== "draft") throw new Error("Only drafts can be issued");
  // Issuing is when the client is billed, so it checks the paperwork
  // again: a draft can predate the gate (contract flow PR 5).
  if (inv.direction === "coop_to_client") {
    const blocked = await workBlockedReason(inv.contractId);
    if (blocked) throw new Error(blocked);
  }

  // Writer swap 2026-08-29: issuing an invoice mutated an in-memory
  // object, so the client was never actually billed.
  const now = new Date().toISOString();
  const totals = invoiceTotals(inv.lineItems);
  await db
    .update(invoicesTable)
    .set({
      issuedAt: now,
      dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      status: "issued",
      number: inv.number.replace(/^FM-2026-DRAFT-/, "FM-2026-"),
      ...totals,
    })
    .where(eq(invoicesTable.id, id));

  revalidatePath(`/admin/contracts/${inv.contractId}/ledger`);
}

async function toggleCardOptIn(formData: FormData) {
  "use server";
  const admin = await getCurrentUser();
  if (!admin || !admin.isAdmin) throw new Error("Admin only");

  const id = String(formData.get("invoiceId") ?? "");
  const inv = await invoiceReader.byId(id);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status === "received" || inv.status === "void") {
    throw new Error("Cannot change rail on a closed invoice");
  }

  // Strip any existing processing-fee row, then either re-add (turning
  // card on) or leave it off. The calculator owns that row.
  const base = inv.lineItems.filter((li) => !li.isProcessingFee);
  const turningOn = !inv.acceptsCard;
  const lineItems = turningOn
    ? [...base, buildProcessingFeeLineItem(sumSubtotal(base))]
    : base;

  await db
    .update(invoicesTable)
    .set({
      lineItems,
      acceptsCard: turningOn,
      paymentMethod: turningOn ? "cc_stripe" : "ach_mercury",
      stripePaymentIntentId: turningOn ? inv.stripePaymentIntentId : null,
      ...invoiceTotals(lineItems),
    })
    .where(eq(invoicesTable.id, id));

  revalidatePath(`/admin/contracts/${inv.contractId}/ledger`);
}

async function createDraft(formData: FormData) {
  "use server";
  const admin = await getCurrentUser();
  if (!admin || !admin.isAdmin) throw new Error("Admin only");

  const contractId = String(formData.get("contractId") ?? "");
  // The posted id was trusted without loading the contract, so a draft
  // could be raised against a project that is not a contract, or does
  // not exist. And a client invoice waits on the paperwork like any
  // other work (contract flow PR 5).
  const paperwork = await paperworkFor(contractId);
  if (!paperwork || paperwork.kind === "not_required") {
    throw new Error("Contract not found.");
  }
  const blocked = workBlockedMessage(paperwork);
  if (blocked) throw new Error(blocked);

  // ──────────────────────────────────────────────────────────────
  // LINES, NOT A SENTENCE AND A NUMBER (2026-10-27)
  //
  // This read one description and one amount. "Ozy Design Services
  // $65/hr" went in one box and a total in the other, with nothing
  // connecting either to the rate the client agreed to, no record of
  // the hours behind the figure, and no trace at all when a price was
  // reduced.
  //
  // Everything is recomputed here rather than trusted from the form,
  // through the same invoiceLineTotals the form renders with, so the
  // number on screen and the number in the database cannot drift. The
  // contract rate is read from the contract on this side too: a rate
  // posted by a browser is a claim, not a term.
  // ──────────────────────────────────────────────────────────────
  const builderIds = formData.getAll("builderUserId").map(String);
  const descriptions = formData.getAll("description").map(String);
  const unitPrices = formData.getAll("unitPrice").map(String);
  const unitCounts = formData.getAll("units").map(String);
  const discounts = formData.getAll("discount").map(String);
  const reasons = formData.getAll("discountReason").map(String);

  const contractRates = await contractRatesForProject(contractId);
  const rateByUser = new Map(contractRates.map((r) => [r.userId, r]));

  const lines: InvoiceLineItem[] = [];
  const id = `inv_${randomUUID()}`;
  const now = new Date().toISOString();

  for (let i = 0; i < descriptions.length; i += 1) {
    const unitPrice = unitPrices[i] ?? "";
    const units = unitCounts[i] ?? "";
    const totals = invoiceLineTotals({
      unitPrice,
      units,
      discount: discounts[i] ?? "",
    });
    // An empty row is a row somebody added and did not fill in, not an
    // error worth refusing the whole invoice over.
    if (totals.gross <= 0) continue;

    const builderUserId = builderIds[i] || null;
    const contract = builderUserId ? rateByUser.get(builderUserId) : undefined;
    const contractRate = contract?.rate ?? null;

    // A unit price below the agreed rate is a discount whether or not
    // it was typed into the discount box, and it needs the same
    // justification. Otherwise the reason requirement is one keystroke
    // away from being optional.
    const implied =
      contractRate !== null && Number(unitPrice) > 0
        ? Math.max(0, Number(contractRate) - Number(unitPrice)) *
          (Number(units) || 0)
        : 0;
    const reason = (reasons[i] ?? "").trim();
    if ((totals.discount > 0 || implied > 0.004) && reason.length === 0) {
      throw new Error(
        `Line ${i + 1} is discounted. Say why, so it can be justified later.`,
      );
    }

    lines.push({
      id: `li_${id}_${i + 1}`,
      description: (descriptions[i] ?? "").trim() || "Engagement fee",
      amount: totals.final.toFixed(2),
      builderUserId,
      contractRate,
      unitPrice: Number(unitPrice).toFixed(2),
      units: String(Number(units) || 0),
      unitLabel: contract?.unitLabel ?? "units",
      discount: totals.discount.toFixed(2),
      discountReason: reason || null,
    });
  }

  if (lines.length === 0) {
    throw new Error("Add at least one line with a unit price and a quantity.");
  }
  const amount = lines.reduce((acc, l) => acc + Number(l.amount), 0);
  // Writer swap 2026-08-29: draft invoices were pushed in memory, so
  // an admin could bill a client and have the invoice disappear.
  await db.insert(invoicesTable).values({
    id,
    direction: "coop_to_client",
    documentKind: "invoice",
    contractId,
    // Which account the client pays into. The id is all that is
    // stored; coordinates live in REMIT_ACCOUNTS. A blank selection
    // stays blank rather than guessing, so the client page falls back
    // to "coordinates will be emailed" instead of naming the wrong
    // payee.
    remitAccountId:
      String(formData.get("remitAccountId") ?? "").trim() || null,
    sourceRefId: null,
    sourceInvoiceIds: null,
    issuerId: admin.id,
    recipientId: `client_${contractId}`,
    number: `FM-2026-DRAFT-${Math.floor(Math.random() * 9000) + 1000}`,
    // secureToken, not `tok_${id}`. secure-token.ts calls the invoice
    // token the worst offender in the codebase: the token IS the
    // credential on /invoices/[token], and a value derived from the
    // row's own id is guessable by anyone who has seen one invoice.
    clientToken: secureToken("inv"),
    status: "draft",
    paymentMethod: "ach_mercury",
    acceptsCard: false,
    lineItems: lines,
    subtotal: amount.toFixed(2),
    processingFee: "0.00",
    total: amount.toFixed(2),
    issuedAt: null,
    dueAt: null,
    paidAt: null,
    paidAmount: "0.00",
    mercuryReference: null,
    stripePaymentIntentId: null,
    notes: null,
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  revalidatePath(`/admin/contracts/${contractId}/ledger`);
}

export const dynamic = "force-dynamic";

export default async function ContractLedgerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const admin = await getCurrentUser();
  if (!admin || !admin.isAdmin) redirect("/dashboard");

  const { id } = await params;
  const project = await getProjectById(id);
  if (!project || project.kind !== "contract") notFound();

  // Accounts a client can be billed into. Empty until REMIT_ACCOUNTS
  // is set in Dokploy, in which case the dropdown is hidden rather
  // than offering a choice that resolves to nothing.
  const remitOptions = remitAccounts();

  // Prefilled into the send form so the common case is one click.
  // Read off the row rather than the Project type, which only exposes
  // the deprecated clientId; clientRefId is the real foreign key.
  // Null is fine: the form lets an admin type an address, and the
  // action says what is missing rather than failing silently.
  const clientBillingEmail = await safely(async () => {
    const [link] = await db
      .select({ clientRefId: projectsTable.clientRefId })
      .from(projectsTable)
      .where(eq(projectsTable.id, id))
      .limit(1);
    if (!link?.clientRefId) return null;
    const [client] = await db
      .select({ email: clientsTable.primaryContactEmail })
      .from(clientsTable)
      .where(eq(clientsTable.id, link.clientRefId))
      .limit(1);
    return client?.email ?? null;
  }, null);

  const [
    invoices,
    splits,
    { users: roster },
    contractRates,
    vouchers,
    timeEntries,
    timesheets,
  ] = await Promise.all([
      safely(() => invoiceReader.where(eq(invoicesTable.contractId, id)), []),
      safely(() => splitReader.all(), []).then((rows) =>
        rows.filter((r) => r.contractId === id),
      ),
      safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
      // The client-facing rate per Builder, from the approved quote or
      // the engagement terms. Drives the invoice line form.
      safely(() => contractRatesForProject(id), []),
      // The $BUILD half of the settlement, which this page never
      // showed. Settlement issues it best-effort and swallows
      // failures into a console.error, so "did the cascade run" was
      // unanswerable from the UI. See voucher-backfill-actions.ts.
      safely(() => getVouchersForSource(id), []),
      // Hours and issued sheets. The timesheet model shipped with no
      // admin surface, so there was no way to see logged time or turn
      // it into the client's document.
      safely(() => getTimeEntriesForProject(id), []),
      safely(() => getTimesheetsForProject(id), []),
    ]);
  const userById = new Map(roster.map((u) => [u.id, u]));
  const assignedIds = ((project.assignedMemberIds ?? []) as string[]).filter(Boolean);
  // What the collection step still owes this contract, counted from the
  // rows. Same function bringCollectionUpToDate checks, so the button
  // shows exactly when the action would do something.
  const gaps = await collectionGaps(id);
  const canBringUpToDate = needsCollection(gaps);

  // AR roll-ups.
  const totalIssued = invoices
    .filter((i) => i.status !== "draft" && i.status !== "void")
    .reduce((acc, i) => acc + Number(i.total), 0);
  const totalReceived = invoices.reduce(
    (acc, i) => acc + Number(i.paidAmount),
    0,
  );
  const outstandingAR = totalIssued - totalReceived;

  // AP roll-ups (what the cooperative still owes out).
  //
  // awaiting_manual added 2026-11-18. Without it this read $0 owed on
  // the AWS settlement while $520 sat unsent on the same page, three
  // sections below, each row plainly labelled "Awaiting manual send".
  //
  // Record-mode rails are the normal case, not the exception: Found
  // has no API, so every payout it handles passes through this status
  // on its way to sent. A roll-up that skips it is not reporting on a
  // corner case, it is under-reporting most of what we owe.
  //
  // Same omission as getPendingSplits, fixed there in #113 and missed
  // here because the two lists were written months apart.
  const apQueued = splits
    .filter(
      (s) =>
        s.payoutStatus === "queued" ||
        s.payoutStatus === "pending" ||
        s.payoutStatus === "awaiting_manual",
    )
    .reduce((acc, s) => acc + Number(s.amount), 0);
  const apSent = splits
    .filter((s) => s.payoutStatus === "sent")
    .reduce((acc, s) => acc + Number(s.amount), 0);
  const apFailed = splits
    .filter((s) => s.payoutStatus === "failed")
    .reduce((acc, s) => acc + Number(s.amount), 0);

  return (
    <div className="mx-auto max-w-5xl px-6 py-12">
      <Link
        href="/admin/contracts"
        className="text-sm text-ink-muted hover:text-ink"
      >
        ← Contract operations
      </Link>

      <header className="mt-3">
        <CardEyebrow>AR / AP tracker</CardEyebrow>
        <h1 className="mt-2 font-display text-3xl font-semibold">
          {project.title}
        </h1>
        <p className="mt-2 text-ink-muted">
          Invoices, payments, and outbound payouts in one place. The
          account a client pays into is chosen per invoice, and the real
          invoice they received is attached to its record here. Flip the
          CC toggle on an individual invoice when a client needs card
          payment: the gross-up line gets baked in so Future Modern still
          nets the original subtotal.
        </p>
        <div className="mt-3">
          {/* No invoices or timesheets before the paperwork (contract
              flow PR 5). */}
          <PaperworkNotice
            state={await safely(() => paperworkFor(project.id), null)}
            audience="admin"
            contractHref={`/admin/contracts/${project.id}`}
          />
        </div>
      </header>

      {/* "Issued (AR)" next to "Received" read as two competing
          statuses. They are cumulative totals at different stages of
          the same money: everything billed, everything collected, and
          the gap between them. A received invoice is still billed, so
          Billed never goes down. Renamed 2026-11-04 after Jamar read
          the two as a contradiction, which is a fair reading of the
          old labels. */}
      <div className="mt-8 grid gap-4 md:grid-cols-3">
        <Stat
          label="Billed"
          value={`$${totalIssued.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
          color="#5070F0"
        />
        <Stat
          label="Collected"
          value={`$${totalReceived.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
          color="#007048"
        />
        <Stat
          label="Still owed"
          value={`$${outstandingAR.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
          color={outstandingAR > 0 ? "#D828A0" : "#007048"}
        />
      </div>

      {/* ────────────────────────  AR section  ──────────────────────── */}
      <section className="mt-10">
        <div className="flex items-end justify-between">
          <div>
            <h2 className="font-display text-2xl font-semibold">Invoices</h2>
            <p className="mt-1 text-sm text-ink-muted">
              The record of what was billed on this contract. Future
              Modern does not generate the invoice the client receives,
              so each row carries the real one&apos;s number and
              document, and the account it is payable into.
            </p>
          </div>
        </div>

        {gaps && !gaps.settled && (canBringUpToDate || gaps.blocked.length > 0) && (
          <Card className="mt-4">
            <CardEyebrow>Collection not up to date</CardEyebrow>
            {gaps.revenueStale && (
              <p className="mt-2 text-sm text-ink-muted">
                Collected revenue on record is{" "}
                <strong>
                  {gaps.storedRevenue
                    ? `$${Number(gaps.storedRevenue).toLocaleString()}`
                    : "nothing"}
                </strong>
                . The client payments fully received come to{" "}
                <strong>
                  {gaps.currentRevenue
                    ? `$${Number(gaps.currentRevenue).toLocaleString()}`
                    : "nothing"}
                </strong>
                . Settling and the bonus decision already use the second
                figure.
              </p>
            )}
            {gaps.uncredited.length > 0 && (
              <p className="mt-2 text-sm text-ink-muted">
                The reserve was not credited when{" "}
                {gaps.uncredited.map((i) => i.number).join(", ")}{" "}
                {gaps.uncredited.length === 1 ? "was" : "were"} paid.
              </p>
            )}
            {gaps.blocked.map((b) => (
              <p key={b.invoiceId} className="mt-2 text-sm text-ink-muted">
                <strong>{b.number}:</strong> {b.reason}
              </p>
            ))}
            {canBringUpToDate && (
              <form action={bringCollectionUpToDate} className="mt-3">
                <input type="hidden" name="contractId" value={id} />
                <Button type="submit" size="compact">
                  Bring collection up to date
                </Button>
                <p className="mt-2 text-xs text-ink-muted">
                  Does what recording the payment would have done. Safe to
                  run more than once.
                </p>
              </form>
            )}
          </Card>
        )}

        {invoices.length === 0 && (
          <Card className="mt-4">
            <p className="text-sm text-ink-muted">
              No invoices on this contract yet — create the first one below.
            </p>
          </Card>
        )}

        <div className="mt-4 space-y-4">
          {invoices.map((inv) => (
            <InvoiceRow key={inv.id} invoice={inv} />
          ))}
        </div>

        <Card className="mt-6">
          <CardTitle>Add invoice (draft)</CardTitle>
          <p className="mt-1 text-xs text-ink-faint">
            Drafts are admin-only, so the client never sees one. This is a
            record of the invoice, not the invoice: the real one comes out
            of Found, and you attach its number and PDF to the row once the
            draft exists. The rail is chosen when you mark it received.
          </p>
          <form action={createDraft}>
            {remitOptions.length > 0 && (
              <div className="mb-4">
                <label
                  htmlFor="remitAccountId"
                  className="text-[11px] uppercase tracking-wider text-ink-muted"
                >
                  Payable into
                </label>
                <select
                  id="remitAccountId"
                  name="remitAccountId"
                  defaultValue={remitOptions[0]?.id ?? ""}
                  className="mt-1 block w-full max-w-sm rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-sm"
                >
                  {remitOptions.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-ink-faint">
                  The client sees this payee name on the invoice, so the
                  name on their statement is never a surprise.
                </p>
              </div>
            )}
            <input type="hidden" name="contractId" value={project.id} />
            <InvoiceLineBuilder rates={contractRates} roster={roster} />
            <button
              type="submit"
              className="mt-4 rounded-full px-4 py-2 text-sm font-medium text-white"
              style={{ backgroundColor: "#5070F0" }}
            >
              Create draft
            </button>
            <p className="mt-2 text-[11px] text-ink-faint">
              The service rate comes from the approved quote, or from the
              engagement terms when the work was composed directly. It is
              not editable here: an invoice is not where a contract gets
              renegotiated. Anything billed under it counts as a discount
              and needs a reason, including a reduced unit price.
            </p>
          </form>
        </Card>
      </section>

      {/* ──────────────────────  Reviews  ───────────────────────────── */}
      {/*
        Brought here from /admin/reserve, where the chase controls sit
        under a menu entry called "Contract reserves" in the Money
        group and are gated on a pending talent bonus. On an
        engagement without one they rendered nowhere at all, so there
        was no way to chase a review for it.

        Same move as the payouts prompt above: the action belongs
        where the contract is. */}
      <section className="mt-12">
        <h2 className="font-display text-2xl font-semibold">Reviews</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Who still owes an answer on how this went, and a nudge for
          each. What they said lives on the review surfaces.
        </p>
        {/*
          A pointer, not the panel. Reviews are handled on their own
          surface now — "the reviews themselves should not be handled
          on contract" — and a page about money is the wrong place to
          chase feedback from.
        */}
        <Link
          href={`/admin/contracts/${project.id}/reviews`}
          className="mt-3 inline-block rounded-full border border-[var(--surface-border)] px-4 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
        >
          Open reviews for this engagement →
        </Link>
      </section>

      {/* ──────────────────────  Timesheet section  ─────────────────── */}
      {/*
        The evidence behind an hourly invoice. Before this the model,
        the arithmetic and the client-facing form all existed and
        nothing called them, so hours could not be seen and a sheet
        could not be issued.

        Only on hourly engagements: a fixed-price deal bills a figure
        agreed up front, and a timesheet against it would contradict
        the contract.
      */}
      {project.engagementBasis === "hourly" && (
        <section className="mt-12">
          <h2 className="font-display text-2xl font-semibold">Timesheet</h2>
          <p className="mt-1 text-sm text-ink-muted">
            Hours logged by the crew. Issuing freezes them into the
            black form the client receives with the invoice.
          </p>

          <Card className="mt-4">
            {timeEntries.length === 0 ? (
              <p className="text-sm text-ink-muted">
                Nothing logged yet. Builders enter their own hours on
                the engagement page; the rate comes off the contract,
                not from them.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                  <div>
                    <div className="text-xs uppercase tracking-wider text-ink-muted">
                      Billable
                    </div>
                    <div className="font-display text-2xl font-semibold">
                      {formatHours(
                        timeEntries
                          .filter((e) => e.billable)
                          .reduce((a, e) => a + tnum(e.hours), 0),
                      )}
                    </div>
                  </div>
                  {timeEntries.some((e) => !e.billable) && (
                    <div>
                      <div className="text-xs uppercase tracking-wider text-ink-muted">
                        Not charged
                      </div>
                      <div className="font-display text-2xl font-semibold text-ink-muted">
                        {formatHours(
                          timeEntries
                            .filter((e) => !e.billable)
                            .reduce((a, e) => a + tnum(e.hours), 0),
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <ul className="mt-4 divide-y divide-[var(--surface-border)] text-sm">
                  {timeEntries.map((e) => (
                    <li key={e.id} className="flex flex-wrap gap-x-4 gap-y-1 py-2">
                      <span className="w-16 shrink-0 text-ink-muted">
                        {shortDate(e.workDate)}
                      </span>
                      <span className="w-24 shrink-0 truncate text-ink-muted">
                        {adminName(userById.get(e.userId))}
                      </span>
                      <span className="w-14 shrink-0 tabular-nums">
                        {formatHours(tnum(e.hours))}
                      </span>
                      <span className="min-w-0 flex-1">{e.description}</span>
                    </li>
                  ))}
                </ul>

                <IssueTimesheet
                  projectId={id}
                  isRevision={timesheets.some((t) => t.issuedAt)}
                />
              </>
            )}

            {timesheets.filter((t) => t.issuedAt).length > 0 && (
              <div className="mt-5 border-t border-[var(--surface-border)] pt-4">
                <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                  Issued
                </p>
                <ul className="mt-2 space-y-1.5 text-sm">
                  {timesheets
                    .filter((t) => t.issuedAt)
                    .map((t) => (
                      <li key={t.id} className="flex flex-wrap gap-x-3">
                        <span className="text-ink-muted">
                          {shortDate(t.periodStart)} – {shortDate(t.periodEnd)}
                        </span>
                        <span className="tabular-nums">
                          {formatHours(tnum(t.totalHours))}h
                        </span>
                        <span className="tabular-nums">
                          ${tnum(t.totalAmount).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                          })}
                        </span>
                        {t.clientToken && (
                          <Link
                            href={`/timesheets/${t.clientToken}`}
                            className="text-brand-magentaText hover:underline"
                          >
                            Client copy →
                          </Link>
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </Card>
        </section>
      )}

      {/* ────────────────────────  AP section  ──────────────────────── */}
      <section className="mt-12">
        <h2 className="font-display text-2xl font-semibold">Outbound payouts</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Mirrors the split engine. Read-only here — for changes, run{" "}
          <Link
            href={`/admin/contracts/${id}/settle`}
            className="underline hover:text-brand-magentaText"
          >
            settlement
          </Link>
          .
        </p>

        {/*
          Where the money actually gets marked sent.

          This page showed "Awaiting manual send" against every row and
          offered no way to act on it, so the only route to the control
          was knowing /admin/payments existed. Jamar: "It should be
          accessible through multiple entries."

          Only rendered when something is actually waiting, so it is a
          prompt rather than permanent furniture.
        */}
        {apQueued > 0 && (
          <div
            className="mt-4 flex flex-col gap-3 rounded-2xl border p-4 text-sm md:flex-row md:items-center md:justify-between"
            style={{
              borderColor: "rgba(216, 40, 160, 0.35)",
              backgroundColor: "rgba(216, 40, 160, 0.06)",
            }}
          >
            <div>
              <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
                Waiting on you
              </p>
              <p className="mt-1">
                $
                {apQueued.toLocaleString(undefined, {
                  maximumFractionDigits: 2,
                })}{" "}
                still to send on this contract. Record the date and
                reference once the money has actually moved.
              </p>
            </div>
            <Link
              href="/admin/payments"
              className="shrink-0 self-start rounded-full px-4 py-2 text-xs font-medium text-white md:self-auto"
              style={{ backgroundColor: "#D828A0" }}
            >
              Mark payouts sent →
            </Link>
          </div>
        )}

        {/*
          The $BUILD half. Settlement fires the cascade alongside the
          cash split, but inside a try whose catch is a console.error,
          so a failure leaves the contract looking settled while the
          contributors are owed vouchers that were never written.
          Nothing on any surface said so. Jamar: "the token vouchers
          should flow at completion as well."
        */}
        {splits.length > 0 && (
          <div className="mt-4 rounded-2xl border border-[var(--surface-border)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                  $BUILD from this settlement
                </p>
                <p className="mt-1 text-sm">
                  {vouchers.length > 0 ? (
                    <>
                      {vouchers
                        .reduce((acc, v) => acc + Number(v.amount), 0)
                        .toLocaleString(undefined, {
                          maximumFractionDigits: 2,
                        })}{" "}
                      $BUILD across {vouchers.length} voucher
                      {vouchers.length === 1 ? "" : "s"}.
                    </>
                  ) : (
                    <span className="text-ink-muted">
                      No $BUILD was issued. The cascade is supposed to
                      run at settlement and did not, so the
                      contributors on this contract are owed vouchers
                      that do not exist yet.
                    </span>
                  )}
                </p>
              </div>
              {vouchers.length === 0 && (
                <IssueSettlementVouchers contractId={id} />
              )}
            </div>
          </div>
        )}

        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <Stat
            label="Queued"
            value={`$${apQueued.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
            color="#5070F0"
          />
          <Stat
            label="Sent"
            value={`$${apSent.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
            color="#007048"
          />
          <Stat
            label="Failed"
            value={`$${apFailed.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
            color={apFailed > 0 ? "#E53E3E" : "#5070F0"}
          />
        </div>

        {splits.length === 0 && (
          <Card className="mt-4">
            <p className="text-sm text-ink-muted">
              No payouts dispatched yet. The split engine writes rows here
              after settlement.
            </p>
          </Card>
        )}

        {splits.length > 0 && (
          <Card className="mt-4">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--surface-border)] text-xs uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="py-2 text-left">Recipient</th>
                  <th className="py-2 text-left">Pool</th>
                  <th className="py-2 text-right">Amount</th>
                  <th className="py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody>
                {splits.map((s) => {
                  const recipient =
                    userById.get(s.recipientId);
                  const reserve = RESERVE_RECIPIENTS.find(
                    (r) => r.id === s.recipientId,
                  );
                  const label = recipient
                    ? adminName(recipient)
                    : reserve?.label ?? s.recipientId;
                  return (
                    <tr
                      key={s.id}
                      className="border-b border-[var(--surface-border)]"
                    >
                      <td className="py-3 font-medium">{label}</td>
                      <td className="py-3 capitalize text-ink-muted">
                        {s.pool}
                      </td>
                      <td className="py-3 text-right">
                        ${Number(s.amount).toLocaleString()}
                      </td>
                      <td className="py-3 text-right">
                        <span
                          className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                          style={{
                            backgroundColor: `${PAYOUT_COLOR[s.payoutStatus]}26`,
                            color: PAYOUT_COLOR[s.payoutStatus],
                          }}
                        >
                          {PAYOUT_STATUS_LABELS[s.payoutStatus]}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </section>
    </div>
  );

  function InvoiceRow({ invoice }: { invoice: Invoice }) {
    const isDraft = invoice.status === "draft";
    const isClosed =
      invoice.status === "received" || invoice.status === "void";
    const remaining = Number(invoice.total) - Number(invoice.paidAmount);
    // A paid client line that names no Builder blocks the hourly
    // margin; recordInvoiceLineHours is how an admin fixes that.
    const canRecordHours =
      project!.engagementBasis === "hourly" &&
      (invoice.direction === "coop_to_client" ||
        invoice.direction === "retroactive_receipt") &&
      (invoice.status === "received" ||
        invoice.status === "partially_received") &&
      assignedIds.length > 0;

    return (
      <div
        className="rounded-2xl border border-[var(--surface-border)] border-l-4 bg-[var(--surface-elevated)] p-6"
        style={{ borderLeftColor: STATUS_COLOR[invoice.status] }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs uppercase tracking-wider text-ink-faint">
              {invoice.number}
            </div>
            <CardTitle className="mt-1">
              ${Number(invoice.total).toLocaleString()}{" "}
              <span className="text-sm font-normal text-ink-muted">
                ·{" "}
                {invoice.paymentMethod
                  ? PAYMENT_METHOD_LABELS[invoice.paymentMethod]
                  : "internal"}
              </span>
            </CardTitle>
          </div>
          <span
            className="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium"
            style={{
              backgroundColor: `${STATUS_COLOR[invoice.status]}26`,
              color: STATUS_COLOR[invoice.status],
            }}
          >
            {INVOICE_STATUS_LABELS[invoice.status]}
          </span>
        </div>

        <table className="mt-4 w-full text-sm">
          <tbody>
            {invoice.lineItems.map((li) => (
              <tr
                key={li.id}
                className="border-b border-[var(--surface-border)] last:border-b-0"
              >
                <td className="py-2 text-ink-muted">
                  {li.description}
                  {li.isProcessingFee && (
                    <span className="ml-2 rounded bg-[var(--surface-inset)] px-1.5 py-0.5 text-[10px] uppercase tracking-wider">
                      Auto · gross-up
                    </span>
                  )}
                  {li.builderUserId && li.unitLabel && li.units && (
                    <span className="ml-2 text-xs text-ink-faint">
                      {li.units} {li.unitLabel} · {adminName(userById.get(li.builderUserId))}
                    </span>
                  )}
                  {li.notHours && (
                    <span className="ml-2 text-xs text-ink-faint">Bills no hours</span>
                  )}
                  {li.hoursAttributedAt && (
                    <span className="mt-1 block text-[11px] text-ink-faint">
                      Recorded after payment by{" "}
                      {adminName(userById.get(li.hoursAttributedBy ?? ""))} on{" "}
                      {shortDate(li.hoursAttributedAt.slice(0, 10))}
                    </span>
                  )}
                  {canRecordHours && !li.isProcessingFee && !li.builderUserId && !li.notHours && (
                    <div className="mt-2 rounded-lg bg-[var(--surface-inset)] p-3 text-xs">
                      <p className="text-ink-muted">
                        This paid line does not say whose hours it bills, so the
                        hourly margin cannot be counted. Record what it was for.
                        The amount does not change.
                      </p>
                      <div className="mt-2 flex flex-wrap items-end gap-2">
                        <form action={recordInvoiceLineHours} className="flex flex-wrap items-end gap-2">
                          <input type="hidden" name="invoiceId" value={invoice.id} />
                          <input type="hidden" name="lineId" value={li.id} />
                          <input type="hidden" name="mode" value="hours" />
                          <label className="flex flex-col gap-1">
                            <span className="text-[10px] uppercase tracking-wider text-ink-faint">Builder</span>
                            <select
                              name="builderUserId"
                              required
                              className="rounded border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-2 py-1"
                            >
                              {assignedIds.map((uid) => (
                                <option key={uid} value={uid}>
                                  {adminName(userById.get(uid))}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="flex flex-col gap-1">
                            <span className="text-[10px] uppercase tracking-wider text-ink-faint">Hours</span>
                            <input
                              name="hours"
                              type="number"
                              step="0.25"
                              min="0.25"
                              required
                              className="w-20 rounded border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-2 py-1"
                            />
                          </label>
                          <Button type="submit" size="compact">Record hours</Button>
                        </form>
                        <form action={recordInvoiceLineHours}>
                          <input type="hidden" name="invoiceId" value={invoice.id} />
                          <input type="hidden" name="lineId" value={li.id} />
                          <input type="hidden" name="mode" value="not_hours" />
                          <Button type="submit" size="compact" variant="secondary">Bills no hours</Button>
                        </form>
                      </div>
                    </div>
                  )}
                </td>
                <td className="py-2 text-right font-mono text-xs">
                  ${Number(li.amount).toLocaleString()}
                </td>
              </tr>
            ))}
            <tr>
              <td className="py-2 text-xs uppercase tracking-wider text-ink-faint">
                Subtotal
              </td>
              <td className="py-2 text-right font-mono text-xs">
                ${Number(invoice.subtotal).toLocaleString()}
              </td>
            </tr>
            {Number(invoice.processingFee) > 0 && (
              <tr>
                <td className="py-2 text-xs uppercase tracking-wider text-ink-faint">
                  Processing fee
                </td>
                <td className="py-2 text-right font-mono text-xs">
                  ${Number(invoice.processingFee).toLocaleString()}
                </td>
              </tr>
            )}
            <tr>
              <td className="py-2 text-xs uppercase tracking-wider text-ink-faint">
                Total
              </td>
              <td className="py-2 text-right font-mono text-xs font-semibold">
                ${Number(invoice.total).toLocaleString()}
              </td>
            </tr>
            {Number(invoice.paidAmount) > 0 && (
              <tr>
                <td className="py-2 text-xs uppercase tracking-wider text-ink-faint">
                  Received
                </td>
                <td
                  className="py-2 text-right font-mono text-xs"
                  style={{ color: "var(--fm-green-text)" }}
                >
                  ${Number(invoice.paidAmount).toLocaleString()}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {(invoice.mercuryReference || invoice.stripePaymentIntentId) && (
          <p className="mt-3 font-mono text-xs text-ink-faint">
            {invoice.mercuryReference ?? invoice.stripePaymentIntentId}
          </p>
        )}

        {invoice.notes && (
          <p className="mt-3 text-xs italic text-ink-muted">
            Note: {invoice.notes}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--surface-border)] pt-4">
          {isDraft && (
            <form action={issueInvoice} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="invoiceId" value={invoice.id} />
              <div>
                <label
                  htmlFor={`dueAt-${invoice.id}`}
                  className="block text-[11px] uppercase tracking-wider text-ink-muted"
                >
                  Due date
                </label>
                <input
                  id={`dueAt-${invoice.id}`}
                  name="dueAt"
                  type="date"
                  className="mt-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
                />
              </div>
              {/* Renamed 2026-11-03. This read "Issue invoice", which
                  named something the button does not do: it sets
                  issuedAt and dueAt, flips the status, and drops
                  DRAFT- from the number. Nothing leaves the building.
                  Sending is the separate action below, and the
                  document the client pays against comes from Found. */}
              <Button
                type="submit"
                className="fm-btn-primary rounded-full px-3 py-1.5 text-xs font-medium"
              >
                Finalize the record
              </Button>
              <span className="text-[11px] text-ink-faint">
                Locks the number and opens the client link. Does not send
                anything.
              </span>
            </form>
          )}

          {!isDraft && !isClosed && (
            <form
              action={markLedgerInvoiceReceived}
              className="flex flex-wrap items-center gap-2"
            >
              <input type="hidden" name="invoiceId" value={invoice.id} />
              <input
                name="amount"
                type="number"
                min="0"
                step="0.01"
                defaultValue={remaining.toFixed(2)}
                className="w-28 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
                placeholder="Amount"
              />
              {/* The rail is named rather than assumed. Real invoices
                  come out of Found; Mercury is the payout side. */}
              <select
                name="paymentRail"
                defaultValue={invoice.paymentRail ?? "found"}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
              >
                <option value="found">Found</option>
                <option value="mercury">Mercury</option>
                <option value="check">Check</option>
                <option value="zelle">Zelle</option>
                <option value="stripe">Stripe</option>
                <option value="other">Other</option>
              </select>
              <input
                name="reference"
                placeholder="Payment ref (optional)"
                defaultValue={invoice.externalReference ?? ""}
                className="w-40 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
              />
              <Button
                type="submit"
                className="rounded-full px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: "#007048" }}
              >
                Mark received
              </Button>
            </form>
          )}

          {!isClosed && (
            <form action={toggleCardOptIn}>
              <input type="hidden" name="invoiceId" value={invoice.id} />
              <Button
                type="submit"
                className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:bg-[var(--surface-inset)]"
              >
                {invoice.acceptsCard ? "Disable CC" : "Opt into CC (gross-up)"}
              </Button>
            </form>
          )}

          {!isDraft && (
            <SendInvoiceToClient
              invoiceId={invoice.id}
              defaultEmail={clientBillingEmail}
              isDraft={isDraft}
            />
          )}

          {!isDraft && (
            <Link
              href={`/invoices/${invoice.clientToken}`}
              target="_blank"
              className="ml-auto rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:bg-[var(--surface-inset)]"
            >
              Open client view ↗
            </Link>
          )}
        </div>

        {/* The real invoice (2026-11-03). This row is a RECORD of an
            invoice, not the invoice. The number above is minted here;
            the client paid against a Found number this app never
            stored. Offered at every status, including after
            settlement, because the usual case is filing the document
            late, and refusing it then would leave the oldest records
            permanently incomplete. */}
        <InvoiceSourceDocumentForm
          invoiceId={invoice.id}
          ourNumber={invoice.number}
          sourceDocumentNumber={invoice.sourceDocumentNumber}
          sourceDocumentName={invoice.sourceDocumentName}
        />
      </div>
    );
  }
}

function Stat({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <div
      className="rounded-2xl border border-t-4 border-[var(--surface-border)] bg-[var(--surface-elevated)] p-5"
      style={{ borderTopColor: color }}
    >
      <div className="text-xs uppercase tracking-wider text-ink-muted">
        {label}
      </div>
      <div
        className="mt-2 font-display text-2xl font-semibold"
        style={{ color }}
      >
        {value}
      </div>
    </div>
  );
}
