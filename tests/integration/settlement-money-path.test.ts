/**
 * The settlement money path, end to end against a real Postgres.
 *
 * What a contract has collected is what the client paid: fully
 * received client invoices and retroactive receipts, at paidAmount.
 * The Builders' own invoices to the cooperative are not revenue. All
 * three writers that record a client payment (ledger "Mark received",
 * "Log payment received" on /admin/invoices, the retroactive receipt)
 * write it, through one step.
 *
 * Hourly engagements store the Builder's base and bonus per hour, and
 * every reader that turns them into money multiplies by the hours
 * billed on the paid client lines, or refuses when a line cannot say.
 *
 * Runs the real actions. Only the edges are stubbed: next/headers,
 * next/cache, the session, email and HubSpot.
 *
 *   TEST_DATABASE_URL=... npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}
process.env.DATABASE_URL = url;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
let builder: Record<string, unknown>;

let eng: typeof import("@/lib/engagement-actions");
let invoiceActions: typeof import("@/lib/invoice-actions");
let bonus: typeof import("@/lib/bonus-release-actions");
let reserve: typeof import("@/lib/reserve-actions");
let dbmod: typeof import("@/db/client");
let schema: typeof import("@/db/schema");

before(async () => {
  mock.module("next/headers", {
    namedExports: {
      headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
      cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
    },
  });
  mock.module("next/cache", {
    namedExports: { revalidatePath: () => {}, revalidateTag: () => {} },
  });
  mock.module("next/navigation", {
    namedExports: {
      redirect: (to: string) => {
        throw new Error(`redirect ${to}`);
      },
      notFound: () => {
        throw new Error("not found");
      },
    },
  });
  const realAuth = await import("@/lib/auth-stub");
  mock.module("@/lib/auth-stub", {
    namedExports: {
      ...realAuth,
      getCurrentUser: async () => actor,
      requireAdmin: async () => {
        if (!actor?.isAdmin) throw new Error("not an admin");
        return actor;
      },
    },
  });
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: { ...realEmail, sendTransactionalEmail: async () => ({ id: "test" }) },
  });
  const realCrm = await import("@/lib/crm-stub");
  let deals = 0;
  mock.module("@/lib/crm-stub", {
    namedExports: {
      ...realCrm,
      createHubspotEngagementDeal: async () => ({ dealId: `deal_${run}_${++deals}` }),
      updateHubspotDealStage: async () => true,
    },
  });

  eng = await import("@/lib/engagement-actions");
  invoiceActions = await import("@/lib/invoice-actions");
  bonus = await import("@/lib/bonus-release-actions");
  reserve = await import("@/lib/reserve-actions");
  dbmod = await import("@/db/client");
  schema = await import("@/db/schema");

  const adminId = id("u");
  const builderId = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $1, 'Ada', 'Admin', true), ($3, $4, $3, 'Ozy', 'Builder', false)`,
    [adminId, `${adminId}@test.example`, builderId, `${builderId}@test.example`],
  );
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin", membershipTier: "member" };
  builder = { id: builderId, isAdmin: false, firstName: "Ozy", lastName: "Builder", membershipTier: "member" };
});

after(async () => {
  const mine = `%[${run}]%`;
  const inMine = `(SELECT id FROM projects WHERE title LIKE $1)`;
  await pool.query(`DELETE FROM revenue_splits WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_recovery_pools WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM token_transactions WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_terms WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM invoices WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [mine]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = dbmod as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

beforeEach(() => {
  actor = admin;
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

/** A direct hourly engagement the Builder has accepted. */
async function hourlyEngagement(label: string): Promise<string> {
  actor = admin;
  const res = await eng.composeEngagement(
    null,
    form({
      title: `${label} [${run}]`,
      engagementScope: "Build and ship the launch site, four pages.",
      talentUserId: builder.id as string,
      industry: "creative-media",
      engagementBasis: "hourly",
      builderPayoutRate: 30,
      engagementRate: "",
      engagementCeilingHours: 80,
      clientDisplayName: `Northwind [${run}]`,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  const projectId = (res as { projectId: string }).projectId;
  actor = builder;
  const decided = await eng.decideEngagementTerms(
    null,
    form({ projectId, decision: "accept", termsVersion: 1 }),
  );
  assert.equal(decided.ok, true, JSON.stringify(decided));
  actor = admin;
  return projectId;
}

type Line = Record<string, unknown>;

/** An invoice row on the contract, inserted the way the writers shape them. */
async function invoice(
  contractId: string,
  o: {
    direction: "talent_to_coop" | "coop_to_client";
    status: "issued" | "received" | "void";
    amount: number;
    lines?: Line[];
  },
): Promise<string> {
  const invId = id("inv");
  const now = new Date().toISOString();
  const amount = o.amount.toFixed(2);
  const received = o.status === "received";
  await dbmod.db.insert(schema.invoices).values({
    id: invId,
    direction: o.direction,
    documentKind: "invoice",
    contractId,
    sourceRefId: null,
    sourceInvoiceIds: null,
    issuerId: o.direction === "talent_to_coop" ? (builder.id as string) : (admin.id as string),
    recipientId: o.direction === "talent_to_coop" ? "coop" : `client_${contractId}`,
    number: `FM-T-${run}-${randomBytes(3).toString("hex")}`,
    clientToken: null,
    status: o.status,
    paymentMethod: null,
    acceptsCard: false,
    lineItems: (o.lines ?? [{ id: id("li"), description: "Work", amount }]) as never,
    subtotal: amount,
    processingFee: "0.00",
    total: amount,
    issuedAt: now,
    dueAt: null,
    paidAt: received ? now : null,
    paidAmount: received ? amount : "0.00",
    mercuryReference: null,
    paymentRail: null,
    externalReference: null,
    remitAccountId: null,
    sourceDocumentNumber: null,
    sourceDocumentName: null,
    sourceDocumentSize: null,
    stripePaymentIntentId: null,
    notes: null,
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  } as never);
  return invId;
}

const hoursLine = (hours: number, rate = 59): Line => ({
  id: id("li"),
  description: "Design services",
  amount: (hours * rate).toFixed(2),
  builderUserId: builder.id,
  contractRate: String(rate),
  unitPrice: String(rate),
  units: String(hours),
  unitLabel: "hours",
  discount: "0.00",
  discountReason: null,
});

/**
 * An issued timesheet on the engagement, shaped the way issueTimesheet
 * writes one. Inserted directly because issuing goes through the SOW
 * gate, which these engagements never pass; the release only reads
 * the latest issued sheet's cumulative hours.
 */
async function issuedSheet(projectId: string, hours: number, issuedAt = new Date()): Promise<string> {
  const sheetId = id("ts");
  await dbmod.db.insert(schema.timesheets).values({
    id: sheetId,
    projectId,
    issuedAt: issuedAt.toISOString(),
    supersedesId: null,
    title: "Combined timesheet",
    periodStart: "2026-11-02",
    periodEnd: "2026-11-27",
    hourlyRate: "59.00",
    lines: [{ workDate: "2026-11-02", description: "Design", hours, precision: "exact" }] as never,
    excluded: [] as never,
    totalHours: hours.toFixed(2),
    totalAmount: (hours * 59).toFixed(2),
    priorHours: "0",
    methodNote: null,
    clientToken: randomBytes(16).toString("hex"),
  } as never);
  return sheetId;
}

async function collected(projectId: string): Promise<string | null> {
  const r = await pool.query(`SELECT collected_revenue FROM projects WHERE id = $1`, [projectId]);
  return r.rows[0].collected_revenue;
}

async function project(projectId: string) {
  const r = await pool.query(
    `SELECT talent_base_amount, talent_bonus_amount, engagement_basis FROM projects WHERE id = $1`,
    [projectId],
  );
  return r.rows[0] as {
    talent_base_amount: string;
    talent_bonus_amount: string | null;
    engagement_basis: string;
  };
}

async function reserveCredits(projectId: string): Promise<string[]> {
  const r = await pool.query(
    `SELECT amount FROM reserve_pool_ledger
      WHERE project_id = $1 AND direction = 'credit' AND credit_reason = 'invoice_collection'`,
    [projectId],
  );
  return r.rows.map((x) => Number(x.amount).toFixed(2));
}

// ── collected revenue ────────────────────────────────────────────

test("/admin/invoices: Builder invoices are not revenue, $8,500 internal + $10,000 client collects $10,000", async () => {
  const p = await hourlyEngagement("Canonical flow");
  await invoice(p, { direction: "talent_to_coop", status: "received", amount: 8500 });
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 10000, lines: [hoursLine(169.49, 59)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: client, method: "ach_mercury", externalRef: "MRC-1" }));
  assert.equal(await collected(p), "10000.00");
});

test("ledger Mark received: counts the client's payment, not the Builder invoices beside it", async () => {
  const p = await hourlyEngagement("Ledger receipt");
  await invoice(p, { direction: "talent_to_coop", status: "received", amount: 8500 });
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 10000, lines: [hoursLine(40)] });
  await invoiceActions.markLedgerInvoiceReceived(
    form({ invoiceId: client, amount: 10000, reference: "FND-7", paymentRail: "found" }),
  );
  assert.equal(await collected(p), "10000.00");
});

test("a partial payment collects nothing, the payment completing it collects the whole invoice", async () => {
  const p = await hourlyEngagement("Partial");
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 6000, lines: [hoursLine(40, 150)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: client, amount: 2500, method: "check" }));
  assert.equal(await collected(p), null, "settlement is one-shot; a fraction must not open it");
  await invoiceActions.markExternalInvoicePaid(form({ id: client, method: "check" }));
  assert.equal(await collected(p), "6000.00");
});

test("a second client invoice adds to what was collected, recomputed rather than incremented", async () => {
  const p = await hourlyEngagement("Two invoices");
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 3000, lines: [hoursLine(20, 150)] });
  const b = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 1500, lines: [hoursLine(10, 150)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  await invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: b, amount: 1500 }));
  assert.equal(await collected(p), "4500.00");
});

test("a retroactive receipt is collected revenue", async () => {
  const p = await hourlyEngagement("Retroactive");
  await invoiceActions.createRetroactiveReceipt(
    form({
      projectId: p,
      amount: "2400.00",
      description: "Paid by wire before the invoice flow existed",
      rationale: "Closing the audit gap on the October job",
      recipientId: `client_${p}`,
    }),
  );
  assert.equal(await collected(p), "2400.00");
});

test("a Builder invoice marked received on the ledger moves no revenue and funds no reserve", async () => {
  const p = await hourlyEngagement("Builder invoice on ledger");
  // A fixed margin, so the reserve would credit on any collection: the
  // only thing keeping a Builder invoice from funding it is direction.
  await pool.query(
    `UPDATE projects SET engagement_basis = 'fixed', talent_bonus_amount = 500 WHERE id = $1`,
    [p],
  );
  const internal = await invoice(p, { direction: "talent_to_coop", status: "issued", amount: 1200 });
  await invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: internal, amount: 1200 }));
  assert.equal(await collected(p), null);
  assert.deepEqual(await reserveCredits(p), []);
});

test("the ledger refuses a payment against a void or already paid invoice", async () => {
  const p = await hourlyEngagement("Closed invoices");
  const voided = await invoice(p, { direction: "coop_to_client", status: "void", amount: 900 });
  await assert.rejects(
    invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: voided, amount: 900 })),
    /void/,
  );
  const paid = await invoice(p, { direction: "coop_to_client", status: "received", amount: 900, lines: [hoursLine(6, 150)] });
  await assert.rejects(
    invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: paid, amount: 900 })),
    /already fully received/,
  );
  assert.equal(await collected(p), null);
});

test("the ledger refuses a payment larger than what is left on the invoice", async () => {
  const p = await hourlyEngagement("Overpayment");
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 10000, lines: [hoursLine(40, 250)] });
  await assert.rejects(
    invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: client, amount: 100000 })),
    /exceeds remaining balance 10000\.00/,
  );
  assert.equal(await collected(p), null);
});

test("a fixed contract's reserve is credited its margin once, however many invoices it is paid on", async () => {
  const p = await hourlyEngagement("Fixed reserve");
  await pool.query(
    `UPDATE projects SET engagement_basis = 'fixed', talent_bonus_amount = 750 WHERE id = $1`,
    [p],
  );
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 3000 });
  const b = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 2000 });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  await invoiceActions.markExternalInvoicePaid(form({ id: b, method: "ach_mercury" }));
  assert.deepEqual(await reserveCredits(p), ["750.00"]);
});

test("a non-admin cannot record a payment on the ledger", async () => {
  const p = await hourlyEngagement("Not admin");
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 500, lines: [hoursLine(4, 125)] });
  actor = builder;
  await assert.rejects(invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: client, amount: 500 })));
  actor = admin;
  assert.equal(await collected(p), null);
});

// ── hourly margin ────────────────────────────────────────────────

test("hourly: the reserve is credited the per-hour bonus times the hours billed", async () => {
  const p = await hourlyEngagement("Hourly reserve");
  const row = await project(p);
  assert.equal(row.engagement_basis, "hourly");
  const perHour = Number(row.talent_bonus_amount);
  assert.ok(perHour > 0, `the engagement needs a bonus margin to test, got ${row.talent_bonus_amount}`);
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 40 * 59, lines: [hoursLine(40)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: client, method: "ach_mercury" }));
  assert.deepEqual(await reserveCredits(p), [(perHour * 40).toFixed(2)]);
});

test("hourly: a free-text client line funds no reserve and refuses both bonus releases", async () => {
  const p = await hourlyEngagement("Free text line");
  const client = await invoice(p, {
    direction: "coop_to_client",
    status: "issued",
    amount: 2600,
    lines: [{ id: id("li"), description: "Ozy Design Services $65/hr", amount: "2600.00" }],
  });
  await invoiceActions.markExternalInvoicePaid(form({ id: client, method: "ach_mercury" }));
  assert.equal(await collected(p), "2600.00", "revenue still records; only the hourly margin refuses");
  assert.deepEqual(await reserveCredits(p), [], "no credit rather than a credit computed on zero hours");
  await assert.rejects(
    bonus.executeBonusDecision(form({ projectId: p })),
    /Bonus release refused: .*line 1/,
  );
  await assert.rejects(
    reserve.executeGraduatedBonusRelease(form({ projectId: p, contributorId: builder.id as string })),
    /Bonus release refused/,
  );
  const decided = await pool.query(`SELECT bonus_decision FROM projects WHERE id = $1`, [p]);
  assert.equal(decided.rows[0].bonus_decision, null, "a refused release claims nothing");
});

test("hourly: bonus release reconciles the margin for the hours billed, not one hour of it", async () => {
  const p = await hourlyEngagement("Hourly release");
  const row = await project(p);
  const perHour = Number(row.talent_bonus_amount);
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 25 * 59, lines: [hoursLine(25)] });
  const b = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 15 * 59, lines: [hoursLine(15)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  await invoiceActions.markExternalInvoicePaid(form({ id: b, method: "ach_mercury" }));
  await issuedSheet(p, 40);
  await bonus.executeBonusDecision(form({ projectId: p }));
  const audit = await pool.query(
    `SELECT after FROM audit_log_entries
      WHERE resource_id = $1 AND action = 'contract.bonus_reconciled'
      ORDER BY created_at DESC LIMIT 1`,
    [p],
  );
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].after.billedHours, 40);
  assert.equal(audit.rows[0].after.bonusMarginTotal, (perHour * 40).toFixed(2));
});

test("hourly: each paid invoice credits its own hours, and the graduated release takes out exactly what went in", async () => {
  const p = await hourlyEngagement("Hourly graduated");
  const perHour = Number((await project(p)).talent_bonus_amount);
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 25 * 59, lines: [hoursLine(25)] });
  const b = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 15 * 59, lines: [hoursLine(15)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  await invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: b, amount: 15 * 59 }));
  assert.deepEqual(
    (await reserveCredits(p)).sort(),
    [(perHour * 15).toFixed(2), (perHour * 25).toFixed(2)].sort(),
    "one credit per paid invoice, for that invoice's hours",
  );
  await issuedSheet(p, 40);
  await reserve.executeGraduatedBonusRelease(
    form({ projectId: p, contributorId: builder.id as string }),
  );
  // Released, covered by peers, or routed to recovery: every part of
  // the margin leaves the reserve as a debit, so the debits add up to
  // what the release worked from.
  const debits = await pool.query(
    `SELECT COALESCE(SUM(ABS(amount)), 0)::numeric(12,2) AS total FROM reserve_pool_ledger
      WHERE project_id = $1 AND direction = 'debit'`,
    [p],
  );
  assert.equal(Number(debits.rows[0].total).toFixed(2), (perHour * 40).toFixed(2));
});

// ── billed hours held against the timesheet (decision 3) ─────────

test("hourly: with no issued timesheet the reserve is still credited, and both releases refuse", async () => {
  const p = await hourlyEngagement("No timesheet");
  const perHour = Number((await project(p)).talent_bonus_amount);
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 40 * 59, lines: [hoursLine(40)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  assert.deepEqual(await reserveCredits(p), [(perHour * 40).toFixed(2)], "the hold records what the client paid");
  await assert.rejects(
    bonus.executeBonusDecision(form({ projectId: p })),
    /Bonus release refused: .*no timesheet has been issued/,
  );
  await assert.rejects(
    reserve.executeGraduatedBonusRelease(form({ projectId: p, contributorId: builder.id as string })),
    /no timesheet has been issued/,
  );
  const debits = await pool.query(
    `SELECT count(*)::int AS n FROM reserve_pool_ledger WHERE project_id = $1 AND direction = 'debit'`,
    [p],
  );
  assert.equal(debits.rows[0].n, 0, "a refused release moves nothing");
});

test("hourly: paid hours above the latest issued timesheet refuse, naming both figures", async () => {
  const p = await hourlyEngagement("Drift");
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 40 * 59, lines: [hoursLine(40)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  // An older sheet that covered everything, superseded by a later one
  // that records less: the latest issued sheet is the one that counts.
  await issuedSheet(p, 45, new Date(Date.now() - 86_400_000));
  await issuedSheet(p, 32);
  await assert.rejects(
    bonus.executeBonusDecision(form({ projectId: p })),
    /bill 40 hours, but the latest issued timesheet records 32 hours/,
  );
  const decided = await pool.query(`SELECT bonus_decision FROM projects WHERE id = $1`, [p]);
  assert.equal(decided.rows[0].bonus_decision, null);
});

test("hourly: a sheet recording more than was paid releases on the paid hours only", async () => {
  const p = await hourlyEngagement("Billed not paid");
  const perHour = Number((await project(p)).talent_bonus_amount);
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 25 * 59, lines: [hoursLine(25)] });
  await invoice(p, { direction: "coop_to_client", status: "issued", amount: 15 * 59, lines: [hoursLine(15)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  await issuedSheet(p, 40);
  await bonus.executeBonusDecision(form({ projectId: p }));
  const audit = await pool.query(
    `SELECT after FROM audit_log_entries
      WHERE resource_id = $1 AND action = 'contract.bonus_reconciled'
      ORDER BY created_at DESC LIMIT 1`,
    [p],
  );
  assert.equal(audit.rows[0].after.billedHours, 25, "the unpaid 15 hours earn nothing yet");
  assert.equal(audit.rows[0].after.bonusMarginTotal, (perHour * 25).toFixed(2));
});
