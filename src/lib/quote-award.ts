/**
 * What a client's approval of a cooperative quote does to everything
 * around it, and how a reopened quote undoes exactly that.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11)
 *
 * Approving a quote recorded the client's choice and then changed
 * nothing else. The Builders were not put on the crew, the RFP stayed
 * on the public board taking bids, every bid stayed "pending", and no
 * Builder was told. Approval instead fired two Documenso templates
 * (dispatchSowDualEnvelope) that were never configured, so it produced
 * nothing at all.
 *
 * Jamar, 2026-12-11: one signature on the quote is the client agreeing
 * to the price, timeline and work proposed by the Builders on it, the
 * whole crew rather than the lead alone. The SOW that follows is
 * custom per project and sent from Documenso, not from the app. So
 * approval is the award, and it does the hand-off here:
 *
 *   - every Builder on the quote joins the crew (assignedMemberIds),
 *     their bids are marked selected, and they are told;
 *   - other open bids on the RFP are "Not this round", and they are
 *     told;
 *   - the project moves from "open" to "awarded". Every surface that
 *     takes or lists bids checks for "open", so the RFP closes to new
 *     bids by itself. Work does not start here: "in_progress" waits
 *     for the SOW.
 *
 * WHY NO RATE IS WRITTEN TO THE PROJECT
 *
 * projects.engagement_rate is one rate for a single-Builder direct
 * engagement. A crew has a rate per Builder, and invoice-contract-
 * rates.ts already reads those from the quote, which wins over the
 * project column for RFP-won work. Writing one Builder's rate there
 * would put a wrong number in the one place a direct engagement reads.
 * The per-Builder terms are frozen on the quote version instead.
 *
 * WHY THE VERSION RECORDS WHAT THE AWARD CHANGED
 *
 * A client can still reopen an approval they have not signed in
 * Documenso. Undoing an award by recomputing it would also undo things
 * the award did not do: a Builder an admin had already put on the
 * crew, a bid an admin had already turned down. So the award writes
 * down exactly what it changed, and unwindQuoteAward reverses that
 * list and nothing else.
 * ─────────────────────────────────────────────────────────────
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  cooperativeQuoteVersions,
  cooperativeQuotes,
  projectApplications,
  projects,
} from "@/db/schema";
import { aggregateHeadline, deriveAggregatePricing } from "@/lib/quote-pricing";
import { notify } from "@/lib/writers/notifications";
import { getUserById } from "@/lib/readers/users";
import { publicName } from "@/lib/types";
import type { ProposedBuilder } from "@/lib/types";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

type QuoteRow = typeof cooperativeQuotes.$inferSelect;

/** What one award changed, so an unwind can reverse exactly that. */
export interface QuoteAwardRecord {
  awardedAt: string;
  selectedLeadUserId: string;
  crewUserIds: string[];
  /** Crew members who were not already on the project. */
  addedMemberIds: string[];
  /** The project status before the award, when the award changed it. */
  previousProjectStatus: string | null;
  /** Bids the award moved from pending to approved. */
  selectedApplicationIds: string[];
  /** Bids the award moved from pending to rejected. */
  notThisRoundApplicationIds: string[];
}

function clientTotalLine(builders: ProposedBuilder[]): string {
  return aggregateHeadline(
    deriveAggregatePricing(
      builders.map((b) => ({ ...b, pricing: b.clientPricing ?? b.pricing })),
    ),
  );
}

/** The version the client is looking at now: newest, not superseded. */
export async function currentQuoteVersion(ex: Executor, quoteId: string) {
  const [row] = await ex
    .select()
    .from(cooperativeQuoteVersions)
    .where(
      and(
        eq(cooperativeQuoteVersions.quoteId, quoteId),
        isNull(cooperativeQuoteVersions.supersededAt),
      ),
    )
    .orderBy(desc(cooperativeQuoteVersions.versionNumber))
    .limit(1);
  return row ?? null;
}

/**
 * Freeze what the client is being sent as a new version.
 *
 * The snapshot holds each Builder's terms as they were sent: their
 * pricing, client pricing, timeline and deliverables. That is the
 * Builder's record of what they proposed, and it cannot drift once the
 * client has it, whatever happens to the bid row afterwards.
 */
export async function recordSentQuoteVersion(
  ex: Executor,
  quote: QuoteRow,
  createdByUserId: string | null,
): Promise<string> {
  const now = new Date().toISOString();
  await ex
    .update(cooperativeQuoteVersions)
    .set({ supersededAt: now })
    .where(
      and(
        eq(cooperativeQuoteVersions.quoteId, quote.id),
        isNull(cooperativeQuoteVersions.supersededAt),
      ),
    );
  const [{ next }] = await ex
    .select({
      next: sql<number>`coalesce(max(${cooperativeQuoteVersions.versionNumber}), 0) + 1`,
    })
    .from(cooperativeQuoteVersions)
    .where(eq(cooperativeQuoteVersions.quoteId, quote.id));
  const builders = (quote.proposedBuilders ?? []) as ProposedBuilder[];
  const id = `qv_${quote.id}_${next}`;
  await ex.insert(cooperativeQuoteVersions).values({
    id,
    quoteId: quote.id,
    versionNumber: Number(next),
    snapshot: {
      projectId: quote.projectId,
      clientDisplayName: quote.clientDisplayName,
      scope: quote.scope,
      proposedBuilders: builders,
    },
    clientTotalLine: clientTotalLine(builders),
    signatureStatus: "sent",
    sentAt: now,
    createdByUserId,
    createdAt: now,
  });
  return id;
}

/**
 * Mark the current version superseded without replacing it, for a
 * quote pulled back to draft. The next send writes the new version.
 */
export async function supersedeCurrentQuoteVersion(
  ex: Executor,
  quoteId: string,
): Promise<void> {
  await ex
    .update(cooperativeQuoteVersions)
    .set({ supersededAt: new Date().toISOString() })
    .where(
      and(
        eq(cooperativeQuoteVersions.quoteId, quoteId),
        isNull(cooperativeQuoteVersions.supersededAt),
      ),
    );
}

/**
 * The award, inside the approval's transaction. Returns what it
 * changed; the caller sends the notifications after commit.
 */
export async function awardQuoteInTx(
  tx: Tx,
  quote: QuoteRow,
  input: {
    selectedLeadUserId: string;
    signature: {
      typed: string;
      statement: string;
      ip: string | null;
      signedAt: string;
    };
  },
): Promise<QuoteAwardRecord> {
  const now = new Date().toISOString();
  const builders = (quote.proposedBuilders ?? []) as ProposedBuilder[];
  const crewUserIds = [...new Set(builders.map((b) => b.userId))];

  // Lock the project row: a second approval path or an admin edit must
  // not interleave with the crew merge below.
  const [project] = await tx
    .select({
      status: projects.status,
      assigned: projects.assignedMemberIds,
    })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .for("update")
    .limit(1);
  if (!project) throw new Error("The quote's project no longer exists.");

  const already = new Set(project.assigned ?? []);
  const addedMemberIds = crewUserIds.filter((id) => !already.has(id));
  const awarding = project.status === "open";
  await tx
    .update(projects)
    .set({
      assignedMemberIds: [...(project.assigned ?? []), ...addedMemberIds],
      ...(awarding ? { status: "awarded" as const } : {}),
      updatedAt: now,
    })
    .where(eq(projects.id, quote.projectId));

  // The crew's bids are selected. Only pending ones move: an approved
  // bid already is, and a withdrawn or rejected one is a decision
  // somebody else made.
  const selected =
    crewUserIds.length > 0
      ? await tx
          .update(projectApplications)
          .set({ status: "approved", reviewedAt: now })
          .where(
            and(
              eq(projectApplications.projectId, quote.projectId),
              inArray(projectApplications.userId, crewUserIds),
              eq(projectApplications.status, "pending"),
            ),
          )
          .returning({ id: projectApplications.id })
      : [];

  // Everyone else still waiting on this RFP gets an answer.
  const notThisRound = await tx
    .update(projectApplications)
    .set({
      status: "rejected",
      reviewedAt: now,
      adminNote: "Not this round: the client chose a team for this contract.",
    })
    .where(
      and(
        eq(projectApplications.projectId, quote.projectId),
        eq(projectApplications.status, "pending"),
        crewUserIds.length > 0
          ? sql`${projectApplications.userId} NOT IN (${sql.join(
              crewUserIds.map((id) => sql`${id}`),
              sql`, `,
            )})`
          : sql`true`,
      ),
    )
    .returning({ id: projectApplications.id });

  const record: QuoteAwardRecord = {
    awardedAt: now,
    selectedLeadUserId: input.selectedLeadUserId,
    crewUserIds,
    addedMemberIds,
    previousProjectStatus: awarding ? project.status : null,
    selectedApplicationIds: selected.map((r) => r.id),
    notThisRoundApplicationIds: notThisRound.map((r) => r.id),
  };

  // The signature goes on the version the client was shown. A quote
  // sent before versions were written has none yet, so it gets one now
  // and the award is still frozen against what was approved.
  let version = await currentQuoteVersion(tx, quote.id);
  if (!version) {
    await recordSentQuoteVersion(tx, quote, quote.createdByUserId);
    version = await currentQuoteVersion(tx, quote.id);
  }
  if (version) {
    await tx
      .update(cooperativeQuoteVersions)
      .set({
        selectedLeadUserId: input.selectedLeadUserId,
        clientSignatureTyped: input.signature.typed,
        clientSignatureStatement: input.signature.statement,
        clientSignatureIp: input.signature.ip,
        clientSignedAt: input.signature.signedAt,
        snapshot: { ...(version.snapshot ?? {}), award: record },
      })
      .where(eq(cooperativeQuoteVersions.id, version.id));
  }

  return record;
}

/**
 * Reverse exactly what awardQuoteInTx recorded, inside the reopen's
 * transaction. Returns the record so the caller can tell the people it
 * affected, or null when the version holds no award.
 */
export async function unwindQuoteAwardInTx(
  tx: Tx,
  quote: QuoteRow,
): Promise<QuoteAwardRecord | null> {
  const version = await currentQuoteVersion(tx, quote.id);
  const snapshot = (version?.snapshot ?? {}) as Record<string, unknown>;
  const record = snapshot.award as QuoteAwardRecord | undefined;
  if (!version || !record) return null;
  const now = new Date().toISOString();

  const [project] = await tx
    .select({ status: projects.status, assigned: projects.assignedMemberIds })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .for("update")
    .limit(1);
  if (project) {
    const remove = new Set(record.addedMemberIds);
    await tx
      .update(projects)
      .set({
        assignedMemberIds: (project.assigned ?? []).filter((id) => !remove.has(id)),
        // Only if nothing has moved it on since the award.
        ...(record.previousProjectStatus && project.status === "awarded"
          ? { status: record.previousProjectStatus as "open" }
          : {}),
        updatedAt: now,
      })
      .where(eq(projects.id, quote.projectId));
  }

  if (record.selectedApplicationIds.length > 0) {
    await tx
      .update(projectApplications)
      .set({ status: "pending", reviewedAt: null })
      .where(
        and(
          inArray(projectApplications.id, record.selectedApplicationIds),
          eq(projectApplications.status, "approved"),
        ),
      );
  }
  if (record.notThisRoundApplicationIds.length > 0) {
    await tx
      .update(projectApplications)
      .set({ status: "pending", reviewedAt: null, adminNote: null })
      .where(
        and(
          inArray(projectApplications.id, record.notThisRoundApplicationIds),
          eq(projectApplications.status, "rejected"),
        ),
      );
  }

  const { award: _award, ...rest } = snapshot;
  void _award;
  await tx
    .update(cooperativeQuoteVersions)
    .set({
      snapshot: { ...rest, unwoundAward: { ...record, unwoundAt: now } },
      selectedLeadUserId: null,
      clientSignatureTyped: null,
      clientSignatureStatement: null,
      clientSignatureIp: null,
      clientSignedAt: null,
      documensoId: null,
      signatureStatus: "sent",
    })
    .where(eq(cooperativeQuoteVersions.id, version.id));
  return record;
}

type VersionSignatureStatus =
  | "draft"
  | "sent"
  | "viewed"
  | "signed"
  | "declined"
  | "voided";

const VERSION_STATUS_RANK: Record<VersionSignatureStatus, number> = {
  draft: 0,
  sent: 1,
  viewed: 2,
  signed: 3,
  declined: 3,
  voided: 3,
};

/** Statuses a version may hold for `next` to move it forward. */
function versionStatusesBelow(
  next: VersionSignatureStatus,
): VersionSignatureStatus[] {
  return (Object.keys(VERSION_STATUS_RANK) as VersionSignatureStatus[]).filter(
    (s) => VERSION_STATUS_RANK[s] < VERSION_STATUS_RANK[next],
  );
}

/**
 * Keep the current version's signature state in step with the quote's.
 *
 * Forward only (issue #348). The webhook moves the quote row with a
 * guarded write and then this version row with a second write. When
 * "viewed" and "completed" overlapped, the viewed handler could move
 * the quote, stall, and write "viewed" onto the version after the
 * completion had already written "signed". The status write is now
 * guarded the same way as the quote's: only from a status ranked below
 * the new one. A deliberate step back (a declined quote reopened) uses
 * reopenQuoteVersionSignature instead.
 */
export async function setQuoteVersionSignature(
  ex: Executor,
  quoteId: string,
  patch: {
    documensoId?: string | null;
    signatureStatus?: Exclude<VersionSignatureStatus, "draft">;
  },
): Promise<void> {
  const version = await currentQuoteVersion(ex, quoteId);
  if (!version) return;
  const next = patch.signatureStatus;
  await ex
    .update(cooperativeQuoteVersions)
    .set(patch)
    .where(
      next
        ? and(
            eq(cooperativeQuoteVersions.id, version.id),
            inArray(
              cooperativeQuoteVersions.signatureStatus,
              versionStatusesBelow(next),
            ),
          )
        : eq(cooperativeQuoteVersions.id, version.id),
    );
}

/**
 * Put the current version back to "sent" when the client reopens a
 * declined quote. A deliberate step back, so it skips the forward-only
 * guard; it runs inside the reopen's own guarded transaction.
 */
export async function reopenQuoteVersionSignature(
  ex: Executor,
  quoteId: string,
): Promise<void> {
  const version = await currentQuoteVersion(ex, quoteId);
  if (!version) return;
  await ex
    .update(cooperativeQuoteVersions)
    .set({ signatureStatus: "sent" })
    .where(eq(cooperativeQuoteVersions.id, version.id));
}

async function displayName(userId: string): Promise<string> {
  const u = await getUserById(userId);
  return u ? publicName(u) : "A Builder";
}

/** Tell everyone the award touched. After commit, best-effort. */
export async function notifyQuoteAward(
  quote: QuoteRow,
  projectTitle: string,
  record: QuoteAwardRecord,
): Promise<void> {
  const leadName = await displayName(record.selectedLeadUserId);
  for (const userId of record.crewUserIds) {
    const isLead = userId === record.selectedLeadUserId;
    await notify({
      userId,
      kind: "project_application_decision",
      title: isLead
        ? `You're on the team, as lead: ${projectTitle}`
        : `You're on the team: ${projectTitle}`,
      body: isLead
        ? `${quote.clientDisplayName} accepted the crew's proposal and chose you to lead. Future Modern will send the statement of work next. Work starts once it is signed.`
        : `${quote.clientDisplayName} accepted the crew's proposal. ${leadName} is leading. Future Modern will send the statement of work next. Work starts once it is signed.`,
      href: `/projects/${quote.projectId}`,
    });
  }
  if (record.notThisRoundApplicationIds.length === 0) return;
  const others = await db
    .select({ userId: projectApplications.userId })
    .from(projectApplications)
    .where(inArray(projectApplications.id, record.notThisRoundApplicationIds));
  for (const { userId } of others) {
    await notify({
      userId,
      kind: "project_application_decision",
      title: `Not this round: ${projectTitle}`,
      body: "The client chose a team for this contract. Thank you for the proposal; other open contracts are on the board.",
      href: "/contracts",
    });
  }
}

/** Tell the people an unwound award had told. After commit. */
export async function notifyQuoteAwardUnwound(
  quote: QuoteRow,
  projectTitle: string,
  record: QuoteAwardRecord,
): Promise<void> {
  for (const userId of record.crewUserIds) {
    await notify({
      userId,
      kind: "project_application_decision",
      title: `On hold: ${projectTitle}`,
      body: `${quote.clientDisplayName} reopened the quote before signing it, so the team is not confirmed yet. Your proposal is back under consideration.`,
      href: `/contracts/${quote.projectId}`,
    });
  }
  if (record.notThisRoundApplicationIds.length === 0) return;
  const others = await db
    .select({ userId: projectApplications.userId })
    .from(projectApplications)
    .where(inArray(projectApplications.id, record.notThisRoundApplicationIds));
  for (const { userId } of others) {
    await notify({
      userId,
      kind: "project_application_decision",
      title: `Reopened: ${projectTitle}`,
      body: "The client reopened this contract before signing. Your proposal is back under consideration.",
      href: `/contracts/${quote.projectId}`,
    });
  }
}
