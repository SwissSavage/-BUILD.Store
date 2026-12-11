/**
 * The SOW attached from Documenso, end to end against a real Postgres
 * (PR 3 of the contract flow).
 *
 * Runs the real webhook handler and the real admin actions against a
 * migrated database. Only the edges are stubbed: next/headers,
 * next/cache, the admin session, and Documenso's API (getDocument and
 * the signed-copy download).
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
 * It refuses to run without one rather than skipping.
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
process.env.FM_COUNTERSIGNER_EMAIL = "owner@fm.test";

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;
// Documenso ids are numbers. A random base keeps runs apart.
let nextDoc = 100_000_000 + Math.floor(Math.random() * 800_000_000);
const docIds: string[] = [];
const newDocId = () => {
  const d = String(nextDoc++);
  docIds.push(d);
  return d;
};

const PDF = Buffer.from("%PDF-1.4\n% signed SOW fixture\n%%EOF\n");

// ── stubs at the edges ───────────────────────────────────────────
type Recipient = {
  email: string;
  name?: string;
  role?: string;
  signingStatus?: string;
  signedAt?: string | null;
  readStatus?: string;
};
type Doc = {
  id: number;
  title: string;
  status: string;
  recipients: Recipient[];
  createdAt?: string;
  completedAt?: string | null;
};
/** What Documenso holds, by document id. */
const documenso = new Map<string, Doc>();
/** When set, the signed-copy download fails with this message. */
let downloadFails: string | null = null;
/** When set, Documenso cannot be read at all. */
let documensoDown = false;
/** Runs after getDocument has taken its snapshot and before the caller
 *  hears back: the window between reading Documenso and writing. */
let afterRead: (() => Promise<void>) | null = null;
let admin: Record<string, unknown>;

type Actions = typeof import("@/lib/sow-actions");
let actions: Actions;
let readers: typeof import("@/lib/readers/sows");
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
  const realDocumenso = await import("@/lib/documenso");
  mock.module("@/lib/documenso", {
    namedExports: {
      ...realDocumenso,
      getDocument: async (documentId: string | number) => {
        if (documensoDown) {
          throw new realDocumenso.DocumensoError("Documenso 502 Bad Gateway", 502, null);
        }
        const doc = documenso.get(String(documentId));
        if (!doc) {
          throw new realDocumenso.DocumensoError("Document not found", 404, null);
        }
        const snapshot = structuredClone(doc);
        const hook = afterRead;
        afterRead = null;
        if (hook) await hook();
        return snapshot;
      },
      downloadSignedDocument: async (documentId: string | number) => {
        if (downloadFails) {
          throw new realDocumenso.DocumensoError(downloadFails, 500, null);
        }
        if (documenso.get(String(documentId))?.status !== "COMPLETED") {
          throw new realDocumenso.DocumensoError("Document is not completed yet.", 400, null);
        }
        // A data: URL, so the real fetch in fetchSignedPdf runs.
        return { downloadUrl: `data:application/pdf;base64,${PDF.toString("base64")}` };
      },
    },
  });
  const realAuth = await import("@/lib/auth-stub");
  mock.module("@/lib/auth-stub", {
    namedExports: {
      ...realAuth,
      getCurrentUser: async () => admin,
      requireAdmin: async () => admin,
    },
  });

  actions = await import("@/lib/sow-actions");
  readers = await import("@/lib/readers/sows");
  ({ POST } = await import("@/app/api/hooks/documenso/route"));

  const adminId = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $3, 'Ada', 'Admin', true)`,
    [adminId, `${adminId}@test.example`, adminId],
  );
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin", membershipTier: "member" };
});

after(async () => {
  await pool.query(`DELETE FROM documenso_inbox WHERE documenso_id = ANY($1)`, [docIds]);
  // Executed SOWs are filed into agreements (PR 5), which holds them.
  await pool.query(`DELETE FROM agreements WHERE project_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(
    `DELETE FROM sows WHERE project_id LIKE $1`, // cascades to sow_versions
    [`%_${run}_%`],
  );
  await pool.query(`DELETE FROM projects WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as {
    pool?: { end: () => Promise<void> };
  };
  await appPool?.end?.();
});

beforeEach(() => {
  downloadFails = null;
  documensoDown = false;
  afterRead = null;
});

// ── fixtures ─────────────────────────────────────────────────────
async function contract(status = "awarded") {
  const projectId = id("p");
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           is_rfp, created_at, updated_at)
     VALUES ($1, 'Brand refresh', 'test', 'creative-media', 10000, $2, $3, 'contract', true, now(), now())`,
    [projectId, status, admin.id],
  );
  return projectId;
}

const client = (signed = false): Recipient => ({
  email: "priya@northwind.example",
  name: "Priya Shah",
  role: "SIGNER",
  signingStatus: signed ? "SIGNED" : "NOT_SIGNED",
  signedAt: signed ? "2026-12-11T15:00:00.000Z" : null,
});
const owner = (signed = false): Recipient => ({
  email: "Owner@FM.test",
  name: "Jamar",
  role: "SIGNER",
  signingStatus: signed ? "SIGNED" : "NOT_SIGNED",
  signedAt: signed ? "2026-12-11T16:00:00.000Z" : null,
});

/** A document as Documenso holds it, out for signature. */
function inDocumenso(title = "Northwind SOW", recipients = [client(), owner()]) {
  const d = newDocId();
  documenso.set(d, {
    id: Number(d),
    title,
    status: "PENDING",
    recipients,
    createdAt: "2026-12-11T12:00:00.000Z",
  });
  return d;
}

/** Documenso finishes the document: everyone listed has signed. */
function complete(d: string, recipients: Recipient[]) {
  const doc = documenso.get(d)!;
  doc.status = "COMPLETED";
  doc.recipients = recipients;
  doc.completedAt = "2026-12-11T16:00:00.000Z";
}

async function webhook(
  event: string,
  d: string,
  extra: Partial<Doc> & { externalId?: string | null } = {},
) {
  const doc = documenso.get(d);
  const body = JSON.stringify({
    event,
    payload: {
      id: Number(d),
      externalId: null,
      title: doc?.title,
      status: doc?.status,
      recipients: doc?.recipients,
      completedAt: doc?.completedAt ?? null,
      ...extra,
    },
    createdAt: new Date().toISOString(),
    webhookEndpoint: "http://localhost/api/hooks/documenso",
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

function attachForm(projectId: string, fields: Record<string, string>) {
  const f = new FormData();
  f.set("projectId", projectId);
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function inboxRow(d: string) {
  const { rows } = await pool.query(`SELECT * FROM documenso_inbox WHERE documenso_id = $1`, [d]);
  return rows[0];
}
async function versions(projectId: string) {
  const { rows } = await pool.query(
    `SELECT v.*, s.current_version_id, s.id AS sow_id FROM sow_versions v
       JOIN sows s ON s.id = v.sow_id
      WHERE s.project_id = $1 ORDER BY v.version_number`,
    [projectId],
  );
  return rows;
}
async function auditCount(resourceId: string, action: string) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM audit_log_entries WHERE resource_id = $1 AND action = $2`,
    [resourceId, action],
  );
  return rows[0].n as number;
}

// ── the inbox ────────────────────────────────────────────────────
test("a document the app did not send lands in the inbox instead of being dropped", async () => {
  const d = inDocumenso();

  const sent = await webhook("DOCUMENT_SENT", d);
  assert.equal(sent.targetKind, "documenso_inbox");
  let row = await inboxRow(d);
  assert.ok(row, "the document was dropped");
  assert.equal(row.title, "Northwind SOW");
  assert.equal(row.status, "sent");
  assert.deepEqual(
    row.recipients.map((r: { email: string }) => r.email),
    ["priya@northwind.example", "owner@fm.test"],
  );

  await webhook("DOCUMENT_OPENED", d);
  assert.equal((await inboxRow(d)).status, "viewed");

  complete(d, [client(true), owner(true)]);
  await webhook("DOCUMENT_COMPLETED", d);
  row = await inboxRow(d);
  assert.equal(row.status, "completed");
  assert.ok(row.completed_at);
  assert.equal(row.recipients[0].signingStatus, "SIGNED");

  // A late "opened" carrying the old recipient list moves nothing back.
  await webhook("DOCUMENT_OPENED", d, {
    status: "PENDING",
    recipients: [client(), owner()],
  });
  row = await inboxRow(d);
  assert.equal(row.status, "completed");
  assert.equal(row.recipients[0].signingStatus, "SIGNED");

  const open = await readers.getOpenInboxDocuments();
  assert.ok(open.some((r) => r.documensoId === d));
});

test("a document carrying one of the app's own externalIds stays out of the inbox", async () => {
  const d = inDocumenso();
  await webhook("DOCUMENT_SENT", d, { externalId: "invoice:no_such_invoice" });
  assert.equal(await inboxRow(d), undefined);
});

test("one signer signing is not completion, in the inbox either", async () => {
  const d = inDocumenso();
  await webhook("DOCUMENT_SENT", d);
  // document.signed with the document still PENDING: one recipient done.
  await webhook("DOCUMENT_SIGNED", d, { recipients: [client(true), owner()] });
  assert.equal((await inboxRow(d)).status, "sent");
});

// ── attaching ────────────────────────────────────────────────────
test("attaching from the inbox stores version 1 as Documenso holds it", async () => {
  const projectId = await contract();
  const d = inDocumenso("Northwind SOW, final");
  await webhook("DOCUMENT_SENT", d);

  const result = await actions.attachSowDocument(attachForm(projectId, { documensoId: d }));
  assert.equal(result.ok, true, result.message);

  const [v] = await versions(projectId);
  assert.equal(v.version_number, 1);
  assert.equal(v.origin, "imported");
  assert.equal(v.documenso_id, d);
  assert.equal(v.title, "Northwind SOW, final");
  assert.equal(v.signature_status, "sent");
  assert.equal(v.current_version_id, v.id);
  assert.equal(v.recipients.length, 2);

  const inbox = await inboxRow(d);
  assert.equal(inbox.attached_sow_version_id, v.id);
  const open = await readers.getOpenInboxDocuments();
  assert.ok(!open.some((r) => r.documensoId === d), "an attached document is still in the inbox");
  assert.equal(await auditCount(v.id, "sow.attached"), 1);
});

test("a pasted Documenso link attaches; a bad link or an unknown document is refused with no row", async () => {
  const projectId = await contract();
  const d = inDocumenso();

  const bad = await actions.attachSowDocument(attachForm(projectId, { documensoRef: "the northwind one" }));
  assert.equal(bad.ok, false);
  assert.match(bad.message, /not a Documenso document link/);

  const unknown = await actions.attachSowDocument(
    attachForm(projectId, { documensoRef: "https://sign.example/t/fm/documents/999999999999" }),
  );
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /no document 999999999999/);
  assert.equal((await versions(projectId)).length, 0);

  const ok = await actions.attachSowDocument(
    attachForm(projectId, { documensoRef: `https://sign.example/t/fm/documents/${d}/edit` }),
  );
  assert.equal(ok.ok, true, ok.message);
  assert.equal((await versions(projectId))[0].documenso_id, d);
});

test("Documenso being unreachable is reported as that, not as a missing document", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  documensoDown = true;
  const r = await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  assert.equal(r.ok, false);
  assert.match(r.message, /Could not read the document from Documenso: Documenso 502/);
  assert.equal((await versions(projectId)).length, 0);
});

test("a newer SOW supersedes the current one, and the old version is kept", async () => {
  const projectId = await contract();
  const first = inDocumenso("SOW draft one");
  const second = inDocumenso("SOW with revised timeline");

  assert.equal((await actions.attachSowDocument(attachForm(projectId, { documensoRef: first }))).ok, true);
  const r = await actions.attachSowDocument(
    attachForm(projectId, { documensoRef: second, changeNote: "Timeline moved to six weeks" }),
  );
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /v2, replacing the previous version/);

  const [v1, v2] = await versions(projectId);
  assert.ok(v1.superseded_at, "v1 was not superseded");
  assert.equal(v2.superseded_at, null);
  assert.equal(v2.current_version_id, v2.id);
  assert.equal(v2.change_note, "Timeline moved to six weeks");
  assert.equal(v1.sow_id, v2.sow_id, "a second SOW was created instead of a second version");
});

test("one Documenso document cannot govern two contracts", async () => {
  const a = await contract();
  const b = await contract();
  const d = inDocumenso();
  assert.equal((await actions.attachSowDocument(attachForm(a, { documensoRef: d }))).ok, true);

  const again = await actions.attachSowDocument(attachForm(a, { documensoRef: d }));
  assert.match(again.message, /already attached to this contract/);
  const other = await actions.attachSowDocument(attachForm(b, { documensoRef: d }));
  assert.equal(other.ok, false);
  assert.match(other.message, /already attached to another contract/);
  assert.equal((await versions(b)).length, 0);
});

async function waitForLockWait(what: string) {
  for (let i = 0; i < 300; i++) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
    );
    if (rows[0].n > 0) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("an attach racing another on the same contract waits, then becomes v2 of the same SOW", async () => {
  const projectId = await contract();
  const d = inDocumenso("SOW attached second");

  // Another attach holds the contract and is writing version 1.
  const other = await pool.connect();
  let attach: Promise<{ ok: boolean; message: string }> | null = null;
  try {
    await other.query("BEGIN");
    await other.query(`SELECT id FROM projects WHERE id = $1 FOR UPDATE`, [projectId]);
    const sowId = id("sow");
    await other.query(
      `INSERT INTO sows (id, project_id, created_at, updated_at) VALUES ($1, $2, now(), now())`,
      [sowId, projectId],
    );
    await other.query(
      `INSERT INTO sow_versions (id, sow_id, version_number, origin, signature_status, created_at)
       VALUES ($1, $2, 1, 'imported', 'sent', now())`,
      [id("sowv"), sowId],
    );

    attach = actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
    await waitForLockWait("the attach to wait on the contract");
    await other.query("COMMIT");
  } finally {
    other.release();
  }

  const r = await attach!;
  assert.equal(r.ok, true, r.message);
  const rows = await versions(projectId);
  assert.deepEqual(rows.map((x) => x.version_number), [1, 2]);
  assert.equal(new Set(rows.map((x) => x.sow_id)).size, 1, "a second SOW was created");
  assert.equal(rows.filter((x) => !x.superseded_at).length, 1);
});

test("a declined or cancelled document cannot be attached, nor can a cancelled contract take one", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  documenso.get(d)!.status = "REJECTED";
  const r = await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  assert.match(r.message, /was declined in Documenso/);

  const cancelled = await contract("cancelled");
  const e = inDocumenso();
  const c = await actions.attachSowDocument(attachForm(cancelled, { documensoRef: e }));
  assert.match(c.message, /cancelled/);
  assert.equal((await versions(projectId)).length + (await versions(cancelled)).length, 0);
});

// ── tracking to execution ────────────────────────────────────────
test("the webhook follows an attached SOW to execution and keeps the signed copy", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  const [{ id: versionId }] = await versions(projectId);

  await webhook("DOCUMENT_OPENED", d);
  assert.equal((await versions(projectId))[0].signature_status, "viewed");

  // The client signs; FM has not. The document is still pending.
  await webhook("DOCUMENT_SIGNED", d, { recipients: [client(true), owner()] });
  let [v] = await versions(projectId);
  assert.equal(v.signature_status, "viewed", "one signature was taken as execution");

  complete(d, [client(true), owner(true)]);
  const done = await webhook("DOCUMENT_COMPLETED", d);
  assert.equal(done.targetKind, "sow_version");
  [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.ok(v.signed_at);
  assert.equal(new Date(v.countersigned_at).toISOString(), "2026-12-11T16:00:00.000Z");
  assert.ok(v.pdf_base64, "the signed copy was not kept");
  assert.equal(Buffer.from(v.pdf_base64, "base64").toString(), PDF.toString());
  assert.equal(v.pdf_bytes, PDF.length);
  assert.equal(v.pdf_fetch_error, null);
  assert.equal(await auditCount(versionId, "sow.signed_copy_stored"), 1);

  // A replayed completion and a late "opened" change nothing.
  const replay = await webhook("DOCUMENT_COMPLETED", d);
  assert.equal(replay.duplicate, true);
  await webhook("DOCUMENT_OPENED", d, { status: "PENDING" });
  [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.equal(await auditCount(versionId, "document.signature_completed"), 1);
});

test("a completed SOW without the account owner among the signers is not countersigned", async () => {
  const projectId = await contract();
  const d = inDocumenso("Client-only SOW", [client()]);
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  complete(d, [client(true)]);
  await webhook("DOCUMENT_COMPLETED", d);
  const [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.equal(v.countersigned_at, null);
});

test("an account owner who was only copied has not countersigned", async () => {
  const projectId = await contract();
  const copied = { ...owner(), role: "CC" };
  const d = inDocumenso("SOW with FM on copy", [client(), copied]);
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  // Documenso completes it once every SIGNER has signed. A CC never signs.
  complete(d, [client(true), copied]);
  await webhook("DOCUMENT_COMPLETED", d);
  const [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.equal(v.countersigned_at, null, "a copied owner counted as a countersignature");
});

test("a completion with no recipients in the payload reads them from Documenso", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  complete(d, [client(true), owner(true)]);
  await webhook("DOCUMENT_COMPLETED", d, { recipients: undefined });
  const [v] = await versions(projectId);
  assert.ok(v.countersigned_at, "the countersignature was missed");
});

test("a failed download records why, and fetching again stores the copy", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  complete(d, [client(true), owner(true)]);

  downloadFails = "Document downloads are only available when S3 storage is configured.";
  await webhook("DOCUMENT_COMPLETED", d);
  let [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.equal(v.pdf_base64, null);
  assert.match(v.pdf_fetch_error, /only available when S3 storage/);

  downloadFails = null;
  const f = new FormData();
  f.set("versionId", v.id);
  await actions.refetchSowSignedCopy(f);
  [v] = await versions(projectId);
  assert.ok(v.pdf_base64);
  assert.equal(v.pdf_fetch_error, null);
});

test("attaching a document that is already complete stores it executed, with its signed copy", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  complete(d, [client(true), owner(true)]);
  const r = await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /signed copy is stored/);
  const [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.ok(v.countersigned_at);
  assert.ok(v.pdf_base64);
});

test("an inbox document that is not a SOW can be set aside", async () => {
  const d = inDocumenso("Mutual NDA");
  await webhook("DOCUMENT_SENT", d);
  const f = new FormData();
  f.set("documensoId", d);
  await actions.dismissInboxDocument(f);
  const row = await inboxRow(d);
  assert.ok(row.dismissed_at);
  assert.equal(row.dismissed_by_user_id, admin.id);
  const open = await readers.getOpenInboxDocuments();
  assert.ok(!open.some((r) => r.documensoId === d));
});

// ── PR 352 review (yogabayusavira, 2026-12-11) ────────────────────
test("#352 review: a completion landing between the attach's Documenso read and its write is not lost", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  // The attach reads the document while it is still out for signature.
  // Before it writes, both sign and Documenso reports completion. No
  // version exists yet, so the webhook can only record it in the inbox.
  afterRead = async () => {
    complete(d, [client(true), owner(true)]);
    const r = await webhook("DOCUMENT_COMPLETED", d);
    assert.equal(r.targetKind, "documenso_inbox");
  };
  const r = await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  assert.equal(r.ok, true, r.message);

  const [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed", "the SOW stayed marked sent after it was completed");
  assert.ok(v.signed_at);
  assert.ok(v.countersigned_at, "the countersignature was lost");
  assert.ok(v.pdf_base64, "the signed copy was not kept");
  assert.equal((await inboxRow(d)).attached_sow_version_id, v.id);
});

test("#352 review: a completion arriving after the attach commits goes to the version", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await webhook("DOCUMENT_SENT", d);
  await actions.attachSowDocument(attachForm(projectId, { documensoId: d }));
  complete(d, [client(true), owner(true)]);
  const r = await webhook("DOCUMENT_COMPLETED", d);
  assert.equal(r.targetKind, "sow_version");
  const [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
});

test("#352 review: a completion whose signers could not be read is filled in by a replay", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  complete(d, [client(true), owner(true)]);

  // No recipients in the payload, and Documenso cannot be read.
  documensoDown = true;
  await webhook("DOCUMENT_COMPLETED", d, { recipients: undefined });
  let [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.equal(v.countersigned_at, null);

  // Documenso redelivers; the payload still carries no recipients.
  documensoDown = false;
  await webhook("DOCUMENT_COMPLETED", d, { recipients: undefined });
  [v] = await versions(projectId);
  assert.ok(v.countersigned_at, "a replay could not fill in the countersignature");
  assert.equal(v.recipients.length, 2);
});

test("#352 review: an admin can check the signers with Documenso again", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await actions.attachSowDocument(attachForm(projectId, { documensoRef: d }));
  complete(d, [client(true), owner(true)]);
  documensoDown = true;
  await webhook("DOCUMENT_COMPLETED", d, { recipients: undefined });
  documensoDown = false;
  let [v] = await versions(projectId);
  assert.equal(v.countersigned_at, null);

  const f = new FormData();
  f.set("versionId", v.id);
  documensoDown = true;
  const down = await actions.refreshSowFromDocumenso(f);
  assert.equal(down.ok, false);
  assert.match(down.message, /Could not read the document from Documenso/);
  documensoDown = false;
  const r = await actions.refreshSowFromDocumenso(f);
  assert.equal(r.ok, true);
  assert.match(r.message, /countersignature filled in/);
  [v] = await versions(projectId);
  assert.ok(v.countersigned_at, "checking again did not fill in the countersignature");
  assert.equal(new Date(v.countersigned_at).toISOString(), "2026-12-11T16:00:00.000Z");
});

test("#352 review: a completion that missed the version while an attach was committing is handed to it", async () => {
  const projectId = await contract();
  const d = inDocumenso();
  await webhook("DOCUMENT_SENT", d);

  // An attach is mid-transaction: it holds the inbox row and has written
  // the version, not yet committed. The completion arrives now, finds no
  // committed version, and waits on the inbox row.
  const attach = await pool.connect();
  let completion: Promise<Record<string, unknown>> | null = null;
  let versionId = "";
  try {
    await attach.query("BEGIN");
    await attach.query(`SELECT 1 FROM documenso_inbox WHERE documenso_id = $1 FOR UPDATE`, [d]);
    const sowId = id("sow");
    versionId = id("sowv");
    await attach.query(
      `INSERT INTO sows (id, project_id, current_version_id, created_at, updated_at) VALUES ($1, $2, $3, now(), now())`,
      [sowId, projectId, versionId],
    );
    await attach.query(
      `INSERT INTO sow_versions (id, sow_id, version_number, origin, documenso_id, signature_status, created_at)
       VALUES ($1, $2, 1, 'imported', $3, 'sent', now())`,
      [versionId, sowId, d],
    );
    await attach.query(
      `UPDATE documenso_inbox SET attached_sow_version_id = $1, attached_at = now() WHERE documenso_id = $2`,
      [versionId, d],
    );

    complete(d, [client(true), owner(true)]);
    completion = webhook("DOCUMENT_COMPLETED", d);
    await waitForLockWait("the completion to wait on the inbox row");
    await attach.query("COMMIT");
  } finally {
    attach.release();
  }

  const r = await completion!;
  assert.equal(r.targetKind, "sow_version", "the completion stayed in the inbox");
  const [v] = await versions(projectId);
  assert.equal(v.signature_status, "signed");
  assert.ok(v.countersigned_at);
  assert.ok(v.pdf_base64);
});
