import { Button } from "@/components/Button";
/**
 * Peer review section (Phase 2.7 sandbox).
 *
 * Renders only when:
 *   - project.status === "completed"
 *   - currentUser is on project.assignedMemberIds
 *   - project.assignedMemberIds.length >= 2 (skip solo)
 *
 * For each teammate (≠ self) the section shows EITHER:
 *   - An inline form posting to `submitPeerReview`, prefilled when
 *     they have already reviewed that person. Editable until the
 *     round closes.
 *
 * Anonymity posture: this surface is rendered to the REVIEWER only.
 * Reviewees see aggregate stars on /u/[handle], never reviewer identity.
 */
import { getAllUsers } from "@/lib/readers/users";
import { getReviewsBy, safely } from "@/lib/readers";

import { submitPeerReview } from "@/lib/peer-review-actions";
import Link from "next/link";
import { StatusPill } from "@/components/StatusPill";
import { StarPicker } from "@/components/StarPicker";
import { StarsStatic } from "@/components/StarsStatic";
import {
  publicName,
  type PeerReview,
  type Project,
  type User,
} from "@/lib/types";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";

/**
 * Reader swap 2026-09-03.
 *
 * Teammates were resolved with MOCK_USERS.find, which returns
 * undefined for every real member, and the `.filter(Boolean)` below it
 * then silently dropped them. So on a real completed engagement this
 * section rendered "Review your 0 collaborators" and there was nothing
 * to review. That is the entire input side of the peer review system:
 * OVR, standing band, card tier and the bonus gate all read reviews
 * that could never be written.
 *
 * This is the fourth instance of MOCK_USERS.find failing for real
 * members. The others were the consent toggle, the recognition award
 * and voucher issuance.
 */
export async function PeerReviewSection({
  project,
  user,
  editing,
}: {
  project: Project;
  user: User;
  /**
   * The reviewee whose submitted review is open for editing, from
   * ?edit= on the reviews page. Everything else that has been
   * answered renders as the answer.
   */
  editing?: string | null;
}) {
  // ── Everyone the split pays (2026-11-23) ────────────────────
  //
  // These gates read assignedMemberIds alone, which holds
  // contributors only, so on an engagement with one contributor and
  // two admins the section rendered nothing at all and the work went
  // unreviewed. Jamar: "there are no solo engagements. Ozy isn't
  // operating in a vacuum, Rob and I are on the deal."
  //
  // Being paid out of a contract is the definition of having been on
  // it, and it is the one that needs no special case.
  const onEngagement = Array.from(
    new Set([
      ...(project.assignedMemberIds ?? []),
      ...(project.adminUserIds ?? []),
    ]),
  );

  if (project.status !== "completed") return null;
  if (!onEngagement.includes(user.id)) return null;
  if (onEngagement.length < 2) return null;

  const [{ users: roster }, myReviewsAll] = await Promise.all([
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => getReviewsBy(user.id), []),
  ]);
  const byId = new Map(roster.map((u) => [u.id, u]));

  // Delivery is what this form rates, so the people listed are the
  // contributors. An admin reviewing another admin rates how they ran
  // it instead, which is a different set of questions and a different
  // form. See submitAdminReview.
  const teammates = (project.assignedMemberIds ?? [])
    .filter((id) => id !== user.id)
    .map((id) => byId.get(id))
    .filter((u): u is User => Boolean(u));

  // An admin with no contributors left to rate has nothing to do here.
  if (teammates.length === 0) return null;

  const myReviews = myReviewsAll.filter((r) => r.contextId === project.id);

  return (
    <Card className="border-[#5070F0]/40">
      <CardEyebrow>Peer review</CardEyebrow>
      <CardTitle className="mt-2">
        Review your {teammates.length}{" "}
        {teammates.length === 1 ? "collaborator" : "collaborators"}
      </CardTitle>
      <p className="mt-2 text-sm text-ink-muted">
        Leave a short rating per contributor now that {project.title} is
        wrapped. Reviews stay anonymous to the person rated: they see a
        score, never who said what. Admins see attribution for
        calibration, except on reviews of themselves.
      </p>

      <div className="mt-5 space-y-4">
        {/*
          Answered renders as the answer, open renders as the form.
          It used to render as the form either way, which read as an
          unsubmitted draft forever: Jamar, looking at a review he had
          already left, "I can't tell if this is posting for Ozy."

          Ratings do stay editable until the round closes. That is
          what the Edit control is for, and it is a step rather than
          the default state, so the page can say where you are.
        */}
        {teammates.map((teammate) => {
          const existing = myReviews.find(
            (r) => r.revieweeId === teammate.id,
          );
          return existing && editing !== teammate.id ? (
            <SubmittedReview
              key={teammate.id}
              teammate={teammate}
              review={existing}
            />
          ) : (
            <ReviewForm
              key={teammate.id}
              teammate={teammate}
              projectId={project.id}
              existing={existing}
              revising={Boolean(existing)}
            />
          );
        })}
      </div>
    </Card>
  );
}

/**
 * A review already left: what was said, not a form that looks like
 * it was never touched.
 */
function SubmittedReview({
  teammate,
  review,
}: {
  teammate: User;
  review: PeerReview;
}) {
  const axes: [string, number | null][] = [
    ["Overall", review.stars],
    ["Collaboration", review.collaboration ?? null],
    ["Craft", review.craft ?? null],
    ["Reliability", review.reliability ?? null],
    ["Professionalism", review.professionalism ?? null],
    ["Communication", review.communication ?? null],
  ];
  return (
    <div
      id={`review-${teammate.id}`}
      className="scroll-mt-24 rounded-lg border border-[#007048]/40 bg-[var(--surface-elevated)] p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">
          Your review of {publicName(teammate)}
        </span>
        <StatusPill tone="good">Submitted</StatusPill>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {axes.map(([label, value]) => (
          <StarsStatic key={label} label={label} value={value} size="sm" />
        ))}
      </div>

      {review.prose && (
        <p className="mt-3 rounded-lg bg-[var(--surface)] px-3 py-2 text-sm text-ink-muted">
          {review.prose}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Link
          href={`?edit=${encodeURIComponent(teammate.id)}#review-${teammate.id}`}
          className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-[11px] hover:border-brand-magenta hover:text-brand-magentaText"
        >
          Change this review
        </Link>
        <span className="text-[11px] text-ink-faint">
          Editable until the round closes. {publicName(teammate)} sees
          the score, never who left it.
        </span>
      </div>
    </div>
  );
}

function ReviewForm({
  teammate,
  projectId,
  existing,
  revising = false,
}: {
  teammate: User;
  projectId: string;
  /** Their current review of this person, when there is one. */
  existing?: PeerReview;
  /** Open because the reviewer asked to change an answer. */
  revising?: boolean;
}) {
  return (
    <form
      action={submitPeerReview}
      id={`review-${teammate.id}`}
      className="scroll-mt-24 rounded-lg border border-[var(--surface-border)] p-4 space-y-3"
    >
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="revieweeId" value={teammate.id} />

      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium">{publicName(teammate)}</span>
        <span className="text-[10px] uppercase tracking-wider text-ink-faint">
          Anonymous to {publicName(teammate).split(" ")[0]}
        </span>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <StarSelect
          name="stars"
          label="Overall"
          defaultValue={existing?.stars}
          autoFocus
        />
        <StarSelect defaultValue={existing?.collaboration} name="collaboration" label="Collaboration" />
        <StarSelect defaultValue={existing?.craft} name="craft" label="Craft" />
        <StarSelect defaultValue={existing?.reliability} name="reliability" label="Reliability" />
        <StarSelect defaultValue={existing?.professionalism} name="professionalism" label="Professionalism" />
        <StarSelect defaultValue={existing?.communication} name="communication" label="Communication" />
      </div>
      <p className="text-[10px] text-ink-faint">
        Professionalism: comms hygiene, boundary respect,
        client-facing conduct. Repeated low scores flag admin for
        compliance review, separate from the peer sentiment above.
      </p>

      <div>
        <label
          htmlFor={`prose-${teammate.id}`}
          className="block text-[11px] uppercase tracking-wider text-ink-muted"
        >
          What stood out? (≥ 20 chars)
        </label>
        <textarea
          id={`prose-${teammate.id}`}
          name="prose"
          required
          rows={3}
          minLength={20}
          defaultValue={existing?.prose ?? ""}
          placeholder="Be specific. Admin will use this to calibrate, and the aggregate rolls up to their profile."
          className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
      </div>

      {/*
        The button names who it posts for. "Submit review" on a card
        that happens to sit under a handle leaves the reader working
        out which person they are about to rate, and the answer is
        not reversible once the round closes.
      */}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          className="rounded-full px-4 py-1.5 text-xs font-medium text-white"
          style={{ backgroundColor: "#5070F0" }}
        >
          {revising
            ? `Save your review of ${publicName(teammate)}`
            : `Submit your review of ${publicName(teammate)}`}
        </Button>
        {revising && (
          <Link
            href={`?#review-${teammate.id}`}
            className="text-[11px] text-ink-faint hover:text-ink-muted"
          >
            Cancel
          </Link>
        )}
      </div>
    </form>
  );
}

function StarSelect({
  name,
  label,
  autoFocus,
  defaultValue,
}: {
  name: string;
  label: string;
  /**
   * Accepted and ignored. The stars take focus in document order and
   * a rating control that grabs focus on page load scrolls the
   * reviewer past the question it belongs to.
   */
  autoFocus?: boolean;
  /** Stored half-steps, 2..10, when this is a revision. */
  defaultValue?: number | null;
}) {
  void autoFocus;
  // Named StarSelect still, and it is no longer a select. The name
  // stays because every call site below passes the same props and
  // renaming them is a churnier diff than the change itself.
  return (
    <StarPicker name={name} label={label} defaultValue={defaultValue ?? null} required />
  );
}
