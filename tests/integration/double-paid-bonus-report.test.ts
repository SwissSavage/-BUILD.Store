/**
 * The double-paid bonus report, against a real Postgres: what it
 * lists, what it leaves out, and that it cannot write.
 *
 * Contracts are composed, accepted, paid and reconciled through the
 * real actions, so the settle page's revenue splits and recovery pool
 * are the ones executeBonusDecision writes. The reserve debits go
 * through appendReserveEntry, the writer the graduated release used,
 * because the release itself now refuses a reconciled contract (#371)
 * and so can no longer produce the shape. Where a contract needs a
 * decision the actions would not record, it is set with direct SQL
 * and the test says so.
 *
 *   TEST_DATABASE_URL=... npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.");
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
let writers: typeof import("@/lib/writers/reserve-pool");
let report: typeof import("../../scripts/double-paid-bonus-report");

before(async () => {
  mock.module("next/headers", {
    namedExports: {
      headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
      cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
    },
  });
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } });
  mock.module("next/navigation", {
    namedExports: {
      redirect: (to: string) => { throw new Error(`redirect ${to}`); },
      notFound: () => { throw new Error("not found"); },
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
  mock.module("@/lib/email", { namedExports: { ...realEmail, sendTransactionalEmail: async () => ({ id: "t" }) } });
  const realCrm = await import("@/lib/crm-stub");
  let n = 0;
  mock.module("@/lib/crm-stub", {
    namedExports: {
      ...realCrm,
      createHubspotEngagementDeal: async () => ({ dealId: `deal_${run}_${++n}` }),
      updateHubspotDealStage: async () => true,
    },
  });
  eng = await import("@/lib/engagement-actions");
  invoiceActions = await import("@/lib/invoice-actions");
  bonus = await import("@/lib/bonus-release-actions");
  reserve = await import("@/lib/reserve-actions");
  writers = await import("@/lib/writers/reserve-pool");
  report = await import("../../scripts/double-paid-bonus-report");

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
  await pool.query(`DELETE FROM revenue_splits WHERE contract_id IN ${inMine} OR source_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM build_vouchers WHERE source_ref_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM token_transactions WHERE project_id IN ${inMine}`, [mine]);
  for (const t of [
    "reserve_pool_ledger",
    "triangulated_composites",
    "time_entries",
    "timesheets",
    "engagement_terms",
    "engagement_recovery_pools",
  ]) {
    await pool.query(`DELETE FROM ${t} WHERE project_id IN ${inMine}`, [mine]);
  }
  await pool.query(`DELETE FROM invoices WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [mine]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

beforeEach(() => {
  actor = admin;
});

const form = (o: Record<string, string | number>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, String(v));
  return f;
};

/** An hourly engagement the Builder has accepted, paid for 40 hours, with the sheet issued. */
async function paidContract(label: string): Promise<{ p: string; perHour: number }> {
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
  const d = await eng.decideEngagementTerms(null, form({ projectId: p, decision: "accept", termsVersion: 1 }));
  assert.equal(d.ok, true, JSON.stringify(d));
  actor = admin;

  // A client invoice for 40 hours, shaped like the writers shape one,
  // paid through the real action (which credits the reserve).
  const invId = id("inv");
  const now = new Date().toISOString();
  const amount = (40 * 59).toFixed(2);
  const line = {
    id: id("li"),
    description: "Design services",
    amount,
    builderUserId: builder.id,
    contractRate: "59",
    unitPrice: "59",
    units: "40",
    unitLabel: "hours",
    discount: "0.00",
    discountReason: null,
  };
  await pool.query(
    `INSERT INTO invoices (id, direction, document_kind, contract_id, issuer_id, recipient_id, number, status,
                           accepts_card, line_items, subtotal, processing_fee, total, issued_at, paid_amount,
                           created_at, updated_at)
     VALUES ($1, 'coop_to_client', 'invoice', $2, $3, $4, $5, 'issued', false, $6, $7, 0, $7, $8, 0, $8, $8)`,
    [invId, p, admin.id, `client_${p}`, `FM-D-${run}-${randomBytes(2).toString("hex")}`, JSON.stringify([line]), amount, now],
  );
  await invoiceActions.markExternalInvoicePaid(form({ id: invId, method: "ach_mercury" }));

  // The issued 40-hour sheet and the time behind it. Issuing goes
  // through the SOW gate, which these engagements never pass.
  await pool.query(
    `INSERT INTO time_entries (id, project_id, user_id, work_date, hours, description) VALUES ($1, $2, $3, '2026-11-02', 40, 'Design')`,
    [id("te"), p, builder.id],
  );
  await pool.query(
    `INSERT INTO timesheets (id, project_id, issued_at, title, period_start, period_end, hourly_rate, lines, excluded,
                             total_hours, total_amount, prior_hours, client_token)
     VALUES ($1, $2, $3, 'Combined timesheet', '2026-11-02', '2026-11-27', 59, '[]', '[]', 40, $4, 0, $5)`,
    [id("ts"), p, now, (40 * 59).toFixed(2), randomBytes(12).toString("hex")],
  );
  const perHour = Number(
    (await pool.query(`SELECT talent_bonus_amount FROM projects WHERE id = $1`, [p])).rows[0].talent_bonus_amount,
  );
  return { p, perHour };
}

/** The settle page's decision, through the real action. */
async function reconcile(p: string, pmRating?: string) {
  actor = admin;
  if (pmRating) await bonus.setPmEngagementRating(form({ projectId: p, rating: pmRating }));
  await bonus.executeBonusDecision(form({ projectId: p }));
}

/** A reserve debit, through the writer the graduated release used. */
async function debit(p: string, reason: "bonus_release" | "peer_coverage" | "recovery_pool" | "client_rebate", amount: number, recipientId: string | null) {
  await writers.appendReserveEntry({
    projectId: p,
    amount,
    direction: "debit",
    creditReason: null,
    debitReason: reason,
    recipientId,
    actorUserId: admin.id as string,
    rationale: `test ${reason}`,
  });
  // The release credits the recovery pool alongside a recovery_pool debit.
  if (reason === "recovery_pool") await writers.creditRecoveryPool(p, amount.toFixed(2));
}

async function runReport() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN TRANSACTION READ ONLY");
    const r = await report.build(c);
    await c.query("ROLLBACK");
    return r;
  } catch (err) {
    // Hand the connection back clean, so a failure here is reported
    // as itself and not as an aborted transaction in the next test.
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

const mineOnly = <T extends { title: string }>(xs: T[]) => xs.filter((x) => x.title.includes(`[${run}]`));

test("lists reconciled contracts with bonus_release, peer_coverage or recovery_pool debits, and nothing else", async () => {
  // 1-3. Reconciled on the settle page, then a debit of each reason.
  //
  // The pause before each second debit is the same point as the one
  // below: created_at is stamped to the millisecond and the report
  // breaks ties on a random id, so two entries written inside one
  // millisecond come back in either order. Settlement writes its own
  // debit during reconcile, and the assertions read both in a fixed
  // order. The gap makes that order a fact rather than a race.
  const settled = () => new Promise((r) => setTimeout(r, 5));

  const rel = await paidContract("Reconciled then released");
  await reconcile(rel.p, "8");
  await settled();
  await debit(rel.p, "bonus_release", rel.perHour * 40, builder.id as string);

  const peer = await paidContract("Reconciled then peer covered");
  await reconcile(peer.p, "8");
  await settled();
  await debit(peer.p, "peer_coverage", peer.perHour * 40, admin.id as string);

  const rec = await paidContract("Reconciled then routed to recovery");
  await reconcile(rec.p); // no ratings: the margin is paid in full
  await settled();
  await debit(rec.p, "recovery_pool", rec.perHour * 40, null);

  // 4. The older order: the graduated release paid out of the reserve
  // and left the contract pending (it once recorded no decision at all,
  // see the header in reserve-actions.ts), then the settle page reconciled it.
  const first = await paidContract("Released first, reconciled after");
  await debit(first.p, "bonus_release", first.perHour * 30, builder.id as string);
  // Far enough apart to land in different milliseconds. appendReserveEntry
  // stamps created_at to the millisecond and the report orders on
  // created_at then id, and that id is a random uuid. Two debits written
  // inside one millisecond therefore come back in either order, and the
  // assertion below reads them in a fixed one. It had been winning the
  // toss since #379 rather than being deterministic.
  await settled();
  await debit(first.p, "peer_coverage", first.perHour * 10, admin.id as string);
  await settled();
  await reconcile(first.p, "8");

  // 5. Reconciled, no reserve debit: paid once, not listed.
  const once = await paidContract("Reconciled only");
  await reconcile(once.p, "8");

  // 6. Debits of all three reasons, bonus still pending: not listed.
  const pend = await paidContract("Debits while pending");
  await debit(pend.p, "bonus_release", pend.perHour * 20, builder.id as string);
  await debit(pend.p, "peer_coverage", pend.perHour * 10, admin.id as string);
  await debit(pend.p, "recovery_pool", pend.perHour * 10, null);

  // 7. Released through the real graduated release: decision
  // 'released', not 'reconciled'. Not listed.
  const grad = await paidContract("Graduated release only");
  await bonus.setPmEngagementRating(form({ projectId: grad.p, rating: "8" }));
  await reserve.executeGraduatedBonusRelease(form({ projectId: grad.p, contributorId: builder.id as string }));
  assert.equal(
    (await pool.query(`SELECT bonus_decision FROM projects WHERE id = $1`, [grad.p])).rows[0].bonus_decision,
    "released",
  );

  // 8. Reconciled with only a client rebate: not one of the named reasons.
  const reb = await paidContract("Reconciled then rebated");
  await reconcile(reb.p, "8");
  await debit(reb.p, "client_rebate", 50, "client");

  // 9. Marked reconciled with nothing on record (set directly: no
  // action writes this), plus a debit. Listed, and it says it cannot
  // compute what the settle page paid.
  const bare = await paidContract("Reconciled with no record");
  await pool.query(`UPDATE projects SET bonus_decision = 'reconciled', bonus_decided_at = now() WHERE id = $1`, [bare.p]);
  await debit(bare.p, "bonus_release", bare.perHour * 40, builder.id as string);

  const r = await runReport();
  assert.equal(r.readOnly, true);
  const listed = mineOnly(r.contracts);
  assert.deepEqual(
    listed.map((c) => c.title.replace(` [${run}]`, "")).sort(),
    [
      "Reconciled then released",
      "Reconciled then peer covered",
      "Reconciled then routed to recovery",
      "Released first, reconciled after",
      "Reconciled with no record",
    ].sort(),
  );
  assert.ok(r.checked.reconciledContracts >= 7, "every reconciled contract is counted, listed or not");
  assert.ok(r.checked.contractsWithPayoutDebits >= 7, "every contract with a named debit is counted, listed or not");

  const margin = Math.round(rel.perHour * 40 * 100);
  const byId = (p: string) => listed.find((c) => c.contractId === p)!;

  // What the settle page paid: the real splits, 85/12/1.5/1.5 of the margin.
  const a = byId(rel.p);
  assert.equal(a.bonusDecision, "reconciled");
  assert.ok(a.bonusDecidedAt);
  assert.equal(a.recordedEarnedCents, margin);
  // Whatever the reconcile recorded as uncommitted, read back as written.
  const recorded = (await pool.query(`SELECT bonus_uncommitted_amount FROM projects WHERE id = $1`, [rel.p])).rows[0];
  assert.equal(a.recordedUncommittedCents, Math.round(Number(recorded.bonus_uncommitted_amount) * 100));
  assert.equal(a.blendStars, 4);
  assert.equal(a.cannotCompute, null);
  assert.equal(a.reconcileNote, null);
  assert.equal(a.reconcilePaidCents, margin);
  assert.equal(a.reconcileContributorCents, Math.round(margin * 0.85));
  assert.deepEqual(a.reconcileSplits.map((s) => s.pool).sort(), ["admin", "contributor", "reserve", "reserve"]);
  // Two entries, because the settle page now spends the reserve itself.
  // Its own debit names nobody: the reserve paid a split, not a person.
  // The second names Ozy B., which is what makes this contract listed.
  // Both are shown, because the reader needs the whole ledger to see
  // that more left the reserve than was ever credited to it.
  assert.deepEqual(
    a.debits.map((d) => [d.reason, d.ledgerAmountCents, d.recipient, d.whenAgainstDecision]),
    [
      ["bonus_release", -margin, "no recipient recorded", "after the decision"],
      ["bonus_release", -margin, "Ozy B.", "after the decision"],
    ],
  );
  assert.equal(a.debitCents.bonus_release, margin * 2);
  assert.equal(a.debitTotalCents, margin * 2);
  assert.equal(a.reserveBalanceCents, -margin, "the margin credited once and paid out twice");

  const b = byId(peer.p);
  assert.deepEqual(b.debits.map((d) => [d.reason, d.recipient]), [
    ["bonus_release", "no recipient recorded"],
    ["peer_coverage", "Ada A."],
  ]);
  assert.equal(b.debitCents.peer_coverage, margin);

  const c = byId(rec.p);
  assert.equal(c.blendStars, null, "no signal");
  assert.equal(c.reconcilePaidCents, margin, "no signal pays the full margin");
  // No signal pays the whole margin, so settlement writes a
  // bonus_release and no recovery_pool entry of its own. The
  // recovery_pool row below is the second payout, which is why
  // counting rows per reason would not have caught this one.
  assert.deepEqual(c.debits.map((d) => [d.reason, d.recipientId, d.recipient]), [
    ["bonus_release", null, "no recipient recorded"],
    ["recovery_pool", null, "Engagement Recovery Pool"],
  ]);
  assert.equal(
    c.recoveryPool?.balanceCents,
    (c.recordedUncommittedCents as number) + margin,
    "one balance: the reconcile's uncommitted figure plus the recovery_pool routing",
  );

  const d = byId(first.p);
  assert.deepEqual(
    d.debits.map((x) => [x.reason, x.whenAgainstDecision]),
    [
      ["bonus_release", "before the decision"],
      ["peer_coverage", "before the decision"],
      ["bonus_release", "after the decision"],
    ],
  );
  assert.equal(d.debitTotalCents, margin * 2);
  assert.equal(d.reconcilePaidCents, margin);

  const e = byId(bare.p);
  assert.equal(e.reconcilePaidCents, null);
  assert.match(e.cannotCompute ?? "", /no bonus_release revenue splits exist/);

  // Totals add up the listed contracts, leaving out what cannot be computed.
  const all = r.contracts;
  assert.equal(r.totals.contracts, all.length);
  assert.equal(r.totals.debitTotalCents, all.reduce((s, x) => s + x.debitTotalCents, 0));
  assert.equal(
    r.totals.reconcilePaidCents,
    all.filter((x) => x.reconcilePaidCents !== null).reduce((s, x) => s + (x.reconcilePaidCents as number), 0),
  );
  assert.ok(r.totals.reconcileCannotCompute >= 1);

  const text = report.render(r);
  assert.match(text, /Read-only: nothing was written/);
  assert.match(text, /Reconciled then released/);
  assert.match(text, /Cannot compute yet/);
  assert.match(text, /\| bonus_release \| -\$\d+\.\d\d \| Ozy B\. \|/);
  assert.doesNotMatch(text, new RegExp(`(Reconciled only|Debits while pending|Graduated release only|Reconciled then rebated) \\[${run}\\]`));
  assert.doesNotMatch(text, /owed|overpaid|refund|claw/i, "a list to read; nothing frames it as owed");
  assert.doesNotMatch(text, /—/, "no em-dashes in copy SwissSavage reads");
});

test("the report refuses to run outside a read-only transaction", async () => {
  const c = await pool.connect();
  try {
    await assert.rejects(report.build(c), /only inside a READ ONLY transaction/, "no transaction");
    await c.query("BEGIN");
    await assert.rejects(report.build(c), /only inside a READ ONLY transaction/, "a writable transaction");
    await c.query("ROLLBACK");
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
});

test("the report's transaction cannot write", async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN TRANSACTION READ ONLY");
    await assert.rejects(
      c.query(`UPDATE reserve_pool_ledger SET rationale = rationale WHERE false`),
      /read-only transaction/,
    );
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});
