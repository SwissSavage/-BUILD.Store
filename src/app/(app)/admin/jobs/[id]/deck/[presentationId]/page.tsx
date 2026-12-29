/**
 * One candidate deck: what the client will see, and the link to it.
 *
 * The jobs-side twin of the cooperative quote review screen. An admin
 * reads the deck exactly as the client will, then sends it.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobs } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth-stub";
import { getAllUsers } from "@/lib/readers/users";
import { safely } from "@/lib/readers";
import { markPresentationSent } from "@/lib/candidate-presentation-actions";
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { StatusPill } from "@/components/StatusPill";
import { publicName } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function CandidateDeckPage({
  params,
}: {
  params: Promise<{ id: string; presentationId: string }>;
}) {
  const { id: jobId, presentationId } = await params;
  const user = await getCurrentUser();
  if (!user) redirect("/signin");
  if (!user.isAdmin) redirect("/dashboard");

  const [deck] = await db
    .select()
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, presentationId))
    .limit(1);
  if (!deck || deck.jobId !== jobId) notFound();

  const [job] = await db
    .select({ title: jobs.title, compensation: jobs.compensation })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);

  const { users: roster } = await safely(() => getAllUsers(), {
    users: [],
    source: "postgres" as const,
  });
  const byId = new Map(roster.map((u) => [u.id, u]));

  const origin = (
    process.env.AUTH_URL ??
    process.env.NEXTAUTH_URL ??
    ""
  ).replace(/\/$/, "");
  const clientLink = `${origin}/candidates/${deck.clientToken}`;

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <Link
        href="/admin/jobs/applications"
        className="text-xs text-ink-muted hover:text-brand-magentaText"
      >
        ← Job applications
      </Link>

      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <CardEyebrow>Candidate deck</CardEyebrow>
          <h1 className="mt-2 font-display text-3xl font-semibold">
            {job?.title ?? "Role"}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            For {deck.clientDisplayName} · {deck.candidates.length}{" "}
            {deck.candidates.length === 1 ? "candidate" : "candidates"}
          </p>
        </div>
        <StatusPill tone={deck.status === "draft" ? "waiting" : "good"}>
          {deck.status}
        </StatusPill>
      </div>

      {deck.intro && (
        <p className="mt-4 rounded-lg bg-[var(--surface-raised)] px-4 py-3 text-sm">
          {deck.intro}
        </p>
      )}

      <div className="mt-6 space-y-3">
        {deck.candidates.map((c) => {
          const person = byId.get(c.userId);
          return (
            <Card key={c.applicationId}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <CardTitle className="text-lg">
                  {publicName(person)}
                </CardTitle>
                <span className="text-sm tabular-nums">
                  {c.rateHeadline}
                  {c.rateUnit ? (
                    <span className="text-ink-faint"> · {c.rateUnit}</span>
                  ) : null}
                </span>
              </div>
              {c.availability && (
                <p className="mt-1 text-[11px] uppercase tracking-wider text-ink-faint">
                  {c.availability}
                </p>
              )}
              {c.rationale && (
                <p className="mt-2 text-sm text-ink-muted">{c.rationale}</p>
              )}
            </Card>
          );
        })}
      </div>

      <Card className="mt-6">
        <CardEyebrow>The link</CardEyebrow>
        <CardTitle className="mt-1 text-xl">
          {deck.status === "draft" ? "Not sent yet" : "Sent"}
        </CardTitle>
        <p className="mt-2 break-all rounded-lg bg-[var(--surface-inset)] px-3 py-2 font-mono text-xs">
          {clientLink}
        </p>
        <p className="mt-2 text-[11px] text-ink-faint">
          Anyone with this link can read the deck. No sign-in, same as a
          cooperative quote. It shows rates and names, so it goes to the
          client and nobody else.
        </p>
        {deck.status === "draft" && (
          <form action={markPresentationSent} className="mt-4">
            <input
              type="hidden"
              name="presentationId"
              value={deck.id}
            />
            <Button type="submit" variant="primary" size="compact">
              Mark it sent, and tell the candidates
            </Button>
          </form>
        )}
        {deck.sentAt && (
          <p className="mt-3 text-[11px] text-ink-faint">
            Sent {new Date(deck.sentAt).toLocaleString()}.
            {deck.viewedAt
              ? ` Opened ${new Date(deck.viewedAt).toLocaleString()}.`
              : " Not opened yet."}
          </p>
        )}
      </Card>
    </div>
  );
}
