import { Button } from "@/components/Button";
/**
 * Project detail (Phase 2.5 sandbox, public-extended Phase 2.8).
 *
 * Three distinct lanes meet on this page:
 *
 *   - Internal projects (kind="internal") → members can pitch themselves
 *     via an inline apply form. Admins approve/reject in
 *     /admin/projects/applications. Approval auto-adds the user to
 *     `assignedMemberIds`.
 *   - Contract projects (kind="contract") → no apply form here. Bidding
 *     happens through QuoteSheet on /contracts. We just show a read-only
 *     overview with a CTA to the right surface. Project pages require
 *     sign-in; public contract listings are at /contracts.
 *
 * Bottom of the page also surfaces the project's existing application
 * lane (so the applicant can see their own status, and an admin can
 * see the full queue without leaving the project).
 *
 * REPLACE WITH: a Drizzle query joining `projects` + `users` for the
 * team list and `project_applications` for the queue. Server action
 * targets stay the same shape.
 */
import Link from "next/link";
import { ShieldCheck, Tags, Users } from "lucide-react";
import { AdminObjectControls } from "@/components/AdminObjectControls";
import { EngagementTermsPanel } from "@/components/EngagementTermsPanel";
import { ProjectTimeSection } from "@/components/ProjectTimeSection";
import { ReviewsDoor } from "@/components/ReviewsDoor";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth-stub";
import { getProjectById } from "@/lib/readers/projects";
import { getAllUsers } from "@/lib/readers/users";
import { getLatestTermsAddressee, hasPendingAmendment } from "@/lib/readers/engagement-terms";
import { engagementPanelView } from "@/lib/engagement-terms";
import {
  getMilestonesForProject,
  mvpScoreReader,
  safely,
} from "@/lib/readers";
import { getApplicationsForProject } from "@/lib/readers/project-applications";
import {
  applyToProject,
  withdrawProjectApplication,
} from "@/lib/project-application-actions";
import { submitProspectiveContribution } from "@/lib/prospective-contribution-actions";
import {
  INDUSTRY_LABELS,
  PROJECT_APPLICATION_STATUS_LABELS,
  MILESTONE_STATUS_LABELS,
  publicName,
  adminName,
  type MilestoneStatus,
  type Project,
  type ProjectApplication,
  type User,
} from "@/lib/types";
import { Brief, briefHeadings } from "@/components/Brief";
import { BriefTableOfContents } from "@/components/BriefTableOfContents";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { OpportunityHeader } from "@/components/OpportunityHeader";
import { ExpandableSkillTags } from "@/components/ExpandableSkillTags";
import { RichTextEditor } from "@/components/RichTextEditor";
import { StructuredText } from "@/components/StructuredText";
import { formatProposalHours } from "@/lib/proposal-terms";
import { MilestoneTracker } from "@/components/MilestoneTracker";
import { MilestoneProgress } from "@/components/MilestoneProgress";
import { TalentHand, type TalentHandEntry } from "@/components/TalentHand";
import {
  deriveTradingCardTier,
} from "@/components/TradingCard";
import { championsCourtMembers } from "@/lib/mvp-score";
import type { MvpScore } from "@/lib/types";
import { updateMilestoneStatus } from "@/lib/milestone-actions";
import { PaperworkNotice } from "@/components/PaperworkNotice";
import { paperworkFor } from "@/lib/sow-gate";

const TALENT_MILESTONE_STATUSES: MilestoneStatus[] = [
  "not_started",
  "in_progress",
  "blocked",
  "completed",
];

const STATUS_ACCENT: Record<ProjectApplication["status"], string> = {
  pending: "#5070F0",
  approved: "#007048",
  rejected: "#D828A0",
  withdrawn: "#666666",
};

/**
 * Roster lookup. Takes the already-loaded user list rather than
 * reaching for a module-level array, so the page runs one query
 * instead of one per row.
 */
function userById(roster: User[], id: string): User | undefined {
  return roster.find((u) => u.id === id);
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// Reads the database, so never statically rendered (CLAUDE.md, section 4).
export const dynamic = "force-dynamic";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(`/signin?next=/projects/${encodeURIComponent(id)}`);

  // Reader swap 2026-08-29: was MOCK_PROJECTS, so a real project's
  // detail page 404'd.
  const project = await getProjectById(id);
  if (!project) notFound();

  const [{ users: roster }, allScores] = await Promise.all([
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => mvpScoreReader.all(), []),
  ]);
  const scoreById = new Map(allScores.map((sc) => [sc.userId, sc]));

  const isInternal = project.kind === "internal";
  const isAdmin = user?.isAdmin ?? false;
  const onTeam = user
    ? project.assignedMemberIds.includes(user.id)
    : false;
  const acceptingApplicants =
    isInternal &&
    !!user &&
    !onTeam &&
    (project.status === "open" || project.status === "in_progress");
  const acceptingOutsideOffers =
    isInternal &&
    (project.status === "open" || project.status === "in_progress");

  // Reader swap 2026-09-03. The proposal list on a project page, and
  // "have I already applied", both read the fixture. So a member
  // looking at a real internal project saw seed proposals from seed
  // people, and the form did not know they had already applied.
  const allApps = await safely(
    () => getApplicationsForProject(project.id),
    [],
  );
  const myLatest = user
    ? allApps
        .filter((a) => a.userId === user.id)
        .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0] ?? null
    : null;
  const myPending = myLatest && myLatest.status === "pending" ? myLatest : null;

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <OpportunityHeader
        backHref="/projects"
        backLabel="All projects"
        imageUrl={project.featuredImageUrl}
        kind="Project"
        industry={INDUSTRY_LABELS[project.industry]}
        title={project.title}
        postedAt={project.createdAt}
        trailing={
          <span
            className="rounded-full bg-[rgba(80,112,240,0.18)] px-2.5 py-0.5 text-xs font-medium capitalize text-[var(--fm-blue-text)]"
          >
            {project.status.replace("_", " ")}
          </span>
        }
      />

      <div className="mt-8 grid min-w-0 gap-6 lg:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)_20rem]">
        <BriefTableOfContents
          targetId="project-brief"
          headings={briefHeadings(project.description)}
        />
        <div className="min-w-0 space-y-6">
          <section id="project-brief" className="min-w-0">
            {/* Editorial reading surface, deliberately quieter than the action cards in the right rail. */}
            <Card className="min-w-0 p-5 sm:p-8">
              <Brief text={project.description} title={project.title} />
              <AdminObjectControls
                editHref={`/admin/projects/${project.id}/edit`}
                label="initiative"
              />
            </Card>
          </section>

          {/* ── Engagement terms ────────────────────────────────
              The contract itself. Nine columns of terms were being
              written and none of them rendered anywhere, so after
              acceptance the only way to read what had been agreed was
              to query the database. */}
          {project.engagementState && (
            <section>
              <EngagementTermsPanel
                project={project}
                clientDisplayName={project.clientId}
                view={engagementPanelView({
                  userId: user?.id ?? null,
                  isAdmin,
                  assignedMemberIds: project.assignedMemberIds,
                  // Who the terms are for, by the same check the
                  // decision uses: on the roster is not enough.
                  terms: await safely(() => getLatestTermsAddressee(project.id), null),
                  amendmentPending: await safely(() => hasPendingAmendment(project.id), false),
                })}
              />
            </section>
          )}

          {/* ── Hours, on hourly engagements ───────────
              The timesheet model shipped 2026-11-18 with nothing
              calling it, so a Builder had no way to enter an hour
              and the whole feature was unreachable. Renders itself
              away unless this person is on the job and the
              engagement is actually billed hourly. */}
          {user && (
            <ProjectTimeSection
              project={project}
              user={user}
              onTeam={onTeam}
            />
          )}

          {/* ── Milestone tracker (Domino's-style) ───── */}
          {/* Milestones cannot start or finish before the paperwork
              (contract flow PR 5). Said here, above the board, so the
              status picker is not the first place anyone finds out. */}
          {/* The hours card already says it to a Builder on an hourly
              engagement, so it is not said twice. */}
          {user &&
            (onTeam || isAdmin) &&
            !isInternal &&
            !(onTeam && project.engagementBasis === "hourly") && (
            <PaperworkNotice
              state={await safely(() => paperworkFor(project.id), null)}
              audience={isAdmin ? "admin" : "builder"}
              contractHref={`/admin/contracts/${project.id}`}
            />
          )}
          {user && (
            <ProjectMilestonesSection
              project={project}
              user={user}
              onTeam={onTeam}
            />
          )}

          {/* ── Reviews live in their own section ───────────────────
              Jamar: "We don't want reviews literally happening on
              the deal", and "Reviews need their own section, just
              like settlement."

              Both forms used to render here, live the moment a
              contract hit completed. That put the rating of a
              person on the page about the work, visible while the
              deal was still being read, with no configuration step
              in front of it. Settlement does not work that way and
              neither should this.

              What stays is a door. The forms are at
              /projects/[id]/reviews, which checks for itself that
              the viewer was on the engagement. */}
          {user && <ReviewsDoor project={project} user={user} />}

          {/* ── Apply form / current-status banner (signed-in members) ─── */}
          {isInternal && user && (
            <ApplySection
              project={project}
              user={user}
              myPending={myPending}
              myLatest={myLatest}
              onTeam={onTeam}
              acceptingApplicants={acceptingApplicants}
            />
          )}

          {/* ── Public "Offer to help" form — unauthenticated visitors ── */}
          {isInternal && !user && (
            <ProspectiveOfferSection
              project={project}
              accepting={acceptingOutsideOffers}
            />
          )}

          {!isInternal && (
            <Card>
              <CardEyebrow>External work</CardEyebrow>
              <p className="mt-2 text-sm text-ink-muted">
                Bidding on external client contracts goes through a
                structured quote sheet so the client sees one consistent
                proposal.
              </p>
              <Link
                href="/contracts"
                className="mt-4 inline-block rounded-full bg-ink px-4 py-2 text-xs font-medium text-[var(--surface)] hover:bg-brand-magenta hover:text-black"
              >
                Open the contracts queue →
              </Link>
            </Card>
          )}

          {/* ── Application queue (admins see all, members see their own) */}
          {isInternal && user && (
            <ApplicationQueue
                  roster={roster}
                  applications={allApps}
              isAdmin={isAdmin}
              currentUserId={user.id}
            />
          )}
        </div>

        {/* Desktop rail: project controls remain reachable alongside the brief. */}
        <aside className="h-fit min-w-0 space-y-4 lg:sticky lg:top-24 lg:self-start">
          <Card>
            <CardTitle>
              <span className="flex items-center gap-2">
                <Users aria-hidden="true" size={18} strokeWidth={1.75} />
                Team
              </span>
            </CardTitle>
            {project.assignedMemberIds.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">
                Open seat — looking for the right contributor.
              </p>
            ) : (
              <div className="mt-3">
                <TeamHand
                  project={project}
                  roster={roster}
                  scoreById={scoreById}
                  allScores={allScores}
                />
              </div>
            )}
          </Card>

          {project.skillsRequired.length > 0 && (
            <Card>
              <CardTitle>
                <span className="flex items-center gap-2">
                  <Tags aria-hidden="true" size={18} strokeWidth={1.75} />
                  Skills
                </span>
              </CardTitle>
              <ExpandableSkillTags skills={project.skillsRequired} />
            </Card>
          )}

          {user && isAdmin && isInternal && (
            <Card>
              <CardTitle>
                <span className="flex items-center gap-2">
                  <ShieldCheck aria-hidden="true" size={18} strokeWidth={1.75} />
                  Admin
                </span>
              </CardTitle>
              <p className="mt-2 text-sm text-ink-muted">
                {allApps.filter((a) => a.status === "pending").length} pending
                application
                {allApps.filter((a) => a.status === "pending").length === 1
                  ? ""
                  : "s"}{" "}
                across the cooperative.
              </p>
              <Link
                href="/admin/projects/applications"
                className="fm-btn-primary mt-3 inline-block rounded-full px-3 py-1.5 text-xs font-medium"
              >
                Open applications queue →
              </Link>
              <Link
                href="/admin/projects/contributions"
                className="mt-2 inline-block rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
              >
                Outside contributor queue →
              </Link>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

/** Inline apply form / status banner for the signed-in member. */
function ApplySection({
  project,
  user,
  myPending,
  myLatest,
  onTeam,
  acceptingApplicants,
}: {
  project: Project;
  user: User;
  myPending: ProjectApplication | null;
  myLatest: ProjectApplication | null;
  onTeam: boolean;
  acceptingApplicants: boolean;
}) {
  // Already on the team — no form, just acknowledge.
  if (onTeam) {
    return (
      <Card className="border-[#007048]/40">
        <CardEyebrow>You're on this</CardEyebrow>
        <p className="mt-2 text-sm text-ink-muted">
          You're contributing on {project.title}. Coordination happens in
          the cooperative channel — admin will loop in scope updates as
          they land.
        </p>
      </Card>
    );
  }

  // There's a pending application — show status + withdraw.
  if (myPending) {
    return (
      <Card className="border-[#5070F0]/40">
        <CardEyebrow>Your application</CardEyebrow>
        <p className="mt-2 text-sm text-ink-muted">
          Submitted {formatDate(myPending.createdAt)} for{" "}
          <span className="text-ink">"{myPending.proposedRole}"</span>.
          Pending admin review.
        </p>
        <StructuredText text={myPending.pitch} />
        <form action={withdrawProjectApplication} className="mt-4">
          <input type="hidden" name="id" value={myPending.id} />
          <input
            type="hidden"
            name="next"
            value={`/projects/${project.id}`}
          />
          <Button
            type="submit"
            className="rounded-full border border-[var(--surface-border)] px-4 py-2 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Withdraw application
          </Button>
        </form>
      </Card>
    );
  }

  // Decision already on file (rejected/withdrawn). Show outcome + allow re-apply.
  const decided =
    myLatest &&
    (myLatest.status === "rejected" || myLatest.status === "withdrawn")
      ? myLatest
      : null;

  if (!acceptingApplicants && !decided) {
    return (
      <Card>
        <CardEyebrow>Applications closed</CardEyebrow>
        <p className="mt-2 text-sm text-ink-muted">
          {project.status === "completed"
            ? "This initiative wrapped up."
            : "Not currently accepting new contributors."}
        </p>
      </Card>
    );
  }

  return (
    <Card>
      <CardEyebrow>
        {decided ? "Apply again" : "Apply to contribute"}
      </CardEyebrow>
      {decided && (
        <p
          className="mt-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            borderColor: STATUS_ACCENT[decided.status] + "55",
            color: STATUS_ACCENT[decided.status],
          }}
        >
          Last application:{" "}
          {PROJECT_APPLICATION_STATUS_LABELS[decided.status]} on{" "}
          {formatDate(decided.reviewedAt ?? decided.withdrawnAt ?? decided.createdAt)}.
          {decided.adminNote && (
            <span className="block mt-1 italic text-ink-muted">
              "{decided.adminNote}"
            </span>
          )}
        </p>
      )}

      <form
        action={applyToProject}
        className="mt-4 space-y-4 text-sm"
      >
        <input type="hidden" name="projectId" value={project.id} />

        <div>
          <label
            htmlFor="proposedRole"
            className="block text-xs uppercase tracking-wider text-ink-muted"
          >
            What role would you take?
          </label>
          <input
            id="proposedRole"
            name="proposedRole"
            type="text"
            required
            placeholder="e.g. Front-end pair, design lead, voice direction"
            className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </div>

        <div>
          <p className="block text-xs uppercase tracking-wider text-ink-muted">
            Why you, why now?
          </p>
          <RichTextEditor
            name="pitch"
            initialValue=""
            required
          />
          <p className="mt-2 text-xs text-ink-faint">
            Speak to the work — what you&apos;d contribute, relevant past projects, and anything we should know.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          <div>
            <label
              htmlFor="hoursPerWeek"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Minimum hours per week
            </label>
            <input
              id="hoursPerWeek"
              name="hoursPerWeek"
              type="number"
              min={1}
              max={60}
              required
              defaultValue={5}
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="hoursPerWeekMax" className="block text-xs uppercase tracking-wider text-ink-muted">
              Maximum hours per week (optional)
            </label>
            <input
              id="hoursPerWeekMax"
              name="hoursPerWeekMax"
              type="number"
              min={1}
              max={60}
              placeholder="30"
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="portfolioLink"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Reference link (optional)
            </label>
            <input
              id="portfolioLink"
              name="portfolioLink"
              type="url"
              placeholder="https://"
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
        </div>

        <p className="text-[11px] text-ink-faint">
          Submitting as {publicName(user)}. Admin will review and notify
          you in your inbox — usually within a few days.
        </p>

        <Button
          type="submit"
          className="rounded-full px-5 py-2 text-sm font-medium text-white"
          style={{ backgroundColor: "#5070F0" }}
        >
          Submit application
        </Button>
      </form>
    </Card>
  );
}

/**
 * Public "Offer to help" form for unauthenticated visitors. Mirrors the
 * shape of ApplySection but writes a ProspectiveContribution row instead
 * of a ProjectApplication. Submitter never has to sign in; admin
 * triages in /admin/projects/contributions.
 */
function ProspectiveOfferSection({
  project,
  accepting,
}: {
  project: Project;
  accepting: boolean;
}) {
  if (!accepting) {
    return (
      <Card>
        <CardEyebrow>Outside contributions closed</CardEyebrow>
        <p className="mt-2 text-sm text-ink-muted">
          {project.status === "completed"
            ? "This initiative wrapped up."
            : "Not accepting outside contributors right now."}
        </p>
      </Card>
    );
  }

  return (
    <Card className="border-[#007048]/40">
      <CardEyebrow>Offer to help — no account needed</CardEyebrow>
      <p className="mt-2 text-sm text-ink-muted">
        You don&apos;t have to be in the cooperative to pitch in on this
        project. Tell us who you are, what you&apos;d take on, and how
        much time you can give. Admin reviews each offer and follows up
        by email — usually within a few days.
      </p>
      <p className="mt-2 text-xs text-ink-faint">
        Submitting an offer doesn&apos;t grant cooperative standing. If
        you want that, see the three earned paths on{" "}
        <Link href="/whitelist" className="text-brand-magentaText hover:underline">
          /whitelist
        </Link>
        .
      </p>

      <form
        action={submitProspectiveContribution}
        className="mt-5 space-y-4 text-sm"
      >
        <input type="hidden" name="projectId" value={project.id} />

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="contactName"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Your name
            </label>
            <input
              id="contactName"
              name="contactName"
              type="text"
              required
              maxLength={120}
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="contactEmail"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Email
            </label>
            <input
              id="contactEmail"
              name="contactEmail"
              type="email"
              required
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="proposedRole"
            className="block text-xs uppercase tracking-wider text-ink-muted"
          >
            What role would you take?
          </label>
          <input
            id="proposedRole"
            name="proposedRole"
            type="text"
            required
            placeholder="e.g. Front-end pair, design lead, voice direction"
            className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label
            htmlFor="pitch"
            className="block text-xs uppercase tracking-wider text-ink-muted"
          >
            How would you contribute?
          </label>
          <textarea
            id="pitch"
            name="pitch"
            required
            minLength={40}
            rows={4}
            placeholder="Speak to the work — what you'd bring, relevant past projects, how you found us, anything we should know."
            className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
          />
          <span className="mt-1 block text-[11px] text-ink-faint">
            40 characters minimum.
          </span>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="hoursPerWeek"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Hours per week
            </label>
            <input
              id="hoursPerWeek"
              name="hoursPerWeek"
              type="number"
              min={0}
              max={60}
              defaultValue={4}
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label
              htmlFor="portfolioLink"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Reference link (optional)
            </label>
            <input
              id="portfolioLink"
              name="portfolioLink"
              type="url"
              placeholder="https://"
              className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>
        </div>

        <Button
          type="submit"
          className="rounded-full px-5 py-2 text-sm font-medium text-white"
          style={{ backgroundColor: "#007048" }}
        >
          Send offer
        </Button>
      </form>
    </Card>
  );
}

/** Bottom-of-page list of all applications for this project. */
function ApplicationQueue({
  applications,
  isAdmin,
  currentUserId,
  roster,
}: {
  applications: ProjectApplication[];
  isAdmin: boolean;
  currentUserId: string;
  roster: User[];
}) {
  // Members only see their own rows; admins see everyone.
  const visible = isAdmin
    ? applications
    : applications.filter((a) => a.userId === currentUserId);

  if (visible.length === 0) return null;

  return (
    <Card>
      <CardEyebrow>
        {isAdmin ? "All applications" : "Your application history"}
      </CardEyebrow>
      <ul className="mt-3 divide-y divide-[var(--surface-border)] text-sm">
        {visible.map((a) => {
          const applicant = userById(roster, a.userId);
          const accent = STATUS_ACCENT[a.status];
          return (
            <li key={a.id} className="py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="font-medium">
                  {isAdmin && applicant
                    ? `${adminName(applicant)} — `
                    : ""}
                  <span className="text-ink-muted">{a.proposedRole}</span>
                </div>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wider"
                  style={{
                    backgroundColor: accent + "22",
                    color: accent,
                  }}
                >
                  {PROJECT_APPLICATION_STATUS_LABELS[a.status]}
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                {formatProposalHours(a.hoursPerWeek, a.hoursPerWeekMax)} · {formatDate(a.createdAt)}
              </p>
              <StructuredText text={a.pitch} />
              {a.adminNote && (
                <p
                  className="mt-1 text-xs"
                  style={{ color: accent }}
                >
                  Admin: {a.adminNote}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {isAdmin && (
        <Link
          href="/admin/projects/applications"
          className="mt-4 inline-block text-xs text-brand-magentaText hover:underline"
        >
          Decide pending applications →
        </Link>
      )}
    </Card>
  );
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
async function ProjectMilestonesSection({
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
                className="rounded-lg border border-[var(--surface-border)] p-3"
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
function TeamHand({
  project,
  roster,
  scoreById,
  allScores,
}: {
  project: Project;
  roster: User[];
  scoreById: Map<string, MvpScore>;
  allScores: MvpScore[];
}) {
  const courtIds = new Set(championsCourtMembers(allScores, roster));

  const entries: TalentHandEntry[] = project.assignedMemberIds
    .map((memberId): TalentHandEntry | null => {
      const user = roster.find((u) => u.id === memberId);
      if (!user) return null;
      const mvpSnapshot = scoreById.get(user.id) ?? null;
      const tier = deriveTradingCardTier({
        ovr: mvpSnapshot ? mvpSnapshot.ovr : null,
        isProvisional: mvpSnapshot?.isProvisional ?? false,
        isInChampionsCourt: courtIds.has(user.id),
        membershipTier: user.membershipTier,
      });
      const entry: TalentHandEntry = {
        user: {
          id: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          handle: user.handle,
          profileImageUrl: user.profileImageUrl,
          avatarPortraitUrl: user.avatarPortraitUrl,
          discipline: user.discipline,
          membershipTier: user.membershipTier,
        },
        tier,
      };
      // Discipline reads as the relevance line for retro views —
      // future quote-side wiring provides real "why this person"
      // narrative per card.
      if (user.primaryIndustry) {
        entry.relevance = `${INDUSTRY_LABELS[user.primaryIndustry]} lead on this engagement.`;
      }
      return entry;
    })
    .filter((e): e is TalentHandEntry => e !== null);

  if (entries.length === 0) return null;

  return (
    <TalentHand
      entries={entries}
      deal
      aspectRatio="3/4"
      // Crew labels lead with the skills this contract asked for.
      engagement={{
        skillsRequired: project.skillsRequired,
        industry: project.industry,
      }}
    />
  );
}
