/**
 * /contracts — public contract opportunities board.
 *
 * SEO surface: every RFP-approved short-term contract available for
 * bid is indexable here. Google Jobs vertical picks up per-posting
 * JobPosting JSON-LD at /contracts/[id] with employmentType=CONTRACTOR.
 * AI answer engines quote listings when someone asks "who's hiring
 * for X contract work."
 *
 * All FM contracts are depersonalized — the hiring organization
 * always surfaces as "Future Modern" regardless of the underlying
 * portfolio client. Removes client-poaching risk that would normally
 * block public contract listings.
 *
 * Public visibility: skeleton (title, industry, skill tags, kind) renders
 * for everyone. Full brief + bid form live
 * at /contracts/[id] and require sign-in.
 */
import { engagementHref } from "@/lib/notification-href";
import { PostListingButton } from "@/components/PostListingButton";
import { getAllProjects } from "@/lib/readers/projects";
import { publiclyListable } from "@/lib/public-visibility";
import { milestoneCountsByProject, safely } from "@/lib/readers";
import { MilestoneProgress } from "@/components/MilestoneProgress";
import { INDUSTRY_LABELS } from "@/lib/types";
import { briefSummary } from "@/components/Brief";
import { CardEyebrow, CardTitle } from "@/components/Card";
import { ListingCard, ListingTags } from "@/components/ListingCard";
import { BoardBackdrop } from "@/components/BoardBackdrop";

export const metadata = {
  title: "Open contracts — Future Modern",
  description:
    "Short-term contract opportunities open to Future Modern members and vetted talent. All engagements route through Future Modern until delivery — one team, one point of contact.",
};

/**
 * A newly approved RFP has to appear here immediately — this is the
 * board talent refreshes. Static rendering would freeze the list at
 * build time and make every new contract invisible until the next
 * deploy.
 */
export const dynamic = "force-dynamic";

export default async function ContractsPage() {
  // Public listing: only admin-vetted, currently-open RFPs. Contracts
  // that are already in progress or completed aren't discoverable here
  // (they'll surface as past-project case studies at #32 instead).
  //
  // Reader swap 2026-08-28: was MOCK_PROJECTS, so real contracts
  // created through /contracts/new never showed up on the board.
  const { projects } = await getAllProjects();
  const open = projects
    .filter(
      (p) =>
        p.kind === "contract" &&
        p.isRfp &&
        p.status === "open" &&
        p.rfpApprovedAt !== null &&
        // drizzle/0069. This page is indexed and feeds Google Jobs, so
        // it is the surface stealth exists for.
        publiclyListable(p),
    )
    .sort((a, b) =>
      (b.rfpApprovedAt ?? "").localeCompare(a.rfpApprovedAt ?? ""),
    );

  // ── Work already placed ──────────────────────────────────────
  //
  // Engagements sold directly to a returning client. Not biddable and
  // never were: the client asked for a named person, which is the
  // motion working, not a gap.
  //
  // They are listed anyway because Jamar: "for all members, people tend
  // to start paying attention when they see money is being made even if
  // they're not", and "the point is also to create visibility on deal
  // flow without giving away customer data."
  //
  // So the row carries the pillar, the title and that it is placed. No
  // client name, no rate, no Builder. Those sit behind the project page
  // and its own gates. A member seeing that the cooperative is closing
  // work is the whole point; a member seeing who it closed with is the
  // circumvention risk this cooperative exists to prevent.
  const placed = projects
    .filter(
      (p) =>
        p.kind === "contract" &&
        !p.isRfp &&
        p.engagementState !== null &&
        p.engagementState !== "declined",
    )
    .sort((a, b) =>
      (b.engagementSentAt ?? "").localeCompare(a.engagementSentAt ?? ""),
    )
    .slice(0, 6);

  // One aggregate query for every card on the page, after the slice so
  // it only covers what actually renders. Counts only: no titles, no
  // owners, no dates ever reach this surface.
  const milestoneCounts = await safely(
    () => milestoneCountsByProject(placed.map((p) => p.id)),
    new Map<string, { completed: number; total: number }>(),
  );

  return (
    <BoardBackdrop className="mx-auto max-w-app px-6 py-12">
      <div>
        <h1 className="font-display text-4xl font-semibold">
          Open contracts
        </h1>
        <p className="mt-2 max-w-2xl text-ink-muted">
          Short-term deliverables open for bidding. Every contract is
          depersonalized — you engage with Future Modern until the work
          ships, then we attribute the client publicly if they consent.
          Sign in to see full briefs and bid.
        </p>
        <PostListingButton
          href="/admin/contracts/new"
          label="Post a contract"
        />
      </div>

      {open.length === 0 ? (
        <div className="mt-10 rounded-2xl border border-dashed border-[var(--surface-border)] p-8 text-center text-sm text-ink-muted">
          No open contracts right now. New RFPs clear the intake queue
          regularly.
          <PostListingButton
            href="/admin/contracts/new"
            label="Post a contract"
            hint="Goes live immediately — admins skip the vetting queue."
            standalone
          />
        </div>
      ) : (
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {open.map((p) => (
            <ListingCard
              key={p.id}
              href={`/contracts/${p.id}`}
              imageUrl={p.featuredImageUrl}
              fallbackLabel={INDUSTRY_LABELS[p.industry]}
            >
              <div className="flex items-center justify-between">
                <CardEyebrow>{INDUSTRY_LABELS[p.industry]}</CardEyebrow>
                <span
                  className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                  style={{
                    backgroundColor: "rgba(80,112,240,0.15)",
                    color: "var(--fm-blue-text)",
                  }}
                >
                  Contract
                </span>
              </div>
              <CardTitle className="mt-2 line-clamp-2">{p.title}</CardTitle>
              <p className="mt-3 line-clamp-3 text-sm text-ink-muted">
                {briefSummary(p.description, { skipTitle: p.title })}
              </p>
              <ListingTags tags={p.skillsRequired} />
            </ListingCard>
          ))}
        </div>
      )}

      {placed.length > 0 && (
        <section className="mt-14">
          <h2 className="font-display text-2xl font-semibold">
            Recently placed
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-muted">
            Work the cooperative has already placed with a named member.
            Not open for bidding. Here because deal flow is worth seeing
            whether or not you are on it.
          </p>
          <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {placed.map((p) => (
              <ListingCard
                key={p.id}
                href={engagementHref(p)}
                imageUrl={p.featuredImageUrl}
                fallbackLabel={INDUSTRY_LABELS[p.industry]}
              >
                <div className="flex items-center justify-between">
                  <CardEyebrow>{INDUSTRY_LABELS[p.industry]}</CardEyebrow>
                  <span
                    className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                    style={{
                      backgroundColor: "rgba(0,112,72,0.15)",
                      color: "#13A06A",
                    }}
                  >
                    Placed
                  </span>
                </div>
                <CardTitle className="mt-2 line-clamp-2">{p.title}</CardTitle>
                <p className="mt-3 text-sm text-ink-muted">
                  {p.engagementState === "awaiting_talent"
                    ? "Assigned, pending the member's confirmation."
                    : p.status === "awarded"
                      ? "Placed, starting once the paperwork is signed."
                      : "In progress."}
                </p>
                {/* The bar, and only the bar.
                    Jamar: "specifics should be hidden." MilestoneProgress
                    takes a ratio and nothing else, so this card cannot
                    leak a title, an owner or a date by accident. A
                    project with no milestones renders nothing rather
                    than an empty bar, because an empty bar on a public
                    card reads as stalled work rather than unplanned
                    work. */}
                {(() => {
                  const c = milestoneCounts.get(p.id);
                  return c ? (
                    <MilestoneProgress
                      className="mt-4"
                      completed={c.completed}
                      total={c.total}
                      label="Delivery"
                      compact
                    />
                  ) : null;
                })()}
              </ListingCard>
            ))}
          </div>
        </section>
      )}
    </BoardBackdrop>
  );
}
