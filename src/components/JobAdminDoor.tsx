/**
 * What an admin standing on a job posting needs: the applications,
 * and the decks built from them.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-30)
 *
 * The deck existed, the queue existed, and from the role itself
 * there was no way to either. Jamar, on a live posting: "I don't see
 * a way to get to the deck from the listing as an admin."
 *
 * Same rule the contract page already follows, which he has had to
 * say more than once: everything about a thing is reachable from the
 * page about that thing. A job is where you stand when you want to
 * know who applied and what went to the client.
 *
 * Counts, not names. This renders on a public page, admin-only, but
 * the fewer places that can leak an applicant the better.
 * ─────────────────────────────────────────────────────────────
 */
import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobApplications } from "@/db/schema";
import { safely } from "@/lib/readers";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { StatusPill } from "@/components/StatusPill";
import type { User } from "@/lib/types";

export async function JobAdminDoor({
  jobId,
  user,
}: {
  jobId: string;
  user: User | null;
}) {
  if (user?.isAdmin !== true) return null;

  const [apps, decks] = await Promise.all([
    safely(
      () =>
        db
          .select({ id: jobApplications.id, status: jobApplications.status })
          .from(jobApplications)
          .where(eq(jobApplications.jobId, jobId)),
      [] as { id: string; status: string }[],
    ),
    safely(
      () =>
        db
          .select({
            id: candidatePresentations.id,
            status: candidatePresentations.status,
            clientDisplayName: candidatePresentations.clientDisplayName,
            candidates: candidatePresentations.candidates,
            clientToken: candidatePresentations.clientToken,
          })
          .from(candidatePresentations)
          .where(eq(candidatePresentations.jobId, jobId))
          .orderBy(desc(candidatePresentations.createdAt)),
      [],
    ),
  ]);

  const pending = apps.filter((a) => a.status === "pending").length;
  const approved = apps.filter((a) => a.status === "approved").length;

  return (
    <Card className="mt-6 border-[#5070F0]/40">
      <CardEyebrow>Admin</CardEyebrow>
      <CardTitle className="mt-1 text-xl">
        {apps.length === 0
          ? "Nobody has applied yet"
          : `${apps.length} ${apps.length === 1 ? "application" : "applications"}`}
      </CardTitle>
      {apps.length > 0 && (
        <p className="mt-2 text-sm text-ink-muted">
          {pending > 0
            ? `${pending} waiting on a decision. `
            : "All decided. "}
          {approved > 0
            ? `${approved} approved and ready to go on a deck.`
            : "None approved yet."}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          href="/admin/jobs/applications"
          className="rounded-full px-4 py-2 text-sm font-medium text-white"
          style={{ backgroundColor: "#5070F0" }}
        >
          {pending > 0 ? `Review ${pending} waiting` : "Applications"} →
        </Link>
        <Link
          href="/admin/jobs"
          className="rounded-full border border-[var(--surface-border)] px-4 py-2 text-sm hover:border-brand-magenta hover:text-brand-magentaText"
        >
          Edit the role →
        </Link>
      </div>

      {decks.length > 0 && (
        <div className="mt-5 border-t border-[var(--surface-border)] pt-4">
          <p className="text-[11px] uppercase tracking-wider text-ink-muted">
            Decks for this role
          </p>
          <ul className="mt-2 space-y-2">
            {decks.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <Link
                  href={`/admin/jobs/${encodeURIComponent(jobId)}/deck/${d.id}`}
                  className="text-sm text-brand-magentaText hover:underline"
                >
                  {d.clientDisplayName}
                  <span className="text-ink-faint">
                    {" "}
                    · {d.candidates.length}{" "}
                    {d.candidates.length === 1 ? "card" : "cards"}
                  </span>
                </Link>
                <span className="flex items-center gap-2">
                  <StatusPill tone={d.status === "draft" ? "waiting" : "good"}>
                    {d.status}
                  </StatusPill>
                  <Link
                    href={`/candidates/${d.clientToken}`}
                    className="text-[11px] text-ink-faint hover:text-ink-muted"
                  >
                    client view
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
