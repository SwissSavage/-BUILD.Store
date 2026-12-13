/**
 * What a contract has collected from its client, and what an hourly
 * engagement's per-hour amounts come to in total.
 *
 * Pure. No database, so the unit tests import this file itself.
 * `collected-revenue.ts` and `margin-totals.ts` read the rows and call
 * these.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11, settlement money path)
 *
 * collectedRevenue was the sum of every invoice on the contract with
 * status "received", whatever its direction. Builders' own invoices to
 * the cooperative (talent_to_coop) are marked received when approved,
 * and the client invoice cannot be generated until they are, so on the
 * canonical flow they were always counted. $8,500 of Builder invoices
 * and a $10,000 client invoice settled as $18,500.
 *
 * Jamar: "Filtering to coop_to_client and retroactive_receipt fixes 1
 * and 2 together." A retroactive receipt is a client payment like any
 * other once direction is filtered, and hasValidPayoutDocument already
 * accepts one as the document that authorizes settlement.
 *
 * "Revenue wants paidAmount and no voids." Only fully received
 * invoices count. Settlement is one-shot per contract, so counting a
 * partial payment would settle a fraction and lock the contract; that
 * waits for the PR that settles the delta.
 *
 * Hourly engagements store talentBaseAmount and talentBonusAmount per
 * hour (engagement-actions, clientRate x 0.85), and bonus release read
 * them as whole-contract figures. The hours come from the paid client
 * invoice lines for that Builder. Lines carry units, unitLabel and
 * builderUserId only since the October billing work, and a free-text
 * line has none of them, so a line that cannot say whose hours it
 * bills, or how many, refuses the total rather than counting as zero.
 *
 * WHY (2026-12-13, docs/handoff-settlement-money.md, decision 3)
 *
 * Jamar: hours "originate in the timesheet and reach reconciliation
 * through the invoice generated from it. Reconcile on billed-and-paid
 * hours." Margin is earned on hours the client paid for, so the count
 * stays the paid invoice lines. What changes is that those hours must
 * be backed by the timesheet: "Refuse rather than reconcile when hours
 * cannot be established."
 *
 * Invoice lines are typed on the ledger, not generated from the sheet
 * (nothing reads a timesheet into an invoice as of this change), so a
 * line can say more hours than were ever logged and nobody would see
 * it. That is the drift Jamar named. confirmAgainstTimesheet holds the
 * paid hours against the latest issued timesheet, the version the
 * client was shown, and refuses when there is none or when the paid
 * hours are more than it records. Fewer paid hours than the sheet is
 * normal: the rest is billed and not yet paid, and earns nothing yet.
 *
 * Applied where money goes out (both bonus releases, the settle page,
 * /admin/reserve), not at the reserve credit on collection. The credit
 * holds what the client paid; a credit skipped for a missing sheet
 * would never be retried, and the hold would come up short when the
 * sheet is issued later.
 * ───────────────────────────────────────────────────────────── */

/** Invoice directions that are money in from the client. */
export const CLIENT_PAYMENT_DIRECTIONS = [
  "coop_to_client",
  "retroactive_receipt",
] as const;

export function isClientPayment(direction: string | null | undefined): boolean {
  return (CLIENT_PAYMENT_DIRECTIONS as readonly string[]).includes(
    String(direction ?? ""),
  );
}

export interface CollectableInvoice {
  direction: string;
  status: string;
  paidAmount: string | number | null;
}

/**
 * Cents collected from the client: fully received client invoices and
 * retroactive receipts, at what was paid. Builder invoices, partial
 * receipts, drafts and voids do not count.
 */
export function collectedRevenueCents(rows: readonly CollectableInvoice[]): number {
  let cents = 0;
  for (const r of rows) {
    if (!isClientPayment(r.direction) || r.status !== "received") continue;
    const paid = Number(r.paidAmount ?? 0);
    if (Number.isFinite(paid) && paid > 0) cents += Math.round(paid * 100);
  }
  return cents;
}

// ── Hourly ─────────────────────────────────────────────────────

export interface BillableLine {
  description?: string | null;
  amount?: string | null;
  isProcessingFee?: boolean;
  builderUserId?: string | null;
  units?: string | null;
  unitLabel?: string | null;
  /** Recorded by an admin: this line bills no hours. */
  notHours?: boolean;
}

export interface BilledInvoice {
  number: string;
  direction: string;
  status: string;
  lineItems: readonly BillableLine[] | null;
}

export type HoursBilled =
  | { ok: true; hours: number }
  | { ok: false; reason: string };

const HOUR_LABELS = new Set(["hour", "hours", "hr", "hrs", "h"]);

function isHourLabel(label: string | null | undefined): boolean {
  return HOUR_LABELS.has(String(label ?? "").trim().toLowerCase());
}

function hasValue(v: string | null | undefined): boolean {
  return v !== null && v !== undefined && String(v).trim() !== "";
}

/**
 * Hours billed to the client for one Builder, read off the lines of
 * the fully received client invoices.
 *
 * Refuses, with a reason an admin can act on, when any received
 * client line cannot say whether it is this Builder's hours: a line
 * that names no Builder, a line for this Builder in a unit other than
 * hours, or one with no usable quantity. Also refuses when nothing has
 * been billed, since zero hours would reconcile a margin of zero.
 *
 * A line naming another Builder is not this Builder's time and is
 * skipped. The processing-fee line is skipped.
 */
export function hoursBilledFor(
  invoices: readonly BilledInvoice[],
  talentUserId: string,
): HoursBilled {
  let hours = 0;
  let paidClientInvoices = 0;
  for (const inv of invoices) {
    if (inv.direction !== "coop_to_client" && inv.direction !== "retroactive_receipt") continue;
    if (inv.status !== "received") continue;
    paidClientInvoices += 1;
    const lines = inv.lineItems ?? [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.isProcessingFee) continue;
      // An admin recorded that this line bills no hours (a fee,
      // materials). Visible on the ledger as an edit.
      if (line.notHours) continue;
      const where = `${inv.number} line ${i + 1}`;
      const builder = line.builderUserId ?? null;
      // A line that names no Builder cannot be told apart from hours:
      // a free-text line ("Ozy Design Services $65/hr"), a generated
      // "Contributor billing" line, or hours entered on the ledger with
      // the Builder left as "Not builder-specific". Skipping it would
      // reconcile the margin on fewer hours than the client paid for.
      if (!builder) {
        return {
          ok: false,
          reason: `${where} ("${(line.description ?? "").trim() || "no description"}") does not name the Builder whose hours it bills${hasValue(line.units) ? "" : " or how many hours"}, so it cannot be counted toward an hourly engagement. Record its hours, or that it bills none, on the contract ledger.`,
        };
      }
      if (builder !== talentUserId) continue;
      if (!isHourLabel(line.unitLabel)) {
        return {
          ok: false,
          reason: `${where} bills this Builder in ${line.unitLabel ? `"${line.unitLabel}"` : "no unit"}, not hours, so it cannot be counted toward an hourly engagement.`,
        };
      }
      const units = Number(line.units);
      if (!Number.isFinite(units) || units <= 0) {
        return {
          ok: false,
          reason: `${where} bills this Builder with no usable number of hours.`,
        };
      }
      hours += units;
    }
  }
  if (paidClientInvoices === 0) {
    return { ok: false, reason: "No client invoice on this contract is fully paid yet, so there are no billed hours to count." };
  }
  if (hours <= 0) {
    return { ok: false, reason: "The paid client invoices bill no hours for this Builder." };
  }
  return { ok: true, hours: Math.round(hours * 100) / 100 };
}

/** The latest issued timesheet on the engagement, or null if none. */
export interface IssuedTimesheet {
  /** Cumulative: an issued sheet carries every billable hour logged so far. */
  totalHours: string | number | null;
}

/**
 * The billed-and-paid hours, held against the timesheet they should
 * have come from. Refuses when no timesheet has been issued, or when
 * the paid invoices bill this Builder more hours than are backed.
 * Otherwise the paid hours stand unchanged.
 *
 * Backed means both: within the latest issued sheet (the version the
 * client was shown) and within this Builder's own billable logged
 * hours. The sheet is per engagement and counts everyone's time,
 * an admin's or a Builder since removed included, so on its own it
 * could vouch for hours this Builder never logged.
 */
export function confirmAgainstTimesheet(
  billed: HoursBilled,
  sheet: IssuedTimesheet | null,
  builderLoggedHours: number,
): HoursBilled {
  if (!billed.ok) return billed;
  if (!sheet) {
    return {
      ok: false,
      reason: `The paid invoices bill ${formatHourCount(billed.hours)}, but no timesheet has been issued for this engagement, so those hours cannot be checked against the work logged. Issue the timesheet from the contract ledger.`,
    };
  }
  const sheetHours = round2(Number(sheet.totalHours ?? 0) || 0);
  if (billed.hours > sheetHours + 0.001) {
    return {
      ok: false,
      reason: `The paid invoices bill ${formatHourCount(billed.hours)}, but the latest issued timesheet records ${formatHourCount(sheetHours)}. An invoice line no longer matches the timesheet; correct the line or reissue the timesheet.`,
    };
  }
  const logged = round2(Number(builderLoggedHours) || 0);
  if (billed.hours > logged + 0.001) {
    return {
      ok: false,
      reason: `The paid invoices bill this Builder ${formatHourCount(billed.hours)}, but only ${formatHourCount(logged)} of billable time is logged under their name. The rest of the timesheet is someone else's time.`,
    };
  }
  return billed;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatHourCount(hours: number): string {
  const n = Math.round(hours * 100) / 100;
  return `${n} ${n === 1 ? "hour" : "hours"}`;
}

export type MarginTotals =
  | {
      ok: true;
      basis: "hourly" | "fixed" | null;
      /** Null unless hourly. */
      hours: number | null;
      baseCents: number;
      bonusCents: number;
    }
  | { ok: false; reason: string };

/**
 * The Builder's base and bonus margin for the whole contract. Fixed
 * and legacy contracts store totals already. Hourly ones store a rate
 * per hour, multiplied here by the hours billed.
 */
export function marginTotals(input: {
  basis: string | null | undefined;
  baseAmount: string | number | null | undefined;
  bonusAmount: string | number | null | undefined;
  hoursBilled?: HoursBilled;
}): MarginTotals {
  const base = Number(input.baseAmount ?? 0) || 0;
  const bonus = Number(input.bonusAmount ?? 0) || 0;
  if (input.basis !== "hourly") {
    return {
      ok: true,
      basis: input.basis === "fixed" ? "fixed" : null,
      hours: null,
      baseCents: Math.round(base * 100),
      bonusCents: Math.round(bonus * 100),
    };
  }
  const billed = input.hoursBilled;
  if (!billed) {
    return { ok: false, reason: "Hourly engagement with no billed hours to count." };
  }
  if (!billed.ok) return billed;
  return {
    ok: true,
    basis: "hourly",
    hours: billed.hours,
    baseCents: Math.round(base * 100 * billed.hours),
    bonusCents: Math.round(bonus * 100 * billed.hours),
  };
}
