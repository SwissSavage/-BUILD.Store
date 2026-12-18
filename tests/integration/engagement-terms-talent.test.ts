/**
 * Engagement terms are decided by the Builder they are addressed to,
 * not by anyone on the roster (drizzle/0068), end to end against a
 * real Postgres.
 *
 * Runs the real compose, edit and decide actions and the real
 * dashboard reader against a migrated database. Only the edges are
 * stubbed: next/headers, next/cache, the session, email and HubSpot.
 *
 * A second member is put on the roster with SQL, the way
 * assignMemberToProject or a disposition replacement leaves it: the
 * roster is what moves, and the terms must not move with it.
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

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}
process.env.DATABASE_URL = url;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

// ── stubs at the edges ───────────────────────────────────────────
let actor: Record<string, unknown>;
let admin: Record<string, unknown>;
/** The Builder the terms are composed for. */
let builderA: Record<string, unknown>;
/** Another member who ends up on the same engagement. */
let builderB: Record<string, unknown>;

let eng: typeof import("@/lib/engagement-actions");
let readers: typeof import("@/lib/readers/engagement-terms");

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
  let deals = 0;
  mock.module("@/lib/crm-stub", {
    namedExports: {
      ...realCrm,
      createHubspotEngagementDeal: async () => ({ dealId: `deal_${run}_${++deals}` }),
      updateHubspotDealStage: async () => true,
    },
  });

  eng = await import("@/lib/engagement-actions");
  readers = await import("@/lib/readers/engagement-terms");

  const adminId = id("u");
  const aId = id("u");
  const bId = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $1, 'Ada', 'Admin', true),
            ($3, $4, $3, 'Ozy', 'Builder', false),
            ($5, $6, $5, 'Bea', 'Other', false)`,
    [adminId, `${adminId}@test.example`, aId, `${aId}@test.example`, bId, `${bId}@test.example`],
  );
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin", membershipTier: "member" };
  builderA = { id: aId, isAdmin: false, firstName: "Ozy", lastName: "Builder", membershipTier: "member" };
  builderB = { id: bId, isAdmin: false, firstName: "Bea", lastName: "Other", membershipTier: "member" };
});

after(async () => {
  const mine = `%[${run}]%`;
  const inMine = `(SELECT id FROM projects WHERE title LIKE $1)`;
  // talent_user_id has no ON DELETE, so the terms go before the users.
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

beforeEach(() => {
  actor = admin;
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

/** Compose an engagement for builder A as the admin. */
async function compose(opts: { ceiling?: number } = {}) {
  actor = admin;
  const res = await eng.composeEngagement(
    null,
    form({
      title: `Launch site [${run}]`,
      engagementScope: "Build and ship the launch site, four pages.",
      talentUserId: builderA.id as string,
      industry: "creative-media",
      engagementBasis: "hourly",
      builderPayoutRate: 50,
      engagementRate: "",
      engagementCeilingHours: opts.ceiling,
      clientDisplayName: `Northwind [${run}]`,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  return (res as { projectId: string }).projectId;
}

async function setRoster(projectId: string, ids: unknown[]) {
  await pool.query(`UPDATE projects SET assigned_member_ids = $2::jsonb WHERE id = $1`, [
    projectId,
    JSON.stringify(ids),
  ]);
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

async function decide(
  who: Record<string, unknown>,
  projectId: string,
  decision: "accept" | "decline",
  termsVersion: number,
) {
  actor = who;
  const res = await eng.decideEngagementTerms(
    null,
    form({
      projectId,
      decision,
      termsVersion,
      declineReason: decision === "decline" ? "The hours cap is too low for this." : undefined,
    }),
  );
  actor = admin;
  return res;
}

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

const waitingOn = async (who: Record<string, unknown>) =>
  (await readers.getTermsWaitingOn(who.id as string)).map((t) => t.projectId);

// ── addressed terms ──────────────────────────────────────────────
test("compose addresses the terms to the Builder it was composed for", async () => {
  const projectId = await compose();
  const [v1] = await termsRows(projectId);
  assert.equal(v1.talent_user_id, builderA.id);
});

test("another member on the roster can neither accept nor decline; the addressed Builder can", async () => {
  const projectId = await compose();
  await setRoster(projectId, [builderA.id, builderB.id]);

  for (const decision of ["accept", "decline"] as const) {
    const res = await decide(builderB, projectId, decision, 1);
    assert.equal(res.ok, false, `B must not ${decision}`);
    assert.match((res as { error: string }).error, /not addressed to you/);
  }
  const [still] = await termsRows(projectId);
  assert.equal(still.status, "pending", "B's clicks left nothing behind");
  assert.equal(still.decided_by_user_id, null);
  assert.equal((await projectRow(projectId)).engagement_state, "awaiting_talent");

  // The dashboard offers it to A and not to B, by the same check.
  assert.ok((await waitingOn(builderA)).includes(projectId));
  assert.ok(!(await waitingOn(builderB)).includes(projectId));

  const ok = await decide(builderA, projectId, "accept", 1);
  assert.deepEqual(ok, { ok: true, state: "accepted" });
  const [accepted] = await termsRows(projectId);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.decided_by_user_id, builderA.id);
  assert.equal(accepted.talent_user_id, builderA.id);
});

test("the addressed Builder can decline while another member cannot", async () => {
  const projectId = await compose();
  await setRoster(projectId, [builderA.id, builderB.id]);
  assert.equal((await decide(builderB, projectId, "decline", 1)).ok, false);
  const res = await decide(builderA, projectId, "decline", 1);
  assert.deepEqual(res, { ok: true, state: "declined" });
  assert.equal((await projectRow(projectId)).engagement_state, "declined");
});

test("an amendment stays addressed to the same Builder and only they hear about it", async () => {
  const projectId = await compose({ ceiling: 40 });
  assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
  // B is added ahead of A, so the first name on the roster is no longer A.
  await setRoster(projectId, [builderB.id, builderA.id]);

  const saved = await save(projectId, { engagementCeilingHours: 60 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "pending"]);
  assert.equal(rows[1].talent_user_id, builderA.id, "version 2 is for A, as version 1 was");

  const { rows: notes } = await pool.query(
    `SELECT user_id FROM notifications WHERE title = $1`,
    [`Amended terms: Launch site [${run}]`],
  );
  assert.ok(notes.some((n) => n.user_id === builderA.id), "A is asked");
  assert.ok(!notes.some((n) => n.user_id === builderB.id), "B is not told it is theirs");

  assert.equal((await decide(builderB, projectId, "accept", 2)).ok, false);
  assert.equal((await decide(builderB, projectId, "decline", 2)).ok, false);
  assert.deepEqual(await decide(builderA, projectId, "accept", 2), { ok: true, state: "accepted" });
});

// ── rows that name nobody ────────────────────────────────────────
test("a row that names nobody fails closed on any roster, a roster of one included", async () => {
  const projectId = await compose();
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [
    projectId,
  ]);
  for (const roster of [[builderA.id, builderB.id], [builderA.id]]) {
    await setRoster(projectId, roster);
    for (const who of [builderA, builderB]) {
      for (const decision of ["accept", "decline"] as const) {
        const res = await decide(who, projectId, decision, 1);
        assert.equal(res.ok, false);
      }
    }
    assert.ok(!(await waitingOn(builderA)).includes(projectId));
    assert.ok(!(await waitingOn(builderB)).includes(projectId));
  }
  const res = await decide(builderA, projectId, "accept", 1);
  assert.match((res as { error: string }).error, /An admin has to say who they were offered to/);
  const [row] = await termsRows(projectId);
  assert.equal(row.status, "pending");
  assert.equal(row.talent_user_id, null, "nobody was recorded by a click");
});

test("a replacement does not inherit an old amendment put to the Builder they replaced (Bayu, PR 365)", async () => {
  const projectId = await compose({ ceiling: 40 });
  assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
  assert.equal((await save(projectId, { engagementCeilingHours: 60 })).ok, true);
  // As an amendment from before 0068 that names nobody.
  await pool.query(
    `UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1 AND version = 2`,
    [projectId],
  );
  // A is replaced by B: B is the only one on the roster now.
  await setRoster(projectId, [builderB.id]);

  for (const decision of ["accept", "decline"] as const) {
    const res = await decide(builderB, projectId, decision, 2);
    assert.equal(res.ok, false, `B must not ${decision} A's amendment`);
  }
  assert.ok(!(await waitingOn(builderB)).includes(projectId), "the dashboard does not offer it to B");
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "pending"]);
  assert.equal(rows[1].talent_user_id, null);
  assert.equal(rows[1].decided_by_user_id, null);
  assert.equal(Number((await projectRow(projectId)).engagement_ceiling_hours), 40, "A's terms stand");

  // Nor can an admin edit route the amendment to B: no version names B.
  const edit = await save(projectId, { engagementCeilingHours: 80 });
  assert.equal(edit.ok, false);
  assert.match((edit as { error: string }).error, /do not name the Builder/);
  assert.equal((await termsRows(projectId)).length, 2, "no version written");
});

test("an edit after a row that names nobody is refused, with what to do, and writes nothing", async () => {
  for (const [acceptFirst, roster] of [
    [true, [builderA.id, builderB.id]],
    [false, [builderA.id, builderB.id]],
    [true, [builderA.id]],
    [false, [builderA.id]],
  ] as const) {
    const projectId = await compose({ ceiling: 40 });
    if (acceptFirst) {
      assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
    }
    await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [projectId]);
    await setRoster(projectId, [...roster]);
    const before = await projectRow(projectId);
    const termsBefore = await termsRows(projectId);

    const res = await save(projectId, {
      engagementCeilingHours: 60,
      title: `Launch site renamed [${run}]`,
    });
    assert.equal(res.ok, false, JSON.stringify(res));
    const error = (res as { error: string }).error;
    assert.match(error, /do not name the Builder/);
    assert.match(error, /Say who they were offered to/);
    assert.match(error, /compose new terms/);
    assert.doesNotMatch(error, /Leave only that Builder/, "the roster is no longer the way out");
    assert.doesNotMatch(error, /\u2014/, "no em-dash in the message");

    assert.deepEqual(await termsRows(projectId), termsBefore, "no version written");
    const after = await projectRow(projectId);
    assert.equal(after.title, before.title, "nothing on the project moved either");
    assert.equal(after.engagement_ceiling_hours, before.engagement_ceiling_hours);
    const { rows: notes } = await pool.query(
      `SELECT 1 FROM notifications
        WHERE href = $1 AND (title LIKE 'Amended terms:%' OR title LIKE 'Updated:%')`,
      [`/projects/${projectId}/review`],
    );
    assert.equal(notes.length, 0, "nobody was told about a change that was not made");
  }
});

// ── an admin says who they are for ───────────────────────────────
async function attribute(
  projectId: string,
  termsId: string,
  talentUserId: string,
  reason: string,
  // Who the form showed the terms addressed to; undefined for a row
  // that named nobody, as the form sends it.
  currentTalentUserId?: string,
) {
  actor = admin;
  return eng.attributeEngagementTerms(null, form({ projectId, termsId, talentUserId, reason, currentTalentUserId }));
}

test("an admin attributes terms that name nobody, on the record, and only then can that Builder decide", async () => {
  const projectId = await compose();
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [projectId]);
  await setRoster(projectId, [builderA.id, builderB.id]);
  const [row] = await termsRows(projectId);

  // A Builder cannot do it.
  actor = builderA;
  await assert.rejects(
    eng.attributeEngagementTerms(null, form({ projectId, termsId: row.id, talentUserId: builderA.id as string, reason: "It is mine, honestly." })),
    /not an admin/,
  );

  const noReason = await attribute(projectId, row.id, builderA.id as string, "yes");
  assert.equal(noReason.ok, false);
  assert.match((noReason as { error: string }).error, /Say how you know/);

  const offRoster = await attribute(projectId, row.id, admin.id as string, "Checked with the client on the call.");
  assert.equal(offRoster.ok, false);
  assert.match((offRoster as { error: string }).error, /not on this engagement/);
  assert.equal((await termsRows(projectId))[0].talent_user_id, null, "refusals write nothing");

  const ok = await attribute(projectId, row.id, builderA.id as string, "Checked with the client on the call.");
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal((await termsRows(projectId))[0].talent_user_id, builderA.id);

  const { rows: audit } = await pool.query(
    `SELECT action, before, after, reason FROM audit_log_entries
      WHERE resource_id = $1 AND after ? 'attributedBy'`,
    [projectId],
  );
  assert.equal(audit.length, 1);
  // Its own action: nothing was assigned to a project, and 0070 reads
  // project.member_assigned entries as compose records.
  assert.equal(audit[0].action, "contract.terms_attributed");
  assert.equal(audit[0].before.talentUserId, null);
  assert.equal(audit[0].after.talentUserId, builderA.id);
  assert.equal(audit[0].reason, "Checked with the client on the call.");
  const { rows: notes } = await pool.query(
    `SELECT user_id FROM notifications WHERE href = $1 AND title LIKE 'Terms waiting on you:%'`,
    [`/projects/${projectId}/review`],
  );
  assert.deepEqual(notes.map((n) => n.user_id), [builderA.id]);

  // A second click of the same form, which still believes the row names
  // nobody, changes nothing: the row is not what that form was shown.
  const again = await attribute(projectId, row.id, builderB.id as string, "Changed my mind about this one.");
  assert.equal(again.ok, false);
  assert.match((again as { error: string }).error, /changed since this page was opened/);
  assert.equal((await termsRows(projectId))[0].talent_user_id, builderA.id);

  assert.ok((await waitingOn(builderA)).includes(projectId));
  assert.equal((await decide(builderB, projectId, "accept", 1)).ok, false);
  assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
});

// ── re-addressing a row that already names someone (2026-12-18) ──
// Jamar, after #369: "Relax that guard so an admin can re-address a
// pending row that already names someone, with a reason, same audit
// entry." Every other rule of attribution still holds.
test("an admin re-addresses pending terms that already name a Builder, on the record, and only the new addressee can decide", async () => {
  const projectId = await compose();
  await setRoster(projectId, [builderA.id, builderB.id]);
  const [row] = await termsRows(projectId);
  assert.equal(row.talent_user_id, builderA.id, "composed for A");

  actor = builderA;
  await assert.rejects(
    eng.attributeEngagementTerms(null, form({ projectId, termsId: row.id, talentUserId: builderA.id as string, reason: "Keeping it mine, honestly.", currentTalentUserId: builderA.id as string })),
    /not an admin/,
  );
  const noReason = await attribute(projectId, row.id, builderB.id as string, "B", builderA.id as string);
  assert.match((noReason as { error: string }).error, /Say how you know/);
  const offRoster = await attribute(projectId, row.id, admin.id as string, "Checked with the client on the call.", builderA.id as string);
  assert.match((offRoster as { error: string }).error, /not on this engagement/);
  const same = await attribute(projectId, row.id, builderA.id as string, "Checked with the client on the call.", builderA.id as string);
  assert.match((same as { error: string }).error, /already addressed to that Builder/);
  assert.equal((await termsRows(projectId))[0].talent_user_id, builderA.id, "refusals write nothing");

  const ok = await attribute(projectId, row.id, builderB.id as string, "The client confirmed on the call it was put to B.", builderA.id as string);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.match((ok as { message: string }).message, /instead of/);
  assert.equal((await termsRows(projectId))[0].talent_user_id, builderB.id);

  const { rows: audit } = await pool.query(
    `SELECT action, before, after, reason FROM audit_log_entries
      WHERE resource_id = $1 AND after ? 'attributedBy'`,
    [projectId],
  );
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "contract.terms_attributed", "the same audit entry as attributing a blank row");
  assert.equal(audit[0].before.talentUserId, builderA.id, "before says who it was addressed to");
  assert.equal(audit[0].after.talentUserId, builderB.id);
  assert.equal(audit[0].after.attributedBy, "admin");
  assert.equal(audit[0].reason, "The client confirmed on the call it was put to B.");
  const { rows: notes } = await pool.query(
    `SELECT user_id FROM notifications WHERE href = $1 AND title LIKE 'Terms waiting on you:%'`,
    [`/projects/${projectId}/review`],
  );
  assert.deepEqual(notes.map((n) => n.user_id), [builderB.id], "the new addressee is told");

  assert.ok((await waitingOn(builderB)).includes(projectId));
  assert.ok(!(await waitingOn(builderA)).includes(projectId), "no longer waiting on A");
  assert.equal((await decide(builderA, projectId, "accept", 1)).ok, false, "A can no longer decide it");
  assert.deepEqual(await decide(builderB, projectId, "accept", 1), { ok: true, state: "accepted" });
});

test("a stale or repeated re-address changes nothing, and decided terms cannot be re-addressed", async () => {
  const projectId = await compose();
  await setRoster(projectId, [builderA.id, builderB.id]);
  const [row] = await termsRows(projectId);
  const moved = await attribute(projectId, row.id, builderB.id as string, "The client confirmed it was put to B.", builderA.id as string);
  assert.equal(moved.ok, true, JSON.stringify(moved));

  // The same form submitted again, or a form opened before that change:
  // it still believes the row names A.
  const repeat = await attribute(projectId, row.id, builderB.id as string, "The client confirmed it was put to B.", builderA.id as string);
  assert.match((repeat as { error: string }).error, /changed since this page was opened/);
  const stale = await attribute(projectId, row.id, builderA.id as string, "Putting it back to A from an old tab.", builderA.id as string);
  assert.match((stale as { error: string }).error, /already addressed to that Builder|changed since this page was opened/);
  // A form that never sent who it showed is treated as showing nobody.
  const blind = await attribute(projectId, row.id, builderA.id as string, "No idea who it names right now.");
  assert.match((blind as { error: string }).error, /changed since this page was opened/);
  assert.equal((await termsRows(projectId))[0].talent_user_id, builderB.id);
  const { rows: audit } = await pool.query(
    `SELECT 1 FROM audit_log_entries WHERE resource_id = $1 AND action = 'contract.terms_attributed'`,
    [projectId],
  );
  assert.equal(audit.length, 1, "only the one re-address is on the record");

  const decided = await compose();
  await setRoster(decided, [builderA.id, builderB.id]);
  assert.deepEqual(await decide(builderA, decided, "accept", 1), { ok: true, state: "accepted" });
  const [d] = await termsRows(decided);
  const res = await attribute(decided, d.id, builderB.id as string, "Rewriting who accepted it.", builderA.id as string);
  assert.equal(res.ok, false, "a decided row is history");
  assert.equal((await termsRows(decided))[0].talent_user_id, builderA.id);
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [decided]);
  const res2 = await attribute(decided, d.id, builderA.id as string, "Filling in history after the fact.");
  assert.equal(res2.ok, false, "a decided row is history, named or not");
  assert.equal((await termsRows(decided))[0].talent_user_id, null);
});

test("the migration addresses legacy rows by who decided them, else by a roster of one, once", async () => {
  const single = await compose();
  const shared = await compose();
  const stale = await compose();
  // Accepted by A; B has since replaced A, so the roster is B alone.
  const replaced = await compose();
  assert.deepEqual(await decide(builderA, replaced, "accept", 1), { ok: true, state: "accepted" });
  await setRoster(replaced, [builderB.id]);
  // Declined by a Builder whose account has gone (SET NULL): the
  // roster of one is all there is to go on.
  const orphaned = await compose();
  assert.deepEqual(await decide(builderA, orphaned, "decline", 1), { ok: true, state: "declined" });
  await pool.query(`UPDATE engagement_terms SET decided_by_user_id = NULL WHERE project_id = $1`, [orphaned]);
  // Accepted by A on a roster that is now shared.
  const decidedShared = await compose();
  assert.deepEqual(await decide(builderA, decidedShared, "accept", 1), { ok: true, state: "accepted" });
  await setRoster(decidedShared, [builderA.id, builderB.id]);
  // Accepted by A, then superseded by a later amendment; B is on the
  // roster alone now. The row still says who decided it.
  const supersededDecided = await compose();
  assert.deepEqual(await decide(builderA, supersededDecided, "accept", 1), { ok: true, state: "accepted" });
  await pool.query(`UPDATE engagement_terms SET status = 'superseded' WHERE project_id = $1`, [supersededDecided]);
  await setRoster(supersededDecided, [builderB.id]);

  await setRoster(shared, [builderA.id, builderB.id]);
  await setRoster(stale, [`gone_${run}`]);
  const mine = [single, shared, stale, replaced, orphaned, decidedShared, supersededDecided];
  await pool.query(
    `UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = ANY($1)`,
    [mine],
  );

  const sql = readFileSync("drizzle/0068_engagement_terms_talent.sql", "utf8");
  const backfill = sql.slice(sql.indexOf("UPDATE"));

  // The backfill touches every engagement_terms row, and other test
  // files share this database and run at the same time. So it runs on
  // its own connection inside a transaction that is rolled back, and
  // everything is asserted before the rollback: nothing outside this
  // test's rows is ever changed.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: others } = await client.query(
      `SELECT id, talent_user_id FROM engagement_terms WHERE NOT (project_id = ANY($1)) ORDER BY id`,
      [mine],
    );
    await client.query(backfill);
    await client.query(backfill); // idempotent

    const talentOf = async (projectId: string) => {
      const { rows } = await client.query(
        `SELECT talent_user_id FROM engagement_terms WHERE project_id = $1 ORDER BY version`,
        [projectId],
      );
      return rows[0].talent_user_id;
    };
    assert.equal(await talentOf(single), builderA.id);
    assert.equal(await talentOf(shared), null, "two on the roster: unknowable");
    assert.equal(await talentOf(stale), null, "a stale id does not break the FK");
    assert.equal(await talentOf(replaced), builderA.id, "decided by A, not the roster's B");
    assert.equal(await talentOf(orphaned), builderA.id, "no decider left: the roster of one");
    assert.equal(await talentOf(decidedShared), builderA.id, "decided by A on a shared roster");
    assert.equal(await talentOf(supersededDecided), builderA.id, "decided by A, later superseded");

    // Rows that are not this test's are only ever filled in, never
    // changed, and the rollback below puts even those back.
    const { rows: othersAfter } = await client.query(
      `SELECT id, talent_user_id FROM engagement_terms WHERE NOT (project_id = ANY($1)) ORDER BY id`,
      [mine],
    );
    const before = new Map(others.map((r) => [r.id, r.talent_user_id]));
    for (const r of othersAfter) {
      const was = before.get(r.id);
      if (was !== null && was !== undefined) assert.equal(r.talent_user_id, was, r.id);
    }
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }

  // Rolled back: this test's rows are as it left them.
  for (const projectId of mine) {
    assert.equal((await termsRows(projectId))[0].talent_user_id, null, projectId);
  }
});

test("0070 re-addresses pending rows from the record, never from the roster, and never blanks one, once", async () => {
  // A accepted; an amendment to A was given to B by the old roster rule
  // after B replaced A. The compose entry and A's acceptance both say A.
  const replaced = await compose({ ceiling: 40 });
  assert.deepEqual(await decide(builderA, replaced, "accept", 1), { ok: true, state: "accepted" });
  assert.equal((await save(replaced, { engagementCeilingHours: 60 })).ok, true);
  await setRoster(replaced, [builderB.id]);
  await pool.query(
    `UPDATE engagement_terms SET talent_user_id = $2 WHERE project_id = $1 AND version = 2`,
    [replaced, builderB.id],
  );
  // A first offer that names nobody: the compose entry says A.
  const unnamed = await compose();
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [unnamed]);
  await setRoster(unnamed, [builderB.id]);
  // No compose entry, but A decided the earlier version.
  const decidedOnly = await compose({ ceiling: 40 });
  assert.deepEqual(await decide(builderA, decidedOnly, "accept", 1), { ok: true, state: "accepted" });
  assert.equal((await save(decidedOnly, { engagementCeilingHours: 60 })).ok, true);
  // No record at all, and the old rule had given it to the roster's B.
  const noRecord = await compose();
  await setRoster(noRecord, [builderB.id]);
  await pool.query(`UPDATE engagement_terms SET talent_user_id = $2 WHERE project_id = $1`, [noRecord, builderB.id]);
  // The records disagree: composed for A, an earlier version decided by B.
  const conflict = await compose({ ceiling: 40 });
  assert.deepEqual(await decide(builderA, conflict, "accept", 1), { ok: true, state: "accepted" });
  assert.equal((await save(conflict, { engagementCeilingHours: 60 })).ok, true);
  await pool.query(
    `UPDATE engagement_terms SET decided_by_user_id = $2 WHERE project_id = $1 AND version = 1`,
    [conflict, builderB.id],
  );
  // The review of PR 369: composeEngagement writes the terms inside its
  // transaction and the compose entry after it, so a row can name the
  // right Builder with no compose entry. It must not be blanked.
  const vouchless = await compose();
  await setRoster(vouchless, [builderA.id, builderB.id]);
  // Blank, and nothing on record to fill it: stays blank, for an admin.
  const blankNoRecord = await compose();
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [blankNoRecord]);
  await setRoster(blankNoRecord, [builderB.id]);
  // The compose entry names somebody who is no longer a user: the row
  // keeps the name it has rather than losing it.
  const staleRecord = await compose();
  // Written by the code since 0068: already right, left alone.
  const current = await compose();
  await setRoster(current, [builderA.id, builderB.id]);
  // A decided row is history, even one the old rule attributed wrongly.
  const history = await compose();
  assert.deepEqual(await decide(builderA, history, "accept", 1), { ok: true, state: "accepted" });
  await pool.query(`UPDATE engagement_terms SET talent_user_id = $2 WHERE project_id = $1`, [history, builderB.id]);

  // The compose entries for these are removed, as for an engagement
  // whose audit write failed. Restored below.
  const { rows: removed } = await pool.query(
    `DELETE FROM audit_log_entries WHERE resource_id = ANY($1) AND before = '{}'::jsonb RETURNING *`,
    [[decidedOnly, noRecord, vouchless, blankNoRecord]],
  );
  assert.equal(removed.length, 4);

  const mine = [replaced, unnamed, decidedOnly, noRecord, conflict, vouchless, blankNoRecord, staleRecord, current, history];
  const sql = readFileSync("drizzle/0070_engagement_terms_addressee_from_record.sql", "utf8");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Inside the transaction, so the rollback puts the entry back.
    const stale = await client.query(
      `UPDATE audit_log_entries SET after = jsonb_set(after, '{talentUserId}', to_jsonb($2::text))
        WHERE resource_id = $1 AND before = '{}'::jsonb`,
      [staleRecord, `gone_${run}`],
    );
    assert.equal(stale.rowCount, 1);
    await client.query(sql);
    await client.query(sql); // idempotent
    const at = async (projectId: string, version: number) => {
      const { rows } = await client.query(
        `SELECT talent_user_id, status FROM engagement_terms WHERE project_id = $1 AND version = $2`,
        [projectId, version],
      );
      return rows[0].talent_user_id;
    };
    assert.equal(await at(replaced, 2), builderA.id, "back to A, not the roster's B");
    assert.equal(await at(unnamed, 1), builderA.id, "the compose entry says A");
    assert.equal(await at(decidedOnly, 2), builderA.id, "A decided the version before");
    assert.equal(await at(noRecord, 1), builderB.id, "no record: left as it is, never blanked");
    assert.equal(await at(conflict, 2), builderA.id, "records disagree: left as it is, never blanked");
    assert.equal(await at(vouchless, 1), builderA.id, "the right Builder with no compose entry keeps the terms");
    assert.equal(await at(blankNoRecord, 1), null, "blank with nothing on record: stays blank, not the roster's B");
    assert.equal(await at(staleRecord, 1), builderA.id, "a record naming a gone user blanks nothing");
    assert.equal(await at(current, 1), builderA.id, "written by the code: unchanged");
    assert.equal(await at(history, 1), builderB.id, "a decided row is history: untouched");
    // Only pending rows ever change.
    const { rows: decidedChanged } = await client.query(
      `SELECT count(*)::int AS n FROM engagement_terms
        WHERE project_id = ANY($1) AND status <> 'pending' AND version = 1 AND project_id <> $2
          AND talent_user_id IS DISTINCT FROM $3`,
      [mine, history, builderA.id],
    );
    assert.equal(decidedChanged[0].n, 0);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
  for (const r of removed) {
    await pool.query(
      `INSERT INTO audit_log_entries (id, actor_user_id, actor_role_snapshot, action, resource_kind, resource_id, before, after, ip_hint, session_hint, reason, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [r.id, r.actor_user_id, r.actor_role_snapshot, r.action, r.resource_kind, r.resource_id, r.before, r.after, r.ip_hint, r.session_hint, r.reason, r.created_at],
    );
  }
});
