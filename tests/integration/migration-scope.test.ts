/**
 * withMigrationScopedTo (migration-scope.ts) runs a migration's own SQL
 * against the given rows and nobody else's, end to end against a real
 * Postgres.
 *
 * Each test makes a row of its own and a row standing in for another
 * file's, both matching the backfill, runs the real migration SQL
 * through the helper scoped to its own row, and checks the other row
 * is exactly as it was. Then it checks the helper refuses to run at all
 * when its view would not be what the SQL reads.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { withMigrationScopedTo } from "./migration-scope";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error("TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.");
}
const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

after(async () => {
  const mine = `%_${run}_%`;
  await pool.query(`DELETE FROM engagement_terms WHERE project_id LIKE $1`, [mine]);
  await pool.query(`DELETE FROM projects WHERE id LIKE $1`, [mine]);
  await pool.end();
});

/** An accepted engagement with no terms row: what 0063 backfills, and a running contract: what 0065 waives. */
async function legacyEngagement() {
  const projectId = id("p");
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           is_rfp, engagement_state, engagement_basis, engagement_rate,
                           engagement_ceiling_hours, talent_base_amount, created_at, updated_at)
     VALUES ($1, $1, 'legacy', 'creative-media', 0, 'in_progress', 'Northwind', 'contract',
             false, 'accepted', 'hourly', 70, 30, 50, now(), now())`,
    [projectId],
  );
  return projectId;
}

const terms = async (projectId: string) =>
  (await pool.query(`SELECT * FROM engagement_terms WHERE project_id = $1`, [projectId])).rows;
const project = async (projectId: string) =>
  (await pool.query(`SELECT * FROM projects WHERE id = $1`, [projectId])).rows[0];

test("0063 run through the helper gives terms to its own project and not to another file's", async () => {
  const mine = await legacyEngagement();
  const theirs = await legacyEngagement();
  const sql = readFileSync("drizzle/0063_engagement_terms.sql", "utf8");
  const insert = sql.slice(sql.indexOf("INSERT INTO"));

  await withMigrationScopedTo(pool, { projects: [mine] }, (client) => client.query(insert));

  assert.equal((await terms(mine)).length, 1, "the scoped project is backfilled");
  assert.deepEqual(await terms(theirs), [], "another file's project is not touched");
});

test("0065 run through the helper waives its own contract and not another file's", async () => {
  const mine = await legacyEngagement();
  const theirs = await legacyEngagement();
  const sql = readFileSync("drizzle/0065_sow_gate_and_filing.sql", "utf8");
  const start = sql.indexOf('UPDATE "projects" p');
  const backfill = sql.slice(start, sql.indexOf(");", start) + 2);
  const before = await project(theirs);

  await withMigrationScopedTo(pool, { projects: [mine] }, (client) => client.query(backfill));

  assert.ok((await project(mine)).sow_waived_at, "the scoped contract is waived");
  assert.deepEqual(await project(theirs), before, "another file's contract is exactly as it was");
});

test("the helper refuses to run the SQL when its view is not what the SQL would read", async () => {
  const mine = await legacyEngagement();
  // A session that searches public before its temporary schema would
  // read the real table through an unqualified name.
  const publicFirst = new Pool({ connectionString: url, options: "-c search_path=public,pg_temp" });
  let ran = false;
  try {
    await assert.rejects(
      withMigrationScopedTo(publicFirst, { projects: [mine] }, async () => {
        ran = true;
      }),
      /resolves to public, not the temporary view/,
    );
  } finally {
    await publicFirst.end();
  }
  assert.equal(ran, false, "no migration SQL ran");
});

test("the helper refuses an empty scope rather than scoping to nothing or everything", async () => {
  await assert.rejects(withMigrationScopedTo(pool, {}, async () => {}), /nothing to scope to/);
  await assert.rejects(withMigrationScopedTo(pool, { projects: [] }, async () => {}), /no projects ids/);
});
