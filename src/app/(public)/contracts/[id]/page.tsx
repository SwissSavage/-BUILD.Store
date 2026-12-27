/**
 * /contracts/[id] — public contract detail with JobPosting JSON-LD
 * (employmentType=CONTRACTOR).
 *
 * Skeleton (title, industry, skill tags, kind) is indexable.
 * Full brief + bid form require sign-in — that's where the actual
 * deliverables spec, timeline, and client details live.
 *
 * Hand-picked recruitment path: task #37 lets an admin fire the
 * invite ceremony with this contract's ID attached, so the invitee
 * lands post-signup on the /contracts/[id] full-brief view.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { publiclyListable } from "@/lib/public-visibility";
import { FileText, Send, Tags } from "lucide-react";
import { getProjectById } from "@/lib/readers/projects";
import { INDUSTRY_LABELS } from "@/lib/types";
import { getCurrentUser } from "@/lib/auth-stub";
import { EngagementTermsPanel } from "@/components/EngagementTermsPanel";
import { PaperworkNotice } from "@/components/PaperworkNotice";
import { ProjectMilestonesSection } from "@/components/ProjectMilestonesSection";
import { ReviewsDoor } from "@/components/ReviewsDoor";
import { ListingTakedown } from "@/components/ListingTakedown";
import { engagementPanelView } from "@/lib/engagement-terms";
import {
  getLatestTermsAddressee,
  hasPendingAmendment,
} from "@/lib/readers/engagement-terms";
import { paperworkFor } from "@/lib/sow-gate";
import { JobPostingJsonLd } from "@/components/JobPostingJsonLd";
import { Brief, briefHeadings, briefPlainText } from "@/components/Brief";
import { BriefTableOfContents } from "@/components/BriefTableOfContents";
import { Card, CardTitle } from "@/components/Card";
import { OpportunityHeader } from "@/components/OpportunityHeader";
import { ExpandableSkillTags } from "@/components/ExpandableSkillTags";
import { AdminObjectControls } from "@/components/AdminObjectControls";
import { BidOnContractForm } from "@/components/BidOnContractForm";
import { computeRateBounds } from "@/lib/rate-bounds";
import { formatBudget } from "@/lib/budget";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { projectApplications } from "@/db/schema";
import { safely } from "@/lib/readers/factory";
import { socialImage } from "@/lib/social-image";

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ??
  process.env.AUTH_URL ??
  "https://build.afuturemodern.com";

interface Params {
  id: string;
}

export async function generateMetadata({ params }: { params: Promise<Params> }) {
  const { id } = await params;
  const p = await getProjectById(id);
  if (!p || p.kind !== "contract") {
    return { title: "Contract not found — Future Modern" };
  }
  const title = `${p.title} — Contract at Future Modern`;
  const description = briefPlainText(p.description).slice(0, 155);
  const image = socialImage(p.featuredImageUrl);
  return {
    title,
    description,
    alternates: { canonical: `${SITE_URL}/contracts/${p.id}` },
    openGraph: { title, description, url: `${SITE_URL}/contracts/${p.id}`, images: [image] },
    twitter: { card: "summary_large_image" as const, title, description, images: [image] },
  };
}

export const dynamic = "force-dynamic";

export default async function ContractDetailPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { id } = await params;
  const project = await getProjectById(id);
  if (!project || project.kind !== "contract") notFound();

  const currentUser = await getCurrentUser();
  const isSignedIn = !!currentUser;

  // Everyone the split pays is on the engagement: contributors and the
  // admins who ran it. The same definition submitPeerReview and the
  // review section use, so the three agree about who was on a deal.
  const onEngagement = currentUser
    ? [
        ...(project.assignedMemberIds ?? []),
        ...(project.adminUserIds ?? []),
      ].includes(currentUser.id)
    : false;
  const entitled = onEngagement || currentUser?.isAdmin === true;

  // ── Two audiences, one URL (2026-12-21) ─────────────────────
  //
  // This page refused anything that was not an open, approved, listable
  // RFP, because that is all it ever was: the indexable recruitment
  // detail off the public board. That gate is still right for a
  // stranger, and it still runs for one.
  //
  // It is wrong for the people on the engagement. Contracts moved here
  // from /projects/[id], so a Builder opening their own placed work was
  // sent to a page that answered 404, which is what happened to
  // "AWS-Sales Collateral Redesign" the moment the rename shipped.
  //
  // Being on it, or being an admin, is what gets you past. Everything
  // the stranger could not see is still gated below on the same
  // conditions it always was: the brief, the budget, the bid form.
  if (!entitled) {
    if (
      !project.isRfp ||
      project.status !== "open" ||
      !project.rfpApprovedAt ||
      // A listing can come off the board and still be reachable by its
      // URL, which is the half of stealth that matters: the link is
      // already in somebody's history and in the index. drizzle/0069.
      !publiclyListable(project)
    ) {
      notFound();
    }
  }

  // The bid rail belongs to an open RFP. A placed contract shows the
  // engagement below instead, and nobody is invited to bid on work
  // that is already somebody's.
  const biddable =
    project.isRfp === true &&
    project.status === "open" &&
    !!project.rfpApprovedAt;

  // This viewer's current proposal, so the form opens as an editor
  // rather than pretending they have not bid. Without it a second
  // submission hit the duplicate check and failed illegibly.
  const existingProposal = currentUser
    ? ((
        await safely(
          () =>
            db
              .select({
                proposedRole: projectApplications.proposedRole,
                pitch: projectApplications.pitch,
                hoursPerWeek: projectApplications.hoursPerWeek,
                hoursPerWeekMax: projectApplications.hoursPerWeekMax,
                hourlyRate: projectApplications.hourlyRate,
                hourlyRateMax: projectApplications.hourlyRateMax,
                priceMode: projectApplications.priceMode,
                fixedPriceMin: projectApplications.fixedPriceMin,
                fixedPriceMax: projectApplications.fixedPriceMax,
                portfolioLink: projectApplications.portfolioLink,
                status: projectApplications.status,
                clientPresentedAt: projectApplications.clientPresentedAt,
                createdAt: projectApplications.createdAt,
              })
              .from(projectApplications)
              .where(
                and(
                  eq(projectApplications.projectId, id),
                  eq(projectApplications.userId, currentUser.id),
                  sql`${projectApplications.status} IN ('pending', 'approved')`,
                ),
              )
              .limit(1),
          [],
        )
      )[0] ?? null)
    : null;

  // Bid range for the signed-in bidder (task #48). Flat platform
  // range for everyone — talent sets their own rates; admin handles
  // outliers during triage. Null for signed-out viewers so they see
  // the sign-in card instead of the bid form.
  const rateBounds = currentUser
    ? computeRateBounds(currentUser)
    : null;

  // Budgets are private negotiation data: only the contract's submitting
  // client and administrators may see them.
  const canSeeBudget =
    currentUser?.isAdmin === true || currentUser?.id === project.clientId;
  // Bids still waiting on an answer. The takedown control says how
  // many people hear about it, because that is the cost of pulling a
  // listing and an admin should see it before pressing the button.
  const pendingBidCount = currentUser?.isAdmin
    ? (
        await safely(
          () =>
            db
              .select({ id: projectApplications.id })
              .from(projectApplications)
              .where(
                and(
                  eq(projectApplications.projectId, project.id),
                  eq(projectApplications.status, "pending"),
                ),
              ),
          [] as { id: string }[],
        )
      ).length
    : 0;

  const hasDisclosedBudget = Number(project.budget) > 0;
  const compText = formatBudget(project.budget);

  return (
    <>
      {/* A JobPosting is a thing somebody can apply to. Placed work is
          not, so it does not claim to be one in the index. */}
      {biddable && project.rfpApprovedAt && (
      <JobPostingJsonLd
        title={project.title}
        description={briefPlainText(project.description)}
        datePosted={project.rfpApprovedAt}
        hiringOrganizationName="Future Modern"
        hiringOrganizationUrl={SITE_URL}
        locationText="Remote"
        isRemote={true}
        compensationText={canSeeBudget && hasDisclosedBudget ? compText : undefined}
        employmentType="CONTRACTOR"
        url={`${SITE_URL}/contracts/${project.id}`}
      />
      )}

      <div className="mx-auto max-w-app px-6 py-12">
        <OpportunityHeader
          backHref="/contracts"
          backLabel="All open contracts"
          imageUrl={project.featuredImageUrl}
          kind="Contract"
          industry={INDUSTRY_LABELS[project.industry]}
          title={project.title}
          postedAt={project.rfpApprovedAt}
        />
        <div className="mt-8 grid min-w-0 gap-6 lg:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)_20rem]">
          <BriefTableOfContents
            targetId="contract-brief"
            headings={briefHeadings(project.description)}
          />
          <div className="min-w-0">
            <section id="contract-brief" className="min-w-0">
              {/* Editorial reading surface, deliberately quieter than the action cards in the right rail. */}
              <Card className="min-w-0 p-5 sm:p-8">
                <Brief text={project.description} title={project.title} />
                <AdminObjectControls
                  editHref={`/admin/projects/${project.id}/edit`}
                  label="contract"
                />
              </Card>
            </section>

          </div>
          {/* Desktop rail: opportunity details stay visible while a long RFP is read. */}
          <aside className="h-fit min-w-0 space-y-4 lg:sticky lg:top-24 lg:self-start">
            <Card className="flex min-h-56 flex-col">
              <CardTitle>
                <span className="flex items-center gap-2">
                  <Send aria-hidden="true" size={18} strokeWidth={1.75} />
                  Open for bids
                </span>
              </CardTitle>
              <p className="mt-3 text-sm leading-relaxed text-ink-muted">
                Submit a proposal for this contract. The cooperative reviews
                each response before sharing selected candidates with the client.
              </p>
              {isSignedIn ? (
                <a href="#your-proposal" className="fm-btn-primary mt-auto rounded-full px-4 py-2 text-center text-sm">
                  Bid on this contract
                </a>
              ) : (
                <Link
                  href={`/signin?next=/contracts/${project.id}`}
                  className="fm-btn-primary mt-auto rounded-full px-4 py-2 text-center text-sm"
                >
                  Sign in to bid
                </Link>
              )}
            </Card>

            <Card>
              <CardTitle>
                <span className="flex items-center gap-2">
                  <FileText aria-hidden="true" size={18} strokeWidth={1.75} />
                  Contract details
                </span>
              </CardTitle>
              <div className="mt-4 space-y-4">
                {canSeeBudget && <Field label="Budget" value={compText} />}
                {project.rfpApprovedAt && (
                  <Field
                    label="Posted"
                    value={new Date(project.rfpApprovedAt).toLocaleDateString(
                      undefined,
                      { year: "numeric", month: "short", day: "numeric" },
                    )}
                  />
                )}
              </div>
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
          </aside>
        </div>

        <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)_20rem]">
          <div className="hidden lg:block" aria-hidden="true" />
          {biddable && (
          <section id="your-proposal" className="min-w-0 scroll-mt-24">
            {existingProposal?.clientPresentedAt ? (
              <Card>
                <p className="text-lg font-medium">Proposal sent to client</p>
                <p className="mt-2 text-sm text-ink-muted">
                  This proposal is now read-only so it remains the same version
                  the client received. Contact admin if a change is needed.
                </p>
              </Card>
            ) : isSignedIn && rateBounds ? (
              <BidOnContractForm
                contractId={project.id}
                contractTitle={project.title}
                rateBounds={rateBounds}
                existing={existingProposal}
              />
            ) : (
              <Card>
                <p className="text-lg font-medium">
                  Sign in to see the full brief and bid.
                </p>
                <p className="mt-2 text-sm text-ink-muted">
                  Deliverables spec, timeline, and bid form live behind the
                  member surface. If you&apos;re not a member yet, request
                  an invite.
                </p>
                <div className="mt-4 flex gap-3">
                  <Link
                    href={`/signin?next=/contracts/${project.id}`}
                    className="fm-btn-primary rounded-full px-5 py-2 text-sm"
                  >
                    Sign in
                  </Link>
                  <Link
                    href="/signup/join"
                    className="rounded-full border border-[var(--surface-border)] px-5 py-2 text-sm text-ink hover:border-brand-magenta"
                  >
                    Request invite
                  </Link>
                </div>
              </Card>
            )}
          </section>
          )}
          <div className="hidden lg:block" aria-hidden="true" />
        </div>

        {/* ── For the people on this engagement (2026-12-21) ──────
            This page used to be the public skeleton and nothing more.
            Everything a Builder or an admin needed sat at
            /projects/[id], which named a contract a project and put
            its terms under /review and its ratings under /reviews, one
            letter apart.

            Contracts are contracts. One URL, and what you see on it
            depends on who you are, not on which door you came through.
            Signed out, the skeleton above is still all there is. */}
        {/*
          The takedown sits outside the on-the-engagement block on
          purpose. A listing that never went anywhere has nobody on
          it, so gating the control on membership would hide it in
          exactly the case it exists for.
        */}
        {currentUser?.isAdmin === true && (
          <div className="mt-10">
            <ListingTakedown
              project={project}
              user={currentUser}
              pendingBids={pendingBidCount}
            />
          </div>
        )}

        {onEngagement && currentUser && (
          <div className="mt-10 space-y-8">
            {project.engagementState && (
              <EngagementTermsPanel
                project={project}
                clientDisplayName={project.clientId}
                view={engagementPanelView({
                  userId: currentUser.id,
                  isAdmin: currentUser.isAdmin === true,
                  assignedMemberIds: project.assignedMemberIds,
                  terms: await safely(
                    () => getLatestTermsAddressee(project.id),
                    null,
                  ),
                  amendmentPending: await safely(
                    () => hasPendingAmendment(project.id),
                    false,
                  ),
                })}
              />
            )}

            {!(
              project.assignedMemberIds.includes(currentUser.id) &&
              project.engagementBasis === "hourly"
            ) && (
              <PaperworkNotice
                state={await safely(() => paperworkFor(project.id), null)}
                audience={currentUser.isAdmin === true ? "admin" : "builder"}
                contractHref={`/admin/contracts/${project.id}`}
              />
            )}

            <ProjectMilestonesSection
              project={project}
              user={currentUser}
              onTeam={project.assignedMemberIds.includes(currentUser.id)}
            />

            <ReviewsDoor project={project} user={currentUser} />
          </div>
        )}
      </div>
    </>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wider text-ink-muted">
        {label}
      </p>
      <p className="mt-1 font-medium">{value}</p>
    </div>
  );
}
