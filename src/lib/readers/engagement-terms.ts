/**
 * Amendments waiting on a Builder (contract flow PR 4).
 *
 * An amendment is a pending engagement_terms row on an engagement the
 * Builder already accepted. The terms in force stay on the project
 * until they answer, so the project row alone cannot say one is
 * waiting; this does.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { engagementTerms, projects } from "@/db/schema";

/** Ids of engagements with an amendment waiting on this Builder. */
export async function getAmendmentsWaitingOn(userId: string): Promise<string[]> {
  const rows = await db
    .select({ projectId: engagementTerms.projectId })
    .from(engagementTerms)
    .innerJoin(projects, eq(projects.id, engagementTerms.projectId))
    .where(
      and(
        eq(engagementTerms.status, "pending"),
        eq(projects.engagementState, "accepted"),
        sql`${projects.assignedMemberIds} ? ${userId}`,
      ),
    );
  return rows.map((r) => r.projectId);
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
