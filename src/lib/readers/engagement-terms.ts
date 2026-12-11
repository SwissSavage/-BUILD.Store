/**
 * Terms waiting on a Builder (contract flow PR 4).
 *
 * An amendment is a pending engagement_terms row on an engagement the
 * Builder already accepted. The terms in force stay on the project
 * until they answer, so the project row alone cannot say one is
 * waiting; this does.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { engagementTerms, projects } from "@/db/schema";
import { termsDecisionRefusal } from "@/lib/engagement-terms";

/**
 * Engagements with terms waiting on this Builder: a first offer, or an
 * amendment to terms they already accepted.
 *
 * Narrowed in SQL to engagements they are on, then decided by
 * termsDecisionRefusal, the same check the review page and
 * decideEngagementTerms use, so the dashboard never sends somebody to
 * terms addressed to another Builder on the same engagement.
 */
export async function getTermsWaitingOn(
  userId: string,
): Promise<{ projectId: string; amendment: boolean }[]> {
  const rows = await db
    .select({
      projectId: engagementTerms.projectId,
      talentUserId: engagementTerms.talentUserId,
      assigned: projects.assignedMemberIds,
      engagementState: projects.engagementState,
    })
    .from(engagementTerms)
    .innerJoin(projects, eq(projects.id, engagementTerms.projectId))
    .where(
      and(
        eq(engagementTerms.status, "pending"),
        inArray(projects.engagementState, ["awaiting_talent", "accepted"]),
        sql`${projects.assignedMemberIds} ? ${userId}`,
      ),
    );
  return rows
    .filter((r) => termsDecisionRefusal(userId, r, (r.assigned ?? []) as string[]) === null)
    .map((r) => ({ projectId: r.projectId, amendment: r.engagementState === "accepted" }));
}

/** Whether an amendment is waiting on the Builder for this engagement. */
export async function hasPendingAmendment(projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: engagementTerms.id })
    .from(engagementTerms)
    .innerJoin(projects, eq(projects.id, engagementTerms.projectId))
    .where(
      and(
        eq(engagementTerms.projectId, projectId),
        eq(engagementTerms.status, "pending"),
        eq(projects.engagementState, "accepted"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Who the latest terms on an engagement are addressed to, pending or
 * not, or null when it has none. Every version is addressed to the same
 * Builder, so this is whose pay the project row carries; the panel
 * passes it to engagementPanelView.
 */
export async function getLatestTermsAddressee(
  projectId: string,
): Promise<{ talentUserId: string | null } | null> {
  const [row] = await db
    .select({ talentUserId: engagementTerms.talentUserId })
    .from(engagementTerms)
    .where(eq(engagementTerms.projectId, projectId))
    .orderBy(desc(engagementTerms.version))
    .limit(1);
  return row ?? null;
}
