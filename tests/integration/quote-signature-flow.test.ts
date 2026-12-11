/**
 * Quote signature flow, end to end against a real Postgres (PR 1).
 *
 * Runs the real server actions and the real Documenso webhook handler
 * against a migrated database. Only the edges that need a live request
 * or a third party are stubbed: next/headers, next/cache, the admin
 * session, outbound email, and Documenso's document upload.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway database that
 * scripts/migrate.mjs has already run against. It refuses to run
 * without one rather than skipping, because a regression suite that
 * quietly skips reports a clean run while checking nothing. Never
 * point it at a shared or production database: it inserts and deletes.
 *
 *   npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { flat, pdfText } from "../helpers/pdf-text";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}
process.env.DATABASE_URL = url;
process.env.DOCUMENSO_WEBHOOK_SECRET = "integration-test-secret";
delete process.env.FM_COUNTERSIGNER_EMAIL;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

// ── stubs at the edges ───────────────────────────────────────────
const sentEmails: Array<{ to: string; attachments?: Array<{ content: Buffer }> }> = [];
const uploads: Array<{ externalId: string }> = [];
const deletedDocuments: string[] = [];
let nextDocumentId = 9000;
/** When set, an upload in progress waits on it: the client's window to reopen. */
let uploadGate: Promise<void> | null = null;
/** Runs the moment a document goes live, before the caller hears back. */
let onSent: ((documentId: number, externalId: string) => Promise<void>) | null = null;
let admin: Record<string, unknown>;

type Actions = typeof import("@/lib/quote-actions");
let actions: Actions;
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
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: {
      ...realEmail,
      sendTransactionalEmail: async (msg: (typeof sentEmails)[number]) => {
        sentEmails.push(msg);
        return {};
      },
    },
  });
  const realDocumenso = await import("@/lib/documenso");
  mock.module("@/lib/documenso", {
    namedExports: {
      ...realDocumenso,
      // In the real order: create, then beforeSend, then send.
      createDocumentFromPdf: async (input: {
        externalId: string;
        beforeSend?: (documentId: number) => Promise<boolean>;
      }) => {
        uploads.push({ externalId: input.externalId });
        const documentId = nextDocumentId++;
        const gate = uploadGate;
        if (gate) await gate;
        if (input.beforeSend && !(await input.beforeSend(documentId))) {
          return { documentId, signingUrl: null, recipientId: 1, sent: false };
        }
        const live = onSent;
        if (live) await live(documentId, input.externalId);
        return { documentId, signingUrl: "https://sign.test/doc", recipientId: 1, sent: true };
      },
      deleteDocument: async (documentId: string | number) => {
        deletedDocuments.push(String(documentId));
        return {};
      },
    },
  });
  const realAuth = await import("@/lib/auth-stub");
  mock.module("@/lib/auth-stub", {
    namedExports: { ...realAuth, requireAdmin: async () => admin },
  });

  actions = await import("@/lib/quote-actions");
  ({ POST } = await import("@/app/api/hooks/documenso/route"));
});

after(async () => {
  await pool.query(`DELETE FROM cooperative_quotes WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM agreements WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM projects WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as {
    pool?: { end: () => Promise<void> };
  };
  await appPool?.end?.();
});

beforeEach(() => {
  sentEmails.length = 0;
  deletedDocuments.length = 0;
  uploads.length = 0;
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

async function sentQuote() {
  const adminId = await user("Ada", "Admin", true);
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin" };
  const jane = await user("Jane", "Doe");
  const marco = await user("Marco", "Rossi");
  const projectId = id("p");
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind)
     VALUES ($1, 'Brand refresh', 'test', 'technology', 10000, 'open', $2, 'client')`,
    [projectId, adminId],
  );
  const quoteId = id("quote");
  const token = id("q");
  const fixed = (amount: number) => ({
    type: "fixed", baseAmount: amount, talentSplit: 85, operationsSplit: 15,
  });
  const builders = [
    { userId: jane, relevance: "Strategy", pricing: fixed(9500), timeline: "4 weeks", deliverables: ["Brief"] },
    { userId: marco, relevance: "Design", pricing: fixed(7200), timeline: "5 weeks", deliverables: [] },
  ];
  await pool.query(
    `INSERT INTO cooperative_quotes
       (id, client_token, project_id, client_display_name, scope, status,
        created_at, created_by_user_id, proposed_builders)
     VALUES ($1, $2, $3, 'Northwind Labs', '{}'::jsonb, 'sent', now(), $4, $5::jsonb)`,
    [quoteId, token, projectId, adminId, JSON.stringify(builders)],
  );
  return { quoteId, token, jane, marco };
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

async function quoteRow(quoteId: string) {
  const { rows } = await pool.query(`SELECT * FROM cooperative_quotes WHERE id = $1`, [quoteId]);
  return rows[0];
}

async function webhook(event: string, documentId: string, externalId: string, status?: string) {
  const body = JSON.stringify({
    event,
    payload: { id: Number(documentId), externalId, ...(status ? { status } : {}) },
  });
  const res = await POST(
    new Request("http://localhost/api/hooks/documenso", {
      method: "POST",
      headers: { "X-Documenso-Secret": "integration-test-secret" },
      body,
    }),
  );
  return (await res.json()) as Record<string, unknown>;
}

async function auditCount(quoteId: string, action: string) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM audit_log_entries WHERE resource_id = $1 AND action = $2`,
    [quoteId, action],
  );
  return rows[0].n as number;
}

// ── the flow ─────────────────────────────────────────────────────
test("approval keeps the signature document id; the SOW dispatch cannot erase it", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));

  const row = await quoteRow(quoteId);
  assert.equal(row.status, "approved");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].externalId, `quote:${quoteId}:signature`);
  assert.ok(row.client_signature_documenso_id, "signature document id was not stored");
  assert.equal(row.client_signature_document_status, "sent");
  // The SOW dispatch writes client_sow_documenso_id. It used to write
  // over the signature id; now the two are separate.
  assert.notEqual(row.client_sow_documenso_id, row.client_signature_documenso_id);
});

test("the signed copy emailed on approval marks the chosen lead and prints the statement", async () => {
  const { token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const pdf = sentEmails.find((m) => m.to === "priya@northwind.example")?.attachments?.[0]?.content;
  assert.ok(pdf, "no signed copy was emailed to the client");
  const text = await pdfText(pdf);
  assert.match(text, /^Jane D\.\s+\(lead\)$/m);
  assert.ok(flat(text).includes("I am authorised to accept this proposal on behalf of Northwind Labs."));
});

test("the signed total is the whole crew, not the lead alone", async () => {
  // Decided 2026-12-11: the client's signature accepts the price,
  // timeline and work of every Builder on the quote. An early review
  // read the crew total as a bug and proposed the lead's price; this
  // holds the decision so that change cannot land by accident.
  const { token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const pdf = sentEmails.find((m) => m.to === "priya@northwind.example")?.attachments?.[0]?.content;
  assert.ok(pdf, "no signed copy was emailed to the client");
  const lines = (await pdfText(pdf)).split("\n");
  const total = lines[lines.indexOf("Total") + 1];
  // Jane 9,500 + Marco 7,200 (sentQuote's crew). Jane alone is 9,500.
  assert.equal(total, "$16,700");
});

test("simultaneous approvals: one wins, one document is sent", async () => {
  // Deterministic, not left to timing. The test holds the quote row
  // locked, so every approval reads "sent" and then queues on its
  // write. Releasing the lock lets the writes through one at a time:
  // an unguarded write approves five times, a guarded one once.
  const { quoteId, token, jane, marco } = await sentQuote();
  const locker = await pool.connect();
  await locker.query("BEGIN");
  await locker.query(`SELECT 1 FROM cooperative_quotes WHERE id = $1 FOR UPDATE`, [quoteId]);
  const pending = Promise.allSettled(
    [jane, marco, jane, marco, jane].map((lead) =>
      actions.approveCooperativeQuote(approveForm(token, lead)),
    ),
  );
  await new Promise((r) => setTimeout(r, 500));
  await locker.query("COMMIT");
  locker.release();
  const results = await pending;
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(uploads.length, 1, "a second signing document was sent");
  assert.equal(await auditCount(quoteId, "quote.approved"), 1);
});

test("webhook: a recipient signature is not completion; completion is recorded once", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const docId = (await quoteRow(quoteId)).client_signature_documenso_id as string;
  const ext = `quote:${quoteId}:signature`;

  // Viewed moves it forward.
  await webhook("document.opened", docId, ext);
  assert.equal((await quoteRow(quoteId)).client_signature_document_status, "viewed");

  // A recipient-level event without document completion changes nothing.
  const partial = await webhook("recipient.completed", docId, ext, "PENDING");
  assert.equal(partial.handled, false);
  assert.equal((await quoteRow(quoteId)).client_signature_document_status, "viewed");

  const done = await webhook("document.completed", docId, ext, "COMPLETED");
  assert.equal(done.handled, true);
  const row = await quoteRow(quoteId);
  assert.equal(row.client_signature_document_status, "completed");
  assert.ok(row.client_signature_document_completed_at);

  // Replay and a late "viewed": no change, no second audit entry.
  const replay = await webhook("document.completed", docId, ext, "COMPLETED");
  assert.equal(replay.duplicate, true);
  await webhook("document.opened", docId, ext);
  const after = await quoteRow(quoteId);
  assert.equal(after.client_signature_document_status, "completed");
  assert.equal(
    String(after.client_signature_document_completed_at),
    String(row.client_signature_document_completed_at),
  );
  assert.equal(await auditCount(quoteId, "document.signature_completed"), 1);
});

test("webhook: a document that is not the quote's current one cannot sign it", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const res = await webhook("document.completed", "123456", `quote:${quoteId}:signature`, "COMPLETED");
  assert.equal(res.handled, false);
  assert.equal((await quoteRow(quoteId)).client_signature_document_status, "sent");
});

test("webhook: a refused signature is recorded, not left looking outstanding", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const docId = (await quoteRow(quoteId)).client_signature_documenso_id as string;
  await webhook("document.rejected", docId, `quote:${quoteId}:signature`);
  assert.equal((await quoteRow(quoteId)).client_signature_document_status, "rejected");
});

test("undo: an unsigned approval reopens and clears its signature; a signed one does not", async () => {
  const a = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(a.token, a.jane));
  await actions.undoCooperativeQuoteDecision(tokenForm(a.token));
  const reopened = await quoteRow(a.quoteId);
  assert.equal(reopened.status, "viewed");
  assert.equal(reopened.client_signature_typed, null);
  assert.equal(reopened.client_signature_documenso_id, null);

  const b = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(b.token, b.jane));
  const docId = (await quoteRow(b.quoteId)).client_signature_documenso_id as string;
  await webhook("document.completed", docId, `quote:${b.quoteId}:signature`, "COMPLETED");
  await assert.rejects(actions.undoCooperativeQuoteDecision(tokenForm(b.token)), /signed/);
  assert.equal((await quoteRow(b.quoteId)).status, "approved");
});

test("decline cannot overwrite an approval", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  await assert.rejects(actions.declineCooperativeQuote(tokenForm(token)), /already been approved/);
  assert.equal((await quoteRow(quoteId)).status, "approved");
});

test("remove refuses an approved quote and still removes an undecided one", async () => {
  const a = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(a.token, a.jane));
  const f = new FormData();
  f.set("id", a.quoteId);
  await assert.rejects(actions.removeCooperativeQuote(f), /cannot be removed/);
  assert.ok(await quoteRow(a.quoteId), "approved quote was deleted");

  const b = await sentQuote();
  const g = new FormData();
  g.set("id", b.quoteId);
  await actions.removeCooperativeQuote(g);
  assert.equal(await quoteRow(b.quoteId), undefined);
});

test("webhook: a two-signer agreement is not filed as signed after the first signature", async () => {
  const signer = await user("Sam", "Signer");
  const agreementId = id("agr");
  const envelope = String(700000 + Math.floor(Math.random() * 99999));
  await pool.query(
    `INSERT INTO agreements (id, agreement_type, version, provider, created_at, updated_at,
                             user_id, documenso_envelope_id, signature_status)
     VALUES ($1, 'loi', 'v1', 'documenso', now(), now(), $2, $3, 'sent')`,
    [agreementId, signer, envelope],
  );
  const first = await webhook("document.signed", envelope, "", "PENDING");
  assert.equal(first.handled, false);
  let { rows } = await pool.query(`SELECT * FROM agreements WHERE id = $1`, [agreementId]);
  assert.equal(rows[0].signature_status, "sent");
  assert.equal(rows[0].signature_completed_at, null);

  await webhook("document.completed", envelope, "", "COMPLETED");
  ({ rows } = await pool.query(`SELECT * FROM agreements WHERE id = $1`, [agreementId]));
  assert.equal(rows[0].signature_status, "completed");
  const stamped = String(rows[0].signature_completed_at);

  const replay = await webhook("document.completed", envelope, "", "COMPLETED");
  assert.equal(replay.duplicate, true);
  ({ rows } = await pool.query(`SELECT * FROM agreements WHERE id = $1`, [agreementId]));
  assert.equal(String(rows[0].signature_completed_at), stamped);
});

// ── PR 341 review: timing around the signing document ────────────
async function waitFor(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("webhook: a completion that loses the race to 'viewed' still records the signature", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const doc = String((await quoteRow(quoteId)).client_signature_documenso_id);

  // Hold the row. The completion reads "sent", then blocks on its write.
  const locker = await pool.connect();
  await locker.query("BEGIN");
  await locker.query(`SELECT 1 FROM cooperative_quotes WHERE id = $1 FOR UPDATE`, [quoteId]);
  const completion = webhook("document.completed", doc, `quote:${quoteId}:signature`, "COMPLETED");
  await waitFor(async () => {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query ILIKE 'update "cooperative_quotes"%'`,
    );
    return rows[0].n > 0;
  }, "the completion to block on its write");
  // "viewed" lands first.
  await locker.query(
    `UPDATE cooperative_quotes SET client_signature_document_status = 'viewed' WHERE id = $1`,
    [quoteId],
  );
  await locker.query("COMMIT");
  locker.release();

  const res = await completion;
  assert.notEqual(res.duplicate, true, "the completion was answered as a duplicate");
  const row = await quoteRow(quoteId);
  assert.equal(row.client_signature_document_status, "completed");
  assert.ok(row.client_signature_document_completed_at);
});

test("a reopen during the upload: the late document is withdrawn, not written back", async () => {
  const { quoteId, token, jane } = await sentQuote();
  let release!: () => void;
  uploadGate = new Promise<void>((r) => (release = r));
  const before = uploads.length;
  const approving = actions.approveCooperativeQuote(approveForm(token, jane));
  try {
    await waitFor(async () => uploads.length > before, "the upload to start");
    await actions.undoCooperativeQuoteDecision(tokenForm(token));
  } finally {
    uploadGate = null;
    release();
  }
  const signingUrl = await approving;

  const row = await quoteRow(quoteId);
  assert.equal(row.status, "viewed");
  assert.equal(row.client_signature_documenso_id, null, "the reopened quote got a document id back");
  assert.equal(row.client_signature_document_status, null);
  assert.equal(signingUrl, null, "the client was sent to sign a withdrawn document");
  assert.equal(deletedDocuments.length, 1, "the late document was left live");
  assert.equal(await auditCount(quoteId, "quote.signature_document_withdrawn"), 1);
});

test("a reopen and re-approval during the upload: the first document cannot overwrite the second", async () => {
  const { quoteId, token, jane, marco } = await sentQuote();
  let release!: () => void;
  uploadGate = new Promise<void>((r) => (release = r));
  const before = uploads.length;
  const first = actions.approveCooperativeQuote(approveForm(token, jane));
  let secondDoc: string;
  try {
    await waitFor(async () => uploads.length > before, "the first upload to start");
    await actions.undoCooperativeQuoteDecision(tokenForm(token));
    uploadGate = null;
    await actions.approveCooperativeQuote(approveForm(token, marco));
    secondDoc = String((await quoteRow(quoteId)).client_signature_documenso_id);
  } finally {
    uploadGate = null;
    release();
  }
  await first;
  const row = await quoteRow(quoteId);
  assert.equal(row.selected_lead_user_id, marco);
  assert.equal(String(row.client_signature_documenso_id), secondDoc!);
  assert.equal(deletedDocuments.length, 1, "the first approval's document was left live");
  assert.notEqual(deletedDocuments[0], secondDoc!);
});

test("reopening withdraws the sent document; a signature on it reaches the admins", async () => {
  const { quoteId, token, jane } = await sentQuote();
  await actions.approveCooperativeQuote(approveForm(token, jane));
  const doc = String((await quoteRow(quoteId)).client_signature_documenso_id);
  await actions.undoCooperativeQuoteDecision(tokenForm(token));
  assert.deepEqual(deletedDocuments, [doc], "the old signing document is still live");

  // The client signs the old link anyway (withdrawal can fail, or race).
  const res = await webhook("document.completed", doc, `quote:${quoteId}:signature`, "COMPLETED");
  assert.equal(res.handled, false);
  const row = await quoteRow(quoteId);
  assert.equal(row.status, "viewed");
  assert.equal(row.client_signature_document_status, null);
  assert.equal(await auditCount(quoteId, "quote.signature_on_withdrawn_document"), 1);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND title LIKE '%signed a withdrawn quote document%'`,
    [admin.id],
  );
  assert.equal(rows[0].n, 1, "no admin was told about the signature");
});

test("#349: a signature landing the instant the document goes live is the quote's signature", async () => {
  const { quoteId, token, jane } = await sentQuote();
  // The client signs before approve has even heard back from Documenso.
  onSent = async (documentId, externalId) => {
    await webhook("document.completed", String(documentId), externalId, "COMPLETED");
  };
  try {
    await actions.approveCooperativeQuote(approveForm(token, jane));
  } finally {
    onSent = null;
  }
  const row = await quoteRow(quoteId);
  assert.equal(row.client_signature_document_status, "completed", "the signature was not recorded");
  assert.ok(row.client_signature_document_completed_at);
  assert.equal(
    await auditCount(quoteId, "quote.signature_on_withdrawn_document"),
    0,
    "the active approval's signature was reported as being on a withdrawn document",
  );
});
