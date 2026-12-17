/**
 * The list of hourly contracts credited at one hour, for Jamar to read
 * before anything is corrected.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-13, docs/handoff-settlement-money.md, "Old contracts
 * credited at one hour")
 *
 * On an hourly engagement talentBonusAmount is the margin PER HOUR.
 * Before 0066 the reserve was credited that per-hour figure once per
 * contract, and both bonus releases read it as the whole margin, so a
 * 40-hour contract held, and paid out, one hour of margin.
 *
 * Jamar: "correct them, but show me the list first. I can see
 * production and you can't, and I'd rather look at what we're touching
 * before correcting entries on live money." And from the handoff:
 * "Produce the list first ... the correcting entries should be written
 * against a known set with an audit entry each, not swept."
 *
 * So this writes nothing. It runs inside a READ ONLY transaction, which
 * Postgres enforces, and rolls it back. It lists the hourly contracts
 * still carrying the one-hour credit (invoice_collection, no source
 * invoice) whose bonus has not gone out. For each: the old credit, the
 * hours on every paid client invoice (the same rule the app now uses,
 * collection-math.ts), the timesheet beside them, the correct held
 * amount, and the entries a correction would write. Or the reason it
 * cannot be computed yet.
 *
 * A contract whose bonus has already been released or decided is left
 * out. Nothing is paid on top of a released bonus. Jamar, 2026-12-13:
 * "No one is owed a bonus." A bonus is earned through the reviews, not
 * a debt, so a released one is finished.
 *
 * Peer coverage counts as the bonus going out, even when the margin went
 * to whoever covered the work and none of it to the Builder. Jamar,
 * 2026-12-15, asked whether a contract whose margin went entirely to
 * peer coverage should still be listed: yes, it counts as released. So
 * any peer_coverage debit keeps a contract off the list, the same as a
 * bonus_release debit.
 * ─────────────────────────────────────────────────────────────
 *
 * Read-only. Safe to run against production. Run it from a checkout,
 * not the container: the image ships only migrate.mjs. DATABASE_URL is
 * production's, from Dokploy.
 *
 *   DATABASE_URL=... npm run report:one-hour-credits
 *   DATABASE_URL=... npm run report:one-hour-credits -- --json
 */
import { Pool, type PoolClient } from "pg";
import { pathToFileURL } from "node:url";
import {
  confirmAgainstTimesheet,
  hoursBilledFor,
  type BillableLine,
  type BilledInvoice,
} from "../src/lib/collection-math";

const CLIENT_DIRECTIONS = ["coop_to_client", "retroactive_receipt"];

type Money = number; // cents

interface InvoiceHours {
  invoiceId: string;
  number: string;
  paidAmount: string;
  hours: number | null;
  reason: string | null;
  alreadyCreditedCents: Money | null;
  proposedCreditCents: Money | null;
}

interface HoldCorrection {
  contractId: string;
  title: string;
  builder: string | null;
  perHourBonus: string;
  legacyCreditCents: Money;
  legacyCreditIds: string[];
  invoices: InvoiceHours[];
  paidHours: number | null;
  timesheetHours: number | null;
  builderLoggedHours: number;
  timesheetNote: string | null;
  correctHeldCents: Money | null;
  currentBalanceCents: Money;
  differenceCents: Money | null;
  cannotCompute: string | null;
}

const cents = (v: string | number | null | undefined): Money =>
  Math.round((Number(v ?? 0) || 0) * 100);
const usd = (c: Money | null): string =>
  c === null ? "n/a" : `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toFixed(2)}`;

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const json = process.argv.includes("--json");

  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    // Enforced by Postgres: any write in here fails.
    await client.query("BEGIN TRANSACTION READ ONLY");
    const report = await build(client);
    await client.query("ROLLBACK");
    process.stdout.write(json ? JSON.stringify(report, null, 2) + "\n" : render(report));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

export async function build(db: PoolClient) {
  // The guarantee that this writes nothing lives here, not only in
  // main(): whoever calls build() gets a refusal unless Postgres is
  // already enforcing read-only. A guard has to fail closed.
  const ro = await db.query<{ transaction_read_only: string }>("SHOW transaction_read_only");
  if (ro.rows[0]?.transaction_read_only !== "on") {
    throw new Error("The one-hour report runs only inside a READ ONLY transaction.");
  }

  const contracts = await db.query(`
    SELECT p.id, p.title, p.talent_bonus_amount, p.assigned_member_ids,
           p.bonus_decision
      FROM projects p
     WHERE p.engagement_basis = 'hourly'
       AND COALESCE(p.talent_bonus_amount, 0) > 0
     ORDER BY p.title`);

  const names = new Map<string, string>(
    (await db.query(`SELECT id, first_name, last_name FROM users`)).rows.map((u) => [
      u.id,
      `${u.first_name ?? ""} ${(u.last_name ?? "").slice(0, 1)}${u.last_name ? "." : ""}`.trim(),
    ]),
  );

  const holds: HoldCorrection[] = [];

  for (const p of contracts.rows) {
    const ledger = (
      await db.query(
        `SELECT id, amount, direction, credit_reason, debit_reason, recipient_id,
                source_invoice_id, created_at
           FROM reserve_pool_ledger WHERE project_id = $1 ORDER BY created_at`,
        [p.id],
      )
    ).rows;
    const legacy = ledger.filter(
      (r) => r.direction === "credit" && r.credit_reason === "invoice_collection" && !r.source_invoice_id,
    );

    // A release with no date predates the columns that record it.
    // The bonus has gone out, by graduated release or by decision:
    // finished, and not on this list.
    const released =
      ledger.some(
        (r) => r.direction === "debit" && (r.debit_reason === "bonus_release" || r.debit_reason === "peer_coverage"),
      ) || (p.bonus_decision && p.bonus_decision !== "pending");
    if (legacy.length === 0 || released) continue;

    const members: string[] = (p.assigned_member_ids ?? []).filter(Boolean);
    const builder = members.length === 1 ? members[0] : null;

    const invRows = (
      await db.query(
        `SELECT id, number, direction, status, paid_amount, line_items
           FROM invoices
          WHERE contract_id = $1 AND direction = ANY($2) AND status = 'received'
          ORDER BY issued_at NULLS LAST, number`,
        [p.id, CLIENT_DIRECTIONS],
      )
    ).rows;
    const asBilled = (r: (typeof invRows)[number]): BilledInvoice => ({
      number: r.number,
      direction: r.direction,
      status: r.status,
      lineItems: (r.line_items ?? []) as BillableLine[],
    });

    const multi = builder
      ? null
      : `An hourly engagement bills one Builder, and this one has ${members.length} assigned, so the hours cannot be attributed.`;
    const whole = builder ? hoursBilledFor(invRows.map(asBilled), builder) : null;
    const paidHours = whole && whole.ok ? whole.hours : null;
    const wholeReason = multi ?? (whole && !whole.ok ? whole.reason : null);

    const sheet = (
      await db.query(
        `SELECT total_hours FROM timesheets WHERE project_id = $1 AND issued_at IS NOT NULL
          ORDER BY issued_at DESC, created_at DESC LIMIT 1`,
        [p.id],
      )
    ).rows[0] ?? null;
    const logged = builder
      ? Number(
          (
            await db.query(
              `SELECT COALESCE(SUM(hours), 0) AS h FROM time_entries
                WHERE project_id = $1 AND user_id = $2 AND billable`,
              [p.id, builder],
            )
          ).rows[0].h,
        )
      : 0;
    const check =
      whole && whole.ok
        ? confirmAgainstTimesheet(whole, sheet ? { totalHours: Number(sheet.total_hours) } : null, logged)
        : null;

    const perHour = cents(p.talent_bonus_amount);
    const builderName = builder ? names.get(builder) ?? builder : null;

    // Hold correction: the bonus has not been paid out.
    const invoices: InvoiceHours[] = invRows.map((r) => {
      const credited = ledger.find(
        (l) => l.direction === "credit" && l.credit_reason === "invoice_collection" && l.source_invoice_id === r.id,
      );
      const h = builder ? hoursBilledFor([asBilled(r)], builder) : null;
      const hours = h && h.ok ? h.hours : null;
      return {
        invoiceId: r.id,
        number: r.number,
        paidAmount: Number(r.paid_amount).toFixed(2),
        hours,
        reason: multi ?? (h && !h.ok ? h.reason : null),
        alreadyCreditedCents: credited ? cents(credited.amount) : null,
        proposedCreditCents: !credited && hours !== null ? Math.round(perHour * hours) : null,
      };
    });
    const legacyCents = legacy.reduce((s, r) => s + cents(r.amount), 0);
    const balance = ledger.reduce((s, r) => s + cents(r.amount), 0);
    const blocked = wholeReason ?? invoices.find((i) => i.reason)?.reason ?? null;
    const correct = blocked ? null : Math.round(perHour * (paidHours ?? 0));
    holds.push({
      contractId: p.id,
      title: p.title,
      builder: builderName,
      perHourBonus: (perHour / 100).toFixed(2),
      legacyCreditCents: legacyCents,
      legacyCreditIds: legacy.map((r) => r.id),
      invoices,
      paidHours,
      timesheetHours: sheet ? Number(sheet.total_hours) : null,
      builderLoggedHours: Math.round(logged * 100) / 100,
      timesheetNote: check && !check.ok ? check.reason : null,
      correctHeldCents: correct,
      currentBalanceCents: balance,
      differenceCents: correct !== null ? correct - balance : null,
      cannotCompute: blocked,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    holdCorrections: holds,
  };
}

export function render(r: Awaited<ReturnType<typeof build>>): string {
  const out: string[] = [];
  out.push(`# Hourly contracts credited at one hour`);
  out.push("");
  out.push(`Generated ${r.generatedAt}. Read-only: nothing was written.`);
  out.push("");
  out.push(`## Reserves still held at one hour (${r.holdCorrections.length})`);
  out.push("");
  out.push(
    "Bonus not released yet. A correction would credit each paid invoice for its own hours, keyed to that invoice, and reverse the one-hour credit, with an audit entry. Nothing below has been written.",
  );
  out.push("");
  if (r.holdCorrections.length === 0) out.push("None.\n");
  for (const h of r.holdCorrections) {
    out.push(`### ${h.title}`);
    out.push("");
    out.push(`- Contract: \`${h.contractId}\``);
    out.push(`- Builder: ${h.builder ?? "not one Builder"}; margin ${usd(cents(h.perHourBonus))} an hour`);
    out.push(`- One-hour credit on record: ${usd(h.legacyCreditCents)} (${h.legacyCreditIds.join(", ")})`);
    out.push(
      `- Hours: paid client invoices ${h.paidHours ?? "n/a"}, latest issued timesheet ${h.timesheetHours ?? "none issued"}, Builder's logged billable ${h.builderLoggedHours}`,
    );
    if (h.timesheetNote) out.push(`- Timesheet check: ${h.timesheetNote}`);
    out.push("");
    out.push("| Invoice | Paid | Hours | Already credited | Would credit |");
    out.push("|---|---|---|---|---|");
    for (const i of h.invoices) {
      out.push(
        `| ${i.number} | $${i.paidAmount} | ${i.hours ?? "unreadable"} | ${usd(i.alreadyCreditedCents)} | ${usd(i.proposedCreditCents)} |`,
      );
    }
    if (h.invoices.length === 0) out.push("| no paid client invoice | | | | |");
    out.push("");
    if (h.cannotCompute) {
      out.push(`**Cannot compute yet:** ${h.cannotCompute}`);
    } else {
      out.push(
        `Held now ${usd(h.currentBalanceCents)}. Correct ${usd(h.correctHeldCents)}: credit the invoices above and reverse the one-hour credit of ${usd(h.legacyCreditCents)}, a net ${usd(h.differenceCents)}.`,
      );
    }
    out.push("");
  }

  out.push(
    "Contracts whose bonus has already been released or decided are not listed. Nothing is paid on top of a released bonus.",
  );
  out.push("");
  return out.join("\n") + "\n";
}

// Run as a script; imported by the integration test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
