/**
 * Runs the test suites. `node scripts/run-tests.mjs unit|integration`.
 *
 * Unit: every *.test.ts under src/. Integration: every *.test.ts
 * under tests/integration/, against TEST_DATABASE_URL.
 *
 * Files are found by walking the tree in Node, not by a shell glob:
 * cmd.exe does not expand globs, and a glob that silently matches
 * nothing is how check-fixture-usage once passed while checking
 * nothing. For the same reason, finding zero test files is a failure,
 * and so is running integration without a database.
 */
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";

const suite = process.argv[2];
const roots = { unit: ["src"], integration: ["tests/integration"] }[suite];
if (!roots) {
  console.error("usage: node scripts/run-tests.mjs unit|integration");
  process.exit(2);
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") out.push(...(await walk(path)));
    } else if (entry.name.endsWith(".test.ts")) {
      out.push(relative(process.cwd(), path));
    }
  }
  return out;
}

const files = (await Promise.all(roots.map(walk))).flat().sort();
if (files.length === 0) {
  console.error(`✗ no ${suite} test files found under ${roots.join(", ")}. Refusing to report a clean run.`);
  process.exit(1);
}
if (suite === "integration" && !process.env.TEST_DATABASE_URL) {
  console.error("✗ TEST_DATABASE_URL is not set. Point it at a throwaway database that scripts/migrate.mjs has run against.");
  process.exit(1);
}

const args = ["--import", "tsx", "--test"];
// The integration suite stubs next/headers, the admin session, email
// and Documenso uploads with node:test module mocks.
if (suite === "integration") args.splice(2, 0, "--experimental-test-module-mocks");
const result = spawnSync(process.execPath, [...args, ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
