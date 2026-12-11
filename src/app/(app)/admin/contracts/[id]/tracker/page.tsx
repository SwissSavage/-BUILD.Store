import { Button } from "@/components/Button";
/**
 * Admin: project milestone tracker (PM surface).
 *
 * Full CRUD over `project_milestones` for one contract:
 *   - Add a milestone with title, description, owner, due date.
 *   - Update status from any state to any other.
 *   - Send a ping to the owner.
 *   - Resolve a blocker.
 *   - Delete a milestone.
 *
 * Plus the manual deadline sweep at the top — fires `milestone_due_soon`
 * and `milestone_overdue` notifications for everything that qualifies,
 * debounced 24 hours.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth-stub";
import { getProjectById } from "@/lib/readers/projects";
import { getMilestonesForProject, safely } from "@/lib/readers";
import { getAllUsers } from "@/lib/readers/users";
import {
  createMilestone,
  deleteMilestone,
  editMilestone,
  pingMilestoneOwner,
  resolveBlocker,
  seedProjectWithTemplate,
  sweepDeadlines,
  updateMilestoneStatus,
} from "@/lib/milestone-actions";
import {
  MILESTONE_STATUS_LABELS,
  publicName,
  type MilestoneStatus,
  type ProjectMilestone,
  type User,
} from "@/lib/types";
import {
  getLiveTrackerToken,
  trackerLinkUrl,
} from "@/lib/tracker-link-tokens";
import {
  issueTrackerLink,
  revokeTrackerLink,
} from "@/lib/tracker-link-actions";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { MilestoneTracker } from "@/components/MilestoneTracker";
import { PaperworkNotice } from "@/components/PaperworkNotice";
import { paperworkFor } from "@/lib/sow-gate";

const STATUS_OPTIONS: MilestoneStatus[] = [
  "not_started",
  "in_progress",
  "blocked",
  "completed",
];

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

/**
 * Resolve a milestone owner's display name from the already-loaded
 * roster. Falls back to the raw id when the owner is no longer a
 * member, which is better than rendering blank.
 */
function makeOwnerLabel(roster: User[]) {
  const byId = new Map(roster.map((u) => [u.id, u]));
  return (ownerUserId: string): string => {
    const u = byId.get(ownerUserId);
    return u ? publicName(u) : ownerUserId;
  };
}

export const dynamic = "force-dynamic";

export default async function AdminTrackerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  // Reader swap 2026-08-29: admin tracker read seed projects, seed
  // milestones, and a seed roster.
  const project = await getProjectById(id);
  if (!project) notFound();

  const [milestones, { users: roster }] = await Promise.all([
    safely(() => getMilestonesForProject(id), []),
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
  ]);
  const ownerLabel = makeOwnerLabel(roster);
  const userById = new Map(roster.map((u) => [u.id, u]));

  // Reader swap 2026-09-03. `milestones` above is the live table and
  // this line recomputed the same thing from the fixture, so the
  // progress bar and the milestone list underneath it were describing
  // two different projects. Derived from what is already loaded rather
  // than queried again.
  const completed = milestones.filter((m) => m.status === "completed").length;
  const progress = {
    completed,
    total: milestones.length,
    ratio: milestones.length === 0 ? 0 : completed / milestones.length,
  };
  const liveTrackerLink = await safely(
    () => getLiveTrackerToken(project.id),
    null,
  );
  const origin = (
    process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ""
  ).replace(/\/$/, "");
  const teamCandidates = project.assignedMemberIds
    .concat(project.adminUserIds)
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .map((uid) => userById.get(uid))
    .filter((u): u is NonNullable<typeof u> => Boolean(u));

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <CardEyebrow>Project tracker · admin</CardEyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold">
            {project.title}
          </h1>
          <p className="mt-2 text-sm text-ink-muted">
            {progress.completed} of {progress.total} milestones complete
            {progress.total > 0 && ` (${Math.round(progress.ratio * 100)}%)`}.
            Status: <strong>{project.status}</strong>.
          </p>
          <div className="mt-3">
            {/* Milestones cannot be created, started or finished before
                the paperwork (contract flow PR 5). */}
            <PaperworkNotice
              state={await safely(() => paperworkFor(project.id), null)}
              audience="admin"
              contractHref={`/admin/contracts/${project.id}`}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/admin/contracts/${id}/ledger`}
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Ledger
          </Link>
          <Link
            href={`/admin/contracts/${id}/attribution`}
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Attribution
          </Link>
          {/*
            Points at the live token, not the word "demo".

            This button carried `?token=demo` from before 2026-10-24,
            when /contracts/[id]/tracker gated on a hardcoded map whose
            `demo: "*"` entry authorised every project id. drizzle/0039
            replaced that map with real per-project tokens and the
            entry went away. The link did not, so every press of
            "Client preview" since has landed on "This link isn't
            valid" — the admin saw a broken page and had no way to tell
            whether the client's own link was broken too.

            With no live link there is nothing to preview, so the
            button says so rather than opening a rejection page.
          */}
          {liveTrackerLink ? (
            <Link
              href={`/contracts/${id}/tracker?token=${liveTrackerLink.token}`}
              className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
            >
              Client preview
            </Link>
          ) : (
            <span
              className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs text-ink-faint"
              title="Issue a client link below to preview what they see."
            >
              Client preview — no link issued
            </span>
          )}
        </div>
      </div>

      <div className="mt-8">
        <MilestoneTracker milestones={milestones} />
      </div>

      {/*
        The client's link to this board.

        Until 2026-10-24 /contracts/[id]/tracker gated on a three-entry
        map written into that page, including `demo: "*"`, which
        authorized every project id in the database. The other two
        pointed at seed contracts, so no real client had a working link
        and there was no way to make one. See
        drizzle/0039_project_tracker_tokens.sql.
      */}
      <Card className="mt-6">
        <CardEyebrow>Client link</CardEyebrow>
        {liveTrackerLink ? (
          <>
            <p className="mt-1 text-xs text-ink-muted">
              A link is out, good until{" "}
              {new Date(liveTrackerLink.expiresAt).toLocaleDateString(
                undefined,
                { year: "numeric", month: "short", day: "numeric" },
              )}
              .{" "}
              {liveTrackerLink.lastViewedAt
                ? `Last opened ${new Date(
                    liveTrackerLink.lastViewedAt,
                  ).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })}.`
                : "Not opened yet."}
            </p>
            <code className="mt-2 block overflow-x-auto rounded-md bg-[var(--surface-inset)] px-2 py-1 text-[11px] text-ink">
              {trackerLinkUrl(origin, project.id, liveTrackerLink.token)}
            </code>
          </>
        ) : (
          <p className="mt-1 text-xs text-ink-muted">
            No live link for this contract. Issue one so the client can
            watch the milestones land without having to ask.
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <form action={issueTrackerLink}>
            <input type="hidden" name="projectId" value={project.id} />
            <button
              type="submit"
              className="rounded-full border border-[var(--surface-border)] px-3 py-1 text-xs text-ink hover:border-brand-magenta"
            >
              {liveTrackerLink ? "Issue a fresh link" : "Issue client link"}
            </button>
          </form>
          {liveTrackerLink && (
            /* Separate from reissue on purpose. "They lost the email"
               and "that link reached somebody it should not have" are
               different problems, and handing out a new credential is
               the wrong default for the second one. */
            <form action={revokeTrackerLink}>
              <input type="hidden" name="projectId" value={project.id} />
              <button
                type="submit"
                className="text-xs text-brand-magentaText hover:underline"
              >
                Revoke without replacing
              </button>
            </form>
          )}
        </div>
        <p className="mt-2 text-[11px] text-ink-faint">
          Issuing a fresh link revokes the previous one, so there is
          never more than one live credential for an engagement. The
          link shows milestone titles, status, due dates and owner first
          names. It shows no rates, no payouts and no attachments.
        </p>
      </Card>

      <Card className="mt-6 border-[#5070F0]/40">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <CardEyebrow>Sweep</CardEyebrow>
            <CardTitle className="mt-1 text-lg">
              Run the deadline sweep
            </CardTitle>
            <p className="mt-2 text-sm text-ink-muted">
              Fires due-soon notifications to owners on rows due within
              three days, and overdue notifications to project admins on
              rows past due. Debounced 24 hours per row. Runs against
              every project in production via daily cron; this button is
              the manual trigger for sandbox use.
            </p>
          </div>
          <form action={sweepDeadlines}>
            <Button
              type="submit"
              className="rounded-full px-5 py-2 text-sm font-medium text-white"
              style={{ backgroundColor: "#5070F0" }}
            >
              Run sweep
            </Button>
          </form>
        </div>
      </Card>

      <section className="mt-10">
        <h2 className="font-display text-2xl font-semibold">
          Milestones ({milestones.length})
        </h2>
        <div className="mt-4 space-y-4">
          {milestones.length === 0 ? (
            <Card>
              <p className="text-sm text-ink-muted">
                No milestones yet. Seed a standard 5-milestone template
                (kickoff → discovery → build → review → handoff, weekly
                cadence) or add one manually below.
              </p>
              <form action={seedProjectWithTemplate} className="mt-4">
                <input type="hidden" name="projectId" value={id} />
                <Button
                  type="submit"
                  className="rounded-full border border-brand-magenta px-4 py-1.5 text-xs font-medium text-brand-magentaText hover:bg-brand-magenta hover:text-black"
                >
                  Seed with standard template
                </Button>
                <p className="mt-2 text-[11px] text-ink-faint">
                  All five land assigned to the first admin on the
                  project roster. Reassign owners + adjust due dates
                  after seeding.
                </p>
              </form>
            </Card>
          ) : (
            milestones.map((m) => (
              <MilestoneRow
                ownerLabel={ownerLabel}
                key={m.id}
                milestone={m}
                teamCandidates={teamCandidates}
              />
            ))
          )}
        </div>
      </section>

      <Card className="mt-10 border-[#D828A0]/40">
        <CardEyebrow>Add a milestone</CardEyebrow>
        <CardTitle className="mt-1 text-xl">New milestone</CardTitle>
        <form action={createMilestone} className="mt-5 grid gap-3 md:grid-cols-2">
          <input type="hidden" name="projectId" value={id} />
          <label className="block md:col-span-2">
            <span className="text-[11px] uppercase tracking-wider text-ink-muted">
              Title
            </span>
            <input
              name="title"
              type="text"
              required
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <label className="block md:col-span-2">
            <span className="text-[11px] uppercase tracking-wider text-ink-muted">
              Description (optional)
            </span>
            <textarea
              name="description"
              rows={2}
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase tracking-wider text-ink-muted">
              Owner
            </span>
            <select
              name="ownerUserId"
              required
              defaultValue=""
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="" disabled>
                Pick the milestone owner
              </option>
              {teamCandidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {publicName(u)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-[11px] uppercase tracking-wider text-ink-muted">
              Due date
            </span>
            <input
              name="dueAt"
              type="date"
              required
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </label>
          <div className="md:col-span-2">
            <Button
              type="submit"
              className="fm-btn-primary rounded-full px-5 py-2 text-sm font-medium"
            >
              Create milestone
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function MilestoneRow({
  milestone,
  teamCandidates,
  ownerLabel,
}: {
  milestone: ProjectMilestone;
  // Was `Array<{ id: string }>` and discarded with `void teamCandidates`
  // — passed in and never used. The correction form below needs the
  // real roster to offer an owner, so it is typed properly now.
  teamCandidates: User[];
  ownerLabel: (ownerUserId: string) => string;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <CardEyebrow>
            Step {milestone.sequence / 10}
            <span className="ml-2 text-ink-faint">
              · Due {formatDate(milestone.dueAt)}
            </span>
          </CardEyebrow>
          <CardTitle className="mt-1 text-lg">{milestone.title}</CardTitle>
          {milestone.description && (
            <p className="mt-1 text-xs text-ink-muted">
              {milestone.description}
            </p>
          )}
          <p className="mt-1 text-[11px] text-ink-faint">
            Owner: {ownerLabel(milestone.ownerUserId)}
          </p>
        </div>
        <span
          className="rounded-full px-3 py-1 text-[10px] uppercase tracking-wider"
          style={{
            backgroundColor:
              milestone.status === "completed"
                ? "rgba(0, 112, 72, 0.12)"
                : milestone.status === "blocked"
                  ? "rgba(216, 40, 160, 0.12)"
                  : milestone.status === "in_progress"
                    ? "rgba(80, 112, 240, 0.12)"
                    : "rgba(102, 102, 102, 0.12)",
            color:
              milestone.status === "completed"
                ? "#007048"
                : milestone.status === "blocked"
                  ? "#D828A0"
                  : milestone.status === "in_progress"
                    ? "#5070F0"
                    : "#666666",
          }}
        >
          {MILESTONE_STATUS_LABELS[milestone.status]}
        </span>
      </div>

      {milestone.status === "blocked" && milestone.blockerNote && (
        <div
          className="mt-3 rounded-lg p-3 text-xs"
          style={{ backgroundColor: "rgba(216, 40, 160, 0.06)" }}
        >
          <span className="text-[10px] uppercase tracking-wider text-brand-magentaText">
            Blocker
          </span>
          <p className="mt-1 text-ink">{milestone.blockerNote}</p>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-end gap-2">
        <form action={updateMilestoneStatus} className="flex items-end gap-2">
          <input type="hidden" name="id" value={milestone.id} />
          <label className="flex flex-col text-[10px] uppercase tracking-wider text-ink-faint">
            Status
            <select
              name="status"
              defaultValue={milestone.status}
              className="mt-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-sm normal-case tracking-normal text-ink"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {MILESTONE_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          {/* When it actually landed, not when the button was pressed.
              Entering finished work after the fact is the normal case
              for anything that predates the app, and before this the
              tracker recorded the admin rather than the work. */}
          <label className="flex flex-col text-[10px] uppercase tracking-wider text-ink-faint">
            Completed on
            <input
              type="date"
              name="completedOn"
              defaultValue={milestone.completedAt?.slice(0, 10) ?? ""}
              max={new Date().toISOString().slice(0, 10)}
              className="mt-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-sm normal-case tracking-normal text-ink"
            />
          </label>
          <Button
            type="submit"
            className="rounded-full bg-ink px-3 py-1.5 text-[11px] font-medium text-[var(--surface)] hover:bg-brand-magenta hover:text-black"
          >
            Update
          </Button>
        </form>

        <form action={pingMilestoneOwner}>
          <input type="hidden" name="id" value={milestone.id} />
          <Button
            type="submit"
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-[11px] hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Ping owner
          </Button>
        </form>

        {milestone.status === "blocked" && (
          <form action={resolveBlocker}>
            <input type="hidden" name="id" value={milestone.id} />
            <Button
              type="submit"
              className="rounded-full px-3 py-1.5 text-[11px] font-medium text-white"
              style={{ backgroundColor: "#007048" }}
            >
              Resolve blocker
            </Button>
          </form>
        )}

        <form action={deleteMilestone}>
          <input type="hidden" name="id" value={milestone.id} />
          <Button
            type="submit"
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-[11px] text-brand-magentaText hover:bg-[var(--surface-inset)]"
          >
            Delete
          </Button>
        </form>
      </div>

      {/* Correct the row itself.
          There was no edit at all, so a due date typed wrong could only
          be fixed by deleting the row and making a new one. Jamar hit
          that closing out Advanced Welding: a milestone reading two
          years overdue, and the only available fix was moving the date
          to today, which swaps a wrong record for a different wrong
          one. Every change here is audited, because correcting a typo
          and rewriting history are the same keystrokes. */}
      <details className="mt-3 group">
        <summary className="cursor-pointer list-none text-[10px] uppercase tracking-wider text-ink-faint hover:text-brand-magentaText">
          Correct this milestone
          <span className="ml-1 group-open:hidden">▸</span>
          <span className="ml-1 hidden group-open:inline">▾</span>
        </summary>
        <form
          action={editMilestone}
          className="mt-2 space-y-2 rounded-lg border border-dashed border-[var(--surface-border)] p-3"
        >
          <input type="hidden" name="id" value={milestone.id} />
          <label className="block">
            <span className="text-[10px] uppercase tracking-wider text-ink-muted">
              Title
            </span>
            <input
              name="title"
              defaultValue={milestone.title}
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
            />
          </label>
          <label className="block">
            <span className="text-[10px] uppercase tracking-wider text-ink-muted">
              Description
            </span>
            <textarea
              name="description"
              rows={2}
              defaultValue={milestone.description ?? ""}
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
            />
          </label>
          <div className="grid gap-2 md:grid-cols-3">
            <label className="block">
              <span className="text-[10px] uppercase tracking-wider text-ink-muted">
                Owner
              </span>
              <select
                name="ownerUserId"
                defaultValue={milestone.ownerUserId}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
              >
                {teamCandidates.map((u) => (
                  <option key={u.id} value={u.id}>
                    {publicName(u)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-[10px] uppercase tracking-wider text-ink-muted">
                Due date
              </span>
              <input
                type="date"
                name="dueAt"
                defaultValue={milestone.dueAt.slice(0, 10)}
                className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
              />
            </label>
            {milestone.status === "completed" && (
              <label className="block">
                <span className="text-[10px] uppercase tracking-wider text-ink-muted">
                  Completed on
                </span>
                <input
                  type="date"
                  name="completedOn"
                  defaultValue={milestone.completedAt?.slice(0, 10) ?? ""}
                  max={new Date().toISOString().slice(0, 10)}
                  className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs"
                />
              </label>
            )}
          </div>
          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-[11px] hover:border-brand-magenta hover:text-brand-magentaText"
            >
              Save correction
            </button>
            <span className="text-[10px] text-ink-faint">
              Recorded in the audit log, field by field. A past due date
              is fine and usually right; the overdue sweep skips
              completed rows.
            </span>
          </div>
        </form>
      </details>
    </Card>
  );
}
