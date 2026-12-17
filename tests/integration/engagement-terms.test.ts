/**
 * Direct engagements go through the same SOW step (contract flow PR 4),
 * end to end against a real Postgres.
 *
 * Runs the real engagement actions, the real SOW attach and the real
 * webhook against a migrated database. Only the edges are stubbed:
 * next/headers, next/cache, the session, email, HubSpot and Documenso.
 * HubSpot records every deal it is asked to open and every stage it is
 * asked to move to, so the tests can say where the deal stands.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
 * It refuses to run without one rather than skipping.
 *
 *   npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { withMigrationScopedTo } from "./migration-scope";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}
process.env.DATABASE_URL = url;
process.env.DOCUMENSO_WEBHOOK_SECRET = "integration-test-secret";
process.env.FM_COUNTERSIGNER_EMAIL = "owner@fm.test";

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;
let nextDoc = 100_000_000 + Math.floor(Math.random() * 800_000_000);
const docIds: string[] = [];

// ── stubs at the edges ───────────────────────────────────────────
/** Deals HubSpot was asked to open, and stage moves it was asked for. */
const dealsOpened: { dealId: string; stage: string | undefined }[] = [];
const stageMoves: { dealId: string; stage: string }[] = [];
/** How many of the next stage moves HubSpot refuses. */
let hubspotRefuses = 0;
const documenso = new Map<string, Record<string, unknown>>();
let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
let builder: Record<string, unknown>;

type EngagementActions = typeof import("@/lib/engagement-actions");
let eng: EngagementActions;
let sowActions: typeof import("@/lib/sow-actions");
let rates: typeof import("@/lib/invoice-contract-rates");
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
  mock.module("@/lib/crm-stub", {
    namedExports: {
      ...realCrm,
      createHubspotEngagementDeal: async (input: { stage?: string }) => {
        const dealId = `deal_${run}_${dealsOpened.length + 1}`;
        dealsOpened.push({ dealId, stage: input.stage });
        return { dealId };
      },
      updateHubspotDealStage: async (dealId: string, stage: string) => {
        stageMoves.push({ dealId, stage });
        if (hubspotRefuses > 0) {
          hubspotRefuses--;
          return false; // what the real helper returns on a failed request
        }
        return true;
      },
    },
  });
  const realDocumenso = await import("@/lib/documenso");
  mock.module("@/lib/documenso", {
    namedExports: {
      ...realDocumenso,
      getDocument: async (documentId: string | number) => {
        const doc = documenso.get(String(documentId));
        if (!doc) throw new realDocumenso.DocumensoError("Document not found", 404, null);
        return structuredClone(doc);
      },
      downloadSignedDocument: async () => ({
        downloadUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64")}`,
      }),
    },
  });

  eng = await import("@/lib/engagement-actions");
  sowActions = await import("@/lib/sow-actions");
  rates = await import("@/lib/invoice-contract-rates");
  ({ POST } = await import("@/app/api/hooks/documenso/route"));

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
  const projectIds = `%_${run}_%`;
  await pool.query(`DELETE FROM documenso_inbox WHERE documenso_id = ANY($1)`, [docIds]);
  // Executed SOWs are filed into agreements (PR 5), which holds them.
  await pool.query(
    `DELETE FROM agreements WHERE project_id IN (SELECT id FROM projects WHERE title LIKE $1)`,
    [`%[${run}]%`],
  );
  await pool.query(
    `DELETE FROM sows WHERE project_id IN (SELECT id FROM projects WHERE title LIKE $1)`,
    [`%[${run}]%`],
  ); // cascades to sow_versions
  await pool.query(
    `DELETE FROM engagement_terms WHERE project_id IN
       (SELECT id FROM projects WHERE title LIKE $1)`,
    [`%[${run}]%`],
  );
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [projectIds]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [`%[${run}]%`]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [`%[${run}]%`]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [projectIds]);
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as {
    pool?: { end: () => Promise<void> };
  };
  await appPool?.end?.();
});

beforeEach(() => {
  actor = admin;
  hubspotRefuses = 0;
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

/** Compose an engagement as the admin. Returns its project id. */
async function compose(opts: {
  basis?: "hourly" | "fixed";
  ask?: number;
  clientRate?: number;
  ceiling?: number;
} = {}) {
  actor = admin;
  const basis = opts.basis ?? "hourly";
  const res = await eng.composeEngagement(
    null,
    form({
      title: `Launch site [${run}]`,
      engagementScope: "Build and ship the launch site, four pages.",
      talentUserId: builder.id as string,
      industry: "creative-media",
      engagementBasis: basis,
      builderPayoutRate: opts.ask ?? (basis === "hourly" ? 50 : 800),
      engagementRate: opts.clientRate ?? (basis === "hourly" ? "" : 1000),
      engagementCeilingHours: opts.ceiling,
      clientDisplayName: `Northwind [${run}]`,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  return (res as { projectId: string }).projectId;
}

async function projectRow(projectId: string) {
  const { rows } = await pool.query(`SELECT * FROM projects WHERE id = $1`, [projectId]);
  return rows[0];
}
async function termsRows(projectId: string) {
  const { rows } = await pool.query(
    `SELECT * FROM engagement_terms WHERE project_id = $1 ORDER BY version`,
    [projectId],
  );
  return rows;
}

/** The Builder decides, posting the version they read. */
async function decide(
  projectId: string,
  decision: "accept" | "decline",
  termsVersion: number | undefined,
  reason?: string,
) {
  actor = builder;
  const res = await eng.decideEngagementTerms(
    null,
    form({ projectId, decision, termsVersion, declineReason: reason }),
  );
  actor = admin;
  return res;
}

/** The admin saves the edit form, starting from what the project holds. */
async function save(projectId: string, changes: Record<string, string | number | undefined> = {}) {
  actor = admin;
  const p = await projectRow(projectId);
  return eng.updateEngagement(
    null,
    form({
      projectId,
      title: p.title,
      engagementScope: p.engagement_scope,
      engagementBasis: p.engagement_basis,
      engagementRate: Number(p.engagement_rate),
      engagementCeilingHours: p.engagement_ceiling_hours ? Number(p.engagement_ceiling_hours) : "",
      builderPayout: Number(p.talent_base_amount) + Number(p.talent_bonus_amount ?? 0),
      ...changes,
    }),
  );
}

async function webhook(body: unknown) {
  const res = await POST(
    new Request("http://localhost/api/hooks/documenso", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-documenso-secret": "integration-test-secret",
      },
      body: JSON.stringify(body),
    }),
  );
  return res.json();
}

const signer = (email: string, signed: boolean) => ({
  email,
  name: email,
  role: "SIGNER",
  signingStatus: signed ? "SIGNED" : "NOT_SIGNED",
  signedAt: signed ? "2026-12-11T16:00:00.000Z" : null,
});

/** Wait until some backend is blocked on a row lock. */
async function waitForLockWait() {
  for (let i = 0; i < 200; i++) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`,
    );
    if (rows[0].n > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("nothing ever waited on the lock");
}

// ── acceptance ───────────────────────────────────────────────────
test("accepting the terms leaves the engagement awaiting the SOW, not running", async () => {
  const projectId = await compose();
  const res = await decide(projectId, "accept", 1);
  assert.deepEqual(res, { ok: true, state: "accepted" });

  const p = await projectRow(projectId);
  assert.equal(p.engagement_state, "accepted");
  assert.equal(p.status, "awarded", "work waits on the client's SOW");
  assert.notEqual(p.hubspot_stage, "closed_won", "not won before the SOW is executed");
  const opened = dealsOpened.find((d) => d.dealId === p.hubspot_deal_id);
  assert.ok(opened, "the deal is created on acceptance");
  assert.equal(opened.stage, "contractsent", "the deal opens at contractsent");

  // The acceptance is recorded on version 1 of the terms, as composed.
  const [accepted] = await termsRows(projectId);
  assert.equal(accepted.version, 1);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.decided_by_user_id, builder.id);
});

test("a decision on terms that changed while the page was open is refused", async () => {
  const projectId = await compose();
  // The admin raises the Builder's pay while the review page is open.
  const saved = await save(projectId, { builderPayout: 65 });
  assert.equal(saved.ok, true, JSON.stringify(saved));

  const stale = await decide(projectId, "accept", 1);
  assert.equal(stale.ok, false);
  assert.match((stale as { error: string }).error, /changed while you had this page open/);
  assert.equal((await projectRow(projectId)).engagement_state, "awaiting_talent");

  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["superseded", "pending"]);
  assert.equal(Number(rows[1].base_amount) + Number(rows[1].bonus_amount ?? 0), 65);

  // No version posted at all (an old page) is refused too.
  const missing = await decide(projectId, "accept", undefined);
  assert.equal(missing.ok, false);

  const fresh = await decide(projectId, "accept", 2);
  assert.deepEqual(fresh, { ok: true, state: "accepted" });
  assert.deepEqual((await termsRows(projectId)).map((r) => r.status), ["superseded", "accepted"]);
});

test("an admin's save landing while the Builder decides cannot be accepted unseen", async () => {
  const projectId = await compose();
  // An admin save is in flight: it holds the project row and has
  // replaced version 1 with version 2, not yet committed.
  const held = await pool.connect();
  try {
    await held.query("BEGIN");
    await held.query(`SELECT id FROM projects WHERE id = $1 FOR UPDATE`, [projectId]);
    await held.query(
      `UPDATE engagement_terms SET status = 'superseded' WHERE project_id = $1 AND version = 1`,
      [projectId],
    );
    await held.query(
      `INSERT INTO engagement_terms (id, project_id, version, title, scope, basis, base_amount, status, proposed_at)
       SELECT 'et_' || $1 || '_2', $1, 2, title, scope, basis, base_amount + 25, 'pending', now()
       FROM engagement_terms WHERE project_id = $1 AND version = 1`,
      [projectId],
    );
    const click = decide(projectId, "accept", 1);
    await waitForLockWait();
    await held.query("COMMIT");
    const res = await click;
    assert.equal(res.ok, false, "the click on version 1 must not land");
  } finally {
    held.release();
  }
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["superseded", "pending"]);
  assert.equal((await projectRow(projectId)).engagement_state, "awaiting_talent");
});

// ── editing ──────────────────────────────────────────────────────
test("saving an edit keeps the payout agreed at compose", async () => {
  // Fixed price: the client pays $1,000 and the Builder was set at $800,
  // not the 85% ($850) the edit used to recompute on every save.
  const projectId = await compose({ basis: "fixed", ask: 800, clientRate: 1000 });
  assert.equal(Number((await projectRow(projectId)).talent_base_amount), 800);

  // An edit that touches only the scope, posted without a pay field,
  // the way the form posted it before this change.
  actor = admin;
  const res = await eng.updateEngagement(
    null,
    form({
      projectId,
      title: `Launch site [${run}]`,
      engagementScope: "Build and ship the launch site, five pages.",
      engagementBasis: "fixed",
      engagementRate: 1000,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  const p = await projectRow(projectId);
  assert.equal(Number(p.talent_base_amount) + Number(p.talent_bonus_amount ?? 0), 800);
});

test("a change to the Builder's pay on a running engagement is an amendment they accept", async () => {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const before = await projectRow(projectId);
  const pay = Number(before.talent_base_amount) + Number(before.talent_bonus_amount ?? 0);

  // Only the pay moves. It used to be left out of what counted as a
  // change, so the Builder was never asked.
  const res = await save(projectId, { builderPayout: pay + 5 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal((res as { reAccepted: boolean }).reAccepted, true);

  // Still running on the agreed terms while the Builder considers it.
  const during = await projectRow(projectId);
  assert.equal(during.engagement_state, "accepted");
  assert.equal(during.status, "awarded");
  assert.equal(Number(during.talent_base_amount) + Number(during.talent_bonus_amount ?? 0), pay);
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "pending"]);

  const { rows: notes } = await pool.query(
    `SELECT title FROM notifications WHERE user_id = $1 AND title LIKE 'Amended terms:%'`,
    [builder.id],
  );
  assert.ok(notes.length > 0, "the Builder is asked");

  // Accepting puts it in force and supersedes the old terms.
  const ok = await decide(projectId, "accept", 2);
  assert.deepEqual(ok, { ok: true, state: "accepted" });
  const afterAccept = await projectRow(projectId);
  assert.equal(
    Number(afterAccept.talent_base_amount) + Number(afterAccept.talent_bonus_amount ?? 0),
    pay + 5,
  );
  assert.deepEqual((await termsRows(projectId)).map((r) => r.status), ["superseded", "accepted"]);
});

test("declining an amendment keeps the engagement running on the agreed terms", async () => {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const agreed = await projectRow(projectId);

  const res = await save(projectId, { engagementCeilingHours: 20 });
  assert.equal(res.ok, true, JSON.stringify(res));
  const declined = await decide(projectId, "decline", 2, "Twenty hours is not enough for five pages.");
  assert.deepEqual(declined, { ok: true, state: "declined" });

  const p = await projectRow(projectId);
  assert.equal(p.engagement_state, "accepted", "the engagement is not cancelled");
  assert.equal(p.status, "awarded");
  assert.equal(Number(p.engagement_ceiling_hours), Number(agreed.engagement_ceiling_hours));
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "declined"]);
  assert.match(rows[1].decline_reason, /Twenty hours/);
});

test("putting the terms back to what was agreed withdraws the amendment", async () => {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  await save(projectId, { engagementCeilingHours: 30 });
  const res = await save(projectId, { engagementCeilingHours: 40 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.match((res as { message: string }).message, /withdrawn/);
  assert.deepEqual((await termsRows(projectId)).map((r) => r.status), ["accepted", "superseded"]);
  const nothing = await decide(projectId, "accept", 2);
  assert.equal(nothing.ok, false);
});

test("an hourly client rate under the standard needs the override and a reason", async () => {
  const projectId = await compose({ ask: 50 });
  const p = await projectRow(projectId);
  // Under the standard, still above what the Builder is paid.
  const low = Number(p.engagement_rate) - 3;

  const refused = await save(projectId, { engagementRate: low });
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /under the \$\d+ standard/);

  const noReason = await save(projectId, { engagementRate: low, rateOverride: "on" });
  assert.equal(noReason.ok, false);
  assert.match((noReason as { error: string }).error, /Say why/);

  const allowed = await save(projectId, {
    engagementRate: low,
    rateOverride: "on",
    rateExceptionReason: "Grandfathered rate from the 2025 agreement",
  });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.equal(Number((await projectRow(projectId)).engagement_rate), low);
  const { rows } = await pool.query(
    `SELECT after FROM audit_log_entries WHERE resource_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [projectId],
  );
  assert.match(String(rows[0].after.rateException), /Grandfathered/);

  // The Builder's pay can never exceed what the client pays.
  const over = await save(projectId, { builderPayout: low + 1 });
  assert.equal(over.ok, false);
});

// ── the client rate is a term (docs/handoff-engagement-transparency.md) ──
test("changing only the client rate on running terms, even raising it, is an amendment the Builder accepts", async () => {
  // An increase on purpose: it only helps the margin, and it still
  // waits on the Builder. No fast path (builderTermChanges, PR 370 review).
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const p = await projectRow(projectId);
  const was = Number(p.engagement_rate);
  const res = await save(projectId, { engagementRate: was + 10 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal((res as { reAccepted: boolean }).reAccepted, true, "it goes to the Builder");
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "pending"]);
  assert.equal(Number(rows[1].client_rate), was + 10);
  // A signed rate is fixed until the Builder accepts the change.
  assert.equal(Number((await projectRow(projectId)).engagement_rate), was, "the agreed rate stands meanwhile");
  const { rows: notes } = await pool.query(
    `SELECT body FROM notifications WHERE user_id = $1 AND href = $2 AND title LIKE 'Amended terms:%'`,
    [builder.id, `/projects/${projectId}/review`],
  );
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /what the client pays/);

  assert.deepEqual(await decide(projectId, "accept", 2), { ok: true, state: "accepted" });
  assert.equal(Number((await projectRow(projectId)).engagement_rate), was + 10, "in force once accepted");
});

test("a rate change to an offer waiting on the Builder is a new version, never a number changed under them", async () => {
  // repriceWaiting used to write the new rate into the waiting row in
  // place, so the figure could change between reading and accepting.
  const projectId = await compose({ ceiling: 40 });
  const was = Number((await projectRow(projectId)).engagement_rate);
  const res = await save(projectId, { engagementRate: was + 10 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.match((res as { message: string }).message, /sent the new terms/);
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["superseded", "pending"]);
  assert.equal(Number(rows[0].client_rate), was, "the version they may be reading is not rewritten");
  assert.equal(Number(rows[1].client_rate), was + 10);

  // Accepting the version they read, which has since changed, is refused.
  const stale = await decide(projectId, "accept", 1);
  assert.equal(stale.ok, false);
  assert.match((stale as { error: string }).error, /changed while you had this page open/);
  assert.deepEqual(await decide(projectId, "accept", 2), { ok: true, state: "accepted" });
});

test("a rate change to a pending amendment supersedes it rather than rewriting it", async () => {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const was = Number((await projectRow(projectId)).engagement_rate);
  assert.equal((await save(projectId, { engagementCeilingHours: 60 })).ok, true);
  const res = await save(projectId, { engagementCeilingHours: 60, engagementRate: was + 10 });
  assert.equal(res.ok, true, JSON.stringify(res));
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "superseded", "pending"]);
  assert.equal(Number(rows[1].client_rate), was, "version 2 keeps the rate it was sent with");
  assert.equal(Number(rows[2].client_rate), was + 10);
  assert.equal(Number(rows[2].ceiling_hours), 60);
});

test("saving without a change to any term, the client rate included, writes no version", async () => {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const res = await save(projectId, { title: `Launch site renamed [${run}]` });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal((res as { reAccepted: boolean }).reAccepted, false);
  assert.deepEqual((await termsRows(projectId)).map((r) => r.status), ["accepted"]);

  // A row from the 0063 backfill carries no client_rate. Its rate is
  // the project's, so a rename of an offer still waiting on the Builder
  // is not a change to what the client pays, and sends nothing.
  const waiting = await compose({ ceiling: 40 });
  await pool.query(`UPDATE engagement_terms SET client_rate = NULL WHERE project_id = $1`, [waiting]);
  const again = await save(waiting, { title: `Launch site renamed again [${run}]` });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal((again as { message: string }).message, "Saved.");
  assert.deepEqual((await termsRows(waiting)).map((r) => r.status), ["pending"]);
});

// ── the SOW closes the deal ──────────────────────────────────────
test("the deal is won when the client's SOW is executed, once", async () => {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const dealId = (await projectRow(projectId)).hubspot_deal_id;
  assert.ok(dealId);

  const doc = String(nextDoc++);
  docIds.push(doc);
  documenso.set(doc, {
    id: Number(doc),
    title: "Northwind SOW",
    status: "PENDING",
    recipients: [signer("priya@northwind.example", false), signer("owner@fm.test", false)],
    createdAt: "2026-12-11T12:00:00.000Z",
  });
  const attached = await sowActions.attachSowDocument(form({ projectId, documensoRef: doc }));
  assert.equal(attached.ok, true, JSON.stringify(attached));
  assert.equal(stageMoves.filter((m) => m.dealId === dealId).length, 0, "not won while out for signature");

  const completed = {
    id: Number(doc),
    title: "Northwind SOW",
    status: "COMPLETED",
    completedAt: "2026-12-11T16:00:00.000Z",
    recipients: [signer("priya@northwind.example", true), signer("owner@fm.test", true)],
  };
  documenso.set(doc, completed);
  const event = { event: "DOCUMENT_COMPLETED", payload: { ...completed, externalId: null }, createdAt: "2026-12-11T16:00:01.000Z" };
  const first = await webhook(event);
  assert.equal(first.dealClosed, true, JSON.stringify(first));
  const replay = await webhook(event);
  assert.equal(replay.dealClosed, false, "a redelivery does not move it again");

  assert.deepEqual(
    stageMoves.filter((m) => m.dealId === dealId).map((m) => m.stage),
    ["closedwon"],
  );
  assert.equal((await projectRow(projectId)).hubspot_stage, "closed_won");
});

/** An accepted engagement whose SOW is attached and out for signature. */
async function executedSowSetup() {
  const projectId = await compose({ ceiling: 40 });
  await decide(projectId, "accept", 1);
  const dealId = (await projectRow(projectId)).hubspot_deal_id as string;
  const doc = String(nextDoc++);
  docIds.push(doc);
  documenso.set(doc, {
    id: Number(doc),
    title: "Northwind SOW",
    status: "PENDING",
    recipients: [signer("priya@northwind.example", false), signer("owner@fm.test", false)],
    createdAt: "2026-12-11T12:00:00.000Z",
  });
  const attached = await sowActions.attachSowDocument(form({ projectId, documensoRef: doc }));
  assert.equal(attached.ok, true, JSON.stringify(attached));
  const completed = {
    id: Number(doc),
    title: "Northwind SOW",
    status: "COMPLETED",
    completedAt: "2026-12-11T16:00:00.000Z",
    recipients: [signer("priya@northwind.example", true), signer("owner@fm.test", true)],
  };
  documenso.set(doc, completed);
  const event = {
    event: "DOCUMENT_COMPLETED",
    payload: { ...completed, externalId: null },
    createdAt: "2026-12-11T16:00:01.000Z",
  };
  return { projectId, dealId, event };
}

// PR 354 review: the win was recorded locally before HubSpot answered,
// and a failed push was never tried again.
test("#354 review: a HubSpot failure when the SOW executes is retried by a replay", async () => {
  const { projectId, dealId, event } = await executedSowSetup();
  hubspotRefuses = 1;
  await webhook(event);
  const moves = () => stageMoves.filter((m) => m.dealId === dealId).map((m) => m.stage);
  assert.deepEqual(moves(), ["closedwon"], "the first push is attempted and refused");

  // Documenso redelivers the completion. The push must be tried again.
  await webhook(event);
  assert.deepEqual(moves(), ["closedwon", "closedwon"], "a replay retries the push");

  // Once HubSpot has it, further replays leave it alone.
  await webhook(event);
  assert.deepEqual(moves(), ["closedwon", "closedwon"]);
  const p = await projectRow(projectId);
  assert.equal(p.hubspot_stage, "closed_won");
  assert.ok(p.hubspot_won_synced_at, "HubSpot's acceptance is recorded");
  assert.equal(p.hubspot_sync_error, null);
});

test("#354 review: an admin can push a refused win to HubSpot again", async () => {
  const { projectId, dealId, event } = await executedSowSetup();
  hubspotRefuses = 1;
  await webhook(event);
  const failed = await projectRow(projectId);
  assert.equal(failed.hubspot_won_synced_at, null);
  assert.match(String(failed.hubspot_sync_error), /HubSpot/);

  const res = await sowActions.retryHubspotDealWon(form({ projectId }));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(
    stageMoves.filter((m) => m.dealId === dealId).map((m) => m.stage),
    ["closedwon", "closedwon"],
  );
  assert.ok((await projectRow(projectId)).hubspot_won_synced_at);
});

// PR 354 review: the client rate was applied at once while the basis
// waited in the amendment, and invoices read the two together.
test("#354 review: a pending hourly-to-fixed amendment never bills its price per hour", async () => {
  const billed = async (projectId: string) => {
    const [r] = await rates.contractRatesForProject(projectId);
    return `${r.rate} ${r.basis}`;
  };
  const amendToFixed = async (projectId: string) => {
    const res = await save(projectId, {
      engagementBasis: "fixed",
      engagementRate: 5000,
      builderPayout: 4250,
      engagementCeilingHours: "",
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal((res as { reAccepted: boolean }).reAccepted, true);
  };

  // Declined: the agreed hourly rate and basis stay together.
  const declinedId = await compose({ ceiling: 40 });
  await decide(declinedId, "accept", 1);
  const hourly = await billed(declinedId);
  assert.match(hourly, / hourly$/);
  await amendToFixed(declinedId);
  assert.equal(await billed(declinedId), hourly, "while pending, invoices bill the agreed terms");
  await decide(declinedId, "decline", 2, "I would rather stay hourly.");
  assert.equal(await billed(declinedId), hourly, "a declined amendment leaves no trace on billing");

  // Accepted: the fixed price and basis arrive together.
  const acceptedId = await compose({ ceiling: 40 });
  await decide(acceptedId, "accept", 1);
  await amendToFixed(acceptedId);
  assert.match(await billed(acceptedId), / hourly$/);
  await decide(acceptedId, "accept", 2);
  assert.equal(await billed(acceptedId), "5000.00 fixed");
});

// ── the backfill ─────────────────────────────────────────────────
test("the migration gives an existing engagement version 1 of its terms, once", async () => {
  const projectId = id("p");
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           is_rfp, engagement_state, engagement_basis, engagement_rate,
                           engagement_ceiling_hours, engagement_scope, talent_base_amount,
                           talent_bonus_amount, engagement_sent_at, engagement_decided_at,
                           created_at, updated_at)
     VALUES ($1, $2, 'legacy', 'creative-media', 0, 'in_progress', 'Northwind', 'contract',
             false, 'accepted', 'hourly', 70, 30, 'Legacy scope from before PR 4.', 50, 9,
             now() - interval '30 days', now() - interval '29 days', now(), now())`,
    [projectId, `Legacy [${run}]`],
  );
  const sql = readFileSync("drizzle/0063_engagement_terms.sql", "utf8");
  const insert = sql.slice(sql.indexOf("INSERT INTO"));
  // Over this project only: other files run at the same time, and a
  // backfill over the whole database raced their cleanup (migration-scope.ts).
  await withMigrationScopedTo(pool, { projects: [projectId] }, async (client) => {
    await client.query(insert);
    await client.query(insert); // idempotent
  });

  const rows = await termsRows(projectId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "accepted");
  assert.equal(Number(rows[0].base_amount), 50);
  assert.equal(Number(rows[0].bonus_amount), 9);
  assert.equal(Number(rows[0].ceiling_hours), 30);

  // 0064 gives the row the client rate that prices it.
  const sql64 = readFileSync("drizzle/0064_engagement_rate_and_deal_sync.sql", "utf8");
  const update = sql64.slice(sql64.indexOf("UPDATE"), sql64.indexOf(";", sql64.indexOf("UPDATE")) + 1);
  await withMigrationScopedTo(pool, { projects: [projectId] }, async (client) => {
    await client.query(update);
    await client.query(update); // idempotent
  });
  assert.equal(Number((await termsRows(projectId))[0].client_rate), 70);
});
