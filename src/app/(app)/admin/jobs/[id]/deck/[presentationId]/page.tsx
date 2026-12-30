/**
 * One candidate deck: what the client will see, and the link to it.
 *
 * The jobs-side twin of the cooperative quote review screen. An admin
 * reads the deck exactly as the client will, then sends it.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobApplications, jobs } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth-stub";
import { getAllUsers } from "@/lib/readers/users";
import { safely } from "@/lib/readers";
import {
  addCandidateToPresentation,
  markPresentationSent,
  removeCandidateFromPresentation,
} from "@/lib/candidate-presentation-actions";
import { Button } from "@/components/Button";
import { CandidateCardEditor } from "@/components/CandidateCardEditor";
import { DeckPacketEditor } from "@/components/DeckPacketEditor";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { StatusPill } from "@/components/StatusPill";
import { publicName } from "@/lib/types";
import { deckDocuments } from "@/lib/deck-documents";
import { asMoney } from "@/lib/money-words";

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

  const documents = await safely(() => deckDocuments(deck.id), []);

  const { users: roster } = await safely(() => getAllUsers(), {
    users: [],
    source: "postgres" as const,
  });
  const byId = new Map(roster.map((u) => [u.id, u]));

  // Approved for this role and not on the deck. A deck froze when it
  // was built, so anyone approved a minute later had nowhere to go
  // and the only remedy was a second deck.
  // Which cards have a resume to pull a background from.
  // An empty deck is a real state, a draft nobody has added to yet,
  // and inArray on an empty list is `in ()`, which Postgres rejects.
  const resumeIds = deck.candidates.map((c) => c.applicationId);
  const resumeNames = new Map<string, string>(
    (resumeIds.length === 0
      ? []
      : await safely(
          () =>
            db
              .select({
                id: jobApplications.id,
                resumeName: jobApplications.resumeName,
              })
              .from(jobApplications)
              .where(inArray(jobApplications.id, resumeIds)),
          [] as { id: string; resumeName: string | null }[],
        )
    )
      .filter((r): r is { id: string; resumeName: string } => !!r.resumeName)
      .map((r) => [r.id, r.resumeName]),
  );

  const onDeck = new Set(deck.candidates.map((c) => c.applicationId));
  const missing = (
    await safely(
      () =>
        db
          .select({
            id: jobApplications.id,
            userId: jobApplications.userId,
            desiredCompensation: jobApplications.desiredCompensation,
          })
          .from(jobApplications)
          .where(
            and(
              eq(jobApplications.jobId, jobId),
              eq(jobApplications.status, "approved"),
            ),
          ),
      [] as { id: string; userId: string; desiredCompensation: string | null }[],
    )
  ).filter((a) => !onDeck.has(a.id));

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

      {deck.clientResponse && (
        <Card className="mt-6 border-brand-green/50">
          <CardEyebrow>The client answered</CardEyebrow>
          <CardTitle className="mt-1 text-xl">
            Wants to meet{" "}
            {deck.clientResponse.picks
              .map((id) => deck.candidates.find((c) => c.applicationId === id))
              .map((c) => (c ? publicName(byId.get(c.userId)) : "someone no longer on the deck"))
              .join(", ")}
          </CardTitle>
          {deck.clientResponse.note && (
            <p className="mt-2 whitespace-pre-line text-sm">{deck.clientResponse.note}</p>
          )}
          <p className="mt-2 text-[11px] text-ink-faint">
            {deck.clientResponse.name},{" "}
            {new Date(deck.clientResponse.respondedAt).toLocaleString()}. A new
            answer replaces this one.
          </p>
        </Card>
      )}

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
                  {asMoney(c.rateHeadline)}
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
              <p className="mt-2 text-[11px] text-ink-faint">
                {c.background
                  ? "Background is on the card. The client reads it when they pick this person."
                  : resumeNames.has(c.applicationId)
                    ? "No background on the card yet. Edit the card and pull it from the resume. The file itself never goes to the client."
                    : "No background on the card and no resume on file. Edit the card to type one in."}
              </p>
              <div className="mt-3">
                <CandidateCardEditor
                  presentationId={deck.id}
                  candidate={c}
                  name={person?.firstName ?? "this person"}
                  hasResume={resumeNames.has(c.applicationId)}
                />
              </div>
              <form action={removeCandidateFromPresentation} className="mt-3">
                <input type="hidden" name="presentationId" value={deck.id} />
                <input
                  type="hidden"
                  name="applicationId"
                  value={c.applicationId}
                />
                <Button
                  type="submit"
                  className="text-[11px] text-ink-faint hover:text-[#d84343]"
                >
                  Take off the deck
                </Button>
              </form>
            </Card>
          );
        })}
      </div>

      {missing.length > 0 && (
        <Card className="mt-6 border-[#B4740F]/40">
          <CardEyebrow>Approved, not on this deck</CardEyebrow>
          <CardTitle className="mt-1 text-xl">
            {missing.length} {missing.length === 1 ? "person" : "people"}{" "}
            missing
          </CardTitle>
          <p className="mt-2 text-sm text-ink-muted">
            Approved for this role and not on this deck. Give them a
            rate and they join it, sent or not. The link does not
            change, so whoever opens it next sees the deck as it
            stands.
          </p>
          <div className="mt-4 space-y-3">
            {missing.map((a) => (
              <form
                key={a.id}
                action={addCandidateToPresentation}
                className="space-y-2 rounded-lg border border-[var(--surface-border)] p-3"
              >
                <input type="hidden" name="presentationId" value={deck.id} />
                <input type="hidden" name="applicationId" value={a.id} />
                <div className="flex flex-wrap items-baseline gap-2 text-sm font-medium">
                  {publicName(byId.get(a.userId))}
                  {a.desiredCompensation && (
                    <span className="text-[11px] font-normal text-ink-faint">
                      asked {a.desiredCompensation}
                    </span>
                  )}
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    name="rateHeadline"
                    placeholder="$60,000 base"
                    className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                  />
                  <input
                    name="rateUnit"
                    placeholder="base, plus commission"
                    className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                  />
                  <input
                    name="availability"
                    placeholder="two weeks' notice"
                    className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                  />
                </div>
                <textarea
                  name="rationale"
                  rows={2}
                  placeholder="Why this person for this seat. One line."
                  className="w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-2 py-1 text-xs"
                />
                <Button type="submit" variant="secondary" size="compact">
                  Add to the deck
                </Button>
              </form>
            ))}
          </div>
        </Card>
      )}

      <Card className="mt-6">
        <CardEyebrow>Proposal packet</CardEyebrow>
        <CardTitle className="mt-1 mb-4 text-xl">
          {deck.packetNote || documents.length > 0
            ? "On the client's page"
            : "None on this deck"}
        </CardTitle>
        <DeckPacketEditor
          presentationId={deck.id}
          clientToken={deck.clientToken}
          note={deck.packetNote}
          documents={documents}
        />
      </Card>

      <Card className="mt-6">
        <CardEyebrow>The link</CardEyebrow>
        <CardTitle className="mt-1 text-xl">
          {deck.status === "draft" ? "Not sent yet" : "Sent"}
        </CardTitle>
        <p className="mt-2 break-all rounded-lg bg-[var(--surface-inset)] px-3 py-2 font-mono text-xs">
          {clientLink}
        </p>
        <p className="mt-2 text-[11px] text-ink-faint">
          Live now. Anyone with this link can read the deck, with no
          sign-in, same as a cooperative quote. It carries rates and
          names, so it goes to the client and nobody else. Marking it
          sent does not change the link: it records the date and tells
          the people on the deck they are in front of someone.
        </p>
        {deck.status === "draft" && (
          <form action={markPresentationSent} className="mt-4 space-y-2">
            <input
              type="hidden"
              name="presentationId"
              value={deck.id}
            />
            <label className="flex items-center gap-2 text-[11px] text-ink-muted">
              <input type="checkbox" name="notifyCandidates" value="yes" />
              Also tell the candidates it went over
            </label>
            <Button type="submit" variant="primary" size="compact">
              Mark it sent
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
