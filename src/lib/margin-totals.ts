/**
 * A contract's Builder base and bonus margin as whole-contract cents.
 *
 * Every surface that turns talentBaseAmount / talentBonusAmount into
 * money reads them through here: the reserve credit at collection,
 * both bonus-release paths, and the settle page panel that previews
 * the release. On an hourly engagement those columns are per hour, and
 * each of them used to read the per-hour figure as the total.
 *
 * Not a "use server" module. See collection-math.ts for the rules.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { invoices, timeEntries, timesheets } from "@/db/schema";
import {
  confirmAgainstTimesheet,
  hoursBilledFor,
  marginTotals,
  type BillableLine,
  type MarginTotals,
} from "@/lib/collection-math";

type MarginProject = {
  id: string;
  engagementBasis?: string | null;
  talentBaseAmount: string | null;
  talentBonusAmount: string | null;
  assignedMemberIds?: readonly string[] | null;
};

/**
 * The whole contract: every paid client invoice, held against the
 * latest issued timesheet (collection-math.ts, confirmAgainstTimesheet).
 * Every surface that pays margin out reads this.
 */
export async function marginTotalsFor(project: MarginProject): Promise<MarginTotals> {
  return hourlyOrWhole(project);
}

/**
 * The margin collected on one paid client invoice, for the reserve
 * credit taken when that invoice is paid. On a fixed or legacy
 * contract the margin is not per invoice, so this is the whole of it,
 * credited once per project.
 *
 * Not held against the timesheet. The credit records what the client
 * paid; the release, which reads marginTotalsFor, is where a mismatch
 * refuses.
 */
export async function marginTotalsForInvoice(
  project: MarginProject,
  invoiceId: string,
): Promise<MarginTotals> {
  return hourlyOrWhole(project, invoiceId);
}

async function hourlyOrWhole(
  project: MarginProject,
  invoiceId?: string,
): Promise<MarginTotals> {
  if (project.engagementBasis !== "hourly") {
    return marginTotals({
      basis: project.engagementBasis,
      baseAmount: project.talentBaseAmount,
      bonusAmount: project.talentBonusAmount,
    });
  }
  // One set of terms per engagement (schema.ts, engagementBasis), so
  // an hourly engagement bills one Builder. More than one assigned
  // member means the hours could belong to anyone.
  const members = project.assignedMemberIds ?? [];
  if (members.length !== 1) {
    return {
      ok: false,
      reason: `An hourly engagement bills one Builder, and this one has ${members.length} assigned, so the billed hours cannot be attributed.`,
    };
  }
  const rows = await db
    .select({
      number: invoices.number,
      direction: invoices.direction,
      status: invoices.status,
      lineItems: invoices.lineItems,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.contractId, project.id),
        inArray(invoices.direction, ["coop_to_client", "retroactive_receipt"]),
        eq(invoices.status, "received"),
        invoiceId === undefined ? undefined : eq(invoices.id, invoiceId),
      ),
    );
  let hoursBilled = hoursBilledFor(
    rows.map((r) => ({
      ...r,
      lineItems: (r.lineItems ?? []) as BillableLine[],
    })),
    members[0],
  );
  if (invoiceId === undefined && hoursBilled.ok) {
    // The latest ISSUED sheet: the one the client was shown. A draft
    // was never shown to anyone. Sheets are cumulative, so the latest
    // carries every billable hour logged up to its issue.
    const [sheet] = await db
      .select({ totalHours: timesheets.totalHours })
      .from(timesheets)
      .where(
        and(eq(timesheets.projectId, project.id), isNotNull(timesheets.issuedAt)),
      )
      .orderBy(desc(timesheets.issuedAt), desc(timesheets.createdAt))
      .limit(1);
    // And this Builder's own billable time: the sheet counts
    // everyone's.
    const [logged] = await db
      .select({ hours: sql<string>`COALESCE(SUM(${timeEntries.hours}), 0)` })
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.projectId, project.id),
          eq(timeEntries.userId, members[0]),
          eq(timeEntries.billable, true),
        ),
      );
    hoursBilled = confirmAgainstTimesheet(
      hoursBilled,
      sheet ?? null,
      Number(logged?.hours ?? 0),
    );
  }
  return marginTotals({
    basis: "hourly",
    baseAmount: project.talentBaseAmount,
    bonusAmount: project.talentBonusAmount,
    hoursBilled,
  });
}
