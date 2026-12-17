/**
 * Run a migration's own SQL against this test's rows and nobody else's.
 *
 * The integration files share one database and `node --test` runs them
 * in parallel. A backfill reads and writes every row of the table it
 * names, so running one with `pool.query(sql)` reaches into the rows
 * other files are using at that moment:
 *
 *  - 0063's INSERT ... SELECT FROM "projects" read projects another
 *    file then deleted, and the insert failed on
 *    engagement_terms_project_id_fkey (main, run 50148479286). When it
 *    won the race instead, it left a terms row on that file's project,
 *    which then refused its own cleanup delete.
 *  - 0065 waived the SOW gate on any running contract in the database,
 *    0067 dated any agreement with a completion entry, and 0064 priced
 *    any terms row with no client rate. Each is permanent.
 *
 * So the SQL runs unchanged, on its own connection, inside a
 * transaction in which each table named in `scope` is shadowed by a
 * temporary view over the given ids. An unqualified "projects" in the
 * migration resolves to the view, because the session's temporary
 * schema is searched before public. Inserts and foreign keys still go
 * to the real tables. The views are dropped and the transaction
 * committed, so the app's own connections see the result afterwards.
 *
 * Fails closed: if a name does not resolve to the temporary view (a
 * search_path that lists pg_temp later, say), it throws before any
 * migration SQL runs, rather than running it against everything.
 */
import type { Pool, PoolClient } from "pg";

export async function withMigrationScopedTo<T>(
  pool: Pool,
  scope: Record<string, string[]>,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const tables = Object.keys(scope);
  if (tables.length === 0) throw new Error("withMigrationScopedTo: nothing to scope to");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const table of tables) {
      const ids = scope[table];
      if (ids.length === 0) throw new Error(`withMigrationScopedTo: no ${table} ids`);
      const name = client.escapeIdentifier(table);
      const list = ids.map((id) => client.escapeLiteral(id)).join(", ");
      await client.query(
        `CREATE TEMP VIEW ${name} AS SELECT * FROM public.${name} WHERE "id" IN (${list})`,
      );
      const { rows } = await client.query(
        `SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.oid = to_regclass($1)`,
        [name],
      );
      if (!String(rows[0]?.nspname ?? "").startsWith("pg_temp")) {
        throw new Error(`withMigrationScopedTo: ${table} resolves to ${rows[0]?.nspname}, not the temporary view`);
      }
    }
    const result = await run(client);
    for (const table of tables) await client.query(`DROP VIEW pg_temp.${client.escapeIdentifier(table)}`);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
