/**
 * Peer review server action (Phase 2.7 sandbox).
 *
 * Submitter must be signed-in AND on the project's `assignedMemberIds`,
 * AND the project must be `status === "completed"`, AND the team must
 * have >1 contributor. One-person engagements skip this rail entirely.
 *
 * Anonymity posture (locked 2026-04-25): the review row stores
 * `reviewerId` for admin auditability, but every contributor-facing
 * surface that renders the review must hide that field. Only
 * `/admin/feedback` renders the attribution.
 *
 * REPLACE WITH: insert into `peer_reviews` Drizzle table inside a
 * transaction that also fires the `peer_review_requested` and
 * `testimonial_published` notifications via the same fanout pattern as
 * the order/project rails.
 */
"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth-stub";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { peerReviews } from "@/db/schema";
import { getProjectById } from "@/lib/readers/projects";
import { reviewGateState } from "@/lib/readers/review-rounds";

import type { Notification, PeerReview, ReviewContextKind } from "@/lib/types";
import { notify } from "@/lib/writers/notifications";
import { recomputeMvpScore } from "@/lib/writers/mvp-score";
import { formatStars, parseHalfStep, parseWholeStars } from "@/lib/ratings";

async function pushNotification(
  partial: Omit<Notification, "id" | "createdAt" | "readAt">,
): Promise<void> {
  // Writer swap 2026-08-28: delegates to the shared Postgres writer.
  // Was an in-memory push, so these notifications never survived a
  // deploy and the bell icon was effectively decorative.
  await notify(partial);
}

/**
 * Half-steps, 2..10, which is what the column has stored since
 * drizzle/0054 and what StarPicker now posts.
 *
 * The form used to ask in whole stars and this doubled them on the
 * way in. That converter is gone with the dropdown: a reviewer who
 * means 3.5 can say 3.5, and the unit never changes between the
 * click and the column. A whole-star value from an older client is
 * still accepted and doubled, because a form cached in somebody's
 * tab should not post a rating that silently halves.
 */
function clampStar(
  raw: FormDataEntryValue | null,
  field: string,
  unit?: FormDataEntryValue | null,
): number {
  // The form says which unit it posted. See StarPicker.
  if (String(unit ?? "") === "half") {
    const half = parseHalfStep(raw);
    if (half === null) {
      throw new Error(`${field} must be a rating from 1 to 5, in half stars`);
    }
    return half;
  }
  const legacy = parseWholeStars(raw);
  if (legacy === null) {
    throw new Error(`${field} must be a whole number of stars, 1–5`);
  }
  return legacy;
}

export async function submitPeerReview(formData: FormData) {
  const reviewer = await getCurrentUser();
  if (!reviewer) throw new Error("Sign in required");

  const projectId = String(formData.get("projectId") ?? "");
  const revieweeId = String(formData.get("revieweeId") ?? "");
  const project = await getProjectById(projectId);
  if (!project) throw new Error("Project not found");

  // ── No round, no reviewing ──────────────────────────────────
  //
  // Jamar: "If I'm not configuring a review to reach the customer and
  // related parties there shouldn't be any reviewing happening at
  // all", and nothing until "everyone has the review link/page."
  //
  // Checked here and not only on the surface: a server action is a
  // public endpoint and a hidden form is not a rule.
  const gate = await reviewGateState(projectId);
  if (!gate.open) {
    throw new Error(
      gate.reason === "awaiting_delivery"
        ? `Waiting on ${gate.waitingOn.length} more ${gate.waitingOn.length === 1 ? "person" : "people"} to receive the link. Everyone is asked at the same time.`
        : gate.reason === "closed"
          ? "This review round is closed."
          : "No review round is open for this engagement yet.",
    );
  }

  // ── Who counts as being on this engagement (2026-11-23) ──────
  //
  // Everyone the split pays: contributors AND the admins who ran it.
  //
  // These gates used assignedMemberIds alone, which holds
  // contributors only. On the AWS engagement that made the code
  // believe one person was involved and refuse with "Solo engagements
  // skip peer review", while three people were party to the deal and
  // paid from it. Jamar: "there are no solo engagements. Ozy isn't
  // operating in a vacuum, Rob and I are on the deal."
  //
  // He is right, and the split is the proof: the executive share
  // exists because running the engagement is work done on it. If
  // somebody is paid out of a contract they were on it, and that is
  // the only definition that does not need a special case.
  const onEngagement = Array.from(
    new Set([
      ...(project.assignedMemberIds ?? []),
      ...(project.adminUserIds ?? []),
    ]),
  );

  if (project.status !== "completed") {
    throw new Error("Peer review opens once the project is marked completed");
  }
  if (!onEngagement.includes(reviewer.id)) {
    throw new Error("Only people who were on this engagement can leave reviews");
  }
  // A genuinely solo engagement, one person in every role, still has
  // nobody to review. That is now rare rather than the default.
  if (onEngagement.length < 2) {
    throw new Error("Only one person was on this engagement");
  }
  if (revieweeId === reviewer.id) {
    throw new Error("You can't review yourself");
  }
  // Reviewed on delivery, so the subject has to be a contributor.
  // Rating an admin happens through submitAdminReview, which asks
  // about scope and responsiveness rather than craft.
  if (!(project.assignedMemberIds ?? []).includes(revieweeId)) {
    throw new Error(
      "That person did not deliver on this engagement. Rate how they ran it instead.",
    );
  }
  // One row per reviewer/reviewee/project, guaranteed by the unique
  // index in migration 0014. Read here to decide between revising
  // that row and writing a new one.
  const [already] = await db
    .select({ id: peerReviews.id })
    .from(peerReviews)
    .where(
      and(
        eq(peerReviews.contextId, projectId),
        eq(peerReviews.reviewerId, reviewer.id),
        eq(peerReviews.revieweeId, revieweeId),
      ),
    )
    .limit(1);
  // Submitting again revises that row rather than being refused.
  //
  // From the dev call: ratings stay editable until engagement
  // closeout. The round gate above already refuses once the round is
  // closed, so the window is exactly "while the round is open" and
  // there is nothing extra to check here.
  //
  // A revision and not a second row, because the blend averages
  // within each slot: two rows from one reviewer would weight that
  // person twice. Somebody correcting themselves is not a second
  // opinion.

  const stars = clampStar(
    formData.get("stars"),
    "Overall stars",
    formData.get("stars__unit"),
  );
  const collaboration = clampStar(
    formData.get("collaboration"),
    "Collaboration",
    formData.get("collaboration__unit"),
  );
  const craft = clampStar(
    formData.get("craft"),
    "Craft",
    formData.get("craft__unit"),
  );
  const reliability = clampStar(
    formData.get("reliability"),
    "Reliability",
    formData.get("reliability__unit"),
  );
  const professionalism = clampStar(
    formData.get("professionalism"),
    "Professionalism",
    formData.get("professionalism__unit"),
  );
  const communication = clampStar(
    formData.get("communication"),
    "Communication",
    formData.get("communication__unit"),
  );
  const prose = String(formData.get("prose") ?? "").trim();
  if (prose.length < 20) {
    throw new Error("Prose must be at least 20 characters — say something real");
  }

  const contextKind: ReviewContextKind =
    project.kind === "internal" ? "internal_project" : "contract";

  const review: PeerReview = {
    id: `pr_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 6)}`,
    contextKind,
    contextId: projectId,
    reviewerId: reviewer.id,
    revieweeId,
    stars,
    collaboration,
    craft,
    reliability,
    professionalism,
    communication,
    prose,
    createdAt: new Date().toISOString(),
    // A new review always counts. Voiding is an admin decision taken
    // afterwards, on /admin/peer-reviews.
    voidedAt: null,
    voidedBy: null,
    voidReason: null,
  };
  // Writer swap 2026-08-28: was an in-memory push, so peer reviews
  // never reached the MVP score aggregation that depends on them.
  if (already) {
    // createdAt stays where it was. The review is the same act of
    // reviewing, corrected — moving the timestamp would make an early
    // reviewer look like a late one on every surface that orders by
    // it.
    await db
      .update(peerReviews)
      .set({
        stars: review.stars,
        collaboration: review.collaboration,
        craft: review.craft,
        reliability: review.reliability,
        professionalism: review.professionalism,
        communication: review.communication,
        prose: review.prose,
      })
      .where(eq(peerReviews.id, already.id));
    review.id = already.id;
  } else {
    await db.insert(peerReviews).values({
      id: review.id,
      contextKind: review.contextKind,
      contextId: review.contextId,
      reviewerId: review.reviewerId,
      revieweeId: review.revieweeId,
      stars: review.stars,
      collaboration: review.collaboration,
      craft: review.craft,
      reliability: review.reliability,
      professionalism: review.professionalism,
      communication: review.communication,
      prose: review.prose,
      createdAt: review.createdAt,
    });
  }

  // Recompute the reviewee's MVP snapshot now that a new review
  // exists. This is the link that was missing: reviews were stored
  // (in memory) and the score that depended on them ignored them
  // entirely, so an OVR never moved no matter how many people
  // reviewed you.
  //
  // Wrapped so a scoring failure can't roll back a review the member
  // already submitted. The daily job will pick it up on the next pass.
  try {
    await recomputeMvpScore(revieweeId);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[mvp] recompute after peer review failed", err);
  }

  // Notify reviewee — anonymous body (no reviewer identity leaks here).
  await pushNotification({
    userId: revieweeId,
    kind: "peer_review_requested",
    title: `New peer review on ${project.title}`,
    body: `A teammate left a ${formatStars(stars)}-star review on your work. Open your profile to see it.`,
    href: `/profile`,
  });

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/contracts/${projectId}`);
  revalidatePath(`/admin/feedback`);
}
