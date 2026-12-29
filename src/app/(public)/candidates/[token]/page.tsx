/**
 * The deck, as the client reads it.
 *
 * Token in the path, no sign-in, same as a cooperative quote at
 * /quotes/[token]. A client should not need an account to look at
 * three people and tell us which one they want to meet.
 *
 * Opening it stamps viewed_at once, so an admin can tell the
 * difference between "they have not looked" and "they looked and went
 * quiet". Those are different conversations.
 */
import { notFound } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobs } from "@/db/schema";
import { getAllUsers } from "@/lib/readers/users";
import { safely } from "@/lib/readers";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { publicName } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Candidates — Future Modern",
  robots: { index: false, follow: false },
};

export default async function ClientCandidateDeckPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  const [deck] = await db
    .select()
    .from(candidatePresentations)
    .where(eq(candidatePresentations.clientToken, token))
    .limit(1);
  // A draft has not been sent to anybody, so the link should not work
  // yet even if it has been copied out of the admin screen.
  if (!deck || deck.status === "draft") notFound();

  const [job] = await db
    .select({ title: jobs.title, location: jobs.location })
    .from(jobs)
    .where(eq(jobs.id, deck.jobId))
    .limit(1);

  // First open only. A second read from the same person should not
  // keep moving the timestamp, or "when did they see it" stops
  // meaning anything.
  if (!deck.viewedAt) {
    await safely(
      () =>
        db
          .update(candidatePresentations)
          .set({ status: "viewed", viewedAt: new Date().toISOString() })
          .where(
            and(
              eq(candidatePresentations.id, deck.id),
              isNull(candidatePresentations.viewedAt),
            ),
          ),
      undefined,
    );
  }

  const { users: roster } = await safely(() => getAllUsers(), {
    users: [],
    source: "postgres" as const,
  });
  const byId = new Map(roster.map((u) => [u.id, u]));

  return (
    <div className="mx-auto max-w-3xl px-6 py-16">
      <CardEyebrow>Future Modern</CardEyebrow>
      <h1 className="mt-2 font-display text-4xl font-semibold">
        {job?.title ?? "Candidates"}
      </h1>
      <p className="mt-2 text-sm text-ink-muted">
        For {deck.clientDisplayName}
        {job?.location ? ` · ${job.location}` : ""}
      </p>

      {deck.intro && (
        <p className="mt-6 text-base leading-relaxed">{deck.intro}</p>
      )}

      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {deck.candidates.map((c) => {
          const person = byId.get(c.userId);
          return (
            <Card key={c.applicationId} className="border-[#5070F0]/40">
              <CardTitle className="text-xl">{publicName(person)}</CardTitle>
              {person?.discipline && (
                <p className="mt-1 text-[11px] uppercase tracking-wider text-ink-faint">
                  {person.discipline}
                </p>
              )}
              <p className="mt-4 text-2xl font-semibold tabular-nums">
                {c.rateHeadline}
              </p>
              {c.rateUnit && (
                <p className="text-xs text-ink-muted">{c.rateUnit}</p>
              )}
              {c.availability && (
                <p className="mt-3 text-sm">{c.availability}</p>
              )}
              {c.rationale && (
                <p className="mt-3 text-sm text-ink-muted">{c.rationale}</p>
              )}
            </Card>
          );
        })}
      </div>

      <p className="mt-10 text-sm text-ink-muted">
        Every one of these is engaged through Future Modern. Tell us who
        you want to meet and we will set it up.
      </p>
    </div>
  );
}
