/**
 * A completed multi-party NCNDA leaves the outstanding queue, end to
 * end against a real Postgres.
 *
 * An NCNDA writes one agreements row per counterparty on one envelope.
 * The webhook read one row per envelope (.limit(1)) and never set
 * signedAt, and /admin/agreements lists every row without signedAt as
 * outstanding, so a completed NCNDA stayed outstanding and only its
 * first row moved.
 *
 * Runs the real NCNDA send, the real webhook POST and the real reader
 * and filter the page uses. Only the edges are stubbed: next/headers,
 * next/cache, next/navigation, the session, email, HubSpot and
 * Documenso. The backfill test runs the real migration file.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
 *
 *   npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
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
const aftab = `aftab.${run}@northwind.example`;
const lena = `lena.${run}@harbor.example`;

// ── stubs at the edges ───────────────────────────────────────────
let admin: Record<string, unknown>;
const sends: Array<{ documentId: string; sendEmail?: boolean }> = [];

let agreementActions: typeof import("@/lib/agreement-actions");
let readers: typeof import("@/lib/readers");
let POST: (req: Request) => Promise<Response>;

before(async () => {
  await installStubs();
  agreementActions = await import("@/lib/agreement-actions");
  readers = await import("@/lib/readers");
  ({ POST } = await import("@/app/api/hooks/documenso/route"));

  const adminId = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $1, 'Ada', 'Admin', true)`,
    [adminId, `${adminId}@test.example`],
  );
  admin = { id: adminId, email: `${adminId}@test.example`, isAdmin: true, firstName: "Ada", lastName: "Admin", membershipTier: "member" };
});

async function installStubs() {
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
      getCurrentUser: async () => admin,
      requireAdmin: async () => admin,
    },
  });
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: { ...realEmail, sendTransactionalEmail: async () => ({ id: "test" }) },
  });
  const realCrm = await import("@/lib/crm-stub");
  mock.module("@/lib/crm-stub", {
    namedExports: { ...realCrm, updateHubspotDealStage: async () => true },
  });
  const realDocumenso = await import("@/lib/documenso");
  mock.module("@/lib/documenso", {
    namedExports: {
      ...realDocumenso,
      getTemplate: async () => ({
        id: 7,
        Recipient: [1, 2, 3, 4].map((n) => ({ id: n, email: `slot${n}@x.test` })),
      }),
      generateDocumentFromTemplate: async (input: {
        recipients: Array<{ email: string }>;
      }) => {
        const doc = nextDoc++;
        docIds.push(String(doc));
        return {
          documentId: doc,
          recipients: input.recipients.map((r) => ({
            email: r.email,
            signingUrl: `https://sign.test/${doc}/${r.email}`,
          })),
        };
      },
      sendDocument: async (documentId: string | number, opts: { sendEmail?: boolean } = {}) => {
        sends.push({ documentId: String(documentId), sendEmail: opts.sendEmail });
        return {};
      },
    },
  });
}

after(async () => {
  await pool.query(
    `DELETE FROM audit_log_entries WHERE resource_kind = 'agreement'
       AND resource_id IN (SELECT id FROM agreements WHERE documenso_envelope_id = ANY($1))`,
    [docIds],
  );
  await pool.query(`DELETE FROM agreements WHERE documenso_envelope_id = ANY($1)`, [docIds]);
  await pool.query(`DELETE FROM counterparties WHERE email LIKE $1`, [`%.${run}@%`]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = (await import("@/db/client")) as unknown as {
    pool?: { end: () => Promise<void> };
  };
  await appPool?.end?.();
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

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
  assert.equal(res.status, 200);
  return res.json();
}

/** Send a multi-party NCNDA through the real action. Returns its envelope. */
async function sendNcnda(): Promise<string> {
  await assert.rejects(
    agreementActions.sendNcndaForSignature(
      form({
        variant: "multi",
        name_1: "Aftab Khan",
        email_1: aftab,
        company_1: "Northwind",
        name_2: "Lena Ortiz",
        email_2: lena,
        company_2: "Harbor",
      }),
    ),
    /^Error: redirect https:\/\/sign\.test\//,
  );
  return docIds[docIds.length - 1];
}

async function rows(envelope: string) {
  const { rows: r } = await pool.query(
    `SELECT id, signature_status, signed_at, signature_completed_at
       FROM agreements WHERE documenso_envelope_id = $1 ORDER BY id`,
    [envelope],
  );
  return r as Array<{
    id: string;
    signature_status: string;
    signed_at: Date | null;
    signature_completed_at: Date | null;
  }>;
}

async function outstandingOn(envelope: string) {
  const all = await readers.agreementReader.all();
  return readers
    .outstandingAgreements(all)
    .filter((a) => a.documensoEnvelopeId === envelope);
}

const COMPLETED_AT = "2026-12-11T16:00:00.000Z";
const completion = (envelope: string) => ({
  event: "DOCUMENT_COMPLETED",
  payload: {
    id: Number(envelope),
    status: "COMPLETED",
    externalId: "agreement:ncnda:multi",
    completedAt: COMPLETED_AT,
    recipients: ["owner@fm.test", aftab, lena].map((email) => ({
      email,
      signingStatus: "SIGNED",
    })),
  },
});

// ── tests ────────────────────────────────────────────────────────
test("a completed multi-party NCNDA files every counterparty and leaves the outstanding queue", async () => {
  const envelope = await sendNcnda();
  // The send is unchanged: Documenso's own emails stay suppressed.
  assert.deepEqual(sends.at(-1), { documentId: envelope, sendEmail: false });

  const sent = await rows(envelope);
  assert.equal(sent.length, 2, "one row per counterparty");
  assert.ok(sent.every((r) => r.signature_status === "sent" && r.signed_at === null));
  assert.equal((await outstandingOn(envelope)).length, 2);

  // Both counterparties open it before anyone finishes.
  await webhook({ event: "DOCUMENT_OPENED", payload: { id: Number(envelope), status: "PENDING" } });
  assert.ok((await rows(envelope)).every((r) => r.signature_status === "viewed"));

  const res = await webhook(completion(envelope));
  assert.equal(res.handled, true);
  assert.equal(res.duplicate, undefined);
  assert.deepEqual([...res.targetIds].sort(), sent.map((r) => r.id));

  const done = await rows(envelope);
  for (const r of done) {
    assert.equal(r.signature_status, "completed", r.id);
    // Dated to when Documenso completed it, not when the webhook ran.
    assert.equal(r.signed_at?.toISOString(), COMPLETED_AT, r.id);
    assert.ok(r.signature_completed_at, r.id);
  }
  assert.deepEqual(await outstandingOn(envelope), []);

  // One completion audit entry per row.
  const { rows: audits } = await pool.query(
    `SELECT resource_id FROM audit_log_entries
      WHERE action = 'document.signature_completed' AND resource_id = ANY($1)`,
    [sent.map((r) => r.id)],
  );
  assert.deepEqual(audits.map((a) => a.resource_id).sort(), sent.map((r) => r.id));
});

test("a replayed completion changes nothing, and a late view does not pull it back", async () => {
  const envelope = await sendNcnda();
  await webhook(completion(envelope));
  const filed = await rows(envelope);

  // Replayed with a different completion time: signedAt is not replaced.
  const replay = await webhook({
    ...completion(envelope),
    payload: { ...completion(envelope).payload, completedAt: "2026-12-12T09:00:00.000Z" },
  });
  assert.equal(replay.duplicate, true);
  assert.deepEqual(await rows(envelope), filed);

  const late = await webhook({
    event: "DOCUMENT_OPENED",
    payload: { id: Number(envelope), status: "COMPLETED" },
  });
  assert.equal(late.duplicate, true);
  assert.deepEqual(await rows(envelope), filed);
  assert.deepEqual(await outstandingOn(envelope), []);
});

test("one signer finishing (FM countersigning first) files nothing", async () => {
  const envelope = await sendNcnda();
  // FM countersigns first: a recipient-level event on a pending document.
  const fmSigned = await webhook({
    event: "DOCUMENT_SIGNED",
    payload: { id: Number(envelope), status: "PENDING" },
  });
  assert.equal(fmSigned.handled, false);
  assert.ok((await rows(envelope)).every((r) => r.signed_at === null));
  assert.equal((await outstandingOn(envelope)).length, 2);
});

test("a row an early signature marked completed is filed when the document completes", async () => {
  // Before PR 341 FM's own signature could mark one NCNDA row completed
  // with no signedAt. The status guard skips it, so the real completion
  // has to file it separately, and must not move its sibling twice.
  const envelope = await sendNcnda();
  const [first] = await rows(envelope);
  await pool.query(
    `UPDATE agreements SET signature_status = 'completed', signature_completed_at = '2026-12-10T10:00:00Z'
      WHERE id = $1`,
    [first.id],
  );

  const res = await webhook(completion(envelope));
  assert.equal(res.targetIds.length, 2);
  const done = await rows(envelope);
  assert.ok(done.every((r) => r.signature_status === "completed"));
  assert.ok(done.every((r) => r.signed_at?.toISOString() === COMPLETED_AT));
  // The early row keeps the completion time already on its record.
  assert.equal(
    done.find((r) => r.id === first.id)?.signature_completed_at?.toISOString(),
    "2026-12-10T10:00:00.000Z",
  );
  assert.deepEqual(await outstandingOn(envelope), []);
});

test("backfill 0067 files envelopes the audit log proves complete, and only those", async () => {
  // As the old webhook left them: one row moved to completed with no
  // signedAt, its sibling still sent.
  const proven = await sendNcnda();
  const unproven = await sendNcnda();
  const oldState = async (envelope: string, event: string) => {
    const [first] = await rows(envelope);
    // Before PR 341 the update was unguarded and wrote
    // signature_completed_at on every completed-type event, so a later
    // replay left it at the replay's time, not the completion's.
    await pool.query(
      `UPDATE agreements SET signature_status = 'completed', signature_completed_at = '2026-11-24T09:30:00Z'
        WHERE id = $1`,
      [first.id],
    );
    // The reason format the webhook has written since 2026-08-13: one
    // entry when the event first arrived, another for the replay.
    for (const at of ["2026-11-20T15:00:01Z", "2026-11-24T09:30:00Z"]) {
      await pool.query(
        `INSERT INTO audit_log_entries (id, actor_role_snapshot, action, resource_kind, resource_id, reason, created_at)
         VALUES ($1, 'system', 'document.signature_completed', 'agreement', $2, $3, $4)`,
        [id("audit"), first.id, `Documenso ${event} — envelope ${envelope} on agreement ${first.id}.`, at],
      );
    }
    return first.id;
  };
  await oldState(proven, "DOCUMENT_COMPLETED");
  // FM's own signature, under the old fold: not proof the counterparties signed.
  await oldState(unproven, "DOCUMENT_SIGNED");

  const sql = readFileSync("drizzle/0067_agreements_signed_at_backfill.sql", "utf8");
  // Over this test's agreements only: the backfill dates every agreement
  // with a completion entry, other files' included (migration-scope.ts).
  const mine = [...(await rows(proven)), ...(await rows(unproven))].map((r) => r.id);
  const backfill = () =>
    withMigrationScopedTo(pool, { agreements: mine }, async (client) => {
      await client.query(sql);
    });
  await backfill();

  const filed = await rows(proven);
  assert.ok(filed.every((r) => r.signature_status === "completed"));
  // Dated to the first completion entry in the audit log, not to the
  // signature_completed_at a later replay reset.
  for (const r of filed) assert.equal(r.signed_at?.toISOString(), "2026-11-20T15:00:01.000Z", r.id);
  assert.deepEqual(await outstandingOn(proven), []);

  const left = await rows(unproven);
  assert.ok(left.every((r) => r.signed_at === null));
  assert.deepEqual(left.map((r) => r.signature_status).sort(), ["completed", "sent"]);
  assert.equal((await outstandingOn(unproven)).length, 2);

  // Idempotent: a second run changes nothing.
  await backfill();
  assert.deepEqual(await rows(proven), filed);
  assert.deepEqual(await rows(unproven), left);
});

test("two overlapping deliveries of one completion file, audit and notify each row once", async () => {
  // A retried or replayed delivery can arrive while the first is still
  // in the route, so two deliveries of one completion can overlap.
  // The route makes two guarded writes: advance the status, then file
  // signedAt. If they are not one transaction, one delivery can advance
  // the status, the other can then file signedAt, and both see a change
  // and audit and notify.
  //
  // That needs the second delivery to run between the first one's two
  // writes, a window too short to hit reliably. So the first status
  // write the route makes is held for a moment after Postgres answers
  // it, at the driver, which is where the real gap is. Nothing else
  // about the route or the database is changed.
  const UPDATE_STATUS = 'update "agreements" set "signature_status"';
  let armed = false;
  const hold = <T>(sql: unknown, result: T): T | Promise<T> => {
    const text = typeof sql === "string" ? sql : (sql as { text?: string } | null)?.text;
    if (!armed || typeof text !== "string" || !text.startsWith(UPDATE_STATUS)) return result;
    armed = false;
    return new Promise((resolve) => setTimeout(() => resolve(result), 300));
  };
  const pg = await import("pg");
  const protos = [pg.Pool.prototype, pg.Client.prototype] as unknown as Array<{
    query: (...args: unknown[]) => unknown;
  }>;
  const originals = protos.map((p) => p.query);
  protos.forEach((p, i) => {
    p.query = function (this: unknown, ...args: unknown[]) {
      const out = originals[i].apply(this, args);
      // Callback-style calls (pg-pool's own) pass straight through.
      if (typeof args[args.length - 1] === "function" || !(out instanceof Promise)) return out;
      return out.then((res) => hold(args[0], res));
    };
  });

  const adminId = admin.id as string;
  try {
    for (const events of [
      ["DOCUMENT_COMPLETED", "ENVELOPE_COMPLETED"],
      ["DOCUMENT_COMPLETED", "DOCUMENT_COMPLETED"],
    ]) {
      const envelope = await sendNcnda();
      const sent = await rows(envelope);
      assert.equal(sent.length, 2);
      await webhook({ event: "DOCUMENT_OPENED", payload: { id: Number(envelope), status: "PENDING" } });

      armed = true;
      const results = await Promise.all(
        events.map((event) => webhook({ ...completion(envelope), event })),
      );
      assert.equal(armed, false, "the first status write was held");
      const reported = results.filter((r) => r.duplicate !== true);
      assert.equal(reported.length, 1, `exactly one delivery reports the change: ${JSON.stringify(results)}`);

      const done = await rows(envelope);
      for (const r of done) {
        assert.equal(r.signature_status, "completed", r.id);
        assert.equal(r.signed_at?.toISOString(), COMPLETED_AT, r.id);
      }

      // One completion audit entry per row, not one per delivery.
      const { rows: audits } = await pool.query(
        `SELECT resource_id, count(*)::int AS n FROM audit_log_entries
          WHERE action = 'document.signature_completed' AND resource_id = ANY($1)
          GROUP BY resource_id ORDER BY resource_id`,
        [sent.map((r) => r.id)],
      );
      assert.deepEqual(
        audits.map((a) => [a.resource_id, a.n]),
        sent.map((r) => [r.id, 1]),
      );

      // One admin notification per row. notify() is fire-and-continue,
      // so wait for the inserts to land, then give a second one time to
      // arrive if it was going to.
      const notesFor = async () => {
        const { rows: notes } = await pool.query(
          `SELECT body FROM notifications
            WHERE user_id = $1 AND kind = 'agreement_signature_completed'
              AND body LIKE $2`,
          [adminId, `Envelope ${envelope} %`],
        );
        return sent.map((r) => notes.filter((n) => n.body.includes(`filed as ${r.id}.`)).length);
      };
      const deadline = Date.now() + 5000;
      while ((await notesFor()).some((n) => n < 1) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(await notesFor(), sent.map(() => 1));
    }
  } finally {
    protos.forEach((p, i) => {
      p.query = originals[i];
    });
  }
});
