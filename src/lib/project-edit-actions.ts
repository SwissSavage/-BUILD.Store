/**
 * Edit a posted project, contract, or internal initiative.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-09-02)
 *
 * Jobs had upsertJob. Projects and contracts had nothing. Once a
 * contract was posted, its title, brief, pillar and required skills
 * were frozen: a typo in an RFP or a scope correction meant trashing
 * the listing and posting a replacement, which loses the id, the
 * proposals attached to it, and the position on the board.
 *
 * Jamar: "I still don't see a way or an option to edit, or delete the
 * test proposal. Or any jobs, contracts, or projects."
 *
 * Same shape as the trash actions: admin only, audit-logged with the
 * before and after, and nothing here can touch money or approval
 * state.
 * ─────────────────────────────────────────────────────────────
 */
"use server";

import { engagementHref } from "@/lib/notification-href";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { projectApplications, projects } from "@/db/schema";
import { requireAdmin } from "@/lib/auth-stub";
import { getProjectById } from "@/lib/readers/projects";
import { getUserById } from "@/lib/readers/users";
import { notify as pushNotification } from "@/lib/writers/notifications";
import { featuredImageFromForm } from "@/lib/featured-image";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { parseRichText, richTextPlainText } from "@/lib/rich-text";
import type { Industry } from "@/lib/types";
import {
  MAX_PROPOSAL_ATTACHMENTS,
  readProposalAttachments,
  type ProposalAttachment,
} from "@/lib/proposal-attachments";
import { parseContractProposalTerms, parseWeeklyHours } from "@/lib/proposal-terms";
import { statusChangeProblem } from "@/lib/project-status-rules";

const INDUSTRIES: Industry[] = [
  "stem",
  "creative-media",
  "professional-services",
];

const STATUSES = [
  "open",
  "awarded",
  "in_progress",
  "completed",
  "cancelled",
] as const;
type ProjectStatus = (typeof STATUSES)[number];

/**
 * Update the editable fields of a project or contract.
 *
 * Deliberately narrow. Budget, revenue, payout amounts, bonus state and
 * rfpApprovedAt are NOT editable here — those are money and governance
 * paths with their own guarded writers, and folding them into a general
 * edit form is how an accidental keystroke becomes a payout change.
 */
export async function editProject(formData: FormData) {
  const admin = await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("id is required");

  const before = await getProjectById(id);
  if (!before) throw new Error("Project not found.");

  const title = String(formData.get("title") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const richDescription = parseRichText(description);
  const descriptionText = richDescription
    ? richTextPlainText(richDescription)
    : description;
  const industryRaw = String(formData.get("industry") ?? "").trim();
  const statusRaw = String(formData.get("status") ?? "").trim();
  const skillsRequired = String(formData.get("skillsRequired") ?? "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Owning admins. Only read when the form says it carried the field,
  // so a surface that does not render AdminOwnerField cannot silently
  // clear the owners by not submitting them. Present-with-none-checked
  // is a real choice and does clear them.
  const ownersSubmitted = formData.get("adminUserIdsPresent") !== null;
  const adminUserIds = ownersSubmitted
    ? formData
        .getAll("adminUserIds")
        .map((v) => String(v).trim())
        .filter(Boolean)
    : before.adminUserIds;

  if (!title) throw new Error("Title is required.");
  if (descriptionText.trim().length < 30) {
    throw new Error(
      "Description must be at least 30 characters. This is what people decide to bid on.",
    );
  }
  if (!INDUSTRIES.includes(industryRaw as Industry)) {
    throw new Error("Pick a pillar.");
  }
  if (!STATUSES.includes(statusRaw as ProjectStatus)) {
    throw new Error("Unknown status.");
  }

  // Status moves only when the admin moved it (issue #345).
  //
  // The form used to send whatever its select showed, and had no
  // "awarded" option, so saving an awarded contract sent "open" and put
  // it back on the board with its crew still assigned. It could also
  // undo an award that landed while the form was open. Now the form
  // says what the status was when it was rendered: if the select still
  // shows that, status is not written at all, so whatever the row holds
  // now stands. A real change is written only if the row still holds
  // what the admin saw.
  const statusWas = String(formData.get("statusWas") ?? "").trim();
  const statusChanged = statusWas !== "" && statusRaw !== statusWas;
  // The rules themselves (#345, and the SOW gate from contract flow
  // PR 5) live in project-status-rules, shared with the status picker
  // on /admin/projects.
  if (statusChanged) {
    const problem = await statusChangeProblem(id, statusWas, statusRaw);
    if (problem) throw new Error(problem);
  }
  // A form without statusWas (an older tab, another surface) never
  // changes status.
  const writeStatus = statusChanged;
  const featuredImageUrl = await featuredImageFromForm(formData, `listings/${id}`);

  const [saved] = await db
    .update(projects)
    .set({
      title,
      description,
      featuredImageUrl,
      industry: industryRaw as Industry,
      ...(writeStatus ? { status: statusRaw as ProjectStatus } : {}),
      skillsRequired,
      adminUserIds,
      updatedAt: new Date().toISOString(),
    })
    .where(
      writeStatus
        ? and(
            eq(projects.id, id),
            eq(projects.status, statusWas as ProjectStatus),
          )
        : eq(projects.id, id),
    )
    .returning({ id: projects.id, status: projects.status });
  if (!saved) {
    throw new Error(
      "This contract's status changed while you were editing it. Reload the page to see where it stands, then make your change again.",
    );
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.edited",
    resourceKind: "project",
    resourceId: id,
    before: {
      title: before.title,
      status: before.status,
      industry: before.industry,
      skillsRequired: before.skillsRequired,
      featuredImageUrl: before.featuredImageUrl ?? null,
      adminUserIds: before.adminUserIds,
    },
    after: {
      title,
      status: saved.status,
      industry: industryRaw,
      skillsRequired,
      featuredImageUrl,
      adminUserIds,
    },
    reason: "Listing edited by admin.",
  });

  revalidatePath(`/projects/${id}`);
  revalidatePath(`/contracts/${id}`);
  revalidatePath("/projects");
  revalidatePath("/contracts");
  revalidatePath("/admin/projects");
  redirect(before.kind === "contract" ? `/contracts/${id}` : `/projects/${id}`);
}

/**
 * Remove a proposal from the queue without destroying it.
 *
 * Sets status to "withdrawn" rather than deleting the row, which is the
 * same posture as the project trash bin: an admin who removes the wrong
 * proposal during triage should be able to put it back, and the
 * contractor's submission should not silently evaporate.
 *
 * Refuses once a proposal has been selected. At that point the person
 * is on the engagement, and removing them is a staffing decision that
 * belongs in the project, not a queue cleanup action.
 */
export async function withdrawProposalAsAdmin(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("id is required");

  const [existing] = await db
    .select({
      id: projectApplications.id,
      status: projectApplications.status,
      projectId: projectApplications.projectId,
    })
    .from(projectApplications)
    .where(eq(projectApplications.id, id))
    .limit(1);

  if (!existing) throw new Error("Proposal not found.");
  if (existing.status === "approved") {
    throw new Error(
      "This proposal was selected, so the contractor is on the engagement. Remove them from the project instead.",
    );
  }

  await db
    .update(projectApplications)
    .set({
      status: "withdrawn",
      withdrawnAt: new Date().toISOString(),
      reviewedBy: admin.id,
      reviewedAt: new Date().toISOString(),
    })
    .where(eq(projectApplications.id, id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "proposal.removed_from_queue",
    resourceKind: "project",
    resourceId: existing.projectId,
    before: { proposalId: id, status: existing.status },
    after: { proposalId: id, status: "withdrawn" },
    reason: "Proposal removed from the queue by admin. Reversible.",
  });

  revalidatePath("/admin/projects/applications");
  revalidatePath(`/contracts/${existing.projectId}`);
  revalidatePath(`/projects/${existing.projectId}`);
}

/** Put a withdrawn proposal back into the queue. */
export async function restoreProposalAsAdmin(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("id is required");

  const restored = await db
    .update(projectApplications)
    .set({ status: "pending", withdrawnAt: null })
    .where(eq(projectApplications.id, id))
    .returning({ id: projectApplications.id, projectId: projectApplications.projectId });

  if (restored.length === 0) throw new Error("Proposal not found.");

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "proposal.restored_to_queue",
    resourceKind: "project",
    resourceId: restored[0].projectId,
    before: { proposalId: id, status: "withdrawn" },
    after: { proposalId: id, status: "pending" },
    reason: "Proposal restored to the queue by admin.",
  });

  revalidatePath("/admin/projects/applications");
}

/** Edit a pending proposal during admin review, before client presentation. */
export async function editProposalAsAdmin(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  const proposedRole = String(formData.get("proposedRole") ?? "").trim();
  const pitch = String(formData.get("pitch") ?? "").trim();
  const portfolioLink = String(formData.get("portfolioLink") ?? "").trim();

  if (!id) throw new Error("Proposal id is required.");
  if (!proposedRole) throw new Error("Proposed role is required.");
  if (pitch.length < 20) {
    throw new Error("Pitch must be at least 20 characters.");
  }

  const [before] = await db
    .select()
    .from(projectApplications)
    .where(eq(projectApplications.id, id))
    .limit(1);
  if (!before) throw new Error("Proposal not found.");
  if (before.status !== "pending") {
    throw new Error("Only proposals awaiting admin review can be edited.");
  }
  if (before.clientPresentedAt) {
    throw new Error("This proposal has already been sent to the client and is locked.");
  }

  const proposalProject = await getProjectById(before.projectId);
  if (!proposalProject) throw new Error("Project not found.");
  const terms = proposalProject.kind === "contract"
    ? parseContractProposalTerms(formData, { minRate: 20, maxRate: 2500 })
    : { ...parseWeeklyHours(formData, 60) };
  const { files: newAttachments, error: attachmentError } = await readProposalAttachments(formData);
  if (attachmentError) throw new Error(attachmentError);

  const currentAttachments = (before.attachments ?? []) as ProposalAttachment[];
  const attachmentEditor = String(formData.get("attachmentEditor") ?? "");
  const keepIndices = new Set(
    formData
      .getAll("keepAttachment")
      .map((value) => Number.parseInt(String(value), 10))
      .filter((index) => Number.isInteger(index) && index >= 0 && index < currentAttachments.length),
  );
  const keptAttachments =
    attachmentEditor === "staged"
      ? currentAttachments.filter((_, index) => keepIndices.has(index))
      : currentAttachments;
  const attachments = [...keptAttachments, ...newAttachments];
  if (attachments.length > MAX_PROPOSAL_ATTACHMENTS) {
    throw new Error(`A proposal can have up to ${MAX_PROPOSAL_ATTACHMENTS} documents.`);
  }

  await db
    .update(projectApplications)
    .set({
      proposedRole,
      pitch,
      ...terms,
      portfolioLink: portfolioLink || null,
      attachments,
    })
    .where(eq(projectApplications.id, id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "proposal.edited_by_admin",
    resourceKind: "project",
    resourceId: before.projectId,
    before: {
      proposalId: id,
      proposedRole: before.proposedRole,
      pitch: before.pitch,
      hoursPerWeek: before.hoursPerWeek,
      hoursPerWeekMax: before.hoursPerWeekMax,
      hourlyRate: before.hourlyRate,
      hourlyRateMax: before.hourlyRateMax,
      priceMode: before.priceMode,
      fixedPriceMin: before.fixedPriceMin,
      fixedPriceMax: before.fixedPriceMax,
      portfolioLink: before.portfolioLink,
      attachmentCount: currentAttachments.length,
    },
    after: {
      proposalId: id,
      proposedRole,
      pitch,
      ...terms,
      portfolioLink: portfolioLink || null,
      attachmentCount: attachments.length,
    },
    reason: "Proposal edited by admin during review before client presentation.",
  });

  revalidatePath("/admin/projects/applications");
  revalidatePath(`/admin/rfps/${before.projectId}/bids`);
  revalidatePath(`/contracts/${before.projectId}`);
  revalidatePath(`/projects/${before.projectId}`);
}

/**
 * Put a named member on an engagement directly, with no application.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-08)
 *
 * assignedMemberIds was read in seven places and written in exactly
 * one: approving a project application. So the only way onto a team was
 * to apply for work and be chosen, which is the right shape for a cold
 * RFP and the wrong shape for most of how FM actually sells.
 *
 * A returning client asking for the person they worked with last time
 * had no path at all. The options were to run an RFP nobody was
 * competing in, or to have the member apply for work they had already
 * been given so an admin could approve them into it.
 *
 * This is the missing primitive. It is also what issue #207 asks for
 * from the quote side, and what a relationship-led engagement needs
 * from the delivery side.
 *
 * The member is told, in the same words the application-approval path
 * uses, because from their side the outcome is identical: they are on
 * an engagement. What differs is that nobody asked them to compete for
 * it.
 * ─────────────────────────────────────────────────────────────
 */
export async function assignMemberToProject(formData: FormData) {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const userId = String(formData.get("userId") ?? "").trim();
  if (!projectId || !userId) return;

  const project = await getProjectById(projectId);
  if (!project) throw new Error("Project not found.");
  const member = await getUserById(userId);
  if (!member) throw new Error("Member not found.");
  // Already on it. Not an error, and not a second notification.
  if (project.assignedMemberIds.includes(userId)) return;

  const now = new Date().toISOString();
  // Guarded on the roster we read, so two admins assigning at once
  // cannot drop one of the two additions.
  const claimed = await db
    .update(projects)
    .set({
      assignedMemberIds: [...project.assignedMemberIds, userId],
      updatedAt: now,
    })
    .where(
      and(
        eq(projects.id, projectId),
        sql`${projects.assignedMemberIds} = ${JSON.stringify(project.assignedMemberIds)}::jsonb`,
      )!,
    )
    .returning({ id: projects.id });
  if (claimed.length === 0) {
    throw new Error("The team changed while you were assigning. Try again.");
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    before: { assignedMemberIds: project.assignedMemberIds },
    after: { assignedMemberIds: [...project.assignedMemberIds, userId] },
  });

  await pushNotification({
    userId,
    kind: "project_application_decision",
    title: `You're on — ${project.title}`,
    body: "An admin added you to this engagement directly. No application needed.",
    href: engagementHref(project),
  });

  revalidatePath(`/admin/projects/${projectId}/edit`);
  revalidatePath(`/projects/${projectId}`);
}

/** Take a member off an engagement. Same guard, no notification spam. */
export async function unassignMemberFromProject(formData: FormData) {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const userId = String(formData.get("userId") ?? "").trim();
  if (!projectId || !userId) return;

  const project = await getProjectById(projectId);
  if (!project) throw new Error("Project not found.");
  if (!project.assignedMemberIds.includes(userId)) return;

  const next = project.assignedMemberIds.filter((id) => id !== userId);
  await db
    .update(projects)
    .set({ assignedMemberIds: next, updatedAt: new Date().toISOString() })
    .where(eq(projects.id, projectId));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_unassigned",
    resourceKind: "project",
    resourceId: projectId,
    before: { assignedMemberIds: project.assignedMemberIds },
    after: { assignedMemberIds: next },
  });

  revalidatePath(`/admin/projects/${projectId}/edit`);
  revalidatePath(`/projects/${projectId}`);
}
