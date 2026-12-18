import { Button } from "@/components/Button";
/**
 * /admin/reserve — Contract Reserve Pool state + graduated bonus
 * release + rebate issuance across all contracts.
 *
 * Per-project card shows current balance, ledger history, and — if
 * bonus is pending — the graduated release composer where admin
 * captures per-contributor ratings (admin/peer/client). Rebate
 * issuance sits in a separate collapsed section per project.
 *
 * Gated to admin.
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth-stub";
import { eq } from "drizzle-orm";
import { customerFeedback } from "@/db/schema";
import { getAllProjects } from "@/lib/readers/projects";
import { getAllUsers } from "@/lib/readers/users";
import {
  customerFeedbackReader,
  getReviewsForProject,
  minutesReader,
  safely,
} from "@/lib/readers";
import {
  allReserveEntries,
  getCompositesForProject,
  reservePoolBalance,
  reservePoolLedgerForProject,
} from "@/lib/readers/reserve-pool";
import {
  executeGraduatedBonusRelease,
  issueClientRebate,
} from "@/lib/reserve-actions";
import { captureClientFeedbackDuringCall } from "@/lib/client-feedback-capture-actions";
import {
  remindClientForFeedback,
  remindPeersForRating,
  remindPmForRating,
} from "@/lib/chase-actions";
import {
  aggregatePeerCompositeForContributor,
  extractClientRatingForProject,
} from "@/lib/triangulation";
import {
  RESERVE_CREDIT_REASON_LABELS,
  RESERVE_DEBIT_REASON_LABELS,
  publicName,
  type Project,
} from "@/lib/types";
import type { MeetingMinute, User } from "@/lib/types";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { Avatar } from "@/components/Avatar";
import { StatusPill } from "@/components/StatusPill";
import { marginTotalsFor } from "@/lib/margin-totals";
import { toStars } from "@/lib/ratings";
import {
  RatingChip,
  SnapshotStars,
  snapshotOffScale,
} from "@/components/RatingOutOfFive";

export const dynamic = "force-dynamic";

const USD_FMT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

async function projectsWithActivity(): Promise<Project[]> {
  const [entries, { projects }] = await Promise.all([
    safely(() => allReserveEntries(), []),
    safely(() => getAllProjects(), {
      projects: [],
      source: "postgres" as const,
    }),
  ]);
  const projectIds = new Set(entries.map((e) => e.projectId));
  return projects.filter(
    (p) => projectIds.has(p.id) || p.talentBonusAmount !== null,
  );
}

export default async function AdminReservePage() {
  const viewer = await getCurrentUser();
  if (!viewer || !viewer.isAdmin) redirect("/signin?next=/admin/reserve");

  const [projects, { users: roster }, minutes] = await Promise.all([
    projectsWithActivity(),
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => minutesReader.all(), []),
  ]);

  return (
    <div className="mx-auto max-w-4xl px-6 py-12">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <CardEyebrow>Admin · Contract Reserve Pools</CardEyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold">
            Reserve ledger + graduated release
          </h1>
          <p className="mt-3 max-w-2xl text-sm text-ink-muted">
            Per-contract reserve pools hold the top − bottom bonus
            delta until the triangulated composite fires. Graduated
            release replaces the binary bonus_decision path — each
            contributor&apos;s payout is composite/5 × their share.
            Unreleased bonus routes to same-contract contributors at
            composite ≥ 4.5, then residual to the Engagement Recovery
            Pool.
          </p>
        </div>
        <Link
          href="/admin/audit-log?resource=reserve_pool"
          className="text-xs text-brand-magentaText hover:underline"
        >
          Reserve audit trail →
        </Link>
      </div>

      <section className="mt-10 space-y-6">
        {projects.length === 0 ? (
          <Card>
            <p className="text-sm text-ink-muted">
              No contracts with reserve activity yet.
            </p>
          </Card>
        ) : (
          projects.map((project) => (
            <ReserveCard
              key={project.id}
              project={project}
              roster={roster}
              minutes={minutes}
            />
          ))
        )}
      </section>
    </div>
  );
}

async function ReserveCard({
  project,
  roster,
  minutes,
}: {
  project: Project;
  roster: User[];
  minutes: MeetingMinute[];
}) {
  // Ledger, composites and the ratings behind the release decision,
  // all scoped to this project in SQL. The card renders per project,
  // so an unscoped read here would multiply by the project count.
  const [balance, ledger, composites, projectReviews, projectFeedback] =
    await Promise.all([
      safely(() => reservePoolBalance(project.id), 0),
      safely(() => reservePoolLedgerForProject(project.id), []),
      safely(() => getCompositesForProject(project.id), []),
      safely(
        () => getReviewsForProject(project.id),
        [],
      ),
      safely(
        () =>
          customerFeedbackReader.where(
            eq(customerFeedback.contextId, project.id),
          ),
        [],
      ),
    ]);

  const bonusPending =
    project.bonusDecision === null || project.bonusDecision === "pending";
  // The same totals executeGraduatedBonusRelease works from. When an
  // hourly contract's billed hours cannot be read, the release refuses,
  // so the card says why instead of offering a form that would throw.
  const margin =
    bonusPending && project.talentBonusAmount
      ? await safely(() => marginTotalsFor(project), null)
      : null;
  const contribs = project.assignedMemberIds
    .map((id) => roster.find((u) => u.id === id))
    .filter((u): u is NonNullable<typeof u> => !!u);

  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <CardTitle className="text-lg">{project.title}</CardTitle>
          <p className="mt-1 text-[11px] text-ink-faint">
            {project.id} · balance{" "}
            <strong className="text-ink">{USD_FMT.format(balance)}</strong>
            {project.talentBonusAmount && (
              <>
                {" · bonus pool "}
                {USD_FMT.format(Number(project.talentBonusAmount))}
                {/* Per hour on an hourly engagement; the release reads
                    the whole-contract total from margin-totals. */}
                {project.engagementBasis === "hourly" ? "/hr" : ""}
              </>
            )}
            {" · status "}
            <span className="uppercase tracking-wider">
              {project.bonusDecision ?? "pending"}
            </span>
          </p>
        </div>
      </div>

      {/* Ledger */}
      {ledger.length > 0 && (
        <details className="mt-4 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-2">
          <summary className="cursor-pointer text-xs uppercase tracking-wider text-ink-muted">
            Ledger ({ledger.length} {ledger.length === 1 ? "entry" : "entries"})
          </summary>
          <ul className="mt-2 divide-y divide-[var(--surface-border)]">
            {ledger.map((entry) => {
              const label =
                entry.direction === "credit"
                  ? entry.creditReason
                    ? RESERVE_CREDIT_REASON_LABELS[entry.creditReason]
                    : "Credit"
                  : entry.debitReason
                    ? RESERVE_DEBIT_REASON_LABELS[entry.debitReason]
                    : "Debit";
              return (
                <li key={entry.id} className="py-2 text-[11px]">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-ink-muted">{label}</span>
                    <span
                      className={
                        entry.direction === "credit"
                          ? "text-[#007048]"
                          : "text-brand-magentaText"
                      }
                    >
                      {USD_FMT.format(Number(entry.amount))}
                    </span>
                  </div>
                  {entry.rationale && (
                    <p className="mt-0.5 italic text-ink-faint">
                      {entry.rationale}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {/* Composites snapshotted */}
      {composites.length > 0 && (
        <details className="mt-3 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-2">
          <summary className="cursor-pointer text-xs uppercase tracking-wider text-ink-muted">
            Composites ({composites.length})
          </summary>
          <ul className="mt-2 divide-y divide-[var(--surface-border)]">
            {/*
              The snapshot's ratings are stars since #372 converted the
              release's inputs. Before it, the release saved half-steps
              here, so a 4-star PM rating was snapshotted as 8.00 and
              its composite as 8.000. Those rows are flagged, not
              printed as stars; the release they drove stands as
              recorded.
            */}
            {composites.map((c) => {
              const user = roster.find((u) => u.id === c.contributorUserId);
              return (
                <li key={c.id} className="py-2 text-[11px]">
                  <div className="flex items-baseline justify-between gap-3">
                    <span>
                      {user ? publicName(user) : c.contributorUserId}:
                      admin <SnapshotStars value={c.adminRating} /> · peer{" "}
                      <SnapshotStars value={c.peerRating} /> · client{" "}
                      <SnapshotStars value={c.clientRating} />
                    </span>
                    <span className="text-ink-faint">
                      composite <SnapshotStars value={c.weightedComposite} />{" "}
                      → release{" "}
                      {(c.bonusReleaseFraction * 100).toFixed(1)}%
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          {composites.some((c) =>
            snapshotOffScale([
              c.adminRating,
              c.peerRating,
              c.clientRating,
              c.weightedComposite,
            ]),
          ) && (
            <p className="mt-2 text-[11px] text-ink-muted">
              A value marked off scale is a half-step saved by an
              earlier version of this release, which did not convert
              ratings to stars. It is shown as stored. The release
              percentage beside it is what that release recorded.
            </p>
          )}
        </details>
      )}

      {/* Graduated bonus release — ratings from source tables, read-only */}
      {margin && !margin.ok && (
        <div className="mt-4 rounded-lg border border-[var(--surface-border)] p-4 text-sm">
          <StatusPill tone="bad">Hours not readable</StatusPill>
          <p className="mt-2 text-ink">{margin.reason}</p>
          <p className="mt-1 text-[11px] text-ink-muted">
            Graduated bonus release refuses until every paid client invoice
            line names its Builder and the hours it bills.
          </p>
        </div>
      )}

      {bonusPending && project.talentBonusAmount && contribs.length > 0 && margin?.ok !== false && (() => {
        // Half-steps on the row, stars on the chip, the same
        // conversion the release makes.
        const adminRating =
          project.pmEngagementRating == null
            ? null
            : toStars(project.pmEngagementRating);
        const clientRating = extractClientRatingForProject({
          feedback: projectFeedback,
          projectId: project.id,
        });
        type ChaseItem =
          | { kind: "pm"; label: string }
          | { kind: "client"; label: string }
          | { kind: "peer"; label: string; contributorId: string };
        const chaseItems: ChaseItem[] = [];
        if (adminRating === null) {
          chaseItems.push({
            kind: "pm",
            label: "PM engagement rating not captured yet.",
          });
        }
        if (clientRating === null) {
          chaseItems.push({
            kind: "client",
            label: "Client hasn't submitted feedback.",
          });
        }
        const perContribData = contribs.map((u) => {
          const peer = aggregatePeerCompositeForContributor({
            reviews: projectReviews,
            projectId: project.id,
            contributorUserId: u.id,
          });
          if (peer === null) {
            chaseItems.push({
              kind: "peer",
              label: `Peer reviews for ${publicName(u)} not on file.`,
              contributorId: u.id,
            });
          }
          return { user: u, peer };
        });

        return (
          <form
            action={executeGraduatedBonusRelease}
            className="mt-4 rounded-lg border border-[var(--surface-border)] p-4"
          >
            <input type="hidden" name="projectId" value={project.id} />
            <p className="text-xs uppercase tracking-wider text-ink-muted">
              Graduated bonus release
            </p>
            <p className="mt-1 text-[11px] text-ink-faint">
              Ratings pulled from source tables. Admin cannot override
              any rating — only the original rater can change their
              submission at the source. Missing ratings redistribute
              weights pro-rata (but chase the raters when you can).
            </p>

            {/* Who to chase — with one-click reminder actions */}
            {chaseItems.length > 0 && (
              <div className="mt-3 rounded-md border border-brand-magenta/30 bg-brand-magenta/5 p-3">
                <p className="text-[11px] uppercase tracking-wider text-brand-magentaText">
                  Chase list — missing ratings
                </p>
                <ul className="mt-2 space-y-2">
                  {chaseItems.map((item, i) => (
                    <li
                      key={i}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted"
                    >
                      <span>{item.label}</span>
                      {item.kind === "pm" && (
                        <form action={remindPmForRating}>
                          <input
                            type="hidden"
                            name="projectId"
                            value={project.id}
                          />
                          <Button
                            type="submit"
                            className="rounded-full border border-brand-magenta/40 px-3 py-1 text-[10px] font-medium text-brand-magentaText hover:bg-brand-magenta/10"
                          >
                            Nudge PM
                          </Button>
                        </form>
                      )}
                      {item.kind === "peer" && (
                        <form action={remindPeersForRating}>
                          <input
                            type="hidden"
                            name="projectId"
                            value={project.id}
                          />
                          <input
                            type="hidden"
                            name="contributorId"
                            value={item.contributorId}
                          />
                          <Button
                            type="submit"
                            className="rounded-full border border-brand-magenta/40 px-3 py-1 text-[10px] font-medium text-brand-magentaText hover:bg-brand-magenta/10"
                          >
                            Nudge peers
                          </Button>
                        </form>
                      )}
                      {item.kind === "client" && (
                        <form
                          action={remindClientForFeedback}
                          className="flex items-center gap-1"
                        >
                          <input
                            type="hidden"
                            name="projectId"
                            value={project.id}
                          />
                          <input
                            name="clientEmail"
                            type="email"
                            placeholder="client@..."
                            required
                            className="w-32 rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-[10px]"
                          />
                          <Button
                            type="submit"
                            className="rounded-full border border-brand-magenta/40 px-3 py-1 text-[10px] font-medium text-brand-magentaText hover:bg-brand-magenta/10"
                          >
                            Send link
                          </Button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Admin-capture flow for client rating — only if missing */}
            {clientRating === null && (
              <details className="mt-3 rounded-md border border-[var(--surface-border)] px-3 py-2">
                <summary className="cursor-pointer text-[11px] uppercase tracking-wider text-ink-muted">
                  Admin-capture client rating (during CX call)
                </summary>
                <p className="mt-2 text-[11px] text-ink-faint">
                  Preferred path is client self-submitting via the
                  magic-link. Use this only when they gave the rating
                  live on a call. Meeting-minute link required —
                  structural evidence gate. Confirmation magic-link
                  fires to the client after capture.
                </p>
                <form
                  action={captureClientFeedbackDuringCall}
                  className="mt-3 space-y-2"
                >
                  <input type="hidden" name="projectId" value={project.id} />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-[11px]">
                      Client name
                      <input
                        name="clientName"
                        type="text"
                        required
                        className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      />
                    </label>
                    <label className="text-[11px]">
                      Client email (confirmation link fires here)
                      <input
                        name="clientEmail"
                        type="email"
                        required
                        className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      />
                    </label>
                    <label className="text-[11px]">
                      Overall rating (1–5)
                      <input
                        name="overallStars"
                        type="number"
                        step="1"
                        min="1"
                        max="5"
                        required
                        className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      />
                    </label>
                    <label className="text-[11px]">
                      Would hire again?
                      <select
                        name="wouldHireAgain"
                        required
                        className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      >
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </select>
                    </label>
                  </div>
                  <label className="block text-[11px]">
                    Meeting-minute id (required — from /calendar)
                    <select
                      name="meetingMinuteId"
                      required
                      className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                    >
                      <option value="">Pick a meeting-minute row</option>
                      {minutes.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id} · {(m.body ?? "").slice(0, 60) || m.format}
                        </option>
                      ))}
                    </select>
                    <span className="mt-1 block text-[10px] text-ink-faint">
                      No minutes yet? Log the call on{" "}
                      <code className="rounded bg-[var(--surface-inset)] px-1 py-0.5">
                        /calendar
                      </code>{" "}
                      first.
                    </span>
                  </label>
                  <label className="block text-[11px]">
                    Capture context
                    <input
                      name="captureContext"
                      type="text"
                      required
                      placeholder="e.g. Q3 review call 2026-08-04"
                      className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                    />
                  </label>
                  <label className="block text-[11px]">
                    Rating summary / prose (optional)
                    <textarea
                      name="prose"
                      rows={2}
                      placeholder="What the client said, verbatim if you can."
                      className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                    />
                  </label>
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      className="fm-btn-primary rounded-full px-4 py-2 text-xs font-medium"
                    >
                      Capture + send confirmation link
                    </Button>
                  </div>
                </form>
              </details>
            )}

            {/* Source ratings (read-only) */}
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <RatingChip
                label="Admin (PM)"
                value={adminRating}
                source="project.pmEngagementRating"
              />
              <RatingChip
                label="Client"
                value={clientRating}
                source="customer_feedback (most recent)"
              />
            </div>

            <ul className="mt-4 space-y-3">
              {perContribData.map(({ user: u, peer }) => (
                <li
                  key={u.id}
                  className="rounded-md bg-[var(--surface-inset)] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Avatar user={u} size="sm" />
                      <span className="text-sm font-medium">
                        {publicName(u)}
                      </span>
                    </div>
                    <RatingChip
                      label="Peer"
                      value={peer}
                      source="peer_reviews (avg)"
                      compact
                    />
                  </div>
                  <input type="hidden" name="contributorId" value={u.id} />
                  <div className="mt-2">
                    <label className="text-[11px]">
                      Internal invoice $ (peer-coverage weighting only —
                      not a rating)
                      <input
                        name={`internalInvoiceAmount_${u.id}`}
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="e.g. 5000"
                        className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      />
                    </label>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex justify-end">
              <Button
                type="submit"
                className="fm-btn-primary rounded-full px-4 py-2 text-xs font-medium"
              >
                Execute graduated release
              </Button>
            </div>
          </form>
        );
      })()}

      {/* Rebate composer */}
      {balance > 0 && (
        <details className="mt-4 rounded-lg border border-[var(--surface-border)] px-3 py-2">
          <summary className="cursor-pointer text-xs uppercase tracking-wider text-ink-muted">
            Issue client rebate
          </summary>
          <form action={issueClientRebate} className="mt-3 space-y-2">
            <input type="hidden" name="projectId" value={project.id} />
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[11px]">
                Amount (max {USD_FMT.format(balance)})
                <input
                  name="amount"
                  type="number"
                  step="0.01"
                  min="0"
                  max={balance}
                  required
                  className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                />
              </label>
              <label className="text-[11px]">
                Sized against contributor (optional)
                <select
                  name="contributorUserId"
                  className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                >
                  <option value="">(no reference)</option>
                  {contribs.map((u) => (
                    <option key={u.id} value={u.id}>
                      {publicName(u)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block text-[11px]">
              Rationale (required — audit trail)
              <textarea
                name="rationale"
                required
                rows={2}
                placeholder="Written justification for the rebate."
                className="mt-1 w-full rounded border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
              />
            </label>
            <div className="flex justify-end">
              <Button
                type="submit"
                className="fm-btn-primary rounded-full px-4 py-2 text-xs font-medium"
              >
                Issue rebate
              </Button>
            </div>
          </form>
        </details>
      )}
    </Card>
  );
}
