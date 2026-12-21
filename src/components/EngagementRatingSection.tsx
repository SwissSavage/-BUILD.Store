/**
 * The admin's rating of how the engagement went.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY IT IS HERE AND NOT ON SETTLE (2026-12-21)
 *
 * This field lived on /admin/contracts/[id]/settle, among the payout
 * splits, and the notification asking for it linked there. So an admin
 * told "engagement rating needed" landed on a page headed "Revenue
 * dispatched. Read-only audit view", with the contributor pool, the
 * executive share and the reserve on it. On a settled contract the
 * form is not rendered at all, because that block is gated on the
 * bonus still being pending. The notification asked for something the
 * page it opened could not take.
 *
 * Jamar, three times: stuff needs to go to what it says.
 *
 * It is a rating, so it belongs with the ratings. Reviews have their
 * own surface for the same reason settlement does, and this is the
 * third slot in the same blend the other two feed: 0.4 peer, 0.4
 * client, 0.2 this.
 * ─────────────────────────────────────────────────────────────
 */
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { setPmEngagementRating } from "@/lib/bonus-release-actions";
import { HALF_STEPS, formatStars } from "@/lib/ratings";
import type { Project, User } from "@/lib/types";

export function EngagementRatingSection({
  project,
  user,
}: {
  project: Project;
  user: User;
}) {
  // The admins who ran it are the ones asked. A contributor rates
  // people, not the engagement they delivered.
  const ranIt =
    user.isAdmin === true && (project.adminUserIds ?? []).includes(user.id);
  if (!ranIt) return null;

  const already = project.pmEngagementRating;

  return (
    <Card>
      <CardEyebrow>How it was run</CardEyebrow>
      <CardTitle className="mt-2">Your rating of this engagement</CardTitle>
      <p className="mt-2 text-sm text-ink-muted">
        Not a rating of anyone on it. How the engagement itself went:
        scope, client, the shape of the work. It carries 0.2 of the
        blend, beside the peer and client slots at 0.4 each.
        {already
          ? " You have answered. Changing it here replaces your answer."
          : ""}
      </p>

      <form
        action={setPmEngagementRating}
        className="mt-5 flex flex-wrap items-end gap-3"
      >
        <input type="hidden" name="projectId" value={project.id} />
        <label className="flex flex-col">
          <span className="text-[11px] uppercase tracking-wider text-ink-muted">
            Overall
          </span>
          <select
            name="rating"
            defaultValue={already ?? ""}
            required
            className="mt-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
          >
            <option value="" disabled>
              Pick 1–5
            </option>
            {[...HALF_STEPS].reverse().map((n) => (
              <option key={n} value={n}>
                {formatStars(n)}★
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="primary" size="compact">
          {already ? "Update rating" : "Submit rating"}
        </Button>
      </form>
    </Card>
  );
}
