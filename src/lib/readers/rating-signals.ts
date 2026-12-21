/**
 * Build the three rating slots for one engagement. ONE place.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-11-25)
 *
 * Jamar: "the review I left is showing as peer when I'm a project
 * manager."
 *
 * It was. executeBonusDecision resolved each rating through its
 * assigned slot, and the reviews page did not — it had its own line
 * putting every peer_review straight into the peer slot. So the
 * number an admin read on screen was built by different rules than
 * the number that decides the Bonus Margin.
 *
 * That is the same defect as the bonus gate not knowing about the
 * hedge that funds it: two pieces of code computing one thing by
 * different routes, and only one of them maintained. The display was
 * the stale one, which is the worse way round — it is what somebody
 * checks before trusting the result.
 *
 * So every surface calls this. If the slot rules change, they change
 * here, and nothing can quietly disagree.
 *
 * Every value it returns is in STARS, 1.0 to 5.0, which is what
 * RatingSignals and the 2.0-to-4.0 ramp in bonus-reconciliation work
 * in. The columns hold integer half-steps 2..10 since drizzle/0054 (7
 * is 3.5 stars), so each reading is converted here, where it is read.
 * Passing half-steps through put a 2-star rating (stored 4) on the
 * ramp's "full" breakpoint, and every rating of 2 stars or more earned
 * the whole Bonus Margin.
 * ─────────────────────────────────────────────────────────────
 */
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { customerFeedback } from "@/db/schema";
import { getReviewsForProject, getReviewSlots, safely } from "@/lib/readers";
import { isHalfStep, toStars } from "@/lib/ratings";
import { resolveSlot } from "@/lib/review-slots";
import type { RatingSignals } from "@/lib/bonus-reconciliation";

export async function buildRatingSignals(project: {
  id: string;
  assignedMemberIds: string[] | null;
  pmEngagementRating: number | null;
}): Promise<RatingSignals> {
  const [peerReviews, slots, feedback] = await Promise.all([
    safely(() => getReviewsForProject(project.id), []),
    safely(() => getReviewSlots(project.id), new Map<string, "peer" | "pm">()),
    safely(
      () =>
        db
          .select()
          .from(customerFeedback)
          .where(eq(customerFeedback.contextId, project.id)),
      [] as (typeof customerFeedback.$inferSelect)[],
    ),
  ]);

  const contributorIds = new Set(project.assignedMemberIds ?? []);
  const peer: number[] = [];
  const pm: number[] = [];

  for (const r of peerReviews) {
    if (!isHalfStep(r.stars) || !r.reviewerId) continue;
    const slot = resolveSlot({
      userId: r.reviewerId,
      assigned: slots.get(r.reviewerId) ?? null,
      isContributor: contributorIds.has(r.reviewerId),
    });
    if (slot === "peer") peer.push(toStars(r.stars));
    else if (slot === "pm") pm.push(toStars(r.stars));
  }

  // The settle-screen rating belongs to the PM slot whoever gave it:
  // it is captured as the engagement's own reading rather than as a
  // particular person's.
  if (isHalfStep(project.pmEngagementRating)) {
    pm.push(toStars(project.pmEngagementRating));
  }

  return {
    client: feedback
      .map((f) => f.overallStars)
      .filter(isHalfStep)
      .map(toStars),
    peer,
    pm,
  };
}

/**
 * The same readings, with where each one came from.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-21)
 *
 * The chips said "PM · 0.2 · 4.5★ · 2 readings" and nothing else.
 * Jamar: "Does this mean Rob's review came in, or is this just 2 of
 * mine?" There was no way to tell from the page, and the answer
 * decides whether there is anybody left to chase.
 *
 * Built from the same rows and the same resolveSlot call as
 * buildRatingSignals. Display only: the arithmetic stays there, so a
 * slot can never be counted one way and listed another.
 *
 * ─────────────────────────────────────────────────────────────
 * ATTRIBUTION
 *
 * "Admins see attribution for calibration, except on reviews of
 * themselves." So a reading is named, unless it is a review OF the
 * person reading the page, which comes back as a reading with no
 * name. Anonymity to the person rated is the promise the form makes,
 * and an admin is rated like anybody else.
 * ─────────────────────────────────────────────────────────────
 */
export interface RatingSource {
  slot: "client" | "peer" | "pm";
  /** Who gave it, or null when naming them would break anonymity. */
  reviewerId: string | null;
  /** Who or what it is about. */
  about: string;
  stars: number;
}

export async function buildRatingSources(
  project: {
    id: string;
    assignedMemberIds: string[] | null;
    pmEngagementRating: number | null;
  },
  viewerId: string,
): Promise<RatingSource[]> {
  const [peerReviews, slots, feedback] = await Promise.all([
    safely(() => getReviewsForProject(project.id), []),
    safely(() => getReviewSlots(project.id), new Map<string, "peer" | "pm">()),
    safely(
      () =>
        db
          .select()
          .from(customerFeedback)
          .where(eq(customerFeedback.contextId, project.id)),
      [] as (typeof customerFeedback.$inferSelect)[],
    ),
  ]);

  const contributorIds = new Set(project.assignedMemberIds ?? []);
  const out: RatingSource[] = [];

  for (const r of peerReviews) {
    if (!isHalfStep(r.stars) || !r.reviewerId) continue;
    const slot = resolveSlot({
      userId: r.reviewerId,
      assigned: slots.get(r.reviewerId) ?? null,
      isContributor: contributorIds.has(r.reviewerId),
    });
    if (slot !== "peer" && slot !== "pm") continue;
    const aboutViewer = r.revieweeId === viewerId;
    out.push({
      slot,
      reviewerId: aboutViewer ? null : r.reviewerId,
      about: aboutViewer ? "you" : r.revieweeId,
      stars: toStars(r.stars),
    });
  }

  for (const f of feedback) {
    if (!isHalfStep(f.overallStars)) continue;
    out.push({
      slot: "client",
      reviewerId: null,
      about: f.customerEmail ?? "the client",
      stars: toStars(f.overallStars),
    });
  }

  if (isHalfStep(project.pmEngagementRating)) {
    out.push({
      slot: "pm",
      reviewerId: null,
      about: "the engagement itself",
      stars: toStars(project.pmEngagementRating),
    });
  }

  return out;
}
