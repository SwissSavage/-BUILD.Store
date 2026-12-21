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
 * module calls. The member preview is labelled as the in-app notice
 * it is. A preview that drifts from the send is worse than none: it
 * shows an admin something reassuring and puts something else, or
 * nothing at all, in front of the person being chased.
 *
 * All three actions live in one module so the reviews surface can
 * import them together.
 */
"use server";

import { reviewsHref } from "@/lib/notification-href";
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

function nextNotifId(prefix: string): string {
  return `ntf_${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 5)}`;
}

async function pushNotification(input: {
  userId: string;
  kind: Notification["kind"];
  title: string;
  body: string;
  href: string;
}): Promise<void> {
  // Shared writer. These were pushed onto the in-memory array, so
  // every chase nudge this file sends — PM rating, client feedback,
  // peer review — was invisible to the person being nudged.
  await notify({
    userId: input.userId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    href: input.href,
  });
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

  for (const targetId of targets) {
    await pushNotification({
      userId: targetId,
      kind: "contract_stage",
      title: `Your rating of ${project.title} is still open`,
      // Goes to the questionnaire, which is where the form is. It
      // used to point at the settle page, so an admin told a rating
      // was needed landed on a read-only payout audit that does not
      // even render the field once the contract is settled.
      body: `One question, on how the engagement went. It carries 0.2 of the blend.`,
      href: reviewsHref(projectId),
    });
  }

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
 * Nudge fellow contributors on the project to submit peer reviews
 * for the target contributor. Fires an in-app notification to every
 * OTHER assigned member on the project (peers are the group; the
 * target contributor doesn't get pinged to review themselves).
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

  // ── Everyone the split pays (2026-12-20) ────────────────────
  //
  // This read assignedMemberIds alone, which holds contributors only.
  // On an engagement with one contributor and two admins that makes
  // the contributor their own entire roster, so nudging anyone to
  // review them threw "is the only assigned member. No peers to
  // nudge" while two people who worked on the deal sat there able to
  // review and never asked.
  //
  // Jamar: "there are no solo engagements. Ozy isn't operating in a
  // vacuum, Rob and I are on the deal." PeerReviewSection and
  // submitPeerReview were both moved onto this definition in #377;
  // this one was missed, and it surfaced on the first real round.
  //
  // Being paid out of a contract is the definition of having been on
  // it, and it is the only definition that needs no special case.
  const onEngagement = Array.from(
    new Set([
      ...(project.assignedMemberIds ?? []),
      ...(project.adminUserIds ?? []),
    ]),
  );
  const peers = onEngagement.filter((id) => id !== targetContributorId);
  if (peers.length === 0) {
    throw new Error(
      `${targetName} is the only person on this engagement. Nobody else can review them.`,
    );
  }

  for (const peerId of peers) {
    await pushNotification({
      userId: peerId,
      kind: "peer_review_requested",
      title: `Review needed for ${targetName}`,
      // Where the round's own invitation sends people, and where the
      // questionnaire actually is. This said "head to the project
      // page" and linked to /projects/[id], which is the engagement,
      // not the form. Somebody chased to leave a review arrived
      // somewhere they could not leave one.
      body: `Your review of ${targetName} on this engagement is still open.`,
      href: reviewsHref(projectId),
    });
  }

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
