/**
 * Chasing the ratings a round is still waiting on.
 *
 * Three slots feed the blend: the admin who ran it, the peers on it,
 * and the client. When one has not answered, an admin nudges that
 * rater from /admin/contracts/[id]/reviews.
 *
 * Two channels, deliberately. Members get an in-app notification,
 * because they are signed in and the work is in the app. The client
 * gets an email with a fresh tokenised feedback link, because an
 * email is the only way we reach them.
 *
 * What the reviews page previews under "If they haven't answered" is
 * reviewNudgeEmail, and for the client that is now the function this
 * module calls. The member preview shows the in-app notice, and its
 * words and its recipients both come from review-nudges.ts, which is
 * what this module sends from. A preview that drifts from the send is
 * worse than none: it shows an admin something reassuring and puts
 * something else, or nothing at all, in front of the person being
 * chased.
 *
 * All three actions live in one module so the reviews surface can
 * import them together.
 */
"use server";

import {
  engagementRatingIsOpen,
  engagementRatingNudge,
  peerReviewNudge,
  peersOf,
  peersStillOwing,
  type MemberNudge,
} from "@/lib/review-nudges";
import { getReviewsForProjectWithVoided } from "@/lib/readers";
import { reviewGateState } from "@/lib/readers/review-rounds";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth-stub";
import { getProjectById } from "@/lib/readers/projects";
import { getUserById } from "@/lib/readers/users";
import { publicName } from "@/lib/types";
import { notify } from "@/lib/writers/notifications";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { sendTransactionalEmail } from "@/lib/email";
import { reviewNudgeEmail } from "@/lib/review-emails";
import { issueFeedbackToken } from "@/lib/feedback-link-tokens";
import { markDelivery } from "@/lib/writers/feedback-dispatch";
import type { Notification } from "@/lib/types";

async function pushNudge(userId: string, nudge: MemberNudge): Promise<void> {
  // Shared writer. These were pushed onto the in-memory array, so
  // every nudge this file sends to a member was invisible to the
  // person being nudged.
  await notify({ userId, ...nudge });
}

/**
 * A nudge may not point at a shut door.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-21)
 *
 * Jamar nudged, followed the link and got "No review round has been
 * opened yet". The nudges never asked whether reviewing was open.
 * They sent people to the questionnaire while the gate the
 * questionnaire checks was shut, so the chase produced a dead end and
 * the admin doing the chasing had no idea.
 *
 * The round is opened from /admin/contracts/[id]/reviews. Until it
 * is, there is nothing to chase, so the nudge refuses here and says
 * so, instead of mailing people to a page that turns them away.
 * ─────────────────────────────────────────────────────────────
 */
async function requireOpenRound(projectId: string): Promise<void> {
  const gate = await reviewGateState(projectId);
  if (gate.open) return;
  const why =
    gate.reason === "closed"
      ? "This review round is closed. Its answers are final, so there is nothing left to chase."
      : gate.reason === "awaiting_delivery"
        ? `${gate.waitingOn.length} recipient(s) still do not hold the link, so reviewing has not opened for anybody yet. Retry those deliveries first.`
        : "No review round is open on this contract. Open one on the reviews page first, so everybody is asked at the same time.";
  throw new Error(why);
}

/**
 * Nudge the PM to capture their engagement rating on the settle
 * page. Fires an in-app notification to every admin on the
 * project's roster (PM identity isn't a discrete role — any admin
 * with the deal in their queue can fill it).
 */
export async function remindPmForRating(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) throw new Error("Project id required.");
  const project = await getProjectById(projectId);
  if (!project) throw new Error("Project not found.");

  const targets = project.adminUserIds.length > 0 ? project.adminUserIds : [];
  if (targets.length === 0) {
    throw new Error(
      "No admin roster on this project. Assign at least one admin before nudging.",
    );
  }
  // One rating per engagement, whichever admin gives it. Once it is in,
  // "your rating is still open" is false for all of them.
  if (!engagementRatingIsOpen(project)) {
    throw new Error(
      "The engagement rating is already in, so there is nobody to nudge.",
    );
  }

  const nudge = engagementRatingNudge({
    projectId,
    projectTitle: project.title,
  });
  for (const targetId of targets) await pushNudge(targetId, nudge);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.review_nudge_sent",
    resourceKind: "project",
    resourceId: projectId,
    before: null,
    after: {
      kind: "chase_pm_rating",
      recipients: targets.length,
      project: project.title,
    },
    reason: `Chase reminder: ${targets.length} admin(s) nudged to capture PM engagement rating.`,
  });

  revalidatePath(`/admin/contracts/${projectId}/reviews`);
}

/**
 * Nudge the people on the engagement who have not reviewed the target
 * contributor yet. Fires an in-app notification to each of them.
 * Somebody who has answered is left alone: the notice says their
 * review is still open, and for them it is not.
 */
export async function remindPeersForRating(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const targetContributorId = String(
    formData.get("contributorId") ?? "",
  ).trim();
  if (!projectId) throw new Error("Project id required.");
  if (!targetContributorId) throw new Error("Contributor id required.");

  await requireOpenRound(projectId);

  const project = await getProjectById(projectId);
  if (!project) throw new Error("Project not found.");
  const targetUser = await getUserById(targetContributorId);
  // publicName, not a hand-built first-plus-last. Ozy has no first
  // name on file yet, so the hand-built version produced an empty
  // string, fell through to the raw id, and the nudge read "Review
  // needed for prj_…". publicName falls back to the handle, which
  // the member chose and which is unique.
  const targetName = publicName(targetUser);

  if (peersOf(project, targetContributorId).length === 0) {
    throw new Error(
      `${targetName} is the only person on this engagement. Nobody else can review them.`,
    );
  }
  // Not wrapped in safely(). An unreadable list of answers must not
  // turn into "nobody has answered" and chase the whole engagement.
  const peers = peersStillOwing({
    project,
    targetUserId: targetContributorId,
    reviews: await getReviewsForProjectWithVoided(projectId),
  });
  if (peers.length === 0) {
    throw new Error(
      `Everyone on this engagement has already reviewed ${targetName}, so there is nobody to nudge.`,
    );
  }

  const nudge = peerReviewNudge({ projectId, targetName });
  for (const peerId of peers) await pushNudge(peerId, nudge);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.review_nudge_sent",
    resourceKind: "project",
    resourceId: projectId,
    before: null,
    after: {
      kind: "chase_peer_reviews",
      target: targetContributorId,
      recipients: peers.length,
    },
    reason: `Chase reminder: ${peers.length} peer(s) nudged to review ${targetName}.`,
  });

  revalidatePath(`/admin/contracts/${projectId}/reviews`);
}

/**
 * Email the client a fresh feedback link, because they have not
 * answered. The address comes from the client-facing invoice
 * recipient or the project's client contact, whichever is on file.
 */
export async function remindClientForFeedback(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const clientEmail = String(formData.get("clientEmail") ?? "").trim();
  if (!projectId) throw new Error("Project id required.");
  if (!clientEmail) {
    throw new Error(
      "Client email required. The magic link needs a destination.",
    );
  }
  await requireOpenRound(projectId);
  const project = await getProjectById(projectId);
  if (!project) throw new Error("Project not found.");

  // ── The nudge now sends what the page previews (2026-12-18) ─
  //
  // This logged a line to the server console and wrote an audit row,
  // and that was all. An admin pressed "nudge", saw it succeed, and
  // believed a client had been chased. Nothing left the building.
  //
  // The reviews page previews reviewNudgeEmail as "the exact message,
  // from the same function that sends them". For the client that was
  // not true of any function: nothing sent it. It is this one now.
  //
  // Same tokenised link as the invitation (#388). Without the token
  // the feedback page answers "This link isn't valid", so a nudge
  // carrying the bare path would have chased somebody to a dead end,
  // which is worse than not chasing them.
  const { token } = await issueFeedbackToken({
    contextId: projectId,
    contextKind: "contract",
    issuedByUserId: admin.id,
    recipientEmail: clientEmail,
  });
  const origin = (
    process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ""
  ).replace(/\/$/, "");
  const message = reviewNudgeEmail({
    audience: "client",
    projectTitle: project.title,
    url: `${origin}/contracts/${projectId}/feedback?token=${encodeURIComponent(token)}`,
    recipientName: null,
  });
  // Thrown rather than swallowed. A chase that silently failed is the
  // bug this commit exists to fix, and an admin who sees an error will
  // try again or check the address.
  try {
    await sendTransactionalEmail({
      to: clientEmail,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    // Same as the round: a minted token sits at "pending" until
    // something records the send, and the reviews page reads pending
    // as undelivered.
    await markDelivery(token, { ok: true });
  } catch (err) {
    await markDelivery(token, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.review_nudge_sent",
    resourceKind: "project",
    resourceId: projectId,
    before: null,
    after: {
      kind: "chase_client_feedback",
      clientEmail,
      project: project.title,
    },
    reason: `Review nudge emailed to ${clientEmail} with a fresh feedback link.`,
  });

  revalidatePath(`/admin/contracts/${projectId}/reviews`);
}
