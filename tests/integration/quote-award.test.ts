/**
 * The award hand-off, end to end against a real Postgres (PR 2).
 *
 * An RFP takes four bids. Three are compiled into a quote through the
 * real compile action, the client approves through the real approve
 * action, and the webhook delivers the signature. Only the request
 * context, the sessions, email and Documenso's upload are stubbed.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway database that
 * scripts/migrate.mjs has run against. Refuses to run without one.
 *
 *   npm run test:integration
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
process.env.DOCUMENSO_WEBHOOK_SECRET = "integration-test-secret";

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

let admin: Record<string, unknown> = {};
let currentUser: Record<string, unknown> | null = null;
let nextDocumentId = 61000;
const templateCalls: unknown[] = [];

let compile: typeof import("@/lib/rfp-bid-compile-actions");
let quotes: typeof import("@/lib/quote-actions");
let bids: typeof import("@/lib/application-actions");
let POST: (req: Request) => Promise<Response>;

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
    namedExports: { redirect: () => {}, notFound: () => {} },
  });
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: { ...realEmail, sendTransactionalEmail: async () => ({}) },
  });
  const realDocumenso = await import("@/lib/documenso");
  mock.module("@/lib/documenso", {
    namedExports: {
      ...realDocumenso,
      createDocumentFromPdf: async () => ({
        documentId: nextDocumentId++,
        signingUrl: "https://sign.test/doc",
      }),
      // Approval must not reach any template any more.
      inviteRecipientToTemplate: async (...args: unknown[]) => {
        templateCalls.push(args);
        return {};
      },
    },
  });
  const realAuth = await import("@/lib/auth-stub");
  mock.module("@/lib/auth-stub", {
    namedExports: {
      ...realAuth,
      requireAdmin: async () => admin,
      getCurrentUser: async () => currentUser,
    },
  });
  compile = await import("@/lib/rfp-bid-compile-actions");
  quotes = await import("@/lib/quote-actions");
  bids = await import("@/lib/application-actions");
  ({ POST } = await import("@/app/api/hooks/documenso/route"));
});

after(async () => {
  for (const sql of [
    `DELETE FROM notifications WHERE user_id LIKE $1`,
    `DELETE FROM cooperative_quotes WHERE project_id LIKE $1`,
    `DELETE FROM project_applications WHERE project_id LIKE $1`,
    `DELETE FROM projects WHERE id LIKE $1`,
    `DELETE FROM users WHERE id LIKE $1`,
  ]) {
    await pool.query(sql, [`%_${run}_%`]);
  }
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as {
    pool?: { end: () => Promise<void> };
  };
  await appPool?.end?.();
});

beforeEach(() => {
  templateCalls.length = 0;
});

// ── fixtures ─────────────────────────────────────────────────────
async function user(first: string, last: string, isAdmin = false) {
  const uid = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [uid, `${uid}@test.example`, uid, first, last, isAdmin],
  );
  return uid;
}

async function bid(projectId: string, userId: string, role: string, price: number, status = "pending") {
  const appId = id("app");
  await pool.query(
    `INSERT INTO project_applications
       (id, project_id, user_id, proposed_role, pitch, hours_per_week, price_mode, fixed_price_min, status, created_at)
     VALUES ($1, $2, $3, $4, 'Done this for three SaaS brands.', 20, 'fixed', $5, $6, now())`,
    [appId, projectId, userId, role, price, status],
  );
  return appId;
}

/** An RFP with four bids, three of them compiled and sent to the client. */
async function sentRfpQuote(opts: { preassigned?: string[] } = {}) {
  const adminId = await user("Ada", "Admin", true);
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin" };
  const jane = await user("Jane", "Doe");
  const marco = await user("Marco", "Rossi");
  const ayo = await user("Ayo", "Kim");
  const sam = await user("Sam", "Lee");
  const projectId = id("p");
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           is_rfp, rfp_approved_at, assigned_member_ids, created_at, updated_at)
     VALUES ($1, 'Brand refresh', 'A brand refresh and site.', 'creative-media', 25000, 'open', $2,
             'contract', true, now(), $3::jsonb, now(), now())`,
    [projectId, adminId, JSON.stringify(opts.preassigned ?? [])],
  );
  const apps = {
    jane: await bid(projectId, jane, "Strategy lead", 9500),
    marco: await bid(projectId, marco, "Identity design", 7200),
    ayo: await bid(projectId, ayo, "Web build", 6000),
    sam: await bid(projectId, sam, "Copywriting", 3000),
  };
  const f = new FormData();
  f.set("intent", "send");
  f.set("rfpId", projectId);
  f.set("clientDisplayName", "Northwind Labs");
  f.set("scopeSummary", "Refresh the Northwind brand and ship a six page marketing site on it.");
  f.set("deliverables", "Brief\nLogo\nSite");
  for (const appId of [apps.jane, apps.marco, apps.ayo]) {
    f.append("applicationIds", appId);
    f.set(`deliverables_${appId}`, "The work, as bid");
    f.set(`strengths_${appId}`, "Ships on time.");
    f.set(`weaknesses_${appId}`, "Less enterprise depth.");
  }
  await compile.compileBidsIntoQuote(f);
  const { rows } = await pool.query(
    `SELECT id, client_token FROM cooperative_quotes WHERE project_id = $1`,
    [projectId],
  );
  return { projectId, quoteId: rows[0].id as string, token: rows[0].client_token as string, jane, marco, ayo, sam, apps };
}

function approveForm(token: string, lead: string) {
  const f = new FormData();
  f.set("token", token);
  f.set("selectedLeadUserId", lead);
  f.set("clientContactName", "Priya Shah");
  f.set("clientContactEmail", "priya@northwind.example");
  f.set("signatureTyped", "Priya Shah");
  return f;
}
const tokenForm = (token: string) => {
  const f = new FormData();
  f.set("token", token);
  return f;
};

async function project(projectId: string) {
  const { rows } = await pool.query(`SELECT * FROM projects WHERE id = $1`, [projectId]);
  return rows[0];
}
async function app(appId: string) {
  const { rows } = await pool.query(`SELECT * FROM project_applications WHERE id = $1`, [appId]);
  return rows[0];
}
async function versions(quoteId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM cooperative_quote_versions WHERE quote_id = $1 ORDER BY version_number`,
    [quoteId],
  );
  return rows;
}
async function titlesFor(userId: string) {
  const { rows } = await pool.query(
    `SELECT title FROM notifications WHERE user_id = $1 ORDER BY created_at`,
    [userId],
  );
  return rows.map((r) => r.title as string);
}
async function sow(quoteId: string) {
  const { rows } = await pool.query(
    `SELECT client_sow_documenso_id, talent_engagement_documenso_id, sow_dispatched_at
       FROM cooperative_quotes WHERE id = $1`,
    [quoteId],
  );
  return rows[0];
}
function reviseBid(projectId: string, priceMin: string) {
  const f = new FormData();
  f.set("contractId", projectId);
  f.set("proposedRole", "Strategy lead");
  f.set("pitch", "Revised pitch: I have done this exact work for three SaaS brands and can start next week.");
  f.set("priceMode", "fixed");
  f.set("fixedPriceMin", priceMin);
  f.set("hoursPerWeek", "20");
  return bids.submitContractBid(f);
}

// ── sending freezes ──────────────────────────────────────────────
test("sending a quote freezes version 1 with each Builder's terms as sent", async () => {
  const q = await sentRfpQuote();
  const [v1] = await versions(q.quoteId);
  assert.equal(v1.version_number, 1);
  assert.equal(v1.signature_status, "sent");
  const builders = v1.snapshot.proposedBuilders as Array<{ userId: string; timeline: string }>;
  assert.deepEqual(
    builders.map((b) => b.userId).sort(),
    [q.jane, q.marco, q.ayo].sort(),
  );
  assert.ok(v1.client_total_line, "the client total line is frozen with the version");
});

test("a bid that has gone to the client cannot be revised", async () => {
  const q = await sentRfpQuote();
  currentUser = { id: q.jane, isAdmin: false, membershipTier: "member", firstName: "Jane", lastName: "Doe" };
  const res = await reviseBid(q.projectId, "1");
  assert.equal(res.ok, false);
  assert.equal(String((await app(q.apps.jane)).fixed_price_min), "9500.00");
});

// ── the award ────────────────────────────────────────────────────
test("approval awards the whole crew, closes the RFP and answers every bid", async () => {
  const q = await sentRfpQuote();
  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));

  const p = await project(q.projectId);
  assert.equal(p.status, "awarded");
  assert.deepEqual([...p.assigned_member_ids].sort(), [q.jane, q.marco, q.ayo].sort());
  // No single rate is written: the crew's per-Builder rates live on the quote.
  assert.equal(p.engagement_rate, null);

  for (const a of [q.apps.jane, q.apps.marco, q.apps.ayo]) {
    assert.equal((await app(a)).status, "approved");
  }
  const samApp = await app(q.apps.sam);
  assert.equal(samApp.status, "rejected");
  assert.match(samApp.admin_note, /Not this round/);

  assert.match((await titlesFor(q.jane)).join("|"), /You're on the team, as lead/);
  assert.match((await titlesFor(q.marco)).join("|"), /You're on the team: Brand refresh/);
  assert.match((await titlesFor(q.sam)).join("|"), /Not this round/);
});

test("approval sends no SOW and no Builder confirmation", async () => {
  const q = await sentRfpQuote();
  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));
  assert.equal(templateCalls.length, 0, "a Documenso template was called");
  const row = await sow(q.quoteId);
  assert.equal(row.client_sow_documenso_id, null);
  assert.equal(row.talent_engagement_documenso_id, null);
  assert.equal(row.sow_dispatched_at, null);
});

test("approval signs the version the client was shown and records the award on it", async () => {
  const q = await sentRfpQuote();
  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));
  const [v1] = await versions(q.quoteId);
  assert.equal(v1.selected_lead_user_id, q.jane);
  assert.equal(v1.client_signature_typed, "Priya Shah");
  assert.ok(v1.documenso_id, "the signature document id is on the version");
  assert.deepEqual([...v1.snapshot.award.crewUserIds].sort(), [q.jane, q.marco, q.ayo].sort());
});

test("an awarded RFP takes no new bids", async () => {
  const q = await sentRfpQuote();
  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));
  const late = await user("Lou", "Late");
  currentUser = { id: late, isAdmin: false, membershipTier: "member", firstName: "Lou", lastName: "Late" };
  const res = await reviseBid(q.projectId, "4000");
  assert.equal(res.ok, false);
  assert.match(String(res.message), /no longer open/);
});

test("the signature completing marks the version signed", async () => {
  const q = await sentRfpQuote();
  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));
  const [v1] = await versions(q.quoteId);
  await POST(
    new Request("http://localhost/api/hooks/documenso", {
      method: "POST",
      headers: { "X-Documenso-Secret": "integration-test-secret" },
      body: JSON.stringify({
        event: "document.completed",
        payload: { id: Number(v1.documenso_id), externalId: `quote:${q.quoteId}:signature`, status: "COMPLETED" },
      }),
    }),
  );
  assert.equal((await versions(q.quoteId))[0].signature_status, "signed");
});

// ── undo reverses exactly the award ──────────────────────────────
test("reopening an unsigned approval reverses the award and nothing else", async () => {
  // Someone an admin had already put on the project stays on it, and a
  // bid an admin had already turned down stays turned down.
  const already = await user("Pat", "Prior");
  const q = await sentRfpQuote({ preassigned: [already] });
  const turnedDown = await bid(q.projectId, await user("Rae", "Rejected"), "Motion", 2000, "rejected");

  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));
  await quotes.undoCooperativeQuoteDecision(tokenForm(q.token));

  const p = await project(q.projectId);
  assert.equal(p.status, "open");
  assert.deepEqual(p.assigned_member_ids, [already]);
  for (const a of [q.apps.jane, q.apps.marco, q.apps.ayo, q.apps.sam]) {
    assert.equal((await app(a)).status, "pending");
  }
  assert.equal((await app(q.apps.sam)).admin_note, null);
  assert.equal((await app(turnedDown)).status, "rejected");

  const [v1] = await versions(q.quoteId);
  assert.equal(v1.snapshot.award, undefined);
  assert.ok(v1.snapshot.unwoundAward, "the reversed award is kept as history");
  assert.equal(v1.client_signature_typed, null);
  assert.match((await titlesFor(q.jane)).join("|"), /On hold/);
  assert.match((await titlesFor(q.sam)).join("|"), /Reopened/);
});

test("approve, reopen, approve again: one crew, no duplicates", async () => {
  const q = await sentRfpQuote();
  await quotes.approveCooperativeQuote(approveForm(q.token, q.jane));
  await quotes.undoCooperativeQuoteDecision(tokenForm(q.token));
  await quotes.approveCooperativeQuote(approveForm(q.token, q.marco));
  const p = await project(q.projectId);
  assert.equal(p.status, "awarded");
  assert.deepEqual([...p.assigned_member_ids].sort(), [q.jane, q.marco, q.ayo].sort());
  assert.equal((await versions(q.quoteId))[0].selected_lead_user_id, q.marco);
});

test("simultaneous approvals award once", async () => {
  const q = await sentRfpQuote();
  const locker = await pool.connect();
  await locker.query("BEGIN");
  await locker.query(`SELECT 1 FROM cooperative_quotes WHERE id = $1 FOR UPDATE`, [q.quoteId]);
  const pending = Promise.allSettled(
    [q.jane, q.marco, q.ayo].map((lead) => quotes.approveCooperativeQuote(approveForm(q.token, lead))),
  );
  await new Promise((r) => setTimeout(r, 500));
  await locker.query("COMMIT");
  locker.release();
  const results = await pending;
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const p = await project(q.projectId);
  assert.equal(p.assigned_member_ids.length, 3);
  assert.equal((await titlesFor(q.ayo)).filter((t) => t.startsWith("You're on the team")).length, 1);
});

// ── versions across a pull-back ──────────────────────────────────
test("pulling a quote back to draft supersedes its version; resending writes version 2", async () => {
  const q = await sentRfpQuote();
  const back = new FormData();
  back.set("id", q.quoteId);
  await quotes.returnQuoteToDraft(back);
  let vs = await versions(q.quoteId);
  assert.equal(vs.length, 1);
  assert.ok(vs[0].superseded_at, "version 1 was not superseded");

  // Back in draft, the same three bids can be sent again.
  await pool.query(
    `UPDATE project_applications SET client_presented_at = NULL WHERE project_id = $1`,
    [q.projectId],
  );
  const f = new FormData();
  f.set("intent", "send");
  f.set("rfpId", q.projectId);
  f.set("clientDisplayName", "Northwind Labs");
  f.set("scopeSummary", "Refresh the Northwind brand and ship a six page marketing site on it.");
  f.set("deliverables", "Brief\nLogo\nSite");
  for (const appId of [q.apps.jane, q.apps.marco, q.apps.ayo]) {
    f.append("applicationIds", appId);
    f.set(`deliverables_${appId}`, "The work, as bid");
    f.set(`strengths_${appId}`, "Ships on time.");
    f.set(`weaknesses_${appId}`, "Less enterprise depth.");
  }
  await compile.compileBidsIntoQuote(f);
  vs = await versions(q.quoteId);
  assert.deepEqual(vs.map((v) => v.version_number), [1, 2]);
  assert.equal(vs[1].superseded_at, null);
});
