/**
 * Collected revenue and hourly margin totals (settlement money path).
 * Imports the real module; see collection-math.ts for the rules.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  collectedRevenueCents,
  confirmAgainstTimesheet,
  hoursBilledFor,
  marginTotals,
  type BilledInvoice,
} from "./collection-math";

const BUILDER = "u_builder";

test("Builder invoices are not collected revenue: $8,500 internal + $10,000 client is $10,000", () => {
  const cents = collectedRevenueCents([
    { direction: "talent_to_coop", status: "received", paidAmount: "8500.00" },
    { direction: "coop_to_client", status: "received", paidAmount: "10000.00" },
  ]);
  assert.equal(cents, 1_000_000);
});

test("a retroactive receipt counts as a client payment", () => {
  assert.equal(
    collectedRevenueCents([
      { direction: "retroactive_receipt", status: "received", paidAmount: "2400.00" },
    ]),
    240_000,
  );
});

test("partial receipts, drafts, issued and void invoices do not count", () => {
  assert.equal(
    collectedRevenueCents([
      { direction: "coop_to_client", status: "partially_received", paidAmount: "4000.00" },
      { direction: "coop_to_client", status: "issued", paidAmount: "0.00" },
      { direction: "coop_to_client", status: "draft", paidAmount: "0.00" },
      { direction: "coop_to_client", status: "void", paidAmount: "500.00" },
      { direction: "marketplace_receipt", status: "received", paidAmount: "99.00" },
    ]),
    0,
  );
});

test("revenue is what was paid, summed in cents without float drift", () => {
  const rows = Array.from({ length: 10 }, () => ({
    direction: "coop_to_client",
    status: "received",
    paidAmount: "0.10",
  }));
  assert.equal(collectedRevenueCents(rows), 100);
});

const hourLine = (units: string, extra: Record<string, unknown> = {}) => ({
  description: "Design services",
  amount: "0",
  builderUserId: BUILDER,
  units,
  unitLabel: "hours",
  ...extra,
});
const paid = (number: string, lineItems: BilledInvoice["lineItems"]): BilledInvoice => ({
  number,
  direction: "coop_to_client",
  status: "received",
  lineItems,
});

test("hours come from the paid client lines for this Builder", () => {
  const r = hoursBilledFor(
    [
      paid("FM-1", [hourLine("12.5"), { description: "Card fee", isProcessingFee: true }]),
      paid("FM-2", [hourLine("27.5")]),
      // Unpaid and Builder-side rows are not hours billed to the client.
      { number: "FM-3", direction: "coop_to_client", status: "issued", lineItems: [hourLine("100")] },
      { number: "IN-1", direction: "talent_to_coop", status: "received", lineItems: [hourLine("100")] },
    ],
    BUILDER,
  );
  assert.deepEqual(r, { ok: true, hours: 40 });
});

test("a free-text line refuses instead of counting as zero hours", () => {
  const r = hoursBilledFor(
    [paid("FM-9", [{ description: "Ozy Design Services $65/hr", amount: "2600.00" }])],
    BUILDER,
  );
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /FM-9 line 1/);
});

test("a line for this Builder in another unit refuses", () => {
  const r = hoursBilledFor([paid("FM-4", [hourLine("3", { unitLabel: "deliverables" })])], BUILDER);
  assert.equal(r.ok, false);
});

test("a line for this Builder with no usable quantity refuses", () => {
  assert.equal(hoursBilledFor([paid("FM-5", [hourLine("0")])], BUILDER).ok, false);
});

test("a line naming another Builder is skipped", () => {
  const r = hoursBilledFor(
    [paid("FM-6", [hourLine("10"), hourLine("5", { builderUserId: "u_other" })])],
    BUILDER,
  );
  assert.deepEqual(r, { ok: true, hours: 10 });
});

test("hours entered with no Builder named refuse rather than go uncounted", () => {
  const r = hoursBilledFor(
    [
      paid("FM-7", [
        hourLine("10"),
        { description: "Design services", amount: "590.00", builderUserId: null, units: "10", unitLabel: "units" },
      ]),
    ],
    BUILDER,
  );
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /FM-7 line 2 .* does not name the Builder/);
});

test("a generated client invoice (contributor billing and network fee lines) refuses", () => {
  const r = hoursBilledFor(
    [
      paid("FM-8", [
        { description: "Contributor billing (FM-INT-1)", amount: "8500.00" },
        { description: "Network fee (15%)", amount: "1500.00" },
      ]),
    ],
    BUILDER,
  );
  assert.equal(r.ok, false);
});

test("nothing paid yet refuses rather than reconciling zero hours", () => {
  assert.equal(hoursBilledFor([], BUILDER).ok, false);
});

test("hourly margin is the per-hour amount times the billed hours", () => {
  const t = marginTotals({
    basis: "hourly",
    baseAmount: "30",
    bonusAmount: "20",
    hoursBilled: { ok: true, hours: 40 },
  });
  assert.deepEqual(t, { ok: true, basis: "hourly", hours: 40, baseCents: 120_000, bonusCents: 80_000 });
});

test("hourly margin passes a refusal through, never a zero", () => {
  const t = marginTotals({
    basis: "hourly",
    baseAmount: "30",
    bonusAmount: "20",
    hoursBilled: { ok: false, reason: "free text" },
  });
  assert.deepEqual(t, { ok: false, reason: "free text" });
  assert.equal(marginTotals({ basis: "hourly", baseAmount: "30", bonusAmount: "20" }).ok, false);
});

test("fixed and legacy contracts already store totals", () => {
  assert.deepEqual(marginTotals({ basis: "fixed", baseAmount: "1500", bonusAmount: "250.50" }), {
    ok: true,
    basis: "fixed",
    hours: null,
    baseCents: 150_000,
    bonusCents: 25_050,
  });
  assert.equal((marginTotals({ basis: null, baseAmount: "900", bonusAmount: null }) as { baseCents: number }).baseCents, 90_000);
});

// ── billed hours held against the timesheet (decision 3) ─────────

test("paid hours backed by the issued timesheet stand unchanged", () => {
  const r = confirmAgainstTimesheet({ ok: true, hours: 40 }, { totalHours: "40.00" }, 40);
  assert.deepEqual(r, { ok: true, hours: 40 });
});

test("fewer paid hours than the sheet records stand: only paid hours earn margin", () => {
  const r = confirmAgainstTimesheet({ ok: true, hours: 25 }, { totalHours: "40.00" }, 40);
  assert.deepEqual(r, { ok: true, hours: 25 });
});

test("no issued timesheet refuses, naming the hours that could not be checked", () => {
  const r = confirmAgainstTimesheet({ ok: true, hours: 40 }, null, 40);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /40 hours.*no timesheet has been issued/);
});

test("more paid hours than the issued timesheet refuses, naming both figures", () => {
  const r = confirmAgainstTimesheet({ ok: true, hours: 42.5 }, { totalHours: "40.25" }, 50);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /42\.5 hours.*records 40\.25 hours/);
});

test("a cent of rounding is not drift", () => {
  const r = confirmAgainstTimesheet({ ok: true, hours: 14.25 }, { totalHours: 14.25 }, 14.25);
  assert.deepEqual(r, { ok: true, hours: 14.25 });
});

test("an earlier refusal passes through untouched", () => {
  const refused = { ok: false as const, reason: "FM-1 line 1 does not name the Builder" };
  assert.deepEqual(confirmAgainstTimesheet(refused, null, 0), refused);
});

test("hours the sheet covers but this Builder never logged refuse: the sheet counts everyone's time", () => {
  const r = confirmAgainstTimesheet({ ok: true, hours: 40 }, { totalHours: "40.00" }, 30);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /bill this Builder 40 hours, but only 30 hours/);
});

test("a line an admin recorded as not hours is skipped, not refused", () => {
  const r = hoursBilledFor(
    [paid("FM-6", [hourLine("12"), { description: "Network fee (15%)", amount: "300.00", notHours: true }])],
    BUILDER,
  );
  assert.deepEqual(r, { ok: true, hours: 12 });
});

test("the refusal for an unattributed line says where to fix it", () => {
  const r = hoursBilledFor([paid("FM-7", [{ description: "Contributor billing", amount: "900.00" }])], BUILDER);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /Record its hours, or that it bills none, on the contract ledger/);
});
