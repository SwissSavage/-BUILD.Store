/**
 * The in-app review nudges: who gets one, and what it says.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-12-23, #358)
 *
 * #390 made the client's nudge preview the function that sends it. The
 * member side was labelled "not an email" and left there, with two
 * things still untrue on it:
 *
 *   It said everyone STILL OWING a review gets a notification. The
 *   peer nudge went to everybody on the engagement but the person
 *   being reviewed, so somebody who had answered was told their
 *   review "is still open".
 *
 *   It described the notification instead of showing it, so an admin
 *   could not read the words before sending them.
 *
 * So the words and the recipients live here, and both chase-actions
 * and /admin/contracts/[id]/reviews call these. The page cannot
 * describe a nudge the button does not send, and a Nudge button is
 * only offered when the action would reach somebody.
 *
 * COUNTS, NEVER NAMES
 *
 * Surfaces show how many people still owe a review of somebody and not
 * who. On a small engagement, naming who is outstanding tells the
 * person being reviewed exactly who has already answered.
 * ─────────────────────────────────────────────────────────────
 */
import { reviewsHref } from "@/lib/notification-href";
import type { Notification, PeerReview, Project } from "@/lib/types";

export interface MemberNudge {
  kind: Notification["kind"];
  title: string;
  body: string;
  href: string;
}

/** Asks a person on the engagement to review one contributor. */
export function peerReviewNudge(input: {
  projectId: string;
  targetName: string;
}): MemberNudge {
  return {
    kind: "peer_review_requested",
    title: `Review needed for ${input.targetName}`,
    // Where the round's own invitation sends people, and where the
    // questionnaire actually is. This said "head to the project page"
    // and linked to /projects/[id], which is the engagement, not the
    // form. Somebody chased to leave a review arrived somewhere they
    // could not leave one.
    body: `Your review of ${input.targetName} on this engagement is still open.`,
    href: reviewsHref(input.projectId),
  };
}

/** Asks the admins who ran it for their rating of the engagement. */
export function engagementRatingNudge(input: {
  projectId: string;
  projectTitle: string;
}): MemberNudge {
  return {
    kind: "contract_stage",
    title: `Your rating of ${input.projectTitle} is still open`,
    // Goes to the questionnaire, which is where the form is. It used
    // to point at the settle page, so an admin told a rating was
    // needed landed on a read-only payout audit that does not even
    // render the field once the contract is settled.
    body: `One question, on how the engagement went. It carries 0.2 of the blend.`,
    href: reviewsHref(input.projectId),
  };
}

/**
 * Everyone who could review this contributor, answered or not.
 *
 * Everyone the split pays, minus the person themselves. This read
 * assignedMemberIds alone once, which holds contributors only, so on
 * an engagement with one contributor and two admins the contributor
 * was their own entire roster and nobody could be asked. Jamar:
 * "there are no solo engagements. Ozy isn't operating in a vacuum,
 * Rob and I are on the deal." Same definition as submitPeerReview.
 */
export function peersOf(
  project: Pick<Project, "assignedMemberIds" | "adminUserIds">,
  targetUserId: string,
): string[] {
  return [
    ...new Set([
      ...(project.assignedMemberIds ?? []),
      ...(project.adminUserIds ?? []),
    ]),
  ].filter((id) => id !== targetUserId);
}

/**
 * Who has not reviewed this contributor yet.
 *
 * `reviews` must include voided rows (getReviewsForProjectWithVoided).
 * A voided review was still an answer: submitting again revises that
 * same row and leaves it voided, so chasing its author would ask for
 * something they have no way to give.
 */
export function peersStillOwing(input: {
  project: Pick<Project, "assignedMemberIds" | "adminUserIds">;
  targetUserId: string;
  reviews: Pick<PeerReview, "reviewerId" | "revieweeId">[];
}): string[] {
  const answered = new Set(
    input.reviews
      .filter((r) => r.revieweeId === input.targetUserId)
      .map((r) => r.reviewerId),
  );
  return peersOf(input.project, input.targetUserId).filter(
    (id) => !answered.has(id),
  );
}

/** Whether the admins' rating of the engagement is still missing. */
export function engagementRatingIsOpen(
  project: Pick<Project, "pmEngagementRating">,
): boolean {
  return project.pmEngagementRating == null;
}
