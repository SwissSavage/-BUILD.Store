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
  await pool.query(`DELETE FROM time_entries WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM timesheets WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM reserve_pool_ledger WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM triangulated_composites WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM customer_feedback WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM peer_reviews WHERE context_id IN ${inMine}`, [mine]);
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
async function issuedSheet(
  projectId: string,
  hours: number,
  issuedAt = new Date(),
  // Whose time the sheet's hours are, logged as time entries the way
  // logTimeEntry writes them. Null logs none.
  loggedFor: string | null = builder.id as string,
): Promise<string> {
  const sheetId = id("ts");
  if (loggedFor) {
    // Only the difference from what is already logged, so a second,
    // cumulative sheet does not double the time behind it.
    const prior = await pool.query(
      `SELECT COALESCE(SUM(hours), 0)::numeric AS h FROM time_entries WHERE project_id = $1 AND user_id = $2`,
      [projectId, loggedFor],
    );
    const add = hours - Number(prior.rows[0].h);
    if (add > 0) {
      await pool.query(
        `INSERT INTO time_entries (id, project_id, user_id, work_date, hours, description)
         VALUES ($1, $2, $3, '2026-11-02', $4, 'Design')`,
        [id("te"), projectId, loggedFor, add.toFixed(2)],
      );
    }
  }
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

test("hourly: a sheet that counts someone else's time does not vouch for this Builder's hours", async () => {
  const p = await hourlyEngagement("Someone else's time");
  const a = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 40 * 59, lines: [hoursLine(40)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: a, method: "ach_mercury" }));
  // 40 hours on the sheet, but they are the admin's, not the Builder's.
  await issuedSheet(p, 40, new Date(), admin.id as string);
  await assert.rejects(
    bonus.executeBonusDecision(form({ projectId: p })),
    /bill this Builder 40 hours, but only 0 hours of billable time is logged under their name/,
  );
});

// ── recording hours on a paid line (decision 3: a refusal an admin can fix) ──

test("hourly: recording a paid free-text line's hours makes the skipped credit and unblocks release", async () => {
  const p = await hourlyEngagement("Record hours");
  const perHour = Number((await project(p)).talent_bonus_amount);
  const lineId = id("li");
  const inv = await invoice(p, {
    direction: "coop_to_client",
    status: "issued",
    amount: 2360,
    lines: [
      { id: lineId, description: "Contributor billing — FM-INT-1", amount: "2000.00" },
      { id: id("li"), description: "Network fee (15%)", amount: "360.00" },
    ],
  });
  await invoiceActions.markExternalInvoicePaid(form({ id: inv, method: "ach_mercury" }));
  assert.deepEqual(await reserveCredits(p), [], "nothing credited while the hours are unknown");

  await invoiceActions.recordInvoiceLineHours(
    form({ invoiceId: inv, lineId, mode: "hours", builderUserId: builder.id as string, hours: 40 }),
  );
  const row = await pool.query(`SELECT line_items, subtotal FROM invoices WHERE id = $1`, [inv]);
  const recorded = row.rows[0].line_items[0];
  assert.equal(recorded.amount, "2000.00", "the amount the client paid is untouched");
  assert.equal(recorded.units, "40.00");
  assert.equal(recorded.unitLabel, "hours");
  assert.equal(recorded.builderUserId, builder.id);
  assert.ok(recorded.hoursAttributedAt, "an edited line reads as edited");
  assert.equal(recorded.hoursAttributedBy, admin.id);
  // The fee line still names nobody, so the margin still refuses, and
  // so does the credit.
  assert.deepEqual(await reserveCredits(p), []);
  const feeLine = row.rows[0].line_items[1].id;
  await invoiceActions.recordInvoiceLineHours(form({ invoiceId: inv, lineId: feeLine, mode: "not_hours" }));
  assert.deepEqual(await reserveCredits(p), [(perHour * 40).toFixed(2)], "the credit skipped at payment is made now");

  const audit = await pool.query(
    `SELECT before, after FROM audit_log_entries WHERE resource_id = $1 AND action = 'invoice.hours_recorded' ORDER BY created_at`,
    [inv],
  );
  assert.equal(audit.rows.length, 2);
  assert.equal(audit.rows[0].before.line.builderUserId ?? null, null);
  assert.equal(audit.rows[0].after.line.units, "40.00");

  await issuedSheet(p, 40);
  await reserve.executeGraduatedBonusRelease(form({ projectId: p, contributorId: builder.id as string }));
  const balance = await pool.query(
    `SELECT COALESCE(SUM(amount), 0)::numeric(12,2) AS b FROM reserve_pool_ledger WHERE project_id = $1`,
    [p],
  );
  assert.equal(Number(balance.rows[0].b).toFixed(2), "0.00", "released exactly what was credited");
});

test("recording hours: refused for a non-admin, an unpaid invoice, a line already recorded, and a Builder not on the contract", async () => {
  const p = await hourlyEngagement("Record refusals");
  const lineId = id("li");
  const unpaid = await invoice(p, {
    direction: "coop_to_client",
    status: "issued",
    amount: 500,
    lines: [{ id: lineId, description: "Ozy Design Services $65/hr", amount: "500.00" }],
  });
  await assert.rejects(
    invoiceActions.recordInvoiceLineHours(form({ invoiceId: unpaid, lineId, mode: "not_hours" })),
    /only on a paid invoice/,
  );
  await invoiceActions.markExternalInvoicePaid(form({ id: unpaid, method: "ach_mercury" }));
  await assert.rejects(
    invoiceActions.recordInvoiceLineHours(
      form({ invoiceId: unpaid, lineId, mode: "hours", builderUserId: admin.id as string, hours: 8 }),
    ),
    /Choose a Builder assigned to this contract/,
  );
  actor = builder;
  await assert.rejects(
    invoiceActions.recordInvoiceLineHours(form({ invoiceId: unpaid, lineId, mode: "not_hours" })),
    /not an admin/,
  );
  actor = admin;
  await invoiceActions.recordInvoiceLineHours(
    form({ invoiceId: unpaid, lineId, mode: "hours", builderUserId: builder.id as string, hours: 8 }),
  );
  await assert.rejects(
    invoiceActions.recordInvoiceLineHours(form({ invoiceId: unpaid, lineId, mode: "not_hours" })),
    /already says whose hours it bills/,
  );
});

test("graduated release refuses rather than overdraw a reserve still holding the old one-hour credit", async () => {
  const p = await hourlyEngagement("Old one-hour credit");
  const perHour = Number((await project(p)).talent_bonus_amount);
  // What the code before per-invoice credits wrote: one credit, no
  // invoice, the per-hour figure.
  await pool.query(
    `INSERT INTO reserve_pool_ledger (id, project_id, amount, direction, credit_reason, rationale, created_at)
     VALUES ($1, $2, $3, 'credit', 'invoice_collection', 'legacy one-hour credit', now())`,
    [id("rpl"), p, perHour.toFixed(2)],
  );
  // Payment recorded in the database directly, as it was before this
  // PR, so no per-invoice credit exists beside the legacy row.
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 40 * 59, lines: [hoursLine(40)] });
  await issuedSheet(p, 40);
  await assert.rejects(
    reserve.executeGraduatedBonusRelease(form({ projectId: p, contributorId: builder.id as string })),
    /reserve holds .* less than the .* margin on 40 hours.*corrected from the list Jamar reviews/,
  );
  const debits = await pool.query(
    `SELECT count(*)::int AS n FROM reserve_pool_ledger WHERE project_id = $1 AND direction = 'debit'`,
    [p],
  );
  assert.equal(debits.rows[0].n, 0);
});

// ── contracts paid before #364, and a collection step that did not finish
//    (Bayu's review) ───────────────────────────────────────────────

let collection: typeof import("@/lib/collected-revenue");
async function collectionMod() {
  collection ??= await import("@/lib/collected-revenue");
  return collection;
}

async function auditCount(projectId: string, action: string): Promise<number> {
  const r = await pool.query(
    `SELECT count(*)::int AS n FROM audit_log_entries WHERE resource_id = $1 AND action = $2`,
    [projectId, action],
  );
  return r.rows[0].n;
}

test("a figure stored before #364 with a Builder invoice in it is not what is shown or settled", async () => {
  const c = await collectionMod();
  const p = await hourlyEngagement("Stored 18,500");
  await invoice(p, { direction: "talent_to_coop", status: "received", amount: 8500 });
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 10000, lines: [hoursLine(169.49, 59)] });
  // What the old ledger wrote: both invoices summed.
  await pool.query(`UPDATE projects SET collected_revenue = 18500, collected_at = now() WHERE id = $1`, [p]);

  assert.equal((await c.collectedRevenueNow([p])).get(p), "10000.00");
  const gaps = await c.collectionGaps(p);
  assert.equal(gaps?.revenueStale, true);
  assert.equal(gaps?.storedRevenue, "18500.00");
  assert.equal(gaps?.currentRevenue, "10000.00");
  // The money path recomputes under the lock and writes what it used.
  assert.equal(await c.collectedRevenueForMoney(p), "10000.00");
  assert.equal(await collected(p), "10000.00");
});

test("a contract paid on /admin/invoices before #364 shows as collected, and the ledger brings it up to date once", async () => {
  const c = await collectionMod();
  const p = await hourlyEngagement("Paid, never collected");
  await pool.query(
    `UPDATE projects SET engagement_basis = 'fixed', talent_bonus_amount = 750 WHERE id = $1`,
    [p],
  );
  const inv = await invoice(p, { direction: "coop_to_client", status: "received", amount: 3000 });
  assert.equal(await collected(p), null);

  assert.equal((await c.collectedRevenueNow([p])).get(p), "3000.00", "visible as collected before anything is written");
  const gaps = await c.collectionGaps(p);
  assert.equal(gaps?.revenueStale, true);
  assert.deepEqual(gaps?.uncredited.map((i) => i.invoiceId), [inv]);

  await invoiceActions.bringCollectionUpToDate(form({ contractId: p }));
  assert.equal(await collected(p), "3000.00");
  assert.deepEqual(await reserveCredits(p), ["750.00"]);
  assert.equal(await auditCount(p, "contract.collection_reconciled"), 1);
  const after = await c.collectionGaps(p);
  assert.equal(after?.revenueStale, false);
  assert.deepEqual(after?.uncredited, []);

  // Idempotent: nothing left to do is refused, and nothing is credited twice.
  await assert.rejects(
    invoiceActions.bringCollectionUpToDate(form({ contractId: p })),
    /already up to date/,
  );
  assert.deepEqual(await reserveCredits(p), ["750.00"]);

  actor = builder;
  await assert.rejects(invoiceActions.bringCollectionUpToDate(form({ contractId: p })), /not an admin/);
});

test("a settled contract keeps the figure it was settled on and is not brought up to date", async () => {
  const c = await collectionMod();
  const p = await hourlyEngagement("Settled at 9,000");
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 10000, lines: [hoursLine(169.49, 59)] });
  await pool.query(`UPDATE projects SET collected_revenue = 9000 WHERE id = $1`, [p]);
  await pool.query(
    `INSERT INTO revenue_splits (id, contract_id, source_kind, source_id, recipient_id, pool, share_pct, amount, payout_status)
     VALUES ($1, $2, 'contract_settlement', $2, $3, 'contributor', 85, 7650, 'pending')`,
    [id("rs"), p, builder.id],
  );
  assert.equal((await c.collectedRevenueNow([p])).get(p), "9000.00");
  assert.equal((await c.collectionGaps(p))?.revenueStale, false);
  assert.equal(await c.collectedRevenueForMoney(p), "9000.00");
  assert.equal(await collected(p), "9000.00");
  await assert.rejects(
    invoiceActions.bringCollectionUpToDate(form({ contractId: p })),
    /settled/,
  );
});

test("bringing collection up to date never sweeps credits onto a contract still holding the one-hour credit", async () => {
  const c = await collectionMod();
  const p = await hourlyEngagement("Legacy, brought up to date");
  const perHour = Number((await project(p)).talent_bonus_amount);
  await pool.query(
    `INSERT INTO reserve_pool_ledger (id, project_id, amount, direction, credit_reason, rationale, created_at)
     VALUES ($1, $2, $3, 'credit', 'invoice_collection', 'legacy one-hour credit', now())`,
    [id("rpl"), p, perHour.toFixed(2)],
  );
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 40 * 59, lines: [hoursLine(40)] });

  const gaps = await c.collectionGaps(p);
  assert.deepEqual(gaps?.uncredited, []);
  assert.equal(gaps?.blocked.length, 1);
  assert.match(gaps!.blocked[0].reason, /corrected from the list Jamar reviews/);

  // Revenue is still brought up to date; the reserve is left alone.
  await invoiceActions.bringCollectionUpToDate(form({ contractId: p }));
  assert.equal(await collected(p), (40 * 59).toFixed(2));
  assert.deepEqual(await reserveCredits(p), [perHour.toFixed(2)]);
});

test("the bonus decision recomputes a stale stored figure before reading the contract value", async () => {
  const p = await hourlyEngagement("Decision on 18,500");
  await invoice(p, { direction: "talent_to_coop", status: "received", amount: 8500 });
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 40 * 59, lines: [hoursLine(40)] });
  await pool.query(`UPDATE projects SET collected_revenue = 10860 WHERE id = $1`, [p]);
  await issuedSheet(p, 40);
  await bonus.executeBonusDecision(form({ projectId: p }));
  assert.equal(await collected(p), (40 * 59).toFixed(2));
});

test("a settled contract's figure is not rewritten by a later payment or by hours recorded after settlement", async () => {
  const p = await hourlyEngagement("Settled, then paid again");
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 10000, lines: [hoursLine(169.49, 59)] });
  await pool.query(`UPDATE projects SET collected_revenue = 18500, collected_at = '2026-11-01T00:00:00Z' WHERE id = $1`, [p]);
  await pool.query(
    `INSERT INTO revenue_splits (id, contract_id, source_kind, source_id, recipient_id, pool, share_pct, amount, payout_status)
     VALUES ($1, $2, 'contract_settlement', $2, $3, 'contributor', 85, 15725, 'pending')`,
    [id("rs"), p, builder.id],
  );
  const later = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 2000, lines: [hoursLine(33.9, 59)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: later, method: "ach_mercury" }));
  assert.equal(await collected(p), "18500.00", "the splits were written on 18,500");
});

test("recomputing a figure that has not changed leaves collectedAt alone", async () => {
  const c = await collectionMod();
  const p = await hourlyEngagement("Unchanged figure");
  const client = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 2360, lines: [hoursLine(40)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: client, method: "ach_mercury" }));
  await pool.query(`UPDATE projects SET collected_at = '2026-11-01T00:00:00Z' WHERE id = $1`, [p]);
  assert.equal(await c.collectedRevenueForMoney(p), "2360.00");
  const r = await pool.query(`SELECT collected_at FROM projects WHERE id = $1`, [p]);
  assert.equal(new Date(r.rows[0].collected_at).toISOString(), "2026-11-01T00:00:00.000Z");
});

test("a contract still holding the one-hour credit gets no per-invoice credit from a new payment or from recording hours", async () => {
  const p = await hourlyEngagement("Legacy, paid again");
  const perHour = Number((await project(p)).talent_bonus_amount);
  await pool.query(
    `INSERT INTO reserve_pool_ledger (id, project_id, amount, direction, credit_reason, rationale, created_at)
     VALUES ($1, $2, $3, 'credit', 'invoice_collection', 'legacy one-hour credit', now())`,
    [id("rpl"), p, perHour.toFixed(2)],
  );
  // A new payment through the normal path.
  const fresh = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 10 * 59, lines: [hoursLine(10)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: fresh, method: "ach_mercury" }));
  // An old paid line whose hours are recorded now.
  const lineId = id("li");
  const old = await invoice(p, {
    direction: "coop_to_client",
    status: "received",
    amount: 2000,
    lines: [{ id: lineId, description: "Contributor billing", amount: "2000.00" }],
  });
  await invoiceActions.recordInvoiceLineHours(
    form({ invoiceId: old, lineId, mode: "hours", builderUserId: builder.id as string, hours: 33.9 }),
  );
  assert.deepEqual(await reserveCredits(p), [perHour.toFixed(2)], "only the legacy row; nothing held twice");
  const gaps = await (await collectionMod()).collectionGaps(p);
  assert.equal(gaps?.uncredited.length, 0);
  assert.equal(gaps?.blocked.length, 2);
});

// Decided 2026-12-13: a contract still holding the one-hour credit keeps
// its graduated bonus release refused until it is corrected from the list
// Jamar reviews (scripts/one-hour-credits-report.ts). Nothing on the
// normal paths may lift that by topping the reserve up: not a new
// payment, not hours recorded later, not Bring collection up to date.
test("a contract still holding the one-hour credit stays refused for graduated release after every normal path has run", async () => {
  const p = await hourlyEngagement("Legacy, kept blocked");
  const perHour = Number((await project(p)).talent_bonus_amount);
  await pool.query(
    `INSERT INTO reserve_pool_ledger (id, project_id, amount, direction, credit_reason, rationale, created_at)
     VALUES ($1, $2, $3, 'credit', 'invoice_collection', 'legacy one-hour credit', now())`,
    [id("rpl"), p, perHour.toFixed(2)],
  );
  // Paid through the normal path.
  const fresh = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 20 * 59, lines: [hoursLine(20)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: fresh, method: "ach_mercury" }));
  // Paid the way it was before #364, in the database directly, so the
  // stored revenue is behind and the retry has work to do.
  await invoice(p, { direction: "coop_to_client", status: "received", amount: 20 * 59, lines: [hoursLine(20)] });
  // The retry an admin would press: it brings revenue up to date and
  // credits nothing.
  await invoiceActions.bringCollectionUpToDate(form({ contractId: p }));
  assert.equal(await collected(p), (40 * 59).toFixed(2));
  await issuedSheet(p, 40);

  assert.deepEqual(await reserveCredits(p), [perHour.toFixed(2)], "the reserve still holds one hour");
  await assert.rejects(
    reserve.executeGraduatedBonusRelease(form({ projectId: p, contributorId: builder.id as string })),
    /reserve holds .* less than the .* margin on 40 hours.*corrected from the list Jamar reviews/,
  );
  const debits = await pool.query(
    `SELECT count(*)::int AS n FROM reserve_pool_ledger WHERE project_id = $1 AND direction = 'debit'`,
    [p],
  );
  assert.equal(debits.rows[0].n, 0, "nothing released");
  const decision = (await pool.query(`SELECT bonus_decision FROM projects WHERE id = $1`, [p])).rows[0].bonus_decision;
  assert.ok(decision === null || decision === "pending", `bonus still undecided, got ${decision}`);
});

// ── ratings are half-steps, the bonus decision works in stars ──
//
// Since drizzle/0054 every rating column holds integer half-steps
// 2..10 (7 is 3.5 stars). executeBonusDecision read them straight into
// the 2.0-to-4.0 star ramp, so a 2-star rating (stored 4) sat on the
// "full" breakpoint and every rating of 2 stars or more earned the
// whole margin. The agreed rule (docs/decisions-money-and-reviews.md):
// nothing at 2.0, all of it at 4.0, linear between.

/** A paid 40-hour engagement with an issued sheet, ready for the bonus decision. */
async function readyForDecision(label: string): Promise<{ p: string; margin: number }> {
  const p = await hourlyEngagement(label);
  const perHour = Number((await project(p)).talent_bonus_amount);
  const inv = await invoice(p, { direction: "coop_to_client", status: "issued", amount: 40 * 59, lines: [hoursLine(40)] });
  await invoiceActions.markExternalInvoicePaid(form({ id: inv, method: "ach_mercury" }));
  await issuedSheet(p, 40);
  return { p, margin: perHour * 40 };
}

async function clientReading(projectId: string, halfSteps: number): Promise<void> {
  await pool.query(
    `INSERT INTO customer_feedback (id, context_kind, context_id, customer_name, customer_email,
       overall_stars, met_expectations, communication, would_hire_again, prose, created_at)
     VALUES ($1, 'contract', $2, 'Client', 'client@test.example', $3, $3, $3, true, 'Fine.', now())`,
    [id("cf"), projectId, halfSteps],
  );
}

/** A review written by the Builder, a contributor, so it lands in the peer slot. */
async function peerReading(projectId: string, halfSteps: number): Promise<void> {
  await pool.query(
    `INSERT INTO peer_reviews (id, context_kind, context_id, reviewer_id, reviewee_id,
       stars, collaboration, craft, reliability, prose, created_at)
     VALUES ($1, 'contract', $2, $3, $4, $5, $5, $5, $5, 'Worked alongside them.', now())`,
    [id("pr"), projectId, builder.id, admin.id, halfSteps],
  );
}

async function decidedBonus(projectId: string) {
  const r = await pool.query(
    `SELECT bonus_decision, bonus_earned_amount, bonus_blend_half_steps, bonus_blend_inputs
       FROM projects WHERE id = $1`,
    [projectId],
  );
  return r.rows[0] as {
    bonus_decision: string | null;
    bonus_earned_amount: string | null;
    bonus_blend_half_steps: string | null;
    bonus_blend_inputs: { client: number[]; peer: number[]; pm: number[] } | null;
  };
}

const shareOf = (margin: number, fraction: number) =>
  (Math.round(margin * fraction * 100) / 100).toFixed(2);

for (const c of [
  { stars: 1, halfSteps: 2, fraction: 0 },
  { stars: 2, halfSteps: 4, fraction: 0 },
  { stars: 2.5, halfSteps: 5, fraction: 0.25 },
  { stars: 3, halfSteps: 6, fraction: 0.5 },
  { stars: 4, halfSteps: 8, fraction: 1 },
  { stars: 5, halfSteps: 10, fraction: 1 },
]) {
  test(`bonus decision: a ${c.stars}-star PM rating (stored ${c.halfSteps}) earns ${c.fraction * 100}% of the margin`, async () => {
    const { p, margin } = await readyForDecision(`Decision at ${c.stars} stars`);
    await bonus.setPmEngagementRating(form({ projectId: p, rating: String(c.halfSteps) }));
    await bonus.executeBonusDecision(form({ projectId: p }));

    const d = await decidedBonus(p);
    assert.equal(d.bonus_decision, "reconciled");
    assert.equal(
      d.bonus_earned_amount,
      shareOf(margin, c.fraction),
      `${c.stars} stars earns ${c.fraction * 100}% of the $${margin.toFixed(2)} margin`,
    );
    // The record keeps the storage unit: half-steps, inside the 2..10
    // CHECK on bonus_blend_half_steps.
    assert.equal(Number(d.bonus_blend_half_steps), c.halfSteps, "blend recorded in half-steps");
    assert.deepEqual(
      d.bonus_blend_inputs,
      { client: [], peer: [], pm: [c.halfSteps] },
      "inputs recorded in half-steps",
    );
  });
}

test("bonus decision: a 2.5-star client rating (stored 5) earns 25%, not the whole margin", async () => {
  const { p, margin } = await readyForDecision("Decision client 2.5");
  await clientReading(p, 5);
  await bonus.executeBonusDecision(form({ projectId: p }));
  const d = await decidedBonus(p);
  assert.equal(d.bonus_earned_amount, shareOf(margin, 0.25));
  assert.deepEqual(d.bonus_blend_inputs, { client: [5], peer: [], pm: [] });
});

test("bonus decision: a 3-star peer rating (stored 6) earns 50%, not the whole margin", async () => {
  const { p, margin } = await readyForDecision("Decision peer 3");
  await peerReading(p, 6);
  await bonus.executeBonusDecision(form({ projectId: p }));
  const d = await decidedBonus(p);
  assert.equal(d.bonus_earned_amount, shareOf(margin, 0.5));
  assert.deepEqual(d.bonus_blend_inputs, { client: [], peer: [6], pm: [] });
});

test("bonus decision: a written review from the PM (stored 5) counts as 2.5 stars in the PM slot and earns 25%", async () => {
  const { p, margin } = await readyForDecision("Decision PM review 2.5");
  // Written by the admin, who is not a contributor on the engagement,
  // so resolveSlot puts it in the PM slot.
  await pool.query(
    `INSERT INTO peer_reviews (id, context_kind, context_id, reviewer_id, reviewee_id,
       stars, collaboration, craft, reliability, prose, created_at)
     VALUES ($1, 'contract', $2, $3, $4, 5, 5, 5, 5, 'Ran it with them.', now())`,
    [id("pr"), p, admin.id, builder.id],
  );
  await bonus.executeBonusDecision(form({ projectId: p }));
  const d = await decidedBonus(p);
  assert.equal(d.bonus_earned_amount, shareOf(margin, 0.25));
  assert.deepEqual(d.bonus_blend_inputs, { client: [], peer: [], pm: [5] });
});

test("bonus decision: client 4, peer 2 and PM 3 stars blend at 0.4/0.4/0.2 to 3.0 and earn 50%", async () => {
  const { p, margin } = await readyForDecision("Decision blended");
  await clientReading(p, 8);
  await peerReading(p, 4);
  await bonus.setPmEngagementRating(form({ projectId: p, rating: "6" }));
  await bonus.executeBonusDecision(form({ projectId: p }));
  const d = await decidedBonus(p);
  assert.equal(Number(d.bonus_blend_half_steps), 6, "0.4*4 + 0.4*2 + 0.2*3 = 3.0 stars, stored 6");
  assert.equal(d.bonus_earned_amount, shareOf(margin, 0.5));
  const audit = await pool.query(
    `SELECT after, reason FROM audit_log_entries
      WHERE resource_id = $1 AND action = 'contract.bonus_reconciled'
      ORDER BY created_at DESC LIMIT 1`,
    [p],
  );
  assert.equal(audit.rows[0].after.bonusEarnedAmount, shareOf(margin, 0.5));
  assert.equal(audit.rows[0].after.bonusBlendHalfSteps, "6.00");
  assert.match(audit.rows[0].reason, /^Blended rating 3 of 5\. 50% of the Bonus Margin/);
});
