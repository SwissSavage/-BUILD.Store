/**
 * The milestone board for one engagement, for the people on it.
 *
 * Lifted verbatim out of the project detail page on 2026-12-21, when
 * contracts moved to /contracts/[id] and that page became internal
 * work only. Both still render it: an internal project has milestones
 * and so does a contract. The code did not change, only where it
 * lives, so that a Builder on a contract keeps the board they had.
 */
import Link from "next/link";
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { MilestoneProgress } from "@/components/MilestoneProgress";
import { MilestoneTracker } from "@/components/MilestoneTracker";
import { getMilestonesForProject, safely } from "@/lib/readers";
import { updateMilestoneStatus } from "@/lib/milestone-actions";
import {
  MILESTONE_STATUS_LABELS,
  type MilestoneStatus,
  type Project,
  type User,
} from "@/lib/types";

const TALENT_MILESTONE_STATUSES: MilestoneStatus[] = [
  "not_started",
  "in_progress",
  "blocked",
  "completed",
];

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Reader swap 2026-09-03: read milestonesForProject off the fixture,
 * so a member looking at a real project saw seed milestones with seed
 * owners, and their own assigned work was nowhere.
 *
 * Async server component rather than a prop drilled from the page,
 * because this section renders conditionally and loading its data
 * only when it renders is the cheaper shape.
 */
export async function ProjectMilestonesSection({
  project,
  user,
  onTeam,
}: {
  project: Project;
  user: User;
  onTeam: boolean;
}) {
  const milestones = await safely(
    () => getMilestonesForProject(project.id),
    [],
  );
  if (milestones.length === 0) return null;

  const mine = milestones.filter((m) => m.ownerUserId === user.id);
  const isAdmin = user.isAdmin;

  // ──────────────────────────────────────────────────────────────
  // WHO SEES THE BOARD (2026-10-28)
  //
  // `onTeam` was destructured into this component, typed, and then
  // never read. So <MilestoneTracker> rendered the entire engagement
  // to any signed-in member who opened this page: every milestone
  // title, description, due date and owner name, on any contract,
  // whether or not they had anything to do with it. The status-update
  // cards below were correctly limited to `mine`; the board above them
  // was not limited to anything.
  //
  // Jamar's report was that talent could not see the PM surfaces. The
  // truth was the reverse, and the reverse is the worse of the two.
  //
  // Admins and the people doing the work get the board. Everyone else
  // signed in gets the ratio and nothing else, which is the same line
  // the public cards draw: enough to see it is moving, nothing about
  // what the work is or who is carrying it.
  // ──────────────────────────────────────────────────────────────
  const canSeeBoard = isAdmin || onTeam;
  const completed = milestones.filter((m) => m.status === "completed").length;

  if (!canSeeBoard) {
    return (
      <section className="space-y-4">
        <div>
          <CardEyebrow>Delivery cycle</CardEyebrow>
          <h2 className="mt-1 font-display text-2xl font-semibold">
            Progress
          </h2>
        </div>
        <Card>
          <MilestoneProgress
            completed={completed}
            total={milestones.length}
            label="Milestones landed"
          />
          <p className="mt-3 text-xs text-ink-muted">
            The milestone detail is visible to the people assigned to
            this engagement and to admins.
          </p>
        </Card>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div>
        <CardEyebrow>Delivery cycle</CardEyebrow>
        <h2 className="mt-1 font-display text-2xl font-semibold">
          Milestone tracker
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          Live status across the engagement. Owners can flip status and
          flag blockers on their own milestones below.
        </p>
      </div>

      <MilestoneTracker milestones={milestones} />

      {(mine.length > 0 || isAdmin) && (
        <Card>
          <CardEyebrow>
            {isAdmin ? "All milestones" : "Your milestones"}
          </CardEyebrow>
          <CardTitle className="mt-1 text-lg">
            {isAdmin ? "Admin view" : "Update status"}
          </CardTitle>
          <p className="mt-1 text-xs text-ink-muted">
            {isAdmin
              ? "You can update any milestone's status from here. Full admin tracker available below."
              : "Move your milestones forward as you ship them. Flag blockers early; admins get the ping immediately."}
          </p>

          <div className="mt-4 space-y-3">
            {(isAdmin ? milestones : mine).map((m) => (
              <div
                key={m.id}
                // Milestone notifications link to #milestone-<id>, so
                // a ping about one opens on that one.
                id={`milestone-${m.id}`}
                className="scroll-mt-24 rounded-lg border border-[var(--surface-border)] p-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-sm">{m.title}</strong>
                  <span className="text-[10px] uppercase tracking-wider text-ink-faint">
                    Due {new Date(m.dueAt).toLocaleDateString()}
                  </span>
                </div>
                {m.description && (
                  <p className="mt-1 text-xs text-ink-muted">
                    {m.description}
                  </p>
                )}

                <form
                  action={updateMilestoneStatus}
                  className="mt-3 flex flex-wrap items-end gap-2"
                >
                  <input type="hidden" name="id" value={m.id} />
                  <label className="flex flex-col text-[10px] uppercase tracking-wider text-ink-faint">
                    Status
                    <select
                      name="status"
                      defaultValue={m.status}
                      className="mt-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-sm normal-case tracking-normal text-ink"
                    >
                      {TALENT_MILESTONE_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {MILESTONE_STATUS_LABELS[s]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-1 min-w-[180px] flex-col text-[10px] uppercase tracking-wider text-ink-faint">
                    Blocker note (only if blocked)
                    <input
                      type="text"
                      name="blockerNote"
                      defaultValue={m.blockerNote ?? ""}
                      placeholder="What needs to clear before this can move?"
                      className="mt-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-1 text-sm normal-case tracking-normal text-ink placeholder:text-ink-faint"
                    />
                  </label>
                  <Button
                    type="submit"
                    className="rounded-full bg-ink px-3 py-1.5 text-[11px] font-medium text-[var(--surface)] hover:bg-brand-magenta hover:text-black"
                  >
                    Save
                  </Button>
                </form>
              </div>
            ))}
          </div>

          {isAdmin && (
            <Link
              href={`/admin/contracts/${project.id}/tracker`}
              className="mt-4 inline-block text-xs text-brand-magentaText hover:underline"
            >
              Full admin tracker →
            </Link>
          )}
        </Card>
      )}

      {!onTeam && !isAdmin && mine.length === 0 && (
        <p className="text-xs text-ink-faint">
          You aren't on this engagement&apos;s team, so milestone editing
          is read-only.
        </p>
      )}
    </section>
  );
}

/**
 * Team hand — assigned crew rendered as a dealt hand of cards. Retro
 * view: no selection actions (the crew is locked in), just a
 * curated presentation of who's on this. Sets up the pattern for the
 * client-facing quote surface where the same shape gets selection
 * actions layered on.
 */
