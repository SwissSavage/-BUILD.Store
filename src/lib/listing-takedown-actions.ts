/**
 * Taking a live opportunity off the board, and putting it back.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-26)
 *
 * Jamar: "can we have a way for admins to take down opportunities if
 * they don't develop?"
 *
 * There was a way to refuse an RFP and no way to withdraw one. The
 * pending queue at /admin/rfps has approve and reject, and the moment
 * approve is pressed the listing is on /contracts, indexed, feeding
 * Google Jobs, open to bids, and reachable only by an admin editing
 * the status by hand on a form built for editing terms.
 *
 * Most opportunities that stop being real stop quietly: the client
 * goes dark, the budget moves, the scope folds into something else.
 * None of that is a rejection, and none of it should need a developer
 * or a database.
 *
 * ─────────────────────────────────────────────────────────────
 * WHAT IT DOES AND WHAT IT KEEPS
 *
 * It sets status to "cancelled", which is what every listing surface
 * already filters on, so the board, the JSON-LD and the bid form all
 * stop serving it in one write. It does NOT clear rfpApprovedAt: that
 * timestamp is the record that this was once vetted and published,
 * and a takedown is not a reason to pretend otherwise.
 *
 * Anyone holding an open bid is told. A bid that sits pending forever
 * on a listing that quietly vanished is the thing that makes people
 * stop bidding.
 *
 * It is reversible. If the work comes back, relist puts it on the
 * board under the same id, with its bids intact.
 * ─────────────────────────────────────────────────────────────
 */
"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { projectApplications, projects } from "@/db/schema";
import { requireAdmin } from "@/lib/auth-stub";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { notifyMany } from "@/lib/writers/notifications";
import { updateHubspotDealStage } from "@/lib/crm-stub";
import { engagementHref } from "@/lib/notification-href";

function revalidateListing(projectId: string) {
  revalidatePath("/contracts");
  revalidatePath(`/contracts/${projectId}`);
  revalidatePath("/admin/contracts");
  revalidatePath(`/admin/contracts/${projectId}`);
  revalidatePath("/admin/rfps");
}

export async function withdrawContractListing(formData: FormData) {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  if (!projectId) throw new Error("Contract id required.");
  if (reason.length < 3) {
    // Not bureaucracy: the reason is what the bidders are told, and
    // "cancelled" with no sentence after it reads as a rejection of
    // the people who bid.
    throw new Error("Say why it is coming down. The bidders are told this.");
  }

  const [project] = await db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      isRfp: projects.isRfp,
      kind: projects.kind,
      rfpApprovedAt: projects.rfpApprovedAt,
      hubspotDealId: projects.hubspotDealId,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error("Contract not found.");
  if (project.status === "cancelled") {
    throw new Error("This listing is already down.");
  }
  if (project.status !== "open") {
    // Awarded, running or finished work is not a listing any more,
    // and taking it "down" here would cancel the engagement, which is
    // a different act with people and money attached to it.
    throw new Error(
      `This contract is ${project.status}, not an open listing. Cancelling work that has been awarded is done on the contract itself, not here.`,
    );
  }

  const now = new Date().toISOString();
  await db
    .update(projects)
    .set({ status: "cancelled", rfpAdminNote: reason, updatedAt: now })
    .where(and(eq(projects.id, projectId), eq(projects.status, "open")));

  // Everyone with a bid still waiting on an answer.
  const pending = await db
    .select({ userId: projectApplications.userId })
    .from(projectApplications)
    .where(
      and(
        eq(projectApplications.projectId, projectId),
        eq(projectApplications.status, "pending"),
      ),
    );
  if (pending.length > 0) {
    await notifyMany(
      pending.map((p) => p.userId),
      {
        kind: "rfp_status",
        title: `Closed: ${project.title}`,
        body: `This one did not go ahead, so your bid is not waiting on anything. ${reason}`,
        href: engagementHref({ id: projectId, kind: "contract" }),
      },
    );
  }

  if (project.hubspotDealId) {
    void updateHubspotDealStage(project.hubspotDealId, "closedlost", reason);
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.listing_withdrawn",
    resourceKind: "project",
    resourceId: projectId,
    before: { status: project.status },
    after: { status: "cancelled", bidsAnswered: pending.length },
    reason,
  });

  revalidateListing(projectId);
}

export async function relistContract(formData: FormData) {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) throw new Error("Contract id required.");

  const [project] = await db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      rfpApprovedAt: projects.rfpApprovedAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error("Contract not found.");
  if (project.status !== "cancelled") {
    throw new Error("Only a withdrawn listing can be put back.");
  }
  if (!project.rfpApprovedAt) {
    // It never passed the queue, so putting it "back" would publish
    // something that was never approved.
    throw new Error(
      "This was never approved, so there is nothing to put back. Approve it in the RFP queue.",
    );
  }

  await db
    .update(projects)
    .set({ status: "open", updatedAt: new Date().toISOString() })
    .where(and(eq(projects.id, projectId), eq(projects.status, "cancelled")));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.listing_relisted",
    resourceKind: "project",
    resourceId: projectId,
    before: { status: "cancelled" },
    after: { status: "open" },
    reason: "Listing put back on the board.",
  });

  revalidateListing(projectId);
}
