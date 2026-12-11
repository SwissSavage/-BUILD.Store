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

// ── rows from before 0068 ────────────────────────────────────────
test("a legacy row with no Builder on a shared roster fails closed, until the roster is one", async () => {
  const projectId = await compose();
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [
    projectId,
  ]);
  await setRoster(projectId, [builderA.id, builderB.id]);

  for (const who of [builderA, builderB]) {
    for (const decision of ["accept", "decline"] as const) {
      const res = await decide(who, projectId, decision, 1);
      assert.equal(res.ok, false);
      assert.match((res as { error: string }).error, /leaving only that Builder on the engagement/);
    }
  }
  assert.ok(!(await waitingOn(builderA)).includes(projectId));
  assert.ok(!(await waitingOn(builderB)).includes(projectId));

  // The admin takes B off: the one-person roster rule applies, A can
  // decide, and the row records A from then on.
  await setRoster(projectId, [builderA.id]);
  assert.equal((await decide(builderB, projectId, "accept", 1)).ok, false);
  assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
  const [row] = await termsRows(projectId);
  assert.equal(row.talent_user_id, builderA.id);
});

test("an amendment to a legacy row is addressed by the roster of one, recorded, and sent", async () => {
  const projectId = await compose({ ceiling: 40 });
  assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
  // As a row from before 0068 the backfill could not attribute.
  await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [projectId]);

  const saved = await save(projectId, { engagementCeilingHours: 60 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const rows = await termsRows(projectId);
  assert.deepEqual(rows.map((r) => r.status), ["accepted", "pending"]);
  assert.equal(rows[1].talent_user_id, builderA.id, "the new version names the one Builder");

  const { rows: notes } = await pool.query(
    `SELECT user_id FROM notifications WHERE href = $1 AND title LIKE 'Amended terms:%'`,
    [`/projects/${projectId}/review`],
  );
  assert.deepEqual(notes.map((n) => n.user_id), [builderA.id], "the amendment reaches A");
  assert.ok((await waitingOn(builderA)).includes(projectId));
});

test("an amendment to a legacy row on a shared roster is refused, with what to do, and writes nothing", async () => {
  for (const acceptFirst of [true, false]) {
    const projectId = await compose({ ceiling: 40 });
    if (acceptFirst) {
      assert.deepEqual(await decide(builderA, projectId, "accept", 1), { ok: true, state: "accepted" });
    }
    await pool.query(`UPDATE engagement_terms SET talent_user_id = NULL WHERE project_id = $1`, [projectId]);
    await setRoster(projectId, [builderA.id, builderB.id]);
    const before = await projectRow(projectId);
    const termsBefore = await termsRows(projectId);

    const res = await save(projectId, {
      engagementCeilingHours: 60,
      title: `Launch site renamed [${run}]`,
    });
    assert.equal(res.ok, false, JSON.stringify(res));
    const error = (res as { error: string }).error;
    assert.match(error, /do not name the Builder/);
    assert.match(error, /Leave only that Builder on the engagement/);
    assert.match(error, /compose new terms/);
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
