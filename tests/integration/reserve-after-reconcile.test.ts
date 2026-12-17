/**
 * After the settle page reconciles, the reserve must not still hold the
 * margin it just paid and parked.
 *
 * ─────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-12-17, review of #371)
 *
 * SwissSavage, approving #371: "After the settle page reconciles, the
 * reserve still shows the margin held and the rebate form still offers
 * it, because executeBonusDecision pays through revenue splits and
 * never debits the reserve. That is a second way to pay the same margin
 * twice, and it does not need a race or a second tab."
 *
 * The margin M is credited to the reserve when the client pays.
 * executeBonusDecision then pays the earned part E as bonus_release
 * revenue splits and credits the uncommitted part U = M - E to the
 * Engagement Recovery Pool, and writes nothing to the reserve. So the
 * reserve still reads M, /admin/reserve offers a rebate of up to M, and
 * issueClientRebate takes it: E + U + M = 2M committed from one margin.
 *
 * THIS FILE FAILS ON MAIN ON PURPOSE. It is committed on the evidence
 * branch docs/reserve-after-reconcile-evidence only, as the regression
 * test for whoever fixes the issue. It asserts what must be true after
 * any fix, not how the fix is built: once the margin has been paid and
 * parked, the reserve no longer holds it, and a rebate of margin already
 * paid is refused.
 * ─────────────────────────────────────────────────────────────────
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

const HOURS = 40;
const RATE = 59;

/**
 * A direct hourly engagement the Builder has accepted, one client
 * invoice for HOURS paid in full (which credits the reserve its margin),
 * and an issued timesheet backing those hours. Everything the settle
 * page needs before "Reconcile" will run.
 */
async function paidHourlyEngagement(label: string): Promise<{ p: string; marginCents: number }> {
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
  const p = (res as { projectId: string }).projectId;
  actor = builder;
  const decided = await eng.decideEngagementTerms(
    null,
    form({ projectId: p, decision: "accept", termsVersion: 1 }),
  );
  assert.equal(decided.ok, true, JSON.stringify(decided));
  actor = admin;

  const now = new Date().toISOString();
  const amount = (HOURS * RATE).toFixed(2);
  const invId = id("inv");
  await dbmod.db.insert(schema.invoices).values({
    id: invId,
    direction: "coop_to_client",
    documentKind: "invoice",
    contractId: p,
    sourceRefId: null,
    sourceInvoiceIds: null,
    issuerId: admin.id as string,
    recipientId: `client_${p}`,
    number: `FM-T-${run}-${randomBytes(3).toString("hex")}`,
    clientToken: null,
    status: "issued",
    paymentMethod: null,
    acceptsCard: false,
    lineItems: [
      {
        id: id("li"),
        description: "Design services",
        amount,
        builderUserId: builder.id,
        contractRate: String(RATE),
        unitPrice: String(RATE),
        units: String(HOURS),
        unitLabel: "hours",
        discount: "0.00",
        discountReason: null,
      },
    ] as never,
    subtotal: amount,
    processingFee: "0.00",
    total: amount,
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
    notes: null,
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  } as never);
  await invoiceActions.markExternalInvoicePaid(form({ id: invId, method: "ach_mercury" }));

  await pool.query(
    `INSERT INTO time_entries (id, project_id, user_id, work_date, hours, description)
     VALUES ($1, $2, $3, '2026-11-02', $4, 'Design')`,
    [id("te"), p, builder.id, HOURS.toFixed(2)],
  );
  await dbmod.db.insert(schema.timesheets).values({
    id: id("ts"),
    projectId: p,
    issuedAt: new Date().toISOString(),
    supersedesId: null,
    title: "Combined timesheet",
    periodStart: "2026-11-02",
    periodEnd: "2026-11-27",
    hourlyRate: RATE.toFixed(2),
    lines: [{ workDate: "2026-11-02", description: "Design", hours: HOURS, precision: "exact" }] as never,
    excluded: [] as never,
    totalHours: HOURS.toFixed(2),
    totalAmount: (HOURS * RATE).toFixed(2),
    priorHours: "0",
    methodNote: null,
    clientToken: randomBytes(16).toString("hex"),
  } as never);

  const row = await pool.query(`SELECT talent_bonus_amount FROM projects WHERE id = $1`, [p]);
  const marginCents = Math.round(Number(row.rows[0].talent_bonus_amount) * HOURS * 100);
  assert.ok(marginCents > 0, "the engagement needs a bonus margin to test");
  return { p, marginCents };
}

/** Where every dollar of the margin is, in cents. */
async function whereTheMarginIs(p: string) {
  const r = await pool.query(
    `SELECT p.bonus_decision,
            (SELECT COALESCE(SUM(amount), 0) FROM revenue_splits
              WHERE contract_id = p.id AND source_kind = 'bonus_release') AS paid,
            (SELECT COALESCE(SUM(balance_usd), 0) FROM engagement_recovery_pools
              WHERE project_id = p.id) AS recovery,
            (SELECT COALESCE(SUM(amount), 0) FROM reserve_pool_ledger
              WHERE project_id = p.id) AS reserve,
            (SELECT COALESCE(SUM(ABS(amount)), 0) FROM reserve_pool_ledger
              WHERE project_id = p.id AND direction = 'debit' AND debit_reason = 'client_rebate') AS rebated
       FROM projects p WHERE p.id = $1`,
    [p],
  );
  const c = (v: string) => Math.round(Number(v) * 100);
  const x = r.rows[0];
  return {
    decision: x.bonus_decision as string | null,
    paid: c(x.paid),
    recovery: c(x.recovery),
    reserve: c(x.reserve),
    rebated: c(x.rebated),
  };
}

const usd = (cents: number) => (cents / 100).toFixed(2);

// ── the claim ────────────────────────────────────────────────────

test("after the settle page reconciles, the reserve no longer holds the margin it paid and parked", async () => {
  const { p, marginCents } = await paidHourlyEngagement("Reconciled then reserve");
  // 3.0 stars from the PM, the only signal: half the margin is earned
  // and half is unearned, so both outlets of the reconcile carry money.
  await bonus.setPmEngagementRating(form({ projectId: p, rating: "6" }));

  const beforeReconcile = await whereTheMarginIs(p);
  assert.equal(beforeReconcile.reserve, marginCents, "the client's payment credited the reserve the whole margin");

  await bonus.executeBonusDecision(form({ projectId: p }));

  const s = await whereTheMarginIs(p);
  assert.equal(s.decision, "reconciled");
  // The earned half went out as bonus_release revenue splits, gross.
  assert.equal(s.paid, marginCents / 2, "the earned half was paid through revenue splits");
  // The unearned half is parked in the recovery pool, inside the one
  // uncommitted pot (bonus-reconciliation's header: the pot also
  // carries the commission the unearned margin would have attracted).
  assert.ok(s.recovery >= marginCents / 2, "the unearned half was parked in the recovery pool");
  // So none of the margin is left to hold. Whatever a fix does, the
  // reserve may not still read the margin as held: that figure is what
  // /admin/reserve shows and what the rebate form offers.
  assert.equal(
    s.reserve,
    0,
    `margin ${usd(marginCents)}: paid ${usd(s.paid)} and parked ${usd(s.recovery)} in the recovery pool, yet the reserve still holds ${usd(s.reserve)}`,
  );
});

test("after the settle page reconciles, a client rebate of the margin it already paid is refused", async () => {
  const { p, marginCents } = await paidHourlyEngagement("Reconciled then rebated");
  await bonus.setPmEngagementRating(form({ projectId: p, rating: "6" }));
  await bonus.executeBonusDecision(form({ projectId: p }));
  const decided = await whereTheMarginIs(p);

  // What /admin/reserve offers: "Amount (max <reserve balance>)".
  await assert.rejects(
    reserve.issueClientRebate(
      form({
        projectId: p,
        amount: usd(marginCents),
        rationale: "Client asked for a concession after delivery.",
      }),
    ),
    "a rebate of the whole margin, after the settle page paid and parked it, must not be accepted",
  );

  const s = await whereTheMarginIs(p);
  assert.equal(s.rebated, 0, "no client_rebate debit was written");
  assert.deepEqual(s, decided, "nothing moved");
});
