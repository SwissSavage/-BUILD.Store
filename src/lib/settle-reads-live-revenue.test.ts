/**
 * The settle action is an inline server action in a page, so no
 * integration test can import it. This holds the one line that matters
 * there (review of #364): it settles on the figure recomputed from the
 * client payments under the project lock, never on what was stored,
 * which on a contract paid before #364 can include Builder invoices.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const page = readFileSync(
  join(process.cwd(), "src/app/(app)/admin/contracts/[id]/settle/page.tsx"),
  "utf8",
);

function body(fn: string): string {
  const start = page.indexOf(`async function ${fn}(`);
  assert.ok(start >= 0, `${fn} not found in the settle page`);
  const end = page.indexOf("\n}\n", start);
  return page.slice(start, end);
}

test("settleContract settles on the recomputed figure, not the stored one", () => {
  const action = body("settleContract");
  assert.match(action, /collectedRevenueForMoney\(contractId\)/);
  assert.doesNotMatch(action, /project\.collectedRevenue/);
});

test("the settle page shows the figure summed now from client payments", () => {
  const view = body("SettlePage");
  assert.match(view, /collectedRevenueNow\(\[id\]\)/);
  assert.match(view, /const collected = Number\(live\)/);
});
