/**
 * No work on a contract before its paperwork, and the executed SOW is
 * filed (contract flow PR 5), end to end against a real Postgres.
 *
 * Runs the real actions, the real SOW attach and the real webhook
 * against a migrated database. Only the edges are stubbed: next/headers,
 * next/cache, the session, email, HubSpot and Documenso.
 *
 * Every gated writer is tried on an awarded contract whose SOW is not
 * executed, then again once it is executed, and again on a contract
 * with a returning-client exception, so a test fails if a writer lets
 * work through early and also if the gate stops work it should allow.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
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
const clientSigner = `priya.${run}@northwind.example`;
const counsel = `counsel.${run}@northwind.example`;

// ── stubs at the edges ───────────────────────────────────────────
const documenso = new Map<string, Record<string, unknown>>();
let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
let builder: Record<string, unknown>;

let eng: typeof import("@/lib/engagement-actions");
let sowActions: typeof import("@/lib/sow-actions");
let timesheets: typeof import("@/lib/timesheet-actions");
let milestones: typeof import("@/lib/milestone-actions");
let invoices: typeof import("@/lib/invoice-actions");
let edits: typeof import("@/lib/project-edit-actions");
let agreementActions: typeof import("@/lib/agreement-actions");
let gate: typeof import("@/lib/sow-gate");
let statusRules: typeof import("@/lib/project-status-rules");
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
  timesheets = await import("@/lib/timesheet-actions");
  milestones = await import("@/lib/milestone-actions");
  invoices = await import("@/lib/invoice-actions");
  edits = await import("@/lib/project-edit-actions");
  agreementActions = await import("@/lib/agreement-actions");
  gate = await import("@/lib/sow-gate");
  statusRules = await import("@/lib/project-status-rules");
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
  const mine = `%[${run}]%`;
  const inMine = `(SELECT id FROM projects WHERE title LIKE $1)`;
  await pool.query(`DELETE FROM agreements WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM counterparties WHERE email = ANY($1)`, [[clientSigner, counsel]]);
  await pool.query(`DELETE FROM documenso_inbox WHERE documenso_id = ANY($1)`, [docIds]);
  await pool.query(`DELETE FROM sows WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_terms WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM time_entries WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM project_milestones WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM invoices WHERE contract_id IN ${inMine}`, [mine]);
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

beforeEach(() => {
  actor = admin;
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

const BLOCKED = /waits on its statement of work/;

/** A direct engagement the Builder has accepted: awarded, no SOW. */
async function awardedContract(label = "Launch site") {
  actor = admin;
  const res = await eng.composeEngagement(
    null,
    form({
      title: `${label} [${run}]`,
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
  const projectId = (res as { projectId: string }).projectId;
  actor = builder;
  const decided = await eng.decideEngagementTerms(
    null,
    form({ projectId, decision: "accept", termsVersion: 1 }),
  );
  assert.equal(decided.ok, true, JSON.stringify(decided));
  actor = admin;
  assert.equal((await projectRow(projectId)).status, "awarded");
  return projectId;
}

async function projectRow(projectId: string) {
  const { rows } = await pool.query(`SELECT * FROM projects WHERE id = $1`, [projectId]);
  return rows[0];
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
  name: email === clientSigner ? "Priya Shah" : email,
  role: "SIGNER",
  signingStatus: signed ? "SIGNED" : "NOT_SIGNED",
  signedAt: signed ? "2026-12-11T16:00:00.000Z" : null,
});

/** Attach a SOW, out for signature. Returns the completion event. By
 *  default a crew lead signs as well as the client and the owner. */
async function attachSow(projectId: string, signers?: string[]) {
  const who = signers ?? [`${builder.id}@test.example`, clientSigner, "owner@fm.test"];
  const doc = String(nextDoc++);
  docIds.push(doc);
  documenso.set(doc, {
    id: Number(doc),
    title: "Northwind SOW",
    status: "PENDING",
    recipients: who.map((e) => signer(e, false)),
    createdAt: "2026-12-11T12:00:00.000Z",
  });
  actor = admin;
  const attached = await sowActions.attachSowDocument(form({ projectId, documensoRef: doc }));
  assert.equal(attached.ok, true, JSON.stringify(attached));
  const completed = {
    id: Number(doc),
    title: "Northwind SOW",
    status: "COMPLETED",
    completedAt: "2026-12-11T16:00:00.000Z",
    // A crew lead signing as well is on our side, not the client.
    recipients: who.map((e) => signer(e, true)),
  };
  return {
    doc,
    execute: async () => {
      documenso.set(doc, completed);
      return webhook({
        event: "DOCUMENT_COMPLETED",
        payload: { ...completed, externalId: null },
        createdAt: "2026-12-11T16:00:01.000Z",
      });
    },
  };
}

async function logTime(projectId: string) {
  actor = builder;
  const res = await timesheets.logTimeEntry(
    form({
      projectId,
      workDate: "2026-12-10",
      description: "Wireframes for the four pages.",
      hours: "2",
      precision: "exact",
      billable: "on",
    }),
  );
  actor = admin;
  return res;
}

async function addMilestone(projectId: string) {
  actor = admin;
  return milestones.createMilestone(
    form({ projectId, title: "Wireframes", ownerUserId: builder.id as string, dueAt: "2027-01-15" }),
  );
}

async function insertMilestone(projectId: string, status: string) {
  const mid = id("ms");
  const now = new Date().toISOString();
  await pool.query(
    `INSERT INTO project_milestones (id, project_id, sequence, title, owner_user_id, due_at, status, created_at, updated_at)
     VALUES ($1, $2, 1, 'Wireframes', $3, '2027-01-15T00:00:00Z', $4, $5, $5)`,
    [mid, projectId, builder.id, status, now],
  );
  return mid;
}

async function moveMilestone(milestoneId: string, status: string) {
  actor = builder;
  try {
    await milestones.updateMilestoneStatus(form({ id: milestoneId, status }));
  } finally {
    actor = admin;
  }
}

async function startWork(projectId: string) {
  actor = admin;
  const p = await projectRow(projectId);
  // A successful save redirects to the contract, which the stub throws.
  const saved = edits.editProject(
    form({
      id: projectId,
      title: p.title,
      description: "Design and build the four-page launch site, with the CMS set up.",
      industry: p.industry,
      status: "in_progress",
      statusWas: p.status,
      skillsRequired: "",
    }),
  );
  await saved.catch((e: Error) => {
    if (!String(e.message).startsWith("redirect ")) throw e;
  });
}

// ── the gate ─────────────────────────────────────────────────────

test("an awarded contract without an executed SOW refuses every kind of work", async () => {
  const projectId = await awardedContract();

  const time = await logTime(projectId);
  assert.equal(time.ok, false);
  assert.match(time.message, BLOCKED);
  assert.match(time.message, /No statement of work is attached yet/);

  actor = admin;
  const sheet = await timesheets.issueTimesheet(form({ projectId }));
  assert.equal(sheet.ok, false);
  assert.match(sheet.message, BLOCKED);

  await assert.rejects(addMilestone(projectId), BLOCKED);
  await assert.rejects(milestones.seedProjectWithTemplate(form({ projectId })), BLOCKED);

  const ms = await insertMilestone(projectId, "not_started");
  await assert.rejects(moveMilestone(ms, "in_progress"), BLOCKED);
  await assert.rejects(moveMilestone(ms, "completed"), BLOCKED);
  // Moving one to blocked is not work, and stays open.
  await moveMilestone(ms, "blocked");
  // Clearing the blocker puts it back in progress, so it is work.
  actor = admin;
  await assert.rejects(milestones.resolveBlocker(form({ id: ms })), BLOCKED);

  actor = builder;
  await assert.rejects(
    invoices.createInternalInvoice(form({ projectId, notes: "Week one" })),
    BLOCKED,
  );
  actor = admin;
  await assert.rejects(
    invoices.generateExternalInvoice(form({ projectId, clientRecipientId: "client_x" })),
    BLOCKED,
  );

  await assert.rejects(startWork(projectId), BLOCKED);

  const p = await projectRow(projectId);
  assert.equal(p.status, "awarded", "nothing moved it");
  const { rows: entries } = await pool.query(
    `SELECT count(*)::int AS n FROM time_entries WHERE project_id = $1`,
    [projectId],
  );
  assert.equal(entries[0].n, 0, "no hours were recorded");
});

test("a SOW out for signature still refuses work, and says it is out for signature", async () => {
  const projectId = await awardedContract();
  await attachSow(projectId);
  const time = await logTime(projectId);
  assert.equal(time.ok, false);
  assert.match(time.message, /out for signature/);
  const state = await gate.paperworkFor(projectId);
  assert.equal(state?.kind, "awaiting_signature");
});

test("once the SOW is executed, the same work goes through and the SOW is filed", async () => {
  const projectId = await awardedContract();
  const sow = await attachSow(projectId);
  const executed = await sow.execute();
  assert.equal(executed.sowFiled, true, JSON.stringify(executed));

  const time = await logTime(projectId);
  assert.equal(time.ok, true, JSON.stringify(time));
  await addMilestone(projectId);
  await startWork(projectId);
  assert.equal((await projectRow(projectId)).status, "in_progress");

  // Filed in the agreements registry, against the client's signer.
  const { rows: filed } = await pool.query(
    `SELECT a.*, c.email AS party_email, c.company AS party_company
       FROM agreements a JOIN counterparties c ON c.id = a.counterparty_id
      WHERE a.project_id = $1`,
    [projectId],
  );
  assert.equal(filed.length, 1);
  assert.equal(filed[0].agreement_type, "sow");
  assert.equal(filed[0].party_email, clientSigner);
  assert.equal(filed[0].party_company, `Northwind [${run}]`);
  assert.equal(filed[0].version, "1");
  assert.equal(filed[0].provider, "documenso");
  assert.equal(filed[0].external_ref, sow.doc);
  assert.match(String(filed[0].storage_url), /\/api\/admin\/sow-versions\/.+\/signed-copy$/);
  assert.ok(filed[0].signed_at);
  assert.equal(filed[0].documenso_envelope_id, null);

  // A redelivered completion files nothing twice.
  const replay = await sow.execute();
  assert.equal(replay.sowFiled, true);
  const { rows: again } = await pool.query(
    `SELECT count(*)::int AS n FROM agreements WHERE project_id = $1`,
    [projectId],
  );
  assert.equal(again[0].n, 1);

  // It is the record of what was signed, so it cannot be removed.
  await assert.rejects(
    agreementActions.removeAgreement(form({ id: filed[0].id })),
    /cannot be removed/,
  );
});

// ── the returning-client exception ───────────────────────────────

test("a returning-client exception lets work start, with who, when and why on record", async () => {
  const earlier = await awardedContract("Brand refresh");
  const projectId = await awardedContract();
  // Same client, and the earlier contract is delivered.
  const { client_ref_id: clientRef } = await projectRow(projectId);
  await pool.query(
    `UPDATE projects SET client_ref_id = $1, status = 'completed' WHERE id = $2`,
    [clientRef, earlier],
  );
  const evidence = await gate.completedContractsForSameClient(projectId);
  assert.deepEqual(evidence.map((c) => c.id), [earlier], "the page can suggest it");

  actor = builder;
  const notAdmin = await sowActions.grantSowWaiver(form({ projectId, reason: "Returning client, trust them." }));
  assert.equal(notAdmin.ok, false);

  actor = admin;
  const noReason = await sowActions.grantSowWaiver(form({ projectId, reason: "ok" }));
  assert.equal(noReason.ok, false);
  assert.equal((await projectRow(projectId)).sow_waived_at, null);

  const granted = await sowActions.grantSowWaiver(
    form({ projectId, reason: "Returning client: completed the brand refresh in 2026." }),
  );
  assert.equal(granted.ok, true, JSON.stringify(granted));
  const p = await projectRow(projectId);
  assert.ok(p.sow_waived_at);
  assert.equal(p.sow_waived_by_user_id, admin.id);
  assert.equal(p.sow_waiver_reason, "Returning client: completed the brand refresh in 2026.");
  const { rows: audit } = await pool.query(
    `SELECT reason FROM audit_log_entries WHERE action = 'contract.sow_waived' AND resource_id = $1`,
    [projectId],
  );
  assert.equal(audit.length, 1);
  assert.match(audit[0].reason, /brand refresh/);

  const time = await logTime(projectId);
  assert.equal(time.ok, true, JSON.stringify(time));
  await addMilestone(projectId);
  await startWork(projectId);
  assert.equal((await projectRow(projectId)).status, "in_progress");

  const twice = await sowActions.grantSowWaiver(
    form({ projectId, reason: "Second grant for the same contract." }),
  );
  assert.equal(twice.ok, false, "one exception per contract");
});

test("an internal project is not a contract and is never gated", async () => {
  const projectId = id("prj");
  const now = new Date().toISOString();
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind, is_rfp,
       assigned_member_ids, admin_user_ids, engagement_basis, created_at, updated_at)
     VALUES ($1, $2, 'Internal tooling for the cooperative, no client involved.', 'stem', 0,
       'open', 'Future Modern', 'internal', false, $3, $4, 'hourly', $5, $5)`,
    [projectId, `Internal tools [${run}]`, JSON.stringify([builder.id]), JSON.stringify([admin.id]), now],
  );
  assert.equal((await gate.paperworkFor(projectId))?.kind, "not_required");
  const time = await logTime(projectId);
  assert.equal(time.ok, true, JSON.stringify(time));
  await addMilestone(projectId);
});

// ── the status rules, shared by both admin status controls ───────

test("hand status moves follow one set of rules, wherever they are made", async () => {
  const projectId = await awardedContract();
  // The /admin/projects picker had none of these: it reopened awarded
  // contracts and could start them before the paperwork.
  assert.match(
    String(await statusRules.statusChangeProblem(projectId, "awarded", "open")),
    /cannot be reopened/,
  );
  assert.match(
    String(await statusRules.statusChangeProblem(projectId, "open", "awarded")),
    /awarded when the client approves/,
  );
  assert.equal(await statusRules.statusChangeProblem(projectId, "awarded", "bogus"), "Unknown status.");
  assert.match(
    String(await statusRules.statusChangeProblem(projectId, "awarded", "in_progress")),
    BLOCKED,
  );
  assert.match(
    String(await statusRules.statusChangeProblem(projectId, "awarded", "completed")),
    BLOCKED,
    "nor can it be marked delivered without the paperwork",
  );
  assert.equal(await statusRules.statusChangeProblem(projectId, "awarded", "cancelled"), null);
});

// ── the links ────────────────────────────────────────────────────

test("a completed agreement notifies people with links to pages that exist", async () => {
  const doc = String(nextDoc++);
  docIds.push(doc);
  const completed = {
    id: Number(doc),
    title: "Talent Partner LOI",
    status: "COMPLETED",
    completedAt: "2026-12-11T16:00:00.000Z",
    externalId: `agreement:loi:${builder.id}`,
    recipients: [signer(`${builder.id}@test.example`, true), signer("owner@fm.test", true)],
  };
  documenso.set(doc, completed);
  await webhook({
    event: "DOCUMENT_COMPLETED",
    payload: completed,
    createdAt: "2026-12-11T16:00:01.000Z",
  });
  // notify() is fire-and-continue by design (a failed ping must not
  // make Documenso retry a filed signature), so wait for both rows.
  let rows: Array<{ user_id: string; href: string }> = [];
  for (let i = 0; i < 50 && rows.length < 2; i++) {
    ({ rows } = await pool.query(
      // Every admin in the database is notified of every completion,
      // so the admin's row is picked out by this envelope.
      `SELECT user_id, href FROM notifications
        WHERE kind = 'agreement_signature_completed'
          AND (user_id = $1 OR (user_id = $2 AND body LIKE '%' || $3 || '%'))`,
      [builder.id, admin.id, doc],
    ));
    if (rows.length < 2) await new Promise((r) => setTimeout(r, 40));
  }
  const hrefFor = (uid: unknown) => rows.find((r) => r.user_id === uid)?.href;
  assert.equal(hrefFor(builder.id), "/profile/edit/paperwork");
  assert.equal(hrefFor(admin.id), "/admin/agreements");
  for (const r of rows) assert.notEqual(r.href, "/agreements");
  await pool.query(`DELETE FROM agreements WHERE user_id = $1`, [builder.id]);
});

test("an amended SOW out for signature does not stop work the executed one allowed", async () => {
  const projectId = await awardedContract();
  await (await attachSow(projectId)).execute();
  assert.equal((await logTime(projectId)).ok, true);

  // v2 goes out. Attaching it supersedes v1 at once, but v1 governs
  // until v2 is signed.
  const v2 = await attachSow(projectId);
  const state = await gate.paperworkFor(projectId);
  assert.equal(state?.kind, "amending");
  const time = await logTime(projectId);
  assert.equal(time.ok, true, JSON.stringify(time));
  await addMilestone(projectId);

  // Once v2 is executed it is filed as well, beside v1.
  await v2.execute();
  assert.equal((await gate.paperworkFor(projectId))?.kind, "executed");
  const { rows } = await pool.query(
    `SELECT version FROM agreements WHERE project_id = $1 ORDER BY version`,
    [projectId],
  );
  assert.deepEqual(rows.map((r) => r.version), ["1", "2"]);
});

async function filedUnder(projectId: string) {
  const { rows } = await pool.query(
    `SELECT c.email FROM agreements a JOIN counterparties c ON c.id = a.counterparty_id
      WHERE a.project_id = $1 AND a.agreement_type = 'sow'`,
    [projectId],
  );
  return rows.map((r) => r.email);
}

async function currentVersion(projectId: string) {
  const { rows } = await pool.query(
    `SELECT v.id FROM sow_versions v JOIN sows s ON s.id = v.sow_id
      WHERE s.project_id = $1 AND v.superseded_at IS NULL`,
    [projectId],
  );
  return rows[0].id as string;
}

test("the client is filed as the client, even with an account here, and is never guessed", async () => {
  const docs = await import("@/lib/sow-documents");
  // Clients can sign up as viewers. Having an account does not make
  // someone our side (PR 360 review).
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin, membership_tier)
     VALUES ($1, $2, $1, 'Priya', 'Shah', false, 'viewer')`,
    [id("u"), clientSigner],
  );
  const withAccount = await awardedContract("Client with an account");
  const res = await (await attachSow(withAccount)).execute();
  assert.equal(res.sowFiled, true, JSON.stringify(res));
  assert.deepEqual(await filedUnder(withAccount), [clientSigner]);

  // Two people outside the cooperative signed and the client record
  // names neither: not guessed, not filed, and the page says so.
  const twoOutside = await awardedContract("Two outside signers");
  const two = await (
    await attachSow(twoOutside, [`${builder.id}@test.example`, counsel, clientSigner, "owner@fm.test"])
  ).execute();
  assert.equal(two.sowFiled, false);
  assert.deepEqual(await filedUnder(twoOutside), []);
  const v = await currentVersion(twoOutside);
  const status = await docs.sowFilingStatus(v);
  assert.equal(status.kind, "unfiled");
  assert.equal(status.kind === "unfiled" && status.choice.kind, "ambiguous");
  assert.deepEqual(
    status.kind === "unfiled" && status.choice.kind === "ambiguous"
      ? status.choice.candidates.map((c) => c.email).sort()
      : [],
    [clientSigner, counsel].sort(),
    "the crew lead is not offered as the client",
  );
  // The admin picks. The crew lead is refused; the client is filed once.
  actor = admin;
  const wrong = await sowActions.fileSowAgreement(
    form({ projectId: twoOutside, versionId: v, signerEmail: `${builder.id}@test.example` }),
  );
  assert.equal(wrong.ok, false);
  const picked = await sowActions.fileSowAgreement(
    form({ projectId: twoOutside, versionId: v, signerEmail: clientSigner }),
  );
  assert.equal(picked.ok, true, picked.message);
  await sowActions.fileSowAgreement(form({ projectId: twoOutside, versionId: v, signerEmail: counsel }));
  assert.deepEqual(await filedUnder(twoOutside), [clientSigner], "filed once, under the pick");
  actor = builder;
  assert.equal((await sowActions.fileSowAgreement(form({ versionId: v }))).ok, false, "admin only");
  actor = admin;

  // With the client's primary contact on record, the record decides.
  const onRecord = await awardedContract("Contact on record");
  await pool.query(
    `UPDATE clients SET primary_contact_email = $1
      WHERE id = (SELECT client_ref_id FROM projects WHERE id = $2)`,
    [clientSigner, onRecord],
  );
  const rec = await (
    await attachSow(onRecord, [counsel, clientSigner, "owner@fm.test"])
  ).execute();
  assert.equal(rec.sowFiled, true, JSON.stringify(rec));
  assert.deepEqual(await filedUnder(onRecord), [clientSigner]);

  // Only our side signed besides the owner: nothing to file, and the
  // page says that rather than offering a retry.
  const ours = await awardedContract("Only our side signed");
  await (await attachSow(ours, [`${builder.id}@test.example`, "owner@fm.test"])).execute();
  const none = await docs.sowFilingStatus(await currentVersion(ours));
  assert.equal(none.kind === "unfiled" && none.choice.kind, "none");
});

test("an executed SOW that was never filed can be filed later, one at a time or all at once", async () => {
  const docs = await import("@/lib/sow-documents");
  // Executed before filing existed, or its filing failed: the row is
  // missing and the SOW is executed.
  const one = await awardedContract("Executed before filing");
  const two = await awardedContract("Filing failed");
  await (await attachSow(one)).execute();
  await (await attachSow(two)).execute();
  await pool.query(`DELETE FROM agreements WHERE project_id = ANY($1)`, [[one, two]]);

  const v1 = await currentVersion(one);
  const status = await docs.sowFilingStatus(v1);
  assert.equal(status.kind === "unfiled" && status.choice.kind, "found", "a retry is offered");
  const listed = (await docs.unfiledExecutedSows()).map((r) => r.projectId);
  assert.ok(listed.includes(one) && listed.includes(two), "the registry lists both");

  actor = admin;
  const retried = await sowActions.fileSowAgreement(form({ projectId: one, versionId: v1 }));
  assert.equal(retried.ok, true, retried.message);
  assert.equal((await docs.sowFilingStatus(v1)).kind, "filed");

  const swept = await sowActions.fileAllUnfiledSows(form({}));
  assert.equal(swept.ok, true, swept.message);
  assert.deepEqual(await filedUnder(two), [clientSigner]);
  assert.deepEqual(await filedUnder(one), [clientSigner], "the sweep does not file twice");
  const after = (await docs.unfiledExecutedSows()).map((r) => r.projectId);
  assert.ok(!after.includes(one) && !after.includes(two));
});

// ── the migration ────────────────────────────────────────────────

test("0065 lets running contracts keep going and leaves awarded ones waiting", async () => {
  const running = await awardedContract("Running before the gate");
  const waiting = await awardedContract("Awarded before the gate");
  const done = await awardedContract("Executed before the gate");
  const logged = await awardedContract("Awarded with hours before the gate");
  await pool.query(`UPDATE projects SET status = 'in_progress' WHERE id = ANY($1)`, [[running, done]]);
  // Nothing stopped hours on an awarded contract before the gate.
  await pool.query(
    `INSERT INTO time_entries (id, project_id, user_id, logged_by_user_id, work_date, hours, description, precision, billable)
     VALUES ($1, $2, $3, $3, '2026-12-01', 3, 'Kickoff workshop', 'exact', true)`,
    [id("te"), logged, builder.id],
  );
  await (await attachSow(done)).execute();

  const sql = readFileSync("drizzle/0065_sow_gate_and_filing.sql", "utf8");
  const start = sql.indexOf('UPDATE "projects" p');
  const backfill = sql.slice(start, sql.indexOf(");", start) + 2);
  // Over this test's contracts only: the backfill waives the gate on
  // every running contract, other files' included (migration-scope.ts).
  await withMigrationScopedTo(pool, { projects: [running, waiting, done, logged] }, async (client) => {
    await client.query(backfill);
    await client.query(backfill); // idempotent
  });

  const r = await projectRow(running);
  assert.ok(r.sow_waived_at, "work already running is allowed to continue");
  assert.match(r.sow_waiver_reason, /migration 0065/);
  assert.equal((await gate.paperworkFor(running))?.kind, "waived");
  assert.equal((await projectRow(waiting)).sow_waived_at, null, "an awarded contract still waits");
  assert.ok((await projectRow(logged)).sow_waived_at, "hours already logged are not stopped mid-stream");
  assert.equal((await projectRow(done)).sow_waived_at, null, "an executed SOW needs no exception");
});
