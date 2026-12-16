/**
 * A payment whose collection step fails after the invoice row commits
 * (Bayu's review of #364). The reserve credit is made to fail once, the
 * way a dropped connection would; the payment must say where to finish,
 * and the ledger's retry must finish it.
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

let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
let failNextCredit = false;
let invoiceActions: typeof import("@/lib/invoice-actions");
let collection: typeof import("@/lib/collected-revenue");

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
  const realReserve = await import("@/lib/reserve-actions");
  mock.module("@/lib/reserve-actions", {
    namedExports: {
      ...realReserve,
      creditReserveOnInvoiceCollection: async (...a: Parameters<typeof realReserve.creditReserveOnInvoiceCollection>) => {
        if (failNextCredit) {
          failNextCredit = false;
          throw new Error("Connection terminated unexpectedly");
        }
        return realReserve.creditReserveOnInvoiceCollection(...a);
      },
    },
  });
  invoiceActions = await import("@/lib/invoice-actions");
  collection = await import("@/lib/collected-revenue");

  const adminId = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin) VALUES ($1, $2, $1, 'Ada', 'Admin', true)`,
    [adminId, `${adminId}@test.example`],
  );
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin", membershipTier: "member" };
  actor = admin;
});

after(async () => {
  const mine = `%[${run}]%`;
  const inMine = `(SELECT id FROM projects WHERE title LIKE $1)`;
  await pool.query(`DELETE FROM reserve_pool_ledger WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM invoices WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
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

/** A fixed contract with a margin, and one issued client invoice on it. */
async function contractWithInvoice(label: string): Promise<{ p: string; inv: string; number: string }> {
  const p = id("prj");
  await pool.query(
    `INSERT INTO projects (id, kind, title, description, industry, budget, client_id, status, engagement_basis, talent_bonus_amount)
     VALUES ($1, 'contract', $2, 'Launch site', 'creative-media', 3000, 'client_test', 'awarded', 'fixed', 750)`,
    [p, `${label} [${run}]`],
  );
  const inv = id("inv");
  const number = `FM-F-${run}-${randomBytes(2).toString("hex")}`;
  await pool.query(
    `INSERT INTO invoices (id, direction, document_kind, contract_id, issuer_id, recipient_id, number, status,
                           accepts_card, line_items, subtotal, processing_fee, total, issued_at, paid_amount, created_at, updated_at)
     VALUES ($1, 'coop_to_client', 'invoice', $2, $3, $4, $5, 'issued', false, '[]', 3000, 0, 3000, now(), 0, now(), now())`,
    [inv, p, admin.id, `client_${p}`, number],
  );
  return { p, inv, number };
}

async function state(p: string, inv: string) {
  const [proj, invRow, credits] = await Promise.all([
    pool.query(`SELECT collected_revenue FROM projects WHERE id = $1`, [p]),
    pool.query(`SELECT status FROM invoices WHERE id = $1`, [inv]),
    pool.query(
      `SELECT amount FROM reserve_pool_ledger WHERE project_id = $1 AND credit_reason = 'invoice_collection'`,
      [p],
    ),
  ]);
  return {
    collected: proj.rows[0].collected_revenue as string | null,
    status: invRow.rows[0].status as string,
    credits: credits.rows.map((r) => Number(r.amount).toFixed(2)),
  };
}

for (const [label, pay] of [
  ["ledger Mark received", (inv: string) => invoiceActions.markLedgerInvoiceReceived(form({ invoiceId: inv, amount: 3000 }))],
  ["/admin/invoices Log payment received", (inv: string) => invoiceActions.markExternalInvoicePaid(form({ id: inv, method: "ach_mercury" }))],
] as const) {
  test(`${label}: a failure after the invoice commits says where to finish, and the ledger finishes it`, async () => {
    const { p, inv, number } = await contractWithInvoice(label);

    failNextCredit = true;
    await assert.rejects(
      pay(inv),
      new RegExp(`The payment on ${number} was recorded, but .*\\(Connection terminated unexpectedly\\).*Bring collection up to date`),
    );
    // The invoice is paid, the reserve is not funded.
    const mid = await state(p, inv);
    assert.equal(mid.status, "received");
    assert.deepEqual(mid.credits, []);

    // Recording the payment again is refused, as before.
    await assert.rejects(pay(inv), /already (fully )?received|already paid|fully received/i);

    // Listed where payments are recorded, since the thrown message is
    // not shown in production.
    assert.ok((await collection.contractsNeedingCollection()).some((c) => c.id === p));

    // The ledger sees what is missing and finishes it.
    const gaps = await collection.collectionGaps(p);
    assert.deepEqual(gaps?.uncredited.map((i) => i.invoiceId), [inv]);
    await invoiceActions.bringCollectionUpToDate(form({ contractId: p }));
    const done = await state(p, inv);
    assert.equal(done.collected, "3000.00");
    assert.deepEqual(done.credits, ["750.00"]);
    assert.ok(!(await collection.contractsNeedingCollection()).some((c) => c.id === p));
  });
}
