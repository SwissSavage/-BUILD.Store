/**
 * The one-hour credits report, against a real Postgres: what it lists,
 * what it leaves out, and that it cannot write.
 *
 * Contracts are composed and accepted through the real actions. The
 * old-rule rows (a one-hour credit with no invoice, a release dated
 * before 0066) are inserted the way the old code wrote them, since that
 * code no longer exists to write them.
 *
 *   TEST_DATABASE_URL=... npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.");
process.env.DATABASE_URL = url;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;
const OLD = "2026-01-15T12:00:00Z";

let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
let builder: Record<string, unknown>;
let eng: typeof import("@/lib/engagement-actions");
let report: typeof import("../../scripts/one-hour-credits-report");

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
    namedExports: { ...realAuth, getCurrentUser: async () => actor, requireAdmin: async () => actor },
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
  report = await import("../../scripts/one-hour-credits-report");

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
  for (const t of ["reserve_pool_ledger", "time_entries", "timesheets", "engagement_terms", "engagement_recovery_pools"]) {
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

const form = (o: Record<string, string | number>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, String(v));
  return f;
};

async function contract(label: string, basis: "hourly" | "fixed" = "hourly"): Promise<string> {
  actor = admin;
  const res = await eng.composeEngagement(
    null,
    form({
      title: `${label} [${run}]`,
      engagementScope: "Build and ship the launch site, four pages.",
      talentUserId: builder.id as string,
      industry: "creative-media",
      engagementBasis: basis,
      builderPayoutRate: 30,
      engagementRate: basis === "fixed" ? 6000 : "",
      engagementCeilingHours: 80,
      clientDisplayName: `Northwind [${run}]`,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  const projectId = (res as { projectId: string }).projectId;
  actor = builder;
  const d = await eng.decideEngagementTerms(null, form({ projectId, decision: "accept", termsVersion: 1 }));
  assert.equal(d.ok, true, JSON.stringify(d));
  actor = admin;
  return projectId;
}

async function perHour(p: string): Promise<number> {
  return Number((await pool.query(`SELECT talent_bonus_amount FROM projects WHERE id = $1`, [p])).rows[0].talent_bonus_amount);
}

async function paidInvoice(p: string, lines: Record<string, unknown>[], amount: number): Promise<{ id: string; number: string }> {
  const invId = id("inv");
  const number = `FM-R-${run}-${randomBytes(2).toString("hex")}`;
  await pool.query(
    `INSERT INTO invoices (id, direction, document_kind, contract_id, issuer_id, recipient_id, number, status,
                           accepts_card, line_items, subtotal, processing_fee, total, issued_at, paid_at, paid_amount,
                           created_at, updated_at)
     VALUES ($1, 'coop_to_client', 'invoice', $2, $3, $4, $5, 'received', false, $6, $7, 0, $7, $8, $8, $7, $8, $8)`,
    [invId, p, admin.id, `client_${p}`, number, JSON.stringify(lines), amount.toFixed(2), OLD],
  );
  return { id: invId, number };
}

const hours = (h: number) => ({
  id: id("li"),
  description: "Design services",
  amount: (h * 59).toFixed(2),
  builderUserId: builder.id,
  units: String(h),
  unitLabel: "hours",
});

async function ledger(p: string, row: { amount: number; direction: "credit" | "debit"; credit?: string; debit?: string; recipient?: string; source?: string; at?: string }) {
  await pool.query(
    `INSERT INTO reserve_pool_ledger (id, project_id, amount, direction, credit_reason, debit_reason, recipient_id, source_invoice_id, rationale, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'test', $9)`,
    [id("rpl"), p, row.amount.toFixed(2), row.direction, row.credit ?? null, row.debit ?? null, row.recipient ?? null, row.source ?? null, row.at ?? OLD],
  );
}

async function sheet(p: string, h: number) {
  await pool.query(
    `INSERT INTO time_entries (id, project_id, user_id, work_date, hours, description) VALUES ($1, $2, $3, '2026-01-05', $4, 'Design')`,
    [id("te"), p, builder.id, h],
  );
  await pool.query(
    `INSERT INTO timesheets (id, project_id, issued_at, title, period_start, period_end, hourly_rate, lines, excluded,
                             total_hours, total_amount, prior_hours, client_token)
     VALUES ($1, $2, $3, 'Combined timesheet', '2026-01-05', '2026-01-30', 59, '[]', '[]', $4, $5, 0, $6)`,
    [id("ts"), p, OLD, h.toFixed(2), (h * 59).toFixed(2), randomBytes(12).toString("hex")],
  );
}

async function runReport() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN TRANSACTION READ ONLY");
    const r = await report.build(c);
    await c.query("ROLLBACK");
    return r;
  } finally {
    c.release();
  }
}

const mineOnly = <T extends { title: string }>(xs: T[]) => xs.filter((x) => x.title.includes(`[${run}]`));

test("the report lists one-hour holds, refuses what it cannot compute, and leaves out released bonuses and the rest", async () => {
  // 1. One-hour credit, two paid invoices, nothing released yet.
  const a = await contract("Held at one hour");
  const ra = await perHour(a);
  const a1 = await paidInvoice(a, [hours(25)], 25 * 59);
  const a2 = await paidInvoice(a, [hours(15)], 15 * 59);
  await ledger(a, { amount: ra, direction: "credit", credit: "invoice_collection" });
  await sheet(a, 40);

  // 2. One-hour credit, paid on a free-text line.
  const b = await contract("Free text, one hour");
  await paidInvoice(b, [{ id: id("li"), description: "Ozy Design Services $65/hr", amount: "2600.00" }], 2600);
  await ledger(b, { amount: await perHour(b), direction: "credit", credit: "invoice_collection" });

  // 3. Released through graduated release: finished, not listed.
  const c = await contract("Released on one hour");
  const rc = await perHour(c);
  await paidInvoice(c, [hours(40)], 40 * 59);
  await ledger(c, { amount: rc, direction: "credit", credit: "invoice_collection" });
  await ledger(c, { amount: -12, direction: "debit", debit: "bonus_release", recipient: builder.id as string });
  // Part of the margin went to peer coverage.
  await ledger(c, { amount: -3, direction: "debit", debit: "peer_coverage", recipient: admin.id as string });
  await ledger(c, { amount: -(rc - 15), direction: "debit", debit: "recovery_pool" });

  // 3c. The whole margin went to peer coverage, none to the Builder.
  // Jamar, 2026-12-15: peer coverage counts as the bonus going out, so
  // this is released too and not listed.
  const cp = await contract("Peer covered on one hour");
  const rcp = await perHour(cp);
  await paidInvoice(cp, [hours(40)], 40 * 59);
  await ledger(cp, { amount: rcp, direction: "credit", credit: "invoice_collection" });
  await ledger(cp, { amount: -rcp, direction: "debit", debit: "peer_coverage", recipient: admin.id as string });

  // 4. Credited per invoice: the new rule. Not listed.
  const d = await contract("Per invoice already");
  const dInv = await paidInvoice(d, [hours(10)], 590);
  await ledger(d, { amount: (await perHour(d)) * 10, direction: "credit", credit: "invoice_collection", source: dInv.id, at: new Date().toISOString() });

  // 3b. Decided on the settle page and never put through graduated
  // release: also finished, also not listed.
  const c2 = await contract("Decided on one hour");
  await paidInvoice(c2, [hours(40)], 40 * 59);
  await ledger(c2, { amount: await perHour(c2), direction: "credit", credit: "invoice_collection" });
  await pool.query(`UPDATE projects SET bonus_decision = 'reconciled', bonus_decided_at = $2 WHERE id = $1`, [c2, OLD]);

  // 5. Fixed contract: credited once per project by design. Not listed.
  // Given a bonus, so it is the basis, not a null bonus, that keeps it off.
  const e = await contract("Fixed contract", "fixed");
  await pool.query(`UPDATE projects SET talent_bonus_amount = 500 WHERE id = $1`, [e]);
  await ledger(e, { amount: 500, direction: "credit", credit: "invoice_collection" });

  const r = await runReport();
  assert.equal(r.readOnly, true);

  const holds = mineOnly(r.holdCorrections);
  assert.deepEqual(holds.map((h) => h.title).sort(), [`Free text, one hour [${run}]`, `Held at one hour [${run}]`].sort());

  const held = holds.find((h) => h.contractId === a)!;
  assert.equal(held.legacyCreditCents, Math.round(ra * 100));
  assert.equal(held.paidHours, 40);
  assert.equal(held.timesheetHours, 40);
  assert.equal(held.builderLoggedHours, 40);
  assert.equal(held.timesheetNote, null, "the sheet backs the 40 paid hours");
  assert.equal(held.cannotCompute, null);
  assert.equal(held.correctHeldCents, Math.round(ra * 100 * 40));
  assert.equal(held.differenceCents, Math.round(ra * 100 * 40) - Math.round(ra * 100));
  assert.deepEqual(
    held.invoices.map((i) => [i.number, i.hours, i.proposedCreditCents]).sort(),
    [[a1.number, 25, Math.round(ra * 100 * 25)], [a2.number, 15, Math.round(ra * 100 * 15)]].sort(),
  );

  const free = holds.find((h) => h.contractId === b)!;
  assert.equal(free.correctHeldCents, null);
  assert.match(free.cannotCompute ?? "", /does not name the Builder/);

  // A sheet short of the paid hours is shown, not hidden.
  const short = await contract("Sheet short");
  await paidInvoice(short, [hours(40)], 40 * 59);
  await ledger(short, { amount: await perHour(short), direction: "credit", credit: "invoice_collection" });
  await sheet(short, 32);
  const r2 = await runReport();
  const s2 = mineOnly(r2.holdCorrections).find((h) => h.contractId === short)!;
  assert.equal(s2.timesheetHours, 32);
  assert.match(s2.timesheetNote ?? "", /bill 40 hours, but the latest issued timesheet records 32/);

  const text = report.render(r);
  assert.match(text, /Read-only: nothing was written/);
  assert.match(text, /Held at one hour/);
  assert.match(text, /Cannot compute yet/);
  assert.doesNotMatch(text, /Per invoice already|Fixed contract|Released on one hour|Peer covered on one hour|Decided on one hour/);
  assert.doesNotMatch(text, /difference|owed/i, "a released bonus is finished; nothing frames it as owed");
  assert.doesNotMatch(text, /—/, "no em-dashes in copy Jamar reads");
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
      c.query(`UPDATE projects SET title = title WHERE false`),
      /read-only transaction/,
    );
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});
