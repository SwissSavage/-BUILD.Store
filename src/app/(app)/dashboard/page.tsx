/**
 * Member dashboard. The first thing a signed-in user sees.
 *
 * Shows:
 *   - greeting + tier
 *   - $BUILD balance snapshot (wallet stub)
 *   - open RFPs matching the member's industry
 *   - recent activity
 */
import { engagementHref } from "@/lib/notification-href";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth-stub";
import { getCompletedStepIds } from "@/lib/readers/walkthrough";
import { getBalance, getTransactions } from "@/lib/wallet-stub";
import { getAllProjects } from "@/lib/readers/projects";
import { getTermsWaitingOn } from "@/lib/readers/engagement-terms";
import { paperworkForProjects, workAllowed, type PaperworkState } from "@/lib/sow-gate";
import { orderReader, safely } from "@/lib/readers";
import { getApplicationsForUser } from "@/lib/readers/project-applications";
import { isApprovedSeller as checkApprovedSeller } from "@/lib/readers";
import {
  notificationsForUser,
  unreadNotificationCount,
} from "@/lib/readers/notifications";
import {
  INDUSTRY_LABELS,
  NOTIFICATION_KIND_LABELS,
  PROJECT_APPLICATION_STATUS_LABELS,
  userHasPillar,
  userPillars,
} from "@/lib/types";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { briefSummary } from "@/components/Brief";
import { ButtonLink } from "@/components/Button";
import { TierBadge } from "@/components/TierBadge";
import { Avatar } from "@/components/Avatar";
import {
  CARD_TIER_LABEL,
  TradingCard,
  deriveTradingCardTier,
} from "@/components/TradingCard";
import { championsCourtMembers } from "@/lib/mvp-score";
import { mvpScoreReader } from "@/lib/readers";
import { getAllUsers } from "@/lib/readers/users";
import { HubspotStageBadge } from "@/components/HubspotStageBadge";
import { FeedbackPrompt } from "@/components/FeedbackPrompt";
import { formatBudget } from "@/lib/budget";
import { formatProposalHours } from "@/lib/proposal-terms";
import {
  stepsForUser,
} from "@/lib/mock-data/walkthroughs";

// Reads the database. These pages already render dynamically because
// getCurrentUser/requireAdmin read cookies, but the rule in CLAUDE.md
// is that a database read declares it rather than relying on a side
// effect of the auth call staying where it is.
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/signin");

  // ─────────────────────────────────────────────────────────────
  // WHY THESE ARE WRAPPED (2026-09-01)
  //
  // /dashboard is where sign-in lands. Every unguarded read here is a
  // single point of failure for logging in at all: one throw and the
  // route boundary replaces the whole page with "The route hit an
  // error", which is what a new member saw on their first login.
  //
  // A wallet widget that cannot load its balance should render empty
  // and log. It should not cost someone their session's landing page.
  // safely() logs every failure, so a real outage is still visible in
  // the container log rather than swallowed.
  // ─────────────────────────────────────────────────────────────
  const [balance, allTx] = await Promise.all([
    safely(() => getBalance(user.id), "0"),
    safely(() => getTransactions(user.id), []),
  ]);
  const recentTx = allTx.slice(0, 3);

  // Standing, for the member's own card.
  const [mvpSnapshot, allScores, { users: allUsers }] = await Promise.all([
    safely(() => mvpScoreReader.byId(user.id), null),
    safely(() => mvpScoreReader.all(), []),
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
  ]);
  const cardTier = deriveTradingCardTier({
    ovr: mvpSnapshot ? mvpSnapshot.ovr : null,
    isProvisional: mvpSnapshot?.isProvisional ?? false,
    isInChampionsCourt: new Set(
      championsCourtMembers(allScores, allUsers),
    ).has(user.id),
    membershipTier: user.membershipTier,
  });
  const pillars = userPillars(user);

  // Walkthrough resume state — only render if the user has tier-relevant
  // steps and hasn't finished them all. Viewers don't get a walkthrough.
  const walkthroughSteps =
    user.membershipTier === "viewer"
      ? []
      : stepsForUser(user.membershipTier, pillars);
  const walkthroughDone = await safely(
    () => getCompletedStepIds(user.id),
    new Set<string>(),
  );
  const walkthroughTotal = walkthroughSteps.length;
  const walkthroughDoneCount = walkthroughSteps.filter((s) =>
    walkthroughDone.has(s.id),
  ).length;
  const showWalkthroughCallout =
    walkthroughTotal > 0 && walkthroughDoneCount < walkthroughTotal;
  // Reader swap 2026-08-29: was MOCK_PROJECTS/MOCK_ORDERS, so the
  // dashboard showed seed work regardless of what the member actually
  // had going on.
  const { projects: allProjects } = await safely(() => getAllProjects(), {
    projects: [],
    source: "postgres" as const,
  });

  const openMatching = allProjects.filter(
    (p) =>
      p.kind === "contract" &&
      p.isRfp &&
      p.status === "open" &&
      p.rfpApprovedAt &&
      userHasPillar(user, p.industry),
  );
  // Contracts the member is actually on — surfaces the HubSpot funnel stage
  // so they know where the client is without needing to ping admin.
  const myContracts = allProjects.filter(
    (p) =>
      p.kind === "contract" &&
      p.assignedMemberIds.includes(user.id) &&
      p.status !== "completed",
  );
  // Project applications the member has submitted — gives them a single
  // place to track pending pitches without needing to remember which
  // project they applied to.
  // Reader swap 2026-09-03. Was applicationsByUser() off a fixture
  // array, so the dashboard showed seed proposals while /profile read
  // the real project_applications table. Same member, two numbers.
  const myApplications = await safely(
    () => getApplicationsForUser(user.id),
    [],
  );
  const activeApplications = myApplications.filter(
    (a) => a.status === "pending" || a.status === "approved",
  );
  // Inbox preview — top 3 unread surfaces inline so the dashboard
  // doubles as the daily check-in instead of routing through Nav.
  const inboxUnreadCount = await safely(
    () => unreadNotificationCount(user.id),
    0,
  );
  const inboxPreview = (
    await safely(() => notificationsForUser(user.id), [])
  )
    .filter((n) => n.readAt === null)
    .slice(0, 3);

  // Seller fulfillment alert — only renders for approved sellers with
  // orders waiting on them. Prominent because miss-shipping a placed
  // order is the highest-cost failure mode for a marketplace member.
  const isApprovedSeller = await safely(
    () => checkApprovedSeller(user.id),
    false,
  );
  const sellerOrders = isApprovedSeller
    ? (await safely(() => orderReader.all(), [])).filter(
        (o) => o.sellerId === user.id,
      )
    : [];
  // Engagements waiting on this member to accept or decline terms.
  //
  // A notification in the strip was not enough. Jamar: "It should be
  // obvious she got a contract." Work has been sold with this person's
  // name on it and their rate in it, and until they answer, nothing
  // moves and FM is exposed on terms nobody confirmed. That earns the
  // top of the page, above everything else here.
  //
  // Read from the terms rather than the roster: they are addressed to
  // one Builder, and somebody else on the same engagement must not be
  // told it is waiting on them (drizzle/0068).
  const termsWaiting = await safely(
    () => getTermsWaitingOn(user.id),
    [] as { projectId: string; amendment: boolean }[],
  );
  const offerIds = new Set(termsWaiting.filter((t) => !t.amendment).map((t) => t.projectId));
  const awaitingMyTerms = allProjects.filter(
    (p) => p.engagementState === "awaiting_talent" && offerIds.has(p.id),
  );

  // Amended terms on an engagement they already accepted. The work
  // carries on under the agreed terms, so this asks rather than alarms.
  const amendmentIds = new Set(termsWaiting.filter((t) => t.amendment).map((t) => t.projectId));
  const amendmentsForMe = allProjects.filter((p) => amendmentIds.has(p.id));

  // Awarded and waiting on the client's paperwork (contract flow PR 5).
  // The Builder is told work has not started, so nobody logs hours the
  // gate will refuse; an admin is told how many are stuck there. One
  // batched read, and a failed one shows nothing rather than breaking
  // the sign-in landing page.
  const awarded = allProjects.filter((p) => p.kind === "contract" && p.status === "awarded");
  const awardedPaperwork = await safely(
    () => paperworkForProjects(awarded.map((p) => p.id)),
    new Map<string, PaperworkState>(),
  );
  const waitingOnSow = awarded.filter((p) => {
    const state = awardedPaperwork.get(p.id);
    return Boolean(state) && !workAllowed(state!);
  });
  const myContractsWaitingOnSow = waitingOnSow.filter((p) =>
    (p.assignedMemberIds ?? []).includes(user.id),
  );

  const actionableSellerOrders = sellerOrders.filter(
    (o) =>
      o.status === "placed" || o.status === "paid" || o.status === "fulfilling",
  );

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="flex items-start gap-5">
          {/* Your own card. The dashboard showed a plain avatar while
              the public profile showed a trading card — so a member
              saw everyone's standing except their own, on the page
              they land on most. */}
          <TradingCard
            user={user}
            tier={cardTier}
            href={`/u/${user.handle}`}
            className="hidden w-[150px] shrink-0 sm:block"
            aspectRatio="3/4"
          >
            <div className="flex h-full flex-col justify-between">
              <div className="flex items-start justify-end">
                {mvpSnapshot && !mvpSnapshot.isProvisional && (
                  <span className="rounded-full bg-black/40 px-2 py-0.5 font-mono text-[9px] text-white">
                    OVR {mvpSnapshot.ovr}
                  </span>
                )}
              </div>
              <p className="text-[9px] uppercase tracking-wider text-white/70">
                {CARD_TIER_LABEL[cardTier]}
              </p>
            </div>
          </TradingCard>
          <Avatar user={user} size="xl" className="sm:hidden" />
          <div>
            <p className="text-sm text-ink-muted">Welcome back,</p>
            <h1 className="font-display text-4xl font-semibold md:text-5xl">
              {user.firstName}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <TierBadge tier={user.membershipTier} />
              {pillars.map((p, idx) => (
                <span
                  key={p}
                  className={`rounded-full px-2.5 py-0.5 text-xs ${
                    idx === 0
                      ? "bg-[var(--surface-inset)] text-ink"
                      : "border border-[var(--surface-border)] text-ink-muted"
                  }`}
                  title={idx === 0 ? "Primary pillar" : "Secondary pillar"}
                >
                  {INDUSTRY_LABELS[p]}
                  {idx === 0 && pillars.length > 1 ? " (primary)" : ""}
                </span>
              ))}
            </div>
          </div>
        </div>
        <ButtonLink
          href="/contracts/new"
          variant="primary"
          size="large"
          className="self-start"
        >
          Submit an RFP
        </ButtonLink>
      </div>

      {showWalkthroughCallout && (
        <div
          className="mt-8 flex flex-col gap-3 rounded-2xl border p-5 text-sm md:flex-row md:items-center md:justify-between"
          style={{
            borderColor: "rgba(216, 40, 160, 0.35)",
            backgroundColor: "rgba(216, 40, 160, 0.06)",
          }}
        >
          <div>
            <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
              Beta walkthrough
            </p>
            <p className="mt-1 font-medium">
              {walkthroughDoneCount === 0
                ? "Take the guided tour — we built it for you."
                : `Resume your tour — ${walkthroughDoneCount} of ${walkthroughTotal} steps done.`}
            </p>
          </div>
          <Link
            href="/walkthrough"
            className="fm-btn-primary self-start rounded-full px-4 py-2 text-xs font-medium md:self-auto"
          >
            {walkthroughDoneCount === 0 ? "Start the tour" : "Resume the tour"}
          </Link>
        </div>
      )}

      {awaitingMyTerms.length > 0 && (
        <section className="mt-8">
          {awaitingMyTerms.map((p) => (
            <div
              key={p.id}
              className="mb-3 flex flex-col gap-3 rounded-2xl border p-5 md:flex-row md:items-center md:justify-between"
              style={{
                borderColor: "rgba(216, 40, 160, 0.75)",
                background:
                  "linear-gradient(135deg, rgba(216,40,160,0.16), rgba(80,112,240,0.08))",
              }}
            >
              <div>
                <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
                  Contract waiting on you
                </p>
                <p className="mt-1 font-display text-xl font-semibold">
                  {p.title}
                </p>
                <p className="mt-1 text-sm text-ink-muted">
                  {/*
                    Two numbers, not one. This said "$X/hr to you" off
                    talentBaseAmount while composition was writing the
                    entire payout into that column — so it promised the
                    whole negotiated rate as if it were already theirs.
                    Base is what they asked for and is guaranteed; the
                    lift above it is earned.
                  */}
                  {p.talentBaseAmount
                    ? Number(p.talentBonusAmount ?? 0) > 0
                      ? `$${p.talentBaseAmount}${p.engagementBasis === "hourly" ? "/hr" : ""} guaranteed, up to $${Number(p.talentBaseAmount) + Number(p.talentBonusAmount)}${p.engagementBasis === "hourly" ? "/hr" : ""} earned`
                      : `$${p.talentBaseAmount}${p.engagementBasis === "hourly" ? "/hr" : ""} to you`
                    : "Terms inside"}
                  {p.engagementCeilingHours
                    ? `, not to exceed ${p.engagementCeilingHours} hours`
                    : ""}
                  . Nothing starts until you accept.
                </p>
              </div>
              <Link
                href={`/contracts/${p.id}/terms`}
                className="fm-btn-primary self-start rounded-full px-5 py-2.5 text-sm font-medium md:self-auto"
              >
                Review the terms →
              </Link>
            </div>
          ))}
        </section>
      )}

      {amendmentsForMe.length > 0 && (
        <section className="mt-8">
          {amendmentsForMe.map((p) => (
            <div
              key={p.id}
              className="mb-3 flex flex-col gap-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-5 md:flex-row md:items-center md:justify-between"
            >
              <div>
                <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
                  Amended terms waiting on you
                </p>
                <p className="mt-1 font-display text-xl font-semibold">{p.title}</p>
                <p className="mt-1 text-sm text-ink-muted">
                  A change to terms you already accepted. You keep working on
                  those until you accept the new ones.
                </p>
              </div>
              <Link
                href={`/contracts/${p.id}/terms`}
                className="self-start rounded-full border border-[var(--surface-border)] px-5 py-2.5 text-sm hover:border-brand-magenta md:self-auto"
              >
                Review the change →
              </Link>
            </div>
          ))}
        </section>
      )}

      {myContractsWaitingOnSow.length > 0 && (
        <section className="mt-8">
          {myContractsWaitingOnSow.map((p) => (
            <div
              key={p.id}
              className="mb-3 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-5"
            >
              <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
                Waiting on the client&apos;s paperwork
              </p>
              <p className="mt-1 font-display text-xl font-semibold">{p.title}</p>
              <p className="mt-1 text-sm text-ink-muted">
                You are on this contract. Work starts once the statement of
                work is signed by the client and countersigned by Future
                Modern, so there is nothing to log or deliver
                yet, and nothing done now can be billed.
              </p>
            </div>
          ))}
        </section>
      )}

      {user.isAdmin && waitingOnSow.length > 0 && (
        <section className="mt-8">
          <Link
            href="/admin/contracts"
            className="block rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-5 hover:border-brand-magenta"
          >
            <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
              Contracts waiting on their SOW
            </p>
            <p className="mt-1 text-sm text-ink">
              {waitingOnSow.length === 1
                ? `${waitingOnSow[0].title} is awarded and cannot start until its statement of work is executed.`
                : `${waitingOnSow.length} contracts are awarded and cannot start until their statements of work are executed.`}{" "}
              <span className="text-brand-magentaText">Open contract operations →</span>
            </p>
          </Link>
        </section>
      )}

      {actionableSellerOrders.length > 0 && (
        <section className="mt-8">
          <div
            className="flex flex-col gap-3 rounded-2xl border p-5 md:flex-row md:items-center md:justify-between"
            style={{
              borderColor: "rgba(216, 40, 160, 0.45)",
              background:
                "linear-gradient(135deg, rgba(216,40,160,0.10), rgba(80,112,240,0.06))",
            }}
          >
            <div>
              <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
                Marketplace fulfillment
              </p>
              <p className="mt-1 font-display text-xl font-semibold">
                {actionableSellerOrders.length}{" "}
                {actionableSellerOrders.length === 1 ? "order" : "orders"} need
                you
              </p>
              <p className="mt-1 text-sm text-ink-muted">
                Placed, paid, or fulfilling — buyers are watching for status.
              </p>
            </div>
            <Link
              href="/profile/seller/orders"
              className="fm-btn-primary self-start rounded-full px-5 py-2.5 text-sm font-medium md:self-auto"
            >
              Open fulfillment dashboard →
            </Link>
            <Link
              href="/profile/seller/products"
              className="self-start rounded-full border border-[var(--surface-border)] px-5 py-2.5 text-sm hover:border-brand-magenta hover:text-brand-magentaText md:self-auto"
            >
              Your listings →
            </Link>
          </div>
        </section>
      )}

      {inboxUnreadCount > 0 && (
        <section className="mt-8">
          <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <CardEyebrow>Notifications</CardEyebrow>
                <p className="mt-1 font-display text-2xl font-semibold">
                  {inboxUnreadCount} unread{" "}
                  {inboxUnreadCount === 1 ? "item" : "items"}
                </p>
              </div>
              <Link
                href="/notifications"
                className="text-xs text-brand-magentaText hover:underline"
              >
                Open inbox →
              </Link>
            </div>
            <ul className="mt-4 space-y-2 text-sm">
              {inboxPreview.map((n) => (
                <li
                  key={n.id}
                  className="flex items-start justify-between gap-3 border-t border-[var(--surface-border)] pt-2 first:border-t-0 first:pt-0"
                >
                  <div className="min-w-0">
                    <span className="text-[10px] uppercase tracking-wider text-brand-magentaText mr-2">
                      {NOTIFICATION_KIND_LABELS[n.kind]}
                    </span>
                    <span className="text-ink">{n.title}</span>
                    <p className="text-xs text-ink-muted line-clamp-1">
                      {n.body}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <div className="mt-10 grid gap-6 lg:grid-cols-3">
        <Card>
          <CardEyebrow>$BUILD balance</CardEyebrow>
          <div className="mt-2 font-display text-4xl font-semibold">
            {Number(balance).toLocaleString(undefined, { maximumFractionDigits: 2 })}
          </div>
          <p className="mt-1 text-xs text-ink-faint">$BUILD tokens</p>
          <Link
            href="/wallet"
            className="mt-4 inline-block text-sm text-brand-magentaText hover:underline"
          >
            Open wallet →
          </Link>
        </Card>

        <Card>
          <CardEyebrow>Open RFPs for you</CardEyebrow>
          <CardTitle className="mt-2">
            {openMatching.length}{" "}
            {pillars.length === 0
              ? "in your pillar"
              : pillars.length === 1
                ? `in ${INDUSTRY_LABELS[pillars[0]]}`
                : `across ${pillars.length} pillars`}
          </CardTitle>
          <p className="mt-2 text-sm text-ink-muted">
            Skill-filtered RFPs matching{" "}
            {pillars.length > 1 ? "your pillars" : "your pillar"}.
          </p>
          <Link
            href="/contracts"
            className="mt-4 inline-block text-sm hover:underline"
            style={{ color: "var(--fm-magenta-text)" }}
          >
            Browse all contracts →
          </Link>
        </Card>

        <Card>
          <CardEyebrow>Membership</CardEyebrow>
          <CardTitle className="mt-2">Tier progression</CardTitle>
          <p className="mt-2 text-sm text-ink-muted">
            You&apos;re a {user.membershipTier}. See what&apos;s next.
          </p>
          <Link
            href="/membership"
            className="mt-4 inline-block text-sm text-brand-magentaText hover:underline"
          >
            View tiers →
          </Link>
        </Card>
      </div>

      {myContracts.length > 0 && (
        <section className="mt-14">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-2xl font-semibold">Your active contracts</h2>
            <span className="text-xs text-ink-faint">
              Stage chips mirror the live HubSpot deal — synced via webhook.
            </span>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {myContracts.map((p) => (
              <Card key={p.id}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <CardEyebrow>{INDUSTRY_LABELS[p.industry]}</CardEyebrow>
                    <CardTitle className="mt-1 truncate">{p.title}</CardTitle>
                    <p className="mt-2 text-sm text-ink-muted line-clamp-2">
                      {briefSummary(p.description, { skipTitle: p.title })}
                    </p>
                  </div>
                  <HubspotStageBadge stage={p.hubspotStage} />
                </div>
                <div className="mt-4 flex items-center justify-between text-xs text-ink-faint">
                  <span>Budget · {formatBudget(p.budget)}</span>
                  <Link
                    href="/contracts"
                    className="hover:underline"
                    style={{ color: "var(--fm-magenta-text)" }}
                  >
                    Open contract →
                  </Link>
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}

      {activeApplications.length > 0 && (
        <section className="mt-14">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-2xl font-semibold">
              Your project applications
            </h2>
            <Link
              href="/projects"
              className="text-xs text-brand-magentaText hover:underline"
            >
              Browse more →
            </Link>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {activeApplications.map((a) => {
              const project = allProjects.find((p) => p.id === a.projectId);
              if (!project) return null;
              const accent =
                a.status === "approved" ? "#007048" : "#5070F0";
              return (
                <Link
                  key={a.id}
                  href={engagementHref(project)}
                  className="block rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-5 py-4 transition-colors hover:border-brand-magenta/40"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{project.title}</span>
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
                    {a.proposedRole} · {formatProposalHours(a.hoursPerWeek, a.hoursPerWeekMax)}
                  </p>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section className="mt-14">
        <h2 className="font-display text-2xl font-semibold">Recent $BUILD activity</h2>
        <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--surface-border)]">
          {recentTx.length === 0 ? (
            <div className="p-6 text-sm text-ink-muted">
              No token activity yet. Complete a project to start earning.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-[var(--surface-inset)] text-xs uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="p-4 text-left">Date</th>
                  <th className="p-4 text-left">Type</th>
                  <th className="p-4 text-left">Description</th>
                  <th className="p-4 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {recentTx.map((tx) => (
                  <tr key={tx.id} className="border-t border-[var(--surface-border)]">
                    <td className="p-4 text-ink-muted">
                      {new Date(tx.createdAt).toLocaleDateString()}
                    </td>
                    <td className="p-4 capitalize">{tx.type.replace("_", " ")}</td>
                    <td className="p-4 text-ink-muted">{tx.description ?? "—"}</td>
                    <td className="p-4 text-right font-medium">
                      +{Number(tx.amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="mt-14">
        <h2 className="font-display text-2xl font-semibold">
          Drop a beta note
        </h2>
        <p className="mt-2 text-sm text-ink-muted">
          What&apos;s working, what&apos;s confusing, what&apos;s broken.
          Lands in admin triage.
        </p>
        <div className="mt-4">
          <FeedbackPrompt
            surface="/dashboard"
            surfaceLabel="Dashboard"
            prompt="How does your dashboard land for you right now?"
          />
        </div>
      </section>
    </div>
  );
}
