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
 *   - A "submitted ✓" stub (if currentUser has already reviewed them)
 *   - An inline form posting to `submitPeerReview`
 *
 * Anonymity posture: this surface is rendered to the REVIEWER only.
 * Reviewees see aggregate stars on /u/[handle], never reviewer identity.
 */
import { getAllUsers } from "@/lib/readers/users";
import { getReviewsBy, safely } from "@/lib/readers";
import { formatStars } from "@/lib/ratings";
import { submitPeerReview } from "@/lib/peer-review-actions";
import { publicName, type Project, type User } from "@/lib/types";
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
}: {
  project: Project;
  user: User;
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
  const reviewed = new Set(myReviews.map((r) => r.revieweeId));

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
        {teammates.map((teammate) => {
          const already = reviewed.has(teammate.id);
          if (already) {
            const mine = myReviews.find((r) => r.revieweeId === teammate.id);
            return (
              <ReviewedStub
                key={teammate.id}
                teammate={teammate}
                stars={mine?.stars ?? 0}
              />
            );
          }
          return (
            <ReviewForm
              key={teammate.id}
              teammate={teammate}
              projectId={project.id}
            />
          );
        })}
      </div>
    </Card>
  );
}

function ReviewedStub({
  teammate,
  stars,
}: {
  teammate: User;
  stars: number;
}) {
  return (
    <div className="rounded-lg border border-[#007048]/40 bg-[#007048]/5 px-4 py-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{publicName(teammate)}</span>
        <span className="text-xs uppercase tracking-wider text-[#007048]">
          {/* Half-steps since drizzle/0054. */}
          Submitted · {formatStars(stars)}★
        </span>
      </div>
    </div>
  );
}

function ReviewForm({
  teammate,
  projectId,
}: {
  teammate: User;
  projectId: string;
}) {
  return (
    <form
      action={submitPeerReview}
      className="rounded-lg border border-[var(--surface-border)] p-4 space-y-3"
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
          autoFocus
        />
        <StarSelect name="collaboration" label="Collaboration" />
        <StarSelect name="craft" label="Craft" />
        <StarSelect name="reliability" label="Reliability" />
        <StarSelect name="professionalism" label="Professionalism" />
        <StarSelect name="communication" label="Communication" />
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
          placeholder="Be specific. Admin will use this to calibrate, and the aggregate rolls up to their profile."
          className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
      </div>

      <Button
        type="submit"
        className="rounded-full px-4 py-1.5 text-xs font-medium text-white"
        style={{ backgroundColor: "#5070F0" }}
      >
        Submit review
      </Button>
    </form>
  );
}

function StarSelect({
  name,
  label,
  autoFocus,
}: {
  name: string;
  label: string;
  autoFocus?: boolean;
}) {
  return (
    <div>
      <label
        htmlFor={`${name}-star`}
        className="block text-[11px] uppercase tracking-wider text-ink-muted"
      >
        {label}
      </label>
      <select
        id={`${name}-star`}
        name={name}
        required
        defaultValue=""
        autoFocus={autoFocus}
        className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
      >
        <option value="" disabled>
          Pick 1–5
        </option>
        <option value="5">★★★★★ Exceptional</option>
        <option value="4">★★★★ Strong</option>
        <option value="3">★★★ Solid</option>
        <option value="2">★★ Mixed</option>
        <option value="1">★ Did not work</option>
      </select>
    </div>
  );
}
