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
import { checkReasons, parseHalfStep, pruneReasons } from "@/lib/ratings";
import { reviewGateState as gateState } from "@/lib/readers/review-rounds";

async function pushNotification(
  partial: Omit<Notification, "id" | "createdAt" | "readAt">,
): Promise<void> {
  // Writer swap 2026-08-28: delegates to the shared Postgres writer.
  // Was an in-memory push, so these notifications never survived a
  // deploy and the bell icon was effectively decorative.
  await notify(partial);
}

/**
 * The six axes a peer answers, in the order they are asked.
 *
 * Named here so the action and the form cannot disagree about what a
 * submission contains. Each one posts its score as `axis` and its
 * reason as `axis__reason`, which is HalfStarField's contract.
 */
const PEER_AXES = [
  { axis: "stars", label: "Overall" },
  { axis: "collaboration", label: "Collaboration" },
  { axis: "craft", label: "Craft" },
  { axis: "reliability", label: "Reliability" },
  { axis: "professionalism", label: "Professionalism" },
  { axis: "communication", label: "Communication" },
] as const;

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
  // ── One row, revisable while the round is open ──────────────
  //
  // Still one review per reviewer/reviewee/project — the unique index
  // from 0014 guarantees that — but submitting again now revises the
  // row instead of being refused.
  //
  // From the dev call: ratings stay editable until engagement
  // closeout. The gate above already refuses once the round is
  // closed, so the window is exactly "while the round is open" and
  // there is nothing extra to check here.
  //
  // Why revision rather than a second row: the blend averages within
  // each slot, so two rows from one reviewer would weight that person
  // twice. And a reviewer who revises is correcting themselves, not
  // adding a second opinion.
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

  // ── The scale ───────────────────────────────────────────────
  //
  // Half-steps 2..10, parsed by the same function the admin and
  // client forms use. This action had its own clampStar that
  // validated 1-5 and rounded, which is the scale these columns
  // stopped being in at drizzle/0054. A peer picking five stars wrote
  // 5, and 5 on a half-step scale is 2.5 — half the rating they meant,
  // on the number that decides a Bonus Margin.
  //
  // ratings.ts said this would happen: "three rating forms ... three
  // places to change a scale and three places for them to disagree."
  // Two were converted. This is the third.
  const scored = PEER_AXES.map((a) => ({
    axis: a.axis,
    label: a.label,
    halfSteps: parseHalfStep(formData.get(a.axis)),
    reason: String(formData.get(`${a.axis}__reason`) ?? "").trim() || null,
  }));

  // Four of the six are NOT NULL in the schema and have been since
  // 0006, so they are required here rather than skippable. Only
  // professionalism and communication, added later as nullable, can be
  // left blank by somebody with no view on them — and null stays
  // different from a low score all the way through the aggregate.
  const REQUIRED = ["stars", "collaboration", "craft", "reliability"];
  const unanswered = scored.filter(
    (e) => REQUIRED.includes(e.axis) && e.halfSteps === null,
  );
  if (unanswered.length > 0) {
    throw new Error(
      `Rate ${unanswered.map((e) => e.label.toLowerCase()).join(", ")} before submitting.`,
    );
  }

  // Sub-maximum owes a reason, checked here and not only in the form.
  // A server action is a public endpoint and a hidden field is not a
  // validation.
  const reasons = checkReasons(scored);
  if (!reasons.ok) throw new Error(reasons.message);

  const value = (axis: string) =>
    scored.find((e) => e.axis === axis)?.halfSteps ?? null;
  const stars = value("stars") as number;
  const collaboration = value("collaboration") as number;
  const craft = value("craft") as number;
  const reliability = value("reliability") as number;
  const professionalism = value("professionalism");
  const communication = value("communication");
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
  const axisReasons = pruneReasons(scored);
  if (already) {
    // A revision. createdAt stays as it was: the review is the same
    // act of reviewing, corrected, and moving the timestamp would
    // make an early reviewer look like a late one on every surface
    // that orders by it.
    //
    // Every scored column is written, including the two nullable
    // ones, so clearing an answer actually clears it rather than
    // leaving the previous value behind.
    await db
      .update(peerReviews)
      .set({
        stars: review.stars,
        collaboration: review.collaboration,
        craft: review.craft,
        reliability: review.reliability,
        professionalism: review.professionalism,
        communication: review.communication,
        axisReasons,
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
      axisReasons,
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
    body: `A teammate left a ${stars}-star review on your work. Open your profile to see it.`,
    href: `/profile`,
  });

  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/contracts/${projectId}`);
  revalidatePath(`/admin/feedback`);
}
