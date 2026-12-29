import { Button } from "@/components/Button";
/**
 * Admin queue for member applications to public job postings
 * (task #42).
 *
 * Job applications land here after talent hits Submit on /jobs/[id]
 * via the ApplyToJobForm surface. Admin reviews each row, adds an
 * optional note, and approves or rejects — decision fires a
 * notification back to the applicant.
 *
 * Parallel to /admin/projects/applications (contract bids). Kept
 * separate because jobs and projects are separate concepts — jobs
 * carry compensation + employmentType, projects carry budget + RFP
 * flag. Same shape of admin surface either way.
 *
 * Reads job_applications via Drizzle (real table, not mock). Server
 * action reviewJobApplication lives in src/lib/application-actions.ts.
 */
import Link from "next/link";
import { desc, inArray } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth-stub";
import { db } from "@/db/client";
import {
  candidatePresentations,
  jobApplications,
  jobs,
  users,
} from "@/db/schema";
import { reviewJobApplication } from "@/lib/application-actions";
import { buildCandidatePresentation } from "@/lib/candidate-presentation-actions";
import { adminName, publicName } from "@/lib/types";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";

// Reads the database. These pages already render dynamically because
// getCurrentUser/requireAdmin read cookies, but the rule in CLAUDE.md
// is that a database read declares it rather than relying on a side
// effect of the auth call staying where it is.
export const dynamic = "force-dynamic";

type ApplicationRow = typeof jobApplications.$inferSelect;

const STATUS_ACCENT: Record<string, string> = {
  pending: "#5070F0",
  approved: "#007048",
  rejected: "#D828A0",
  withdrawn: "#666666",
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default async function AdminJobsApplicationsPage() {
  await requireAdmin();

  // Freshest first. Full page instead of paginating — job apps
  // volume is low at MVP. Paginate when it grows past ~200.
  const rows = await db
    .select()
    .from(jobApplications)
    .orderBy(desc(jobApplications.createdAt))
    .limit(200);

  // Preload the jobs + users referenced so we don't hit the DB
  // per-row inside the map. Union of both id sets → one query each.
  const jobIds = Array.from(new Set(rows.map((r) => r.jobId)));
  const userIds = Array.from(
    new Set([
      ...rows.map((r) => r.userId),
      ...rows.map((r) => r.reviewedBy).filter((v): v is string => !!v),
    ]),
  );
  const [jobRows, userRows] = await Promise.all([
    jobIds.length
      ? db.select().from(jobs).where(inArray(jobs.id, jobIds))
      : Promise.resolve([]),
    userIds.length
      ? db.select().from(users).where(inArray(users.id, userIds))
      : Promise.resolve([]),
  ]);
  // Small in-flight join. Value typed as `unknown` because the Drizzle
  // row shape (users.$inferSelect, which carries name/emailVerified/
  // image from Auth.js) and the FM User type do not unify; the
  // duck-type check in nameFor disambiguates.
  const jobById = new Map(jobRows.map((j) => [j.id, j]));
  const userById = new Map<string, unknown>();
  for (const u of userRows) userById.set(u.id, u);
  // The MOCK_USERS union that used to sit here was removed on
  // 2026-09-03. Its stated purpose was a fallback for seed rows, but
  // in practice it meant a real applicant whose row failed to load was
  // silently replaced by a fixture person with a different name, and
  // an admin reviewing job applications could not tell. An unresolved
  // id renders as the id, which is ugly and true.

  function jobTitleFor(id: string): string {
    return jobById.get(id)?.title ?? id;
  }
  function nameFor(id: string | null): string {
    if (!id) return "—";
    const u = userById.get(id);
    if (!u) return id;
    // Real Postgres users may only have `name`; FM-shaped rows carry
    // firstName/lastName. publicName and adminName handle both.
    const hasFmShape = typeof (u as { firstName?: unknown }).firstName !== "undefined";
    return hasFmShape
      ? adminName(u as Parameters<typeof adminName>[0])
      : ((u as { name?: string; email?: string }).name ??
        (u as { email?: string }).email ??
        id);
  }
  function firstNameFor(id: string): string {
    const u = userById.get(id);
    if (!u) return id;
    const hasFmShape = typeof (u as { firstName?: unknown }).firstName !== "undefined";
    return hasFmShape
      ? publicName(u as Parameters<typeof publicName>[0])
      : ((u as { name?: string }).name?.split(" ")[0] ?? id);
  }

  const pending = rows.filter((r) => r.status === "pending");
  const decided = rows.filter((r) => r.status !== "pending");

  // ── Approved, and not yet in front of anybody (2026-12-29) ──
  //
  // Approving used to be the end of the road: a status, a
  // notification, and nothing downstream. Contracts curate their bids
  // into one quote the client opens as cards, and jobs now do the
  // same. Grouped by job, because a deck is for one seat.
  // Decks already built, so there is a way back to one. Until now the
  // only route to a deck was the redirect right after building it:
  // close the tab and it was gone, and a candidate approved later had
  // nowhere to be added.
  const decks = await db
    .select({
      id: candidatePresentations.id,
      jobId: candidatePresentations.jobId,
      status: candidatePresentations.status,
      clientDisplayName: candidatePresentations.clientDisplayName,
      candidates: candidatePresentations.candidates,
      createdAt: candidatePresentations.createdAt,
    })
    .from(candidatePresentations)
    .orderBy(desc(candidatePresentations.createdAt))
    .limit(50);
  const decksByJob = new Map<string, typeof decks>();
  for (const d of decks) {
    const list = decksByJob.get(d.jobId) ?? [];
    list.push(d);
    decksByJob.set(d.jobId, list);
  }

  const approvedByJob = new Map<string, ApplicationRow[]>();
  for (const row of rows) {
    if (row.status !== "approved") continue;
    const list = approvedByJob.get(row.jobId) ?? [];
    list.push(row);
    approvedByJob.set(row.jobId, list);
  }

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <CardEyebrow>Admin · Jobs</CardEyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold">
            Job application queue
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-muted">
            Talent applying to open roles on{" "}
            <Link href="/jobs" className="text-brand-magentaText hover:underline">
              /jobs
            </Link>
            . Approve marks the application accepted and tells the
            applicant someone will be in touch. Presenting them to the
            client is still a step you do yourself, outside the app.
          </p>
        </div>
        <Link
          href="/admin/inbound"
          className="text-xs text-brand-magentaText hover:underline"
        >
          ← Unified inbound
        </Link>
      </div>

      <section className="mt-8">
        <h2 className="text-xs uppercase tracking-wider text-ink-muted">
          Pending ({pending.length})
        </h2>
        {pending.length === 0 ? (
          <p className="mt-3 text-sm text-ink-faint">
            All caught up. New applications land at the top when talent
            hits Apply on a public job listing.
          </p>
        ) : (
          <div className="mt-3 space-y-4">
            {pending.map((row) => (
              <ApplicationCard
                key={row.id}
                row={row}
                jobTitle={jobTitleFor(row.jobId)}
                applicantName={firstNameFor(row.userId)}
              />
            ))}
          </div>
        )}
      </section>

      {approvedByJob.size > 0 && (
        <section className="mt-10">
          <h2 className="text-xs uppercase tracking-wider text-ink-muted">
            Ready to present
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Approved candidates, grouped by role. Set the rate the
            client sees on each card, then build the deck. The rate
            here is ours to set and is not what the candidate asked
            for.
          </p>
          <div className="mt-3 space-y-6">
            {[...approvedByJob.entries()].map(([jid, apps]) => (
              <Card key={jid}>
                <CardTitle className="text-lg">{jobTitleFor(jid)}</CardTitle>
                {(decksByJob.get(jid) ?? []).length > 0 && (
                  <div className="mt-2 space-y-1">
                    {(decksByJob.get(jid) ?? []).map((d) => (
                      <Link
                        key={d.id}
                        href={`/admin/jobs/${encodeURIComponent(jid)}/deck/${d.id}`}
                        className="flex flex-wrap items-baseline gap-2 text-xs text-brand-magentaText hover:underline"
                      >
                        Deck for {d.clientDisplayName}
                        <span className="text-ink-faint">
                          · {d.candidates.length}{" "}
                          {d.candidates.length === 1 ? "card" : "cards"} ·{" "}
                          {d.status}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}

                <form action={buildCandidatePresentation} className="mt-3 space-y-4">
                  <input type="hidden" name="jobId" value={jid} />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="flex flex-col text-[11px] uppercase tracking-wider text-ink-muted">
                      Client
                      <input
                        name="clientDisplayName"
                        required
                        placeholder="Who this goes to"
                        className="mt-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-1.5 text-sm normal-case tracking-normal text-ink"
                      />
                    </label>
                    <label className="flex flex-col text-[11px] uppercase tracking-wider text-ink-muted">
                      Intro, optional
                      <input
                        name="intro"
                        placeholder="One line above the deck"
                        className="mt-1 rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-1.5 text-sm normal-case tracking-normal text-ink"
                      />
                    </label>
                  </div>

                  {apps.map((a) => (
                    <div
                      key={a.id}
                      className="rounded-lg border border-[var(--surface-border)] p-3"
                    >
                      <label className="flex items-center gap-2 text-sm font-medium">
                        <input
                          type="checkbox"
                          name="applicationIds"
                          value={a.id}
                          defaultChecked
                        />
                        {firstNameFor(a.userId)}
                        {a.desiredCompensation && (
                          <span className="text-[11px] font-normal text-ink-faint">
                            asked {a.desiredCompensation}
                          </span>
                        )}
                      </label>
                      <details className="mt-1">
                        <summary className="cursor-pointer text-[11px] text-brand-magentaText hover:underline">
                          What they wrote
                        </summary>
                        <ApplicationContent row={a} />
                      </details>
                      <div className="mt-2 grid gap-2 sm:grid-cols-3">
                        <input
                          name={`rate__${a.id}`}
                          placeholder="$60,000 base"
                          className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                        />
                        <input
                          name={`unit__${a.id}`}
                          placeholder="base, plus commission"
                          className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                        />
                        <input
                          name={`availability__${a.id}`}
                          placeholder="two weeks' notice"
                          className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                        />
                      </div>
                      <textarea
                        name={`rationale__${a.id}`}
                        rows={2}
                        placeholder="Why this person for this seat. One line."
                        className="mt-2 w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                      />
                    </div>
                  ))}

                  <Button type="submit" variant="primary" size="compact">
                    Build the deck
                  </Button>
                </form>
              </Card>
            ))}
          </div>
        </section>
      )}

      {decided.length > 0 && (
        <section className="mt-10">
          <h2 className="text-xs uppercase tracking-wider text-ink-muted">
            Decided ({decided.length})
          </h2>
          <div className="mt-3 space-y-3">
            {decided.map((row) => (
              <div
                key={row.id}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-4 py-3 text-sm"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span>
                    <span className="font-medium">
                      {firstNameFor(row.userId)}
                    </span>{" "}
                    · {jobTitleFor(row.jobId)}
                  </span>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: `${STATUS_ACCENT[row.status]}22`,
                      color: STATUS_ACCENT[row.status],
                    }}
                  >
                    {row.status}
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-ink-faint">
                  Reviewed by {nameFor(row.reviewedBy)} ·{" "}
                  {formatDate(row.reviewedAt)}
                </div>
                {row.adminNote && (
                  <p className="mt-1 text-xs text-ink-muted">
                    Note: {row.adminNote}
                  </p>
                )}
                {/* Collapsed by default so the list stays a list, and
                    open without JS when somebody wants the detail. */}
                <details className="mt-2">
                  <summary className="cursor-pointer text-[11px] text-brand-magentaText hover:underline">
                    What they wrote
                  </summary>
                  <ApplicationContent row={row} />
                </details>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * What the applicant actually wrote.
 *
 * ── Why it is on a decided row too (2026-12-30) ──
 *
 * A decided application collapsed to one line: name, role, status,
 * who reviewed it. Jamar: "I should be able to review the content of
 * each applicant." Of course. The pitch is the reason the decision
 * was made, and it is needed again later, when the rate on their card
 * is being set or the client asks what this person actually said.
 *
 * Nothing was lost, it simply was not rendered. Same block both
 * places, so the two cannot drift.
 */
function ApplicationContent({ row }: { row: ApplicationRow }) {
  return (
    <>
      {(row.desiredCompensation || row.portfolioLink || row.resumeName) && (
        <div className="mt-2 flex flex-wrap gap-4 text-[11px] text-ink-muted">
          {row.desiredCompensation && (
            <span>
              <span className="text-ink-faint">Desired comp:</span>{" "}
              {row.desiredCompensation}
            </span>
          )}
          {row.portfolioLink && (
            <a
              href={row.portfolioLink}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-magentaText hover:underline"
            >
              Portfolio ↗
            </a>
          )}
          {row.resumeName && (
            <a
              href={`/api/admin/job-applications/${encodeURIComponent(row.id)}/resume`}
              className="text-brand-magentaText hover:underline"
            >
              Resume ({row.resumeName}) ↓
            </a>
          )}
        </div>
      )}
      <p className="mt-3 whitespace-pre-wrap text-sm text-ink">{row.pitch}</p>
    </>
  );
}

function ApplicationCard({
  row,
  jobTitle,
  applicantName,
}: {
  row: ApplicationRow;
  jobTitle: string;
  applicantName: string;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <CardTitle className="text-lg">
          {applicantName} · {jobTitle}
        </CardTitle>
        <span className="text-[11px] text-ink-faint">
          Submitted {new Date(row.createdAt).toLocaleDateString()}
        </span>
      </div>

      <ApplicationContent row={row} />

      {/*
        Two forms, each carrying its decision in a hidden input.

        ── Why not one form with two named buttons (2026-12-29) ──

        That is what this was, and the decision never arrived. The
        value rides on the submit button, so it only reaches the
        action when the browser reports a submitter, and here it did
        not: the action threw "decision must be approved or rejected"
        on every press, and an admin saw a digest page.

        Moving the note to a textarea removed the Enter-key path to
        the same failure and did not fix the click. So this stops
        depending on the submitter at all, and uses the shape that
        has always worked on /admin/applications and /admin/inbound:
        the decision is a hidden field, one form per answer.

        The cost is that the note cannot be shared across both forms
        without client JS. That turns out to be the better shape
        anyway. A note on an approval is context for the applicant; a
        note on a rejection is the reason. They were never really the
        same field.
      */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <form
          action={reviewJobApplication}
          className="space-y-2 rounded-lg border border-[#007048]/30 p-3"
        >
          <input type="hidden" name="id" value={row.id} />
          <input type="hidden" name="decision" value="approved" />
          <label className="block text-[11px] uppercase tracking-wider text-ink-muted">
            Note with the acceptance, optional
          </label>
          <textarea
            name="adminNote"
            rows={2}
            placeholder="Shows in their notification."
            className="w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-1.5 text-xs"
          />
          <Button
            type="submit"
            className="rounded-full bg-[#007048] px-3 py-1.5 text-[11px] font-medium text-white hover:opacity-90"
          >
            Approve
          </Button>
        </form>

        <form
          action={reviewJobApplication}
          className="space-y-2 rounded-lg border border-[var(--surface-border)] p-3"
        >
          <input type="hidden" name="id" value={row.id} />
          <input type="hidden" name="decision" value="rejected" />
          <label className="block text-[11px] uppercase tracking-wider text-ink-muted">
            Reason, optional
          </label>
          <textarea
            name="adminNote"
            rows={2}
            placeholder="Shows in their notification."
            className="w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-1.5 text-xs"
          />
          <Button
            type="submit"
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-[11px] hover:border-[#d84343] hover:text-[#d84343]"
          >
            Reject
          </Button>
        </form>
      </div>
    </Card>
  );
}
