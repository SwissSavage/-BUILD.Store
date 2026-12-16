/**
 * Invoice + Receipt server actions.
 *
 * Four flows, one primitive:
 *   1. createInternalInvoice — talent bills the coop for their work
 *      on a specific project. Owner = talent user.
 *   2. approveInternalInvoice — admin flips status "issued" → "received",
 *      locking the invoice into the contributor pool at settlement.
 *   3. generateExternalInvoice — admin aggregates a project's approved
 *      internal invoices, grosses up by / 0.85 to produce the external
 *      client-facing invoice. sourceInvoiceIds captures the trail.
 *   4. markExternalInvoicePaid — admin marks payment received on an
 *      external invoice. This is the moment the payout gate opens for
 *      settlement to fire.
 *
 * Plus receipt paths:
 *   5. createMarketplaceReceipt — auto-called from order fulfillment
 *      to document the completed transaction. Born at "received".
 *   6. createRetroactiveReceipt — admin escape hatch to close an
 *      audit gap when the invoice flow was skipped.
 *
 * Payout gate: `hasValidPayoutDocument(sourceId)` returns true when
 * a project has at least one received coop_to_client invoice OR when
 * an order/project has an attached receipt. Settlement actions call
 * this before firing splits.
 *
 * SANDBOX→LIVE swap history:
 *   - Pre-Beta cutover: read/write MOCK_INVOICES + MOCK_PROJECTS
 *     in-memory arrays.
 *   - Beta cutover (this file): reads/writes Drizzle invoices +
 *     projects tables against live Postgres. createMarketplaceReceiptInternal
 *     is now async (was sync) — see caller updates in order-actions.ts.
 */
"use server";

import { revalidatePath } from "next/cache";
import {
  collectionGaps,
  needsCollection,
  recordClientCollection,
  recordCollectedRevenue,
} from "@/lib/collected-revenue";
import { creditReserveOnInvoiceCollection } from "@/lib/reserve-actions";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { secureToken } from "@/lib/secure-token";
import { invoices, projects, users } from "@/db/schema";
import { getCurrentUser, requireAdmin } from "@/lib/auth-stub";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import {
  COOP_RECIPIENT_ID,
  PAYMENT_RAILS,
  publicName,
  type Invoice,
  type InvoiceLineItem,
  type PaymentRail,
} from "@/lib/types";
import {
  DOCUMENSO_TEMPLATES,
  DocumensoError,
  inviteRecipientToTemplate,
} from "@/lib/documenso";
import { workBlockedReason } from "@/lib/sow-gate";

// ────────────────────────────────────────────────────────────────
//  Helpers
// ────────────────────────────────────────────────────────────────

function nextInvoiceNumber(prefix: string): string {
  const year = new Date().getUTCFullYear();
  const rand = Math.floor(Math.random() * 9000) + 1000;
  return `FM-${prefix}-${year}-${rand.toString().padStart(4, "0")}`;
}

function nextInvoiceId(prefix: string): string {
  return `inv_${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 5)}`;
}

function nextLineItemId(): string {
  return `li_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 5)}`;
}

function parseAmount(raw: string): string {
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Amount "${raw}" is not a positive finite number.`);
  }
  return parsed.toFixed(2);
}

function parseLineItems(formData: FormData): InvoiceLineItem[] {
  const descriptions = formData.getAll("lineDescription").map(String);
  const amounts = formData.getAll("lineAmount").map(String);
  if (descriptions.length === 0) {
    throw new Error("At least one line item is required.");
  }
  if (descriptions.length !== amounts.length) {
    throw new Error("Line-item descriptions and amounts must match.");
  }
  return descriptions.map((desc, i) => ({
    id: nextLineItemId(),
    description: desc.trim() || "Line item",
    amount: parseAmount(amounts[i] ?? "0"),
  }));
}

function sumLineItems(items: InvoiceLineItem[]): number {
  return items.reduce((sum, li) => sum + Number(li.amount), 0);
}

// ────────────────────────────────────────────────────────────────
//  Internal invoice (talent → coop)
// ────────────────────────────────────────────────────────────────

/**
 * Talent cuts an internal invoice against a specific project. Any
 * signed-in user can create — the recipient is always the coop.
 * Status starts as "issued" (submitted for admin review). Draft
 * support could be added later; MVP goes straight from create →
 * awaiting approval.
 */
export async function createInternalInvoice(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in to cut an invoice.");

  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) throw new Error("Pick a project to invoice against.");
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error("Project not found.");
  // A Builder bills for work, and work on a contract waits on the
  // paperwork (contract flow PR 5). Internal projects pass.
  const blocked = await workBlockedReason(projectId);
  if (blocked) throw new Error(blocked);

  const notes = String(formData.get("notes") ?? "").trim() || null;
  const lineItems = parseLineItems(formData);
  const subtotal = sumLineItems(lineItems).toFixed(2);

  const now = new Date().toISOString();
  const row: Invoice = {
    id: nextInvoiceId("int"),
    direction: "talent_to_coop",
    documentKind: "invoice",
    contractId: projectId,
    sourceRefId: null,
    sourceInvoiceIds: null,
    issuerId: user.id,
    recipientId: COOP_RECIPIENT_ID,
    number: nextInvoiceNumber("TALENT"),
    clientToken: null,
    status: "issued",
    paymentMethod: null,
    acceptsCard: false,
    lineItems,
    subtotal,
    processingFee: "0.00",
    total: subtotal,
    issuedAt: now,
    dueAt: null,
    paidAt: null,
    paidAmount: "0.00",
    mercuryReference: null,
    paymentRail: null,
    externalReference: null,
    remitAccountId: null,
    sourceDocumentNumber: null,
    sourceDocumentName: null,
    sourceDocumentSize: null,
    stripePaymentIntentId: null,
    notes,
    // Signature workflow is not initiated for internal invoices.
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(invoices).values(row);

  await logAuditEvent({
    actorUserId: user.id,
    actorRoleSnapshot: snapshotActorRole(user),
    action: "quote.created", // reuse existing verb — see note below
    resourceKind: "cooperative_quote",
    resourceId: row.id,
    before: null,
    after: {
      direction: "talent_to_coop",
      projectId,
      total: subtotal,
      lineItemCount: lineItems.length,
    },
    reason: `Internal invoice from ${user.firstName} against ${project.title}`,
  });
  // NOTE: reusing quote.created verb as a stopgap because the audit-log
  // enum doesn't have an invoice-specific verb yet. Adding
  // invoice.created / invoice.approved / invoice.paid verbs is a
  // follow-on cleanup — the resource kind + payload disambiguate for
  // now, and the audit trail is not lost.

  revalidatePath("/admin/invoices");
  revalidatePath("/profile/invoices");
  revalidatePath(`/admin/contracts/${projectId}/settle`);
}

/**
 * Admin approves an internal invoice, locking it into the contributor
 * pool at settlement. Idempotent — refuses to re-approve an already-
 * received invoice.
 */
export async function approveInternalInvoice(formData: FormData): Promise<void> {
  const admin = await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("Invoice id is required.");
  const [row] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, id))
    .limit(1);
  if (!row) throw new Error("Invoice not found.");
  if (row.direction !== "talent_to_coop") {
    throw new Error("Only internal invoices are approved through this action.");
  }
  if (row.status === "received") {
    throw new Error("Invoice already approved.");
  }

  const before = { status: row.status };
  const paidAt = new Date().toISOString();
  await db
    .update(invoices)
    .set({
      status: "received",
      paidAt,
      paidAmount: row.total,
      updatedAt: paidAt,
    })
    .where(eq(invoices.id, id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.approved",
    resourceKind: "cooperative_quote",
    resourceId: row.id,
    before,
    after: { status: "received", paidAt },
    reason: `Admin approved internal invoice ${row.number}`,
  });

  revalidatePath("/admin/invoices");
  revalidatePath("/profile/invoices");
  if (row.contractId) {
    revalidatePath(`/admin/contracts/${row.contractId}/settle`);
  }
}

// ────────────────────────────────────────────────────────────────
//  External invoice (coop → client, aggregating internals)
// ────────────────────────────────────────────────────────────────

/**
 * Admin aggregates approved internal invoices on a project and
 * generates the external client-facing invoice. Total = sum of
 * internal totals / 0.85 (grosses up so the 15% network fee lands
 * on top of the internal sum).
 *
 * Blocks generation if any of the referenced internals aren't
 * status = "received", so the client invoice always reflects
 * approved contributor billing.
 */
export async function generateExternalInvoice(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();

  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) throw new Error("Project id is required.");
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error("Project not found.");
  // Billing the client waits on the paperwork (contract flow PR 5).
  const blocked = await workBlockedReason(projectId);
  if (blocked) throw new Error(blocked);

  const clientRecipientId = String(
    formData.get("clientRecipientId") ?? "",
  ).trim();
  if (!clientRecipientId) {
    throw new Error("Client recipient id/label is required.");
  }

  const internals = await db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.contractId, projectId),
        eq(invoices.direction, "talent_to_coop"),
        eq(invoices.status, "received"),
      ),
    );
  if (internals.length === 0) {
    throw new Error(
      "No approved internal invoices on this project. Approve at least one internal invoice before generating the external.",
    );
  }

  const internalSum = internals.reduce((s, i) => s + Number(i.total), 0);
  // Gross up: external total = internal sum / 0.85 so that 85% of
  // the external lands back on the contributor pool covering the
  // internal invoices exactly.
  const externalTotal = internalSum / 0.85;
  const now = new Date().toISOString();

  const lineItems: InvoiceLineItem[] = internals.map((i) => ({
    id: nextLineItemId(),
    description: `Contributor billing — ${i.number} (${i.issuerId})`,
    amount: i.total,
  }));
  // Add the network-fee line to make the gross-up transparent to the client.
  lineItems.push({
    id: nextLineItemId(),
    description: "Network fee (15% — admin coordination + treasury + LP)",
    amount: (externalTotal - internalSum).toFixed(2),
  });

  const row: Invoice = {
    id: nextInvoiceId("ext"),
    direction: "coop_to_client",
    documentKind: "invoice",
    contractId: projectId,
    sourceRefId: null,
    sourceInvoiceIds: internals.map((i) => i.id),
    issuerId: admin.id,
    recipientId: clientRecipientId,
    number: nextInvoiceNumber(""),
    // Was tok_ext_<timestamp>_<4 random chars>: 36^4 combinations with
    // a guessable prefix, so every client invoice was enumerable.
    clientToken: secureToken("tok_ext"),
    status: "issued",
    paymentMethod: "ach_mercury",
    acceptsCard: false,
    lineItems,
    subtotal: externalTotal.toFixed(2),
    processingFee: "0.00",
    total: externalTotal.toFixed(2),
    issuedAt: now,
    dueAt: null,
    paidAt: null,
    paidAmount: "0.00",
    mercuryReference: null,
    paymentRail: null,
    externalReference: null,
    remitAccountId: null,
    sourceDocumentNumber: null,
    sourceDocumentName: null,
    sourceDocumentSize: null,
    stripePaymentIntentId: null,
    notes: `Aggregates ${internals.length} approved internal invoice${
      internals.length === 1 ? "" : "s"
    }.`,
    // External client invoices don't currently route through Documenso —
    // that layers on when we add a client-signature template.
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(invoices).values(row);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.created",
    resourceKind: "cooperative_quote",
    resourceId: row.id,
    before: null,
    after: {
      direction: "coop_to_client",
      projectId,
      externalTotal: row.total,
      internalCount: internals.length,
      internalSum: internalSum.toFixed(2),
    },
    reason: `External invoice aggregating ${internals.length} internal invoice${
      internals.length === 1 ? "" : "s"
    } on ${project.title}`,
  });

  revalidatePath("/admin/invoices");
  revalidatePath(`/admin/contracts/${projectId}/settle`);
}

/**
 * paymentMethod names the instrument, payment_rail names where the
 * money actually moved. They are not the same thing: ach_mercury and
 * wire_mercury are both the Mercury rail, and "check" and "other" have
 * no rail-specific reference column at all, which is why their
 * references used to be dropped.
 */
function railFor(
  method:
    | "ach_mercury"
    | "wire_mercury"
    | "cc_stripe"
    | "check"
    | "other"
    | null,
): "mercury" | "stripe" | "check" | "other" | null {
  switch (method) {
    case "ach_mercury":
    case "wire_mercury":
      return "mercury";
    case "cc_stripe":
      return "stripe";
    case "check":
      return "check";
    case "other":
      return "other";
    default:
      return null;
  }
}

/**
 * "Mark received" on the contract ledger: log a payment against one
 * invoice, top it up to received when the total is met, and take the
 * shared client-collection step.
 *
 * Moved out of the ledger page (2026-12-11) so it can be imported and
 * tested; it was an inline action, which is how it came to sum every
 * received invoice on the contract with nothing able to check it.
 */
export async function markLedgerInvoiceReceived(
  formData: FormData,
): Promise<void> {
  await requireAdmin();

  const id = String(formData.get("invoiceId") ?? "");
  const amount = Number(formData.get("amount") ?? 0);
  const reference = String(formData.get("reference") ?? "").trim();
  // Validated against the enum rather than trusted: this is a POST
  // endpoint, and an unrecognised rail would fail at the database
  // instead of here, after the paid amount had already been computed.
  const railRaw = String(formData.get("paymentRail") ?? "").trim();
  const rail = (PAYMENT_RAILS as readonly string[]).includes(railRaw)
    ? (railRaw as PaymentRail)
    : null;
  const [inv] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, id))
    .limit(1);
  if (!inv) throw new Error("Invoice not found");
  if (amount <= 0) throw new Error("Amount must be > 0");
  // Same refusals as /admin/invoices. A payment logged against a void
  // invoice, or a second one against a paid invoice, would count money
  // the contract never received once collectedRevenue is recomputed.
  if (inv.status === "void") {
    throw new Error("Invoice is void; cannot log payment against it.");
  }
  if (inv.status === "received") {
    throw new Error("Invoice already fully received.");
  }
  // And the same ceiling. Revenue is summed at paidAmount, so an amount
  // typed past the balance would be settled as money the client paid.
  const remaining = Math.max(0, Number(inv.total) - Number(inv.paidAmount));
  if (amount > remaining + 0.01) {
    throw new Error(
      `Payment amount ${amount.toFixed(2)} exceeds remaining balance ${remaining.toFixed(2)}.`,
    );
  }

  // Writer swap 2026-08-29: recording that a client paid was an
  // in-memory mutation. AR never moved, and the reserve-pool credit
  // below fired against state that did not persist.
  const now = new Date().toISOString();
  const newPaid = Number(inv.paidAmount) + amount;
  const nextStatus =
    newPaid + 0.005 >= Number(inv.total) ? "received" : "partially_received";

  await db
    .update(invoices)
    .set({
      paidAmount: newPaid.toFixed(2),
      paidAt: now,
      // 2026-10-29. This used to read:
      //
      //   reference || inv.mercuryReference || `merc_${randomUUID()}`
      //
      // so leaving the field blank minted a Mercury-shaped transaction
      // id that pointed at nothing, and nothing on screen said which
      // references were real. The one field whose job is to point at
      // the actual payment could hold a fiction.
      //
      // Blank now stays blank, and the rail is named, because the real
      // invoices come out of Found rather than Mercury and the app had
      // never heard of it. An unreferenced payment should look
      // unreferenced.
      externalReference: reference || inv.externalReference || null,
      paymentRail: rail ?? inv.paymentRail ?? null,
      // Kept in sync only while it holds a real Mercury reference, so
      // the legacy column stops being the thing anybody reads.
      mercuryReference:
        rail === "mercury" && reference ? reference : inv.mercuryReference,
      status: nextStatus,
      updatedAt: now,
    })
    .where(eq(invoices.id, id));

  // The step every client-payment writer shares (collected-revenue):
  // recompute collectedRevenue from the contract's fully received
  // client payments and fund the reserve. A Builder invoice marked
  // received here moves neither. This block used to sum every received
  // invoice on the contract, Builder invoices included.
  await recordClientCollection({
    id: inv.id,
    direction: inv.direction,
    status: nextStatus,
    contractId: inv.contractId ?? null,
    saved: `The payment on ${inv.number} was recorded`,
  });

  revalidatePath(`/admin/contracts/${inv.contractId}/ledger`);
  revalidatePath(`/admin/contracts/${inv.contractId}/settle`);
}

/**
 * Record, after payment, whose hours a client invoice line billed, or
 * that it bills none.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-13, docs/handoff-settlement-money.md, decision 3)
 *
 * An hourly engagement's margin is counted from the paid client lines
 * that name the Builder and their hours. A line that names nobody (a
 * free-text line, the generator's "Contributor billing" line, a
 * retroactive receipt) refuses the margin, and a received invoice's
 * lines are locked, so that refusal had no fix. Jamar: "a refusal is a
 * row an admin can see and fix", and "an edited line should be visible
 * as edited".
 *
 * So this records two facts on one line and nothing else: whose hours
 * and how many, or "not hours". The amount the client paid is never
 * touched. The line keeps who recorded it and when, the ledger shows
 * that, and the audit entry holds the line before and after. A line
 * already carrying a Builder, or already recorded, is refused: a
 * second change to money already counted is a correction, not this.
 *
 * Once recorded on a fully paid invoice, the reserve credit that could
 * not be made at payment is made now (idempotent per invoice, 0066).
 * The hours still have to be backed by the issued timesheet before any
 * margin is paid out (margin-totals).
 * ─────────────────────────────────────────────────────────────
 */
export async function recordInvoiceLineHours(formData: FormData): Promise<void> {
  const admin = await requireAdmin();

  const invoiceId = String(formData.get("invoiceId") ?? "").trim();
  const lineId = String(formData.get("lineId") ?? "").trim();
  const mode = String(formData.get("mode") ?? "").trim();
  if (!invoiceId || !lineId) throw new Error("Invoice and line are required.");
  if (mode !== "hours" && mode !== "not_hours") {
    throw new Error("Say whether the line bills hours or not.");
  }

  const [inv] = await db.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
  if (!inv) throw new Error("Invoice not found.");
  if (inv.direction !== "coop_to_client" && inv.direction !== "retroactive_receipt") {
    throw new Error("Only a client invoice or receipt carries billed hours.");
  }
  if (inv.status !== "received" && inv.status !== "partially_received") {
    throw new Error(
      "Hours are recorded here only on a paid invoice. An unpaid one can still be edited directly.",
    );
  }
  if (!inv.contractId) throw new Error("This invoice is not on a contract.");

  const lines = (inv.lineItems ?? []) as InvoiceLineItem[];
  const index = lines.findIndex((l) => l.id === lineId);
  if (index < 0) throw new Error("Line not found on this invoice.");
  const line = lines[index];
  if (line.isProcessingFee) throw new Error("The processing fee line bills no hours.");
  if (line.builderUserId || line.notHours || line.hoursAttributedAt) {
    throw new Error(
      "This line already says whose hours it bills. Changing that on a paid invoice is a correction, not a recording.",
    );
  }

  const now = new Date().toISOString();
  let next: InvoiceLineItem;
  if (mode === "not_hours") {
    next = { ...line, notHours: true, hoursAttributedAt: now, hoursAttributedBy: admin.id };
  } else {
    const builderUserId = String(formData.get("builderUserId") ?? "").trim();
    const hours = Number(String(formData.get("hours") ?? "").trim());
    if (!Number.isFinite(hours) || hours <= 0 || hours > 10000) {
      throw new Error("Enter the number of hours this line billed.");
    }
    const [project] = await db
      .select({ assignedMemberIds: projects.assignedMemberIds })
      .from(projects)
      .where(eq(projects.id, inv.contractId))
      .limit(1);
    const members = ((project?.assignedMemberIds ?? []) as string[]).filter(Boolean);
    if (!builderUserId || !members.includes(builderUserId)) {
      throw new Error("Choose a Builder assigned to this contract.");
    }
    next = {
      ...line,
      builderUserId,
      units: (Math.round(hours * 100) / 100).toFixed(2),
      unitLabel: "hours",
      hoursAttributedAt: now,
      hoursAttributedBy: admin.id,
    };
  }

  const updated = lines.map((l, i) => (i === index ? next : l));
  // Guarded on the line still being unrecorded, so two admins recording
  // the same line together cannot both land.
  const written = await db
    .update(invoices)
    .set({ lineItems: updated, updatedAt: now })
    .where(
      and(
        eq(invoices.id, inv.id),
        eq(invoices.updatedAt, inv.updatedAt),
      ),
    )
    .returning({ id: invoices.id });
  if (written.length === 0) {
    throw new Error("This invoice changed while you were recording. Reload and try again.");
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "invoice.hours_recorded",
    resourceKind: "invoice",
    resourceId: inv.id,
    before: { line },
    after: { line: next },
    reason:
      mode === "not_hours"
        ? `Line ${index + 1} of ${inv.number} recorded as billing no hours.`
        : `Line ${index + 1} of ${inv.number} recorded as ${next.units} hours.`,
  });

  // The credit skipped at payment, if this invoice is fully paid.
  await recordClientCollection({
    id: inv.id,
    direction: inv.direction,
    status: inv.status,
    contractId: inv.contractId,
    saved: `The hours on ${inv.number} were recorded`,
  });

  revalidatePath(`/admin/contracts/${inv.contractId}/ledger`);
  revalidatePath(`/admin/contracts/${inv.contractId}/settle`);
  revalidatePath("/admin/reserve");
}


/**
 * Re-run the collection step on a contract whose payment is recorded
 * but whose collected revenue or reserve credit is not.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-13, Bayu's review of #364)
 *
 * The invoice row commits before the collection step runs. If that
 * step fails, retrying the payment is refused as already received, so
 * nothing could finish the job. Bayu: "provide a durable, idempotent
 * retry that can process an already-received invoice."
 *
 * This does what the payment would have done, for whatever
 * collectionGaps says is missing: recompute collectedRevenue under the
 * project lock, and make each reserve credit that can be made. Both are
 * idempotent, so a second run changes nothing. It never touches a
 * settled contract, and never sweeps credits onto one still holding the
 * one-hour credit; collectionGaps leaves those out with the reason.
 * ─────────────────────────────────────────────────────────────
 */
export async function bringCollectionUpToDate(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const contractId = String(formData.get("contractId") ?? "").trim();
  const before = await collectionGaps(contractId);
  if (!before) throw new Error("Contract not found.");
  if (before.settled) {
    throw new Error(
      "This contract is settled. It keeps the revenue it was settled on, so nothing is recomputed here.",
    );
  }
  if (!needsCollection(before)) {
    throw new Error("Collection is already up to date on this contract.");
  }

  await recordCollectedRevenue(contractId);
  for (const inv of before.uncredited) {
    await creditReserveOnInvoiceCollection({ projectId: contractId, invoiceId: inv.invoiceId });
  }
  const after = await collectionGaps(contractId);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.collection_reconciled",
    resourceKind: "project",
    resourceId: contractId,
    before: {
      collectedRevenue: before.storedRevenue,
      uncredited: before.uncredited.map((i) => i.number),
    },
    after: {
      collectedRevenue: after?.storedRevenue ?? null,
      uncredited: after?.uncredited.map((i) => i.number) ?? [],
    },
    reason: `Collection brought up to date: revenue ${before.storedRevenue ?? "none"} to ${after?.storedRevenue ?? "none"}${before.uncredited.length ? `, reserve credited for ${before.uncredited.map((i) => i.number).join(", ")}` : ""}.`,
  });

  revalidatePath(`/admin/contracts/${contractId}/ledger`);
  revalidatePath(`/admin/contracts/${contractId}/settle`);
  revalidatePath(`/admin/contracts/${contractId}`);
  revalidatePath("/admin/contracts");
  revalidatePath("/admin/reserve");
}

/**
 * Admin logs payment received on an external (coop_to_client) invoice.
 * This is the moment the payout gate opens for settlement to fire —
 * once a coop_to_client invoice is `received`, hasValidPayoutDocument()
 * returns true and the settle page will accept a distribution.
 *
 * Supports partial payments: if paidAmount < total, status flips to
 * `partially_received` and a subsequent log-payment call can top it up
 * to full receipt.
 *
 * Idempotent-refusing: rejects if already `received` (use a new invoice
 * for corrections rather than re-marking) or `void`.
 */
export async function markExternalInvoicePaid(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("Invoice id is required.");

  const [row] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, id))
    .limit(1);
  if (!row) throw new Error("Invoice not found.");
  if (row.direction !== "coop_to_client") {
    throw new Error(
      "Only external (coop_to_client) invoices are marked paid through this action.",
    );
  }
  if (row.status === "received") {
    throw new Error("Invoice already fully received.");
  }
  if (row.status === "void") {
    throw new Error("Invoice is void; cannot log payment against it.");
  }

  const rawAmount = String(formData.get("amount") ?? "").trim();
  const total = Number(row.total);
  const alreadyPaid = Number(row.paidAmount);
  const remaining = Math.max(0, total - alreadyPaid);
  const paymentAmount = rawAmount ? Number(rawAmount) : remaining;
  if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
    throw new Error("Payment amount must be a positive number.");
  }
  if (paymentAmount > remaining + 0.01) {
    throw new Error(
      `Payment amount ${paymentAmount.toFixed(2)} exceeds remaining balance ${remaining.toFixed(2)}.`,
    );
  }

  const newPaidAmount = alreadyPaid + paymentAmount;
  const nowFullyPaid = Math.abs(newPaidAmount - total) < 0.01;
  const newStatus = nowFullyPaid ? "received" : "partially_received";

  const method = (String(formData.get("method") ?? "").trim() ||
    null) as
    | "ach_mercury"
    | "wire_mercury"
    | "cc_stripe"
    | "check"
    | "other"
    | null;
  const externalRef = String(formData.get("externalRef") ?? "").trim() || null;
  const notes = String(formData.get("notes") ?? "").trim();

  const now = new Date().toISOString();
  const paidAt = nowFullyPaid ? now : row.paidAt;

  const notesAppendix = notes
    ? `${row.notes ? row.notes + " · " : ""}Payment ${paymentAmount.toFixed(2)} on ${now.slice(0, 10)}: ${notes}`
    : row.notes;

  await db
    .update(invoices)
    .set({
      status: newStatus,
      paidAt,
      paidAmount: newPaidAmount.toFixed(2),
      paymentMethod: method ?? row.paymentMethod,
      // One reference column for every rail (2026-10-29). This path
      // already had the reference and only wrote it into whichever of
      // the two rail-specific columns matched the method, so a check or
      // a Found transfer recorded its reference nowhere.
      externalReference: externalRef ?? row.externalReference,
      paymentRail: railFor(method) ?? row.paymentRail,
      mercuryReference:
        method === "ach_mercury" || method === "wire_mercury"
          ? externalRef ?? row.mercuryReference
          : row.mercuryReference,
      stripePaymentIntentId:
        method === "cc_stripe"
          ? externalRef ?? row.stripePaymentIntentId
          : row.stripePaymentIntentId,
      notes: notesAppendix,
      updatedAt: now,
    })
    .where(eq(invoices.id, id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.approved",
    resourceKind: "cooperative_quote",
    resourceId: row.id,
    before: { status: row.status, paidAmount: row.paidAmount },
    after: {
      status: newStatus,
      paidAmount: newPaidAmount.toFixed(2),
      paymentMethod: method ?? row.paymentMethod,
      externalRef,
    },
    reason: `Admin logged payment ${paymentAmount.toFixed(2)} on external invoice ${row.number}${nowFullyPaid ? " (fully received; payout gate now open)" : " (partial receipt)"}`,
  });

  // This used to stop at the invoice row, so a contract paid here never
  // got a collectedRevenue and the settle page refused it, whatever the
  // comment above said about the payout gate opening. Same step as the
  // ledger's "Mark received" now. A partial receipt records nothing:
  // settlement is one-shot per contract (contract flow review, Jamar's
  // decisions on the settlement money path).
  await recordClientCollection({
    id: row.id,
    direction: row.direction,
    status: newStatus,
    contractId: row.contractId,
    saved: `The payment on ${row.number} was recorded`,
  });

  revalidatePath("/admin/invoices");
  if (row.contractId) {
    revalidatePath(`/admin/contracts/${row.contractId}/settle`);
    revalidatePath(`/admin/contracts/${row.contractId}/ledger`);
  }
}

// ────────────────────────────────────────────────────────────────
//  Receipt flows
// ────────────────────────────────────────────────────────────────

/**
 * Auto-create a receipt for a completed marketplace order. Called
 * from `distributeOrderSplit` (Tier 25) as the payout-authorizing
 * document. Idempotent — refuses to duplicate a receipt for the same
 * order id.
 *
 * NOTE: became async in the Beta cutover (was sync). Callers must
 * now await.
 */
export async function createMarketplaceReceiptInternal(input: {
  orderId: string;
  orderNumber: string;
  sellerId: string;
  buyerId: string | null;
  subtotal: string;
  processingFee: string;
  total: string;
  stripePaymentIntentId: string | null;
  itemDescription: string;
}): Promise<Invoice | null> {
  const [existing] = await db
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.direction, "marketplace_receipt"),
        eq(invoices.sourceRefId, input.orderId),
      ),
    )
    .limit(1);
  if (existing) return existing as Invoice;

  const now = new Date().toISOString();
  const row: Invoice = {
    id: nextInvoiceId("rcpt"),
    direction: "marketplace_receipt",
    documentKind: "receipt",
    contractId: null,
    sourceRefId: input.orderId,
    sourceInvoiceIds: null,
    issuerId: input.sellerId,
    recipientId: input.buyerId ?? `buyer_${input.orderId}`,
    number: `FM-RCPT-${new Date().getUTCFullYear()}-${Math.floor(
      Math.random() * 9000,
    ) + 1000}`,
    clientToken: null,
    status: "received",
    paymentMethod: input.stripePaymentIntentId ? "cc_stripe" : null,
    acceptsCard: !!input.stripePaymentIntentId,
    lineItems: [
      {
        id: nextLineItemId(),
        description: input.itemDescription,
        amount: input.subtotal,
      },
    ],
    subtotal: input.subtotal,
    processingFee: input.processingFee,
    total: input.total,
    issuedAt: now,
    dueAt: null,
    paidAt: now,
    paidAmount: input.total,
    mercuryReference: null,
    paymentRail: null,
    externalReference: null,
    remitAccountId: null,
    sourceDocumentNumber: null,
    sourceDocumentName: null,
    sourceDocumentSize: null,
    stripePaymentIntentId: input.stripePaymentIntentId,
    notes: `Auto-generated receipt for order ${input.orderNumber}.`,
    // Marketplace receipts fire on Stripe-completed orders — no
    // signature workflow layers on this path.
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(invoices).values(row);
  return row;
}

/**
 * Admin-created retroactive receipt for closing an audit gap where
 * the invoice flow was skipped. Rare-path escape hatch.
 */
export async function createRetroactiveReceipt(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();

  const projectId = String(formData.get("projectId") ?? "").trim() || null;
  const amount = parseAmount(String(formData.get("amount") ?? ""));
  const description = String(formData.get("description") ?? "").trim();
  const rationale = String(formData.get("rationale") ?? "").trim();
  const recipientId = String(formData.get("recipientId") ?? "").trim();

  if (!description) throw new Error("Description is required.");
  if (!rationale) {
    throw new Error(
      "Rationale is required. Retroactive receipts need a written justification in the audit trail.",
    );
  }
  if (!recipientId) throw new Error("Recipient id is required.");

  const now = new Date().toISOString();
  const row: Invoice = {
    id: nextInvoiceId("rcpt_retro"),
    direction: "retroactive_receipt",
    documentKind: "receipt",
    contractId: projectId,
    sourceRefId: projectId,
    sourceInvoiceIds: null,
    issuerId: admin.id,
    recipientId,
    number: `FM-RCPT-RETRO-${new Date().getUTCFullYear()}-${Math.floor(
      Math.random() * 9000,
    ) + 1000}`,
    clientToken: null,
    status: "received",
    paymentMethod: null,
    acceptsCard: false,
    lineItems: [
      { id: nextLineItemId(), description, amount },
    ],
    subtotal: amount,
    processingFee: "0.00",
    total: amount,
    issuedAt: now,
    dueAt: null,
    paidAt: now,
    paidAmount: amount,
    mercuryReference: null,
    paymentRail: null,
    externalReference: null,
    remitAccountId: null,
    sourceDocumentNumber: null,
    sourceDocumentName: null,
    sourceDocumentSize: null,
    stripePaymentIntentId: null,
    notes: `Retroactive rectification: ${rationale}`,
    // Signature workflow is not initiated at creation. Admin sends it
    // through Documenso separately via sendInvoiceForSignature() when
    // ready; these stay null until then.
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(invoices).values(row);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.created",
    resourceKind: "cooperative_quote",
    resourceId: row.id,
    before: null,
    after: {
      direction: "retroactive_receipt",
      projectId,
      amount,
      recipientId,
    },
    reason: `Retroactive receipt: ${rationale}`,
  });

  // A retroactive receipt is a client payment and authorizes settlement
  // (payout-gate), so it is collected revenue too. It used to be born
  // "received" without writing collectedRevenue, which left the settle
  // page refusing the one contract it exists to close.
  await recordClientCollection({
    id: row.id,
    direction: row.direction,
    status: row.status,
    contractId: row.contractId,
    saved: `The retroactive receipt ${row.number} was recorded`,
  });

  revalidatePath("/admin/invoices");
}

// ────────────────────────────────────────────────────────────────
//  Documenso — Send for signature (retroactive receipts)
// ────────────────────────────────────────────────────────────────

/**
 * Send a retroactive-receipt invoice through Documenso for signature
 * capture. Guarded to retroactive_receipt direction only — the other
 * invoice flows don't yet have Documenso templates wired.
 *
 * FormData:
 *   - id            invoice id (required)
 *   - recipientEmail  email to invite (required if the recipientId
 *                   isn't a resolvable FM user, i.e. anonymous client
 *                   labels)
 *
 * Flow:
 *   1. Load the invoice row + validate direction is retroactive_receipt
 *      and no active envelope is already in flight.
 *   2. Resolve recipient name + email — prefer the FM user record if
 *      recipientId matches; fall back to formData.recipientEmail for
 *      anonymous client labels.
 *   3. Call Documenso's inviteRecipientToTemplate to create + distribute
 *      the envelope in one shot.
 *   4. Persist envelope id + signatureStatus="sent" on the invoice row.
 *   5. Audit log the send.
 *
 * The webhook handler (task #19) advances signatureStatus on
 * envelope.viewed / envelope.signed / envelope.completed /
 * envelope.rejected and populates signatureCompletedAt.
 */
export async function sendInvoiceForSignature(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  const overrideEmail = String(formData.get("recipientEmail") ?? "").trim();
  if (!id) throw new Error("Invoice id is required.");

  const [row] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, id))
    .limit(1);
  if (!row) throw new Error("Invoice not found.");

  if (row.direction !== "retroactive_receipt") {
    throw new Error(
      `Only retroactive receipts can be routed through Documenso from this action (this row is ${row.direction}). ` +
        `Other invoice directions will layer on templates in a follow-up.`,
    );
  }

  // Idempotency guard — don't re-send an envelope that's already live.
  // "voided" and "rejected" and null are re-sendable; "sent" / "viewed"
  // / "completed" are not. Admin should void the existing envelope in
  // Documenso first if they need to re-issue.
  const activeStates = new Set(["sent", "viewed", "completed"]);
  if (row.signatureStatus && activeStates.has(row.signatureStatus)) {
    throw new Error(
      `This invoice already has a live signature envelope (${row.signatureStatus}). Void it in Documenso before re-sending.`,
    );
  }

  // Resolve recipient. FM users win; otherwise fall back to the
  // manually-supplied email + the raw recipientId as display name.
  const [recipientUser] = await db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      handle: users.handle,
      email: users.email,
    })
    .from(users)
    .where(eq(users.id, row.recipientId))
    .limit(1);

  const recipientEmail =
    recipientUser?.email || overrideEmail || null;
  if (!recipientEmail) {
    throw new Error(
      `No email on file for recipient "${row.recipientId}". Supply recipientEmail on the form to route this envelope.`,
    );
  }
  const recipientName = recipientUser
    ? publicName(recipientUser)
    : row.recipientId;

  let envelopeId: string;
  try {
    // externalId format: invoice:<invoice.id>. Webhook parses this to
    // update the invoice's signatureStatus/signatureCompletedAt on the
    // right row without needing a metadata pass-through (Documenso's
    // /api/v2/template/use doesn't support arbitrary metadata).
    const envelope = await inviteRecipientToTemplate({
      templateEnvelopeId: DOCUMENSO_TEMPLATES.RETROACTIVE_RECEIPT,
      recipient: {
        email: recipientEmail,
        name: recipientName,
        role: "SIGNER",
      },
      title: `${row.number} — Retroactive Receipt`,
      externalId: `invoice:${row.id}`,
    });
    envelopeId = String(envelope.documentId ?? envelope.id ?? "");
    if (!envelopeId) {
      throw new DocumensoError(
        "Documenso returned no document id from generate-document. The send may not have completed.",
        500,
        null,
      );
    }
  } catch (err) {
    if (err instanceof DocumensoError) {
      throw new Error(
        `Documenso rejected the envelope: ${err.message} (HTTP ${err.status}). ` +
          `Check DOCUMENSO_TEMPLATE_RETROACTIVE_RECEIPT is set and the template exists on sign.afuturemodern.com.`,
      );
    }
    throw err;
  }

  const now = new Date().toISOString();
  await db
    .update(invoices)
    .set({
      documensoEnvelopeId: envelopeId,
      signatureStatus: "sent",
      updatedAt: now,
    })
    .where(eq(invoices.id, row.id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "document.signature_requested",
    resourceKind: "invoice",
    resourceId: row.id,
    before: {
      documensoEnvelopeId: row.documensoEnvelopeId,
      signatureStatus: row.signatureStatus,
    },
    after: {
      documensoEnvelopeId: envelopeId,
      signatureStatus: "sent",
    },
    reason: `Retroactive receipt ${row.number} sent to ${recipientName} <${recipientEmail}> via Documenso.`,
  });

  revalidatePath("/admin/invoices");
}
