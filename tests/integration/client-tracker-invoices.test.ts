/**
 * The client's tracker never shows what the Builder bills the
 * cooperative, end to end against a real Postgres.
 *
 * SwissSavage, review of PR 370: "Confirm the client's tracker still
 * excludes talent_to_coop ... What we pay over asking is an insider
 * signal, not something a client sees. Point me at the test or the
 * reader that proves it rather than the sentence in the description."
 *
 * The tracker (/contracts/[id]/tracker) gets its invoices from one
 * reader, clientInvoicesFor in src/lib/readers/client-timeline.ts,
 * which restricts the direction in its WHERE. This runs that reader
 * against every kind of invoice on one engagement and checks that only
 * the documents the client was sent come back, and that what comes
 * back carries no field that could say who billed whom.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
 *
 *   npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error("TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.");
}
process.env.DATABASE_URL = url;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
let builder: Record<string, unknown>;
let eng: typeof import("@/lib/engagement-actions");
let timeline: typeof import("@/lib/readers/client-timeline");

before(async () => {
  mock.module("next/headers", {
    namedExports: {
      headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
      cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
    },
  });
  mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } });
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
  timeline = await import("@/lib/readers/client-timeline");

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
  await pool.query(`DELETE FROM invoices WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_terms WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [mine]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as {
    pool?: { end: () => Promise<void> };
  };
  await appPool?.end?.();
});

const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

async function compose() {
  actor = admin;
  const res = await eng.composeEngagement(
    null,
    form({
      title: `Launch site [${run}]`,
      engagementScope: "Build and ship the launch site, four pages.",
      talentUserId: builder.id as string,
      industry: "creative-media",
      engagementBasis: "hourly",
      builderPayoutRate: 50,
      engagementRate: "",
      engagementCeilingHours: 40,
      clientDisplayName: `Northwind [${run}]`,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  return (res as { projectId: string }).projectId;
}

/** One invoice row, shaped the way the writers shape them. */
async function invoice(
  contractId: string,
  direction: "talent_to_coop" | "coop_to_client" | "retroactive_receipt",
  status: "draft" | "issued" | "received",
  amount: number,
  number: string,
) {
  const now = new Date().toISOString();
  const internal = direction === "talent_to_coop";
  const received = status === "received";
  await pool.query(
    `INSERT INTO invoices (
       id, direction, document_kind, contract_id, issuer_id, recipient_id, number, status,
       accepts_card, line_items, subtotal, processing_fee, total, issued_at, paid_at, paid_amount,
       created_at, updated_at)
     VALUES ($1, $2, 'invoice', $3, $4, $5, $6, $7, false, $8::jsonb, $9, '0.00', $9, $10, $11, $12, $13, $13)`,
    [
      id("inv"),
      direction,
      contractId,
      internal ? builder.id : admin.id,
      internal ? "coop" : `client_${contractId}`,
      number,
      status,
      JSON.stringify([{ id: id("li"), description: "Design services", amount: amount.toFixed(2) }]),
      amount.toFixed(2),
      status === "draft" ? null : now,
      received ? now : null,
      received ? amount.toFixed(2) : "0.00",
      now,
    ],
  );
}

test("the client's tracker lists only what the client was sent, never what the Builder bills the cooperative", async () => {
  const projectId = await compose();
  // What the Builder billed the cooperative: received and still issued.
  await invoice(projectId, "talent_to_coop", "received", 2000, `IN-${run}-1`);
  await invoice(projectId, "talent_to_coop", "issued", 1000, `IN-${run}-2`);
  // What the client was sent, and a draft FM has not sent yet.
  await invoice(projectId, "coop_to_client", "received", 2360, `FM-${run}-1`);
  await invoice(projectId, "retroactive_receipt", "issued", 500, `RR-${run}-1`);
  await invoice(projectId, "coop_to_client", "draft", 1180, `FM-${run}-2`);

  const lines = await timeline.clientInvoicesFor(projectId);

  assert.deepEqual(
    lines.map((l) => l.number).sort(),
    [`FM-${run}-1`, `RR-${run}-1`].sort(),
    "only documents the client was sent",
  );
  for (const l of lines) {
    assert.doesNotMatch(l.number, /^IN-/, "no talent_to_coop invoice");
    assert.notEqual(l.total, 2000);
    assert.notEqual(l.total, 1000);
  }
  // What crosses to the client is these fields and nothing else: no
  // direction, issuer, recipient or line items that could show who
  // billed whom, or for how much.
  for (const l of lines) {
    assert.deepEqual(
      Object.keys(l).sort(),
      ["dueAt", "id", "issuedAt", "number", "paidAmount", "paidAt", "status", "total"],
    );
  }
});
